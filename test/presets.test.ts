import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const factoryName = Buffer.from('Default Preset');
const storedName = Buffer.concat([Buffer.from([0x20, 0x3c, 0xff, 0x3e]), Buffer.alloc(10, 0x20)]);
const oldName = Buffer.concat([Buffer.from('Old config'), Buffer.alloc(4, 0x20)]);

type Failure = 'wrong-ack' | 'late-ack' | 'wrong-slot' | 'wrong-name' | 'invalid-timing' | 'missing-block'
  | 'short-directory' | 'wrong-directory-echo' | 'short-directory-name' | 'slot-changed-during-dump'
  | 'slot-changed-during-directory' | 'slot-changed-mid-directory' | 'name-changed-mid-directory';

async function fixture(
  t: TestContext, firmware: Firmware,
  behavior: 'normal' | Failure = 'normal',
) {
  const fir = firmware === 'FIR408 V0113P';
  const count = fir ? 19 : 20;
  const flags = Buffer.alloc(count);
  flags[0] = 0x01; // Only 0xff indicates a stored preset.
  flags[count - 1] = 0xff;
  const names = Array.from({ length: count }, () => Buffer.alloc(14, 0x20));
  names[0] = Buffer.from('Ignored name  ');
  names[count - 1] = Buffer.from(storedName);
  let activeSlot = 3;
  let activeName = Buffer.from(oldName);
  let recalled = false;
  let opened = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response, send) => {
    const [command, selector] = request.subarray(3);
    switch (command) {
      case 0x14:
        return encodeFrame(Buffer.from([1, 0, 2, command, activeSlot]));
      case 0x22:
        return opened && behavior === 'short-directory'
          ? encodeFrame(Buffer.from([1, 0, count, command, ...flags.subarray(1)]))
          : encodeFrame(Buffer.from([1, 0, count + 1, command, ...flags]));
      case 0x29:
        if (opened && selector === 9) {
          if (behavior === 'slot-changed-mid-directory') activeSlot = 4;
          // Space and NUL padding decode to the same displayed name.
          if (behavior === 'name-changed-mid-directory') activeName[13] = 0;
        }
        if (opened && behavior === 'short-directory-name') {
          return encodeFrame(Buffer.from([1, 0, 15, command, selector, ...names[selector].subarray(1)]));
        }
        return encodeFrame(Buffer.from([1, 0, 16, command,
          opened && behavior === 'wrong-directory-echo' ? (selector + 1) % count : selector, ...names[selector]]));
      case 0x20:
        activeSlot = behavior === 'wrong-slot' ? 1 : selector;
        activeName = selector === 0 ? factoryName : Buffer.from(names[selector - 1]);
        if (selector !== 0) activeName[13] = 0; // The DSP may use different padding.
        if (behavior === 'wrong-name') activeName[2] = 0x01; // Same sanitized display as 0xff.
        recalled = true;
        if (behavior === 'wrong-ack') return encodeFrame(Buffer.from([1, 0, 2, 1, 0]));
        if (behavior === 'late-ack') {
          void delay(1_350).then(() => { if (response) send(response); });
          return null;
        }
        return response;
      case 0x27: {
        if (!response || (recalled && behavior === 'missing-block' && selector === count)) return null;
        if (recalled && behavior === 'slot-changed-during-dump' && selector === 17) activeSlot = 1;
        const payload = Buffer.from(response.subarray(2, -3));
        if (selector === 0) {
          if (opened && behavior === 'slot-changed-during-directory') {
            activeSlot = 4;
            activeName = Buffer.from('New config    ');
          }
          activeName.copy(payload, 7);
          if (recalled) Buffer.from('Lead    ').copy(payload, 21);
        }
        if (!fir) {
          const inputLinkWords: Record<number, [number, number]> = {
            3: [4, recalled ? 9 : 1], 5: [44, 2], 8: [34, 4], 11: [24, recalled ? 0 : 8],
          };
          const word = inputLinkWords[selector];
          if (word) payload.writeUInt16LE(word[1], 5 + word[0]);
        }
        if (recalled && selector === 3) {
          payload.writeUInt16LE(6, 5 + (fir ? 0 : 2));
          if (!fir) payload.writeUInt16LE(1, 5);
        }
        if (recalled && selector === 2 && fir) {
          payload.writeUInt16LE(behavior === 'invalid-timing' ? 2 : 1, 5 + 48);
        }
        if (recalled && selector === 11 && fir) {
          payload[5 + 36] = 1;
          payload[5 + 46] = 1;
        }
        if (recalled && behavior === 'invalid-timing' && !fir && selector === 3) {
          payload.writeUInt16LE(0xffff, 5 + 2);
        }
        if (recalled && selector === 28) {
          payload.writeUInt16LE(220, 5 + (fir ? 24 : 0));
          payload[5 + (fir ? 34 : 10)] = 0x80;
        }
        return encodeFrame(payload);
      }
      default:
        return response;
    }
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  opened = true;
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => [...request.subarray(3)]);
  return { controller, flags, names, count, requests: peer.requests, commands };
}

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`${firmware} lists F00 and the correctly indexed live preset directory on demand`, async t => {
    const { controller, count, requests, commands } = await fixture(t, firmware);
    assert.equal(requests.length, count === 19 ? 70 : 56);
    const start = requests.length;
    const directory = await controller.getPresets();
    assert.deepEqual(directory.active, { slot: 3, name: 'Old config', revision: oldName.toString('hex') });
    assert.deepEqual(directory.slots.map(slot => slot.slot), Array.from({ length: count + 1 }, (_, index) => index));
    assert.deepEqual(directory.slots[0], { slot: 0, name: 'Default Preset', occupied: true, revision: factoryName.toString('hex') });
    assert.deepEqual(directory.slots[1], { slot: 1, name: null, occupied: false, revision: Buffer.from('Ignored name  ').toString('hex') });
    assert.deepEqual(directory.slots[count], { slot: count, name: ' <?>', occupied: true, revision: storedName.toString('hex') });
    assert.deepEqual(commands(start), [
      [0x14], [0x27, 0], [0x22], ...Array.from({ length: count }, (_, index) => [0x29, index]), [0x27, 0], [0x14],
    ]);
  });

  test(`${firmware} verifies recall for its last slot and atomically publishes current settings`, async t => {
    const { controller, count, requests, commands } = await fixture(t, firmware);
    const prior = controller.getSnapshot();
    const generatorDraft = { type: 'bandpass' as const, window: 0, highPassHz: 1000, lowPassHz: 1000, taps: 256 };
    const priorGenerator = count === 19 ? (await controller.getFirGenerators())[0]! : null;
    assert.ok(prior.channels.some(channel => channel.levelDb !== null));
    const start = requests.length;
    const recalling = controller.recallPreset(count, storedName.toString('hex'));
    if (priorGenerator) {
      await assert.rejects(controller.setFirMode(4, 'fir', 'iir'), /preset recall/i);
      await assert.rejects(controller.setFirGenerator(4, generatorDraft, priorGenerator.revision), /preset recall/i);
      await assert.rejects(controller.readFirCoefficients(0), /preset recall/i);
    }
    const result = await recalling;
    assert.equal(result.status, 'verified');
    assert.deepEqual(result.snapshot.activePreset, { slot: count, name: ' <?>' });
    assert.equal(result.snapshot.channels[0].label, 'Lead');
    assert.equal(prior.channels[0].nameRevision, '0000000000000000');
    assert.equal(result.snapshot.channels[0].nameRevision, '4c65616420202020');
    assert.equal(result.snapshot.channels[0].delayMs, 6 / 96);
    assert.equal(result.snapshot.channels[0].polarityInverted, true);
    assert.equal(result.snapshot.channels[11].gainDb, -6);
    assert.equal(result.snapshot.channels[11].muted, true);
    if (count === 19) {
      assert.equal(prior.channels[4].firMode, 'iir');
      assert.equal(result.snapshot.channels[4].firMode, 'fir');
    } else {
      assert.deepEqual(prior.channels[3].linkGroup, { owner: 3, members: [3] });
      assert.deepEqual(result.snapshot.channels[3].linkGroup, { owner: 0, members: [0, 3] });
      assert.equal(result.snapshot.channels[11].linkGroup, null);
    }
    assert.equal(result.snapshot.awaitingFreshMeters, true);
    assert.ok(result.snapshot.channels.every(channel => channel.levelDb === null && channel.clip === null && channel.limiter === null));
    const blockCount = count === 19 ? 32 : 29;
    assert.deepEqual(commands(start), [
      [0x22], [0x29, count - 1], [0x20, count], [0x14], ...Array.from({ length: blockCount }, (_, index) => [0x27, index]),
      [0x27, 0], [0x14],
    ]);
    await assert.rejects(controller.setGain(11, -7), /fresh meter sample/);
    await assert.rejects(controller.setChannelName(0, 'Mixer', result.snapshot.channels[0].nameRevision!), /fresh meter sample/);
    if (priorGenerator) {
      await assert.rejects(controller.setFirMode(4, 'iir', 'fir'), /fresh meter sample/);
      await assert.rejects(controller.setFirGenerator(4, generatorDraft, priorGenerator.revision), /fresh meter sample/);
      await assert.rejects(controller.readFirCoefficients(0), /fresh meter sample/);
    }
    const deadline = performance.now() + 1_500;
    while (controller.getSnapshot().awaitingFreshMeters && performance.now() < deadline) await delay(10);
    assert.equal(controller.getSnapshot().awaitingFreshMeters, false);
    assert.ok(controller.getSnapshot().channels.some(channel => channel.levelDb !== null));
    const writing = requests.length;
    const oldBaseline = await controller.setChannelName(0, 'Mixer', prior.channels[0].nameRevision!);
    assert.equal(oldBaseline.status, 'stale');
    assert.equal(oldBaseline.snapshot.channels[0].label, 'Lead');
    assert.deepEqual(commands(writing), [[0x27, 0]]);
    if (priorGenerator) {
      const checkingMode = requests.length;
      const oldMode = await controller.setFirMode(4, 'fir', 'iir');
      assert.equal(oldMode.status, 'stale');
      assert.equal(oldMode.snapshot.channels[4].firMode, 'fir');
      assert.deepEqual(commands(checkingMode), [[0x27, 11]]);
      const checkingGenerator = requests.length;
      const oldGenerator = await controller.setFirGenerator(4, generatorDraft, priorGenerator.revision);
      assert.equal(oldGenerator.status, 'stale');
      assert.equal(oldGenerator.generator?.type, 'lowpass');
      assert.deepEqual(commands(checkingGenerator), [[0x27, 11], [0x27, 12]]);
    }
  });
}

