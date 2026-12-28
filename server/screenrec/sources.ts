export type SoundKind = "meeting" | "call" | "video" | "music" | "browser" | "other";

export const KIND_LABEL: Record<SoundKind, string> = {
  meeting: "会议", call: "通话/聊天软件", video: "视频", music: "音乐", browser: "浏览器（认不出在放什么）", other: "其它程序",
};

const EDU_OR_WORK_STREAM_RE = /公开课|讲座|发布会|财报|课程|教学|研报|学术|会议|答辩|面试|宣讲|培训|编程|代码|教程|网课|直播课|雨课堂|腾讯课堂|网易云课堂|技术分享|源码|算法|论文|经济|金融|政策/;
const LIVE_APP_RE = /^(?:douyu|huya|huyaclient|twitch|bilibili_live|livehime)\.exe$/i;
const ENTERTAINMENT_LIVE_TITLE_RE = /(?:桌面端直播间|哔哩哔哩直播|斗鱼直播|虎牙直播|抖音直播|快手直播|\bTwitch\b|正在直播|直播间(?:\s|$|[_\-–—·|｜])|的直播间|\b(?:LPL|LCK|KPL|VCT|PCL|PGC|TI\d{1,2})\b|启点赛|冒泡赛|季后赛(?:赛后|复盘|直播|解说)|电竞(?:比赛|赛事|直播|解说)|游戏(?:实况|解说|直播)|排位上分|五杀集锦|主播.{0,8}直播)/i;

export function isEntertainmentLivestream(source?: {
  app?: string;
  title?: string;
  kind?: string;
  withMeeting?: boolean;
} | null): boolean {
  if (!source || source.withMeeting || source.kind === "meeting") return false;
  const app = String(source.app ?? "").split(/[\\/]/).pop()?.trim() || "";
  const title = String(source.title ?? "").trim();
  if (EDU_OR_WORK_STREAM_RE.test(title)) return false;
  if (LIVE_APP_RE.test(app)) return true;
  if (ENTERTAINMENT_LIVE_TITLE_RE.test(title)) return true;
  return false;
}

export function gameAudioSource(source?: { app?: string; title?: string; kind?: string; withMeeting?: boolean } | null): boolean {
  if (!source?.app || source.withMeeting || source.kind !== "other") return false;
  const app = source.app.split(/[\\/]/).pop() || "";
  if (classifySource(app, source.title || "") !== "other") return false;
  return /(?:-win(?:32|64)-shipping|^(?:valorant|league of legends|cs2|csgo|dota2|minecraft|terraria|ittakestwo|splitfiction|yuanshen|genshinimpact|starrail|zenlesszonezero|eldenring|sekiro|bg3|bg3_dx11|r5apex|overwatch|tslgame|naraka|deltaforce|helldivers2|palworld|stardew valley|hollow_knight|factorio|rimworld|dontstarve_steam|dst))\.exe$/i.test(app);
}

export function shouldSweepAsGame(source?: {
  gaming?: boolean;
  kind?: string;
  app?: string;
  title?: string;
  withMeeting?: boolean;
  callPurpose?: string;
} | null): boolean {
  if (!source || source.withMeeting || source.callPurpose === "meeting") return false;
  if (source.kind === "call") return source.callPurpose === "game";
  return source.gaming === true && gameAudioSource(source);
}

export interface SoundSource { app: string; title: string; peak: number }

const DUAL_OFFICE_APP = /^(feishu|lark|dingtalk|wxwork|ms-teams|teams)\.exe$/i;
const OFFICE_MEETING_TITLE = /会议|Meeting|视频通话|语音会议|线上会议|研讨|例会|周会/i;

const APP_KIND: [RegExp, SoundKind][] = [
  [/^(wemeetapp|wemeet|voovmeeting|zoom|webex|ciscowebex|tencentmeeting)\.exe$/i, "meeting"],
  [/^(wechat|weixin|qq|tim|discord|skype|telegram|oopz|kook|kaiheila|teamspeak|ts3client_win64|ts3client_win32|ts5client|yy|yyexternal|heybox|xiaoheihe|gamebar|xboxgamebar)\.exe$/i, "call"],
  [/^(potplayermini64|potplayermini|potplayer|vlc|mpc-hc64|mpc-hc|mpc-be64|thunderplayer|xmp|qqlive|iqiyi|youku|bilibili|哔哩哔哩)\.exe$/i, "video"],
  [/^(cloudmusic|qqmusic|kugou|kuwomusic|spotify|foobar2000|aimp|musicbee|applemusic)\.exe$/i, "music"],
  [/^(chrome|msedge|firefox|360se|360chrome|qqbrowser|sogouexplorer|opera|brave|vivaldi|arc)\.exe$/i, "browser"],
];

