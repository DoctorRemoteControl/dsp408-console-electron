import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const classic = 'DSP408 V0104';
const fir = 'FIR408 V0113P';
const change = { thresholdDb: -80.25, ratio: 15, attackMs: 999, releaseMs: 3000, kneeDb: 12, frequencyHz: null, type: null };
const firChange = { ...change, frequencyHz: 1000, type: 9 };

async function fixture(t: TestContext, firmware: Firmware, behavior: 'normal' | 'bad-ack' | 'no-readback' | 'changed-context' = 'normal') {
  const inputs = firmware === fir;
  const first = inputs ? 0 : 4;
  const addresses = inputs ? [128, 266, 404, 542] : [654, 758, 862, 966, 1070, 1174, 1278, 1382];
  const image = Buffer.alloc(1500);
  const record = Buffer.from(inputs ? '00002b01b70b0c00a300aa00a607' : '00002b01b70b0c00a300', 'hex');
  for (const [row, address] of addresses.entries()) {
    record.copy(image, address);
    image.writeUInt16LE(first + row, address);
  }
  let wrote = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    const [command, selector] = request.subarray(3);
    if (command === 0x30) {
      const address = addresses[selector - first];
      request.copy(image, address, 5);
      wrote = true;
      if (behavior === 'bad-ack') return encodeFrame(Buffer.from([1, 0, 2, 1, 0]));
      if (behavior === 'changed-context') image[address + 12] ^= 1;
    }
    if (!response || command !== 0x27) return response;
    if (wrote && behavior === 'no-readback' && selector === 11) return null;
    const payload = Buffer.from(response.subarray(2, -3));
    for (const address of addresses) {
      for (let absolute = address; absolute < address + record.length; absolute++) {
        if (Math.floor(absolute / 50) === selector) payload[5 + absolute % 50] = image[absolute];
      }
    }
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => request.subarray(3).toString('hex'));
  return { addresses, controller, requests: peer.requests, commands, image };
}

for (const firmware of [classic, fir] as const) {
  const inputs = firmware === fir;
  test(`${firmware} reads only the supported compressor rows and required blocks on demand`, async t => {
    const { controller, requests, commands, addresses, image } = await fixture(t, firmware);
    assert.equal(requests.length, inputs ? 70 : 56);
    const start = requests.length;
    const rows = await controller.getCompressors();
    assert.deepEqual(commands(start), inputs
      ? ['2702', '2705', '2708', '270a', '270b']
      : ['270d', '270f', '2711', '2713', '2715', '2717', '2719', '271b']);
    assert.equal(rows.length, inputs ? 4 : 8);
    assert.deepEqual(rows.map(row => row?.index), inputs ? [0, 1, 2, 3] : [4, 5, 6, 7, 8, 9, 10, 11]);
    const last = rows.at(-1);
    assert.deepEqual(last, {
      index: inputs ? 3 : 11, ratio: inputs ? 3 : 11, thresholdDb: -8.5,
      attackMs: 300, releaseMs: 3000, kneeDb: 12, frequencyHz: inputs ? 1000 : null, type: inputs ? 7 : null,
      revision: inputs ? '03002b01b70b0c00a300aa00a607' : '0b002b01b70b0c00a300', writable: true,
    });

    image.writeUInt16LE(0x010f, addresses[0]);
    image.writeUInt16LE(0x020c, addresses[1] + 6);
    image.writeUInt16LE(8, addresses[2] + 4);
    if (inputs) image[addresses[3] + 13] = 0x81;
    const unknown = await controller.getCompressors();
    assert.equal(unknown[0]?.ratio, 271);
    assert.equal(unknown[1]?.kneeDb, 524);
    assert.equal(unknown[0]?.writable, false);
    assert.equal(unknown[1]?.writable, false);
    assert.equal(unknown[2], null);
    if (inputs) {
      assert.equal(unknown[3]?.type, 129);
      assert.equal(unknown[3]?.writable, false);
    }

    image.writeUInt16LE(999, addresses[0] + 2);
    image.writeUInt16LE(3000, addresses[1] + 4);
    image.writeUInt16LE(221, addresses[2] + 8);
    if (inputs) image.writeUInt16LE(301, addresses[3] + 10);
    assert.ok((await controller.getCompressors()).slice(0, inputs ? 4 : 3).every(row => row === null));
    assert.equal(controller.getSnapshot().phase, 'connected');
  });
}

test('V0104 writes the ten-byte compressor record to the selected output', async t => {
  const { controller, requests, commands } = await fixture(t, classic);
  const before = (await controller.getCompressors()).at(-1)!;
  const start = requests.length;
  assert.deepEqual(await controller.setCompressor(11, change, before.revision), { status: 'verified', compressor: {
    ...change, thresholdDb: -80, index: 11, revision: '0f00e603b70b0c001400', writable: true,
  } });
  assert.deepEqual(commands(start), ['271b', '300b0f00e603b70b0c001400', '271b']);
  assert.equal(requests.slice(start).find(request => request[3] === 0x30)?.[2], 0x0c);
});

