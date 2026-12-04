import { decodeMiniSettings, miniName, type MiniChannelReadback } from './mini-settings.js';
import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import {
  activeFirTaps, buildLinkEdit, configurationHash, FIR_TAP_LIMIT, linkEditEndpoint, linkEditProgress, linkMasks, linkRecoverySignature,
  masksAfter, restoreLinkPlan, sameMasks, supportsChannelLinkEditing, verifyLinkFirBudget,
} from './channel-link-edit.js';
import {
  BLOCK_SIZE, canWriteFirGenerator, CHANNEL_LABEL_SIZE, channelLinkAddresses, channelLinkBlocks, channelNameBlocks, channelNameWrite,
  classicMeterBlocks, decodeMiniMeters, meterChannelIndexes, MINI_METER_BLOCKS, compressorBlocks, compressorChannels,
  compressorRecordSize, compressorWrite, configurationBlockCount,
  crossoverBlocks, crossoverLinkAddresses, crossoverRecordSize, crossoverWrite, decodeActivePresetName,
  compactCrossoverBlocks, compactCrossoverLinkAddresses, compactScalarBlocks,
  compactScalarOperation, COMPACT_OUTPUT_DYNAMICS_SIZE, decodeCompactScalars, decodeTestTone, decodeTestToneWords,
  type CompactScalar, decodeChannelSettings, decodeChannelTiming, decodeCompressorRecord, decodeCrossoverPair, decodeFirGeneratorRecord,
  decodeFirMode, decodeFirWindow, decodeGateRecord, DSP408_V0104P,
  decodeLimiterRecord, decodeMatrixRow, decodeMeters, decodeName, decodePeqRecord, delayWrite, encodeCompressorRecord,
  encodeCrossoverTarget, encodeFirGeneratorTarget, expectedCompactPeqState, encodeFirMode, encodeGateRecord, encodeLimiterRecord, encodePeqTarget,
  encodePresetName, FIR_EXPORT_TAPS, FIR_GENERATOR_RECORD_SIZE, FIR408_V0115P, FIR_WINDOW_TAPS,
  firFilenameLocation, firGeneratorBlocks, firGeneratorWrite,
  firModeLocation, firWindowRequest, gainAddress, gainWrite,
  gateBlocks, gateChannels, GATE_RECORD_SIZE,
  identifyFirmware, isAck, isCompactClassicFirmware, isFirWindowReply, isMeterOnlyFirmware, isMiniFirmware, isPresetNameAck, isReply, isUnlinkedChannel, limiterBlocks,
  limiterRecordSize, matrixBlocks, matrixGainWrite, matrixOutputIndices,
  matrixRouteWrite, muteWrite,
  parameterBlock, peqBandCount, peqBlocks, expectedPeqBlocks, peqWrite, polarityWrite, presetRecallRequest, presetSlotCount,
  presetStoreRequest, readActivePresetName, readActivePresetSlot, readBlockReply, readBlockRequest,
  readChannelLinkGroups, readChannelNameRecord,
  readCompactOutputDynamicsRecord, readCompactPeqState, readCompressorRecord, readCrossoverRecord, readFirGeneratorRecord, readGateRecord, readLimiterRecord, readLinkWords, readMatrixRecord,
  readPeqRecord, readPresetAvailability,
  readPresetDirectoryName, requestCommand, requiredBlocks, requiredUsbBlocks, sameCrossoverCompanion, supportsCompactCrossover, supportsCompactMatrix, supportsCompactPeq, supportsCompactScalars,
  testToneBlock, testToneSineFrequency, timingLocation, trimNamePadding, validLinkBank, type MatrixChange, type TestToneFirmware, type TimingField,
} from './protocol.js';
import { ResponseTimeout, TcpTransport } from './transport.js';
import { isUsbDevicePath, UsbTransport } from './usb-transport.js';
import type {
  ActivePreset, ChannelLinkEditPlan, ChannelLinkGroup, ChannelLinkOperation, ChannelNameEditResult, ChannelState, CompressorEditResult, CompressorState,
  CompressorValues, ConnectionTarget, CrossoverEditResult, CrossoverPass, CrossoverState,
  DspTransport, Firmware, FirBackup, FirGeneratorEditResult, FirGeneratorState, FirGeneratorValues, FirMode, FirModeEditResult,
  GateEditResult, GateState, GateValues,
  LimiterEditResult, LimiterState, LimiterValues,
  MatrixEditResult, MatrixRow, MiniInputFlags,
  PeqBand, PeqEditResult, PeqValues,
  PresetChangeResult, PresetDirectory, PresetSlot, ReviewedActivePreset, Snapshot, TestToneSource, TestToneState, TransportKind,
} from './types.js';

const CHANNELS = ['InA', 'InB', 'InC', 'InD', 'Out1', 'Out2', 'Out3', 'Out4', 'Out5', 'Out6', 'Out7', 'Out8'];
const FIRST_OUTPUT = 4;
const FIR_WINDOWS = [0, 157, 315, 472, 630, 708, 787, 866, 945, 1024, 1102, 1181];
const FIR_EXPORT_FIRST_TAPS = new Map([[0, 0], [1, 2048], [11, 15360]]);
const FIR_EXPORT_TIMEOUT = 10_000;
const REQUEST_TIMEOUT = 1_200;
const PRESET_ACK_TIMEOUT = 10_000;
const LINK_ACK_TIMEOUT = 10_000;
const FACTORY_PRESET_NAME = Buffer.from('Default Preset', 'ascii');
const PRESET_STORE_ERROR = 'The preset save could not be verified. Reconnect and check the preset directory.';
const PRESET_READBACK_ERROR =
  'The DSP acknowledged the preset recall, but the new configuration could not be verified. Reconnect and check the active preset.';
const STARTUP_READ_TIMEOUT = 500;
const MAX_CONSECUTIVE_STARTUP_TIMEOUTS = 3;
const MAX_CONFIGURATION_PASSES = 3;
const METER_INTERVAL = 200;
type CompactControl = 'mini' | 'crossover' | 'scalar' | 'peq' | 'matrix' | 'dynamics' | 'testTone' | 'links' | 'presets';
type DynamicsParameter = 'input gates' | 'compressors' | 'output limiters';

type Session = {
  abort: AbortController;
  kind: TransportKind;
  transport: DspTransport | null;
  firmware: Firmware | null;
  blocks: Map<number, Uint8Array>;
  channelNames: (Buffer | null)[];
  timing: ReturnType<typeof decodeChannelTiming>[];
  crossovers: (CrossoverState | null)[];
  linkGroups?: (ChannelLinkGroup | null)[];
  linkEditEndpoint?: string;
  linkPreview?: ChannelLinkEditPlan;
  linkRecovery?: ChannelLinkEditPlan;
  firModes: (FirMode | null | undefined)[];
  activePreset: ActivePreset | null;
  testTone: TestToneState | null;
  meters: ReturnType<typeof decodeMeters>;
  miniInput?: MiniInputFlags;
  miniChannels?: MiniChannelReadback[];
  awaitingFreshMeters: boolean;
  presetChange: 'recall' | 'store' | null;
  queue: Promise<void>;
  timer: ReturnType<typeof setTimeout> | null;
};

type ReadySession = Session & { transport: DspTransport; firmware: Firmware };
type LanSession = ReadySession & { transport: TcpTransport };
type LinkEditSession = ReadySession & { linkEditEndpoint: string };
type TestToneSession = ReadySession & { firmware: TestToneFirmware };
type TestToneWriteSession = LanSession & { firmware: Exclude<TestToneFirmware, typeof DSP408_V0104P> };

type UsbOpener = (path: string, signal: AbortSignal) => Promise<DspTransport>;

const CHANGE_MISMATCH = 'The readback differs. The display shows the value returned by the DSP.';

function emptyChannel(name: string, index: number): ChannelState {
  return {
    index, name, label: null, gainDb: null, muted: null, delayMs: null, polarityInverted: null,
    gainWritable: false, muteWritable: false, delayWritable: false, polarityWritable: false, crossover: null,
    levelDb: null, editorLevelDb: null, clip: null, limiter: null,
  };
}

function offline(phase: Snapshot['phase'], message: string | null = null,
  transport: TransportKind | null = null): Snapshot {
  return {
    phase, firmware: null, activePreset: null, testTone: null, transport,
    channels: CHANNELS.map(emptyChannel), message, awaitingFreshMeters: false,
  };
}

export function validateTarget(target: ConnectionTarget): ConnectionTarget {
  if (target?.transport === 'usb') {
    if (typeof target.devicePath !== 'string' || !isUsbDevicePath(target.devicePath)) {
      throw new Error('The selected USB device is unavailable.');
    }
    return { transport: 'usb', devicePath: target.devicePath };
  }
  if (!target || typeof target.host !== 'string') throw new Error('Enter an IP address or hostname.');
  const host = target.host.trim();
  const validHostname = host.length <= 253 &&
    host.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));
  if (!isIP(host) && !validHostname) throw new Error('The address is invalid.');
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
    throw new Error('The port must be between 1 and 65535.');
  }
  return { transport: 'tcp', host, port: target.port };
}

function permitsWrite(session: ReadySession, index: number, parameter: 'gain' | 'mute'): boolean {
  return session.kind === 'tcp' ||
    (parameter === 'gain' && session.transport.usbGainWritable === true &&
      session.linkGroups?.every(Boolean) === true && session.linkGroups[index]?.members.length === 1);
}

function permitsFilterWrite(session: Session, firmware: Firmware): boolean {
  return session.kind === 'tcp' ? firmware !== DSP408_V0104P :
    firmware === 'FIR408 V0113P' && session.transport?.usbProcessingWritable === true;
}

