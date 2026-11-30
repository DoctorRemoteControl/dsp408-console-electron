import { deepStrictEqual, equal, throws } from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeActivePresetName,
  decodeChannelLabel,
  decodeChannelSettings,
  decodeChannelTiming,
  decodeCrossoverPair,
  delayWrite,
  encodeCrossoverTarget,
  decodeMeters,
  encodeFrame,
  FrameDecoder,
  gainWrite,
  identifyFirmware,
  isAck,
  isReply,
  muteWrite,
  parameterBlock,
  readBlockReply,
  readBlockRequest,
  requestCommand,
  requiredBlocks,
} from '../src/protocol.js';

const fir = 'FIR408 V0113P';
const v0104 = 'DSP408 V0104';
const hex = (value: string): Buffer => Buffer.from(value.replace(/\s/g, ''), 'hex');

// Ethernet captures from the OpenWrt fixtures and the V0104 repository audit.
const firIdentityFrame = hex('10 02 01 00 0E 13 46 49 52 34 30 38 20 56 30 31 31 33 50 10 03 59');
const v0104IdentityFrame = hex('10 02 01 00 0E 13 44 53 50 34 30 38 20 56 30 31 30 34 20 10 03 35');
const ackFrame = hex('10 02 01 00 01 01 10 03 00');
const firLastBlockFrame = hex('10 02 01 00 08 24 1F 74 38 46 69 6C 65 10 03 59');
const v0104InABlockFrame = hex(
  '10 02 01 00 34 24 02 78 00 47 00 23 00 78 00 65 00 23 00 78 00 8C 00 23 00 78 00 AA 00 23 00 78 00'
  + ' C8 00 23 00 78 00 F0 00 23 00 78 00 0E 01 23 00 13 00 2C 01 10 10 D2 00 10 03 96',
);
const v0104LastBlockFrame = hex(
  '10 02 01 00 32 24 1C B4 00 00 00 00 00 80 00 0F 00 FF 00 FF 00 FF 00 00 00 00 00 FF 01 00 00 00 00'
  + ' FF 01 FF 01 00 00 00 00 FF 01 00 00 00 00 00 00 00 00 00 00 00 00 10 03 CE',
);

test('builds the recorded handshake, block and FIR window wire requests', () => {
  deepStrictEqual(encodeFrame(requestCommand(0x10)), hex('10 02 00 01 01 10 10 03 11'));
  deepStrictEqual(encodeFrame(readBlockRequest(0x1c)), hex('10 02 00 01 02 27 1C 10 03 39'));
  deepStrictEqual(encodeFrame(requestCommand(0x56, [0, 0x9d, 0x04])), hex('10 02 00 01 04 56 00 9D 04 10 03 CB'));
  throws(() => readBlockRequest(0x20), RangeError);
  throws(() => requestCommand(0x40, [256]), RangeError);
});

test('reassembles TCP frames across every split without interpreting embedded delimiters', () => {
  const frame = hex('10 02 01 00 08 2C 00 27 0F 00 10 03 00 10 03 1F');
  const expected = [hex('01 00 08 2C 00 27 0F 00 10 03 00'), hex('01 00 01 01')];
  const stream = Buffer.concat([frame, ackFrame]);
  for (let split = 0; split <= stream.length; split++) {
    const decoder = new FrameDecoder();
    const decoded = [...decoder.push(stream.subarray(0, split)), ...decoder.push(stream.subarray(split))];
    deepStrictEqual(decoded, expected, `split ${split}`);
  }
});

test('drops invalid checksums and trailers while retaining a split start marker', () => {
  const decoder = new FrameDecoder();
  const badChecksum = hex('10 02 01 00 01 01 10 03 FF');
  const badTrailer = hex('10 02 01 00 01 01 10 04 07');
  deepStrictEqual(decoder.push(Buffer.concat([badChecksum, badTrailer, hex('BE 02 10')])), []);
  deepStrictEqual(decoder.push(ackFrame.subarray(1)), [hex('01 00 01 01')]);
});

