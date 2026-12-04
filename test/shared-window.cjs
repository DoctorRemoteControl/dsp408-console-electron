// Run after building with playwright-core on NODE_PATH. Pass the packaged executable to test an independent installation.
const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { _electron } = require("playwright-core");
const { encodeFrame } = require("../dist/src/protocol.js");
const { simulatedDsp, interruptedCompactLinkDsp } = require("../dist/test/simulated-dsp.js");

async function connectTcp(page, port) {
  const form = page.locator("#host-connection form");
  await form.getByLabel("Connection type").selectOption("tcp");
  await form.getByLabel("DSP address").fill("127.0.0.1");
  await form.getByLabel("Port").fill(String(port));
  await page.locator("#host-connect").click();
}

async function checkLinkRecovery(page) {
  const peer = await interruptedCompactLinkDsp();
  const writes = () => peer.requests.filter(packet => packet[3] === 0x3b).map(packet => [...packet.subarray(4)]);
  try {
    await page.locator("#active-device-trigger").click();
    await page.locator("#host-disconnect").click();
    await connectTcp(page, peer.target.port);
    await page.locator("#nav-outputs").click();
    await page.locator("#nav-channel").click();
    const panel = page.locator(".control-card").filter({ has: page.getByRole("heading", { name: "Channel links", exact: true }) });
    await panel.getByLabel("Bank").selectOption("outputs");
    await panel.getByLabel("Out1", { exact: true }).check();
    await panel.getByLabel("Out4", { exact: true }).check();
    await panel.getByRole("button", { name: "Review link edit" }).click();
    await panel.getByText("Out1 leads · Followers Out4").waitFor();
    await panel.getByText("The leader's processing settings replace the followers' settings.").waitFor();
    assert.deepEqual(writes(), []);
    const apply = panel.getByRole("button", { name: "Apply or resume saved link edit" });
    await apply.click();
    await panel.getByText(/The link plan is still saved/).waitFor();
    assert.deepEqual(writes(), [[2, 9]]);

    // The new renderer must recover the persisted plan for this exact TCP peer.
    await page.reload();
    await connectTcp(page, peer.target.port);
    await page.locator("#nav-outputs").click();
    await page.locator("#nav-channel").click();
    await panel.getByText("Out1 leads · Followers Out4").waitFor();
    assert.deepEqual(writes(), [[2, 9]]);
    await apply.click();
    await panel.getByText("Channel links confirmed by DSP readback.").waitFor();
    assert.deepEqual(writes(), [[2, 9], [5, 0]]);
    await panel.getByLabel("Operation").selectOption("dissolve");
    await panel.getByLabel("Bank").selectOption("outputs");
    await panel.getByRole("radio", { name: /Out1.*Out4/ }).check();
    await panel.getByRole("button", { name: "Review link edit" }).click();
    await panel.getByText("Each channel keeps its current stored settings.").waitFor();
    await panel.getByRole("button", { name: "Discard saved link plan" }).click();
    await apply.waitFor({ state: "hidden" });
    assert.deepEqual(writes(), [[2, 9], [5, 0]]);
  } finally {
    await peer.close();
  }
}

