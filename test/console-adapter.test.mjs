import assert from "node:assert/strict";
import { test } from "node:test";
import { createHost } from "../console/console-adapter.js";
import { createFaderRuntime } from "../console/fader-runtime.js";
import { DesktopController } from "../dist/src/controller.js";
import { MiniPresetSimulation } from "../dist/src/mini-simulation.js";
import { usbProcessingPeer } from "../dist/test/usb-processing-fixture.js";
import { simulatedDsp, interruptedCompactLinkDsp } from "../dist/test/simulated-dsp.js";

function storage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  };
}

test("FIR408 over native TCP preserves Out8 gain, readback, preset and stale session guards", async () => {
  const dsp = await simulatedDsp("FIR408 V0113P");
  const controller = new DesktopController();
  const host = createHost(controller, storage(), storage());
  const target = { transport: "tcp", address: dsp.target.host, port: dsp.target.port };
  try {
    await host.connect(target);
    assert.equal((await host.describe()).outputs.at(-1), "Out8");
    const status = await host.request("status");
    assert.equal(status.channels.find((row) => row.id === "Out8").gain_db, 0);
    const silent = (await host.request("meters")).channels[0];
    assert.equal(silent.level_db, -60);
    assert.equal(silent.editor_level_db, -140);
    const body = { channel: "Out8", value: "-1.5950000000000000001e1", settings_version: status.settings_version };
    for (const value of ["0x0a", "0b10", "0o10", "NaN", "1e309", ""]) {
      await assert.rejects(host.request("gain", { method: "POST", body: { ...body, value } }), /invalid numeric/i);
    }
    assert.ok(!dsp.requests.some((packet) => packet[3] === 0x34));
    const confirmed = await host.request("gain", { method: "POST", body });
    assert.equal(confirmed.readback.gain_db, -16);
    await assert.rejects(host.request("gain", { method: "POST", body }), { httpStatus: 409 });
    const peq = await host.request("peq-json", { query: { channel: "Out8" } });
    assert.equal(peq.bands.length, 9);
    const matrix = await host.request("matrix-json");
    assert.equal(matrix.outputs[7].inputs[3].channel, "InD");
    const dirs = await host.request("presets-json");
    assert.equal(dirs.slots.length, 19);
    assert.equal(dirs.active_slot, "F00");
    await host.disconnect();
    await host.connect(target);
    await assert.rejects(host.request("gain", { method: "POST", body }), { httpStatus: 409 });
  } finally {
    await host.disconnect();
    await dsp.close();
  }
});

test("FIR backup reads the complete Out8 window and the live filename without a write", async () => {
  const { encodeFrame } = await import("../dist/src/protocol.js");
  let name = Buffer.from("Spectrum");
  let empty = false;
  const coefficients = Array.from({ length: 512 }, (_, index) => index / 512);
  const dsp = await simulatedDsp("FIR408 V0113P", "normal", (request, reply) => {
    if (request[3] === 0x27 && (request[4] === 30 || request[4] === 31)) {
      const payload = Buffer.from(reply.subarray(2, -3));
      if (request[4] === 30) name.copy(payload, 5 + 48, 0, 2);
      else name.copy(payload, 5, 2);
      return encodeFrame(payload);
    }
    if (request[3] !== 0x56) return reply;
    const window = request.readUInt16LE(5);
    const payload = Buffer.alloc(59, 0xff);
    payload.set([1, 0, 56, 0x56, 0, window >>> 8, window & 0xff]);
    for (let slot = 0; !empty && slot < 13; slot++) {
      const tap = window * 13 + slot - 15360;
      if (tap >= 0 && tap < coefficients.length) payload.writeFloatLE(coefficients[tap], 7 + slot * 4);
    }
    return encodeFrame(payload);
  });
  const host = createHost(new DesktopController(), storage(), storage());
  try {
    await host.connect({ transport: "tcp", address: dsp.target.host, port: dsp.target.port });
    const profile = await host.describe();
    assert.ok(profile.reads.includes("fir-backup"));
    assert.deepEqual(profile.readChannels["fir-backup"], ["InA", "InB", "Out8"]);
    assert.ok(!profile.writes.includes("fir-backup"));
    const start = dsp.requests.length;
    await assert.rejects(host.request("fir-backup", { query: { channel: "Out1" } }), { httpStatus: 404 });
    name = Buffer.from("Measured");
    const query = { channel: "Out8" };
    assert.deepEqual(await host.request("fir-backup", { query }),
      { firmware: "FIR408 V0113P", channel: "Out8", name: "Measured", coefficients });
    assert.deepEqual(dsp.requests.slice(start).filter(request => request[3] !== 0x40).map(request => request[3]),
      [...Array(40).fill(0x56), 0x27, 0x27]);
    empty = true;
    await assert.rejects(host.request("fir-backup", { query }), { httpStatus: 409 });
  } finally {
    await host.disconnect();
    await dsp.close();
  }
});

