"use strict";

const matrixButton = document.querySelector("#open-matrix");
const matrixDialog = document.querySelector("#matrix-dialog");
const matrixClose = document.querySelector("#close-matrix");
const matrixRefresh = document.querySelector("#matrix-refresh");
const matrixStatus = document.querySelector("#matrix-status");
const matrixReadOnly = document.querySelector("#matrix-read-only");
const matrixInvalidRows = document.querySelector("#matrix-invalid-rows");
const matrixTable = document.querySelector("#matrix-table");
const matrixInputHeaders = [...matrixTable.querySelectorAll("[data-matrix-input]")];
const matrixRouteEditor = document.querySelector("#matrix-route-editor");
const matrixRouteTitle = document.querySelector("#matrix-route-title");
const matrixRouteOptions = document.querySelector("#matrix-route-options");
const matrixRouteApply = document.querySelector("#matrix-route-apply");
const matrixGainEditor = document.querySelector("#matrix-gain-editor");
const matrixGainTitle = document.querySelector("#matrix-gain-title");
const matrixGainCurrent = document.querySelector("#matrix-gain-current");
const matrixGainInput = document.querySelector("#matrix-gain-input");
const matrixGainField = document.querySelector("#matrix-gain-value");
const matrixGainApply = document.querySelector("#matrix-gain-apply");
const matrixFirstOutput = 4;
const matrixInputCount = 4;
const matrixOutputCount = 8;

let matrixEpoch = 0;
let matrixRows = null;
let matrixReading = false;
let matrixReadError = null;
let matrixOutputIndex = matrixFirstOutput;
let matrixInputIndex = 0;
let matrixRouteDraft = null;
let matrixGainDraft = null;
let matrixGainInvalid = false;

function makeMatrixRow(index) {
  const row = document.createElement("tr");
  const heading = document.createElement("th");
  heading.scope = "row";
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.matrixOutput = String(index);
  button.addEventListener("click", () => selectMatrixOutput(index));
  heading.append(button);
  row.append(heading);

  const cells = Array.from({ length: matrixInputCount }, (_, input) => {
    const cell = document.createElement("td");
    cell.dataset.matrixCell = String(input);
    const state = document.createElement("span");
    state.className = "matrix-crosspoint-state";
    const gain = document.createElement("span");
    gain.className = "matrix-crosspoint-gain";
    cell.append(state, gain);
    row.append(cell);
    return { cell, state, gain };
  });
  matrixTable.tBodies[0].append(row);
  return { row, button, cells };
}

function makeMatrixCheckbox(index) {
  const label = document.createElement("label");
  const checkbox = document.createElement("input");
  const name = document.createElement("span");
  checkbox.type = "checkbox";
  checkbox.dataset.matrixRoute = String(index);
  checkbox.disabled = true;
  checkbox.addEventListener("change", editMatrixRoute);
  label.append(checkbox, name);
  matrixRouteOptions.append(label);
  return { checkbox, name };
}

const matrixTableRows = Array.from({ length: matrixOutputCount }, (_, slot) => makeMatrixRow(matrixFirstOutput + slot));
const matrixRouteFields = Array.from({ length: matrixInputCount }, (_, index) => makeMatrixCheckbox(index));

function compactMatrix() {
  return compactClassicFirmwares.has(snapshot.firmware);
}

function activeMatrixInputCount() {
  return compactMatrix() ? 2 : matrixInputCount;
}

function supportsMatrix() {
  const compactLan = snapshot.phase === "connected" && snapshot.transport === "tcp" && compactMatrix();
  return typeof api?.getMatrix === "function" && (settingsAvailable() || compactLan)
    && (snapshot.transport === "tcp" || snapshot.transport === "usb");
}

function matrixRow(index = matrixOutputIndex) {
  return matrixRows?.[index - matrixFirstOutput];
}

function matrixChannelName(index) {
  return snapshotChannel(index)?.name ?? channelNames[index];
}

function matrixChannelLabel(index) {
  const { label } = snapshotChannel(index) ?? {};
  const name = matrixChannelName(index);
  return label && label !== name ? `${name} · ${label}` : name;
}

