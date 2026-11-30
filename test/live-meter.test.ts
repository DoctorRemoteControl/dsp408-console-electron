import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DesktopController } from '../src/controller.js';
import { decodeMeters, encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';
import { assertV0104pReadback, v0104pConfiguration } from './v0104p-readback-fixture.js';

async function waitFor(condition: () => boolean, description: string): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!condition() && performance.now() < deadline) await delay(10);
  assert.ok(condition(), description);
}

function meterFrame(firmware: Firmware, input: number, limiter: number): Buffer {
  const fir = firmware === 'FIR408 V0113P';
  const payload = Buffer.alloc(fir ? 46 : 42);
  payload[0] = 1;
  payload[2] = payload.length - 3;
  payload[3] = 0x40;
  payload.writeUInt16LE(input, 4);
  payload[41] = limiter;
  return encodeFrame(payload);
}

async function holdFirstPoll(t: TestContext, firmware: Firmware, behavior: 'normal' | 'mismatch' = 'normal') {
  let meterReads = 0;
  let deliverLate: ((frame: Buffer) => void) | undefined;
  let deliverFresh: ((frame: Buffer) => void) | undefined;
  const peer = await simulatedDsp(firmware, behavior, (request, response, send) => {
    if (request[3] !== 0x40) return response;
    meterReads++;
    if (meterReads === 2) {
      deliverLate = send;
      return null;
    }
    if (meterReads === 3) {
      deliverFresh = send;
      return null;
    }
    return response;
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await controller.connect(peer.target);
  return {
    controller,
    requests: peer.requests,
    readings: () => meterReads,
    awaitOriginalRequest: () => waitFor(() => Boolean(deliverLate), 'the first poll was sent'),
    awaitFreshRequest: () => waitFor(() => Boolean(deliverFresh), 'a fresh meter request was sent'),
    sendLate(frame: Buffer) { assert.ok(deliverLate); deliverLate(frame); },
    sendFresh(frame: Buffer) { assert.ok(deliverFresh); deliverFresh(frame); },
  };
}

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`a late ${firmware} LAN reply is discarded before a fresh sample resumes live meters`, async t => {
    const peer = await holdFirstPoll(t, firmware, 'mismatch');
    const { controller } = peer;
    await assert.rejects(controller.setGain(11, -6), /readback differs/);
    const previousMessage = controller.getSnapshot().message;
    const late = meterFrame(firmware, firmware === 'FIR408 V0113P' ? 0x3c26 : 0x3f00, 0x80);
    const fresh = meterFrame(firmware, firmware === 'FIR408 V0113P' ? 0x3b90 : 0x3e00, 0x01);
    const expected = decodeMeters(firmware, fresh.subarray(2, -3)).map(({ levelDb, editorLevelDb, clip, limiter }) => ({ levelDb, editorLevelDb, clip, limiter }));
    assert.notEqual(expected[0].levelDb, decodeMeters(firmware, late.subarray(2, -3))[0].levelDb);
    await peer.awaitOriginalRequest();
    await waitFor(() => controller.getSnapshot().awaitingFreshMeters, 'the original request entered grace');
    const waiting = controller.getSnapshot();
    assert.equal(waiting.phase, 'connected');
    assert.equal(waiting.message, previousMessage);
    assert.equal(waiting.channels[11].gainDb, 0);
    assert.equal(waiting.channels[11].muted, false);
    assert.ok(waiting.channels.every(channel => channel.levelDb === null &&
      channel.clip === null && channel.limiter === null && !channel.gainWritable && !channel.muteWritable));
    assert.ok(waiting.channels.every(channel => channel.delayWritable && channel.polarityWritable));
    await assert.rejects(controller.setDelay(0, 1), /fresh meter/i);
    await assert.rejects(controller.setMute(11, true), /fresh meter/i);
    if (firmware === 'FIR408 V0113P') {
      assert.equal(waiting.channels[11].firMode, 'iir');
      await assert.rejects(controller.setFirMode(11, 'fir', 'iir'), /fresh meter/i);
      assert.ok(peer.requests.every(request => request[3] !== 0x4c));
    }
    assert.equal(peer.readings(), 2);

    peer.sendLate(late);
    await peer.awaitFreshRequest();
    assert.equal(peer.readings(), 3);
    assert.ok(controller.getSnapshot().awaitingFreshMeters);
    assert.ok(controller.getSnapshot().channels.every(channel => channel.levelDb === null));

    peer.sendFresh(fresh);
    await waitFor(() => !controller.getSnapshot().awaitingFreshMeters, 'the fresh sample restored live levels');
    const restored = controller.getSnapshot();
    assert.equal(restored.phase, 'connected');
    assert.deepEqual(restored.channels.map(({ levelDb, editorLevelDb, clip, limiter }) => ({ levelDb, editorLevelDb, clip, limiter })), expected);
    assert.equal(restored.message, previousMessage);
    assert.equal(restored.channels[11].gainWritable, true);
    assert.equal(restored.channels[11].muteWritable, true);
  });
}

