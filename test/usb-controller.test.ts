import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import type { Firmware } from '../src/types.js';
import { UsbTransport, type UsbHidHandle } from '../src/usb-transport.js';
import { simulatedResponses } from './simulated-dsp.js';
import { assertV0104pReadback, v0104pConfiguration } from './v0104p-readback-fixture.js';

function simulatedUsb(
  firmware: Firmware,
  behavior: Parameters<typeof simulatedResponses>[1] = 'normal',
  devicePath = '/dev/hidraw9',
  writesSupported = true,
  configuration: ReadonlyMap<number, number> = new Map(),
  meterPayload?: Buffer,
  override?: (request: Buffer, response: Buffer | null) => Buffer | null,
) {
  const fixture = simulatedResponses(firmware, behavior);
  const independent = new Map<number, number>();
  if (firmware === 'FIR408 V0113P') {
    [152, 290, 428, 566, 674, 782, 890, 998, 1106, 1214, 1322, 1430]
      .forEach((address, i) => independent.set(address, 1 << (i < 4 ? i : i - 4)));
  }
  const reports: Buffer[] = [];
  let closed = false;
  const handle: UsbHidHandle = {
    async write(bytes) {
      assert.equal(closed, false);
      const report = Buffer.from(bytes);
      assert.equal(report.length, 65);
      assert.deepEqual(report.subarray(0, 3), Buffer.from([0, 0x10, 2]));
      const request = report.subarray(3, 6 + report[5]);
      let reply = fixture.respond(request);
      if (meterPayload && request[3] === 0x40) reply = encodeFrame(meterPayload);
      if (reply && request[3] === 0x27) {
        const payload = Buffer.from(reply.subarray(2, -3));
        for (let offset = 0; offset < payload.length - 5; offset++) {
          const address = request[4] * 50 + offset;
          const value = configuration.get(address) ?? independent.get(address);
          if (value !== undefined) payload[offset + 5] = value;
        }
        reply = encodeFrame(payload);
      }
      if (override) reply = override(request, reply);
      if (reply) {
        const response = Buffer.alloc(64);
        reply.copy(response);
        reports.push(response);
      }
      return 65;
    },
    async read(timeout) {
      const report = reports.shift();
      if (report) return report;
      await setTimeout(timeout);
      return Buffer.alloc(0);
    },
    async close() { closed = true; },
  };
  const controller = new DesktopController(async (path) => {
    assert.equal(path, devicePath);
    return new UsbTransport(handle, undefined, writesSupported);
  });
  return { controller, requests: fixture.requests };
}

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`USB ${firmware} reads meters and advertises only verified write controls`, async t => {
    const fir = firmware === 'FIR408 V0113P';
    const configuration = new Map<number, number>();
    const store = (address: number, bytes: Buffer) => {
      for (const [offset, value] of bytes.entries()) configuration.set(address + offset, value);
    };
    store(fir ? 148 : 150, fir ? Buffer.from([1, 0]) : Buffer.from([0, 1]));
    store(fir ? 150 : 152, Buffer.from([6, 0]));
    if (!fir) store(1300, Buffer.from([0, 255]));
    const linkAddresses = fir ? [152, 290, 428, 566, 674, 782, 890, 998, 1106, 1214, 1322, 1430]
      : [154, 294, 434, 574, 678, 782, 886, 990, 1094, 1198, 1302, 1406];
    const linkWords = [9, 2, 4, 0, 1, 66, 4, 8, 16, 32, 0, 128];
    linkAddresses.forEach((address, index) => store(address, Buffer.from([linkWords[index], 0])));
    const row = fir ? 11 : 5;
    const pair = fir ? 'aa002c010a142401' : 'aa002c010a14';
    store(fir ? 1344 : 698, Buffer.from(pair, 'hex'));
    if (fir) {
      const addresses = [586, 694, 802, 910, 1018, 1126, 1234, 1342];
      const modes = [1, 0, 1, 0, 1, 0, 9, 0];
      addresses.forEach((address, output) => configuration.set(address, modes[output]));
    }

    const { controller, requests } = simulatedUsb(firmware, 'normal', '/dev/hidraw9', true, configuration);
    t.after(() => controller.disconnect());
    const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    assert.equal(snapshot.phase, 'connected');
    assert.equal(snapshot.transport, 'usb');
    assert.equal(snapshot.activePreset, null);
    assert.equal(snapshot.firmware, firmware);
    assert.equal(snapshot.channels.length, 12);
    assert.ok(snapshot.channels.every(channel => channel.levelDb !== null && !channel.muteWritable));
    assert.ok(snapshot.channels.every(channel => channel.label === null));
    assert.ok(snapshot.channels.every(channel => channel.nameRevision == null));
    assert.ok(snapshot.channels.slice(0, fir ? 4 : 12).every(channel => !Object.hasOwn(channel, 'firMode')));
    if (fir) {
      assert.deepEqual(snapshot.channels.slice(4).map(channel => channel.firMode),
        ['fir', 'iir', 'fir', 'iir', 'fir', 'iir', null, 'iir']);
    }
    assert.deepEqual(snapshot.channels[0].linkGroup, { owner: 0, members: [0, 3] });
    assert.deepEqual(snapshot.channels[3].linkGroup, { owner: 0, members: [0, 3] });
    assert.deepEqual(snapshot.channels[4].linkGroup, { owner: 4, members: [4] });
    assert.deepEqual(snapshot.channels[5].linkGroup, { owner: 5, members: [5, 10] });
    assert.deepEqual(snapshot.channels[10].linkGroup, { owner: 5, members: [5, 10] });
    assert.equal(snapshot.channels[0].delayMs, 6 / 96);
    assert.equal(snapshot.channels[0].polarityInverted, true);
    if (!fir) assert.equal(snapshot.channels[10].delayMs, 680);
    assert.ok(snapshot.channels.every(channel => !channel.delayWritable && !channel.polarityWritable));
    assert.deepEqual(snapshot.channels.map(channel => Boolean(channel.crossover)),
      Array.from({ length: 12 }, (_, index) => !fir || index >= 4));
    assert.ok(snapshot.channels.every(channel => !channel.crossover || !channel.crossover.hp.writable ||
      (fir && channel.index >= 4 && channel.linkGroup?.members.length === 1)));
    assert.equal(snapshot.channels[row].crossover?.revision, pair);
    assert.deepEqual(snapshot.channels[row].crossover?.hp, { frequencyHz: 1000, mode: 'lr24', writable: fir });
    assert.equal(snapshot.channels[row].crossover?.lp.mode, 'lr48');
    assert.deepEqual(snapshot.channels.filter(channel => channel.gainWritable).map(channel => channel.name),
      fir ? ['InB', 'InC', 'Out1', 'Out3', 'Out4', 'Out5', 'Out6', 'Out8'] : []);
    assert.deepEqual(requests.slice(0, 3).map(request => request[3]), [0x10, 0x13, 0x2c]);
    assert.ok(requests.slice(3).every(request => request[3] === 0x27 || request[3] === 0x40));
    assert.deepEqual(requests.filter(request => request[3] === 0x27).map(request => request[4]),
      fir ? [2, 3, 5, 8, 11, 13, 14, 15, 16, 17, 18, 19, 20, 22, 24, 26, 27, 28]
        : [2, 3, 5, 8, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]);
    await assert.rejects(controller.setGain(0, -5), fir ? /link settings/ : /read-only/);
    await assert.rejects(controller.setMute(11, true), /read-only/);
    await assert.rejects(controller.setDelay(11, 1), /LAN connection/);
    await assert.rejects(controller.setPolarity(11, true), /LAN connection/);
    if (fir) {
      assert.equal((await controller.setCrossover(11, 'hp', 80, 'lr24', '0000000000000000')).status, 'stale');
      await assert.rejects(controller.setFirMode(5, 'fir', 'iir'), /link/i);
    } else {
      await assert.rejects(controller.setCrossover(11, 'hp', 80, 'lr24', '000000000000'), /read-only/i);
      await assert.rejects(controller.setFirMode(11, 'fir', 'iir'), /read-only/i);
    }
    if (fir) {
      await assert.rejects(controller.getTestTone(), /requires/i);
    } else {
      const beforeTone = requests.length;
      // Change the current DSP words after startup to verify an addressed refresh.
      store(1436, Buffer.from([3, 0, 17, 0]));
      const tone = (await controller.getTestTone()).testTone;
      assert.equal(tone?.sourceRaw, 3);
      assert.equal(tone?.sineSelectorRaw, 17);
      assert.equal(tone?.sineFrequencyHz, 1000);
      assert.deepEqual(requests.slice(beforeTone).filter(request => request[3] !== 0x40).map(request => [...request]),
        [[0, 1, 2, 0x27, 0x1c]]);
    }
    await assert.rejects(controller.setTestToneSource(0), /LAN connection/);
    await assert.rejects(controller.setTestToneSine(17), /LAN connection/);
    const beforeName = requests.length;
    await assert.rejects(controller.setChannelName(11, 'Mixer', '0000000000000000'), /LAN connection/);
    assert.equal(requests.length, beforeName);
    assert.ok(requests.every(request => ![0x31, 0x32, 0x34, 0x35, 0x36, 0x38, 0x39, 0x3d, 0x4c].includes(request[3])));

    if (firmware === 'FIR408 V0113P') {
      const result = await controller.setGain(11, -6);
      assert.equal(result.channels[11].gainDb, -6);
      assert.equal(result.channels[row].crossover?.revision, pair);
      assert.equal(result.channels[0].delayMs, 6 / 96);
      assert.equal(result.channels[4].firMode, 'fir');
      const write = requests.findIndex(request => request[3] === 0x34);
      assert.deepEqual(requests.slice(write, write + 2).map(request => request.toString('hex')),
        ['000104340bdc00', '000102271c']);
    } else {
      await assert.rejects(controller.setGain(11, -5), /read-only/);
    }
  });
}

