"use strict";

const settingsButton = document.querySelector("#open-channel-settings");
const settingsDialog = document.querySelector("#channel-settings");
const settingsClose = document.querySelector("#close-channel-settings");
const settingsChannel = document.querySelector("#settings-channel");
const settingsLinkGroup = document.querySelector("#settings-link-group");
const settingsStatus = document.querySelector("#settings-status");
const settingsReadOnly = document.querySelector("#settings-read-only");
const settingsTiming = document.querySelector(".settings-timing");
const crossoverSection = document.querySelector("#settings-crossover");
const passTemplate = document.querySelector("#crossover-pass-template");

const settingsFirMode = {
  form: document.querySelector("#settings-fir-mode-form"),
  controls: document.querySelector("#settings-fir-mode-controls"),
  field: document.querySelector("#settings-fir-mode"),
  current: document.querySelector("#settings-fir-mode-current"),
  apply: document.querySelector("#settings-fir-mode-apply"),
};
const settingsName = {
  form: document.querySelector("#settings-name-form"),
  field: document.querySelector("#settings-name"),
  current: document.querySelector("#settings-name-current"),
  apply: document.querySelector("#settings-name-apply"),
};
const settingsDelay = {
  form: document.querySelector("#settings-delay-form"),
  field: document.querySelector("#settings-delay"),
  current: document.querySelector("#settings-delay-current"),
  apply: document.querySelector("#settings-delay-apply"),
};
const settingsPolarity = {
  form: document.querySelector("#settings-polarity-form"),
  field: document.querySelector("#settings-polarity"),
  current: document.querySelector("#settings-polarity-current"),
  apply: document.querySelector("#settings-polarity-apply"),
};
const filterModes = [
  "bypass", "bw6", "bs6", "bw12", "bs12", "lr12", "bw18", "bs18", "bw24", "bs24", "lr24",
  "bw30", "bs30", "bw36", "bs36", "lr36", "bw42", "bs42", "bw48", "bs48", "lr48",
];
const filterFamilies = { bw: "Butterworth", bs: "Bessel", lr: "Linkwitz–Riley" };
const passLabels = { hp: "highPass", lp: "lowPass" };
const minFrequency = 19.686266;
const maxFrequency = 20160;
const maxDelay = 680;

let settingsIndex = 0;
let settingsDrafts = {};
const otherCrossoverDrafts = new Map();
let settingsNameBaseline = null;
let settingsFirModeBaseline = null;
let settingsLanguage;
let frequencyFormat;
let delayEditFormat;

function makePassEditor(pass) {
  const form = passTemplate.content.firstElementChild.cloneNode(true);
  const mode = form.querySelector("[data-pass-mode]");
  const frequency = form.querySelector("[data-pass-frequency]");
  const apply = form.querySelector("[data-pass-apply]");
  form.id = `settings-${pass}-form`;
  form.querySelector("legend").dataset.i18n = passLabels[pass];
  mode.id = `settings-${pass}-mode`;
  form.querySelector("[data-pass-mode-label]").htmlFor = mode.id;
  frequency.id = `settings-${pass}-frequency`;
  form.querySelector("[data-pass-frequency-label]").htmlFor = frequency.id;
  apply.id = `settings-${pass}-apply`;

  mode.addEventListener("change", () => editPass(pass, "mode", mode.value));
  frequency.addEventListener("input", () => editPass(pass, "frequency", frequency.value));
  form.addEventListener("submit", (event) => applyPass(event, pass));
  crossoverSection.append(form);

  return { mode, frequency, apply, current: form.querySelector("[data-pass-current]") };
}

const passEditors = { hp: makePassEditor("hp"), lp: makePassEditor("lp") };

