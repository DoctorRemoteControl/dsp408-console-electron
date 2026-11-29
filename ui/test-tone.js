"use strict";

const testToneButton = document.querySelector("#open-test-tone");
const testToneDialog = document.querySelector("#test-tone-dialog");
const testToneClose = document.querySelector("#close-test-tone");
const testToneRefresh = document.querySelector("#test-tone-refresh");
const testToneStatus = document.querySelector("#test-tone-status");
const testToneCurrent = document.querySelector("#test-tone-current");
const testToneForm = document.querySelector("#test-tone-form");
const testToneSource = document.querySelector("#test-tone-source");
const testToneSelector = document.querySelector("#test-tone-sine");
const testToneApply = document.querySelector("#test-tone-apply");
const testToneSourceKeys = ["testToneAnalog", "testTonePink", "testToneWhite", "testToneSine"];
let testToneDraftSource = null;
let testToneDraftSelector = null;
let testToneOptionLanguage;

function supportsTestTone() {
  return snapshot.phase === "connected" && snapshot.transport === "tcp" &&
    compactClassicFirmwares.has(snapshot.firmware) && typeof api?.getTestTone === "function" &&
    typeof api?.setTestToneSource === "function" && typeof api?.setTestToneSine === "function";
}

function testToneReady() {
  return supportsTestTone() && !activeCommand && !readError && !snapshot.awaitingFreshMeters;
}

function resetTestToneDraft() {
  testToneDraftSource = null;
  testToneDraftSelector = null;
}

function showTestToneFrequency(hz) {
  return `${hz.toLocaleString(language)} Hz`;
}

function localizeTestToneOptions(frequencies) {
  const sourcePrompt = new Option(translate("testToneChooseSource"), "");
  sourcePrompt.disabled = true;
  const frequencyPrompt = new Option(translate("testToneChooseFrequency"), "");
  frequencyPrompt.disabled = true;
  testToneSource.replaceChildren(sourcePrompt, ...testToneSourceKeys.map((key, index) =>
    new Option(translate(key), String(index))));
  testToneSelector.replaceChildren(frequencyPrompt, ...frequencies.map((hz, index) =>
    new Option(showTestToneFrequency(hz), String(index))));
  testToneOptionLanguage = language;
}

function testToneChange(tone) {
  const source = testToneDraftSource ?? (testToneSourceKeys[tone.sourceRaw] ? tone.sourceRaw : null);
  const selector = testToneDraftSelector ?? (tone.sineFrequencyHz === null ? null : tone.sineSelectorRaw);
  const explicitSine = source === 3 && testToneDraftSelector !== null;
  const canSetSource = source === 0 ? source !== tone.sourceRaw || tone.sineFrequencyHz === null
    : source !== null && source !== tone.sourceRaw && tone.sineFrequencyHz !== null;
  return { source, selector, explicitSine, canApply: explicitSine || canSetSource };
}

function renderTestTone(status) {
  const supported = supportsTestTone();
  const ready = testToneReady();
  testToneButton.hidden = !supported;
  testToneButton.disabled = !ready;
  if (!supported && testToneDialog.open) testToneDialog.close();
  if (!testToneDialog.open) return;

  const operation = activeCommand?.kind === "testTone";
  const tone = !readError && !operation ? snapshot.testTone : null;
  testToneRefresh.disabled = !ready;
  testToneCurrent.hidden = testToneForm.hidden = !tone;
  if (tone) {
    if (testToneOptionLanguage !== language) localizeTestToneOptions(tone.sineFrequenciesHz);
    const sourceKey = testToneSourceKeys[tone.sourceRaw];
    const currentSource = sourceKey ? translate(sourceKey) : translate("testToneInvalidRaw", { value: tone.sourceRaw });
    const currentFrequency = tone.sineFrequencyHz === null
      ? translate("testToneInvalidRaw", { value: tone.sineSelectorRaw }) : showTestToneFrequency(tone.sineFrequencyHz);
    setText(testToneCurrent, translate("testToneCurrent", { source: currentSource, frequency: currentFrequency }));
    const { source, selector, canApply } = testToneChange(tone);
    setSettingsField(testToneSource, source === null ? "" : String(source), testToneDraftSource !== null);
    setSettingsField(testToneSelector, selector === null ? "" : String(selector), testToneDraftSelector !== null);
    testToneSource.disabled = !ready;
    testToneSelector.disabled = !ready || source !== 3;
    testToneApply.disabled = !ready || !canApply;
  } else {
    setText(testToneCurrent, "");
  }

  let message = null;
  if (operation || readError || (feedback?.testTone && (feedback.testTone === "write" || feedback.tone === "error"))) {
    message = status;
  } else if (snapshot.awaitingFreshMeters) {
    message = { tone: "pending", text: translate("meterWaiting") };
  } else if (tone?.sineFrequencyHz === null) {
    message = { tone: "error", text: translate("testToneInvalidFrequencyHelp") };
  }
  testToneStatus.hidden = !message;
  testToneStatus.dataset.state = message?.tone ?? "neutral";
  setText(testToneStatus, message?.text ?? "");
}

function loadTestTone() {
  if (!testToneDialog.open || !testToneReady()) return;
  resetTestToneDraft();
  void runCommand({ kind: "testTone", action: "read", label: "testToneLoading" }, () => api.getTestTone(), () => () => translate("live"));
}

testToneButton.addEventListener("click", () => {
  if (!testToneReady()) return;
  testToneDialog.showModal();
  loadTestTone();
});
testToneRefresh.addEventListener("click", loadTestTone);
testToneClose.addEventListener("click", () => testToneDialog.close());
testToneDialog.addEventListener("close", resetTestToneDraft);
testToneSource.addEventListener("change", () => {
  testToneDraftSource = Number(testToneSource.value);
  testToneDraftSelector = null;
  render();
});
testToneSelector.addEventListener("change", () => {
  testToneDraftSelector = Number(testToneSelector.value);
  render();
});
testToneForm.addEventListener("submit", event => {
  event.preventDefault();
  const tone = snapshot.testTone;
  if (!testToneDialog.open || !testToneReady() || !tone) return;
  const { source, selector, explicitSine, canApply } = testToneChange(tone);
  if (!canApply) return;
  void runCommand({ kind: "testTone", action: "write", label: "testTonePending" },
    () => explicitSine ? api.setTestToneSine(selector) : api.setTestToneSource(source), () => {
      resetTestToneDraft();
      return () => translate("testToneVerified");
    });
});
