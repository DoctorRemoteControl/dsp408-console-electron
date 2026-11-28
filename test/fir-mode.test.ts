import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const fir = 'FIR408 V0113P';
const out1 = 4;
const out8 = 11;
const modeLocations = [[11, 36], [13, 44], [16, 2], [18, 10], [20, 18], [22, 26], [24, 34], [26, 42]];
const initialModes = [1, 0, 1, 0, 2, 1, 255, 0];

async function fixture(t: TestContext, firmware: Firmware = fir, behavior: 'normal' | 'bad-ack' | 'mismatch' | 'missing-readback' = 'normal') {
  const rawModes = [...initialModes];
  let out7Gain = 280;
  let wrote = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    const [command, selector, target] = request.subarray(3);
    if (command === 0x4c) {
      rawModes[selector - out1] = behavior === 'mismatch' ? 0xff : target;
      wrote = true;
      if (behavior === 'bad-ack') return encodeFrame(Buffer.from([1, 0, 2, 1, 0]));
    }
    if (!response || command !== 0x27 || firmware !== fir) return response;
    if (wrote && behavior === 'missing-readback' && selector === 26) return null;
    const payload = Buffer.from(response.subarray(2, -3));
    for (const [output, [block, offset]] of modeLocations.entries()) {
      if (selector === block) payload[5 + offset] = rawModes[output];
    }
    if (selector === 26) payload.writeUInt16LE(out7Gain, 5 + 16);
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const connected = await controller.connect(peer.target);
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => request.toString('hex'));
  return { connected, controller, requests: peer.requests, commands, rawModes, setOut7Gain: (gain: number) => { out7Gain = gain; } };
}

test('V0113P publishes all eight output modes from existing startup blocks and maps unknown selectors to null', async t => {
  const { connected, controller, requests } = await fixture(t);
  assert.equal(requests.length, 70);
  assert.deepEqual(requests.filter(request => request[3] === 0x27).map(request => request[4]),
    Array.from({ length: 32 }, (_, index) => index));
  assert.ok(connected.channels.slice(0, out1).every(channel => !Object.hasOwn(channel, 'firMode')));
  assert.deepEqual(connected.channels.slice(out1).map(channel => channel.firMode),
    ['fir', 'iir', 'fir', 'iir', null, 'fir', null, 'iir']);
  assert.ok(controller.disconnect().channels.every(channel => !Object.hasOwn(channel, 'firMode')));
});

test('FIR/IIR commands use the selected output index and only its mode byte for verification', async t => {
  const { connected, controller, requests, commands, setOut7Gain } = await fixture(t);
  assert.equal(connected.channels[10].gainDb, 0);
  setOut7Gain(270);
  const start = requests.length;
  const first = await controller.setFirMode(out1, 'iir', 'fir');
  assert.equal(first.status, 'verified');
  assert.equal(first.snapshot.channels[out1].firMode, 'iir');
  const last = await controller.setFirMode(out8, 'fir', 'iir');
  assert.equal(last.status, 'verified');
  assert.equal(last.snapshot.channels[out8].firMode, 'fir');
  assert.equal(last.snapshot.channels[10].gainDb, 0);
  assert.equal(last.snapshot.channels[out1].firMode, 'iir');
  assert.equal(controller.getSnapshot().channels[out8].firMode, 'fir');
  assert.deepEqual(commands(start), [
    '000102270b', '0001034c0400', '000102270b',
    '000102271a', '0001034c0b01', '000102271a',
  ]);
});

test('an externally changed mode returns the actual selector, including an unknown selector, without a write', async t => {
  const { controller, requests, commands, rawModes } = await fixture(t);
  rawModes[7] = 1;
  const start = requests.length;
  const changed = await controller.setFirMode(out8, 'fir', 'iir');
  assert.equal(changed.status, 'stale');
  assert.equal(changed.snapshot.channels[out8].firMode, 'fir');
  rawModes[7] = 0x80;
  const unknown = await controller.setFirMode(out8, 'iir', 'fir');
  assert.equal(unknown.status, 'stale');
  assert.equal(unknown.snapshot.channels[out8].firMode, null);
  assert.equal(controller.getSnapshot().channels[out8].firMode, null);
  assert.deepEqual(commands(start), ['000102271a', '000102271a']);
});

test('queued FIR/IIR changes perform their stale checks in order', async t => {
  const { controller, requests, commands } = await fixture(t);
  const start = requests.length;
  const [first, second] = await Promise.all([
    controller.setFirMode(out8, 'fir', 'iir'),
    controller.setFirMode(out8, 'fir', 'iir'),
  ]);
  assert.equal(first.status, 'verified');
  assert.equal(second.status, 'stale');
  assert.equal(second.snapshot.channels[out8].firMode, 'fir');
  assert.deepEqual(commands(start), ['000102271a', '0001034c0b01', '000102271a', '000102271a']);
});

test('an exact ACK with a different mode byte returns mismatch and publishes the actual unknown mode', async t => {
  const { controller, requests, commands } = await fixture(t, fir, 'mismatch');
  const start = requests.length;
  const result = await controller.setFirMode(out8, 'fir', 'iir');
  assert.equal(result.status, 'mismatch');
  assert.equal(result.snapshot.channels[out8].firMode, null);
  assert.equal(result.snapshot.phase, 'connected');
  assert.deepEqual(commands(start), ['000102271a', '0001034c0b01', '000102271a']);
});

for (const behavior of ['bad-ack', 'missing-readback'] as const) {
  test(`FIR/IIR ${behavior} closes the session without replaying the write`, async t => {
    const { controller, requests, commands } = await fixture(t, fir, behavior);
    const start = requests.length;
    await assert.rejects(controller.setFirMode(out8, 'fir', 'iir'),
      behavior === 'bad-ack' ? /did not acknowledge/i : /could not be read back/i);
    const stopped = controller.getSnapshot();
    assert.equal(stopped.phase, 'error');
    assert.ok(stopped.channels.every(channel => !Object.hasOwn(channel, 'firMode')));
    assert.deepEqual(commands(start), [
      '000102271a', '0001034c0b01', ...(behavior === 'bad-ack' ? [] : ['000102271a']),
    ]);
  });
}

test('unsupported firmware, non-output channels and invalid modes are rejected before LAN traffic', async t => {
  const classic = await fixture(t, 'DSP408 V0104');
  const active = await fixture(t);
  assert.ok(classic.connected.channels.every(channel => !Object.hasOwn(channel, 'firMode')));
  assert.equal(classic.requests.length, 56);
  const startClassic = classic.requests.length;
  const startFir = active.requests.length;
  await assert.rejects(classic.controller.setFirMode(out8, 'fir', 'iir'), /only available for FIR408 V0113P outputs/i);
  for (const index of [-1, 3, 12, 4.5]) {
    await assert.rejects(active.controller.setFirMode(index, 'fir', 'iir'), /only available for FIR408 V0113P outputs/i);
  }
  await assert.rejects(active.controller.setFirMode(out8, 'FIR' as 'fir', 'iir'), /invalid FIR\/IIR mode/i);
  await assert.rejects(active.controller.setFirMode(out8, 'fir', null as unknown as 'iir'), /invalid FIR\/IIR mode/i);
  assert.deepEqual(classic.commands(startClassic), []);
  assert.deepEqual(active.commands(startFir), []);
});