test("Mini simulator keeps edits independent by firmware and verifies each requested revision", async () => {
  const states = new Map();
  const native = {
    disconnect: () => ({ phase: "disconnected", channels: [] }),
    getSnapshot: () => ({ phase: "disconnected", channels: [] }),
    miniSimulation(firmware, action) {
      if (!states.has(firmware)) states.set(firmware, new MiniPresetSimulation(firmware));
      return states.get(firmware).apply(action);
    }
  };
  const host = createHost(native, storage(), storage());
  const targets = await host.listTargets("simulation");
  await host.connect({ transport: "simulation", id: targets[0].id });
  const directory = await host.request("presets-json");
  const body = { slot: "U02", revision: String(directory.simulation_revision), name: "Bühne €" };
  await host.request("simulation-store", { method: "POST", body });
  assert.equal((await host.request("status")).preset_name, body.name);
  await assert.rejects(host.request("simulation-store", { method: "POST", body }), { httpStatus: 409 });
  await host.connect({ transport: "simulation", id: targets[1].id });
  assert.equal((await host.request("status")).preset_name, "Unsaved Live");
  await host.connect({ transport: "simulation", id: targets[0].id });
  assert.equal((await host.request("status")).preset_name, body.name);
});

test("stale device-side gain is detected before the controller sends a gain write", async () => {
  let changed = false;
  const { encodeFrame } = await import("../dist/src/protocol.js");
  const dsp = await simulatedDsp("FIR408 V0113P", "normal", (request, reply) => {
    if (changed && request[3] === 0x27 && request[4] === 28 && reply) {
      const payload = Buffer.from(reply.subarray(2, -3));
      payload.writeUInt16LE(270, 5 + 24);
      return encodeFrame(payload);
    }
    return reply;
  });
  const controller = new DesktopController(),
    host = createHost(controller, storage(), storage());
  try {
    await host.connect({ transport: "tcp", address: dsp.target.host, port: dsp.target.port });
    const { settings_version } = await host.request("status");
    changed = true;
    await assert.rejects(
      host.request("gain", { method: "POST", body: { channel: "Out8", value: "-6", settings_version } }),
      { httpStatus: 409 }
    );
    assert.ok(!dsp.requests.some((p) => p[3] === 0x34));
  } finally {
    await host.disconnect();
    await dsp.close();
  }
});