for (const name of ['4x4MINI V010', '4x4MINIPRO V010'] as const) {
  test(`${name} USB meter-only exposes eight Q27 channels and both aggregate GPIO states`, async t => {
    const meter = Buffer.alloc(31);
    Buffer.from('01001c40000800ffffff000200009000', 'hex').copy(meter);
    meter.set([0xf7, 2, 1], 28);
    const { controller, requests } = simulatedUsb(name, 'normal', '/dev/hidraw9', true,
      new Map([[170, 1], [244, 0], [318, 0xff], [392, 1]]), meter);
    t.after(() => controller.disconnect());
    const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    assert.equal(snapshot.firmware, name);
    assert.equal(snapshot.channels.length, 8);
    assert.deepEqual(snapshot.channels.map(channel => channel.name),
      ['InA', 'InB', 'InC', 'InD', 'Out1', 'Out2', 'Out3', 'Out4']);
    assert.equal(snapshot.channels[0].levelDb?.toFixed(2), '0.00');
    assert.equal(snapshot.channels[1].levelDb?.toFixed(2), '-282.56');
    assert.equal(snapshot.channels[2].levelDb?.toFixed(2), '-12.04');
    assert.equal(snapshot.channels[3].levelDb?.toFixed(2), '25.11');
    assert.ok(snapshot.channels.every(channel => channel.clip === null && channel.limiter === null &&
      !channel.gainWritable && !channel.muteWritable));
    assert.deepEqual(snapshot.channels.slice(4).map(channel => channel.panelLimit), [true, false, true, false]);
    assert.deepEqual(snapshot.channels.map(channel => channel.outputDynamicsRaw),
      [null, null, null, null, true, true, true, false]);
    assert.deepEqual(snapshot.miniInput, { signal: null, clip: true });
    await assert.rejects(controller.setGain(4, -6), /read-only/i);
    await assert.rejects(controller.setMute(4, true), /read-only/i);
    assert.deepEqual(requests.map(request => [...request.subarray(3)]),
      [[0x10], [0x13], ...[3, 4, 6, 7].map(block => [0x27, block]), [0x40]]);
    meter.set([0, 1, 2], 28);
    for (let retry = 0; retry < 100 && controller.getSnapshot().miniInput?.signal !== true; retry++) {
      await setTimeout(10);
    }
    assert.deepEqual(controller.getSnapshot().miniInput, { signal: true, clip: null });
  });
}

