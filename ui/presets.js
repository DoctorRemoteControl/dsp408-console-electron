"use strict";

const presetsButton = document.querySelector("#open-presets");
const presetDialog = document.querySelector("#preset-dialog");
const presetClose = document.querySelector("#close-presets");
const presetRefresh = document.querySelector("#preset-refresh");
const presetDirectory = document.querySelector("#preset-directory");
const presetTableBody = presetDirectory.querySelector("tbody");
const presetActiveValue = document.querySelector("#preset-active-value");
const presetSelection = document.querySelector("#preset-selection");
const presetLoad = document.querySelector("#preset-load");
const presetStoreForm = document.querySelector("#preset-store-form");
const presetStoreTarget = document.querySelector("#preset-store-target");
const presetStoreName = document.querySelector("#preset-store-name");
const presetStoreButton = document.querySelector("#preset-save");
const presetOverwrite = document.querySelector("#preset-overwrite");
const presetOverwriteLabel = document.querySelector("#preset-overwrite-label");
const presetOverwriteTarget = document.querySelector("#preset-overwrite-target");
const presetStatus = document.querySelector("#preset-status");

const simulationButton = document.querySelector("#open-mini-simulation");
const simulationPanel = document.querySelector("#mini-simulation");
const simulationFirmware = document.querySelector("#mini-sim-firmware");
const simulationMute = document.querySelector("#mini-sim-mute");
const simulationReadback = document.querySelector("#mini-sim-readback");
let simulatingMini = false;
let simulationData = null;
let simulationResult = null;

function offlineSimulationAvailable() {
  return typeof api?.miniSimulation === "function" && !activeCommand &&
    (snapshot.phase === "disconnected" || snapshot.phase === "error");
}

function readOnlyMiniDirectory() {
  return !simulatingMini && miniMeter();
}

function presetEditable() {
  return simulatingMini ? offlineSimulationAvailable() && !presetReading : canWrite();
}

let presetEpoch = 0;
let presetSlots = null;
let presetRows = new Map();
let presetReportedActive = null;
let presetSelectedSlot = null;
let presetReading = false;
let presetReadError = null;
let presetOverwriteApproval = null;

function presetSlotLabel(slot) {
  if (slot === null) return null;
  return slot === 0 ? "F00" : `U${String(slot).padStart(2, "0")}`;
}

function formatActivePreset(active) {
  if (!active) return "—";
  const text = [presetSlotLabel(active.slot), active.name].filter(Boolean).join(" · ");
  return text || "—";
}

function supportsPresets() {
  return typeof api?.getPresets === "function" && ((settingsAvailable() && snapshot.transport === "tcp") ||
    (snapshot.phase === "connected" && miniMeter() && snapshot.transport === "usb"));
}

function resetPresetDirectory() {
  presetEpoch++;
  presetSlots = null;
  presetReportedActive = null;
  presetSelectedSlot = null;
  presetReading = false;
  presetReadError = null;
  resetPresetStoreDraft();
}

function presetViewCurrent(epoch) {
  return presetDialog.open && (simulatingMini ? offlineSimulationAvailable() : supportsPresets()) && presetEpoch === epoch;
}

function makePresetRow(slot) {
  const row = document.createElement("tr");
  const heading = document.createElement("th");
  heading.scope = "row";
  const button = document.createElement(readOnlyMiniDirectory() ? "span" : "button");
  button.type = "button";
  button.dataset.presetSlot = String(slot);
  button.textContent = presetSlotLabel(slot);
  if (!readOnlyMiniDirectory()) button.addEventListener("click", () => selectPreset(slot));

  const name = document.createElement("td");
  const state = document.createElement("td");
  heading.append(button);
  row.append(heading, name, state);
  return { row, button, name, state };
}

