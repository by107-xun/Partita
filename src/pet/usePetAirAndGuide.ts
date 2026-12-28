import { computed, ref, type Ref } from "vue";
import type AirRemoteDock from "../components/AirRemoteDock.vue";
import type { AirRadialSlot } from "../components/AirRemoteDock.vue";
import type { ServerToClient } from "../../shared/protocol";

export type DesktopGuideUiPayload = Extract<ServerToClient, { type: "desktop_guide_state" }>["payload"];

export interface UsePetAirAndGuideDeps {
  brainPort: number;
  listening: Ref<boolean>;
  toggleListen: () => void;
  closeMenu: () => void;
  closeArcMenu: () => void;
  showBubble: (text: string, stay?: number, priority?: boolean, sticker?: string) => void;
  invokeNative: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;
}

export function usePetAirAndGuide(deps: UsePetAirAndGuideDeps) {
  const airGestureHudOn = ref(false);
  const airGestureRunning = ref(false);
  const airGesturePose = ref<string>("none");
  const airGestureFlash = ref<string>("");
  let airGestureFlashTimer: number | null = null;
  let airGestureEs: EventSource | null = null;

  const airGesturePoseLabel = computed(() => {
    if (airGestureFlash.value) return airGestureFlash.value;
    switch (airGesturePose.value) {
      case "starting": return "正在开启隔空遥控…";
      case "scroll": return "双指滑屏中";
      case "win_next": return "指右 · 下一窗口";
      case "win_prev": return "指左 · 上一窗口";
      case "ok_closing": return "OK · 即将关闭…";
      case "palm_ready": return "亮掌稳停中…";
      case "vol_up": return "竖拇指 · 音量 +";
      case "vol_down": return "倒拇指 · 音量 -";
      case "ready": return "遥控 · 已见手";
      default: return "隔空遥控 · 待命";
    }
  });

  function flashAirGestureSide(label: string, ms: number, hideAfter = false): void {
    airGestureHudOn.value = true;
    airGestureFlash.value = label;
    if (airGestureFlashTimer) window.clearTimeout(airGestureFlashTimer);
    airGestureFlashTimer = window.setTimeout(() => {
      airGestureFlash.value = "";
      if (hideAfter && !airGestureRunning.value) {
        airGestureHudOn.value = false;
      }
    }, ms);
  }

  function stopAirGestureFromPet(): void {
    void fetch(`http://127.0.0.1:${deps.brainPort}/api/air-gesture/stop`, { method: "POST" }).catch(() => {});
    airGestureRunning.value = false;
    airGesturePose.value = "none";
    flashAirGestureSide("已关闭隔空遥控", 2200, true);
  }

  const airDockMode = ref<"none" | "radial" | "keypad">("none");
  const airDictating = ref(false);
  const airRadialSlots = ref<AirRadialSlot[] | undefined>(undefined);
  const airRemoteDockComp = ref<InstanceType<typeof AirRemoteDock> | null>(null);

  function toggleAirDock(target: "radial" | "keypad"): void {
    airDockMode.value = airDockMode.value === target ? "none" : target;
    if (airDockMode.value !== "none") {
      deps.closeMenu();
      deps.closeArcMenu();
    }
  }

  async function toggleAirDictation(): Promise<void> {
    const next = !airDictating.value;
    airDictating.value = next;
    try {
      const r = await fetch(`http://127.0.0.1:${deps.brainPort}/api/air-gesture/dictate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ on: next }),
      });
      const j = await r.json() as { dictating?: boolean };
      if (typeof j.dictating === "boolean") airDictating.value = j.dictating;
      if (airDictating.value && !deps.listening.value) {
        deps.toggleListen();
      }
      deps.showBubble(airDictating.value ? "语音听写已开启，开口即直输当前光标处（说「退出听写」可关）" : "已关闭语音听写", 2800, true);
    } catch {
      airDictating.value = false;
    }
  }

  const desktopGuideUi = ref<DesktopGuideUiPayload | null>(null);
  const desktopGuideResuming = ref(false);
  let desktopGuideHideTimer: number | undefined;
  const desktopGuideActive = computed(() => {
    const st = desktopGuideUi.value?.state;
    return st === "guiding" || st === "paused_by_user" || st === "dormant";
  });

  function applyDesktopGuideState(payload: DesktopGuideUiPayload | null): void {
    const prevState = desktopGuideUi.value?.state;
    desktopGuideUi.value = payload;
    desktopGuideResuming.value = false;
    if (desktopGuideHideTimer) {
      window.clearTimeout(desktopGuideHideTimer);
      desktopGuideHideTimer = undefined;
    }
    const finishedNice = Boolean(payload?.state === "ended" && prevState && prevState !== "ended" && payload.bannerTitle?.startsWith("✓"));
    if (finishedNice && payload) {
      deps.showBubble(payload.bannerTitle, 2800);
    }
    const st = payload?.state;
    const visible = st === "guiding" || st === "paused_by_user" || st === "dormant";
    const mon = payload?.monitorRect ?? { x: 0, y: 0, w: Math.round(window.screen.width * (window.devicePixelRatio || 1)), h: Math.round(window.screen.height * (window.devicePixelRatio || 1)) };
    const syncOverlay = (show: boolean) => {
      void deps.invokeNative("desktop_overlay_sync", {
        visible: show,
        x: Math.round(mon.x),
        y: Math.round(mon.y),
        w: Math.max(320, Math.round(mon.w)),
        h: Math.max(240, Math.round(mon.h)),
      }).catch((err) => {
        console.warn("[桌面标注] 同步透明标注窗失败：", err);
      });
    };
    if (visible) {
      syncOverlay(true);
    } else if (finishedNice) {
      desktopGuideHideTimer = window.setTimeout(() => {
        desktopGuideHideTimer = undefined;
        if (!desktopGuideActive.value) syncOverlay(false);
      }, 2600);
    } else {
      syncOverlay(false);
    }
  }

  function resumeDesktopGuideFromPet(): void {
    if (desktopGuideResuming.value) return;
    desktopGuideResuming.value = true;
    void fetch(`http://127.0.0.1:${deps.brainPort}/api/desktop-guide/resume`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })
      .catch(() => {})
      .finally(() => {
        window.setTimeout(() => { desktopGuideResuming.value = false; }, 1200);
      });
  }

  function stopDesktopGuideFromPet(): void {
    void fetch(`http://127.0.0.1:${deps.brainPort}/api/desktop-guide/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "explicit_ui" }),
    }).catch(() => {});
  }

  function confirmDesktopGuideFromPet(approve: boolean): void {
    void fetch(`http://127.0.0.1:${deps.brainPort}/api/desktop-guide/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approve }),
    }).catch(() => {});
  }

  function executeDesktopGuideStepFromPet(): void {
    void fetch(`http://127.0.0.1:${deps.brainPort}/api/desktop-guide/execute-step`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }).catch(() => {});
  }

  function connectAirGestureHud(): void {
    if (airGestureEs) return;
    try {
      airGestureEs = new EventSource(`http://127.0.0.1:${deps.brainPort}/api/air-gesture/stream`);
      airGestureEs.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            event?: string;
            running?: boolean;
            mode?: string | null;
            pose?: string;
            label?: string;
            action?: string;
            dictating?: boolean;
            text?: string;
            prefs?: { radialSlots?: AirRadialSlot[] };
          };
          if (msg.event === "prefs" && Array.isArray(msg.prefs?.radialSlots) && msg.prefs.radialSlots.length === 8) {
            airRadialSlots.value = msg.prefs.radialSlots;
          } else if (msg.event === "dictation_mode" && typeof msg.dictating === "boolean") {
            airDictating.value = msg.dictating;
          } else if (msg.event === "dictation" && msg.text) {
            deps.showBubble(`已输入：${msg.text.slice(0, 24)}`, 2200, true);
          } else if (msg.event === "status") {
            const active = Boolean(msg.running && msg.mode && msg.mode !== "boot");
            airGestureRunning.value = active;
            airGestureHudOn.value = active;
            if (typeof msg.pose === "string") airGesturePose.value = msg.pose;
            if (Array.isArray(msg.prefs?.radialSlots) && msg.prefs.radialSlots.length === 8) {
              airRadialSlots.value = msg.prefs.radialSlots;
            }
          } else if (msg.event === "starting") {
            if (msg.mode && msg.mode !== "boot") {
              airGestureRunning.value = true;
              airGesturePose.value = "starting";
              airGestureHudOn.value = true;
              airGestureFlash.value = "";
            }
          } else if (msg.event === "ready") {
            if (msg.mode && msg.mode !== "boot") {
              airGestureRunning.value = true;
              airGesturePose.value = "none";
              flashAirGestureSide("隔空遥控已开启", 2200, false);
            }
          } else if (msg.event === "state") {
            const active = Boolean(msg.mode && msg.mode !== "boot");
            airGestureRunning.value = active;
            airGestureHudOn.value = active;
            if (typeof msg.pose === "string") airGesturePose.value = msg.pose;
          } else if (msg.event === "action" && msg.label) {
            const isOkStop = msg.action === "ok_stop";
            if (isOkStop) airGestureRunning.value = false;
            flashAirGestureSide(msg.label, isOkStop ? 2400 : 1800, isOkStop);
          } else if (msg.event === "pose") {
            if (msg.mode && msg.mode !== "boot") {
              airGestureRunning.value = true;
              airGestureHudOn.value = true;
            }
            airGesturePose.value = String(msg.pose || "none");
          } else if (msg.event === "stopped") {
            const wasRunning = airGestureRunning.value;
            airGestureRunning.value = false;
            airGesturePose.value = "none";
            if (wasRunning && !airGestureFlash.value) {
              flashAirGestureSide("已关闭隔空遥控", 2200, true);
            } else if (!airGestureFlash.value) {
              airGestureHudOn.value = false;
            }
          }
        } catch {  }
      };
    } catch {  }
  }

  function disposeAirAndGuide(): void {
    if (airGestureFlashTimer) {
      window.clearTimeout(airGestureFlashTimer);
      airGestureFlashTimer = null;
    }
    if (desktopGuideHideTimer) {
      window.clearTimeout(desktopGuideHideTimer);
      desktopGuideHideTimer = undefined;
    }
    if (airGestureEs) {
      try { airGestureEs.close(); } catch {  }
      airGestureEs = null;
    }
  }

  return {
    airGestureHudOn,
    airGestureRunning,
    airGesturePose,
    airGestureFlash,
    airGesturePoseLabel,
    flashAirGestureSide,
    stopAirGestureFromPet,
    airDockMode,
    airDictating,
    airRadialSlots,
    airRemoteDockComp,
    toggleAirDock,
    toggleAirDictation,
    desktopGuideUi,
    desktopGuideResuming,
    desktopGuideActive,
    applyDesktopGuideState,
    resumeDesktopGuideFromPet,
    stopDesktopGuideFromPet,
    confirmDesktopGuideFromPet,
    executeDesktopGuideStepFromPet,
    connectAirGestureHud,
    disposeAirAndGuide,
  };
}