function supportsChannelSettings(source) {
  if (source.phase === "connected" && source.transport === "usb" && miniMeter(source)) return true;
  if (firLinkSettingsReadOnly(source)) return source.phase === "connected";
  if (source.phase === "connected" && classicSettingsReadOnly(source)) {
    return source.channels.some(channel => channel.crossover != null);
  }
  if (source.phase === "connected" && compactClassicFirmwares.has(source.firmware)) {
    return compactScalarControls(source) || source.channels.some(channel => channel.crossover != null);
  }
  return settingsAvailable(source) && (source.transport === "usb" || (source.transport === "tcp"
    && source.channels.some((channel) => channel.delayWritable || channel.polarityWritable || channel.crossover ||
      hasFirOutputPath(source, channel) ||
      (typeof api?.setChannelName === "function" && channelNameRevision(channel)))));
}

function crossoverLinkLocked(channel, source = snapshot) {
  const guarded = source.firmware === "DSP408 V0104" ||
    (source.firmware === "FIR408 V0113P" && channel?.index >= 4) ||
    (source.transport === "tcp" && compactClassicFirmwares.has(source.firmware));
  const group = channel?.linkGroup;
  return guarded && !(group?.owner === channel?.index && group?.members.length === 1 && group.members[0] === channel.index);
}

function canWriteCrossover() {
  if (crossoverLinkLocked(snapshotChannel(settingsIndex))) return false;
  return canWrite() || (typeof api?.setCrossover === "function" && !activeCommand && !readError
    && !snapshot.awaitingFreshMeters && snapshot.phase === "connected" && snapshot.transport === "tcp"
    && compactClassicFirmwares.has(snapshot.firmware));
}

function resetChannelSettingsDrafts() {
  otherCrossoverDrafts.clear();
  settingsDrafts = {};
  settingsNameBaseline = null;
  settingsFirModeBaseline = null;
}

function refreshSettingsDrafts(next, outcome) {
  if (!supportsChannelSettings(next) || next.firmware !== snapshot.firmware || next.transport !== snapshot.transport) {
    resetChannelSettingsDrafts();
    return;
  }
  for (const [index, drafts] of otherCrossoverDrafts) {
    const channel = snapshotChannel(index, next);
    for (const pass of Object.keys(drafts)) {
      if (!channel?.crossover?.[pass]?.writable || crossoverLinkLocked(channel, next) ||
          channel.crossover.revision !== drafts[pass].revision) delete drafts[pass];
    }
    if (!Object.keys(drafts).length) otherCrossoverDrafts.delete(index);
  }
  const channel = snapshotChannel(settingsIndex, next);
  if (!channel?.delayWritable || settingsDrafts.delay?.baseline !== channel.delayMs) delete settingsDrafts.delay;
  if (!channel?.polarityWritable || settingsDrafts.polarity?.baseline !== channel.polarityInverted) delete settingsDrafts.polarity;

  // A meter snapshot may observe the new revision before its write result reaches the renderer.
  // Let that result decide whether the draft for the other pass can be carried forward.
  const stillWaiting = activeCommand?.kind === "crossover" && activeCommand.index === settingsIndex && !outcome;
  if (stillWaiting) return;

  const crossover = channel?.crossover;
  let stale = false;
  for (const pass of Object.keys(passEditors)) {
    const draft = settingsDrafts[pass];
    if (!draft) continue;
    const sameChannel = outcome?.index === settingsIndex;
    const canKeepCompanion = sameChannel && (outcome.status === "verified" || outcome.status === "mismatch")
      && outcome.pass !== pass && outcome.companionUnchanged && draft.revision === outcome.revision;
    if (canKeepCompanion && crossover?.[pass].writable && !crossoverLinkLocked(channel, next)) {
      draft.revision = crossover.revision;
    } else if (sameChannel || !crossover?.[pass].writable || crossoverLinkLocked(channel, next) || draft.revision !== crossover.revision) {
      stale ||= !outcome && Boolean(crossover?.revision) && draft.revision !== crossover.revision;
      delete settingsDrafts[pass];
    }
  }
  if (stale) {
    feedback = { tone: "error", settings: true, text: () => translate("crossoverStale", { channel: channel.name }) };
  }
}