for (const firmware of ['4x4MINI V010', '4x4MINIPRO V010'] as const) {
  test(firmware + ' reads addressed USB settings, split records and thirty independent preset names', async t => {
    const config = Buffer.alloc(480);
    config.write(' Live', 2);
    config.write('Cut', 9);
    config.set([32, 65, 255, 32, 0, 88], 16);
    config.writeUInt16LE(80, 34);
    config.writeUInt16LE(256, 36);
    config.writeUInt16LE(1, 408);
    config.writeUInt16LE(8, 410);
    config.write('Rear', 334);
    config.writeUInt16LE(0xfffa, 342);
    config.writeUInt16LE(280, 400);
    config.writeUInt16LE(72, 404);
    config.set([170, 0, 45, 1, 10, 11], 196);
    config.set([122, 0, 200, 0, 61, 3], 386);
    config.writeUInt16LE(64, 418);
    config.writeUInt16LE(8, 428);
    config.set([5, 0, 9, 0, 2, 0, 180, 0], 98);
    config.set([15, 12, 230, 3, 3, 0, 220, 0], 392);
    config.set([3, 0, 2, 0], 420);
    [5, 2, 0, 8].forEach((mask, i) => config.writeUInt16LE(mask, 38 + 24 * i));
    [11, 0, 4, 0].forEach((mask, i) => config.writeUInt16LE(mask, 184 + 74 * i));
    const data = new Map(config.entries());
    const meter = Buffer.alloc(31);
    meter.set([1, 0, 28, 0x40]);
    const { controller, requests } = simulatedUsb(firmware, 'normal', '/dev/hidraw9', true, data, meter);
    t.after(() => controller.disconnect());
    await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    const start = requests.length;
    const { channels } = await controller.getMiniSettings();
    assert.deepEqual(requests.slice(start).filter(r => r[3] === 0x27).map(r => r[4]), Array.from({length: 10}, (_, i) => i));
    assert.deepEqual([channels[0].label, channels[0].gainDb, channels[0].muted, channels[0].polarityInverted, channels[0].delayMs],
      [' A? ', -20, true, true, null]);
    assert.deepEqual([channels[7].label, channels[7].gainDb, channels[7].delayMs, channels[7].muted], ['Rear', 0, 1.5, true]);
    assert.deepEqual(channels[2].linkGroup, { owner: 0, members: [0, 2] });
    assert.deepEqual(channels[7].linkGroup, { owner: 4, members: [4, 5, 7] });
    const out = channels[7].mini!;
    assert.equal(out.routingMask, 10);
    assert.equal(out.bands?.length, 7);
    assert.deepEqual(out.bands?.[6], { gainDb: 0.2, frequencyHz: 2000, q: 13.5, filterType: 'lp12', bypassed: true,
      gainRaw: 122, frequencyRaw: 200, qRaw: 61, typeRaw: 3 });
    assert.equal(out.globalBypassed, true);
    assert.equal(out.dynamics.releaseMs, 4);
    assert.ok('ratio' in out.dynamics && out.dynamics.ratio === 15);
    const gate = channels[3].mini!.dynamics;
    assert.ok('holdMs' in gate && gate.holdMs === 3);
    assert.equal(channels[5].mini?.crossover?.hp.frequencyHz, 1000);
    assert.deepEqual(channels[5].mini?.crossover?.lp, { frequencyHz: null, mode: 'unknown', frequencyRaw: 301, modeRaw: 11 });
    assert.equal((await controller.getTestTone()).testTone?.sineFrequencyHz, 31.5);
    data.set(334, 88);
    data.set(39, 1);  // A high bit invalidates the input bank only.
    const refreshed = await controller.getMiniSettings();
    assert.equal(refreshed.channels[7].label, 'Xear');
    assert.ok(refreshed.channels.slice(0, 4).every(channel => channel.linkGroup === null));
    assert.deepEqual(refreshed.channels[7].linkGroup, channels[7].linkGroup);
    const directory = await controller.getPresets();
    assert.deepEqual(directory.active, { slot: 30, name: ' Live', revision: config.subarray(2, 16).toString('hex') });
    assert.equal(directory.slots.length, 31);
    assert.deepEqual(directory.slots.slice(29).map(s => [s.occupied, s.name]), [[false, 'Default Preset'], [true, 'Main Hall']]);
    assert.deepEqual(requests.filter(r => r[3] === 0x29).map(r => r[4]), Array.from({ length: 30 }, (_, i) => i));
    await assert.rejects(controller.recallPreset(30, directory.slots[30].revision));
    await assert.rejects(controller.storePreset(1, 'x', directory.slots[1].revision, false));
    assert.ok(requests.every(r => [0x10, 0x13, 0x14, 0x22, 0x27, 0x29, 0x40].includes(r[3])));
  });
}