test("compact TCP recovery survives renderer recreation and resumes only the unfinished link rows", async () => {
  const peer = await interruptedCompactLinkDsp();
  const controller = new DesktopController(),
    persistent = storage(),
    tab = storage();
  let host = createHost(controller, persistent, tab);
  const target = { transport: "tcp", address: peer.target.host, port: peer.target.port };
  try {
    await host.connect(target);
    assert.deepEqual((await host.describe()).inputs, ["InA", "InB"]);
    const plan = await host.request("link-edit-preview", {
      method: "POST",
      body: { value: "create", channel: "Out1+Out4" }
    });
    assert.deepEqual(plan.members, ["Out1", "Out4"]);
    const apply = { method: "POST", body: { value: plan.plan, arg1: "1" } };
    await assert.rejects(host.request("link-edit-apply", apply));
    const sent = () => peer.requests.filter((p) => p[3] === 0x3b).map((p) => [...p.subarray(4)]);
    assert.deepEqual(sent(), [[2, 9]]);
    await host.disconnect();
    host = createHost(controller, persistent, storage());
    await host.connect(target);
    const capabilities = await host.request("link-edit-capabilities");
    assert.deepEqual(capabilities.saved_plan, plan);
    assert.deepEqual(sent(), [[2, 9]]);
    await host.request("link-edit-apply", apply);
    assert.deepEqual(sent(), [
      [2, 9],
      [5, 0]
    ]);
    assert.equal((await host.request("link-edit-capabilities")).saved_plan, undefined);
  } finally {
    await host.disconnect();
    await peer.close();
  }
});

test("FIR Out8 PEQ change uses band nine and the review revision on the native wire", async () => {
  const { encodeFrame } = await import("../dist/src/protocol.js");
  const image = Buffer.alloc(1556);
  for (let output = 0; output < 8; output++) image.writeUInt16LE(1 << output, 674 + 108 * output);
  for (let band = 0; band < 9; band++) Buffer.from("7800aa001500", "hex").copy(image, 1360 + band * 6);
  const peer = await simulatedDsp("FIR408 V0113P", "normal", (packet, original) => {
    if (packet[3] === 0x27) {
      const offset = packet[4] * 50;
      const data = image.subarray(offset, offset + 50);
      return encodeFrame(Buffer.concat([Buffer.from([1, 0, data.length + 2, 0x24, packet[4]]), data]));
    }
    if (packet[3] === 0x33) {
      const band = packet[5];
      packet.copy(image, 1360 + band * 6, 6, 12);
      image.writeUInt16LE(packet[12] ? 1 << band : 0, 1458);
    }
    return original;
  });
  const controller = new DesktopController(),
    host = createHost(controller, storage(), storage());
  try {
    await host.connect({ transport: "tcp", address: peer.target.host, port: peer.target.port });
    const peq = await host.request("peq-json", { query: { channel: "Out8" } });
    const body = {
      channel: "Out8",
      value: "9",
      arg1: "1000",
      arg2: "1",
      arg3: "-1.999999999999999999e0",
      arg4: "low-shelf",
      arg5: "on",
      settings_version: peq.settings_version
    };
    for (const arg3 of ["12.000000000000000001", "-12.000000000000000001"]) {
      await assert.rejects(host.request("peq", { method: "POST", body: { ...body, arg3 } }), { httpStatus: 400 });
    }
    const result = await host.request("peq", { method: "POST", body });
    assert.deepEqual(
      [result.readback.band, result.readback.type, result.readback.gain_db, result.readback.bypass],
      [9, "low-shelf", -1.9, true]
    );
    await assert.rejects(host.request("peq", { method: "POST", body }), { httpStatus: 409 });
    const writes = peer.requests.filter((p) => p[3] === 0x33);
    assert.equal(writes.length, 1);
    assert.deepEqual([...writes[0].subarray(4, 8)], [11, 8, 101, 0]);
  } finally {
    await host.disconnect();
    await peer.close();
  }
});

