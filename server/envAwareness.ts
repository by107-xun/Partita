import fs from "node:fs";
import { ACTIVITY_KEYS, type ActivityOrUnknown, normalizeActivity } from "../shared/activity";
import { CHAT_MODEL, dchat } from "./llm";
import { privacyOn } from "./privacy";
import { filterSecrets } from "./secretFilter";
import { hitsForPrompt, searchEnabled, webSearch } from "./search";
import { dataPath } from "./paths";
import { envState } from "./state/envState";

export function classifyActivity(app: string, title: string): ActivityOrUnknown {
  const a = (app || "").toLowerCase();
  const t = (title || "").toLowerCase();
  const has = (s: string, ...keys: string[]) => keys.some((k) => s.includes(k));
  if (has(a, "partita", "partita") || has(t, "partita")) return "";
  if (has(a, "potplayer", "vlc", "mpv", "mpc-hc") ||
      has(t, "哔哩哔哩", "bilibili", "youtube", "优酷", "爱奇艺", "腾讯视频", "netflix", "番剧", "正在播放")) return "看视频";
  const isGameLauncher = /^(?:steam|steamwebhelper|epicgameslauncher|battle\.net|wegame|riotclientservices|riotclientux|ubisoftconnect|eaapp|eadestop)\.exe$/i.test(a)
    || /^(?:steam|steamwebhelper|epicgameslauncher|battle\.net|wegame)$/.test(a);
  if (!isGameLauncher && (
    /-win(?:32|64)-shipping(?:\.exe)?$/i.test(a) ||
    has(a, "valorant", "leagueclient", "league of legends", "genshin", "yuanshen", "cs2", "csgo", "dota2",
      "minecraft", "plain craft", "plaincraft", "hmcl", "pcl", "lunar", "badlion",
      "terraria", "ittakestwo", "splitfiction", "starrail", "zenless", "eldenring", "sekiro", "bg3",
      "r5apex", "overwatch", "tslgame", "naraka", "deltaforce", "helldivers2", "palworld",
      "stardew valley", "hollow_knight", "factorio", "rimworld", "dontstarve") ||
    has(t, "valorant", "无畏契约", "英雄联盟", "原神", "minecraft", "我的世界", "崩坏：星穹铁道", "绝区零", "艾尔登法环", "黑神话：悟空", "双人成行", "双影奇境", "泰拉瑞亚")
  )) return "打游戏";
  if (has(a, "code.exe", "cursor", "windsurf", "devenv", "idea64", "pycharm", "webstorm", "rustrover", "goland", "clion", "sublime_text", "hbuilder")) return "写代码";
  if (has(a, "windowsterminal", "wt.exe", "powershell", "cmd.exe", "alacritty", "conemu")) return "敲命令行";
  if (has(a, "wechat", "weixin", "qq.exe", "tim.exe", "telegram", "discord", "oopz", "kook", "wxwork", "dingtalk", "feishu", "lark", "ms-teams")) return "聊天";
  if (has(a, "winword", "excel", "powerpnt", "wps", "wpp.exe", "et.exe", "notion", "obsidian", "typora", "acrobat", "foxit",
          "notepad", "zotero", "endnote", "sumatrapdf", "cajviewer", "知网研学", "xmind", "onenote")) return "看文档/办公";
  if (a === "explorer.exe" || a === "explorer" || has(a, "everything.exe", "totalcmd")) return "整理文件";
  if (has(a, "photos.exe", "photolaunch", "photoviewer", "honeyview", "imageglass", "nomacs", "jpegview", "irfanview", "xnview", "2345pic")) return "看图片";
  if (has(a, "cloudmusic", "qqmusic", "spotify", "foobar")) return "听音乐";
  if (has(a, "photoshop", "illustrator", "figma", "blender", "premiere", "aftereffect", "live2d")) return "搞创作/设计";
  if (has(a, "chrome", "msedge", "firefox", "opera", "brave", "360se", "qqbrowser")) {
    if (has(t, "雨课堂", "中国大学mooc", "智慧树", "腾讯课堂", "学堂在线", "网易云课堂", "直播课")) return "看视频";
    if (has(t, "知网", "cnki", "arxiv", "pubmed", "sciencedirect", "springer", "wiley", "researchgate", "谷歌学术", "google scholar",
      "百度学术", "万方", "维普", "overleaf", ".pdf", "腾讯文档", "飞书文档", "飞书云文档", "语雀", "石墨文档", "金山文档", "wps 文档",
      "google docs", "google 文档", "notion", "学习通", "超星")) return "看文档/办公";
    return "上网";
  }
  return "";
}

