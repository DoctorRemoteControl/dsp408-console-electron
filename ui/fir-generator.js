"use strict";

const firGeneratorButton = document.querySelector("#open-fir-generator");
const firGeneratorDialog = document.querySelector("#fir-generator-dialog");
const firGeneratorClose = document.querySelector("#close-fir-generator");
const firGeneratorRefresh = document.querySelector("#fir-generator-refresh");
const firGeneratorStatus = document.querySelector("#fir-generator-status");
const firGeneratorReadOnly = document.querySelector("#fir-generator-read-only");
const firGeneratorTable = document.querySelector("#fir-generator-table");
const firGeneratorPicker = document.querySelector("#fir-generator-picker");
const firGeneratorOutput = document.querySelector("#fir-generator-output");
const firGeneratorNote = document.querySelector("#fir-generator-note");
const firGeneratorForm = document.querySelector("#fir-generator-form");
const firGeneratorEditorTitle = document.querySelector("#fir-generator-editor-title");
const firGeneratorApply = document.querySelector("#fir-generator-apply");
const firGeneratorTypes = ["bypass", "lowpass", "highpass", "bandpass"];
const firGeneratorTypeKeys = {
  bypass: "bypass", lowpass: "firGeneratorLowPassType", highpass: "firGeneratorHighPassType",
  bandpass: "firGeneratorBandPassType", external: "firGeneratorExternalType",
};
const firGeneratorWindows = [
  null, "Bartlett", "Hanning", "Hamming", "Blackman", null, "Sinc", "Nuttall",
  "Kaiser", "Blackman–Nuttall", "Blackman–Harris",
];
const firGeneratorFirstOutput = 4;
const firGeneratorOutputCount = 8;
const firGeneratorWritableOutputs = [4, 5, 11];
const firGeneratorFields = {
  type: { field: document.querySelector("#fir-generator-type"), label: "compressorType", choice: true },
  window: { field: document.querySelector("#fir-generator-window"), min: 0, max: 10, step: 1, label: "firGeneratorWindow", choice: true },
  highPassHz: { field: document.querySelector("#fir-generator-high-pass"), min: 19.686266, max: 20160, label: "firGeneratorHighPass" },
  lowPassHz: { field: document.querySelector("#fir-generator-low-pass"), min: 19.686266, max: 20160, label: "firGeneratorLowPass" },
  taps: { field: document.querySelector("#fir-generator-taps"), min: 256, max: 1024, step: 32, label: "firGeneratorTaps" },
};

let firGeneratorEpoch = 0;
let selectedFirGeneratorOutput = firGeneratorFirstOutput;
let firGeneratorRows = null;
let firGeneratorReading = false;
let firGeneratorReadError = null;
let firGeneratorDraft = {};
let firGeneratorInvalid = null;
let firGeneratorLanguage;
let firGeneratorFrequencyFormat;
let firGeneratorRangeFormat;

const firGeneratorTableRows = Array.from({ length: firGeneratorOutputCount }, (_, slot) => {
  const row = document.createElement("tr");
  row.dataset.firGeneratorOutput = String(firGeneratorFirstOutput + slot);
  const heading = document.createElement("th");
  heading.scope = "row";
  row.append(heading);
  const cells = Object.keys(firGeneratorFields).map((key) => {
    const cell = document.createElement("td");
    cell.dataset.firGeneratorField = key;
    row.append(cell);
    return { key, cell };
  });
  firGeneratorTable.tBodies[0].append(row);
  return { row, heading, cells };
});

function supportsFirGenerator() {
  return typeof api?.getFirGenerators === "function" && snapshot.phase === "connected" &&
    snapshot.firmware === "FIR408 V0113P" && (snapshot.transport === "tcp" || snapshot.transport === "usb");
}

function firGeneratorChannelName(index) {
  return snapshotChannel(index)?.name ?? channelNames[index];
}

function firGeneratorChannelLabel(index) {
  const name = firGeneratorChannelName(index);
  const label = snapshotChannel(index)?.label;
  return label && label !== name ? `${name} · ${label}` : name;
}

function firGeneratorRow() {
  return firGeneratorRows?.[selectedFirGeneratorOutput - firGeneratorFirstOutput];
}

