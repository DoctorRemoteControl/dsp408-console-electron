import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import { simulatedDsp } from './simulated-dsp.js';

// Addressed reply captured from the emulated vendor DSP408 V0104P image (sine, selector 17).
const nativeReply = Buffer.from(
  '010032241c180100000000800000000000000000000000000000000000000000000000000000000000030011000000000000000000',
  'hex',
);

test('DSP408 V0104P refreshes the stored source and frequency with one addressed LAN read', async t => {
  const payload = Buffer.from(nativeReply);
  const peer = await simulatedDsp('DSP408 V0104P', 'normal', (request, response) =>
    request[3] === 0x27 && request[4] === 0x1c ? encodeFrame(payload) : response);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  assert.equal((await controller.connect(peer.target)).testTone, null);

  const first = peer.requests.length;
  const sine = (await controller.getTestTone()).testTone;
  assert.equal(sine?.sourceRaw, 3);
  assert.equal(sine?.sineSelectorRaw, 17);
  assert.equal(sine?.sineFrequencyHz, 1000);

  payload.writeUInt16LE(0, 5 + 36);
  payload.writeUInt16LE(30, 5 + 38);
  const analog = (await controller.getTestTone()).testTone;
  assert.equal(analog?.sourceRaw, 0);
  assert.equal(analog?.sineSelectorRaw, 30);
  assert.equal(analog?.sineFrequencyHz, 20000);

  payload.writeUInt16LE(0x0103, 5 + 36);
  payload.writeUInt16LE(0x011e, 5 + 38);
  const unknown = (await controller.getTestTone()).testTone;
  assert.equal(unknown?.sourceRaw, 0x0103);
  assert.equal(unknown?.sineSelectorRaw, 0x011e);
  assert.equal(unknown?.sineFrequencyHz, null);

  for (const source of [0, 1, 2, 3] as const) {
    await assert.rejects(controller.setTestToneSource(source), /read-only/i);
  }
  await assert.rejects(controller.setTestToneSine(17), /read-only/i);
  assert.deepEqual(peer.requests.slice(first).filter(request => request[3] !== 0x40).map(request => [...request]),
    Array.from({ length: 3 }, () => [0, 1, 2, 0x27, 0x1c]));
  assert.ok(peer.requests.every(request => request[3] !== 0x39));
  assert.equal(controller.getSnapshot().phase, 'connected');
});

for (const anomaly of ['short block', 'oversized block', 'wrong selector', 'wrong command'] as const) {
  test(`DSP408 V0104P rejects a malformed test-tone reply (${anomaly})`, async t => {
    let malformed = false;
    const peer = await simulatedDsp('DSP408 V0104P', 'normal', (request, response) => {
      if (request[3] !== 0x27 || request[4] !== 0x1c) return response;
      if (!malformed) return encodeFrame(nativeReply);
      let payload: Buffer<ArrayBufferLike> = Buffer.from(nativeReply);
      if (anomaly === 'short block') payload = payload.subarray(0, -1);
      if (anomaly === 'oversized block') payload = Buffer.concat([payload, Buffer.from([0])]);
      if (anomaly === 'wrong selector') payload[4] = 0x1b;
      if (anomaly === 'wrong command') payload[3] = 0x27;
      payload[2] = payload.length - 3;
      return encodeFrame(payload);
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });
    await controller.connect(peer.target);
    assert.equal((await controller.getTestTone()).testTone?.sineFrequencyHz, 1000);
    malformed = true;
    await assert.rejects(controller.getTestTone(), /test tone could not be read/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(controller.getSnapshot().testTone, null);
    assert.ok(peer.requests.every(request => request[3] !== 0x39));
  });
}

test('an unknown DSP408 V0104P suffix does not enable test-tone reads', async t => {
  const identity = Buffer.from('DSP408 V0104PX');
  const peer = await simulatedDsp('DSP408 V0104P', 'normal', (request, response) =>
    request[3] === 0x13 ? encodeFrame(Buffer.concat([Buffer.from([1, 0, identity.length + 1, 0x13]), identity])) : response);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await assert.rejects(controller.connect(peer.target), /unsupported DSP firmware/i);
  await assert.rejects(controller.getTestTone(), /connect a DSP/i);
  assert.deepEqual(peer.requests.map(request => request[3]), [0x10, 0x13]);
});