test('V0104 live meters use verified limiter words from startup and refreshed configuration', async t => {
  const firmware = 'DSP408 V0104';
  let threshold = 220;
  const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
    if (request[3] === 0x40) return meterFrame(firmware, 0x3f00, 0x80);
    if (request[3] === 0x27 && request[4] === 27 && response) {
      const payload = response.subarray(2, -3);
      payload.writeUInt16LE(threshold, 5 + 48);
      return encodeFrame(payload);
    }
    return response;
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const startup = await controller.connect(peer.target);
  assert.equal(startup.channels[11].limiter, true);
  assert.equal(startup.channels[11].panelLimit, false);
  threshold = 219;
  await controller.getLimiters();
  await waitFor(() => controller.getSnapshot().channels[11].panelLimit === true, 'refreshed LIMIT state');
});

for (const firmware of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P'] as const) {
  test(`${firmware} LAN session publishes physical meters and supported crossover reads`, async t => {
    const outputs = firmware.startsWith('DSP204') ? 4 : 6;
    const gateBlocks = outputs === 4 ? [7, 9, 11, 13] : [7, 9, 11, 13, 15, 17];
    let meterReads = 0;
    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      if (request[3] === 0x40) {
        const payload = Buffer.alloc(42);
        Buffer.from('01002740353f3a353f3b404000ffffffb43fcd', 'hex').copy(payload);
        if (++meterReads > 1) payload.set([0xb4, 0x3f, 0xcf], 16);
        payload[40] = 1;
        payload[41] = 2;
        return encodeFrame(payload);
      }
      if (request[3] === 0x27 && response) {
        const payload = response.subarray(2, -3);
        if (request[4] === 2) Buffer.from('aa00d7000a14', 'hex').copy(payload, 47);
        if (request[4] === 6 + 2 * (outputs - 1)) Buffer.from('d200ee00030f', 'hex').copy(payload, 15);
        if (request[4] === 7) payload.writeUInt16LE(0x100, 25);
        if (request[4] === 9) payload.writeUInt16LE(220, 41);
        return encodeFrame(payload);
      }
      return response;
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });
    const snapshot = await controller.connect(peer.target);
    assert.equal(snapshot.firmware, firmware);
    assert.equal(snapshot.activePreset, null);
    assert.deepEqual(snapshot.channels.map(channel => [channel.index, channel.name]),
      [[0, 'InA'], [1, 'InB'], ...Array.from({ length: outputs }, (_, output) => [4 + output, `Out${output + 1}`])]);
    assert.deepEqual(snapshot.channels.slice(0, 3).map(channel => channel.clip), [false, null, false]);
    assert.deepEqual(snapshot.channels.slice(2).map(channel => channel.panelLimit),
      [true, ...Array(outputs - 1).fill(false)]);
    assert.ok(snapshot.channels.every(channel => Number.isFinite(channel.gainDb) && typeof channel.muted === 'boolean' &&
      channel.gainWritable && channel.muteWritable && channel.delayWritable && !channel.polarityWritable));
    const crossoverBlocks = [2, 5, ...Array.from({length: outputs}, (_, i) => 6 + 2 * i)];
    assert.equal(snapshot.channels[0].crossover?.revision, 'aa00d7000a14');
    assert.equal(snapshot.channels[0].crossover?.hp.mode, 'lr24');
    // The fixture leaves both banks at zero; no independent channel is confirmed.
    assert.equal(snapshot.channels[0].linkGroup, null);
    assert.equal(snapshot.channels[0].crossover?.hp.writable, false);
    assert.equal(snapshot.channels.at(-1)?.crossover?.revision, 'd200ee00030f');
    await assert.rejects(controller.setPolarity(4, true), /read-only/i);
    await assert.rejects(controller.getPeq(2), /channel/i);
    await assert.rejects(controller.getPresets(), /read-only/i);
    await assert.rejects(controller.recallPreset(1, ''), /read-only/i);
    await waitFor(() => controller.getSnapshot().channels[2]?.clip === true, 'a fresh compact output sample');
    assert.deepEqual(peer.requests.filter(request => request[3] !== 0x40).map(request => [...request.subarray(3)]),
      [[0x10], [0x13], ...gateBlocks.concat(crossoverBlocks, [3]).map(block => [0x27, block])]);
  });
}

