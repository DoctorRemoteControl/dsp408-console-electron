import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const fir = 'FIR408 V0113P';
const channels = [
  { index: 0, tap: 0, first: 0, last: 39 },
  { index: 1, tap: 2048, first: 157, last: 196 },
  { index: 11, tap: 15360, first: 1181, last: 1220 },
];
const coefficients = Array.from({ length: 512 }, (_, index) => Math.fround(index * (index % 2 ? -0.00001 : 0.0002)));
coefficients[0] = -0;
coefficients[1] = 2 ** -149;
coefficients[511] = Math.fround(3.4028234663852886e38);

type Intercept = (payload: Buffer, window: number, send: (frame: Buffer) => void) => Buffer | null;

async function fixture(t: TestContext, index: number, intercept?: Intercept, firmware: Firmware = fir) {
  const region = channels.find(channel => channel.index === index)!;
  let connected = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response, send) => {
    if (!connected || request[3] !== 0x56) return response;
    assert.equal(request[4], 0);
    const window = request.readUInt16LE(5);
    const payload = Buffer.alloc(59, 0xff);
    payload.set([1, 0, 56, 0x56, 0, window >>> 8, window & 0xff]);
    for (let slot = 0; slot < 13; slot++) {
      const tap = window * 13 + slot - region.tap;
      if (tap >= 0 && tap < 512) payload.writeFloatLE(coefficients[tap], 7 + slot * 4);
    }
    return intercept ? intercept(payload, window, send) : encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  connected = true;
  const startupRequests = peer.requests.slice();
  const commands = () => peer.requests.slice(startupRequests.length).filter(request => request[3] !== 0x40);
  return { controller, startupRequests, commands };
}

for (const { index, first, last } of channels) {
  test(`FIR coefficient channel ${index} reads only the selected 512 taps from its 40 shared windows`, async t => {
    const { controller, startupRequests, commands } = await fixture(t, index);
    assert.equal(startupRequests.length, 70);
    assert.deepEqual(await controller.readFirCoefficients(index), coefficients);
    assert.deepEqual(commands().map(request => [...request]), Array.from({ length: 40 }, (_, offset) => {
      const window = first + offset;
      return [0, 1, 4, 0x56, 0, window & 0xff, window >>> 8];
    }));
    assert.equal(commands().at(-1)?.readUInt16LE(5), last);
    assert.equal(controller.getSnapshot().phase, 'connected');
  });
}

test('coefficient reads keep all windows together before a queued setting change', async t => {
  const { controller, commands } = await fixture(t, 11);
  const reading = controller.readFirCoefficients(11);
  const change = controller.setGain(11, -6);
  assert.deepEqual(await reading, coefficients);
  assert.equal((await change).channels[11].gainDb, -6);
  const wire = commands().map(request => request[3]);
  assert.deepEqual(wire, [...Array<number>(40).fill(0x56), 0x34, 0x27]);
});

test('ignores wrong bank and window echoes while accepting the requested reply', async t => {
  const { controller, commands } = await fixture(t, 1, (payload, window, send) => {
    if (window === 157) {
      const wrongBank = Buffer.from(payload);
      wrongBank[4] = 1;
      wrongBank.writeFloatLE(999, 7 + 7 * 4);
      send(encodeFrame(wrongBank));
      const wrongWindow = Buffer.from(payload);
      wrongWindow[5] = payload[6];
      wrongWindow[6] = payload[5];
      wrongWindow.writeFloatLE(999, 7 + 7 * 4);
      send(encodeFrame(wrongWindow));
    }
    return encodeFrame(payload);
  });
  assert.deepEqual(await controller.readFirCoefficients(1), coefficients);
  assert.equal(commands().length, 40);
});

test('an all-FF first selected range reports unavailable coefficients even with data from another channel', async t => {
  const { controller, commands } = await fixture(t, 1, (payload, window) => {
    if (window === 157) {
      payload.writeFloatLE(999, 7);
      payload.fill(0xff, 7 + 7 * 4);
    }
    return encodeFrame(payload);
  });
  await assert.rejects(controller.readFirCoefficients(1), /no readable FIR coefficients/i);
  assert.deepEqual(commands().map(request => request.readUInt16LE(5)), [157]);
  assert.equal(controller.getSnapshot().phase, 'connected');
});

for (const defect of ['empty window', 'missing word', 'infinite word', 'bad InA padding'] as const) {
  test(`FIR coefficient export fails for ${defect} without returning partial values`, async t => {
    const { controller, commands } = await fixture(t, 0, (payload, window) => {
      if (window === 1 && defect === 'empty window') payload.fill(0xff, 7);
      if (window === 1 && defect === 'missing word') payload.fill(0xff, 7, 11);
      if (window === 1 && defect === 'infinite word') payload.writeUInt32LE(0x7f800000, 7);
      if (window === 39 && defect === 'bad InA padding') payload[58] = 0;
      return encodeFrame(payload);
    });
    await assert.rejects(controller.readFirCoefficients(0), /FIR coefficient readback is incomplete or invalid/i);
    assert.equal(commands().length, defect === 'bad InA padding' ? 40 : 2);
    assert.equal(controller.getSnapshot().phase, 'connected');
  });
}

for (const defect of ['wrong echo', 'short reply'] as const) {
  test(`a ${defect} cannot finish a FIR window and its timeout sends no retry`, async t => {
    const { controller, commands } = await fixture(t, 11, (payload, window) => {
      if (window === 1182) {
        if (defect === 'short reply') {
          payload[2]--;
          return encodeFrame(payload.subarray(0, -1));
        }
        payload[6]++;
      }
      return encodeFrame(payload);
    });
    await assert.rejects(controller.readFirCoefficients(11), /FIR coefficients could not be read/i);
    assert.deepEqual(commands().map(request => request.readUInt16LE(5)), [1181, 1182]);
    assert.equal(controller.getSnapshot().phase, 'error');
  });
}

test('a single overall deadline bounds coefficient reads even if each window is answered', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const { controller, commands } = await fixture(t, 0, payload => {
    now += 1000;
    return encodeFrame(payload);
  });
  await assert.rejects(controller.readFirCoefficients(0), /FIR coefficients could not be read/i);
  assert.deepEqual(commands().map(request => request.readUInt16LE(5)), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('classic firmware and unsupported channel indices reject FIR coefficient export before traffic', async t => {
  const classic = await fixture(t, 0, undefined, 'DSP408 V0104');
  await assert.rejects(classic.controller.readFirCoefficients(0), /only available on FIR408 V0113P/i);
  assert.deepEqual(classic.commands(), []);
  const { controller, commands } = await fixture(t, 0);
  for (const index of [-1, 2, 3, 4, 10, 12, 1.5]) {
    await assert.rejects(controller.readFirCoefficients(index), /InA, InB, and Out8/i);
  }
  assert.deepEqual(commands(), []);
});
