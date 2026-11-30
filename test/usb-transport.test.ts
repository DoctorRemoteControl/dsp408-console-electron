import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { HIDAsync } from 'node-hid';
import { encodeFrame, isAck, requestCommand } from '../src/protocol.js';
import { listUsbDevices, UsbTransport, type UsbHidHandle } from '../src/usb-transport.js';

const ack = Buffer.from('01000101', 'hex');
const ackFrame = Buffer.from('100201000101100300', 'hex');
const gain = Buffer.from('000104340b9001', 'hex');
const firIdentity = 'FIR408 V0113P';
const readMeters = requestCommand(0x40);
const acceptsMeters = (payload: Buffer) => payload[3] === 0x40;
const meterPayload = Buffer.from('01000140', 'hex');
const descriptor = Buffer.from('05010900a101150025ff19012908954075088102190129089102c0', 'hex');
const skipLinuxFixture = process.platform === 'linux' ? false : 'Uses the Linux sysfs and hidraw backend';

function hidReport(frame: Buffer): Buffer {
  const report = Buffer.alloc(64);
  frame.copy(report);
  return report;
}

function reply(command: number, data: Buffer = Buffer.alloc(0)): Buffer {
  return hidReport(encodeFrame(Buffer.concat([Buffer.from([1, 0, data.length + 1, command]), data])));
}

class TestHandle implements UsbHidHandle {
  readonly outputs: Buffer[] = [];
  readonly inputs: Buffer[] = [];
  closes = 0;
  readFailure: Error | undefined;
  writeResult = 65;

  async write(report: number[]): Promise<number> {
    this.outputs.push(Buffer.from(report));
    return this.writeResult;
  }

  async read(timeoutMs: number): Promise<Buffer> {
    if (this.readFailure) throw this.readFailure;
    const input = this.inputs.shift();
    if (input) return input;
    await delay(timeoutMs);
    return Buffer.alloc(0);
  }

  async close(): Promise<void> {
    this.closes++;
  }
}

test('USB discovery requires exact sysfs identity and descriptor and reports node access', { skip: skipLinuxFixture }, async t => {
  const metadata = new Map([
    ['hidraw0', 'HID_ID=0003:00000168:00000821\nHID_NAME=FIR408\n'],
    ['hidraw1', 'HID_ID=0003:00000168:00000821\n'],
    ['hidraw2', 'HID_ID=0005:00000168:00000821\n'],
    ['hidraw3', 'HID_ID=0003:00000168:00000821\n'],
  ]);
  t.mock.method(fs, 'readdir', async () => [...metadata.keys(), 'hidraw4', 'hidrawbad']);
  t.mock.method(fs, 'readFile', async (path: string, encoding?: string) => {
    const node = path.split('/')[4];
    if (!metadata.has(node)) throw Object.assign(new Error('removed'), { code: 'ENOENT' });
    if (encoding) return metadata.get(node);
    return node === 'hidraw3' ? Buffer.concat([descriptor, Buffer.from([0])]) : descriptor;
  });
  t.mock.method(fs, 'access', async (path: string) => {
    if (path === '/dev/hidraw1') throw Object.assign(new Error('denied'), { code: 'EACCES' });
  });

  const devices = await listUsbDevices();
  assert.deepEqual(devices.map(device => [device.path, device.accessible]), [
    ['/dev/hidraw0', true], ['/dev/hidraw1', false],
  ]);
  assert.equal(devices[0].name, 'FIR408');
});

test('USB open refuses aliases, rechecks the selected descriptor, and reports inaccessible devices', { skip: skipLinuxFixture }, async t => {
  let layout = descriptor;
  let access = true;
  const open = t.mock.method(HIDAsync, 'open', async () => {
    throw new Error('native open must not run');
  });
  t.mock.method(fs, 'readdir', async () => ['hidraw0']);
  t.mock.method(fs, 'readFile', async (_path: string, encoding?: string) =>
    encoding ? 'HID_ID=0003:00000168:00000821\n' : layout);
  t.mock.method(fs, 'access', async () => {
    if (!access) throw Object.assign(new Error('denied'), { code: 'EACCES' });
  });
  t.mock.method(fs, 'lstat', async () => ({ isCharacterDevice: () => true }));
  assert.equal((await listUsbDevices())[0].path, '/dev/hidraw0');

  await assert.rejects(UsbTransport.connect('/dev/./hidraw0'), /supported DSP USB device/i);
  access = false;
  await assert.rejects(UsbTransport.connect('/dev/hidraw0'), { message: 'USB device requires read and write access.' });
  access = true;
  layout = Buffer.alloc(0);
  await assert.rejects(UsbTransport.connect('/dev/hidraw0'), /supported DSP USB device/i);
  assert.equal(open.mock.calls.length, 0);
});

