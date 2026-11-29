// Run after npm test with xvfb-run -a npx electron test/renderer-channel-settings.cjs.
const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow, ipcMain } = require("electron");
const { decodeMiniSettings } = require("../dist/src/mini-settings.js");

const names = ["InA", "InB", "InC", "InD", "Out1", "Out2", "Out3", "Out4", "Out5", "Out6", "Out7", "Out8"];
const independent = index => ({ owner: index, members: [index] });
const linked = { owner: 5, members: [5, 6] };
const stored = { mode: "lr24", frequencyHz: 1000, writable: true };
let snapshot = {
  phase: "connected", transport: "tcp", firmware: "DSP408 V0104", testTone: null, activePreset: null,
  message: null, awaitingFreshMeters: false, channels: names.map((name, index) => ({
    index, name, linkGroup: [5, 6].includes(index) ? linked : index === 7 ? null : independent(index),
    crossover: { hp: stored, lp: stored, revision: "aa00aa000a0a" },
  })),
};
let miniReads = 0;
ipcMain.handle("dsp:snapshot", () => snapshot);
ipcMain.handle("dsp:mini-settings", () => {
  miniReads++;
  const bytes = Buffer.alloc(480);
  bytes.write("Rear", 334);
  bytes.writeUInt16LE(10, 342);
  bytes.writeUInt16LE(72, 404);
  const outputGroup = { owner: 4, members: [4, 5, 7] };
  bytes.set([170, 0, 45, 1, 10, 11], 344);
  bytes.set([15, 12, 230, 3, 3, 0, 220, 0], 392);
  bytes.set([3, 0, 2, 0], 420);
  const result = decodeMiniSettings(bytes);
  snapshot = { ...snapshot, testTone: result.testTone,
    channels: result.channels.map((item, index) => ({ ...item, index, name: names[index],
      linkGroup: outputGroup.members.includes(index) ? outputGroup : independent(index) })) };
  return snapshot;
});
ipcMain.handle("dsp:test-tone", () => snapshot);
ipcMain.handle("dsp:presets", () => ({
  active: { slot: 30, name: "Live mix" },
  slots: Array.from({ length: 31 }, (_, slot) => ({slot, occupied: slot === 0 || slot === 30, name: slot === 30 ? "Main hall" : "Default Preset"})),
}));

async function checkCrossover() {
  const q = selector => document.querySelector(selector);
  const clickRow = i => q("#output-comparison tbody").rows[i].querySelector("button").click();
  selectLanguage("en");
  q("#open-channel-settings").click();
  const rows = q("#output-comparison tbody").rows;
  const outputs = [...rows].map(row => row.cells[0].textContent);
  clickRow(0);
  const frequency = q("#settings-hp-frequency");
  frequency.value = "125";
  frequency.dispatchEvent(new Event("input"));
  clickRow(1);
  const owner = [q("#settings-link-group").textContent, q("#settings-crossover-lock").textContent, frequency.disabled];
  clickRow(2);
  const peer = frequency.disabled && q("#settings-lp-mode").disabled;
  clickRow(3);
  const unknown = [q("#settings-crossover-lock").textContent, frequency.disabled];
  clickRow(0);
  const draft = [frequency.value, !q("#settings-hp-apply").disabled, rows[0].cells[1].textContent];
  clickRow(7);
  const changed = snapshot.channels.map(ch => ch.index === 4 ? { ...ch, crossover: { ...ch.crossover, revision: "ab00aa000a0a" } } : ch);
  updateSnapshot({ ...snapshot, channels: changed });
  clickRow(0);
  const stale = q("#settings-hp-apply").disabled && frequency.value !== "125";
  q("#close-channel-settings").click();
  return { outputs, owner, peer, unknown, draft, stale };
}

