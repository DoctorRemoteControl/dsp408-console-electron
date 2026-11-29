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