export function isSystemShell(app: string): boolean {
  const a = (app || "").toLowerCase();
  return ["searchhost", "startmenuexperiencehost", "shellexperiencehost", "shellhost", "openwith", "pickerhost",
    "credentialuibroker", "lockapp", "textinputhost",
    "partita"].some((k) => a.includes(k));
}

export const ENV_CLASS_FILE = dataPath("env-class-cache.json");
export let envClassCache: Record<string, string> = {};
function saveEnvClassCache() { try { fs.writeFileSync(ENV_CLASS_FILE, JSON.stringify(envClassCache, null, 2)); } catch {  } }
try { envClassCache = JSON.parse(fs.readFileSync(ENV_CLASS_FILE, "utf8")); } catch { envClassCache = {}; }
const ENV_CATEGORIES: readonly string[] = ACTIVITY_KEYS;
const envClassifying = new Set<string>();

const APP_SUFFIX = /(Visual Studio Code|VS ?Code|Cursor|Windsurf|PyCharm|IntelliJ IDEA|WebStorm|GoLand|CLion|RustRover|Sublime Text|HBuilder ?X?|WPS Office|WPS 文字|WPS 表格|WPS 演示|Microsoft Word|Word|Excel|PowerPoint|Adobe Acrobat.*|Foxit.*|Google Chrome|Microsoft\u200b? ?Edge|Mozilla Firefox|Firefox|Opera|Brave|360安全浏览器|QQ浏览器|哔哩哔哩.*|bilibili|YouTube|Photoshop|Illustrator|Figma|Blender|Obsidian|Notion|Typora|照片)$/i;
export function activityDetail(category: string, title: string): string {
  if (!category || category === "敲命令行" || category === "聊天") return "";
  const parts = title.replace(/^[●•*]\s*/, "").split(/\s+[-—–|]\s+|_(?=哔哩哔哩)/).map((s) => s.trim()).filter(Boolean)
    .filter((s) => !APP_SUFFIX.test(s) && !/^(个人|工作|Personal)$/.test(s) && !/^(无标题|Untitled|新标签页|New Tab)$/i.test(s));
  if (!parts.length) return "";
  const pick = category === "写代码" && parts.length >= 2 ? parts[parts.length - 1] : parts[0];
  return pick.length > 30 ? `${pick.slice(0, 30)}…` : pick;
}

export const STABLE_SWITCH_MS = 20_000;

export interface StableCategoryState { stable: string; stableSince: number; pending: string; pendingSince: number }

export function stepStableCategory(s: StableCategoryState, cat: string, now: number): StableCategoryState {
  if (cat === s.stable) return { ...s, pending: "", pendingSince: 0 };
  if (!s.stable) return { stable: cat, stableSince: cat ? now : 0, pending: "", pendingSince: 0 };
  const pendingSince = s.pending === cat ? s.pendingSince : now;
  if (now - pendingSince >= STABLE_SWITCH_MS) return { stable: cat, stableSince: cat ? pendingSince : 0, pending: "", pendingSince: 0 };
  return { ...s, pending: cat, pendingSince };
}

