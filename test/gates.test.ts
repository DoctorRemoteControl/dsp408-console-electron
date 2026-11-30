import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const inD = 3;
const records = ['0000000001000000', '020009000900b400', 'e603b70be603b300', '2b010400ff005b00'];
const target = { thresholdDb: -80.49, attackMs: 999, releaseMs: 3000, holdMs: 999 };

async function fixture(t: TestContext, firmware: Firmware, behavior: 'normal' | 'bad-ack' | 'mismatch' | 'no-readback' = 'normal') {
  const fir = firmware === 'FIR408 V0113P';
  const addresses = fir ? [24, 162, 300, 438] : [24, 164, 304, 444];
  const image = Buffer.alloc(500);
  addresses.forEach((address, index) => Buffer.from(records[index], 'hex').copy(image, address));
  let wrote = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    const [command, selector] = request.subarray(3);
    if (command === 0x3e) {
      request.copy(image, addresses[selector], 5);
      wrote = true;
      if (behavior === 'mismatch') image[addresses[selector] + 5] ^= 1;
      if (behavior === 'bad-ack') return encodeFrame(Buffer.from([1, 0, 2, 1, 0]));
    }
    if (!response || command !== 0x27 || selector >= 10) return response;
    if (wrote && behavior === 'no-readback' && selector === 9) return null;
    const payload = Buffer.from(response.subarray(2, -3));
    image.copy(payload, 5, selector * 50, (selector + 1) * 50);
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => [...request.subarray(3)]);
  return { addresses, controller, requests: peer.requests, commands, image };
}

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  const fir = firmware === 'FIR408 V0113P';

  test(`${firmware} reads the four gate records from only their on-demand blocks`, async t => {
    const { controller, requests, commands, addresses, image } = await fixture(t, firmware);
    assert.equal(requests.length, fir ? 70 : 56);
    const start = requests.length;
    const gates = await controller.getGates();
    assert.deepEqual(commands(start), (fir ? [0, 3, 6, 8] : [0, 3, 6, 8, 9]).map(block => [0x27, block]));
    assert.deepEqual(gates, [
      { index: 0, thresholdDb: -90, attackMs: 1, releaseMs: 1, holdMs: 2, writable: true, revision: records[0] },
      { index: 1, thresholdDb: 0, attackMs: 3, releaseMs: 10, holdMs: 10, writable: true, revision: records[1] },
      { index: 2, thresholdDb: -0.5, attackMs: 999, releaseMs: 3000, holdMs: 999, writable: true, revision: records[2] },
      { index: 3, thresholdDb: -44.5, attackMs: 300, releaseMs: 5, holdMs: 256, writable: true, revision: records[3] },
    ]);

    image.writeUInt16LE(999, addresses[0]);
    image.writeUInt16LE(3000, addresses[1] + 2);
    image.writeUInt16LE(999, addresses[2] + 4);
    image.writeUInt16LE(181, addresses[3] + 6);
    assert.deepEqual(await controller.getGates(), [null, null, null, null]);
    assert.equal(controller.getSnapshot().phase, 'connected');
  });

  test(`${firmware} replaces a stored gate with a low release and verifies all eight bytes`, async t => {
    const { controller, requests, commands } = await fixture(t, firmware);
    const before = (await controller.getGates())[inD]!;
    assert.equal(before.releaseMs, 5);
    const start = requests.length;
    const result = await controller.setGate(inD, target, before.revision);
    assert.deepEqual(result, { status: 'verified', gate: {
      index: inD, thresholdDb: -80, attackMs: 999, releaseMs: 3000, holdMs: 999,
      writable: true, revision: 'e603b70be6031400',
    } });
    const read = fir ? [[0x27, 8]] : [[0x27, 8], [0x27, 9]];
    assert.deepEqual(commands(start), [
      ...read, [0x3e, inD, 0xe6, 3, 0xb7, 0x0b, 0xe6, 3, 20, 0], ...read,
    ]);
  });
}

