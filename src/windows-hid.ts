import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { UsbDevice } from './types.js';
import type { UsbHidHandle } from './usb-transport.js';

const VENDOR_ID = 0x0168;
const PRODUCT_ID = 0x0821;
const NATIVE_PREFIX = '\\\\?\\hid#vid_0168&pid_0821';
const SELECTOR = /^hid:[0-9a-f]{64}$/i;
const REPORT_BYTES = 64;
const REPORT_BITS = REPORT_BYTES * 8;
const DESCRIPTOR_BYTES = 4096;
const UNAVAILABLE = 'The selected USB device is unavailable.';

type NativePointer = bigint;

export function isWindowsUsbSelector(path: string): boolean {
  return SELECTOR.test(path);
}

interface NativeInfo {
  path: string | null;
  vendorId: number;
  productId: number;
  productName: string | null;
  usagePage: number;
  usage: number;
  next: NativePointer | null;
}

export interface WindowsHidApi {
  enumerate(vendor: number, product: number): Promise<NativePointer | null>;
  decodeInfo(pointer: NativePointer): NativeInfo;
  freeEnumeration(pointer: NativePointer): void;
  openPath(path: string): Promise<NativePointer | null>;
  getDeviceInfo(handle: NativePointer): NativePointer | null;
  getReportDescriptor(handle: NativePointer, buffer: Buffer, length: number): Promise<number>;
  write(handle: NativePointer, buffer: Buffer, length: number): Promise<number>;
  read(handle: NativePointer, buffer: Buffer, length: number, timeoutMs: number): Promise<number>;
  close(handle: NativePointer): Promise<void>;
}

function isDspInterface(info: NativeInfo): info is NativeInfo & { path: string } {
  if (info.path === null || info.vendorId !== VENDOR_ID || info.productId !== PRODUCT_ID ||
      info.usagePage !== 1 || info.usage !== 0 || !info.path.toLowerCase().startsWith(NATIVE_PREFIX)) {
    return false;
  }
  const separator = info.path[NATIVE_PREFIX.length];
  return separator === '#' || separator === '&';
}

function selectorFor(path: string): string {
  return 'hid:' + createHash('sha256').update(path.toLowerCase(), 'utf8').digest('hex');
}

function matchesReportLayout(descriptor: Buffer): boolean {
  // HIDAPI reconstructs the Windows descriptor from preparsed data. Item ordering
  // and grouping can differ from the original descriptor while preserving its reports.
  let size = 0;
  let count = 0;
  let inputBits = 0;
  let outputBits = 0;
  for (let offset = 0; offset < descriptor.length;) {
    const prefix = descriptor[offset++];
    const itemSize = prefix & 3;
    const length = itemSize === 3 ? 4 : itemSize;
    if (prefix === 0xfe || offset + length > descriptor.length) return false;
    const value = length ? descriptor.readUIntLE(offset, length) : 0;
    offset += length;
    switch (prefix & ~3) {
      case 0x74: // Report size.
        if (value > REPORT_BITS) return false;
        size = value;
        break;
      case 0x94: // Report count.
        if (value > REPORT_BITS) return false;
        count = value;
        break;
      case 0x80: // Input.
        inputBits += size * count;
        break;
      case 0x90: // Output.
        outputBits += size * count;
        break;
      case 0x84: // Report ID.
      case 0xa4: // Push.
      case 0xb4: // Pop.
      case 0xb0: // Feature.
        return false;
    }
    if (inputBits > REPORT_BITS || outputBits > REPORT_BITS) return false;
  }
  return inputBits === REPORT_BITS && outputBits === REPORT_BITS;
}

class WindowsHidHandle implements UsbHidHandle {
  private io = Promise.resolve();
  private closing: Promise<void> | undefined;

  constructor(private readonly api: WindowsHidApi, private readonly handle: NativePointer) {}

  private queue<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('DSP USB connection closed.'));
    const pending = this.io.then(operation);
    this.io = pending.then(() => undefined, () => undefined);
    return pending;
  }

  async write(report: number[]): Promise<number> {
    if (report.length !== REPORT_BYTES + 1 || report[0] !== 0) {
      throw new Error('Invalid DSP USB report.');
    }
    const buffer = Buffer.from(report);
    return this.queue(async () => {
      const count = await this.api.write(this.handle, buffer, buffer.length);
      if (count < 0) throw new Error('DSP USB write failed.');
      return count;
    });
  }

  async read(timeoutMs: number): Promise<Buffer | undefined> {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647) {
      throw new RangeError('Invalid DSP USB response timeout.');
    }
    // HIDAPI strips Windows' leading zero on unnumbered input. Reserve one extra
    // byte so a numbered report cannot be truncated to the expected length.
    const buffer = Buffer.alloc(REPORT_BYTES + 1);
    return this.queue(async () => {
      const count = await this.api.read(this.handle, buffer, buffer.length, timeoutMs);
      if (count < 0 || count > REPORT_BYTES) throw new Error('DSP USB read failed.');
      if (count) return buffer.subarray(0, count);
    });
  }

  close(): Promise<void> {
    this.closing ??= this.io.then(() => this.api.close(this.handle));
    return this.closing;
  }
}

export class WindowsHid {
  private discovery = Promise.resolve();

  constructor(private readonly api: WindowsHidApi) {}