for (const behavior of ['slot-changed-during-directory', 'slot-changed-mid-directory', 'name-changed-mid-directory'] as const) {
  test(`a complete directory scan detects ${behavior} and permits another read on the same connection`, async t => {
    const { controller, requests, commands, count } = await fixture(t, 'DSP408 V0104', behavior);
    const start = requests.length;
    await assert.rejects(controller.getPresets(), /active preset changed/i);
    assert.equal(controller.getSnapshot().phase, 'connected');
    assert.equal(commands(start).filter(([command]) => command === 0x29).length, count);
    const { active } = await controller.getPresets();
    assert.equal(active.slot, behavior === 'name-changed-mid-directory' ? 3 : 4);
    assert.equal(active.name, behavior === 'slot-changed-during-directory' ? 'New config' : 'Old config');
  });
}

test('preset recall detects a different active slot at the end of the dump', async t => {
  const { controller, count, requests, commands } = await fixture(t, 'FIR408 V0113P', 'slot-changed-during-dump');
  const start = requests.length;
  await assert.rejects(controller.recallPreset(count, storedName.toString('hex')), /could not be verified/i);
  assert.equal(controller.getSnapshot().phase, 'error');
  assert.equal(controller.getSnapshot().activePreset, null);
  assert.deepEqual(commands(start).slice(-2), [[0x27, 0], [0x14]]);
  assert.equal(commands(start).filter(([command]) => command === 0x20).length, 1);
});

