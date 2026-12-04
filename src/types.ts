import type { MiniPresetSimulation, MiniSimulationAction } from './mini-simulation.js';

export type MiniFirmware = '4x4MINI V010' | '4x4MINIPRO V010';
export type CompactClassicFirmware = `${'DSP204' | 'DSP206'} ${'V0104' | 'V0104P'}`;
export type Firmware = 'DSP408 V0104' | 'DSP408 V0104P' | 'FIR408 V0113P' | 'FIR408 V0115P' | CompactClassicFirmware | MiniFirmware;

export type TestToneSource = 0 | 1 | 2 | 3;

export interface TestToneState {
  readonly sourceRaw: number;
  readonly sineSelectorRaw: number;
  readonly sineFrequencyHz: number | null;
  readonly sineFrequenciesHz: readonly number[];
}

export interface MiniInputFlags {
  signal: boolean | null;
  clip: boolean | null;
}
export type ConnectionPhase = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface TcpTarget {
  transport?: 'tcp';
  host: string;
  port: number;
}

export interface UsbTarget {
  transport: 'usb';
  devicePath: string;
}

export type ConnectionTarget = TcpTarget | UsbTarget;
export type TransportKind = 'tcp' | 'usb';
export type DesktopTarget = (ConnectionTarget | { transport: 'simulation'; id: string }) & { label?: string };

export interface DeviceSummary {
  id: string;
  label: string;
  transport: TransportKind | 'simulation';
  connected: boolean;
  firmware: Firmware | null;
}

export interface DeviceSelection {
  identity: string;
  device: DeviceSummary | null;
  target: DesktopTarget | null;
  simulationRevisionOffset: number;
}

export type DeviceSnapshot =
  | { snapshot: Snapshot }
  | { simulation: ReturnType<MiniPresetSimulation['read']> };

export interface UsbDevice {
  path: string;
  name: string;
  accessible: boolean;
}

export interface DspTransport {
  readonly usbProcessingWritable?: boolean;
  readonly usbGainWritable?: boolean;
  readonly usbPresetReadable?: boolean;
  readonly usbPresetWritable?: boolean;
  readonly usbMiniLinkAuthorized?: boolean;
  readonly usbLinkEndpoint?: string;
  request(payload: Uint8Array, accepts: (reply: Buffer) => boolean, timeoutMs?: number): Promise<Buffer>;
  optionalStartupRead(payload: Uint8Array, accepts: (reply: Buffer) => boolean, timeoutMs: number): Promise<void>;
  waitForReady(timeoutMs?: number): Promise<void>;
  close(): void;
}

export type CrossoverPass = 'hp' | 'lp';
export type FirMode = 'iir' | 'fir';

export interface CrossoverFilter {
  readonly frequencyHz: number;
  readonly mode: string;
  readonly writable: boolean;
}

export interface CrossoverState {
  readonly revision: string;
  readonly hp: CrossoverFilter;
  readonly lp: CrossoverFilter;
}

export interface CrossoverEditResult {
  readonly status: 'verified' | 'stale' | 'mismatch';
  readonly companionUnchanged: boolean;
  readonly snapshot: Snapshot;
}

export type PeqFilterType = 'peak' | 'low-shelf' | 'high-shelf' | 'lp6' | 'lp12' | 'hp6' | 'hp12' | 'allpass1' | 'allpass2';

export interface PeqValues {
  readonly frequencyHz: number;
  readonly gainDb: number;
  readonly q: number;
  readonly filterType: PeqFilterType;
  readonly bypassed: boolean;
}

export interface PeqBand extends PeqValues {
  readonly index: number;
  readonly globalBypassed?: boolean;
  readonly revision: string;
}

export interface PeqEditResult {
  readonly status: 'verified' | 'stale' | 'mismatch';
  readonly band: PeqBand | null;
}

export interface MatrixRow {
  readonly index: number;
  readonly mask: number | null;
  readonly gainsDb: readonly (number | null)[];
  readonly revision: string;
}

export interface MatrixEditResult {
  readonly status: 'verified' | 'stale' | 'mismatch';
  readonly row: MatrixRow | null;
}

export interface LimiterValues {
  readonly thresholdDb: number;
  readonly ratio: number | null;
  readonly attackMs: number;
  readonly releaseMs: number;
  readonly kneeDb: number;
}

export interface LimiterState extends LimiterValues {
  readonly index: number;
  readonly writable: boolean;
  readonly revision: string;
}

