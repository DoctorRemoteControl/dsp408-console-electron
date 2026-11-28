import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import { simulatedDsp } from './simulated-dsp.js';

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`boots ${firmware}, reads twelve channels and serializes verified gain/mute writes`, async t => {
    const peer = await simulatedDsp(firmware);
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });

    const state = await controller.connect(peer.target);
    assert.equal(state.phase, 'connected');
    assert.equal(state.firmware, firmware);
    assert.equal(state.channels.length, 12);
    assert.equal(state.channels[11].name, 'Out8');
    assert.equal(state.channels[11].gainDb, 0);
    assert.equal(state.channels[11].muted, false);
    assert.ok(state.channels.every(channel => channel.levelDb !== null));

    const [gained, muted] = await Promise.all([controller.setGain(11, -6.04), controller.setMute(11, true)]);
    assert.equal(gained.channels[11].gainDb, -6);
    assert.equal(muted.channels[11].muted, true);
    assert.equal(muted.channels[11].gainDb, -6);
    const writes = peer.requests.findIndex(request => request[3] === 0x34);
    assert.deepEqual(peer.requests.slice(writes, writes + 4).map(request => request.toString('hex')), [
      '000104340bdc00', '000102271c', '000103350b01', '000102271c',
    ]);
    assert.equal(controller.disconnect().phase, 'disconnected');
  });
}

test('a mismatched readback updates the displayed actual gain and rejects the operation', async t => {
  const peer = await simulatedDsp('FIR408 V0113P', 'mismatch');
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  await assert.rejects(controller.setGain(11, -6), /readback differs/);
  assert.equal(controller.getSnapshot().phase, 'connected');
  assert.equal(controller.getSnapshot().channels[11].gainDb, 0);
});

test('an unanswered gain write is sent once and closes the session', async t => {
  const peer = await simulatedDsp('FIR408 V0113P', 'no-ack');
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  await assert.rejects(controller.setGain(11, -6), /did not acknowledge/);
  assert.equal(peer.requests.filter(request => request[3] === 0x34).length, 1);
  assert.equal(controller.getSnapshot().phase, 'error');
});

test('an acknowledgement without fresh readback never publishes a verified gain', async t => {
  const peer = await simulatedDsp('FIR408 V0113P', 'no-readback');
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  await assert.rejects(controller.setGain(11, -6), /could not be read back/);
  assert.equal(controller.getSnapshot().phase, 'error');
  assert.equal(controller.getSnapshot().channels[11].gainDb, null);
});

test('a FIR408 missing the archived preset 0x09 reply still reaches verified channel state', async t => {
  const peer = await simulatedDsp('FIR408 V0113P', 'missing-startup-reply');
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });

  const state = await controller.connect(peer.target);
  assert.equal(state.phase, 'connected');
  assert.equal(state.channels[11].gainDb, 0);
  assert.ok(peer.requests.some(request => request[3] === 0x29 && request[4] === 0x0a));
});

test('retries a lost handshake and restarts an incomplete configuration pass on the same socket', async t => {
  await Promise.all((['DSP408 V0104', 'FIR408 V0113P'] as const).map(async firmware => {
    let handshake = 0;
    let targetBlock = 0;
    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      if (request[3] === 0x10 && ++handshake === 1) return null;
      if (request[3] === 0x27 && request[4] === 0x03 && ++targetBlock <= 2) return null;
      return response;
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });

    const state = await controller.connect(peer.target);
    assert.equal(state.phase, 'connected', firmware);
    assert.equal(state.firmware, firmware);
    assert.ok(state.channels.every(channel => channel.gainDb !== null && channel.muted !== null));
    assert.equal(handshake, 2);
    assert.equal(peer.requests.filter(request => request[3] === 0x13).length, 1);
    assert.equal(peer.requests.filter(request => request[3] === 0x12).length, 1);
    const blocks = peer.requests.filter(request => request[3] === 0x27).map(request => request[4]);
    const fullPass = Array.from({ length: firmware === 'DSP408 V0104' ? 29 : 32 }, (_, index) => index);
    assert.deepEqual(blocks, [...fullPass.slice(0, 4), 3, ...fullPass.slice(4), ...fullPass], firmware);
  }));
});

