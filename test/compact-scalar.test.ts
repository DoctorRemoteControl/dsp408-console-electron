import assert from 'node:assert/strict';
import test from 'node:test';

import { DesktopController } from '../src/controller';
import { encodeFrame } from '../src/protocol';
import { simulatedDsp } from './simulated-dsp';

for (const firmware of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P'] as const) {
  test(`${firmware} checks gain, mute and delay with exact physical selectors`, async t => {
    const outputs = firmware.startsWith('DSP204') ? 4 : 6;
    const data = Buffer.alloc(928);
    const mute = outputs === 4 ? 698 : 898;
    data.writeUInt16LE(0x4002, mute - 2);
    data.writeUInt16LE(0x8002, mute);
    data.writeUInt16LE(1, 154);
    data.writeUInt16LE(2, 294);
    for (let i = 0; i < outputs; i++) {
      data.writeUInt16LE(280, 388 + 100 * i);
      data.writeUInt16LE(1, 390 + 100 * i);
      data.writeUInt16LE(192, 392 + 100 * i);
      data.writeUInt16LE(1 << i, 394 + 100 * i);
    }
    let mismatch = false;
    const writes: number[][] = [];
    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      const command = request[3];
      if (command === 0x27 && response) {
        const payload = response.subarray(2, -3);
        data.copy(payload, 5, request[4] * 50, request[4] * 50 + 50);
        return encodeFrame(payload);
      }
      if ([0x34, 0x35, 0x38].includes(command)) {
        const [selector, value, high] = request.subarray(4);
        writes.push([...request.subarray(3)]);
        if (command === 0x35) {
          const offset = selector < 2 ? mute - 2 : mute;
          const bit = 1 << (selector < 2 ? selector : selector - 2);
          const old = data.readUInt16LE(offset);
          data.writeUInt16LE((value ? old | bit : old & ~bit) ^ (mismatch ? 0x8000 : 0), offset);
        } else {
          const start = selector < 2 ? 148 + 140 * selector : 388 + 100 * (selector - 2);
          data.writeUInt16LE(value + 256 * high, start + (command === 0x38 ? 4 : 0));
        }
        return encodeFrame(Buffer.from([1, 0, 1, 1]));
      }
      return response;
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });
    const connected = await controller.connect(peer.target);
    const last = outputs + 3;
    assert.equal(connected.channels.at(-1)?.index, last);
    assert.equal(connected.channels.at(-1)?.gainDb, 0);
    assert.equal(connected.channels.at(-1)?.delayMs, 2);
    assert.equal(connected.channels.at(-1)?.polarityInverted, null);
    assert.equal(connected.channels.at(-1)?.gainWritable, true);
    assert.equal(connected.activePreset, null);
    assert.equal((await controller.setGain(last, -6)).channels.at(-1)?.gainDb, -6);
    assert.equal((await controller.setDelay(0, 1.01)).channels[0].delayMs, 1);
    assert.equal((await controller.setMute(last, true)).channels.at(-1)?.muted, true);
    assert.equal(data.readUInt16LE(mute), 0x8002 | (1 << (outputs - 1)));
    assert.equal(data.readUInt16LE(390 + 100 * (outputs - 1)), 1);
    assert.deepEqual(writes, [[0x34, outputs + 1, 220, 0], [0x38, 0, 96, 0], [0x35, outputs + 1, 1]]);
    for (const invalid of [2, 3, 4 + outputs]) {
      await assert.rejects(controller.setGain(invalid, 0), /channel/i);
    }
    await assert.rejects(controller.setPolarity(last, false), /read-only/i);
    await assert.rejects(controller.getPresets(), /read-only/i);
    data.writeUInt16LE(290, 388);
    await assert.rejects(controller.setDelay(4, 4), /changed/i);
    assert.equal(controller.getSnapshot().channels[2].gainDb, 1);
    data.writeUInt16LE(3, 394);
    data.writeUInt16LE(0, 494);
    await assert.rejects(controller.setGain(4, 0), /linked/i);
    await assert.rejects(controller.setMute(5, true), /linked/i);
    assert.equal(writes.length, 3);
    mismatch = true;
    await assert.rejects(controller.setMute(last, false), /verify|reconnect/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(writes.length, 4);
  });
}