export interface LimiterEditResult {
  readonly status: 'verified' | 'stale' | 'mismatch';
  readonly limiter: LimiterState | null;
}

export interface GateValues {
  readonly thresholdDb: number;
  readonly attackMs: number;
  readonly releaseMs: number;
  readonly holdMs: number;
}

export interface GateState extends GateValues {
  readonly index: number;
  readonly writable: boolean;
  readonly revision: string;
}

export interface GateEditResult {
  readonly status: 'verified' | 'stale' | 'mismatch';
  readonly gate: GateState | null;
}

export interface CompressorValues {
  readonly thresholdDb: number;
  readonly ratio: number;
  readonly attackMs: number;
  readonly releaseMs: number;
  readonly kneeDb: number;
  readonly frequencyHz: number | null;
  readonly type: number | null;
}

export interface CompressorState extends CompressorValues {
  readonly index: number;
  readonly writable: boolean;
  readonly revision: string;
}

export interface CompressorEditResult {
  readonly status: 'verified' | 'stale' | 'mismatch';
  readonly compressor: CompressorState | null;
}

export type FirGeneratorType = 'bypass' | 'lowpass' | 'highpass' | 'bandpass';

export interface FirGeneratorValues {
  readonly type: FirGeneratorType;
  readonly window: number;
  readonly highPassHz: number;
  readonly lowPassHz: number;
  readonly taps: number;
}

export interface FirGeneratorState {
  readonly index: number;
  readonly type: FirGeneratorType | 'external';
  readonly window: number | null;
  readonly highPassHz: number | null;
  readonly lowPassHz: number | null;
  readonly taps: number | null;
  readonly writable: boolean;
  readonly revision: string;
}

export interface FirGeneratorEditResult {
  readonly status: 'verified' | 'stale' | 'mismatch';
  readonly generator: FirGeneratorState | null;
}

export type FirExportResult = { status: 'saved'; fileName: string } | { status: 'cancelled' };
export interface FirBackup {
  firmware: Firmware;
  channel: string;
  name: string;
  coefficients: number[];
}

export type ChannelLinkOperation = 'create' | 'dissolve';

export interface ChannelLinkEditPlan {
  readonly operation: ChannelLinkOperation;
  readonly channels: readonly number[];
  readonly members: readonly number[];
  readonly firmware: Firmware;
  readonly endpoint: string;
  readonly activeSlot: number;
  readonly beforeMasks: readonly number[];
  readonly configHash: string;
  readonly recoverySignature: string;
  readonly firTaps: number | null;
}

export interface ChannelLinkGroup {
  readonly owner: number;
  readonly members: readonly number[];
}

export interface ChannelState {
  mini?: import('./mini-settings.js').MiniChannelReadback['mini'];
  index: number;
  name: string;
  label: string | null;
  nameRevision?: string | null;
  gainDb: number | null;
  muted: boolean | null;
  delayMs: number | null;
  polarityInverted: boolean | null;
  delayWritable: boolean;
  polarityWritable: boolean;
  crossover: CrossoverState | null;
  /** Absent on other firmware, null when this channel's link bank is invalid. */
  linkGroup?: ChannelLinkGroup | null;
  firMode?: FirMode | null;
  gainWritable: boolean;
  muteWritable: boolean;
  levelDb: number | null;
  editorLevelDb?: number | null;
  clip: boolean | null;
  limiter: boolean | null;
  compressor?: boolean | null;
  panelLimit?: boolean | null;
  outputDynamicsRaw?: boolean | null;
}

export interface ChannelNameEditResult {
  readonly status: 'verified' | 'stale' | 'mismatch';
  readonly snapshot: Snapshot;
}

export interface FirModeEditResult {
  readonly status: 'verified' | 'stale' | 'mismatch';
  readonly snapshot: Snapshot;
}

export interface ActivePreset {
  readonly slot: number | null;
  readonly name: string | null;
}

export interface PresetSlot {
  readonly slot: number;
  readonly name: string | null;
  readonly occupied: boolean;
  readonly revision: string;
}

export interface ReviewedActivePreset extends ActivePreset {
  readonly slot: number;
  readonly revision: string;
}

export interface PresetDirectory {
  readonly active: ReviewedActivePreset;
  readonly slots: readonly PresetSlot[];
}

export interface PresetChangeResult {
  readonly status: 'verified' | 'stale';
  readonly slot: PresetSlot;
  readonly snapshot: Snapshot;
}

