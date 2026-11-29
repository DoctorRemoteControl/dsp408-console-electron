// Run after npm test with xvfb-run -a npx electron test/renderer-mini-simulation.cjs.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { app } = require("electron");

async function exercise(language, firmware) {
  const q = selector => document.querySelector(selector);
  const wait = async () => {
    for (let i = 0; i < 300; i++) {
      if (!presetReading && !q("#preset-directory").hidden) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(q("#preset-status").textContent || "Simulation readback timed out");
  };
  const select = i => q(`button[data-preset-slot="${i}"]`).click();
  const active = () => q("#preset-active-value").textContent;
  const change = (selector, value, event) => {
    q(selector).value = value;
    q(selector).dispatchEvent(new Event(event));
  };
  selectLanguage(language);
  q("#open-mini-simulation").click();
  await wait();
  change("#mini-sim-firmware", firmware, "change");
  await wait();
  const start = active();
  select(1);
  q("#preset-load").click();
  await wait();
  q("#mini-sim-mute").click();
  await wait();
  select(2);
  const empty = q("#preset-load").disabled && !q("#preset-save").disabled;
  change("#preset-store-name", "Bühne € – Über", "input");
  q("#preset-save").click();
  await wait();
  const stored = active();
  select(0);
  const factory = q("#preset-store-form").hidden;
  q("#preset-load").click();
  await wait();
  const factoryMuted = q("#mini-sim-mute").checked;
  select(2);
  q("#preset-load").click();
  await wait();
  const nameConfirmation = q("#preset-overwrite-target").textContent;
  const recalled = [active(), q("#mini-sim-mute").checked, q("#mini-sim-readback").textContent];
  select(30);
  const overwrite = [q("#preset-save").disabled, q("#preset-overwrite-target").textContent];
  change("#preset-store-name", "", "input");
  q("#preset-overwrite").click();
  q("#preset-save").click();
  await wait();
  const blank = [active(), q("#preset-load").disabled, q("#preset-overwrite").checked];
  const rows = q("#preset-directory tbody").rows.length;
  q("#close-presets").click();
  return { start, empty, nameConfirmation, stored, factory, factoryMuted, recalled, overwrite, blank, rows };
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mini-preset-ui-"));
app.setPath("userData", profile);
app.setAppPath(path.join(__dirname, ".."));
app.once("browser-window-created", (_event, win) => {
  win.webContents.once("did-finish-load", async () => {
    try {
      for (const [lang, model] of [["en", "4x4MINI V010"], ["de", "4x4MINIPRO V010"]]) {
        const v = await win.webContents.executeJavaScript(`(${exercise})("${lang}", "${model}")`);
        assert.match(v.start, /U07.*Unsaved Live/);
        assert.equal(v.rows, 31);
        assert.ok(v.empty && v.factory);
        assert.match(v.stored, /U02.*Bühne € – Über/);
        assert.match(v.nameConfirmation, /U02.*Bühne € – Über/);
        assert.equal(v.factoryMuted, false);
        assert.deepEqual(v.recalled.slice(0, 2), [v.stored, true]);
        assert.match(v.recalled[2], /1 ms.*Analog/i);
        assert.ok(v.overwrite[0]);
        assert.match(v.overwrite[1], /U30.*Syn U30 recall/);
        assert.deepEqual(v.blank, ["U30", false, false]);
      }
      console.log("Mini and Mini Pro offline preset controls and settings readback passed.");
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
process.on("exit", () => fs.rmSync(profile, { recursive: true, force: true }));
require("../dist/src/main.js");