test('a changed high hold byte makes the complete input gate revision stale', async t => {
  const { controller, requests, commands, addresses, image } = await fixture(t, 'DSP408 V0104');
  const before = (await controller.getGates())[inD]!;
  image[addresses[inD] + 5] = 1;
  const start = requests.length;
  assert.deepEqual(await controller.setGate(inD, target, before.revision), { status: 'stale', gate: {
    ...before, holdMs: 512, revision: '2b010400ff015b00',
  } });
  assert.deepEqual(commands(start), [[0x27, 8], [0x27, 9]]);

  image[addresses[inD] + 7] = 1;
  assert.deepEqual(await controller.setGate(inD, target, before.revision), { status: 'stale', gate: null });
  await assert.rejects(controller.setGate(inD, target, '2b010400ff015b01'), /unavailable/i);
  assert.deepEqual(commands(start), Array.from({ length: 3 }, () => [[0x27, 8], [0x27, 9]]).flat());
});

test('queued gate edits validate their revisions in order', async t => {
  const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P');
  const before = (await controller.getGates())[0]!;
  assert.equal(before.holdMs, 2);
  const start = requests.length;
  const [first, second] = await Promise.all([
    controller.setGate(0, target, before.revision),
    controller.setGate(0, { ...target, holdMs: 10 }, before.revision),
  ]);
  assert.equal(first.status, 'verified');
  assert.deepEqual(second, { status: 'stale', gate: first.gate });
  assert.deepEqual(commands(start), [[0x27, 0], [0x3e, 0, 0xe6, 3, 0xb7, 0x0b, 0xe6, 3, 20, 0], [0x27, 0], [0x27, 0]]);
});

test('gate ACK with different bytes returns the observed record without retry', async t => {
  const { controller, requests, commands } = await fixture(t, 'DSP408 V0104', 'mismatch');
  const before = (await controller.getGates())[inD]!;
  const start = requests.length;
  const result = await controller.setGate(inD, target, before.revision);
  assert.deepEqual(result, { status: 'mismatch', gate: {
    index: inD, thresholdDb: -80, attackMs: 999, releaseMs: 3000, holdMs: 743,
    writable: true, revision: 'e603b70be6021400',
  } });
  assert.equal(controller.getSnapshot().phase, 'connected');
  assert.equal(commands(start).filter(([command]) => command === 0x3e).length, 1);
});

for (const behavior of ['bad-ack', 'no-readback'] as const) {
  test(`gate ${behavior} ends the session without retry`, async t => {
    const { controller, requests, commands } = await fixture(t, 'DSP408 V0104', behavior);
    const before = (await controller.getGates())[inD]!;
    const start = requests.length;
    await assert.rejects(controller.setGate(inD, target, before.revision),
      behavior === 'bad-ack' ? /did not acknowledge/i : /could not be read back/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    const reads = [[0x27, 8], [0x27, 9]];
    const wire = commands(start);
    assert.equal(wire.filter(([command]) => command === 0x3e).length, 1);
    assert.deepEqual(wire.filter(([command]) => command === 0x27), behavior === 'bad-ack' ? reads : [...reads, ...reads]);
  });
}

test('gate editing rejects invalid indices, revisions and targets before I/O', async t => {
  const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P');
  const before = (await controller.getGates())[inD]!;
  const start = requests.length;
  for (const index of [-1, 4, 1.5]) {
    await assert.rejects(controller.setGate(index, target, before.revision), /gate input/i);
  }
  for (const revision of ['00', before.revision.toUpperCase()]) {
    await assert.rejects(controller.setGate(inD, target, revision), /read the gate/i);
  }
  for (const values of [
    { attackMs: 1.5 }, { attackMs: 0 }, { attackMs: 1000 }, { releaseMs: 9 }, { releaseMs: 3001 },
    { holdMs: 9 }, { holdMs: 1000 }, { thresholdDb: -90.1 }, { thresholdDb: 0.1 }, { thresholdDb: NaN },
  ]) {
    await assert.rejects(controller.setGate(inD, { ...target, ...values }, before.revision), /gate/i);
  }
  assert.deepEqual(commands(start), []);
});
