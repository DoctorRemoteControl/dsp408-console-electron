import type {
  ChannelLinkGroup, ChannelState, CompactClassicFirmware, CompressorState, CompressorValues, CrossoverPass, CrossoverState, Firmware, FirGeneratorState,
  FirGeneratorValues, FirMode, GateState, GateValues, LimiterState, LimiterValues, MiniFirmware, MiniInputFlags, MatrixRow, PeqBand, PeqFilterType,
  PeqValues, TestToneState,
} from './types.js';

const DLE = 0x10;
const ETX = 0x03;
const FRAME_START = Buffer.from([DLE, 0x02]);
const FRAME_OVERHEAD = 8;
export const BLOCK_SIZE = 50;
const MUTE_BLOCK = 0x1c;
const CHANNEL_COUNT = 12;
export const CHANNEL_LABEL_SIZE = 8;
const ACTIVE_PRESET_NAME_OFFSET = 2;
const PRESET_NAME_SIZE = 14;
const FIRST_OUTPUT = 4;
export const DSP408_V0104P = 'DSP408 V0104P';
export const FIR408_V0115P = 'FIR408 V0115P';
const MINI_CHANNEL_COUNT = 8;
const METER_CHANNELS = Array.from({ length: CHANNEL_COUNT }, (_, index) => index);
const MINI_METER_CHANNELS = METER_CHANNELS.slice(0, MINI_CHANNEL_COUNT);
const COMPACT_RATIO_START = 0x172;
const COMPACT_OUTPUT_STRIDE = 100;
const COMPACT_LIMITER_OFFSET = 16;
const MINI_RATIO_ADDRESSES = [170, 244, 318, 392] as const;
export const MINI_METER_BLOCKS = MINI_RATIO_ADDRESSES.map(address => Math.floor(address / BLOCK_SIZE));
const MAX_GAIN_RAW = 400;
const MATRIX_MAX_GAIN_RAW = 280;
const MATRIX_MAX_MASK = 0x0f;
const MATRIX_ROW_SIZE = 10;
const MATRIX_REVISION_SIZE = MATRIX_ROW_SIZE - 1;
const DYNAMICS_ATTACK_MAX = 999;
const DYNAMICS_RELEASE_MIN = 10;
const DYNAMICS_RELEASE_MAX = 3000;
const DYNAMICS_THRESHOLD_MIN = -90;
const DYNAMICS_RATIO_MAX = 15;
const DYNAMICS_KNEE_MAX = 12;
const DYNAMICS_THRESHOLD_MAX = 20;
const GATE_OFFSET = 24;
export const GATE_RECORD_SIZE = 8;
const GATE_HOLD_MIN = 10;
const GATE_HOLD_MAX = 999;
const GATE_THRESHOLD_MAX = 0;
const OUTPUT_COMPRESSOR_OFFSET = 654;
const CLASSIC_LIMITER_THRESHOLD_OFFSET = 6;
const CLASSIC_LIMITER_BYPASS_THRESHOLD = 220;
const CLASSIC_INPUT_CLIP_WORD = 0x3f353b00;
const CLASSIC_OUTPUT_CLIP_WORD = 0x3fb4ce00;
// Last observed OFF and first observed ON sample for each V0113P front-panel CLIP LED.
const FIR_V0113P_CLIP_BOUNDS = [
  [0x3f34f100, 0x3f35a000], [0x3f34f100, 0x3f364300], [0x3f343100, 0x3f35a000], [0x3f343100, 0x3f35a000],
  [0x3fafe800, 0x3fbb9400], [0x3fafe800, 0x3fbb9400], [0x3fafe800, 0x3fbb9400], [0x3fafe800, 0x3fbb9400],
  [0x3fafe800, 0x3fbb9400], [0x3fafe800, 0x3fbb9400], [0x3fb04e00, 0x3fbc6700], [0x3fb05400, 0x3fbc9200],
] as const;
const INPUT_COMPRESSOR_OFFSET = 128;
const OUTPUT_COMPRESSOR_RECORD_SIZE = 10;
const CLASSIC_LIMITER_RECORD_SIZE = 8;
export const COMPACT_OUTPUT_DYNAMICS_SIZE = OUTPUT_COMPRESSOR_RECORD_SIZE + CLASSIC_LIMITER_RECORD_SIZE;
const INPUT_COMPRESSOR_RECORD_SIZE = 14;
const COMPRESSOR_FREQUENCY_OFFSET = 10;
const COMPRESSOR_CONTEXT_OFFSET = 12;
const COMPRESSOR_TYPE_OFFSET = 13;
const COMPRESSOR_TYPE_MAX = 9;
const POLARITY_OFFSET = 2;
const DELAY_OFFSET = 4;
const DELAY_STEPS_PER_MS = 96;
const MAX_DELAY_RAW = 65_280;

const V0104_CROSSOVER_RECORD_SIZE = 6;
const FIR_CROSSOVER_RECORD_SIZE = 8;
const FIR_MODE_OFFSET = 586;
const FIR_MODES = ['iir', 'fir'] as const;
const FIR_GENERATOR_OFFSET = 596;
const FIR_FILENAME_OFFSET = 1460;
const FIR_FILENAME_SIZE = 8;
export const FIR_GENERATOR_RECORD_SIZE = 8;
const FIR_GENERATOR_TYPES = ['bypass', 'lowpass', 'highpass', 'bandpass'] as const;
const FIR_EXTERNAL_TYPE = 4;
const FIR_WINDOW_MAX = 10;
const FIR_TAPS_MIN = 256;
const FIR_TAPS_MAX = 1024;
const FIR_TAPS_STEP = 32;
const FIR_TAP_INDEX_MAX = (FIR_TAPS_MAX - FIR_TAPS_MIN) / FIR_TAPS_STEP;
export const FIR_EXPORT_TAPS = 512;
export const FIR_WINDOW_TAPS = 13;
const FIR_WINDOW_DATA_OFFSET = 7;
const FIR_WINDOW_REPLY_SIZE = FIR_WINDOW_DATA_OFFSET + 4 * FIR_WINDOW_TAPS;
export const MAX_FREQUENCY_RAW = 300;
export const CROSSOVER_MAX_Q = 36;
const FREQUENCY_STEP = 1.023373891996775;
export const CROSSOVER_MODES = [
  'bypass', 'bw6', 'bs6', 'bw12', 'bs12', 'lr12', 'bw18', 'bs18', 'bw24', 'bs24', 'lr24',
  'bw30', 'bs30', 'bw36', 'bs36', 'lr36', 'bw42', 'bs42', 'bw48', 'bs48', 'lr48',
];

const PEQ_RECORD_SIZE = 6;
const PEQ_GAIN_OFFSET = 120;
const PEQ_TYPES: readonly PeqFilterType[] = [
  'peak', 'low-shelf', 'high-shelf', 'lp6', 'lp12', 'hp6', 'hp12', 'allpass1', 'allpass2',
];
const MAX_PEQ_Q_RAW = 100;

interface Profile {
  gainAddresses: readonly number[];
  inputRecordStride: number;
  labelOutputStart: number;
  outputRecordStride: number;
  muteOffsets: readonly [number, number];
  muteWidth: number;
  blockCount: number;
  lastBlockSize: number;
  meterSize: number;
}

// Gain addresses are absolute offsets into the configuration data. Mute masks
// are in block 0x1C on both devices, with different offsets and widths.
const CLASSIC_PROFILE: Profile = {
  gainAddresses: [148, 288, 428, 568, 672, 776, 880, 984, 1088, 1192, 1296, 1400],
  inputRecordStride: 140,
  labelOutputStart: 576,
  outputRecordStride: 104,
  muteOffsets: [8, 10],
  muteWidth: 2,
  blockCount: 29,
  lastBlockSize: 48,
  meterSize: 42,
};

const TEST_TONE_SINE_FREQUENCIES_HZ: readonly number[] = Object.freeze([
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630,
  800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
]);

type MeterOnlyFirmware = typeof DSP408_V0104P | typeof FIR408_V0115P | CompactClassicFirmware | MiniFirmware;
type ProfileFirmware = Exclude<Firmware, MeterOnlyFirmware> | typeof FIR408_V0115P;
export type TestToneFirmware = 'DSP408 V0104' | typeof DSP408_V0104P | CompactClassicFirmware;
type CompactMeterProfile = Pick<Profile, 'blockCount' | 'lastBlockSize'> & { channels: readonly number[] };

const DSP204_METERS: CompactMeterProfile = { blockCount: 15, lastBlockSize: 24, channels: [0, 1, 4, 5, 6, 7] };
const DSP206_METERS: CompactMeterProfile = { blockCount: 19, lastBlockSize: 28, channels: [0, 1, 4, 5, 6, 7, 8, 9] };
const COMPACT_METERS: Record<CompactClassicFirmware, CompactMeterProfile> = {
  'DSP204 V0104': DSP204_METERS,
  'DSP204 V0104P': DSP204_METERS,
  'DSP206 V0104': DSP206_METERS,
  'DSP206 V0104P': DSP206_METERS,
};

const FIR_PROFILE: Profile = {
  gainAddresses: [146, 284, 422, 560, 668, 776, 884, 992, 1100, 1208, 1316, 1424],
  inputRecordStride: 138,
  labelOutputStart: 568,
  outputRecordStride: 108,
  muteOffsets: [32, 34],
  muteWidth: 1,
  blockCount: 32,
  lastBlockSize: 6,
  meterSize: 46,
};

const PROFILES: Record<ProfileFirmware, Profile> = {
  'DSP408 V0104': CLASSIC_PROFILE,
  'FIR408 V0113P': FIR_PROFILE,
  [FIR408_V0115P]: FIR_PROFILE,
};

export function isMiniFirmware(firmware: string | null): firmware is MiniFirmware {
  return firmware === '4x4MINI V010' || firmware === '4x4MINIPRO V010';
}

export function isCompactClassicFirmware(firmware: string | null): firmware is CompactClassicFirmware {
  return firmware !== null && Object.hasOwn(COMPACT_METERS, firmware);
}

export function isMeterOnlyFirmware(firmware: string | null): firmware is MeterOnlyFirmware {
  return firmware === DSP408_V0104P || firmware === FIR408_V0115P ||
    isCompactClassicFirmware(firmware) || isMiniFirmware(firmware);
}

export function meterChannelIndexes(firmware: Firmware): readonly number[] {
  if (isCompactClassicFirmware(firmware)) return COMPACT_METERS[firmware].channels;
  return isMiniFirmware(firmware) ? MINI_METER_CHANNELS : METER_CHANNELS;
}

function profileFor(firmware: Firmware): Profile {
  if (isMeterOnlyFirmware(firmware) && firmware !== FIR408_V0115P) {
    throw new Error('Unsupported DSP settings firmware');
  }
  return PROFILES[firmware];
}