test('FIR verifies a split InD record, preserves hidden context and unchanged frequency, and encodes a new frequency', async t => {
  const { controller, requests, commands, addresses, image } = await fixture(t, fir);
  image.writeUInt16LE(300, addresses[3] + 10);
  const before = (await controller.getCompressors())[3]!;
  assert.ok(before.frequencyHz! > 20158 && before.frequencyHz! < 20159);
  const start = requests.length;
  const first = await controller.setCompressor(3, { ...firChange, frequencyHz: before.frequencyHz }, before.revision);
  assert.deepEqual(first, { status: 'verified', compressor: {
    ...firChange, thresholdDb: -80, frequencyHz: before.frequencyHz, index: 3,
    revision: '0f00e603b70b0c0014002c01a609', writable: true,
  } });
  const next = await controller.setCompressor(3, firChange, first.compressor!.revision);
  assert.equal(next.status, 'verified');
  assert.equal(next.compressor?.frequencyHz, 1000);
  assert.deepEqual(commands(start), [
    '270a', '270b', '30030f00e603b70b0c0014002c01a609', '270a', '270b',
    '270a', '270b', '30030f00e603b70b0c001400aa00a609', '270a', '270b',
  ]);
  assert.deepEqual(requests.slice(start).filter(request => request[3] === 0x30).map(request => request[2]), [0x10, 0x10]);
});

test('a change confined to the FIR context makes an edit stale and sends no write', async t => {
  const { controller, requests, commands, addresses, image } = await fixture(t, fir);
  const before = (await controller.getCompressors())[3]!;
  image[addresses[3] + 12] = 0xff;
  const start = requests.length;
  assert.deepEqual(await controller.setCompressor(3, firChange, before.revision), { status: 'stale', compressor: {
    ...before, revision: '03002b01b70b0c00a300aa00ff07',
  } });
  assert.deepEqual(commands(start), ['270a', '270b']);
});

test('FIR ACK and identical visible fields with different context returns mismatch without retry', async t => {
  const { controller, requests, commands } = await fixture(t, fir, 'changed-context');
  const before = (await controller.getCompressors())[3]!;
  const start = requests.length;
  assert.deepEqual(await controller.setCompressor(3, firChange, before.revision), { status: 'mismatch', compressor: {
    ...firChange, thresholdDb: -80, index: 3, revision: '0f00e603b70b0c001400aa00a709', writable: true,
  } });
  assert.deepEqual(commands(start), ['270a', '270b', '30030f00e603b70b0c001400aa00a609', '270a', '270b']);
  assert.equal(controller.getSnapshot().phase, 'connected');
});

for (const behavior of ['bad-ack', 'no-readback'] as const) {
  test(`compressor ${behavior} closes the session without retry`, async t => {
    const { controller, requests, commands } = await fixture(t, fir, behavior);
    const before = (await controller.getCompressors())[3]!;
    const start = requests.length;
    await assert.rejects(controller.setCompressor(3, firChange, before.revision),
      behavior === 'bad-ack' ? /did not acknowledge/i : /could not be read back/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.deepEqual(commands(start), [
      '270a', '270b', '30030f00e603b70b0c001400aa00a609', ...(behavior === 'bad-ack' ? [] : ['270a', '270b']),
    ]);
  });
}

test('compressor writes reject wrong firmware scope, revisions and targets before I/O', async t => {
  const input = await fixture(t, fir);
  const output = await fixture(t, classic);
  const inD = (await input.controller.getCompressors())[3]!;
  const out1 = (await output.controller.getCompressors())[0]!;
  const startIn = input.requests.length;
  const startOut = output.requests.length;
  await assert.rejects(input.controller.setCompressor(4, firChange, inD.revision), /input channel/i);
  await assert.rejects(output.controller.setCompressor(3, change, out1.revision), /output channel/i);
  await assert.rejects(input.controller.setCompressor(3, firChange, out1.revision), /read the compressor/i);
  await assert.rejects(input.controller.setCompressor(3, firChange, inD.revision.toUpperCase()), /read the compressor/i);
  for (const patch of [
    { ratio: 16 }, { ratio: -1 }, { attackMs: 1000 }, { attackMs: 1.5 },
    { releaseMs: 9 }, { releaseMs: 3001 }, { kneeDb: 4.5 }, { kneeDb: 13 },
    { thresholdDb: -90.1 }, { thresholdDb: 20.1 }, { type: 10 }, { type: null }, { frequencyHz: null }, { frequencyHz: 20161 },
  ]) {
    await assert.rejects(input.controller.setCompressor(3, { ...firChange, ...patch }, inD.revision), /compressor/i);
  }
  await assert.rejects(output.controller.setCompressor(4, { ...change, frequencyHz: 1000 }, out1.revision), /compressor/i);
  await assert.rejects(output.controller.setCompressor(4, { ...change, type: 0 }, out1.revision), /compressor/i);
  assert.deepEqual(input.commands(startIn), []);
  assert.deepEqual(output.commands(startOut), []);
});

test('a stored compressor with an unknown ratio cannot be overwritten even with its exact revision', async t => {
  const { controller, requests, commands, addresses, image } = await fixture(t, fir);
  image.writeUInt16LE(0x0201, addresses[3]);
  const before = (await controller.getCompressors())[3]!;
  const start = requests.length;
  await assert.rejects(controller.setCompressor(3, firChange, before.revision), /read-only/i);
  assert.deepEqual(commands(start), ['270a', '270b']);
});
