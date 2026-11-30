import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { DesktopController } from '../src/controller.js';
import { encodeFrame } from '../src/protocol.js';
import { UsbTransport, type UsbHidHandle } from '../src/usb-transport.js';
import type { Firmware } from '../src/types.js';
import { simulatedDsp } from './simulated-dsp.js';

const classicAddresses = [154, 294, 434, 574, 678, 782, 886, 990, 1094, 1198, 1302, 1406];
const firAddresses = [152, 290, 428, 566, 674, 782, 890, 998, 1106, 1214, 1322, 1430];

function reply(command: number, values: readonly number[] = []): Buffer {
  return encodeFrame(Buffer.from([1, 0, values.length + 1, command, ...values]));
}

async function rig(t: TestContext, firmware: Firmware) {
  const fir = firmware.startsWith('FIR');
  const outputs = firmware.startsWith('DSP204') ? 4 : firmware.startsWith('DSP206') ? 6 : 8;
  const inputs = outputs === 8 ? 4 : 2;
  const addresses = fir ? firAddresses : outputs === 8 ? classicAddresses
    : [154, 294, ...Array.from({ length: outputs }, (_, index) => 394 + index * 100)];
  const data = Buffer.alloc(fir ? 1556 : outputs === 4 ? 724 : outputs === 6 ? 928 : 1448);
  addresses.forEach((address, index) => data.writeUInt16LE(1 << (index < inputs ? index : index - inputs), address));
  data.writeUInt16LE(230, addresses[0] - 6);
  data.writeUInt16LE(280, addresses[inputs - 1] - 6);
  const state = {
    slot: fir ? 19 : 20,
    changeAfterRow: undefined as undefined | ((index: number, mask: number, send: (frame: Buffer) => void) => Buffer | null),
    changeOnComplete: undefined as undefined | (() => Buffer),
  };
  const peer = await simulatedDsp(firmware, 'normal', (request, original, send) => {
    const index = request[4];
    if (request[3] === 0x14) return reply(0x14, [state.slot]);
    if (request[3] === 0x27) {
      return reply(0x24, [index, ...data.subarray(index * 50, index * 50 + 50)]);
    }
    if (request[3] === 0x12 && state.changeOnComplete) return state.changeOnComplete();
    if (request[3] === 0x3b) {
      const mask = request[5];
      const added = mask & ~data.readUInt16LE(addresses[index]);
      const first = index < inputs ? 0 : inputs;
      for (let other = index + 1; other < (first === 0 ? inputs : inputs + outputs); other++) {
        const bit = 1 << (other - first);
        if (!(added & bit)) continue;
        data.writeUInt16LE(data.readUInt16LE(addresses[index] - 6), addresses[other] - 6);
        if (fir) continue;
        const mute = addresses.at(-1)! + 2;
        data[mute + (first === 0 ? 0 : 2)] ^= bit;
        data.writeUInt16LE(0x1234, mute + 4 + 2 * other);
        data[data.length - (first === 0 ? 6 : 4)] ^= bit;
        if (first === 0) data[data.length - 2] ^= bit;
      }
      data.writeUInt16LE(mask, addresses[index]);
      return state.changeAfterRow ? state.changeAfterRow(index, mask, send) : reply(1);
    }
    return original;
  });
  const controller = new DesktopController();
  t.after(async () => { controller.disconnect(); await peer.close(); });
  const { host, port } = peer.target;
  return { controller, target: { host, port }, data, state, addresses, requests: peer.requests };
}

const linkTraffic = (requests: readonly Buffer[]) => requests.filter(request => [0x12, 0x3b].includes(request[3]))
  .map(request => [...request.subarray(3)]);
const addressed = (requests: readonly Buffer[]) => requests.filter(request => request[3] === 0x27).map(request => request[4]);

