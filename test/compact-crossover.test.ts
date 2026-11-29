import assert from 'node:assert/strict';
import test from 'node:test';

import { DesktopController } from '../src/controller';
import { encodeFrame } from '../src/protocol';
import { simulatedDsp } from './simulated-dsp';

for (const firmware of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P'] as const) {
  test(`${firmware}: crossover verifies dense selectors and only changes an independent pair`, async t => {
    const outputs = firmware.startsWith('DSP204') ? 4 : 6;
    const config = Buffer.alloc(928);
    for (let i = 0; i < 2; i++) config.writeUInt16LE(1 << i, 154 + 140 * i);
    for (let i = 0; i < outputs; i++) config.writeUInt16LE(1 << i, 394 + 100 * i);
    Buffer.from('7000d7000314', 'hex').copy(config, 310);
    const accepted: number[][] = [];
    let mismatch = false;
    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      if (request[3] === 0x27 && response) {
        const payload = response.subarray(2, -3);
        config.copy(payload, 5, request[4] * 50, request[4] * 50 + 50);
        return encodeFrame(payload);
      }
      if ([0x31, 0x32].includes(request[3])) {
        accepted.push([...request.subarray(3)]);
        const [command, selector, lo, hi, mode] = request.subarray(3);
        const address = selector < 2 ? 142 + 140 * selector : 310 + 100 * (selector - 2);
        const pass = Number(command === 0x31);
        config.writeUInt16LE(lo + 256 * hi, address + 2 * pass);
        config[address + 4 + pass] = mode;
        if (mismatch) config[address + 5 - pass] ^= 1;
        return encodeFrame(Buffer.from([1, 0, 1, 1]));
      }
      return response;
    });
    const controller = new DesktopController();
    t.after(async () => {controller.disconnect(); await peer.close();});
    const connected = await controller.connect(peer.target);
    assert.equal(connected.channels[2].crossover?.hp.writable, true);
    const result = await controller.setCrossover(4, 'hp', 1000, 'lr24', '7000d7000314');
    assert.equal(result.status, 'verified');
    assert.equal(result.companionUnchanged, true);
    assert.equal(result.snapshot.channels[2].crossover?.revision, 'aa00d7000a14');
    const last = await controller.setCrossover(3 + outputs, 'lp', 1000, 'lr12', '000000000000');
    assert.equal(last.status, 'verified');
    assert.deepEqual(accepted, [[0x32, 2, 170, 0, 10], [0x31, outputs + 1, 170, 0, 5]]);
    for (const invalid of [2, 3, 4 + outputs]) {
      await assert.rejects(controller.setCrossover(invalid, 'hp', 1000, 'lr24', '000000000000'), /crossover channel/i);
    }
    config[312] = 100;
    const stale = await controller.setCrossover(4, 'hp', 1000, 'lr24', 'aa00d7000a14');
    assert.equal(stale.status, 'stale');
    assert.equal(stale.snapshot.channels[2].crossover?.revision, 'aa0064000a14');
    config.writeUInt16LE(0b101, 394);
    config.writeUInt16LE(0, 594);
    await assert.rejects(controller.setCrossover(4, 'lp', 1000, 'lr24', 'aa0064000a14'), /linked/i);
    await assert.rejects(controller.setCrossover(6, 'lp', 1000, 'lr24', '000000000000'), /linked/i);
    config.writeUInt16LE(0x0108, 694);
    await assert.rejects(controller.setCrossover(5, 'lp', 1000, 'lr24', '000000000000'), /linked/i);
    assert.ok(controller.getSnapshot().channels.slice(2).every(channel => channel.linkGroup === null && channel.crossover?.lp.writable === false));
    assert.equal(accepted.length, 2);
    config.writeUInt16LE(8, 694);
    mismatch = true;
    await assert.rejects(controller.setCrossover(5, 'lp', 1000, 'lr24', '000000000000'), /verify|reconnect/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(accepted.length, 3);
  });
}
