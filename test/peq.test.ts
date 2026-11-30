import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { channelLinkAddresses, decodePeqRecord, encodeFrame, encodePeqTarget } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const record = Buffer.from('7800aa001500', 'hex');
const ack = encodeFrame(Buffer.from([1, 0, 1, 1]));

test('PEQ selectors match the original gain and Q encoders at their boundaries', () => {
  const common = { gainDb: -11.55, filterType: 'peak', bypassed: false } as const;
  for (const [frequencyHz, q, frequencyRaw, qRaw] of [
    [1011.6194403019225, 1.30, 170, 21],
    [1011.61945, 1.360087734441116, 171, 22],
    [19.686266, 1.360087734436392, 0, 21],
  ]) {
    const target = encodePeqTarget({ ...common, frequencyHz, q });
    assert.deepEqual([target.readUInt16LE(0), target.readUInt16LE(2), target[4]], [5, frequencyRaw, qRaw]);
  }
});

test('all 101 nominal Q labels select their original wire positions on another band', () => {
  const labels = [
    .4, .42, .45, .47, .5, .53, .56, .59, .63, .67, .71, .75, .79, .84, .89, .94, 1, 1.06, 1.12, 1.19, 1.26,
    1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2, 2.1, 2.2, 2.4, 2.5, 2.7, 2.8, 3, 3.2, 3.4, 3.6, 3.8, 4, 4.2, 4.5,
    4.8, 5, 5.3, 5.7, 6, 6.3, 6.7, 7.1, 7.6, 8, 8.5, 9, 9.5, 10.1, 10.7, 11.3, 12, 12.7, 13.5,
    14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 27, 29, 30, 32, 34, 36, 38, 40, 43, 45, 48, 51, 54, 57,
    60, 64, 68, 72, 76, 81, 85, 91, 96, 102, 108, 114, 121, 128,
  ];
  for (const [raw, q] of labels.entries()) {
    const band = decodePeqRecord(0, Buffer.from([120, 0, 170, 0, raw, 0, 0]))!;
    assert.equal(band.q, q);
    assert.equal(encodePeqTarget(band)[4], raw);
  }
});

test('PEQ gain truncates signed tenths before biasing across its entire range', () => {
  const band = { frequencyHz: 1000, q: 1.4, filterType: 'peak', bypassed: false } as const;
  for (let hundredths = -1200; hundredths <= 1200; hundredths++) {
    const gainDb = hundredths / 100;
    assert.equal(encodePeqTarget({ ...band, gainDb }).readUInt16LE(0),
      120 + Math.trunc(hundredths / 10), String(gainDb));
  }
});

async function fixture(
  t: TestContext, firmware: Firmware, channel: number, base: number, maskAddress: number,
  behavior: 'normal' | 'wrong-ack' | 'missing-readback' | 'bypass-mismatch' | 'neighbor-changed' = 'normal',
) {
  const data = Buffer.alloc(1556);
  const count = channel < 4 ? 8 : 9;
  for (let band = 0; band < count; band++) record.copy(data, base + band * 6);
  data.writeUInt16LE(channel < 4 ? 0x80 : 0x100, maskAddress);
  let wrote = false;
  const links = channelLinkAddresses(firmware, channel);
  links.forEach((address, i) => data.writeUInt16LE(1 << i, address));
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    if (request[3] === 0x33) {
      assert.equal(request[4], channel);
      assert.equal(request.length, 13);
      const band = request[5];
      request.copy(data, base + band * 6, 6, 12);
      const bit = 1 << band;
      const previous = data.readUInt16LE(maskAddress);
      const wanted = request[12] !== 0;
      const bypassed = behavior === 'bypass-mismatch' ? !wanted : wanted;
      const mask = bypassed ? previous | bit : previous & ~bit;
      data.writeUInt16LE(behavior === 'neighbor-changed' ? mask ^ 1 : mask, maskAddress);
      wrote = true;
      return behavior === 'wrong-ack' ? encodeFrame(Buffer.from([1, 0, 2, 1, 0])) : ack;
    }
    if (!response || request[3] !== 0x27) return response;
    const block = request[4];
    if (wrote && behavior === 'missing-readback' && block === Math.floor(maskAddress / 50)) return null;
    const payload = Buffer.from(response.subarray(2, -3));
    const start = block * 50;
    for (let offset = 0; offset < payload.length - 5; offset++) {
      const address = start + offset;
      if (links.some(link => address === link || address === link + 1) ||
          (address >= base && address < base + count * 6) || (address >= maskAddress && address < maskAddress + 2)) {
        payload[5 + offset] = data[address];
      }
    }
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => [...request.subarray(3)]);
  return { controller, data, requests: peer.requests, commands };
}