test("FIR routing preserves the first decimal digit of a typed matrix gain before native IPC", async () => {
  const { encodeFrame } = await import("../dist/src/protocol.js");
  const image = Buffer.alloc(1556);
  const peer = await simulatedDsp("FIR408 V0113P", "normal", (packet, reply) => {
    if (packet[3] === 0x41) packet.copy(image, 578, 6, 8); // Out1, InA
    if (packet[3] !== 0x27) return reply;
    const block = image.subarray(packet[4] * 50, packet[4] * 50 + 50);
    return encodeFrame(Buffer.concat([Buffer.from([1, 0, block.length + 2, 0x24, packet[4]]), block]));
  });
  const controller = new DesktopController();
  const host = createHost(controller, storage(), storage());
  try {
    await host.connect({ transport: "tcp", address: peer.target.host, port: peer.target.port });
    const { settings_version } = await host.request("matrix-json");
    const body = { channel: "Out1", value: "InA", arg1: "-8.999999999999999999e-1", settings_version };
    await host.request("matrix-gain", { method: "POST", body });
    const { outputs } = await host.request("matrix-json");
    assert.equal(outputs[0].inputs[0].gain_db, -0.8);
    assert.deepEqual(peer.requests.filter(packet => packet[3] === 0x41).map(packet => packet.readUInt16LE(6)), [272]);
  } finally {
    await host.disconnect();
    await peer.close();
  }
});

test("Mini USB readback offers four physical outputs, seven EQ bands and a read-only preset directory", async () => {
  const firmware = "4x4MINIPRO V010";
  const image = new MiniPresetSimulation(firmware).read();
  const ids = ["InA", "InB", "InC", "InD", "Out1", "Out2", "Out3", "Out4"];
  const state = {
    firmware, phase: "connected", transport: "usb", activePreset: image.active,
    channels: image.channels.map((c, index) => ({ ...c, index, name: ids[index], linkGroup: image.linkGroups[index] }))
  };
  const host = createHost({
    getSnapshot: () => state,
    getMiniSettings: () => state,
    getPresets: () => image
  }, storage(), storage());
  const profile = await host.describe();
  assert.deepEqual(profile.outputs, ids.slice(4));
  const bands = await host.request("peq-json", { query: { channel: "Out4" } });
  assert.equal(bands.bands.length, 7);
  const matrix = await host.request("matrix-json");
  assert.deepEqual(matrix.outputs[3].inputs.map(row => row.enabled), [false, false, false, true]);
  const links = await host.request("mini-links-json");
  assert.deepEqual(links.outputs.groups, profile.outputs.map(output => [output]));
  const directory = await host.request("presets-json");
  assert.equal(directory.slots.at(-1).slot, "U30");
  assert.equal(directory.active_name, image.active.name);
  assert.equal(directory.active_slot, "U07");
  for (const operation of ["peq", "test-tone-sine", "preset-store", "simulation-store", "simulation-recall"]) {
    assert.ok(!profile.writes.includes(operation));
    await assert.rejects(host.request(operation, { method: "POST", body: {} }), { httpStatus: 403 });
  }
});

test("direct USB processing capabilities follow the native identity check, channel bank and link state", async () => {
  const state = {
    firmware: "FIR408 V0113P", phase: "connected", transport: "usb",
    channels: ["InA", "InB", "InC", "InD", "Out1", "Out2", "Out3", "Out4", "Out5", "Out6", "Out7", "Out8"]
      .map((name, index) => ({ index, name, linkGroup: { owner: index, members: [index] } }))
  };
  const host = createHost({ getSnapshot: () => state }, storage(), storage());
  assert.deepEqual((await host.describe()).writes, []);
  state.usbProcessingWritable = true;
  state.channels[0].linkGroup = state.channels[1].linkGroup = { owner: 0, members: [0, 1] };
  state.channels[7].linkGroup = null;
  const profile = await host.describe();
  assert.deepEqual(profile.writes.sort(), ["gate", "input-compressor", "limiter", "peq"]);
  assert.deepEqual(profile.writeChannels["--set-input-compressor"], ["InC", "InD"]);
  assert.deepEqual(profile.writeChannels["--set-gate"], ["InC", "InD"]);
  assert.equal(profile.writeChannels["--set-peq"].includes("Out4"), false);
  assert.equal(profile.writeChannels["--set-limiter"].includes("Out4"), false);
  state.firmware = "DSP408 V0104P";
  assert.deepEqual((await host.describe()).writes, []);
});