export interface Snapshot {
  phase: ConnectionPhase;
  firmware: Firmware | null;
  activePreset: ActivePreset | null;
  testTone: TestToneState | null;
  transport: TransportKind | null;
  channels: readonly ChannelState[];
  usbProcessingWritable?: boolean;
  usbPresetReadable?: boolean;
  usbPresetWritable?: boolean;
  miniInput?: MiniInputFlags;
  message: string | null;
  awaitingFreshMeters: boolean;
  linkEditEndpoint?: string;
  linkRecoveryAvailable?: boolean;
}

export interface DesktopDeviceApi {
  miniSimulation(firmware: MiniFirmware, request: MiniSimulationAction): Promise<ReturnType<MiniPresetSimulation['read']>>;
  getSnapshot(): Promise<Snapshot>;
  setChannelName(index: number, name: string, expectedRevision: string): Promise<ChannelNameEditResult>;
  setFirMode(index: number, mode: FirMode, expectedMode: FirMode): Promise<FirModeEditResult>;
  getFirGenerators(): Promise<(FirGeneratorState | null)[]>;
  setFirGenerator(index: number, values: FirGeneratorValues, expectedRevision: string): Promise<FirGeneratorEditResult>;
  readFirBackup(index: number): Promise<FirBackup | null>;
  exportFirCoefficients(index: number, language: 'en' | 'de'): Promise<FirExportResult>;
  setGain(channel: number, value: number, baseline?: number): Promise<Snapshot>;
  setMute(channel: number, value: boolean, baseline?: boolean): Promise<Snapshot>;
  setDelay(channel: number, delayMs: number, baseline?: number): Promise<Snapshot>;
  setPolarity(channel: number, inverted: boolean, baseline?: boolean): Promise<Snapshot>;
  getPresets(): Promise<PresetDirectory>;
  recallPreset(slot: number, expectedRevision: string, reviewedActive?: ReviewedActivePreset): Promise<PresetChangeResult>;
  storePreset(slot: number, name: string, expectedRevision: string, overwrite: boolean, reviewedActive?: ReviewedActivePreset): Promise<PresetChangeResult>;
  getMiniSettings(): Promise<Snapshot>;
  getTestTone(): Promise<Snapshot>;
  setTestToneSource(source: TestToneSource, baseline?: readonly number[]): Promise<Snapshot>;
  setTestToneSine(selector: number, baseline?: readonly number[]): Promise<Snapshot>;
  getLimiters(): Promise<(LimiterState | null)[]>;
  setLimiter(output: number, values: LimiterValues, expectedRevision: string): Promise<LimiterEditResult>;
  getGates(): Promise<(GateState | null)[]>;
  setGate(index: number, values: GateValues, expectedRevision: string): Promise<GateEditResult>;
  getCompressors(): Promise<(CompressorState | null)[]>;
  setCompressor(index: number, values: CompressorValues, expectedRevision: string): Promise<CompressorEditResult>;
  getMatrix(): Promise<(MatrixRow | null)[]>;
  setRoute(output: number, mask: number, expectedRevision: string): Promise<MatrixEditResult>;
  setMatrixGain(output: number, input: number, db: number, expectedRevision: string): Promise<MatrixEditResult>;
  getPeq(channel: number): Promise<(PeqBand | null)[]>;
  setPeq(channel: number, band: number, values: PeqValues, expectedRevision: string): Promise<PeqEditResult>;
  planChannelLinkEdit(operation: ChannelLinkOperation, channels: readonly number[]): Promise<ChannelLinkEditPlan>;
  applyChannelLinkEdit(plan: ChannelLinkEditPlan, resume: boolean): Promise<Snapshot>;
  setCrossover(channel: number, pass: CrossoverPass, frequencyHz: number, mode: string, revision: string): Promise<CrossoverEditResult>;
}

export interface DesktopApi {
  getSelection(): Promise<DeviceSelection>;
  listDevices(): Promise<DeviceSummary[]>;
  getDeviceSnapshot(id: string): Promise<DeviceSnapshot>;
  listUsbDevices(): Promise<readonly UsbDevice[]>;
  connectDevice(target: DesktopTarget, savedLinkPlans: readonly ChannelLinkEditPlan[], identity: string): Promise<DeviceSelection>;
  selectDevice(id: string, identity: string): Promise<DeviceSelection>;
  disconnectDevice(identity: string): Promise<DeviceSelection>;
  forSelection(identity: string): DesktopDeviceApi;
}
