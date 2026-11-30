import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MiniPresetSimulation, type MiniSimulationAction } from './mini-simulation.js';
import type { MiniFirmware } from './types.js';
import { DesktopController } from './controller.js';
import { exportFirCoefficients } from './fir-export.js';
import { listUsbDevices } from './usb-transport.js';
import type {
  ChannelLinkEditPlan, ChannelLinkOperation, CompressorValues, ConnectionTarget, CrossoverPass, FirGeneratorValues, FirMode, GateValues, LimiterValues, PeqValues, ReviewedActivePreset, TestToneSource,
} from './types.js';

const appData = app.getPath('appData');
if (app.getPath('userData') === join(appData, app.getName())) {
  const existingProfile = join(appData, 'DSP408 Controller');
  mkdirSync(existingProfile, { recursive: true });
  app.setPath('userData', existingProfile);
}

const controller = new DesktopController();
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

function registerHandlers(): void {
  const simulations = new Map<MiniFirmware, MiniPresetSimulation>();
  ipcMain.handle('dsp:mini-simulation', (event, firmware: MiniFirmware, request: MiniSimulationAction) => {
    requireAppWindow(event);
    const simulation = simulations.get(firmware) ?? new MiniPresetSimulation(firmware);
    simulations.set(firmware, simulation);
    return simulation.apply(request);
  });
  ipcMain.handle('dsp:snapshot', event => {
    requireAppWindow(event);
    return controller.getSnapshot();
  });
  ipcMain.handle('dsp:usb-devices', event => {
    requireAppWindow(event);
    return listUsbDevices();
  });
  ipcMain.handle('dsp:connect', (event, target: ConnectionTarget, savedLinkPlans?: readonly ChannelLinkEditPlan[]) => {
    requireAppWindow(event);
    return controller.connect(target, savedLinkPlans);
  });
  ipcMain.handle('dsp:disconnect', event => {
    requireAppWindow(event);
    return controller.disconnect();
  });
  ipcMain.handle('dsp:channel-name', (event, index: number, name: string, revision: string) => {
    requireAppWindow(event);
    return controller.setChannelName(index, name, revision);
  });
  ipcMain.handle('dsp:fir-mode', (event, index: number, mode: FirMode, expectedMode: FirMode) => {
    requireAppWindow(event);
    return controller.setFirMode(index, mode, expectedMode);
  });
  ipcMain.handle('dsp:fir-generators', event => {
    requireAppWindow(event);
    return controller.getFirGenerators();
  });
  ipcMain.handle('dsp:fir-generator', (event, index: number, values: FirGeneratorValues, revision: string) => {
    requireAppWindow(event);
    return controller.setFirGenerator(index, values, revision);
  });
  ipcMain.handle('dsp:fir-export', (event, index: number, language: 'en' | 'de') => {
    const parent = requireAppWindow(event);
    if (language !== 'en' && language !== 'de') throw new Error('Invalid export language.');
    return exportFirCoefficients(() => controller.readFirCoefficients(index), async () => {
      requireAppWindow(event);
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
      return selection.filePath;
    });
  });
  ipcMain.handle('dsp:gain', (event, index: number, value: number, baseline?: number) => {
    requireAppWindow(event);
    return controller.setGain(index, value, baseline);
  });
  ipcMain.handle('dsp:mute', (event, index: number, value: boolean, baseline?: boolean) => {
    requireAppWindow(event);
    return controller.setMute(index, value, baseline);
  });
  ipcMain.handle('dsp:delay', (event, index: number, value: number, baseline?: number) => {
    requireAppWindow(event);
    return controller.setDelay(index, value, baseline);
  });
  ipcMain.handle('dsp:polarity', (event, index: number, value: boolean, baseline?: boolean) => {
    requireAppWindow(event);
    return controller.setPolarity(index, value, baseline);
  });
  ipcMain.handle('dsp:presets', event => {
    requireAppWindow(event);
    return controller.getPresets();
  });
  ipcMain.handle('dsp:preset-recall', (event, slot: number, revision: string, active?: ReviewedActivePreset) => {
    requireAppWindow(event);
    return controller.recallPreset(slot, revision, active);
  });
  ipcMain.handle('dsp:preset-store', (event, slot: number, name: string, revision: string, overwrite: boolean, active?: ReviewedActivePreset) => {
    requireAppWindow(event);
    return controller.storePreset(slot, name, revision, overwrite, active);
  });
  ipcMain.handle('dsp:mini-settings', event => {
    requireAppWindow(event);
    return controller.getMiniSettings();
  });
  ipcMain.handle('dsp:test-tone', event => {
    requireAppWindow(event);
    return controller.getTestTone();
  });
  ipcMain.handle('dsp:test-tone-source', (event, source: TestToneSource, baseline?: readonly number[]) => {
    requireAppWindow(event);
    return controller.setTestToneSource(source, baseline);
  });
  ipcMain.handle('dsp:test-tone-sine', (event, selector: number, baseline?: readonly number[]) => {
    requireAppWindow(event);
    return controller.setTestToneSine(selector, baseline);
  });
  ipcMain.handle('dsp:limiters', event => {
    requireAppWindow(event);
    return controller.getLimiters();
  });
  ipcMain.handle('dsp:limiter-write', (event, index: number, values: LimiterValues, revision: string) => {
    requireAppWindow(event);
    return controller.setLimiter(index, values, revision);
  });
  ipcMain.handle('dsp:gates', event => {
    requireAppWindow(event);
    return controller.getGates();
  });
  ipcMain.handle('dsp:gate', (event, index: number, values: GateValues, revision: string) => {
    requireAppWindow(event);
    return controller.setGate(index, values, revision);
  });
  ipcMain.handle('dsp:compressors', event => {
    requireAppWindow(event);
    return controller.getCompressors();
  });
  ipcMain.handle('dsp:compressor', (event, index: number, values: CompressorValues, revision: string) => {
    requireAppWindow(event);
    return controller.setCompressor(index, values, revision);
  });
  ipcMain.handle('dsp:matrix-read', event => {
    requireAppWindow(event);
    return controller.getMatrix();
  });
  ipcMain.handle('dsp:matrix-route', (event, index: number, mask: number, revision: string) => {
    requireAppWindow(event);
    return controller.setRoute(index, mask, revision);
  });
  ipcMain.handle('dsp:matrix-gain', (event, index: number, input: number, db: number, revision: string) => {
    requireAppWindow(event);
    return controller.setMatrixGain(index, input, db, revision);
  });
  ipcMain.handle('dsp:peq-read', (event, index: number) => {
    requireAppWindow(event);
    return controller.getPeq(index);
  });
  ipcMain.handle('dsp:peq-write', (event, index: number, band: number, values: PeqValues, revision: string) => {
    requireAppWindow(event);
    return controller.setPeq(index, band, values, revision);
  });
  ipcMain.handle('dsp:link-plan', (event, operation: ChannelLinkOperation, channels: readonly number[]) => {
    requireAppWindow(event);
    return controller.planChannelLinkEdit(operation, channels);
  });
  ipcMain.handle('dsp:link-apply', (event, plan: ChannelLinkEditPlan, resume: boolean) => {
    requireAppWindow(event);
    return controller.applyChannelLinkEdit(plan, resume);
  });
  ipcMain.handle('dsp:crossover', (event, index: number, pass: CrossoverPass, frequencyHz: number, mode: string, revision: string) => {
    requireAppWindow(event);
    return controller.setCrossover(index, pass, frequencyHz, mode, revision);
  });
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
  created.webContents.on('render-process-gone', () => controller.disconnect());
  created.on('closed', () => {
    if (window === created) {
      window = null;
      controller.disconnect();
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

app.on('before-quit', () => controller.disconnect());
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
