import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopController } from '../src/controller.js';
import { usbProcessingPeer } from './usb-processing-fixture.js';

for (const firmware of ['FIR408 V0113P', 'DSP408 V0104'] as const) {
  test(`${firmware} HID rejects collateral changes to a neighboring PEQ band after an ACK`, async t => {
    const peer = usbProcessingPeer(firmware);
    const controller = new DesktopController(async () => peer.open());
    t.after(() => controller.disconnect());
    await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    const eq = (await controller.getPeq(11))[8]!;
    const previousBandEnd = firmware === 'FIR408 V0113P' ? 1407 : 1375;
    peer.changeAfterWrite = () => { peer.image[previousBandEnd] ^= 1; };
    await assert.rejects(controller.setPeq(11, 8, { ...eq, gainDb: 2 }, eq.revision), /verified/);
    assert.equal(controller.getSnapshot().phase, 'error');
    assert.equal(peer.requests.filter(packet => packet[3] === 0x33).length, 1);
  });

  test(`${firmware} HID verifies EQ, gate, compressor and limiter with their native field layouts`, async t => {
    const peer = usbProcessingPeer(firmware);
    const controller = new DesktopController(async () => peer.open());
    t.after(() => controller.disconnect());
    const snapshot = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    assert.equal(snapshot.phase, 'connected');
    const fir = firmware === 'FIR408 V0113P';
    const eq = (await controller.getPeq(11))[8]!;
    const gate = (await controller.getGates())[3]!;
    const compressor = (await controller.getCompressors()).at(-1)!;
    const limiter = (await controller.getLimiters())[7]!;
    assert.ok(gate.writable && compressor.writable && limiter.writable);
    assert.equal((await controller.setPeq(11, 8, { ...eq, gainDb: 2.09, bypassed: true }, eq.revision)).status, 'verified');
    assert.equal((await controller.setGate(3, { ...gate, thresholdDb: -0.49, attackMs: 101 }, gate.revision)).status, 'verified');
    assert.equal((await controller.setCompressor(fir ? 3 : 11, { ...compressor, thresholdDb: -6.49 }, compressor.revision)).status, 'verified');
    assert.equal((await controller.setLimiter(11, { ...limiter, thresholdDb: 0.49, kneeDb: 3 }, limiter.revision)).status, 'verified');
    const writes = () => peer.requests.filter(p => [0x33, 0x30, 0x3e, 0x3f].includes(p[3])).map(p => p.subarray(3).toString('hex'));
    assert.deepEqual(writes(), ['330b088c00aa00150001','3e03640009000900b400',
      fir ? '30030f00090063000400a800aa00a609' : '300b0f00090063000400a800',
      fir ? '3f0b0f00090063000300b400' : '3f0b090063000300b400']);
    assert.equal((await controller.setLimiter(11, limiter, limiter.revision)).status, 'stale');
    const current = (await controller.getLimiters())[7]!;
    peer.image.writeUInt16LE(129, peer.links[4]);
    peer.image.writeUInt16LE(0, peer.links[11]);
    await assert.rejects(controller.setLimiter(11, limiter, current.revision), /linked|link settings/i);
    assert.equal(writes().length, 4);
    peer.image.writeUInt16LE(1, peer.links[4]);
    peer.image.writeUInt16LE(128, peer.links[11]);
    peer.changeAfterWrite = () => peer.image.writeUInt16LE(0, peer.links[11]);
    await assert.rejects(controller.setLimiter(11, limiter, current.revision), /read back|link settings|verif/i);
    assert.equal(controller.getSnapshot().phase, 'error');
  });
}

