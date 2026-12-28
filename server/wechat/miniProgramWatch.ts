import crypto from "node:crypto";
import { envAllowed, privacyOn } from "../privacy";
import { localJudgeOn, privateViaCloudOn } from "../localModel";
import { observedReady, recordObserved } from "../observed/store";
import { cleanMaterial, IMAGE_TEXT_MAX } from "./mediaSense";
import { todoPoints } from "../phone/shots";
import { wechatConfig } from "./source";
import {
  collectCrossChannelMiniProgramContext,
  recentWechatMiniProgramTitles,
  type MiniProgramMatchResult,
} from "./miniProgramMatch";
import { appDayKey } from "../timezone";

export const MINI_WATCH_FIRST_DELAY_MS = 1_200;
export const MINI_WATCH_SCROLL_STEP_MS = 8_000;
export const MINI_WATCH_MAX_FOLLOWUPS = 2;
export const MINI_WATCH_HASH_COOLDOWN_MS = 3 * 60_000;
export const MINI_WATCH_MAX_PER_HOUR = 15;

const WECHAT_MINI_APP_RE = /^wechatappex(?:\.exe)?$/i;

const GENERIC_EMPTY_TITLES = new Set(["", "微信", "小程序", "wechat", "wechatappex", "weixin"]);

const BLOCKED_MINI_TITLE_RE = /(?:付款|收款|转账|微信支付|零钱|钱包|银行|信用卡|密码|实名|身份证|验证码|健康码|医保码|乘车码|外卖|美团|饿了么|瑞幸|luckin|星巴克|霸王茶姬|喜茶|奈雪|麦当劳|肯德基|点餐|奶茶|咖啡|拼多多|淘宝|京东|天猫|商城|团购|优惠|领券|秒杀|拼团|电影|猫眼|淘票票|打车|滴滴|高德|百度地图|导航|携程|去哪儿|同程|12306|顺丰|菜鸟|快递|小游戏|王者|和平精英|英雄联盟|原神|直播|视频号|抖音|快手|哔哩哔哩|b站|音乐|听书|微信读书|相册|扫一扫|朋友圈)/i;

const ALLOWED_MINI_TITLE_RE = /(?:金山文档|WPS|腾讯文档|腾讯收集表|收集表|腾讯问卷|问卷星|金数据|麦客|表单|石墨文档|飞书|钉钉|学习通|超星|雨课堂|微助教|群投票|投票|接龙|报名|抽签|小打卡|打卡|签到|作业|课程|考试|测验|答辩|汇报|分组|名单|统计|采集|调研|教务|校园|研究生|高校|学院|大学|腾讯会议|日程|排班|值班|评审|打分|汇总|申报)/i;

export function isWeChatMiniProgramApp(app: string): boolean {
  return WECHAT_MINI_APP_RE.test(String(app || "").trim());
}

export function shouldWatchMiniProgramTitle(
  title: string,
  recentCardTitles: readonly string[] = [],
): boolean {
  const t = String(title || "").trim();
  if (!t || t.length < 2) return false;
  if (GENERIC_EMPTY_TITLES.has(t.toLowerCase())) return false;
  if (BLOCKED_MINI_TITLE_RE.test(t)) return false;
  if (ALLOWED_MINI_TITLE_RE.test(t)) return true;
  const low = t.toLowerCase();
  for (const card of recentCardTitles) {
    const c = String(card || "").trim().toLowerCase();
    if (c.length < 2) continue;
    if (low.includes(c) || c.includes(low)) return true;
  }
  return false;
}

export function miniProgramWatchOn(): boolean {
  return process.env.PARTITA_MINIPROGRAM_WATCH !== "0";
}

export type MiniProgramHelpSeg = {
  groupId: string;
  from: string;
  doing: string;
  points: string[];
  pointTimes?: number[];
  before?: string[];
  todos: boolean;
  atMs: number;
};

let onHelp: ((seg: MiniProgramHelpSeg) => void) | null = null;
export function setMiniProgramOnHelp(fn: ((seg: MiniProgramHelpSeg) => void) | null): void {
  onHelp = fn;
}