function formatMode(mode) {
  if (mode === "bypass") return translate("bypass");
  if (!filterModes.includes(mode)) return "—";
  const family = filterFamilies[mode.slice(0, 2)];
  return `${family} ${mode.slice(2)} ${translate("slopeUnit")}`;
}

function localizeChannelSettings() {
  for (const [pass, editor] of Object.entries(passEditors)) {
    const none = new Option("—", "");
    none.disabled = true;
    editor.mode.replaceChildren(none, ...filterModes.map((mode) => new Option(formatMode(mode), mode)));
    editor.apply.setAttribute("aria-label", translate("applyPass", { pass: pass.toUpperCase() }));
  }
  settingsDelay.apply.setAttribute("aria-label", translate("applyDelay"));
  settingsPolarity.apply.setAttribute("aria-label", translate("applyPolarity"));
  frequencyFormat = new Intl.NumberFormat(language, {
    minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false,
  });
  delayEditFormat = new Intl.NumberFormat(language, { maximumFractionDigits: 6, useGrouping: false });
  settingsLanguage = language;
}

function delayInputValue(delay) {
  const raw = Math.round(delay * 96);
  // The DSP truncates milliseconds to 1/96 ms. Keep the same step on resubmission.
  return delayEditFormat.format(Math.ceil(raw * 1e6 / 96) / 1e6);
}

function renderSettingsChannels() {
  const labels = snapshot.channels.map(({ index, name, label }) => ({
    index, label: label && label !== name ? `${name} · ${label}` : name,
  }));
  if (labels.length && !labels.some(({ index }) => index === settingsIndex)) {
    settingsIndex = labels[0].index;
    resetChannelSettingsDrafts();
  }
  if (labels.length === settingsChannel.options.length && labels.every(({ index }, slot) =>
    settingsChannel.options[slot].value === String(index))) {
    for (const [slot, { label }] of labels.entries()) setText(settingsChannel.options[slot], label);
    return;
  }

  settingsChannel.replaceChildren(...labels.map(({ label, index }) => new Option(label, String(index))));
  settingsChannel.value = String(settingsIndex);
}

function setSettingsField(field, value, dirty, invalid = false) {
  if (field.value !== value) field.value = value;
  field.dataset.draft = String(dirty);
  if (invalid) field.setAttribute("aria-invalid", "true");
  else field.removeAttribute("aria-invalid");
}

function hasFirOutputPath(source, channel) {
  return source.firmware === "FIR408 V0113P" && channel && channel.index >= 4 && channel.index < 12 &&
    Object.hasOwn(channel, "firMode");
}

function validFirMode(mode) {
  return mode === "iir" || mode === "fir";
}

function renderSettingsFirMode(channel, editReady) {
  const supported = hasFirOutputPath(snapshot, channel);
  const mode = supported && validFirMode(channel.firMode) ? channel.firMode : null;
  const available = mode !== null && snapshot.transport === "tcp" && typeof api?.setFirMode === "function";
  const draft = settingsDrafts.firMode;
  settingsFirMode.form.hidden = !supported;
  settingsFirMode.controls.hidden = !available;
  settingsFirMode.field.disabled = !available || !editReady;
  settingsFirMode.apply.disabled = !available || !editReady || !draft;
  if (supported) setText(settingsFirMode.current, mode?.toUpperCase() ?? "—");
  if (!available) return;

  if (!draft && (!settingsFirModeBaseline || document.activeElement !== settingsFirMode.field)) {
    settingsFirModeBaseline = { index: channel.index, expectedMode: mode };
  }
  setSettingsField(settingsFirMode.field, draft?.mode ?? settingsFirModeBaseline.expectedMode, Boolean(draft));
}

function channelNameRevision(channel) {
  const revision = channel?.nameRevision;
  return typeof revision === "string" && /^[0-9a-f]{16}$/.test(revision) ? revision : null;
}

function validChannelName(value) {
  return value.length <= 8 && !/[^\x20-\x7e]/.test(value);
}

