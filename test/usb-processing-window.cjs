// Run with playwright-core on NODE_PATH after npm run build. Only the HID handle is simulated.
const assert = require("node:assert/strict");
const { join } = require("node:path");
const root = join(__dirname, "..");

if (process.versions.electron) {
  const { app } = require("electron");
  const hid = require("../dist/src/usb-transport.js");
  const { usbProcessingPeer } = require("../dist/test/usb-processing-fixture.js");
  const devices = ["FIR408 V0113P", "DSP408 V0104"].map((name, i) => ({
    name, path: "/dev/hidraw" + (8 + i), accessible: true, peer: usbProcessingPeer(name)
  }));
  hid.listUsbDevices = async () => devices.map(({ name, path, accessible }) => ({ name, path, accessible }));
  hid.UsbTransport.connect = async path => devices.find(device => device.path === path).peer.open();
  global.getFixtureWrites = name => devices.find(device => device.name === name).peer.requests
    .filter(packet => [0x30, 0x31, 0x32, 0x33, 0x34, 0x3e, 0x3f, 0x4c].includes(packet[3])).map(packet => packet.subarray(3).toString("hex"));
  app.setAppPath(root);
  require("../dist/src/main.js");
} else {
  exercise().catch(error => { console.error(error); process.exitCode = 1; });
}

async function exercise() {
  const { mkdtemp, rm } = require("node:fs/promises");
  const { tmpdir } = require("node:os");
  const { _electron } = require("playwright-core");
  const profile = await mkdtemp(join(tmpdir(), "dsp408-usb-window-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    app = await _electron.launch({ executablePath: require("electron"), args: [__filename, "--user-data-dir=" + profile], env });
    const page = await app.firstWindow();
    page.setDefaultTimeout(6000);
    await page.addInitScript(() => { window.confirm = () => true; });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const tools = page.getByRole("group", { name: "Dynamics processors" });
    async function selectInD() {
      await page.locator("#nav-inputs").click();
      await page.locator("button[data-channel-tab=InD]").click();
    }
    async function editDynamics(shortcut, op, label, value) {
      await tools.getByRole("button", { name: shortcut, exact: true }).click();
      const form = page.locator('form[data-op="' + op + '"]');
      const field = form.getByLabel(label, { exact: true });
      await field.fill(value);
      if (op === "limiter") await form.getByRole("button", { name: "Apply", exact: true }).click();
      else await field.press("Enter");
      await form.getByText("Change confirmed", { exact: true }).waitFor();
    }
    for (const [i, name] of ["FIR408 V0113P", "DSP408 V0104"].entries()) {
      const form = page.locator("#host-connection form");
      await form.getByLabel("Connection type").selectOption("usb");
      await form.getByLabel("Device", { exact: true }).selectOption({ label: name });
      await page.locator("#host-connect").click();
      const input = page.locator('.channel[data-channel="InA"]');
      await input.locator(".strip-disclosure").click();
      if (i === 0) {
        const slider = input.getByRole("slider", { name: "Target gain for InA" });
        assert.deepEqual(await slider.evaluate(field => [field.min, field.max, field.step]), ["0", "400", "1"]);
        await slider.fill("71");
        assert.equal(await slider.getAttribute("aria-valuetext"), "-24.5 dB");
        await input.getByText(/Gain confirmed/).waitFor();
        assert.equal(await slider.inputValue(), "71");
        assert.match(await input.locator(".gain-now").textContent(), /[−-]24\.5/);
      } else {
        await input.getByText("Gain is read-only on this channel").waitFor();
        assert.equal(await input.locator(".gain-form").isVisible(), false);
      }
      await page.locator("#nav-outputs").click();
      await page.locator("#nav-crossover").click();
      await page.locator("button[data-channel-tab=Out8]").click();
      const output = page.locator("#crossover-editor-Out8");
      const filters = output.locator('form[data-op="crossover"]');
      if (i === 0) {
        const hp = filters.first(), lp = filters.last();
        await hp.getByLabel("Cutoff (Hz)").fill("20160");
        await hp.getByLabel("Mode", { exact: true }).selectOption("lr48");
        await hp.getByRole("button", { name: "Apply high-pass" }).click();
        await hp.getByText("Change confirmed", { exact: true }).waitFor();
        await lp.getByLabel("Cutoff (Hz)").fill("1000");
        await lp.getByLabel("Mode", { exact: true }).selectOption("bs24");
        await lp.getByRole("button", { name: "Apply low-pass" }).click();
        await lp.getByText("Change confirmed", { exact: true }).waitFor();
        const pathForm = output.locator('form[data-op="fir-mode"]');
        const mode = pathForm.getByLabel("FIR/IIR mode");
        await mode.selectOption("fir");
        await pathForm.getByRole("button", { name: "Apply" }).click();
        await output.getByRole("heading", { name: "FIR generator" }).waitFor();
        await pathForm.getByText("Change confirmed", { exact: true }).waitFor();
        assert.equal(await hp.isVisible(), false);
        await output.getByRole("button", { name: "Read FIR generator" }).click();
        await output.getByText("Read-only over this USB connection", { exact: true }).waitFor();
        await mode.selectOption("iir");
        await pathForm.getByRole("button", { name: "Apply" }).click();
        await hp.waitFor();
        assert.equal(await hp.getByLabel("Cutoff (Hz)").inputValue(), "20158.74");
        assert.equal(await lp.getByLabel("Mode", { exact: true }).inputValue(), "bs24");
      } else {
        assert.equal(await filters.count(), 0);
        assert.equal(await output.locator('form[data-op="fir-mode"]').count(), 0);
      }
      await editDynamics("Limiter", "limiter", "Knee (dB)", "3");
      await page.locator("#nav-eq").click();
      assert.equal(await page.locator("button[data-channel-tab][aria-current=page]").getAttribute("data-channel-tab"), "Out8");
      const eq = page.locator(".eq-editor");
      await eq.getByRole("group", { name: "EQ bands" }).getByRole("button", { name: "Band 9", exact: true }).click();
      const bandGain = eq.getByLabel("Gain (dB)", { exact: true });
      await bandGain.fill("2");
      await bandGain.press("Enter");
      await eq.getByText("Change confirmed", { exact: true }).waitFor();
      if (i === 0) await selectInD();
      await editDynamics("Compressor", i === 0 ? "input-compressor" : "output-compressor", "Threshold (dB)", "-6");
      if (i !== 0) await selectInD();
      await editDynamics("Gate", "gate", "Attack (ms)", "101");
      assert.deepEqual(await app.evaluate((_electron, id) => global.getFixtureWrites(id), name), [
        ...(i === 0 ? ["34004700", "320b2c01140c", "310baa00091d", "4c0b01", "4c0b00"] : []),
        i === 0 ? "3f0b0f00090063000300b400" : "3f0b090063000300b400", "330b088c00aa00150000",
        i === 0 ? "30030f00090063000400a800aa00a609" : "300b0f00090063000400a800", "3e03640009000900b400"
      ]);
      await page.locator("#host-connection summary").click();
      await page.locator("#host-disconnect").click();
    }
    assert.deepEqual(errors, []);
    console.log("FIR408 USB confirmed gain, both stored crossover passes and FIR/IIR selection. Both HID fixtures confirmed EQ and dynamics.");
  } finally {
    await app?.close();
    await rm(profile, { recursive: true, force: true });
  }
}