function checksum(bytes: Uint8Array): number {
  let value = 0;
  for (const byte of bytes) value ^= byte;
  return value;
}

export function encodeFrame(payload: Uint8Array): Buffer {
  const frame = Buffer.allocUnsafe(payload.length + 5);
  const trailer = payload.length + 2;
  frame.set(FRAME_START);
  frame.set(payload, 2);
  frame[trailer] = DLE;
  frame[trailer + 1] = ETX;
  frame[trailer + 2] = checksum(frame.subarray(0, trailer + 2));
  return frame;
}

export class FrameDecoder {
  private pending: Buffer = Buffer.alloc(0);
  private ignoredPrefixLength = 0;

  constructor(private readonly corruption: 'discard' | 'reject' = 'discard') {}

  ignoreFrameAlreadyStarted(): void {
    // Keep parsing the buffered prefix so a later frame starts on a valid boundary.
    this.ignoredPrefixLength = this.pending.length;
  }

  push(chunk: Uint8Array): Buffer[] {
    const bytes = Buffer.concat([this.pending, chunk]);
    const frames: Buffer[] = [];
    let offset = 0;
    while (offset < bytes.length) {
      const start = bytes.indexOf(FRAME_START, offset);
      if (start === -1) {
        // A chunk can end between the two start bytes.
        offset = bytes[bytes.length - 1] === DLE ? bytes.length - 1 : bytes.length;
        break;
      }
      offset = start;
      if (bytes.length - start < 5) break;
      const end = start + bytes[start + 4] + FRAME_OVERHEAD;
      if (end > bytes.length) break;
      if (bytes[end - 3] !== DLE || bytes[end - 2] !== ETX) {
        if (this.corruption === 'reject') throw new Error('Invalid DSP frame trailer.');
        offset = start + 1;
        continue;
      }
      if (checksum(bytes.subarray(start, end - 1)) === bytes[end - 1]) {
        if (start >= this.ignoredPrefixLength) {
          frames.push(Buffer.from(bytes.subarray(start + 2, end - 3)));
        }
      } else if (this.corruption === 'reject') {
        throw new Error('Invalid DSP frame checksum.');
      }
      offset = end;
    }
    this.pending = Buffer.from(bytes.subarray(offset));
    this.ignoredPrefixLength = Math.max(0, this.ignoredPrefixLength - offset);
    return frames;
  }
}

