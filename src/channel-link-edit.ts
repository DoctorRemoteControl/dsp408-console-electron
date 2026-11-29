import { createHash } from 'node:crypto';
import {
  channelLinkAddresses, DSP408_V0104P, FIR408_V0115P, isCompactClassicFirmware, isMiniFirmware, meterChannelIndexes,
  presetSlotCount, readLinkWords, validLinkBank,
} from './protocol.js';
import type { ChannelLinkEditPlan, ChannelLinkOperation, Firmware, TcpTarget, TransportKind } from './types.js';

const FIRST_OUTPUT = 4;
export const FIR_TAP_LIMIT = 4096;

interface LinkEdit {
  readonly operation: ChannelLinkOperation;
  readonly channels: readonly number[];
  readonly members: readonly number[];
  readonly beforeMasks: readonly number[];
  readonly rows: readonly { selector: number; mask: number }[];
}

export function supportsChannelLinkEditing(firmware: Firmware, transport: TransportKind): boolean {
  if (transport === 'usb') return isMiniFirmware(firmware);
  return firmware === 'DSP408 V0104' || firmware === DSP408_V0104P || firmware === FIR408_V0115P ||
    isCompactClassicFirmware(firmware);
}

export function linkEditEndpoint(target: TcpTarget): string {
  return JSON.stringify([target.host.toLowerCase(), target.port]);
}

export function linkMasks(firmware: Firmware, blocks: ReadonlyMap<number, Uint8Array>): readonly number[] {
  const masks = readLinkWords([0, FIRST_OUTPUT].flatMap(index => channelLinkAddresses(firmware, index)), blocks);
  if (masks.some(mask => mask === null)) throw new Error('Both link banks must be read completely.');
  return masks as number[];
}

function memberBit(channel: number): number {
  return 1 << (channel < FIRST_OUTPUT ? channel : channel - FIRST_OUTPUT);
}

export function buildLinkEdit(
  firmware: Firmware, operation: ChannelLinkOperation, selected: readonly number[], beforeMasks: readonly number[],
): LinkEdit {
  const channels = meterChannelIndexes(firmware);
  const firstOutput = channels.indexOf(FIRST_OUTPUT);
  if (!Array.isArray(selected) || [...selected].some(channel => !channels.includes(channel))) {
    throw new Error('Choose valid channels.');
  }
  if (!Array.isArray(beforeMasks) || beforeMasks.length !== channels.length ||
      [...beforeMasks].some(value => !Number.isInteger(value) || value < 0 || value > 255) ||
      !validLinkBank(beforeMasks.slice(0, firstOutput)) || !validLinkBank(beforeMasks.slice(firstOutput))) {
    throw new Error('Both link banks must be complete and valid.');
  }
  if (operation === 'create') {
    const members = [...selected].sort((left, right) => left - right);
    if (members.length < 2 || new Set(members).size !== members.length ||
        members.some(channel => (channel < FIRST_OUTPUT) !== (members[0] < FIRST_OUTPUT) ||
          beforeMasks[channels.indexOf(channel)] !== memberBit(channel))) {
      throw new Error('Choose at least two distinct independent channels in the same bank.');
    }
    const groupMask = members.reduce((mask, channel) => mask | memberBit(channel), 0);
    // Keep the followers independent until the firmware has copied the leader's settings.
    const rows = members.map((channel, index) => ({ selector: channels.indexOf(channel), mask: index ? 0 : groupMask }));
    return { operation, channels: members, members, beforeMasks, rows };
  }
  if (operation !== 'dissolve' || selected.length !== 1) throw new Error('Choose one member of the group to dissolve.');
  const channel = selected[0];
  const start = channel < FIRST_OUTPUT ? 0 : firstOutput;
  const end = channel < FIRST_OUTPUT ? firstOutput : channels.length;
  const groupMask = beforeMasks.slice(start, end).find(mask => mask & memberBit(channel))!;
  const members = channels.slice(start, end).filter(member => groupMask & memberBit(member));
  if (members.length < 2) throw new Error('The selected channel is independent.');
  const rows = members.map(member => ({ selector: channels.indexOf(member), mask: memberBit(member) }));
  return { operation, channels: [channel], members, beforeMasks, rows };
}

export function masksAfter(edit: LinkEdit, steps: number): readonly number[] {
  const masks = [...edit.beforeMasks];
  for (const row of edit.rows.slice(0, steps)) masks[row.selector] = row.mask;
  return masks;
}

export function sameMasks(expected: readonly number[], actual: readonly number[]): boolean {
  return expected.length === actual.length && expected.every((word, index) => actual[index] === word);
}

