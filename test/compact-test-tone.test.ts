import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame, readBlockReply } from '../src/protocol.js';
import { simulatedDsp } from './simulated-dsp.js';

type ToneFirmware = `DSP${204 | 206} V0104${'' | 'P'}` | 'DSP408 V0104';
type Anomaly = 'ack-malformed' | 'ack-missing' | 'readback-short' | 'readback-missing' | 'readback-wrong-block' | 'source-mismatch' | 'selector-mismatch';

async function tonePeer(firmware: ToneFirmware, initialSource: number, initialSelector: number, anomaly?: Anomaly) {
  const [block, size, offset] = firmware === 'DSP408 V0104' ? [0x1c, 48, 36]
    : firmware.startsWith('DSP204') ? [0x0e, 24, 12] : [0x12, 28, 16];
  const config = Buffer.alloc(block * 50 + size);
  if (firmware === 'DSP408 V0104') {
    // Native firmware block 0x1C with analog input and selector 0.
    Buffer.from('180100000000800000000000000000000000000000000000000000000000000000000000000000000000000000000000', 'hex')
      .copy(config, block * 50);
  }
  const setTone = (source: number, selector: number) => {
    config.writeUInt16LE(source, block * 50 + offset);
    config.writeUInt16LE(selector, block * 50 + offset + 2);
  };
  setTone(initialSource, initialSelector);
  const traffic: number[][] = [];
  let written = false;
  let inspectPending: (() => void) | undefined;
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    if (request[3] === 0x27) {
      const index = request[4];
      const data = config.subarray(index * 50, (index + 1) * 50);
      const affected = written && index === block;
      const content = affected && anomaly === 'readback-short' ? data.subarray(0, -1) : data;
      if (index === block) traffic.push([...request]);
      if (affected && anomaly === 'readback-missing') return null;
      const echoed = affected && anomaly === 'readback-wrong-block' ? index - 1 : index;
      return encodeFrame(Buffer.concat([Buffer.from([1, 0, content.length + 2, 0x24, echoed]), content]));
    }
    if (request[3] === 0x39) {
      traffic.push([...request]);
      inspectPending?.();
      written = true;
      setTone(anomaly === 'source-mismatch' ? 0x0100 | request[4] : request[4],
        anomaly === 'selector-mismatch' ? 0x0100 | request[5] : request[5]);
      if (anomaly === 'ack-missing') return null;
      return encodeFrame(anomaly === 'ack-malformed' ? Buffer.from([1, 0, 2, 1, 5]) : Buffer.from([1, 0, 1, 1]));
    }
    return response;
  });
  return { ...peer, traffic, block, setTone, onWrite: (callback: () => void) => { inspectPending = callback; } };
}

for (const firmware of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P', 'DSP408 V0104'] as const) {
  test(`${firmware}: test tone reads the short tail and verifies all four sources`, async t => {
    const peer = await tonePeer(firmware, 0, 2);
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });
    await controller.connect(peer.target);
    assert.equal(controller.getSnapshot().testTone, null);
    peer.traffic.length = 0;
    const read = await controller.getTestTone();
    assert.deepEqual(read.testTone, {
      sourceRaw: 0, sineSelectorRaw: 2, sineFrequencyHz: 31.5,
      sineFrequenciesHz: [20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630,
        800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000],
    });
    const tailRead = [0, 1, 2, 0x27, peer.block];
    assert.deepEqual(peer.traffic, [tailRead]);
    peer.traffic.length = 0;

    peer.setTone(0, 17); // A source-only edit retains the device's current selector.
    for (const source of [1, 2, 3, 0] as const) {
      const current = (await controller.setTestToneSource(source)).testTone;
      assert.equal(current?.sourceRaw, source);
      assert.equal(current?.sineSelectorRaw, 17);
      assert.equal(current?.sineFrequencyHz, 1000);
    }
    assert.deepEqual(peer.traffic, [1, 2, 3, 0].flatMap(source =>
      [tailRead, [0, 1, 3, 0x39, source, 17], tailRead]));

    peer.traffic.length = 0;
    const sine = (await controller.setTestToneSine(30)).testTone;
    assert.equal(sine?.sourceRaw, 3);
    assert.equal(sine?.sineSelectorRaw, 30);
    assert.equal(sine?.sineFrequencyHz, 20000);
    assert.deepEqual(peer.traffic, [[0, 1, 3, 0x39, 3, 30], tailRead]);
  });
}

