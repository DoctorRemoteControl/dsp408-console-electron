import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const fir = 'FIR408 V0113P';
const out1 = 4;
const out2 = 5;
const out8 = 11;
const addresses = [596, 704, 812, 920, 1028, 1136, 1244, 1352];
const records = [
  '0001aa002c011800', '0102aa00aa000000', '0203aa00aa000100', '030aaa00aa000400',
  '04ffffff2d012003', '0901aa00aa000800', '020b2d01aa001900', '03040000aa000800',
];
const draft = { type: 'bandpass' as const, window: 0, highPassHz: 1000, lowPassHz: 1000, taps: 256 };
const readOut1 = ['000102270b', '000102270c'];

async function fixture(t: TestContext, firmware: Firmware = fir, behavior: 'normal' | 'bad-ack' | 'missing-readback' | 'mismatch' = 'normal') {
  const data = new Map<number, number>();
  const put = (address: number, bytes: Uint8Array) => {
    for (const [offset, byte] of bytes.entries()) data.set(address + offset, byte);
  };
  addresses.forEach((address, output) => put(address, Buffer.from(records[output], 'hex')));
  data.set(586, 1); // Out1 is already using the FIR path.
  let wrote = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    const [command, selector] = request.subarray(3);
    if (command === 0x4b) {
      const address = addresses[selector - out1];
      put(address, request.subarray(5));
      wrote = true;
      if (behavior === 'bad-ack') return encodeFrame(Buffer.from([1, 0, 2, 1, 0]));
      if (behavior === 'mismatch') data.set(address + 7, 1);
    }
    if (!response || command !== 0x27 || firmware !== fir) return response;
    if (wrote && behavior === 'missing-readback' && selector === 12) return null;
    const payload = Buffer.from(response.subarray(2, -3));
    for (let offset = 0; offset < payload.length - 5; offset++) {
      const value = data.get(selector * 50 + offset);
      if (value !== undefined) payload[offset + 5] = value;
    }
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const connected = await controller.connect(peer.target);
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => request.toString('hex'));
  return { connected, controller, requests: peer.requests, commands, data };
}

test('FIR generators read all eight outputs on demand, including split and partially known records', async t => {
  const { controller, connected, requests, commands, data } = await fixture(t);
  assert.equal(requests.length, 70);
  assert.equal(connected.channels[out1].firMode, 'fir');
  const start = requests.length;
  const rows = await controller.getFirGenerators();
  assert.deepEqual(commands(start), [
    '000102270b', '000102270c', '000102270e', '0001022710', '0001022712',
    '0001022714', '0001022716', '0001022718', '0001022719', '000102271b',
  ]);
  assert.deepEqual(rows.map(row => row?.index), [4, 5, 6, 7, 8, undefined, 10, 11]);
  assert.deepEqual(rows.map(row => row?.writable), [true, true, false, false, false, undefined, false, true]);
  assert.deepEqual(rows.map(row => row?.revision ?? null), records.map((record, i) => i === 5 ? null : record));
  assert.deepEqual(rows[0], {
    index: 4, type: 'bypass', window: 1, highPassHz: 1000, lowPassHz: rows[0]?.lowPassHz,
    taps: 1024, writable: true, revision: records[0],
  });
  assert.ok(rows[0]!.lowPassHz! > 20158 && rows[0]!.lowPassHz! < 20159);
  assert.equal(rows[2]?.taps, 288);
  assert.deepEqual(rows[4], {
    index: 8, type: 'external', window: null, highPassHz: null, lowPassHz: null,
    taps: 800, writable: false, revision: records[4],
  });
  assert.equal(rows[5], null);
  assert.deepEqual(rows[6], {
    index: 10, type: 'highpass', window: null, highPassHz: null, lowPassHz: 1000,
    taps: null, writable: false, revision: records[6],
  });
  assert.ok(rows[7]!.highPassHz! > 19.686 && rows[7]!.highPassHz! < 19.687);

  data.set(1035, 5); // Externally loaded taps out of range.
  data.set(1357, 2); // Only Out8 LP is out of range.
  const changed = await controller.getFirGenerators();
  assert.equal(changed[4]?.type, 'external');
  assert.equal(changed[4]?.taps, null);
  assert.deepEqual(changed[7], { ...rows[7], lowPassHz: null, writable: false, revision: '03040000aa020800' });
});