test('recognizes the two recorded identities only in a well-formed identity reply', () => {
  const [firReply, v0104Reply] = new FrameDecoder().push(Buffer.concat([firIdentityFrame, v0104IdentityFrame]));
  equal(identifyFirmware([hex('01 00 02 10 33'), firReply]), fir);
  equal(identifyFirmware([v0104Reply]), v0104);
  throws(() => identifyFirmware([hex('01 00 0E 13 46 49 52 34 30 38 20 56 39 39 39 39 50')]), /firmware/i);
  throws(() => identifyFirmware([hex('01 00 0D 13 46 49 52 34 30 38 20 56 30 31 31 33 50')]), /firmware/i);
  throws(() => identifyFirmware([firReply, v0104Reply]), /firmware/i);
});

test('identifies the four exact compact classic meter releases', () => {
  const identity = (name: string) => Buffer.concat([Buffer.from([1, 0, name.length + 1, 0x13]), Buffer.from(name)]);
  for (const name of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P']) {
    equal(identifyFirmware([identity(name)]), name);
  }
  for (const name of ['DSP204 V0104PX', 'DSP206 V0105', 'DSP204 V0104p', 'DSP206PRO V0104']) {
    throws(() => identifyFirmware([identity(name)]), /firmware/i);
  }
});

test('enforces compact classic block geometry and keeps settings unsupported', () => {
  for (const [firmware, last, size] of [
    ['DSP204 V0104', 14, 24], ['DSP204 V0104P', 14, 24], ['DSP206 V0104', 18, 28], ['DSP206 V0104P', 18, 28],
  ] as const) {
    const block = Buffer.concat([Buffer.from([1, 0, size + 2, 0x24, last]), Buffer.alloc(size)]);
    equal(readBlockReply(block, firmware, last).length, size);
    throws(() => readBlockReply(block, firmware, last - 1), /block/i);
    throws(() => readBlockReply(block, firmware, last + 1), RangeError);
    throws(() => requiredBlocks(firmware), /settings firmware/i);
  }
});

test('matches a reply only when its direction, declared size and command agree', () => {
  equal(isReply(hex('01 00 02 10 33'), 0x10), true);
  equal(isReply(hex('00 01 02 10 33'), 0x10), false);
  equal(isReply(hex('01 00 01 10 33'), 0x10), false);
  equal(isReply(hex('01 00 02 10 33'), 0x13), false);
});

test('requires the exact block header, selector and firmware-dependent size', () => {
  const [firLast, v0104Last] = new FrameDecoder().push(Buffer.concat([firLastBlockFrame, v0104LastBlockFrame]));
  deepStrictEqual(readBlockReply(firLast, fir, 0x1f), hex('74 38 46 69 6C 65'));
  equal(readBlockReply(v0104Last, v0104, 0x1c).length, 48);
  throws(() => readBlockReply(v0104Last, fir, 0x1c), /block/i);
  throws(() => readBlockReply(firLast, v0104, 0x1f), /block/i);
  throws(() => readBlockReply(v0104Last, v0104, 0x1b), /block/i);
  throws(() => readBlockReply(firLast.subarray(0, 8), fir, 0x1f), /block/i);
  const wrongHeader = Buffer.from(firLast);
  wrongHeader[1] = 1;
  throws(() => readBlockReply(wrongHeader, fir, 0x1f), /block/i);
  const wrongSelector = Buffer.from(firLast);
  wrongSelector[4] = 0x1e;
  throws(() => readBlockReply(wrongSelector, fir, 0x1f), /block/i);
});

test('requests only the blocks that contain gain and mute settings for each profile', () => {
  deepStrictEqual(requiredBlocks(fir), [2, 5, 8, 11, 13, 15, 17, 19, 22, 24, 26, 28]);
  deepStrictEqual(requiredBlocks(v0104), [2, 5, 8, 11, 13, 15, 17, 19, 21, 23, 25, 28]);
  equal(parameterBlock(fir, 8, 'gain'), 22);
  equal(parameterBlock(v0104, 8, 'gain'), 21);
  equal(parameterBlock(v0104, 8, 'mute'), 28);
  throws(() => parameterBlock(fir, -1, 'gain'), RangeError);
});

test('decodes V0104 gains and mute masks from archived configuration blocks', () => {
  const [inA, last] = new FrameDecoder().push(Buffer.concat([v0104InABlockFrame, v0104LastBlockFrame]));
  const blocks = new Map([
    [2, readBlockReply(inA, v0104, 2)],
    [28, readBlockReply(last, v0104, 28)],
  ]);
  deepStrictEqual(decodeChannelSettings(v0104, 0, blocks), { gainDb: -7, muted: true });
  deepStrictEqual(decodeChannelSettings(v0104, 11, blocks), { gainDb: -10, muted: true });
  deepStrictEqual(decodeChannelSettings(v0104, 1, blocks), { gainDb: null, muted: true });
});

