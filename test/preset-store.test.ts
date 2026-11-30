import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const directoryName = Buffer.from('Original      ');
const activeNameBefore = Buffer.from('Current config');
const approvedName = '  A?B  ';
const paddedName = Buffer.from(approvedName.trimEnd().padEnd(14, ' '));
const ack = encodeFrame(Buffer.from([1, 0, 1, 1]));

type Behavior = 'normal' | 'live-name-updated' | 'generic-name-ack' | 'late-store-ack' | 'bad-name-ack' | 'bad-name-index'
  | 'wrong-active-name-ack' | 'changed-name' | 'changed-occupancy' | 'duplicate-ack-only'
  | 'unoccupied-after-store' | 'bad-stored-name' | 'bad-active-slot' | 'bad-active-name';

async function fixture(t: TestContext, firmware: Firmware, behavior: Behavior = 'normal') {
  const fir = firmware === 'FIR408 V0113P';
  const slot = fir ? 19 : 20;
  const state = { occupied: false, rawName: Buffer.from(directoryName) };
  let proposed = Buffer.alloc(0);
  let activeSlot = 3;
  let activeName = Buffer.from(activeNameBefore);
  let stored = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response, send) => {
    const [command, selector] = request.subarray(3);
    switch (command) {
      case 0x22: {
        const flags = Buffer.alloc(slot);
        flags[slot - 1] = state.occupied ? 0xff : 0;
        return encodeFrame(Buffer.from([1, 0, slot + 1, command, ...flags]));
      }
      case 0x29:
        return encodeFrame(Buffer.from([1, 0, 16, command, selector,
          ...(selector === slot - 1 ? state.rawName : Buffer.alloc(14))]));
      case 0x26:
        proposed = Buffer.from(request.subarray(4));
        if (behavior === 'live-name-updated') activeName = Buffer.from(proposed);
        if (behavior === 'changed-name') state.rawName[13] = 0;
        if (behavior === 'changed-occupancy') state.occupied = !state.occupied;
        if (!fir || behavior === 'generic-name-ack') return ack;
        if (behavior === 'wrong-active-name-ack') {
          const wrongSelector = encodeFrame(Buffer.from([1, 0, 16, 1, slot, ...proposed]));
          return Buffer.concat([wrongSelector, ack]);
        }
        return encodeFrame(Buffer.from([1, 0, 16, 1, behavior === 'bad-name-index' ? 20 : activeSlot,
          ...(behavior === 'bad-name-ack' ? Buffer.alloc(14) : proposed)]));
      case 0x21:
        assert.equal(selector, slot);
        stored = true;
        state.occupied = behavior !== 'unoccupied-after-store';
        state.rawName = Buffer.from(proposed);
        if (state.rawName[13] === 0x20) state.rawName[13] = 0;
        if (behavior === 'bad-stored-name') state.rawName[3] = 0x01; // Would display '?' just like the requested name.
        if (fir) {
          activeSlot = behavior === 'bad-active-slot' ? 3 : slot;
          activeName = Buffer.from(proposed);
          if (behavior === 'bad-active-name') activeName[3] = 0x01;
        }
        if (behavior === 'late-store-ack') {
          void delay(1_350).then(() => send(ack));
          return null;
        }
        if (behavior === 'duplicate-ack-only') return Buffer.concat([ack, ack, ack.subarray(0, 4)]);
        return ack;
      case 0x12:
        return stored && behavior === 'duplicate-ack-only' ? ack.subarray(4) : response;
      case 0x14:
        return encodeFrame(Buffer.from([1, 0, 2, command, activeSlot]));
      case 0x27: {
        if (!response || selector !== 0) return response;
        const payload = Buffer.from(response.subarray(2, -3));
        activeName.copy(payload, 7);
        return encodeFrame(payload);
      }
      default:
        return response;
    }
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => [...request.subarray(3)]);
  return { controller, requests: peer.requests, commands, slot, state };
}

