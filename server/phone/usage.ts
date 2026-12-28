import { reportEvidence } from "../attention/situation";
import { registerPresenceSource, type PresenceReading } from "../attention/signals";
import { classifyActivity } from "../envAwareness";
import { type Observation, registerObservationSource } from "../perception/observations";
import { privacyOn } from "../privacy";

export const SCREEN_FRESH_MS = 6 * 60_000;

interface UsageState { screenOn: boolean; app: string; at: number; appSince: number }
const state: UsageState = { screenOn: false, app: "", at: 0, appSince: 0 };

export function phoneUsageNow(): Readonly<UsageState> { return state; }

export function handlePhoneUsage(m: { screenOn: boolean; app?: string; at: number }): void {
  const app = String(m.app ?? "").trim().slice(0, 40);
  const at = Number(m.at) || Date.now();
  if (app !== state.app || m.screenOn !== state.screenOn) {
    state.appSince = at;
    console.log(`[手机] ${m.screenOn ? (app ? `在用：${app}` : "屏幕亮了") : "屏幕灭了"}`);
  }
  state.screenOn = m.screenOn === true;
  state.app = state.screenOn ? app : "";
  state.at = at;
  reportEvidence({
    source: "手机前台", device: "手机",
    claim: !state.screenOn ? "手机屏幕灭了" : state.app ? `在用手机：${state.app}` : "手机屏幕亮着",
    at,
    ...(state.screenOn ? {} : { note: "屏幕灭了不代表人不在，可能就在电脑前" }),
  }, SCREEN_FRESH_MS);
}

export function readPhonePresence(s: Readonly<UsageState>, now: number): PresenceReading | null {
  if (!s.screenOn || now - s.at > SCREEN_FRESH_MS) return null;
  return { presence: "active", note: s.app ? `在用手机（${s.app}）` : "手机屏幕亮着" };
}

const PHONE_APPS: readonly [RegExp, string][] = [
  [/网易云|qq音乐|酷狗|酷我|汽水音乐|spotify|音乐/i, "听音乐"],
  [/抖音|快手|哔哩|bilibili|优酷|爱奇艺|腾讯视频|芒果|youtube|西瓜视频|视频号|tiktok/i, "看视频"],
  [/微信|wechat|qq|钉钉|飞书|telegram|whatsapp|短信|信息|messages/i, "聊天"],
  [/王者|和平精英|原神|崩坏|明日方舟|蛋仔|游戏|game/i, "打游戏"],
  [/wps|word|excel|powerpoint|office|备忘录|笔记|notion|知网|学习通|雨课堂|zotero|pdf/i, "看文档/办公"],
  [/小红书|微博|知乎|贴吧|浏览器|chrome|edge|firefox|夸克|百度|今日头条/i, "上网"],
  [/相册|图库|gallery|photos/i, "看图片"],
];
export function phoneActivityOf(app: string): string {
  const a = app.trim();
  if (!a) return "";
  const pc = classifyActivity(a.toLowerCase(), a);
  if (pc) return pc;
  return PHONE_APPS.find(([re]) => re.test(a))?.[1] ?? "";
}

export function readPhoneObservation(s: Readonly<UsageState>, now: number): Observation[] {
  if (!s.screenOn || now - s.at > SCREEN_FRESH_MS) return [];
  return [{
    source: "手机前台", scope: "person", subject: "owner", kind: "activity", basis: "phone",
    value: phoneActivityOf(s.app), ...(s.app ? { detail: s.app } : {}),
    confidence: 0.5, at: s.at, since: s.appSince || s.at,
  }];
}

let registered = false;
export function startPhoneUsage(): void {
  if (registered) return;
  registered = true;
  registerPresenceSource({ name: "手机", scope: "person", read: (now) => (privacyOn() ? null : readPhonePresence(state, now)) });
  registerObservationSource({ name: "手机前台", read: (now) => (privacyOn() ? [] : readPhoneObservation(state, now)) });
}