test('uses the FIR408 mute offsets and keeps an out-of-range gain unknown', () => {
  // Out8 muted during the November 26 FIR408 channel readback.
  const out8Muted = hex('23007800FD0023000000000000000F000000E70300009A008C0000000000800000008000FF00FF00FF00FF00FF01FF01FF01');
  const blocks = new Map([[28, out8Muted]]);
  deepStrictEqual(decodeChannelSettings(fir, 11, blocks), { gainDb: -14, muted: true });
  deepStrictEqual(decodeChannelSettings(fir, 10, blocks), { gainDb: null, muted: false });
  out8Muted.writeUInt16LE(401, 24);
  deepStrictEqual(decodeChannelSettings(fir, 11, blocks), { gainDb: null, muted: true });
});

test('quantizes gain to the firmware wire steps and rejects invalid write values', () => {
  const out8 = gainWrite(fir, 11, -14.12);
  equal(out8.normalized, -14.1);
  deepStrictEqual(encodeFrame(out8.payload), hex('10 02 00 01 04 34 0B 8B 00 10 03 B0'));
  const inA = gainWrite(v0104, 0, -20.26);
  equal(inA.normalized, -20.5);
  deepStrictEqual(inA.payload, hex('00 01 04 34 00 4F 00'));
  deepStrictEqual(gainWrite(v0104, 4, 12), { payload: hex('00 01 04 34 04 90 01'), normalized: 12 });
  for (const value of [-60.01, 12.01, Infinity, NaN]) {
    throws(() => gainWrite(fir, 11, value), RangeError);
  }
  throws(() => gainWrite(fir, 12, 0), RangeError);
});

test('writes the documented channel mute and recognizes only the exact generic ACK', () => {
  deepStrictEqual(encodeFrame(muteWrite(fir, 11, false)), hex('10 02 00 01 03 35 0B 00 10 03 3D'));
  deepStrictEqual(muteWrite(v0104, 3, true), hex('00 01 03 35 03 01'));
  equal(isAck(hex('01 00 01 01')), true);
  equal(isAck(hex('01 00 02 01 00')), false);
  equal(isAck(hex('00 01 01 01')), false);
  equal(isAck(hex('01 00 01 01 00')), false);
});

test('decodes the twelve FIR408 meters and output limiter bits from the 46-byte reply', () => {
  const frame = hex(
    '10 02 01 00 2B 40 26 3C 91 00 00 00 00 00 00 00 00 00 A4 3B 76 00 00 00 00 00 00 00 00 00'
    + ' 00 00 00 00 00 00 00 00 00 22 3D DD 0B 81 11 22 33 44 10 03 05',
  );
  const [payload] = new FrameDecoder().push(frame);
  const meters = decodeMeters(fir, payload);
  equal(meters.length, 12);
  equal(meters[0].levelDb, 0.05);
  equal(meters[0].editorLevelDb?.toFixed(2), '-39.86');
  equal(meters[0].clip, false);
  equal(meters[0].limiter, null);
  equal(meters[4].levelDb, -6.09);
  equal(meters[4].editorLevelDb?.toFixed(2), '-45.99');
  equal(meters[4].clip, false);
  equal(meters[4].limiter, true);
  equal(meters[11].levelDb, 11.96);
  equal(meters[11].editorLevelDb?.toFixed(2), '-28.01');
  equal(meters[11].clip, false);
  equal(meters[11].limiter, true);
  hex('30 3F 00 00 FF 00 35 3F 00').copy(payload, 4);
  const withClip = decodeMeters(fir, payload);
  equal(withClip[0].clip, false);
  deepStrictEqual(withClip[1], { levelDb: -60, editorLevelDb: -140, clip: false, limiter: null });
  equal(withClip[2].clip, null);
  throws(() => decodeMeters(v0104, payload), /meter/i);
});

