import assert from "node:assert/strict";
import { test } from "node:test";
import { createHost } from "../console/console-adapter.js";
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
    const body = { channel: "Out8", value: "-12", settings_version: status.settings_version };
    const confirmed = await host.request("gain", { method: "POST", body });
    assert.equal(confirmed.readback.gain_db, -12);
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
      arg3: "2",
      arg4: "low-shelf",
      arg5: "on",
      settings_version: peq.settings_version
    };
    const result = await host.request("peq", { method: "POST", body });
    assert.deepEqual(
      [result.readback.band, result.readback.type, result.readback.gain_db, result.readback.bypass],
      [9, "low-shelf", 2, true]
    );
    await assert.rejects(host.request("peq", { method: "POST", body }), { httpStatus: 409 });
    const writes = peer.requests.filter((p) => p[3] === 0x33);
    assert.equal(writes.length, 1);
    assert.deepEqual([...writes[0].subarray(4, 6)], [11, 8]);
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
  const dir = { active: { slot: 2, name: "Console" }, slots: [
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
    const {host, writes} = presetHost(occupied);
    const dir = await host.request("presets-json");
    const row = dir.slots[0];
    const body = Object.fromEntries(new URLSearchParams(op === "preset-store"
      ? {value: row.slot, arg1: "Saved", arg2: row.name, settings_version: dir.settings_version}
      : {value: row.slot, arg1: row.name, settings_version: dir.settings_version}));
    const result = await host.request(op, {method: "POST", body});
    assert.equal(result.outcome, "verified");
    assert.deepEqual(writes, [op === "preset-store" ? [1, "Saved", "00".repeat(14), occupied] : [1, "00".repeat(14)]]);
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

test("an intervening external recall invalidates a checked preset save", async () => {
  const {host, dir, writes} = presetHost(false);
  const before = await host.request("presets-json");
  dir.active.slot++;
  await assert.rejects(host.request("preset-store", {method: "POST", body: {
    value: "U01", arg1: "Saved", arg2: before.slots[0].name, settings_version: before.settings_version
  }}), {httpStatus: 409});
  assert.deepEqual(writes, []);
});