export function linkEditProgress(edit: LinkEdit, actual: readonly number[]): number {
  for (let step = 0; step <= edit.rows.length; step++) {
    if (sameMasks(masksAfter(edit, step), actual)) return step;
  }
  throw new Error('The link banks no longer match the saved plan.');
}

export function configurationHash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function linkRecoverySignature(edit: LinkEdit, firmware: Firmware, bytes: Buffer): string {
  const stable = Buffer.from(bytes);
  const addresses = [0, FIRST_OUTPUT].flatMap(index => channelLinkAddresses(firmware, index));
  for (const { selector } of edit.rows) stable.writeUInt16LE(0, addresses[selector]);
  if (edit.operation === 'create') {
    const fir = firmware === FIR408_V0115P;
    const mini = isMiniFirmware(firmware);
    const mute = addresses.at(-1)! + 2;
    for (const row of edit.rows.slice(1)) {
      const channel = meterChannelIndexes(firmware)[row.selector];
      const input = channel < FIRST_OUTPUT;
      // Native copy stores start after the channel name and output routing words.
      const size = mini ? (input ? 14 : 62) : fir ? (input ? 128 : 88) : (input ? 130 : 84);
      const end = addresses[row.selector];
      stable.fill(0, end - size, end);
      stable[mute + (input ? 0 : 2)] &= ~memberBit(channel);
      if (!mini) stable.writeUInt16LE(0, mute + 4 + 2 * row.selector);
      if (mini && !input) {
        stable.writeUInt16LE(0, 412 + 2 * (channel - FIRST_OUTPUT));
        stable[428] &= ~memberBit(channel);
      }
      if (fir) stable.fill(0, 1460 + 8 * channel, 1468 + 8 * channel);
      if (!fir && !mini) {
        // The final three words hold input/output PEQ and input GEQ bypass flags.
        stable[bytes.length - (input ? 6 : 4)] &= ~memberBit(channel);
        if (input) stable[bytes.length - 2] &= ~memberBit(channel);
      }
    }
  }
  return configurationHash(stable);
}

export function verifyLinkFirBudget(edit: LinkEdit, firmware: Firmware, bytes: Buffer): number | null {
  if (firmware !== FIR408_V0115P) return null;
  const total = activeFirTaps(masksAfter(edit, edit.rows.length), bytes);
  if (total > FIR_TAP_LIMIT) throw new Error('The proposed groups exceed 4096 FIR taps.');
  return total;
}

// The FIR408 editor counts active taps of each owner once per linked member.
export function activeFirTaps(masks: readonly number[], bytes: Buffer): number {
  let total = 0;
  for (const [index, mask] of masks.entries()) {
    let members = 0;
    for (let bits = mask; bits; bits &= bits - 1) members++;
    if (index < FIRST_OUTPUT) {
      const taps = 142 + 138 * index;
      if (bytes.readUInt16LE(taps + 2) === 0) total += members * bytes.readUInt16LE(taps);
    } else {
      const record = 568 + 108 * (index - FIRST_OUTPUT);
      const type = bytes[record + 28];
      const taps = bytes.readUInt16LE(record + 34);
      if (bytes.readUInt16LE(record + 18) && type) total += members * (type === 4 ? taps : 256 + 32 * taps);
    }
  }
  return total;
}

export function restoreLinkPlan(
  saved: readonly ChannelLinkEditPlan[] | undefined, firmware: Firmware, endpoint: string, transport: TransportKind,
): ChannelLinkEditPlan | undefined {
  if (!Array.isArray(saved) || !supportsChannelLinkEditing(firmware, transport)) return undefined;
  for (const plan of saved) {
    if (plan?.firmware !== firmware || plan.endpoint !== endpoint || !Number.isInteger(plan.activeSlot) ||
        plan.activeSlot < 0 || plan.activeSlot > presetSlotCount(firmware) ||
        typeof plan.configHash !== 'string' || typeof plan.recoverySignature !== 'string' ||
        !/^[0-9a-f]{64}$/.test(plan.configHash) || !/^[0-9a-f]{64}$/.test(plan.recoverySignature) ||
        !Array.isArray(plan.members)) continue;
    try {
      const edit = buildLinkEdit(firmware, plan.operation, plan.channels, plan.beforeMasks);
      if (sameMasks(edit.members, plan.members)) return structuredClone(plan);
    } catch {
      // Ignore plans that cannot describe a valid starting configuration on this device.
    }
  }
  return undefined;
}
