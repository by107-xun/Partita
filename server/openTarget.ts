import { scanInstalledApps } from "./work";

export type OpenKind = "app" | "site";

export interface OpenTarget {
  kind: OpenKind;
  name: string;
  target: string;
}

export const OPEN_SKILL_PREFIX = "builtin:open";

interface SiteSpec { name: string; url: string; alias: readonly string[] }

const SITES: readonly SiteSpec[] = [
  { name: "哔哩哔哩", url: "https://www.bilibili.com", alias: ["b站", "bilibili", "哔哩哔哩", "小破站"] },
  { name: "知乎", url: "https://www.zhihu.com", alias: ["知乎", "zhihu"] },
  { name: "微博", url: "https://weibo.com", alias: ["微博", "weibo", "新浪微博"] },
  { name: "百度", url: "https://www.baidu.com", alias: ["百度", "baidu"] },
  { name: "小红书", url: "https://www.xiaohongshu.com", alias: ["小红书", "xiaohongshu", "红书"] },
  { name: "抖音", url: "https://www.douyin.com", alias: ["抖音", "douyin"] },
  { name: "豆瓣", url: "https://www.douban.com", alias: ["豆瓣", "douban"] },
  { name: "淘宝", url: "https://www.taobao.com", alias: ["淘宝", "taobao"] },
  { name: "京东", url: "https://www.jd.com", alias: ["京东", "jd"] },
  { name: "网易云音乐", url: "https://music.163.com", alias: ["网易云", "网易云音乐", "网易音乐"] },
  { name: "QQ音乐", url: "https://y.qq.com", alias: ["qq音乐", "qq音乐网页"] },
  { name: "腾讯视频", url: "https://v.qq.com", alias: ["腾讯视频"] },
  { name: "爱奇艺", url: "https://www.iqiyi.com", alias: ["爱奇艺", "iqiyi"] },
  { name: "12306", url: "https://www.12306.cn", alias: ["12306", "铁路12306", "订火车票"] },
  { name: "高德地图", url: "https://www.amap.com", alias: ["高德", "高德地图", "amap"] },
  { name: "GitHub", url: "https://github.com", alias: ["github", "git hub"] },
  { name: "YouTube", url: "https://www.youtube.com", alias: ["youtube", "油管"] },
  { name: "Google", url: "https://www.google.com", alias: ["google", "谷歌"] },
  { name: "Steam", url: "https://store.steampowered.com", alias: ["steam", "蒸汽平台"] },
  { name: "掘金", url: "https://juejin.cn", alias: ["掘金", "juejin"] },
  { name: "CSDN", url: "https://www.csdn.net", alias: ["csdn"] },
  { name: "Stack Overflow", url: "https://stackoverflow.com", alias: ["stackoverflow", "stack overflow", "so"] },
];

export function listOpenSites(): readonly SiteSpec[] { return SITES; }

const APP_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ["b站", "bilibili", "哔哩哔哩", "小破站"],
  ["网易云", "网易云音乐", "网易音乐", "cloudmusic"],
  ["qq音乐", "qqmusic"],
  ["微信", "wechat", "weixin"],
  ["谷歌浏览器", "googlechrome", "chrome"],
  ["edge", "microsoftedge", "edge浏览器"],
  ["飞书", "feishu", "lark"],
  ["钉钉", "dingtalk"],
  ["steam", "蒸汽平台"],
  ["抖音", "douyin"],
  ["小红书", "xiaohongshu"],
  ["高德", "高德地图", "amap"],
];

const AUX_SHORTCUT_KEYWORDS = [
  "投稿",
  "快捷方式",
  "直播姬",
  "助手",
  "工具",
  "插件",
  "更新",
  "修复",
  "配置",
  "launcher",
  "updater",
  "helper",
];

function norm(s: string): string {
  return (s || "").toLowerCase().replace(/[\s\-_·・—–]/g, "").trim();
}