export interface MiniProgramWatchDeps {
  capture: (expectedProcess: string) => Promise<{ imageDataUrl: string; title: string; width: number; height: number } | null>;
  analyze: (imageDataUrl: string, context: string) => Promise<{ text: string; summary: string; sensitive?: boolean }>;
  matchContext: (input: { text: string; desc?: string; windowTitle?: string; atMs: number }) => MiniProgramMatchResult;
  recentTitles: (now: number) => string[];
  record: (args: { points: string[]; sourceLabel: string; doing: string; atMs: number; groupId: string }) => void;
  help: (seg: MiniProgramHelpSeg) => void;
  canRun: () => boolean;
  now: () => number;
}

const prodDeps: MiniProgramWatchDeps = {
  async capture(expectedProcess) {
    const { captureForegroundWindow } = await import("../vision");
    return captureForegroundWindow({ expectedProcess, maxEdge: 1600 });
  },
  async analyze(imageDataUrl, context) {
    const { analyzeImageInContext } = await import("../vision");
    const allowCloud = wechatConfig().imageCloud || privateViaCloudOn();
    const r = await analyzeImageInContext(imageDataUrl, { context, cloud: allowCloud, fallbackLocal: true });
    return { text: r.text, summary: r.summary, sensitive: r.sensitive };
  },
  matchContext(input) {
    return collectCrossChannelMiniProgramContext(input);
  },
  recentTitles(now) {
    return recentWechatMiniProgramTitles(now);
  },
  record({ points, sourceLabel, doing, atMs, groupId }) {
    if (!observedReady() || privacyOn()) return;
    recordObserved({ channel: "screen", points, sourceLabel, doing, fromMs: atMs, toMs: atMs, groupId });
  },
  help(seg) {
    onHelp?.(seg);
  },
  canRun() {
    return miniProgramWatchOn() && !privacyOn() && envAllowed() && (localJudgeOn() || privateViaCloudOn());
  },
  now: () => Date.now(),
};

function hashDataUrl(dataUrl: string): string {
  return crypto.createHash("sha1").update(dataUrl).digest("hex").slice(0, 16);
}

export class MiniProgramWatcher {
  private activeTitle = "";
  private activeSince = 0;
  private followupsDone = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private recentHashes = new Map<string, number>();
  private capturesAt: number[] = [];

  constructor(private readonly deps: MiniProgramWatchDeps = prodDeps) {}

  noteForeground(app: string, title: string, now = this.deps.now()): void {
    if (!this.deps.canRun() || !isWeChatMiniProgramApp(app)) {
      this.clearActive();
      return;
    }
    const cleanTitle = String(title || "").trim();
    if (!shouldWatchMiniProgramTitle(cleanTitle, this.deps.recentTitles(now))) {
      this.clearActive();
      return;
    }
    if (cleanTitle !== this.activeTitle) {
      this.clearTimer();
      this.activeTitle = cleanTitle;
      this.activeSince = now;
      this.followupsDone = 0;
      this.schedule(MINI_WATCH_FIRST_DELAY_MS);
    }
  }