test('FIR408 raw LIMIT activity respects the synchronized panel controls', () => {
  const payload = Buffer.alloc(46);
  hex('01 00 2b 40').copy(payload);
  payload[41] = 0xff;
  const config = Buffer.alloc(1556);
  [[0, 80], [15, 220], [15, 80]].forEach(([ratio, threshold], i) => {
    config.writeUInt16LE(ratio, 658 + 108 * i);
    config.writeUInt16LE(threshold, 666 + 108 * i);
  });
  const blocks = new Map(Array.from({ length: 32 }, (_, i) => [i, config.subarray(i * 50, (i + 1) * 50)] as const));
  const outputs = decodeMeters(fir, payload, blocks).slice(4, 7);
  deepStrictEqual(outputs.map(meter => meter.limiter), [true, true, true]);
  deepStrictEqual(outputs.map(meter => meter.panelLimit), [false, false, true]);
  equal(decodeMeters(fir, payload)[4].panelLimit, undefined);
});

test('FIR408 CLIP follows the per-channel measured or emulated bounds of its firmware', () => {
  for (const firmware of ['FIR408 V0113P', 'FIR408 V0115P'] as const) {
    const measured = firmware === 'FIR408 V0113P';
    const payload = Buffer.alloc(46);
    hex('01 00 2B 40').copy(payload);
    const bounds = measured ? [
      [0x3f34f1, 0x3f35a0], [0x3f34f1, 0x3f3643], [0x3f3431, 0x3f35a0], [0x3f3431, 0x3f35a0],
      ...Array(6).fill([0x3fafe8, 0x3fbb94]), [0x3fb04e, 0x3fbc67], [0x3fb054, 0x3fbc92],
    ] : [...Array(4).fill([0x3f353a, 0x3f353c]), ...Array(8).fill([0x3fb4cd, 0x3fb4cf])];
    for (const [channel, [off, on]] of bounds.entries()) {
      const offset = 4 + channel * 3;
      for (const [packed, expected] of [[off, false], [off + 1, null], [on - 1, null], [on, true]] as const) {
        payload.writeUInt16LE(packed >>> 8, offset);
        payload[offset + 2] = packed & 0xff;
        equal(decodeMeters(firmware, payload)[channel].clip, expected);
      }
      for (const invalid of ['00 80 00', '80 BF 00', '80 7F 00', 'C0 7F 00']) {
        hex(invalid).copy(payload, offset);
        const sample = decodeMeters(firmware, payload)[channel];
        equal(sample.levelDb, null);
        equal(sample.editorLevelDb, null);
        equal(sample.clip, null);
      }
      hex('ED FF 21').copy(payload, offset);
      const silent = decodeMeters(firmware, payload)[channel];
      equal(silent.levelDb, measured ? -60 : -140);
      equal(silent.editorLevelDb, -140);
      equal(silent.clip, false);
    }
  }
});

test('uses the V0104 Float32 meter levels and leaves invalid samples unknown', () => {
  const payload = Buffer.alloc(42);
  hex('01 00 27 40 D0 3C C1 00 00 00 D0 BC C1 80 7F 00 80 3F 00').copy(payload);
  payload[41] = 0x80;
  const meters = decodeMeters(v0104, payload);
  equal(meters.length, 12);
  equal(meters[0].levelDb?.toFixed(2), '-31.88');
  equal(meters[1].clip, false);
  equal(meters[1].levelDb, -140);
  equal(meters[1].limiter, null);
  equal(meters[2].levelDb, null);
  equal(meters[3].levelDb, null);
  equal(meters[4].levelDb, 0);
  equal(meters[4].clip, false);
  equal(meters[4].limiter, false);
  equal(meters[11].levelDb, -140);
  equal(meters[11].limiter, true);
  payload[2] = 0x26;
  throws(() => decodeMeters(v0104, payload), /meter/i);
});

