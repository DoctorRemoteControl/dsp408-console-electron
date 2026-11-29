import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopController } from '../src/controller.js';
import { usbProcessingPeer } from './usb-processing-fixture.js';

for (const firmware of ['FIR408 V0113P', 'DSP408 V0104'] as const) {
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
    assert.equal((await controller.setPeq(11, 8, { ...eq, gainDb: 2, bypassed: true }, eq.revision)).status, 'verified');
    assert.equal((await controller.setGate(3, { ...gate, attackMs: 101 }, gate.revision)).status, 'verified');
    assert.equal((await controller.setCompressor(fir ? 3 : 11, { ...compressor, thresholdDb: -6 }, compressor.revision)).status, 'verified');
    assert.equal((await controller.setLimiter(11, { ...limiter, kneeDb: 3 }, limiter.revision)).status, 'verified');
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
    const bank = index < 4 ? peer.links.slice(0, 4) : peer.links.slice(4);
    const linkReads = [...new Set(bank.map(link => Math.floor(link / 50)))].map(b => [0x27, b]);
    const raw = index < 4 ? 2 * (gain + 60) : gain * 10 + 280;
    assert.deepEqual(packets.map(p => [...p.subarray(3)]), [
      [0x27, block], ...linkReads, [0x34, index, raw & 255, raw >>> 8], [0x27, block], ...linkReads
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