function renderSettingsName(channel, editReady) {
  const revision = channelNameRevision(channel);
  const available = snapshot.transport === "tcp" && typeof api?.setChannelName === "function" && revision !== null;
  const draft = settingsDrafts.name;
  settingsName.form.hidden = !available;
  settingsName.field.disabled = !available;
  settingsName.field.readOnly = !editReady;
  settingsName.apply.disabled = !available || !editReady || !draft || !validChannelName(draft.value);
  if (!available) return;

  setText(settingsName.current, channel.label || "—");
  if (!draft && (!settingsNameBaseline || document.activeElement !== settingsName.field)) {
    settingsNameBaseline = { index: channel.index, revision, value: channel.label ?? "" };
  }
  const value = draft?.value ?? settingsNameBaseline.value;
  setSettingsField(settingsName.field, value, Boolean(draft), Boolean(draft && !validChannelName(value)));
}

function renderPass(pass, settings, writeReady) {
  const editor = passEditors[pass];
  const draft = settingsDrafts[pass];
  const actual = settings?.[pass];
  const valid = actual && filterModes.includes(actual.mode) && Number.isFinite(actual.frequencyHz);
  const frequency = valid ? frequencyFormat.format(actual.frequencyHz) : "";
  const editable = writeReady && Boolean(valid && actual.writable && settings.revision);
  const mode = valid ? actual.mode : "";
  setText(editor.current, actual ? formatStoredPass(actual) : "—");
  setSettingsField(editor.mode, draft?.mode ?? mode, draft?.mode !== undefined);
  setSettingsField(editor.frequency, draft?.frequency ?? frequency, draft?.frequency !== undefined, draft?.invalid);
  editor.mode.disabled = editor.frequency.disabled = !editable;
  editor.apply.disabled = !editable || !draft;
}

function renderSettingsLinkGroup(channel) {
  settingsLinkGroup.hidden = !["DSP408 V0104", "DSP408 V0104P", "FIR408 V0113P", "FIR408 V0115P"].includes(snapshot.firmware) &&
    !compactClassicFirmwares.has(snapshot.firmware) && !miniMeter();
  if (settingsLinkGroup.hidden) return;

  const group = channel?.linkGroup;
  if (!group) {
    setText(settingsLinkGroup, translate("channelLinkUnknown"));
  } else if (group.members.length === 1) {
    setText(settingsLinkGroup, translate("channelLinkIndependent"));
  } else {
    const peers = group.members.filter(index => index !== group.owner).map(index => channelNames[index]);
    setText(settingsLinkGroup, translate("channelLinkGroup", { owner: channelNames[group.owner], peers: peers.join(", ") }));
  }
}

const comparison = document.querySelector("#output-comparison");
const comparisonRows = new Map();

function renderOutputComparison() {
  const outputs = snapshot.channels.filter(channel => channel.index >= 4);
  comparison.hidden = !outputs.length || firLinkSettingsReadOnly();
  const body = comparison.querySelector("tbody");
  for (const [index, row] of comparisonRows) {
    if (!outputs.some(channel => channel.index === index)) {
      row.remove();
      comparisonRows.delete(index);
    }
  }
  for (const channel of outputs) {
    let row = comparisonRows.get(channel.index);
    if (!row) {
      row = body.insertRow();
      const heading = document.createElement("th");
      heading.scope = "row";
      const button = document.createElement("button");
      button.type = "button";
      button.addEventListener("click", () => selectSettingsChannel(channel.index));
      heading.append(button);
      row.append(heading);
      row.insertCell();
      row.insertCell();
      comparisonRows.set(channel.index, row);
    }
    const button = row.cells[0].firstElementChild;
    setText(button, channel.label ? channel.name + " · " + channel.label : channel.name);
    button.disabled = settingsChannel.disabled;
    button.setAttribute("aria-pressed", String(settingsIndex === channel.index));
    for (const [i, pass] of ["hp", "lp"].entries()) {
      const filter = !readError && (channel.crossover ?? channel.mini?.crossover)?.[pass];
      setText(row.cells[i + 1], filter ? formatStoredPass(filter) : "—");
    }
  }
}

