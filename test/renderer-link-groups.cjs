// Run with npx electron test/renderer-link-groups.cjs (use xvfb-run on headless Linux).
const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

function inspectLinkGroups(firmware, transport) {
  const channel = document.querySelector("#settings-channel");
  const showChannel = index => {
    channel.value = String(index);
    channel.dispatchEvent(new Event("change"));
    const label = document.querySelector("#settings-link-group");
    return label.hidden ? null : label.textContent.trim();
  };

  const outputs = firmware.startsWith("DSP204") ? 4 : firmware.startsWith("DSP206") ? 6 : 0;
  const lastOutput = outputs + 3;
  const linked = { owner: 0, members: outputs ? [0, 1] : [0, 2, 3] };
  const outputGroup = { owner: 4, members: [4, lastOutput] };
  const channels = (outputs ? [
    { index: 0, name: "InA", linkGroup: linked },
    { index: 1, name: "InB", linkGroup: linked },
    ...Array.from({ length: outputs }, (_, output) => {
      const index = 4 + output;
      const linkGroup = index === 4 || index === lastOutput ? outputGroup
        : index === 5 ? { owner: 5, members: [5] } : null;
      return { index, name: `Out${output + 1}`, linkGroup };
    }),
  ] : [
    { index: 0, name: "InA", linkGroup: linked },
    { index: 1, name: "InB", linkGroup: { owner: 1, members: [1] } },
    { index: 2, name: "InC", linkGroup: linked },
    { index: 3, name: "InD", linkGroup: linked },
    { index: 4, name: "Out1", linkGroup: null },
  ]).map(values => ({
    ...values,
    crossover: { hp: {}, lp: {} },
  }));
  updateSnapshot({ ...snapshot, phase: "connected", firmware, transport, channels });
  const indexes = outputs ? [0, 5, lastOutput, 6] : [0, 1, 3, 4];
  selectLanguage("en");
  document.querySelector("#open-channel-settings").click();
  const english = indexes.map(showChannel);

  const readOnly = document.querySelector("#channel-settings").dataset.readOnly === "true";

  selectLanguage("de");
  const german = indexes.map(showChannel);

  document.querySelector("#channel-settings").close();
  return { english, german, readOnly };
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { partition: "link-groups-test" } });
  await window.loadFile(path.join(__dirname, "../ui/index.html"));
  for (const [firmware, transport, outputs] of [
    ["DSP408 V0104", "usb"], ["DSP408 V0104P", "tcp"], ["FIR408 V0113P", "tcp"], ["FIR408 V0115P", "tcp"],
    ["DSP204 V0104", "usb", 4], ["DSP206 V0104P", "usb", 6],
  ]) {
    const result = await window.webContents.executeJavaScript(
      `(${inspectLinkGroups})(${JSON.stringify(firmware)}, ${JSON.stringify(transport)})`);
    assert.equal(result.readOnly, transport === "usb" || ["DSP408 V0104P", "FIR408 V0115P"].includes(firmware));
    assert.deepEqual(result.english, [
      `Link group · InA (owner) · Peers: ${outputs ? "InB" : "InC, InD"}`,
      "Link group · Independent",
      outputs ? `Link group · Out1 (owner) · Peers: Out${outputs}` : "Link group · InA (owner) · Peers: InC, InD",
      "Link group · Unknown",
    ]);
    assert.deepEqual(result.german, [
      `Verknüpfungsgruppe · InA (Führungskanal) · Weitere Kanäle: ${outputs ? "InB" : "InC, InD"}`,
      "Verknüpfungsgruppe · Unabhängig",
      outputs ? `Verknüpfungsgruppe · Out1 (Führungskanal) · Weitere Kanäle: Out${outputs}`
        : "Verknüpfungsgruppe · InA (Führungskanal) · Weitere Kanäle: InC, InD",
      "Verknüpfungsgruppe · Unbekannt",
    ]);
  }
  console.log("Link groups show owner, peers, independent and unknown in English and German.");
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
