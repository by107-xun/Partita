import type { RuntimeDevicesStatus } from "../../shared/protocol";
import { privacyOn } from "../privacy";
import { phoneBluetoothView } from "./bluetooth";
import { canEnableAmbientMode, inspectAllDeviceCards, registerBuiltinDeviceCards } from "./deviceCards";
import { healthSummaryView, startHealthRestSource, startHealthSignals } from "./health";
import { outboxSummaryView } from "./outbox";
import { loadSavedDeviceManifests } from "./manifest";

let started = false;

export function startDevices(): void {
  if (started) return;
  started = true;
  registerBuiltinDeviceCards();
  loadSavedDeviceManifests();
  startHealthRestSource();
  startHealthSignals();
}

export function buildRuntimeDevicesView(now = Date.now()): RuntimeDevicesStatus {
  registerBuiltinDeviceCards();
  const priv = privacyOn();
  const cards = inspectAllDeviceCards(now);
  return {
    ambientReady: canEnableAmbientMode(cards),
    cards,
    bluetooth: phoneBluetoothView(now, priv),
    health: healthSummaryView(now, priv),
    outbox: outboxSummaryView(now),
  };
}
