"use strict";

const peqButton = document.querySelector("#open-peq");
const peqDialog = document.querySelector("#peq-dialog");
const peqClose = document.querySelector("#close-peq");
const peqChannel = document.querySelector("#peq-channel");
const peqRefresh = document.querySelector("#peq-refresh");
const peqStatus = document.querySelector("#peq-status");
const peqReadOnly = document.querySelector("#peq-read-only");
const peqGlobalBypass = document.querySelector("#peq-global-bypass");
const peqList = document.querySelector("#peq-band-list");
const peqEditor = document.querySelector("#peq-editor");
const peqEditorTitle = document.querySelector("#peq-editor-title");
const peqApply = document.querySelector("#peq-apply");
const peqFilter = document.querySelector("#peq-filter-type");
const peqBypass = document.querySelector("#peq-bypass");
const peqNumbers = {
  frequencyHz: { field: document.querySelector("#peq-frequency"), min: 19.686266, max: 20160, digits: 2, label: "frequencyInvalid" },
  gainDb: { field: document.querySelector("#peq-gain"), min: -12, max: 12, digits: 2, label: "peqGainInvalid" },
  q: { field: document.querySelector("#peq-q"), min: 0.4, max: 128, digits: 3, label: "peqQInvalid" },
};
const peqFilters = {
  peak: "peqPeak",
  "low-shelf": "peqLowShelf",
  "high-shelf": "peqHighShelf",
  lp6: "peqLp6",
  lp12: "peqLp12",
  hp6: "peqHp6",
  hp12: "peqHp12",
  allpass1: "peqAllpass1",
  allpass2: "peqAllpass2",
};

let peqEpoch = 0;
let peqChannelIndex = 0;
let peqBandIndex = 0;
let peqBands = null;
let peqReading = false;
let peqReadError = null;
let peqDraft = {};
let peqInvalid = null;
let peqLanguage;
let peqLimitFormat;

function makePeqRow(index) {
  const row = document.createElement("tr");
  const heading = document.createElement("th");
  heading.scope = "row";
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.peqBand = String(index);
  button.textContent = String(index + 1);
  button.addEventListener("click", () => selectPeqBand(index));
  heading.append(button);
  const cells = Array.from({ length: 5 }, () => document.createElement("td"));
  row.append(heading, ...cells);
  peqList.tBodies[0].append(row);
  return { row, button, cells };
}

const peqRows = Array.from({ length: 9 }, (_, index) => makePeqRow(index));

function supportsPeq() {
  const compactLan = snapshot.phase === "connected" && snapshot.transport === "tcp"
    && compactClassicFirmwares.has(snapshot.firmware);
  return typeof api?.getPeq === "function" && (settingsAvailable() || compactLan)
    && (snapshot.transport === "tcp" || snapshot.transport === "usb");
}

function canWritePeq() {
  return supportsPeq() && snapshot.transport === "tcp" && !activeCommand && !readError
    && !snapshot.awaitingFreshMeters && typeof api?.setPeq === "function";
}

function localizePeq() {
  for (const number of Object.values(peqNumbers)) {
    number.format = new Intl.NumberFormat(language, {
      minimumFractionDigits: number.digits, maximumFractionDigits: number.digits, useGrouping: false,
    });
  }
  peqLimitFormat = new Intl.NumberFormat(language, { maximumFractionDigits: 6, useGrouping: false });
  peqFilter.replaceChildren(...Object.entries(peqFilters).map(([value, key]) => new Option(translate(key), value)));
  for (const [index, { button }] of peqRows.entries()) {
    button.setAttribute("aria-label", translate("peqBandName", { band: index + 1 }));
  }
  peqLanguage = language;
}

function renderPeqChannels() {
  const channels = snapshot.channels;
  if (channels.length && !channels.some(channel => channel.index === peqChannelIndex)) {
    peqChannelIndex = channels[0].index;
    peqBandIndex = 0;
    resetPeqView();
  }
  const labels = channels.map(({ name, label }) => label && label !== name ? `${name} · ${label}` : name);
  if (channels.length === peqChannel.options.length && channels.every(({ index }, slot) =>
    peqChannel.options[slot].text === labels[slot] && peqChannel.options[slot].value === String(index))) return;

  peqChannel.replaceChildren(...channels.map(({ index }, slot) => new Option(labels[slot], String(index))));
  peqChannel.value = String(peqChannelIndex);
}

function resetPeqView() {
  peqEpoch++;
  peqBands = null;
  peqReading = false;
  peqReadError = null;
  peqDraft = {};
  peqInvalid = null;
}

function closePeq() {
  resetPeqView();
  peqDialog.close();
}

