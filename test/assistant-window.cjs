// Run after npm run build, with playwright-core on NODE_PATH.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { _electron } = require("playwright-core");

test("the desktop assistant connects only to the Responses endpoint and the loopback companion", { timeout: 15000 }, async context => {
  const traffic = [];
  const fixture = createServer((request, response) => {
    traffic.push([request.method, request.headers.origin]);
    response.setHeader("Access-Control-Allow-Origin", request.headers.origin || "");
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
      response.setHeader("Access-Control-Allow-Methods", "POST");
      response.setHeader("Access-Control-Allow-Private-Network", "true");
      response.writeHead(204);
      return response.end();
    }
    if (request.url !== "/v1/attach" || request.headers.authorization !== "Bearer fixture") {
      response.writeHead(403);
      return response.end();
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ session: "desktop-fixture" }));
  });
  await new Promise((resolve, reject) => {
    fixture.once("error", reject);
    fixture.listen(0, "127.0.0.1", resolve);
  });
  context.after(() => new Promise(resolve => fixture.close(resolve)));
  const profile = await mkdtemp(join(tmpdir(), "dsp408-companion-window-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // Keep the renderer URL and policy intact while leaving any running companion alone.
  const companionMapping = "--host-resolver-rules=MAP 127.0.0.1:17840 127.0.0.1:" + fixture.address().port;
  const app = await _electron.launch({
    executablePath: require("electron"), args: [resolve(__dirname, ".."), "--user-data-dir=" + profile, companionMapping], cwd: profile, env,
  });
  context.after(async () => { await app.close(); await rm(profile, { recursive: true, force: true }); });
  const page = await app.firstWindow();
  await page.locator("#host-connect").waitFor();
  const tools = await page.evaluate(async () =>
    (await import("./assistant-tools.json", { with: { type: "json" } })).default);
  assert(tools.some(tool => tool.name === "dsp_status"));
  const outsideConsole = await page.evaluate(() => fetch("../package.json").then(() => true, () => false));
  assert.equal(outsideConsole, false, "file requests are confined to the bundled console");

  const openaiRequests = [];
  await page.route("https://api.openai.com/**", route => {
    openaiRequests.push(route.request().url());
    return route.fulfill({ json: { id: "offline-fixture" } });
  });
  const direct = await page.evaluate(async () => {
    const reply = await fetch("https://api.openai.com/v1/responses", {
      method: "POST", credentials: "omit", redirect: "error",
      headers: { Authorization: "Bearer fixture", "Content-Type": "application/json" }, body: "{}",
    }).catch(() => null);
    return reply?.ok && reply.json();
  });
  assert.deepEqual(direct, { id: "offline-fixture" });
  const otherEndpoint = await page.evaluate(() => fetch("https://api.openai.com/v1/files").then(() => true, () => false));
  assert.equal(otherEndpoint, false);
  assert.deepEqual(openaiRequests, ["https://api.openai.com/v1/responses"]);

  const attached = await page.evaluate(async () => {
    const reply = await fetch("http://127.0.0.1:17840/v1/attach", {
      method: "POST", credentials: "omit", redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: "Bearer fixture" }, body: "{}",
    }).catch(() => null);
    return reply?.ok && reply.json();
  });
  assert.deepEqual(attached, { session: "desktop-fixture" }, "the file-based renderer can authenticate to the companion");
  // Electron's bundled file page has local-file privileges and can omit the Origin header.
  const post = traffic.at(-1);
  assert.equal(post[0], "POST");
  assert([undefined, "null", "file://"].includes(post[1]));
  if (traffic.length > 1) assert.deepEqual(traffic.slice(0, -1), [["OPTIONS", post[1]]]);

  const blocked = await page.evaluate(async () => {
    const violation = new Promise(resolve => document.addEventListener("securitypolicyviolation",
      event => resolve([event.effectiveDirective, event.blockedURI]), { once: true }));
    await fetch("http://127.0.0.1:17841/v1/attach").catch(() => {});
    return violation;
  });
  assert.deepEqual(blocked, ["connect-src", "http://127.0.0.1:17841/v1/attach"]);
});