  // HIDAPI enumeration and open both touch its process-wide error state.
  private withDiscovery<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.discovery.then(operation);
    this.discovery = pending.then(() => undefined, () => undefined);
    return pending;
  }

  private async candidates(): Promise<Map<string, { path: string; name: string }>> {
    const devices = new Map<string, { path: string; name: string }>();
    const listing = await this.api.enumerate(VENDOR_ID, PRODUCT_ID);
    if (listing === null) return devices;
    try {
      for (let pointer: NativePointer | null = listing; pointer !== null;) {
        const info = this.api.decodeInfo(pointer);
        pointer = info.next;
        if (!isDspInterface(info)) continue;
        const selector = selectorFor(info.path);
        if (!devices.has(selector)) {
          devices.set(selector, { path: info.path, name: info.productName || 'USB DSP' });
        }
      }
    } finally {
      this.api.freeEnumeration(listing);
    }
    return devices;
  }

  listDevices(): Promise<readonly UsbDevice[]> {
    return this.withDiscovery(async () => {
      const devices = await this.candidates();
      return Array.from(devices, ([path, { name }]) => ({ path, name, accessible: true }))
        .sort((first, second) => first.path.localeCompare(second.path));
    });
  }

  async open(selector: string): Promise<UsbHidHandle> {
    if (!isWindowsUsbSelector(selector)) throw new Error('Select a supported DSP USB device.');
    return this.withDiscovery(async () => {
      const candidate = (await this.candidates()).get(selector.toLowerCase());
      if (!candidate) throw new Error(UNAVAILABLE);

      const handle = await this.api.openPath(candidate.path);
      if (handle === null) throw new Error('Cannot open DSP USB device.');
      try {
        // The opened handle owns this record until hid_close.
        const infoPointer = this.api.getDeviceInfo(handle);
        if (infoPointer === null) throw new Error(UNAVAILABLE);
        const info = this.api.decodeInfo(infoPointer);
        if (!isDspInterface(info) || info.path.toLowerCase() !== candidate.path.toLowerCase()) {
          throw new Error(UNAVAILABLE);
        }
        const descriptor = Buffer.alloc(DESCRIPTOR_BYTES);
        const length = await this.api.getReportDescriptor(handle, descriptor, descriptor.length);
        if (length <= 0 || length > descriptor.length || !matchesReportLayout(descriptor.subarray(0, length))) {
          throw new Error('DSP USB interface must use unnumbered 64-byte reports.');
        }
        return new WindowsHidHandle(this.api, handle);
      } catch (error) {
        await this.api.close(handle).catch(() => undefined);
        throw error;
      }
    });
  }
}

async function loadWindowsHid(): Promise<WindowsHid> {
  try {
    const koffi = await import('koffi');
    const appRoot = join(__dirname, '..', '..');
    const resources = process.resourcesPath === dirname(appRoot) ? process.resourcesPath : join(appRoot, 'resources');
    const library = koffi.load(join(resources, 'windows-x64', 'hidapi.dll'));
    function bindAsync<Args extends unknown[], Result>(prototype: string): (...args: Args) => Promise<Result> {
      return promisify(library.func(prototype).async) as (...args: Args) => Promise<Result>;
    }
    if (library.func('const char *hid_version_str(void)')() !== '0.16.0' ||
        await bindAsync<[], number>('int hid_init(void)')() !== 0) {
      throw new Error('Expected Windows HIDAPI 0.16.0.');
    }

    // HIDAPI 0.16.0 hid_device_info uses the Windows x64 C ABI. Keep all
    // pointer-sized members in their native order, even when unused.
    const deviceInfo = koffi.struct({
      path: 'str',
      vendorId: 'uint16_t',
      productId: 'uint16_t',
      serialNumber: 'void *',
      releaseNumber: 'uint16_t',
      manufacturerName: 'void *',
      productName: 'str16',
      usagePage: 'uint16_t',
      usage: 'uint16_t',
      interfaceNumber: 'int',
      next: 'void *',
      busType: 'int',
    });

    return new WindowsHid({
      enumerate: bindAsync('void *hid_enumerate(uint16_t vendor, uint16_t product)'),
      decodeInfo: pointer => koffi.decode(pointer, deviceInfo),
      freeEnumeration: library.func('void hid_free_enumeration(void *listing)'),
      openPath: bindAsync('void *hid_open_path(const char *path)'),
      getDeviceInfo: library.func('void *hid_get_device_info(void *handle)'),
      getReportDescriptor: bindAsync(
        'int hid_get_report_descriptor(void *handle, _Out_ uint8_t *buffer, size_t length)',
      ),
      write: bindAsync('int hid_write(void *handle, const uint8_t *buffer, size_t length)'),
      read: bindAsync(
        'int hid_read_timeout(void *handle, _Out_ uint8_t *buffer, size_t length, int timeoutMs)',
      ),
      close: bindAsync('void hid_close(void *handle)'),
    });
  } catch (error) {
    throw new Error('Cannot load the Windows USB backend.', { cause: error });
  }
}

let windowsHid: Promise<WindowsHid> | undefined;

export async function listWindowsUsbDevices(): Promise<readonly UsbDevice[]> {
  if (process.platform !== 'win32' || process.arch !== 'x64') return [];
  windowsHid ??= loadWindowsHid();
  return (await windowsHid).listDevices();
}

export async function openWindowsHid(selector: string): Promise<UsbHidHandle> {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('USB is available on Linux and Windows x64.');
  }
  if (!isWindowsUsbSelector(selector)) throw new Error('Select a supported DSP USB device.');
  windowsHid ??= loadWindowsHid();
  return (await windowsHid).open(selector);
}
