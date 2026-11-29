import { CROSSOVER_MODES, decodeTestToneWords, gainDb } from './protocol.js';

const outputFilters = ['peak', 'low-shelf', 'high-shelf', 'lp12', 'hp12', 'allpass1', 'allpass2'];
const frequencyHz = (raw: number) => raw <= 300 ? 1000 * 2 ** ((raw - 170) / 30) : null;
const timeMs = (raw: number, max: number) => raw < max ? raw + 1 : null;

export function miniName(bytes: Buffer, directory = false): string {
  const name = bytes.toString('latin1');
  const text = directory ? name.replace(/\0/g, ' ') : name.split('\0', 1)[0];
  return text.replace(/[^\x20-\x7e]/g, '?');
}

function crossoverFilter(config: Buffer, start: number, pass: number) {
  const frequencyRaw = config.readUInt16LE(start + pass * 2);
  const modeRaw = config[start + 4 + pass];
  return { frequencyRaw, modeRaw, frequencyHz: frequencyHz(frequencyRaw), mode: modeRaw <= 10 ? CROSSOVER_MODES[modeRaw] : 'unknown' };
}

function peqBand(config: Buffer, start: number, bypassed: boolean) {
  const gainRaw = config.readUInt16LE(start);
  const frequencyRaw = config.readUInt16LE(start + 2);
  const qRaw = config[start + 4];
  const typeRaw = config[start + 5];
  const scale = qRaw <= 20 ? 100 : qRaw <= 61 ? 10 : 1;
  return {
    frequencyRaw, gainRaw, qRaw, typeRaw, frequencyHz: frequencyHz(frequencyRaw),
    gainDb: gainRaw <= 240 ? (gainRaw - 120) / 10 : null,
    q: qRaw <= 100 ? Math.round(scale * 2 ** ((qRaw - 16) / 12)) / scale : null,
    filterType: outputFilters[typeRaw] ?? 'unknown', bypassed,
  };
}

function miniDynamics(config: Buffer, start: number, output: boolean) {
  const attackRaw = config.readUInt16LE(start + (output ? 2 : 0));
  const releaseRaw = config.readUInt16LE(start + (output ? 4 : 2));
  const thresholdRaw = config.readUInt16LE(start + 6);
  const thresholdDb = thresholdRaw <= (output ? 220 : 180) ? thresholdRaw / 2 - 90 : null;
  const common = { attackMs: timeMs(attackRaw, 999), releaseMs: timeMs(releaseRaw, 3000), thresholdDb,
    attackRaw, releaseRaw, thresholdRaw };
  if (output) {
    const ratio = config[start], kneeRaw = config[start + 1];
    return { ...common, ratio, kneeRaw, kneeDb: kneeRaw <= 12 ? kneeRaw : null, bypassed: ratio <= 15 ? ratio === 0 : null };
  }
  const holdRaw = config.readUInt16LE(start + 4);
  return { ...common, holdRaw, holdMs: timeMs(holdRaw, 999), bypassed: thresholdDb === null ? null : thresholdRaw === 0 };
}

// Both USB identities return ten addressed blocks. Four input records precede
// four larger output records, followed by the mute, EQ and source words.
export function decodeMiniSettings(config: Buffer) {
  if (config.length !== 480) throw new Error('Invalid Mini DSP configuration size.');
  const channels = Array.from({ length: 8 }, (_, index) => {
    const output = index >= 4;
    const bankIndex = index % 4;
    const base = output ? 112 + 74 * bankIndex : 16 + 24 * bankIndex;
    const gainAddress = base + (output ? 66 : 18);
    const gain = config.readUInt16LE(gainAddress);
    const delay = output ? config.readUInt16LE(gainAddress + 4) : null;
    const dynamics = miniDynamics(config, base + (output ? 58 : 10), output);
    const scalars = {
      label: miniName(config.subarray(base, base + 8)), gainDb: gain <= 400 ? gainDb(gain) : null,
      muted: Boolean(config.readUInt16LE(output ? 410 : 408) & (1 << bankIndex)),
      polarityInverted: config.readUInt16LE(gainAddress + 2) !== 0,
      delayMs: delay !== null && delay <= 680 * 48 ? delay / 48 : null,
    };
    if (!output) return { ...scalars, mini: { dynamics } };
    const bandMask = config.readUInt16LE(412 + 2 * bankIndex);
    return { ...scalars, mini: {
      dynamics, routingMask: config.readUInt16LE(base + 8) & 15,
      crossover: { hp: crossoverFilter(config, base + 10, 0), lp: crossoverFilter(config, base + 10, 1) },
      globalBypassed: Boolean(config.readUInt16LE(428) & (1 << bankIndex)),
      bands: Array.from({ length: 7 }, (_, band) => peqBand(config, base + 16 + band * 6, Boolean(bandMask & (1 << band)))),
    } };
  });
  return { channels, testTone: decodeTestToneWords(config, 420) };
}

export type MiniChannelReadback = ReturnType<typeof decodeMiniSettings>['channels'][number];