test('skips remaining optional metadata after three exhausted reads, including system information', async t => {
  const peer = await simulatedDsp('FIR408 V0113P', 'normal', (request, response) => {
    if ([0x2c, 0x22, 0x14].includes(request[3])) return null;
    if (!response || request[3] !== 0x27 || request[4] !== 0) return response;
    const payload = Buffer.from(response.subarray(2, -3));
    Buffer.from('Config only').copy(payload, 7);
    return encodeFrame(payload);
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });

  const connected = await controller.connect(peer.target);
  assert.equal(connected.phase, 'connected');
  assert.deepEqual(connected.activePreset, { slot: null, name: 'Config only' });
  assert.deepEqual(peer.requests.slice(0, 9).map(request => request[3]),
    [0x10, 0x13, 0x2c, 0x2c, 0x22, 0x22, 0x14, 0x14, 0x27]);
  assert.ok(peer.requests.every(request => request[3] !== 0x29 && request[3] !== 0x56));
});

test('aborts after three consecutive unanswered configuration blocks', async t => {
  const peer = await simulatedDsp('FIR408 V0113P', 'normal', (request, response) =>
    request[3] === 0x27 ? null : response);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });

  await assert.rejects(controller.connect(peer.target), /three consecutive/i);
  assert.equal(controller.getSnapshot().phase, 'error');
  assert.ok(controller.getSnapshot().channels.every(channel => !channel.gainWritable && !channel.muteWritable));
  assert.deepEqual(peer.requests.filter(request => request[3] === 0x27).map(request => request[4]), [0, 0, 1, 1, 2, 2]);
  assert.ok(peer.requests.every(request => ![0x12, 0x34, 0x35, 0x40].includes(request[3])));
});

test('stops after three incomplete passes even when other blocks respond', async t => {
  const peer = await simulatedDsp('DSP408 V0104', 'normal', (request, response) =>
    request[3] === 0x27 && request[4] === 0x08 ? null : response);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });

  await assert.rejects(controller.connect(peer.target), /three attempts/i);
  const expected = Array.from({ length: 29 }, (_, index) => index);
  expected.splice(8, 0, 8);
  const blocks = peer.requests.filter(request => request[3] === 0x27).map(request => request[4]);
  assert.deepEqual(blocks, [...expected, ...expected, ...expected]);
  assert.ok(peer.requests.every(request => ![0x12, 0x34, 0x35, 0x40].includes(request[3])));
});

test('a malformed startup block fails without retry or a session notice', async t => {
  const peer = await simulatedDsp('FIR408 V0113P', 'normal', (request, response) =>
    request[3] === 0x27 && request[4] === 0x03
      ? encodeFrame(Buffer.from([1, 0, 3, 0x24, 0x03, 0]))
      : response);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });

  await assert.rejects(controller.connect(peer.target), /invalid DSP reply for block 0x3/i);
  assert.deepEqual(peer.requests.filter(request => request[3] === 0x27).map(request => request[4]), [0, 1, 2, 3]);
  assert.ok(peer.requests.every(request => request[3] !== 0x12));
});

test('a missing session notice ACK or initial meter reply is never retried', async t => {
  await Promise.all([0x12, 0x40].map(async command => {
    const peer = await simulatedDsp('FIR408 V0113P', 'normal', (request, response) =>
      request[3] === command ? null : response);
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });

    await assert.rejects(controller.connect(peer.target), /timed out/i);
    assert.equal(peer.requests.filter(request => request[3] === command).length, 1);
    assert.equal(controller.getSnapshot().phase, 'error');
  }));
});

test('LAN startup does not retry a corrupt frame or a block reply without its selector', async t => {
  const missingSelector = encodeFrame(Buffer.from([1, 0, 1, 0x24]));
  const badChecksum = encodeFrame(Buffer.from([1, 0, 2, 0x24, 3]));
  badChecksum[badChecksum.length - 1] ^= 0xff;
  const badTrailer = encodeFrame(Buffer.from([1, 0, 2, 0x24, 3]));
  badTrailer[badTrailer.length - 2] = 0x04;

  await Promise.all([missingSelector, badChecksum, badTrailer].map(async malformed => {
    let damaged = false;
    const peer = await simulatedDsp('FIR408 V0113P', 'normal', (request, response) => {
      if (!damaged && request[3] === 0x27 && request[4] === 3) {
        damaged = true;
        return malformed;
      }
      return response;
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });

    await assert.rejects(controller.connect(peer.target), /invalid DSP (?:reply for block 0x3|frame (?:checksum|trailer))/i);
    assert.deepEqual(peer.requests.filter(request => request[3] === 0x27).map(request => request[4]), [0, 1, 2, 3]);
    assert.ok(peer.requests.every(request => request[3] !== 0x12));
  }));
});