let lastOpenApps = "";
export function noteOpenWindows(list: readonly { app: string; title: string; minimized: boolean }[], now = Date.now()): void {
  envState.envOpenWindows = list.slice(0, 40).map((w) => ({
    app: (w.app || "").toLowerCase(), title: (w.title || "").slice(0, 50), minimized: !!w.minimized,
    category: classifyActivity(w.app, w.title) || cachedClass(envClassCache[(w.app || "").toLowerCase()], now).cat || "",
  })).filter((w) => w.app && !isSystemShell(w.app));
  envState.envOpenWindowsAt = now;
  const apps = [...new Set(envState.envOpenWindows.map((w) => w.app))].sort().join("、");
  if (apps !== lastOpenApps) { lastOpenApps = apps; console.log(`[环境·开着的] ${apps || "（没有）"}`); }
}

export const GAME_SPAN_GAP_MS = 5 * 60_000;
export const GAME_SPAN_KEEP_MS = 6 * 3600_000;

export type GameSpan = { from: number; to: number };

export function stepGameSpans(spans: readonly GameSpan[], now: number): GameSpan[] {
  const kept = spans.filter((s) => now - s.to < GAME_SPAN_KEEP_MS).map((s) => ({ ...s }));
  const last = kept[kept.length - 1];
  if (last && now >= last.to && now - last.to <= GAME_SPAN_GAP_MS) last.to = now;
  else if (!last || now > last.to) kept.push({ from: now, to: now });
  return kept;
}

export function inGameSpansAt(spans: readonly GameSpan[], atMs: number, padMs = 60_000): boolean {
  return spans.some((s) => atMs >= s.from - padMs && atMs <= s.to + padMs);
}