test('stale raw preset names and slots that became empty cannot be recalled', async t => {
  const { controller, count, flags, names, requests, commands } = await fixture(t, 'FIR408 V0113P');
  const prior = controller.getSnapshot();
  const start = requests.length;
  names[count - 1][2] = 0x01;
  const stale = await controller.recallPreset(count, storedName.toString('hex'));
  assert.equal(stale.status, 'stale');
  assert.equal(stale.slot.name, ' <?>');
  assert.equal(stale.slot.revision, names[count - 1].toString('hex'));
  flags[count - 1] = 0;
  const empty = await controller.recallPreset(count, stale.slot.revision);
  assert.equal(empty.status, 'stale');
  assert.equal(empty.slot.occupied, false);
  assert.deepEqual(controller.getSnapshot().activePreset, prior.activePreset);
  assert.deepEqual(commands(start), [[0x22], [0x29, count - 1], [0x22], [0x29, count - 1]]);
});

test('F00 recall uses its fixed revision and sends no user-directory query', async t => {
  const { controller, requests, commands } = await fixture(t, 'DSP408 V0104');
  const start = requests.length;
  const stale = await controller.recallPreset(0, storedName.toString('hex'));
  assert.equal(stale.status, 'stale');
  assert.deepEqual(commands(start), []);
  const verified = await controller.recallPreset(0, stale.slot.revision);
  assert.equal(verified.status, 'verified');
  assert.deepEqual(verified.snapshot.activePreset, { slot: 0, name: 'Default Preset' });
  assert.deepEqual(commands(start).slice(0, 2), [[0x20, 0], [0x14]]);
});