async function checkMini(language) {
  const q = selector => document.querySelector(selector);
  const wait = async predicate => {
    for (let i = 0; i < 400; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("Mini readback timed out");
  };
  await pollSnapshot();
  selectLanguage(language);
  q("#open-channel-settings").click();
  await wait(() => !q("#mini-channel-details").hidden && !activeCommand);
  const rows = q("#output-comparison tbody").rows;
  rows[3].querySelector("button").click();
  const tables = [...q("#mini-channel-details").querySelectorAll("table")];
  const result = {
    outputs: rows.length, link: q("#settings-link-group").innerText, routing: [...tables[1].tBodies[0].rows[3].cells].map(cell => cell.textContent),
    bands: tables[3].tBodies[0].rows.length, ratio: tables[2].textContent.includes("Limit"),
    filter: q("#settings-lp-form output").textContent, readOnly: q("#settings-hp-frequency").disabled,
    delay: q("#settings-delay-current").textContent, summary: tables[0].textContent, visibleEdits:
      [...q("#channel-settings").querySelectorAll("button.apply")].some(el => el.checkVisibility()),
  };
  q("#mini-settings-refresh").click();
  await wait(() => !activeCommand);
  q("#close-channel-settings").click();
  q("#open-test-tone").click();
  await wait(() => !activeCommand);
  result.tone = q("#test-tone-current").textContent;
  result.toneReadOnly = !q("#test-tone-form").checkVisibility();
  q("#close-test-tone").click();
  q("#open-presets").click();
  await wait(() => !q("#preset-directory").hidden);
  result.active = q("#preset-active-value").textContent;
  result.lastSlot = q("#preset-directory tbody").lastElementChild.textContent;
  result.storeHidden = !q("#preset-store-form").checkVisibility() && !q("#preset-load").checkVisibility();
  q("#close-presets").click();
  return result;
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { partition: "settings-test", preload: path.join(__dirname, "../dist/src/preload.js") } });
  await window.loadFile(path.join(__dirname, "../ui/index.html"));
  for (const firmware of ["DSP408 V0104", "FIR408 V0113P"]) {
    snapshot = { ...snapshot, firmware };
    await window.webContents.executeJavaScript("pollSnapshot()");
    const result = await window.webContents.executeJavaScript(`(${checkCrossover})()`);
    assert.deepEqual(result.outputs, names.slice(4));
    assert.match(result.owner[0], /Out2.*owner.*Out3/);
    assert.match(result.owner[1], /independent/);
    assert.equal(result.owner[2] && result.peer && result.unknown[1] && result.stale, true);
    assert.match(result.unknown[0], /not confirmed/);
    assert.deepEqual(result.draft, ["125", true, "Linkwitz–Riley 24 dB/oct · 1000.00 Hz"]);
  }
  for (const [language, firmware] of [["en", "4x4MINI V010"], ["de", "4x4MINIPRO V010"]]) {
    snapshot = { ...snapshot, transport: "usb", firmware, channels: names.slice(0, 8).map((name, index) => ({name, index})) };
    const view = await window.webContents.executeJavaScript(`(${checkMini})("${language}")`);
    assert.equal(view.outputs, 4);
    assert.match(view.link, /Out1.*Out2, Out4/);
    assert.equal(view.bands, 7);
    assert.equal(view.ratio && view.readOnly && view.toneReadOnly && view.storeHidden, true);
    assert.equal(view.visibleEdits, false);
    assert.match(view.summary, /Rear/);
    assert.match(view.delay, /1[.,]500 ms/);
    assert.match(view.filter, /11.*301/);
    assert.match(view.tone, /31[.,]5 Hz/);
    assert.match(view.active, /U30.*Live mix/);
    assert.match(view.lastSlot, /U30Main hall/);
    assert.deepEqual(view.routing, language === "en" ? ["Out4", "Off", "On", "Off", "On"] : ["Out4", "Aus", "An", "Aus", "An"]);
  }
  assert.equal(miniReads, 4);
  console.log("Renderer verified crossover locks, channel selection and drafts, Mini/Mini Pro readback, presets and test tone.");
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