for (const firmware of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P'] as const) {
  test(`${firmware} USB offers read-only meters, crossovers and channel link groups`, async t => {
    const meter = Buffer.alloc(42);
    Buffer.from('01002740353f3a353f3b404000ffffffb43fcf', 'hex').copy(meter);
    meter[40] = 1;
    meter[41] = 2;
    const configuration = new Map([[371, 1], [486, 220], [310, 170], [312, 215], [314, 10], [315, 20]]);
    const outputs = firmware.startsWith('DSP204') ? 4 : 6;
    configuration.set(154, 3); // InA owns InB.
    configuration.set(394, 1 | (1 << (outputs - 1))); // Out1 owns the last output.
    for (let output = 1; output < outputs - 1; output++) configuration.set(394 + 100 * output, 1 << output);
    const { controller, requests } = simulatedUsb(firmware, 'normal', '/dev/hidraw9', true,
      configuration, meter);
    t.after(() => controller.disconnect());
    const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    const gateBlocks = outputs === 4 ? [7, 9, 11, 13] : [7, 9, 11, 13, 15, 17];
    assert.equal(snapshot.firmware, firmware);
    assert.deepEqual(snapshot.channels.map(channel => channel.index),
      [0, 1, ...Array.from({ length: outputs }, (_, output) => 4 + output)]);
    assert.deepEqual(snapshot.channels[1].linkGroup, { owner: 0, members: [0, 1] });
    assert.deepEqual(snapshot.channels[2].linkGroup, { owner: 4, members: [4, 3 + outputs] });
    assert.deepEqual(snapshot.channels[3].linkGroup, { owner: 5, members: [5] });
    assert.deepEqual(snapshot.channels.at(-1)?.linkGroup, { owner: 4, members: [4, 3 + outputs] });
    const [out1, out2] = snapshot.channels.slice(2);
    assert.equal(out1.name, 'Out1');
    assert.equal(out1.levelDb?.toFixed(3), '3.000');
    assert.equal(out1.clip, true);
    assert.equal(out1.panelLimit, true);
    assert.equal(out2.limiter, true);
    assert.equal(out2.panelLimit, false);
    const crossoverBlocks = [2, 5, ...Array.from({length: outputs}, (_, i) => 6 + 2 * i)];
    assert.equal(out1.crossover?.revision, 'aa00d7000a14');
    assert.equal(out1.crossover?.lp.mode, 'lr48');
    assert.equal(out1.crossover?.lp.writable, false);
    await assert.rejects(controller.setCrossover(4, 'hp', 1000, 'lr24', 'aa00d7000a14'), /read-only/i);
    await assert.rejects(controller.getMatrix(), /read-only/i);
    await assert.rejects(controller.setRoute(4, 0, '010050001801'), /read-only/i);
    await assert.rejects(controller.getGates(), /read-only/i);
    await assert.rejects(controller.getCompressors(), /read-only/i);
    await assert.rejects(controller.getLimiters(), /read-only/i);
    await assert.rejects(controller.setGate(0, { thresholdDb: -80, attackMs: 10, releaseMs: 50, holdMs: 20 }, '00'), /read-only/i);
    await assert.rejects(controller.setCompressor(4,
      { thresholdDb: -6, ratio: 4, attackMs: 10, releaseMs: 50, kneeDb: 4, frequencyHz: null, type: null }, '00'), /read-only/i);
    await assert.rejects(controller.setLimiter(4,
      { thresholdDb: 0, ratio: null, attackMs: 10, releaseMs: 50, kneeDb: 4 }, '00'), /read-only/i);
    await assert.rejects(controller.getPeq(4), /read-only/i);
    await assert.rejects(controller.setPeq(4, 0,
      {gainDb: 0, frequencyHz: 1000, q: 3, filterType: 'peak', bypassed: false}, '00'), /read-only/i);
    await assert.rejects(controller.setGain(4, -6), /read-only/i);
    assert.deepEqual(requests.map(request => [...request.subarray(3)]),
      [[0x10], [0x13], ...gateBlocks.concat(crossoverBlocks, [3]).map(block => [0x27, block]), [0x40]]);
  });
}

