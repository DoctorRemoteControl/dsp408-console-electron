"use strict";

const compressorInputButton = document.querySelector("#open-input-compressors");
const compressorOutputButton = document.querySelector("#open-output-compressors");
const compressorDialog = document.querySelector("#compressor-dialog");
const compressorTitle = document.querySelector("#compressor-title");
const compressorClose = document.querySelector("#close-compressors");
const compressorRefresh = document.querySelector("#compressor-refresh");
const compressorStatus = document.querySelector("#compressor-status");
const compressorReadOnly = document.querySelector("#compressor-read-only");
const compressorTable = document.querySelector("#compressor-table");
const compressorPicker = document.querySelector("#compressor-picker");
const compressorChannel = document.querySelector("#compressor-channel");
const compressorChannelLabel = document.querySelector("#compressor-channel-label");
const compressorChannelHeading = document.querySelector("#compressor-channel-heading");
const compressorNote = document.querySelector("#compressor-editor-note");
const compressorForm = document.querySelector("#compressor-form");
const compressorEditorTitle = document.querySelector("#compressor-editor-title");
const compressorApply = document.querySelector("#compressor-apply");
const compressorFirElements = compressorDialog.querySelectorAll("[data-compressor-fir]");
const compressorRatioLabels = [
  "1:1.0", "1:1.1", "1:1.3", "1:1.5", "1:1.7", "1:2.0", "1:2.5", "1:3.0",
  "1:3.5", "1:4.0", "1:5.0", "1:6.0", "1:8.0", "1:10", "1:20",
];
const compressorTypeLabels = [null, "LC6", "LC12", "HC6", "HC12", "1.0", "2.0", "3.0", "5.0", "10.0"];
const compressorFields = {
  thresholdDb: { field: document.querySelector("#compressor-threshold"), min: -90, max: 20, label: "limiterThreshold" },
  ratio: { field: document.querySelector("#compressor-ratio"), min: 0, max: 15, label: "limiterRatio", integer: true, choice: true },
  attackMs: { field: document.querySelector("#compressor-attack"), min: 1, max: 999, label: "limiterAttack", integer: true },
  releaseMs: { field: document.querySelector("#compressor-release"), min: 10, max: 3000, label: "limiterRelease", integer: true },
  kneeDb: { field: document.querySelector("#compressor-knee"), min: 0, max: 12, label: "limiterKnee", integer: true },
  frequencyHz: { field: document.querySelector("#compressor-frequency"), min: 19.686266, max: 20160, label: "frequencyUnit", fir: true },
  type: { field: document.querySelector("#compressor-type"), min: 0, max: 9, label: "compressorType", integer: true, choice: true, fir: true },
};

let compressorEpoch = 0;
let compressorViewFirmware = null;
let selectedCompressorChannel = 0;
let compressorRows = null;
let compressorTableRows = [];
let compressorReading = false;
let compressorReadError = null;
let compressorDraft = {};
let compressorInvalid = null;
let compressorLanguage;
let compressorFrequencyFormat;
let compressorRangeFormat;

function supportsCompressors() {
  return typeof api?.getCompressors === "function" && dynamicsControls() &&
    (snapshot.transport === "tcp" || snapshot.transport === "usb");
}

function isFirCompressor() {
  return snapshot.firmware === "FIR408 V0113P";
}

function firstCompressorChannel() {
  return isFirCompressor() ? 0 : 4;
}

function compressorChannelCount() {
  if (compactDynamicsControls()) return snapshot.channels.filter(channel => channel.index >= firstCompressorChannel()).length;
  return isFirCompressor() ? 4 : 8;
}

function channelCompressorName(index) {
  return snapshotChannel(index)?.name ?? channelNames[index];
}

function channelCompressorLabel(index) {
  const name = channelCompressorName(index);
  const label = snapshotChannel(index)?.label;
  return label && label !== name ? `${name} · ${label}` : name;
}

function compressorRow() {
  return compressorRows?.[selectedCompressorChannel - firstCompressorChannel()];
}

function resetCompressorDraft() {
  compressorDraft = {};
  compressorInvalid = null;
}