function mockValidInterface(t: TestContext) {
  const path = '/dev/hidraw5';
  t.mock.method(fs, 'readFile', async (_path: string, encoding?: string) =>
    encoding ? 'HID_ID=0003:00000168:00000821\n' : descriptor);
  t.mock.method(fs, 'access', async () => {});
  t.mock.method(fs, 'lstat', async () => ({ isCharacterDevice: () => true, ino: 17, rdev: 23 }));
  t.mock.method(fs, 'realpath', async () => '/sys/devices/usb1/1-4/1-4:1.0/0003:0168:0821.0001');
  return { path, getDeviceInfo: async () => ({ path, vendorId: 0x0168, productId: 0x0821 }) };
}

function nextStep() {
  let proceed!: () => void;
  const reached = new Promise<void>(resolve => { proceed = resolve; });
  return { reached, proceed };
}

test('USB open checks the actual handle identity before any report can be sent', { skip: skipLinuxFixture }, async t => {
  const { path, getDeviceInfo } = mockValidInterface(t);
  const foreign = Object.assign(new TestHandle(), {
    getDeviceInfo: async () => ({ ...await getDeviceInfo(), productId: 0x0822 }),
  });
  const verified = Object.assign(new TestHandle(), { getDeviceInfo });
  const handles = [foreign, verified];
  const open = t.mock.method(HIDAsync, 'open', async () => handles.shift());

  await assert.rejects(UsbTransport.connect(path), /supported DSP USB device/i);
  assert.equal(foreign.closes, 1);
  assert.equal(foreign.outputs.length, 0);

  const transport = await UsbTransport.connect(path);
  assert.deepEqual(open.mock.calls.map(call => call.arguments[0]), [path, path]);
  transport.close();
});

test('USB reopens only after a cancelled native open has physically closed', { skip: skipLinuxFixture, timeout: 1500 }, async t => {
  const { path, getDeviceInfo } = mockValidInterface(t);
  const opening = nextStep();
  const opened = nextStep();
  const closing = nextStep();
  const closed = nextStep();
  const events: string[] = [];
  const firstHandle = Object.assign(new TestHandle(), {
    getDeviceInfo,
    async close() {
      events.push('closing');
      closing.proceed();
      await closed.reached;
      events.push('closed');
    },
  });
  const nextHandle = Object.assign(new TestHandle(), { getDeviceInfo });
  const open = t.mock.method(HIDAsync, 'open', async () => {
    if (events.length > 0) {
      events.push('reopened');
      return nextHandle;
    }
    events.push('opening');
    opening.proceed();
    await opened.reached;
    return firstHandle;
  });

  const controller = new AbortController();
  const reason = new Error('Changed USB device selection');
  const attempt = assert.rejects(UsbTransport.connect(path, controller.signal), error => error === reason);
  await opening.reached;
  controller.abort(reason);
  const reopened = UsbTransport.connect(path);
  await attempt;
  assert.equal(open.mock.calls.length, 1);

  opened.proceed();
  await closing.reached;
  assert.equal(open.mock.calls.length, 1);
  closed.proceed();
  const transport = await reopened;
  transport.close();
  assert.deepEqual(events, ['opening', 'closing', 'closed', 'reopened']);
});

