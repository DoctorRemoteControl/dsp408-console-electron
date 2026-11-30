import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const initial = Buffer.from('89f218010e0150003c00', 'hex');
const ack = encodeFrame(Buffer.from([1, 0, 1, 1]));

async function fixture(
  t: TestContext, firmware: Firmware,
  behavior: 'normal' | 'upper-route-changed' | 'companion-changed' | 'target-changed' | 'wrong-ack' | 'missing-readback' = 'normal',
) {
  const fir = firmware === 'FIR408 V0113P';
  const rowAddress = (output: number) => fir ? 576 + 108 * (output - 4) : 584 + 104 * (output - 4);
  const image = Buffer.alloc(1556);
  for (let output = 4; output < 12; output++) {
    const address = rowAddress(output);
    initial.copy(image, address);
    if (fir) image.writeUInt16LE(9, address);
  }
  let wrote = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    const [command, output, argument] = request.subarray(3);
    if (command === 0x3a || command === 0x41) {
      const address = rowAddress(output);
      if (command === 0x3a) image[address] = fir ? argument : (image[address] & 0xf0) | argument;
      else image.writeUInt16LE(request.readUInt16LE(6), address + 2 + 2 * argument);
      if (behavior === 'companion-changed') image[address + 8] ^= 0x01;
      if (behavior === 'upper-route-changed') image[address + 1] ^= 1;
      if (behavior === 'target-changed') image[address] ^= 0x01;
      wrote = true;
      return behavior === 'wrong-ack' ? encodeFrame(Buffer.from([1, 0, 2, 1, 0])) : ack;
    }
    if (!response || command !== 0x27) return response;
    if (wrote && behavior === 'missing-readback' && output === 16) return null;

    const payload = Buffer.from(response.subarray(2, -3));
    for (let channel = 4; channel < 12; channel++) {
      const start = rowAddress(channel);
      for (let address = start; address < start + 10; address++) {
        if (Math.floor(address / 50) === output) payload[5 + address % 50] = image[address];
      }
    }
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => [...request.subarray(3)]);
  return { controller, image, rowAddress, requests: peer.requests, commands };
}

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`${firmware} reads only the routing rows and handles a cross-block output on demand`, async t => {
    const fir = firmware === 'FIR408 V0113P';
    const { controller, image, rowAddress, requests, commands } = await fixture(t, firmware);
    assert.equal(requests.filter(request => request[3] === 0x27).length, fir ? 32 : 29);
    const start = requests.length;
    const matrix = await controller.getMatrix();
    assert.deepEqual(commands(start), (fir ? [11, 13, 15, 16, 18, 20, 22, 24, 26] : [11, 13, 15, 16, 17, 18, 20, 22, 24, 26])
      .map(block => [0x27, block]));
    const expected = Array.from({ length: 8 }, (_, output) => ({
      index: output + 4, mask: 9, gainsDb: [0, -1, -20, -30], revision: fir ? '090018010e0150003c00' : '0918010e0150003c00',
    }));
    assert.deepEqual(matrix, expected);

    image.writeUInt16LE(281, rowAddress(6) + 8);
    if (fir) image[rowAddress(7)] = 0x10;
    const invalid = await controller.getMatrix();
    assert.deepEqual(invalid[2]?.gainsDb, [0, -1, -20, null]);
    assert.equal(invalid[2]?.mask, 9);
    const reviewed = invalid[2]!.revision;
    await assert.rejects(controller.setRoute(6, 6, reviewed), /reliable|read the routing row/i);
    assert.ok(!commands(start).some(([cmd]) => cmd === 0x3a));
    if (fir) {
      assert.equal(invalid[3]?.mask, null);
      assert.deepEqual(invalid[3]?.gainsDb, [0, -1, -20, -30]);
    }
    assert.deepEqual(invalid[1], matrix[1]);
  });

  test(`${firmware} applies its gain codec and verifies the entire crossing output row`, async t => {
    const { controller, requests, commands } = await fixture(t, firmware);
    const before = (await controller.getMatrix())[2]!;
    const start = requests.length;
    const result = await controller.setMatrixGain(6, 3, -6.29, before.revision);
    assert.equal(result.status, 'verified');
    assert.equal(result.row?.mask, before.mask);
    assert.deepEqual(result.row?.gainsDb, [0, -1, -20, -6.2]);
    assert.deepEqual(commands(start), [
      [0x27, 15], [0x27, 16], [0x41, 6, 3, 218, 0], [0x27, 15], [0x27, 16],
    ]);
  });
}

test('matrix writes reject raw companion staleness, then verify a fresh route and ignore V0104 high flags', async t => {
  const { controller, image, rowAddress, requests, commands } = await fixture(t, 'DSP408 V0104');
  const before = (await controller.getMatrix())[2]!;
  const address = rowAddress(6);
  image.writeUInt16LE(80, address + 8);
  let start = requests.length;

  const stale = await controller.setRoute(6, 6, before.revision);
  assert.equal(stale.status, 'stale');
  assert.deepEqual(stale.row?.gainsDb, [0, -1, -20, -20]);
  assert.deepEqual(commands(start), [[0x27, 15], [0x27, 16]]);
  image[address] ^= 0x40;
  image[address + 1] ^= 0x20;
  start = requests.length;

  const result = await controller.setRoute(6, 6, stale.row!.revision);
  assert.equal(result.status, 'verified');
  assert.deepEqual(result.row, { index: 6, mask: 6, gainsDb: [0, -1, -20, -20], revision: '0618010e0150005000' });
  assert.deepEqual(commands(start), [
    [0x27, 15], [0x27, 16], [0x3a, 6, 6], [0x27, 15], [0x27, 16],
  ]);
});