test('DSP408 V0104P reads USB crossover, dynamics and test tone with read-only commands', async t => {
  const configuration = new Map(v0104pConfiguration().entries());
  const { controller, requests } = simulatedUsb('DSP408 V0104P', 'normal', '/dev/hidraw9', true, configuration);
  t.after(() => controller.disconnect());
  const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.equal(snapshot.firmware, 'DSP408 V0104P');
  assert.ok(snapshot.channels.every(channel => channel.levelDb === -140 && !channel.gainWritable && !channel.muteWritable));
  assert.equal(snapshot.channels[11].panelLimit, false);
  await assert.rejects(controller.setGain(11, -6), /read-only/i);
  await assert.rejects(controller.getPeq(11), /read-only/i);
  await assertV0104pReadback(controller);
  const beforeTone = requests.length;
  configuration.set(1436, 2);
  configuration.set(1438, 17);
  const tone = (await controller.getTestTone()).testTone;
  assert.equal(tone?.sourceRaw, 2);
  assert.equal(tone?.sineSelectorRaw, 17);
  assert.equal(tone?.sineFrequencyHz, 1000);
  for (const source of [0, 1, 2, 3] as const) {
    await assert.rejects(controller.setTestToneSource(source), /read-only/i);
  }
  await assert.rejects(controller.setTestToneSine(17), /read-only/i);
  assert.deepEqual(requests.slice(beforeTone).filter(request => request[3] !== 0x40).map(request => [...request]),
    [[0, 1, 2, 0x27, 0x1c]]);
  assert.ok(requests.every(request => [0x10, 0x13, 0x27, 0x40].includes(request[3])));
});

test('an ACK with a mismatched USB readback does not verify Out8 gain', async t => {
  const { controller } = simulatedUsb('FIR408 V0113P', 'mismatch');
  t.after(() => controller.disconnect());
  await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  await assert.rejects(controller.setGain(11, -6), /readback differs/);
  assert.equal(controller.getSnapshot().channels[11].gainDb, 0);
});

test('an unverified padded FIR408 identity permits USB reads without advertising gain writes', async t => {
  const { controller, requests } = simulatedUsb('FIR408 V0113P', 'padded-identity');
  t.after(() => controller.disconnect());
  const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.equal(snapshot.firmware, 'FIR408 V0113P');
  assert.equal(snapshot.channels[11].gainDb, 0);
  assert.equal(snapshot.channels[11].gainWritable, false);
  await assert.rejects(controller.setGain(11, -6), /read-only/);
  assert.ok(requests.every(request => request[3] !== 0x34));
  assert.equal(controller.getSnapshot().phase, 'connected');
});

test('an explicitly read-only USB connection using a Windows selector permits firmware, channel and meter reads', async t => {
  const devicePath = 'hid:' + 'a'.repeat(64);
  const { controller, requests } = simulatedUsb('FIR408 V0113P', 'normal', devicePath, false);
  t.after(() => controller.disconnect());
  const snapshot = await controller.connect({ transport: 'usb', devicePath });
  assert.equal(snapshot.phase, 'connected');
  assert.equal(snapshot.firmware, 'FIR408 V0113P');
  assert.equal(snapshot.channels.length, 12);
  assert.ok(snapshot.channels.every(channel =>
    channel.levelDb !== null && channel.delayMs !== null && !channel.gainWritable && !channel.muteWritable &&
    !channel.delayWritable && !channel.polarityWritable));
  assert.equal(snapshot.channels[0].crossover, null);
  assert.equal(snapshot.channels[11].crossover?.hp.writable, false);
  assert.equal(snapshot.channels[11].crossover?.lp.writable, false);
  await assert.rejects(controller.setGain(11, -5), /read-only/);
  await assert.rejects(controller.setMute(11, true), /read-only/);
  assert.ok(requests.every(request => request[3] !== 0x34 && request[3] !== 0x35));
  assert.equal(controller.getSnapshot().phase, 'connected');
});