for (const firmware of ['FIR408 V0113P', 'DSP408 V0104'] as const) {
  test(`${firmware} verifies a preset save and displays the device's actual metadata`, async t => {
    const { controller, requests, commands, slot, state } = await fixture(t, firmware);
    const before = controller.getSnapshot();
    const fir = firmware === 'FIR408 V0113P';
    state.occupied = fir; // Overwrite on FIR and save into an empty slot on V0104.
    const start = requests.length;
    const result = await controller.storePreset(slot, approvedName, directoryName.toString('hex'), fir);
    assert.equal(result.status, 'verified');
    assert.deepEqual(result.slot, {
      slot, name: approvedName.trimEnd(), occupied: true, revision: state.rawName.toString('hex'),
    });
    assert.deepEqual(result.snapshot.activePreset, fir
      ? { slot, name: approvedName.trimEnd() }
      : { slot: 3, name: 'Current config' });
    assert.equal(result.snapshot.awaitingFreshMeters, true);
    assert.ok(result.snapshot.channels.every(channel => channel.levelDb === null && channel.clip === null && channel.limiter === null));
    assert.deepEqual(result.snapshot.channels.map(channel => [channel.label, channel.gainDb, channel.delayMs, channel.crossover]),
      before.channels.map(channel => [channel.label, channel.gainDb, channel.delayMs, channel.crossover]));
    assert.deepEqual(commands(start), [
      [0x22], [0x29, slot - 1], [0x26, ...paddedName],
      ...(fir ? [[0x14]] : []),
      [0x22], [0x29, slot - 1], [0x21, slot], [0x12],
      [0x22], [0x29, slot - 1], [0x27, 0], [0x14],
    ]);
    await assert.rejects(controller.setGain(11, -7), /fresh meter sample/i);
    const deadline = performance.now() + 1_500;
    while (controller.getSnapshot().awaitingFreshMeters && performance.now() < deadline) await delay(10);
    assert.equal(controller.getSnapshot().awaitingFreshMeters, false);
  });
}

for (const checked of [true, false]) {
  test(`FIR store checks the naming ACK's active slot before flash (reviewed active: ${checked})`, async t => {
    const { controller, requests, commands, slot } = await fixture(t, 'FIR408 V0113P', 'wrong-active-name-ack');
    const directory = await controller.getPresets();
    const start = requests.length;
    await assert.rejects(controller.storePreset(slot, approvedName, directory.slots[slot].revision, false,
      checked ? directory.active : undefined), /preset save could not be verified/i);
    assert.deepEqual(commands(start).filter(([cmd]) => cmd === 0x26 || cmd === 0x21), [[0x26, ...paddedName]]);
    assert.equal(controller.getSnapshot().phase, 'error');
  });
}

for (const behavior of ['normal', 'live-name-updated'] as const) {
  test(`a checked FIR store accepts the confirmed live label when naming behavior is ${behavior}`, async t => {
    const { controller, slot, requests, commands } = await fixture(t, 'FIR408 V0113P', behavior);
    const reviewed = await controller.getPresets();
    const start = requests.length;
    const result = await controller.storePreset(slot, approvedName, reviewed.slots[slot].revision, false, reviewed.active);
    assert.equal(result.status, 'verified');
    assert.deepEqual(commands(start).filter(([cmd]) => cmd === 0x26 || cmd === 0x21), [[0x26, ...paddedName], [0x21, slot]]);
  });
}

test('a changed slot name or occupancy requires fresh overwrite approval before any save', async t => {
  const { controller, requests, commands, slot, state } = await fixture(t, 'FIR408 V0113P');
  const start = requests.length;
  state.occupied = true;
  const becameOccupied = await controller.storePreset(slot, approvedName, directoryName.toString('hex'), false);
  assert.equal(becameOccupied.status, 'stale');
  assert.equal(becameOccupied.slot.occupied, true);
  assert.equal(becameOccupied.slot.revision, directoryName.toString('hex'));
  state.rawName[13] = 0;
  const changedPadding = await controller.storePreset(slot, approvedName, directoryName.toString('hex'), true);
  assert.equal(changedPadding.status, 'stale');
  assert.equal(changedPadding.slot.name, 'Original');
  state.occupied = false;
  const becameEmpty = await controller.storePreset(slot, approvedName, changedPadding.slot.revision, true);
  assert.equal(becameEmpty.status, 'stale');
  assert.equal(becameEmpty.slot.occupied, false);
  assert.deepEqual(commands(start), [
    [0x22], [0x29, slot - 1], [0x22], [0x29, slot - 1], [0x22], [0x29, slot - 1],
  ]);
});

