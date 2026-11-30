import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { dirname } from 'node:path';
import { CROSSOVER_MAX_Q, CROSSOVER_MODES, MAX_FREQUENCY_RAW, compressorChannels, decodeCompressorRecord,
  decodeGateRecord, decodeLimiterRecord, decodePeqRecord,
  encodeFrame, FrameDecoder, isAck, isCompactClassicFirmware, isMiniFirmware, isReply, peqBandCount, presetSlotCount } from './protocol.js';
import type { DspTransport, Firmware, UsbDevice } from './types.js';
import { isWindowsUsbSelector, listWindowsUsbDevices, openWindowsHid } from './windows-hid.js';

const HID_CLASS = '/sys/class/hidraw';
const DEV_DIRECTORY = '/dev/';
const HID_NODE = /^hidraw[0-9]+$/;
const HID_ID = 'HID_ID=0003:00000168:00000821';
const DESCRIPTOR = Buffer.from('05010900a101150025ff19012908954075088102190129089102c0', 'hex');
const REPORT_SIZE = 64;
const OUTPUT_SIZE = REPORT_SIZE + 1;
const READ_SLICE_MS = 25;
const RESPONSE_TIMEOUT_MS = 1200;
const FIR_IDENTITY = Buffer.from('FIR408 V0113P', 'ascii');
// The original DSP408 V0104 identity includes one trailing ASCII space.
const CLASSIC_IDENTITY = Buffer.from('DSP408 V0104 ', 'ascii');
type ProcessingFirmware = 'DSP408 V0104' | 'FIR408 V0113P';
const PERMISSION_ERROR = 'USB device requires read and write access.';
const UNSUPPORTED_DEVICE = 'Select a supported DSP USB device.';

export interface UsbHidHandle {
  write(report: number[]): Promise<number>;
  read(timeoutMs: number): Promise<Buffer | undefined>;
  close(): Promise<void>;
}

interface DeviceLease {
  signal?: AbortSignal;
  closing: boolean;
  released: Promise<void>;
}

interface PendingRequest {
  reject(cause: unknown): void;
  timer: ReturnType<typeof setTimeout>;
  writeComplete: boolean;
}

class OptionalReadTimeout extends Error {}

const openDevices = new Map<string, DeviceLease>();

function hasCode(error: unknown, ...codes: string[]): boolean {
  return !!error && typeof error === 'object' && 'code' in error && codes.some(code => code === error.code);
}

async function inspectDevice(node: string): Promise<UsbDevice | null> {
  const sysfsDevice = `${HID_CLASS}/${node}/device`;
  let metadata: string[];
  try {
    metadata = (await fs.readFile(`${sysfsDevice}/uevent`, 'utf8')).split('\n');
    if (!metadata.includes(HID_ID)) return null;
    const descriptor = await fs.readFile(`${sysfsDevice}/report_descriptor`);
    if (!DESCRIPTOR.equals(descriptor)) return null;
  } catch (error) {
    // Hot unplug can remove a sysfs entry during discovery.
    if (hasCode(error, 'ENOENT', 'ENODEV', 'EACCES', 'EPERM')) return null;
    throw error;
  }
  const path = DEV_DIRECTORY + node;
  const name = metadata.find(line => line.startsWith('HID_NAME='))?.slice('HID_NAME='.length) || 'USB DSP';
  const accessible = await fs.access(path, constants.R_OK | constants.W_OK).then(() => true, () => false);
  return { path, name, accessible };
}

function linuxNode(path: string): string {
  return path.startsWith(DEV_DIRECTORY) ? path.slice(DEV_DIRECTORY.length) : '';
}

export function isUsbDevicePath(path: string): boolean {
  return isWindowsUsbSelector(path) || HID_NODE.test(linuxNode(path));
}

export async function listUsbDevices(): Promise<readonly UsbDevice[]> {
  if (process.platform === 'win32') return listWindowsUsbDevices();
  if (process.platform !== 'linux') return [];
  let nodes: string[];
  try {
    nodes = await fs.readdir(HID_CLASS);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return [];
    throw error;
  }
  const devices = await Promise.all(nodes.filter(node => HID_NODE.test(node)).sort().map(inspectDevice));
  return devices.filter(device => device !== null);
}

function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort);
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });

    void operation.then(value => {
      cleanup();
      resolve(value);
    }, error => {
      cleanup();
      reject(error);
    });
  });
}

function openError(error: unknown): unknown {
  if (hasCode(error, 'EACCES', 'EPERM') ||
      (error instanceof Error && /permission denied|operation not permitted/i.test(error.message))) {
    return new Error(PERMISSION_ERROR, { cause: error });
  }
  if (hasCode(error, 'ENOENT', 'ENODEV')) return new Error(UNSUPPORTED_DEVICE, { cause: error });
  return error;
}

