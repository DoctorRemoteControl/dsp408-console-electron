import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopController } from '../src/controller';
import { encodeFrame } from '../src/protocol';
import { simulatedDsp } from './simulated-dsp';

function words(...values: number[]) {
  const data = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => data.writeUInt16LE(value, 2 * i));
  return data;
}

for (const firmware of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P'] as const) {
  test(`${firmware}: checked physical gate, compressor and limiter writes verify companion values and live LIMIT`, async t => {
    const outputs = firmware.startsWith('DSP204') ? 4 : 6;
    const storage = Buffer.alloc(outputs === 4 ? 724 : 928);
    const flags = (1 << outputs) - 1;
    for (let input = 0; input < 2; input++) {
      words(1, 99, 19, 80).copy(storage, 24 + 140 * input);
      storage.writeUInt16LE(1 << input, 154 + 140 * input);
    }
    for (let output = 0; output < outputs; output++) {
      words(0, 4, 199, 3, 180, 5, 299, 4, 220).copy(storage, 370 + 100 * output);
      storage.writeUInt16LE(1 << output, 394 + 100 * output);
    }

    const sent: number[][] = [];
    let corrupt = false;
    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      const cmd = request[3];
      if (cmd === 0x27) {
        const start = 50 * request[4];
        const data = storage.subarray(start, start + 50);
        return encodeFrame(Buffer.concat([Buffer.from([1, 0, data.length + 2, 0x24, request[4]]), data]));
      }
      if (cmd === 0x40) {
        return encodeFrame(Buffer.from([1, 0, 39, 0x40, ...Buffer.alloc(36), flags, flags]));
      }
      if (cmd === 0x30 || cmd === 0x3e || cmd === 0x3f) {
        sent.push([...request.subarray(3)]);
        const output = request[4] - 2;
        const base = cmd === 0x3e ? 24 + 140 * request[4] : 370 + 100 * output + (cmd === 0x3f ? 10 : 0);
        request.subarray(5).copy(storage, base);
        if (corrupt) storage[370 + 100 * output + 2] ^= 1;
        return encodeFrame(Buffer.from([1, 0, 1, 1]));
      }
      return response;
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });
    await controller.connect(peer.target);
    const gates = await controller.getGates();
    const compressors = await controller.getCompressors();
    const limiters = await controller.getLimiters();
    const last = outputs + 3;
    assert.deepEqual(gates.map(row => row?.index), [0, 1]);
    assert.deepEqual(compressors.map(row => row?.index), Array.from({length: outputs}, (_, i) => i + 4));
    assert.deepEqual(limiters.map(row => row?.index), compressors.map(row => row?.index));
    const meter = () => controller.getSnapshot().channels.find(channel => channel.index === last)?.panelLimit;
    const hasLimit = async (expected: boolean) => {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => { clearInterval(check); reject(new Error('No updated LIMIT sample')); }, 1800);
        const check = setInterval(() => {
          if (meter() !== expected) return;
          clearInterval(check);
          clearTimeout(timeout);
          resolve();
        }, 20);
      });
    };
    assert.equal(meter(), false);

    const gate = gates[1]!;
    const comp = compressors.at(-1)!;
    const limit = limiters.at(-1)!;
    const gateChange = { ...gate, thresholdDb: -51.99, attackMs: 5, releaseMs: 110, holdMs: 45 };
    const compChange = { ...comp, thresholdDb: -4.99, ratio: 3, attackMs: 15, releaseMs: 125, kneeDb: 5 };
    const limitChange = { ...limit, thresholdDb: -3.99, attackMs: 20, releaseMs: 210, kneeDb: 6 };
    assert.equal((await controller.setGate(1, gateChange, gate.revision)).status, 'verified');
    assert.equal((await controller.setCompressor(last, compChange, comp.revision)).status, 'verified');
    await hasLimit(true);
    const stale = await controller.setLimiter(last, limitChange, limit.revision);
    assert.equal(stale.status, 'stale');
    const updated = await controller.setLimiter(last, limitChange, stale.limiter!.revision);
    assert.equal(updated.status, 'verified');
    assert.equal(updated.limiter?.ratio, null);
    const currentComp = (await controller.getCompressors()).at(-1)!;
    assert.equal((await controller.setCompressor(last, { ...compChange, ratio: 0 }, currentComp.revision)).status, 'verified');
    await hasLimit(true);
    const currentLimit = (await controller.getLimiters()).at(-1)!;
    assert.equal((await controller.setLimiter(last, { ...limitChange, thresholdDb: 20 }, currentLimit.revision)).status, 'verified');
    await hasLimit(false);
    await assert.rejects(controller.setCompressor(1, compChange, comp.revision), /output channel/i);
    await assert.rejects(controller.setLimiter(last + 1, limitChange, limit.revision), /output channel/i);
    await assert.rejects(controller.setGate(2, gateChange, gate.revision), /gate input/i);
    assert.deepEqual(sent, [
      [0x3e, 1, ...words(4, 109, 44, 77)],
      [0x30, outputs + 1, ...words(3, 14, 124, 5, 171)],
      [0x3f, outputs + 1, ...words(19, 209, 6, 173)],
      [0x30, outputs + 1, ...words(0, 14, 124, 5, 171)],
      [0x3f, outputs + 1, ...words(19, 209, 6, 220)],
    ]);
    const baseline = (await controller.getLimiters()).at(-1)!;
    storage.writeUInt16LE(1 | (1 << (outputs - 1)), 394);
    storage.writeUInt16LE(0, 394 + 100 * (outputs - 1));
    await assert.rejects(controller.setLimiter(last, limitChange, baseline.revision), /linked/i);
    assert.equal(sent.length, 5);
    storage.writeUInt16LE(1, 394);
    storage.writeUInt16LE(1 << (outputs - 1), 394 + 100 * (outputs - 1));
    corrupt = true;
    await assert.rejects(controller.setLimiter(last, limitChange, baseline.revision), /verified|reconnect/i);
    assert.equal(controller.getSnapshot().phase, 'error');
  });
}

test('a malformed compact dynamics ACK requires reconnect and sends the write only once', async t => {
  const firmware = 'DSP204 V0104';
  const storage = Buffer.alloc(724);
  words(1, 99, 19, 80).copy(storage, 24);
  storage.writeUInt16LE(1, 154);
  storage.writeUInt16LE(2, 294);
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    if (request[3] === 0x27) {
      const start = 50 * request[4];
      const data = storage.subarray(start, start + 50);
      return encodeFrame(Buffer.concat([Buffer.from([1, 0, data.length + 2, 0x24, request[4]]), data]));
    }
    if (request[3] === 0x3e) return encodeFrame(Buffer.from([1, 0, 2, 1, 5]));
    return response;
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  const gate = (await controller.getGates())[0]!;
  await assert.rejects(controller.setGate(0, { ...gate, thresholdDb: -51.5 }, gate.revision), /did not acknowledge/i);
  assert.equal(controller.getSnapshot().phase, 'error');
  assert.equal(peer.requests.filter(request => request[3] === 0x3e).length, 1);
});
