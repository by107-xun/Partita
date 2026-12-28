import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PullClient, WxMessage, WxSession } from "./pullClient";
import { WX_TYPE } from "./pullClient";
import { appCompactDayKey, appDayKey, appHm, appStartOfDay } from "../timezone";

const EXPORT_VERB = /导出|导成|导一份|存成|存到|存下来|保存(到|成|下来)|备份(一下|下)?|另存|拷出来|整理成(文件|文档|txt|word)|放到.{0,16}(文件夹|目录|桌面)|弄到.{0,16}(文件夹|目录|桌面)/i;
const CHAT_NOUN = /聊天记录|聊天|消息|群|记录/;

const STRONG_EXPORT = /导出|导成|导一份|备份|另存|拷出来/;
const SEARCH_TASK = /找出|找找|找一下|翻出|翻一下|查一下|查找|搜|汇总|梳理|总结|相关的|有关的/;

export function isExportAsk(text: string): boolean {
  if (!EXPORT_VERB.test(text) || !CHAT_NOUN.test(text)) return false;
  return STRONG_EXPORT.test(text) || !SEARCH_TASK.test(text);
}

const FORBIDDEN = /^[a-z]:\\(windows|program files|program files \(x86\)|programdata)(\\|$)/i;

export function exportFolderOf(text: string, desktop: string, fallback = desktop): string {
  const abs = /([A-Za-z]:\\[^\s，,。；;「」"“”'、]*)/.exec(text);
  if (abs) return abs[1].replace(/[\\.]+$/, "") || abs[1];
  const named = /桌面(?:上)?(?:的)?\s*[「“"']([^」”"']{1,40})[」”"']/.exec(text)
    ?? /桌面(?:上)?的([^\s，,。的]{1,20}?)(?:文件夹|目录)/.exec(text);
  if (named) return path.join(desktop, named[1].trim());
  return /桌面/.test(text) ? desktop : fallback;
}

export function exportSinceSec(text: string, now: number): number {
  const nowSec = Math.floor(now / 1000);
  if (/所有|全部|全都|完整/.test(text)) return 0;
  const n = /最近\s*(\d{1,3}|[一二两三四五六七八九十])\s*天/.exec(text);
  if (n) {
    const cn: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    const d = /\d/.test(n[1]) ? Number(n[1]) : cn[n[1]];
    return nowSec - d * 86_400;
  }
  if (/今天/.test(text)) return Math.floor(appStartOfDay(now) / 1000);
  if (/这周|本周|这个星期/.test(text)) return nowSec - 7 * 86_400;
  return 0;
}

export function guessWho(text: string): string {
  const m = /(?:把|导出|导|存|备份)\s*(?:和|跟|与)?([^\s，,。；;「」]{2,16}?)(?:群)?(?:的)?(?:所有的?|全部的?)?(?:群)?(?:聊天记录|聊天|消息|记录)/.exec(text);
  return m ? m[1].replace(/(的|群)$/, "") : "";
}

export function resolveExportTarget(sessions: readonly WxSession[], text: string, who: string, preferIds: readonly string[] = []): { hit: WxSession | null; candidates: WxSession[] } {
  const full = sessions.filter((s) => s.name.trim().length >= 2 && text.includes(s.name.trim()))
    .sort((a, b) => b.name.length - a.name.length);
  if (full.length) return { hit: full[0], candidates: [] };
  const key = (who.trim() || guessWho(text)).replace(/^(和|跟|与)|(的)?(群|群聊|聊天记录|聊天)$/g, "").trim();
  if (key.length < 2) return { hit: null, candidates: [] };
  const fuzzy = sessions.filter((s) => s.name.includes(key));
  if (fuzzy.length === 1) return { hit: fuzzy[0], candidates: [] };
  const preferred = fuzzy.filter((s) => preferIds.includes(s.id));
  if (preferred.length === 1) return { hit: preferred[0], candidates: [] };
  return { hit: null, candidates: fuzzy.slice(0, 5) };
}

function fullStamp(tsSec: number): string {
  return `${appDayKey(tsSec * 1000)} ${appHm(tsSec * 1000)}`;
}

export function exportLine(m: WxMessage): string {
  const who = m.self ? "我" : (m.name || m.sender || "对方");
  let body = (m.content || "").replace(/\r?\n/g, " ").trim();
  if (m.type === WX_TYPE.FILE) body = body.replace(/^\[文件\]\s*/, "[文件] ");
  if (!body) body = "[非文字消息]";
  return `${fullStamp(m.ts)} ${who}：${body}`;
}

function safeName(s: string): string { return s.replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 60) || "聊天"; }

function freePath(dir: string, base: string, ext: string): string {
  let p = path.join(dir, `${base}${ext}`);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base}(${i})${ext}`);
  return p;
}

export const EXPORT_MAX = 2000;

export interface ExportResult { ok: boolean; file?: string; count?: number; fromTs?: number; toTs?: number; capped?: boolean; error?: string }

export async function exportChatToFile(client: PullClient, s: WxSession, folder: string, sinceSec: number, now = Date.now()): Promise<ExportResult> {
  const dir = path.resolve(folder);
  if (FORBIDDEN.test(dir)) return { ok: false, error: `「${dir}」是系统目录，不往那儿写` };
  let msgs: WxMessage[];
  try { msgs = (await client.messages(s.id, sinceSec, EXPORT_MAX)).messages; }
  catch (e) { return { ok: false, error: `取聊天记录失败：${e instanceof Error ? e.message : e}` }; }
  if (!msgs.length) return { ok: false, error: "这段时间里一条消息都没取到" };
  try { fs.mkdirSync(dir, { recursive: true }); }
  catch (e) { return { ok: false, error: `建不了文件夹「${dir}」：${e instanceof Error ? e.message : e}` }; }
  const file = freePath(dir, `${safeName(s.name)}_聊天记录_${appCompactDayKey(now)}`, ".txt");
  const capped = msgs.length >= EXPORT_MAX;
  const head = [
    `${s.isGroup ? "群聊" : "聊天"}：${s.name}`,
    `范围：${fullStamp(msgs[0].ts)} ～ ${fullStamp(msgs[msgs.length - 1].ts)}，共 ${msgs.length} 条${capped ? `（只取了最近 ${EXPORT_MAX} 条，更早的没导）` : ""}`,
    `导出时间：${fullStamp(Math.floor(now / 1000))}（数据截止到上次备份）`,
    "「我」= 自己发的",
    "",
  ];
  try { fs.writeFileSync(file, "﻿" + [...head, ...msgs.map(exportLine)].join(os.EOL) + os.EOL, "utf8"); }
  catch (e) { return { ok: false, error: `写文件失败：${e instanceof Error ? e.message : e}` }; }
  return { ok: true, file, count: msgs.length, fromTs: msgs[0].ts, toTs: msgs[msgs.length - 1].ts, capped };
}

export async function tryChatExport(text: string, who: string, now = Date.now()): Promise<string | null> {
  if (!isExportAsk(text)) return null;
  const { wechatConfig, wechatOn } = await import("./source");
  const { privacyOn } = await import("../privacy");
  const { httpDashClient } = await import("./dashClient");
  const { recordFact } = await import("../factLedger");
  if (privacyOn()) return "【导出聊天记录·没办】隐私模式开着，已暂停读取和导出微信记录。如实告诉他关掉隐私模式再导，别说已经导好了。";
  if (!wechatOn()) return "【导出聊天记录·没办】微信读取在控制台还没开，这件现在办不了。如实告诉他去控制台 💬微信 页打开，别说已经导好了、别说「这就去」。";
  const cfg = wechatConfig();
  const client = httpDashClient(cfg.dashboardUrl, cfg.token);
  let sessions: WxSession[];
  try { sessions = await client.sessions(); }
  catch { return "【导出聊天记录·没办】连不上微信工具（可能没开）。如实告诉他：微信工具没开着，开了再导；别说已经导好了、别说「这就去」。"; }
  const { hit, candidates } = resolveExportTarget(sessions, text, who, cfg.groups);
  if (!hit) {
    return candidates.length
      ? `【导出聊天记录·还没办】对得上的会话有好几个：${candidates.map((c) => `「${c.name}」`).join("、")}。只问他一句要导哪个，别自己挑、别说已经导了。`
      : `【导出聊天记录·还没办】没认出他要导哪个群 / 哪个人的${who ? `（他说的是「${who}」）` : ""}。只问他一句是哪个，别说已经导了。`;
  }
  const { outputDir } = await import("../filePolicy");
  const folder = exportFolderOf(text, path.join(os.homedir(), "Desktop"), outputDir());
  const r = await exportChatToFile(client, hit, folder, exportSinceSec(text, now), now);
  console.log(`[导出聊天记录] 「${hit.name}」→ ${r.ok ? `${r.file}（${r.count} 条）` : `没成：${r.error}`}`);
  if (!r.ok) {
    recordFact("work_failed", `导出「${hit.name}」的聊天记录：${r.error}`, false);
    return `【导出聊天记录·没办成】导出「${hit.name}」时出了问题：${r.error}。如实告诉他没成、为什么，别说已经导好了。`;
  }
  recordFact("file_write", `导出「${hit.name}」聊天记录 ${r.count} 条 → ${r.file}`, true);
  recordFact("work_done", `导出「${hit.name}」的聊天记录到 ${path.dirname(r.file!)}`, true);
  return `【导出聊天记录·已办好】这件你【刚刚真的办完了】：把${hit.isGroup ? "群" : "和"}「${hit.name}」的聊天记录 ${r.count} 条`
    + `（${fullStamp(r.fromTs!)} 到 ${fullStamp(r.toTs!)}）写进了新文件 ${r.file}${r.capped ? `；太多了只导了最近 ${EXPORT_MAX} 条，更早的没导，要告诉他` : ""}。`
    + "用一两句告诉他导好了、放在哪；数据截止到上次备份，最新几分钟的消息可能还没进来。";
}
