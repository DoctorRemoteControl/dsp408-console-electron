import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MiniPresetSimulation } from '../src/mini-simulation.js';

for (const firmware of ['4x4MINI V010', '4x4MINIPRO V010'] as const) {
  test(firmware + ' local store, recall and independent readback', () => {
    const sim = new MiniPresetSimulation(firmware);
    const initial = sim.read();
    assert.equal(initial.active.name, 'Unsaved Live');
    assert.deepEqual(initial.slots.filter(s => s.occupied).map(s => s.slot), [0, 1, 30]);
    assert.throws(() => sim.recall(2));
    assert.throws(() => sim.store(0, 'Factory', null));
    assert.throws(() => sim.store(30, 'Overwrite', null));
    sim.recall(1);
    sim.setMute(true);
    sim.store(2, 'Live copy', null);
    assert.equal(sim.read().active.slot, 2);
    sim.recall(0);
    assert.equal(sim.read().channels[4].muted, false);
    sim.recall(2);
    assert.equal(sim.read().channels[4].muted, true);
    assert.equal(sim.read().channels[4].delayMs, 1);
    assert.equal(sim.read().active.name, 'Live copy');
    assert.equal(sim.read().testTone.sourceRaw, 0);
    const previous = sim.read().slots[30];
    sim.store(30, '', previous.revision);
    assert.throws(() => sim.store(30, 'stale', previous.revision));
    assert.equal(sim.read().slots[30].occupied, true);
    sim.recall(30);
    assert.equal(sim.read().active.name, '');
  });
}