test('preset save waits longer for the flash ACK and interlocks other write IPCs', async t => {
  const { controller, requests, commands, slot } = await fixture(t, 'FIR408 V0113P', 'late-store-ack');
  const previous = controller.getSnapshot();
  const start = requests.length;
  const save = controller.storePreset(slot, approvedName, directoryName.toString('hex'), false);
  await assert.rejects(controller.setGain(11, -7), /preset store/i);
  await assert.rejects(controller.setRoute(6, 0, '000000000000000000'), /preset store/i);
  await assert.rejects(controller.recallPreset(slot, directoryName.toString('hex')), /preset store/i);
  await assert.rejects(controller.storePreset(slot, approvedName, directoryName.toString('hex'), false), /preset store/i);
  assert.equal(controller.getSnapshot(), previous);
  assert.equal((await save).status, 'verified');
  const wire = commands(start);
  assert.deepEqual(wire.filter(([command]) => [0x26, 0x21, 0x12].includes(command)),
    [[0x26, ...paddedName], [0x21, slot], [0x12]]);
});

for (const behavior of ['bad-name-ack', 'bad-name-index', 'changed-name', 'changed-occupancy',
  'duplicate-ack-only', 'unoccupied-after-store', 'bad-stored-name', 'bad-active-slot', 'bad-active-name'] as const) {
  test(`preset save ${behavior} stops without retrying or publishing success`, async t => {
    const { controller, requests, commands, slot } = await fixture(t, 'FIR408 V0113P', behavior);
    const start = requests.length;
    await assert.rejects(controller.storePreset(slot, approvedName, directoryName.toString('hex'), false),
      /preset save could not be verified/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(controller.getSnapshot().activePreset, null);
    const wire = commands(start);
    const namingOnly = ['bad-name-ack', 'bad-name-index', 'changed-name', 'changed-occupancy'].includes(behavior);
    assert.deepEqual(wire.filter(([command]) => [0x26, 0x21, 0x12].includes(command)),
      namingOnly ? [[0x26, ...paddedName]] : [[0x26, ...paddedName], [0x21, slot], [0x12]]);
    if (behavior === 'duplicate-ack-only') assert.deepEqual(wire.at(-1), [0x12]);
  });
}

test('preset save rejects invalid names, destinations and approval before I/O', async t => {
  const { controller, requests, commands, slot } = await fixture(t, 'FIR408 V0113P');
  const revision = directoryName.toString('hex');
  const start = requests.length;
  await assert.rejects(controller.storePreset(0, 'Value', revision, false), /user preset slot/i);
  await assert.rejects(controller.storePreset(20, 'Value', revision, false), /user preset slot/i);
  for (const name of ['', '  ', '15 characters!!', 'ä', 'A\u0000B', 'A\tB']) {
    await assert.rejects(controller.storePreset(slot, name, revision, false), /preset name/i);
  }
  await assert.rejects(controller.storePreset(slot, 'Value', 'invalid', false), /read the preset slot/i);
  await assert.rejects(controller.storePreset(slot, 'Value', revision, undefined!), /overwrite approval/i);
  assert.deepEqual(commands(start), []);
});


test('FIR408 can acknowledge the preset name with a generic ACK', async t => {
  const { controller, slot } = await fixture(t, 'FIR408 V0113P', 'generic-name-ack');
  const result = await controller.storePreset(slot, 'ABCDEFGHIJKLMN', directoryName.toString('hex'), false);
  assert.equal(result.status, 'verified');
  assert.equal(result.slot.name, 'ABCDEFGHIJKLMN');
});