function resetFirGeneratorDraft() {
  firGeneratorDraft = {};
  firGeneratorInvalid = null;
}

function resetFirGeneratorView() {
  firGeneratorEpoch++;
  firGeneratorRows = null;
  firGeneratorReading = false;
  firGeneratorReadError = null;
  resetFirGeneratorDraft();
}

function firGeneratorViewCurrent(epoch) {
  return firGeneratorDialog.open && supportsFirGenerator() && firGeneratorEpoch === epoch;
}

async function loadFirGenerators() {
  if (!firGeneratorDialog.open || !supportsFirGenerator() || activeCommand || readError || firGeneratorReading) return;
  resetFirGeneratorView();
  if (feedback?.firGenerator) feedback = null;
  const epoch = firGeneratorEpoch;
  firGeneratorReading = true;
  render();

  try {
    const records = await api.getFirGenerators();
    if (!firGeneratorViewCurrent(epoch)) return;
    firGeneratorRows = Array.from({ length: firGeneratorOutputCount }, (_, slot) =>
      records[slot]?.index === firGeneratorFirstOutput + slot ? records[slot] : null);
  } catch (error) {
    if (firGeneratorViewCurrent(epoch)) firGeneratorReadError = errorMessage(error);
  } finally {
    if (firGeneratorViewCurrent(epoch)) {
      firGeneratorReading = false;
      render();
    }
  }
}

function validFirGeneratorValue(key, value, spec) {
  if (key === "type") return firGeneratorTypes.includes(value);
  return Number.isFinite(value) && value >= spec.min && value <= spec.max &&
    (!spec.step || (value - spec.min) % spec.step === 0);
}

function firGeneratorWritable(record) {
  return Boolean(record?.writable && record.revision && firGeneratorWritableOutputs.includes(record.index) &&
    Object.entries(firGeneratorFields).every(([key, spec]) => validFirGeneratorValue(key, record[key], spec)));
}

function canEditFirGenerator() {
  return firGeneratorDialog.open && supportsFirGenerator() && snapshot.transport === "tcp" &&
    canWrite() && typeof api.setFirGenerator === "function" && firGeneratorWritable(firGeneratorRow());
}

function firGeneratorWindowLabel(value) {
  if (value === 0) return translate("firGeneratorRectangular");
  if (value === 5) return translate("firGeneratorSine");
  return firGeneratorWindows[value] ?? String(value);
}

function localizeFirGenerators() {
  const typeOptions = firGeneratorTypes.map(type => new Option(translate(firGeneratorTypeKeys[type]), type));
  firGeneratorFields.type.field.replaceChildren(...typeOptions);
  const windowOptions = firGeneratorWindows.map((_, index) => new Option(firGeneratorWindowLabel(index), String(index)));
  firGeneratorFields.window.field.replaceChildren(...windowOptions);
  firGeneratorFrequencyFormat = new Intl.NumberFormat(language, {
    minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false,
  });
  firGeneratorRangeFormat = new Intl.NumberFormat(language, { maximumFractionDigits: 6, useGrouping: false });
  firGeneratorLanguage = language;
}

function formatFirGeneratorValue(key, value) {
  if (key === "type") {
    return Object.hasOwn(firGeneratorTypeKeys, value) ? translate(firGeneratorTypeKeys[value]) : "—";
  }
  if (!Number.isFinite(value)) return "—";
  if (key === "window") return firGeneratorWindowLabel(value);
  if (key === "highPassHz" || key === "lowPassHz") return firGeneratorFrequencyFormat.format(value);
  return String(value);
}

