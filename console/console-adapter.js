import { dbInRange, storedDbStep } from "./db-steps.js";

// Only the native IPC bridge knows how to open a DSP. This module translates
// its confirmed records into the shared console's physical channel vocabulary.
const ids = ["InA", "InB", "InC", "InD", "Out1", "Out2", "Out3", "Out4", "Out5", "Out6", "Out7", "Out8"];
const miniModels = ["4x4MINI V010", "4x4MINIPRO V010"];
const transports = ["tcp", "usb", "simulation"];
const sources = ["analog", "pink", "white", "sine"];
const windows = [
  "rect",
  "0x01",
  "0x02",
  "hamming",
  "blackman",
  "sine",
  "sinc",
  "nuttall",
  "kaiser",
  "blackman-nuttall",
  "blackman-harris"
];
const ratioLabels = [
  "1:1.0",
  "1:1.1",
  "1:1.3",
  "1:1.5",
  "1:1.7",
  "1:2.0",
  "1:2.5",
  "1:3.0",
  "1:3.5",
  "1:4.0",
  "1:5.0",
  "1:6.0",
  "1:8.0",
  "1:10",
  "1:20",
  "Limit"
];
const savedPlansKey = "dsp408.channelLinkEdits";
const simKey = "dsp408.electron.simulator";
const channelProperties = {
  gain: "gainDb",
  mute: "muted",
  delay: "delayMs",
  phase: "polarityInverted",
  name: "nameRevision"
};
const dynamics = {
  "gates-json": ["getGates", "gate", "setGate"],
  "limiters-json": ["getLimiters", "limiter", "setLimiter"],
  "input-compressors-json": ["getCompressors", "input-compressor", "setCompressor"],
  "output-compressors-json": ["getCompressors", "output-compressor", "setCompressor"]
};

function failure(message, httpStatus = 400) {
  return Object.assign(new Error(message), { httpStatus });
}
function stale() {
  return failure("Settings changed. Read the current DSP values again.", 409);
}
function slotId(slot) {
  return Number.isInteger(slot) ? (slot === 0 ? "F" : "U") + String(slot).padStart(2, "0") : null;
}
function checked(result) {
  if (result?.status === "stale") throw stale();
  if (result?.status !== "verified") throw failure("The DSP did not verify the requested setting.", 502);
  return result;
}
function number(value) {
  if (typeof value !== "string" || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) ||
      !Number.isFinite(Number(value)))
    throw failure("Invalid numeric setting.");
  return Number(value);
}
function wholeNumber(value) {
  const result = number(value);
  // Compare the entered decimal to the integer even when Number rounded away its fraction.
  if (!Number.isInteger(result) || result < 0 || result > 65535 || !dbInRange(value, result, result))
    throw failure("Expected an unsigned whole number.");
  return result;
}
function dbSetting(value, control, min, max) {
  if (typeof value !== "string" || !dbInRange(value.trim(), min, max)) throw failure("Invalid numeric setting.");
  return storedDbStep(value.trim(), control);
}
function kneeSetting(value, wholeOnly) {
  if (typeof value !== "string" || !dbInRange(value.trim(), 0, 12)) throw failure("Invalid knee setting.");
  const text = value.trim();
  // The classic limiter accepts a fractional knee and truncates to its whole-dB position.
  let whole = Math.floor(Number(text));
  if (!dbInRange(text, whole, 12)) whole--;
  if (wholeOnly && !dbInRange(text, whole, whole)) throw failure("Knee must be a whole number of dB.");
  return whole;
}
function choice(value, values) {
  if (!values.includes(value)) throw failure("Invalid setting choice.");
  return value;
}
function splitBanks(rows) {
  return {
    inputs: rows.filter((row) => row.channel.startsWith("In")),
    outputs: rows.filter((row) => row.channel.startsWith("Out"))
  };
}
function tone(state) {
  const t = state.testTone;
  if (!t) throw failure("Test-tone readback is unavailable.", 503);
  return {
    firmware: state.firmware,
    source: sources[t.sourceRaw] ?? null,
    source_raw: t.sourceRaw,
    sine_selector_raw: t.sineSelectorRaw,
    sine_frequency_hz: t.sineFrequencyHz
  };
}
function channelRecord(c) {
  const record = {
    id: c.name,
    name: c.label ?? null,
    gain_db: c.gainDb ?? null,
    muted: c.muted ?? null,
    delay_ms: c.delayMs ?? null,
    phase: c.polarityInverted == null ? null : c.polarityInverted ? "inverted" : "normal",
    level_db: c.levelDb ?? null,
    editor_level_db: c.editorLevelDb ?? null,
    clip: c.clip ?? null,
    limiter_active: c.limiter ?? null
  };
  if (Object.hasOwn(c, "panelLimit")) record.output_dynamics = { overview_indicator: c.panelLimit };
  return record;
}