  stop(): void {
    this.clearActive();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private clearActive(): void {
    this.clearTimer();
    this.activeTitle = "";
    this.activeSince = 0;
    this.followupsDone = 0;
  }

  private schedule(delayMs: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.captureAndAnalyze();
    }, delayMs);
    this.timer.unref?.();
  }

  async captureAndAnalyze(expectedTitle = this.activeTitle): Promise<boolean> {
    if (this.busy || !expectedTitle || !this.deps.canRun()) return false;
    const now = this.deps.now();
    this.capturesAt = this.capturesAt.filter((t) => now - t < 3_600_000);
    if (this.capturesAt.length >= MINI_WATCH_MAX_PER_HOUR) return false;
    this.busy = true;
    try {
      const shot = await this.deps.capture("WeChatAppEx");
      if (!shot || !shot.imageDataUrl) return false;
      if (!this.deps.canRun() || (this.activeTitle && this.activeTitle !== expectedTitle)) return false;

      const effectiveTitle = (shot.title || expectedTitle).trim();
      if (!shouldWatchMiniProgramTitle(effectiveTitle, this.deps.recentTitles(now))) return false;

      const hash = hashDataUrl(shot.imageDataUrl);
      for (const [k, at] of this.recentHashes) {
        if (now - at >= MINI_WATCH_HASH_COOLDOWN_MS) this.recentHashes.delete(k);
      }
      if (this.recentHashes.has(hash)) return false;
      this.recentHashes.set(hash, now);
      this.capturesAt.push(now);

      const preMatch = this.deps.matchContext({ text: effectiveTitle, windowTitle: effectiveTitle, atMs: now });
      const ctxHint = [
        `这是电脑端打开的微信小程序窗口「${effectiveTitle}」`,
        ...preMatch.beforeLines.slice(0, 2),
      ].join(" / ");
      const seen = await this.deps.analyze(shot.imageDataUrl, ctxHint);
      if (!this.deps.canRun()) return false;
      if (seen.sensitive) {
        console.log(`[微信小程序看屏] 「${effectiveTitle.slice(0, 24)}」含敏感内容，整帧丢弃`);
        return false;
      }

      const rawText = String(seen.text || "").trim();
      const summary = cleanMaterial(seen.summary || "", 120).replace(/[。.\s]+$/, "");
      const points = todoPoints(rawText);
      if (!points.length && !summary) return false;

      const match = this.deps.matchContext({ text: rawText, desc: summary, windowTitle: effectiveTitle, atMs: now });
      const sourceLabel = `微信小程序·${effectiveTitle.slice(0, 28)}`;
      const statement = `微信小程序「${effectiveTitle.slice(0, 28)}」：${summary || "已打开页面"}${rawText ? `。页面文字：「${cleanMaterial(rawText, IMAGE_TEXT_MAX)}」` : ""}`;
      const groupId = `wxmini:${appDayKey(now)}:${effectiveTitle.slice(0, 32)}:${hash.slice(0, 8)}`;
      this.deps.record({ points: [statement], sourceLabel, doing: summary || `查看小程序·${effectiveTitle.slice(0, 20)}`, atMs: now, groupId });

      const helpPoints = points.length ? points : (summary ? [`页面摘要：${summary}`] : []);
      if (helpPoints.length) {
        const from = match.matchedSourceLabel
          ? `微信小程序「${effectiveTitle.slice(0, 24)}」（关联：${match.matchedSourceLabel}）`
          : `微信小程序「${effectiveTitle.slice(0, 24)}」`;
        this.deps.help({
          groupId,
          from,
          doing: `查看微信小程序·${effectiveTitle.slice(0, 24)}`,
          points: helpPoints,
          ...(match.beforeLines.length ? { before: match.beforeLines } : {}),
          todos: true,
          atMs: now,
        });
      }
      console.log(`[微信小程序看屏] 已读取「${effectiveTitle.slice(0, 24)}」（${points.length} 行字${match.matchedSourceLabel ? `，关联「${match.matchedSourceLabel}」` : ""}${match.matchedCourse ? `，课程：${match.matchedCourse}` : ""}）`);
      return true;
    } catch (e) {
      console.warn("[微信小程序看屏] 抓拍/识图失败（忽略）：", e instanceof Error ? e.message : e);
      return false;
    } finally {
      this.busy = false;
      if (this.activeTitle === expectedTitle && this.followupsDone < MINI_WATCH_MAX_FOLLOWUPS && this.deps.canRun()) {
        this.followupsDone++;
        this.schedule(MINI_WATCH_SCROLL_STEP_MS);
      }
    }
  }
}

const singleton = new MiniProgramWatcher();

export function noteForegroundForMiniProgram(app: string, title: string, now = Date.now()): void {
  singleton.noteForeground(app, title, now);
}

export function stopMiniProgramWatch(): void {
  singleton.stop();
}
