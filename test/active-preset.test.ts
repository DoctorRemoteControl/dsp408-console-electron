import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

function presetDsp(firmware: Firmware, preset: { slot: number | null; name: Buffer }) {
  let meterPolls = 0;
  return simulatedDsp(firmware, 'normal', (request, response) => {
    if (request[3] === 0x14) {
      return preset.slot === null ? null : encodeFrame(Buffer.from([1, 0, 2, 0x14, preset.slot]));
    }
    if (!response) return response;
    if (request[3] === 0x40 && ++meterPolls === 2) {
      const payload = Buffer.from(response.subarray(2, -3));
      payload[41] = 0x80;
      return encodeFrame(payload);
    }
    if (request[3] === 0x27 && request[4] === 0) {
      const payload = Buffer.from(response.subarray(2, -3));
      payload[6] = 0x21;
      preset.name.copy(payload, 7);
      payload[21] = 0x21;
      return encodeFrame(payload);
    }
    if (request[3] === 0x29) {
      const payload = Buffer.from(response.subarray(2, -3));
      Buffer.from('Directory name').copy(payload, 5);
      return encodeFrame(payload);
    }
    return response;
  });
}

for (const [firmware, maxSlot, startupPackets] of [['DSP408 V0104', 20, 56], ['FIR408 V0113P', 19, 70]] as const) {
  test(`uses the existing ${firmware} startup reads for the active preset`, async t => {
    const fixture: { slot: number; name: Buffer } = {
      slot: maxSlot,
      name: Buffer.from([0x20, 0x3c, 0x26, 0x22, 0, 0x1f, 0x7f, 0xff, 0x7e, 0x3e, 0x20, 0, 0x20, 0]),
    };
    const peer = await presetDsp(firmware, fixture);
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });

    const preset = { slot: maxSlot, name: ' <&"????~>' };
    const snapshot = await controller.connect(peer.target);
    assert.deepEqual(snapshot.activePreset, preset);
    assert.equal(peer.requests.length, startupPackets);
    assert.equal(peer.requests.filter(request => request[3] === 0x14).length, 1);

    const afterGain = await controller.setGain(11, -6);
    assert.deepEqual(afterGain.activePreset, preset);
    const deadline = performance.now() + 1_500;
    while (!controller.getSnapshot().channels[11].limiter && performance.now() < deadline) {
      await delay(10);
    }
    assert.equal(controller.getSnapshot().channels[11].limiter, true);
    assert.deepEqual(controller.getSnapshot().activePreset, preset);

    fixture.name = Buffer.from([0x20, 0, 0x20]);
    const reconnecting = controller.connect(peer.target);
    assert.equal(controller.getSnapshot().activePreset, null);
    assert.deepEqual((await reconnecting).activePreset, { slot: maxSlot, name: null });

    fixture.slot = 0;
    assert.deepEqual((await controller.connect(peer.target)).activePreset, { slot: 0, name: null });
    assert.equal(controller.disconnect().activePreset, null);
  });

  test(`an out-of-range ${firmware} slot leaves only the configuration name`, async t => {
    const peer = await presetDsp(firmware, { slot: maxSlot + 1, name: Buffer.from('Active config') });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });

    assert.deepEqual((await controller.connect(peer.target)).activePreset, { slot: null, name: 'Active config' });
    assert.equal(peer.requests.length, startupPackets + 1);
    assert.equal(peer.requests.filter(request => request[3] === 0x14).length, 2);
  });
}

test('an absent optional slot still shows the configuration name and hides an empty preset', async t => {
  const fixture = { slot: null, name: Buffer.from('Local only') };
  const peer = await presetDsp('FIR408 V0113P', fixture);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });

  assert.deepEqual((await controller.connect(peer.target)).activePreset, { slot: null, name: 'Local only' });
  fixture.name = Buffer.alloc(14, 0x20);
  assert.equal((await controller.connect(peer.target)).activePreset, null);
});