function stripAppWrapper(q: string): string {
  return q
    .replace(/(?:的)?(?:桌面)?(?:客户端|软件|应用|程序|桌面端|桌面版|app)$/i, "")
    .replace(/^的+|的+$/g, "")
    .trim();
}

function stripWebWrapper(q: string): string {
  return q
    .replace(/(?:的)?(?:网页版|网页|官网|网站|页面)$/i, "")
    .replace(/^的+|的+$/g, "")
    .trim();
}

function expandAppQueryVariants(q: string): string[] {
  const base = norm(q);
  const stripped = norm(stripAppWrapper(q));
  const out = new Set<string>();
  for (const seed of [base, stripped]) {
    if (!seed) continue;
    out.add(seed);
    for (const group of APP_ALIAS_GROUPS) {
      if (group.some((a) => norm(a) === seed)) {
        for (const a of group) out.add(norm(a));
      }
    }
  }
  return [...out];
}

function hasUnexpectedAuxKeyword(appNorm: string, queryNorm: string): boolean {
  for (const kw of AUX_SHORTCUT_KEYWORDS) {
    if (appNorm.includes(kw) && !queryNorm.includes(kw)) return true;
  }
  return false;
}

function asUrl(q: string): OpenTarget | null {
  if (!/^https?:\/\/\S+$/i.test(q)) return null;
  try {
    const u = new URL(q);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return { kind: "site", name: u.hostname.replace(/^www\./i, ""), target: u.toString() };
  } catch { return null; }
}

function asBareDomain(q: string): OpenTarget | null {
  if (/\s/.test(q)) return null;
  if (!/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,24}(\/[^\s]*)?$/i.test(q)) return null;
  return asUrl(`https://${q}`);
}

function matchSite(q: string): OpenTarget | null {
  const candidates = [...new Set([norm(q), norm(stripWebWrapper(q)), norm(stripAppWrapper(q))].filter(Boolean))];
  if (!candidates.length) return null;
  for (const n of candidates) {
    for (const s of SITES) {
      if (s.alias.some((a) => norm(a) === n) || norm(s.name) === n) {
        return { kind: "site", name: s.name, target: s.url };
      }
    }
  }
  return null;
}

function matchApp(q: string, apps: readonly { name: string; path: string }[]): OpenTarget | null {
  const rawNorm = norm(q);
  const variants = expandAppQueryVariants(q);
  if (!variants.length) return null;
  let best: { tier: number; app: { name: string; path: string } } | null = null;
  for (const app of apps) {
    const an = norm(app.name);
    if (!an) continue;
    if (hasUnexpectedAuxKeyword(an, rawNorm)) continue;
    let tier = -1;
    for (const n of variants) {
      let t = -1;
      if (an === n) t = 0;
      else if (n.length >= 2 && an.startsWith(n)) t = 1;
      else if (n.length >= 2 && an.includes(n)) t = 2;
      else if (an.length >= 2 && n.includes(an)) t = 3;
      if (t >= 0 && (tier < 0 || t < tier)) tier = t;
    }
    if (tier < 0) continue;
    if (!best || tier < best.tier || (tier === best.tier && app.name.length < best.app.name.length)) {
      best = { tier, app };
    }
  }
  return best ? { kind: "app", name: best.app.name, target: best.app.path } : null;
}

export function resolveOpenTarget(
  query: string,
  apps: readonly { name: string; path: string }[] = scanInstalledApps(),
): OpenTarget | null {
  const q = (query || "").trim().replace(/^["'「『（(]+|["'」』）)]+$/g, "");
  if (!q || q.length > 200) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(q) && !/^https?:/i.test(q)) return null;
  const preferWeb = /(?:网页版|网页|官网|网站)$/.test(q);
  if (preferWeb) return asUrl(q) ?? asBareDomain(q) ?? matchSite(q);
  return asUrl(q) ?? asBareDomain(q) ?? matchApp(q, apps) ?? matchSite(q);
}

export function openTargetHint(): string {
  return `已装的应用直接说名字（如「微信」「Steam」）；常用网站：${SITES.map((s) => s.name).join("、")}；其它地方给完整网址。`;
}