function formatStoredPass(filter) {
  const frequency = Number.isFinite(filter.frequencyHz) ? frequencyFormat.format(filter.frequencyHz) + " Hz" : "—";
  const mode = filter.mode === "unknown" ? translate("testToneInvalidRaw", { value: filter.modeRaw }) : formatMode(filter.mode);
  return mode + " · " + (filter.frequencyHz === null ? translate("testToneInvalidRaw", { value: filter.frequencyRaw }) : frequency);
}

function renderChannelSettings(status, writeReady) {
  const supported = supportsChannelSettings(snapshot);
  settingsButton.hidden = !supported;
  settingsButton.disabled = Boolean(readError) || activeCommand?.kind === "disconnect";
  if (!supported && settingsDialog.open) settingsDialog.close();
  if (settingsLanguage !== language) localizeChannelSettings();
  if (!settingsDialog.open) return;
  renderSettingsChannels();

  const compact = compactClassicFirmwares.has(snapshot.firmware);
  const classicReadOnly = classicSettingsReadOnly();
  const firLinkReadOnly = firLinkSettingsReadOnly();
  const readOnly = snapshot.transport === "usb" || classicReadOnly || firLinkReadOnly;
  const editReady = writeReady && !readOnly;
  settingsTiming.hidden = classicReadOnly || firLinkReadOnly || (compact && !compactScalarControls());
  settingsPolarity.form.hidden = compact;
  setText(settingsReadOnly, translate(snapshot.linkEditEndpoint && readOnly ? "linkSettingsScope"
    : miniMeter() ? "miniSettingsReadOnly" : firLinkReadOnly ? "settingsReadOnly"
    : compact || classicReadOnly ? "crossoverReadOnly" : "usbChannelSettingsReadOnly"));
  settingsDialog.dataset.readOnly = String(readOnly);
  settingsReadOnly.hidden = !readOnly;
  const channel = readError ? undefined : snapshotChannel(settingsIndex);
  settingsDelay.form.hidden = miniMeter() && settingsIndex < 4;
  renderMiniDetails(channel);
  renderSettingsLinkGroup(channel);
  const linkLock = document.querySelector("#settings-crossover-lock");
  linkLock.hidden = readOnly || !channel?.crossover || !crossoverLinkLocked(channel);
  if (!linkLock.hidden) setText(linkLock, translate(channel?.linkGroup ? "linkedCrossoverLock" : "unknownCrossoverLock"));
  renderSettingsFirMode(channel, editReady);
  renderSettingsName(channel, editReady);
  const delay = Number.isFinite(channel?.delayMs) ? delayFormat.format(channel.delayMs) : "";
  const polarity = typeof channel?.polarityInverted === "boolean"
    ? channel.polarityInverted ? "inverted" : "normal"
    : "";
  const delayDraft = settingsDrafts.delay;
  const polarityDraft = settingsDrafts.polarity;
  const delayEditable = !readOnly && canWriteScalar() && channel?.delayWritable && delay !== "";
  const polarityEditable = editReady && channel?.polarityWritable && polarity !== "";

  setText(settingsDelay.current, delay ? `${delay} ms` : "—");
  setText(settingsPolarity.current, polarity ? translate(polarity === "inverted" ? "polarityInverted" : "polarityNormal") : "—");
  const delayInput = delayDraft?.value ?? (delay ? delayInputValue(channel.delayMs) : "");
  setSettingsField(settingsDelay.field, delayInput, Boolean(delayDraft), delayDraft?.invalid);
  setSettingsField(settingsPolarity.field, polarityDraft?.value ?? polarity, Boolean(polarityDraft));
  settingsDelay.field.disabled = !delayEditable;
  settingsDelay.apply.disabled = !delayEditable || !delayDraft;
  settingsPolarity.field.disabled = !polarityEditable;
  settingsPolarity.apply.disabled = !polarityEditable || !polarityDraft;
  settingsChannel.disabled = !readOnly && Boolean(activeCommand);
  renderOutputComparison();
  const crossover = channel?.crossover ?? channel?.mini?.crossover;
  crossoverSection.hidden = !crossover;
  for (const pass of Object.keys(passEditors)) renderPass(pass, crossover, !readOnly && canWriteCrossover());

  settingsStatus.hidden = !activeCommand && !feedback?.settings && !snapshot.awaitingFreshMeters && !readError;
  settingsStatus.dataset.state = status.tone;
  if (!settingsStatus.hidden) setText(settingsStatus, status.text);
}

