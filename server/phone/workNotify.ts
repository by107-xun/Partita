import fs from "node:fs";
import type { WorkNotifyConfig, WorkNotifyStateView } from "../../shared/protocol";
import { dataPath } from "../paths";
import { phoneUsageNow } from "./usage";

export const DEFAULT_WORK_PACKAGES = [
  "com.tencent.wework",
  "com.ss.android.lark",
  "com.alibaba.android.rimet",
] as const;

const KNOWN_WORK_APP_NAMES: Readonly<Record<string, RegExp>> = {
  "com.tencent.wework": /企业微信|wework|企微/i,
  "com.ss.android.lark": /飞书|lark|feishu/i,
  "com.alibaba.android.rimet": /钉钉|dingtalk/i,
};

const HIDDEN_NOTICE_RE = /(?:收到|发来).{0,6}\d+\s*条(?:新)?消息|你有新消息|新消息提醒|您收到一条(?:新)?消息|内容已隐藏|通知内容已隐藏|点击查看消息|^新消息$|^查看消息$/i;
const FOREGROUND_FRESH_MS = 30_000;
const FOREGROUND_OVERRIDE_MS = 60_000;

export interface WorkTriggerRecord {
  pkg: string;
  app: string;
  at: number;
}

let fileOverride: string | null = null;
let cache: WorkNotifyConfig | null = null;
let lastTrigger: WorkTriggerRecord | null = null;
const listeners: Array<() => void> = [];

const cfgFile = () => fileOverride ?? dataPath("work-notify.json");

export function onWorkNotifyChanged(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

function emitChanged(): void {
  for (const fn of listeners) {
    try { fn(); } catch {  }
  }
}

export function _resetWorkNotifyForTest(pathOverride: string | null = null): void {
  fileOverride = pathOverride;
  cache = null;
  lastTrigger = null;
}

export function getWorkNotifyConfig(): WorkNotifyConfig {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgFile(), "utf8")) as Partial<WorkNotifyConfig>;
    const pkgs = Array.isArray(raw.packages)
      ? [...new Set(raw.packages.map((p) => String(p ?? "").trim().toLowerCase()).filter(Boolean))].slice(0, 20)
      : [...DEFAULT_WORK_PACKAGES];
    cache = {
      enabled: raw.enabled === true,
      packages: pkgs.length ? pkgs : [...DEFAULT_WORK_PACKAGES],
      windowMin: Math.max(1, Math.min(30, Math.round(Number(raw.windowMin) || 5))),
    };
  } catch {
    cache = { enabled: false, packages: [...DEFAULT_WORK_PACKAGES], windowMin: 5 };
  }
  return cache;
}

export function setWorkNotifyConfig(patch: Partial<WorkNotifyConfig>): WorkNotifyConfig {
  const cur = getWorkNotifyConfig();
  const nextPackages = Array.isArray(patch.packages)
    ? [...new Set(patch.packages.map((p) => String(p ?? "").trim().toLowerCase()).filter(Boolean))].slice(0, 20)
    : cur.packages;
  const next: WorkNotifyConfig = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : cur.enabled,
    packages: nextPackages.length ? nextPackages : [...DEFAULT_WORK_PACKAGES],
    windowMin: patch.windowMin !== undefined
      ? Math.max(1, Math.min(30, Math.round(Number(patch.windowMin) || 5)))
      : cur.windowMin,
  };
  cache = next;
  if (!next.enabled) lastTrigger = null;
  try {
    const tmp = `${cfgFile()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, cfgFile());
  } catch (e) {
    console.warn("[办公通知保护] 设置保存失败：", e instanceof Error ? e.message : e);
  }
  console.log(`[办公通知保护] ${next.enabled ? "已开启" : "已关闭"}（包名 ${next.packages.length} 个，截图保护窗口 ${next.windowMin} 分钟）`);
  emitChanged();
  return next;
}

export function isWorkPackage(pkg: string, cfg: Pick<WorkNotifyConfig, "packages"> = getWorkNotifyConfig()): boolean {
  const p = String(pkg || "").trim().toLowerCase();
  if (!p) return false;
  return cfg.packages.some((x) => x.toLowerCase() === p);
}

export function isWorkAppName(app: string, cfg: Pick<WorkNotifyConfig, "packages"> = getWorkNotifyConfig()): boolean {
  const a = String(app || "").trim();
  if (!a) return false;
  const low = a.toLowerCase();
  for (const pkg of cfg.packages) {
    if (low === pkg.toLowerCase()) return true;
    const re = KNOWN_WORK_APP_NAMES[pkg.toLowerCase()];
    if (re && re.test(a)) return true;
  }
  return false;
}

export function isHiddenWorkNotification(title: string | undefined, text: string | undefined): boolean {
  const t = String(title ?? "").replace(/\s+/g, " ").trim();
  const b = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!b) return true;
  if (HIDDEN_NOTICE_RE.test(b)) return true;
  if (b.length < 4 && (!t || HIDDEN_NOTICE_RE.test(t))) return true;
  return false;
}

export function noteWorkTrigger(pkg: string, app: string, at = Date.now()): void {
  const ts = Number.isFinite(at) && at > 0 ? at : Date.now();
  if (!lastTrigger || ts >= lastTrigger.at) {
    lastTrigger = { pkg: pkg.trim(), app: (app || pkg).trim().slice(0, 30), at: ts };
    emitChanged();
  }
}

export function currentWorkTrigger(now = Date.now(), cfg = getWorkNotifyConfig()): WorkTriggerRecord | null {
  if (!cfg.enabled || !lastTrigger) return null;
  if (now - lastTrigger.at > cfg.windowMin * 60_000) return null;
  return lastTrigger;
}

export function shouldMarkShotWorkLocalOnly(
  shotAt: number,
  usage: Readonly<{ screenOn: boolean; app: string; at: number }>,
  cfg: Readonly<WorkNotifyConfig>,
  trigger: Readonly<WorkTriggerRecord> | null,
): { protect: boolean; why: string } {
  if (!cfg.enabled) return { protect: false, why: "" };

  const fgFresh = usage.screenOn && !!usage.app && Math.abs(shotAt - usage.at) <= FOREGROUND_FRESH_MS;
  if (fgFresh && isWorkAppName(usage.app, cfg)) {
    return { protect: true, why: `前台正在使用办公应用（${usage.app}）` };
  }

  if (trigger) {
    const delta = shotAt - trigger.at;
    if (delta >= -30_000 && delta <= cfg.windowMin * 60_000) {
      const fgExplicitOther = usage.screenOn && !!usage.app
        && Math.abs(shotAt - usage.at) <= FOREGROUND_OVERRIDE_MS
        && !isWorkAppName(usage.app, cfg);
      if (fgExplicitOther) return { protect: false, why: "" };
      return { protect: true, why: `${cfg.windowMin} 分钟内收到办公通知（${trigger.app}）` };
    }
  }

  return { protect: false, why: "" };
}

export function evaluateShotWorkProtection(shotAt: number, now = Date.now()): { protect: boolean; why: string } {
  const cfg = getWorkNotifyConfig();
  return shouldMarkShotWorkLocalOnly(shotAt, phoneUsageNow(), cfg, currentWorkTrigger(now, cfg));
}

export function workNotifyStateView(now = Date.now()): WorkNotifyStateView {
  const config = getWorkNotifyConfig();
  const trig = currentWorkTrigger(now, config);
  return {
    config,
    triggerActiveUntil: trig ? trig.at + config.windowMin * 60_000 : 0,
    lastTriggerApp: trig?.app ?? "",
  };
}