function resetMatrixDrafts() {
  matrixRouteDraft = null;
  matrixGainDraft = null;
  matrixGainInvalid = false;
}

function resetMatrixView() {
  matrixEpoch++;
  matrixRows = null;
  matrixReading = false;
  matrixReadError = null;
  resetMatrixDrafts();
}

function matrixViewCurrent(epoch) {
  return matrixDialog.open && supportsMatrix() && epoch === matrixEpoch;
}

async function loadMatrix() {
  if (!matrixDialog.open || !supportsMatrix() || activeCommand || readError || matrixReading) return;
  resetMatrixView();
  if (feedback?.matrix) feedback = null;
  const epoch = matrixEpoch;
  matrixReading = true;
  render();

  try {
    const readback = await api.getMatrix();
    if (!matrixViewCurrent(epoch)) return;
    const outputCount = snapshot.channels.filter(channel => channel.index >= matrixFirstOutput).length;
    matrixRows = Array.from({ length: outputCount }, (_, slot) =>
      readback[slot]?.index === matrixFirstOutput + slot ? readback[slot] : null);
    if (!matrixRow()) matrixOutputIndex = matrixRows.find(Boolean)?.index ?? matrixFirstOutput;
  } catch (error) {
    if (matrixViewCurrent(epoch)) matrixReadError = errorMessage(error);
  } finally {
    if (matrixViewCurrent(epoch)) {
      matrixReading = false;
      render();
    }
  }
}

function selectMatrixOutput(index) {
  if (activeCommand || readError || !matrixRow(index) || matrixOutputIndex === index) return;
  matrixOutputIndex = index;
  resetMatrixDrafts();
  if (feedback?.matrix) feedback = null;
  render();
}

function routeEnabled(mask, input) {
  return Boolean(mask & (1 << input));
}

function renderMatrixTable() {
  const inputCount = activeMatrixInputCount();
  for (const [input, heading] of matrixInputHeaders.entries()) {
    heading.hidden = input >= inputCount;
    setText(heading, matrixChannelLabel(input));
  }

  for (const [slot, { row, button, cells }] of matrixTableRows.entries()) {
    row.hidden = slot >= matrixRows.length;
    if (row.hidden) continue;
    const index = slot + matrixFirstOutput;
    const data = matrixRows[slot];
    const selected = Boolean(data && index === matrixOutputIndex);
    setText(button, matrixChannelLabel(index));
    row.dataset.selected = String(selected);
    button.disabled = !data || Boolean(activeCommand);
    button.setAttribute("aria-pressed", String(selected));
    for (const [input, { cell, state, gain }] of cells.entries()) {
      cell.hidden = input >= inputCount;
      if (cell.hidden) continue;
      const enabled = Boolean(data && routeEnabled(data.mask, input));
      cell.dataset.state = !data ? "unavailable" : enabled ? "enabled" : "disabled";
      setText(state, !data ? "—" : translate(enabled ? "matrixEnabled" : "matrixDisabled"));
      setText(gain, data ? formatDb(data.gainsDb[input]) : "");
    }
  }
}

function renderMatrixInputs() {
  const labels = matrixRouteFields.slice(0, activeMatrixInputCount()).map((_, index) => matrixChannelLabel(index));
  if (matrixInputIndex >= labels.length) matrixInputIndex = 0;
  if (labels.length === matrixGainInput.options.length &&
      labels.every((label, index) => matrixGainInput.options[index].text === label)) return;
  matrixGainInput.replaceChildren(...labels.map((label, index) => new Option(label, String(index))));
  matrixGainInput.value = String(matrixInputIndex);
}

function canEditMatrix() {
  return matrixDialog.open && snapshot.transport === "tcp" && supportsMatrix() && !activeCommand
    && !readError && !snapshot.awaitingFreshMeters && Boolean(matrixRow());
}