test("full-size Ethernet PEQ capabilities exclude followers, linked owners and unknown groups", async () => {
  for (const firmware of ["FIR408 V0113P", "DSP408 V0104"]) {
    const state = {
      firmware, phase: "connected", transport: "tcp",
      channels: ["InA", "InB", "InC", "InD", "Out1"].map((name, index) => ({
        index, name, linkGroup: index < 2 ? { owner: 0, members: [0, 1] } :
          index === 2 ? null : { owner: index, members: [index] }
      }))
    };
    const host = createHost({ getSnapshot: () => state }, storage(), storage());
    assert.deepEqual((await host.describe()).writeChannels["--set-peq"], ["InD", "Out1"]);
  }
});

for (const firmware of ["FIR408 V0113P", "DSP408 V0104"]) {
  test(`${firmware} USB thresholds and knees preserve the decimal entry through to readback`, async () => {
    const fir = firmware === "FIR408 V0113P";
    const peer = usbProcessingPeer(firmware);
    const controller = new DesktopController(async () => peer.open());
    const host = createHost(controller, storage(), storage());
    try {
      await host.connect({ transport: "usb", id: "/dev/hidraw9" });
      const { settings_version } = await host.request("limiters-json");
      const body = { channel: "Out8", value: "1.49999999999999999999", settings_version,
        ...(fir ? { arg1: "15", arg2: "10", arg3: "100", arg4: "3" } :
          { arg1: "10", arg2: "100", arg3: "2.99999999999999999999" }) };
      const attack = fir ? "arg2" : "arg1";
      await assert.rejects(host.request("limiter", { method: "POST", body: {
        ...body, [attack]: "9.999999999999999999999"
      } }), { httpStatus: 400 });
      assert.equal(peer.requests.filter(packet => packet[3] === 0x3f).length, 0);
      // Exact integer values written in decimal or exponential notation remain valid.
      body[attack] = "1.00e1";
      if (fir) {
        await assert.rejects(host.request("limiter", { method: "POST", body: { ...body, arg4: "3.00000000000000000001" } }),
          { httpStatus: 400 });
      }
      await host.request("limiter", { method: "POST", body });
      const { outputs } = await host.request("limiters-json");
      const confirmed = outputs.at(-1);
      assert.deepEqual([confirmed.threshold_db, confirmed.knee_db], [1, fir ? 3 : 2]);
      assert.deepEqual(peer.requests.filter(packet => packet[3] === 0x3f).map(packet => packet.readUInt16LE(fir ? 13 : 11)), [182]);
    } finally {
      await host.disconnect();
    }
  });
}

test("Fader gain and threshold reach the verified FIR408 USB write path", async () => {
  const peer = usbProcessingPeer("FIR408 V0113P");
  peer.image.writeUInt16LE(280, peer.links[11] - 6);
  const controller = new DesktopController(async () => peer.open());
  const host = createHost(controller, storage(), storage());
  try {
    await host.connect({ transport: "usb", id: "/dev/hidraw9" });
    const description = await host.describe();
    const device = {
      host: description, firmware: description.firmware,
      inputIds: description.inputs, outputIds: description.outputs,
      channels: new Map(), canRead: op => description.reads.includes(op),
      writableStatus: () => true, queueTask: callback => callback(), operationUrl: op => op,
      request: (op, options) => host.request(op, { ...options, body: Object.fromEntries(options.body) }),
    };
    const runtime = createFaderRuntime(device, {
      settingSupported: (operation, channel) => description.writeChannels[`--set-${operation}`]?.includes(channel),
      readStructured: op => host.request(op), isCurrent: () => true,
    });
    const bindings = ["gain", "limiter-threshold"].map(parameter => ({
      channel: "Out8", source: "trim", deviceId: "@selected", parameter,
    }));
    await runtime.capture(bindings);
    assert.ok(!peer.requests.some(packet => [0x34, 0x3f].includes(packet[3])));
    const result = await runtime.apply(bindings.map(binding => ({ ...binding, offset: -2 })));
    assert.equal(result.error, undefined);
    assert.deepEqual(result.entries.map(({ state, current }) => [state, current]), [["confirmed", -2], ["confirmed", -2]]);
  } finally {
    await host.disconnect();
  }
});