for (const firmware of ['DSP408 V0104', 'FIR408 V0115P'] as const) {
  test(`${firmware} checks leader-first creation and dissolution against both complete banks`, async t => {
    const { controller, target, data, addresses, requests } = await rig(t, firmware);
    const ready = await controller.connect(target);
    assert.ok(ready.linkEditEndpoint);
    requests.length = 0;
    const plan = await controller.planChannelLinkEdit('create', [3, 0, 1]);
    const count = firmware.startsWith('FIR') ? 32 : 29;
    const all = Array.from({ length: count }, (_, index) => index);
    const banks = [...new Set(addresses.map(address => Math.floor(address / 50)))];
    assert.deepEqual(plan.members, [0, 1, 3]);
    assert.deepEqual(addressed(requests), all);
    assert.deepEqual(linkTraffic(requests), []);
    requests.length = 0;
    const linked = await controller.applyChannelLinkEdit(plan, false);
    assert.deepEqual(linkTraffic(requests), [[0x3b, 0, 11], [0x3b, 1, 0], [0x3b, 3, 0], [0x12]]);
    assert.deepEqual(addressed(requests), [...all, ...banks, ...banks, ...banks, ...all]);
    assert.deepEqual(linked.channels[3].linkGroup, { owner: 0, members: [0, 1, 3] });
    assert.equal(data.readUInt16LE(addresses[3] - 6), 230);
    if (firmware === 'DSP408 V0104') assert.equal(linked.channels[3].gainDb, -5);
    while (controller.getSnapshot().awaitingFreshMeters) await delay(25);
    requests.length = 0;
    await assert.rejects(controller.applyChannelLinkEdit(plan, false), /review/i);
    assert.deepEqual(linkTraffic(requests), []);
    const dissolve = await controller.planChannelLinkEdit('dissolve', [3]);
    const independent = await controller.applyChannelLinkEdit(dissolve, false);
    assert.deepEqual(linkTraffic(requests), [[0x3b, 0, 1], [0x3b, 1, 2], [0x3b, 3, 8], [0x12]]);
    assert.deepEqual(independent.channels[3].linkGroup, { owner: 3, members: [3] });
    assert.equal(data.readUInt16LE(addresses[3] - 6), 230);
  });
}

test('rejects a stale review and refuses mismatched recovery intent without any writes', async t => {
  const { controller, target, data, state, requests } = await rig(t, 'DSP408 V0104');
  await controller.connect(target);
  const plan = await controller.planChannelLinkEdit('create', [0, 3]);
  requests.length = 0;
  data[40] ^= 1;
  await assert.rejects(controller.applyChannelLinkEdit(plan, false), /settings or preset changed/i);
  assert.deepEqual(linkTraffic(requests), []);

  data[40] ^= 1;
  controller.disconnect();
  await controller.connect(target, [plan]);
  requests.length = 0;
  await assert.rejects(controller.applyChannelLinkEdit({ ...plan, activeSlot: plan.activeSlot - 1 }, true), /saved/i);
  state.slot--;
  await assert.rejects(controller.applyChannelLinkEdit(plan, true), /settings or preset changed/i);
  assert.deepEqual(linkTraffic(requests), []);
});

test('a changed follower name or routing record blocks interrupted group recovery', async t => {
  const { controller, target, data, state, requests } = await rig(t, 'DSP408 V0104');
  await controller.connect(target);
  const plan = await controller.planChannelLinkEdit('create', [4, 11]);
  state.changeAfterRow = () => reply(1, [0]);
  await assert.rejects(controller.applyChannelLinkEdit(plan, false), /saved plan/i);
  state.changeAfterRow = undefined;
  data[1312] ^= 1;
  await controller.connect(target, [plan]);
  requests.length = 0;
  await assert.rejects(controller.applyChannelLinkEdit(plan, true), /settings or preset changed/i);
  assert.deepEqual(linkTraffic(requests), []);
});