function decodeReport(report: Buffer): Buffer | undefined {
  if (report.length < 9 || report.length > REPORT_SIZE ||
      report[0] !== 0x10 || report[1] !== 0x02 || report[2] !== 1 || report[3] !== 0) return;
  const frameLength = report[4] + 8;
  if (frameLength < 9 || frameLength > report.length ||
      report[frameLength - 3] !== 0x10 || report[frameLength - 2] !== 0x03) return;

  // Firmware can leave residual bytes after the declared frame.
  return new FrameDecoder().push(report.subarray(0, frameLength))[0];
}

function validateRequest(command: Buffer, presetFirmware: Firmware | undefined, presetWrites: boolean,
  miniLinks: boolean, processingFirmware: ProcessingFirmware | undefined): void {
  if (command.length < 4 || command[0] !== 0 || command[1] !== 1 || command[2] !== command.length - 3) {
    throw new Error('Invalid DSP USB request.');
  }
  switch (command[3]) {
    case 0x10:
    case 0x13:
    case 0x2c:
    case 0x40:
      if (command.length === 4) return;
      break;
    case 0x14:
    case 0x22:
      if (presetFirmware && command.length === 4) return;
      break;
    case 0x29:
      if (presetFirmware && command.length === 5 && command[4] < presetSlotCount(presetFirmware)) return;
      break;
    case 0x20:
    case 0x21:
      if (presetWrites && presetFirmware && command.length === 5 &&
          command[4] >= (command[3] === 0x21 ? 1 : 0) && command[4] <= presetSlotCount(presetFirmware)) return;
      break;
    case 0x26:
      if (presetWrites && command.length === 18 && /^[\x20-\x7e]{14}$/.test(command.subarray(4).toString('latin1')) &&
          command.subarray(4).some(byte => byte !== 0x20)) return;
      break;
    case 0x27:
      if (command.length === 5 && command[4] <= 0x1f) return;
      break;
    case 0x12:
      if ((miniLinks || presetWrites) && command.length === 4) return;
      break;
    case 0x3b: {
      const selector = command[4], mask = command[5];
      const self = 1 << (selector % 4);
      if (miniLinks && command.length === 6 && selector < 8 && mask < 16 &&
          (mask === 0 || ((mask & self) !== 0 && (mask & (self - 1)) === 0))) return;
      break;
    }
    case 0x30:
      if (processingFirmware && compressorChannels(processingFirmware).includes(command[4]) &&
          decodeCompressorRecord(processingFirmware, command[4], command.subarray(5), true)?.writable) return;
      break;
    case 0x31:
    case 0x32:
      if (processingFirmware === 'FIR408 V0113P' && command.length === 9 && command[4] >= 4 && command[4] < 12 &&
          command.readUInt16LE(5) <= MAX_FREQUENCY_RAW &&
          command[7] < CROSSOVER_MODES.length && command[8] <= CROSSOVER_MAX_Q) return;
      break;
    case 0x4c:
      if (processingFirmware === 'FIR408 V0113P' && command.length === 6 &&
          command[4] >= 4 && command[4] < 12 && command[5] <= 1) return;
      break;
    case 0x33:
      if (processingFirmware && command.length === 13 && command[4] < 12 &&
          command[5] < peqBandCount(command[4]) && command[12] <= 1 &&
          decodePeqRecord(command[5], command.subarray(6))) return;
      break;
    case 0x3e: {
      const gate = processingFirmware && command[4] < 4 && decodeGateRecord(command[4], command.subarray(5), true);
      if (gate && gate.releaseMs >= 10 && gate.holdMs >= 10) return;
      break;
    }
    case 0x3f:
      if (processingFirmware && command[4] >= 4 && command[4] < 12 &&
          decodeLimiterRecord(processingFirmware, command[4], command.subarray(5), true)?.writable) return;
      break;
    case 0x34:
      if (command.length === 7 && command[4] < 12 && command.readUInt16LE(5) <= 400) return;
      break;
  }
  throw new Error('Unsupported DSP USB request.');
}

function matchesReply(command: Buffer, reply: Buffer): boolean {
  switch (command[3]) {
    case 0x27:
      return isReply(reply, 0x24) && reply[4] === command[4];
    case 0x12:
    case 0x26:
    case 0x3b:
      return isReply(reply, 0x01);
    case 0x20:
    case 0x21:
    case 0x30:
    case 0x31:
    case 0x32:
    case 0x33:
    case 0x34:
    case 0x3e:
    case 0x3f:
    case 0x4c:
      return isAck(reply);
    default:
      return isReply(reply, command[3]);
  }
}

