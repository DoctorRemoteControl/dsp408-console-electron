import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import { simulatedDsp } from './simulated-dsp.js';

const out2 = 5;
const recordStart = 696; // Out2 frequencies end block 0x0d, modes and Q start block 0x0e.
const initialPair = Buffer.from('aa002c010a0024c8', 'hex');
const firOutputLinkAddresses = [674, 782, 890, 998, 1106, 1214, 1322, 1430];
const firOut2Reads = [13, 14, 15, 17, 19, 22, 24, 26, 28].map(block => [0x27, block]);

async function firFixture(t: TestContext,
  behavior: 'normal' | 'companion-changed' | 'edited-changed' | 'bank-changed' | 'no-ack' | 'no-readback' = 'normal') {
  const pair = Buffer.from(initialPair);
  const links = [1, 2, 4, 8, 16, 32, 64, 128];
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
      if (behavior === 'bank-changed') {
        links[6] = 0xC0;
        links[7] = 0;
      }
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
    firOutputLinkAddresses.forEach((address, index) => {
      if (Math.floor(address / 50) === block) payload.writeUInt16LE(links[index], 5 + address % 50);
    });
    if (block === 2) payload.writeUInt16LE(polarityWord, 5 + 48);
    if (block === 3) payload.writeUInt16LE(delayWord, 5);
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const state = await controller.connect(peer.target);
  return { state, controller, pair, links, requests: peer.requests };
}

test('reads both crossover passes over LAN without extra startup commands and verifies the retained Q', async t => {
  const { controller, state, requests, pair, links } = await firFixture(t);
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
  links[6] = 0xC0; // A separate valid link group leaves Out2 independent.
  links[7] = 0;
  const start = requests.length;

  const result = await controller.setCrossover(out2, 'hp', 19.69, 'bs12', before.revision);
  assert.equal(result.status, 'verified');
  assert.equal(result.companionUnchanged, true);
  assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]),
    [...firOut2Reads, [0x32, out2, 0, 0, 4, 36], ...firOut2Reads]);
  assert.equal(result.snapshot.channels[out2].crossover?.revision, pair.toString('hex'));
  assert.equal(result.snapshot.channels[out2].crossover?.hp.mode, 'bs12');
  assert.deepEqual(result.snapshot.channels[out2].crossover?.lp, before.lp);
  assert.equal(pair[6], 36);
});

test('FIR408 LAN refuses linked owners and followers and rejects invalid link banks before sending a crossover setter', async t => {
  const { controller, state, requests, links } = await firFixture(t);
  const start = requests.length;
  links[0] = 3;
  links[1] = 0;
  for (const index of [4, 5]) {
    await assert.rejects(controller.setCrossover(index, 'hp', 1000, 'lr24', state.channels[index].crossover!.revision),
      /linked channels/i);
    assert.deepEqual(controller.getSnapshot().channels[index].linkGroup, { owner: 4, members: [4, 5] });
    assert.equal(controller.getSnapshot().channels[index].crossover?.hp.writable, false);
  }
  links[7] = 0x180;
  await assert.rejects(controller.setCrossover(6, 'lp', 1000, 'lr24', state.channels[6].crossover!.revision), /invalid link/i);
  assert.equal(controller.getSnapshot().channels[6].linkGroup, null);
  assert.equal(controller.getSnapshot().channels[6].crossover?.lp.writable, false);
  assert.ok(requests.slice(start).every(request => request[3] === 0x27));
  assert.equal(controller.getSnapshot().phase, 'connected');
});

test('FIR408 LAN ends the session when another output links after the crossover ACK', async t => {
  const { controller, state, requests } = await firFixture(t, 'bank-changed');
  const start = requests.length;
  await assert.rejects(controller.setCrossover(out2, 'hp', 1000, 'lr24', state.channels[out2].crossover!.revision),
    /could not be verified/i);
  assert.equal(controller.getSnapshot().phase, 'error');
  assert.equal(requests.slice(start).filter(request => request[3] === 0x32).length, 1);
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
  assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]), firOut2Reads);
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
    const reads = requests.slice(start).filter(request => request[3] === 0x27).map(request => [...request.subarray(3)]);
    assert.deepEqual(reads, behavior === 'no-ack' ? firOut2Reads : [...firOut2Reads, [0x27, 13], [0x27, 14]]);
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

const classicCrossoverAddresses = [142, 282, 422, 562, 594, 698, 802, 906, 1010, 1114, 1218, 1322];
const classicLinkAddresses = [154, 294, 434, 574, 678, 782, 886, 990, 1094, 1198, 1302, 1406];