function meterData(state) {
  return {
    firmware: state.firmware,
    channels: state.channels.map(channelRecord),
    preset_name: state.activePreset?.name ?? null,
    active_slot: slotId(state.activePreset?.slot),
    mini_input: state.miniInput,
    source: state.transport === "simulation" ? "simulation" : "device"
  };
}

function availableMeters(state) {
  if (state.phase !== "connected") throw failure(state.message || "The device is disconnected.", 503);
  if (state.awaitingFreshMeters) throw failure("Waiting for current levels.", 503);
  return meterData(state);
}

function simulationSnapshot(sim, revisionOffset = 0) {
  return {
    phase: "connected",
    firmware: sim.firmware,
    transport: "simulation",
    activePreset: sim.active,
    channels: sim.channels.map((c, i) => ({ ...c, index: i, name: ids[i], linkGroup: sim.linkGroups?.[i] })),
    testTone: sim.testTone,
    simulationRevision: revisionOffset + sim.revision,
    sim
  };
}

function rethrow(error) {
  // Electron IPC retains the native error message across the preload bridge.
  if ([
    "The selected device has changed.",
    "The channel settings changed. Review the stored values before applying.",
    "The active preset changed during the directory read.",
    "Preset settings changed. Read settings again."
  ].some((text) => error?.message?.includes(text))) throw stale();
  if (error?.message?.includes("The device is disconnected.")) throw failure("The device is disconnected.", 503);
  throw error;
}
function linkRows(state) {
  return splitBanks(
    state.channels.map((c) => {
      const group = c.linkGroup;
      if (!group) return { channel: c.name, state: "unknown", owner: null, members: [] };
      if (group.members.length === 1) return { channel: c.name, state: "independent", owner: null, members: [] };
      return { channel: c.name, state: "linked", owner: ids[group.owner], members: group.members.map((i) => ids[i]) };
    })
  );
}
function describeDevice(state) {
  const connected = state.phase === "connected";
  const channels = connected ? state.channels : [];
  const all = channels.map((c) => c.name);
  const inputs = channels.filter((c) => c.index < 4).map((c) => c.name);
  const outputs = channels.filter((c) => c.index >= 4).map((c) => c.name);
  const reads = new Set(connected ? ["status", "meters", "capabilities", "channel-status"] : []);
  const readChannels = {},
    writeChannels = { "--set-gain": [], "--set-mute": [] },
    writes = new Set();
  const readable = (op, targets) => {
    if (!targets || targets.length) reads.add(op);
    if (targets) readChannels[op] = targets;
  };
  const editable = (op, targets) => {
    writeChannels["--set-" + op] = targets;
    if (targets.length) writes.add(op);
  };
  const enabled = (predicate) => channels.filter(predicate).map((c) => c.name);
  if (connected) {
    const tcp = state.transport === "tcp",
      sim = state.transport === "simulation";
    const mini = miniModels.includes(state.firmware);
    const fir = state.firmware === "FIR408 V0113P",
      classic = state.firmware === "DSP408 V0104";
    const legacyP = state.firmware === "DSP408 V0104P";
    const compact = /^(DSP204|DSP206) V0104P?$/.test(state.firmware);
    const full = fir || classic || (compact && tcp);
    const usbProcessing = state.transport === "usb" && state.usbProcessingWritable === true && (fir || classic);
    const processingTargets = (targets) => compact || usbProcessing
      ? targets.filter((id) => channels.find((c) => c.name === id).linkGroup?.members.length === 1)
      : targets;
    for (const [op, prop] of [
      ["gain", "gainWritable"],
      ["mute", "muteWritable"],
      ["delay", "delayWritable"],
      ["phase", "polarityWritable"]
    ])
      editable(
        op,
        enabled((c) => c[prop] && (!compact || c.linkGroup?.members.length === 1))
      );
    editable(
      "name",
      enabled((c) => tcp && c.nameRevision)
    );
    readable("crossovers-json", mini ? outputs : enabled((c) => c.crossover));
    editable(
      "crossover",
      enabled((c) => (tcp || (fir && usbProcessing)) && (c.crossover?.hp.writable || c.crossover?.lp.writable))
    );
    if (full || mini) {
      readable("peq-json", mini ? outputs : all);
      readable("matrix-json", outputs);
      if (full && (tcp || usbProcessing)) editable("peq", enabled(c => c.linkGroup?.members.length === 1));
      if (full && tcp) {
        editable("route", outputs);
        editable("matrix-gain", outputs);
      }
    }
    if (full || legacyP || mini) {
      readable("gates-json", inputs);
      if (!mini) readable("limiters-json", outputs);
      readable(fir ? "input-compressors-json" : "output-compressors-json", fir ? inputs : outputs);
      if (full && (tcp || usbProcessing)) {
        editable("gate", processingTargets(inputs));
        editable("limiter", processingTargets(outputs));
        editable(fir ? "input-compressor" : "output-compressor", processingTargets(fir ? inputs : outputs));
      }
    }
    if (fir) {
      readable("fir-json", outputs);
      readable(
        "fir-mode-json",
        enabled((c) => c.firMode != null)
      );
      if (tcp || usbProcessing) editable("fir-mode", processingTargets(enabled((c) => c.firMode != null)));
      if (tcp) {
        editable("fir-generator", ["Out1", "Out2", "Out8"]);
        readable("fir-backup", ["InA", "InB", "Out8"]);
        readChannels["fir-export"] = ["InA", "InB", "Out8"];
        writes.add("fir-export");
      }
    }
    if (classic || legacyP || (compact && tcp) || mini) {
      readable("test-tone");
      if (tcp && (classic || compact)) {
        writes.add("test-tone-source");
        writes.add("test-tone-sine");
      }
    }
    if (((fir || classic) && tcp) || mini || state.usbPresetReadable) {
      for (const op of ["presets-json", "active-preset-slot", "preset-name-json"]) readable(op);
      if (tcp || state.usbPresetWritable) {
        writes.add("preset-recall");
        writes.add("preset-store");
      }
      if (sim) {
        writes.add("simulation-store");
        writes.add("simulation-recall");
      }
    }
    if (channels.some((c) => "linkGroup" in c) || mini) readable("links-json");
    if (mini) readable("mini-links-json");
    if (state.linkEditEndpoint) {
      readable("link-edit-capabilities");
      writes.add("link-edit-preview");
      writes.add("link-edit-apply");
      writes.add("link-edit-discard");
    }
    if (sim) editable("mute", ["Out1"]);
  }
  return {
    connected,
    label: state.transport === "simulation" ? state.firmware + " · Simulator" : (state.firmware ?? ""),
    firmware: state.firmware,
    inputs,
    outputs,
    transports,
    transport: state.transport,
    reads: [...reads],
    readChannels,
    writes: [...writes],
    readOnly: writes.size === 0,
    writeChannels
  };
}

