import { verifyOwnerFace } from "../ownerFace";
import { _setSmartHabitsFileForTest } from "./smartHabits";
import { _setSmartScenesFileForTest } from "./smartScenes";
import path from "node:path";
import { _setSmartHomeHubInstallerForTest, _setSmartHomeHubSupervisorForTest } from "./smartHome/hubSupervisor";
import { inFlightAreaCameraProbes, lastAreaCameraProbeAt, lastCameraDeviceProbeDiag, sh } from "./smartHome/state";
import type { SmartHomeClient } from "./smartHome/types";

export type { AdoptedDeviceLiveView, AdoptedSmartDevice, CameraFaceProbeDiag, DiscoveredDeviceGroup, HaEntityState, HubInstallerDeps, HubInstallStage, HubInstallState, HubRuntimeState, HubSupervisorDeps, LocalHubEnvView, PendingControlConfirm, PendingDiscoveryOffer, SmartDomain, SmartHomeClient, SmartHomeUtteranceOptions } from "./smartHome/types";
export { adoptSmartDevice, discoverSmartDevices, formatSmartHomeUserNotice, getPendingSmartHomeOffer, getSmartHomeHubConfig, groupHaEntities, ignoreSmartDevice, inferDeviceGroupKey, listAdoptedSmartDevices, listAdoptedSmartDeviceSummaries, readSmartDeviceState, removeAdoptedSmartDevice, renameAdoptedSmartDevice, resolveAdoptedDeviceArea, setSmartHomeHubConfig, syncAdoptedToManifest, syncConfiguredAreaCameras, updateSmartDeviceArea, updateSmartDeviceFaceRecognition, updateSmartDevicePurpose } from "./smartHome/haClient";
export { actSmartDeviceStructured, callSmartHomeServiceDirect, handleOfflinePresenceProbe, isGenuineManualStateChange, pickMetaAmbientLightCandidate, probeSmartCameraFace, startSmartHomeWatcher, stopSmartHomeWatcher, syncHaEnvSensorEntity } from "./smartHome/runtimeWatcher";
export { completeIntegrationQrFromDesk, handleSmartHomeUtterance, isDeterministicSmartHomeFastCommand } from "./smartHome/utterance";
export { bootstrapLocalHomeAssistant, completeXiaomiHomeAuth, startXiaomiHomeAuth, syncXiaomiHomeDevices } from "./smartHome/xiaomiOAuth";
export { handleSmartHomeHttpRequest } from "./smartHome/httpRouter";
export { _setSmartHomeHubInstallerForTest, _setSmartHomeHubSupervisorForTest, _waitPendingAreaCameraProbesForTest, detectLocalHubEnvironment, ensureLocalHomeAssistantRunning, getLocalHubInstallState, getSmartHomeHubRuntime, startLocalHubInstall, startSmartHomeBridge, stopSmartHomeHub } from "./smartHome/hubSupervisor";

export function _resetSmartHomeForTest(opts: {
  storeFile?: string | null;
  client?: SmartHomeClient | null;
  delayMs?: number | null;
  faceVerifier?: typeof verifyOwnerFace | null;
} = {}): void {
  sh.customStoreFile = opts.storeFile ?? null;
  sh.storeCache = null;
  sh.pendingDiscovery = null;
  sh.pendingConfirm = null;
  sh.pendingConfirmBatch = null;
  sh.lastControlled = null;
  sh.lastLightPrev = {};
  sh.customClient = opts.client ?? null;
  sh.customDelayMs = opts.delayMs ?? null;
  sh.customFaceVerifier = opts.faceVerifier ?? null;
  lastAreaCameraProbeAt.clear();
  inFlightAreaCameraProbes.clear();
  lastCameraDeviceProbeDiag.clear();
  _setSmartHomeHubSupervisorForTest(null);
  _setSmartHomeHubInstallerForTest(null);
  if (opts.storeFile) {
    const dir = path.dirname(opts.storeFile);
    _setSmartHabitsFileForTest(path.join(dir, "smart-habits.json"));
    _setSmartScenesFileForTest(path.join(dir, "smart-scenes.json"));
  } else {
    _setSmartHabitsFileForTest(null);
    _setSmartScenesFileForTest(null);
  }
}
