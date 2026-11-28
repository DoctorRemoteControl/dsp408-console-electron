import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { WindowsHid, type WindowsHidApi } from '../src/windows-hid.js';

const nativePath = '\\\\?\\hid#vid_0168&pid_0821#fixture#{00000000-0000-0000-0000-000000000000}';
const selector = 'hid:376d5e47998a991986857b61b2f6e8b75ebc9bff865e9ea1adab22fdd001934c';
const descriptor = Buffer.from('05010900a101150025ff19012908954075088102190129089102c0', 'hex');
const splitDescriptor = Buffer.from('05010900a101750895208102810295109102910291029102c0', 'hex');
const handle = 40n;
const opened = 50n;

const device = {
  path: nativePath,
  vendorId: 0x0168,
  productId: 0x0821,
  productName: 'Musicrown DSP',
  usagePage: 1,
  usage: 0,
  next: null,
};

type NativeInfo = ReturnType<WindowsHidApi['decodeInfo']>;

function fakeHid(entries: NativeInfo[] = [device]) {
  const addresses = new Map(entries.map((entry, index) => [BigInt(index + 1), {
    ...entry, next: index + 1 < entries.length ? BigInt(index + 2) : null,
  }]));
  addresses.set(opened, device);
  const freed: bigint[] = [];
  const paths: string[] = [];
  const closed: bigint[] = [];
  const writes: Buffer[] = [];
  let listingLive = false;
  const api: WindowsHidApi = {
    async enumerate(vendor, product) {
      assert.equal(vendor, 0x0168);
      assert.equal(product, 0x0821);
      assert.equal(listingLive, false);
      listingLive = entries.length > 0;
      return listingLive ? 1n : null;
    },
    decodeInfo(pointer) {
      assert(pointer === opened || listingLive, 'enumeration pointers must remain live during decoding');
      return addresses.get(pointer)!;
    },
    freeEnumeration(pointer) {
      assert.equal(listingLive, true);
      listingLive = false;
      freed.push(pointer);
    },
    async openPath(path) {
      assert.equal(listingLive, false);
      paths.push(path);
      return handle;
    },
    getDeviceInfo(pointer) {
      assert.equal(pointer, handle);
      return opened;
    },
    async getReportDescriptor(pointer, buffer, size) {
      assert.equal(pointer, handle);
      assert.equal(size, 4096);
      return descriptor.copy(buffer);
    },
    async write(pointer, report, length) {
      assert.equal(pointer, handle);
      assert.equal(length, 65);
      writes.push(Buffer.from(report));
      return length;
    },
    async read(pointer, buffer, length, timeout) {
      assert.equal(pointer, handle);
      assert.equal(length, 65);
      assert.equal(timeout, 25);
      return Buffer.from('10020100', 'hex').copy(buffer);
    },
    async close(pointer) {
      closed.push(pointer);
    },
  };
  return { api, hid: new WindowsHid(api), addresses, freed, paths, closed, writes };
}

test('Windows USB discovery exposes a stable opaque selector for each matching interface', async () => {
  const { hid, freed, paths } = fakeHid([
    { ...device, path: nativePath.toUpperCase() },
    device,
    { ...device, usage: 6 },
    { ...device, usagePage: 2 },
    { ...device, vendorId: 1 },
    { ...device, productId: 1 },
    { ...device, path: nativePath.replace('hid#', 'bth#') },
    { ...device, path: nativePath.replace('0821#', '08211#') },
    { ...device, path: null },
  ]);

  assert.deepEqual(await hid.listDevices(), [{ path: selector, name: 'Musicrown DSP', accessible: true }]);
  assert.deepEqual(freed, [1n]);
  assert.deepEqual(paths, []);
});

test('Windows USB discovery frees the enumeration if decoding an entry fails', async () => {
  const { api, hid, freed } = fakeHid();
  api.decodeInfo = () => { throw new Error('invalid native record'); };
  await assert.rejects(hid.listDevices(), /invalid native record/);
  assert.deepEqual(freed, [1n]);
});