async function classicFixture(t: TestContext, afterWrite: (config: Buffer) => void = () => {}) {
  const config = Buffer.alloc(1448);
  const inputPair = config.subarray(142, 148);
  const outputPair = config.subarray(698, 704);
  Buffer.from('aa002c010a00', 'hex').copy(inputPair);
  Buffer.from('0000aa000514', 'hex').copy(outputPair);
  classicLinkAddresses.forEach((address, i) => config.writeUInt16LE(1 << (i < 4 ? i : i - 4), address));

  const peer = await simulatedDsp('DSP408 V0104', 'normal', (request, response) => {
    if (request[3] === 0x31 || request[3] === 0x32) {
      assert.equal(request.length, 8);
      const address = classicCrossoverAddresses[request[4]];
      const pass = request[3] === 0x32 ? 0 : 1;
      config.writeUInt16LE(request.readUInt16LE(5), address + pass * 2);
      config[address + 4 + pass] = request[7];
      afterWrite(config);
      return response;
    }
    if (request[3] === 0x38) {
      assert.equal(request[4], 10);
      config.writeUInt16LE(request.readUInt16LE(5), 1300);
      return response;
    }
    if (request[3] === 0x36) {
      assert.equal(request[4], 0);
      // A nonzero alternate raw word is inverted but is not a verified write of 1.
      config.writeUInt16LE(0x100, 150);
      return response;
    }
    if (!response || request[3] !== 0x27) return response;
    const block = request[4];
    const payload = Buffer.from(response.subarray(2, -3));
    config.copy(payload, 5, block * 50, block * 50 + 50);
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const ready = await controller.connect(peer.target);
  return { controller, peer, ready, config, inputPair, outputPair };
}

test('V0104 LAN verifies six-byte crossover pairs and the full input or output link bank', async t => {
  const { controller, peer, ready, config, inputPair, outputPair } = await classicFixture(t);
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

  // Another valid link in the same bank still permits an independent target.
  config.writeUInt16LE(0b0110, 294);
  config.writeUInt16LE(0, 434);
  let start = peer.requests.length;
  const verified = await controller.setCrossover(0, 'hp', 20160, 'lr48', input.revision);
  assert.equal(verified.status, 'verified');
  const inputReads = [2, 3, 5, 8, 11].map(block => [0x27, block]);
  assert.deepEqual(peer.requests.slice(start).map(request => [...request.subarray(3)]),
    [...inputReads, [0x32, 0, 0x2c, 0x01, 20], ...inputReads]);
  assert.equal(verified.snapshot.channels[0].crossover?.revision, inputPair.toString('hex'));

  start = peer.requests.length;
  const lowPass = await controller.setCrossover(5, 'lp', 1000, 'bs24', output.revision);
  assert.equal(lowPass.status, 'verified');
  const outputReads = [13, 14, 15, 17, 19, 21, 23, 26, 28].map(block => [0x27, block]);
  assert.deepEqual(peer.requests.slice(start).map(request => [...request.subarray(3)]),
    [...outputReads, [0x31, 5, 0xaa, 0x00, 9], ...outputReads]);
  assert.equal(lowPass.companionUnchanged, true);

  start = peer.requests.length;
  const delay = await controller.setDelay(10, 680);
  assert.equal(delay.channels[10].delayMs, 680);
  await assert.rejects(controller.setPolarity(0, true), /readback differs/);
  assert.equal(controller.getSnapshot().channels[0].polarityInverted, true);
  assert.deepEqual(peer.requests.slice(start).map(request => [...request.subarray(3)]),
    [[0x38, 10, 0, 255], [0x27, 26], [0x36, 0, 1], [0x27, 3]]);
});

test('V0104 LAN crossover refuses linked owners and followers in both banks before sending a setter', async t => {
  const { controller, peer, ready, config } = await classicFixture(t);
  config.writeUInt16LE(0b11, 154);
  config.writeUInt16LE(0, 294);
  config.writeUInt16LE(0b11, 678);
  config.writeUInt16LE(0, 782);
  const start = peer.requests.length;

  for (const index of [0, 1, 4, 5]) {
    for (const pass of ['hp', 'lp'] as const) {
      await assert.rejects(controller.setCrossover(index, pass, 2000, 'lr24', ready.channels[index].crossover!.revision),
        /linked channels/i);
    }
  }

  assert.ok(peer.requests.slice(start).every(request => request[3] === 0x27));
  assert.equal(controller.getSnapshot().phase, 'connected');
});

test('V0104 LAN crossover refuses an invalid output link bank even for a self-owned target', async t => {
  const { controller, peer, ready, config } = await classicFixture(t);
  const before = ready.channels[out2].crossover!;
  const start = peer.requests.length;

  for (const invalidOut8 of [0, 0x180]) {
    config.writeUInt16LE(invalidOut8, 1406);
    await assert.rejects(controller.setCrossover(out2, 'lp', 1000, 'bs24', before.revision), /invalid link/i);
  }

  assert.ok(peer.requests.slice(start).every(request => request[3] === 0x27));
  assert.equal(controller.getSnapshot().phase, 'connected');
});

test('V0104 LAN crossover fails verification when another member of the bank is linked after ACK', async t => {
  const { controller, peer, ready } = await classicFixture(t, config => {
    config.writeUInt16LE(0xc0, 1302);
    config.writeUInt16LE(0, 1406);
  });
  const before = ready.channels[out2].crossover!;
  const start = peer.requests.length;

  await assert.rejects(controller.setCrossover(out2, 'lp', 1000, 'bs24', before.revision), /could not be verified/i);
  assert.equal(controller.getSnapshot().phase, 'error');
  assert.equal(peer.requests.slice(start).filter(request => request[3] === 0x31).length, 1);
});

test('V0104 LAN crossover publishes an ACKed companion mismatch with unchanged link settings', async t => {
  const { controller, ready, outputPair } = await classicFixture(t, config => {
    config[698] ^= 1;
  });
  const before = ready.channels[out2].crossover!;

  const result = await controller.setCrossover(out2, 'lp', 1000, 'bs24', before.revision);
  assert.equal(result.status, 'mismatch');
  assert.equal(result.companionUnchanged, false);
  assert.equal(result.snapshot.phase, 'connected');
  assert.equal(result.snapshot.channels[out2].crossover?.revision, outputPair.toString('hex'));
});