function peqSelectionCurrent(epoch, index) {
  return peqDialog.open && supportsPeq() && epoch === peqEpoch && index === peqChannelIndex;
}

async function loadPeq() {
  if (!peqDialog.open || !supportsPeq() || activeCommand || readError) return;
  resetPeqView();
  if (feedback?.peq) feedback = null;
  const epoch = peqEpoch;
  const index = peqChannelIndex;
  peqReading = true;
  render();

  try {
    const bands = await api.getPeq(index);
    if (!peqSelectionCurrent(epoch, index)) return;
    peqBands = [...bands];
    if (!bands[peqBandIndex]) peqBandIndex = bands.findIndex(Boolean);
  } catch (error) {
    if (peqSelectionCurrent(epoch, index)) peqReadError = errorMessage(error);
  } finally {
    if (peqSelectionCurrent(epoch, index)) {
      peqReading = false;
      render();
    }
  }
}

function selectPeqBand(index) {
  if (activeCommand || !peqBands?.[index] || peqBandIndex === index) return;
  peqBandIndex = index;
  peqDraft = {};
  peqInvalid = null;
  if (feedback?.peq) feedback = null;
  render();
}

function formatPeqNumber(field, value) {
  return Number.isFinite(value) ? peqNumbers[field].format.format(value) : "—";
}

function renderPeqRows() {
  const visibleSlots = peqChannelIndex < 4 ? 8 : 9;
  for (const [index, { row, button, cells }] of peqRows.entries()) {
    row.hidden = index >= visibleSlots;
    const band = peqBands[index];
    const selected = index === peqBandIndex;
    row.dataset.selected = String(selected);
    button.disabled = !band || Boolean(activeCommand);
    button.setAttribute("aria-pressed", String(selected));
    const values = band ? [
      translate(peqFilters[band.filterType]),
      formatPeqNumber("frequencyHz", band.frequencyHz),
      formatPeqNumber("gainDb", band.gainDb),
      formatPeqNumber("q", band.q),
      translate(band.bypassed ? "peqYes" : "peqNo"),
    ] : ["—", "—", "—", "—", "—"];
    for (const [slot, cell] of cells.entries()) setText(cell, values[slot]);
  }
}

function renderPeqFields(band, canEdit) {
  for (const [key, { field }] of Object.entries(peqNumbers)) {
    setSettingsField(field, peqDraft[key] ?? formatPeqNumber(key, band[key]),
      Object.hasOwn(peqDraft, key), peqInvalid === key);
    field.disabled = !canEdit;
  }
  setSettingsField(peqFilter, peqDraft.filterType ?? band.filterType, Object.hasOwn(peqDraft, "filterType"));
  peqFilter.disabled = !canEdit;
  peqBypass.checked = peqDraft.bypassed ?? band.bypassed;
  peqBypass.disabled = !canEdit;
  peqBypass.parentElement.dataset.draft = String(Object.hasOwn(peqDraft, "bypassed"));
  peqApply.disabled = !canEdit || !Object.keys(peqDraft).length;
}

function currentPeqStatus(status) {
  if (readError) return status;
  if (peqReading) return { tone: "pending", text: translate("peqLoading") };
  if (activeCommand?.kind === "peq") return status;
  if (peqReadError) return { tone: "error", text: translate("peqReadFailed", { error: localizeDiagnostic(peqReadError, language) }) };
  if (feedback?.peq) return status;
  if (snapshot.awaitingFreshMeters) return { tone: "pending", text: translate("meterWaiting") };
  if (peqBands && !peqBands.some(Boolean)) return { tone: "neutral", text: translate("peqUnavailable") };
  return null;
}

function renderPeq(status) {
  const supported = supportsPeq();
  peqButton.hidden = !supported;
  peqButton.disabled = Boolean(readError || activeCommand);
  if (!supported && peqDialog.open) closePeq();
  if (!peqDialog.open) return;

  if (language !== peqLanguage) localizePeq();
  renderPeqChannels();
  peqChannel.disabled = Boolean(activeCommand || readError);
  peqRefresh.disabled = Boolean(activeCommand || readError || peqReading);
  peqReadOnly.hidden = snapshot.transport !== "usb";
  const global = peqBands?.find(band => typeof band?.globalBypassed === "boolean")?.globalBypassed;
  peqGlobalBypass.hidden = typeof global !== "boolean";
  if (!peqGlobalBypass.hidden) {
    setText(peqGlobalBypass, translate("peqGlobalBypass", { state: translate(global ? "peqYes" : "peqNo") }));
  }

  peqList.hidden = !peqBands || Boolean(readError);
  if (!peqList.hidden) renderPeqRows();
  const band = peqBands?.[peqBandIndex];
  const canShowEditor = snapshot.transport === "tcp" && band && !readError && !snapshot.awaitingFreshMeters;
  peqEditor.hidden = !canShowEditor;
  if (canShowEditor) {
    setText(peqEditorTitle, translate("peqBandName", { band: peqBandIndex + 1 }));
    renderPeqFields(band, canWritePeq());
  } else {
    for (const { field } of Object.values(peqNumbers)) field.disabled = true;
    peqFilter.disabled = peqBypass.disabled = peqApply.disabled = true;
  }

  const feedback = currentPeqStatus(status);
  peqStatus.hidden = !feedback;
  if (feedback) {
    peqStatus.dataset.state = feedback.tone;
    setText(peqStatus, feedback.text);
  } else {
    delete peqStatus.dataset.state;
    setText(peqStatus, "");
  }
}