test('Windows USB open accepts only a fresh discovered selector and opens the original HID path', async () => {
  const { hid, addresses, freed, paths } = fakeHid([{ ...device, path: nativePath.toUpperCase() }]);
  await assert.rejects(hid.open(nativePath), /supported DSP USB device/);
  assert.deepEqual(freed, []);

  assert.equal((await hid.listDevices())[0].path, selector);
  addresses.set(1n, { ...device, usage: 6 });
  await assert.rejects(hid.open(selector), /unavailable/);
  assert.deepEqual(paths, []);

  addresses.set(1n, { ...device, path: nativePath.toUpperCase() });
  const openedHandle = await hid.open(selector.toUpperCase());
  assert.deepEqual(paths, [nativePath.toUpperCase()]);
  await openedHandle.close();
});

test('Windows USB open closes the native handle when its identity differs from the enumeration', async () => {
  const { api, hid, addresses, closed } = fakeHid();
  for (const entry of [
    { ...device, path: nativePath.replace('fixture', 'replacement') },
    { ...device, vendorId: 0x1680 },
    { ...device, productId: 0x0822 },
    { ...device, usagePage: 2 },
    { ...device, usage: 1 },
  ]) {
    addresses.set(opened, entry);
    await assert.rejects(hid.open(selector), /unavailable/);
  }
  api.getDeviceInfo = () => null;
  await assert.rejects(hid.open(selector), /unavailable/);
  assert.deepEqual(closed, Array<bigint>(6).fill(handle));
});

test('Windows USB accepts an equivalent reconstructed report layout and preserves the report bytes', async () => {
  const { api, hid, writes, closed } = fakeHid();
  api.getReportDescriptor = async (_pointer, buffer) => splitDescriptor.copy(buffer);
  const deviceHandle = await hid.open(selector);
  const command = [0, 0x10, 2, ...Array<number>(62).fill(0)];
  assert.equal(await deviceHandle.write(command), 65);
  assert.deepEqual(writes, [Buffer.from(command)]);
  assert.deepEqual(await deviceHandle.read(25), Buffer.from('10020100', 'hex'));
  api.read = async () => 0;
  assert.equal(await deviceHandle.read(25), undefined);
  api.read = async () => 65;
  await assert.rejects(deviceHandle.read(25), /read failed/);
  await deviceHandle.close();
  await deviceHandle.close();
  assert.deepEqual(closed, [handle]);
});

test('Windows USB rejects unsupported report layouts and releases the native handle', async () => {
  const { api, hid, closed } = fakeHid();
  for (const hex of [
    '05010900a10185017508954081029102c0', // Numbered report.
    '05010900a1017508953f81029102c0', // 63-byte reports.
    '05010900a10175089540810291408102c0', // Additional input item.
    '05010900a101750895', // Truncated item.
    'fe00007508954081029102', // Long item.
    'a47508954081029102b4', // Global state stack.
    '7508954081029102b102', // Feature report.
    '77ffffffff954081029102', // Unsigned overflow in a report size.
  ]) {
    api.getReportDescriptor = async (_pointer, buffer) => Buffer.from(hex, 'hex').copy(buffer);
    await assert.rejects(hid.open(selector), /unnumbered 64-byte reports/);
  }
  api.getReportDescriptor = async () => -1;
  await assert.rejects(hid.open(selector), /unnumbered 64-byte reports/);
  api.getReportDescriptor = async () => { throw new Error('descriptor call failed'); };
  await assert.rejects(hid.open(selector), /descriptor call failed/);
  assert.deepEqual(closed, Array<bigint>(10).fill(handle));
});

test('Windows USB close waits for an in-flight native read and prevents subsequent I/O', async () => {
  const { api, hid, closed } = fakeHid();
  const deviceHandle = await hid.open(selector);
  let finishRead!: (count: number) => void;
  api.read = () => new Promise(resolve => { finishRead = resolve; });
  const pending = deviceHandle.read(25);
  await setImmediate();

  const closing = deviceHandle.close();
  await setImmediate();
  assert.deepEqual(closed, []);
  await assert.rejects(deviceHandle.read(25), /connection closed/);
  finishRead(0);
  assert.equal(await pending, undefined);
  await closing;
  assert.deepEqual(closed, [handle]);
});
