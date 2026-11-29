"use strict";

const api = window.dsp408;
const languageSelector = document.querySelector("#language");
const connectForm = document.querySelector("#connect-form");
const transportSelector = document.querySelector("#transport");
const hostField = document.querySelector("#host");
const portField = document.querySelector("#port");
const usbDeviceField = document.querySelector("#usb-device");
const usbRefreshButton = document.querySelector("#usb-refresh");
const usbCapability = document.querySelector("#usb-capability");
const connectButton = document.querySelector("#connect");
const disconnectButton = document.querySelector("#disconnect");
const connectionState = document.querySelector("#connection-state");
const firmware = document.querySelector("#firmware");
const presetBadge = document.querySelector("#active-preset");
const presetBadgeValue = document.querySelector("#active-preset-value");
const statusMessage = document.querySelector("#status-message");
const meterStatus = document.querySelector("#meter-status");
const miniStatus = document.querySelector("#mini-status");
const channelTemplate = document.querySelector("#channel-template");
const inputGrid = document.querySelector("#inputs");
const outputGrid = document.querySelector("#outputs");

const channelNames = ["InA", "InB", "InC", "InD", "Out1", "Out2", "Out3", "Out4", "Out5", "Out6", "Out7", "Out8"];
const pollInterval = 180;
const gainMin = -60;
const gainMax = 12;
const levelMin = -60;
const levelMax = 40;
const languageStorageKey = "dsp408.language";
const decimalFormat = { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false };

let language;
let dbFormat;
let inputFormat;
let delayFormat;

let snapshot = { phase: "disconnected", firmware: null, activePreset: null, testTone: null, transport: null, channels: [], message: null, awaitingFreshMeters: false };
let usbDevices = [];
let usbDevicePath = "";
let usbSelectionLost = false;
let usbScanning = false;
let usbScanError = null;
let activeCommand = null;
let commandEpoch = 0;
let feedback = null;
let readError = null;
let pendingPoll = null;
let pollTimer = null;

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function initialLanguage() {
  try {
    const stored = localStorage.getItem(languageStorageKey);
    if (stored === "en" || stored === "de") return stored;
  } catch {
    // The system locale also works when storage is unavailable.
  }

  const preferred = navigator.languages.map((locale) => locale.split("-")[0].toLowerCase());
  return preferred.find((locale) => locale === "en" || locale === "de") ?? "en";
}

function translate(key, variables = {}) {
  return messages[language][key].replace(/\{(\w+)\}/g, (_, name) => variables[name]);
}

function selectLanguage(nextLanguage) {
  language = nextLanguage;
  document.documentElement.lang = language;
  languageSelector.value = language;
  languageSelector.setAttribute("aria-label", translate("language"));
  languageSelector.title = translate("language");
  hostField.placeholder = translate("hostPlaceholder");
  dbFormat = new Intl.NumberFormat(language, { ...decimalFormat, signDisplay: "exceptZero" });
  inputFormat = new Intl.NumberFormat(language, decimalFormat);
  delayFormat = new Intl.NumberFormat(language, {
    minimumFractionDigits: 3, maximumFractionDigits: 3, useGrouping: false,
  });

  for (const element of document.querySelectorAll("[data-i18n]")) {
    setText(element, translate(element.dataset.i18n));
  }
  for (const button of document.querySelectorAll("[data-i18n-action]")) {
    const label = translate(button.dataset.i18nAction);
    button.setAttribute("aria-label", label);
    button.title = label;
  }
  if (hostField.validity.customError || portField.validity.customError) validateConnectionFields();
  renderUsbOptions();
  render();
}

function renderUsbOptions() {
  const placeholder = new Option(translate("usbSelect"), "");
  placeholder.disabled = true;
  const options = usbDevices.map(({ path, name, accessible }) => {
    const displayId = path.startsWith("hid:") ? path.slice(4, 12) : path;
    const label = `${name} (${displayId})`;
    const option = new Option(accessible ? label : `${label} · ${translate("usbDenied")}`, path);
    option.disabled = !accessible;
    return option;
  });
  usbDeviceField.replaceChildren(placeholder, ...options);
  usbDeviceField.value = usbDevicePath;
}