test('USB waits for an in-flight read and close before reopening the node', { skip: skipLinuxFixture, timeout: 1500 }, async t => {
  const { path, getDeviceInfo } = mockValidInterface(t);
  const reading = nextStep();
  const readFinished = nextStep();
  const closing = nextStep();
  const closed = nextStep();
  const first = Object.assign(new TestHandle(), {
    getDeviceInfo,
    async read() {
      reading.proceed();
      await readFinished.reached;
      return reply(0x40);
    },
    async close() {
      closing.proceed();
      await closed.reached;
    },
  });
  const next = Object.assign(new TestHandle(), { getDeviceInfo });
  const handles = [first, next];
  const open = t.mock.method(HIDAsync, 'open', async () => handles.shift());

  const transport = await UsbTransport.connect(path);
  await assert.rejects(UsbTransport.connect(path), /already open/i);
  const request = assert.rejects(transport.request(readMeters, acceptsMeters), /closed/i);
  await reading.reached;
  transport.close();
  await request;

  const reopened = UsbTransport.connect(path);
  assert.equal(open.mock.calls.length, 1);
  readFinished.proceed();
  await closing.reached;
  assert.equal(open.mock.calls.length, 1);
  closed.proceed();
  (await reopened).close();
  assert.equal(open.mock.calls.length, 2);
});

test('USB writes a zero report ID followed by one padded frame', async () => {
  const handle = new TestHandle();
  const transport = new UsbTransport(handle);
  await transport.waitForReady();
  handle.inputs.push(reply(0x40));

  assert.deepEqual(await transport.request(readMeters, acceptsMeters), meterPayload);
  assert.deepEqual(handle.outputs, [
    Buffer.concat([Buffer.from('00100200010140100341', 'hex'), Buffer.alloc(55)]),
  ]);
  transport.close();
});

test('USB reads only the declared frame at the start of each individual report', async () => {
  const handle = new TestHandle();
  const transport = new UsbTransport(handle);
  const meterFrame = Buffer.from('100201000140100341', 'hex');
  const corrupt = hidReport(meterFrame);
  corrupt[8] ^= 0xff;
  const wrongHeader = Buffer.from('100200010140100341', 'hex');
  const malformedTrailer = Buffer.concat([Buffer.from('100201000a', 'hex'), meterFrame, Buffer.alloc(4)]);
  const wrongFirstFrame = Buffer.concat([ackFrame, meterFrame]);
  const validWithResidue = hidReport(meterFrame);
  validWithResidue.fill(0x5a, meterFrame.length);
  handle.inputs.push(meterFrame.subarray(0, 5), meterFrame.subarray(5), corrupt, wrongHeader,
    malformedTrailer, wrongFirstFrame, Buffer.alloc(65), validWithResidue);

  assert.deepEqual(await transport.request(readMeters, () => true), meterPayload);
  assert.deepEqual(handle.inputs, []);
  transport.close();
});

test('USB rejects an overlapping request without interrupting the first one', async () => {
  const handle = new TestHandle();
  const transport = new UsbTransport(handle);
  const first = transport.request(readMeters, acceptsMeters);
  await assert.rejects(transport.request(readMeters, acceptsMeters), /pending/i);

  handle.inputs.push(reply(0x40));
  assert.deepEqual(await first, meterPayload);
  assert.equal(handle.outputs.length, 1);
  transport.close();
});

test('a required USB timeout makes a late ACK unusable in the timed-out session', async () => {
  const handle = new TestHandle();
  const transport = new UsbTransport(handle);
  handle.inputs.push(reply(0x13, Buffer.from(firIdentity)));
  await transport.request(requestCommand(0x13), () => true);
  await assert.rejects(transport.request(gain, isAck, 25), /timed out/i);
  handle.inputs.push(hidReport(ackFrame));

  await assert.rejects(transport.request(gain, isAck), /timed out/i);
  assert.equal(handle.outputs.length, 2);
  await delay(30);
  assert.equal(handle.closes, 1);
});

test('a late optional system response cannot fulfill the next block request', async () => {
  const handle = new TestHandle();
  const transport = new UsbTransport(handle);
  await transport.optionalStartupRead(requestCommand(0x2c), () => true, 25);
  handle.inputs.push(reply(0x2c, Buffer.alloc(7)), reply(0x24, Buffer.from([9, ...Buffer.alloc(50)])),
    reply(0x24, Buffer.from([10, ...Buffer.alloc(50)])));

  assert.equal((await transport.request(requestCommand(0x27, [10]), () => true))[4], 10);
  await assert.rejects(transport.optionalStartupRead(readMeters, acceptsMeters, 25), /startup read/i);
  assert.equal(handle.outputs.length, 2);
  assert.equal(handle.closes, 0);
  transport.close();
});