function resetCompressorView() {
  compressorEpoch++;
  compressorViewFirmware = null;
  compressorRows = null;
  compressorReading = false;
  compressorReadError = null;
  resetCompressorDraft();
}

function compressorViewCurrent(epoch) {
  return compressorDialog.open && supportsCompressors() && compressorEpoch === epoch &&
    compressorViewFirmware === snapshot.firmware;
}

function makeCompressorRows(first, count) {
  compressorTableRows = Array.from({ length: count }, (_, slot) => {
    const row = document.createElement("tr");
    row.dataset.compressorChannel = String(first + slot);
    const heading = document.createElement("th");
    heading.scope = "row";
    row.append(heading);
    const cells = Object.entries(compressorFields).map(([key, spec]) => {
      const cell = document.createElement("td");
      cell.dataset.compressorField = key;
      cell.hidden = Boolean(spec.fir && !isFirCompressor());
      row.append(cell);
      return { key, cell };
    });
    return { row, heading, cells };
  });
  compressorTable.tBodies[0].replaceChildren(...compressorTableRows.map(({ row }) => row));
}

async function loadCompressors() {
  if (!compressorDialog.open || !supportsCompressors() || activeCommand || readError || compressorReading) return;
  resetCompressorView();
  if (feedback?.compressor) feedback = null;
  compressorViewFirmware = snapshot.firmware;
  const epoch = compressorEpoch;
  const first = firstCompressorChannel();
  const count = compressorChannelCount();
  if (selectedCompressorChannel < first || selectedCompressorChannel >= first + count) selectedCompressorChannel = first;
  compressorReading = true;
  render();

  try {
    const records = await api.getCompressors();
    if (!compressorViewCurrent(epoch)) return;
    compressorRows = Array.from({ length: count }, (_, slot) => records[slot]?.index === first + slot ? records[slot] : null);
    makeCompressorRows(first, count);
  } catch (error) {
    if (compressorViewCurrent(epoch)) compressorReadError = errorMessage(error);
  } finally {
    if (compressorViewCurrent(epoch)) {
      compressorReading = false;
      render();
    }
  }
}

function validCompressorValue(value, spec) {
  return Number.isFinite(value) && value >= spec.min && value <= spec.max && (!spec.integer || Number.isInteger(value));
}

function compressorWritable(record) {
  return Boolean(record?.writable && record.revision && Object.entries(compressorFields).every(([key, spec]) =>
    spec.fir && !isFirCompressor() ? record[key] === null : validCompressorValue(record[key], spec)));
}

function canEditCompressor() {
  return compressorViewCurrent(compressorEpoch) && snapshot.transport === "tcp" && canWriteDynamics()
    && typeof api.setCompressor === "function" && compressorWritable(compressorRow());
}

function compressorChoiceLabel(key, value) {
  const label = key === "ratio"
    ? value === 15 ? translate("compressorLimit") : compressorRatioLabels[value]
    : value === 0 ? translate("bypass") : compressorTypeLabels[value];
  return label && language === "de" ? label.replace(".", ",") : label;
}

function localizeCompressors() {
  for (const [key, spec] of Object.entries(compressorFields)) {
    if (!spec.choice) continue;
    const options = Array.from({ length: spec.max + 1 }, (_, value) => new Option(
      `${value} · ${compressorChoiceLabel(key, value)}`, String(value),
    ));
    spec.field.replaceChildren(...options);
  }
  compressorFrequencyFormat = new Intl.NumberFormat(language, {
    minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false,
  });
  compressorRangeFormat = new Intl.NumberFormat(language, { maximumFractionDigits: 6, useGrouping: false });
  compressorLanguage = language;
}

function formatCompressorValue(key, value) {
  if (!Number.isFinite(value)) return "—";
  if (key === "thresholdDb") return editableGain(value);
  if (key === "frequencyHz") return compressorFrequencyFormat.format(value);
  if (compressorFields[key].choice) {
    const label = compressorChoiceLabel(key, value);
    if (label) return `${value} · ${label}`;
  }
  return String(value);
}

