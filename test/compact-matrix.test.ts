import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopController } from '../src/controller';
import { encodeFrame } from '../src/protocol';
import { simulatedDsp } from './simulated-dsp';

for (const firmware of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P'] as const) {
  test(`${firmware}: compact matrix checks complete physical rows and permits linked owner and follower edits`, async t => {
    const outputs = firmware.startsWith('DSP204') ? 4 : 6;
    const storage = Buffer.alloc(outputs === 4 ? 724 : 928);
    for (let output = 0; output < outputs; output++) {
      Buffer.from('010050001801', 'hex').copy(storage, 304 + 100 * output);
      storage.writeUInt16LE(1 << output, 394 + 100 * output);
    }
    storage.writeUInt16LE(1 | (1 << (outputs - 1)), 394);
    storage.writeUInt16LE(0, 394 + 100 * (outputs - 1));
    const sent: number[][] = [];
    let corrupt = false;
    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      const cmd = request[3];
      if (cmd === 0x27) {
        const start = 50 * request[4];
        const data = storage.subarray(start, start + 50);
        return encodeFrame(Buffer.concat([Buffer.from([1, 0, data.length + 2, 0x24, request[4]]), data]));
      }
      if (cmd === 0x3a || cmd === 0x41) {
        sent.push([...request.subarray(3)]);
        const address = 304 + 100 * (request[4] - 2);
        if (cmd === 0x3a) storage.writeUInt16LE(request[5], address);
        else request.subarray(6, 8).copy(storage, address + 2 + 2 * request[5]);
        if (corrupt) storage[395] ^= 1;
        return encodeFrame(Buffer.from([1, 0, 1, 1]));
      }
      return response;
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });
    await controller.connect(peer.target);
    const marker = peer.requests.length;
    const before = await controller.getMatrix();
    const last = outputs + 3;
    assert.deepEqual(before.map(row => row?.index), Array.from({length: outputs}, (_, i) => i + 4));
    assert.deepEqual(before[0]?.gainsDb, [-20, 0]);
    assert.equal(before[0]?.revision, '010050001801');
    assert.deepEqual(peer.requests.slice(marker).map(req => [...req.subarray(3)]),
      Array.from({length: outputs}, (_, i) => [0x27, 6 + 2 * i]));

    const follower = await controller.setMatrixGain(last, 1, -6.29, before.at(-1)!.revision);
    assert.equal(follower.status, 'verified');
    assert.deepEqual(follower.row?.gainsDb, [-20, -6.2]);
    assert.equal(follower.row?.mask, 1);
    assert.equal(storage.subarray(304, 310).toString('hex'), '010050001801');
    const owner = await controller.setRoute(4, 3, before[0]!.revision);
    assert.equal(owner.status, 'verified');
    assert.equal(owner.row?.revision, '030050001801');
    assert.equal((await controller.getMatrix()).at(-1)?.revision, follower.row?.revision);
    assert.deepEqual(sent, [[0x41, outputs + 1, 1, 218, 0], [0x3a, 2, 3]]);

    for (const invalid of [1, 3, 4 + outputs]) await assert.rejects(controller.setRoute(invalid, 3, owner.row!.revision), /output channel/i);
    await assert.rejects(controller.setRoute(4, 4, owner.row!.revision), /route mask/i);
    await assert.rejects(controller.setMatrixGain(4, 2, -6, owner.row!.revision), /input/i);
    storage.writeUInt16LE(281, 308);
    const partial = (await controller.getMatrix())[0]!;
    assert.deepEqual(partial?.gainsDb, [-20, null]);
    assert.equal(partial.mask, 3);
    await assert.rejects(controller.setMatrixGain(4, 0, -6, partial.revision), /reliable|read the routing row/i);
    assert.equal(sent.length, 2);
    storage.writeUInt16LE(279, 308);
    const stale = await controller.setRoute(4, 0, owner.row!.revision);
    assert.equal(stale.status, 'stale');
    storage.writeUInt16LE(0x8003, 304);
    const invalidRoute = (await controller.getMatrix())[0]!;
    assert.equal(invalidRoute?.mask, null);
    assert.deepEqual(invalidRoute?.gainsDb, [-20, -0.1]);
    const invalid = await controller.setRoute(4, 0, stale.row!.revision);
    assert.deepEqual(invalid, {status: 'stale', row: invalidRoute});
    await assert.rejects(controller.setRoute(4, 0, invalidRoute.revision), /reliable/i);
    assert.equal(sent.length, 2);
    storage.writeUInt16LE(3, 304);
    corrupt = true;
    await assert.rejects(controller.setRoute(4, 0, stale.row!.revision), /verified|reconnect/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(sent.length, 3);
  });
}