for (const behavior of ['companion-changed', 'target-changed'] as const) {
  test(`matrix ACK returns the actual row when the ${behavior} field mismatches`, async t => {
    const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P', behavior);
    const before = (await controller.getMatrix())[2]!;
    const start = requests.length;
    const result = await controller.setRoute(6, 6, before.revision);
    assert.equal(result.status, 'mismatch');
    assert.equal(result.row?.mask, behavior === 'target-changed' ? 7 : 6);
    assert.equal(result.row?.gainsDb[3], behavior === 'companion-changed' ? -29.5 : -30);
    assert.equal(commands(start).filter(([command]) => command === 0x3a).length, 1);
    assert.equal(controller.getSnapshot().phase, 'connected');
  });
}

for (const behavior of ['wrong-ack', 'missing-readback'] as const) {
  test(`matrix ${behavior} ends the session without retrying the write or read`, async t => {
    const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P', behavior);
    const before = (await controller.getMatrix())[2]!;
    const start = requests.length;
    await assert.rejects(controller.setRoute(6, 6, before.revision),
      behavior === 'wrong-ack' ? /did not acknowledge/ : /could not be read back/);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.deepEqual(commands(start), behavior === 'wrong-ack'
      ? [[0x27, 15], [0x27, 16], [0x3a, 6, 6]]
      : [[0x27, 15], [0x27, 16], [0x3a, 6, 6], [0x27, 15], [0x27, 16]]);
  });
}

test('matrix rejects invalid IPC edits without I/O', async t => {
  const { controller, requests, commands } = await fixture(t, 'FIR408 V0113P');
  const before = (await controller.getMatrix())[2]!;
  const start = requests.length;
  await assert.rejects(controller.setRoute(3, 6, before.revision), /output channel/i);
  await assert.rejects(controller.setRoute(6, 16, before.revision), /route mask/i);
  await assert.rejects(controller.setRoute(6, 6, 'ff' + before.revision.slice(2)), /read the routing row/i);
  await assert.rejects(controller.setMatrixGain(6, 4, -10, before.revision), /input/i);
  await assert.rejects(controller.setMatrixGain(6, 3, 0.1, before.revision), /gain/i);
  assert.deepEqual(commands(start), []);
});

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`${firmware} matrix coarse gain follows the editor and preserves decimal boundaries`, async t => {
    const { controller, requests, commands } = await fixture(t, firmware);
    const row = (await controller.getMatrix())[2]!;
    const start = requests.length;
    const coarse = await controller.setMatrixGain(6, 3, -20.9, row.revision);
    assert.equal(coarse.row?.gainsDb[3], -20.5);
    const boundary = await controller.setMatrixGain(6, 3, -20.4, coarse.row!.revision);
    assert.equal(boundary.row?.gainsDb[3], -20);
    const fine = await controller.setMatrixGain(6, 3, -0.8999999999999999, boundary.row!.revision);
    assert.equal(fine.row?.gainsDb[3], -0.8);
    const exact = await controller.setMatrixGain(6, 3, -0.9, fine.row!.revision);
    assert.equal(exact.row?.gainsDb[3], -0.9);
    assert.deepEqual(commands(start).filter(([command]) => command === 0x41),
      [[0x41, 6, 3, 79, 0], [0x41, 6, 3, 80, 0], [0x41, 6, 3, 16, 1], [0x41, 6, 3, 15, 1]]);
  });
}

test('a nonzero FIR route high byte invalidates a reviewed row while preserving its gains', async t => {
  const { controller, image, rowAddress, commands, requests } = await fixture(t, 'FIR408 V0113P');
  const before = (await controller.getMatrix())[2]!;
  const start = requests.length;
  image[rowAddress(6) + 1] = 1;
  const stale = await controller.setMatrixGain(6, 3, -18, before.revision);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.row?.mask, null);
  assert.deepEqual(stale.row?.gainsDb, [0, -1, -20, -30]);
  await assert.rejects(controller.setRoute(6, 2, stale.row!.revision), /reliable|read the routing row/i);
  assert.ok(!commands(start).some(([cmd]) => cmd === 0x3a || cmd === 0x41));
});

test('a high route byte change after a FIR gain write fails whole-row verification', async t => {
  const { controller } = await fixture(t, 'FIR408 V0113P', 'upper-route-changed');
  const result = await controller.setMatrixGain(6, 3, -18, '0918010e0150003c00');
  assert.equal(result.status, 'mismatch');
  assert.equal(result.row?.mask, null);
  assert.deepEqual(result.row?.gainsDb, [0, -1, -20, -18]);
});