test('explicit recovery after an applied row with lost ACK does not repeat that row or complete on reconnect', async t => {
  const { controller, target, state, requests } = await rig(t, 'DSP408 V0104');
  await controller.connect(target);
  const plan = await controller.planChannelLinkEdit('create', [0, 2, 3]);
  requests.length = 0;
  state.changeAfterRow = () => reply(1, [0]); // Well-framed yet invalid ACK.
  await assert.rejects(controller.applyChannelLinkEdit(plan, false), /saved plan/i);
  assert.equal(controller.getSnapshot().phase, 'error');
  assert.deepEqual(linkTraffic(requests), [[0x3b, 0, 13]]);
  state.changeAfterRow = undefined;
  const restored = new DesktopController();
  t.after(() => { restored.disconnect(); });
  const reconnected = await restored.connect(target, [plan]);
  assert.equal(reconnected.channels[0].linkGroup, null);
  assert.deepEqual(linkTraffic(requests), [[0x3b, 0, 13]]);
  await assert.rejects(restored.applyChannelLinkEdit(plan, false), /review/i);
  const result = await restored.applyChannelLinkEdit(plan, true);
  assert.deepEqual(linkTraffic(requests), [[0x3b, 0, 13], [0x3b, 2, 0], [0x3b, 3, 0], [0x12]]);
  assert.deepEqual(result.channels[2].linkGroup, { owner: 0, members: [0, 2, 3] });
});

test('stops before the next command when preset or either link bank changes', async t => {
  for (const otherBank of [false, true]) {
    const { controller, target, data, addresses, state, requests } = await rig(t, 'FIR408 V0115P');
    await controller.connect(target);
    const plan = await controller.planChannelLinkEdit('create', [0, 3]);
    requests.length = 0;
    state.changeAfterRow = () => {
      if (otherBank) data.writeUInt16LE(3, addresses[4]);
      else state.slot--;
      return reply(1);
    };
    await assert.rejects(controller.applyChannelLinkEdit(plan, false), /saved plan/i);
    assert.deepEqual(linkTraffic(requests), [[0x3b, 0, 9]]);
    assert.equal(controller.getSnapshot().phase, 'error');
  }
});

test('checks the 4096 FIR tap limit over both banks, including generated filters', async t => {
  const { controller, target, data, requests } = await rig(t, 'FIR408 V0115P');
  await controller.connect(target);
  requests.length = 0;
  data.writeUInt16LE(1024, 142); // InA times two after linking.
  data.writeUInt16LE(1, 586); // Out1 is FIR mode.
  data[596] = 3;
  data.writeUInt16LE(56, 602); // 256 + 32 * 56 = 2048.
  const exact = await controller.planChannelLinkEdit('create', [0, 3]);
  assert.equal(exact.firTaps, 4096);
  data.writeUInt16LE(1, 280); // InB stays independent.
  await assert.rejects(controller.planChannelLinkEdit('create', [0, 3]), /4096 FIR taps/i);
  assert.deepEqual(linkTraffic(requests), []);
});

test('rejects invalid channels and read-only FIR408 V0113P before a link write', async t => {
  const { controller, target, requests } = await rig(t, 'FIR408 V0113P');
  await controller.connect(target);
  requests.length = 0;
  await assert.rejects(controller.planChannelLinkEdit('create', [0, 3]), /supported LAN firmware/i);
  assert.deepEqual(linkTraffic(requests), []);
  const classic = await rig(t, 'DSP408 V0104');
  await classic.controller.connect(classic.target);
  classic.requests.length = 0;
  for (const members of [[0, 0], [0, 11], [1, 12]]) {
    await assert.rejects(classic.controller.planChannelLinkEdit('create', members), /channels/i);
  }
  assert.deepEqual(linkTraffic(classic.requests), []);
});