test('the three audited outputs write exact FIR generator records with independent HP and LP', async t => {
  const { controller, requests, commands } = await fixture(t);
  const rows = await controller.getFirGenerators();
  const start = requests.length;
  const first = await controller.setFirGenerator(out1, {
    type: 'highpass', window: 10, highPassHz: rows[0]!.highPassHz!, lowPassHz: rows[0]!.lowPassHz!, taps: 1024,
  }, rows[0]!.revision);
  assert.deepEqual(first, { status: 'verified', generator: {
    ...rows[0], type: 'highpass', window: 10, revision: '020aaa002c011800',
  } });
  const second = await controller.setFirGenerator(out2, draft, rows[1]!.revision);
  assert.deepEqual(second, { status: 'verified', generator: {
    ...draft, index: out2, writable: true, revision: '0300aa00aa000000',
  } });
  const last = await controller.setFirGenerator(out8, {
    type: 'bypass', window: 9, highPassHz: 20160, lowPassHz: 19.686266, taps: 512,
  }, rows[7]!.revision);
  assert.equal(last.status, 'verified');
  assert.ok(last.generator!.highPassHz! > last.generator!.lowPassHz!);
  assert.equal(last.generator?.revision, '00092c0100000800');
  assert.deepEqual(commands(start), [
    ...readOut1, '00010a4b04020aaa002c011800', ...readOut1,
    '000102270e', '00010a4b050300aa00aa000000', '000102270e',
    '000102271b', '00010a4b0b00092c0100000800', '000102271b',
  ]);
  assert.equal(controller.getSnapshot().channels[out1].firMode, 'fir');
});

test('FIR generator staleness checks the whole split record, and external or invalid data cannot be replaced', async t => {
  const { controller, requests, commands, data } = await fixture(t);
  const before = (await controller.getFirGenerators())[0]!;
  data.set(603, 1);
  const start = requests.length;
  const changed = await controller.setFirGenerator(out1, draft, before.revision);
  assert.deepEqual(changed, { status: 'stale', generator: {
    ...before, taps: null, writable: false, revision: '0001aa002c011801',
  } });
  await assert.rejects(controller.setFirGenerator(out1, draft, changed.generator!.revision), /read-only/i);
  data.set(596, 4);
  const external = await controller.setFirGenerator(out1, draft, changed.generator!.revision);
  assert.deepEqual(external, { status: 'stale', generator: {
    index: out1, type: 'external', window: null, highPassHz: null, lowPassHz: null,
    taps: 280, writable: false, revision: '0401aa002c011801',
  } });
  await assert.rejects(controller.setFirGenerator(out1, draft, external.generator!.revision), /read-only/i);
  data.set(596, 0xff);
  assert.deepEqual(await controller.setFirGenerator(out1, draft, external.generator!.revision), { status: 'stale', generator: null });
  assert.deepEqual(commands(start), [...readOut1, ...readOut1, ...readOut1, ...readOut1, ...readOut1]);
});

test('ACK with a mismatched raw tap word returns the actual partial state without replay', async t => {
  const { controller, requests, commands } = await fixture(t, fir, 'mismatch');
  const before = (await controller.getFirGenerators())[0]!;
  const start = requests.length;
  assert.deepEqual(await controller.setFirGenerator(out1, draft, before.revision), { status: 'mismatch', generator: {
    ...draft, index: out1, taps: null, writable: false, revision: '0300aa00aa000001',
  } });
  assert.deepEqual(commands(start), [...readOut1, '00010a4b040300aa00aa000000', ...readOut1]);
  assert.equal(controller.getSnapshot().phase, 'connected');
});

for (const behavior of ['bad-ack', 'missing-readback'] as const) {
  test(`FIR generator ${behavior} closes the session without replaying the write`, async t => {
    const { controller, requests, commands } = await fixture(t, fir, behavior);
    const before = (await controller.getFirGenerators())[0]!;
    const start = requests.length;
    await assert.rejects(controller.setFirGenerator(out1, draft, before.revision),
      behavior === 'bad-ack' ? /did not acknowledge/i : /could not be read back/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.deepEqual(commands(start), [
      ...readOut1, '00010a4b040300aa00aa000000', ...(behavior === 'bad-ack' ? [] : readOut1),
    ]);
  });
}

test('unsupported firmware, outputs and invalid FIR generator inputs fail before traffic', async t => {
  const classic = await fixture(t, 'DSP408 V0104');
  const supported = await fixture(t);
  const revision = (await supported.controller.getFirGenerators())[0]!.revision;
  const startClassic = classic.requests.length;
  const startFir = supported.requests.length;
  await assert.rejects(classic.controller.getFirGenerators(), /only available on FIR408 V0113P/i);
  await assert.rejects(classic.controller.setFirGenerator(out1, draft, revision), /only available on FIR408 V0113P/i);
  for (const index of [-1, 3, 6, 7, 8, 9, 10, 12, 4.5]) {
    await assert.rejects(supported.controller.setFirGenerator(index, draft, revision), /Out1, Out2, and Out8/i);
  }
  for (const invalid of ['', revision.toUpperCase(), revision + '\n']) {
    await assert.rejects(supported.controller.setFirGenerator(out1, draft, invalid), /read the FIR generator/i);
  }
  for (const values of [
    { type: 'external' as 'bandpass' }, { window: 11 }, { window: 1.5 }, { highPassHz: NaN }, { lowPassHz: 20161 },
    { taps: 255 }, { taps: 257 }, { taps: 1056 }, { taps: 256n as unknown as number },
  ]) {
    await assert.rejects(supported.controller.setFirGenerator(out1, { ...draft, ...values }, revision), /FIR generator/i);
  }
  assert.deepEqual(classic.commands(startClassic), []);
  assert.deepEqual(supported.commands(startFir), []);
});