export class UsbTransport implements DspTransport {
  private failure: { cause: unknown } | undefined;
  private pending: PendingRequest | undefined;
  private io = Promise.resolve();
  private processingFirmware: ProcessingFirmware | undefined;
  private presetFirmware: Firmware | undefined;
  private presetWritesConfirmed = false;
  private miniLinkFirmwareConfirmed = false;
  private onClosing: ((closed: Promise<void>) => void) | undefined;

  constructor(
    private readonly handle: UsbHidHandle,
    private readonly signal?: AbortSignal,
    private readonly processingWritesSupported = true,
    readonly usbLinkEndpoint?: string,
  ) {
    if (signal?.aborted) this.abort();
    else signal?.addEventListener('abort', this.abort, { once: true });
  }

  static async connect(path: string, signal?: AbortSignal): Promise<UsbTransport> {
    signal?.throwIfAborted();
    const windows = process.platform === 'win32';
    const node = linuxNode(path);
    const supported = windows ? isWindowsUsbSelector(path) : process.platform === 'linux' && HID_NODE.test(node);
    if (!supported) throw new Error(UNSUPPORTED_DEVICE);
    const key = windows ? path.toLowerCase() : path;

    for (let lease = openDevices.get(key); lease; lease = openDevices.get(key)) {
      if (!lease.closing && !lease.signal?.aborted) throw new Error('DSP USB device is already open.');
      await abortable(lease.released, signal);
      signal?.throwIfAborted();
    }

    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    const lease: DeviceLease = { signal, closing: false, released };
    openDevices.set(key, lease);
    const finish = () => {
      openDevices.delete(key);
      release();
    };

    const open = async () => {
      let handle: UsbHidHandle | undefined;
      let linkEndpoint = key;
      try {
        if (windows) {
          signal?.throwIfAborted();
          handle = await openWindowsHid(key);
        } else {
          const device = await inspectDevice(node);
          if (!device) throw new Error(UNSUPPORTED_DEVICE);
          if (!device.accessible) throw new Error(PERMISSION_ERROR);
          const sysfsDevice = `${HID_CLASS}/${node}/device`;
          const before = await fs.lstat(path);
          const sysfsPath = await fs.realpath(sysfsDevice);
          if (!before.isCharacterDevice()) throw new Error(UNSUPPORTED_DEVICE);

          const { HIDAsync } = await import('node-hid');
          signal?.throwIfAborted();
          const linuxHandle = await HIDAsync.open(path);
          handle = linuxHandle;
          signal?.throwIfAborted();

          const info = await linuxHandle.getDeviceInfo();
          const after = await fs.lstat(path);
          if (info.path !== path || info.vendorId !== 0x0168 || info.productId !== 0x0821 ||
              !after.isCharacterDevice() || before.ino !== after.ino || before.rdev !== after.rdev ||
              !(await inspectDevice(node)) || await fs.realpath(sysfsDevice) !== sysfsPath) {
            throw new Error(UNSUPPORTED_DEVICE);
          }
          // A hidraw number can be reassigned after unplug. Bind to the USB interface and serial instead.
          linkEndpoint = createHash('sha256').update(JSON.stringify([dirname(sysfsPath), info.serialNumber ?? ''])).digest('hex');
        }
        signal?.throwIfAborted();
        const transport = new UsbTransport(handle, signal, true, `usb:${linkEndpoint}`);
        transport.onClosing = closed => {
          lease.closing = true;
          void closed.then(finish);
        };
        return transport;
      } catch (error) {
        lease.closing = true;
        if (handle) await handle.close().catch(() => undefined);
        finish();
        signal?.throwIfAborted();
        throw openError(error);
      }
    };
    return abortable(open(), signal);
  }

  async waitForReady(_timeoutMs?: number): Promise<void> {
    if (this.failure) throw this.failure.cause;
  }

  get usbGainWritable(): boolean {
    return this.processingFirmware === 'FIR408 V0113P';
  }

  get usbProcessingWritable(): boolean {
    return this.processingFirmware !== undefined;
  }

  get usbPresetReadable(): boolean {
    return this.presetFirmware !== undefined;
  }

  get usbPresetWritable(): boolean {
    return this.processingWritesSupported && this.presetWritesConfirmed;
  }

  get usbMiniLinkAuthorized(): boolean {
    return this.miniLinkFirmwareConfirmed && Boolean(this.usbLinkEndpoint);
  }

  async request(
    payload: Uint8Array,
    accepts: (reply: Buffer) => boolean,
    timeoutMs = RESPONSE_TIMEOUT_MS,
  ): Promise<Buffer> {
    return this.exchange(payload, accepts, timeoutMs, false);
  }

  async optionalStartupRead(
    payload: Uint8Array,
    accepts: (reply: Buffer) => boolean,
    timeoutMs: number,
  ): Promise<void> {
    if (payload[3] !== 0x2c) throw new Error('Unsupported optional DSP USB startup read.');
    try {
      await this.exchange(payload, accepts, timeoutMs, true);
    } catch (error) {
      if (!(error instanceof OptionalReadTimeout)) throw error;
    }
  }