function applySettingsFirMode(event) {
  event.preventDefault();
  const draft = settingsDrafts.firMode;
  const current = snapshotChannel(settingsIndex);
  if (settingsFirMode.apply.disabled || !settingsDialog.open || !canWrite() || snapshot.transport !== "tcp" ||
      !hasFirOutputPath(snapshot, current) || !validFirMode(current.firMode) || typeof api.setFirMode !== "function" ||
      !draft || draft.index !== settingsIndex || settingsChannel.value !== String(settingsIndex) ||
      draft.mode !== settingsFirMode.field.value || !validFirMode(draft.mode) || !validFirMode(draft.expectedMode)) return;

  const { index, mode, expectedMode } = draft;
  const variables = { channel: current.name };
  const command = {
    kind: "firMode", index, field: "firMode", label: "firModePending", failure: "firModeFailed", variables, settings: true,
  };
  void runCommand(command, () => api.setFirMode(index, mode, expectedMode), (result) => {
    const latest = result.snapshot;
    const outcome = { verified: "firModeDone", stale: "firModeStale", mismatch: "firModeMismatch" }[result.status];
    const actual = latest?.phase === "connected" && latest.transport === "tcp" ? snapshotChannel(index, latest) : null;
    if (!outcome || !actual || !hasFirOutputPath(latest, actual) ||
        (actual.firMode !== null && !validFirMode(actual.firMode)) || (result.status === "verified" && actual.firMode !== mode)) {
      throw new Error("No verified output filter path is available.");
    }
    if (settingsDrafts.firMode === draft) {
      delete settingsDrafts.firMode;
      settingsFirModeBaseline = null;
    }
    return () => translate(outcome, variables);
  });
}

function applySettingsName(event) {
  event.preventDefault();
  const draft = settingsDrafts.name;
  const current = snapshotChannel(settingsIndex);
  if (settingsName.apply.disabled || !settingsDialog.open || !canWrite() || snapshot.transport !== "tcp" ||
      !channelNameRevision(current) || typeof api.setChannelName !== "function" ||
      !draft || draft.index !== settingsIndex || settingsChannel.value !== String(settingsIndex) ||
      draft.value !== settingsName.field.value || !validChannelName(draft.value)) return;

  const { index, revision, value } = draft;
  const variables = { channel: current.name };
  const command = {
    kind: "channelName", index, field: "label", label: "channelNamePending",
    failure: "channelNameFailed", variables, settings: true,
  };
  void runCommand(command, () => api.setChannelName(index, value, revision), (result) => {
    const latest = result.snapshot;
    const outcome = { verified: "channelNameDone", stale: "channelNameStale", mismatch: "channelNameMismatch" }[result.status];
    const actual = latest?.phase === "connected" && latest.transport === "tcp" && latest.firmware === snapshot.firmware
      ? snapshotChannel(index, latest) : null;
    if (!outcome || !actual || (result.status === "verified" && !channelNameRevision(actual))) {
      throw new Error("No verified channel name is available.");
    }
    if (settingsDrafts.name === draft) {
      delete settingsDrafts.name;
      settingsNameBaseline = null;
    }
    return () => translate(outcome, variables);
  });
}

