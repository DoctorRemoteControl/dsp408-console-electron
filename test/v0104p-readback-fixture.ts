import assert from 'node:assert/strict';
import type { DesktopController } from '../src/controller.js';

// Synthetic values at the verified DSP408 V0104P record offsets. InD's gate
// and Out2's crossover straddle an addressed 50-byte block boundary.
export function v0104pConfiguration(): Buffer {
  const config = Buffer.alloc(1448);
  const words = (address: number, ...values: number[]) => {
    values.forEach((word, i) => config.writeUInt16LE(word, address + i * 2));
  };
  for (let i = 0; i < 4; i++) words(24 + i * 140, i + 1, 99 + i, 19 + i, 80 + i);
  for (let i = 0; i < 8; i++) {
    words(654 + i * 104, i + 1, 4 + i, 199 + i, 3, 180 - i);
    words(664 + i * 104, 5 + i, 299 + i, 4, 220 - i);
  }
  const crossovers = [142, 282, 422, 562, 594, 698, 802, 906, 1010, 1114, 1218, 1322];
  crossovers.forEach((address, i) => {
    words(address, 170 + i, 215 + i);
    config[address + 4] = i + 1;
    config[address + 5] = 20 - i;
  });
  const linkAddresses = [154, 294, 434, 574, 678, 782, 886, 990, 1094, 1198, 1302, 1406];
  const linkMasks = [9, 2, 4, 0, 129, 2, 4, 8, 16, 32, 64, 0];
  linkAddresses.forEach((address, i) => words(address, linkMasks[i]));
  return config;
}

export async function assertV0104pReadback(controller: DesktopController): Promise<void> {
  const { channels } = controller.getSnapshot();
  assert.deepEqual(channels[3].linkGroup, { owner: 0, members: [0, 3] });
  assert.deepEqual(channels[11].linkGroup, { owner: 4, members: [4, 11] });
  assert.deepEqual(channels.map(channel => channel.crossover?.hp.mode),
    ['bw6', 'bs6', 'bw12', 'bs12', 'lr12', 'bw18', 'bs18', 'bw24', 'bs24', 'lr24', 'bw30', 'bs30']);
  assert.ok(channels.every(channel => channel.crossover?.hp.writable === false && channel.crossover.lp.writable === false));
  const pair = channels[5].crossover!;
  assert.equal(pair.revision, 'af00dc00060f');
  assert.equal(channels[0].crossover?.hp.frequencyHz, 1000);
  assert.equal(pair.lp.mode, 'lr36');
  assert.equal(Math.round(pair.lp.frequencyHz), 3175);

  const gates = await controller.getGates();
  assert.deepEqual(gates.map(gate => [gate?.index, gate?.thresholdDb, gate?.writable]),
    [[0, -50, false], [1, -49.5, false], [2, -49, false], [3, -48.5, false]]);
  assert.deepEqual(gates[3], { index: 3, thresholdDb: -48.5, attackMs: 5, releaseMs: 103, holdMs: 23,
    writable: false, revision: '0400660016005300' });
  const compressors = await controller.getCompressors();
  assert.deepEqual(compressors.map(record => [record?.index, record?.ratio, record?.writable]),
    [[4, 1, false], [5, 2, false], [6, 3, false], [7, 4, false], [8, 5, false], [9, 6, false], [10, 7, false], [11, 8, false]]);
  assert.deepEqual(compressors[7], { index: 11, thresholdDb: -3.5, ratio: 8, attackMs: 12, releaseMs: 207, kneeDb: 3,
    frequencyHz: null, type: null, writable: false, revision: '08000b00ce000300ad00' });
  const limiters = await controller.getLimiters();
  assert.deepEqual(limiters.map(record => [record?.index, record?.thresholdDb, record?.writable]),
    [[4, 20, false], [5, 19.5, false], [6, 19, false], [7, 18.5, false], [8, 18, false], [9, 17.5, false],
      [10, 17, false], [11, 16.5, false]]);
  assert.deepEqual(limiters[7], { index: 11, thresholdDb: 16.5, ratio: null, attackMs: 13, releaseMs: 307, kneeDb: 4,
    writable: false, revision: '0c0032010400d500' });

  await assert.rejects(controller.setCrossover(5, 'hp', 1000, 'lr24', pair.revision), /read-only/i);
  await assert.rejects(controller.setGate(3, gates[3]!, gates[3]!.revision), /read-only/i);
  await assert.rejects(controller.setCompressor(11, compressors[7]!, compressors[7]!.revision), /read-only/i);
  await assert.rejects(controller.setLimiter(11, limiters[7]!, limiters[7]!.revision), /read-only/i);
}