test('an unanswered USB meter poll closes the session on its usual deadline without LAN grace', async t => {
  const { controller, requests } = simulatedUsb('FIR408 V0113P', 'missing-live-meter');
  t.after(() => controller.disconnect());
  const connected = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.equal(connected.awaitingFreshMeters, false);
  const deadline = performance.now() + 3_000;
  while (controller.getSnapshot().phase === 'connected' && performance.now() < deadline) {
    assert.equal(controller.getSnapshot().awaitingFreshMeters, false);
    await setTimeout(10);
  }
  const stopped = controller.getSnapshot();
  assert.equal(stopped.phase, 'error');
  assert.equal(stopped.awaitingFreshMeters, false);
  assert.match(stopped.message ?? '', /DSP USB response timed out/i);
  assert.equal(requests.filter(request => request[3] === 0x40).length, 2);
});

test('Read-only USB PEQ session reads only the selected channel on demand and rejects writes', async t => {
  const configuration = new Map<number, number>([[1408, 120], [1410, 170], [1412, 21], [1459, 1]]);
  const { controller, requests } = simulatedUsb('FIR408 V0113P', 'normal', '/dev/hidraw9', false, configuration);
  t.after(() => controller.disconnect());
  await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.equal(requests.filter(request => request[3] === 0x27).length, 18);

  const start = requests.length;
  const before = (await controller.getPeq(11))[8]!;
  assert.deepEqual(before, { index: 8, frequencyHz: 1000, gainDb: 0, q: 1.3, filterType: 'peak', bypassed: true, revision: '7800aa00150001' });
  assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]), [[0x27, 27], [0x27, 28], [0x27, 29]]);
  const afterRead = requests.length;
  await assert.rejects(controller.setPeq(11, 8, { ...before, bypassed: false }, before.revision), /read-only.*USB/);
  assert.equal(requests.length, afterRead);
});

test('USB matrix reads only the needed blocks and rejects both writes', async t => {
  const image = new Map<number, number>([[792, 9], [794, 0x18], [795, 1], [796, 0x0e], [797, 1], [798, 80], [800, 60]]);
  const { controller, requests } = simulatedUsb('FIR408 V0113P', 'normal', '/dev/hidraw9', true, image);
  t.after(() => controller.disconnect());
  await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.equal(requests.filter(request => request[3] === 0x27).length, 18);

  const start = requests.length;
  const matrix = await controller.getMatrix();
  const row = matrix[2]!;
  assert.deepEqual(row, { index: 6, mask: 9, gainsDb: [0, -1, -20, -30], revision: '090018010e0150003c00' });
  assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]),
    [11, 13, 15, 16, 18, 20, 22, 24, 26].map(block => [0x27, block]));
  const afterRead = requests.length;
  await assert.rejects(controller.setRoute(6, 6, row.revision), /requires a LAN connection/);
  await assert.rejects(controller.setMatrixGain(6, 3, -10, row.revision), /requires a LAN connection/);
  assert.equal(requests.length, afterRead);
});

test('USB cannot start a FIR coefficient export, even with FIR408 Out8 gain authorization', async t => {
  const { controller, requests } = simulatedUsb('FIR408 V0113P');
  t.after(() => controller.disconnect());
  const connected = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.equal(connected.channels[11].gainWritable, true);
  const start = requests.length;
  await assert.rejects(controller.readFirCoefficients(11), /requires a LAN connection/i);
  assert.equal(requests.length, start);
  assert.ok(requests.every(request => request[3] !== 0x56));
});

test('USB FIR generator reads every output on demand and rejects writes', async t => {
  const image = new Map<number, number>();
  const first = Buffer.from('0301aa00aa000001', 'hex');
  const seventh = Buffer.from('0400aa00aa000004', 'hex');
  first.forEach((byte, offset) => image.set(596 + offset, byte));
  seventh.forEach((byte, offset) => image.set(1244 + offset, byte));
  const { controller, requests } = simulatedUsb('FIR408 V0113P', 'normal', '/dev/hidraw9', true, image);
  t.after(() => controller.disconnect());
  const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.equal(snapshot.channels[11].gainWritable, true);
  assert.equal(requests.filter(request => request[3] === 0x27).length, 18);
  const start = requests.length;
  const rows = await controller.getFirGenerators();
  assert.equal(rows.length, 8);
  assert.ok(rows.every(row => row?.writable === false));
  assert.equal(rows[0]?.revision, '0301aa00aa000001');
  assert.equal(rows[0]?.taps, null);
  assert.equal(rows[6]?.revision, '0400aa00aa000004');
  assert.equal(rows[6]?.taps, 1024);
  assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]),
    [11, 12, 14, 16, 18, 20, 22, 24, 25, 27].map(block => [0x27, block]));
  const afterRead = requests.length;
  await assert.rejects(controller.setFirGenerator(4, {
    type: 'bandpass', window: 1, highPassHz: 1000, lowPassHz: 1000, taps: 256,
  }, rows[0]!.revision), /LAN connection/);
  assert.equal(requests.length, afterRead);
});