const TITLE_KIND: [RegExp, SoundKind][] = [
  [/腾讯会议|飞书会议|钉钉会议|企业微信会议|Google Meet|meet\.google|Zoom Meeting|Teams|Webex|Jitsi|Whereby|ClassIn|会议中|视频会议|线上会议|语音会议/i, "meeting"],
  [/哔哩哔哩|bilibili|YouTube|优酷|爱奇艺|腾讯视频|芒果TV|西瓜视频|抖音|Netflix|直播/i, "video"],
  [/网易云音乐|QQ音乐|酷狗|Spotify|SoundCloud/i, "music"],
];

export function classifySource(app: string, title: string): SoundKind {
  const a = app.trim();
  if (DUAL_OFFICE_APP.test(a)) {
    return OFFICE_MEETING_TITLE.test(title) ? "meeting" : "call";
  }
  let kind: SoundKind = "other";
  for (const [re, k] of APP_KIND) if (re.test(a)) { kind = k; break; }
  if (kind === "browser" || kind === "other") {
    for (const [re, k] of TITLE_KIND) if (re.test(title)) return k;
  }
  return kind;
}

export function dominantSource(samples: readonly SoundSource[][]): { app: string; title: string; kind: SoundKind } | null {
  const score = new Map<string, { s: number; title: string }>();
  for (const snap of samples) for (const x of snap) {
    const cur = score.get(x.app) ?? { s: 0, title: "" };
    cur.s += x.peak;
    if (x.title) cur.title = x.title;
    score.set(x.app, cur);
  }
  let best: { app: string; s: number; title: string } | null = null;
  for (const [app, v] of score) if (!best || v.s > best.s) best = { app, s: v.s, title: v.title };
  return best ? { app: best.app, title: best.title, kind: classifySource(best.app, best.title) } : null;
}

export function meetingHeard(samples: readonly SoundSource[][]): boolean {
  return samples.some((snap) => snap.some((x) => x.peak > 0 && classifySource(x.app, x.title) === "meeting"));
}

const APP_NAME: [RegExp, string][] = [
  [/^(wemeetapp|wemeet|tencentmeeting)\.exe$/i, "腾讯会议"], [/^voovmeeting\.exe$/i, "VooV Meeting"],
  [/^(feishu|lark)\.exe$/i, "飞书"], [/^dingtalk\.exe$/i, "钉钉"], [/^wxwork\.exe$/i, "企业微信"], [/^zoom\.exe$/i, "Zoom"],
  [/^(ms-teams|teams)\.exe$/i, "Teams"], [/^(wechat|weixin)\.exe$/i, "微信"], [/^(qq|tim)\.exe$/i, "QQ"], [/^oopz\.exe$/i, "Oopz"], [/^(kook|kaiheila)\.exe$/i, "KOOK"],
  [/^(teamspeak|ts3client_win64|ts3client_win32|ts5client)\.exe$/i, "TeamSpeak"], [/^(yy|yyexternal)\.exe$/i, "YY"],
  [/^(heybox|xiaoheihe)\.exe$/i, "小黑盒语音"], [/^(gamebar|xboxgamebar)\.exe$/i, "Xbox Game Bar"],
  [/^chrome\.exe$/i, "Chrome"], [/^msedge\.exe$/i, "Edge"], [/^firefox\.exe$/i, "Firefox"],
  [/^cloudmusic\.exe$/i, "网易云音乐"], [/^qqmusic\.exe$/i, "QQ音乐"], [/^potplayer/i, "PotPlayer"],
];

export function sourceLabel(s: { app: string; title: string; kind: SoundKind }): string {
  let name = s.app.replace(/\.exe$/i, "");
  for (const [re, n] of APP_NAME) if (re.test(s.app)) { name = n; break; }
  if (s.kind === "video" || s.kind === "browser" || (s.kind === "meeting" && /chrome|edge|firefox/i.test(name))) {
    const t = s.title.replace(/\s*[-–—]\s*(Google Chrome|Microsoft Edge|Mozilla Firefox|个人.*)$/i, "").trim();
    if (t) return `${name} 里的「${t.length > 40 ? `${t.slice(0, 40)}…` : t}」`;
  }
  return name;
}
