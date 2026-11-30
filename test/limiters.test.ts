import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const out6 = 9;
const classicRecord = Buffer.from('090063000400b400', 'hex');
const firRecord = Buffer.concat([Buffer.from([0x0f, 0]), classicRecord]);
const update = { thresholdDb: -80.49, ratio: 7, attackMs: 999, releaseMs: 3000, kneeDb: 12 };

async function fixture(t: TestContext, firmware: Firmware, behavior: 'normal' | 'bad-ack' | 'no-readback' | 'mismatch' = 'normal') {
  const fir = firmware === 'FIR408 V0113P';
  const address = (index: number) => fir ? 658 + 108 * (index - 4) : 664 + 104 * (index - 4);
  const record = fir ? firRecord : classicRecord;
  const data = Buffer.alloc(1556);
  for (let index = 4; index < 12; index++) record.copy(data, address(index));
  let wrote = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    const [command, selector] = request.subarray(3);
    if (command === 0x3f) {
      assert.equal(selector, out6);
      assert.equal(request.length, fir ? 15 : 13);
      request.copy(data, address(selector), 5);
      wrote = true;
      if (behavior === 'mismatch') data[address(selector) + (fir ? 7 : 5)] ^= 0x01;
      if (behavior === 'bad-ack') return encodeFrame(Buffer.from([1, 0, 2, 1, 0]));
      return response;
    }
    if (!response || command !== 0x27) return response;
    if (wrote && behavior === 'no-readback' && selector === 24) return null;
    const payload = Buffer.from(response.subarray(2, -3));
    for (let index = 4; index < 12; index++) {
      const start = address(index);
      for (let position = start; position < start + record.length; position++) {
        if (Math.floor(position / 50) === selector) payload[5 + position % 50] = data[position];
      }
    }
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => [...request.subarray(3)]);
  return { controller, requests: peer.requests, commands, address, data };
}

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`${firmware} reads only the required limiter blocks on demand`, async t => {
    const { controller, requests, commands, address, data } = await fixture(t, firmware);
    const fir = firmware === 'FIR408 V0113P';
    assert.equal(requests.length, fir ? 70 : 56);
    const start = requests.length;
    const rows = await controller.getLimiters();
    assert.deepEqual(commands(start), (fir ? [13, 15, 17, 19, 21, 23, 24, 26, 28] : [13, 15, 17, 19, 21, 23, 25, 27])
      .map(block => [0x27, block]));
    assert.deepEqual(rows, Array.from({ length: 8 }, (_, output) => ({
      index: output + 4, thresholdDb: 0, ratio: fir ? 15 : null, attackMs: 10, releaseMs: 100, kneeDb: 4,
      writable: true, revision: (fir ? firRecord : classicRecord).toString('hex'),
    })));

    const offset = fir ? 2 : 0;
    if (fir) data.writeUInt16LE(0x1234, address(out6));
    data.writeUInt16LE(0xabcd, address(out6) + offset + 4);
    data.writeUInt16LE(8, address(out6 + 1) + offset + 2);
    data.writeUInt16LE(221, address(out6 + 2) + offset + 6);
    const actual = await controller.getLimiters();
    assert.equal(actual[5]?.ratio, fir ? 0x1234 : null);
    assert.equal(actual[5]?.kneeDb, 0xabcd);
    assert.equal(actual[5]?.writable, false);
    assert.equal(actual[6], null);
    assert.equal(actual[7], null);
    assert.deepEqual(actual[0], rows[0]);
  });

  test(`${firmware} writes and verifies the complete output limiter record`, async t => {
    const { controller, requests, commands } = await fixture(t, firmware);
    const before = (await controller.getLimiters())[5]!;
    const start = requests.length;
    const fir = firmware === 'FIR408 V0113P';
    const result = await controller.setLimiter(out6, {
      ...update, ratio: fir ? 7 : null, kneeDb: fir ? 12 : 3.95,
    }, before.revision);
    assert.equal(result.status, 'verified');
    assert.deepEqual(result.limiter, {
      index: out6, thresholdDb: -80, ratio: fir ? 7 : null, attackMs: 999, releaseMs: 3000,
      kneeDb: fir ? 12 : 3, writable: true, revision: fir ? '0700e603b70b0c001400' : 'e603b70b03001400',
    });
    const reads = fir ? [[0x27, 23], [0x27, 24]] : [[0x27, 23]];
    assert.deepEqual(commands(start), [
      ...reads,
      [0x3f, out6, ...(fir ? [7, 0] : []), 0xe6, 3, 0xb7, 0x0b, fir ? 12 : 3, 0, 20, 0],
      ...reads,
    ]);
  });
}

test('limiter staleness includes the entire ratio word and blocks an uneditable record', async t => {
  const { controller, requests, commands, address, data } = await fixture(t, 'FIR408 V0113P');
  const before = (await controller.getLimiters())[5]!;
  data[address(out6) + 1] = 1;
  const start = requests.length;
  const result = await controller.setLimiter(out6, update, before.revision);
  assert.equal(result.status, 'stale');
  assert.equal(result.limiter?.ratio, 271);
  assert.equal(result.limiter?.writable, false);
  await assert.rejects(controller.setLimiter(out6, update, result.limiter!.revision), /read-only/i);
  assert.deepEqual(commands(start), [[0x27, 23], [0x27, 24], [0x27, 23], [0x27, 24]]);
});

test('limiter ACK with a changed high knee byte returns actual settings without retrying', async t => {
  const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P', 'mismatch');
  const before = (await controller.getLimiters())[5]!;
  const start = requests.length;
  const result = await controller.setLimiter(out6, update, before.revision);
  assert.equal(result.status, 'mismatch');
  assert.equal(result.limiter?.kneeDb, 268);
  assert.equal(result.limiter?.writable, false);
  assert.equal(controller.getSnapshot().phase, 'connected');
  assert.equal(commands(start).filter(([command]) => command === 0x3f).length, 1);
});

for (const behavior of ['bad-ack', 'no-readback'] as const) {
  test(`limiter ${behavior} ends the session with no retry`, async t => {
    const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P', behavior);
    const before = (await controller.getLimiters())[5]!;
    const start = requests.length;
    await assert.rejects(controller.setLimiter(out6, update, before.revision),
      behavior === 'bad-ack' ? /did not acknowledge/i : /could not be read back/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    const wire = commands(start);
    assert.equal(wire.filter(([command]) => command === 0x3f).length, 1);
    assert.deepEqual(wire.filter(([command]) => command === 0x27),
      behavior === 'bad-ack' ? [[0x27, 23], [0x27, 24]] : [[0x27, 23], [0x27, 24], [0x27, 23], [0x27, 24]]);
  });
}

test('limiter write rejects fractional timings, FIR fraction knee, and invalid arguments before I/O', async t => {
  const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P');
  const before = (await controller.getLimiters())[5]!;
  const start = requests.length;
  await assert.rejects(controller.setLimiter(3, update, before.revision), /output channel/i);
  await assert.rejects(controller.setLimiter(out6, update, classicRecord.toString('hex')), /read the limiter/i);
  for (const data of [{ attackMs: 1.5 }, { releaseMs: 9 }, { ratio: 16 }, { kneeDb: 4.5 }, { thresholdDb: 21 }]) {
    await assert.rejects(controller.setLimiter(out6, { ...update, ...data }, before.revision), /limiter/i);
  }
  assert.deepEqual(commands(start), []);
});
