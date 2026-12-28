interface Turn { who: string; body: string; line: string }
const OWNER = "我（主人自己）";
const IMAGE = /发了(?:图片|视频|表情)|\[图片|图上的字[：:]|（画面[：:]/;
const CLOCK_NUM = "(?:[01]?\\d|2[0-3]|[零〇一二两三四五六七八九十]{1,3})";
const CLOCK_MIN = "(?:半|一刻|三刻|[0-5]?\\d分?|[零〇一二三四五六七八九十]{1,3}分?)";
const CLOCK = new RegExp(`^(最晚|最迟|大概|差不多|预计)?((?:早上|上午|中午|下午|傍晚|晚上|今晚)?${CLOCK_NUM}(?:[:：][0-5]\\d|点(?:${CLOCK_MIN})?))(?:左右|前后|整)?(?:是吧|对吧|吧|吗|嘛|哈|啊|呀|哦|呢|见|开|开始|走|来|准时)?[。！!？?~～]*$`);
const ASK = /^(?:那|大概|最晚|你们?|今晚|今天|咱们|我们)*(?:几点|啥时候|什么时候|多久后)(?:开始|走|开|上|去|打|钟|呢|啊|呀|来|集合|见|到)*[?？。]*$/;
const TERSE_SCHEDULE_CUE = /(?:几点|啥时候|什么时候|今天下午|明天下午|今天上午|明天上午|今天晚上|今晚|准点下班|按时下班|先来一把|下一把|来一把|打一把|开黑|五排|双排|三排|上线|上号|走起|我也可以|我都行|都行|算我一个|带我一个|在哪集合|集合|先去吧|排练|合唱|今晚.{0,6}(?:打|玩|吃|去|开|约)|晚上.{0,6}(?:打|玩|吃|去|开|约|猛攻)|^(?:ok|可以|行|走|来|都行|45|30|00)$)/i;
const PLAN_ANCHOR_RE = /(?:晚上|今晚|下午|明晚|待会|等会).{0,10}(?:打|玩|吃|去|开|聚|看|约|猛攻|开黑|五排|双排|三排|联机|上线|上号|排练|合唱|集合)|(?:发来文件|排练|合唱|练一下|ktv|瓦|无畏契约|开黑|五排|双排|三排|联机|猛攻|打一把|来一把|先来一把|下一把|准点下班|按时下班|加不加班|我也可以|我都行|都行|算我一个|带我一个|咱俩|一起去|约饭|聚餐|看电影|打球|开会|在哪集合|今天下午吗|周[一二三四五六日天1-7]下午|几点|啥时候|什么时候)/i;
const compact = (s: string) => s.replace(/\s/g, "").replace(/：/g, ":");
function turn(line: string): Turn | undefined {
  if (IMAGE.test(line)) return;
  const m = /^([^：:\n]{1,32})[：:]\s*(.+)$/u.exec(line.trim());
  if (m && !/^\d+$/.test(m[1])) return { who: m[1].trim(), body: m[2].trim(), line };
}

function activity(body: string): string | undefined {
  const s = body.replace(/\s/g, "").replace(/[?？!！。]+$/, "");
  if (s.length > 20 || /不去|不打|别|取消|改成|还是|[，,、：:（）]|几[点时]|什么时候|谁|怎么|转发|回复|引用|明天|后天|下周/.test(s)) return;
  const name = s.replace(/^(?:今晚|今天|晚上|一起|要不要|来不来|要不|咱们|我们)+/, "").replace(/(?:吗|嘛|吧|不|么|啊|呀|走起)$/, "");
  if (/^(?:打|来|来打)?(?:瓦|瓦罗兰特|无畏契约|valorant)$/i.test(name)) return "打无畏契约";
  if (/^(?:(?:打|吃|玩|踢|看|去|跑|骑|游|练|参加).{1,13}|排练|开会|上课|自习|聚餐|聚会|爬山|散步|联机|组队|开黑)$/.test(name)) return name;
  if (/一起|要不要|来不来/.test(s) && /^[\p{L}0-9]{2,14}$/u.test(name)) return "「" + name + "」";
}

export interface ThreadMatch { title: string; lines: string[]; detail: string }

export function clockAnswer(quote: string): boolean {
  return CLOCK.test(compact(turn(quote)?.body ?? quote));
}

export function needsExtendedThreadContext(points: readonly string[]): boolean {
  for (const p of points) {
    if (clockAnswer(p)) return true;
    const t = turn(p);
    if (!t) continue;
    const body = compact(t.body);
    if (body.length <= 28 && (TERSE_SCHEDULE_CUE.test(body) || ASK.test(body))) return true;
  }
  return false;
}

export function isSchedulingAnchor(line: string): boolean {
  if (/发来文件[：:]/.test(line) && /(?:排练|合唱|分工|日程|课表|安排|会议|活动|方案|名单|表)/.test(line)) {
    return line.length <= 600;
  }
  const t = turn(line);
  if (!t) return false;
  if (t.body.length > 90) return false;
  if (clockAnswer(line) || ASK.test(compact(t.body))) return true;
  if (activity(t.body)) return true;
  if (PLAN_ANCHOR_RE.test(t.body)) return true;
  return /^(?:[1-5]?\d|ok|可以|行|都行)$/i.test(compact(t.body));
}

export function timeThread(lines: readonly string[], quote: string): ThreadMatch | undefined {
  if (!clockAnswer(quote)) return;
  const turns = lines.map(turn).filter((x): x is Turn => !!x);
  const q = turn(quote);
  const hits = turns.flatMap((t, i) => (!q || q.who === t.who) && compact(t.body) === compact(q?.body ?? quote) ? [i] : []);
  if (hits.length !== 1) return;
  const at = hits[0], answer = turns[at];
  if (answer.who === OWNER) return;
  const prior = turns.slice(0, at);
  const askAt = prior.map(t => t.who === OWNER && ASK.test(compact(t.body))).lastIndexOf(true);
  if (askAt < 1) return;
  const invite = prior[askAt - 1];
  if (invite.who !== answer.who) return;
  const what = activity(invite.body);
  if (!what) return;
  if (prior.slice(askAt + 1).some(t => !ASK.test(compact(t.body)) &&
    (t.who === OWNER || t.who === answer.who || activity(t.body) || clockAnswer(t.line)))) return;
  const next = turns[at + 1];
  const suffix = next?.who === answer.who && /^(?:最晚|最迟|左右|大概)$/.test(next.body) ? next : undefined;
  const clock = compact(answer.body).replace(/[。！!]$/, "");
  const time = suffix && !clock.includes(suffix.body) ? suffix.body === "左右" ? clock + suffix.body : suffix.body + clock : clock;
  const evidence = [invite, prior[askAt], answer, ...(suffix ? [suffix] : [])];
  return { title: "和" + answer.who + "约" + what + "（" + time + "）", lines: evidence.map(t => t.line),
    detail: answer.who + "说「" + invite.body + "」，你问「" + prior[askAt].body + "」，对方回复「" + time + "」" };
}

function selectThreadBeforeIndices(rows: readonly string[], points: readonly string[]): number[] {
  const all = [...rows, ...points];
  const focused = new Set(points.flatMap(p => timeThread(all, p)?.lines ?? []));
  const speakers = new Set(points.map(p => turn(p)?.who).filter(Boolean));
  const selected = new Set<number>();
  let left = 1800;
  function take(i: number) {
    const n = Math.min(240, rows[i].length);
    if (n > left || selected.has(i) || selected.size >= 18) return;
    selected.add(i);
    left -= n;
  }
  for (let i = rows.length - 1; i >= 0; i--) if (focused.has(rows[i])) take(i);
  if (!focused.size || points.some(p => !focused.has(p))) {
    let anchorCount = 0;
    if (!focused.size && needsExtendedThreadContext(points)) {
      for (let i = rows.length - 1; i >= 0 && selected.size < 12; i--) {
        if (isSchedulingAnchor(rows[i])) {
          const prevSize = selected.size;
          take(i);
          if (selected.size > prevSize) anchorCount++;
        }
      }
      const hasOwnerAnchor = [...selected].some((i) => turn(rows[i])?.who === OWNER);
      if (anchorCount >= 1 && !hasOwnerAnchor) {
        for (let i = rows.length - 1; i >= 0; i--) {
          const t = turn(rows[i]);
          if (t?.who === OWNER && t.body.length <= 120) {
            take(i);
            break;
          }
        }
      }
    }
    if (anchorCount < 2) {
      for (let i = rows.length - 1; i >= 0 && selected.size < 14; i--) {
        const t = turn(rows[i]);
        if (t && (speakers.has(t.who) || t.who === OWNER)) take(i);
      }
      for (let i = rows.length - 1; i >= 0; i--) take(i);
    }
  }
  return rows.flatMap((_, i) => selected.has(i) ? [i] : []);
}

export function threadBefore(history: readonly string[], points: readonly string[]): string[] {
  return selectThreadBeforeIndices(history, points).map((i) => history[i].slice(0, 240));
}

export function threadBeforeWithTimes(
  history: readonly { text: string; atMs: number }[],
  points: readonly string[],
): { lines: string[]; times: number[] } {
  const texts = history.map((h) => h.text);
  const idxs = selectThreadBeforeIndices(texts, points);
  return {
    lines: idxs.map((i) => history[i].text.slice(0, 240)),
    times: idxs.map((i) => history[i].atMs),
  };
}
