"use strict";

const miniDetails = document.querySelector("#mini-channel-details");
const miniRefresh = document.querySelector("#mini-settings-refresh");
let miniDetailsKey;

function loadMiniSettings() {
  if (!settingsDialog.open || !miniMeter() || activeCommand || readError || !api?.getMiniSettings) return;
  void runCommand({ kind: "miniSettings", label: "miniSettingsLoading", settings: true },
    () => api.getMiniSettings(), () => () => translate("miniSettingsReadOnly"));
}
miniRefresh.addEventListener("click", loadMiniSettings);

function miniReadbackTable(title, headers, rows) {
  const wrapper = document.createElement("div");
  wrapper.className = "settings-table-wrap";
  const table = document.createElement("table");
  table.className = "settings-table";
  table.createCaption().textContent = title;
  const head = table.createTHead().insertRow();
  for (const text of headers) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = text;
    head.append(th);
  }
  const body = table.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    for (const text of cells) row.insertCell().textContent = text;
  }
  wrapper.append(table);
  return wrapper;
}

function miniNumber(value, raw) {
  if (Number.isFinite(value)) return value.toLocaleString(language, { maximumFractionDigits: 2 });
  return raw === undefined ? "—" : translate("testToneInvalidRaw", { value: raw });
}

function renderMiniDetails(channel) {
  miniRefresh.hidden = !miniMeter();
  miniRefresh.disabled = Boolean(activeCommand || readError) || typeof api?.getMiniSettings !== "function";
  miniDetails.hidden = !channel?.mini || !miniMeter();
  if (miniDetails.hidden) {
    miniDetailsKey = undefined;
    return;
  }
  const outputs = snapshot.channels.filter(item => item.index >= 4);
  const details = channel.mini;
  const key = JSON.stringify([language, channel.index, details, channel.label, channel.gainDb, channel.muted,
    outputs.map(item => item.mini?.routingMask)]);
  if (miniDetailsKey === key) return;
  miniDetailsKey = key;
  const yesNo = value => value == null ? "—" : translate(value ? "peqYes" : "peqNo");
  const summary = miniReadbackTable(channel.name, [translate("channelName"), translate("peqGain"), translate("mute")],
    [[channel.label || "—", miniNumber(channel.gainDb), yesNo(channel.muted)]]);
  const routing = miniReadbackTable(translate("matrixTitle"), [translate("channel"), ...channelNames.slice(0, 4)],
    outputs.map(item => [item.name, ...[0, 1, 2, 3].map(i => item.mini?.routingMask == null ? "—" :
      translate(item.mini.routingMask & (1 << i) ? "matrixEnabled" : "matrixDisabled"))]));
  const dyn = details.dynamics;
  const headers = ["gateThreshold", "gateAttack", "gateRelease"];
  const values = [miniNumber(dyn.thresholdDb, dyn.thresholdRaw), miniNumber(dyn.attackMs, dyn.attackRaw),
    miniNumber(dyn.releaseMs, dyn.releaseRaw)];
  if (channel.index < 4) {
    headers.push("gateHold");
    values.push(miniNumber(dyn.holdMs, dyn.holdRaw));
  } else {
    headers.push("limiterRatio", "limiterKnee");
    values.push(compressorChoiceLabel("ratio", dyn.ratio) || translate("testToneInvalidRaw", { value: dyn.ratio }), miniNumber(dyn.kneeDb, dyn.kneeRaw));
  }
  headers.push("bypass");
  values.push(yesNo(dyn.bypassed));
  const dynamics = miniReadbackTable(translate(channel.index < 4 ? "gateTitle" : "outputCompressors"), headers.map(k => translate(k)), [values]);
  miniDetails.replaceChildren(summary, routing, dynamics);
  if (details.bands) {
    const bands = miniReadbackTable(translate("peqTitle"), [translate("peqBand"), translate("frequencyUnit"), translate("peqGain"), "Q", translate("filterMode"), translate("bypass")],
      details.bands.map((band, i) => [
        String(i + 1), miniNumber(band.frequencyHz, band.frequencyRaw), miniNumber(band.gainDb, band.gainRaw), miniNumber(band.q, band.qRaw),
        peqFilters[band.filterType] ? translate(peqFilters[band.filterType]) : translate("testToneInvalidRaw", { value: band.typeRaw }), yesNo(band.bypassed),
      ]));
    const global = document.createElement("p");
    global.textContent = translate("peqGlobalBypass", { state: yesNo(details.globalBypassed) });
    miniDetails.append(bands, global);
  }
}
