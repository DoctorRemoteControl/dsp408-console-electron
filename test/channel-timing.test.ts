import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { ChannelState } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

function timing({ delayMs, polarityInverted }: ChannelState) {
  return { delayMs, polarityInverted };
}

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`reads ${firmware} channel timing across configuration blocks with the original LAN requests`, async t => {
    const fir = firmware === 'FIR408 V0113P';
    const fields = new Map<number, number>();
    function storeWord(address: number, value: number) {
      fields.set(address, value & 0xff);
      fields.set(address + 1, value >>> 8);
    }
    // InA delay starts in block 0x03 on both profiles. V0104 also stores InA polarity there.
    storeWord(fir ? 148 : 150, fir ? 1 : 0x0100);
    storeWord(fir ? 150 : 152, 6);
    storeWord(fir ? 286 : 290, 2);
    storeWord(fir ? 288 : 292, 65_281);
    // V0104 Out7 gain/polarity are in block 0x19, its delay starts in block 0x1a.
    storeWord(fir ? 1318 : 1298, 0);
    storeWord(fir ? 1320 : 1300, 65_280);
    storeWord(fir ? 1426 : 1402, 1);
    storeWord(fir ? 1428 : 1404, 96);

    let polls = 0;
    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      if (!response) return response;
      if (request[3] === 0x40 && ++polls === 2) {
        const payload = Buffer.from(response.subarray(2, -3));
        payload[41] = 0x80;
        return encodeFrame(payload);
      }
      if (request[3] !== 0x27) return response;
      const payload = Buffer.from(response.subarray(2, -3));
      for (let offset = 0; offset < payload.length - 5; offset++) {
        const value = fields.get(request[4] * 50 + offset);
        if (value !== undefined) payload[offset + 5] = value;
      }
      return encodeFrame(payload);
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });

    const snapshot = await controller.connect(peer.target);
    assert.equal(snapshot.channels.length, 12);
    assert.deepEqual(timing(snapshot.channels[0]), { delayMs: 0.0625, polarityInverted: true });
    assert.deepEqual(timing(snapshot.channels[1]), { delayMs: null, polarityInverted: fir ? null : true });
    assert.deepEqual(timing(snapshot.channels[2]), { delayMs: 0, polarityInverted: false });
    assert.deepEqual(timing(snapshot.channels[10]), { delayMs: 680, polarityInverted: false });
    assert.deepEqual(timing(snapshot.channels[11]), { delayMs: 1, polarityInverted: true });
    assert.equal(peer.requests.length, fir ? 70 : 56);
    assert.deepEqual(peer.requests.filter(request => request[3] === 0x27).map(request => request[4]),
      Array.from({ length: fir ? 32 : 29 }, (_, index) => index));

    const written = await controller.setGain(11, -6);
    assert.equal(written.channels[11].name, 'Out8');
    assert.equal(written.channels[11].gainDb, -6);
    assert.deepEqual(written.channels.map(timing), snapshot.channels.map(timing));
    const deadline = performance.now() + 1_500;
    while (!controller.getSnapshot().channels[11].limiter && performance.now() < deadline) await delay(10);
    assert.equal(controller.getSnapshot().channels[11].limiter, true);
    assert.deepEqual(controller.getSnapshot().channels.map(timing), snapshot.channels.map(timing));

    const reconnecting = controller.connect(peer.target);
    assert.ok(controller.getSnapshot().channels.every(channel =>
      channel.delayMs === null && channel.polarityInverted === null));
    await reconnecting;
    assert.ok(controller.disconnect().channels.every(channel =>
      channel.delayMs === null && channel.polarityInverted === null));
  });
}
