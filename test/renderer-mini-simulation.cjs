// Exercise the real sandboxed desktop entry point with the two native in-memory Mini models.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { app } = require("electron");

async function exercise(win) {
  function evaluate(fn, ...args) {
    return win.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  }
  async function waitFor(fn, ...args) {
    for (let count = 0; count < 150; count++) {
      if (await evaluate(fn, ...args).catch(() => false)) return;
      await delay(35);
    }
    const feedback = await evaluate(() => document.querySelector("#presets-panel")?.innerText?.slice(0,500));
    throw Error("Timed out waiting for " + fn + " " + feedback);
  }
  async function choose(selector, value) {
    await evaluate(
      (sel, val) => {
        const field = document.querySelector(sel);
        field.value = val;
        field.dispatchEvent(new Event("change", { bubbles: true }));
      },
      selector,
      value
    );
  }
  async function click(selector) {
    await waitFor((sel) => document.querySelector(sel) && !document.querySelector(sel).disabled, selector);
    await evaluate((sel) => document.querySelector(sel).click(), selector);
  }
  for (const firmware of ["4x4MINI V010", "4x4MINIPRO V010"]) {
    await waitFor(
      () => document.querySelector("#host-connect") && !document.querySelector("#host-connection form").hidden
    );
    await choose('#host-connection form select:has(option[value="simulation"])', "simulation");
    await waitFor(
      (model) => [...document.querySelectorAll("#host-connection select option")].some((o) => o.value === model),
      firmware
    );
    await choose(`#host-connection form select:has(option[value="${firmware}"])`, firmware);
    await click("#host-connect");
    await waitFor(
      () => document.querySelectorAll(".channel-led").length === 8 && !document.querySelector("#open-presets").disabled
    );
    await evaluate(() => {
      window.confirm = () => true;
    });
    await click("#open-presets");
    await waitFor(() => document.querySelector("#mini-preset-slot")?.options.length === 31);
    await click('.preset-slot[data-slot="U02"] .preset-radio');
    assert.equal(await evaluate(() => document.querySelector("#mini-preset-slot").value), "U02");
    const name = "Bühne € – Über";
    await evaluate((value) => {
      const field = document.querySelector("#mini-preset-name");
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, name);
    await click("#presets-panel form button[type=submit]");
    await waitFor(() => [...document.querySelectorAll("#presets-panel [data-state=success]")].some(node => node.textContent.includes("U02")));
    await choose("#mini-preset-slot", "F00");
    await click("#presets-panel form button[type=button]");
    await waitFor(() => document.querySelector("#mini-preset-name").value === "Default Preset");
    await choose("#mini-preset-slot", "U02");
    await click("#presets-panel form button[type=button]");
    await waitFor((name) => document.querySelector("#mini-preset-name").value === name, name);
    const actual = await evaluate(async (model) => {
      const bridge = window.dsp408;
      const { identity } = await bridge.getSelection();
      return bridge.forSelection(identity).miniSimulation(model, { action: "read" });
    }, firmware);
    assert.equal(actual.active.name, name);
    assert.equal(actual.active.slot, 2);
    await click("#host-disconnect");
  }
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mini-preset-ui-"));
app.setPath("userData", profile);
app.setAppPath(path.join(__dirname, ".."));
app.once("browser-window-created", (_event, win) => {
  win.webContents.once("did-finish-load", () =>
    exercise(win)
      .then(() => {
        console.log("Both Mini simulators saved and recalled the Windows-1252 preset in the shared desktop window.");
        app.exit(0);
      })
      .catch((error) => {
        console.error(error);
        app.exit(1);
      })
  );
});
process.on("exit", () => fs.rmSync(profile, { recursive: true, force: true }));
require("../dist/src/main.js");
