import assert from 'node:assert/strict';
import { encodeFrame } from '../src/protocol.js';
import { UsbTransport, type UsbHidHandle } from '../src/usb-transport.js';
import { simulatedResponses } from './simulated-dsp.js';

export function usbProcessingPeer(firmware: 'FIR408 V0113P' | 'DSP408 V0104') {
  const fir = firmware === 'FIR408 V0113P';
  const image = Buffer.alloc(fir ? 1556 : 1448);
  const links = fir ? [152, 290, 428, 566, 674, 782, 890, 998, 1106, 1214, 1322, 1430]
    : [154, 294, 434, 574, 678, 782, 886, 990, 1094, 1198, 1302, 1406];
  links.forEach((address, i) => image.writeUInt16LE(1 << (i < 4 ? i : i - 4), address));
  if (fir) {
    for (let output = 0; output < 8; output++) Buffer.from('aa00c8000a140c1d', 'hex').copy(image, 588 + output * 108);
  }
  const peq = fir ? 1360 : 1328, mask = fir ? 1458 : 1434;
  for (let i = 0; i < 9; i++) Buffer.from('7800aa001500', 'hex').copy(image, peq + i * 6);
  const compressor = fir ? 542 : 1382, limiter = fir ? 1414 : 1392, gate = fir ? 438 : 444;
  Buffer.from(fir ? '0f00090063000400b400aa00a609' : '0f00090063000400b400', 'hex').copy(image, compressor);
  Buffer.from(fir ? '0f00090063000400b400' : '090063000400b400', 'hex').copy(image, limiter);
  Buffer.from('090009000900b400', 'hex').copy(image, gate);
  const fixture = simulatedResponses(firmware);
  const reports: Buffer[] = [];
  const peer = {
    image, links, limiter, requests: fixture.requests, changeAfterWrite: () => {},
    open(): UsbTransport {
      const handle: UsbHidHandle = {
        async write(bytes) {
          const report = Buffer.from(bytes), packet = report.subarray(3, 6 + report[5]);
          assert.equal(report.length, 65);
          assert.equal(report[0], 0);
          assert.ok(report.subarray(9 + report[5]).every(byte => byte === 0));
          const [command, channel] = packet.subarray(3);
          let frame;
          if (fir && command === 0x34) {
            fixture.requests.push(packet);
            assert.equal(packet.length, 7);
            const address = links[channel] - 6;
            image.writeUInt16LE(packet.readUInt16LE(5), address);
            peer.changeAfterWrite();
            frame = encodeFrame(Buffer.from([1, 0, 1, 1]));
          } else {
            frame = fixture.respond(packet);
          }
          if (fir && (command === 0x31 || command === 0x32)) {
            assert.equal(packet.length, 9);
            assert.ok(channel >= 4 && channel < 12);
            const pair = 588 + (channel - 4) * 108, pass = Number(command === 0x31);
            image.writeUInt16LE(packet.readUInt16LE(5), pair + pass * 2);
            image[pair + 4 + pass] = packet[7];
            image[pair + 6 + pass] = packet[8];
            peer.changeAfterWrite();
          }
          if (fir && command === 0x4c) {
            assert.equal(packet.length, 6);
            assert.ok(channel >= 4 && channel < 12 && packet[5] <= 1);
            image[586 + (channel - 4) * 108] = packet[5];
            peer.changeAfterWrite();
          }
          if (command === 0x27) {
            const block = image.subarray(channel * 50, channel * 50 + 50);
            frame = encodeFrame(Buffer.concat([Buffer.from([1, 0, 2 + block.length, 0x24, channel]), block]));
          }
          if ([0x33, 0x3e, 0x30, 0x3f].includes(command)) {
            assert.equal(channel, command === 0x3e || command === 0x30 && fir ? 3 : 11);
            if (command === 0x33) {
              const band = packet[5], bit = 1 << band, previous = image.readUInt16LE(mask);
              packet.copy(image, peq + 6 * band, 6, 12);
              image.writeUInt16LE(packet[12] ? previous | bit : previous & ~bit, mask);
            } else {
              packet.copy(image, command === 0x3f ? limiter : command === 0x3e ? gate : compressor, 5);
            }
            peer.changeAfterWrite();
          }
          if (frame) {
            const response = Buffer.alloc(64);
            frame.copy(response);
            reports.push(response);
          }
          return 65;
        },
        async read() { return reports.shift(); },
        async close() {}
      };
      return new UsbTransport(handle);
    }
  };
  return peer;
}
