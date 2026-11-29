import assert from 'node:assert/strict';
import test from 'node:test';

import { DesktopController } from '../src/controller';
import { encodeFrame } from '../src/protocol';
import { simulatedDsp } from './simulated-dsp';

for (const firmware of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P'] as const) {
  test(`${firmware}: native PEQ filters, both bypass scopes and the independent link guard`, async t => {
    const outputs = firmware.startsWith('DSP204') ? 4 : 6;
    const size = outputs === 4 ? 724 : 928;
    const config = Buffer.alloc(size);
    const base = 316 + 100 * (outputs - 1);
    const mask = (outputs === 4 ? 700 : 900) + 2 * (outputs + 1);
    const global = outputs === 4 ? 718 : 922;
    Buffer.from('7800aa002303', 'hex').copy(config, base + 30);
    Buffer.from('7a00b4002408', 'hex').copy(config, base + 48);
    config.writeUInt16LE(0x8001, mask);
    config.writeUInt16LE(0x4002, global);
    config.writeUInt16LE(0x8000 | (1 << (outputs - 1)), global + 2);
    for (let i = 0; i < outputs; i++) config.writeUInt16LE(1 << i, 394 + 100 * i);
    let corrupt: number | null = null;
    const writes: number[][] = [];
    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      const command = request[3];
      if (command === 0x27) {
        const start = 50 * request[4];
        const block = config.subarray(start, start + 50);
        return encodeFrame(Buffer.concat([Buffer.from([1, 0, 2 + block.length, 0x24, request[4]]), block]));
      }
      if (command === 0x33) {
        writes.push([...request.subarray(3)]);
        const actualMask = config.readUInt16LE(mask);
        const bit = 1 << request[5];
        request.subarray(6, 12).copy(config, base + request[5] * 6);
        config.writeUInt16LE(request[12] ? actualMask | bit : actualMask & ~bit, mask);
        if (corrupt !== null) config[corrupt] ^= 0x80;
        return encodeFrame(Buffer.from([1, 0, 1, 1]));
      }
      return response;
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });
    const connected = await controller.connect(peer.target);
    const last = outputs + 3;
    const bands = await controller.getPeq(last);
    assert.equal(bands.length, 9);
    assert.equal((await controller.getPeq(1)).length, 8);
    assert.equal(bands[5]?.filterType, 'lp6');
    assert.equal(bands[5]?.bypassed, false);
    assert.equal(bands[5]?.globalBypassed, true);
    assert.ok(connected.channels.every(channel => channel.polarityInverted === null));
    const target = { gainDb: -2, frequencyHz: 1000, q: 3, filterType: 'hp6', bypassed: true } as const;
    const verified = await controller.setPeq(last, 5, target, bands[5]!.revision);
    assert.equal(verified.status, 'verified');
    assert.equal(verified.band?.globalBypassed, true);
    assert.equal(config.readUInt16LE(mask), 0x8021);
    assert.equal(config.readUInt16LE(global), 0x4002);
    assert.equal(config.subarray(base + 48, base + 54).toString('hex'), '7a00b4002408');
    assert.deepEqual(writes, [[0x33, outputs + 1, 5, 100, 0, 170, 0, 35, 5, 1]]);
    for (const invalid of [2, 3, 4 + outputs]) await assert.rejects(controller.getPeq(invalid), /channel/i);
    await assert.rejects(controller.setPeq(last, 9, target, '00'), /band/i);

    let prior = verified.band!;
    for (const [gainDb, raw] of [[3.19, 151], [-3.19, 89], [3.2, 152], [-3.2, 88],
                                 [3.1, 151], [-3.1, 89], [12, 240], [-12, 0]]) {
      const edit = await controller.setPeq(last, 5, { ...target, gainDb }, prior.revision);
      assert.equal(edit.status, 'verified');
      assert.equal(config.readUInt16LE(base + 30), raw);
      assert.deepEqual(writes.at(-1)?.slice(3, 5), [raw, 0]);
      prior = edit.band!;
    }

    const verifiedWrites = writes.length;
    config.writeUInt16LE(0x8000, global + 2);
    const stale = await controller.setPeq(last, 5, target, prior.revision);
    assert.equal(stale.status, 'stale');
    assert.equal(stale.band?.globalBypassed, false);
    config.writeUInt16LE(1 | (1 << (outputs - 1)), 394);
    config.writeUInt16LE(0, 394 + 100 * (outputs - 1));
    await assert.rejects(controller.setPeq(last, 5, target, stale.band!.revision), /linked/i);
    assert.equal(writes.length, verifiedWrites);
    config.writeUInt16LE(1, 394);
    config.writeUInt16LE(1 << (outputs - 1), 394 + 100 * (outputs - 1));
    corrupt = global;
    await assert.rejects(controller.setPeq(last, 5, target, stale.band!.revision), /verified|reconnect/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(writes.length, verifiedWrites + 1);
  });
}
