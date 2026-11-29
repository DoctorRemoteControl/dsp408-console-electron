// Run with npx electron test/renderer-link-groups.cjs (use xvfb-run on headless Linux).
const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

function inspectLinkGroups(firmware, transport) {
  const channel = document.querySelector("#settings-channel");
  const showChannel = index => {
    channel.value = String(index);
    channel.dispatchEvent(new Event("change"));
    return document.querySelector("#settings-link-group")?.textContent.trim();
  };

  const linked = { owner: 0, members: [0, 2, 3] };
  const channels = [
    { index: 0, name: "InA", linkGroup: linked },
    { index: 1, name: "InB", linkGroup: { owner: 1, members: [1] } },
    { index: 2, name: "InC", linkGroup: linked },
    { index: 3, name: "InD", linkGroup: linked },
    { index: 4, name: "Out1", linkGroup: null },
  ].map(values => ({
    ...values,
    crossover: { hp: {}, lp: {} },
  }));
  updateSnapshot({ ...snapshot, phase: "connected", firmware, transport, channels });
  selectLanguage("en");
  document.querySelector("#open-channel-settings").click();
  const english = [0, 1, 3, 4].map(showChannel);

  const readOnly = document.querySelector("#channel-settings").dataset.readOnly === "true";

  selectLanguage("de");
  const german = [0, 1, 3, 4].map(showChannel);

  updateSnapshot({ ...snapshot, firmware: "DSP408 V0104P" });
  render();
  document.querySelector("#channel-settings").close();
  return { english, german, readOnly, unsupportedHidden: document.querySelector("#settings-link-group")?.hidden };
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { partition: "link-groups-test" } });
  await window.loadFile(path.join(__dirname, "../ui/index.html"));
  for (const [firmware, transport] of [["DSP408 V0104", "usb"], ["FIR408 V0113P", "tcp"], ["FIR408 V0115P", "tcp"]]) {
    const result = await window.webContents.executeJavaScript(
      `(${inspectLinkGroups})(${JSON.stringify(firmware)}, ${JSON.stringify(transport)})`);
    assert.equal(result.readOnly, transport === "usb" || firmware === "FIR408 V0115P");
    assert.deepEqual(result.english, [
      "Link group · InA (owner) · Peers: InC, InD",
      "Link group · Independent",
      "Link group · InA (owner) · Peers: InC, InD",
      "Link group · Unknown",
    ]);
    assert.deepEqual(result.german, [
      "Verknüpfungsgruppe · InA (Führungskanal) · Weitere Kanäle: InC, InD",
      "Verknüpfungsgruppe · Unabhängig",
      "Verknüpfungsgruppe · InA (Führungskanal) · Weitere Kanäle: InC, InD",
      "Verknüpfungsgruppe · Unbekannt",
    ]);
    assert.equal(result.unsupportedHidden, true);
  }
  console.log("Link groups show owner, peers, independent and unknown in English and German.");
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
