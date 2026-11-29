import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi } from './types.js';

const dsp408: DesktopApi = {
  miniSimulation: (firmware, request) => ipcRenderer.invoke('dsp:mini-simulation', firmware, request),
  getSnapshot: () => ipcRenderer.invoke('dsp:snapshot'),
  listUsbDevices: () => ipcRenderer.invoke('dsp:usb-devices'),
  connect: (target, savedLinkPlans) => ipcRenderer.invoke('dsp:connect', target, savedLinkPlans),
  disconnect: () => ipcRenderer.invoke('dsp:disconnect'),
  setChannelName: (index, name, revision) => ipcRenderer.invoke('dsp:channel-name', index, name, revision),
  setFirMode: (index, mode, expectedMode) => ipcRenderer.invoke('dsp:fir-mode', index, mode, expectedMode),
  getFirGenerators: () => ipcRenderer.invoke('dsp:fir-generators'),
  setFirGenerator: (index, values, revision) => ipcRenderer.invoke('dsp:fir-generator', index, values, revision),
  exportFirCoefficients: (index, language) => ipcRenderer.invoke('dsp:fir-export', index, language),
  setGain: (channel, value) => ipcRenderer.invoke('dsp:gain', channel, value),
  setMute: (channel, value) => ipcRenderer.invoke('dsp:mute', channel, value),
  setDelay: (channel, value) => ipcRenderer.invoke('dsp:delay', channel, value),
  setPolarity: (channel, value) => ipcRenderer.invoke('dsp:polarity', channel, value),
  getPresets: () => ipcRenderer.invoke('dsp:presets'),
  recallPreset: (slot, revision) => ipcRenderer.invoke('dsp:preset-recall', slot, revision),
  storePreset: (slot, name, revision, overwrite) => ipcRenderer.invoke('dsp:preset-store', slot, name, revision, overwrite),
  getMiniSettings: () => ipcRenderer.invoke('dsp:mini-settings'),
  getTestTone: () => ipcRenderer.invoke('dsp:test-tone'),
  setTestToneSource: source => ipcRenderer.invoke('dsp:test-tone-source', source),
  setTestToneSine: selector => ipcRenderer.invoke('dsp:test-tone-sine', selector),
  getLimiters: () => ipcRenderer.invoke('dsp:limiters'),
  setLimiter: (index, values, revision) => ipcRenderer.invoke('dsp:limiter-write', index, values, revision),
  getGates: () => ipcRenderer.invoke('dsp:gates'),
  setGate: (index, values, revision) => ipcRenderer.invoke('dsp:gate', index, values, revision),
  getCompressors: () => ipcRenderer.invoke('dsp:compressors'),
  setCompressor: (index, values, revision) => ipcRenderer.invoke('dsp:compressor', index, values, revision),
  getMatrix: () => ipcRenderer.invoke('dsp:matrix-read'),
  setRoute: (index, mask, revision) => ipcRenderer.invoke('dsp:matrix-route', index, mask, revision),
  setMatrixGain: (index, input, db, revision) => ipcRenderer.invoke('dsp:matrix-gain', index, input, db, revision),
  getPeq: channel => ipcRenderer.invoke('dsp:peq-read', channel),
  setPeq: (channel, band, values, revision) => ipcRenderer.invoke('dsp:peq-write', channel, band, values, revision),
  planChannelLinkEdit: (operation, channels) => ipcRenderer.invoke('dsp:link-plan', operation, channels),
  applyChannelLinkEdit: (plan, resume) => ipcRenderer.invoke('dsp:link-apply', plan, resume),
  setCrossover: (channel, pass, frequencyHz, mode, revision) =>
    ipcRenderer.invoke('dsp:crossover', channel, pass, frequencyHz, mode, revision),
};

contextBridge.exposeInMainWorld('dsp408', dsp408);
