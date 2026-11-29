import images from './mini-preset-images.json';
import { decodeMiniSettings, miniName } from './mini-settings.js';
import type { MiniFirmware, PresetSlot } from './types.js';

export type MiniSimulationAction =
  | { action: 'read' }
  | { action: 'mute'; muted: boolean }
  | { action: 'recall'; slot: number }
  | { action: 'store'; slot: number; name: string; overwriteRevision: string | null };

const bytes = (key: keyof typeof images) => Buffer.from(images[key].join(''), 'hex');
const nameOf = (record: Buffer) => miniName(record.subarray(2, 16), true).trimEnd();

// In-memory working configuration and EEPROM records from the two V010 firmware replays.
export class MiniPresetSimulation {
  private readonly live = bytes('working');
  private readonly records = new Map([[0, bytes('factory')], [1, bytes('first')], [30, bytes('last')]]);
  private active = 7;

  constructor(readonly firmware: MiniFirmware) {
    if (firmware !== '4x4MINI V010' && firmware !== '4x4MINIPRO V010') throw new Error('Unknown Mini identity');
  }

  private row(slot: number): PresetSlot {
    const record = this.records.get(slot);
    return { slot, occupied: !!record, name: record ? nameOf(record) : slot === 2 ? 'Stale Old U02!' : '',
      revision: record?.toString('hex') ?? '' };
  }

  read() {
    return { firmware: this.firmware, active: { slot: this.active, name: nameOf(this.live) },
      slots: Array.from({ length: 31 }, (_, slot) => this.row(slot)), ...decodeMiniSettings(this.live) };
  }

  setMute(muted: boolean) {
    if (typeof muted !== 'boolean') throw new Error('Invalid mute value');
    const mask = this.live.readUInt16LE(410);
    this.live.writeUInt16LE(muted ? mask | 1 : mask & ~1, 410);
  }

  recall(slot: number) {
    const record = this.records.get(slot);
    if (!record) throw new Error('Select a stored preset');
    record.copy(this.live, 0, 0, 420);
    for (const offset of [420, 422, 428]) this.live.writeUInt16LE(0, offset);
    this.active = slot;
  }

  store(slot: number, name: string, overwriteRevision: string | null) {
    if (!Number.isInteger(slot) || slot < 1 || slot > 30) throw new Error('Select a user slot');
    if (typeof name !== 'string' || name.length > 14 || /[^\x20-\x7e]/.test(name)) throw new Error('Invalid preset name');
    const target = this.row(slot);
    if ((target.occupied ? target.revision : null) !== overwriteRevision) throw new Error('Confirm the current preset');
    this.live.write(name.padEnd(14, ' '), 2, 14, 'ascii');
    const previous = this.records.get(slot);
    const stored = Buffer.alloc(421);
    stored[0] = 0xff;
    stored[1] = previous?.[1] ?? 0;
    this.live.copy(stored, 2, 2, 421);
    this.records.set(slot, stored);
    this.active = slot;
  }

  apply(request: MiniSimulationAction) {
    switch (request.action) {
      case 'read': break;
      case 'mute': this.setMute(request.muted); break;
      case 'recall': this.recall(request.slot); break;
      case 'store': this.store(request.slot, request.name, request.overwriteRevision); break;
      default: throw new Error('Unknown simulation action');
    }
    return this.read();
  }
}