for (const firmware of ['DSP204 V0104', 'DSP204 V0104P', 'DSP206 V0104', 'DSP206 V0104P', 'DSP408 V0104P'] as const) {
  test(`${firmware} uses the actual output selector and preserves unrelated tail settings`, async t => {
    const { controller, target, data, addresses, requests } = await rig(t, firmware);
    await controller.connect(target);
    requests.length = 0;
    const outputs = firmware.startsWith('DSP204') ? 4 : firmware.startsWith('DSP206') ? 6 : 8;
    const inputs = outputs === 8 ? 4 : 2;
    const count = Math.ceil(data.length / 50);
    const plan = await controller.planChannelLinkEdit('create', [outputs + 3, 4]);
    assert.deepEqual(plan.members, [4, outputs + 3]);
    assert.deepEqual(addressed(requests), Array.from({ length: count }, (_, index) => index));
    const linked = await controller.applyChannelLinkEdit(plan, false);
    assert.deepEqual(linkTraffic(requests), [[0x3b, inputs, 1 | 1 << (outputs - 1)], [0x3b, inputs + outputs - 1, 0], [0x12]]);
    assert.deepEqual(linked.channels.at(-1)?.linkGroup, { owner: 4, members: [4, outputs + 3] });
    assert.equal(data[addresses.at(-1)! + 4], 1 << (outputs - 1));
  });
}

test('resume after unacknowledged completion sends only completion and fresh addressed readback', async t => {
  const { controller, target, state, requests } = await rig(t, 'DSP408 V0104');
  await controller.connect(target);
  const plan = await controller.planChannelLinkEdit('create', [0, 1]);
  state.changeOnComplete = () => reply(1, [1]);
  await assert.rejects(controller.applyChannelLinkEdit(plan, false), /saved plan/i);
  state.changeOnComplete = undefined;
  requests.length = 0;
  await controller.connect(target, [plan]);
  assert.deepEqual(linkTraffic(requests), []);
  requests.length = 0;
  await controller.applyChannelLinkEdit(plan, true);
  assert.deepEqual(linkTraffic(requests), [[0x12]]);
  assert.equal(addressed(requests).length, 58);
});

test('the final addressed read rejects changes outside the copy footprint', async t => {
  const { controller, target, data, state, requests } = await rig(t, 'DSP408 V0104');
  await controller.connect(target);
  const plan = await controller.planChannelLinkEdit('create', [0, 3]);
  requests.length = 0;
  state.changeOnComplete = () => {
    data[40] ^= 1;
    return reply(1);
  };
  await assert.rejects(controller.applyChannelLinkEdit(plan, false), /saved plan/i);
  assert.deepEqual(linkTraffic(requests), [[0x3b, 0, 9], [0x3b, 3, 0], [0x12]]);
  assert.equal(controller.getSnapshot().phase, 'error');
});

test('saved recovery guards unmodified channels and stable tail settings', async t => {
  const { controller, target, data, state, requests } = await rig(t, 'DSP206 V0104P');
  await controller.connect(target);
  const plan = await controller.planChannelLinkEdit('create', [0, 1]);
  state.changeAfterRow = () => reply(1, [0]);
  await assert.rejects(controller.applyChannelLinkEdit(plan, false), /saved plan/i);
  const followerMute = data[896];
  data[896] ^= 1; // Leader mute is stable even though the adjacent follower bit can change.
  await controller.connect(target, [plan]);
  requests.length = 0;
  await assert.rejects(controller.applyChannelLinkEdit(plan, true), /settings or preset changed/i);
  assert.deepEqual(linkTraffic(requests), []);
  data[896] = followerMute;
  data[918] ^= 1; // The stored test tone is outside the copy footprint.
  await assert.rejects(controller.applyChannelLinkEdit(plan, true), /settings or preset changed/i);
  assert.deepEqual(linkTraffic(requests), []);
});