async function loadPresetDirectory(action = { action: "read" }, keepSlot = null) {
  const available = simulatingMini ? offlineSimulationAvailable() : supportsPresets() && !activeCommand && !readError;
  if (!presetDialog.open || presetReading || !available) return;
  const draft = action.action === "mute" ? presetStoreName.value : null;
  resetPresetDirectory();
  if (feedback?.preset) feedback = null;
  const epoch = presetEpoch;
  presetReading = true;
  render();

  try {
    const data = simulatingMini ? await api.miniSimulation(simulationFirmware.value, action) : await api.getPresets();
    if (!presetViewCurrent(epoch)) return;
    presetSlots = new Map(data.slots.map((slot) => [slot.slot, slot]));
    presetRows = new Map([...presetSlots.keys()].map((slot) => [slot, makePresetRow(slot)]));
    presetTableBody.replaceChildren(...[...presetRows.values()].map(({ row }) => row));
    presetReportedActive = data.active;
    if (simulatingMini) {
      simulationData = data;
      simulationResult = ["store", "recall"].includes(action.action) ? action : null;
      presetSelectedSlot = keepSlot;
      resetPresetStoreDraft(presetSlots.get(keepSlot));
      if (draft !== null) presetStoreName.value = draft;
    }
  } catch (error) {
    if (presetViewCurrent(epoch)) presetReadError = errorMessage(error);
  } finally {
    if (presetViewCurrent(epoch)) {
      presetReading = false;
      render();
    }
  }
}

function presetName(slot) {
  if (miniMeter() && !simulatingMini) return slot.name || "—";
  if (simulatingMini) return slot.name || (slot.occupied ? translate("presetUnnamed") : "—");
  if (!slot.occupied) return "—";
  return slot.name ?? translate("presetUnnamed");
}

function isPresetStoreTarget(slot) {
  return Boolean(slot && slot.slot > 0 && (simulatingMini || (snapshot.transport === "tcp" && typeof api?.storePreset === "function")));
}

function validPresetStoreName(raw) {
  if (simulatingMini) {
    const valid = raw.length <= 14 && [...raw].every(ch => simulationData?.nameCharacters.includes(ch));
    return valid ? raw.replace(/ +$/, "") : null;
  }
  if (raw.length < 1 || raw.length > 14 || /[^\x20-\x7e]/.test(raw) || !raw.trim()) return null;
  return raw.trimEnd();
}

function resetPresetStoreDraft(slot) {
  const draft = simulatingMini && slot && !slot.occupied ? presetReportedActive?.name : slot?.name;
  presetStoreName.value = validPresetStoreName(draft ?? "") ?? "";
  presetOverwriteApproval = null;
}

function overwriteApproved(slot) {
  return Boolean(slot?.occupied && presetOverwriteApproval?.slot === slot.slot &&
    presetOverwriteApproval.revision === slot.revision);
}

function selectPreset(slot) {
  const entry = presetSlots?.get(slot);
  if (!presetDialog.open || activeCommand || readError || !(entry?.occupied || isPresetStoreTarget(entry))) return;
  if (presetSelectedSlot === slot) return;
  presetSelectedSlot = slot;
  resetPresetStoreDraft(entry);
  if (feedback?.preset) feedback = null;
  render();
}

function renderPresetDirectory() {
  for (const [slot, { row, button, name, state }] of presetRows) {
    const value = presetSlots.get(slot);
    const active = presetReportedActive?.slot === slot;
    const selected = slot === presetSelectedSlot;
    const label = !value.occupied ? "presetEmpty" : active ? "presetActiveMarker" : "presetOccupied";
    row.dataset.state = !value.occupied ? "empty" : active ? "active" : "occupied";
    row.dataset.selected = String(selected);
    setText(name, presetName(value));
    setText(state, translate(label));
    if (readOnlyMiniDirectory()) continue;
    button.disabled = Boolean(activeCommand) || !(value.occupied || isPresetStoreTarget(value));
    button.setAttribute("aria-label", value.occupied ? formatActivePreset({ slot, name: presetName(value) }) : presetSlotLabel(slot));
    button.setAttribute("aria-pressed", String(selected));
    if (active) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  }
}