test('an extra block coalesced with the previous reply cannot replace the next block', async t => {
  const staleBlock = encodeFrame(Buffer.from([1, 0, 50, 0x24, 0x1c, ...Buffer.alloc(48)]));
  const peer = await simulatedDsp('DSP408 V0104', 'normal', (request, response) =>
    response && request[3] === 0x27 && request[4] === 0x1b ? Buffer.concat([response, staleBlock]) : response);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });

  const state = await controller.connect(peer.target);
  assert.equal(state.channels[11].gainDb, 0);
  assert.ok(peer.requests.some(request => request[3] === 0x27 && request[4] === 0x1c));
});

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`reads ${firmware} channel labels with the original LAN requests and stable IDs`, async t => {
    const fir = firmware === 'FIR408 V0113P';
    const labelBytes = new Map<number, number>();
    function storeName(address: number, bytes: Buffer) {
      for (const [offset, value] of bytes.entries()) labelBytes.set(address + offset, value);
    }
    storeName(16, Buffer.from('InA\x00\x00\x00\x00\x00'));
    storeName(fir ? 154 : 296, Buffer.from([0x41, 0, 0xff, 0x7f, 0x5a, 0x20, 0, 0x20]));
    storeName(fir ? 676 : 1096, Buffer.from('<&"MIX> '));
    storeName(fir ? 1324 : 1304, Buffer.from('  Footer'));

    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      if (!response || request[3] !== 0x27) return response;
      const payload = Buffer.from(response.subarray(2, -3));
      for (let offset = 0; offset < payload.length - 5; offset++) {
        const value = labelBytes.get(request[4] * 50 + offset);
        if (value !== undefined) payload[offset + 5] = value;
      }
      return encodeFrame(payload);
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });

    const snapshot = await controller.connect(peer.target);
    const labels = snapshot.channels.map(channel => channel.label);
    const names = snapshot.channels.map(channel => channel.name);
    assert.equal(labels[0], 'InA');
    assert.equal(snapshot.channels[0].nameRevision, '496e410000000000');
    assert.equal(labels[fir ? 1 : 2], 'A???Z');
    assert.equal(labels[fir ? 5 : 9], '<&"MIX>');
    assert.equal(labels[10], null);
    assert.equal(snapshot.channels[10].nameRevision, '0000000000000000');
    assert.equal(labels[11], '  Footer');
    assert.deepEqual(names, ['InA', 'InB', 'InC', 'InD', 'Out1', 'Out2', 'Out3', 'Out4', 'Out5', 'Out6', 'Out7', 'Out8']);
    assert.equal(peer.requests.length, fir ? 70 : 56);
    assert.deepEqual(peer.requests.filter(request => request[3] === 0x27).map(request => request[4]),
      Array.from({ length: fir ? 32 : 29 }, (_, index) => index));

    const afterWrite = await controller.setGain(11, -6);
    assert.equal(afterWrite.channels[11].name, 'Out8');
    assert.equal(afterWrite.channels[11].label, '  Footer');

    storeName(fir ? 1324 : 1304, Buffer.from('New name'));
    const reconnecting = controller.connect(peer.target);
    assert.equal(controller.getSnapshot().phase, 'connecting');
    assert.ok(controller.getSnapshot().channels.every(channel => channel.label === null));
    assert.ok(controller.getSnapshot().channels.every(channel => channel.nameRevision == null));
    const reconnected = await reconnecting;
    assert.equal(reconnected.channels[11].label, 'New name');
    assert.equal(reconnected.channels[11].nameRevision, '4e6577206e616d65');
    assert.ok(controller.disconnect().channels.every(channel => channel.label === null));
  });
}
