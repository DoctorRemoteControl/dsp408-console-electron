import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { DesktopController, validateTarget } from './controller.js';
import { linkEditEndpoint } from './channel-link-edit.js';
import { MiniPresetSimulation, type MiniSimulationAction } from './mini-simulation.js';
import { isMiniFirmware } from './protocol.js';
import type {
  ChannelLinkEditPlan, DesktopTarget, DeviceSelection, DeviceSnapshot, DeviceSummary, MiniFirmware,
} from './types.js';

const ENDED = 'The selected device has changed. Read the current DSP values again.';
const OFFLINE = 'The device is disconnected.';
const MINI_FIRMWARES: MiniFirmware[] = ['4x4MINI V010', '4x4MINIPRO V010'];

type Device = { id: string; label: string; target: DesktopTarget } &
  ({ controller: DesktopController } | { simulation: MiniPresetSimulation });

function describe(device: Device): DeviceSummary {
  if ('simulation' in device) {
    return { id: device.id, label: device.label, transport: 'simulation', connected: true, firmware: device.simulation.firmware };
  }
  const state = device.controller.getSnapshot();
  return {
    id: device.id, label: device.label, transport: device.target.transport === 'usb' ? 'usb' : 'tcp',
    connected: state.phase === 'connected', firmware: state.firmware,
  };
}

export class DesktopDevices {
  private readonly devices = new Map<string, Device>();
  private readonly simulations = new Map<string, MiniPresetSimulation>();
  private readonly offline = new DesktopController().getSnapshot();
  private selected: Device | undefined;
  private identity = randomUUID();
  private generation = 0;
  private connecting: DesktopController | undefined;

  constructor(private readonly createController = () => new DesktopController()) {}

  selection(): DeviceSelection {
    const device = this.selected;
    return {
      identity: this.identity,
      device: device ? describe(device) : null,
      target: device?.target ?? null,
      // The shared simulator form requires a numeric revision that advances by one per edit.
      simulationRevisionOffset: device && 'simulation' in device ? this.generation * 2 ** 24 : 0,
    };
  }

  list(): DeviceSummary[] {
    return [...this.devices.values()].map(describe);
  }

  select(id: string, identity: string): DeviceSelection {
    this.requireSelection(identity);
    return this.setSelection(this.requireConnectedDevice(id));
  }

  async connect(rawTarget: DesktopTarget, plans: readonly ChannelLinkEditPlan[], identity: string): Promise<DeviceSelection> {
    this.requireSelection(identity);
    if (this.connecting) throw new Error('A device connection is in progress.');
    const label = typeof rawTarget?.label === 'string' ? rawTarget.label.trim().slice(0, 80) : '';
    if (rawTarget?.transport === 'simulation') {
      const selector = rawTarget.id;
      const firmware = MINI_FIRMWARES.find(model => selector === model || selector === `${model} #2`);
      if (!firmware) throw new Error('Unknown Mini identity.');
      const id = 'simulation:' + selector;
      const simulation = this.simulations.get(selector) ?? new MiniPresetSimulation(firmware);
      this.simulations.set(selector, simulation);
      const device = {
        id, label: label || this.devices.get(id)?.label || selector,
        target: { transport: 'simulation' as const, id: selector }, simulation,
      };
      this.devices.set(id, device);
      return this.setSelection(device);
    }

    const target = validateTarget(rawTarget);
    const endpoint = target.transport === 'usb' ? target.devicePath : linkEditEndpoint(target);
    const id = (target.transport ?? 'tcp') + ':' + endpoint;
    const previous = this.devices.get(id);
    if (previous && describe(previous).connected) {
      if (label) previous.label = label;
      return this.setSelection(previous);
    }
    const controller = this.createController();
    this.connecting = controller;
    try {
      const state = await controller.connect(target, plans);
      this.requireSelection(identity);
      if (isMiniFirmware(state.firmware)) await controller.getMiniSettings();
      this.requireSelection(identity);
      const address = target.transport === 'usb' ? target.devicePath
        : `${isIP(target.host) === 6 ? `[${target.host}]` : target.host}:${target.port}`;
      const device = { id, label: label || previous?.label || address, target, controller };
      this.devices.set(id, device);
      return this.setSelection(device);
    } catch (error) {
      controller.disconnect();
      throw error;
    } finally {
      if (this.connecting === controller) this.connecting = undefined;
    }
  }

  disconnect(identity: string): DeviceSelection {
    this.requireSelection(identity);
    const device = this.selected;
    if (device) {
      if ('controller' in device) device.controller.disconnect();
      this.devices.delete(device.id);
    }
    return this.setSelection([...this.devices.values()].find(candidate => describe(candidate).connected));
  }

  disconnectAll(): void {
    this.connecting?.disconnect();
    this.connecting = undefined;
    for (const device of this.devices.values()) {
      if ('controller' in device) device.controller.disconnect();
    }
    this.devices.clear();
    this.setSelection(undefined);
  }

  selectedSnapshot(identity: string) {
    const device = this.requireSelection(identity);
    return device && 'controller' in device ? device.controller.getSnapshot() : this.offline;
  }

  deviceSnapshot(id: string): DeviceSnapshot {
    const device = this.requireConnectedDevice(id);
    return 'simulation' in device ? { simulation: device.simulation.read() } : { snapshot: device.controller.getSnapshot() };
  }

  controller(identity: string): DesktopController {
    const device = this.requireSelection(identity);
    if (!device || !('controller' in device)) throw new Error(OFFLINE);
    return device.controller;
  }

  simulate(identity: string, firmware: MiniFirmware, request: MiniSimulationAction) {
    const device = this.requireSelection(identity);
    if (!device || !('simulation' in device) || device.simulation.firmware !== firmware) throw new Error(ENDED);
    return device.simulation.apply(request);
  }

  private requireConnectedDevice(id: string): Device {
    const device = this.devices.get(id);
    if (!device || !describe(device).connected) throw new Error(OFFLINE);
    return device;
  }

  private requireSelection(identity: string): Device | undefined {
    if (identity !== this.identity) throw new Error(ENDED);
    return this.selected;
  }

  private setSelection(device: Device | undefined): DeviceSelection {
    this.selected = device;
    this.identity = randomUUID();
    this.generation++;
    return this.selection();
  }
}