test("USB crossover keeps a pass with unknown Q read-only while the other pass accepts a checked edit", async () => {
  const peer = usbProcessingPeer("FIR408 V0113P");
  peer.image[1350] = 37; // Out8 high-pass Q
  peer.image.writeUInt16LE(3, peer.links[4]);
  peer.image.writeUInt16LE(0, peer.links[5]);
  const controller = new DesktopController(async () => peer.open());
  const host = createHost(controller, storage(), storage());
  try {
    await host.connect({ transport: "usb", id: "/dev/hidraw9" });
    const profile = await host.describe();
    const independent = ["Out3", "Out4", "Out5", "Out6", "Out7", "Out8"];
    assert.deepEqual(profile.writeChannels["--set-crossover"], independent);
    assert.deepEqual(profile.writeChannels["--set-fir-mode"], independent);
    assert.equal(profile.writes.includes("fir-generator"), false);
    const snapshot = await host.request("crossovers-json");
    assert.equal(snapshot.outputs.at(-1).hp.writable, false);
    const body = { channel: "Out8", value: "hp", arg1: "1000", arg2: "lr24", settings_version: snapshot.settings_version };
    await assert.rejects(host.request("crossover", { method: "POST", body }), { httpStatus: 403 });
    const lp = await host.request("crossover", { method: "POST", body: { ...body, value: "lp" } });
    assert.equal(lp.readback.lp.mode, "lr24");
    assert.equal(lp.readback.hp.writable, false);
    assert.deepEqual(peer.requests.filter(p => [0x31, 0x32].includes(p[3])).map(p => p.subarray(3).toString("hex")),
      ["310baa000a1d"]);
  } finally {
    await host.disconnect();
  }
});

for (const op of ["links-json", "link-edit-capabilities"]) {
  test(`a cold Mini ${op} read uses the physical link groups`, async () => {
    const firmware = "4x4MINI V010";
    const image = new MiniPresetSimulation(firmware).read();
    const channels = ["InA", "InB", "InC", "InD", "Out1", "Out2", "Out3", "Out4"]
      .map((name, index) => ({ name, index }));
    const state = { firmware, phase: "connected", transport: "usb", channels, linkEditEndpoint: "usb:mini" };
    const host = createHost({
      getSnapshot: () => state,
      getMiniSettings: () => ({ ...state, channels: channels.map((c, i) => ({ ...c, linkGroup: image.linkGroups[i] })) })
    }, storage(), storage());
    const links = await host.request(op);
    assert.deepEqual([...links.inputs, ...links.outputs].map(row => row.state), Array(8).fill("independent"));
  });
}

function presetHost(occupied) {
  const state = { firmware: "DSP408 V0104", phase: "connected", transport: "tcp", channels: [] };
  const dir = { active: { slot: 2, name: "Console", revision: "43" + "00".repeat(13) }, slots: [
    { slot: 1, name: null, occupied, revision: "00".repeat(14) }
  ] };
  const writes = [];
  const host = createHost({
    getSnapshot: () => state,
    getPresets: () => dir,
    storePreset(...args) { writes.push(args); return {status: "verified"}; },
    recallPreset(...args) { writes.push(args); return {status: "verified"}; }
  }, storage(), storage());
  return {host, dir, writes};
}

