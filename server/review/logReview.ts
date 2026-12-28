export interface LogLine { day: string; time: string; text: string }

export function linesOf(content: string, day: string): LogLine[] {
  const out: LogLine[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const m = /^\[(\d{2}:\d{2}:\d{2})\] (.*)$/.exec(raw);
    if (m) out.push({ day, time: m[1], text: m[2] });
  }
  return out;
}

export interface Review {
  offers: {
    offered: string[];
    drafted: string[];
    dropped: string[];
    draftYes: string[];
  };
  search: { deepseek: number; bocha: number; old: number; fallback: number; empty: string[] };
  addressed: { yes: number; no: number; wait: number; mediaFlip: number; dropped: string[] };
  work: { started: number; done: number; notDone: string[] };
}

const at = (l: LogLine) => `${l.day.slice(5)} ${l.time.slice(0, 5)}`;

export function reviewLogs(lines: readonly LogLine[]): Review {
  const r: Review = {
    offers: { offered: [], drafted: [], dropped: [], draftYes: [] },
    search: { deepseek: 0, bocha: 0, old: 0, fallback: 0, empty: [] },
    addressed: { yes: 0, no: 0, wait: 0, mediaFlip: 0, dropped: [] },
    work: { started: 0, done: 0, notDone: [] },
  };
  for (const l of lines) {
    const t = l.text;
    let m: RegExpExecArray | null;
    if ((m = /^\[提议(?:·事情里来的)?\] (?:从「.+?」想到一件|为「.+?」提议)：(.+?)（点头后做/.exec(t))) r.offers.offered.push(`${at(l)} ${m[1]}`);
    else if ((m = /^\[提议(?:·事情里来的)?\] 「(.+?)」要的信息在别人手里（.*?）→ 改成提议：(.+)$/.exec(t))) r.offers.drafted.push(`${at(l)} ${m[1]} → ${m[2]}`);
    else if ((m = /^\[提议(?:·事情里来的)?\] 不提「(.+?)」：(.+)$/.exec(t))) r.offers.dropped.push(`${at(l)} ${m[1]}（${m[2]}）`);
    else if ((m = /^\[提议\] 主人点头了 → 拟一句问「(.+?)」的话/.exec(t))) r.offers.draftYes.push(`${at(l)} ${m[1]}`);
    else if ((m = /^\[搜索\] "(.+)" → (\d+) 条(?:（(DeepSeek|博查)）)?$/.exec(t))) {
      if (m[3] === "DeepSeek") r.search.deepseek++; else if (m[3] === "博查") r.search.bocha++; else r.search.old++;
      if (m[2] === "0") r.search.empty.push(`${at(l)} ${m[1]}`);
    } else if (/^\[搜索\] ".+" DeepSeek 没结果 → 问博查$/.test(t)) r.search.fallback++;
    else if ((m = /^\[对象闸\] 判 (YES|NO|WAIT)「/.exec(t))) { if (m[1] === "YES") r.addressed.yes++; else if (m[1] === "NO") r.addressed.no++; else r.addressed.wait++; }
    else if (/^\[对象闸·媒体\] 判断器说在跟它说，但.+→ 改成不接$/.test(t)) r.addressed.mediaFlip++;
    else if ((m = /^\[对象闸\] (.+?) → 不接话： ?(.+)$/.exec(t))) r.addressed.dropped.push(`${at(l)} ${m[2]}（${m[1]}）`);
    else if (/^\[干活\] 开始任务「/.test(t)) r.work.started++;
    else if ((m = /^\[干活\] 结果判定：「(.+?)」→ (办成了|没办成（.+?）)/.exec(t))) {
      if (m[2] === "办成了") r.work.done++; else r.work.notDone.push(`${at(l)} ${m[1]} → ${m[2]}`);
    }
  }
  return r;
}

export function withinDays(day: string, today: string, n: number): boolean {
  const d = Date.parse(`${day}T00:00:00Z`), t = Date.parse(`${today}T00:00:00Z`);
  return Number.isFinite(d) && Number.isFinite(t) && t - d >= 0 && t - d < n * 86_400_000;
}