test('V0104 PEQ reads only selected input blocks and verifies a band split across two blocks', async t => {
  const base = 234; // InB band 3 starts at 246.
  const { controller, data, requests, commands } = await fixture(t, 'DSP408 V0104', 1, base, 1414);
  assert.equal(requests.filter(request => request[3] === 0x27).length, 29);
  data[base + 4] = 0xff;
  let start = requests.length;
  const bands = await controller.getPeq(1);
  assert.deepEqual(commands(start), [[0x27, 4], [0x27, 5], [0x27, 28]]);
  assert.equal(bands.length, 8);
  assert.equal(bands[0], null);
  assert.equal(bands[7]?.bypassed, true);
  const before = bands[2];
  assert.deepEqual(before, { index: 2, frequencyHz: 1000, gainDb: 0, q: 1.3, filterType: 'peak', bypassed: false, revision: '7800aa00150000' });
  if (!before) assert.fail('The split band should decode.');
  start = requests.length;

  const result = await controller.setPeq(1, 2, { ...before, gainDb: -0.15, q: 1.4, filterType: 'allpass2', bypassed: true }, before.revision);
  assert.equal(result.status, 'verified');
  assert.equal(result.band?.gainDb, -0.1);
  assert.equal(result.band?.revision, '7700aa00160801');
  const reads = [4, 5, 28, 3, 8, 11].map(block => [0x27, block]);
  assert.deepEqual(commands(start), [...reads, [0x33, 1, 2, 119, 0, 170, 0, 22, 8, 1], ...reads]);
});

test('FIR PEQ reads a split output record and bypass from the high byte', async t => {
  const { controller, data, requests, commands } = await fixture(t, 'FIR408 V0113P', 11, 1360, 1458);
  assert.equal(requests.filter(request => request[3] === 0x27).length, 32);
  data.set(Buffer.from('000000006400', 'hex'), 1396);
  const start = requests.length;
  const bands = await controller.getPeq(11);
  assert.deepEqual(commands(start), [[0x27, 27], [0x27, 28], [0x27, 29]]);
  assert.equal(bands.length, 9);
  assert.equal(bands[6]?.revision, '00000000640000');
  assert.ok(bands[6]!.frequencyHz < 19.69);
  assert.equal(bands[6]?.q, 128);
  assert.equal(bands[6]?.gainDb, -12);
  assert.equal(bands[8]?.bypassed, true);
  assert.equal(bands[7]?.bypassed, false);
});

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`${firmware} displays nominal Q but preserves the exact selector on gain-only edits`, async t => {
    const base = firmware === 'FIR408 V0113P' ? 1360 : 1328;
    const maskAddress = firmware === 'FIR408 V0113P' ? 1458 : 1434;
    const { controller, data, requests, commands } = await fixture(t, firmware, 11, base, maskAddress);
    data[base + 8 * 6 + 4] = 93;
    const before = (await controller.getPeq(11))[8]!;
    assert.equal(before.q, 85);
    assert.equal(encodePeqTarget(before)[4], 93);

    const start = requests.length;
    const result = await controller.setPeq(11, 8, { ...before, gainDb: 1 }, before.revision);
    assert.equal(result.status, 'verified');
    assert.equal(result.band?.revision, '8200aa005d0001');
    assert.deepEqual(commands(start).filter(([command]) => command === 0x33),
      [[0x33, 11, 8, 130, 0, 170, 0, 93, 0, 1]]);
  });
}