for (const [op, occupied] of [["preset-store", false], ["preset-store", true], ["preset-recall", true]]) {
  test(`${op} passes the checked raw revision for a blank ${occupied ? "occupied" : "empty"} LAN slot`, async () => {
    const {host, writes, dir: native} = presetHost(occupied);
    const dir = await host.request("presets-json");
    const row = dir.slots[0];
    const body = Object.fromEntries(new URLSearchParams(op === "preset-store"
      ? {value: row.slot, arg1: "Saved", arg2: row.name, settings_version: dir.settings_version}
      : {value: row.slot, arg1: row.name, settings_version: dir.settings_version}));
    const result = await host.request(op, {method: "POST", body});
    assert.equal(result.outcome, "verified");
    assert.deepEqual(writes, [op === "preset-store" ? [1, "Saved", "00".repeat(14), occupied, native.active] : [1, "00".repeat(14), native.active]]);
  });
}

test("a preset directory revision changes with the active selector or live name", async () => {
  const {host, dir} = presetHost(false);
  const first = await host.request("presets-json");
  dir.active.slot++;
  const second = await host.request("active-preset-slot");
  assert.notEqual(first.settings_version, second.settings_version);
  dir.active.name = "Other";
  const third = await host.request("preset-name-json", {query: {value: "active"}});
  assert.notEqual(second.settings_version, third.settings_version);
});

for (const moment of ["before recall", "before naming", "after naming", "during name read", "same-slot rename"]) {
  test(`an external preset change ${moment} prevents the pending write`, async () => {
    const { encodeFrame } = await import("../dist/src/protocol.js");
    let active = 1, armed = false;
    const dsp = await simulatedDsp("DSP408 V0104", "normal", (request, reply) => {
      if (armed && ((moment === "after naming" && request[3] === 0x26) ||
          (moment === "during name read" && request[3] === 0x27))) active++;
      if (armed && moment === "same-slot rename" && request[3] === 0x27 && request[4] === 0) {
        const payload = Buffer.from(reply.subarray(2, -3));
        payload[7] = 32; // Each name still displays as blank.
        return encodeFrame(payload);
      }
      return request[3] === 0x14 ? encodeFrame(Buffer.from([1, 0, 2, 0x14, active])) : reply;
    });
    const host = createHost(new DesktopController(), storage(), storage());
    try {
      await host.connect({ transport: "tcp", address: dsp.target.host, port: dsp.target.port });
      const before = await host.request("presets-json");
      const start = dsp.requests.length;
      armed = true;
      if (moment.startsWith("before")) active++;
      const recall = moment === "before recall";
      const body = { value: recall ? "F00" : "U01", arg1: "Saved", arg2: before.slots[0].name,
        settings_version: before.settings_version };
      await assert.rejects(host.request(recall ? "preset-recall" : "preset-store", {method: "POST", body}),
        moment === "after naming" ? /could not be verified/i : {httpStatus: 409});
      const commands = dsp.requests.slice(start).map(request => request[3]);
      assert.deepEqual(commands.filter(cmd => [0x26, 0x20, 0x21].includes(cmd)), moment === "after naming" ? [0x26] : []);
      assert.equal(commands.filter(cmd => cmd === 0x29).length, recall ? 0 : moment === "after naming" ? 2 : 1);
    } finally {
      await host.disconnect();
      await dsp.close();
    }
  });
}

test("a read during an external recall reports 409 and can be retried without reconnecting", async () => {
  const { encodeFrame } = await import("../dist/src/protocol.js");
  let active = 1, change = false;
  const dsp = await simulatedDsp("DSP408 V0104", "normal", (request, reply) => {
    if (change && request[3] === 0x29 && request[4] === 8) active = 2;
    return request[3] === 0x14 ? encodeFrame(Buffer.from([1, 0, 2, 0x14, active])) : reply;
  });
  const host = createHost(new DesktopController(), storage(), storage());
  try {
    await host.connect({ transport: "tcp", address: dsp.target.host, port: dsp.target.port });
    change = true;
    await assert.rejects(host.request("presets-json"), {httpStatus: 409});
    assert.equal((await host.request("presets-json")).active_slot, "U02");
  } finally {
    await host.disconnect();
    await dsp.close();
  }
});
