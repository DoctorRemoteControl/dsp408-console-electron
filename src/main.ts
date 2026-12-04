import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MiniSimulationAction } from './mini-simulation.js';
import { DesktopDevices } from './desktop-devices.js';
import type { DesktopController } from './controller.js';
import { exportFirCoefficients } from './fir-export.js';
import { listUsbDevices } from './usb-transport.js';
import type {
  ChannelLinkEditPlan, ChannelLinkOperation, CompressorValues, CrossoverPass, DesktopTarget, FirGeneratorValues, FirMode, GateValues, LimiterValues, MiniFirmware, PeqValues, ReviewedActivePreset, TestToneSource,
} from './types.js';

const appData = app.getPath('appData');
if (app.getPath('userData') === join(appData, app.getName())) {
  const existingProfile = join(appData, 'DSP408 Controller');
  mkdirSync(existingProfile, { recursive: true });
  app.setPath('userData', existingProfile);
}

const devices = new DesktopDevices();
const page = join(app.getAppPath(), 'console', 'index.html');
const pageUrl = pathToFileURL(page);
function isConsoleUrl(value: string | undefined): boolean {
  if (!value) return false;
  const url = new URL(value);
  return url.protocol === pageUrl.protocol && url.host === pageUrl.host && url.pathname === pageUrl.pathname &&
    url.searchParams.get('host') === 'desktop' &&
    [...url.searchParams.keys()].every(key => key === 'host' || key === 'lang') &&
    (!url.searchParams.has('lang') || ['en', 'de'].includes(url.searchParams.get('lang')!));
}
let window: BrowserWindow | null = null;

function requireAppWindow(event: IpcMainInvokeEvent): BrowserWindow {
  if (!window || event.sender !== window.webContents || !isConsoleUrl(event.senderFrame?.url) ||
      event.senderFrame?.parent) {
    throw new Error('This request does not belong to the controller window.');
  }
  return window;
}

function handleController<Args extends unknown[], Result>(
  channel: string, operation: (controller: DesktopController, ...args: Args) => Result,
): void {
  ipcMain.handle(channel, (event, identity: string, ...args: Args) => {
    requireAppWindow(event);
    return operation(devices.controller(identity), ...args);
  });
}