test('FIR408 V0113P reads its 19-slot preset directory on USB', async t => {
  const { controller, requests } = simulatedUsb('FIR408 V0113P', 'normal', '/dev/hidraw9', false);
  t.after(() => controller.disconnect());
  await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  const start = requests.length;
  const directory = await controller.getPresets();
  assert.equal(directory.slots.length, 20);
  assert.equal(directory.active.slot, 0);
  assert.deepEqual(requests.slice(start).filter(r => r[3] === 0x29).map(r => r[4]),
    Array.from({ length: 19 }, (_, i) => i));
  const afterRead = requests.length;
  await assert.rejects(controller.recallPreset(0, directory.slots[0].revision, directory.active));
  await assert.rejects(controller.storePreset(1, 'Save', directory.slots[1].revision, false, directory.active));
  assert.equal(requests.length, afterRead);
});

for (const firmware of ['4x4MINI V010', '4x4MINIPRO V010', 'DSP408 V0104', 'DSP408 V0104P',
  'DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P', 'FIR408 V0113P', 'FIR408 V0115P'] as const) {
  test(`${firmware} checks USB recall and store and refreshes the working configuration`, async t => {
    const mini = firmware.startsWith('4x4MINI');
    const fir = firmware.startsWith('FIR408');
    const outputs = firmware.startsWith('DSP204') ? 4 : firmware.startsWith('DSP206') ? 6 : 8;
    const size = mini ? 480 : fir ? 1556 : outputs === 4 ? 724 : outputs === 6 ? 928 : 1448;
    const lastSlot = mini ? 30 : fir ? 19 : 20;
    const config = Buffer.alloc(size);
    const reply = (command: number, data: Uint8Array = Buffer.alloc(0)) =>
      encodeFrame(Buffer.from([1, 0, data.length + 1, command, ...data]));
    const names = new Map([[lastSlot, Buffer.from('Test preset   ')]]);
    let slot = 0;
    config.write('Default Preset', 2);
    const meter = Buffer.alloc(mini ? 31 : fir ? 46 : 42);
    meter.set([1, 0, meter.length - 3, 0x40]);
    const { controller, requests } = simulatedUsb(firmware, 'normal', '/dev/hidraw9', true, new Map(), meter,
      (request, fallback) => {
        const [command, selector] = request.subarray(3);
        switch (command) {
          case 0x14: return reply(command, Buffer.from([slot]));
          case 0x22: return reply(command, Buffer.from(Array.from({ length: lastSlot }, (_, i) => names.has(i + 1) ? 0xff : 0)));
          case 0x29: return reply(command, Buffer.from([selector, ...(names.get(selector + 1) ?? Buffer.alloc(14))]));
          case 0x26:
            request.copy(config, 2, 4);
            return reply(0x01, Buffer.from([slot, ...config.subarray(2, 16)]));
          case 0x21:
            slot = selector;
            names.set(slot, Buffer.from(config.subarray(2, 16)));
            return reply(0x01);
          case 0x20:
            slot = selector;
            names.get(slot)!.copy(config, 2);
            config.write('Loaded', 16);
            return reply(0x01);
          case 0x27: return reply(0x24, Buffer.from([selector, ...config.subarray(selector * 50, (selector + 1) * 50)]));
          default: return fallback;
        }
      });
    t.after(() => controller.disconnect());
    await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    let directory = await controller.getPresets();
    assert.equal((await controller.recallPreset(1, directory.slots[1].revision, directory.active)).status, 'stale');
    const recalled = await controller.recallPreset(lastSlot, directory.slots[lastSlot].revision, directory.active);
    assert.equal(recalled.status, 'verified');
    assert.deepEqual(recalled.snapshot.activePreset, {slot:lastSlot, name:'Test preset'});
    if (mini || firmware === 'DSP408 V0104' || firmware === 'FIR408 V0113P') {
      assert.match(recalled.snapshot.channels[0].label!, /Loaded/);
    }
    const deadline = performance.now() + 1200;
    while (controller.getSnapshot().awaitingFreshMeters && performance.now() < deadline) await setTimeout(10);
    directory = await controller.getPresets();
    const stored = await controller.storePreset(1, 'New setup', directory.slots[1].revision, false, directory.active);
    assert.equal(stored.status, 'verified');
    assert.deepEqual(stored.snapshot.activePreset, {slot:1, name:'New setup'});
    assert.equal(stored.slot.name, 'New setup');
    assert.deepEqual(requests.filter(r => [0x12, 0x20, 0x21, 0x26].includes(r[3])).map(r => r[3]),
      [0x20, 0x12, 0x26, 0x21, 0x12]);
  });
}