test('USB blocks unverified writes before sending and clears the gain gate on a new handshake', async () => {
  const handle = new TestHandle();
  const transport = new UsbTransport(handle);
  await assert.rejects(transport.request(gain, isAck), /confirmed FIR408 V0113P/i);
  assert.equal(handle.outputs.length, 0);

  handle.inputs.push(reply(0x13, Buffer.from(firIdentity)));
  await transport.request(requestCommand(0x13), () => true);
  for (const invalid of [
    requestCommand(0x31, [11, 0x2c, 1, 20]),
    requestCommand(0x32, [11, 0xaa, 0, 10, 37]),
    requestCommand(0x31, [4, 45, 1, 20, 36]),
    requestCommand(0x31, [3, 44, 1, 20, 36]),
    requestCommand(0x32, [12, 44, 1, 20, 36]),
    requestCommand(0x32, [11, 44, 1, 21, 36]),
    requestCommand(0x31, [11, 44, 1, 20, 36, 0]),
    requestCommand(0x33, [11, 9, 120, 0, 170, 0, 21, 0, 1]),
    requestCommand(0x35, [11, 1]),
    requestCommand(0x36, [11, 1]),
    requestCommand(0x38, [11, 6, 0]),
    requestCommand(0x3a, [11, 9]),
    requestCommand(0x30, [11, 15, 0, 0xe6, 3, 0xb7, 0x0b, 12, 0, 20, 0]),
    requestCommand(0x30, [3, 15, 0, 0xe6, 3, 0xb7, 0x0b, 12, 0, 20, 0, 0xaa, 0, 0xa6, 255]),
    requestCommand(0x3d, [11, ...Buffer.from('Mixer\x00\x00\x00')]),
    requestCommand(0x3e, [4, 0xe6, 3, 0xb7, 0x0b, 0xe6, 3, 20, 0]),
    requestCommand(0x3f, [11, 9, 0, 99, 0, 4, 0, 180, 0]),
    requestCommand(0x3f, [11, 16, 0, 9, 0, 99, 0, 4, 0, 180, 0]),
    requestCommand(0x41, [11, 3, 0x18, 1]),
    requestCommand(0x4b, [4, 3, 0, 0xaa, 0, 0xaa, 0, 0, 0]),
    requestCommand(0x4c, [11, 2]),
    requestCommand(0x4c, [3, 1]),
    requestCommand(0x4c, [4]),
    requestCommand(0x4c, [4, 0, 0]),
    requestCommand(0x34, [12, 0, 0]),
    requestCommand(0x34, [11, 0x91, 1]),
    requestCommand(0x34, [11, 0]),
    requestCommand(0x12, [0]),
    requestCommand(0x14, [0]),
    requestCommand(0x20, [20]),
    requestCommand(0x21, [0]),
    requestCommand(0x22, [0]),
    requestCommand(0x26, [...Buffer.from('              ')]),
    requestCommand(0x29, [19]),
    requestCommand(0x27, [32]),
    Buffer.from('01010140', 'hex'),
    Buffer.from('00010240', 'hex'),
  ]) {
    await assert.rejects(transport.request(invalid, () => true));
  }
  assert.equal(handle.outputs.length, 1);

  handle.inputs.push(reply(1, Buffer.from([0xff])), hidReport(ackFrame));
  assert.deepEqual(await transport.request(gain, () => true), ack);
  assert.deepEqual(handle.outputs[1].subarray(1, 13), Buffer.from('1002000104340b90011003aa', 'hex'));

  handle.inputs.push(reply(0x10, Buffer.from([0x33])));
  await transport.request(requestCommand(0x10), () => true);
  await assert.rejects(transport.request(gain, isAck), /confirmed FIR408 V0113P/i);
  transport.close();
});

test('other or nonexact firmware identities do not enable USB gain writes', async () => {
  for (const identity of ['DSP408 V0104', 'DSP408 V0104P', firIdentity + ' ']) {
    const handle = new TestHandle();
    const transport = new UsbTransport(handle);
    handle.inputs.push(reply(0x13, Buffer.from(identity)));
    await transport.request(requestCommand(0x13), () => true);

    await assert.rejects(transport.request(gain, isAck), /confirmed FIR408 V0113P/i);
    assert.equal(handle.outputs.length, 1);
    transport.close();
  }
});

