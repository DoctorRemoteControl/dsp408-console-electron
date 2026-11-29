"use strict";

const limiterButton = document.querySelector("#open-limiters");
const limiterDialog = document.querySelector("#limiter-dialog");
const limiterClose = document.querySelector("#close-limiters");
const limiterRefresh = document.querySelector("#limiter-refresh");
const limiterStatus = document.querySelector("#limiter-status");
const limiterReadOnly = document.querySelector("#limiter-read-only");
const limiterTable = document.querySelector("#limiter-table");
const limiterRatioHeading = document.querySelector("[data-limiter-ratio-column]");
const limiterPicker = document.querySelector("#limiter-picker");
const limiterOutput = document.querySelector("#limiter-output");
const limiterNote = document.querySelector("#limiter-editor-note");
const limiterForm = document.querySelector("#limiter-form");
const limiterEditorTitle = document.querySelector("#limiter-editor-title");
const limiterRatioField = document.querySelector("#limiter-ratio-field");
const limiterApply = document.querySelector("#limiter-apply");
const limiterFirstOutput = 4;
const limiterOutputCount = 8;
const limiterFields = {
  thresholdDb: { field: document.querySelector("#limiter-threshold"), min: -90, max: 20, label: "limiterThreshold" },
  ratio: { field: document.querySelector("#limiter-ratio"), min: 0, max: 15, label: "limiterRatio", integer: true },
  attackMs: { field: document.querySelector("#limiter-attack"), min: 1, max: 999, label: "limiterAttack", integer: true },
  releaseMs: { field: document.querySelector("#limiter-release"), min: 10, max: 3000, label: "limiterRelease", integer: true },
  kneeDb: { field: document.querySelector("#limiter-knee"), min: 0, max: 12, label: "limiterKnee" },
};

let limiterEpoch = 0;
let limiterSelectedOutput = limiterFirstOutput;
let limiterRows = null;
let limiterReading = false;
let limiterReadError = null;
let limiterDraft = {};
let limiterInvalid = null;
let limiterLanguage;

const limiterTableRows = Array.from({ length: limiterOutputCount }, (_, slot) => {
  const row = document.createElement("tr");
  row.dataset.limiterOutput = String(limiterFirstOutput + slot);
  const heading = document.createElement("th");
  heading.scope = "row";
  row.append(heading);
  const cells = Object.keys(limiterFields).map((key) => {
    const cell = document.createElement("td");
    cell.dataset.limiterField = key;
    row.append(cell);
    return { key, cell };
  });
  limiterTable.tBodies[0].append(row);
  return { row, heading, cells };
});

function supportsLimiters() {
  return typeof api?.getLimiters === "function" && dynamicsControls()
    && (snapshot.transport === "tcp" || snapshot.transport === "usb");
}

function limiterHasRatio() {
  return snapshot.firmware === "FIR408 V0113P";
}

function limiterChannelName(index) {
  return snapshotChannel(index)?.name ?? channelNames[index];
}

function limiterChannelLabel(index) {
  const name = limiterChannelName(index);
  const label = snapshotChannel(index)?.label;
  return label && label !== name ? `${name} · ${label}` : name;
}

function limiterRow(index = limiterSelectedOutput) {
  return limiterRows?.[index - limiterFirstOutput];
}

function resetLimiterDraft() {
  limiterDraft = {};
  limiterInvalid = null;
}

function resetLimiterView() {
  limiterEpoch++;
  limiterRows = null;
  limiterReading = false;
  limiterReadError = null;
  resetLimiterDraft();
}

function limiterViewCurrent(epoch) {
  return limiterDialog.open && supportsLimiters() && limiterEpoch === epoch;
}

async function loadLimiters() {
  if (!limiterDialog.open || !supportsLimiters() || activeCommand || readError || limiterReading) return;
  resetLimiterView();
  if (feedback?.limiter) feedback = null;
  const epoch = limiterEpoch;
  limiterReading = true;
  render();

  try {
    const records = await api.getLimiters();
    if (!limiterViewCurrent(epoch)) return;
    const count = compactDynamicsControls()
      ? snapshot.channels.filter(channel => channel.index >= limiterFirstOutput).length : limiterOutputCount;
    limiterRows = Array.from({ length: count }, (_, slot) =>
      records[slot]?.index === limiterFirstOutput + slot ? records[slot] : null);
    if (limiterSelectedOutput >= limiterFirstOutput + count) limiterSelectedOutput = limiterFirstOutput;
  } catch (error) {
    if (limiterViewCurrent(epoch)) limiterReadError = errorMessage(error);
  } finally {
    if (limiterViewCurrent(epoch)) {
      limiterReading = false;
      render();
    }
  }
}