async function exercise() {
  const profile = await mkdtemp(join(tmpdir(), "dsp408-shared-window-"));
  let exporting = false;
  const dsp = await simulatedDsp("FIR408 V0113P", "normal", (request, reply) => {
    if (!exporting || request[3] !== 0x56) return reply;
    const window = request.readUInt16LE(5);
    const payload = Buffer.alloc(59, 0xff);
    payload.set([1, 0, 56, 0x56, 0, window >>> 8, window & 0xff]);
    for (let i = 0; i < 13; i++) {
      const tap = window * 13 + i;
      if (tap < 512) payload.writeFloatLE(tap / 512, 7 + i * 4);
    }
    return encodeFrame(payload);
  });
  const executablePath = process.argv[2] || require("electron");
  const args = process.argv[2] ? [] : [resolve(__dirname, "..")];
  args.push("--user-data-dir=" + profile);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    app = await _electron.launch({ executablePath, args, cwd: profile, env, timeout: 20000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(7500);
    // Electron uses a native dialog for window.confirm. Keep simulator approvals
    // deterministic after every navigation, including the interrupted link edit.
    await page.addInitScript(() => { window.confirm = () => true; });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.locator("#host-connect").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("host"), "desktop");
    const security = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
    );
    assert.equal(security.contextIsolation, true);
    assert.equal(security.nodeIntegration, false);
    assert.equal(security.sandbox, true);
    const injected = await page.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = 'document.body.dataset.inlineScriptExecuted = "true";';
      document.head.append(script);
      return document.body.dataset.inlineScriptExecuted;
    });
    assert.equal(injected, undefined, "The desktop page must enforce its local Content Security Policy");
    const form = page.locator("#host-connection form");
    await connectTcp(page, dsp.target.port);
    await page.waitForFunction(() => document.querySelectorAll(".channel-led").length === 12);
    const settings = page.locator("#nav-diagnostics");
    const settingsIcon = await settings.getAttribute("data-icon");
    const gear = await settings.screenshot();
    await settings.evaluate(button => { button.dataset.icon = "close"; });
    const close = await settings.screenshot();
    await settings.evaluate((button, icon) => { button.dataset.icon = icon; }, settingsIcon);
    assert.ok(!gear.equals(close), "The local desktop page must paint distinct control symbols under its CSP");
    await page.locator("#nav-outputs").click();
    await page.locator("button[data-channel-tab=Out8]").click();
    await page.locator("#nav-eq").click();
    assert.equal(await page.locator("button[data-channel-tab][aria-current=page]").getAttribute("data-channel-tab"), "Out8");
    await page.locator(".eq-point").first().waitFor();
    assert.equal(await page.locator(".eq-point").count(), 9);
    exporting = true;
    await page.locator("#nav-inputs").click();
    await page.locator("#nav-channel").click();
    await page.getByRole("button", { name: "View FIR curve" }).click();
    const firCurve = page.getByRole("dialog", { name: "FIR curve · InA" });
    await firCurve.getByText("No FIR filename stored").waitFor();
    await firCurve.locator("path[data-curve][d]").waitFor({ state: "attached" });
    await firCurve.getByRole("button", { name: "Close" }).click();
    await page.locator("#nav-diagnostics").click();
    const filename = join(profile, "fir-export.txt");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ filePath, canceled: false });
    }, filename);
    await page.getByRole("button", { name: "Save FIR file for InA" }).click();
    await page.getByText("File saved", { exact: true }).waitFor();
    const saved = (await readFile(filename, "utf8")).trim().split(/\r?\n/).map(Number);
    assert.equal(saved.length, 512);
    assert.equal(saved[511], 511 / 512);
    await page.locator("#ui-language").selectOption("de");
    await page.waitForFunction(
      () => document.documentElement.lang === "de" && document.querySelectorAll(".channel-led").length === 12
    );
    await page.locator("#active-device-trigger").click();
    await page.locator("#host-disconnect").click();
    await page.locator("#host-connect").waitFor();
    const picker = form.locator("select").first();
    await picker.selectOption("simulation");
    await form.locator("select").last().selectOption("4x4MINIPRO V010");
    await page.locator("#host-connect").click();
    await page.waitForFunction(() => document.querySelectorAll(".channel-led").length === 8);
    assert.match(await page.locator("#active-device-trigger").textContent(), /4x4MINIPRO/);
    await page.locator("#ui-language").selectOption("en");
    await page.waitForFunction(
      () => document.documentElement.lang === "en" && document.querySelectorAll(".channel-led").length === 8
    );
    const mute = page.locator('.channel[data-channel="Out1"] .mute');
    if ((await mute.getAttribute("aria-pressed")) !== "true") await mute.click();
    await page.waitForFunction(
      () => document.querySelector('.channel[data-channel="Out1"] .mute').getAttribute("aria-pressed") === "true"
    );
    await page.locator("#open-presets").click();
    await page.locator("#open-presets[aria-current=page]").waitFor();
    await page.getByRole("button", { name: "Read preset list" }).click();
    await page.locator('.preset-slot[data-slot="U02"]').click();
    assert.equal(await page.locator("#mini-preset-slot").inputValue(), "U02");
    await page.locator("#mini-preset-name").fill("Bühne €");
    await page.getByRole("button", { name: "Save preset", exact: true }).click();
    await page.getByText(/Saved in simulator.*U02/).waitFor();
    await page.locator("#mini-preset-slot").selectOption("F00");
    await page.getByRole("button", { name: "Load preset", exact: true }).click();
    await page.getByText(/Loaded in simulator.*F00/).waitFor();
    await page.locator("#mini-preset-slot").selectOption("U02");
    await page.getByRole("button", { name: "Load preset", exact: true }).click();
    await page.getByText(/Loaded in simulator.*U02/).waitFor();
    await page.locator("#nav-common").click();
    await page.locator("#nav-overview").click();
    await page.waitForFunction(
      () => document.querySelector('.channel[data-channel="Out1"] .mute').getAttribute("aria-pressed") === "true"
    );
    await checkLinkRecovery(page);
    assert.deepEqual(errors, []);
    console.log(
      "Electron shared console: TCP Out8 EQ, 512 FIR coefficients, language reload, Mini Pro preset save/recall and interrupted link recovery passed."
    );
  } catch (error) {
    const active = app?.windows()[0];
    if (active)
      console.error(
        (
          await active
            .locator("body")
            .innerText({ timeout: 1000 })
            .catch(() => "")
        ).slice(-1300)
      );
    throw error;
  } finally {
    await app?.close();
    await dsp.close();
    await rm(profile, { recursive: true, force: true });
  }
}
exercise().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