test('USB abort rejects an active request and closes the physical handle once', async () => {
  const handle = new TestHandle();
  const controller = new AbortController();
  const transport = new UsbTransport(handle, controller.signal);
  const reason = new Error('USB closed by test');
  const rejected = assert.rejects(transport.request(readMeters, acceptsMeters), error => error === reason);
  await delay(5);
  controller.abort(reason);
  transport.close();

  await rejected;
  await assert.rejects(transport.waitForReady(), error => error === reason);
  await delay(30);
  assert.equal(handle.outputs.length, 1);
  assert.equal(handle.closes, 1);
});

test('a short USB write and a read failure are terminal', async () => {
  const short = new TestHandle();
  short.writeResult = 64;
  const shortTransport = new UsbTransport(short);
  await assert.rejects(shortTransport.request(readMeters, acceptsMeters), /write/i);
  await assert.rejects(shortTransport.waitForReady(), /write/i);

  const unplugged = new TestHandle();
  unplugged.readFailure = new Error('device unplugged');
  const transport = new UsbTransport(unplugged);
  await assert.rejects(transport.optionalStartupRead(requestCommand(0x2c), () => true, 25), /unplugged/i);
  await assert.rejects(transport.waitForReady(), /unplugged/i);
});

test('read-only USB rejects a gain report even after the exact FIR408 identity', async t => {
  const handle = new TestHandle();
  const transport = new UsbTransport(handle, undefined, false);
  t.after(() => transport.close());
  handle.inputs.push(reply(0x13, Buffer.from(firIdentity, 'ascii')));
  await transport.request(requestCommand(0x13), () => true);

  assert.equal(transport.usbGainWritable, false);
  await assert.rejects(transport.request(gain, isAck), /read-only/);
  assert.equal(handle.outputs.length, 1);
});

test('processing writes require an exact USB identity and the correctly sized firmware record on either HID backend', async () => {
  const handle = new TestHandle();
  const transport = new UsbTransport(handle, undefined, true, 'usb:fixture');
  const valid = requestCommand(0x33, [11, 8, 120, 0, 170, 0, 21, 0, 1]);
  for (const id of ['FIR408 V0113P ', 'DSP408 V0104', 'DSP408 V0104P', 'FIR408 V0115P', '4x4MINI V010']) {
    handle.inputs.push(reply(0x13, Buffer.from(id)));
    await transport.request(requestCommand(0x13), () => true);
    const before = handle.outputs.length;
    for (const packet of [valid, requestCommand(0x32, [4, 44, 1, 20, 36]), requestCommand(0x4c, [4, 1])]) {
      await assert.rejects(transport.request(packet, isAck), /unsupported/i);
    }
    assert.equal(handle.outputs.length, before);
  }
  for (const id of ['FIR408 V0113P', 'DSP408 V0104 ']) {
    handle.inputs.push(reply(0x13, Buffer.from(id)));
    await transport.request(requestCommand(0x13), () => true);
    assert.equal(transport.usbGainWritable, id === firIdentity);
    const before = handle.outputs.length;
    if (id !== firIdentity) {
      for (const packet of [requestCommand(0x31, [11, 44, 1, 20, 36]), requestCommand(0x4c, [11, 1])]) {
        await assert.rejects(transport.request(packet, isAck), /unsupported/i);
      }
    }
    for (const bytes of [
      [0x33, 3, 8, 120, 0, 170, 0, 21, 0, 1], [0x33, 11, 8, 255, 0, 170, 0, 21, 0, 1],
      [0x33, 11, 8, 120, 0, 170, 0, 21, 0, 2], [0x3e, 3, 1, 0, 1, 0, 9, 0, 20, 0],
      [0x3f, 3, 9, 0, 99, 0, 4, 0, 180, 0], [0x30, 4, 15, 0, 9, 0, 99, 0, 4, 0, 180, 0, 0xaa, 0, 0xa6, 9],
    ]) await assert.rejects(transport.request(requestCommand(bytes[0], bytes.slice(1)), isAck));
    assert.equal(handle.outputs.length, before);
    handle.inputs.push(hidReport(ackFrame));
    assert.deepEqual(await transport.request(valid, isAck), ack);
    handle.inputs.push(reply(0x10, Buffer.from([0x33])));
    await transport.request(requestCommand(0x10), () => true);
    await assert.rejects(transport.request(valid, isAck), /unsupported/i);
  }
  transport.close();
});
