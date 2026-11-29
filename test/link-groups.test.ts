import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame, readChannelLinkGroups } from '../src/protocol.js';
import { simulatedDsp } from './simulated-dsp.js';

const classicLinkAddresses = [154, 294, 434, 574, 678, 782, 886, 990, 1094, 1198, 1302, 1406];
const firLinkAddresses = [152, 290, 428, 566, 674, 782, 890, 998, 1106, 1214, 1322, 1430];
const storedWords = [9, 2, 4, 0, 1, 130, 4, 8, 16, 32, 64, 0];

function storedBlocks(words: readonly number[], fir = false): Map<number, Buffer> {
  const linkAddresses = fir ? firLinkAddresses : classicLinkAddresses;
  const blocks = new Map<number, Buffer>();
  for (const [index, word] of words.entries()) {
    const address = linkAddresses[index];
    const block = Math.floor(address / 50);
    const bytes = Buffer.alloc(!fir && block === 0x1c ? 48 : 50);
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
    const result = readChannelLinkGroups('DSP408 V0104', storedBlocks([...words, ...storedWords.slice(4)]));
    assert.deepEqual(result.slice(0, 4), unknownInput, `input words ${words}`);
    assert.deepEqual(result[11], { owner: 5, members: [5, 11] });
  }

  const missingFinal = storedBlocks(storedWords);
  missingFinal.delete(0x1c);
  const result = readChannelLinkGroups('DSP408 V0104', missingFinal);
  assert.deepEqual(result[3], { owner: 0, members: [0, 3] });
  assert.deepEqual(result.slice(4), Array(8).fill(null));
});

for (const firmware of ['FIR408 V0113P', 'FIR408 V0115P'] as const) {
  test(`${firmware} displays both link banks over LAN`, async t => {
    const blocks = storedBlocks(storedWords, true);
    const peer = await simulatedDsp(firmware, 'normal', (request, response) => {
      const block = request[4];
      const data = request[3] === 0x27 ? blocks.get(block) : undefined;
      return data ? encodeFrame(Buffer.concat([Buffer.from([1, 0, data.length + 2, 0x24, block]), data])) : response;
    });
    const controller = new DesktopController();
    t.after(async () => { controller.disconnect(); await peer.close(); });
    const snapshot = await controller.connect(peer.target);
    const input = { owner: 0, members: [0, 3] };
    const output = { owner: 5, members: [5, 11] };
    assert.deepEqual(snapshot.channels.map(channel => channel.linkGroup), [
      input, { owner: 1, members: [1] }, { owner: 2, members: [2] }, input,
      { owner: 4, members: [4] }, output, { owner: 6, members: [6] }, { owner: 7, members: [7] },
      { owner: 8, members: [8] }, { owner: 9, members: [9] }, { owner: 10, members: [10] }, output,
    ]);
    if (firmware === 'FIR408 V0115P') {
      assert.ok(snapshot.channels.every(channel => !channel.gainWritable && !channel.muteWritable));
      await assert.rejects(controller.setGain(11, -6), /read-only/);
      await assert.rejects(controller.setCrossover(11, 'hp', 1000, 'lr24', '0000000000000000'), /read-only/);
      assert.ok(peer.requests.every(request => ![0x32, 0x34].includes(request[3])));
    } else {
      assert.deepEqual(peer.requests.filter(request => request[3] === 0x27).map(request => request[4]),
        Array.from({ length: 32 }, (_, index) => index));
    }
  });
}

for (const firmware of ['FIR408 V0113P', 'FIR408 V0115P'] as const) {
  test(`${firmware} rejects malformed and incomplete banks independently`, () => {
    const blocks = storedBlocks([...storedWords.slice(0, 11), 0x100], true);
    const malformed = readChannelLinkGroups(firmware, blocks);
    assert.deepEqual(malformed[3], { owner: 0, members: [0, 3] });
    assert.deepEqual(malformed.slice(4), Array(8).fill(null));

    const incomplete = storedBlocks(storedWords, true);
    incomplete.delete(3);
    const partial = readChannelLinkGroups(firmware, incomplete);
    assert.deepEqual(partial.slice(0, 4), Array(4).fill(null));
    assert.deepEqual(partial[11], { owner: 5, members: [5, 11] });
  });
}
