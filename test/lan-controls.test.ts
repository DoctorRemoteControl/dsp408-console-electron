import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import { simulatedDsp } from './simulated-dsp.js';

const out2 = 5;
const recordStart = 696; // Out2 frequencies end block 0x0d, modes and Q start block 0x0e.
const initialPair = Buffer.from('aa002c010a0024c8', 'hex');

async function firFixture(t: TestContext, behavior: 'normal' | 'companion-changed' | 'edited-changed' | 'no-ack' | 'no-readback' = 'normal') {
  const pair = Buffer.from(initialPair);
  let delayWord = 6;
  let polarityWord = 0;
  let crossoverWritten = false;
  const peer = await simulatedDsp('FIR408 V0113P', 'normal', (request, response) => {
    if (request[3] === 0x31 || request[3] === 0x32) {
      assert.equal(request[4], out2);
      assert.equal(request.length, 9);
      const pass = request[3] === 0x32 ? 0 : 1;
      pair.writeUInt16LE(request.readUInt16LE(5), pass * 2);
      pair[4 + pass] = request[7];
      pair[6 + pass] = request[8];
      crossoverWritten = true;
      if (behavior === 'companion-changed') pair[6 + (1 - pass)] ^= 0x01;
      if (behavior === 'edited-changed') pair[6 + pass] ^= 0x01;
      return behavior === 'no-ack' ? null : response;
    }
    if (request[3] === 0x38) {
      assert.equal(request[4], 0);
      delayWord = request.readUInt16LE(5);
      return response;
    }
    if (request[3] === 0x36) {
      assert.equal(request[4], 0);
      polarityWord = request[5];
      return response;
    }
    if (!response || request[3] !== 0x27) return response;
    const block = request[4];
    if (crossoverWritten && behavior === 'no-readback' && block === 14) return null;
    const payload = Buffer.from(response.subarray(2, -3));
    for (const [offset, value] of pair.entries()) {
      const address = recordStart + offset;
      if (Math.floor(address / 50) === block) payload[5 + address % 50] = value;
    }
    if (block === 2) payload.writeUInt16LE(polarityWord, 5 + 48);
    if (block === 3) payload.writeUInt16LE(delayWord, 5);
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const state = await controller.connect(peer.target);
  return { state, controller, pair, requests: peer.requests };
}

test('reads both crossover passes over LAN without extra startup commands and verifies the retained Q', async t => {
  const { controller, state, requests, pair } = await firFixture(t);
  assert.equal(requests.length, 70);
  assert.equal(state.channels[0].crossover, null);
  const before = state.channels[out2].crossover;
  assert.ok(before);
  assert.equal(before.revision, initialPair.toString('hex'));
  assert.deepEqual(before.hp, { frequencyHz: 1000, mode: 'lr24', writable: true });
  assert.equal(before.lp.mode, 'bypass');
  assert.equal(before.lp.writable, false);
  await assert.rejects(controller.setCrossover(0, 'hp', 1000, 'lr24', before.revision), /output channel/i);
  assert.equal(requests.length, 70);
  await assert.rejects(controller.setCrossover(out2, 'lp', 2000, 'lr24', before.revision), /Q index/i);
  assert.ok(requests.every(request => request[3] !== 0x31));
  const start = requests.length;

  const result = await controller.setCrossover(out2, 'hp', 19.69, 'bs12', before.revision);
  assert.equal(result.status, 'verified');
  assert.equal(result.companionUnchanged, true);
  assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]),
    [[0x27, 13], [0x27, 14], [0x32, out2, 0, 0, 4, 36], [0x27, 13], [0x27, 14]]);
  assert.equal(result.snapshot.channels[out2].crossover?.revision, pair.toString('hex'));
  assert.equal(result.snapshot.channels[out2].crossover?.hp.mode, 'bs12');
  assert.deepEqual(result.snapshot.channels[out2].crossover?.lp, before.lp);
});