function renderFirGeneratorTable() {
  const labels = firGeneratorTableRows.map((_, slot) => firGeneratorChannelLabel(firGeneratorFirstOutput + slot));
  if (labels.length !== firGeneratorOutput.options.length ||
      labels.some((label, slot) => label !== firGeneratorOutput.options[slot].text)) {
    firGeneratorOutput.replaceChildren(...labels.map((label, slot) =>
      new Option(label, String(firGeneratorFirstOutput + slot))));
    firGeneratorOutput.value = String(selectedFirGeneratorOutput);
  }
  for (const [slot, { row, heading, cells }] of firGeneratorTableRows.entries()) {
    const record = firGeneratorRows[slot];
    row.dataset.state = !record ? "unavailable" : firGeneratorWritable(record) ? "writable" : "read-only";
    row.dataset.selected = String(firGeneratorFirstOutput + slot === selectedFirGeneratorOutput);
    setText(heading, labels[slot]);
    for (const { key, cell } of cells) setText(cell, formatFirGeneratorValue(key, record?.[key]));
  }
}

function firGeneratorEditorNote(record, writable) {
  if (!firGeneratorRows || readError) return null;
  if (!record) return "firGeneratorNoRecord";
  if (record.type === "external") return "firGeneratorExternalNote";
  if (snapshot.transport === "tcp" && !writable) return "firGeneratorRecordReadOnly";
  return null;
}

function renderFirGeneratorEditor() {
  const record = firGeneratorRow();
  const writable = firGeneratorWritable(record);
  const showEditor = snapshot.transport === "tcp" && writable && !readError &&
    !snapshot.awaitingFreshMeters && typeof api.setFirGenerator === "function";
  const editable = showEditor && canEditFirGenerator();
  firGeneratorForm.hidden = !showEditor;
  firGeneratorApply.disabled = !editable || !Object.keys(firGeneratorDraft).length;
  for (const [key, spec] of Object.entries(firGeneratorFields)) {
    spec.field.disabled = !editable;
    if (!showEditor) continue;
    const current = spec.choice ? String(record[key]) : formatFirGeneratorValue(key, record[key]);
    setSettingsField(spec.field, firGeneratorDraft[key] ?? current, Object.hasOwn(firGeneratorDraft, key), firGeneratorInvalid === key);
  }
  if (showEditor) setText(firGeneratorEditorTitle, translate("firGeneratorEditor", {
    channel: firGeneratorChannelName(selectedFirGeneratorOutput),
  }));

  const note = firGeneratorEditorNote(record, writable);
  firGeneratorNote.hidden = !note;
  if (note) setText(firGeneratorNote, translate(note));
}

function currentFirGeneratorStatus(status) {
  if (readError) return status;
  if (firGeneratorReading) return { tone: "pending", text: translate("firGeneratorLoading") };
  if (activeCommand?.kind === "firGenerator" || feedback?.firGenerator) return status;
  if (firGeneratorReadError) return { tone: "error", text: localizeDiagnostic(firGeneratorReadError, language) };
  if (snapshot.awaitingFreshMeters) return { tone: "pending", text: translate("meterWaiting") };
  return null;
}

function renderFirGenerators(status) {
  const supported = supportsFirGenerator();
  firGeneratorButton.hidden = !supported;
  firGeneratorButton.disabled = Boolean(activeCommand || readError);
  if (!supported && firGeneratorDialog.open) closeFirGenerator();
  if (!firGeneratorDialog.open) return;

  if (firGeneratorLanguage !== language) localizeFirGenerators();
  firGeneratorRefresh.disabled = Boolean(activeCommand || readError || firGeneratorReading);
  firGeneratorReadOnly.hidden = snapshot.transport !== "usb";
  firGeneratorTable.hidden = firGeneratorPicker.hidden = !firGeneratorRows || Boolean(readError);
  firGeneratorOutput.disabled = firGeneratorPicker.hidden || Boolean(activeCommand);
  if (!firGeneratorTable.hidden) renderFirGeneratorTable();
  renderFirGeneratorEditor();

  const message = currentFirGeneratorStatus(status);
  firGeneratorStatus.hidden = !message;
  if (message) {
    firGeneratorStatus.dataset.state = message.tone;
    setText(firGeneratorStatus, message.text);
  } else {
    delete firGeneratorStatus.dataset.state;
    setText(firGeneratorStatus, "");
  }
}