function renderCompressorTable() {
  const first = firstCompressorChannel();
  const labels = compressorTableRows.map((_, slot) => channelCompressorLabel(first + slot));
  if (labels.length !== compressorChannel.options.length || labels.some((label, slot) =>
    label !== compressorChannel.options[slot].text || compressorChannel.options[slot].value !== String(first + slot))) {
    compressorChannel.replaceChildren(...labels.map((label, slot) => new Option(label, String(first + slot))));
    compressorChannel.value = String(selectedCompressorChannel);
  }

  for (const [slot, { row, heading, cells }] of compressorTableRows.entries()) {
    const record = compressorRows[slot];
    row.dataset.state = !record ? "unavailable" : compressorWritable(record) ? "writable" : "read-only";
    row.dataset.selected = String(first + slot === selectedCompressorChannel);
    setText(heading, labels[slot]);
    for (const { key, cell } of cells) setText(cell, formatCompressorValue(key, record?.[key]));
  }
}

function renderCompressorEditor() {
  const record = compressorRow();
  const writable = compressorWritable(record);
  const showEditor = snapshot.transport === "tcp" && writable && !readError &&
    !snapshot.awaitingFreshMeters && typeof api.setCompressor === "function";
  const editable = showEditor && canEditCompressor();
  compressorForm.hidden = !showEditor;
  compressorApply.disabled = !editable || !Object.keys(compressorDraft).length;
  for (const [key, spec] of Object.entries(compressorFields)) {
    const supported = !spec.fir || isFirCompressor();
    spec.field.disabled = !editable || !supported;
    if (!showEditor || !supported) continue;
    const current = spec.choice ? String(record[key]) : formatCompressorValue(key, record[key]);
    setSettingsField(spec.field, compressorDraft[key] ?? current, Object.hasOwn(compressorDraft, key), compressorInvalid === key);
  }
  if (showEditor) setText(compressorEditorTitle, translate("compressorEditor", { channel: channelCompressorName(selectedCompressorChannel) }));

  const note = !compressorRows || readError ? null : !record ? "compressorNoRecord"
    : !dynamicsReadOnly() && !writable ? "compressorRecordReadOnly" : null;
  compressorNote.hidden = !note;
  if (note) setText(compressorNote, translate(note));
}

function currentCompressorStatus(status) {
  if (readError) return status;
  if (compressorReading) return { tone: "pending", text: translate("compressorLoading") };
  if (activeCommand?.kind === "compressor" || feedback?.compressor) return status;
  if (compressorReadError) return { tone: "error", text: localizeDiagnostic(compressorReadError, language) };
  if (snapshot.awaitingFreshMeters) return { tone: "pending", text: translate("meterWaiting") };
  return null;
}

function renderCompressors(status) {
  const supported = supportsCompressors();
  const fir = isFirCompressor();
  compressorInputButton.hidden = !supported || !fir;
  compressorOutputButton.hidden = !supported || fir;
  compressorInputButton.disabled = compressorOutputButton.disabled = Boolean(activeCommand || readError);
  if (compressorDialog.open && (!supported || (compressorViewFirmware && compressorViewFirmware !== snapshot.firmware))) {
    closeCompressors();
  }
  if (!compressorDialog.open) return;

  if (compressorLanguage !== language) localizeCompressors();
  compressorDialog.dataset.mode = fir ? "input" : "output";
  setText(compressorTitle, translate(fir ? "inputCompressors" : "outputCompressors"));
  const channelLabel = translate(fir ? "matrixInput" : "matrixOutput");
  setText(compressorChannelHeading, channelLabel);
  setText(compressorChannelLabel, channelLabel);
  for (const element of compressorFirElements) element.hidden = !fir;
  compressorRefresh.disabled = Boolean(activeCommand || readError || compressorReading);
  compressorReadOnly.hidden = !dynamicsReadOnly();
  setText(compressorReadOnly, translate(classicSettingsReadOnly() ? "dspSettingsReadOnly" : "compressorReadOnly"));
  compressorTable.hidden = compressorPicker.hidden = !compressorRows || Boolean(readError);
  compressorChannel.disabled = compressorPicker.hidden || Boolean(activeCommand);
  if (!compressorTable.hidden) renderCompressorTable();
  renderCompressorEditor();

  const message = currentCompressorStatus(status);
  compressorStatus.hidden = !message;
  if (message) {
    compressorStatus.dataset.state = message.tone;
    setText(compressorStatus, message.text);
  } else {
    delete compressorStatus.dataset.state;
    setText(compressorStatus, "");
  }
}