function editPass(pass, field, value) {
  const crossover = snapshotChannel(settingsIndex)?.crossover;
  if (!canWriteCrossover() || !crossover?.[pass].writable) return;
  const draft = settingsDrafts[pass] ?? { revision: crossover.revision };
  draft[field] = value;
  if (field === "frequency") draft.invalid = false;
  settingsDrafts[pass] = draft;
  render();
}

function settingsError(key, variables) {
  feedback = { tone: "error", settings: true, text: () => translate(key, variables) };
  render();
}

function applyPass(event, pass) {
  event.preventDefault();
  if (snapshot.transport !== "tcp" || !canWriteCrossover() || passEditors[pass].apply.disabled) return;

  const channel = snapshotChannel(settingsIndex);
  const crossover = channel.crossover;
  const draft = settingsDrafts[pass];
  const mode = draft.mode ?? crossover[pass].mode;
  const frequency = draft.frequency === undefined ? crossover[pass].frequencyHz : decimalValue(draft.frequency);
  const variables = { channel: channel.name, pass: pass.toUpperCase() };
  if (draft.revision !== crossover.revision) {
    delete settingsDrafts.hp;
    delete settingsDrafts.lp;
    settingsError("crossoverStale", variables);
    return;
  }
  if (!Number.isFinite(frequency) || frequency < minFrequency || frequency > maxFrequency) {
    draft.invalid = true;
    passEditors[pass].frequency.focus();
    settingsError("frequencyInvalid", { min: inputFrequencyLimit(minFrequency), max: inputFrequencyLimit(maxFrequency) });
    return;
  }

  const { index } = channel;
  const { revision } = draft;
  const command = {
    kind: "crossover", index, pass, revision, field: "crossover",
    label: "crossoverPending", failure: "crossoverFailed", variables, settings: true,
  };
  void runCommand(command, () => api.setCrossover(index, pass, frequency, mode, revision), (latest, status) => {
    if (status === "stale") return () => translate("crossoverStale", variables);
    if (status === "mismatch") return () => translate("crossoverMismatch", variables);

    const actual = snapshotChannel(index, latest)?.crossover?.[pass];
    if (!supportsChannelSettings(latest) || !Number.isFinite(actual?.frequencyHz) || actual.mode !== mode) {
      throw new Error("No verified crossover value is available.");
    }
    return () => translate("crossoverDone", {
      ...variables, mode: formatMode(actual.mode), frequency: frequencyFormat.format(actual.frequencyHz),
    });
  });
}

function inputFrequencyLimit(value) {
  return new Intl.NumberFormat(language, { maximumFractionDigits: 6, useGrouping: false }).format(value);
}

function applySettingsDelay(event) {
  event.preventDefault();
  if (snapshot.transport !== "tcp" || settingsDelay.apply.disabled) return;

  const draft = settingsDrafts.delay;
  const delay = decimalValue(draft.value);
  if (!Number.isFinite(delay) || delay < 0 || delay > maxDelay) {
    draft.invalid = true;
    settingsDelay.field.focus();
    settingsError("delayInvalid");
    return;
  }

  const { index, name } = snapshotChannel(settingsIndex);
  const command = {
    kind: "delay", index, field: "delayMs",
    label: "delayPending", failure: "delayFailed", variables: { channel: name }, settings: true,
  };
  void runCommand(command, () => api.setDelay(index, delay), (latest) => {
    const actual = snapshotChannel(index, latest)?.delayMs;
    if (!supportsChannelSettings(latest) || !Number.isFinite(actual)) throw new Error("No verified delay value is available.");
    delete settingsDrafts.delay;
    return () => translate("delayDone", { channel: name, delay: delayFormat.format(actual) });
  });
}

function applySettingsPolarity(event) {
  event.preventDefault();
  if (snapshot.transport !== "tcp" || settingsPolarity.apply.disabled) return;

  const { index, name } = snapshotChannel(settingsIndex);
  const inverted = settingsDrafts.polarity.value === "inverted";
  const command = {
    kind: "polarity", index, field: "polarityInverted",
    label: "polarityPending", failure: "polarityFailed", variables: { channel: name }, settings: true,
  };
  void runCommand(command, () => api.setPolarity(index, inverted), (latest) => {
    if (!supportsChannelSettings(latest) || snapshotChannel(index, latest)?.polarityInverted !== inverted) {
      throw new Error("No matching polarity value is available.");
    }
    delete settingsDrafts.polarity;
    return () => translate("polarityDone", {
      channel: name, polarity: translate(inverted ? "polarityInverted" : "polarityNormal"),
    });
  });
}

