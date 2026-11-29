// Run with npx electron test/renderer-icons.cjs (use xvfb-run on headless Linux).
const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

function inspectControls(language) {
  const selector = document.querySelector("#language");
  selector.value = language;
  selector.dispatchEvent(new Event("change"));

  const actions = [...document.querySelectorAll('button[id^="close-"], button[id$="-refresh"]')];
  const navigation = [...document.querySelectorAll('button[aria-haspopup="dialog"]')];
  const hasIcon = element => {
    const glyph = element.querySelector('svg[aria-hidden="true"] use');
    return Boolean(glyph && document.getElementById(glyph.href.baseVal.slice(1))?.childElementCount);
  };

  return {
    actions: actions.map(b => ({ id: b.id, name: b.getAttribute("aria-label"), hint: b.title, icon: hasIcon(b) })),
    navigation: navigation.map(b => ({ id: b.id, label: b.textContent.trim(), icon: hasIcon(b), visible: b.checkVisibility() })),
    crossover: hasIcon(document.querySelector("#settings-crossover-title")),
  };
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { partition: "icons-test" } });
  await window.loadFile(path.join(__dirname, "../ui/index.html"));

  // Switching twice also catches icons lost when the translation replaces a button's text.
  for (const [language, close, refresh] of [["de", "Schließen", "Bänder aktualisieren"], ["en", "Close", "Refresh bands"]]) {
    const controls = await window.webContents.executeJavaScript(`(${inspectControls})("${language}")`);
    for (const action of controls.actions) {
      assert.ok(action.icon && action.name, `${action.id} needs an icon and an accessible name`);
      assert.equal(action.hint, action.name, action.id);
      if (action.id.startsWith("close-")) assert.equal(action.name, close, action.id);
      if (action.id === "peq-refresh") assert.equal(action.name, refresh);
    }
    for (const button of controls.navigation) {
      assert.ok(button.label && button.icon, `${button.id} needs its label and icon`);
      assert.equal(button.visible, false, `${button.id} must stay hidden while disconnected`);
    }
    assert.ok(controls.crossover, "The crossover heading keeps its icon");
  }
  console.log("Renderer icon labels and disconnected visibility passed in German and English.");
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
