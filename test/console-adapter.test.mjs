import assert from "node:assert/strict";
import { test } from "node:test";
import { createHost } from "../console/console-adapter.js";
import { DesktopController } from "../dist/src/controller.js";
import { MiniPresetSimulation } from "../dist/src/mini-simulation.js";
import { simulatedDsp } from "../dist/test/simulated-dsp.js";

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
  const { encodeFrame } = await import("../dist/src/protocol.js");
  const links = [154, 294, 394, 494, 594, 694];
  const image = Buffer.alloc(724);
  links.forEach((offset, i) => image.writeUInt16LE(1 << (i < 2 ? i : i - 2), offset));
  let rejectFirst = true;
  const peer = await simulatedDsp("DSP204 V0104", "normal", (packet, original) => {
    const [command, selector, mask] = packet.subarray(3);
    if (command === 0x27) {
      const block = image.subarray(selector * 50, selector * 50 + 50);
      return encodeFrame(Buffer.concat([Buffer.from([1, 0, 2 + block.length, 0x24, selector]), block]));
    }
    if (command === 0x3b) {
      image.writeUInt16LE(mask, links[selector]);
      if (rejectFirst) {
        rejectFirst = false;
        return encodeFrame(Buffer.from([1, 0, 2, 1, 0]));
      }
    }
    return original;
  });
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
