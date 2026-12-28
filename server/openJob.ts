import { sameInstallTarget } from "./handInstall";
import { namedPlaceIn } from "./workBrief";

export const OPEN_JOB_IDLE_MS = 30 * 60_000;

export interface OpenJob {
  goal: string;
  lastAt: number;
  did: string[];
  running: boolean;
  stopped: boolean;
}

export function openJobView(
  j: OpenJob | null, now = Date.now(),
): { goal: string; did: string; done: boolean } | null {
  if (!j || j.stopped || now - j.lastAt > OPEN_JOB_IDLE_MS) return null;
  return { goal: j.goal, did: j.did.slice(-4).join("；"), done: !j.running };
}

export function followUpOnOpenJob(userText: string, j: OpenJob | null, now = Date.now()): string | null {
  if (!j || !openJobView(j, now)) return null;
  if (!j.did.length) return null;
  const t = String(userText || "").replace(/\s/g, "");
  if (!t || t.length > 30) return null;
  if (/(算了|不用了|别弄了|先别|不管了)/.test(t)) return null;
  if (!RESULT_COMPLAINT.test(t)) return null;
  return `${j.goal}——但主人说「${userText.trim().slice(0, 60)}」。先查清楚是怎么回事，再把它修好。`;
}

const RESULT_COMPLAINT =
  /(乱码|不对|有问题|出问题|报错|出错|错了|失败|没成功|没生效|不生效|生效不了|打不开|开不了|运行不了|跑不起来|没反应|是空的|空的啊|没内容|少了|漏了|不管用|没用啊|不行啊|怎么是|为什么是|检查一下|查一下是什么|修一下|改一下|重写|重新写)/;

const FOCUS_JOB_STOP = new Set([
  "一下", "帮忙", "帮我", "帮用", "用户", "主人", "可以", "继续", "现在", "里面", "这个", "那个", "一个", "然后", "已经", "还是", "或者", "没有", "不要", "知道",
]);
const EPHEMERAL_JOB_FOCUS_RE =
  /^(?:帮(?:用户|主人)|替(?:用户|主人)|(?:继续|重新)(?:做|完成|处理|跑|执行|检查|修|改)|在\s*(?:playwright|浏览器|桌面|电脑)[^，。]{0,16}(?:查看|完成|执行|操作|处理|提交))/i;

function contentBigrams(s: string): Set<string> {
  const clean = String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const out = new Set<string>();
  for (let i = 0; i + 1 < clean.length; i++) {
    const g = clean.slice(i, i + 2);
    if (!FOCUS_JOB_STOP.has(g)) out.add(g);
  }
  return out;
}

export function focusIsTheJob(focus: string, j: OpenJob | null, now = Date.now()): boolean {
  const f = String(focus || "").trim();
  if (!f || !j || now - j.lastAt > OPEN_JOB_IDLE_MS) return false;
  const place = namedPlaceIn(f).toLowerCase();
  if (place && place === namedPlaceIn(j.goal).toLowerCase()) return true;
  if (sameInstallTarget(f, j.goal)) return true;
  const fg = contentBigrams(f);
  const jg = contentBigrams(`${j.goal} ${j.did.slice(-4).join(" ")}`);
  if (fg.size >= 2 && jg.size >= 2) {
    let hit = 0;
    for (const g of fg) if (jg.has(g)) hit++;
    const dice = (2 * hit) / (fg.size + jg.size);
    if (hit >= 3 || (hit >= 2 && dice >= 0.3)) return true;
  }
  if (EPHEMERAL_JOB_FOCUS_RE.test(f)) return true;
  return false;
}
