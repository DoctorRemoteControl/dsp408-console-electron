// Run after npm test with xvfb-run -a npx electron test/renderer-link-edit.cjs.
const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow, ipcMain } = require("electron");

const endpoint = JSON.stringify(["test.local", 10000]);
const names = ["InA", "InB", "InC", "InD", "Out1", "Out2", "Out3", "Out4", "Out5", "Out6", "Out7", "Out8"];
const independent = index => ({ owner: index, members: [index] });
const linked = { owner: 4, members: [4, 7] };
const original = {
  phase: "connected", transport: "tcp", firmware: "DSP408 V0104", testTone: null, activePreset: null,
  linkEditEndpoint: endpoint, linkRecoveryAvailable: false, message: null, awaitingFreshMeters: false,
  channels: names.map((name, index) => ({ index, name, linkGroup: independent(index),
    crossover: {
      hp: { mode: "lr24", frequencyHz: index === 7 ? 200 : 1000, writable: true },
      lp: { mode: "none", frequencyHz: 20000, writable: true },
      revision: index === 7 ? "before-follower" : "before-owner",
    },
  })),
};
let current = original;
let savedAtReconnect;
let peqReads = 0;
const applied = [];
const reviewed = [];
const storageKey = "dsp408.channelLinkEdits";

ipcMain.handle("dsp:snapshot", () => current);
ipcMain.handle("dsp:connect", (_, target, saved) => {
  assert.deepEqual(target, { transport: "tcp", host: "test.local", port: 10000 });
  savedAtReconnect = saved;
  current = { ...original, linkRecoveryAvailable: true, channels: original.channels.map(channel =>
    [0, 4, 7].includes(channel.index) ? { ...channel, linkGroup: null } : channel) };
  return current;
});
ipcMain.handle("dsp:link-plan", (_, operation, selection) => {
  const channels = [...selection].sort((a, b) => a - b);
  reviewed.push([operation, channels]);
  return { operation, channels, members: linked.members, firmware: original.firmware,
    endpoint, activeSlot: 12, firTaps: null };
});
ipcMain.handle("dsp:link-apply", (_, plan, resume) => {
  applied.push([plan.operation, resume]);
  if (applied.length === 1) {
    current = { phase: "error", firmware: null, transport: "tcp", channels: [], awaitingFreshMeters: false,
      message: "Link change could not be verified. Reconnect and apply the saved plan." };
    throw new Error(current.message);
  }
  current = {
    ...original,
    channels: original.channels.map(channel => linked.members.includes(channel.index) ? { ...channel,
      linkGroup: plan.operation === "create" ? linked : independent(channel.index),
      crossover: { ...original.channels[4].crossover, revision: "copied-follower" },
    } : channel),
  };
  return current;
});
ipcMain.handle("dsp:peq-read", () => {
  peqReads++;
  return [{ index: 0, gainDb: peqReads, frequencyHz: 1000, filterType: "peak", q: 1, bypassed: false, revision: "read" }];
});

async function inspectEditor(storageKey) {
  const query = selector => document.querySelector(selector);
  const selectChannel = index => {
    const control = query("#settings-channel");
    control.value = String(index);
    control.dispatchEvent(new Event("change"));
  };
  const wait = async test => {
    for (let i = 0; i < 400; i++) {
      if (test()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("Timed out waiting for the link editor");
  };
  const linkSaved = () => JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  await wait(() => snapshot.phase === "connected");
  selectLanguage("en");
  query("#open-peq").click();
  await wait(() => peqBands?.[0]?.gainDb === 1);
  query("#open-channel-settings").click();
  selectChannel(7);
  const frequency = query("#settings-hp-frequency");
  frequency.value = "125";
  frequency.dispatchEvent(new Event("input"));
  const draftPresent = !query("#settings-hp-apply").disabled;
  selectChannel(4);
  query("#link-editor summary").click();
  const choices = [...query("#link-choices").querySelectorAll("input")].map(input => Number(input.value));
  query('#link-choices input[value="7"]').click();
  query("#link-selection button").click();
  await wait(() => !activeCommand && !query("#link-review").hidden);
  const preview = query("#link-summary").textContent;
  const impact = query("#link-impact").textContent;
  const preset = query("#link-preset").textContent;
  const savedBeforeApply = linkSaved().length;
  query("#link-apply").click();
  await wait(() => !activeCommand && snapshot.phase === "error");
  const savedAfterApply = linkSaved().length;
  const invalidated = peqBands === null && otherCrossoverDrafts.size === 0;

  query("#host").value = "test.local";
  query("#port").value = "10000";
  query("#connect").click();
  await wait(() => !activeCommand && snapshot.phase === "connected");
  query("#open-channel-settings").click();
  const visibleRecovery = query("#link-editor").open && query("#link-resume").checkVisibility() &&
    !query("#link-resume").disabled && query("#link-apply").hidden;
  const savedBeforeResume = linkSaved().length;
  query("#link-resume").click();
  await wait(() => !activeCommand && linkSaved().length === 0);
  selectChannel(7);
  const confirmed = query("#settings-link-group").textContent;
  const crossoverRefreshed = frequency.value !== "125" &&
    query("#settings-hp-form output").textContent.includes("1000.00 Hz");
  selectLanguage("de");
  query("#link-selection button").click();
  await wait(() => !activeCommand && !query("#link-review").hidden);
  const dissolve = [query("#link-summary").textContent, query("#link-impact").textContent];
  query("#link-cancel").click();
  const cancelNoWrite = query("#link-review").hidden && linkSaved().length === 0;
  query("#close-channel-settings").click();
  if (peqDialog.open) query("#close-peq").click();
  query("#open-peq").click();
  await wait(() => peqBands?.[0]?.gainDb === 2);
  return { draftPresent, choices, preview, impact, preset, savedBeforeApply, savedAfterApply, invalidated,
    visibleRecovery, savedBeforeResume, confirmed, crossoverRefreshed, dissolve, cancelNoWrite };
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false,
    webPreferences: { partition: "link-edit-test", preload: path.join(__dirname, "../dist/src/preload.js") } });
  await window.loadFile(path.join(__dirname, "../ui/index.html"));
  const result = await window.webContents.executeJavaScript(`(${inspectEditor})(${JSON.stringify(storageKey)})`);
  assert.deepEqual(result.choices, [5, 6, 7, 8, 9, 10, 11]);
  assert.equal(result.preview, "Out1 will lead the group Out1, Out4.");
  assert.match(result.impact, /leader.*overwrite the|leader.*overwrite those/i);
  assert.equal(result.preset, "Active preset slot 12");
  assert.deepEqual([result.savedBeforeApply, result.savedAfterApply, result.savedBeforeResume], [0, 1, 1]);
  assert.ok(result.draftPresent && result.invalidated && result.visibleRecovery && result.cancelNoWrite);
  assert.match(result.confirmed, /Out1.*owner.*Out4/);
  assert.ok(result.crossoverRefreshed);
  assert.deepEqual(result.dissolve, ["Gruppe Out1, Out4 auflösen?", "Beim Auflösen behält jeder Kanal seine aktuellen Einstellungen."]);
  assert.deepEqual(reviewed, [["create", [4, 7]], ["dissolve", [7]]]);
  assert.deepEqual(applied, [["create", false], ["create", true]]);
  assert.equal(savedAtReconnect.length, 1);
  console.log("Channel settings review, copy warnings, persisted recovery, stale readback invalidation and fresh PEQ reads verified.");
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