test('FIR408 HID gain verifies each independent input and output against its addressed record and link bank', async t => {
  const peer = usbProcessingPeer('FIR408 V0113P');
  const controller = new DesktopController(async () => peer.open());
  t.after(() => controller.disconnect());
  const ready = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.ok(ready.channels.length === 12 && ready.channels.every(channel => channel.gainWritable && !channel.muteWritable));
  // Absolute gain offsets from the FIR408 V0113P USB configuration. The two
  // gain ranges encode the steps below -20 dB differently from those above it.
  const addresses = [146, 284, 422, 560, 668, 776, 884, 992, 1100, 1208, 1316, 1424];
  for (const [index, address] of addresses.entries()) {
    const gain = index < 4 ? -50 + index : -12 + index / 2;
    const start = peer.requests.length;
    const snapshot = await controller.setGain(index, gain);
    assert.equal(snapshot.channels[index].gainDb, gain);
    const packets = peer.requests.slice(start).filter(p => p[3] !== 0x40);
    const block = Math.floor(address / 50);
    const reads = [...new Set([block, ...peer.links.map(link => Math.floor(link / 50))])].map(b => [0x27, b]);
    const raw = index < 4 ? 2 * (gain + 60) : gain * 10 + 280;
    assert.deepEqual(packets.map(p => [...p.subarray(3)]), [
      ...reads, [0x34, index, raw & 255, raw >>> 8], ...reads
    ]);
    assert.equal(peer.image.readUInt16LE(address), raw);
  }
  const writes = () => peer.requests.filter(p => p[3] === 0x34).length;
  const first = controller.setGain(0, -40);
  const competing = controller.setGain(0, -41);
  await first;
  await assert.rejects(competing, /changed/i);
  assert.equal(writes(), 13);
  const gain = controller.getSnapshot().channels[0].gainDb!;
  peer.image.writeUInt16LE(10, addresses[0]);
  await assert.rejects(controller.setGain(0, -22, gain), /changed/i);
  assert.equal(controller.getSnapshot().channels[0].gainDb, -55);
  peer.image.writeUInt16LE(12, addresses[0]);
  await assert.rejects(controller.setGain(0, -20), /changed/i);
  peer.image.writeUInt16LE(3, peer.links[0]);
  peer.image.writeUInt16LE(0, peer.links[1]);
  await assert.rejects(controller.setGain(0, -20), /link/i);
  await assert.rejects(controller.setMute(2, true), /read-only/i);
  assert.equal(writes(), 13);
  peer.image.writeUInt16LE(1, peer.links[0]);
  peer.image.writeUInt16LE(2, peer.links[1]);
  peer.changeAfterWrite = () => peer.image.writeUInt16LE(0, peer.links[0]);
  await assert.rejects(controller.setGain(0, -20), /read back|link|verif/i);
  assert.equal(writes(), 14);
  assert.equal(controller.getSnapshot().phase, 'error');
});

for (const address of [148, 674, 670]) {
  test(`FIR408 HID gain rejects another change at byte ${address} after the ACK`, async t => {
    const peer = usbProcessingPeer('FIR408 V0113P');
    const controller = new DesktopController(async () => peer.open());
    t.after(() => controller.disconnect());
    await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
    peer.changeAfterWrite = () => { peer.image[address] ^= 1; };
    await assert.rejects(controller.setGain(0, -6), /read back|verified|neighbor/i);
    assert.equal(peer.requests.filter(p => p[3] === 0x34).length, 1);
    assert.equal(controller.getSnapshot().phase, 'error');
  });
}

test('FIR408 HID gain requires a valid opposite link bank before sending', async t => {
  const peer = usbProcessingPeer('FIR408 V0113P');
  const controller = new DesktopController(async () => peer.open());
  t.after(() => controller.disconnect());
  await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  peer.image.writeUInt16LE(0, 674);
  await assert.rejects(controller.setGain(0, -6), /link/i);
  assert.equal(peer.requests.filter(p => p[3] === 0x34).length, 0);
});