function renderMatrixEditors(row) {
  const canShow = Boolean(row && snapshot.transport === "tcp" && !readError && !snapshot.awaitingFreshMeters);
  matrixRouteEditor.hidden = matrixGainEditor.hidden = !canShow;
  const editable = canEditMatrix();
  const canRoute = editable && typeof api.setRoute === "function";
  const canGain = editable && typeof api.setMatrixGain === "function";
  matrixRouteApply.disabled = !canRoute || matrixRouteDraft === null;
  matrixGainApply.disabled = !canGain || matrixGainDraft === null;
  matrixGainInput.disabled = matrixGainField.disabled = !canGain;
  const inputCount = activeMatrixInputCount();
  for (const [index, { checkbox }] of matrixRouteFields.entries()) {
    checkbox.parentElement.hidden = index >= inputCount;
    checkbox.disabled = !canRoute || index >= inputCount;
  }
  if (!canShow) return;

  renderMatrixInputs();
  const output = matrixChannelName(matrixOutputIndex);
  const input = matrixChannelName(matrixInputIndex);
  setText(matrixRouteTitle, translate("matrixRouteLegend", { output }));
  setText(matrixGainTitle, translate("matrixGainLegend", { output }));
  matrixRouteApply.setAttribute("aria-label", translate("matrixApplyRoute", { output }));
  matrixGainApply.setAttribute("aria-label", translate("matrixApplyGain", { input, output }));
  const mask = matrixRouteDraft ?? row.mask;
  for (const [index, { checkbox, name }] of matrixRouteFields.entries()) {
    checkbox.checked = routeEnabled(mask, index);
    checkbox.parentElement.dataset.draft = String(checkbox.checked !== routeEnabled(row.mask, index));
    setText(name, matrixChannelName(index));
  }
  const gain = row.gainsDb[matrixInputIndex];
  setText(matrixGainCurrent, formatDb(gain));
  setSettingsField(matrixGainField, matrixGainDraft ?? editableGain(gain), matrixGainDraft !== null, matrixGainInvalid);
}

function currentMatrixStatus(status) {
  if (readError) return status;
  if (matrixReading) return { tone: "pending", text: translate("matrixLoading") };
  if (activeCommand?.kind === "matrix") return status;
  if (matrixReadError) return { tone: "error", text: localizeDiagnostic(matrixReadError, language) };
  if (feedback?.matrix) return status;
  if (snapshot.awaitingFreshMeters) return { tone: "pending", text: translate("meterWaiting") };
  if (matrixRows && !matrixRows.some(Boolean)) return { tone: "neutral", text: translate("matrixUnavailable") };
  return null;
}

function renderMatrix(status) {
  const supported = supportsMatrix();
  matrixButton.hidden = !supported;
  matrixButton.disabled = Boolean(activeCommand || readError);
  if (!supported && matrixDialog.open) closeMatrix();
  if (!matrixDialog.open) return;

  matrixRefresh.disabled = Boolean(activeCommand || readError || matrixReading);
  matrixReadOnly.hidden = snapshot.transport !== "usb";
  matrixTable.hidden = !matrixRows || Boolean(readError);
  matrixInvalidRows.hidden = matrixTable.hidden || !compactMatrix() || !matrixRows.some(row => row === null);
  if (!matrixTable.hidden) renderMatrixTable();
  renderMatrixEditors(matrixRow());

  const message = currentMatrixStatus(status);
  matrixStatus.hidden = !message;
  if (message) {
    matrixStatus.dataset.state = message.tone;
    setText(matrixStatus, message.text);
  } else {
    delete matrixStatus.dataset.state;
    setText(matrixStatus, "");
  }
}

function matrixCheckboxMask() {
  return matrixRouteFields.slice(0, activeMatrixInputCount())
    .reduce((mask, { checkbox }, index) => checkbox.checked ? mask | (1 << index) : mask, 0);
}

function editMatrixRoute() {
  if (!canEditMatrix() || matrixRouteEditor.hidden) return;
  const mask = matrixCheckboxMask();
  matrixRouteDraft = mask !== matrixRow().mask ? mask : null;
  if (feedback?.matrix) feedback = null;
  render();
}