function permitsDynamicsWrite(session: ReadySession, index: number): boolean {
  if (session.kind === 'usb') return !!session.transport.usbProcessingWritable && session.linkGroups?.[index]?.members.length === 1;
  return session.kind === 'tcp' && session.firmware !== DSP408_V0104P;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describePreset(slot: number, occupied: boolean, name: Buffer): PresetSlot {
  return { slot, name: occupied ? decodeName(name) : null, occupied, revision: name.toString('hex') };
}

function isPresetRevision(revision: unknown): revision is string {
  return typeof revision === 'string' && /^[0-9a-f]{28}$/.test(revision);
}

function checkDynamicsRevision(revision: string, size: number, setting: 'gate' | 'compressor' | 'limiter'): void {
  if (typeof revision !== 'string' || revision.length !== size * 2 || !/^[0-9a-f]+$/.test(revision)) {
    throw new Error(`Read the ${setting} before changing it.`);
  }
}

const STALE_SCALAR = 'The channel settings changed. Review the stored values before applying.';

export class DesktopController {
  private live: Session | null = null;
  private state = offline('disconnected');

  constructor(private readonly openUsb: UsbOpener = UsbTransport.connect) {}

  getSnapshot(): Snapshot {
    return this.state;
  }

  async connect(rawTarget: ConnectionTarget, savedLinkPlans?: readonly ChannelLinkEditPlan[]): Promise<Snapshot> {
    const target = validateTarget(rawTarget);
    this.release();
    const kind = target.transport ?? 'tcp';
    this.state = offline('connecting', null, kind);
    const session: Session = {
      abort: new AbortController(), kind, transport: null, firmware: null,
      blocks: new Map(), channelNames: [], timing: [], crossovers: [], firModes: [], activePreset: null, testTone: null,
      meters: [], awaitingFreshMeters: false, presetChange: null,
      queue: Promise.resolve(), timer: null,
      linkEditEndpoint: target.transport === 'usb' ? undefined : linkEditEndpoint(target),
    };
    this.live = session;

    try {
      const transport = target.transport === 'usb'
        ? await this.openUsb(target.devicePath, session.abort.signal)
        : await TcpTransport.connect(target, session.abort.signal);
      if (this.live !== session) {
        transport.close();
        throw new Error('The connection was cancelled.');
      }
      session.transport = transport;
      const firmware = await this.initialize(transport, session, savedLinkPlans);
      session.firmware = firmware;
      const ready = session as ReadySession;
      await this.readMeters(ready);
      this.assertActive(ready);
      this.updateSnapshot(ready, null);
      this.scheduleMeters(ready);
      return this.state;
    } catch (error) {
      if (this.live === session) this.fail(session, message(error));
      throw error;
    }
  }

  disconnect(): Snapshot {
    this.release();
    this.state = offline('disconnected');
    return this.state;
  }

  async setGain(index: number, value: number, baseline?: number): Promise<Snapshot> {
    const session = this.readySession(true, 'scalar');
    if (supportsCompactScalars(session.firmware)) return this.applyCompactScalar(session, index, 'gain', value, baseline);
    const command = gainWrite(session.firmware, index, value);
    if (session.kind === 'usb') {
      if (!session.transport.usbGainWritable) throw new Error('This setting is read-only over USB.');
      // Capture the displayed gain before queueing so simultaneous edits cannot share a revision.
      return this.applyUsbGain(session, index, command.payload, baseline ?? this.state.channels[index].gainDb);
    }
    return this.apply(session, index, 'gain', command.payload, command.normalized, baseline);
  }

  async setMute(index: number, value: boolean, baseline?: boolean): Promise<Snapshot> {
    const session = this.readySession(true, 'scalar');
    if (supportsCompactScalars(session.firmware)) return this.applyCompactScalar(session, index, 'mute', value, baseline);
    return this.apply(session, index, 'mute', muteWrite(session.firmware, index, value), value, baseline);
  }

  async setDelay(index: number, value: number, baseline?: number): Promise<Snapshot> {
    const session = this.lanSession(true, 'scalar');
    if (supportsCompactScalars(session.firmware)) return this.applyCompactScalar(session, index, 'delay', value, baseline);
    const command = delayWrite(index, value);
    return this.applyTiming(session, index, 'delayMs', command.payload, command.raw, baseline);
  }

  async setPolarity(index: number, value: boolean, baseline?: boolean): Promise<Snapshot> {
    const session = this.lanSession();
    const command = polarityWrite(index, value);
    return this.applyTiming(session, index, 'polarityInverted', command.payload, command.raw, baseline);
  }

  async setChannelName(index: number, name: string, expectedRevision: string): Promise<ChannelNameEditResult> {
    const session = this.lanSession();
    if (typeof expectedRevision !== 'string' || expectedRevision.length !== CHANNEL_LABEL_SIZE * 2 ||
        !/^[0-9a-f]+$/.test(expectedRevision)) {
      throw new Error('Read the channel name before changing it.');
    }
    const { payload, target } = channelNameWrite(index, name);
    const blocks = channelNameBlocks(session.firmware, index);
    return this.enqueue(session, async () => {
      const readCurrent = async () => {
        const data = await this.readConfigurationBlocks(session, blocks);
        const record = readChannelNameRecord(session.firmware, index, data);
        if (!record) throw new Error('Invalid DSP channel name readback.');
        return record;
      };
      const before = await this.readStoredConfiguration(session, 'channel name', readCurrent);
      if (before.toString('hex') !== expectedRevision) {
        session.channelNames[index] = before;
        this.updateSnapshot(session, 'The channel name changed. Review the current value before applying.');
        return { status: 'stale', snapshot: this.state };
      }
      const actual = await this.writeAndReadBack(session, payload, readCurrent);
      session.channelNames[index] = actual;
      const verified = actual.equals(target);
      this.updateSnapshot(session, verified ? null : CHANGE_MISMATCH);
      return { status: verified ? 'verified' : 'mismatch', snapshot: this.state };
    });
  }

  async setFirMode(index: number, mode: FirMode, expectedMode: FirMode): Promise<FirModeEditResult> {
    const session = this.filterEditSession();
    const location = firModeLocation(session.firmware, index);
    if (!location) throw new Error('FIR/IIR mode is only available for FIR408 V0113P outputs.');
    const target = encodeFirMode(mode);
    const expected = encodeFirMode(expectedMode);
    const payload = requestCommand(0x4c, [index, target]);

    const usb = session.kind === 'usb';
    const activate = usb && mode === 'fir';
    const blocks = activate ? Array.from({ length: configurationBlockCount(session.firmware) }, (_, i) => i) :
      [...new Set([location.block, ...(usb ? channelLinkBlocks(session.firmware) : [])])];

    return this.enqueue(session, async () => {
      const readCurrent = async () => {
        const data = await this.readConfigurationBlocks(session, blocks);
        const raw = data.get(location.block)![location.offset];
        const masks = usb ? linkMasks(session.firmware, data) : [];
        let taps = 0;
        if (activate) {
          const image = Buffer.concat([...data.values()]);
          image[location.block * BLOCK_SIZE + location.offset] = target;
          taps = activeFirTaps(masks, image);
        }
        return { raw, masks, taps };
      };
      const before = await this.readStoredConfiguration(session, 'FIR/IIR mode', readCurrent);
      if (before.raw !== expected) {
        session.firModes[index] = decodeFirMode(before.raw);
        this.updateSnapshot(session, 'The FIR/IIR mode changed. Review the current value before applying.');
        return { status: 'stale', snapshot: this.state };
      }
      if (usb && (!isUnlinkedChannel(before.masks.slice(FIRST_OUTPUT), index) ||
          (activate && !validLinkBank(before.masks.slice(0, FIRST_OUTPUT))))) {
        throw new Error('Linked channels or invalid link settings prevent this edit.');
      }
      if (before.taps > FIR_TAP_LIMIT) throw new Error('The selected signal path would exceed 4096 FIR taps.');
      const actual = await this.writeAndReadBack(session, payload, async () => {
        const after = await readCurrent();
        if (usb && (after.raw !== target || !sameMasks(before.masks, after.masks) || after.taps > FIR_TAP_LIMIT)) {
          throw new Error('The FIR/IIR mode, channel links or tap budget could not be verified.');
        }
        return after.raw;
      });
      session.firModes[index] = decodeFirMode(actual);
      const verified = actual === target;
      this.updateSnapshot(session, verified ? null : CHANGE_MISMATCH);
      return { status: verified ? 'verified' : 'mismatch', snapshot: this.state };
    });
  }

  async getFirGenerators(): Promise<(FirGeneratorState | null)[]> {
    const session = this.firGeneratorSession(false);
    const blocks = firGeneratorBlocks();
    return this.enqueue(session, async () => {
      const data = await this.readStoredConfiguration(session, 'FIR generator settings',
        () => this.readConfigurationBlocks(session, blocks));
      return CHANNELS.slice(FIRST_OUTPUT).map((_, output) => {
        const index = output + FIRST_OUTPUT;
        return decodeFirGeneratorRecord(index, readFirGeneratorRecord(index, data), session.kind === 'tcp');
      });
    });
  }

  async readFirCoefficients(index: number): Promise<number[]> {
    const backup = await this.readFir(index, false);
    if (!backup) throw new Error('No readable FIR coefficients were reported for this channel.');
    return backup.coefficients;
  }

  readFirBackup(index: number): Promise<FirBackup | null> {
    return this.readFir(index, true);
  }

  private async readFir(index: number, includeName: boolean): Promise<FirBackup | null> {
    const session = this.lanSession();
    if (session.firmware !== 'FIR408 V0113P') throw new Error('FIR coefficient export is only available on FIR408 V0113P.');
    const firstTap = FIR_EXPORT_FIRST_TAPS.get(index);
    if (firstTap === undefined) throw new Error('FIR coefficient export is available for InA, InB, and Out8.');

    return this.enqueue(session, async () => {
      const deadline = performance.now() + FIR_EXPORT_TIMEOUT;
      const coefficients: number[] = [];
      while (coefficients.length < FIR_EXPORT_TAPS) {
        const position = firstTap + coefficients.length;
        const window = Math.floor(position / FIR_WINDOW_TAPS);
        const firstSlot = position % FIR_WINDOW_TAPS;
        const tapCount = Math.min(FIR_WINDOW_TAPS - firstSlot, FIR_EXPORT_TAPS - coefficients.length);
        const reply = await this.readStoredConfiguration(session, 'FIR coefficients', async () => {
          const remaining = Math.floor(deadline - performance.now());
          if (remaining < 1) throw new Error('FIR coefficient read deadline expired.');
          const response = await session.transport.request(firWindowRequest(window),
            value => isFirWindowReply(value, window), Math.min(REQUEST_TIMEOUT, remaining));
          if (performance.now() >= deadline) throw new Error('FIR coefficient read deadline expired.');
          return response;
        });
        const samples = decodeFirWindow(reply, firstSlot, tapCount, index === 0);
        if (samples === 'empty' && coefficients.length === 0) return null;
        if (!samples || samples === 'empty') throw new Error('The FIR coefficient readback is incomplete or invalid.');
        coefficients.push(...samples);
      }
      let name = '';
      if (includeName) {
        const location = firFilenameLocation(index);
        const record = await this.readStoredConfiguration(session, 'FIR filename', async () => {
          const bytes = location.record(await this.readConfigurationBlocks(session, location.blocks));
          if (!bytes) throw new Error('Invalid DSP FIR filename readback.');
          return bytes;
        });
        name = decodeName(record) ?? '';
      }
      return { firmware: session.firmware, channel: CHANNELS[index], name, coefficients };
    });
  }

  async setFirGenerator(index: number, values: FirGeneratorValues, expectedRevision: string): Promise<FirGeneratorEditResult> {
    const session = this.firGeneratorSession(true);
    if (!canWriteFirGenerator(index)) throw new Error('The FIR generator can be configured for Out1, Out2, and Out8.');
    if (typeof expectedRevision !== 'string' || expectedRevision.length !== FIR_GENERATOR_RECORD_SIZE * 2 ||
        !/^[0-9a-f]+$/.test(expectedRevision)) {
      throw new Error('Read the FIR generator before changing it.');
    }
    const target = encodeFirGeneratorTarget(values);
    const requested = { ...values };
    const blocks = firGeneratorBlocks(index);
    return this.enqueue(session, async () => {
      const readCurrent = async () => {
        const data = await this.readConfigurationBlocks(session, blocks);
        const record = readFirGeneratorRecord(index, data);
        if (!record) throw new Error('Invalid DSP FIR generator readback.');
        return record;
      };
      const before = await this.readStoredConfiguration(session, 'FIR generator settings', readCurrent);
      const observed = decodeFirGeneratorRecord(index, before, true);
      if (before.toString('hex') !== expectedRevision) return { status: 'stale', generator: observed };
      if (!observed?.writable) throw new Error('The stored FIR generator settings are unavailable or read-only.');

      const { payload, expected } = firGeneratorWrite(index, before, target, observed, requested);
      const actual = await this.writeAndReadBack(session, payload, readCurrent);
      return {
        status: actual.equals(expected) ? 'verified' : 'mismatch',
        generator: decodeFirGeneratorRecord(index, actual, true),
      };
    });
  }

  async setCrossover(
    index: number, pass: CrossoverPass, frequencyHz: number, mode: string, revision: string,
  ): Promise<CrossoverEditResult> {
    const session = this.filterEditSession('crossover');
    if (pass !== 'hp' && pass !== 'lp') throw new RangeError('Invalid crossover pass.');
    if (typeof revision !== 'string' || revision.length !== crossoverRecordSize(session.firmware) * 2 ||
        !/^[0-9a-f]+$/.test(revision)) {
      throw new Error('The crossover must be read before changing it.');
    }
    const baseline = Buffer.from(revision, 'hex');
    const linkAddresses = crossoverLinkAddresses(session.firmware, index);
    const blocks = [...new Set([...crossoverBlocks(session.firmware, index),
      ...linkAddresses.map(address => Math.floor(address / BLOCK_SIZE))])];
    const target = encodeCrossoverTarget(frequencyHz, mode);
    return this.enqueue(session, async (): Promise<CrossoverEditResult> => {
      const readCurrent = () => this.readCrossoverPair(session, index, blocks, linkAddresses);
      let before;
      try {
        before = await readCurrent();
        this.assertActive(session);
      } catch (error) {
        const text = 'The crossover could not be read. Reconnect and check the stored values.';
        this.fail(session, text);
        throw new Error(text, { cause: error });
      }

      const observed = decodeCrossoverPair(before.record);
      if (!before.record.equals(baseline)) {
        session.crossovers[index] = observed;
        this.updateSnapshot(session, 'The crossover changed. Review the current values before applying.');
        return { status: 'stale', companionUnchanged: sameCrossoverCompanion(baseline, before.record, pass), snapshot: this.state };
      }
      if (!observed) throw new Error('No reliable starting value is available for this channel.');

      const compact = supportsCompactCrossover(session.firmware);
      if (linkAddresses.length && !isUnlinkedChannel(before.links, index)) {
        this.updateSnapshot(session, null);
        throw new Error('Linked channels or invalid link settings prevent crossover edits.');
      }
      const selector = compact && index >= FIRST_OUTPUT ? index - 2 : index;
      const change = crossoverWrite(selector, pass, before.record, target);
      const actual = await this.writeAndReadBack(session, change.payload, readCurrent);
      const verified = actual.record.equals(change.expected);
      const linksChanged = before.links.some((word, i) => word !== actual.links[i]);
      if (linksChanged || ((compact || session.kind === 'usb') && !verified)) {
        const text = 'The crossover change could not be verified. Reconnect and check the stored values.';
        this.fail(session, text);
        throw new Error(text);
      }
      session.crossovers[index] = decodeCrossoverPair(actual.record);
      this.updateSnapshot(session, verified ? null : CHANGE_MISMATCH);
      return {
        status: verified ? 'verified' : 'mismatch',
        companionUnchanged: sameCrossoverCompanion(change.expected, actual.record, pass),
        snapshot: this.state,
      };
    });
  }

  async planChannelLinkEdit(operation: ChannelLinkOperation, channels: readonly number[]): Promise<ChannelLinkEditPlan> {
    const session = this.linkEditSession(false);
    return this.enqueue(session, async () => {
      session.linkPreview = undefined;
      const { blocks, bytes, slot } = await this.readLinkConfiguration(session);
      const beforeMasks = linkMasks(session.firmware, blocks);
      const edit = buildLinkEdit(session.firmware, operation, channels, beforeMasks);
      const plan: ChannelLinkEditPlan = {
        operation, channels: edit.channels, members: edit.members, beforeMasks,
        firmware: session.firmware, endpoint: session.linkEditEndpoint, activeSlot: slot,
        configHash: configurationHash(bytes), recoverySignature: linkRecoverySignature(edit, session.firmware, bytes),
        firTaps: verifyLinkFirBudget(edit, session.firmware, bytes),
      };
      session.linkRecovery = undefined;
      session.linkPreview = structuredClone(plan);
      this.updateSnapshot(session, this.state.message);
      return plan;
    });
  }

  async applyChannelLinkEdit(plan: ChannelLinkEditPlan, resume: boolean): Promise<Snapshot> {
    const session = this.linkEditSession(true);
    return this.enqueue(session, async () => {
      const approved = resume === true ? session.linkRecovery : session.linkPreview;
      if (typeof resume !== 'boolean' || !approved || !isDeepStrictEqual(approved, plan)) {
        throw new Error(resume ? 'Reconnect with the matching saved link plan.' : 'Review the link change before applying it.');
      }
      const { firmware } = session;
      const edit = buildLinkEdit(firmware, plan.operation, plan.channels, plan.beforeMasks);
      const before = await this.readLinkConfiguration(session);
      let step = resume ? linkEditProgress(edit, linkMasks(firmware, before.blocks)) : 0;
      const matchesConfiguration = ({ slot, bytes }: typeof before) => slot === plan.activeSlot &&
        linkRecoverySignature(edit, firmware, bytes) === plan.recoverySignature &&
        (step !== 0 || configurationHash(bytes) === plan.configHash);
      if (!matchesConfiguration(before)) throw new Error('The active settings or preset changed since the link plan was reviewed.');
      verifyLinkFirBudget(edit, firmware, before.bytes);

      session.linkPreview = undefined;
      try {
        for (const { selector, mask } of edit.rows.slice(step)) {
          await this.checkLinkPreset(session, plan.activeSlot);
          await this.sendLinkCommand(session, requestCommand(0x3b, [selector, mask]));
          const actual = linkMasks(firmware, await this.readConfigurationBlocks(session, channelLinkBlocks(firmware)));
          if (!sameMasks(masksAfter(edit, ++step), actual)) {
            throw new Error('The DSP did not confirm the expected link row.');
          }
        }
        await this.checkLinkPreset(session, plan.activeSlot);
        await this.sendLinkCommand(session, requestCommand(0x12));
        const after = await this.readLinkConfiguration(session);
        if (!matchesConfiguration(after) || !sameMasks(masksAfter(edit, step), linkMasks(firmware, after.blocks))) {
          throw new Error('The completed settings do not match the link plan.');
        }
        this.installLinkConfiguration(session, after.blocks, after.slot);
        session.linkRecovery = undefined;
        this.publishPresetChange(session);
        return this.state;
      } catch (error) {
        const text = 'Link change could not be verified. Reconnect and apply the saved plan.';
        this.fail(session, text);
        throw new Error(text, { cause: error });
      }
    });
  }

  private async readLinkConfiguration(session: LinkEditSession) {
    const slot = await this.readPresetSelector(session);
    const indices = Array.from({ length: configurationBlockCount(session.firmware) }, (_, index) => index);
    const blocks = await this.readConfigurationBlocks(session, indices);
    await this.checkLinkPreset(session, slot);
    return { slot, blocks, bytes: Buffer.concat([...blocks.values()]) };
  }

  private async checkLinkPreset(session: LinkEditSession, slot: number): Promise<void> {
    this.assertActive(session);
    if (await this.readPresetSelector(session) !== slot) throw new Error('The active preset changed during the link settings read.');
    this.assertActive(session);
  }

  private async sendLinkCommand(session: LinkEditSession, command: Buffer): Promise<void> {
    if (session.transport instanceof TcpTransport) await session.transport.discardBufferedReplies();
    this.assertActive(session);
    const ack = await session.transport.request(command, reply => isReply(reply, 0x01), LINK_ACK_TIMEOUT);
    if (!isAck(ack)) throw new Error('Invalid DSP link acknowledgment.');
  }

  private installLinkConfiguration(session: LinkEditSession, blocks: Map<number, Uint8Array>, slot: number): void {
    const { firmware } = session;
    if (firmware === 'DSP408 V0104') {
      this.installLanConfiguration(session, firmware, blocks, slot);
    } else if (isMiniFirmware(firmware)) {
      this.installMiniPresetConfiguration(session, blocks, slot);
    } else {
      session.blocks = blocks;
      session.linkGroups = readChannelLinkGroups(firmware, blocks);
      if (firmware !== FIR408_V0115P) this.loadCrossovers(session, firmware, blocks);
    }
  }

  async getPresets(): Promise<PresetDirectory> {
    const session = this.presetSession(false);
    const mini = isMiniFirmware(session.firmware);
    return this.enqueue(session, async () => {
      const { slots, active, changed } = await this.readStoredConfiguration(session, 'preset directory', async () => {
        const slot = await this.readPresetSelector(session);
        const rawName = await this.readWorkingPresetName(session);
        const occupancy = await this.readPresetOccupancy(session);
        const slots = [describePreset(0, true, FACTORY_PRESET_NAME)];
        for (const [index, flag] of occupancy.entries()) {
          const name = await this.readPresetName(session, index);
          const entry = describePreset(index + 1, flag === 0xff, name);
          slots.push(mini ? { ...entry, name: miniName(name, true).trimEnd() } : entry);
        }
        const finalName = await this.readWorkingPresetName(session);
        const finalSlot = await this.readPresetSelector(session);
        const name = mini ? miniName(rawName).trimEnd() : decodeName(rawName);
        return {
          slots, active: { slot, name, revision: rawName.toString('hex') },
          changed: slot !== finalSlot || !rawName.equals(finalName),
        };
      });
      this.assertActive(session);
      if (changed) throw new Error('The active preset changed during the directory read. Read the preset directory again.');
      if (session.kind === 'usb') {
        session.activePreset = { slot: active.slot, name: active.name };
        this.updateSnapshot(session, this.state.message);
      }
      return { active, slots };
    });
  }

  async recallPreset(slot: number, expectedRevision: string, reviewedActive?: ReviewedActivePreset): Promise<PresetChangeResult> {
    const session = this.presetSession(true, reviewedActive);
    const payload = presetRecallRequest(session.firmware, slot);
    if (!isPresetRevision(expectedRevision)) throw new Error('Read the preset slot before recalling it.');

    return this.runPresetChange(session, 'recall', async () => {
      const { current, matches } = await this.checkPresetBeforeWrite(session, slot, expectedRevision, true, reviewedActive);
      if (!matches) {
        return { status: 'stale', slot: current, snapshot: this.state };
      }

      const expectedName = Buffer.from(current.revision, 'hex');
      const blocks = await this.writeAndReadBack(session, payload,
        () => this.readRecalledConfiguration(session, slot, expectedName), PRESET_ACK_TIMEOUT, PRESET_READBACK_ERROR);

      this.assertActive(session);
      if (session.kind === 'usb' && isMeterOnlyFirmware(session.firmware)) {
        if (isMiniFirmware(session.firmware)) this.installMiniPresetConfiguration(session, blocks, slot);
        else {
          session.blocks = blocks;
          session.linkGroups = readChannelLinkGroups(session.firmware, blocks);
          if (session.firmware !== FIR408_V0115P) this.loadCrossovers(session, session.firmware, blocks);
          session.activePreset = { slot, name: decodeActivePresetName(blocks) };
        }
      } else this.installLanConfiguration(session, session.firmware, blocks, slot);
      this.publishPresetChange(session);
      return { status: 'verified', slot: current, snapshot: this.state };
    });
  }

  async storePreset(
    slot: number, name: string, expectedRevision: string, overwrite: boolean, reviewedActive?: ReviewedActivePreset,
  ): Promise<PresetChangeResult> {
    const session = this.presetSession(true, reviewedActive);
    const storeRequest = presetStoreRequest(session.firmware, slot);
    const paddedName = encodePresetName(name);
    if (!isPresetRevision(expectedRevision)) throw new Error('Read the preset slot before saving it.');
    if (typeof overwrite !== 'boolean') throw new Error('Explicit preset overwrite approval is required.');

    return this.runPresetChange(session, 'store', async () => {
      const { current, matches } = await this.checkPresetBeforeWrite(session, slot, expectedRevision, overwrite, reviewedActive);
      if (!matches) return { status: 'stale', slot: current, snapshot: this.state };

      try {
        const { saved, active } = await this.writeAndVerifyPresetStore(session, storeRequest, paddedName, current, reviewedActive);
        this.assertActive(session);
        session.activePreset = active;
        this.publishPresetChange(session);
        return { status: 'verified', slot: saved, snapshot: this.state };
      } catch (error) {
        this.fail(session, PRESET_STORE_ERROR);
        throw new Error(PRESET_STORE_ERROR, { cause: error });
      }
    });
  }

  async getMiniSettings(): Promise<Snapshot> {
    const session = this.readySession(false, 'mini');
    if (!isMiniFirmware(session.firmware) || session.kind !== 'usb') throw new Error('Mini settings require Mini USB firmware.');
    return this.enqueue(session, async () => {
      const indices = Array.from({ length: 10 }, (_, index) => index);
      const blocks = await this.readStoredConfiguration(session, 'Mini settings', () => this.readConfigurationBlocks(session, indices));
      this.installMiniSettings(session, blocks);
      this.updateSnapshot(session, this.state.message);
      return this.state;
    });
  }

  private installMiniPresetConfiguration(session: ReadySession, blocks: Map<number, Uint8Array>, slot: number): void {
    this.installMiniSettings(session, blocks);
    session.activePreset = { slot, name: miniName(readActivePresetName(blocks)!).trimEnd() };
  }

  private installMiniSettings(session: ReadySession, blocks: Map<number, Uint8Array>): void {
    const settings = decodeMiniSettings(Buffer.concat([...blocks.values()]));
    session.blocks = blocks;
    session.miniChannels = settings.channels;
    session.linkGroups = readChannelLinkGroups(session.firmware, blocks);
    session.testTone = settings.testTone;
  }

  async getTestTone(): Promise<Snapshot> {
    if (isMiniFirmware(this.live?.firmware ?? null)) {
      const session = this.readySession(false, 'mini');
      return this.enqueue(session, async () => {
        const data = await this.readStoredConfiguration(session, 'test tone', () => this.readBlock(session.transport, session.firmware, 8));
        session.testTone = decodeTestToneWords(data, 20);
        this.updateSnapshot(session, this.state.message);
        return this.state;
      });
    }
    const session = this.testToneSession(false);
    return this.enqueue(session, async () => {
      const actual = await this.readStoredConfiguration(session, 'test tone', () => this.readTestTone(session));
      this.assertActive(session);
      session.testTone = actual;
      this.updateSnapshot(session, this.state.message);
      return this.state;
    });
  }

  async setTestToneSource(source: TestToneSource, baseline?: readonly number[]): Promise<Snapshot> {
    if (!Number.isInteger(source) || source < 0 || source > 3) {
      throw new RangeError('Test-tone source must be an integer from 0 to 3.');
    }
    return this.applyTestTone(this.testToneSession(true), source, undefined, baseline);
  }

  async setTestToneSine(selector: number, baseline?: readonly number[]): Promise<Snapshot> {
    if (testToneSineFrequency(selector) === null) {
      throw new RangeError('Test-tone sine selector must be an integer from 0 to 30.');
    }
    return this.applyTestTone(this.testToneSession(true), 3, selector, baseline);
  }

  async getLimiters(): Promise<(LimiterState | null)[]> {
    const session = this.readySession(false, 'dynamics');
    const blocks = limiterBlocks(session.firmware);
    return this.enqueue(session, async () => {
      const data = await this.readStoredConfiguration(session, 'output limiters', () => this.readDynamicsBlocks(session, blocks));
      return matrixOutputIndices(session.firmware).map(index => {
        const record = readLimiterRecord(session.firmware, index, data);
        const revision = isCompactClassicFirmware(session.firmware)
          ? readCompactOutputDynamicsRecord(session.firmware, index, data) : record;
        return decodeLimiterRecord(session.firmware, index, record, permitsDynamicsWrite(session, index), revision);
      });
    });
  }

  async setLimiter(index: number, values: LimiterValues, expectedRevision: string): Promise<LimiterEditResult> {
    const session = this.processingSession('dynamics');
    const blocks = limiterBlocks(session.firmware, index);
    const compact = isCompactClassicFirmware(session.firmware);
    checkDynamicsRevision(expectedRevision, compact ? COMPACT_OUTPUT_DYNAMICS_SIZE : limiterRecordSize(session.firmware), 'limiter');
    const target = encodeLimiterRecord(session.firmware, values);
    if (compact) {
      const result = await this.applyCompactDynamics(session, 'output limiters', index, 0x3f, target, expectedRevision,
        blocks, COMPACT_OUTPUT_DYNAMICS_SIZE - target.length,
        (record, revision) => decodeLimiterRecord(session.firmware, index, record, true, revision));
      return { status: result.status, limiter: result.record };
    }
    const payload = requestCommand(0x3f, [index, ...target]);
    return this.enqueue(session, async () => {
      const readCurrent = async () => {
        const data = await this.readDynamicsBlocks(session, blocks);
        const record = readLimiterRecord(session.firmware, index, data);
        if (!record) throw new Error('Invalid DSP output limiter readback.');
        return record;
      };
      const before = await this.readStoredConfiguration(session, 'output limiters', readCurrent);
      const observed = decodeLimiterRecord(session.firmware, index, before, true);
      if (before.toString('hex') !== expectedRevision) return { status: 'stale', limiter: observed };
      if (!observed?.writable) throw new Error('The stored output limiter is unavailable or read-only.');

      const actual = await this.writeWithUsbLinkCheck(session, index, payload, readCurrent);
      return {
        status: actual.equals(target) ? 'verified' : 'mismatch',
        limiter: decodeLimiterRecord(session.firmware, index, actual, true),
      };
    });
  }

  async getGates(): Promise<(GateState | null)[]> {
    const session = this.readySession(false, 'dynamics');
    const blocks = gateBlocks(session.firmware);
    return this.enqueue(session, async () => {
      const data = await this.readStoredConfiguration(session, 'input gates', () => this.readConfigurationBlocks(session, blocks));
      return gateChannels(session.firmware).map(index =>
        decodeGateRecord(index, readGateRecord(session.firmware, index, data), permitsDynamicsWrite(session, index)));
    });
  }

  async setGate(index: number, values: GateValues, expectedRevision: string): Promise<GateEditResult> {
    const session = this.processingSession('dynamics');
    const blocks = gateBlocks(session.firmware, index);
    checkDynamicsRevision(expectedRevision, GATE_RECORD_SIZE, 'gate');
    const target = encodeGateRecord(values);
    if (isCompactClassicFirmware(session.firmware)) {
      const result = await this.applyCompactDynamics(session, 'input gates', index, 0x3e, target, expectedRevision,
        blocks, 0, record => decodeGateRecord(index, record, true));
      return { status: result.status, gate: result.record };
    }
    const payload = requestCommand(0x3e, [index, ...target]);
    return this.enqueue(session, async () => {
      const readCurrent = async () => {
        const data = await this.readConfigurationBlocks(session, blocks);
        const record = readGateRecord(session.firmware, index, data);
        if (!record) throw new Error('Invalid DSP input gate readback.');
        return record;
      };
      const before = await this.readStoredConfiguration(session, 'input gates', readCurrent);
      const observed = decodeGateRecord(index, before, true);
      if (before.toString('hex') !== expectedRevision) return { status: 'stale', gate: observed };
      if (!observed) throw new Error('The stored input gate is unavailable.');

      const actual = await this.writeWithUsbLinkCheck(session, index, payload, readCurrent);
      return {
        status: actual.equals(target) ? 'verified' : 'mismatch',
        gate: decodeGateRecord(index, actual, true),
      };
    });
  }

  async getCompressors(): Promise<(CompressorState | null)[]> {
    const session = this.readySession(false, 'dynamics');
    const channels = compressorChannels(session.firmware);
    const blocks = compressorBlocks(session.firmware, channels);
    return this.enqueue(session, async () => {
      const data = await this.readStoredConfiguration(session, 'compressors', () => this.readDynamicsBlocks(session, blocks));
      return channels.map(index => {
        const record = readCompressorRecord(session.firmware, index, data);
        const revision = isCompactClassicFirmware(session.firmware)
          ? readCompactOutputDynamicsRecord(session.firmware, index, data) : record;
        return decodeCompressorRecord(session.firmware, index, record, permitsDynamicsWrite(session, index), revision);
      });
    });
  }

  async setCompressor(index: number, values: CompressorValues, expectedRevision: string): Promise<CompressorEditResult> {
    const session = this.processingSession('dynamics');
    const blocks = compressorBlocks(session.firmware, [index]);
    const compact = isCompactClassicFirmware(session.firmware);
    checkDynamicsRevision(expectedRevision, compact ? COMPACT_OUTPUT_DYNAMICS_SIZE : compressorRecordSize(session.firmware), 'compressor');
    const target = encodeCompressorRecord(session.firmware, values);
    if (compact) {
      const result = await this.applyCompactDynamics(session, 'compressors', index, 0x30, target, expectedRevision,
        blocks, 0, (record, revision) => decodeCompressorRecord(session.firmware, index, record, true, revision));
      return { status: result.status, compressor: result.record };
    }
    const frequencyHz = values.frequencyHz;
    return this.enqueue(session, async () => {
      const readCurrent = async () => {
        const data = await this.readDynamicsBlocks(session, blocks);
        const record = readCompressorRecord(session.firmware, index, data);
        if (!record) throw new Error('Invalid DSP compressor readback.');
        return record;
      };
      const before = await this.readStoredConfiguration(session, 'compressors', readCurrent);
      const observed = decodeCompressorRecord(session.firmware, index, before, true);
      if (before.toString('hex') !== expectedRevision) return { status: 'stale', compressor: observed };
      if (!observed?.writable) throw new Error('The stored compressor is unavailable or read-only.');

      const { payload, expected } = compressorWrite(index, before, target, frequencyHz === observed.frequencyHz);
      const actual = await this.writeWithUsbLinkCheck(session, index, payload, readCurrent);
      return {
        status: actual.equals(expected) ? 'verified' : 'mismatch',
        compressor: decodeCompressorRecord(session.firmware, index, actual, true),
      };
    });
  }

  async getMatrix(): Promise<(MatrixRow | null)[]> {
    const session = this.readySession(false, 'matrix');
    const blocks = matrixBlocks(session.firmware);
    return this.enqueue(session, async () => {
      const data = await this.readStoredConfiguration(session, 'routing matrix', () => this.readConfigurationBlocks(session, blocks));
      return matrixOutputIndices(session.firmware).map(index =>
        decodeMatrixRow(index, readMatrixRecord(session.firmware, index, data)));
    });
  }

  async setRoute(index: number, mask: number, expectedRevision: string): Promise<MatrixEditResult> {
    const session = this.lanSession(true, 'matrix');
    return this.applyMatrix(session, index, expectedRevision, matrixRouteWrite(index, mask, session.firmware));
  }

  async setMatrixGain(index: number, input: number, db: number, expectedRevision: string): Promise<MatrixEditResult> {
    const session = this.lanSession(true, 'matrix');
    return this.applyMatrix(session, index, expectedRevision, matrixGainWrite(session.firmware, index, input, db));
  }

  async getPeq(index: number): Promise<(PeqBand | null)[]> {
    const session = this.readySession(false, 'peq');
    const blocks = peqBlocks(session.firmware, index);
    return this.enqueue(session, async () => {
      const data = await this.readStoredConfiguration(session, 'PEQ', () => this.readConfigurationBlocks(session, blocks));
      return Array.from({ length: peqBandCount(index) }, (_, band) =>
        decodePeqRecord(band, readPeqRecord(session.firmware, index, band, data)));
    });
  }

  async setPeq(index: number, band: number, values: PeqValues, expectedRevision: string): Promise<PeqEditResult> {
    const session = this.processingSession('peq');
    const firmware = session.firmware;
    const compact = supportsCompactPeq(firmware);
    if (!Number.isInteger(band)) throw new RangeError('Invalid PEQ band.');
    const links = channelLinkAddresses(firmware, index);
    const blocks = [...new Set([...peqBlocks(firmware, index, compact ? undefined : band),
      ...links.map(link => Math.floor(link / BLOCK_SIZE))])];
    const revisionPattern = compact ? /^[0-9a-f]{12}0[01]0[01]$/ : /^[0-9a-f]{12}0[01]$/;
    if (typeof expectedRevision !== 'string' || !revisionPattern.test(expectedRevision)) {
      throw new Error('Read the PEQ band before changing it.');
    }
    const target = encodePeqTarget(values);
    const requested = { ...values };
    return this.enqueue(session, async () => {
      const readCurrent = async () => {
        const data = await this.readConfigurationBlocks(session, blocks);
        const record = readPeqRecord(session.firmware, index, band, data);
        if (!record) throw new Error('Invalid DSP PEQ readback.');
        return { record, data };
      };
      const before = await this.readStoredConfiguration(session, 'PEQ', readCurrent);
      for (const [block, bytes] of before.data) session.blocks.set(block, bytes);
      session.linkGroups = readChannelLinkGroups(firmware, session.blocks);
      this.updateSnapshot(session, this.state.message);
      const observed = decodePeqRecord(band, before.record);
      if (before.record.toString('hex') !== expectedRevision) return { status: 'stale', band: observed };
      if (!observed) throw new Error('No reliable starting value is available for this PEQ band.');

      const selector = compact && index >= FIRST_OUTPUT ? index - 2 : index;
      const change = peqWrite(selector, observed, before.record, requested, target);
      const topology = readLinkWords(links, before.data);
      if (!isUnlinkedChannel(topology, index)) throw new Error('Linked channels or invalid link settings prevent PEQ edits.');
      let expectedChannel: Buffer | null = null;
      if (compact) {
        const previous = readCompactPeqState(firmware, index, before.data);
        if (!previous) throw new Error('No reliable starting value is available for this PEQ band.');
        expectedChannel = expectedCompactPeqState(previous, band, change.expected);
      }
      const actual = await this.writeAndReadBack(session, change.payload, readCurrent);
      const actualBand = decodePeqRecord(band, actual.record);
      const actualLinks = readLinkWords(links, actual.data);
      const sameSettings = compact
        ? readCompactPeqState(firmware, index, actual.data)?.equals(expectedChannel!)
        : [...expectedPeqBlocks(firmware, index, band, actual.record, before.data)]
          .every(([block, bytes]) => bytes.equals(actual.data.get(block)!));
      if (!actualBand || !sameSettings || topology.some((word, i) => word !== actualLinks[i])) {
        const message = 'The PEQ change could not be verified. Reconnect and check the stored values.';
        this.fail(session, message);
        throw new Error(message);
      }
      return { status: actual.record.subarray(0, change.expected.length).equals(change.expected) ? 'verified' : 'mismatch', band: actualBand };
    });
  }

  private async readPresetOccupancy(session: ReadySession): Promise<Buffer> {
    const reply = await session.transport.request(requestCommand(0x22), data => isReply(data, 0x22), REQUEST_TIMEOUT);
    return readPresetAvailability(reply, session.firmware);
  }

  private async readPresetName(session: ReadySession, index: number): Promise<Buffer> {
    const reply = await session.transport.request(requestCommand(0x29, [index]),
      data => isReply(data, 0x29) && (data.length === 4 || data[4] === index), REQUEST_TIMEOUT);
    return readPresetDirectoryName(reply, index);
  }

  private async readPresetSelector(session: ReadySession): Promise<number> {
    const reply = await session.transport.request(requestCommand(0x14), data => isReply(data, 0x14), REQUEST_TIMEOUT);
    return readActivePresetSlot(reply, session.firmware);
  }

  private async readWorkingPresetName(session: ReadySession): Promise<Buffer> {
    const name = readActivePresetName(await this.readConfigurationBlocks(session, [0]));
    if (!name) throw new Error('Missing active preset name field.');
    return name;
  }

  private async checkPresetBeforeWrite(
    session: ReadySession, slot: number, revision: string, occupied: boolean, active?: ReviewedActivePreset,
  ) {
    return this.readStoredConfiguration(session, 'preset directory', async () => {
      const current = slot === 0 ? describePreset(0, true, FACTORY_PRESET_NAME)
        : await this.readUserPresetSlot(session, slot);
      const matches = current.occupied === occupied && current.revision === revision &&
        await this.matchesReviewedActive(session, active);
      return { current, matches };
    });
  }

  private async matchesReviewedActive(
    session: ReadySession, reviewed: Pick<ReviewedActivePreset, 'slot' | 'revision'> | undefined, pendingName?: Buffer,
  ): Promise<boolean> {
    if (reviewed === undefined) return true;
    if (!reviewed || !Number.isInteger(reviewed.slot) || !isPresetRevision(reviewed.revision)) return false;
    if (await this.readPresetSelector(session) !== reviewed.slot) return false;
    const name = await this.readWorkingPresetName(session);
    const slot = await this.readPresetSelector(session);
    // Some devices apply the proposed live name before saving it to the destination slot.
    return slot === reviewed.slot && (name.toString('hex') === reviewed.revision ||
      (pendingName !== undefined && trimNamePadding(name).equals(trimNamePadding(pendingName))));
  }

  private async readUserPresetSlot(session: ReadySession, slot: number): Promise<PresetSlot> {
    const occupancy = await this.readPresetOccupancy(session);
    const name = await this.readPresetName(session, slot - 1);
    const entry = describePreset(slot, occupancy[slot - 1] === 0xff, name);
    return isMiniFirmware(session.firmware) ? { ...entry, name: miniName(name, true).trimEnd() } : entry;
  }

  private async writeAndVerifyPresetStore(
    session: ReadySession, storeRequest: Buffer, paddedName: Buffer, before: PresetSlot, reviewedActive?: ReviewedActivePreset,
  ): Promise<{ saved: PresetSlot; active: ActivePreset }> {
    const { transport, firmware } = session;
    const nameAck = await transport.request(requestCommand(0x26, [...paddedName]), reply => isReply(reply, 0x01), REQUEST_TIMEOUT);
    if (!isPresetNameAck(nameAck, firmware, paddedName, session.kind === 'usb')) throw new Error('Invalid DSP preset name acknowledgment.');
    if (!isAck(nameAck)) {
      // Naming applies to the working preset, before the destination is sent.
      const activeSlot = reviewedActive?.slot ?? await this.readPresetSelector(session);
      if (nameAck[4] !== activeSlot) throw new Error('The DSP acknowledged naming a different active preset.');
    }

    // The correlated directory read also separates the two writes' untagged ACKs.
    const afterName = await this.readUserPresetSlot(session, before.slot);
    const matchesActive = session.kind === 'usb'
      ? await this.matchesReviewedActive(session, { slot: reviewedActive!.slot, revision: paddedName.toString('hex') })
      : await this.matchesReviewedActive(session, reviewedActive, paddedName);
    if (afterName.occupied !== before.occupied || afterName.revision !== before.revision || !matchesActive) {
      throw new Error('The active preset or destination changed during the save.');
    }

    await transport.request(storeRequest, isAck, PRESET_ACK_TIMEOUT);
    if (transport instanceof TcpTransport) await transport.discardBufferedReplies();
    else if (await this.readPresetSelector(session) !== before.slot) throw new Error(PRESET_STORE_ERROR);
    await transport.request(requestCommand(0x12), isAck, REQUEST_TIMEOUT);
    const saved = await this.readUserPresetSlot(session, before.slot);
    const expected = trimNamePadding(paddedName);
    if (!saved.occupied || !trimNamePadding(Buffer.from(saved.revision, 'hex')).equals(expected)) {
      throw new Error('The saved preset directory entry differs from the requested name or is empty.');
    }

    const rawName = await this.readWorkingPresetName(session);
    const activeSlot = await this.readPresetSelector(session);
    const mini = isMiniFirmware(firmware);
    if ((session.kind === 'usb' || firmware === 'FIR408 V0113P') &&
        (activeSlot !== before.slot || !trimNamePadding(rawName).equals(expected))) {
      throw new Error('The active preset differs from the saved preset.');
    }
    if (mini) {
      const blocks = await this.readConfigurationBlocks(session, Array.from({ length: 10 }, (_, index) => index));
      const name = readActivePresetName(blocks);
      if (!name || !trimNamePadding(name).equals(expected) || await this.readPresetSelector(session) !== activeSlot) {
        throw new Error('The working configuration changed during the save readback.');
      }
      this.assertActive(session);
      this.installMiniPresetConfiguration(session, blocks, activeSlot);
      return { saved, active: { slot: activeSlot, name: miniName(name).trimEnd() } };
    }
    return { saved, active: { slot: activeSlot, name: decodeName(rawName) } };
  }

  private async runPresetChange(
    session: ReadySession, kind: 'recall' | 'store', operation: () => Promise<PresetChangeResult>,
  ): Promise<PresetChangeResult> {
    session.presetChange = kind;
    try {
      return await this.enqueue(session, operation);
    } finally {
      session.presetChange = null;
    }
  }

  private publishPresetChange(session: ReadySession): void {
    session.meters = [];
    session.awaitingFreshMeters = true;
    this.updateSnapshot(session, null);
  }

  private async readRecalledConfiguration(
    session: ReadySession, slot: number, expectedName: Buffer,
  ): Promise<Map<number, Uint8Array>> {
    const activeSlot = await this.readPresetSelector(session);
    if (activeSlot !== slot) throw new Error('The active preset slot differs from the requested slot.');
    const indices = Array.from({ length: configurationBlockCount(session.firmware) }, (_, index) => index);
    const blocks = await this.readConfigurationBlocks(session, indices);
    const rawName = readActivePresetName(blocks);
    if (!rawName || !trimNamePadding(rawName).equals(trimNamePadding(expectedName))) {
      throw new Error('The active preset name differs from the selected slot name.');
    }
    const valid = isMeterOnlyFirmware(session.firmware) || CHANNELS.every((_, index) => {
      const { gainDb, muted } = decodeChannelSettings(session.firmware, index, blocks);
      const { delayMs, polarityInverted } = decodeChannelTiming(session.firmware, index, blocks);
      return gainDb !== null && muted !== null && delayMs !== null && polarityInverted !== null;
    });
    if (!valid) throw new Error('The recalled preset contains invalid channel settings.');
    if (session.kind === 'usb') await session.transport.request(requestCommand(0x12), isAck, REQUEST_TIMEOUT);
    // Another controller can change the preset while the full dump is being read.
    const finalName = await this.readWorkingPresetName(session);
    if (!trimNamePadding(finalName).equals(trimNamePadding(expectedName))) {
      throw new Error('The active preset name differs from the selected slot name.');
    }
    if (await this.readPresetSelector(session) !== slot) {
      throw new Error('The active preset slot differs from the requested slot.');
    }
    return blocks;
  }

  private async initialize(
    transport: DspTransport, session: Session, savedLinkPlans?: readonly ChannelLinkEditPlan[],
  ): Promise<Firmware> {
    const tcp = transport instanceof TcpTransport ? transport : null;
    const readIdentity = (command: number, check?: (reply: Buffer) => boolean) => {
      const payload = requestCommand(command);
      const accepts = (reply: Buffer) => isReply(reply, command) && (check?.(reply) ?? true);
      return tcp ? tcp.startupRead(payload, accepts, REQUEST_TIMEOUT) : transport.request(payload, accepts, REQUEST_TIMEOUT);
    };
    await transport.waitForReady(500);
    await readIdentity(0x10, reply => reply[2] === 2);
    const firmware = identifyFirmware([await readIdentity(0x13)]);
    if (!tcp && transport.usbMiniLinkAuthorized) session.linkEditEndpoint = transport.usbLinkEndpoint;
    if (session.linkEditEndpoint) {
      session.linkRecovery = restoreLinkPlan(savedLinkPlans, firmware, session.linkEditEndpoint, session.kind);
    }
    if (isMiniFirmware(firmware)) {
      if (session.kind !== 'usb') throw new Error('Mini DSP meters require a USB connection.');
      for (const block of MINI_METER_BLOCKS) {
        session.blocks.set(block, await this.readBlock(transport, firmware, block));
      }
      return firmware;
    }
    if (firmware === FIR408_V0115P) {
      for (const block of channelLinkBlocks(firmware)) {
        session.blocks.set(block, await this.readBlock(transport, firmware, block, Boolean(tcp)));
      }
      session.linkGroups = readChannelLinkGroups(firmware, session.blocks);
      return firmware;
    }
    if (isMeterOnlyFirmware(firmware)) {
      const scalarBlocks = tcp && supportsCompactScalars(firmware) ? compactScalarBlocks(firmware) : [];
      const crossoverReadBlocks = firmware === DSP408_V0104P
        ? meterChannelIndexes(firmware).flatMap(index => crossoverBlocks(firmware, index))
        : compactCrossoverBlocks(firmware);
      const linkBlocks = channelLinkBlocks(firmware);
      const blocks = new Set([...classicMeterBlocks(firmware), ...crossoverReadBlocks, ...scalarBlocks, ...linkBlocks]);
      for (const block of blocks) {
        session.blocks.set(block, await this.readBlock(transport, firmware, block, Boolean(tcp)));
      }
      session.linkGroups = readChannelLinkGroups(firmware, session.blocks);
      this.loadCrossovers(session, firmware, session.blocks);
      return firmware;
    }
    if (!tcp) {
      // OpenWrt and Raider use the short HID handshake before reading blocks.
      await transport.optionalStartupRead(requestCommand(0x2c),
        reply => isReply(reply, 0x2c) && reply[2] === (firmware === 'FIR408 V0113P' ? 8 : 7), STARTUP_READ_TIMEOUT);
      for (const block of requiredUsbBlocks(firmware)) {
        session.blocks.set(block, await this.readBlock(transport, firmware, block));
      }
      this.loadChannelDetails(session, firmware, session.blocks);
      return firmware;
    }

    const presetSlot = await this.readLanMetadata(tcp, firmware);
    const blocks = await this.readLanConfiguration(tcp, firmware);
    // Leave the pending link sequence untouched until the user explicitly resumes it.
    if (!session.linkRecovery) await tcp.request(requestCommand(0x12), isAck, REQUEST_TIMEOUT);
    this.installLanConfiguration(session, firmware, blocks, presetSlot);
    return firmware;
  }

  private installLanConfiguration(
    session: Session, firmware: Firmware, blocks: ReadonlyMap<number, Uint8Array>, presetSlot: number | null,
  ): void {
    const cachedBlocks = firmware === 'DSP408 V0104' ? requiredUsbBlocks(firmware) : requiredBlocks(firmware);
    session.blocks = new Map(cachedBlocks.map(block => [block, blocks.get(block)!]));
    session.channelNames = CHANNELS.map((_, index) => readChannelNameRecord(firmware, index, blocks));
    this.loadChannelDetails(session, firmware, blocks);
    const presetName = decodeActivePresetName(blocks);
    session.activePreset = presetSlot !== null || presetName !== null ? { slot: presetSlot, name: presetName } : null;
  }

  private loadChannelDetails(session: Session, firmware: Firmware, blocks: ReadonlyMap<number, Uint8Array>): void {
    session.timing = CHANNELS.map((_, index) => decodeChannelTiming(firmware, index, blocks));
    this.loadCrossovers(session, firmware, blocks);
    session.linkGroups = readChannelLinkGroups(firmware, blocks);
    session.firModes = CHANNELS.map((_, index) => {
      const location = firModeLocation(firmware, index);
      return location ? decodeFirMode(blocks.get(location.block)?.[location.offset]) : undefined;
    });
  }

  private loadCrossovers(session: Session, firmware: Firmware, blocks: ReadonlyMap<number, Uint8Array>): void {
    const writable = permitsFilterWrite(session, firmware);
    for (const index of meterChannelIndexes(firmware)) {
      const pair = decodeCrossoverPair(readCrossoverRecord(firmware, index, blocks));
      session.crossovers[index] = !pair || writable ? pair : {
        ...pair, hp: { ...pair.hp, writable: false }, lp: { ...pair.lp, writable: false },
      };
    }
  }

  private async readLanMetadata(transport: TcpTransport, firmware: Firmware): Promise<number | null> {
    const fir = firmware === 'FIR408 V0113P';
    const presetCount = presetSlotCount(firmware);
    const reads: { payload: Buffer; matches(reply: Buffer): boolean }[] = [
      { payload: requestCommand(0x2c), matches: reply => reply[2] === (fir ? 8 : 7) },
      { payload: requestCommand(0x22), matches: reply => reply[2] === (fir ? 20 : 21) },
      { payload: requestCommand(0x14), matches: reply => reply[2] === 2 && reply[4] <= presetCount },
    ];
    for (let preset = 0; preset < presetCount; preset++) {
      reads.push({
        payload: requestCommand(0x29, [preset]),
        matches: reply => reply[2] === 16 && reply[4] === preset,
      });
    }
    if (fir) {
      for (const window of FIR_WINDOWS) {
        reads.push({
          payload: firWindowRequest(window),
          matches: reply => isFirWindowReply(reply, window),
        });
      }
    }
    let presetSlot: number | null = null;
    let consecutiveTimeouts = 0;
    for (const { payload, matches } of reads) {
      try {
        const reply = await transport.startupRead(
          payload, data => isReply(data, payload[3]) && matches(data), STARTUP_READ_TIMEOUT,
        );
        if (payload[3] === 0x14) presetSlot = reply[4];
        consecutiveTimeouts = 0;
      } catch (error) {
        if (!(error instanceof ResponseTimeout)) throw error;
        consecutiveTimeouts++;
        if (consecutiveTimeouts === MAX_CONSECUTIVE_STARTUP_TIMEOUTS) break;
      }
    }
    return presetSlot;
  }

  private async readLanConfiguration(
    transport: TcpTransport, firmware: Firmware,
  ): Promise<Map<number, Uint8Array>> {
    const count = configurationBlockCount(firmware);
    for (let pass = 0; pass < MAX_CONFIGURATION_PASSES; pass++) {
      const blocks = new Map<number, Uint8Array>();
      let incomplete = false;
      let consecutiveTimeouts = 0;
      for (let block = 0; block < count; block++) {
        try {
          blocks.set(block, await this.readBlock(transport, firmware, block, true));
          consecutiveTimeouts = 0;
        } catch (error) {
          if (!(error instanceof ResponseTimeout)) throw error;
          incomplete = true;
          consecutiveTimeouts++;
          if (consecutiveTimeouts === MAX_CONSECUTIVE_STARTUP_TIMEOUTS) {
            throw new Error('Three consecutive DSP configuration blocks did not respond.');
          }
        }
      }
      if (!incomplete) return blocks;
    }
    throw new Error('DSP configuration is incomplete after three attempts.');
  }

  private async readBlock(transport: DspTransport, firmware: Firmware, block: number, startup = false): Promise<Buffer> {
    const payload = readBlockRequest(block);
    const accepts = (reply: Buffer) => {
      if (!isReply(reply, 0x24)) return false;
      // A LAN block reply without any selector is malformed, even if its frame is intact.
      if (reply.length === 4 && transport instanceof TcpTransport) readBlockReply(reply, firmware, block);
      return reply[4] === block;
    };
    const reply = startup && transport instanceof TcpTransport
      ? await transport.startupRead(payload, accepts, REQUEST_TIMEOUT)
      : await transport.request(payload, accepts, REQUEST_TIMEOUT);
    return readBlockReply(reply, firmware, block);
  }

  private async applyCompactScalar(
    session: ReadySession, index: number, parameter: CompactScalar, value: number | boolean, expectedBefore?: number | boolean,
  ): Promise<Snapshot> {
    const firmware = session.firmware;
    if (!supportsCompactScalars(firmware)) throw new Error('Unavailable compact scalar control.');
    const operation = compactScalarOperation(firmware, index, parameter, value);
    return this.enqueue(session, async () => {
      const state = decodeCompactScalars(firmware, index, session.blocks);
      const valueBefore = parameter === 'gain' ? state.gainDb : parameter === 'mute' ? state.muted : state.delayMs;
      if (expectedBefore !== undefined && expectedBefore !== valueBefore) throw new Error(STALE_SCALAR);
      const baseline = operation.record(session.blocks);
      if (valueBefore === null || !baseline) throw new Error('No reliable starting value is available for this channel.');
      const readCurrent = () => this.readConfigurationBlocks(session, operation.blocks);
      let before;
      try {
        before = await readCurrent();
        this.assertActive(session);
      } catch (error) {
        const message = 'The channel settings could not be read. Reconnect and check the stored values.';
        this.fail(session, message);
        throw new Error(message, { cause: error });
      }
      const record = operation.record(before);
      for (const [block, bytes] of before) session.blocks.set(block, bytes);
      if (!record || !baseline.equals(record)) {
        const message = STALE_SCALAR;
        this.updateSnapshot(session, message);
        throw new Error(message);
      }
      const links = operation.links(before);
      if (!isUnlinkedChannel(links, index)) {
        throw new Error('Linked channels or invalid link settings prevent channel edits.');
      }
      const expected = operation.expected(record);
      const actual = await this.writeAndReadBack(session, operation.payload, readCurrent);
      const afterLinks = operation.links(actual);
      if (!operation.record(actual)?.equals(expected) || links.some((word, i) => word !== afterLinks[i])) {
        const message = 'The channel change could not be verified. Reconnect and check the stored values.';
        this.fail(session, message);
        throw new Error(message);
      }
      for (const [block, bytes] of actual) session.blocks.set(block, bytes);
      this.updateSnapshot(session, null);
      return this.state;
    });
  }

  private async applyUsbGain(session: ReadySession, index: number, payload: Buffer, reviewed: number | null): Promise<Snapshot> {
    const address = gainAddress(session.firmware, index);
    const block = Math.floor(address / BLOCK_SIZE), offset = address % BLOCK_SIZE;
    const blocks = [...new Set([block, ...channelLinkBlocks(session.firmware)])];
    const read = () => this.readConfigurationBlocks(session, blocks);
    return this.enqueue(session, async () => {
      const before = await this.readStoredConfiguration(session, 'channel gain', read);
      const groups = readChannelLinkGroups(session.firmware, before);
      session.linkGroups = groups;
      if (groups.includes(null) || groups[index]?.members.length !== 1) {
        this.updateSnapshot(session, this.state.message);
        throw new Error('Linked channels or invalid link settings prevent gain edits.');
      }
      const current = decodeChannelSettings(session.firmware, index, before).gainDb;
      if (current === null || current !== reviewed) {
        session.blocks.set(block, before.get(block)!);
        this.updateSnapshot(session, STALE_SCALAR);
        throw new Error(STALE_SCALAR);
      }

      const actual = await this.writeAndReadBack(session, payload, async () => {
        const after = await read();
        for (const [selector, previous] of before) {
          const bytes = Buffer.from(after.get(selector)!);
          // Check the two gain bytes separately to report an unchanged gain after an ACK.
          if (selector === block) bytes.set(previous.subarray(offset, offset + 2), offset);
          if (!bytes.equals(previous)) throw new Error('A neighboring setting changed during the gain write.');
        }
        return after.get(block)!;
      }, REQUEST_TIMEOUT, 'The gain or neighboring settings could not be verified. Reconnect and check the stored values.');
      session.blocks.set(block, actual);
      if (!payload.subarray(5).equals(actual.subarray(offset, offset + 2))) {
        this.updateSnapshot(session, CHANGE_MISMATCH);
        throw new Error(CHANGE_MISMATCH);
      }
      this.updateSnapshot(session, null);
      return this.state;
    });
  }

  private async apply(session: ReadySession, index: number, parameter: 'gain' | 'mute',
    payload: Buffer, expected: number | boolean, baseline?: number | boolean): Promise<Snapshot> {
    if (!permitsWrite(session, index, parameter)) throw new Error('This setting is read-only over USB.');
    const block = parameterBlock(session.firmware, index, parameter);
    return this.enqueue(session, async () => {
      if (baseline !== undefined) {
        const data = await this.readBlock(session.transport, session.firmware, block);
        this.assertActive(session);
        session.blocks.set(block, data);
        const actual = decodeChannelSettings(session.firmware, index, session.blocks);
        if ((parameter === 'gain' ? actual.gainDb : actual.muted) !== baseline) {
          this.updateSnapshot(session, STALE_SCALAR);
          throw new Error(STALE_SCALAR);
        }
      }
      const channel = this.state.channels[index];
      if ((parameter === 'gain' ? channel.gainDb : channel.muted) === null) {
        throw new Error('No reliable starting value is available for this channel.');
      }
      const readback = await this.writeAndReadBack(session, payload,
        () => this.readBlock(session.transport, session.firmware, block));
      session.blocks.set(block, readback);
      const values = decodeChannelSettings(session.firmware, index, session.blocks);
      const observed = parameter === 'gain' ? values.gainDb : values.muted;
      if (observed !== expected) {
        this.updateSnapshot(session, CHANGE_MISMATCH);
        throw new Error(CHANGE_MISMATCH);
      }
      this.updateSnapshot(session, null);
      return this.state;
    });
  }

  private async applyMatrix(
    session: ReadySession, index: number, revision: string, change: MatrixChange,
  ): Promise<MatrixEditResult> {
    const compact = supportsCompactMatrix(session.firmware);
    const fir = session.firmware === 'FIR408 V0113P';
    // Existing FIR clients omitted the high route byte, which was zero on confirmed rows.
    const reviewed = fir && typeof revision === 'string' && /^0[0-9a-f]{17}$/.test(revision)
      ? revision.slice(0, 2) + '00' + revision.slice(2) : revision;
    const revisionPattern = compact ? /^[0-9a-f]{12}$/ : fir ? /^0[0-9a-f]{19}$/ : /^0[0-9a-f]{17}$/;
    if (typeof reviewed !== 'string' || !revisionPattern.test(reviewed)) {
      throw new Error('Read the routing row before changing it.');
    }
    const links = compact ? compactCrossoverLinkAddresses(session.firmware, index) : [];
    const blocks = [...new Set([...matrixBlocks(session.firmware, index), ...links.map(link => Math.floor(link / BLOCK_SIZE))])];
    return this.enqueue(session, async () => {
      const readCurrent = async () => {
        const data = await this.readConfigurationBlocks(session, blocks);
        const row = readMatrixRecord(session.firmware, index, data);
        const topology = readLinkWords(links, data);
        if (!row || topology.includes(null)) throw new Error('Invalid DSP routing matrix readback.');
        return { row, links: topology };
      };
      const before = await this.readStoredConfiguration(session, 'routing matrix', readCurrent);
      const observed = decodeMatrixRow(index, before.row);
      if (before.row.toString('hex') !== reviewed) return { status: 'stale', row: observed };
      if (!observed || observed.mask === null || observed.gainsDb.includes(null)) {
        throw new Error('No reliable starting value is available for this routing row.');
      }

      const expected = Buffer.from(before.row);
      change.value.copy(expected, change.offset);
      const actual = await this.writeAndReadBack(session, change.payload, readCurrent);
      const verified = actual.row.equals(expected);
      // Compact routing handlers ignore link ownership, but the verification requires unchanged link words.
      if (compact && (!verified || before.links.some((word, i) => word !== actual.links[i]))) {
        const message = 'The routing change could not be verified. Reconnect and check the stored values.';
        this.fail(session, message);
        throw new Error(message);
      }
      return { status: verified ? 'verified' : 'mismatch', row: decodeMatrixRow(index, actual.row) };
    });
  }

  private async applyTiming(
    session: ReadySession, index: number, field: TimingField, payload: Buffer, expected: number, baseline?: number | boolean,
  ): Promise<Snapshot> {
    const { block, offset } = timingLocation(session.firmware, index, field);
    return this.enqueue(session, async () => {
      if (baseline !== undefined) {
        const data = await this.readBlock(session.transport, session.firmware, block);
        this.assertActive(session);
        const actual = decodeChannelTiming(session.firmware, index, new Map([[block, data]]))[field];
        if (actual !== baseline) {
          session.timing[index] = { ...session.timing[index], [field]: actual };
          this.updateSnapshot(session, STALE_SCALAR);
          throw new Error(STALE_SCALAR);
        }
      }
      if (session.timing[index]?.[field] == null) {
        throw new Error('No reliable starting value is available for this channel.');
      }
      const readback = await this.writeAndReadBack(session, payload,
        () => this.readBlock(session.transport, session.firmware, block));
      const timing = decodeChannelTiming(session.firmware, index, new Map([[block, readback]]));
      session.timing[index] = { ...session.timing[index], [field]: timing[field] };
      if (readback.readUInt16LE(offset) !== expected) {
        this.updateSnapshot(session, CHANGE_MISMATCH);
        throw new Error(CHANGE_MISMATCH);
      }
      this.updateSnapshot(session, null);
      return this.state;
    });
  }

  private async readCrossoverPair(
    session: ReadySession, index: number, blocks: readonly number[], linkAddresses: readonly number[],
  ): Promise<{ record: Buffer; links: readonly (number | null)[] }> {
    const data = await this.readConfigurationBlocks(session, blocks);
    const record = readCrossoverRecord(session.firmware, index, data);
    if (!record) throw new Error('Invalid DSP crossover readback.');
    if (linkAddresses.length) {
      for (const [block, bytes] of data) session.blocks.set(block, bytes);
      session.linkGroups = readChannelLinkGroups(session.firmware, session.blocks);
    }
    return { record, links: readLinkWords(linkAddresses, data) };
  }

  private async readConfigurationBlocks(session: ReadySession, blocks: readonly number[]): Promise<Map<number, Uint8Array>> {
    const data = new Map<number, Uint8Array>();
    for (const block of blocks) data.set(block, await this.readBlock(session.transport, session.firmware, block));
    return data;
  }

  private async readDynamicsBlocks(session: ReadySession, blocks: readonly number[]): Promise<Map<number, Uint8Array>> {
    const data = await this.readConfigurationBlocks(session, blocks);
    if (session.firmware === 'DSP408 V0104' || session.firmware === DSP408_V0104P || isCompactClassicFirmware(session.firmware)) {
      for (const [block, bytes] of data) session.blocks.set(block, bytes);
    }
    return data;
  }

  private async applyCompactDynamics<T extends { writable: boolean }>(
    session: ReadySession, parameter: DynamicsParameter, index: number, command: number,
    target: Buffer, revision: string, recordBlocks: readonly number[], offset: number,
    decode: (record: Buffer, revision: Buffer) => T | null,
  ): Promise<{ status: 'stale' | 'verified'; record: T | null }> {
    const firmware = session.firmware;
    if (!isCompactClassicFirmware(firmware)) throw new Error('Unsupported compact DSP firmware.');
    const input = index < FIRST_OUTPUT;
    const linkAddresses = compactCrossoverLinkAddresses(firmware, index);
    const blocks = [...new Set([...recordBlocks, ...linkAddresses.map(address => Math.floor(address / BLOCK_SIZE))])];
    return this.enqueue(session, async () => {
      const readCurrent = async () => {
        const data = await this.readDynamicsBlocks(session, blocks);
        const record = input ? readGateRecord(firmware, index, data) : readCompactOutputDynamicsRecord(firmware, index, data);
        const links = readLinkWords(linkAddresses, data);
        if (!record || links.includes(null)) throw new Error('Invalid DSP dynamics readback.');
        return { record, links };
      };
      const readSelected = (record: Buffer) => decode(record.subarray(offset, offset + target.length), record);
      const before = await this.readStoredConfiguration(session, parameter, readCurrent);
      const observed = readSelected(before.record);
      if (before.record.toString('hex') !== revision) return { status: 'stale', record: observed };
      if (!observed?.writable) throw new Error('The stored dynamics settings are unavailable or read-only.');
      if (!isUnlinkedChannel(before.links, index)) {
        throw new Error('Linked channels or invalid link settings prevent dynamics edits.');
      }

      const expected = Buffer.from(before.record);
      target.copy(expected, offset);
      const payload = requestCommand(command, [input ? index : index - 2, ...target]);
      const actual = await this.writeAndReadBack(session, payload, readCurrent);
      if (!actual.record.equals(expected) || before.links.some((word, i) => word !== actual.links[i])) {
        const text = 'The dynamics change could not be verified. Reconnect and check the stored values.';
        this.fail(session, text);
        throw new Error(text);
      }
      return { status: 'verified', record: readSelected(actual.record) };
    });
  }

  private async readTestTone(session: TestToneSession): Promise<TestToneState> {
    const block = testToneBlock(session.firmware);
    const bytes = await this.readBlock(session.transport, session.firmware, block);
    return decodeTestTone(session.firmware, bytes);
  }

  private async applyTestTone(session: TestToneWriteSession, source: TestToneSource, explicitSelector?: number,
    baseline?: readonly number[]): Promise<Snapshot> {
    return this.enqueue(session, async () => {
      let selector = explicitSelector;
      if (selector === undefined || baseline !== undefined) {
        const before = await this.readStoredConfiguration(session, 'test tone', () => this.readTestTone(session));
        this.assertActive(session);
        if (baseline !== undefined && (baseline.length !== 2 || baseline[0] !== before.sourceRaw || baseline[1] !== before.sineSelectorRaw)) {
          session.testTone = before;
          this.updateSnapshot(session, STALE_SCALAR);
          throw new Error(STALE_SCALAR);
        }
        if (selector === undefined && before.sineFrequencyHz === null && source !== 0) {
          session.testTone = before;
          this.updateSnapshot(session, this.state.message);
          throw new Error('The stored test-tone sine selector is outside the known range.');
        }
        selector ??= before.sineFrequencyHz === null ? 0 : before.sineSelectorRaw;
      }

      session.testTone = null;
      this.updateSnapshot(session, null);
      const payload = requestCommand(0x39, [source, selector]);
      const actual = await this.writeAndReadBack(session, payload, () => this.readTestTone(session));
      this.assertActive(session);
      if (actual.sourceRaw !== source || actual.sineSelectorRaw !== selector) {
        const text = 'The test tone could not be verified. Reconnect and check the stored values.';
        this.fail(session, text);
        throw new Error(text);
      }
      session.testTone = actual;
      this.updateSnapshot(session, null);
      return this.state;
    });
  }

  private async readStoredConfiguration<T>(
    session: ReadySession,
    parameter: 'PEQ' | 'channel gain' | 'channel links' | 'routing matrix' | 'preset directory' | 'output limiters' | 'input gates' | 'compressors'
      | 'channel name' | 'FIR/IIR mode' | 'FIR generator settings' | 'FIR coefficients' | 'FIR filename' | 'test tone' | 'Mini settings',
    read: () => Promise<T>,
  ): Promise<T> {
    try {
      const actual = await read();
      this.assertActive(session);
      return actual;
    } catch (error) {
      const text = `The ${parameter} could not be read. Reconnect and check the stored values.`;
      this.fail(session, text);
      throw new Error(text, { cause: error });
    }
  }

  private async writeWithUsbLinkCheck<T>(session: ReadySession, index: number, payload: Buffer, read: () => Promise<T>): Promise<T> {
    if (session.kind !== 'usb') return this.writeAndReadBack(session, payload, read);
    const addresses = channelLinkAddresses(session.firmware, index);
    const blocks = [...new Set(addresses.map(address => Math.floor(address / BLOCK_SIZE)))];
    const readLinks = async () => readLinkWords(addresses, await this.readConfigurationBlocks(session, blocks));
    const before = await this.readStoredConfiguration(session, 'channel links', readLinks);
    if (!isUnlinkedChannel(before, index)) throw new Error('Linked channels or invalid link settings prevent this edit.');
    return this.writeAndReadBack(session, payload, async () => {
      const actual = await read();
      const after = await readLinks();
      if (after.some((word, i) => word !== before[i])) throw new Error('Channel link settings changed during the edit.');
      return actual;
    });
  }

  private async writeAndReadBack<T>(
    session: ReadySession, payload: Buffer, read: () => Promise<T>, ackTimeout = REQUEST_TIMEOUT,
    readbackError = 'The DSP acknowledged the change. The stored value could not be read back.',
  ): Promise<T> {
    try {
      await session.transport.request(payload, isAck, ackTimeout);
    } catch (error) {
      const text = 'The DSP did not acknowledge the change. Reconnect and check the stored value.';
      this.fail(session, text);
      throw new Error(text, { cause: error });
    }
    try {
      const actual = await read();
      this.assertActive(session);
      return actual;
    } catch (error) {
      this.fail(session, readbackError);
      throw new Error(readbackError, { cause: error });
    }
  }

  private async readMeters(session: ReadySession): Promise<void> {
    const reply = await session.transport.request(requestCommand(0x40),
      payload => isReply(payload, 0x40), REQUEST_TIMEOUT);
    if (isMiniFirmware(session.firmware)) {
      const { meters, input } = decodeMiniMeters(reply, session.blocks);
      session.meters = meters;
      session.miniInput = input;
    } else {
      session.meters = decodeMeters(session.firmware, reply, session.blocks);
    }
  }

  private async readLiveMeters(session: ReadySession): Promise<void> {
    const transport = session.transport;
    if (!(transport instanceof TcpTransport)) {
      await this.readMeters(session);
      session.awaitingFreshMeters = false;
      return;
    }
    const { reply, expired } = await transport.pollMeter(() => {
      this.assertActive(session);
      session.meters = [];
      session.awaitingFreshMeters = true;
      this.updateSnapshot(session, this.state.message);
    }, REQUEST_TIMEOUT);

    const sample = decodeMeters(session.firmware, reply, session.blocks);
    if (expired) {
      // Validate and retire the old response before asking for one fresh sample.
      await this.readMeters(session);
    } else {
      session.meters = sample;
    }
    session.awaitingFreshMeters = false;
  }

  private scheduleMeters(session: ReadySession): void {
    session.timer = setTimeout(() => {
      void this.enqueue(session, async () => {
        try {
          await this.readLiveMeters(session);
          this.assertActive(session);
          this.updateSnapshot(session, this.state.message);
          this.scheduleMeters(session);
        } catch (error) {
          // Invalidate the session before releasing queued writes.
          this.fail(session, message(error));
        }
      }).catch(error => this.fail(session, message(error)));
    }, METER_INTERVAL);
    session.timer.unref();
  }

  private enqueue<T>(session: ReadySession, operation: () => Promise<T>): Promise<T> {
    const result = session.queue.then(() => {
      this.assertActive(session);
      return operation();
    });
    session.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private updateSnapshot(session: ReadySession, statusMessage: string | null): void {
    this.state = {
      phase: 'connected',
      firmware: session.firmware,
      activePreset: session.activePreset,
      testTone: session.testTone,
      transport: session.kind,
      ...(session.transport.usbPresetReadable ? { usbPresetReadable: true } : {}),
      ...(session.transport.usbPresetWritable ? { usbPresetWritable: true } : {}),
      ...(session.transport.usbProcessingWritable ? { usbProcessingWritable: true } : {}),
      ...(session.linkEditEndpoint && supportsChannelLinkEditing(session.firmware, session.kind)
        ? { linkEditEndpoint: session.linkEditEndpoint, linkRecoveryAvailable: Boolean(session.linkRecovery) } : {}),
      ...(session.miniInput ? { miniInput: session.miniInput } : {}),
      channels: meterChannelIndexes(session.firmware).map((index, meterIndex) => {
        const name = CHANNELS[index];
        const pair = session.crossovers[index] ?? null;
        const group = session.linkGroups?.[index];
        const guarded = session.linkGroups && crossoverLinkAddresses(session.firmware, index).length > 0;
        const crossover = pair && guarded && group?.members.length !== 1
          ? { ...pair, hp: { ...pair.hp, writable: false }, lp: { ...pair.lp, writable: false } } : pair;
        const groupField = session.linkGroups ? { linkGroup: group ?? null } : {};
        if (isMeterOnlyFirmware(session.firmware)) {
          const channel = { ...emptyChannel(name, index), ...session.meters[meterIndex],
            crossover, ...groupField };
          if (session.kind === 'tcp' && supportsCompactScalars(session.firmware)) {
            const settings = decodeCompactScalars(session.firmware, index, session.blocks);
            return { ...channel, ...settings,
              gainWritable: !session.awaitingFreshMeters && settings.gainDb !== null,
              muteWritable: !session.awaitingFreshMeters && settings.muted !== null,
              delayWritable: settings.delayMs !== null };
          }
          return session.miniChannels ? { ...channel, ...session.miniChannels[index] } : channel;
        }
        const settings = decodeChannelSettings(session.firmware, index, session.blocks);
        const timing = session.timing[index];
        const storedName = session.channelNames[index] ?? null;
        const firMode = session.firModes[index];
        // Meter recovery pauses writes without changing the editor's confirmed baseline.
        const timingWritable = session.kind === 'tcp';
        return {
          ...emptyChannel(name, index),
          label: decodeName(storedName),
          ...(storedName ? { nameRevision: storedName.toString('hex') } : {}),
          ...settings,
          ...timing,
          ...session.meters[index],
          crossover, ...groupField,
          ...(firMode === undefined ? {} : { firMode }),
          delayWritable: timingWritable && timing?.delayMs != null,
          polarityWritable: timingWritable && timing?.polarityInverted != null,
          gainWritable: !session.awaitingFreshMeters && settings.gainDb !== null && permitsWrite(session, index, 'gain'),
          muteWritable: !session.awaitingFreshMeters && settings.muted !== null && permitsWrite(session, index, 'mute'),
        };
      }),
      message: statusMessage,
      awaitingFreshMeters: session.awaitingFreshMeters,
    };
  }

  private readySession(forWrite = true, compact?: CompactControl): ReadySession {
    const session = this.live;
    if (!session?.transport || !session.firmware || this.state.phase !== 'connected') {
      throw new Error('Connect a DSP first.');
    }
    const compactLan = session.kind === 'tcp' && (
      (compact === 'crossover' && supportsCompactCrossover(session.firmware)) ||
      (compact === 'scalar' && supportsCompactScalars(session.firmware)) ||
      (compact === 'peq' && supportsCompactPeq(session.firmware)) ||
      (compact === 'matrix' && supportsCompactMatrix(session.firmware)) ||
      (compact === 'links' && supportsChannelLinkEditing(session.firmware, session.kind)) ||
      ((compact === 'dynamics' || compact === 'testTone') && isCompactClassicFirmware(session.firmware)));
    const classicRead = !forWrite && session.firmware === DSP408_V0104P && (compact === 'dynamics' || compact === 'testTone');
    const miniRead = !forWrite && compact === 'mini' && session.kind === 'usb' && isMiniFirmware(session.firmware);
    const miniLinks = compact === 'links' && session.kind === 'usb' && session.transport.usbMiniLinkAuthorized;
    const usbPresets = compact === 'presets' && session.kind === 'usb' && session.transport.usbPresetReadable;
    if (isMeterOnlyFirmware(session.firmware) && !compactLan && !classicRead && !miniRead && !miniLinks && !usbPresets) {
      throw new Error(`${session.firmware} meters are read-only.`);
    }
    if (forWrite && session.presetChange) throw new Error(`Wait for the preset ${session.presetChange} before changing settings.`);
    if (forWrite && session.awaitingFreshMeters) throw new Error('Wait for a fresh meter sample before changing settings.');
    return session as ReadySession;
  }

  private presetSession(forWrite: boolean, reviewedActive?: ReviewedActivePreset): ReadySession {
    const live = this.live;
    if (live?.kind !== 'usb') return this.lanSession(forWrite);
    const session = this.readySession(false, 'presets');
    if (!session.transport.usbPresetReadable) throw new Error('Preset reads are unavailable on this USB connection.');
    if (forWrite) {
      if (!session.transport.usbPresetWritable) throw new Error('Presets are read-only on this USB connection.');
      if (!reviewedActive) throw new Error('Read the active preset before changing it.');
      if (session.presetChange) throw new Error('Wait for the current preset change to finish.');
      if (session.awaitingFreshMeters) throw new Error('Wait for a fresh meter sample before changing settings.');
    }
    return session;
  }

  private filterEditSession(operation?: 'crossover'): ReadySession {
    const session = this.readySession(true, operation);
    if (!permitsFilterWrite(session, session.firmware)) throw new Error('Filters are read-only on this connection.');
    return session;
  }

  private processingSession(operation: 'dynamics' | 'peq'): ReadySession {
    const session = this.readySession(true, operation);
    if (session.kind === 'usb' && !session.transport.usbProcessingWritable) {
      throw new Error('Processing is read-only on this USB connection.');
    }
    return session;
  }

  private lanSession(forWrite = true, compact?: CompactControl): LanSession {
    const session = this.readySession(forWrite, compact);
    if (session.kind !== 'tcp' || !(session.transport instanceof TcpTransport)) {
      throw new Error('This setting requires a LAN connection.');
    }
    return session as LanSession;
  }

  private linkEditSession(forWrite: boolean): LinkEditSession {
    const live = this.live;
    if (!live?.firmware || !live.linkEditEndpoint || !supportsChannelLinkEditing(live.firmware, live.kind)) {
      throw new Error('Link edits require supported LAN firmware or a confirmed Mini USB device.');
    }
    return this.readySession(forWrite, 'links') as LinkEditSession;
  }

  private testToneSession(forWrite: true): TestToneWriteSession;
  private testToneSession(forWrite: false): TestToneSession;
  private testToneSession(forWrite: boolean): TestToneSession {
    const session = forWrite ? this.lanSession(true, 'testTone') : this.readySession(false, 'testTone');
    if (!isCompactClassicFirmware(session.firmware) && session.firmware !== 'DSP408 V0104' &&
        (forWrite || session.firmware !== DSP408_V0104P)) {
      throw new Error(forWrite ? 'Editing test tone requires DSP408 V0104 or a supported compact DSP over LAN.'
        : 'Reading test tone requires DSP408 V0104, DSP408 V0104P or a supported compact DSP over LAN.');
    }
    return session as TestToneSession;
  }

  private firGeneratorSession(forWrite: boolean): ReadySession {
    const session = forWrite ? this.lanSession() : this.readySession(false);
    if (session.firmware !== 'FIR408 V0113P') throw new Error('The FIR generator is only available on FIR408 V0113P.');
    return session;
  }

  private assertActive(session: Session): void {
    if (this.live !== session) throw new Error('The connection has ended.');
  }

  private fail(session: Session, text: string): void {
    if (this.live !== session) return;
    this.release();
    this.state = offline('error', text, session.kind);
  }

  private release(): void {
    const session = this.live;
    this.live = null;
    if (!session) return;
    if (session.timer) clearTimeout(session.timer);
    session.abort.abort();
    session.transport?.close();
  }
}