test('FIR408 USB verifies both crossover passes, retained Q and the signal path on each independent output', async t => {
  const peer = usbProcessingPeer('FIR408 V0113P');
  const controller = new DesktopController(async () => peer.open());
  t.after(() => controller.disconnect());
  const ready = await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  assert.ok(ready.channels.slice(4).every(channel => channel.crossover?.hp.writable && channel.crossover.lp.writable));
  const writes = () => peer.requests.filter(p => [0x31, 0x32, 0x4c].includes(p[3])).map(p => [...p.subarray(3)]);
  for (let index = 4; index < 12; index++) {
    const hp = await controller.setCrossover(index, 'hp', 20160, 'lr48', 'aa00c8000a140c1d');
    assert.equal(hp.status, 'verified');
    assert.equal(hp.companionUnchanged, true);
    const pair = hp.snapshot.channels[index].crossover!;
    assert.equal(pair.revision, '2c01c80014140c1d');
    const lp = await controller.setCrossover(index, 'lp', 1000, 'bs24', pair.revision);
    assert.equal(lp.status, 'verified');
    assert.equal(lp.snapshot.channels[index].crossover?.revision, '2c01aa0014090c1d');
    assert.equal((await controller.setFirMode(index, 'fir', 'iir')).snapshot.channels[index].firMode, 'fir');
    assert.equal((await controller.setFirMode(index, 'iir', 'fir')).snapshot.channels[index].firMode, 'iir');
    assert.deepEqual(writes().slice(-4), [[0x32, index, 44, 1, 20, 12], [0x31, index, 170, 0, 9, 29],
      [0x4c, index, 1], [0x4c, index, 0]]);
  }
  peer.image[586] = 1;
  assert.equal((await controller.setFirMode(4, 'fir', 'iir')).status, 'stale');
  const changed = await controller.setCrossover(4, 'hp', 1000, 'lr24', 'aa00c8000a140c1d');
  assert.equal(changed.status, 'stale');
  peer.image.writeUInt16LE(3, peer.links[4]);
  peer.image.writeUInt16LE(0, peer.links[5]);
  await assert.rejects(controller.setFirMode(4, 'iir', 'fir'), /link/i);
  await assert.rejects(controller.setCrossover(4, 'hp', 1000, 'lr24', '2c01aa0014090c1d'), /link/i);
  assert.equal(writes().length, 32);
  peer.image.writeUInt16LE(1, peer.links[4]);
  peer.image.writeUInt16LE(2, peer.links[5]);
  peer.changeAfterWrite = () => peer.image.writeUInt16LE(0, peer.links[4]);
  await assert.rejects(controller.setFirMode(4, 'iir', 'fir'), /read back|link|verif/i);
  assert.equal(controller.getSnapshot().phase, 'error');
});


test('USB FIR activation includes linked input and output tap costs and permits exactly 4096 active taps', async t => {
  const peer = usbProcessingPeer('FIR408 V0113P');
  const controller = new DesktopController(async () => peer.open());
  t.after(() => controller.disconnect());
  peer.image.writeUInt16LE(1024, 142);
  peer.image.writeUInt16LE(3, peer.links[0]);
  peer.image.writeUInt16LE(0, peer.links[1]);
  peer.image[586] = 1;
  peer.image[596] = 1;
  peer.image.writeUInt16LE(24, 602); // 1024 generated taps on Out1
  peer.image[1352] = 4;
  peer.image.writeUInt16LE(1024, 1358); // 1024 external taps on Out8
  await controller.connect({ transport: 'usb', devicePath: '/dev/hidraw9' });
  peer.image.writeUInt16LE(1, 418); // InC adds one tap after connection
  const writes = () => peer.requests.filter(packet => packet[3] === 0x4c).length;
  await assert.rejects(controller.setFirMode(11, 'fir', 'iir'), /4096 FIR taps/i);
  assert.equal(writes(), 0);
  peer.image.writeUInt16LE(1, 420); // bypass InC
  assert.equal((await controller.setFirMode(11, 'fir', 'iir')).status, 'verified');
  peer.image.writeUInt16LE(0, 420);
  assert.equal((await controller.setFirMode(11, 'iir', 'fir')).status, 'verified');
  assert.equal(writes(), 2);
});