function editPeq(key, value) {
  if (peqEditor.hidden || !canWritePeq()) return;
  peqDraft[key] = value;
  if (peqInvalid === key) peqInvalid = null;
  if (feedback?.peq) feedback = null;
  render();
}

function peqValues() {
  const band = peqBands[peqBandIndex];
  const values = { filterType: peqDraft.filterType ?? band.filterType, bypassed: peqDraft.bypassed ?? band.bypassed };
  for (const [key, spec] of Object.entries(peqNumbers)) {
    if (!Object.hasOwn(peqDraft, key)) {
      values[key] = band[key];
      continue;
    }
    const parsed = decimalValue(peqDraft[key]);
    if (parsed === null || parsed < spec.min || parsed > spec.max) {
      peqInvalid = key;
      const variables = { min: peqLimitFormat.format(spec.min), max: peqLimitFormat.format(spec.max) };
      feedback = { tone: "error", peq: true, text: () => translate(spec.label, variables) };
      spec.field.focus();
      render();
      return null;
    }
    values[key] = parsed;
  }
  return values;
}

function updatePeqReadback(command, band) {
  const { epoch, index, bandIndex } = command;
  if (!peqSelectionCurrent(epoch, index) || !peqBands || peqBandIndex !== bandIndex) return;
  if (typeof band?.globalBypassed === "boolean") {
    const global = band.globalBypassed ? "01" : "00";
    peqBands = peqBands.map(value => value && {
      ...value, globalBypassed: band.globalBypassed, revision: value.revision.slice(0, -2) + global,
    });
  }
  peqBands[bandIndex] = band;
  peqDraft = {};
  peqInvalid = null;
}

function applyPeq(event) {
  event.preventDefault();
  if (peqApply.disabled || !canWritePeq() || peqEditor.hidden || peqChannel.value !== String(peqChannelIndex)) return;

  const values = peqValues();
  if (!values) return;
  const index = peqChannelIndex;
  const bandIndex = peqBandIndex;
  const revision = peqBands[bandIndex].revision;
  const variables = { channel: snapshotChannel(index).name, band: bandIndex + 1 };
  const command = {
    kind: "peq", index, bandIndex, epoch: peqEpoch, variables,
    label: "peqPending", failure: "peqFailed",
  };
  void runCommand(command, () => api.setPeq(index, bandIndex, values, revision), (result) => {
    if (result.status === "verified" && !result.band) throw new Error("No verified PEQ band is available.");
    updatePeqReadback(command, result.band);
    const key = { verified: "peqVerified", stale: "peqStale", mismatch: "peqMismatch" }[result.status];
    return () => translate(key, variables);
  });
}

peqButton.addEventListener("click", () => {
  if (!supportsPeq() || peqButton.disabled) return;
  renderPeqChannels();
  peqDialog.showModal();
  void loadPeq();
});
peqClose.addEventListener("click", closePeq);
peqDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closePeq();
});
peqDialog.addEventListener("close", () => {
  if (!peqDialog.open) resetPeqView();
});
peqChannel.addEventListener("change", () => {
  if (!supportsPeq() || activeCommand || readError) {
    peqChannel.value = String(peqChannelIndex);
    return;
  }
  const index = Number(peqChannel.value);
  if (index === peqChannelIndex || !snapshotChannel(index)) return;
  peqChannelIndex = index;
  peqBandIndex = 0;
  void loadPeq();
});
peqRefresh.addEventListener("click", () => void loadPeq());
peqEditor.addEventListener("submit", applyPeq);
peqFilter.addEventListener("change", () => editPeq("filterType", peqFilter.value));
peqBypass.addEventListener("change", () => editPeq("bypassed", peqBypass.checked));
for (const [key, { field }] of Object.entries(peqNumbers)) {
  field.addEventListener("input", () => editPeq(key, field.value));
}