test('decodes compact classic wire slots and leaves only unresolved LIMIT gates unknown', () => {
  const payload = Buffer.alloc(42);
  hex('01 00 27 40 35 3F 3A 35 3F 3B 40 40 00 FF FF FF B4 3F CD B4 3F CE B4 3F CF 00 BF 00').copy(payload);
  payload[40] = 0x85;
  payload[41] = 0x8e;
  const blocks = new Map([[7, Buffer.alloc(50)], [9, Buffer.alloc(50)], [11, Buffer.alloc(50)]]);
  blocks.get(7)!.writeUInt16LE(0x100, 20);
  blocks.get(9)!.writeUInt16LE(220, 36);
  blocks.get(11)!.writeUInt16LE(219, 36);
  for (const model of ['DSP204', 'DSP206'] as const) {
    const outputs = model === 'DSP204' ? 4 : 6;
    for (const release of ['V0104', 'V0104P'] as const) {
      const firmware = `${model} ${release}` as const;
      const meters = decodeMeters(firmware, payload, blocks);
      equal(meters.length, 2 + outputs);
      deepStrictEqual(meters.map(meter => meter.clip), [false, null, false, null, true, null, false, false].slice(0, 2 + outputs));
      deepStrictEqual(meters.slice(2).map(meter => meter.compressor), [true, false, true, false, false, false].slice(0, outputs));
      deepStrictEqual(meters.slice(2).map(meter => meter.limiter), [false, true, true, true, false, false].slice(0, outputs));
      deepStrictEqual(meters.slice(2).map(meter => meter.panelLimit), [true, false, true, null, false, false].slice(0, outputs));
      equal(meters[1].levelDb?.toFixed(3), '-3.000');
      equal(meters[3].levelDb?.toFixed(3), '3.000');
    }
  }
});

test('classifies V0104 input and output CLIP around the shared packed words', () => {
  const payload = Buffer.alloc(42);
  hex('01 00 27 40 35 3F 3A 35 3F 3B 35 3F 3C 80 7F 00 B4 3F CD B4 3F CE B4 3F CF 80 BF 00').copy(payload);
  const meters = decodeMeters(v0104, payload);
  deepStrictEqual(meters.slice(0, 8).map(meter => meter.clip), [false, null, true, null, false, null, true, null]);
  equal(meters[1].levelDb?.toFixed(3), '-3.000');
  equal(meters[5].levelDb?.toFixed(3), '3.000');
});

test('V0104 panel LIMIT uses both raw masks and each verified configuration word', () => {
  const payload = Buffer.alloc(42);
  hex('01 00 27 40').copy(payload);
  payload[40] = 0x27;
  payload[41] = 0xee;
  const configuration = Buffer.alloc(1450);
  for (const [address, word] of [[654, 0x100], [758, 0], [774, 220], [862, 0],
    [878, 0], [982, 219], [1190, 220], [1294, 220]]) {
    configuration.writeUInt16LE(word, address);
  }
  const blocks = new Map(Array.from({ length: 29 }, (_, index) =>
    [index, configuration.subarray(index * 50, (index + 1) * 50)] as const));
  blocks.delete(27);
  const meters = decodeMeters(v0104, payload, blocks);
  deepStrictEqual(meters.slice(4).map(meter => meter.compressor), [true, true, true, false, false, true, false, false]);
  deepStrictEqual(meters.slice(4).map(meter => meter.limiter), [false, true, true, true, false, true, true, true]);
  deepStrictEqual(meters.slice(4).map(meter => meter.panelLimit), [true, false, true, true, false, false, false, null]);
  equal(meters[0].panelLimit, null);
  equal(meters[0].compressor, null);
});

test('rounds every decimal gain midpoint toward the higher wire step', () => {
  for (let hundredths = -5975; hundredths < -2000; hundredths += 50) {
    const raw = (hundredths + 6000 + 25) / 50;
    equal(gainWrite(fir, 11, hundredths / 100).payload.readUInt16LE(5), raw, String(hundredths / 100));
  }
  for (let hundredths = -1995; hundredths < 1200; hundredths += 10) {
    const raw = (hundredths + 2800 + 5) / 10;
    equal(gainWrite(v0104, 11, hundredths / 100).payload.readUInt16LE(5), raw, String(hundredths / 100));
  }
});

test('channel gain distinguishes a decimal midpoint from a representable input just below it', () => {
  equal(gainWrite(fir, 0, -15.95).normalized, -15.9);
  equal(gainWrite(fir, 0, -15.950000000000001).normalized, -16);
  equal(gainWrite(v0104, 4, 6.05).normalized, 6.1);
  equal(gainWrite(v0104, 4, 6.049999999999999).normalized, 6);
});

