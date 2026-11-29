"use strict";

const gateButton = document.querySelector("#open-gates");
const gateDialog = document.querySelector("#gate-dialog");
const gateClose = document.querySelector("#close-gates");
const gateRefresh = document.querySelector("#gate-refresh");
const gateStatus = document.querySelector("#gate-status");
const gateReadOnly = document.querySelector("#gate-read-only");
const gateTable = document.querySelector("#gate-table");
const gatePicker = document.querySelector("#gate-picker");
const gateInput = document.querySelector("#gate-input");
const gateNote = document.querySelector("#gate-editor-note");
const gateForm = document.querySelector("#gate-form");
const gateEditorTitle = document.querySelector("#gate-editor-title");
const gateApply = document.querySelector("#gate-apply");
const gateInputCount = 4;
const gateFields = {
  thresholdDb: { field: document.querySelector("#gate-threshold"), min: -90, max: 0, label: "gateThreshold" },
  attackMs: { field: document.querySelector("#gate-attack"), min: 1, max: 999, label: "gateAttack", integer: true },
  releaseMs: { field: document.querySelector("#gate-release"), min: 10, max: 3000, label: "gateRelease", integer: true },
  holdMs: { field: document.querySelector("#gate-hold"), min: 10, max: 999, label: "gateHold", integer: true },
};

let gateEpoch = 0;
let selectedGateInput = 0;
let gateRows = null;
let gateReading = false;
let gateReadError = null;
let gateDraft = {};
let gateInvalid = null;

const gateTableRows = Array.from({ length: gateInputCount }, (_, index) => {
  const row = document.createElement("tr");
  row.dataset.gateInput = String(index);
  const heading = document.createElement("th");
  heading.scope = "row";
  row.append(heading);
  const cells = Object.keys(gateFields).map((key) => {
    const cell = document.createElement("td");
    cell.dataset.gateField = key;
    row.append(cell);
    return { key, cell };
  });
  gateTable.tBodies[0].append(row);
  return { row, heading, cells };
});

function supportsGates() {
  return typeof api?.getGates === "function" && dynamicsControls()
    && (snapshot.transport === "tcp" || snapshot.transport === "usb");
}

function gateChannelName(index) {
  return snapshotChannel(index)?.name ?? channelNames[index];
}

function gateChannelLabel(index) {
  const name = gateChannelName(index);
  const label = snapshotChannel(index)?.label;
  return label && label !== name ? `${name} · ${label}` : name;
}

function gateRow() {
  return gateRows?.[selectedGateInput];
}

function resetGateDraft() {
  gateDraft = {};
  gateInvalid = null;
}

function resetGateView() {
  gateEpoch++;
  gateRows = null;
  gateReading = false;
  gateReadError = null;
  resetGateDraft();
}

function gateViewCurrent(epoch) {
  return gateDialog.open && supportsGates() && gateEpoch === epoch;
}

async function loadGates() {
  if (!gateDialog.open || !supportsGates() || activeCommand || readError || gateReading) return;
  resetGateView();
  if (feedback?.gate) feedback = null;
  const epoch = gateEpoch;
  gateReading = true;
  render();

  try {
    const records = await api.getGates();
    if (!gateViewCurrent(epoch)) return;
    const count = compactDynamicsControls() ? 2 : gateInputCount;
    gateRows = Array.from({ length: count }, (_, index) => records[index]?.index === index ? records[index] : null);
    if (selectedGateInput >= count) selectedGateInput = 0;
  } catch (error) {
    if (gateViewCurrent(epoch)) gateReadError = errorMessage(error);
  } finally {
    if (gateViewCurrent(epoch)) {
      gateReading = false;
      render();
    }
  }
}

function gateWritable(record) {
  return Boolean(record?.writable && record.revision && Object.keys(gateFields).every(key => Number.isFinite(record[key])));
}

function canEditGate() {
  return gateDialog.open && snapshot.transport === "tcp" && canWriteDynamics() && typeof api.setGate === "function"
    && gateWritable(gateRow());
}

function formatGateValue(key, value) {
  if (!Number.isFinite(value)) return "—";
  return key === "thresholdDb" ? editableGain(value) : String(value);
}

function renderGateTable() {
  const labels = gateRows.map((_, index) => gateChannelLabel(index));
  if (labels.length !== gateInput.options.length ||
      labels.some((label, index) => label !== gateInput.options[index].text)) {
    gateInput.replaceChildren(...labels.map((label, index) => new Option(label, String(index))));
    gateInput.value = String(selectedGateInput);
  }

  for (const [index, { row, heading, cells }] of gateTableRows.entries()) {
    row.hidden = index >= gateRows.length;
    if (row.hidden) continue;
    const record = gateRows[index];
    row.dataset.state = !record ? "unavailable" : gateWritable(record) ? "writable" : "read-only";
    row.dataset.selected = String(index === selectedGateInput);
    setText(heading, labels[index]);
    for (const { key, cell } of cells) setText(cell, formatGateValue(key, record?.[key]));
  }
}

function gateEditorNote(record) {
  if (!gateRows || readError) return null;
  if (!record) return "gateNoRecord";
  if (dynamicsReadOnly()) return null;
  if (!gateWritable(record)) return "gateRecordReadOnly";
  return record.releaseMs < gateFields.releaseMs.min || record.holdMs < gateFields.holdMs.min ? "gateLegacyTiming" : null;
}

