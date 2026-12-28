import { computed, ref } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";

export interface SharedModuleItemView {
  id: string;
  layer: "connection" | "local_model";
  name: string;
  summary: string;
  approxMb: number;
  license: string;
  navTabs?: string[];
  runtimePkgId?: string;
  modelGroup?: "voice" | "judge_vec" | "vision" | "llm";
  hardwareTier?: "green" | "yellow" | "red";
  hardwareHint?: string;
  cloudFallback?: string;
  manageView?: string;
  enabled: boolean;
  installed: boolean;
  runtimeReady: boolean;
  diskMb: number;
  canInstallOnline: boolean;
  canUninstall: boolean;
  installState: {
    status: "idle" | "downloading" | "extracting" | "done" | "error";
    progress: number;
    message: string;
  };
}

export interface SharedModulesOverview {
  buildMode: "core" | "full" | "dev";
  version: string;
  preset: string;
  githubRepo: string;
  releaseTag: string;
  mirrorPrefix: string;
  onboardingCompleted?: boolean;
  modulesRoot: string;
  totalDiskMb: number;
  enabledConnectionCount: number;
  installedModelCount: number;
  hiddenNavTabs: string[];
  presets: Array<{ id: string; label: string; desc: string; approxTotalMb: number }>;
  connections: SharedModuleItemView[];
  localModels: SharedModuleItemView[];
}

const API = `http://127.0.0.1:${BRAIN_PORT}`;
const overview = ref<SharedModulesOverview | null>(null);
const loading = ref(false);
let lastLoadedAt = 0;
let inFlight: Promise<SharedModulesOverview | null> | null = null;
let pollTimer: number | null = null;
const hiddenTabsListeners = new Set<(tabs: string[]) => void>();

const hasActiveDownload = computed(() => {
  if (!overview.value) return false;
  return [...overview.value.connections, ...overview.value.localModels].some(
    (m) => m.installState.status === "downloading" || m.installState.status === "extracting",
  );
});

function notifyHiddenTabs(tabs?: string[]) {
  if (!Array.isArray(tabs)) return;
  for (const fn of hiddenTabsListeners) {
    try { fn(tabs); } catch {  }
  }
}

function syncSharedPolling() {
  if (hasActiveDownload.value) {
    if (!pollTimer) {
      pollTimer = window.setInterval(() => {
        if (typeof document !== "undefined" && document.hidden) return;
        void refreshModulesOverview({ force: true, silent: true });
      }, 1500);
    }
  } else if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

export async function refreshModulesOverview(opts?: {
  force?: boolean;
  silent?: boolean;
  ttlMs?: number;
}): Promise<SharedModulesOverview | null> {
  const ttl = opts?.ttlMs ?? 10_000;
  if (!opts?.force && overview.value && Date.now() - lastLoadedAt < ttl) {
    return overview.value;
  }
  if (inFlight) return inFlight;
  if (!opts?.silent) loading.value = true;
  inFlight = (async () => {
    try {
      const r = await fetch(`${API}/api/modules`);
      const d = (await r.json()) as { ok?: boolean; overview?: SharedModulesOverview };
      if (d.ok && d.overview) {
        overview.value = d.overview;
        lastLoadedAt = Date.now();
        notifyHiddenTabs(d.overview.hiddenNavTabs);
        syncSharedPolling();
      }
      return overview.value;
    } catch {
      return overview.value;
    } finally {
      if (!opts?.silent) loading.value = false;
      inFlight = null;
    }
  })();
  return inFlight;
}

export function applyModulesOverviewSnapshot(next: SharedModulesOverview | undefined | null): void {
  if (!next) return;
  overview.value = next;
  lastLoadedAt = Date.now();
  notifyHiddenTabs(next.hiddenNavTabs);
  syncSharedPolling();
}

export function subscribeHiddenNavTabs(fn: (tabs: string[]) => void): () => void {
  hiddenTabsListeners.add(fn);
  if (overview.value?.hiddenNavTabs) fn(overview.value.hiddenNavTabs);
  return () => { hiddenTabsListeners.delete(fn); };
}

export function useModulesOverview() {
  return {
    overview,
    loading,
    hasActiveDownload,
    refresh: refreshModulesOverview,
    applySnapshot: applyModulesOverviewSnapshot,
    subscribeHiddenNavTabs,
  };
}