export function gameSpansOverlap(spans: readonly GameSpan[], fromMs: number, toMs: number, padMs = 60_000): number {
  if (!spans.length) return 0;
  if (toMs <= fromMs) return inGameSpansAt(spans, fromMs, padMs) ? 1 : 0;
  const merged: GameSpan[] = [];
  for (const s of [...spans].map((x) => ({ from: x.from - padMs, to: x.to + padMs })).sort((a, b) => a.from - b.from)) {
    const last = merged[merged.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else merged.push(s);
  }
  let covered = 0;
  for (const s of merged) covered += Math.max(0, Math.min(toMs, s.to) - Math.max(fromMs, s.from));
  return Math.min(1, covered / (toMs - fromMs));
}

export function noteGameSpan(now = Date.now()): void {
  envState.gameSpans = stepGameSpans(envState.gameSpans, now);
}
export function wasInGameAt(atMs: number, padMs = 60_000): boolean {
  return inGameSpansAt(envState.gameSpans, atMs, padMs);
}
export function gameOverlapRatio(fromMs: number, toMs: number, padMs = 60_000): number {
  return gameSpansOverlap(envState.gameSpans, fromMs, toMs, padMs);
}

export function applyEnvCategory(cat: string, now = Date.now()): void {
  if (cat !== envState.envRawCategory) { envState.envRawCategory = cat; envState.envRawSince = cat ? now : 0; }
  if (cat === "打游戏") { envState.envLastGameAt = now; noteGameSpan(now); }
  const next = stepStableCategory({ stable: envState.envCategory, stableSince: envState.envSince, pending: envState.envPendingCategory, pendingSince: envState.envPendingSince }, cat, now);
  envState.envPendingCategory = next.pending;
  envState.envPendingSince = next.pendingSince;
  if (next.stable === envState.envCategory) return;
  envState.envCategory = next.stable;
  envState.envSince = next.stableSince;
  console.log(`[环境] 主人此刻：${next.stable || "（认不出·不声称）"}${envState.envIdleSec >= 120 ? `｜键鼠静默约 ${Math.round(envState.envIdleSec / 60)} 分钟` : ""}`);
}

export const ENV_UNKNOWN_RETRY_MS = 7 * 86_400_000;
export function cachedClass(cached: string | undefined, now: number): { cat: ActivityOrUnknown; ask: boolean } {
  if (cached === undefined) return { cat: "", ask: true };
  if (cached === "_none") return { cat: "", ask: true };
  const m = /^_none@(\d+)$/.exec(cached);
  if (m) return { cat: "", ask: now - Number(m[1]) >= ENV_UNKNOWN_RETRY_MS };
  return { cat: normalizeActivity(cached), ask: false };
}

async function askClass(app: string, _title: string, found = ""): Promise<{ out: string; norm: ActivityOrUnknown }> {
  const r: any = await dchat({
    model: CHAT_MODEL, temperature: 0, max_tokens: 12,
    messages: [{ role: "system", content: `根据 Windows 前台程序名，判断用户大概在做什么。【只能】回答下面之一(原样输出、不要标点或解释)：${ENV_CATEGORIES.join("/")}/不确定。\n程序名：${filterSecrets(app)}${found ? `\n网上查到的这个程序是什么：\n${found}` : ""}` }],
  });
  const out = (r.choices?.[0]?.message?.content ?? "").trim();
  return { out, norm: normalizeActivity(out) };
}

export async function llmClassifyApp(appKey: string, app: string, title: string): Promise<void> {
  if (privacyOn() || !appKey || envClassifying.has(appKey) || !cachedClass(envClassCache[appKey], Date.now()).ask) return;
  envClassifying.add(appKey);
  try {
    let { out, norm } = await askClass(app, title);
    if (!norm && searchEnabled()) {
      const name = app.replace(/\.exe$/i, "");
      const hits = await webSearch(`${name} 是什么软件`, 3).catch(() => []);
      if (hits.length) {
        ({ out, norm } = await askClass(app, title, hitsForPrompt(hits, 3, 160)));
        console.log(`[环境·判类] ${app} 先判不出，查了「${name} 是什么软件」再判 → ${norm || "还是不确定"}`);
      }
    }
    envClassCache[appKey] = norm || `_none@${Date.now()}`;
    saveEnvClassCache();
    console.log(`[环境·判类] 大脑判定 ${app} → ${norm || `不确定(原文「${out}」，7 天内当认不出)`}`);
    if (norm && envState.envLastApp === appKey) applyEnvCategory(norm);
  } catch {  }
  finally { envClassifying.delete(appKey); }
}

export const STUCK_DWELL_MIN_MS = 8 * 60_000;
export const STUCK_BOUNCE_WINDOW_MS = 12 * 60_000;
export const STUCK_BOUNCE_THRESHOLD = 4;
export const STUCK_COOLDOWN_MS = 45 * 60_000;
export const STUCK_IDLE_MAX_SEC = 120;

const BROWSER_APP_RE = /(chrome|msedge|firefox|opera|brave|arc|360se|qqbrowser)/i;
const DEV_WORK_APP_RE = /(code\.exe|cursor|windsurf|devenv|idea64|pycharm|webstorm|rustrover|goland|clion|windowsterminal|wt\.exe|powershell|cmd\.exe|alacritty)/i;
const TROUBLESHOOT_TITLE_RE = /(stackoverflow|stack overflow|github\s*issues?|issue\s*#\d+|csdn|segmentfault|掘金|博客园|报错|异常|错误|无法启动|怎么解决|如何解决|怎么办|排查|修复|debug|exception|traceback|typeerror|referenceerror|syntaxerror|not found|cannot find|failed to|errno|err_|404|500|502|503)/i;

export interface PossibleStuckCue {
  kind: "possible_stuck_state";
  since: number;
  dwellMs: number;
  bounces: number;
  topicHint: string;
  emittedAt: number;
}

export interface BrowserStuckTrackerState {
  troubleshootSince: number;
  lastSampleAt: number;
  lastZone: "browser_debug" | "dev" | "other";
  bounceTimes: number[];
  lastEmittedAt: number;
}

export function initialBrowserStuckState(): BrowserStuckTrackerState {
  return { troubleshootSince: 0, lastSampleAt: 0, lastZone: "other", bounceTimes: [], lastEmittedAt: 0 };
}

export function isBrowserTroubleshootingPage(app: string, title: string): boolean {
  return BROWSER_APP_RE.test(app || "") && TROUBLESHOOT_TITLE_RE.test(title || "");
}

export function stepBrowserStuckState(
  prev: BrowserStuckTrackerState,
  sample: { app: string; title: string; idleSec: number; now: number },
): { next: BrowserStuckTrackerState; cue: PossibleStuckCue | null } {
  const { app, title, idleSec, now } = sample;
  if (idleSec >= STUCK_IDLE_MAX_SEC) {
    return {
      next: { ...prev, troubleshootSince: 0, lastSampleAt: now, lastZone: "other" },
      cue: null,
    };
  }
  const inBrowserDebug = isBrowserTroubleshootingPage(app, title);
  const inDev = DEV_WORK_APP_RE.test(app || "");
  const zone: BrowserStuckTrackerState["lastZone"] = inBrowserDebug ? "browser_debug" : inDev ? "dev" : "other";
  const bounceTimes = prev.bounceTimes.filter((t) => now - t <= STUCK_BOUNCE_WINDOW_MS);

  if (zone === "browser_debug" && prev.lastZone === "dev") {
    bounceTimes.push(now);
  }
  const gapTooLong = prev.lastSampleAt > 0 && now - prev.lastSampleAt > 3 * 60_000;
  let troubleshootSince = prev.troubleshootSince;
  if (zone === "browser_debug") {
    if (!troubleshootSince || gapTooLong) troubleshootSince = now;
  } else if (zone === "other" || gapTooLong) {
    troubleshootSince = 0;
  }

  const dwellMs = troubleshootSince > 0 ? Math.max(0, now - troubleshootSince) : 0;
  const hitDwell = zone === "browser_debug" && dwellMs >= STUCK_DWELL_MIN_MS;
  const hitBounce = zone === "browser_debug" && bounceTimes.length >= STUCK_BOUNCE_THRESHOLD;
  const coolOk = !prev.lastEmittedAt || now - prev.lastEmittedAt >= STUCK_COOLDOWN_MS;

  if ((hitDwell || hitBounce) && coolOk) {
    const cue: PossibleStuckCue = {
      kind: "possible_stuck_state",
      since: troubleshootSince || bounceTimes[0] || now,
      dwellMs,
      bounces: bounceTimes.length,
      topicHint: hitBounce ? "在代码/终端与排查资料间来回切了好几次" : "在查报错或排障页面停留了好一会儿",
      emittedAt: now,
    };
    return {
      next: {
        troubleshootSince: 0,
        lastSampleAt: now,
        lastZone: zone,
        bounceTimes: [],
        lastEmittedAt: now,
      },
      cue,
    };
  }

  return {
    next: {
      troubleshootSince,
      lastSampleAt: now,
      lastZone: zone,
      bounceTimes,
      lastEmittedAt: prev.lastEmittedAt,
    },
    cue: null,
  };
}

let browserStuckState: BrowserStuckTrackerState = initialBrowserStuckState();

export function updateBrowserStuckCue(app: string, title: string, idleSec: number, now = Date.now()): PossibleStuckCue | null {
  const { next, cue } = stepBrowserStuckState(browserStuckState, { app, title, idleSec, now });
  browserStuckState = next;
  if (cue) {
    envState.possibleStuckCue = cue;
    console.log(`[环境·轻提示] possible_stuck_state：${cue.topicHint}（dwell=${Math.round(cue.dwellMs / 60_000)}m, bounces=${cue.bounces}）`);
  }
  return cue;
}

export function takePossibleStuckCue(now = Date.now()): PossibleStuckCue | null {
  const cue = envState.possibleStuckCue;
  if (!cue) return null;
  if (now - cue.emittedAt > 10 * 60_000) {
    envState.possibleStuckCue = null;
    return null;
  }
  envState.possibleStuckCue = null;
  return cue;
}

export function _resetBrowserStuckForTest(): void {
  browserStuckState = initialBrowserStuckState();
  envState.possibleStuckCue = null;
}