for (const firmware of ['DSP408 V0104', 'FIR408 V0113P'] as const) {
  test(`Read-only USB ${firmware} compressors read on demand and stay read-only`, async t => {
    const fir = firmware === 'FIR408 V0113P';
    const address = fir ? 542 : 1382;
    const record = Buffer.from(fir ? '0f00e603b70b0c001400aa00d009' : '0f00e603b70b0c001400', 'hex');
    const image = new Map<number, number>(Array.from(record.entries(), ([index, byte]) => [address + index, byte]));
    const { controller, requests } = simulatedUsb(firmware, 'normal', '/dev/hidraw9', false, image);
    t.after(() => controller.disconnect());
    const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    assert.equal(snapshot.channels[11].gainWritable, false);
    assert.equal(requests.filter(request => request[3] === 0x27).length, fir ? 18 : 21);

    const start = requests.length;
    const rows = await controller.getCompressors();
    const compressor = rows.at(-1)!;
    assert.equal(rows.length, fir ? 4 : 8);
    assert.deepEqual(compressor, {
      index: fir ? 3 : 11, thresholdDb: -80, ratio: 15, attackMs: 999, releaseMs: 3000, kneeDb: 12,
      frequencyHz: fir ? 1000 : null, type: fir ? 9 : null, writable: false, revision: record.toString('hex'),
    });
    assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]),
      (fir ? [2, 5, 8, 10, 11] : [13, 15, 17, 19, 21, 23, 25, 27]).map(block => [0x27, block]));
    const afterRead = requests.length;
    await assert.rejects(controller.setCompressor(compressor.index, compressor, compressor.revision), /read-only.*USB/);
    assert.equal(requests.length, afterRead);
  });

  test(`Read-only USB ${firmware} gate settings use only on-demand read blocks and cannot be written`, async t => {
    const fir = firmware === 'FIR408 V0113P';
    const address = fir ? 438 : 444;
    const record = Buffer.from('e6030400e6035b00', 'hex');
    const image = new Map<number, number>(Array.from(record.entries(), ([index, byte]) => [address + index, byte]));
    const { controller, requests } = simulatedUsb(firmware, 'normal', '/dev/hidraw9', false, image);
    t.after(() => controller.disconnect());
    const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    assert.equal(snapshot.channels[11].gainWritable, false);
    assert.equal(requests.filter(request => request[3] === 0x27).length, fir ? 18 : 21);

    const start = requests.length;
    const gates = await controller.getGates();
    const gate = gates[3]!;
    assert.deepEqual(gate, { index: 3, thresholdDb: -44.5, attackMs: 999, releaseMs: 5, holdMs: 999,
      writable: false, revision: record.toString('hex') });
    assert.equal(gates.length, 4);
    assert.ok(gates.every(entry => entry?.writable === false));
    assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]),
      (fir ? [0, 3, 6, 8] : [0, 3, 6, 8, 9]).map(block => [0x27, block]));
    const afterRead = requests.length;
    await assert.rejects(controller.setGate(3, { ...gate, releaseMs: 10 }, gate.revision), /read-only.*USB/);
    assert.equal(requests.length, afterRead);
  });

  test(`Read-only USB ${firmware} limiter settings read on demand and stay read-only`, async t => {
    const fir = firmware === 'FIR408 V0113P';
    const startAddress = fir ? 1198 : 1184;
    const record = Buffer.from(fir ? '0002090063000401b400' : '090063000401b400', 'hex');
    const image = new Map<number, number>(Array.from(record.entries(), ([index, byte]) => [startAddress + index, byte]));
    const { controller, requests } = simulatedUsb(firmware, 'normal', '/dev/hidraw9', false, image);
    t.after(() => controller.disconnect());
    await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    assert.equal(requests.filter(request => request[3] === 0x27).length, fir ? 18 : 21);

    const start = requests.length;
    const rows = await controller.getLimiters();
    const limiter = rows[5]!;
    assert.deepEqual(limiter, { index: 9, thresholdDb: 0, ratio: fir ? 512 : null,
      attackMs: 10, releaseMs: 100, kneeDb: 260, writable: false, revision: record.toString('hex') });
    assert.deepEqual(requests.slice(start).map(request => [...request.subarray(3)]),
      (fir ? [13, 15, 17, 19, 21, 23, 24, 26, 28] : [13, 15, 17, 19, 21, 23, 25, 27]).map(block => [0x27, block]));
    const afterRead = requests.length;
    await assert.rejects(controller.setLimiter(9, { ...limiter, ratio: fir ? 15 : null, kneeDb: 5 }, limiter.revision), /read-only.*USB/);
    assert.equal(requests.length, afterRead);
  });
}

test('USB FIR408 V0115P reads both link banks with the FIR layout and rejects writes', async t => {
  const configuration = new Map([
    [152, 9], [290, 2], [428, 4], [566, 0],
    [674, 1], [782, 130], [890, 4], [998, 8],
    [1106, 16], [1214, 32], [1322, 64], [1430, 0],
  ]);
  const { controller, requests } = simulatedUsb('FIR408 V0115P', 'normal', '/dev/hidraw9', true, configuration);
  t.after(() => controller.disconnect());
  const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.equal(snapshot.firmware, 'FIR408 V0115P');
  assert.deepEqual(snapshot.channels[3].linkGroup, { owner: 0, members: [0, 3] });
  assert.deepEqual(snapshot.channels[11].linkGroup, { owner: 5, members: [5, 11] });
  assert.equal(snapshot.channels[11].gainWritable, false);
  await assert.rejects(controller.setGain(11, -6), /read-only/);
  assert.deepEqual(requests.filter(request => request[3] === 0x27).map(request => request[4]),
    [3, 5, 8, 11, 13, 15, 17, 19, 22, 24, 26, 28]);
  assert.ok(requests.every(request => request[3] !== 0x34));
});