test('DSP408 V0104 preserves raw words, rejects an invalid selector for source-only noise and recovers analog', async t => {
  const peer = await tonePeer('DSP408 V0104', 0x0103, 0x011e);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  const before = (await controller.getTestTone()).testTone;
  assert.equal(before?.sourceRaw, 0x0103);
  assert.equal(before?.sineSelectorRaw, 0x011e);
  assert.equal(before?.sineFrequencyHz, null);

  await assert.rejects(controller.setTestToneSource(1), /outside the known range/i);
  assert.equal(controller.getSnapshot().phase, 'connected');
  assert.equal(controller.getSnapshot().testTone?.sineSelectorRaw, 0x011e);
  assert.ok(peer.traffic.every(request => request[3] === 0x27));

  const analog = (await controller.setTestToneSource(0)).testTone;
  assert.equal(analog?.sourceRaw, 0);
  assert.equal(analog?.sineSelectorRaw, 0);
  assert.deepEqual(peer.traffic.filter(request => request[3] === 0x39), [[0, 1, 3, 0x39, 0, 0]]);
  peer.setTone(0, 0xffff);
  assert.equal((await controller.setTestToneSine(2)).testTone?.sineFrequencyHz, 31.5);
});

test('invalid source and explicit selector are rejected before any tone traffic', async t => {
  const peer = await tonePeer('DSP206 V0104', 0, 2);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  for (const selector of [-1, 31, 2.5, NaN]) await assert.rejects(controller.setTestToneSine(selector), /selector/i);
  await assert.rejects(Reflect.apply(controller.setTestToneSource, controller, [4]), /source/i);
  assert.deepEqual(peer.traffic, []);
});

for (const anomaly of [
  'ack-malformed', 'ack-missing', 'readback-short', 'readback-missing',
  'readback-wrong-block', 'source-mismatch', 'selector-mismatch',
] as const) {
  for (const firmware of ['DSP206 V0104P', 'DSP408 V0104'] as const) {
    test(`${firmware} clears confirmed test tone and sends the write once after ${anomaly}`, async t => {
      const peer = await tonePeer(firmware, 0, 15, anomaly);
      const controller = new DesktopController();
      t.after(async () => { controller.disconnect(); await peer.close(); });
      await controller.connect(peer.target);
      assert.equal((await controller.getTestTone()).testTone?.sineSelectorRaw, 15);
      let observedWhileWriting;
      peer.onWrite(() => { observedWhileWriting = controller.getSnapshot().testTone; });
      peer.traffic.length = 0;
      await assert.rejects(controller.setTestToneSine(30), /acknowledge|read back|could not be verified/i);
      assert.equal(observedWhileWriting, null);
      assert.equal(controller.getSnapshot().phase, 'error');
      assert.equal(controller.getSnapshot().testTone, null);
      const write = [0, 1, 3, 0x39, 3, 30];
      const read = [0, 1, 2, 0x27, peer.block];
      assert.deepEqual(peer.traffic, anomaly.startsWith('ack-') ? [write] : [write, read]);
      await assert.rejects(controller.setTestToneSource(0), /connect a DSP/i);
    });
  }
}

test('FIR408 V0113P has no test-tone read or write on LAN', async t => {
  const peer = await simulatedDsp('FIR408 V0113P');
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  assert.equal(controller.getSnapshot().testTone, null);
  const before = peer.requests.length;
  await assert.rejects(controller.getTestTone(), /requires/i);
  await assert.rejects(controller.setTestToneSource(1), /requires/i);
  await assert.rejects(controller.setTestToneSine(3), /requires/i);
  assert.ok(peer.requests.slice(before).every(request => request[3] === 0x40));
});

test('the test-tone workflow refuses compact firmware over USB', async t => {
  const firmware = 'DSP204 V0104P';
  const requests: number[] = [];
  const controller = new DesktopController(async () => ({
    async request(request, accepts) {
      const command = request[3];
      requests.push(command);
      let response: Buffer;
      if (command === 0x27) {
        const index = request[4];
        const count = index === 14 ? 24 : 50;
        response = Buffer.from([1, 0, count + 2, 0x24, index, ...Buffer.alloc(count)]);
        readBlockReply(response, firmware, index);
      } else {
        const data = command === 0x13 ? Buffer.from(firmware) : Buffer.alloc(command === 0x10 ? 1 : 38);
        response = Buffer.from([1, 0, data.length + 1, command, ...data]);
      }
      assert.ok(accepts(response));
      return response;
    },
    async optionalStartupRead() {},
    async waitForReady() {},
    close() {},
  }));
  t.after(() => controller.disconnect());
  await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.equal(controller.getSnapshot().testTone, null);
  await assert.rejects(controller.getTestTone(), /read-only|requires/i);
  await assert.rejects(controller.setTestToneSource(0), /read-only|requires/i);
  await assert.rejects(controller.setTestToneSine(5), /read-only|requires/i);
  assert.ok(requests.every(command => command !== 0x39));
});