function isLimiterInteger(key, spec) {
  return spec.integer || (key === "kneeDb" && limiterHasRatio());
}

function validLimiterValue(value, key, spec) {
  return Number.isFinite(value) && value >= spec.min && value <= spec.max &&
    (!isLimiterInteger(key, spec) || Number.isInteger(value));
}

function limiterWritable(record) {
  return Boolean(record?.writable && record.revision && Object.entries(limiterFields).every(([key, spec]) =>
    key === "ratio" && !limiterHasRatio() ? record.ratio === null : validLimiterValue(record[key], key, spec)));
}

function canEditLimiter() {
  return limiterDialog.open && snapshot.transport === "tcp" && canWriteDynamics() &&
    typeof api.setLimiter === "function" && limiterWritable(limiterRow());
}

function localizeLimiterNumbers() {
  for (const [key, spec] of Object.entries(limiterFields)) {
    spec.format = new Intl.NumberFormat(language, {
      minimumFractionDigits: key === "thresholdDb" ? 1 : 0,
      maximumFractionDigits: 3,
      useGrouping: false,
    });
  }
  limiterLanguage = language;
}

function formatLimiterValue(value, key) {
  return Number.isFinite(value) ? limiterFields[key].format.format(value) : "—";
}

function renderLimiterTable() {
  const showRatio = limiterHasRatio();
  limiterRatioHeading.hidden = !showRatio;
  for (const [slot, { row, heading, cells }] of limiterTableRows.entries()) {
    row.hidden = slot >= limiterRows.length;
    if (row.hidden) continue;
    const index = slot + limiterFirstOutput;
    const record = limiterRows[slot];
    row.dataset.state = !record ? "unavailable" : limiterWritable(record) ? "writable" : "read-only";
    row.dataset.selected = String(index === limiterSelectedOutput);
    setText(heading, limiterChannelLabel(index));
    for (const { key, cell } of cells) {
      cell.hidden = key === "ratio" && !showRatio;
      setText(cell, formatLimiterValue(record?.[key], key));
    }
  }
}

function renderLimiterOptions() {
  const labels = limiterRows.map((_, slot) => limiterChannelLabel(slot + limiterFirstOutput));
  if (labels.length === limiterOutput.options.length &&
      labels.every((label, slot) => label === limiterOutput.options[slot].text)) return;
  limiterOutput.replaceChildren(...labels.map((label, slot) => new Option(label, String(slot + limiterFirstOutput))));
  limiterOutput.value = String(limiterSelectedOutput);
}

function renderLimiterEditor() {
  const record = limiterRow();
  const showRatio = limiterHasRatio();
  const showEditor = snapshot.transport === "tcp" && limiterWritable(record) && !readError &&
    !snapshot.awaitingFreshMeters && typeof api.setLimiter === "function";
  const editable = showEditor && canEditLimiter();
  limiterForm.hidden = !showEditor;
  limiterRatioField.hidden = !showRatio;
  limiterApply.disabled = !editable || !Object.keys(limiterDraft).length;
  for (const [key, { field }] of Object.entries(limiterFields)) {
    field.disabled = !editable || (key === "ratio" && !showRatio);
    if (showEditor) setSettingsField(field, limiterDraft[key] ?? formatLimiterValue(record[key], key),
      Object.hasOwn(limiterDraft, key), limiterInvalid === key);
  }
  if (showEditor) {
    setText(limiterEditorTitle, translate("limiterEditor", { channel: limiterChannelName(limiterSelectedOutput) }));
  }

  const note = !limiterRows || readError ? null : !record ? "limiterNoRecord"
    : !dynamicsReadOnly() && !limiterWritable(record) ? "limiterOutsideRange" : null;
  limiterNote.hidden = !note;
  if (note) setText(limiterNote, translate(note));
}

function currentLimiterStatus(status) {
  if (readError) return status;
  if (limiterReading) return { tone: "pending", text: translate("limiterLoading") };
  if (activeCommand?.kind === "limiter" || feedback?.limiter) return status;
  if (limiterReadError) return { tone: "error", text: localizeDiagnostic(limiterReadError, language) };
  if (snapshot.awaitingFreshMeters) return { tone: "pending", text: translate("meterWaiting") };
  return null;
}