function renderPresetStore(selected) {
  const available = isPresetStoreTarget(selected);
  const editable = available && presetEditable();
  const replace = available && selected.occupied;
  const approved = overwriteApproved(selected);
  const name = validPresetStoreName(presetStoreName.value);
  presetStoreForm.hidden = !available;
  presetStoreName.disabled = !editable;
  presetStoreButton.disabled = !editable || name === null || (replace && !approved);
  presetOverwriteLabel.hidden = !replace;
  presetOverwrite.disabled = !editable || !replace;
  presetOverwrite.checked = approved;
  if (!available) return;

  setText(presetStoreTarget, translate("presetStoreTarget", { slot: presetSlotLabel(selected.slot) }));
  if (replace) {
    const target = formatActivePreset({ slot: selected.slot, name: presetName(selected) });
    setText(presetOverwriteTarget, translate("presetOverwrite", { preset: target }));
  }
  if (presetStoreName.value && name === null) presetStoreName.setAttribute("aria-invalid", "true");
  else presetStoreName.removeAttribute("aria-invalid");
}

function currentPresetStatus(status) {
  if (readError) return status;
  if (presetReading) return { tone: "pending", text: translate("presetReading") };
  if (activeCommand?.kind === "preset") return status;
  if (presetReadError) return { tone: "error", text: localizeDiagnostic(presetReadError, language) };
  if (simulatingMini && simulationResult) {
    return { tone: "success", text: translate(simulationResult.action === "store" ? "presetStoreVerified" : "presetVerified",
      { preset: presetSlotLabel(simulationResult.slot) }) };
  }
  if (feedback?.preset) return status;
  if (snapshot.awaitingFreshMeters) return { tone: "pending", text: translate("meterWaiting") };
  return null;
}

function renderPresets(status) {
  const supported = supportsPresets();
  simulationButton.hidden = !offlineSimulationAvailable();
  simulationPanel.hidden = !simulatingMini;
  presetsButton.hidden = !supported;
  presetsButton.disabled = Boolean(activeCommand || readError);
  if (!(simulatingMini ? offlineSimulationAvailable() : supported) && presetDialog.open) closePresets();
  if (!presetDialog.open) return;

  const title = document.querySelector("#preset-title");
  setText(title, translate(simulatingMini ? "miniSimulation" : "presetDirectory"));
  setText(document.querySelector("#preset-store-hint"), translate(simulatingMini ? "miniSimulationName" : "presetStoreNameRules"));
  setText(presetDirectory.querySelector("th:nth-child(2)"), translate(simulatingMini || miniMeter() ? "miniDirectoryName" : "presetName"));
  simulationMute.disabled = simulationFirmware.disabled = presetReading;
  if (simulatingMini && simulationData) {
    const out = simulationData.channels[4];
    simulationMute.checked = out.muted;
    const tone = translate(testToneSourceKeys[simulationData.testTone.sourceRaw]);
    setText(simulationReadback, `Out1 · ${out.gainDb.toLocaleString(language)} dB · ${out.delayMs.toLocaleString(language)} ms · ${tone}`);
  }
  const selected = presetSlots?.get(presetSelectedSlot);
  presetRefresh.disabled = Boolean(activeCommand || readError || presetReading);
  presetDirectory.hidden = !presetSlots || Boolean(readError);
  presetLoad.closest(".preset-confirmation").hidden = readOnlyMiniDirectory();
  presetLoad.disabled = !selected?.occupied || !presetEditable() || (!simulatingMini && typeof api.recallPreset !== "function");
  renderPresetStore(selected);

  if (!presetDirectory.hidden) renderPresetDirectory();
  setText(presetActiveValue, formatActivePreset(presetReportedActive));
  setText(presetSelection, selected
    ? formatActivePreset({ slot: selected.slot, name: presetName(selected) })
    : translate("presetSelect"));

  const message = currentPresetStatus(status);
  presetStatus.hidden = !message;
  if (message) {
    presetStatus.dataset.state = message.tone;
    setText(presetStatus, message.text);
  } else {
    delete presetStatus.dataset.state;
    setText(presetStatus, "");
  }
}

function invalidatePresetDirectory(command) {
  if (presetViewCurrent(command.epoch)) resetPresetDirectory();
}