for (const model of ['4x4MINI V010', '4x4MINIPRO V010'] as const) {
  test(`${model} requires exact USB identity and applies only supported link commands`, async t => {
    const data = Buffer.alloc(480);
    const addresses = [38, 62, 86, 110, 184, 258, 332, 406];
    for (const [index, address] of addresses.entries()) data.writeUInt16LE(1 << (index % 4), address);
    data.writeUInt16LE(220, 178);
    data.writeUInt16LE(280, 400);
    data.write('Follower', 334, 'ascii');
    data[342] = 3;
    const requests: Buffer[] = [];
    let identity: string = model + ' ';
    let transport: UsbTransport;
    const controller = new DesktopController(async (_path, signal) => {
      let input: Buffer | undefined;
      const handle: UsbHidHandle = {
        async write(report) {
          const request = Buffer.from(report).subarray(3, 6 + report[5]);
          requests.push(request);
          const [command, index, mask] = request.subarray(3);
          switch (command) {
            case 0x10: input = reply(command, [0x1f]); break;
            case 0x13: input = reply(command, [...Buffer.from(identity, 'ascii')]); break;
            case 0x14: input = reply(command, [30]); break;
            case 0x27: input = reply(0x24, [index, ...data.subarray(50 * index, 50 * (index + 1))]); break;
            case 0x40: input = reply(command, Array(27).fill(0)); break;
            case 0x3b:
              if (index === 4 && mask === 9) {
                data.copy(data, 344, 122, 184);
                data[410] ^= 8;
                data.writeUInt16LE(9, 418);
                data[428] ^= 8;
              }
              data.writeUInt16LE(mask, addresses[index]);
              input = reply(1);
              break;
            case 0x12: input = reply(1); break;
            default: throw new Error(`Unexpected USB command ${command.toString(16)}`);
          }
          return 65;
        },
        async read() {
          const response = input;
          input = undefined;
          return response;
        },
        async close() {},
      };
      transport = new UsbTransport(handle, signal, false, 'usb:verified-interface');
      return transport;
    });
    t.after(() => controller.disconnect());
    const target = { transport: 'usb', devicePath: '/dev/hidraw4' } as const;
    const padded = await controller.connect(target);
    assert.equal(padded.linkEditEndpoint, undefined);
    await assert.rejects(controller.planChannelLinkEdit('create', [4, 7]), /confirmed Mini USB/i);
    identity = model;
    const connected = await controller.connect(target);
    assert.equal(connected.linkEditEndpoint, 'usb:verified-interface');
    await assert.rejects(transport!.request(Buffer.from([0, 1, 3, 0x3b, 8, 1]), () => true), /Unsupported DSP USB request/);
    await assert.rejects(transport!.request(Buffer.from([0, 1, 3, 0x3b, 4, 16]), () => true), /Unsupported DSP USB request/);
    await assert.rejects(transport!.request(Buffer.from([0, 1, 4, 0x34, 11, 0, 1]), () => true), /read-only/);
    const sent = requests.length;
    for (const [selector, mask] of [[0, 2], [2, 5], [5, 4], [6, 5]]) {
      await assert.rejects(transport!.request(Buffer.from([0, 1, 3, 0x3b, selector, mask]), () => true),
        /Unsupported DSP USB request/);
    }
    assert.equal(requests.length, sent);
    requests.length = 0;
    const plan = await controller.planChannelLinkEdit('create', [7, 4]);
    assert.equal(plan.activeSlot, 30);
    assert.deepEqual(addressed(requests), Array.from({ length: 10 }, (_, index) => index));
    const linked = await controller.applyChannelLinkEdit(plan, false);
    assert.deepEqual(linkTraffic(requests), [[0x3b, 4, 9], [0x3b, 7, 0], [0x12]]);
    assert.deepEqual(linked.channels[7].linkGroup, { owner: 4, members: [4, 7] });
    assert.equal(linked.channels[7].label, 'Follower');
    assert.equal(linked.channels[7].mini?.routingMask, 3);
    assert.equal(linked.channels[7].gainDb, -6);
  });
}