async function refreshUsbDevices() {
  if (!canSelectConnection() || usbScanning || transportSelector.value !== "usb") return;
  usbScanning = true;
  usbScanError = null;
  render();

  try {
    const devices = await api.listUsbDevices();
    if (transportSelector.value !== "usb") return;
    usbDevices = devices;
    if (usbDevicePath && !devices.some((device) => device.path === usbDevicePath && device.accessible)) {
      usbDevicePath = "";
      usbSelectionLost = true;
    }
    if (!usbDevicePath && !usbSelectionLost && devices.length === 1 && devices[0].accessible) {
      usbDevicePath = devices[0].path;
    }
  } catch (error) {
    if (transportSelector.value === "usb") usbScanError = errorMessage(error);
  } finally {
    usbScanning = false;
    if (transportSelector.value === "usb") {
      renderUsbOptions();
      render();
    }
  }
}

function formatDb(value) {
  return Number.isFinite(value) ? `${dbFormat.format(value).replace("-", "−")} dB` : "— dB";
}

function editableGain(value) {
  return Number.isFinite(value) ? inputFormat.format(value) : "";
}

function decimalValue(text) {
  const normalized = text.trim().replace("−", "-").replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function snapshotChannel(index, source = snapshot) {
  return source.channels.find((channel) => channel.index === index);
}

function miniMeter(source = snapshot) {
  return source.firmware === "4x4MINI V010" || source.firmware === "4x4MINIPRO V010";
}

const compactClassicFirmwares = new Set(["DSP204 V0104", "DSP204 V0104P", "DSP206 V0104", "DSP206 V0104P"]);

function classicSettingsReadOnly(source = snapshot) {
  return source.firmware === "DSP408 V0104P";
}

function firLinkSettingsReadOnly(source = snapshot) {
  return source.firmware === "FIR408 V0115P";
}

function meterOnly(source = snapshot) {
  return classicSettingsReadOnly(source) || firLinkSettingsReadOnly(source) ||
    compactClassicFirmwares.has(source.firmware) || miniMeter(source);
}

function settingsAvailable(source = snapshot) {
  return source.phase === "connected" && Boolean(source.firmware) && !meterOnly(source);
}

function canWrite() {
  return Boolean(api && !activeCommand && !readError && !snapshot.awaitingFreshMeters && settingsAvailable());
}

function compactScalarControls(source = snapshot) {
  return source.phase === "connected" && source.transport === "tcp" && compactClassicFirmwares.has(source.firmware)
    && source.channels.some(channel => channel.gainDb != null || channel.muted != null || channel.delayMs != null);
}

function canWriteScalar() {
  return canWrite() || (Boolean(api) && compactScalarControls() && !activeCommand && !readError && !snapshot.awaitingFreshMeters);
}

function compactDynamicsControls() {
  return snapshot.phase === "connected" && snapshot.transport === "tcp" && compactClassicFirmwares.has(snapshot.firmware);
}

function dynamicsControls() {
  return settingsAvailable() || compactDynamicsControls() || (snapshot.phase === "connected" && classicSettingsReadOnly());
}

function dynamicsReadOnly() {
  return snapshot.transport === "usb" || classicSettingsReadOnly();
}

function canWriteDynamics() {
  return Boolean(api && !activeCommand && !readError && !snapshot.awaitingFreshMeters && dynamicsControls() && !dynamicsReadOnly());
}

function canSelectConnection() {
  return Boolean(api && !activeCommand && (snapshot.phase === "disconnected" || snapshot.phase === "error"));
}

function setDraft(card, draft) {
  card.draft = draft;
  card.gainField.dataset.draft = String(draft);
  if (!draft) card.gainField.removeAttribute("aria-invalid");
}

function resetDrafts() {
  for (const card of cards) {
    setDraft(card, false);
    card.gainField.value = "";
  }
}

function resetConfigurationEdits() {
  resetDrafts();
  resetChannelSettingsDrafts();
  resetPeqView();
  resetMatrixView();
  resetLimiterView();
  resetGateView();
  resetCompressorView();
  resetFirGeneratorView();
  resetFirExportSelection();
}

function setIndicator(element, key, active) {
  const available = typeof active === "boolean";
  const state = available ? String(active) : "unavailable";
  const suffix = available ? (active ? "Active" : "Inactive") : "Unavailable";
  const description = translate(key + suffix);
  if (element.dataset.active !== state) element.dataset.active = state;
  if (element.getAttribute("aria-label") !== description) {
    element.setAttribute("aria-label", description);
    element.title = description;
  }
}

function renderChannel(card, channel, writeReady, showTiming, showMeters) {
  const name = channel?.name || card.id;
  const heading = channel?.label && channel.label !== name ? `${name} · ${channel.label}` : name;
  const level = showMeters ? channel?.levelDb : null;
  const clip = showMeters ? channel?.clip : null;
  const mini = miniMeter();
  const compact = compactClassicFirmwares.has(snapshot.firmware);
  const classic = snapshot.firmware === "DSP408 V0104" || snapshot.firmware === "DSP408 V0104P" || compact;
  const limit = classic || mini ? channel?.panelLimit : channel?.limiter;
  const confirmedGain = channel?.gainDb;
  const muted = channel?.muted;
  const levelAvailable = Number.isFinite(level);
  const gainAvailable = Number.isFinite(confirmedGain);
  const muteAvailable = typeof muted === "boolean";
  const gainEditable = writeReady && channel?.gainWritable && gainAvailable;

  const localeChanged = card.language !== language;
  if (localeChanged || card.name.textContent !== heading) {
    card.language = language;
    setText(card.name, heading);
    card.name.title = heading;
    const variables = { channel: name };
    card.muteButton.setAttribute("aria-label", translate("muteLabel", variables));
    card.gainField.setAttribute("aria-label", translate("gainLabel", variables));
    card.applyButton.setAttribute("aria-label", translate("applyLabel", variables));
  }
  setText(card.level, !compact && levelAvailable && level <= levelMin ? "≤ −60 dB" : formatDb(level));
  card.level.dataset.available = String(levelAvailable);
  card.meter.value = levelAvailable ? Math.min(levelMax, Math.max(levelMin, level)) : levelMin;
  card.meter.dataset.band = clip ? "clip" : levelAvailable && level >= 0 ? "hot" : "nominal";
  card.clip.hidden = mini;
  setIndicator(card.clip, "clip", clip);
  card.limiter.hidden = (mini || compact) && card.index < 4;
  setText(card.limiter, mini ? "Comp/Lim" : "Lim");
  const indicator = mini ? "miniDynamics" : classic ? "panelLimit" : "limiter";
  setIndicator(card.limiter, indicator, showMeters ? limit : null);
  card.controls.hidden = mini || (compact && !compactScalarControls());
  card.timing.hidden = !showTiming || mini || (compact && !compactScalarControls());
  card.polarity.parentElement.hidden = compact;
  setText(card.delay, Number.isFinite(channel?.delayMs) ? delayFormat.format(channel.delayMs) + " ms" : "—");
  const polarity = channel?.polarityInverted;
  const polarityText = typeof polarity === "boolean" ? translate(polarity ? "polarityInverted" : "polarityNormal") : "—";
  setText(card.polarity, polarityText);

  setText(card.gainCurrent, formatDb(confirmedGain));
  if (!card.draft && (localeChanged || document.activeElement !== card.gainField || !gainAvailable)) {
    card.gainField.value = editableGain(confirmedGain);
  }
  card.gainField.disabled = !gainEditable;
  card.applyButton.disabled = !gainEditable || !card.draft;
  card.muteButton.disabled = !writeReady || !channel?.muteWritable || !muteAvailable;
  const pressed = muteAvailable ? String(muted) : null;
  if (card.muteButton.getAttribute("aria-pressed") !== pressed) {
    if (pressed === null) card.muteButton.removeAttribute("aria-pressed");
    else card.muteButton.setAttribute("aria-pressed", pressed);
  }
}

function currentStatus(phase, usbMode) {
  if (activeCommand) {
    return { tone: "pending", text: translate(activeCommand.label, activeCommand.variables) };
  }
  if (readError) {
    const failure = `${translate("readFailed")} ${localizeDiagnostic(readError, language)}`;
    const text = feedback?.tone === "error" ? `${feedback.text()} · ${failure}` : failure;
    return { tone: "error", text };
  }
  if (feedback?.tone === "error") return { tone: feedback.tone, text: feedback.text() };

  const message = phase === snapshot.phase ? localizeDiagnostic(snapshot.message, language) : null;
  if (usbMode && usbScanning) return { tone: "pending", text: translate("usbSearching") };
  if (usbMode && usbScanError) return { tone: "error", text: localizeDiagnostic(usbScanError, language) };
  if (phase === "error") {
    return { tone: "error", text: message ?? translate("connectFailed") };
  }
  if (usbMode && phase === "disconnected") {
    if (!usbDevices.length) return { tone: "neutral", text: translate("usbNoDevice") };
    if (usbDevices.every((device) => !device.accessible)) {
      return { tone: "error", text: translate("usbAccessRequired") };
    }
    if (usbSelectionLost) return { tone: "error", text: translate("usbUnavailable") };
    if (!usbDevicePath) return { tone: "neutral", text: translate("usbSelect") };
  }
  if (feedback) return { tone: feedback.tone, text: feedback.text() };

  const connectedStatus = snapshot.awaitingFreshMeters ? "connected" : "live";
  const key = phase === "connected" ? connectedStatus : usbMode ? "usbIdle" : "idle";
  return { tone: "neutral", text: message ?? translate(key) };
}

function render() {
  const transport = transportSelector.value;
  const usbMode = transport === "usb";
  const otherTransportError = snapshot.phase === "error" && snapshot.transport !== null && snapshot.transport !== transport;
  const snapshotPhase = otherTransportError ? "disconnected" : snapshot.phase;
  const phase = activeCommand?.kind === "connect" ? "connecting" : readError ? "error" : snapshotPhase;
  const selectionReady = canSelectConnection();
  const usbReady = usbMode && selectionReady && !usbScanning;
  const connectReady = selectionReady && (!usbMode || (usbReady && !usbScanError && usbDevicePath !== ""));
  const disconnectReady = Boolean(api && (activeCommand
    ? activeCommand.kind === "connect" || (isWriteCommand(activeCommand) && snapshot.awaitingFreshMeters)
    : snapshot.phase === "connected" || snapshot.phase === "connecting"));

  connectionState.dataset.state = phase;
  setText(connectionState, translate(phase));
  transportSelector.disabled = !selectionReady;
  hostField.disabled = !selectionReady || usbMode;
  portField.disabled = !selectionReady || usbMode;
  usbDeviceField.disabled = !usbReady || Boolean(usbScanError) || !usbDevices.length;
  usbRefreshButton.disabled = !usbReady;
  connectButton.disabled = !connectReady;
  disconnectButton.disabled = !disconnectReady;
  setText(firmware, snapshot.firmware ?? "—");

  const status = currentStatus(phase, usbMode);
  statusMessage.dataset.state = status.tone;
  setText(statusMessage, status.text);

  const showValues = snapshot.phase === "connected" && !readError;
  const activePreset = showValues && (snapshot.transport === "tcp" || miniMeter()) ? snapshot.activePreset : null;
  presetBadge.hidden = !activePreset;
  setText(presetBadgeValue, activePreset ? formatActivePreset(activePreset) : "");
  meterStatus.hidden = !showValues || !snapshot.awaitingFreshMeters;
  if (!meterStatus.hidden) setText(meterStatus, translate("meterWaiting"));
  miniStatus.hidden = !showValues || !miniMeter();
  if (!miniStatus.hidden) {
    const flagText = flag => translate(flag === true ? "miniFlagOn" : flag === false ? "miniFlagOff" : "miniFlagUnknown");
    setText(miniStatus, `${translate("miniSignal")} ${flagText(snapshot.miniInput?.signal)} · ${translate("miniClip")} ${flagText(snapshot.miniInput?.clip)}`);
  }
  usbCapability.hidden = !showValues || (snapshot.transport !== "usb" && !meterOnly());
  if (!usbCapability.hidden) {
    const compactLan = snapshot.transport === "tcp" && compactClassicFirmwares.has(snapshot.firmware)
      && snapshot.channels.some(channel => channel.crossover);
    const key = snapshot.linkEditEndpoint && (miniMeter() || classicSettingsReadOnly() || firLinkSettingsReadOnly())
      ? "linkSettingsScope" : miniMeter() ? "miniSettingsReadOnly" : classicSettingsReadOnly() ? "meterReadOnlySettings" : compactScalarControls() ? "meterCompactControls"
      : compactLan ? "meterCrossover" : firLinkSettingsReadOnly() ? "settingsReadOnly"
      : meterOnly() ? "meterOnly" : snapshotChannel(11)?.gainWritable ? "usbFirGainOnly" : "usbReadOnly";
    setText(usbCapability, translate(key));
  }
  const writeReady = canWrite();
  const showMeters = !(activeCommand?.kind === "preset" && activeCommand.action === "store");
  renderChannelSettings(status, writeReady);
  renderLinkEditor();
  renderPeq(status);
  renderMatrix(status);
  renderLimiters(status);
  renderGates(status);
  renderCompressors(status);
  renderFirGenerators(status);
  renderFirExport(status);
  renderPresets(status);
  renderTestTone(status);
  for (const card of cards) {
    const channel = showValues ? snapshotChannel(card.index) : undefined;
    card.article.hidden = showValues && !channel;
    if (!card.article.hidden) renderChannel(card, channel, canWriteScalar(), showValues, showMeters);
  }
}

function updateSnapshot(nextSnapshot, crossoverOutcome) {
  refreshSettingsDrafts(nextSnapshot, crossoverOutcome);
  if (nextSnapshot.phase === "disconnected" && snapshot.phase !== "disconnected") {
    resetDrafts();
    feedback = null;
  }
  snapshot = nextSnapshot;
  readError = null;
}

function errorMessage(error) {
  const message = error?.message || String(error);
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

function returnsSettingReadback(command) {
  return ["peq", "matrix", "preset", "limiter", "gate", "compressor", "channelName", "firMode", "firGenerator"].includes(command?.kind);
}

function isWriteCommand(command) {
  return command?.field !== undefined || command?.kind === "testTone" && command.action === "write" ||
    returnsSettingReadback(command) || command?.kind === "linkApply";
}

function mayPoll() {
  // Track connection loss while settings or a native export are pending.
  return !activeCommand || isWriteCommand(activeCommand) || activeCommand.kind === "firExport";
}

function schedulePoll(delay = pollInterval) {
  if (!api || !mayPoll() || pendingPoll || pollTimer !== null) return;

  pollTimer = setTimeout(() => {
    pollTimer = null;
    void pollSnapshot();
  }, delay);
}

async function pollSnapshot() {
  if (!mayPoll() || pendingPoll) return;

  const epoch = commandEpoch;
  pendingPoll = Promise.resolve().then(() => api.getSnapshot());
  try {
    const latest = await pendingPoll;
    if (epoch !== commandEpoch) return;
    if (activeCommand?.kind === "preset") {
      // Publish preset changes with the verified command result.
      if (latest.phase === "connected") {
        if (latest.awaitingFreshMeters && !snapshot.awaitingFreshMeters) {
          snapshot = {
            ...snapshot,
            awaitingFreshMeters: true,
            channels: snapshot.channels.map(channel => ({
              ...channel, levelDb: null, clip: null, limiter: null, compressor: null, panelLimit: null,
            })),
          };
          render();
        }
        return;
      }
      if (activeCommand.action === "recall") resetConfigurationEdits();
    }
    const wasUsbConnected = snapshot.phase === "connected" && snapshot.transport === "usb";
    updateSnapshot(latest);
    if (wasUsbConnected && latest.phase !== "connected") void refreshUsbDevices();
    render();
  } catch (error) {
    if (epoch !== commandEpoch) return;
    readError = errorMessage(error);
    render();
  } finally {
    pendingPoll = null;
    schedulePoll();
  }
}

async function runCommand(command, request, confirm) {
  clearTimeout(pollTimer);
  pollTimer = null;
  commandEpoch++;
  activeCommand = command;
  feedback = null;
  render();
  if (mayPoll()) schedulePoll();

  let rescanUsb = command.kind === "disconnect";
  try {
    if (command.kind !== "disconnect") await pendingPoll?.catch(() => {});
    if (activeCommand !== command) return;

    const result = await request();
    if (activeCommand !== command) return;

    if (command.kind === "linkReview") {
      confirm(result);
      return;
    }

    if (command.kind === "firExport") {
      if (supportsFirExport()) feedback = confirm(result);
      return;
    }

    if (returnsSettingReadback(command)) {
      if (snapshot.phase !== "connected" || snapshot.transport !== "tcp") return;
      const text = confirm(result);
      if (command.kind === "preset" && result.status === "verified") {
        if (command.action === "recall") resetConfigurationEdits();
        updateSnapshot(result.snapshot);
      }
      if (command.kind === "channelName" || command.kind === "firMode") updateSnapshot(result.snapshot);
      feedback = { tone: result.status === "verified" ? "success" : "error", [command.kind]: true, settings: command.settings, text };
      return;
    }

    const crossover = command.kind === "crossover";
    const latest = crossover ? result.snapshot : result;
    const outcome = crossover ? { ...command, status: result.status, companionUnchanged: result.companionUnchanged } : null;
    updateSnapshot(latest, outcome);
    const tone = outcome && outcome.status !== "verified" ? "error" : "success";
    feedback = { tone, settings: command.settings, testTone: command.kind === "testTone" ? command.action : undefined, text: confirm(latest, outcome?.status) };
  } catch (error) {
    if (activeCommand !== command) return;
    if (returnsSettingReadback(command) && snapshot.phase !== "connected") return;
    if (command.kind === "firExport" && !supportsFirExport()) return;

    if (command.kind === "testTone" || command.kind === "linkApply") {
      const latest = await api.getSnapshot().catch(() => null);
      if (activeCommand !== command) return;
      if (latest) updateSnapshot(latest);
      else if (command.kind === "testTone") snapshot = { ...snapshot, testTone: null };
    }

    rescanUsb ||= command.kind === "connect";
    if (command.field !== undefined && !snapshot.awaitingFreshMeters) {
      const cleared = command.kind === "channelName" ? { label: null, nameRevision: null } : { [command.field]: null };
      snapshot = {
        ...snapshot,
        channels: snapshot.channels.map((channel) =>
          channel.index === command.index ? { ...channel, ...cleared } : channel),
      };
    }
    if (command.kind === "crossover") refreshSettingsDrafts(snapshot, { ...command, status: "error" });
    if (command.kind === "peq" && !snapshot.awaitingFreshMeters) updatePeqReadback(command, null);
    if (command.kind === "matrix" && !snapshot.awaitingFreshMeters) updateMatrixReadback(command, null);
    if (command.kind === "limiter" && !snapshot.awaitingFreshMeters) updateLimiterReadback(command, null);
    if (command.kind === "gate" && !snapshot.awaitingFreshMeters) updateGateReadback(command, null);
    if (command.kind === "compressor" && !snapshot.awaitingFreshMeters) updateCompressorReadback(command, null);
    if (command.kind === "firGenerator" && !snapshot.awaitingFreshMeters) updateFirGeneratorReadback(command, null);
    if (command.kind === "preset") {
      if (command.action === "recall") resetConfigurationEdits();
      invalidatePresetDirectory(command);
    }
    const detail = errorMessage(error);
    feedback = {
      tone: "error", settings: command.settings, peq: command.kind === "peq", matrix: command.kind === "matrix",
      preset: command.kind === "preset", limiter: command.kind === "limiter", gate: command.kind === "gate",
      compressor: command.kind === "compressor", channelName: command.kind === "channelName",
      firMode: command.kind === "firMode",
      firGenerator: command.kind === "firGenerator",
      firExport: command.kind === "firExport",
      testTone: command.kind === "testTone" ? command.action : undefined,
      text: command.kind === "testTone" || command.kind === "miniSettings" ? () => localizeDiagnostic(detail, language)
        : () => `${translate(command.failure, command.variables)} ${localizeDiagnostic(detail, language)}`,
    };
  } finally {
    if (activeCommand === command) {
      // A poll begun during the command must not replace its completed result.
      commandEpoch++;
      activeCommand = null;
      if (rescanUsb) void refreshUsbDevices();
      render();
      schedulePoll(0);
    }
  }
}

function validateConnectionFields() {
  const host = hostField.value.trim();
  const port = portField.valueAsNumber;
  hostField.setCustomValidity(host ? "" : translate("hostRequired"));
  portField.setCustomValidity(Number.isInteger(port) && port >= 1 && port <= 65535 ? "" : translate("portInvalid"));
}

function connect(event) {
  event.preventDefault();
  if (connectButton.disabled) return;

  const transport = transportSelector.value;
  if (transport === "tcp") {
    validateConnectionFields();
    if (!connectForm.reportValidity()) return;
  }

  const target = transport === "usb"
    ? { transport, devicePath: usbDevicePath }
    : { transport, host: hostField.value.trim(), port: portField.valueAsNumber };
  const command = { kind: "connect", label: "connectPending", failure: "connectFailed" };
  void runCommand(command, () => api.connect(target, savedLinkPlansForConnect()), (latest) => {
    if (latest.phase !== "connected" || !latest.firmware) {
      throw new Error(latest.message ?? "The firmware could not be verified.");
    }
    resetDrafts();
    return () => localizeDiagnostic(latest.message, language) ?? translate("connectDone");
  });
}

function disconnect() {
  if (disconnectButton.disabled) return;

  const editingChannel = isWriteCommand(activeCommand) ? activeCommand.variables?.channel : null;
  const command = { kind: "disconnect", label: "disconnectPending", failure: "disconnectFailed" };
  void runCommand(command, () => api.disconnect(), (latest) => {
    if (latest.phase !== "disconnected") throw new Error(latest.message ?? "Disconnection could not be verified.");
    resetDrafts();
    return () => editingChannel
      ? translate("disconnectDuringChange", { channel: editingChannel })
      : localizeDiagnostic(latest.message, language) ?? translate("disconnectDone");
  });
}

function applyGain(event, card) {
  event.preventDefault();
  if (card.applyButton.disabled) return;

  const value = decimalValue(card.gainField.value);
  if (value === null || value < gainMin || value > gainMax) {
    card.gainField.setAttribute("aria-invalid", "true");
    card.gainField.focus();
    feedback = { tone: "error", text: () => translate("gainInvalid") };
    render();
    return;
  }

  const name = snapshotChannel(card.index)?.name ?? card.id;
  const command = {
    kind: "gain", index: card.index, field: "gainDb",
    label: "gainPending", failure: "gainFailed", variables: { channel: name },
  };
  void runCommand(command, () => api.setGain(card.index, value), (latest) => {
    const actual = snapshotChannel(card.index, latest)?.gainDb;
    if (latest.phase !== "connected" || !Number.isFinite(actual)) {
      throw new Error(latest.message ?? "No verified gain value is available.");
    }
    setDraft(card, false);
    card.gainField.value = editableGain(actual);
    return () => translate("gainDone", { channel: name, gain: formatDb(actual) });
  });
}

function toggleMute(card) {
  const muted = snapshotChannel(card.index)?.muted;
  if (card.muteButton.disabled || typeof muted !== "boolean") return;

  const target = !muted;
  const name = snapshotChannel(card.index)?.name ?? card.id;
  const command = {
    kind: "mute", index: card.index, field: "muted",
    label: "mutePending", failure: "muteFailed", variables: { channel: name },
  };
  void runCommand(command, () => api.setMute(card.index, target), (latest) => {
    if (latest.phase !== "connected" || snapshotChannel(card.index, latest)?.muted !== target) {
      throw new Error(latest.message ?? "No matching mute value is available.");
    }
    return () => translate(target ? "muted" : "unmuted", { channel: name });
  });
}

function createChannel(id, index) {
  const article = channelTemplate.content.firstElementChild.cloneNode(true);
  const card = {
    article, id, index, draft: false,
    controls: article.querySelector(".channel-controls"),
    name: article.querySelector(".channel-name"),
    level: article.querySelector("[data-level]"),
    meter: article.querySelector("[data-meter]"),
    clip: article.querySelector("[data-clip]"),
    limiter: article.querySelector("[data-limiter]"),
    timing: article.querySelector("[data-timing]"),
    delay: article.querySelector("[data-delay]"),
    polarity: article.querySelector("[data-polarity]"),
    gainField: article.querySelector("[data-gain]"),
    gainCurrent: article.querySelector("[data-gain-current]"),
    applyButton: article.querySelector("[data-apply]"),
    muteButton: article.querySelector("[data-mute]"),
  };
  article.dataset.channel = String(index);
  card.name.id = `channel-${index}-name`;
  card.gainField.id = `channel-${index}-gain`;
  article.querySelector(".gain-caption").htmlFor = card.gainField.id;
  article.setAttribute("aria-labelledby", card.name.id);

  card.gainField.addEventListener("input", () => {
    setDraft(card, true);
    card.gainField.removeAttribute("aria-invalid");
    const channel = snapshotChannel(index);
    card.applyButton.disabled = !canWriteScalar() || !channel?.gainWritable || !Number.isFinite(channel.gainDb);
  });
  card.gainField.addEventListener("blur", () => {
    if (!card.draft && !readError && snapshot.phase === "connected") {
      card.gainField.value = editableGain(snapshotChannel(index)?.gainDb);
    }
  });
  article.querySelector(".gain-form").addEventListener("submit", (event) => applyGain(event, card));
  card.muteButton.addEventListener("click", () => toggleMute(card));
  (index < 4 ? inputGrid : outputGrid).append(article);
  return card;
}

const cards = channelNames.map(createChannel);

const controlIcon = document.querySelector("#control-icon").content.firstElementChild;
for (const element of document.querySelectorAll("[data-icon]")) {
  const icon = controlIcon.cloneNode(true);
  icon.querySelector("use").setAttribute("href", "#icon-" + element.dataset.icon);
  element.prepend(icon);
}

languageSelector.addEventListener("change", () => {
  const selected = languageSelector.value;
  if (selected !== "en" && selected !== "de") return;
  selectLanguage(selected);
  try {
    localStorage.setItem(languageStorageKey, selected);
  } catch {
    // The explicit selection still applies in the current window.
  }
});
transportSelector.addEventListener("change", () => {
  connectForm.dataset.transport = transportSelector.value;
  feedback = null;
  if (transportSelector.value === "usb") void refreshUsbDevices();
  render();
});
usbDeviceField.addEventListener("change", () => {
  usbDevicePath = usbDeviceField.value;
  usbSelectionLost = false;
  feedback = null;
  render();
});
usbRefreshButton.addEventListener("click", () => {
  feedback = null;
  void refreshUsbDevices();
});
hostField.addEventListener("input", () => hostField.setCustomValidity(""));
portField.addEventListener("input", () => portField.setCustomValidity(""));
connectForm.addEventListener("submit", connect);
disconnectButton.addEventListener("click", disconnect);

if (!api) feedback = { tone: "error", text: () => translate("missingBridge") };
selectLanguage(initialLanguage());
schedulePoll(0);