function registerHandlers(): void {
  ipcMain.handle('dsp:selection', event => {
    requireAppWindow(event);
    return devices.selection();
  });
  ipcMain.handle('dsp:devices', event => {
    requireAppWindow(event);
    return devices.list();
  });
  ipcMain.handle('dsp:device-snapshot', (event, id: string) => {
    requireAppWindow(event);
    return devices.deviceSnapshot(id);
  });
  ipcMain.handle('dsp:mini-simulation', (event, identity: string, firmware: MiniFirmware, request: MiniSimulationAction) => {
    requireAppWindow(event);
    return devices.simulate(identity, firmware, request);
  });
  ipcMain.handle('dsp:snapshot', (event, identity: string) => {
    requireAppWindow(event);
    return devices.selectedSnapshot(identity);
  });
  ipcMain.handle('dsp:usb-devices', event => {
    requireAppWindow(event);
    return listUsbDevices();
  });
  ipcMain.handle('dsp:connect', (event, target: DesktopTarget, plans: readonly ChannelLinkEditPlan[], identity: string) => {
    requireAppWindow(event);
    return devices.connect(target, plans, identity);
  });
  ipcMain.handle('dsp:select-device', (event, id: string, identity: string) => {
    requireAppWindow(event);
    return devices.select(id, identity);
  });
  ipcMain.handle('dsp:disconnect', (event, identity: string) => {
    requireAppWindow(event);
    return devices.disconnect(identity);
  });
  handleController('dsp:channel-name', (controller, index: number, name: string, revision: string) =>
    controller.setChannelName(index, name, revision));
  handleController('dsp:fir-mode', (controller, index: number, mode: FirMode, expectedMode: FirMode) =>
    controller.setFirMode(index, mode, expectedMode));
  handleController('dsp:fir-generators', (controller) =>
    controller.getFirGenerators());
  handleController('dsp:fir-generator', (controller, index: number, values: FirGeneratorValues, revision: string) =>
    controller.setFirGenerator(index, values, revision));
  handleController('dsp:fir-backup', (controller, index: number) => controller.readFirBackup(index));
  ipcMain.handle('dsp:fir-export', (event, identity: string, index: number, language: 'en' | 'de') => {
    const parent = requireAppWindow(event);
    const controller = devices.controller(identity);
    if (language !== 'en' && language !== 'de') throw new Error('Invalid export language.');
    return exportFirCoefficients(() => controller.readFirCoefficients(index), async () => {
      requireAppWindow(event);
      devices.controller(identity);
      const channel = controller.getSnapshot().channels[index].name;
      const german = language === 'de';
      const selection = await dialog.showSaveDialog(parent, {
        title: german ? 'FIR-Koeffizienten exportieren' : 'Export FIR coefficients',
        defaultPath: `DSP408-${channel}-FIR-512.txt`,
        filters: [{ name: german ? 'Textdateien' : 'Text files', extensions: ['txt'] }],
      }).catch(error => {
        throw new Error('The FIR coefficient save dialog could not be opened.', { cause: error });
      });
      if (selection.canceled) return undefined;
      requireAppWindow(event);
      devices.controller(identity);
      return selection.filePath;
    });
  });
  handleController('dsp:gain', (controller, index: number, value: number, baseline?: number) =>
    controller.setGain(index, value, baseline));
  handleController('dsp:mute', (controller, index: number, value: boolean, baseline?: boolean) =>
    controller.setMute(index, value, baseline));
  handleController('dsp:delay', (controller, index: number, value: number, baseline?: number) =>
    controller.setDelay(index, value, baseline));
  handleController('dsp:polarity', (controller, index: number, value: boolean, baseline?: boolean) =>
    controller.setPolarity(index, value, baseline));
  handleController('dsp:presets', (controller) =>
    controller.getPresets());
  handleController('dsp:preset-recall', (controller, slot: number, revision: string, active?: ReviewedActivePreset) =>
    controller.recallPreset(slot, revision, active));
  handleController('dsp:preset-store', (controller, slot: number, name: string, revision: string, overwrite: boolean, active?: ReviewedActivePreset) =>
    controller.storePreset(slot, name, revision, overwrite, active));
  handleController('dsp:mini-settings', (controller) =>
    controller.getMiniSettings());
  handleController('dsp:test-tone', (controller) =>
    controller.getTestTone());
  handleController('dsp:test-tone-source', (controller, source: TestToneSource, baseline?: readonly number[]) =>
    controller.setTestToneSource(source, baseline));
  handleController('dsp:test-tone-sine', (controller, selector: number, baseline?: readonly number[]) =>
    controller.setTestToneSine(selector, baseline));
  handleController('dsp:limiters', (controller) =>
    controller.getLimiters());
  handleController('dsp:limiter-write', (controller, index: number, values: LimiterValues, revision: string) =>
    controller.setLimiter(index, values, revision));
  handleController('dsp:gates', (controller) =>
    controller.getGates());
  handleController('dsp:gate', (controller, index: number, values: GateValues, revision: string) =>
    controller.setGate(index, values, revision));
  handleController('dsp:compressors', (controller) =>
    controller.getCompressors());
  handleController('dsp:compressor', (controller, index: number, values: CompressorValues, revision: string) =>
    controller.setCompressor(index, values, revision));
  handleController('dsp:matrix-read', (controller) =>
    controller.getMatrix());
  handleController('dsp:matrix-route', (controller, index: number, mask: number, revision: string) =>
    controller.setRoute(index, mask, revision));
  handleController('dsp:matrix-gain', (controller, index: number, input: number, db: number, revision: string) =>
    controller.setMatrixGain(index, input, db, revision));
  handleController('dsp:peq-read', (controller, index: number) =>
    controller.getPeq(index));
  handleController('dsp:peq-write', (controller, index: number, band: number, values: PeqValues, revision: string) =>
    controller.setPeq(index, band, values, revision));
  handleController('dsp:link-plan', (controller, operation: ChannelLinkOperation, channels: readonly number[]) =>
    controller.planChannelLinkEdit(operation, channels));
  handleController('dsp:link-apply', (controller, plan: ChannelLinkEditPlan, resume: boolean) =>
    controller.applyChannelLinkEdit(plan, resume));
  handleController('dsp:crossover', (controller, index: number, pass: CrossoverPass, frequencyHz: number, mode: string, revision: string) =>
    controller.setCrossover(index, pass, frequencyHz, mode, revision));
}

async function openWindow(): Promise<void> {
  const created = new BrowserWindow({
    title: app.getName(),
    width: 1150,
    height: 820,
    minWidth: 640,
    minHeight: 520,
    backgroundColor: '#111614',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(__dirname, 'preload.js'),
    },
  });
  window = created;
  // Chromium checks JSON module imports against connect-src. Limit file access to the packaged console.
  const consoleDirectory = dirname(page);
  const consoleFiles = new Set(readdirSync(consoleDirectory, { withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => pathToFileURL(join(consoleDirectory, entry.name)).href));
  created.webContents.session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (details, callback) => {
    const url = new URL(details.url);
    url.search = '';
    url.hash = '';
    callback({ cancel: !consoleFiles.has(url.href) });
  });
  created.webContents.session.webRequest.onHeadersReceived({ urls: ['file://*/*'] }, (details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' https://api.openai.com/v1/responses http://127.0.0.1:17840; object-src 'none'; frame-src 'none'",
    ] } });
  });
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  created.webContents.on('will-navigate', event => {
    if (!isConsoleUrl(event.url)) event.preventDefault();
  });
  created.webContents.session.setPermissionRequestHandler((_page, _permission, callback) => callback(false));
  created.webContents.on('render-process-gone', () => {
    if (window === created) devices.disconnectAll();
  });
  created.on('closed', () => {
    if (window === created) {
      window = null;
      devices.disconnectAll();
    }
  });
  created.once('ready-to-show', () => created.show());
  await created.loadFile(page, { query: { host: 'desktop' } });
}

function showController(): void {
  void openWindow().catch(error => {
    console.error('The controller window could not be opened.', error);
    app.exit(1);
  });
}

void app.whenReady().then(() => {
  registerHandlers();
  showController();
  app.on('activate', () => {
    if (!window) showController();
  });
});

app.on('before-quit', () => devices.disconnectAll());
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