settingsButton.addEventListener("click", () => {
  if (!supportsChannelSettings(snapshot) || settingsButton.disabled) return;
  // Populate the focus target before opening the modal.
  renderSettingsChannels();
  settingsDialog.showModal();
  render();
  if (miniMeter()) loadMiniSettings();
});
settingsClose.addEventListener("click", () => settingsDialog.close());
function selectSettingsChannel(index) {
  if (!settingsDialog.open || settingsChannel.disabled || !snapshotChannel(index)) {
    settingsChannel.value = String(settingsIndex);
    return;
  }
  if (index === settingsIndex) return;
  const passes = {};
  for (const pass of ["hp", "lp"]) {
    if (settingsDrafts[pass]) passes[pass] = settingsDrafts[pass];
  }
  if (Object.keys(passes).length) otherCrossoverDrafts.set(settingsIndex, passes);
  settingsIndex = index;
  settingsChannel.value = String(index);
  settingsDrafts = otherCrossoverDrafts.get(index) ?? {};
  otherCrossoverDrafts.delete(index);
  settingsNameBaseline = settingsFirModeBaseline = null;
  if (feedback?.settings) feedback = null;
  render();
}
settingsChannel.addEventListener("change", () => selectSettingsChannel(Number(settingsChannel.value)));
settingsFirMode.field.addEventListener("change", () => {
  if (!settingsDialog.open || settingsFirMode.field.disabled || !canWrite() ||
      settingsChannel.value !== String(settingsIndex)) return;
  const baseline = settingsDrafts.firMode ?? settingsFirModeBaseline;
  const mode = settingsFirMode.field.value;
  if (!baseline || baseline.index !== settingsIndex || !validFirMode(mode)) {
    render();
    return;
  }
  if (mode === baseline.expectedMode) delete settingsDrafts.firMode;
  else settingsDrafts.firMode = { index: baseline.index, expectedMode: baseline.expectedMode, mode };
  if (feedback?.firMode) feedback = null;
  render();
});
settingsFirMode.form.addEventListener("submit", applySettingsFirMode);
settingsName.field.addEventListener("input", () => {
  if (!settingsDialog.open || settingsName.field.disabled || settingsName.field.readOnly || !canWrite() ||
      settingsChannel.value !== String(settingsIndex)) return;
  const baseline = settingsDrafts.name ?? settingsNameBaseline;
  if (!baseline || baseline.index !== settingsIndex) return;
  settingsDrafts.name = { index: baseline.index, revision: baseline.revision, value: settingsName.field.value };
  if (feedback?.channelName) feedback = null;
  render();
});
settingsName.field.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
  event.preventDefault();
  if (!settingsName.apply.disabled) settingsName.form.requestSubmit(settingsName.apply);
});
settingsName.form.addEventListener("submit", applySettingsName);
settingsDelay.field.addEventListener("input", () => {
  const channel = snapshotChannel(settingsIndex);
  if (!canWriteScalar() || !channel?.delayWritable) return;
  settingsDrafts.delay = { value: settingsDelay.field.value, baseline: channel.delayMs };
  render();
});
settingsPolarity.field.addEventListener("change", () => {
  const channel = snapshotChannel(settingsIndex);
  if (!canWrite() || !channel?.polarityWritable) return;
  settingsDrafts.polarity = { value: settingsPolarity.field.value, baseline: channel.polarityInverted };
  render();
});
settingsDelay.form.addEventListener("submit", applySettingsDelay);
settingsPolarity.form.addEventListener("submit", applySettingsPolarity);
