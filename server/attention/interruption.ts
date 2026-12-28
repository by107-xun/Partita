export type WorkMode = "meeting" | "deepWork" | "waiting" | "video" | "game" | "light";
export interface Allow {
  speak: "no" | "short" | "yes";
  bubble: "urgent" | "all";
  idleAct: "no" | "light" | "yes";
}

export const MODE_LABEL: Readonly<Record<WorkMode, string>> = Object.freeze({
  meeting: "开会/通话", deepWork: "专心干活", waiting: "终端·等它跑", video: "看视频", game: "打游戏", light: "随便忙忙",
});
export const ALLOW: Readonly<Record<WorkMode, Allow>> = Object.freeze({
  meeting: { speak: "no", bubble: "urgent", idleAct: "no" },
  deepWork: { speak: "no", bubble: "all", idleAct: "light" },
  waiting: { speak: "short", bubble: "all", idleAct: "yes" },
  video: { speak: "no", bubble: "all", idleAct: "yes" },
  game: { speak: "no", bubble: "all", idleAct: "yes" },
  light: { speak: "yes", bubble: "all", idleAct: "yes" },
});

const MEETING = new Set(["开会", "通话"]);
const HANDS_ON = new Set(["写代码", "敲命令行", "看文档/办公", "搞创作/设计"]);
export const TYPING_IDLE_SEC = 30;
export const SETTLE_MS = 5 * 60_000;
export const SWITCH_WINDOW_MS = 10 * 60_000;
export const DEEP_AT = 0.6;

export interface FocusSignals {
  activity: string;
  stableMs: number;
  switches: number;
  idleSec: number | null;
}

export function adjustFocus(base: number, s: FocusSignals): number {
  if (MEETING.has(s.activity)) return base;
  const settle = 0.6 + 0.4 * Math.min(1, Math.max(0, s.stableMs) / SETTLE_MS);
  const switching = s.switches <= 3 ? 1 : Math.max(0.6, 1 - 0.06 * (s.switches - 3));
  const typing = HANDS_ON.has(s.activity) && s.idleSec !== null && s.idleSec >= TYPING_IDLE_SEC ? 0.75 : 1;
  return Math.round(Math.max(0, Math.min(1, base * settle * switching * typing)) * 1000) / 1000;
}

export function workModeOf(activity: string, focus: number, idleSec: number | null, agentBusy = false): WorkMode {
  if (MEETING.has(activity)) return "meeting";
  if (activity === "看视频") return "video";
  if (activity === "打游戏") return "game";
  if (activity === "敲命令行") {
    if (agentBusy) return "waiting";
    const typing = idleSec !== null && idleSec < TYPING_IDLE_SEC;
    return typing && focus >= DEEP_AT ? "deepWork" : "waiting";
  }
  if (HANDS_ON.has(activity)) return focus >= DEEP_AT ? "deepWork" : "light";
  return "light";
}

let lastAct = "";
let lastActSince = 0;
const switchesAt: number[] = [];
export function noteActivity(activity: string, now: number): { stableMs: number; switches: number } {
  if (activity !== lastAct) {
    if (lastAct) switchesAt.push(now);
    lastAct = activity;
    lastActSince = now;
  }
  while (switchesAt.length && now - switchesAt[0] > SWITCH_WINDOW_MS) switchesAt.shift();
  return { stableMs: now - lastActSince, switches: switchesAt.length };
}
export function _resetActivityLedger(): void { lastAct = ""; lastActSince = 0; switchesAt.length = 0; }