test('does not send a crossover write when a companion draft changed, even for hidden Q only', async t => {
  const { controller, state, requests, pair } = await firFixture(t);
  const before = state.channels[out2].crossover;
  assert.ok(before);
  pair[7] = 18;
  const start = requests.length;

  const stale = await controller.setCrossover(out2, 'hp', 2000, 'lr12', before.revision);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.companionUnchanged, false);
  assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]), [[0x27, 13], [0x27, 14]]);
  const actual = stale.snapshot.channels[out2].crossover;
  assert.ok(actual);
  assert.equal(actual.revision, pair.toString('hex'));

  const result = await controller.setCrossover(out2, 'lp', 20160, 'lr48', actual.revision);
  assert.equal(result.status, 'verified');
  assert.equal(result.companionUnchanged, true);
  assert.ok(requests.some(request => request.subarray(3).equals(Buffer.from([0x31, out2, 44, 1, 20, 18]))));
});

test('publishes the actual pair when the companion Q changes in ACKed crossover readback', async t => {
  const { controller, state, requests, pair } = await firFixture(t, 'companion-changed');
  const before = state.channels[out2].crossover;
  assert.ok(before);

  const result = await controller.setCrossover(out2, 'hp', 2000, 'bs6', before.revision);
  assert.equal(result.status, 'mismatch');
  assert.equal(result.companionUnchanged, false);
  assert.equal(result.snapshot.phase, 'connected');
  assert.equal(result.snapshot.channels[out2].crossover?.hp.mode, 'bs6');
  assert.equal(result.snapshot.channels[out2].crossover?.revision, pair.toString('hex'));
  assert.equal(requests.filter(request => request[3] === 0x32).length, 1);
});

test('marks a companion unchanged only when its raw fields are unchanged', async t => {
  const { controller, state } = await firFixture(t, 'edited-changed');
  const before = state.channels[out2].crossover;
  assert.ok(before);
  const result = await controller.setCrossover(out2, 'hp', 1000, 'lr12', before.revision);
  assert.equal(result.status, 'mismatch');
  assert.equal(result.companionUnchanged, true);
  assert.deepEqual(result.snapshot.channels[out2].crossover?.lp, before.lp);
  // The edited pass flipped Q from 36 to 37, making it read-only.
  assert.equal(result.snapshot.channels[out2].crossover?.hp.writable, false);
});

for (const behavior of ['no-ack', 'no-readback'] as const) {
  test(`a crossover ${behavior} failure ends the session without retransmitting the write`, async t => {
    const { controller, state, requests } = await firFixture(t, behavior);
    const before = state.channels[out2].crossover;
    assert.ok(before);
    const start = requests.length;
    await assert.rejects(controller.setCrossover(out2, 'hp', 2000, 'lr12', before.revision),
      behavior === 'no-ack' ? /did not acknowledge/i : /could not be read back/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(requests.slice(start).filter(request => request[3] === 0x32).length, 1);
    const reads = requests.slice(start).filter(request => request[3] === 0x27);
    assert.deepEqual(reads.map(request => request[4]), behavior === 'no-ack' ? [13, 14] : [13, 14, 13, 14]);
  });
}

test('FIR LAN timing writes verify raw values from the separate InA blocks', async t => {
  const { controller, state, requests } = await firFixture(t);
  assert.equal(state.channels[0].delayMs, 6 / 96);
  const start = requests.length;
  const delay = await controller.setDelay(0, 0.0625);
  assert.equal(delay.channels[0].delayMs, 6 / 96);
  const polarity = await controller.setPolarity(0, true);
  assert.equal(polarity.channels[0].polarityInverted, true);
  assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]),
    [[0x38, 0, 6, 0], [0x27, 3], [0x36, 0, 1], [0x27, 2]]);

  const truncated = await controller.setDelay(0, 11.903);
  assert.equal(truncated.channels[0].delayMs, 1_142 / 96);
  assert.deepEqual([...requests.at(-2)!.subarray(3)], [0x38, 0, 0x76, 4]);

  const max = await controller.setDelay(0, 680);
  assert.equal(max.channels[0].delayMs, 680);
  assert.deepEqual([...requests.at(-2)!.subarray(3)], [0x38, 0, 0, 255]);
  await assert.rejects(controller.setDelay(0, 680.001), /delay/i);
});

