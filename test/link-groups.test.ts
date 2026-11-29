import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame, readCrossoverLinkGroups } from '../src/protocol.js';
import { simulatedDsp } from './simulated-dsp.js';

const linkAddresses = [154, 294, 434, 574, 678, 782, 886, 990, 1094, 1198, 1302, 1406];
const storedWords = [9, 2, 4, 0, 1, 130, 4, 8, 16, 32, 64, 0];

function storedBlocks(words: readonly number[]): Map<number, Buffer> {
  const blocks = new Map<number, Buffer>();
  for (const [index, word] of words.entries()) {
    const address = linkAddresses[index];
    const block = Math.floor(address / 50);
    const bytes = Buffer.alloc(block === 0x1c ? 48 : 50);
    bytes.writeUInt16LE(word, address % 50);
    blocks.set(block, bytes);
  }
  return blocks;
}

test('V0104 decodes complete link banks with non-adjacent peers and independent owners', async t => {
  const blocks = storedBlocks(storedWords);
  const peer = await simulatedDsp('DSP408 V0104', 'normal', (request, response) => {
    const block = request[4];
    const data = request[3] === 0x27 ? blocks.get(block) : undefined;
    return data ? encodeFrame(Buffer.concat([Buffer.from([1, 0, data.length + 2, 0x24, block]), data])) : response;
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const ready = await controller.connect(peer.target);

  const input = { owner: 0, members: [0, 3] };
  const output = { owner: 5, members: [5, 11] };
  assert.deepEqual(ready.channels.map(channel => channel.linkGroup), [
    input, { owner: 1, members: [1] }, { owner: 2, members: [2] }, input,
    { owner: 4, members: [4] }, output, { owner: 6, members: [6] }, { owner: 7, members: [7] },
    { owner: 8, members: [8] }, { owner: 9, members: [9] }, { owner: 10, members: [10] }, output,
  ]);
  assert.equal(ready.channels[0].crossover?.hp.writable, false);
  assert.equal(ready.channels[3].crossover?.lp.writable, false);
  assert.equal(ready.channels[1].crossover?.hp.writable, true);
  assert.deepEqual(peer.requests.filter(request => request[3] === 0x27).map(request => request[4]),
    Array.from({ length: 29 }, (_, index) => index));
});

test('V0104 leaves the entire affected link bank unknown if its partition is incomplete or invalid', () => {
  const cases = [
    [1, 2, 4, 0],  // Orphan zero
    [0, 0, 0, 0],
    [0x19, 2, 4, 0],  // Out-of-bank bit
    [8, 2, 4, 0],  // Missing owner bit
    [9, 2, 4, 8],  // Overlapping claims
    [1, 2, 4, 9],  // Claim from a later owner
  ];
  const unknownInput = [null, null, null, null];
  for (const words of cases) {
    const result = readCrossoverLinkGroups('DSP408 V0104', storedBlocks([...words, ...storedWords.slice(4)]));
    assert.deepEqual(result.slice(0, 4), unknownInput, `input words ${words}`);
    assert.deepEqual(result[11], { owner: 5, members: [5, 11] });
  }

  const missingFinal = storedBlocks(storedWords);
  missingFinal.delete(0x1c);
  const result = readCrossoverLinkGroups('DSP408 V0104', missingFinal);
  assert.deepEqual(result[3], { owner: 0, members: [0, 3] });
  assert.deepEqual(result.slice(4), Array(8).fill(null));
});