test('PEQ rejects stale bypass bits and uncertain neighboring mask changes', async t => {
  const { controller, data, requests, commands } = await fixture(t, 'FIR408 V0113P', 11, 1360, 1458, 'neighbor-changed');
  data.set(Buffer.from('f00000000006', 'hex'), 1408);
  const before = (await controller.getPeq(11))[8]!;
  data.writeUInt16LE(0, 1458);
  let start = requests.length;
  const stale = await controller.setPeq(11, 8, { ...before, bypassed: false }, before.revision);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.band?.bypassed, false);
  assert.equal(commands(start).some(([cmd]) => cmd === 0x33), false);

  start = requests.length;
  const current = stale.band!;
  await assert.rejects(controller.setPeq(11, 8, { ...current, bypassed: true }, current.revision), /verified/);
  assert.deepEqual(commands(start).filter(([cmd]) => cmd === 0x33), [[0x33, 11, 8, 240, 0, 0, 0, 0, 6, 1]]);
  assert.equal(controller.getSnapshot().phase, 'error');
});

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`${firmware} refuses a PEQ write when the reviewed channel has since joined a group`, async t => {
    const fir = firmware === 'FIR408 V0113P';
    const { controller, data, requests } = await fixture(t, firmware, 0, fir ? 80 : 94, fir ? 1436 : 1412);
    const before = (await controller.getPeq(0))[0]!;
    const [leader, follower] = channelLinkAddresses(firmware, 0);
    data.writeUInt16LE(3, leader);
    data.writeUInt16LE(0, follower);
    await assert.rejects(controller.setPeq(0, 0, { ...before, bypassed: !before.bypassed }, before.revision), /[Ll]ink/);
    assert.equal(requests.some(p => p[3] === 0x33), false);
    assert.deepEqual(controller.getSnapshot().channels[1].linkGroup, { owner: 0, members: [0, 1] });
  });
}

test('PEQ compares the individual bypass bit after ACK and returns the actual band', async t => {
  const { controller, requests } = await fixture(t, 'FIR408 V0113P', 11, 1360, 1458, 'bypass-mismatch');
  const before = (await controller.getPeq(11))[8]!;
  const result = await controller.setPeq(11, 8, { ...before, bypassed: false }, before.revision);
  assert.deepEqual(result, { status: 'mismatch', band: before });
  assert.equal(controller.getSnapshot().phase, 'connected');
  assert.equal(requests.filter(request => request[3] === 0x33).length, 1);
});

for (const behavior of ['wrong-ack', 'missing-readback'] as const) {
  test(`PEQ ${behavior} ends the session without retrying a write or a block`, async t => {
    const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P', 11, 1360, 1458, behavior);
    const before = (await controller.getPeq(11))[8]!;
    const start = requests.length;
    await assert.rejects(controller.setPeq(11, 8, { ...before, filterType: 'lp6' }, before.revision),
      behavior === 'wrong-ack' ? /did not acknowledge/ : /could not be read back/);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(commands(start).filter(([command]) => command === 0x33).length, 1);
    assert.deepEqual(commands(start).filter(([command]) => command === 0x27).map(([, block]) => block),
      behavior === 'wrong-ack' ? [28, 29, 13, 15, 17, 19, 22, 24, 26] : [28, 29, 13, 15, 17, 19, 22, 24, 26, 28, 29]);
  });
}

test('queued PEQ writes using the same revision cannot overwrite a verified change', async t => {
  const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P', 11, 1360, 1458);
  const before = (await controller.getPeq(11))[8]!;
  const start = requests.length;
  const [first, next] = await Promise.all([
    controller.setPeq(11, 8, { ...before, gainDb: 12 }, before.revision),
    controller.setPeq(11, 8, { ...before, gainDb: -12 }, before.revision),
  ]);
  assert.equal(first.status, 'verified');
  assert.equal(first.band?.gainDb, 12);
  assert.deepEqual(next, { status: 'stale', band: first.band });
  assert.equal(commands(start).filter(([command]) => command === 0x33).length, 1);
});

test('rejects invalid PEQ channel, band and values before any request', async t => {
  const { controller, requests, commands } = await fixture(t, 'DSP408 V0104', 1, 234, 1414);
  const band = (await controller.getPeq(1))[0]!;
  const start = requests.length;
  await assert.rejects(controller.getPeq(12), /Channel/);
  await assert.rejects(controller.setPeq(1, 8, band, band.revision), /PEQ band/);
  await assert.rejects(controller.setPeq(1, undefined!, band, band.revision), /PEQ band/);
  await assert.rejects(controller.setPeq(1, 0, band, 'invalid'), /Read the PEQ band/);
  await assert.rejects(controller.setPeq(1, 0, { ...band, q: 128.01 }, band.revision), /PEQ Q/);
  await assert.rejects(controller.setPeq(1, 0, { ...band, gainDb: -12.01 }, band.revision), /PEQ gain/);
  assert.deepEqual(commands(start), []);
  assert.equal(controller.getSnapshot().phase, 'connected');
});