test('V0104 LAN uses six-byte crossover records on inputs and outputs without Q', async t => {
  const inputPair = Buffer.from('aa002c010a00', 'hex');
  const outputPair = Buffer.from('0000aa000514', 'hex');
  let delayWord = 0;
  let polarityWord = 0;
  const peer = await simulatedDsp('DSP408 V0104', 'normal', (request, response) => {
    if (request[3] === 0x31 || request[3] === 0x32) {
      assert.equal(request.length, 8);
      const pair = request[4] === 0 ? inputPair : outputPair;
      const pass = request[3] === 0x32 ? 0 : 1;
      pair.writeUInt16LE(request.readUInt16LE(5), pass * 2);
      pair[4 + pass] = request[7];
      return response;
    }
    if (request[3] === 0x38) {
      assert.equal(request[4], 10);
      delayWord = request.readUInt16LE(5);
      return response;
    }
    if (request[3] === 0x36) {
      assert.equal(request[4], 0);
      polarityWord = 0x100; // A nonzero alternate raw word is inverted but is not a verified write of 1.
      return response;
    }
    if (!response || request[3] !== 0x27) return response;
    const block = request[4];
    const payload = Buffer.from(response.subarray(2, -3));
    for (const [start, data] of [[142, inputPair], [698, outputPair]] as const) {
      for (const [offset, value] of data.entries()) {
        const address = start + offset;
        if (Math.floor(address / 50) === block) payload[5 + address % 50] = value;
      }
    }
    if (block === 3) payload.writeUInt16LE(polarityWord, 5);
    if (block === 26) payload.writeUInt16LE(delayWord, 5);
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const ready = await controller.connect(peer.target);
  assert.equal(peer.requests.length, 56);
  assert.equal(ready.channels[0].polarityWritable, true);
  assert.equal(ready.channels[10].delayWritable, true);
  const input = ready.channels[0].crossover;
  const output = ready.channels[5].crossover;
  assert.ok(input && output);
  assert.equal(input.revision, inputPair.toString('hex'));
  assert.equal(output.revision, outputPair.toString('hex'));
  assert.equal(input.hp.frequencyHz, 1000);
  assert.equal(output.lp.frequencyHz, 1000);
  assert.equal(input.hp.writable, true);
  assert.equal(output.lp.writable, true);

  let start = peer.requests.length;
  const verified = await controller.setCrossover(0, 'hp', 20160, 'lr48', input.revision);
  assert.equal(verified.status, 'verified');
  assert.deepEqual(peer.requests.slice(start).map(request => [...request.subarray(3)]),
    [[0x27, 2], [0x32, 0, 0x2c, 0x01, 20], [0x27, 2]]);
  assert.equal(verified.snapshot.channels[0].crossover?.revision, inputPair.toString('hex'));

  start = peer.requests.length;
  const lowPass = await controller.setCrossover(5, 'lp', 1000, 'bs24', output.revision);
  assert.equal(lowPass.status, 'verified');
  assert.deepEqual(peer.requests.slice(start).map(request => [...request.subarray(3)]),
    [[0x27, 13], [0x27, 14], [0x31, 5, 0xaa, 0x00, 9], [0x27, 13], [0x27, 14]]);

  start = peer.requests.length;
  const delay = await controller.setDelay(10, 680);
  assert.equal(delay.channels[10].delayMs, 680);
  await assert.rejects(controller.setPolarity(0, true), /readback differs/);
  assert.equal(controller.getSnapshot().channels[0].polarityInverted, true);
  assert.deepEqual(peer.requests.slice(start).map(request => [...request.subarray(3)]),
    [[0x38, 10, 0, 255], [0x27, 26], [0x36, 0, 1], [0x27, 3]]);
});
