import { createServer, type AddressInfo, type Socket } from 'node:net';
import type { Firmware, TcpTarget } from '../src/types.js';

type Behavior = 'normal' | 'mismatch' | 'no-ack' | 'no-readback' | 'missing-startup-reply' | 'padded-identity' | 'missing-live-meter';

function reply(command: number, data: Uint8Array = Buffer.alloc(0)): Buffer {
  const payload = Buffer.concat([Buffer.from([1, 0, data.length + 1, command]), data]);
  let checksum = 0x10 ^ 0x02 ^ 0x10 ^ 0x03;
  for (const byte of payload) checksum ^= byte;
  return Buffer.concat([Buffer.from([0x10, 0x02]), payload, Buffer.from([0x10, 0x03, checksum])]);
}

export function simulatedResponses(firmware: Firmware, behavior: Behavior = 'normal') {
  const fir = firmware === 'FIR408 V0113P' || firmware === 'FIR408 V0115P';
  const mini = firmware === '4x4MINI V010' || firmware === '4x4MINIPRO V010';
  const exactIdentity = mini || firmware === 'DSP408 V0104P' || (fir && behavior !== 'padded-identity');
  const compact = ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P'].includes(firmware);
  const out8 = Buffer.alloc(fir ? 50 : 48);
  const gainOffset = fir ? 24 : 0;
  const muteOffset = fir ? 34 : 10;
  out8.writeUInt16LE(280, gainOffset);
  const requests: Buffer[] = [];
  let wrote = false;
  let meterRequests = 0;

  function respond(request: Buffer): Buffer | null {
    requests.push(request);
    const command = request[3];
    const arg = request[4];
    switch (command) {
      case 0x10: return reply(command, Buffer.from([fir ? 0x33 : 0x13]));
      case 0x13: return reply(command, Buffer.from(exactIdentity ? firmware : firmware + ' '));
      case 0x2c: return reply(command, Buffer.alloc(fir ? 7 : 6));
      case 0x22: return reply(command, mini ? Buffer.from([...Buffer.alloc(29), 255]) : Buffer.alloc(fir ? 19 : 20));
      case 0x14: return reply(command, Buffer.from([mini ? 30 : 0]));
      case 0x29:
        if (mini) return reply(command, Buffer.from([arg, ...Buffer.from((arg === 29 ? 'Main\0Hall' : 'Default Preset').padEnd(14))]));
        return behavior === 'missing-startup-reply' && arg === 0x09
          ? null
          : reply(command, Buffer.from([arg, ...Buffer.alloc(14)]));
      case 0x56: return reply(command, Buffer.from([arg, request[6], request[5], ...Buffer.alloc(52)]));
      case 0x27: {
        if (wrote && behavior === 'no-readback') return null;
        const block = arg === 0x1c ? out8 : Buffer.alloc(mini && arg === 9 ? 30 : arg === 0x1f ? 6 : 50);
        return reply(0x24, Buffer.concat([Buffer.from([arg]), block]));
      }
      case 0x12: case 0x20: case 0x21: case 0x26: return reply(1);
      case 0x40:
        if (behavior === 'missing-live-meter' && ++meterRequests === 2) return null;
        return reply(command, Buffer.alloc(fir ? 42 : 38));
      case 0x30: case 0x31: case 0x32: case 0x33: case 0x36: case 0x38: case 0x3a: case 0x3d: case 0x3e: case 0x3f:
      case 0x39: case 0x3b: case 0x41: case 0x4b: case 0x4c:
        return reply(1);
      case 0x34:
        if (compact) return reply(1);
        if (arg !== 11) throw new Error('The fixture has only Out8 gain.');
        wrote = true;
        if (behavior === 'normal' || behavior === 'no-readback') {
          out8.writeUInt16LE(request.readUInt16LE(5), gainOffset);
        }
        return behavior === 'no-ack' ? null : reply(1);
      case 0x35:
        if (compact) return reply(1);
        if (arg !== 11) throw new Error('The fixture has only Out8 mute.');
        out8[muteOffset] = request[5] ? 0x80 : 0;
        return reply(1);
      default: throw new Error(`Unexpected request 0x${command.toString(16)}`);
    }
  }
  return { requests, respond };
}

export async function simulatedDsp(
  firmware: Firmware,
  behavior: Behavior = 'normal',
  intercept?: (request: Buffer, response: Buffer | null, send: (frame: Buffer) => void) => Buffer | null,
) {
  const fixture = simulatedResponses(firmware, behavior);
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    socket.write(reply(0xbe));
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 9 && pending.length >= pending[4] + 8) {
        const length = pending[4] + 8;
        const request = pending.subarray(2, length - 3);
        pending = pending.subarray(length);
        try {
          const response = fixture.respond(request);
          const outgoing = intercept ? intercept(request, response, frame => {
            if (!socket.destroyed) socket.write(frame);
          }) : response;
          if (outgoing) socket.write(outgoing);
        } catch (error) {
          socket.destroy(error instanceof Error ? error : undefined);
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const target: TcpTarget = { host: '127.0.0.1', port: (server.address() as AddressInfo).port };

  return {
    target,
    requests: fixture.requests,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

// The first link row is written before the peer rejects its acknowledgement.
// A reconnect can then verify the partial group and finish the follower row.
export function interruptedCompactLinkDsp() {
  const links = [154, 294, 394, 494, 594, 694];
  const image = Buffer.alloc(724);
  links.forEach((offset, i) => image.writeUInt16LE(1 << (i < 2 ? i : i - 2), offset));
  let rejectFirst = true;
  return simulatedDsp('DSP204 V0104', 'normal', (packet, original) => {
    const [command, selector, mask] = packet.subarray(3);
    if (command === 0x27) {
      const block = image.subarray(selector * 50, selector * 50 + 50);
      return reply(0x24, Buffer.concat([Buffer.from([selector]), block]));
    }
    if (command === 0x3b) {
      image.writeUInt16LE(mask, links[selector]);
      if (rejectFirst) {
        rejectFirst = false;
        return reply(1, Buffer.from([0]));
      }
    }
    return original;
  });
}
