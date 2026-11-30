// Run after npm run build with playwright-core on NODE_PATH.
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { _electron } = require("playwright-core");

test("a personal key starts chat and reads the selected simulator without a companion", { timeout: 20000 }, async t => {
  const profile = await mkdtemp(join(tmpdir(), "dsp408-direct-chat-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.OPENAI_API_KEY;
  const app = await _electron.launch({
    executablePath: require("electron"),
    args: [resolve(__dirname, ".."), "--user-data-dir=" + profile], cwd: profile, env,
  });
  t.after(async () => { await app.close(); await rm(profile, { recursive: true, force: true }); });
  const page = await app.firstWindow();
  const provider = [], companion = [];
  await page.route("http://127.0.0.1:17840/**", route => {
    companion.push(route.request().url());
    return route.abort();
  });
  await page.route("https://api.openai.com/**", async route => {
    const req = route.request();
    assert.equal(new URL(req.url()).pathname, "/v1/responses");
    if (req.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: {
        "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
      } });
    }
    const body = req.postDataJSON();
    provider.push(body);
    assert.equal(req.headers().authorization, "Bearer simulator-fixture");
    assert.equal(body.store, false);
    const output = provider.length === 1
      ? [{ type: "function_call", call_id: "status-1", name: "dsp_status", arguments: "{}" }]
      : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "The simulator is connected." }] }];
    await route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, json: { status: "completed", output } });
  });

  const selectors = page.locator("#host-connection form select");
  await selectors.first().selectOption("simulation");
  await selectors.nth(1).selectOption("4x4MINI V010");
  await page.locator("#host-connect").click();
  await page.locator("#nav-assistant").click();
  await page.locator("#assistant-direct-key").fill("simulator-fixture", { timeout: 3500 });
  await page.locator("#assistant-direct-save").click();
  assert.equal(provider.length, 0);
  await page.locator("#assistant-message").fill("Which DSP is connected?");
  await page.locator("#assistant-send").click();
  await page.getByText("The simulator is connected.", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(provider.length, 2);
  const result = provider[1].input.find(item => item.type === "function_call_output" && item.call_id === "status-1");
  assert.equal(JSON.parse(result.output).firmware, "4x4MINI V010");
  assert.deepEqual(companion, []);
  assert.equal(await page.locator("#assistant-direct-key").inputValue(), "");
});