test('an identified Mini cannot open a LAN settings or meter session', async t => {
  const peer = await simulatedDsp('4x4MINIPRO V010');
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  await assert.rejects(controller.connect(peer.target), /USB/i);
  assert.deepEqual(peer.requests.map(request => request[3]), [0x10, 0x13]);
});
test('DSP408 V0104P reads LAN crossover and dynamics and emits only read commands', async t => {
  const config = v0104pConfiguration();
  const peer = await simulatedDsp('DSP408 V0104P', 'normal', (request, response) => {
    if (request[3] === 0x40) {
      const payload = Buffer.alloc(42);
      Buffer.from('01002740353f3a353f3b353f3c', 'hex').copy(payload);
      payload[40] = 1;
      payload[41] = 0x80;
      return encodeFrame(payload);
    }
    if (request[3] === 0x27) {
      const start = 50 * request[4];
      const data = config.subarray(start, start + 50);
      return encodeFrame(Buffer.concat([Buffer.from([1, 0, data.length + 2, 0x24, request[4]]), data]));
    }
    return response;
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const snapshot = await controller.connect(peer.target);
  assert.equal(snapshot.firmware, 'DSP408 V0104P');
  assert.deepEqual(snapshot.channels.slice(0, 3).map(channel => channel.clip), [false, null, true]);
  assert.equal(snapshot.channels[4].panelLimit, true);
  assert.equal(snapshot.channels[11].limiter, true);
  assert.equal(snapshot.channels[11].panelLimit, true);
  assert.equal(snapshot.activePreset, null);
  assert.ok(snapshot.channels.every(channel => channel.gainDb === null && channel.muted === null &&
    !channel.gainWritable && !channel.muteWritable && !channel.delayWritable && !channel.polarityWritable));

  await assert.rejects(controller.setGain(0, -12), /read-only/i);
  await assert.rejects(controller.setMute(0, true), /read-only/i);
  await assert.rejects(controller.setDelay(0, 20), /read-only/i);
  await assert.rejects(controller.setChannelName(0, 'Test', ''), /read-only/i);
  await assert.rejects(controller.getPresets(), /read-only/i);
  await assert.rejects(controller.recallPreset(1, ''), /read-only/i);
  await assert.rejects(controller.getMatrix(), /read-only/i);
  await assert.rejects(controller.getPeq(11), /read-only/i);
  await assert.rejects(controller.setTestToneSource(0), /read-only/i);
  await assertV0104pReadback(controller);
  await waitFor(() => peer.requests.filter(request => request[3] === 0x40).length >= 2, 'second meter poll');
  assert.deepEqual(peer.requests.filter(request => request[3] !== 0x40).map(request => [...request.subarray(3)]),
    [[0x10], [0x13], ...[13, 15, 17, 19, 21, 23, 25, 27, 2, 5, 8, 11, 14, 16, 18, 20, 22, 24, 26, 3, 28,
      0, 3, 6, 8, 9, 13, 15, 17, 19, 21, 23, 25, 27, 13, 15, 17, 19, 21, 23, 25, 27].map(block => [0x27, block])]);
});

for (const missing of ['original', 'fresh'] as const) {
  test(`a permanently unanswered ${missing} sample closes LAN before a queued write can be sent`, async t => {
    const peer = await holdFirstPoll(t, 'FIR408 V0113P');
    const { controller } = peer;
    await peer.awaitOriginalRequest();
    const queuedWrite = assert.rejects(controller.setGain(11, -6), /connection has ended/i);
    await waitFor(() => controller.getSnapshot().awaitingFreshMeters, 'the original request entered grace');
    if (missing === 'fresh') {
      peer.sendLate(meterFrame('FIR408 V0113P', 0x3c26, 0));
      await peer.awaitFreshRequest();
    }
    await queuedWrite;
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(controller.getSnapshot().awaitingFreshMeters, false);
    assert.equal(peer.readings(), missing === 'original' ? 2 : 3);
    assert.ok(peer.requests.every(request => request[3] !== 0x34));
  });
}

test('a late meter reply with the wrong firmware size closes LAN without a new poll', async t => {
  const peer = await holdFirstPoll(t, 'FIR408 V0113P');
  const { controller } = peer;
  await waitFor(() => controller.getSnapshot().awaitingFreshMeters, 'the original request entered grace');
  peer.sendLate(meterFrame('DSP408 V0104', 0x3f00, 0));
  await waitFor(() => controller.getSnapshot().phase === 'error', 'the wrong reply ended the session');
  assert.equal(peer.readings(), 2);
  assert.match(controller.getSnapshot().message ?? '', /invalid DSP meter reply/i);
});

test('disconnect during meter grace cancels the outstanding poll and any queued write', async t => {
  const peer = await holdFirstPoll(t, 'FIR408 V0113P');
  const { controller } = peer;
  await peer.awaitOriginalRequest();
  const queuedWrite = assert.rejects(controller.setMute(11, true), /connection has ended/i);
  await waitFor(() => controller.getSnapshot().awaitingFreshMeters, 'the original request entered grace');

  const disconnected = controller.disconnect();
  assert.equal(disconnected.phase, 'disconnected');
  assert.equal(disconnected.awaitingFreshMeters, false);
  await queuedWrite;
  assert.equal(peer.readings(), 2);
  assert.ok(peer.requests.every(request => request[3] !== 0x35));
});

test('normal LAN metering publishes a new sample on a single poll without entering grace', async t => {
  let readings = 0;
  const firmware = 'DSP408 V0104';
  const fresh = meterFrame(firmware, 0x3f00, 0x80);
  const peer = await simulatedDsp(firmware, 'normal', (request, response) =>
    request[3] === 0x40 && ++readings > 1 ? fresh : response);
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });

  const initial = await controller.connect(peer.target);
  assert.equal(initial.awaitingFreshMeters, false);
  assert.notEqual(initial.channels[0].levelDb, decodeMeters(firmware, fresh.subarray(2, -3))[0].levelDb);
  await waitFor(() => controller.getSnapshot().channels[11].limiter === true, 'the regular poll updated levels');
  assert.equal(readings, 2);
  const live = controller.getSnapshot();
  assert.equal(live.phase, 'connected');
  assert.equal(live.awaitingFreshMeters, false);
  assert.equal(live.channels[11].gainWritable, true);
});