test('a channel label requires all eight bytes, even if only the padding is missing', () => {
  const first = Buffer.alloc(50);
  Buffer.from('VOC ').copy(first, 46);
  const second = Buffer.from([0, 0, 0x20, 0]);
  equal(decodeChannelLabel(v0104, 2, new Map([[5, first]])), null);
  equal(decodeChannelLabel(v0104, 2, new Map([[5, first], [6, second.subarray(0, 3)]])), null);
  equal(decodeChannelLabel(v0104, 2, new Map([[5, first], [6, second]])), 'VOC');
  first.fill(0x20);
  equal(decodeChannelLabel(v0104, 2, new Map([[5, first], [6, second]])), null);

  const firName = Buffer.alloc(50);
  Buffer.from('FIR input').subarray(0, 8).copy(firName, 42);
  equal(decodeChannelLabel(fir, 2, new Map([[5, firName], [6, Buffer.alloc(50)]])), 'FIR inpu');
  equal(decodeChannelLabel(fir, 2, new Map([[5, firName.subarray(0, 49)], [6, Buffer.alloc(50)]])), null);
});

test('an active preset name requires all fourteen bytes from block zero', () => {
  const block = Buffer.alloc(50);
  Buffer.from('Unsaved mix').copy(block, 2);
  equal(decodeActivePresetName(new Map()), null);
  equal(decodeActivePresetName(new Map([[0, block.subarray(0, 15)]])), null);
  equal(decodeActivePresetName(new Map([[0, block]])), 'Unsaved mix');
});

test('requires both bytes of each channel timing word with an independent block lookup', () => {
  const firPolarity = Buffer.alloc(50);
  firPolarity.writeUInt16LE(1, 48);
  const firDelay = Buffer.from([6, 0]);
  deepStrictEqual(decodeChannelTiming(fir, 0, new Map([[2, firPolarity], [3, firDelay]])),
    { delayMs: 0.0625, polarityInverted: true });
  deepStrictEqual(decodeChannelTiming(fir, 0, new Map([[2, firPolarity]])),
    { delayMs: null, polarityInverted: true });
  deepStrictEqual(decodeChannelTiming(fir, 0, new Map([[2, firPolarity.subarray(0, 49)], [3, firDelay]])),
    { delayMs: 0.0625, polarityInverted: null });
  deepStrictEqual(decodeChannelTiming(v0104, 0, new Map([[3, Buffer.from([0, 1, 6])]])),
    { delayMs: null, polarityInverted: true });
});

test('crossover frequency display preserves all 301 wire selections and midpoint ties select lower', () => {
  for (let raw = 0; raw <= 300; raw++) {
    const record = Buffer.alloc(8);
    record.writeUInt16LE(raw, 0);
    const pair = decodeCrossoverPair(record)!;
    equal(encodeCrossoverTarget(Number(pair.hp.frequencyHz.toFixed(2)), pair.hp.mode).frequency, raw);
  }
  const midpoint = 1000 * 1.023373891996775 ** 0.5;
  equal(encodeCrossoverTarget(midpoint, 'lr24').frequency, 170);
  equal(encodeCrossoverTarget(19.686266, 'bypass').frequency, 0);
  equal(encodeCrossoverTarget(20160, 'lr48').frequency, 300);
  throws(() => encodeCrossoverTarget(19.686265, 'bw6'), RangeError);
  throws(() => encodeCrossoverTarget(20160.001, 'bw6'), RangeError);
  throws(() => encodeCrossoverTarget(1000, 'other'), RangeError);
  const invalid = Buffer.alloc(8);
  invalid[5] = 21;
  equal(decodeCrossoverPair(invalid), null);
  invalid[5] = 0;
  invalid.writeUInt16LE(301, 2);
  equal(decodeCrossoverPair(invalid), null);
});

test('delay preserves each sample and truncates the immediately lower binary64 input', () => {
  const bits = Buffer.alloc(8);
  for (let raw = 0; raw <= 65280; raw++) {
    const safe = Math.ceil(raw * 1_000_000 / 96) / 1_000_000;
    equal(delayWrite(0, safe).raw, raw);
    const readback = raw / 96;
    equal(delayWrite(0, readback).raw, raw);
    if (raw) {
      bits.writeDoubleLE(readback);
      bits.writeBigUInt64LE(bits.readBigUInt64LE() - 1n);
      equal(delayWrite(0, bits.readDoubleLE()).raw, raw - 1);
    }
  }
  throws(() => delayWrite(0, -0.001), RangeError);
  throws(() => delayWrite(0, 680.001), RangeError);
});