function checkInteger(value: number, max: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${label} must be an integer from 0 to ${max}`);
  }
}

export function requestCommand(command: number, extra: readonly number[] = []): Buffer {
  checkInteger(command, 0xff, 'Command');
  checkInteger(extra.length, 0xfe, 'Request data size');
  for (const byte of extra) checkInteger(byte, 0xff, 'Request byte');
  return Buffer.from([0x00, 0x01, extra.length + 1, command, ...extra]);
}

export function isReply(payload: Uint8Array, command: number): boolean {
  return payload.length >= 4 && payload[0] === 0x01 && payload[1] === 0x00 &&
    payload[2] === payload.length - 3 && payload[3] === command;
}

export function firWindowRequest(window: number): Buffer {
  checkInteger(window, 0xffff, 'FIR window');
  return requestCommand(0x56, [0, window & 0xff, window >>> 8]);
}

export function isFirWindowReply(reply: Buffer, window: number): boolean {
  // The device echoes the little-endian request index with its bytes reversed.
  return reply.length === FIR_WINDOW_REPLY_SIZE && isReply(reply, 0x56) && reply[4] === 0 &&
    reply[5] === (window >>> 8) && reply[6] === (window & 0xff);
}

export function decodeFirWindow(
  reply: Buffer, firstSlot: number, tapCount: number, checkPadding: boolean,
): number[] | 'empty' | null {
  const start = FIR_WINDOW_DATA_OFFSET + 4 * firstSlot;
  const end = start + 4 * tapCount;
  const selected = reply.subarray(start, end);
  if (selected.every(byte => byte === 0xff)) return 'empty';
  if (checkPadding && !reply.subarray(end).every(byte => byte === 0xff)) return null;
  const coefficients = Array.from({ length: tapCount }, (_, tap) => selected.readFloatLE(tap * 4));
  return coefficients.every(Number.isFinite) ? coefficients : null;
}

export function identifyFirmware(replies: readonly Uint8Array[]): Firmware {
  let identified: Firmware | undefined;
  for (const reply of replies) {
    if (!isReply(reply, 0x13)) continue;
    const name = Buffer.from(reply.subarray(4)).toString('latin1').replace(/^ +|[\x00 ]+$/g, '');
    if (!isMeterOnlyFirmware(name) && name !== 'DSP408 V0104' && name !== 'FIR408 V0113P') {
      throw new Error('Unsupported DSP firmware');
    }
    if (identified && identified !== name) throw new Error('Conflicting DSP firmware identities');
    identified = name;
  }
  if (!identified) throw new Error('Missing DSP firmware identity');
  return identified;
}

export function readBlockRequest(block: number): Buffer {
  checkInteger(block, 0x1f, 'Block');
  return requestCommand(0x27, [block]);
}

function configurationGeometry(firmware: Firmware): Pick<Profile, 'blockCount' | 'lastBlockSize'> {
  if (isMiniFirmware(firmware)) return { blockCount: 10, lastBlockSize: 30 };
  if (isCompactClassicFirmware(firmware)) return COMPACT_METERS[firmware];
  return firmware === DSP408_V0104P ? CLASSIC_PROFILE : profileFor(firmware);
}

export function readBlockReply(payload: Uint8Array, firmware: Firmware, block: number): Buffer {
  const geometry = configurationGeometry(firmware);
  checkInteger(block, geometry.blockCount - 1, 'Block');
  const size = block === geometry.blockCount - 1 ? geometry.lastBlockSize : BLOCK_SIZE;
  if (!isReply(payload, 0x24) || payload[4] !== block || payload.length !== size + 5) {
    throw new Error(`Invalid DSP reply for block 0x${block.toString(16)}`);
  }
  return Buffer.from(payload.subarray(5));
}

function testToneGeometry(firmware: TestToneFirmware): Pick<Profile, 'blockCount' | 'lastBlockSize'> {
  return firmware === 'DSP408 V0104' || firmware === DSP408_V0104P ? CLASSIC_PROFILE : COMPACT_METERS[firmware];
}

export function testToneBlock(firmware: TestToneFirmware): number {
  return testToneGeometry(firmware).blockCount - 1;
}

export function testToneSineFrequency(selector: number): number | null {
  return Number.isInteger(selector) ? TEST_TONE_SINE_FREQUENCIES_HZ[selector] ?? null : null;
}

export function decodeTestTone(firmware: TestToneFirmware, data: Buffer): TestToneState {
  // The source and selector follow the PEQ masks in the short, addressed final block.
  const { lastBlockSize } = testToneGeometry(firmware);
  if (data.length !== lastBlockSize) throw new Error('Invalid DSP test-tone block size.');
  return decodeTestToneWords(data, lastBlockSize - 12);
}

export function decodeTestToneWords(data: Buffer, offset: number): TestToneState {
  const sourceRaw = data.readUInt16LE(offset);
  const sineSelectorRaw = data.readUInt16LE(offset + 2);
  return {
    sourceRaw, sineSelectorRaw, sineFrequencyHz: testToneSineFrequency(sineSelectorRaw),
    sineFrequenciesHz: TEST_TONE_SINE_FREQUENCIES_HZ,
  };
}

export function configurationBlockCount(firmware: Firmware): number {
  return configurationGeometry(firmware).blockCount;
}

export function requiredBlocks(firmware: Firmware): readonly number[] {
  const blocks = profileFor(firmware).gainAddresses.map(address => Math.floor(address / BLOCK_SIZE));
  return [...new Set([...blocks, MUTE_BLOCK])].sort((left, right) => left - right);
}

export function requiredUsbBlocks(firmware: Firmware): readonly number[] {
  const blocks = new Set(requiredBlocks(firmware));
  if (firmware === 'DSP408 V0104') {
    for (const block of classicMeterBlocks(firmware)) blocks.add(block);
  }
  for (let channel = 0; channel < CHANNEL_COUNT; channel++) {
    blocks.add(timingLocation(firmware, channel, 'delayMs').block);
    blocks.add(timingLocation(firmware, channel, 'polarityInverted').block);
    if (firmware === 'DSP408 V0104' || channel >= FIRST_OUTPUT) {
      for (const block of crossoverBlocks(firmware, channel)) blocks.add(block);
    }
  }
  return [...blocks].sort((left, right) => left - right);
}

function channelLabelAddress(firmware: Firmware, channel: number): number {
  const profile = profileFor(firmware);
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  return channel < FIRST_OUTPUT
    ? 16 + profile.inputRecordStride * channel
    : profile.labelOutputStart + profile.outputRecordStride * (channel - FIRST_OUTPUT);
}

export function channelNameBlocks(firmware: Firmware, channel: number): readonly number[] {
  const start = channelLabelAddress(firmware, channel);
  const end = start + CHANNEL_LABEL_SIZE - 1;
  return [...new Set([Math.floor(start / BLOCK_SIZE), Math.floor(end / BLOCK_SIZE)])];
}

export function readChannelNameRecord(
  firmware: Firmware, channel: number, blocks: ReadonlyMap<number, Uint8Array>,
): Buffer | null {
  return readConfigurationField(blocks, channelLabelAddress(firmware, channel), CHANNEL_LABEL_SIZE);
}

export function decodeChannelLabel(
  firmware: Firmware, channel: number, blocks: ReadonlyMap<number, Uint8Array>,
): string | null {
  return decodeName(readChannelNameRecord(firmware, channel, blocks));
}

export function channelNameWrite(channel: number, name: string): { payload: Buffer; target: Buffer } {
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  if (typeof name !== 'string' || name.length > CHANNEL_LABEL_SIZE || /[^\x20-\x7e]/.test(name)) {
    throw new Error('Channel name must contain at most 8 printable ASCII characters.');
  }
  const target = Buffer.alloc(CHANNEL_LABEL_SIZE);
  target.write(name, 'ascii');
  return { payload: requestCommand(0x3d, [channel, ...target]), target };
}

export function presetSlotCount(firmware: Firmware): number {
  if (isMiniFirmware(firmware)) return 30;
  return firmware === 'FIR408 V0113P' || firmware === FIR408_V0115P ? 19 : 20;
}

export function readActivePresetName(blocks: ReadonlyMap<number, Uint8Array>): Buffer | null {
  return readConfigurationField(blocks, ACTIVE_PRESET_NAME_OFFSET, PRESET_NAME_SIZE);
}

export function decodeActivePresetName(blocks: ReadonlyMap<number, Uint8Array>): string | null {
  return decodeName(readActivePresetName(blocks));
}

export function trimNamePadding(bytes: Buffer): Buffer {
  let end = bytes.length;
  while (end > 0 && (bytes[end - 1] === 0 || bytes[end - 1] === 0x20)) end--;
  return bytes.subarray(0, end);
}

export function decodeName(field: Buffer | null): string | null {
  return (field && trimNamePadding(field).toString('latin1').replace(/[^\x20-\x7e]/g, '?')) || null;
}

export function readPresetAvailability(reply: Buffer, firmware: Firmware): Buffer {
  if (!isReply(reply, 0x22) || reply.length !== 4 + presetSlotCount(firmware)) {
    throw new Error('Invalid DSP preset availability reply.');
  }
  return reply.subarray(4);
}

export function readPresetDirectoryName(reply: Buffer, index: number): Buffer {
  if (!isReply(reply, 0x29) || reply.length !== 5 + PRESET_NAME_SIZE || reply[4] !== index) {
    throw new Error('Invalid DSP preset name reply.');
  }
  return reply.subarray(5);
}

export function readActivePresetSlot(reply: Buffer, firmware: Firmware): number {
  if (!isReply(reply, 0x14) || reply.length !== 5 || reply[4] > presetSlotCount(firmware)) {
    throw new Error('Invalid DSP active preset slot reply.');
  }
  return reply[4];
}

export function presetRecallRequest(firmware: Firmware, slot: number): Buffer {
  checkInteger(slot, presetSlotCount(firmware), 'Preset slot');
  return requestCommand(0x20, [slot]);
}

export function presetStoreRequest(firmware: Firmware, slot: number): Buffer {
  const maxSlot = presetSlotCount(firmware);
  if (!Number.isInteger(slot) || slot < 1 || slot > maxSlot) {
    throw new RangeError(`User preset slot must be an integer from 1 to ${maxSlot}.`);
  }
  return requestCommand(0x21, [slot]);
}

export function encodePresetName(name: string): Buffer {
  if (typeof name !== 'string' || !/^[\x20-\x7e]{1,14}$/.test(name) || !name.trimEnd()) {
    throw new Error('Preset name must contain 1 to 14 printable ASCII characters and cannot be blank.');
  }
  return Buffer.from(name.trimEnd().padEnd(PRESET_NAME_SIZE, ' '), 'ascii');
}

export function isPresetNameAck(reply: Buffer, firmware: Firmware, expectedName: Buffer, usb = false): boolean {
  if (isAck(reply)) return !usb || firmware === 'FIR408 V0113P';
  return (usb || firmware === 'FIR408 V0113P') && isReply(reply, 0x01) &&
    reply.length === 5 + PRESET_NAME_SIZE && reply[4] <= presetSlotCount(firmware) &&
    reply.subarray(5).equals(expectedName);
}

function readConfigurationField(
  blocks: ReadonlyMap<number, Uint8Array>, address: number, length: number,
): Buffer | null {
  // A field can start at the end of one block and continue into the next.
  const field = Buffer.alloc(length);
  for (let index = 0; index < length; index++) {
    const position = address + index;
    const byte = blocks.get(Math.floor(position / BLOCK_SIZE))?.[position % BLOCK_SIZE];
    if (byte === undefined) return null;
    field[index] = byte;
  }
  return field;
}

export function gainAddress(firmware: Firmware, channel: number): number {
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  return profileFor(firmware).gainAddresses[channel];
}

export function parameterBlock(firmware: Firmware, channel: number, parameter: 'gain' | 'mute'): number {
  const address = gainAddress(firmware, channel);
  return parameter === 'mute' ? MUTE_BLOCK : Math.floor(address / BLOCK_SIZE);
}

export function gainDb(raw: number): number {
  return raw <= 80 ? raw / 2 - 60 : (raw - 280) / 10;
}

function encodeGain(value: number): number {
  const scale = value <= -20 ? 2 : 10;
  const offset = value <= -20 ? 120 : 280;
  const lower = Math.floor(value * scale);
  // Compare in dB so scaling cannot round a neighboring input onto the midpoint.
  return offset + lower + Number(value >= (lower + 0.5) / scale);
}

function uint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

export type TimingField = 'delayMs' | 'polarityInverted';

export function timingLocation(firmware: Firmware, channel: number, field: TimingField): { block: number; offset: number } {
  const profile = profileFor(firmware);
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  const address = profile.gainAddresses[channel] + (field === 'delayMs' ? DELAY_OFFSET : POLARITY_OFFSET);
  return { block: Math.floor(address / BLOCK_SIZE), offset: address % BLOCK_SIZE };
}

export function decodeChannelTiming(
  firmware: Firmware, channel: number, blocks: ReadonlyMap<number, Uint8Array>,
): Pick<ChannelState, TimingField> {
  const readWord = (field: TimingField) => {
    const { block, offset } = timingLocation(firmware, channel, field);
    const data = blocks.get(block);
    return data && data.length >= offset + 2 ? uint16(data, offset) : null;
  };
  const delay = readWord('delayMs');
  const polarity = readWord('polarityInverted');
  return {
    delayMs: delay !== null && delay <= MAX_DELAY_RAW ? delay / DELAY_STEPS_PER_MS : null,
    polarityInverted: polarity === null || (firmware === 'FIR408 V0113P' && polarity > 1) ? null : polarity !== 0,
  };
}

export function delayWrite(channel: number, value: number): { payload: Buffer; raw: number } {
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  if (!Number.isFinite(value) || value < 0 || value > MAX_DELAY_RAW / DELAY_STEPS_PER_MS) {
    throw new RangeError('Delay must be between 0 and 680 ms.');
  }
  let raw = Math.trunc(value * DELAY_STEPS_PER_MS);
  // Binary64 multiplication can round up before truncation. Keep exact device readbacks.
  if (value < raw / DELAY_STEPS_PER_MS) raw--;
  return { payload: requestCommand(0x38, [channel, raw & 0xff, raw >>> 8]), raw };
}

export function polarityWrite(channel: number, value: boolean): { payload: Buffer; raw: number } {
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  if (typeof value !== 'boolean') throw new TypeError('Polarity must be a boolean.');
  const raw = value ? 1 : 0;
  return { payload: requestCommand(0x36, [channel, raw]), raw };
}

export function supportsCompactCrossover(firmware: Firmware | null): firmware is CompactClassicFirmware {
  return isCompactClassicFirmware(firmware);
}

export function supportsCompactScalars(firmware: Firmware | null): firmware is CompactClassicFirmware {
  return isCompactClassicFirmware(firmware);
}

function compactGainAddress(channel: number): number {
  return channel < FIRST_OUTPUT ? 148 + 140 * channel : 388 + 100 * (channel - FIRST_OUTPUT);
}

function compactMuteAddress(firmware: CompactClassicFirmware): number {
  return COMPACT_METERS[firmware].channels.length === 6 ? 696 : 896;
}

export function compactScalarBlocks(firmware: CompactClassicFirmware): readonly number[] {
  const addresses = [compactMuteAddress(firmware)];
  for (const channel of meterChannelIndexes(firmware)) {
    const gain = compactGainAddress(channel);
    addresses.push(gain, gain + DELAY_OFFSET + 1);
  }
  return [...new Set(addresses.map(address => Math.floor(address / BLOCK_SIZE)))].sort((a, b) => a - b);
}

export function decodeCompactScalars(
  firmware: CompactClassicFirmware, channel: number, blocks: ReadonlyMap<number, Uint8Array>,
): Pick<ChannelState, 'gainDb' | 'muted' | 'delayMs'> {
  const gainStart = compactGainAddress(channel);
  const group = channel < FIRST_OUTPUT ? channel : channel - FIRST_OUTPUT;
  const muteStart = compactMuteAddress(firmware) + (channel < FIRST_OUTPUT ? 0 : 2);
  const gain = readConfigurationField(blocks, gainStart, 2)?.readUInt16LE() ?? null;
  const delay = readConfigurationField(blocks, gainStart + DELAY_OFFSET, 2)?.readUInt16LE() ?? null;
  const mute = readConfigurationField(blocks, muteStart, 2)?.readUInt16LE() ?? null;
  return {
    gainDb: gain !== null && gain <= MAX_GAIN_RAW ? gainDb(gain) : null,
    muted: mute === null ? null : Boolean(mute & (1 << group)),
    delayMs: delay !== null && delay <= MAX_DELAY_RAW ? delay / DELAY_STEPS_PER_MS : null,
  };
}

export type CompactScalar = 'gain' | 'mute' | 'delay';

export function compactScalarOperation(
  firmware: CompactClassicFirmware, channel: number, parameter: CompactScalar, value: number | boolean,
) {
  if (!meterChannelIndexes(firmware).includes(channel)) throw new RangeError('Invalid scalar channel.');
  const input = channel < FIRST_OUTPUT;
  const selector = input ? channel : channel - 2;
  const mute = parameter === 'mute';
  const address = mute ? compactMuteAddress(firmware) : compactGainAddress(channel);
  const size = mute ? 4 : 6;
  const offset = mute ? (input ? 0 : 2) : parameter === 'delay' ? DELAY_OFFSET : 0;
  const linkAddresses = compactCrossoverLinkAddresses(firmware, channel);
  const blocks = [...new Set([address, address + size - 1, ...linkAddresses]
    .map(position => Math.floor(position / BLOCK_SIZE)))];
  const payload = parameter === 'gain' ? gainCommand(selector, value as number).payload
    : mute ? muteCommand(selector, value as boolean) : delayWrite(selector, value as number).payload;
  return {
    blocks, payload,
    record: (data: ReadonlyMap<number, Uint8Array>) => readConfigurationField(data, address, size),
    links: (data: ReadonlyMap<number, Uint8Array>) => readLinkWords(linkAddresses, data),
    expected: (before: Buffer) => {
      const expected = Buffer.from(before);
      if (mute) {
        const bit = 1 << (input ? channel : channel - FIRST_OUTPUT);
        const mask = before.readUInt16LE(offset);
        expected.writeUInt16LE(value ? mask | bit : mask & ~bit, offset);
      } else {
        expected.writeUInt16LE(payload.readUInt16LE(5), offset);
      }
      return expected;
    },
  };
}

export function compactCrossoverBlocks(firmware: Firmware): readonly number[] {
  if (!supportsCompactCrossover(firmware)) return [];
  return [...new Set(meterChannelIndexes(firmware).flatMap(index => crossoverBlocks(firmware, index)))];
}

export function compactCrossoverLinkAddresses(firmware: Firmware, channel: number): readonly number[] {
  if (!supportsCompactCrossover(firmware)) return [];
  if (channel < FIRST_OUTPUT) return [154, 294];
  return COMPACT_METERS[firmware].channels
    .filter(index => index >= FIRST_OUTPUT).map(index => 394 + 100 * (index - FIRST_OUTPUT));
}

export function crossoverLinkAddresses(firmware: Firmware, channel: number): readonly number[] {
  return firmware === 'DSP408 V0104' || (firmware === 'FIR408 V0113P' && channel >= FIRST_OUTPUT)
    ? channelLinkAddresses(firmware, channel) : compactCrossoverLinkAddresses(firmware, channel);
}

export function channelLinkAddresses(firmware: Firmware, channel: number): readonly number[] {
  if (isMiniFirmware(firmware)) {
    const input = channel < FIRST_OUTPUT;
    return Array.from({ length: 4 }, (_, i) => input ? 38 + 24 * i : 184 + 74 * i);
  }
  if (isCompactClassicFirmware(firmware)) return compactCrossoverLinkAddresses(firmware, channel);
  const gains = (firmware === DSP408_V0104P ? CLASSIC_PROFILE : profileFor(firmware)).gainAddresses;
  const bank = channel < FIRST_OUTPUT ? gains.slice(0, FIRST_OUTPUT) : gains.slice(FIRST_OUTPUT);
  // The 16-bit link word follows the gain, polarity and delay words.
  return bank.map(address => address + 6);
}

export function channelLinkBlocks(firmware: Firmware): readonly number[] {
  return [...new Set([0, FIRST_OUTPUT].flatMap(first => channelLinkAddresses(firmware, first))
    .map(address => Math.floor(address / BLOCK_SIZE)))];
}

export function readLinkWords(
  addresses: readonly number[], blocks: ReadonlyMap<number, Uint8Array>,
): readonly (number | null)[] {
  return addresses.map(address => readConfigurationField(blocks, address, 2)?.readUInt16LE() ?? null);
}

export function isUnlinkedChannel(links: readonly (number | null)[], channel: number): boolean {
  const target = channel < FIRST_OUTPUT ? channel : channel - FIRST_OUTPUT;
  return links[target] === (1 << target) && validLinkBank(links);
}

export function validLinkBank(links: readonly (number | null)[]): boolean {
  // Owner words form a disjoint partition. Followers have zero and an earlier owner.
  let covered = 0;
  for (const [index, mask] of links.entries()) {
    const bit = 1 << index;
    if (mask === null || mask >>> links.length) return false;
    if (mask) {
      if (!(mask & bit) || (mask & (bit - 1)) || (mask & covered)) return false;
      covered |= mask;
    } else if (!(covered & bit)) return false;
  }
  return true;
}

export function readChannelLinkGroups(
  firmware: Firmware, blocks: ReadonlyMap<number, Uint8Array>,
): (ChannelLinkGroup | null)[] {
  const groups: (ChannelLinkGroup | null)[] = Array(CHANNEL_COUNT).fill(null);
  for (const first of [0, FIRST_OUTPUT]) {
    const links = readLinkWords(channelLinkAddresses(firmware, first), blocks);
    if (!validLinkBank(links)) continue;
    for (const [owner, mask] of links.entries()) {
      if (!mask) continue;
      const members = links.flatMap((_, member) => mask & (1 << member) ? [first + member] : []);
      const group = { owner: first + owner, members };
      for (const member of members) groups[member] = group;
    }
  }
  return groups;
}

function crossoverAddress(firmware: Firmware, channel: number): number {
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  if (supportsCompactCrossover(firmware)) {
    if (!meterChannelIndexes(firmware).includes(channel)) throw new RangeError('Invalid crossover channel.');
    return channel < FIRST_OUTPUT ? 142 + 140 * channel : 310 + 100 * (channel - FIRST_OUTPUT);
  }
  if (firmware === 'DSP408 V0104' || firmware === DSP408_V0104P) {
    return channel < FIRST_OUTPUT ? 142 + 140 * channel : 594 + 104 * (channel - FIRST_OUTPUT);
  }
  if (channel < FIRST_OUTPUT) throw new RangeError('Crossover editing requires an output channel.');
  return 588 + 108 * (channel - FIRST_OUTPUT);
}

export function crossoverRecordSize(firmware: Firmware): number {
  return firmware === 'FIR408 V0113P' ? FIR_CROSSOVER_RECORD_SIZE : V0104_CROSSOVER_RECORD_SIZE;
}

export function firModeLocation(firmware: Firmware, index: number): { block: number; offset: number } | null {
  if (firmware !== 'FIR408 V0113P' || !Number.isInteger(index) || index < FIRST_OUTPUT || index >= CHANNEL_COUNT) {
    return null;
  }
  const address = FIR_MODE_OFFSET + profileFor(firmware).outputRecordStride * (index - FIRST_OUTPUT);
  return { block: Math.floor(address / BLOCK_SIZE), offset: address % BLOCK_SIZE };
}

export function decodeFirMode(raw: number | undefined): FirMode | null {
  return raw === undefined ? null : FIR_MODES[raw] ?? null;
}

export function encodeFirMode(mode: FirMode): number {
  const raw = FIR_MODES.indexOf(mode);
  if (raw === -1) throw new RangeError('Invalid FIR/IIR mode.');
  return raw;
}

export function crossoverBlocks(firmware: Firmware, channel: number): readonly number[] {
  const start = crossoverAddress(firmware, channel);
  const end = start + crossoverRecordSize(firmware) - 1;
  return [...new Set([Math.floor(start / BLOCK_SIZE), Math.floor(end / BLOCK_SIZE)])];
}

export function readCrossoverRecord(
  firmware: Firmware, channel: number, blocks: ReadonlyMap<number, Uint8Array>,
): Buffer | null {
  if (isMiniFirmware(firmware) ||
      (firmware === 'FIR408 V0113P' && channel < FIRST_OUTPUT)) return null;
  return readConfigurationField(blocks, crossoverAddress(firmware, channel), crossoverRecordSize(firmware));
}

export function decodeCrossoverPair(record: Buffer | null): CrossoverState | null {
  if (!record || (record.length !== V0104_CROSSOVER_RECORD_SIZE && record.length !== FIR_CROSSOVER_RECORD_SIZE)) return null;
  const readPass = (pass: number) => {
    const frequency = record.readUInt16LE(2 * pass);
    const mode = CROSSOVER_MODES[record[4 + pass]];
    if (frequency > MAX_FREQUENCY_RAW || mode === undefined) return null;
    return {
      frequencyHz: decodeFrequency(frequency), mode,
      writable: record[6 + pass] === undefined || record[6 + pass] <= CROSSOVER_MAX_Q,
    };
  };
  const hp = readPass(0);
  const lp = readPass(1);
  return hp && lp ? { hp, lp, revision: record.toString('hex') } : null;
}

function decodeFrequency(frequency: number): number {
  return 1000 * FREQUENCY_STEP ** (frequency - 170);
}

function encodeFrequency(frequencyHz: number, parameter: string): number {
  if (!Number.isFinite(frequencyHz) || frequencyHz < 19.686266 || frequencyHz > 20160) {
    throw new RangeError(`${parameter} frequency must be between 19.686266 and 20160 Hz.`);
  }
  // The editor rounds exact midpoint frequency selectors down.
  const position = 170 + Math.log(frequencyHz / 1000) / Math.log(FREQUENCY_STEP);
  const lower = Math.trunc(position);
  return lower + (position - lower > 0.5 ? 1 : 0);
}

function firGeneratorAddress(index: number): number {
  if (!Number.isInteger(index) || index < FIRST_OUTPUT || index >= CHANNEL_COUNT) {
    throw new RangeError('FIR generator requires an output channel.');
  }
  return FIR_GENERATOR_OFFSET + PROFILES['FIR408 V0113P'].outputRecordStride * (index - FIRST_OUTPUT);
}

export function firGeneratorBlocks(index?: number): readonly number[] {
  if (index !== undefined) firGeneratorAddress(index);
  const blocks = new Set<number>();
  for (let channel = index ?? FIRST_OUTPUT; channel <= (index ?? CHANNEL_COUNT - 1); channel++) {
    const address = firGeneratorAddress(channel);
    blocks.add(Math.floor(address / BLOCK_SIZE));
    blocks.add(Math.floor((address + FIR_GENERATOR_RECORD_SIZE - 1) / BLOCK_SIZE));
  }
  return [...blocks];
}

export function readFirGeneratorRecord(index: number, blocks: ReadonlyMap<number, Uint8Array>): Buffer | null {
  return readConfigurationField(blocks, firGeneratorAddress(index), FIR_GENERATOR_RECORD_SIZE);
}

export function firFilenameLocation(index: number) {
  checkInteger(index, CHANNEL_COUNT - 1, 'Channel');
  const address = FIR_FILENAME_OFFSET + index * FIR_FILENAME_SIZE;
  const start = Math.floor(address / BLOCK_SIZE);
  const end = Math.floor((address + FIR_FILENAME_SIZE - 1) / BLOCK_SIZE);
  return {
    blocks: start === end ? [start] : [start, end],
    record: (data: ReadonlyMap<number, Uint8Array>) => readConfigurationField(data, address, FIR_FILENAME_SIZE),
  };
}

export function canWriteFirGenerator(index: number): boolean {
  return index === FIRST_OUTPUT || index === FIRST_OUTPUT + 1 || index === CHANNEL_COUNT - 1;
}

export function decodeFirGeneratorRecord(index: number, record: Buffer | null, lan: boolean): FirGeneratorState | null {
  if (!record || record.length !== FIR_GENERATOR_RECORD_SIZE) return null;
  const type = record[0] === FIR_EXTERNAL_TYPE ? 'external' : FIR_GENERATOR_TYPES[record[0]];
  if (!type) return null;
  const revision = record.toString('hex');
  const rawTaps = record.readUInt16LE(6);
  if (type === 'external') {
    return {
      index, type, window: null, highPassHz: null, lowPassHz: null,
      taps: rawTaps <= FIR_TAPS_MAX ? rawTaps : null,
      writable: false, revision,
    };
  }
  const window = record[1] <= FIR_WINDOW_MAX ? record[1] : null;
  const highPass = record.readUInt16LE(2);
  const lowPass = record.readUInt16LE(4);
  const highPassHz = highPass <= MAX_FREQUENCY_RAW ? decodeFrequency(highPass) : null;
  const lowPassHz = lowPass <= MAX_FREQUENCY_RAW ? decodeFrequency(lowPass) : null;
  const taps = rawTaps <= FIR_TAP_INDEX_MAX ? FIR_TAPS_MIN + rawTaps * FIR_TAPS_STEP : null;
  return {
    index, type, window, highPassHz, lowPassHz, taps, revision,
    writable: lan && canWriteFirGenerator(index) && window !== null &&
      highPassHz !== null && lowPassHz !== null && taps !== null,
  };
}

export function encodeFirGeneratorTarget(values: FirGeneratorValues): Buffer {
  if (!values || typeof values !== 'object') throw new TypeError('Invalid FIR generator values.');
  const { type, window, highPassHz, lowPassHz, taps } = values;
  const typeIndex = FIR_GENERATOR_TYPES.indexOf(type);
  if (typeIndex < 0) throw new Error('FIR generator type must be bypass, lowpass, highpass, or bandpass.');
  checkInteger(window, FIR_WINDOW_MAX, 'FIR generator window');
  if (!Number.isInteger(taps) || taps < FIR_TAPS_MIN || taps > FIR_TAPS_MAX ||
      (taps - FIR_TAPS_MIN) % FIR_TAPS_STEP !== 0) {
    throw new RangeError('FIR generator taps must be between 256 and 1024 in steps of 32.');
  }
  const highPass = encodeFrequency(highPassHz, 'FIR generator high-pass');
  const lowPass = encodeFrequency(lowPassHz, 'FIR generator low-pass');
  const target = Buffer.alloc(FIR_GENERATOR_RECORD_SIZE);
  target[0] = typeIndex;
  target[1] = window;
  target.writeUInt16LE(highPass, 2);
  target.writeUInt16LE(lowPass, 4);
  target.writeUInt16LE((taps - FIR_TAPS_MIN) / FIR_TAPS_STEP, 6);
  return target;
}

export function firGeneratorWrite(
  index: number, before: Buffer, target: Buffer, observed: FirGeneratorState, values: FirGeneratorValues,
): { payload: Buffer; expected: Buffer } {
  const expected = Buffer.from(target);
  if (values.highPassHz === observed.highPassHz) before.copy(expected, 2, 2, 4);
  if (values.lowPassHz === observed.lowPassHz) before.copy(expected, 4, 4, 6);
  return { payload: requestCommand(0x4b, [index, ...expected]), expected };
}

export function encodeCrossoverTarget(frequencyHz: number, mode: string): { frequency: number; mode: number } {
  const frequency = encodeFrequency(frequencyHz, 'Crossover');
  const modeIndex = CROSSOVER_MODES.indexOf(mode);
  if (modeIndex === -1) throw new RangeError('Invalid crossover mode.');
  return { frequency, mode: modeIndex };
}

export function crossoverWrite(
  channel: number, pass: CrossoverPass, before: Buffer, target: ReturnType<typeof encodeCrossoverTarget>,
): { payload: Buffer; expected: Buffer } {
  const index = pass === 'hp' ? 0 : 1;
  const q = before[6 + index];
  if (q !== undefined && q > CROSSOVER_MAX_Q) {
    throw new Error('The stored crossover Q index is outside the range 0 to 36.');
  }
  const expected = Buffer.from(before);
  expected.writeUInt16LE(target.frequency, index * 2);
  expected[4 + index] = target.mode;
  const args = [channel, target.frequency & 0xff, target.frequency >>> 8, target.mode];
  if (q !== undefined) args.push(q);
  return { payload: requestCommand(pass === 'hp' ? 0x32 : 0x31, args), expected };
}

export function supportsCompactMatrix(firmware: Firmware | null): firmware is CompactClassicFirmware {
  return isCompactClassicFirmware(firmware);
}

export function matrixOutputIndices(firmware: Firmware): readonly number[] {
  return meterChannelIndexes(firmware).filter(index => index >= FIRST_OUTPUT);
}

function matrixOutputIndex(firmware: Firmware, channel: number): number {
  if (!matrixOutputIndices(firmware).includes(channel)) {
    throw new RangeError(supportsCompactMatrix(firmware) ? 'Invalid routing matrix output channel.'
      : 'The routing matrix requires an output channel from Out1 to Out8.');
  }
  return channel - FIRST_OUTPUT;
}

function matrixAddress(firmware: Firmware, channel: number): number {
  const output = matrixOutputIndex(firmware, channel);
  if (supportsCompactMatrix(firmware)) return 304 + 100 * output;
  return firmware === 'FIR408 V0113P' ? 576 + 108 * output : 584 + 104 * output;
}

export function matrixBlocks(firmware: Firmware, channel?: number): readonly number[] {
  const blocks = new Set<number>();
  const size = supportsCompactMatrix(firmware) ? 6 : MATRIX_ROW_SIZE;
  for (const output of channel === undefined ? matrixOutputIndices(firmware) : [channel]) {
    const start = matrixAddress(firmware, output);
    blocks.add(Math.floor(start / BLOCK_SIZE));
    blocks.add(Math.floor((start + size - 1) / BLOCK_SIZE));
  }
  return [...blocks].sort((left, right) => left - right);
}

export function readMatrixRecord(
  firmware: Firmware, output: number, blocks: ReadonlyMap<number, Uint8Array>,
): Buffer | null {
  const compact = supportsCompactMatrix(firmware);
  const row = readConfigurationField(blocks, matrixAddress(firmware, output), compact ? 6 : MATRIX_ROW_SIZE);
  if (!row || compact || firmware === 'FIR408 V0113P') return row;
  // Only the low nibble of the DSP408 V0104 route word selects inputs.
  return Buffer.concat([Buffer.from([row[0] & MATRIX_MAX_MASK]), row.subarray(2)]);
}

export function decodeMatrixRow(index: number, record: Buffer | null): MatrixRow | null {
  if (!record || ![6, MATRIX_REVISION_SIZE, MATRIX_ROW_SIZE].includes(record.length)) return null;
  const routeBytes = record.length === MATRIX_REVISION_SIZE ? 1 : 2;
  const rawMask = record.readUIntLE(0, routeBytes);
  const mask = rawMask <= (record.length === 6 ? 3 : MATRIX_MAX_MASK) ? rawMask : null;
  const gainsDb = [];
  for (let offset = routeBytes; offset < record.length; offset += 2) {
    const raw = record.readUInt16LE(offset);
    gainsDb.push(raw <= MATRIX_MAX_GAIN_RAW ? gainDb(raw) : null);
  }
  return { index, mask, gainsDb, revision: record.toString('hex') };
}

export interface MatrixChange {
  readonly payload: Buffer;
  readonly offset: number;
  readonly value: Buffer;
}

export function matrixRouteWrite(output: number, mask: number, firmware: Firmware = 'DSP408 V0104'): MatrixChange {
  matrixOutputIndex(firmware, output);
  const compact = supportsCompactMatrix(firmware);
  checkInteger(mask, compact ? 3 : MATRIX_MAX_MASK, 'Route mask');
  const selector = compact ? output - 2 : output;
  return { payload: requestCommand(0x3a, [selector, mask]), offset: 0, value: Buffer.from(compact ? [mask, 0] : [mask]) };
}

export function matrixGainWrite(firmware: Firmware, output: number, input: number, db: number): MatrixChange {
  matrixOutputIndex(firmware, output);
  const compact = supportsCompactMatrix(firmware);
  checkInteger(input, compact ? 1 : FIRST_OUTPUT - 1, 'Input');
  if (!Number.isFinite(db) || db < -60 || db > 0) {
    throw new RangeError('Matrix gain must be between -60 and 0 dB.');
  }
  const raw = editorMatrixGain(db);
  const value = Buffer.from([raw & 0xff, raw >>> 8]);
  const selector = compact ? output - 2 : output;
  const routeBytes = compact || firmware === 'FIR408 V0113P' ? 2 : 1;
  return { payload: requestCommand(0x41, [selector, input, ...value]), offset: routeBytes + 2 * input, value };
}

function editorMatrixGain(db: number): number {
  // The editor truncates decimal tenths before signed division in the coarse range.
  const scaled = Math.trunc(db * 10);
  // Undo multiplication rounding if it landed on a more negative decimal boundary.
  const tenths = scaled / 10 < db ? scaled + 1 : scaled;
  const position = tenths < -200 ? Math.trunc((tenths + 200) / 5) - 200 : tenths;
  return position + 280;
}

function limiterAddress(firmware: Firmware, index: number): number {
  if (isCompactClassicFirmware(firmware)) return compactOutputDynamicsAddress(firmware, index) + OUTPUT_COMPRESSOR_RECORD_SIZE;
  if (!Number.isInteger(index) || index < FIRST_OUTPUT || index >= CHANNEL_COUNT) {
    throw new RangeError('Output limiter requires an output channel from Out1 to Out8.');
  }
  const output = index - FIRST_OUTPUT;
  return firmware === 'FIR408 V0113P' ? 658 + 108 * output : 664 + 104 * output;
}

export function limiterRecordSize(firmware: Firmware): number {
  return firmware === 'FIR408 V0113P' ? 10 : CLASSIC_LIMITER_RECORD_SIZE;
}

export function limiterBlocks(firmware: Firmware, index?: number): readonly number[] {
  const blocks = new Set<number>();
  const length = limiterRecordSize(firmware);
  for (const channel of index === undefined ? matrixOutputIndices(firmware) : [index]) {
    const address = limiterAddress(firmware, channel);
    blocks.add(Math.floor(address / BLOCK_SIZE));
    blocks.add(Math.floor((address + length - 1) / BLOCK_SIZE));
  }
  return [...blocks].sort((left, right) => left - right);
}

export function readLimiterRecord(
  firmware: Firmware, index: number, blocks: ReadonlyMap<number, Uint8Array>,
): Buffer | null {
  return readConfigurationField(blocks, limiterAddress(firmware, index), limiterRecordSize(firmware));
}

export function decodeLimiterRecord(
  firmware: Firmware, index: number, record: Buffer | null, lan: boolean, revision = record,
): LimiterState | null {
  if (!record || record.length !== limiterRecordSize(firmware) || !revision) return null;
  const fir = firmware === 'FIR408 V0113P';
  const ratio = fir ? record.readUInt16LE(0) : null;
  const offset = fir ? 2 : 0;
  const attackMs = record.readUInt16LE(offset) + 1;
  const releaseMs = record.readUInt16LE(offset + 2) + 1;
  const kneeDb = record.readUInt16LE(offset + 4);
  const thresholdDb = record.readUInt16LE(offset + 6) / 2 + DYNAMICS_THRESHOLD_MIN;
  if (attackMs > DYNAMICS_ATTACK_MAX || releaseMs < DYNAMICS_RELEASE_MIN || releaseMs > DYNAMICS_RELEASE_MAX ||
      thresholdDb > DYNAMICS_THRESHOLD_MAX) return null;
  return {
    index, thresholdDb, ratio, attackMs, releaseMs, kneeDb,
    writable: lan && (ratio === null || ratio <= DYNAMICS_RATIO_MAX) && kneeDb <= DYNAMICS_KNEE_MAX,
    revision: revision.toString('hex'),
  };
}

function thresholdWord(db: number): number {
  // The editor truncates signed half-decibels before applying the wire offset.
  return Math.trunc(db * 2) - 2 * DYNAMICS_THRESHOLD_MIN;
}

export function encodeLimiterRecord(firmware: Firmware, values: LimiterValues): Buffer {
  if (!values || typeof values !== 'object') throw new TypeError('Invalid limiter values.');
  const { thresholdDb, ratio, attackMs, releaseMs, kneeDb } = values;
  const fir = firmware === 'FIR408 V0113P';
  if (!Number.isFinite(thresholdDb) || thresholdDb < DYNAMICS_THRESHOLD_MIN || thresholdDb > DYNAMICS_THRESHOLD_MAX) {
    throw new RangeError('Limiter threshold must be between -90 and 20 dB.');
  }
  if (!Number.isInteger(attackMs) || attackMs < 1 || attackMs > DYNAMICS_ATTACK_MAX) {
    throw new RangeError('Limiter attack must be an integer from 1 to 999 ms.');
  }
  if (!Number.isInteger(releaseMs) || releaseMs < DYNAMICS_RELEASE_MIN || releaseMs > DYNAMICS_RELEASE_MAX) {
    throw new RangeError('Limiter release must be an integer from 10 to 3000 ms.');
  }
  if (!Number.isFinite(kneeDb) || kneeDb < 0 || kneeDb > DYNAMICS_KNEE_MAX || (fir && !Number.isInteger(kneeDb))) {
    throw new RangeError('Limiter knee must be between 0 and 12 dB, in whole dB on FIR408.');
  }
  if (fir) checkInteger(ratio ?? NaN, DYNAMICS_RATIO_MAX, 'Limiter ratio');
  else if (ratio !== null) throw new RangeError('Limiter ratio is unavailable on DSP408 V0104.');

  const threshold = thresholdWord(thresholdDb);
  // The V0104 editor truncates its displayed knee to an integer.
  const words = [attackMs - 1, releaseMs - 1, Math.trunc(kneeDb), threshold];
  if (ratio !== null) words.unshift(ratio);
  const record = Buffer.alloc(limiterRecordSize(firmware));
  words.forEach((word, index) => record.writeUInt16LE(word, index * 2));
  return record;
}

function gateAddress(firmware: Firmware, index: number): number {
  checkInteger(index, gateChannels(firmware).length - 1, 'Gate input');
  const profile = isCompactClassicFirmware(firmware) || firmware === DSP408_V0104P ? CLASSIC_PROFILE : profileFor(firmware);
  return GATE_OFFSET + profile.inputRecordStride * index;
}

export function gateChannels(firmware: Firmware): readonly number[] {
  return meterChannelIndexes(firmware).filter(index => index < FIRST_OUTPUT);
}

export function gateBlocks(firmware: Firmware, index?: number): readonly number[] {
  const blocks = new Set<number>();
  for (const channel of index === undefined ? gateChannels(firmware) : [index]) {
    const address = gateAddress(firmware, channel);
    blocks.add(Math.floor(address / BLOCK_SIZE));
    blocks.add(Math.floor((address + GATE_RECORD_SIZE - 1) / BLOCK_SIZE));
  }
  return [...blocks];
}

export function readGateRecord(
  firmware: Firmware, index: number, blocks: ReadonlyMap<number, Uint8Array>,
): Buffer | null {
  return readConfigurationField(blocks, gateAddress(firmware, index), GATE_RECORD_SIZE);
}

export function decodeGateRecord(index: number, record: Buffer | null, lan: boolean): GateState | null {
  if (!record || record.length !== GATE_RECORD_SIZE) return null;
  const attackMs = record.readUInt16LE(0) + 1;
  const releaseMs = record.readUInt16LE(2) + 1;
  const holdMs = record.readUInt16LE(4) + 1;
  const thresholdDb = record.readUInt16LE(6) / 2 + DYNAMICS_THRESHOLD_MIN;
  // A stored release or hold can be below the minimum for a new edit.
  if (attackMs > DYNAMICS_ATTACK_MAX || releaseMs > DYNAMICS_RELEASE_MAX ||
      holdMs > GATE_HOLD_MAX || thresholdDb > GATE_THRESHOLD_MAX) return null;
  return { index, thresholdDb, attackMs, releaseMs, holdMs, writable: lan, revision: record.toString('hex') };
}

export function encodeGateRecord(values: GateValues): Buffer {
  if (!values || typeof values !== 'object') throw new TypeError('Invalid gate values.');
  const { thresholdDb, attackMs, releaseMs, holdMs } = values;
  if (!Number.isFinite(thresholdDb) || thresholdDb < DYNAMICS_THRESHOLD_MIN || thresholdDb > GATE_THRESHOLD_MAX) {
    throw new RangeError('Gate threshold must be between -90 and 0 dB.');
  }
  if (!Number.isInteger(attackMs) || attackMs < 1 || attackMs > DYNAMICS_ATTACK_MAX) {
    throw new RangeError('Gate attack must be an integer from 1 to 999 ms.');
  }
  if (!Number.isInteger(releaseMs) || releaseMs < DYNAMICS_RELEASE_MIN || releaseMs > DYNAMICS_RELEASE_MAX) {
    throw new RangeError('Gate release must be an integer from 10 to 3000 ms.');
  }
  if (!Number.isInteger(holdMs) || holdMs < GATE_HOLD_MIN || holdMs > GATE_HOLD_MAX) {
    throw new RangeError('Gate hold must be an integer from 10 to 999 ms.');
  }
  const record = Buffer.alloc(GATE_RECORD_SIZE);
  record.writeUInt16LE(attackMs - 1, 0);
  record.writeUInt16LE(releaseMs - 1, 2);
  record.writeUInt16LE(holdMs - 1, 4);
  record.writeUInt16LE(thresholdWord(thresholdDb), 6);
  return record;
}

export function compressorChannels(firmware: Firmware): readonly number[] {
  if (firmware === 'FIR408 V0113P') return gateChannels(firmware);
  return matrixOutputIndices(firmware);
}

function compactOutputDynamicsAddress(firmware: CompactClassicFirmware, index: number): number {
  if (!matrixOutputIndices(firmware).includes(index)) throw new RangeError('Invalid dynamics output channel.');
  return COMPACT_RATIO_START + COMPACT_OUTPUT_STRIDE * (index - FIRST_OUTPUT);
}

export function readCompactOutputDynamicsRecord(
  firmware: CompactClassicFirmware, index: number, blocks: ReadonlyMap<number, Uint8Array>,
): Buffer | null {
  return readConfigurationField(blocks, compactOutputDynamicsAddress(firmware, index), COMPACT_OUTPUT_DYNAMICS_SIZE);
}

function compressorAddress(firmware: Firmware, index: number): number {
  if (isCompactClassicFirmware(firmware)) return compactOutputDynamicsAddress(firmware, index);
  const profile = firmware === DSP408_V0104P ? CLASSIC_PROFILE : profileFor(firmware);
  if (firmware === 'FIR408 V0113P') {
    checkInteger(index, FIRST_OUTPUT - 1, 'Compressor input channel');
    return INPUT_COMPRESSOR_OFFSET + profile.inputRecordStride * index;
  }
  if (!Number.isInteger(index) || index < FIRST_OUTPUT || index >= CHANNEL_COUNT) {
    throw new RangeError('Compressor requires an output channel from Out1 to Out8.');
  }
  return OUTPUT_COMPRESSOR_OFFSET + profile.outputRecordStride * (index - FIRST_OUTPUT);
}

export function compressorRecordSize(firmware: Firmware): number {
  return firmware === 'FIR408 V0113P' ? INPUT_COMPRESSOR_RECORD_SIZE : OUTPUT_COMPRESSOR_RECORD_SIZE;
}

export function compressorBlocks(firmware: Firmware, channels: readonly number[]): readonly number[] {
  const length = compressorRecordSize(firmware);
  const blocks = new Set<number>();
  for (const index of channels) {
    const address = compressorAddress(firmware, index);
    blocks.add(Math.floor(address / BLOCK_SIZE));
    blocks.add(Math.floor((address + length - 1) / BLOCK_SIZE));
  }
  return [...blocks];
}

export function readCompressorRecord(
  firmware: Firmware, index: number, blocks: ReadonlyMap<number, Uint8Array>,
): Buffer | null {
  return readConfigurationField(blocks, compressorAddress(firmware, index), compressorRecordSize(firmware));
}

export function decodeCompressorRecord(
  firmware: Firmware, index: number, record: Buffer | null, lan: boolean, revision = record,
): CompressorState | null {
  if (!record || record.length !== compressorRecordSize(firmware) || !revision) return null;
  const ratio = record.readUInt16LE(0);
  const attackMs = record.readUInt16LE(2) + 1;
  const releaseMs = record.readUInt16LE(4) + 1;
  const kneeDb = record.readUInt16LE(6);
  const thresholdDb = record.readUInt16LE(8) / 2 + DYNAMICS_THRESHOLD_MIN;
  const fir = firmware === 'FIR408 V0113P';
  const frequency = fir ? record.readUInt16LE(COMPRESSOR_FREQUENCY_OFFSET) : null;
  const type = fir ? record[COMPRESSOR_TYPE_OFFSET] : null;
  if (attackMs > DYNAMICS_ATTACK_MAX || releaseMs < DYNAMICS_RELEASE_MIN || releaseMs > DYNAMICS_RELEASE_MAX ||
      thresholdDb > DYNAMICS_THRESHOLD_MAX || (frequency !== null && frequency > MAX_FREQUENCY_RAW)) return null;
  return {
    index, thresholdDb, ratio, attackMs, releaseMs, kneeDb,
    frequencyHz: frequency === null ? null : decodeFrequency(frequency),
    type, writable: lan && ratio <= DYNAMICS_RATIO_MAX && kneeDb <= DYNAMICS_KNEE_MAX &&
      (type === null || type <= COMPRESSOR_TYPE_MAX),
    revision: revision.toString('hex'),
  };
}

export function encodeCompressorRecord(firmware: Firmware, values: CompressorValues): Buffer {
  if (!values || typeof values !== 'object') throw new TypeError('Invalid compressor values.');
  const { thresholdDb, ratio, attackMs, releaseMs, kneeDb, frequencyHz, type } = values;
  checkInteger(ratio, DYNAMICS_RATIO_MAX, 'Compressor ratio');
  checkInteger(kneeDb, DYNAMICS_KNEE_MAX, 'Compressor knee');
  if (!Number.isFinite(thresholdDb) || thresholdDb < DYNAMICS_THRESHOLD_MIN || thresholdDb > DYNAMICS_THRESHOLD_MAX) {
    throw new RangeError('Compressor threshold must be between -90 and 20 dB.');
  }
  if (!Number.isInteger(attackMs) || attackMs < 1 || attackMs > DYNAMICS_ATTACK_MAX) {
    throw new RangeError('Compressor attack must be an integer from 1 to 999 ms.');
  }
  if (!Number.isInteger(releaseMs) || releaseMs < DYNAMICS_RELEASE_MIN || releaseMs > DYNAMICS_RELEASE_MAX) {
    throw new RangeError('Compressor release must be an integer from 10 to 3000 ms.');
  }
  const record = Buffer.alloc(compressorRecordSize(firmware));
  record.writeUInt16LE(ratio, 0);
  record.writeUInt16LE(attackMs - 1, 2);
  record.writeUInt16LE(releaseMs - 1, 4);
  record.writeUInt16LE(kneeDb, 6);
  record.writeUInt16LE(thresholdWord(thresholdDb), 8);
  if (firmware === 'FIR408 V0113P') {
    const typeIndex = type ?? NaN;
    checkInteger(typeIndex, COMPRESSOR_TYPE_MAX, 'Compressor type');
    const frequency = encodeFrequency(frequencyHz ?? NaN, 'Compressor');
    record.writeUInt16LE(frequency, COMPRESSOR_FREQUENCY_OFFSET);
    record[COMPRESSOR_TYPE_OFFSET] = typeIndex;
  } else if (frequencyHz !== null || type !== null) {
    throw new RangeError('Compressor frequency and type are unavailable on DSP408 V0104.');
  }
  return record;
}

export function compressorWrite(
  index: number, before: Buffer, target: Buffer, keepFrequency: boolean,
): { payload: Buffer; expected: Buffer } {
  const expected = Buffer.from(target);
  if (expected.length === INPUT_COMPRESSOR_RECORD_SIZE) {
    expected[COMPRESSOR_CONTEXT_OFFSET] = before[COMPRESSOR_CONTEXT_OFFSET];
    if (keepFrequency) {
      before.copy(expected, COMPRESSOR_FREQUENCY_OFFSET, COMPRESSOR_FREQUENCY_OFFSET, COMPRESSOR_CONTEXT_OFFSET);
    }
  }
  return { payload: requestCommand(0x30, [index, ...expected]), expected };
}

export function peqBandCount(channel: number): number {
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  return channel < FIRST_OUTPUT ? 8 : 9;
}

export function supportsCompactPeq(firmware: Firmware | null): firmware is CompactClassicFirmware {
  return isCompactClassicFirmware(firmware);
}

function compactPeqGlobalAddress(firmware: CompactClassicFirmware): number {
  return COMPACT_METERS[firmware].channels.length === 6 ? 718 : 922;
}

function peqAddress(firmware: Firmware, channel: number, band: number): number {
  if (supportsCompactPeq(firmware)) {
    if (!meterChannelIndexes(firmware).includes(channel)) throw new RangeError('Invalid PEQ channel.');
    const base = channel < FIRST_OUTPUT ? 94 + 140 * channel : 316 + 100 * (channel - FIRST_OUTPUT);
    return base + band * PEQ_RECORD_SIZE;
  }
  const fir = firmware === 'FIR408 V0113P';
  const start = channel < FIRST_OUTPUT
    ? (fir ? 80 : 94) + (fir ? 138 : 140) * channel
    : (fir ? 604 : 600) + (fir ? 108 : 104) * (channel - FIRST_OUTPUT);
  return start + band * PEQ_RECORD_SIZE;
}

function peqMaskAddress(firmware: Firmware, channel: number): number {
  if (supportsCompactPeq(firmware)) {
    const base = COMPACT_METERS[firmware].channels.length === 6 ? 700 : 900;
    return base + 2 * (channel < FIRST_OUTPUT ? channel : channel - 2);
  }
  return (firmware === 'FIR408 V0113P' ? 1436 : 1412) + 2 * channel;
}

export function peqBlocks(firmware: Firmware, channel: number, band?: number): readonly number[] {
  const count = peqBandCount(channel);
  if (band !== undefined) checkInteger(band, count - 1, 'PEQ band');
  const start = peqAddress(firmware, channel, band ?? 0);
  const end = peqAddress(firmware, channel, band ?? (count - 1)) + PEQ_RECORD_SIZE - 1;
  const maskAddress = peqMaskAddress(firmware, channel);
  const blocks = new Set<number>([Math.floor(maskAddress / BLOCK_SIZE), Math.floor((maskAddress + 1) / BLOCK_SIZE)]);
  for (let block = Math.floor(start / BLOCK_SIZE); block <= Math.floor(end / BLOCK_SIZE); block++) blocks.add(block);
  if (supportsCompactPeq(firmware)) {
    const global = compactPeqGlobalAddress(firmware);
    blocks.add(Math.floor(global / BLOCK_SIZE));
    blocks.add(Math.floor((global + 3) / BLOCK_SIZE));
  }
  return [...blocks].sort((left, right) => left - right);
}

export function readPeqRecord(
  firmware: Firmware, channel: number, band: number, blocks: ReadonlyMap<number, Uint8Array>,
): Buffer | null {
  const record = readConfigurationField(blocks, peqAddress(firmware, channel, band), PEQ_RECORD_SIZE);
  const mask = readConfigurationField(blocks, peqMaskAddress(firmware, channel), 2);
  if (!record || !mask) return null;
  const flags = [(mask.readUInt16LE() >>> band) & 1];
  if (supportsCompactPeq(firmware)) {
    const output = channel >= FIRST_OUTPUT;
    const global = readConfigurationField(blocks, compactPeqGlobalAddress(firmware) + (output ? 2 : 0), 2);
    if (!global) return null;
    flags.push((global.readUInt16LE() >>> (output ? channel - FIRST_OUTPUT : channel)) & 1);
  }
  return Buffer.concat([record, Buffer.from(flags)]);
}

export function readCompactPeqState(
  firmware: CompactClassicFirmware, channel: number, blocks: ReadonlyMap<number, Uint8Array>,
): Buffer | null {
  const records = readConfigurationField(blocks, peqAddress(firmware, channel, 0), peqBandCount(channel) * PEQ_RECORD_SIZE);
  const mask = readConfigurationField(blocks, peqMaskAddress(firmware, channel), 2);
  const global = readConfigurationField(blocks, compactPeqGlobalAddress(firmware), 4);
  return records && mask && global ? Buffer.concat([records, mask, global]) : null;
}

export function expectedCompactPeqState(before: Buffer, band: number, target: Buffer): Buffer {
  const expected = Buffer.from(before);
  target.copy(expected, band * PEQ_RECORD_SIZE, 0, PEQ_RECORD_SIZE);
  const offset = before.length - 6;
  const mask = before.readUInt16LE(offset);
  const bit = 1 << band;
  expected.writeUInt16LE(target[PEQ_RECORD_SIZE] ? mask | bit : mask & ~bit, offset);
  return expected;
}

export function expectedPeqBlocks(
  firmware: Firmware, channel: number, band: number, target: Buffer, before: ReadonlyMap<number, Uint8Array>,
): Map<number, Buffer> {
  const expected = new Map(peqBlocks(firmware, channel, band).map(block => [block, Buffer.from(before.get(block)!)]));
  const start = peqAddress(firmware, channel, band);
  for (let i = 0; i < PEQ_RECORD_SIZE; i++) {
    const address = start + i;
    expected.get(Math.floor(address / BLOCK_SIZE))![address % BLOCK_SIZE] = target[i];
  }
  const mask = peqMaskAddress(firmware, channel) + Math.floor(band / 8);
  const block = expected.get(Math.floor(mask / BLOCK_SIZE))!;
  const bit = 1 << (band % 8);
  if (target[PEQ_RECORD_SIZE]) block[mask % BLOCK_SIZE] |= bit;
  else block[mask % BLOCK_SIZE] &= ~bit;
  return expected;
}

export function nominalPeqQ(raw: number): number {
  const scale = raw <= 20 ? 100 : raw <= 61 ? 10 : 1;
  return Math.round(scale * 2 ** ((raw - 16) / 12)) / scale;
}

export function decodePeqRecord(index: number, record: Buffer | null): PeqBand | null {
  if (!record || (record.length !== PEQ_RECORD_SIZE + 1 && record.length !== PEQ_RECORD_SIZE + 2)) return null;
  const gain = record.readUInt16LE(0);
  const frequency = record.readUInt16LE(2);
  const qRaw = record[4];
  const filterType = PEQ_TYPES[record[5]];
  if (gain > 2 * PEQ_GAIN_OFFSET || frequency > MAX_FREQUENCY_RAW || qRaw > MAX_PEQ_Q_RAW || filterType === undefined) return null;
  return {
    index, frequencyHz: decodeFrequency(frequency), gainDb: (gain - PEQ_GAIN_OFFSET) / 10,
    q: nominalPeqQ(qRaw), filterType, bypassed: record[6] === 1, revision: record.toString('hex'),
    ...(record.length === PEQ_RECORD_SIZE + 2 ? { globalBypassed: record[7] === 1 } : {}),
  };
}

export function encodePeqTarget(values: PeqValues): Buffer {
  if (!values || typeof values !== 'object') throw new TypeError('Invalid PEQ values.');
  const { frequencyHz, gainDb, q, filterType, bypassed } = values;
  const frequency = encodeFrequency(frequencyHz, 'PEQ');
  if (!Number.isFinite(gainDb) || gainDb < -12 || gainDb > 12) throw new RangeError('PEQ gain must be between -12 and 12 dB.');
  if (!Number.isFinite(q) || q < 0.4 || q > 128) throw new RangeError('PEQ Q must be between 0.4 and 128.');
  const type = PEQ_TYPES.indexOf(filterType);
  if (type < 0) throw new RangeError('Invalid PEQ filter type.');
  if (typeof bypassed !== 'boolean') throw new TypeError('Invalid PEQ bypass value.');

  const position = Math.log(128 / q) / Math.log(1.0596);
  // The editor inspects the first fractional digit after formatting to ten places.
  const closerToNext = position.toFixed(10).slice(-10)[0] >= '5';
  const qRaw = MAX_PEQ_Q_RAW - Math.trunc(position + Number(closerToNext));
  const target = Buffer.from([0, 0, 0, 0, qRaw, type, Number(bypassed)]);
  // The original PEQ encoders truncate binary64 signed tenths before adding the offset.
  const gain = Math.trunc(gainDb * 10) + PEQ_GAIN_OFFSET;
  target.writeUInt16LE(gain, 0);
  target.writeUInt16LE(frequency, 2);
  return target;
}

export function peqWrite(
  channel: number, observed: PeqBand, before: Buffer, values: PeqValues, target: Buffer,
): { payload: Buffer; expected: Buffer } {
  const expected = Buffer.from(target);
  // Keep the exact wire selectors when the caller leaves a displayed value unchanged.
  if (values.gainDb === observed.gainDb) before.copy(expected, 0, 0, 2);
  if (values.frequencyHz === observed.frequencyHz) before.copy(expected, 2, 2, 4);
  if (values.q === observed.q) expected[4] = before[4];
  return { payload: requestCommand(0x33, [channel, observed.index, ...expected]), expected };
}

export function sameCrossoverCompanion(before: Buffer, actual: Buffer, editedPass: CrossoverPass): boolean {
  const companion = editedPass === 'hp' ? 1 : 0;
  return before.readUInt16LE(companion * 2) === actual.readUInt16LE(companion * 2) &&
    before[4 + companion] === actual[4 + companion] && before[6 + companion] === actual[6 + companion];
}

export function decodeChannelSettings(
  firmware: Firmware,
  channel: number,
  blocks: ReadonlyMap<number, Uint8Array>,
): { gainDb: number | null; muted: boolean | null } {
  const profile = profileFor(firmware);
  const address = gainAddress(firmware, channel);
  const gainData = blocks.get(Math.floor(address / BLOCK_SIZE));
  const gainOffset = address % BLOCK_SIZE;
  const raw = gainData && gainData.length >= gainOffset + 2 ? uint16(gainData, gainOffset) : null;

  const muteData = blocks.get(MUTE_BLOCK);
  const input = channel < FIRST_OUTPUT;
  const muteOffset = profile.muteOffsets[input ? 0 : 1];
  const muteBit = 1 << (input ? channel : channel - FIRST_OUTPUT);
  // The four input and eight output bits all fit in the low byte of each mask.
  const muted = muteData && muteData.length >= muteOffset + profile.muteWidth
    ? (muteData[muteOffset] & muteBit) !== 0
    : null;
  return { gainDb: raw !== null && raw <= MAX_GAIN_RAW ? gainDb(raw) : null, muted };
}

export function gainWrite(firmware: Firmware, channel: number, value: number): { payload: Buffer; normalized: number } {
  profileFor(firmware);
  return gainCommand(channel, value);
}

function gainCommand(channel: number, value: number): { payload: Buffer; normalized: number } {
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  if (!Number.isFinite(value) || value < -60 || value > 12) {
    throw new RangeError('Gain must be between -60 and 12 dB');
  }
  const raw = encodeGain(value);
  return { payload: requestCommand(0x34, [channel, raw & 0xff, raw >>> 8]), normalized: gainDb(raw) };
}

export function muteWrite(firmware: Firmware, channel: number, value: boolean): Buffer {
  profileFor(firmware);
  return muteCommand(channel, value);
}

function muteCommand(channel: number, value: boolean): Buffer {
  checkInteger(channel, CHANNEL_COUNT - 1, 'Channel');
  if (typeof value !== 'boolean') throw new TypeError('Mute must be a boolean');
  return requestCommand(0x35, [channel, value ? 1 : 0]);
}

function firMeterLevel(raw: number, fraction: number): number {
  // The controller's empirically calibrated FIR408 scale.
  const db = (raw + fraction / 256 - 15397.5257354183) / 21.1860578791;
  return Math.round(Math.max(-60, db) * 100) / 100;
}

function classicDynamicsAddresses(firmware: Firmware, channel: number): readonly [number, number] {
  if (isCompactClassicFirmware(firmware)) {
    const ratio = compactOutputDynamicsAddress(firmware, channel);
    return [ratio, ratio + COMPACT_LIMITER_OFFSET];
  }
  return [
    compressorAddress('DSP408 V0104', channel),
    limiterAddress('DSP408 V0104', channel) + CLASSIC_LIMITER_THRESHOLD_OFFSET,
  ];
}

export function classicMeterBlocks(firmware: Firmware): readonly number[] {
  const blocks = new Set<number>();
  for (const channel of meterChannelIndexes(firmware)) {
    if (channel < FIRST_OUTPUT) continue;
    for (const address of classicDynamicsAddresses(firmware, channel)) {
      blocks.add(Math.floor(address / BLOCK_SIZE));
      blocks.add(Math.floor((address + 1) / BLOCK_SIZE));
    }
  }
  return [...blocks].sort((left, right) => left - right);
}

function firPanelLimit(channel: number, active: boolean, blocks: ReadonlyMap<number, Uint8Array>): boolean | undefined {
  const address = limiterAddress('FIR408 V0113P', channel);
  const ratio = readConfigurationField(blocks, address, 2)?.readUInt16LE();
  const threshold = readConfigurationField(blocks, address + 8, 2)?.readUInt16LE();
  if (ratio === 0 || threshold === CLASSIC_LIMITER_BYPASS_THRESHOLD) return false;
  return ratio === undefined || threshold === undefined ? undefined : active;
}

function classicPanelLimit(
  firmware: Firmware, channel: number, compressor: boolean, limiter: boolean, blocks: ReadonlyMap<number, Uint8Array>,
): boolean | null {
  const [ratioAddress, thresholdAddress] = classicDynamicsAddresses(firmware, channel);
  const ratio = compressor ? readConfigurationField(blocks, ratioAddress, 2)?.readUInt16LE() : 0;
  const threshold = limiter ? readConfigurationField(blocks, thresholdAddress, 2)?.readUInt16LE() : CLASSIC_LIMITER_BYPASS_THRESHOLD;
  if ((ratio !== undefined && ratio !== 0) ||
      (threshold !== undefined && threshold !== CLASSIC_LIMITER_BYPASS_THRESHOLD)) return true;
  return ratio === undefined || threshold === undefined ? null : false;
}

export function decodeMiniMeters(
  payload: Uint8Array, blocks: ReadonlyMap<number, Uint8Array>,
): { meters: ReturnType<typeof decodeMeters>; input: MiniInputFlags } {
  if (!isReply(payload, 0x40) || payload.length !== 31) throw new Error('Invalid Mini DSP meter reply');
  const meters = Array.from({ length: MINI_CHANNEL_COUNT }, (_, channel) => {
    const offset = 4 + channel * 3;
    const raw = ((uint16(payload, offset) << 16) | (payload[offset + 2] << 8)) >>> 0;
    // The editor treats FF FF FF as zero and all other words as unsigned Q27.
    const amplitude = raw === 0xffffff00 ? 0 : raw;
    const levelDb = 20 * Math.log10((amplitude + 1e-6) / 2 ** 27);
    let outputDynamicsRaw: boolean | null = null;
    let panelLimit: boolean | null = null;
    if (channel >= FIRST_OUTPUT) {
      const output = channel - FIRST_OUTPUT;
      outputDynamicsRaw = (payload[28] & (1 << output)) !== 0;
      if (outputDynamicsRaw) {
        const ratio = readConfigurationField(blocks, MINI_RATIO_ADDRESSES[output], 1)?.[0];
        if (ratio !== undefined) panelLimit = ratio !== 0;
      } else {
        panelLimit = false;
      }
    }
    return { levelDb, editorLevelDb: levelDb, clip: null, limiter: null, panelLimit, outputDynamicsRaw };
  });
  const gpioFlag = (value: number) => value === 0 ? false : value === 1 ? true : null;
  return { meters, input: { signal: gpioFlag(payload[29]), clip: gpioFlag(payload[30]) } };
}

export function decodeMeters(
  firmware: Firmware,
  payload: Uint8Array,
  blocks: ReadonlyMap<number, Uint8Array> = new Map(),
): readonly Pick<ChannelState, 'levelDb' | 'editorLevelDb' | 'clip' | 'limiter' | 'compressor' | 'panelLimit' | 'outputDynamicsRaw'>[] {
  const classicMeterOnly = firmware === DSP408_V0104P || isCompactClassicFirmware(firmware);
  const profile = classicMeterOnly ? CLASSIC_PROFILE : profileFor(firmware);
  if (!isReply(payload, 0x40) || payload.length !== profile.meterSize) {
    throw new Error('Invalid DSP meter reply');
  }
  const fir = profile === FIR_PROFILE;
  const float = new DataView(new ArrayBuffer(4));
  return meterChannelIndexes(firmware).map(channel => {
    const offset = 4 + channel * 3;
    const raw = uint16(payload, offset);
    const tail = payload[offset + 2];
    // The editor restores 0xBBAACC00 from the three transmitted bytes.
    const packed = ((raw << 16) | (tail << 8)) >>> 0;
    let levelDb: number | null = null, editorLevelDb: number | null = null;
    let clip: boolean | null = null;
    if (fir && payload[offset + 1] === 0xff) {
      editorLevelDb = -140;
      levelDb = firmware === 'FIR408 V0113P' ? -60 : editorLevelDb;
      clip = false;
    } else if (packed < 0x7f800000 || (!fir && packed === 0x80000000)) {
      float.setUint32(0, packed);
      const amplitude = float.getFloat32(0);
      editorLevelDb = 20 * Math.log10(amplitude === 0 ? 1e-7 : amplitude);
      if (firmware === 'FIR408 V0113P') {
        levelDb = firMeterLevel(raw, tail);
        const [off, on] = FIR_V0113P_CLIP_BOUNDS[channel];
        if (packed <= off || packed >= on) clip = packed >= on;
      } else {
        levelDb = editorLevelDb;
        const clipWord = channel < FIRST_OUTPUT ? CLASSIC_INPUT_CLIP_WORD : CLASSIC_OUTPUT_CLIP_WORD;
        if (packed !== clipWord) clip = amplitude > 0 && packed > clipWord;
      }
    }
    const mask = 1 << (channel - FIRST_OUTPUT);
    const limiter = channel < FIRST_OUTPUT ? null : (payload[41] & mask) !== 0;
    if (fir) {
      const sample = { levelDb, editorLevelDb, clip, limiter };
      const indicator = firmware === 'FIR408 V0113P' && limiter !== null ? firPanelLimit(channel, limiter, blocks) : undefined;
      return indicator === undefined ? sample : { ...sample, panelLimit: indicator };
    }
    if (limiter === null) return { levelDb, editorLevelDb, clip, limiter, compressor: null, panelLimit: null };
    const compressor = (payload[40] & mask) !== 0;
    const panelLimit = classicPanelLimit(firmware, channel, compressor, limiter, blocks);
    return { levelDb, editorLevelDb, clip, limiter, compressor, panelLimit };
  });
}

export function isAck(payload: Uint8Array): boolean {
  return payload.length === 4 && isReply(payload, 0x01);
}
