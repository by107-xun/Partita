import fs from "node:fs";
import path from "node:path";
import { getAppTimeZone } from "../timezone";

export type ClockBasis =
  | "given"
  | "filename"
  | "mtime";

export interface RecordingClock {
  startedAt: number;
  basis: ClockBasis;
  note: string;
}

export function clockFromName(name: string): { at: number; how: string } | null {
  const cn = /(\d{4})年(\d{1,2})月(\d{1,2})日(?:(\d{1,2})时(\d{1,2})分(?:(\d{1,2})秒)?)?/.exec(name);
  if (cn) {
    return { at: mk(cn[1], cn[2], cn[3], cn[4], cn[5], cn[6]), how: "文件名里的中文日期" };
  }
  const dash = /(\d{4})[-_.](\d{1,2})[-_.](\d{1,2})(?:[ _T]+(\d{1,2})[-:.](\d{1,2})(?:[-:.](\d{1,2}))?)?/.exec(name);
  if (dash) {
    return { at: mk(dash[1], dash[2], dash[3], dash[4], dash[5], dash[6]), how: "文件名里的日期" };
  }
  const compact = /(?:^|\D)(\d{4})(\d{2})(\d{2})(?:[_-]?(\d{2})(\d{2})(\d{2})?)?(?:\D|$)/.exec(name);
  if (compact) {
    const y = Number(compact[1]);
    if (y >= 2000 && y <= 2100 && Number(compact[2]) <= 12 && Number(compact[3]) <= 31) {
      return { at: mk(compact[1], compact[2], compact[3], compact[4], compact[5], compact[6]), how: "文件名里的数字日期" };
    }
  }
  return null;
}

function mk(y: string, mo: string, d: string, h?: string, mi?: string, s?: string): number {
  return new Date(Number(y), Number(mo) - 1, Number(d), Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0)).getTime();
}

export function resolveRecordingClock(file: string, given?: string): RecordingClock {
  if (given) {
    const t = Date.parse(given.replace(/\//g, "-"));
    if (Number.isFinite(t)) return { startedAt: t, basis: "given", note: `主人指定：${given}` };
    throw new Error(`--at 这个时间读不懂：${given}（写成 "2026-09-18 11:18" 这样）`);
  }
  const byName = clockFromName(path.basename(file));
  if (byName) {
    return { startedAt: byName.at, basis: "filename", note: `${byName.how}：${fmt(byName.at)}` };
  }
  const st = fs.statSync(file);
  return {
    startedAt: st.mtimeMs,
    basis: "mtime",
    note: `⚠ 文件名里没有时间，只好用文件修改时间 ${fmt(st.mtimeMs)}`
      + "——拷贝/导出都会把它刷新，**别当成录音时刻**。要准的就加 --at",
  };
}

export const fmt = (ms: number): string =>
  new Date(ms).toLocaleString("zh-CN", { timeZone: getAppTimeZone(), hour12: false });

export const atOffset = (clock: RecordingClock, sec: number): number => clock.startedAt + sec * 1000;