function renderGateEditor() {
  const record = gateRow();
  const showEditor = snapshot.transport === "tcp" && gateWritable(record) && !readError &&
    !snapshot.awaitingFreshMeters && typeof api.setGate === "function";
  const editable = showEditor && canEditGate();
  gateForm.hidden = !showEditor;
  gateApply.disabled = !editable || !Object.keys(gateDraft).length;
  for (const [key, { field }] of Object.entries(gateFields)) {
    field.disabled = !editable;
    if (showEditor) setSettingsField(field, gateDraft[key] ?? formatGateValue(key, record[key]),
      Object.hasOwn(gateDraft, key), gateInvalid === key);
  }
  if (showEditor) setText(gateEditorTitle, translate("gateEditor", { channel: gateChannelName(selectedGateInput) }));

  const note = gateEditorNote(record);
  gateNote.hidden = !note;
  if (note) setText(gateNote, translate(note));
}

function currentGateStatus(status) {
  if (readError) return status;
  if (gateReading) return { tone: "pending", text: translate("gateLoading") };
  if (activeCommand?.kind === "gate" || feedback?.gate) return status;
  if (gateReadError) return { tone: "error", text: localizeDiagnostic(gateReadError, language) };
  if (snapshot.awaitingFreshMeters) return { tone: "pending", text: translate("meterWaiting") };
  return null;
}

function renderGates(status) {
  const supported = supportsGates();
  gateButton.hidden = !supported;
  gateButton.disabled = Boolean(activeCommand || readError);
  if (!supported && gateDialog.open) closeGates();
  if (!gateDialog.open) return;

  gateRefresh.disabled = Boolean(activeCommand || readError || gateReading);
  gateReadOnly.hidden = !dynamicsReadOnly();
  setText(gateReadOnly, translate(classicSettingsReadOnly() ? "dspSettingsReadOnly" : "gateReadOnly"));
  gateTable.hidden = gatePicker.hidden = !gateRows || Boolean(readError);
  gateInput.disabled = gatePicker.hidden || Boolean(activeCommand);
  if (!gateTable.hidden) renderGateTable();
  renderGateEditor();

  const message = currentGateStatus(status);
  gateStatus.hidden = !message;
  if (message) {
    gateStatus.dataset.state = message.tone;
    setText(gateStatus, message.text);
  } else {
    delete gateStatus.dataset.state;
    setText(gateStatus, "");
  }
}

function gateValues(record) {
  const values = {};
  for (const [key, spec] of Object.entries(gateFields)) {
    const parsed = Object.hasOwn(gateDraft, key) ? decimalValue(gateDraft[key]) : record[key];
    if (!Number.isFinite(parsed) || parsed < spec.min || parsed > spec.max ||
        (spec.integer && !Number.isInteger(parsed))) {
      gateInvalid = key;
      const range = spec.integer ? "gateIntegerRange" : "gateRange";
      feedback = { tone: "error", gate: true, text: () => translate(range, {
        field: translate(spec.label), min: spec.min, max: spec.max,
      }) };
      spec.field.focus();
      render();
      return null;
    }
    values[key] = parsed;
  }
  return values;
}

function updateGateReadback(command, record) {
  if (!gateViewCurrent(command.epoch) || !gateRows || command.index !== selectedGateInput) return;
  gateRows[command.index] = record?.index === command.index ? record : null;
  resetGateDraft();
}

function applyGate(event) {
  event.preventDefault();
  if (gateApply.disabled || gateForm.hidden || !canEditGate() ||
      gateInput.value !== String(selectedGateInput) ||
      Object.entries(gateDraft).some(([key, value]) => gateFields[key].field.value !== value)) return;

  const record = gateRow();
  const values = gateValues(record);
  if (!values) return;
  const { index, revision } = record;
  const variables = { channel: gateChannelName(index) };
  const command = { kind: "gate", index, epoch: gateEpoch, label: "gatePending", failure: "gateFailed", variables };
  void runCommand(command, () => api.setGate(index, values, revision), (result) => {
    if (result.status === "verified" && result.gate?.index !== index) throw new Error("No verified gate record is available.");
    updateGateReadback(command, result.gate);
    const key = { verified: "gateVerified", stale: "gateStale", mismatch: "gateMismatch" }[result.status];
    return () => translate(key, variables);
  });
}

function closeGates() {
  resetGateView();
  gateDialog.close();
}

gateButton.addEventListener("click", () => {
  if (!supportsGates() || gateButton.disabled) return;
  gateDialog.showModal();
  void loadGates();
});
gateClose.addEventListener("click", closeGates);
gateRefresh.addEventListener("click", () => void loadGates());
gateDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeGates();
});
gateDialog.addEventListener("close", () => {
  if (!gateDialog.open) resetGateView();
});
gateInput.addEventListener("change", () => {
  const index = Number(gateInput.value);
  if (!supportsGates() || gateInput.disabled || !gateRows || !gateInput.value ||
      !Number.isInteger(index) || index < 0 || index >= gateRows.length) {
    gateInput.value = String(selectedGateInput);
    return;
  }
  if (index === selectedGateInput) return;
  selectedGateInput = index;
  resetGateDraft();
  if (feedback?.gate) feedback = null;
  render();
});
gateForm.addEventListener("submit", applyGate);
for (const [key, { field }] of Object.entries(gateFields)) {
  field.addEventListener("input", () => {
    if (field.disabled || !canEditGate() || gateInput.value !== String(selectedGateInput)) return;
    gateDraft[key] = field.value;
    if (gateInvalid === key) gateInvalid = null;
    if (feedback?.gate) feedback = null;
    render();
  });
}