function compressorValues(record) {
  const values = { frequencyHz: null, type: null };
  for (const [key, spec] of Object.entries(compressorFields)) {
    if (spec.fir && !isFirCompressor()) continue;
    // A rounded display value is only an input when the user actually changes it.
    const parsed = Object.hasOwn(compressorDraft, key) ? decimalValue(compressorDraft[key]) : record[key];
    if (!validCompressorValue(parsed, spec)) {
      compressorInvalid = key;
      const range = spec.integer ? "compressorIntegerRange" : "compressorRange";
      feedback = { tone: "error", compressor: true, text: () => translate(range, {
        field: translate(spec.label), min: compressorRangeFormat.format(spec.min), max: compressorRangeFormat.format(spec.max),
      }) };
      spec.field.focus();
      render();
      return null;
    }
    values[key] = parsed;
  }
  return values;
}

function updateCompressorReadback(command, record) {
  if (!compressorViewCurrent(command.epoch) || !compressorRows || command.index !== selectedCompressorChannel) return;
  compressorRows[command.index - firstCompressorChannel()] = record?.index === command.index ? record : null;
  resetCompressorDraft();
}

function applyCompressor(event) {
  event.preventDefault();
  if (compressorApply.disabled || compressorForm.hidden || !canEditCompressor() ||
      compressorChannel.value !== String(selectedCompressorChannel) ||
      Object.entries(compressorDraft).some(([key, value]) => compressorFields[key].field.value !== value)) return;

  const record = compressorRow();
  const values = compressorValues(record);
  if (!values) return;
  const { index, revision } = record;
  const variables = { channel: channelCompressorName(index) };
  const command = {
    kind: "compressor", index, epoch: compressorEpoch, firmware: snapshot.firmware,
    label: "compressorPending", failure: "compressorFailed", variables,
  };
  void runCommand(command, () => api.setCompressor(index, values, revision), (result) => {
    if (command.firmware !== snapshot.firmware || (result.status === "verified" && result.compressor?.index !== index)) {
      throw new Error("No verified compressor record is available.");
    }
    updateCompressorReadback(command, result.compressor);
    const key = { verified: "compressorVerified", stale: "compressorStale", mismatch: "compressorMismatch" }[result.status];
    return () => translate(key, variables);
  });
}

function closeCompressors() {
  resetCompressorView();
  compressorDialog.close();
}

function openCompressors(event) {
  if (!supportsCompressors() || event.currentTarget.disabled || event.currentTarget.hidden) return;
  compressorDialog.showModal();
  void loadCompressors();
}

compressorInputButton.addEventListener("click", openCompressors);
compressorOutputButton.addEventListener("click", openCompressors);
compressorClose.addEventListener("click", closeCompressors);
compressorRefresh.addEventListener("click", () => void loadCompressors());
compressorDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeCompressors();
});
compressorDialog.addEventListener("close", () => {
  if (!compressorDialog.open) resetCompressorView();
});
compressorChannel.addEventListener("change", () => {
  const first = firstCompressorChannel();
  const index = Number(compressorChannel.value);
  if (!supportsCompressors() || compressorChannel.disabled || !compressorRows || !compressorChannel.value ||
      !Number.isInteger(index) || index < first || index >= first + compressorChannelCount()) {
    compressorChannel.value = String(selectedCompressorChannel);
    return;
  }
  if (index === selectedCompressorChannel) return;
  selectedCompressorChannel = index;
  resetCompressorDraft();
  if (feedback?.compressor) feedback = null;
  render();
});
compressorForm.addEventListener("submit", applyCompressor);
for (const [key, spec] of Object.entries(compressorFields)) {
  spec.field.addEventListener(spec.choice ? "change" : "input", () => {
    if (spec.field.disabled || !canEditCompressor() || compressorChannel.value !== String(selectedCompressorChannel)) return;
    compressorDraft[key] = spec.field.value;
    if (compressorInvalid === key) compressorInvalid = null;
    if (feedback?.compressor) feedback = null;
    render();
  });
}