function confirmPresetResult(command, result) {
  const { slot, action } = command;
  const storing = action === "store";
  const verified = result.status === "verified";
  if (result.slot?.slot !== slot || (verified && (
    !result.slot.occupied || result.snapshot.phase !== "connected" || result.snapshot.transport !== "tcp" ||
    (!storing && result.snapshot.activePreset?.slot !== slot)
  ))) {
    throw new Error(storing ? "The saved preset could not be verified." : "The recalled preset could not be verified.");
  }

  if (presetViewCurrent(command.epoch) && presetSelectedSlot === slot) {
    presetSlots.set(slot, result.slot);
    presetOverwriteApproval = null;
    if (!storing && !result.slot.occupied) presetSelectedSlot = null;
    if (verified) {
      presetReportedActive = result.snapshot.activePreset;
      resetPresetStoreDraft(result.slot);
    }
  }
  const status = storing
    ? verified ? "presetStoreVerified" : "presetStoreStale"
    : verified ? "presetVerified" : "presetStale";
  return () => translate(status, { preset: presetSlotLabel(slot) });
}

function recallSelectedPreset() {
  if (!presetDialog.open || presetLoad.disabled || !presetEditable() || (!simulatingMini && !supportsPresets())) return;
  const selected = presetSlots?.get(presetSelectedSlot);
  if (!selected?.occupied) return;

  if (simulatingMini) {
    void loadPresetDirectory({ action: "recall", slot: selected.slot }, selected.slot);
    return;
  }
  const { slot, revision } = selected;
  const variables = { channel: presetSlotLabel(slot), preset: formatActivePreset(selected) };
  const command = { kind: "preset", action: "recall", slot, epoch: presetEpoch, label: "presetPending", failure: "presetFailed", variables };
  void runCommand(command, () => api.recallPreset(slot, revision), (result) => confirmPresetResult(command, result));
}

function storeSelectedPreset(event) {
  event.preventDefault();
  if (!presetDialog.open || presetStoreButton.disabled || !presetEditable() || (!simulatingMini && !supportsPresets())) return;
  const selected = presetSlots?.get(presetSelectedSlot);
  const name = validPresetStoreName(presetStoreName.value);
  if (!isPresetStoreTarget(selected) || name === null ||
    (selected.occupied && (!presetOverwrite.checked || !overwriteApproved(selected)))) return;

  if (simulatingMini) {
    void loadPresetDirectory({ action: "store", slot: selected.slot, name, overwriteRevision: presetOverwriteApproval?.revision ?? null }, selected.slot);
    return;
  }
  const { slot, revision, occupied } = selected;
  const variables = { channel: presetSlotLabel(slot), preset: formatActivePreset({ slot, name }) };
  const command = { kind: "preset", action: "store", slot, epoch: presetEpoch, label: "presetStorePending", failure: "presetStoreFailed", variables };
  void runCommand(command, () => api.storePreset(slot, name, revision, occupied), (result) => confirmPresetResult(command, result));
}

function closePresets() {
  simulatingMini = false;
  simulationData = simulationResult = null;
  resetPresetDirectory();
  presetDialog.close();
}

simulationButton.addEventListener("click", () => {
  if (!offlineSimulationAvailable()) return;
  simulatingMini = true;
  presetDialog.showModal();
  void loadPresetDirectory();
});
simulationFirmware.addEventListener("change", () => {
  if (!simulatingMini || presetReading) return;
  simulationData = null;
  void loadPresetDirectory();
});
simulationMute.addEventListener("change", () => {
  if (simulatingMini) void loadPresetDirectory({ action: "mute", muted: simulationMute.checked }, presetSelectedSlot);
});
presetsButton.addEventListener("click", () => {
  if (!supportsPresets() || presetsButton.disabled) return;
  presetDialog.showModal();
  void loadPresetDirectory();
});
presetClose.addEventListener("click", closePresets);
presetDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closePresets();
});
presetDialog.addEventListener("close", () => {
  if (!presetDialog.open) resetPresetDirectory();
});
presetRefresh.addEventListener("click", () => void loadPresetDirectory());
presetLoad.addEventListener("click", recallSelectedPreset);
presetStoreForm.addEventListener("submit", storeSelectedPreset);
presetStoreName.addEventListener("input", () => render());
presetOverwrite.addEventListener("change", () => {
  if (presetOverwrite.disabled || !presetEditable()) return;
  const selected = presetSlots?.get(presetSelectedSlot);
  if (!selected?.occupied || !isPresetStoreTarget(selected)) return;
  presetOverwriteApproval = presetOverwrite.checked ? { slot: selected.slot, revision: selected.revision } : null;
  render();
});