function renderLimiters(status) {
  const supported = supportsLimiters();
  limiterButton.hidden = !supported;
  limiterButton.disabled = Boolean(activeCommand || readError);
  if (!supported && limiterDialog.open) closeLimiters();
  if (!limiterDialog.open) return;

  if (limiterLanguage !== language) localizeLimiterNumbers();
  limiterRefresh.disabled = Boolean(activeCommand || readError || limiterReading);
  limiterReadOnly.hidden = !dynamicsReadOnly();
  setText(limiterReadOnly, translate(classicSettingsReadOnly() ? "dspSettingsReadOnly" : "limiterReadOnly"));
  limiterTable.hidden = limiterPicker.hidden = !limiterRows || Boolean(readError);
  limiterOutput.disabled = limiterPicker.hidden || Boolean(activeCommand);
  if (!limiterTable.hidden) {
    renderLimiterTable();
    renderLimiterOptions();
  }
  renderLimiterEditor();

  const message = currentLimiterStatus(status);
  limiterStatus.hidden = !message;
  if (message) {
    limiterStatus.dataset.state = message.tone;
    setText(limiterStatus, message.text);
  } else {
    delete limiterStatus.dataset.state;
    setText(limiterStatus, "");
  }
}

function limiterValues(record) {
  const values = { ratio: null };
  for (const [key, spec] of Object.entries(limiterFields)) {
    if (key === "ratio" && !limiterHasRatio()) continue;
    const parsed = Object.hasOwn(limiterDraft, key) ? decimalValue(limiterDraft[key]) : record[key];
    if (!validLimiterValue(parsed, key, spec)) {
      limiterInvalid = key;
      const range = isLimiterInteger(key, spec) ? "limiterIntegerRange" : "limiterRange";
      feedback = { tone: "error", limiter: true, text: () => translate(range, {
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

function updateLimiterReadback(command, record) {
  if (!limiterViewCurrent(command.epoch) || !limiterRows || command.index !== limiterSelectedOutput) return;
  limiterRows[command.index - limiterFirstOutput] = record?.index === command.index ? record : null;
  resetLimiterDraft();
}

function applyLimiter(event) {
  event.preventDefault();
  if (limiterApply.disabled || limiterForm.hidden || !canEditLimiter() ||
      limiterOutput.value !== String(limiterSelectedOutput) ||
      Object.entries(limiterDraft).some(([key, value]) => limiterFields[key].field.value !== value)) return;

  const record = limiterRow();
  const values = limiterValues(record);
  if (!values) return;
  const { index, revision } = record;
  const variables = { channel: limiterChannelName(index) };
  const command = { kind: "limiter", index, epoch: limiterEpoch, label: "limiterPending", failure: "limiterFailed", variables };
  void runCommand(command, () => api.setLimiter(index, values, revision), (result) => {
    if (result.status === "verified" && result.limiter?.index !== index) throw new Error("No verified limiter record is available.");
    updateLimiterReadback(command, result.limiter);
    const key = { verified: "limiterVerified", stale: "limiterStale", mismatch: "limiterMismatch" }[result.status];
    return () => translate(key, variables);
  });
}

function closeLimiters() {
  resetLimiterView();
  limiterDialog.close();
}

limiterButton.addEventListener("click", () => {
  if (!supportsLimiters() || limiterButton.disabled) return;
  limiterDialog.showModal();
  void loadLimiters();
});
limiterClose.addEventListener("click", closeLimiters);
limiterRefresh.addEventListener("click", () => void loadLimiters());
limiterDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeLimiters();
});
limiterDialog.addEventListener("close", () => {
  if (!limiterDialog.open) resetLimiterView();
});
limiterOutput.addEventListener("change", () => {
  const index = Number(limiterOutput.value);
  if (!supportsLimiters() || limiterOutput.disabled || !limiterRows ||
      !Number.isInteger(index) || index < limiterFirstOutput || index >= limiterFirstOutput + limiterRows.length) {
    limiterOutput.value = String(limiterSelectedOutput);
    return;
  }
  if (index === limiterSelectedOutput) return;
  limiterSelectedOutput = index;
  resetLimiterDraft();
  if (feedback?.limiter) feedback = null;
  render();
});
limiterForm.addEventListener("submit", applyLimiter);
for (const [key, { field }] of Object.entries(limiterFields)) {
  field.addEventListener("input", () => {
    if (field.disabled || !canEditLimiter() || limiterOutput.value !== String(limiterSelectedOutput)) return;
    limiterDraft[key] = field.value;
    if (limiterInvalid === key) limiterInvalid = null;
    if (feedback?.limiter) feedback = null;
    render();
  });
}