function filterRecord(filter) {
  return {
    frequency_hz: filter.frequencyHz,
    mode: filter.mode,
    ...(filter.writable === false ? { writable: false } : {}),
    ...(filter.frequencyRaw !== undefined ? { frequency_raw: filter.frequencyRaw, mode_raw: filter.modeRaw } : {})
  };
}
function bandRecord(band, index) {
  if (!band) return null;
  return {
    band: index + 1,
    frequency_hz: band.frequencyHz,
    gain_db: band.gainDb,
    q: band.q,
    type: band.filterType,
    bypass: band.bypassed,
    ...(band.typeRaw !== undefined ? { type_raw: band.typeRaw } : {})
  };
}
function dynamicsRecord(record, channel) {
  if (!record) return { channel };
  return {
    channel,
    threshold_db: record.thresholdDb,
    attack_ms: record.attackMs,
    release_ms: record.releaseMs,
    hold_ms: record.holdMs,
    ratio: record.ratio,
    knee_db: record.kneeDb,
    frequency_hz: record.frequencyHz,
    type: record.type,
    bypass: record.bypassed,
    ratio_label: ratioLabels[record.ratio],
    writable: record.writable
  };
}

export function createHost(api = globalThis.dsp408, store = globalThis.localStorage, tab = globalThis.sessionStorage) {
  const multiDevice = typeof api?.getSelection === "function";
  let selection = multiDevice ? Promise.resolve(api.getSelection()) : null;
  let simulation = multiDevice ? null : tab.getItem(simKey);
  let selected = multiDevice ? null : JSON.parse(tab.getItem("dsp408.electron.target") ?? "null");
  let epoch = 0;
  let switching = false;
  let nextVersion = Date.now() * 1000 + Math.floor(Math.random() * 999);
  const reads = new Map();
  let work = Promise.resolve();
  function revision(scope, rows) {
    const signature = JSON.stringify(rows);
    if (reads.get(scope)?.signature !== signature) {
      reads.set(scope, { version: String(++nextVersion), signature, rows });
    }
    return reads.get(scope).version;
  }
  function baseline(scope, version) {
    const previous = reads.get(scope);
    if (!previous || previous.version !== version) throw stale();
    return previous.rows;
  }
  function presetRevision(dir) {
    return revision("presets-json", {
      active: { ...dir.active },
      slots: dir.slots.map((r) => ({ slot: r.slot, name: r.name ?? "", occupied: r.occupied, revision: r.revision }))
    });
  }
  function clear() {
    epoch++;
    reads.clear();
    if (!multiDevice) {
      simulation = null;
      tab.removeItem(simKey);
    }
  }
  function plans() {
    const value = JSON.parse(store.getItem(savedPlansKey) ?? "[]");
    if (!Array.isArray(value)) throw failure("Saved link plans are unreadable.");
    return value;
  }
  function savePlans(value) {
    store.setItem(savedPlansKey, JSON.stringify(value));
  }
  async function publicPlan(p) {
    // Include the endpoint and active preset even when two devices have identical settings.
    const bytes = new TextEncoder().encode(
      JSON.stringify([p.endpoint, p.firmware, p.operation, p.channels, p.activeSlot, p.configHash, p.recoverySignature])
    );
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const token = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
    return {
      plan: "electron-" + token,
      firmware: p.firmware,
      endpoint: p.endpoint,
      active_slot: p.activeSlot,
      operation: p.operation,
      members: p.members.map((i) => ids[i]),
      ...(p.firTaps != null ? { fir_taps: p.firTaps } : {})
    };
  }
  async function snapshot(scopedApi, current) {
    const firmware = current?.target?.transport === "simulation" ? current.device.firmware : simulation;
    if (!firmware) return scopedApi.getSnapshot();
    const sim = await scopedApi.miniSimulation(firmware, { action: "read" });
    return simulationSnapshot(sim, current?.simulationRevisionOffset);
  }
  async function listTargets(transport) {
    if (transport === "simulation") {
      const targets = multiDevice ? miniModels.flatMap((model) => [model, model + " #2"]) : miniModels;
      return targets.map((id) => ({ id, label: id }));
    }
    if (transport === "usb")
      return (await api.listUsbDevices()).filter((d) => d.accessible).map((d) => ({ id: d.path, label: d.name }));
    return [];
  }
  async function switchSelection(operation) {
    if (switching) throw stale();
    switching = true;
    clear();
    try {
      await work;
      const current = await selection;
      selection = Promise.resolve(await operation(current.identity));
    } catch (error) {
      rethrow(error);
    } finally {
      switching = false;
    }
  }
  async function connect({ transport, address, port, id, label }) {
    choice(transport, transports);
    const target = transport === "tcp" ? { transport, host: address, port: Number(port) }
      : transport === "usb" ? { transport, devicePath: id } : { transport, id };
    if (multiDevice) {
      return switchSelection((identity) => api.connectDevice({ ...target, label }, plans(), identity));
    }
    clear();
    const ticket = epoch;
    if (transport === "simulation") {
      choice(id, miniModels);
      await api.disconnect();
      if (ticket !== epoch) throw stale();
      await api.miniSimulation(id, { action: "read" });
      if (ticket !== epoch) throw stale();
      simulation = id;
      tab.setItem(simKey, id);
    } else {
      const state = await api.connect(target, plans());
      if (ticket !== epoch) throw stale();
      if (state.phase !== "connected") throw failure(state.message || "Could not connect to the DSP.", 503);
      if (miniModels.includes(state.firmware)) await api.getMiniSettings();
    }
    if (ticket !== epoch) throw stale();
    selected = transport === "tcp" ? { transport, address, port: Number(port) } : { transport, id };
    tab.setItem("dsp408.electron.target", JSON.stringify(selected));
  }
  async function disconnect() {
    if (multiDevice) return switchSelection((identity) => api.disconnectDevice(identity));
    clear();
    await api.disconnect();
  }
  async function selectDevice(id) {
    return switchSelection((identity) => api.selectDevice(id, identity));
  }
  async function readDeviceMeters(id, { signal } = {}) {
    signal?.throwIfAborted();
    try {
      const result = await api.getDeviceSnapshot(id);
      signal?.throwIfAborted();
      return availableMeters(result.simulation ? simulationSnapshot(result.simulation) : result.snapshot);
    } catch (error) {
      signal?.throwIfAborted();
      rethrow(error);
    }
  }

  async function read(op, q, state, profile, api) {
    const firmware = state.firmware,
      mini = miniModels.includes(firmware);
    const common = { firmware };
    const ch = (id) => state.channels.find((c) => c.name === id);
    const id = q.channel,
      index = ch(id)?.index;
    switch (op) {
      case "capabilities":
        return { ...common, write_channels: profile.writeChannels };
      case "status":
      case "channel-status":
        return {
          ...meterData(state),
          settings_version: revision("status", Object.fromEntries(
            state.channels.map((c) => [
              c.name,
              Object.fromEntries(Object.values(channelProperties).map((key) => [key, c[key]]))
            ])
          ))
        };
      case "meters":
        return availableMeters(state);
      case "links-json":
      case "mini-links-json":
      case "link-edit-capabilities": {
        const banks = linkRows(state);
        if (op === "mini-links-json") {
          const groups = (rows) => ({
            groups: rows.flatMap((r) =>
              r.state === "independent" ? [[r.channel]] : r.owner === r.channel ? [r.members] : []
            )
          });
          return { ...common, inputs: groups(banks.inputs), outputs: groups(banks.outputs) };
        }
        const saved =
          op === "link-edit-capabilities" &&
          plans().find((p) => p.endpoint === state.linkEditEndpoint && p.firmware === firmware);
        return {
          ...common,
          ...banks,
          endpoint: state.linkEditEndpoint,
          ...(saved ? { saved_plan: await publicPlan(saved) } : {})
        };
      }
      case "crossovers-json": {
        const channels = state.channels.filter((c) => c.crossover || c.mini?.crossover);
        const rows = channels.map((c) => {
          const pair = c.crossover ?? c.mini.crossover;
          return { channel: c.name, hp: filterRecord(pair.hp), lp: filterRecord(pair.lp) };
        });
        const links = linkRows(state);
        return {
          ...common,
          ...splitBanks(rows),
          input_links: links.inputs,
          output_links: links.outputs,
          settings_version: revision(op, Object.fromEntries(channels.map((c) => [c.name, c.crossover?.revision])))
        };
      }
      case "peq-json": {
        const details = ch(id)?.mini;
        const bands = details ? details.bands : await api.getPeq(index);
        return {
          ...common,
          channel: id,
          bands: bands.map(bandRecord),
          global_bypass: details?.globalBypassed ?? bands.find(Boolean)?.globalBypassed,
          settings_version: revision(
            op + id,
            bands.map((b) => b?.revision ?? null)
          )
        };
      }
      case "matrix-json": {
        const rows = mini
          ? state.channels.filter((c) => c.index >= 4).map((c) => ({ index: c.index, mask: c.mini?.routingMask }))
          : await api.getMatrix();
        return {
          ...common,
          outputs: rows.map((r, i) => ({
            channel: profile.outputs[i],
            inputs: profile.inputs.map((channel, j) => ({
              channel,
              enabled: r?.mask == null ? null : Boolean(r.mask & (1 << j)),
              gain_db: r?.gainsDb?.[j] ?? null
            }))
          })),
          settings_version: revision(
            op,
            Object.fromEntries(rows.filter(Boolean).map((r) => [ids[r.index], r.mask == null || r.gainsDb?.includes(null) ? null : r.revision]))
          )
        };
      }
      case "gates-json":
      case "limiters-json":
      case "input-compressors-json":
      case "output-compressors-json": {
        const targets = profile.readChannels[op];
        const rows = mini ? targets.map((id) => ch(id)?.mini?.dynamics) : await api[dynamics[op][0]]();
        return {
          ...common,
          ...splitBanks(rows.map((row, i) => dynamicsRecord(row, targets[i]))),
          settings_version: revision(
            op,
            Object.fromEntries(targets.map((id, i) => [id, rows[i]?.writable ? rows[i].revision : null]))
          )
        };
      }
      case "fir-mode-json": {
        const mode = ch(id)?.firMode;
        return { ...common, channel: id, mode, settings_version: revision(op + id, mode) };
      }
      case "fir-backup": {
        if (index === undefined) throw failure("Specify a FIR channel.");
        const backup = await api.readFirBackup(index);
        if (!backup) throw failure("The DSP has no readable FIR coefficients for this channel.", 409);
        return backup;
      }
      case "fir-json": {
        const rows = await api.getFirGenerators();
        return {
          ...common,
          outputs: rows.map((r, i) =>
            r
              ? {
                  channel: ids[r.index],
                  type: r.type,
                  window: windows[r.window] ?? null,
                  window_raw: r.window,
                  hp_hz: r.highPassHz,
                  lp_hz: r.lowPassHz,
                  taps: r.taps,
                  writable: r.writable
                }
              : { channel: profile.outputs[i] }
          ),
          settings_version: revision(
            op,
            Object.fromEntries(rows.filter(Boolean).map((r) => [ids[r.index], r.writable ? r.revision : null]))
          )
        };
      }
      case "presets-json":
      case "preset-name-json":
      case "active-preset-slot": {
        const dir = state.sim ?? (await api.getPresets());
        const settings_version = presetRevision(dir);
        const metadata = { ...common, settings_version, ...(state.sim ? { simulation_revision: state.simulationRevision } : {}) };
        if (op === "active-preset-slot") return { ...metadata, slot: slotId(dir.active.slot) };
        if (op === "preset-name-json") {
          if (q.value === "active") return { ...metadata, slot: "active", name: dir.active.name };
          const slot = dir.slots.find((r) => slotId(r.slot) === q.value);
          if (!slot) throw failure("Invalid preset slot.");
          return { ...metadata, slot: q.value, name: slot.name ?? "", available: slot.occupied };
        }
        return {
          ...metadata,
          active_slot: slotId(dir.active.slot),
          active_name: dir.active.name,
          slots: dir.slots
            .filter((r) => r.slot > 0)
            .map((r) => ({ slot: slotId(r.slot), name: r.name ?? "", available: r.occupied }))
        };
      }
      case "test-tone": {
        const info = tone(state.sim ? state : await api.getTestTone());
        return { ...info, settings_version: revision(op, [info.source_raw, info.sine_selector_raw]) };
      }
      default:
        throw failure("Unsupported DSP read.", 404);
    }
  }

  async function write(op, body, state, profile, ensureCurrent, api) {
    const { channel: id, value, arg1, arg2, arg3, arg4, arg5, arg6, settings_version: version } = body;
    const channel = state.channels.find((c) => c.name === id);
    const index = channel?.index;
    if (!profile.writes.includes(op) || state.awaitingFreshMeters) throw failure("This operation is read-only.", 403);
    const targets =
      profile.writeChannels["--set-" + op] ?? (op === "fir-export" ? profile.readChannels[op] : undefined);
    if (targets && !targets.includes(id)) throw failure("This channel is read-only.", 403);
    const confirmed = (readback) => ({ ok: true, outcome: "verified", readback });
    const rowRevision = (scope) => {
      const r = baseline(scope, version)[id];
      if (!r) throw stale();
      return r;
    };
    if (Object.hasOwn(channelProperties, op)) {
      const prop = channelProperties[op];
      if (baseline("status", version)[id]?.[prop] !== channel[prop]) throw stale();
      let result;
      if (op === "gain") result = await api.setGain(index, dbSetting(value, "gain", -60, 12), channel.gainDb);
      if (op === "delay") result = await api.setDelay(index, number(value), channel.delayMs);
      if (op === "phase")
        result = await api.setPolarity(
          index,
          choice(value, ["normal", "inverted"]) === "inverted",
          channel.polarityInverted
        );
      if (op === "mute") {
        const muted = choice(value, ["on", "off"]) === "on";
        if (state.sim) {
          const next = await api.miniSimulation(state.firmware, {
            action: "mute",
            muted,
            expectedRevision: state.sim.revision
          });
          return confirmed(channelRecord({ ...next.channels[index], name: id }));
        }
        result = await api.setMute(index, muted, channel.muted);
      }
      if (op === "name") result = checked(await api.setChannelName(index, value, channel.nameRevision)).snapshot;
      const actual = result.channels.find((c) => c.name === id);
      if (!actual || result.firmware !== state.firmware) throw stale();
      return confirmed(channelRecord(actual));
    }
    switch (op) {
      case "peq": {
        const band = wholeNumber(value) - 1;
        const revision = baseline("peq-json" + id, version)[band];
        if (!revision) throw stale();
        const result = checked(
          await api.setPeq(
            index,
            band,
            {
              frequencyHz: number(arg1),
              q: number(arg2),
              gainDb: dbSetting(arg3, "peq", -12, 12),
              filterType: arg4,
              bypassed: choice(arg5, ["on", "off"]) === "on"
            },
            revision
          )
        );
        return confirmed(bandRecord(result.band, band));
      }
      case "matrix-gain":
      case "route": {
        const revision = rowRevision("matrix-json");
        const input = (s) => profile.inputs.indexOf(choice(s, profile.inputs));
        const edit =
          op === "matrix-gain"
            ? api.setMatrixGain(index, input(value), dbSetting(arg1, "matrix", -60, 0), revision)
            : api.setRoute(
                index,
                value === "off" ? 0 : value.split("+").reduce((mask, id) => mask | (1 << input(id)), 0),
                revision
              );
        checked(await edit);
        return { ok: true, outcome: "verified" };
      }
      case "crossover": {
        const pass = choice(value, ["hp", "lp"]);
        if (!channel.crossover?.[pass].writable) throw failure("This filter is read-only.", 403);
        const result = checked(await api.setCrossover(index, pass, number(arg1), arg2, rowRevision("crossovers-json")));
        const pair = result.snapshot.channels.find((c) => c.name === id)?.crossover;
        if (!pair || !result.companionUnchanged) throw failure("Crossover readback is incomplete.", 502);
        return confirmed({ channel: id, hp: filterRecord(pair.hp), lp: filterRecord(pair.lp) });
      }
      case "gate":
      case "limiter":
      case "input-compressor":
      case "output-compressor": {
        const scope = Object.keys(dynamics).find((k) => dynamics[k][1] === op);
        const revision = rowRevision(scope);
        let values;
        if (op === "gate") {
          values = {
            thresholdDb: dbSetting(value, "threshold", -90, 0),
            attackMs: wholeNumber(arg1),
            releaseMs: wholeNumber(arg2),
            holdMs: wholeNumber(arg3)
          };
        } else {
          const ratioPresent = op !== "limiter" || state.firmware === "FIR408 V0113P";
          values = {
            thresholdDb: dbSetting(value, "threshold", -90, 20),
            ratio: ratioPresent ? wholeNumber(arg1) : null,
            attackMs: wholeNumber(ratioPresent ? arg2 : arg1),
            releaseMs: wholeNumber(ratioPresent ? arg3 : arg2),
            kneeDb: kneeSetting(ratioPresent ? arg4 : arg3, ratioPresent)
          };
          if (op.endsWith("compressor"))
            Object.assign(values, {
              frequencyHz: op === "input-compressor" ? number(arg5) : null,
              type: op === "input-compressor" ? wholeNumber(arg6) : null
            });
        }
        checked(await api[dynamics[scope][2]](index, values, revision));
        return { ok: true, outcome: "verified" };
      }
      case "fir-mode": {
        checked(await api.setFirMode(index, value, baseline("fir-mode-json" + id, version)));
        return { ok: true, outcome: "verified" };
      }
      case "fir-generator": {
        checked(
          await api.setFirGenerator(
            index,
            {
              type: value,
              window: windows.indexOf(choice(arg1, windows)),
              highPassHz: number(arg2),
              lowPassHz: number(arg3),
              taps: wholeNumber(arg4)
            },
            rowRevision("fir-json")
          )
        );
        return { ok: true, outcome: "verified" };
      }
      case "fir-export":
        return api.exportFirCoefficients(index, choice(body.language, ["en", "de"]));
      case "preset-store":
      case "preset-recall": {
        const reviewed = baseline("presets-json", version);
        const row = reviewed.slots.find((r) => slotId(r.slot) === value);
        if (!row || ((op === "preset-store" || row.slot !== 0) && (row.name ?? "") !== (op === "preset-store" ? arg2 : arg1)))
          throw stale();
        checked(
          op === "preset-store"
            ? await api.storePreset(row.slot, arg1, row.revision, row.occupied, reviewed.active)
            : await api.recallPreset(row.slot, row.revision, reviewed.active)
        );
        reads.clear();
        return { ok: true, outcome: "verified" };
      }
      case "simulation-store":
      case "simulation-recall": {
        if (!state.sim || String(state.simulationRevision) !== String(body.revision)) throw stale();
        const row = state.sim.slots.find((r) => slotId(r.slot) === body.slot);
        if (!row) throw failure("Invalid simulator preset.");
        const action =
          op === "simulation-store"
            ? {
                action: "store",
                slot: row.slot,
                name: body.name,
                overwriteRevision: row.occupied ? row.revision : null
              }
            : { action: "recall", slot: row.slot };
        const next = await api.miniSimulation(state.firmware, { ...action, expectedRevision: state.sim.revision });
        if (next.revision !== state.sim.revision + 1 || next.active.slot !== row.slot)
          throw failure("Preset readback mismatch.", 502);
        reads.clear();
        return { ok: true, simulation_revision: state.simulationRevision + 1 };
      }
      case "test-tone-source":
      case "test-tone-sine": {
        const before = baseline("test-tone", version);
        const result =
          op === "test-tone-source"
            ? await api.setTestToneSource(sources.indexOf(choice(value, sources)), before)
            : await api.setTestToneSine(wholeNumber(value), before);
        const actual = tone(result);
        actual.settings_version = revision("test-tone", [actual.source_raw, actual.sine_selector_raw]);
        return confirmed(actual);
      }
      case "link-edit-preview": {
        const selected = id.split("+").map((c) => ids.indexOf(choice(c, [...profile.inputs, ...profile.outputs])));
        const p = await api.planChannelLinkEdit(choice(value, ["create", "dissolve"]), selected);
        ensureCurrent();
        savePlans([...plans().filter((old) => old.endpoint !== p.endpoint || old.firmware !== p.firmware), p]);
        return publicPlan(p);
      }
      case "link-edit-discard": {
        const saved = plans();
        const target = saved.find((p) => p.firmware === state.firmware && p.endpoint === state.linkEditEndpoint);
        if (!target || (await publicPlan(target)).plan !== value) throw stale();
        ensureCurrent();
        savePlans(saved.filter((p) => p !== target));
        return { ok: true, outcome: "verified" };
      }
      case "link-edit-apply": {
        const p = plans().find((p) => p.endpoint === state.linkEditEndpoint && p.firmware === state.firmware);
        if (!p || (await publicPlan(p)).plan !== value || arg1 !== "1") throw stale();
        ensureCurrent();
        await api.applyChannelLinkEdit(p, Boolean(state.linkRecoveryAvailable));
        savePlans(plans().filter((old) => old.endpoint !== p.endpoint || old.firmware !== p.firmware));
        reads.clear();
        return { ok: true, outcome: "verified" };
      }
      default:
        throw failure("Unsupported DSP change.", 404);
    }
  }

  function request(op, { method = "GET", query = {}, body = {}, signal, deviceId, identity } = {}) {
    if (switching) return Promise.reject(stale());
    const ticket = epoch;
    const requestedSelection = selection;
    const ensureCurrent = () => {
      signal?.throwIfAborted();
      if (ticket !== epoch) throw stale();
    };
    const run = async () => {
      ensureCurrent();
      const current = await requestedSelection;
      if (current && ((deviceId != null && deviceId !== current.device?.id) ||
          (identity != null && identity !== current.identity))) throw stale();
      const scopedApi = current ? api.forSelection(current.identity) : api;
      let state = await snapshot(scopedApi, current);
      ensureCurrent();
      if (state.phase !== "connected") throw failure(state.message || "Connect a DSP first.", 503);
      const profile = describeDevice(state);
      if (method === "POST") {
        const result = await write(op, body, state, profile, ensureCurrent, scopedApi);
        ensureCurrent();
        return result;
      }
      if (
        method !== "GET" ||
        !profile.reads.includes(op) ||
        (query.channel && profile.readChannels[op] && !profile.readChannels[op].includes(query.channel))
      )
        throw failure("Unsupported DSP read.", 404);
      if (
        miniModels.includes(state.firmware) &&
        !state.sim &&
        (dynamics[op] ||
          ["crossovers-json", "matrix-json", "peq-json", "mini-links-json", "links-json", "link-edit-capabilities", "channel-status"].includes(op))
      ) {
        state = await scopedApi.getMiniSettings();
        ensureCurrent();
      }
      const result = await read(op, query, state, profile, scopedApi);
      ensureCurrent();
      return result;
    };
    // Preserve each read's baseline and keep it bound to the original native selection.
    const result = work.then(run).catch(rethrow);
    work = result.catch(() => {});
    return result;
  }
  async function describe() {
    const current = await selection;
    const state = await snapshot(current ? api.forSelection(current.identity) : api, current);
    const profile = describeDevice(state);
    if (!current) return { ...profile, target: selected };
    const target = current.target;
    return {
      ...profile,
      deviceId: current.device?.id,
      identity: current.identity,
      label: current.device?.label ?? profile.label,
      target: target?.transport === "tcp" ? { transport: "tcp", address: target.host, port: target.port }
        : target?.transport === "usb" ? { transport: "usb", id: target.devicePath } : target
    };
  }
  return {
    describe,
    listTargets,
    connect,
    disconnect,
    request,
    ...(multiDevice ? { listDevices: () => api.listDevices(), selectDevice, readDeviceMeters } : {})
  };
}
