import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const classic = 'DSP408 V0104';
const fir = 'FIR408 V0113P';
const inA = 0;
const inC = 2;
const out6 = 9;
const splitReads = ['2705', '2706'];

async function fixture(t: TestContext, firmware: Firmware, behavior: 'normal' | 'bad-ack' | 'no-readback' | 'mismatch' = 'normal') {
  const addresses = firmware === fir
    ? [16, 154, 292, 430, 568, 676, 784, 892, 1000, 1108, 1216, 1324]
    : [16, 156, 296, 436, 576, 680, 784, 888, 992, 1096, 1200, 1304];
  const data = new Map<number, number>();
  const store = (address: number, bytes: Uint8Array) => {
    for (const [offset, byte] of bytes.entries()) data.set(address + offset, byte);
  };
  store(addresses[inA], Buffer.from('  Lead\x00\x00'));
  store(addresses[inC], Buffer.from('INPUT C '));
  store(addresses[out6], Buffer.from('  OUT6\x00\x00'));
  if (firmware === classic) store(288, Buffer.from([0x18, 1]));
  let wrote = false;
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    const [command, index] = request.subarray(3);
    if (command === 0x3d) {
      store(addresses[index], request.subarray(5));
      wrote = true;
      if (behavior === 'bad-ack') return encodeFrame(Buffer.from([1, 0, 2, 1, 0]));
      if (behavior === 'mismatch') data.set(addresses[index] + 7, 0x20);
    }
    if (!response || command !== 0x27) return response;
    if (wrote && behavior === 'no-readback' && index === 6) return null;
    const payload = Buffer.from(response.subarray(2, -3));
    for (let offset = 0; offset < payload.length - 5; offset++) {
      const value = data.get(index * 50 + offset);
      if (value !== undefined) payload[5 + offset] = value;
    }
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const connected = await controller.connect(peer.target);
  const commands = (start: number) => peer.requests.slice(start)
    .filter(request => request[3] !== 0x40).map(request => request.subarray(3).toString('hex'));
  return { connected, controller, requests: peer.requests, commands, data };
}

test('V0104 verifies split channel names while retaining unrelated cached settings', async t => {
  const { connected, controller, requests, commands, data } = await fixture(t, classic);
  assert.equal(requests.length, 56);
  assert.equal(connected.channels[inC].nameRevision, '494e505554204320');
  assert.equal(connected.channels[out6].nameRevision, '20204f5554360000');
  assert.equal(connected.channels[1].gainDb, 0);
  data.set(288, 0x0e); // A separate gain change lives in the same block as InC's name.
  const initial = requests.length;
  const current = await controller.setChannelName(inC, 'Line <&>', connected.channels[inC].nameRevision!);
  assert.equal(current.status, 'verified');
  assert.deepEqual(
    [current.snapshot.channels[inC].name, current.snapshot.channels[inC].label, current.snapshot.channels[inC].nameRevision],
    ['InC', 'Line <&>', '4c696e65203c263e'],
  );
  assert.equal(current.snapshot.channels[1].gainDb, 0);
  assert.equal(connected.channels[inC].label, 'INPUT C');
  assert.deepEqual(commands(initial), [...splitReads, '3d024c696e65203c263e', ...splitReads]);

  const start = requests.length;
  const other = await controller.setChannelName(out6, 'Bus 6', connected.channels[out6].nameRevision!);
  assert.equal(other.status, 'verified');
  assert.equal(other.snapshot.channels[out6].label, 'Bus 6');
  assert.equal(other.snapshot.channels[out6].nameRevision, '4275732036000000');
  assert.equal(other.snapshot.channels[inC].label, 'Line <&>');
  assert.deepEqual(commands(start), ['2715', '2716', '3d094275732036000000', '2715', '2716']);
});

test('V0113P writes printable spaces unchanged and clears names with exactly eight zero bytes', async t => {
  const { connected, controller, requests, commands } = await fixture(t, fir);
  assert.equal(requests.length, 70);
  const before = connected.channels[inA];
  assert.equal(before.label, '  Lead');
  assert.equal(before.nameRevision, '20204c6561640000');
  const start = requests.length;
  const changed = await controller.setChannelName(inA, ' A B ', before.nameRevision!);
  assert.equal(changed.status, 'verified');
  assert.equal(changed.snapshot.channels[inA].label, ' A B');
  assert.equal(changed.snapshot.channels[inA].nameRevision, '2041204220000000');
  const cleared = await controller.setChannelName(inA, '', changed.snapshot.channels[inA].nameRevision!);
  assert.equal(cleared.status, 'verified');
  assert.equal(cleared.snapshot.channels[inA].label, null);
  assert.equal(cleared.snapshot.channels[inA].nameRevision, '0000000000000000');
  assert.deepEqual(commands(start), [
    '2700', '3d002041204220000000', '2700', '2700', '3d000000000000000000', '2700',
  ]);
  assert.ok(requests.slice(start).filter(request => request[3] === 0x3d).every(request => request[2] === 0x0a));
});

