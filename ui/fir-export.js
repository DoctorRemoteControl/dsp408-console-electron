"use strict";

const firExportButton = document.querySelector("#open-fir-export");
const firExportDialog = document.querySelector("#fir-export-dialog");
const firExportClose = document.querySelector("#close-fir-export");
const firExportForm = document.querySelector("#fir-export-form");
const firExportChannel = document.querySelector("#fir-export-channel");
const firExportApply = document.querySelector("#fir-export-apply");
const firExportStatus = document.querySelector("#fir-export-status");
const firExportChannels = [0, 1, 11];

let selectedFirExportChannel = firExportChannels[0];

function supportsFirExport() {
  return typeof api?.exportFirCoefficients === "function" && settingsAvailable() &&
    snapshot.firmware === "FIR408 V0113P" && snapshot.transport === "tcp";
}

function resetFirExportSelection() {
  selectedFirExportChannel = firExportChannels[0];
  firExportChannel.value = String(selectedFirExportChannel);
}

function renderFirExportChannels() {
  const labels = firExportChannels.map(index => {
    const name = channelNames[index];
    const label = snapshotChannel(index)?.label;
    return label && label !== name ? `${name} · ${label}` : name;
  });
  if (firExportChannel.options.length === labels.length) {
    for (const [slot, label] of labels.entries()) setText(firExportChannel.options[slot], label);
    return;
  }
  firExportChannel.replaceChildren(...labels.map((label, slot) => new Option(label, String(firExportChannels[slot]))));
  firExportChannel.value = String(selectedFirExportChannel);
}

function renderFirExport(status) {
  const supported = supportsFirExport();
  firExportButton.hidden = !supported;
  firExportButton.disabled = Boolean(activeCommand || readError);
  if (!supported) {
    if (firExportDialog.open) firExportDialog.close();
    resetFirExportSelection();
  }
  if (!firExportDialog.open) return;

  renderFirExportChannels();
  const pending = activeCommand?.kind === "firExport";
  firExportApply.disabled = firExportChannel.disabled = !canWrite();
  firExportClose.disabled = pending;
  const showStatus = pending || feedback?.firExport || readError || snapshot.awaitingFreshMeters;
  firExportStatus.hidden = !showStatus;
  if (showStatus) {
    const waiting = snapshot.awaitingFreshMeters && !activeCommand && !feedback?.firExport && !readError;
    firExportStatus.dataset.state = waiting ? "pending" : status.tone;
    setText(firExportStatus, waiting ? translate("meterWaiting") : status.text);
  } else {
    delete firExportStatus.dataset.state;
    setText(firExportStatus, "");
  }
}

function firExportFeedback(result) {
  if (result?.status === "cancelled") {
    return { tone: "neutral", firExport: true, text: () => translate("firExportCancelled") };
  }
  if (result?.status !== "saved" || typeof result.fileName !== "string" || !result.fileName) {
    throw new Error("No saved FIR coefficient filename is available.");
  }
  // The native save flow returns a basename. The status renderer displays it as text.
  const { fileName } = result;
  return { tone: "success", firExport: true, text: () => translate("firExportSaved", { fileName }) };
}

function applyFirExport(event) {
  event.preventDefault();
  if (!firExportDialog.open || firExportApply.disabled || !supportsFirExport() || !canWrite() ||
      firExportChannel.value !== String(selectedFirExportChannel)) return;

  const index = selectedFirExportChannel;
  const exportLanguage = language;
  const command = { kind: "firExport", index, label: "firExportPending", failure: "firExportFailed" };
  void runCommand(command, () => api.exportFirCoefficients(index, exportLanguage), firExportFeedback);
}

firExportButton.addEventListener("click", () => {
  if (!supportsFirExport() || firExportButton.disabled) return;
  if (feedback?.firExport) feedback = null;
  renderFirExportChannels();
  firExportChannel.disabled = !canWrite();
  firExportDialog.showModal();
  render();
});
firExportClose.addEventListener("click", () => firExportDialog.close());
firExportDialog.addEventListener("cancel", event => {
  if (activeCommand?.kind === "firExport") event.preventDefault();
});
firExportChannel.addEventListener("change", () => {
  const index = Number(firExportChannel.value);
  if (!firExportDialog.open || !supportsFirExport() || !canWrite() || firExportChannel.disabled ||
      !firExportChannel.value || !firExportChannels.includes(index)) {
    firExportChannel.value = String(selectedFirExportChannel);
    return;
  }
  selectedFirExportChannel = index;
  if (feedback?.firExport) feedback = null;
  render();
});
firExportForm.addEventListener("submit", applyFirExport);
