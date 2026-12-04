import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi, DesktopDeviceApi, DeviceSelection } from './types.js';

// Carry the previous standalone renderer preference into the shared console.
if (!localStorage.getItem('dsp408.ui.language')) {
  const previous = localStorage.getItem('dsp408.language');
  if (previous === 'de' || previous === 'en') localStorage.setItem('dsp408.ui.language', previous);
}

function forSelection(identity: string): DesktopDeviceApi {
  const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, identity, ...args);
  return {
    miniSimulation: (firmware, request) => invoke('dsp:mini-simulation', firmware, request),
    getSnapshot: () => invoke('dsp:snapshot'),
    setChannelName: (index, name, revision) => invoke('dsp:channel-name', index, name, revision),
    setFirMode: (index, mode, expectedMode) => invoke('dsp:fir-mode', index, mode, expectedMode),
    getFirGenerators: () => invoke('dsp:fir-generators'),
    setFirGenerator: (index, values, revision) => invoke('dsp:fir-generator', index, values, revision),
    readFirBackup: (index) => invoke('dsp:fir-backup', index),
    exportFirCoefficients: (index, language) => invoke('dsp:fir-export', index, language),
    setGain: (channel, value, baseline) => invoke('dsp:gain', channel, value, baseline),
    setMute: (channel, value, baseline) => invoke('dsp:mute', channel, value, baseline),
    setDelay: (channel, value, baseline) => invoke('dsp:delay', channel, value, baseline),
    setPolarity: (channel, value, baseline) => invoke('dsp:polarity', channel, value, baseline),
    getPresets: () => invoke('dsp:presets'),
    recallPreset: (slot, revision, active) => invoke('dsp:preset-recall', slot, revision, active),
    storePreset: (slot, name, revision, overwrite, active) => invoke('dsp:preset-store', slot, name, revision, overwrite, active),
    getMiniSettings: () => invoke('dsp:mini-settings'),
    getTestTone: () => invoke('dsp:test-tone'),
    setTestToneSource: (source, baseline) => invoke('dsp:test-tone-source', source, baseline),
    setTestToneSine: (selector, baseline) => invoke('dsp:test-tone-sine', selector, baseline),
    getLimiters: () => invoke('dsp:limiters'),
    setLimiter: (index, values, revision) => invoke('dsp:limiter-write', index, values, revision),
    getGates: () => invoke('dsp:gates'),
    setGate: (index, values, revision) => invoke('dsp:gate', index, values, revision),
    getCompressors: () => invoke('dsp:compressors'),
    setCompressor: (index, values, revision) => invoke('dsp:compressor', index, values, revision),
    getMatrix: () => invoke('dsp:matrix-read'),
    setRoute: (index, mask, revision) => invoke('dsp:matrix-route', index, mask, revision),
    setMatrixGain: (index, input, db, revision) => invoke('dsp:matrix-gain', index, input, db, revision),
    getPeq: channel => invoke('dsp:peq-read', channel),
    setPeq: (channel, band, values, revision) => invoke('dsp:peq-write', channel, band, values, revision),
    planChannelLinkEdit: (operation, channels) => invoke('dsp:link-plan', operation, channels),
    applyChannelLinkEdit: (plan, resume) => invoke('dsp:link-apply', plan, resume),
    setCrossover: (channel, pass, frequencyHz, mode, revision) =>
      invoke('dsp:crossover', channel, pass, frequencyHz, mode, revision),
  };
}

let initialSelection: Promise<DeviceSelection> | undefined;
const dsp408: DesktopApi = {
  getSelection: () => initialSelection ??= ipcRenderer.invoke('dsp:selection'),
  listDevices: () => ipcRenderer.invoke('dsp:devices'),
  getDeviceSnapshot: id => ipcRenderer.invoke('dsp:device-snapshot', id),
  listUsbDevices: () => ipcRenderer.invoke('dsp:usb-devices'),
  connectDevice: (target, plans, identity) => ipcRenderer.invoke('dsp:connect', target, plans, identity),
  selectDevice: (id, identity) => ipcRenderer.invoke('dsp:select-device', id, identity),
  disconnectDevice: identity => ipcRenderer.invoke('dsp:disconnect', identity),
  forSelection,
};

contextBridge.exposeInMainWorld('dsp408', dsp408);