test('channel-name staleness includes the padding bytes and refreshes the cached revision', async t => {
  const { connected, controller, requests, commands, data } = await fixture(t, classic);
  data.set(303, 0);
  const start = requests.length;
  const result = await controller.setChannelName(inC, 'Other', connected.channels[inC].nameRevision!);
  assert.equal(result.status, 'stale');
  assert.equal(result.snapshot.channels[inC].label, 'INPUT C');
  assert.equal(result.snapshot.channels[inC].nameRevision, '494e505554204300');
  assert.equal(controller.getSnapshot().channels[inC].nameRevision, '494e505554204300');
  assert.deepEqual(commands(start), splitReads);

  data.set(296, 0x58);
  const changed = await controller.setChannelName(inC, 'Other', result.snapshot.channels[inC].nameRevision!);
  assert.equal(changed.status, 'stale');
  assert.equal(changed.snapshot.channels[inC].label, 'XNPUT C');
  assert.deepEqual(commands(start), [...splitReads, ...splitReads]);
});

test('queued channel-name changes check the newest revision before writing', async t => {
  const { connected, controller, requests, commands } = await fixture(t, fir);
  const initial = requests.length;
  const revision = connected.channels[out6].nameRevision!;
  const [first, second] = await Promise.all([
    controller.setChannelName(out6, 'First', revision),
    controller.setChannelName(out6, 'Second', revision),
  ]);
  assert.equal(first.status, 'verified');
  assert.equal(second.status, 'stale');
  assert.equal(second.snapshot.channels[out6].label, 'First');
  assert.equal(second.snapshot.channels[out6].nameRevision, '4669727374000000');
  assert.deepEqual(commands(initial), ['2716', '3d094669727374000000', '2716', '2716']);
});

test('ACK with a different name padding returns mismatch and the exact actual revision', async t => {
  const { connected, controller, requests, commands } = await fixture(t, classic, 'mismatch');
  const start = requests.length;
  const result = await controller.setChannelName(inC, 'Mixer', connected.channels[inC].nameRevision!);
  assert.equal(result.status, 'mismatch');
  assert.equal(result.snapshot.channels[inC].label, 'Mixer');
  assert.equal(result.snapshot.channels[inC].nameRevision, '4d69786572000020');
  assert.equal(controller.getSnapshot().phase, 'connected');
  assert.deepEqual(commands(start), [...splitReads, '3d024d69786572000000', ...splitReads]);
});

for (const behavior of ['bad-ack', 'no-readback'] as const) {
  test(`channel name ${behavior} closes the session without replaying the write`, async t => {
    const { connected, controller, requests, commands } = await fixture(t, classic, behavior);
    const start = requests.length;
    await assert.rejects(controller.setChannelName(inC, 'Mixer', connected.channels[inC].nameRevision!),
      behavior === 'bad-ack' ? /did not acknowledge/i : /could not be read back/i);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.ok(controller.getSnapshot().channels.every(channel => channel.nameRevision == null));
    assert.deepEqual(commands(start), [
      ...splitReads, '3d024d69786572000000', ...(behavior === 'bad-ack' ? [] : splitReads),
    ]);
  });
}

test('invalid channel names, indices and revisions fail before LAN traffic', async t => {
  const { connected, controller, requests, commands } = await fixture(t, classic);
  const revision = connected.channels[inC].nameRevision!;
  const start = requests.length;
  for (const invalid of ['123456789', 'Müx', 'A\tB', 'A\n', 'A\x00B', 'A\x7fB', null]) {
    await assert.rejects(controller.setChannelName(inC, invalid as string, revision), /printable ASCII/i);
  }
  for (const index of [-1, 12, 3.5]) {
    await assert.rejects(controller.setChannelName(index, 'Mixer', revision), /channel/i);
  }
  for (const invalid of ['', revision.toUpperCase(), revision + '\n']) {
    await assert.rejects(controller.setChannelName(inC, 'Mixer', invalid), /read the channel name/i);
  }
  assert.deepEqual(commands(start), []);
});