test('preset recall permits a long ACK and blocks other writes until verified', async t => {
  const { controller, count, requests, commands } = await fixture(t, 'FIR408 V0113P', 'late-ack');
  const previous = controller.getSnapshot();
  const start = requests.length;
  const recall = controller.recallPreset(count, storedName.toString('hex'));
  await assert.rejects(controller.setGain(11, -7), /preset recall/i);
  await assert.rejects(controller.setDelay(0, 32), /preset recall/i);
  await assert.rejects(controller.recallPreset(count, storedName.toString('hex')), /preset recall/i);
  assert.equal(controller.getSnapshot(), previous);
  assert.equal((await recall).status, 'verified');
  assert.equal(commands(start).filter(([command]) => command === 0x20).length, 1);
  assert.equal(commands(start).some(([command]) => command === 0x34 || command === 0x38), false);
});

for (const behavior of ['wrong-ack', 'wrong-slot', 'wrong-name', 'invalid-timing', 'missing-block'] as const) {
  test(`preset recall ${behavior} ends the session without publishing partial settings or retrying`, async t => {
    const { controller, count, requests, commands } = await fixture(t, 'FIR408 V0113P', behavior);
    const start = requests.length;
    await assert.rejects(controller.recallPreset(count, storedName.toString('hex')),
      behavior === 'wrong-ack' ? /did not acknowledge/i : /could not be verified/i);
    const state = controller.getSnapshot();
    assert.equal(state.phase, 'error');
    assert.equal(state.activePreset, null);
    assert.ok(state.channels.every(channel => channel.delayMs === null && channel.gainDb === null));
    const sent = commands(start);
    assert.equal(sent.filter(([command]) => command === 0x20).length, 1);
    const indices = sent.filter(([command]) => command === 0x27).map(([, index]) => index);
    assert.deepEqual(indices, Array.from({ length: behavior === 'wrong-ack' || behavior === 'wrong-slot' ? 0
      : behavior === 'missing-block' ? count + 1 : 32 }, (_, index) => index));
  });
}


for (const behavior of ['short-directory', 'wrong-directory-echo', 'short-directory-name'] as const) {
  test(`preset recall refuses ${behavior} before sending the write`, async t => {
    const { controller, count, requests, commands } = await fixture(t, 'FIR408 V0113P', behavior);
    const start = requests.length;
    await assert.rejects(controller.recallPreset(count, storedName.toString('hex')), /preset directory could not be read/i);
    assert.deepEqual(commands(start), behavior === 'short-directory' ? [[0x22]] : [[0x22], [0x29, count - 1]]);
    assert.equal(controller.getSnapshot().phase, 'error');
  });
}

test('preset recall validates the slot and raw revision before any traffic', async t => {
  const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P');
  const start = requests.length;
  await assert.rejects(controller.recallPreset(20, storedName.toString('hex')), /preset slot/i);
  await assert.rejects(controller.recallPreset(0, 'Default Preset'), /read the preset slot/i);
  assert.deepEqual(commands(start), []);
});
