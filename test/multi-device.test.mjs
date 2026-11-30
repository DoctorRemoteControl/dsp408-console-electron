import assert from "node:assert/strict";
import { test } from "node:test";
import { createHost } from "../console/console-adapter.js";
import { DesktopController } from "../dist/src/controller.js";
import { DesktopDevices } from "../dist/src/desktop-devices.js";
import { encodeFrame } from "../dist/src/protocol.js";
import { simulatedDsp } from "../dist/test/simulated-dsp.js";
import { usbProcessingPeer } from "../dist/test/usb-processing-fixture.js";

function storage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  };
}

function bridge(devices) {
  const initialSelection = devices.selection();
  return {
    getSelection: () => initialSelection,
    listDevices: () => devices.list(),
    getDeviceSnapshot: (id) => devices.deviceSnapshot(id),
    connectDevice: (target, plans, identity) => devices.connect(target, plans, identity),
    disconnectDevice: (identity) => devices.disconnect(identity),
    selectDevice: (id, identity) => devices.select(id, identity),
    forSelection: (identity) => ({
      getSnapshot: () => devices.selectedSnapshot(identity),
      miniSimulation: (firmware, action) => devices.simulate(identity, firmware, action),
      setGain: (...args) => devices.controller(identity).setGain(...args)
    })
  };
}

test("simultaneous TCP and USB devices keep their meters and writes separate across renderer reloads", async () => {
  const firmware = "FIR408 V0113P";
  const tcp = await simulatedDsp(firmware, "normal", (request, response) => {
    if (request[3] !== 0x40) return response;
    const payload = response.subarray(2, -3);
    payload.writeUInt16LE(0x3c26, 4);
    return encodeFrame(payload);
  });
  const usb = usbProcessingPeer(firmware);
  const devices = new DesktopDevices(() => new DesktopController(async () => usb.open()));
  try {
    const tab = storage(), persistent = storage();
    const host = createHost(bridge(devices), persistent, tab);
    const tcpTarget = { transport: "tcp", address: tcp.target.host, port: tcp.target.port, label: "Front" };
    await host.connect(tcpTarget);
    const front = await host.describe();
    assert.equal(front.label, "Front");
    const oldRenderer = createHost(bridge(devices), persistent, tab);
    const oldReview = (await oldRenderer.request("status")).settings_version;
    const usbTarget = { transport: "usb", id: "/dev/hidraw9", label: "Fill" };
    await host.connect(usbTarget);
    const fill = await host.describe();
    assert.notEqual(fill.deviceId, front.deviceId);
    assert.notEqual(fill.identity, front.identity);
    assert.deepEqual((await host.listDevices()).map(({ label, transport, connected, firmware }) =>
      [label, transport, connected, firmware]), [["Front", "tcp", true, firmware], ["Fill", "usb", true, firmware]]);
    const levels = await Promise.all([front, fill].map(({ deviceId }) => host.readDeviceMeters(deviceId)));
    assert.ok(levels.every(({ channels }) => channels.some(({ id }) => id === "Out8")));
    assert.notEqual(levels[0].channels[0].level_db, levels[1].channels[0].level_db);
    assert.equal(levels[1].channels[0].level_db, -60);
    await assert.rejects(host.connect({ transport: "tcp", address: "", port: 0 }), /address is invalid/);
    assert.equal((await host.describe()).identity, fill.identity);
    assert.equal((await host.listDevices()).length, 2);
    const aborted = AbortSignal.abort();
    await assert.rejects(host.readDeviceMeters(front.deviceId, { signal: aborted }), { name: "AbortError" });

    const body = { channel: "Out8", value: "-6", settings_version: oldReview };
    await assert.rejects(oldRenderer.request("gain", { method: "POST", body }), { httpStatus: 409 });
    await assert.rejects(host.request("gain", { method: "POST", body, deviceId: front.deviceId, identity: front.identity }),
      { httpStatus: 409 });
    assert.equal(usb.requests.filter((packet) => packet[3] === 0x34).length, 0);

    await host.selectDevice(front.deviceId);
    const reloaded = createHost(bridge(devices), persistent, tab);
    assert.equal((await reloaded.describe()).deviceId, front.deviceId);
    assert.notEqual((await reloaded.describe()).identity, front.identity);
    await assert.rejects(oldRenderer.request("gain", { method: "POST", body }), { httpStatus: 409 });
    const settings_version = (await reloaded.request("status")).settings_version;
    await reloaded.request("gain", { method: "POST", body: { ...body, settings_version } });
    assert.equal(tcp.requests.filter((packet) => packet[3] === 0x34).length, 1);
    assert.equal(usb.requests.filter((packet) => packet[3] === 0x34).length, 0);
    await reloaded.disconnect();
    assert.equal((await reloaded.describe()).deviceId, fill.deviceId);
    assert.deepEqual((await reloaded.listDevices()).map(({ id }) => id), [fill.deviceId]);
    assert.equal((await reloaded.readDeviceMeters(fill.deviceId)).firmware, firmware);
  } finally {
    devices.disconnectAll();
    await tcp.close();
  }
});

test("two Mini simulators with identical firmware preserve independent presets and review scopes", async () => {
  const devices = new DesktopDevices();
  const host = createHost(bridge(devices), storage(), storage());
  try {
    const firmware = "4x4MINI V010";
    await host.connect({ transport: "simulation", id: firmware, label: "Stage" });
    const stage = await host.describe();
    const initial = await host.request("presets-json");
    const change = { method: "POST", body: { slot: "U02", revision: String(initial.simulation_revision), name: "Stage preset" } };
    await host.request("simulation-store", change);
    const targets = await host.listTargets("simulation");
    const second = targets.find(({ id }) => id !== firmware && id.startsWith(firmware));
    assert.ok(second);
    await host.connect({ transport: "simulation", id: second.id, label: "Backstage" });
    const backstage = await host.describe();
    assert.equal(backstage.firmware, stage.firmware);
    assert.notEqual(backstage.deviceId, stage.deviceId);
    await host.request("presets-json");
    await assert.rejects(host.request("simulation-store", change), { httpStatus: 409 });
    assert.equal((await host.readDeviceMeters(stage.deviceId)).preset_name, "Stage preset");
    assert.equal((await host.readDeviceMeters(backstage.deviceId)).preset_name, "Unsaved Live");
    await host.selectDevice(stage.deviceId);
    assert.equal((await host.request("status")).preset_name, "Stage preset");
    assert.equal((await host.listDevices()).length, 2);
  } finally {
    devices.disconnectAll();
  }
});