function updateMatrixReadback(command, row, status) {
  if (!matrixViewCurrent(command.epoch) || !matrixRows || command.index !== matrixOutputIndex) return;
  if (command.action === "gain" && command.input !== matrixInputIndex) return;

  const previous = matrixRow();
  const confirmed = row?.index === command.index ? row : null;
  matrixRows[command.index - matrixFirstOutput] = confirmed;
  if (status !== "verified" || !confirmed) {
    resetMatrixDrafts();
  } else if (command.action === "route") {
    matrixRouteDraft = null;
    if (confirmed.gainsDb[matrixInputIndex] !== previous.gainsDb[matrixInputIndex]) {
      matrixGainDraft = null;
      matrixGainInvalid = false;
    }
  } else {
    matrixGainDraft = null;
    matrixGainInvalid = false;
    if (confirmed.mask !== previous.mask) matrixRouteDraft = null;
  }
}

function writeMatrix(action, value) {
  const index = matrixOutputIndex;
  const input = matrixInputIndex;
  const { revision } = matrixRow();
  const variables = { channel: matrixChannelName(index), input: matrixChannelName(input) };
  const routing = action === "route";
  const command = {
    kind: "matrix", action, index, input, epoch: matrixEpoch, variables,
    label: routing ? "matrixRoutePending" : "matrixGainPending",
    failure: routing ? "matrixRouteFailed" : "matrixGainFailed",
  };
  const request = () => routing ? api.setRoute(index, value, revision) : api.setMatrixGain(index, input, value, revision);
  void runCommand(command, request, (result) => {
    if (result.status === "verified" && result.row?.index !== index) throw new Error("No verified matrix row is available.");
    updateMatrixReadback(command, result.row, result.status);
    const key = {
      verified: routing ? "matrixRouteVerified" : "matrixGainVerified",
      stale: "matrixStale",
      mismatch: "matrixMismatch",
    }[result.status];
    return () => translate(key, variables);
  });
}

function closeMatrix() {
  resetMatrixView();
  matrixDialog.close();
}

matrixButton.addEventListener("click", () => {
  if (!supportsMatrix() || matrixButton.disabled) return;
  matrixDialog.showModal();
  void loadMatrix();
});
matrixClose.addEventListener("click", closeMatrix);
matrixDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeMatrix();
});
matrixDialog.addEventListener("close", () => {
  if (!matrixDialog.open) resetMatrixView();
});
matrixRefresh.addEventListener("click", () => void loadMatrix());
matrixRouteEditor.addEventListener("submit", (event) => {
  event.preventDefault();
  if (matrixRouteApply.disabled || matrixRouteEditor.hidden || !canEditMatrix() || matrixCheckboxMask() !== matrixRouteDraft) return;
  writeMatrix("route", matrixRouteDraft);
});
matrixGainInput.addEventListener("change", () => {
  const index = Number(matrixGainInput.value);
  if (!canEditMatrix() || matrixGainEditor.hidden || matrixGainInput.value === "" || !Number.isInteger(index)
      || index < 0 || index >= activeMatrixInputCount()) {
    matrixGainInput.value = String(matrixInputIndex);
    return;
  }
  if (index === matrixInputIndex) return;
  matrixInputIndex = index;
  matrixGainDraft = null;
  matrixGainInvalid = false;
  if (feedback?.matrix) feedback = null;
  render();
});
matrixGainField.addEventListener("input", () => {
  if (!canEditMatrix() || matrixGainEditor.hidden || matrixGainInput.value !== String(matrixInputIndex)) return;
  matrixGainDraft = matrixGainField.value;
  matrixGainInvalid = false;
  if (feedback?.matrix) feedback = null;
  render();
});
matrixGainEditor.addEventListener("submit", (event) => {
  event.preventDefault();
  if (matrixGainApply.disabled || matrixGainEditor.hidden || !canEditMatrix() ||
      matrixGainInput.value !== String(matrixInputIndex) || matrixGainField.value !== matrixGainDraft) return;
  const gain = decimalValue(matrixGainDraft);
  if (gain === null || gain < -60 || gain > 0) {
    matrixGainInvalid = true;
    feedback = { tone: "error", matrix: true, text: () => translate("matrixGainInvalid") };
    matrixGainField.focus();
    render();
    return;
  }
  writeMatrix("gain", gain);
});