function firGeneratorValues(record) {
  const values = {};
  for (const [key, spec] of Object.entries(firGeneratorFields)) {
    // Keep the exact decoded frequency until the user enters a replacement.
    const draft = firGeneratorDraft[key];
    const parsed = draft === undefined ? record[key] : key === "type" ? draft : decimalValue(draft);
    if (!validFirGeneratorValue(key, parsed, spec)) {
      firGeneratorInvalid = key;
      const message = spec.choice ? "firGeneratorChoice" : spec.step ? "firGeneratorSteps" : "firGeneratorRange";
      feedback = { tone: "error", firGenerator: true, text: () => translate(message, {
        field: translate(spec.label),
        min: spec.min === undefined ? "" : firGeneratorRangeFormat.format(spec.min),
        max: spec.max === undefined ? "" : firGeneratorRangeFormat.format(spec.max),
        step: spec.step,
      }) };
      spec.field.focus();
      render();
      return null;
    }
    values[key] = parsed;
  }
  return values;
}

function updateFirGeneratorReadback(command, record) {
  if (!firGeneratorViewCurrent(command.epoch) || !firGeneratorRows || command.index !== selectedFirGeneratorOutput) return;
  firGeneratorRows[command.index - firGeneratorFirstOutput] = record?.index === command.index ? record : null;
  resetFirGeneratorDraft();
}

function applyFirGenerator(event) {
  event.preventDefault();
  if (firGeneratorApply.disabled || firGeneratorForm.hidden || !canEditFirGenerator() ||
      firGeneratorOutput.value !== String(selectedFirGeneratorOutput) ||
      Object.entries(firGeneratorDraft).some(([key, value]) => firGeneratorFields[key].field.value !== value)) return;

  const record = firGeneratorRow();
  const values = firGeneratorValues(record);
  if (!values) return;
  const { index, revision } = record;
  const variables = { channel: firGeneratorChannelName(index) };
  const command = { kind: "firGenerator", index, epoch: firGeneratorEpoch, label: "firGeneratorPending",
    failure: "firGeneratorFailed", variables };
  void runCommand(command, () => api.setFirGenerator(index, values, revision), (result) => {
    if (result.status === "verified" && result.generator?.index !== index) {
      throw new Error("No verified FIR generator record is available.");
    }
    updateFirGeneratorReadback(command, result.generator);
    const key = { verified: "firGeneratorVerified", stale: "firGeneratorStale", mismatch: "firGeneratorMismatch" }[result.status];
    return () => translate(key, variables);
  });
}

function closeFirGenerator() {
  resetFirGeneratorView();
  firGeneratorDialog.close();
}

firGeneratorButton.addEventListener("click", () => {
  if (!supportsFirGenerator() || firGeneratorButton.disabled) return;
  firGeneratorDialog.showModal();
  void loadFirGenerators();
});
firGeneratorClose.addEventListener("click", closeFirGenerator);
firGeneratorRefresh.addEventListener("click", () => void loadFirGenerators());
firGeneratorDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeFirGenerator();
});
firGeneratorDialog.addEventListener("close", () => {
  if (!firGeneratorDialog.open) resetFirGeneratorView();
});
firGeneratorOutput.addEventListener("change", () => {
  const index = Number(firGeneratorOutput.value);
  if (!supportsFirGenerator() || firGeneratorOutput.disabled || !firGeneratorRows || !firGeneratorOutput.value ||
      !Number.isInteger(index) || index < firGeneratorFirstOutput || index >= firGeneratorFirstOutput + firGeneratorOutputCount) {
    firGeneratorOutput.value = String(selectedFirGeneratorOutput);
    return;
  }
  if (index === selectedFirGeneratorOutput) return;
  selectedFirGeneratorOutput = index;
  resetFirGeneratorDraft();
  if (feedback?.firGenerator) feedback = null;
  render();
});
firGeneratorForm.addEventListener("submit", applyFirGenerator);
for (const [key, spec] of Object.entries(firGeneratorFields)) {
  spec.field.addEventListener(spec.choice ? "change" : "input", () => {
    if (spec.field.disabled || !canEditFirGenerator() || firGeneratorOutput.value !== String(selectedFirGeneratorOutput)) return;
    firGeneratorDraft[key] = spec.field.value;
    if (firGeneratorInvalid === key) firGeneratorInvalid = null;
    if (feedback?.firGenerator) feedback = null;
    render();
  });
}