  private async exchange(
    payload: Uint8Array,
    accepts: (reply: Buffer) => boolean,
    timeoutMs: number,
    optional: boolean,
  ): Promise<Buffer> {
    if (this.failure) throw this.failure.cause;
    if (this.pending) throw new Error('Another DSP USB request is pending.');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new RangeError('Invalid DSP USB response timeout.');
    }
    const command = Buffer.from(payload);
    validateRequest(command, this.presetFirmware, this.usbPresetWritable, this.usbMiniLinkAuthorized, this.processingFirmware);
    if (command[3] === 0x34 && !this.usbGainWritable) {
      throw new Error(this.processingWritesSupported
        ? 'USB gain requires a confirmed FIR408 V0113P identity.'
        : 'DSP settings are read-only over USB.');
    }
    const out = Buffer.alloc(OUTPUT_SIZE);
    encodeFrame(command).copy(out, 1);
    const deadline = performance.now() + timeoutMs;

    return new Promise((resolve, reject) => {
      const expire = () => {
        if (this.pending !== pending) return;
        const message = `DSP USB response timed out after ${timeoutMs} ms.`;
        if (optional && pending.writeComplete) {
          this.clearPending();
          reject(new OptionalReadTimeout(message));
        } else {
          // Generic ACKs cannot be associated with a later request.
          this.terminate(new Error(message));
        }
      };
      const pending: PendingRequest = {
        reject, writeComplete: false, timer: setTimeout(expire, timeoutMs),
      };
      this.pending = pending;

      this.io = this.io.then(async () => {
        if (this.pending !== pending) return;
        try {
          if (command[3] === 0x10 || command[3] === 0x13) {
            this.processingFirmware = undefined;
            this.presetFirmware = undefined;
            this.presetWritesConfirmed = false;
            this.miniLinkFirmwareConfirmed = false;
          }
          if (await this.handle.write([...out]) !== OUTPUT_SIZE) throw new Error('Incomplete DSP USB report write.');
          pending.writeComplete = true;
          while (this.pending === pending) {
            const remaining = deadline - performance.now();
            if (remaining <= 0) {
              expire();
              return;
            }
            const report = await this.handle.read(Math.min(Math.ceil(remaining), READ_SLICE_MS));
            if (this.pending !== pending) return;
            if (performance.now() >= deadline) {
              expire();
              return;
            }
            const reply = report && decodeReport(report);
            if (!reply || !matchesReply(command, reply)) continue;
            const verified = command[3] === 0x13 && reply.subarray(4).equals(FIR_IDENTITY);
            if (!accepts(reply) || this.pending !== pending) continue;
            if (command[3] === 0x13) {
              if (this.processingWritesSupported) {
                if (verified) this.processingFirmware = 'FIR408 V0113P';
                else if (reply.subarray(4).equals(CLASSIC_IDENTITY)) this.processingFirmware = 'DSP408 V0104';
              }
              const name = reply.subarray(4).toString('latin1').replace(/^ +|[\x00 ]+$/g, '');
              const mini = isMiniFirmware(name);
              const classic = isCompactClassicFirmware(name) || name === 'DSP408 V0104' || name === 'DSP408 V0104P';
              const identity = reply.subarray(4);
              const exact = identity.equals(Buffer.from(name, 'ascii'));
              const classicPadding = classic && identity.equals(Buffer.from(name + ' ', 'ascii'));
              this.presetWritesConfirmed = (exact || classicPadding) &&
                (mini || classic || name === 'FIR408 V0113P' || name === 'FIR408 V0115P');
              this.presetFirmware = this.presetWritesConfirmed || mini ? name as Firmware : undefined;
              this.miniLinkFirmwareConfirmed = mini && exact;
            }
            this.clearPending();
            resolve(reply);
          }
        } catch (error) {
          this.terminate(error);
        }
      });
    });
  }

  close(): void {
    this.terminate(new Error('DSP USB connection closed.'));
  }

  private readonly abort = () => this.terminate(this.signal?.reason);

  private clearPending(): PendingRequest | undefined {
    const pending = this.pending;
    if (pending) clearTimeout(pending.timer);
    this.pending = undefined;
    return pending;
  }

  private terminate(cause: unknown): void {
    if (this.failure) return;
    this.failure = { cause };
    this.processingFirmware = undefined;
    this.miniLinkFirmwareConfirmed = false;
    this.signal?.removeEventListener('abort', this.abort);
    this.clearPending()?.reject(cause);
    // Let the bounded native read finish before closing or reopening this device.
    const closed = this.io.then(() => this.handle.close()).catch(() => undefined);
    this.onClosing?.(closed);
  }
}
