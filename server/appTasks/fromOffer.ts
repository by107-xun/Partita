import fs from "node:fs";
import path from "node:path";
import { isExecutable, outputDir } from "../filePolicy";
import { type EventCard, cardForAsk, markCardTask, matterOf, refreshCardFiles } from "../observed/eventCards";
import { deliverAgentId } from "../observed/eventTodos";
import { buildCards } from "../observed/materialsRun";
import { listSegments } from "../observed/segments";
import { type EventOffer, deliverSearchTopic } from "../goals/eventOffers";
import { readDecisions } from "../ownerDecisions";
import { type ReadyFile, dirTail, findReadyFiles, looksDone, rankReady, readyBrief } from "../readyFiles";
import { deliverLoreNotes } from "../lore";
import { ticketTodoIds } from "../tickets/stage";
import { openTodos } from "../todos";
import type { ChatFileRef, DashboardClient } from "../wechat/files";
import { type TaskAgent } from "./agents";
import { appendLog } from "./asks";
import { formatCooldownUntil, resolveDeliverAgent } from "./fallback";
import { SOURCES_DIR_NAME, SOURCES_INDEX_NAME, agentInstruction, createTaskFolder, safeFileName } from "./folder";
import { markTodoTask, todoTaskOf } from "./todoTasks";
import { getAppTimeZone } from "../timezone";
import { parseChatSource } from "../channels/protocol";
import { buildKnowledgeBriefLines, collectWorkKnowledge, stageWorkKnowledgeIntoFolder } from "../workKnowledge";

const FILES_SINCE_MS = 3 * 86400_000;

export function chatIdOfOffer(id: string): string {
  return id.startsWith("event:wx:") ? id.slice("event:wx:".length).split(":")[0] ?? "" : "";
}

export function askSecOfOffer(o: Pick<EventOffer, "id" | "at">): number {
  const tail = Number(o.id.startsWith("event:wx:") ? o.id.split(":").pop() : NaN);
  const at = Math.floor(o.at / 1000);
  return Number.isFinite(tail) && tail > 0 ? Math.min(tail, at) : at;
}

export function ownFilesSince(files: readonly ChatFileRef[], sinceSec: number): ChatFileRef[] {
  return files.filter((f) => f.self && f.createTime >= sinceSec);
}

export function readyForOffer(o: EventOffer, now = Date.now()): { files: ReadyFile[]; done: boolean } | null {
  if (!o.deliver) return null;
  const askAt = askSecOfOffer(o) * 1000;
  const fresh = findReadyFiles(deliverSearchTopic(o.deliver.todo, o.from, o.material), askAt, now, 5, { probeFresh: true });
  const seen = new Set<string>();
  const files = [...(o.ready?.files ?? []), ...fresh].filter((f) => !seen.has(f.path) && !!seen.add(f.path));
  if (!files.length) return null;
  const done = !!o.ready?.done || fresh.some((f) => looksDone(f, askAt, o.deliver!.todo));
  return { files: rankReady(files, askAt, o.deliver.todo).slice(0, 5), done };
}

export const READY_STAGE_DIR = "电脑里找到的";
const READY_STAGE_MAX_FILES = 3;
const READY_STAGE_MAX_BYTES = 20 * 1024 * 1024;

export function stageReadyFiles(files: readonly ReadyFile[] | undefined, folder: string): { name: string; relPath: string; sourcePath: string }[] {
  if (!files?.length) return [];
  const dstDir = path.join(folder, SOURCES_DIR_NAME, READY_STAGE_DIR);
  const staged: { name: string; relPath: string; sourcePath: string }[] = [];
  const usedNames = new Set<string>();
  for (const f of files.slice(0, READY_STAGE_MAX_FILES)) {
    if (!f.path || isExecutable(f.path)) continue;
    let stat: fs.Stats;
    try { stat = fs.statSync(f.path); } catch { continue; }
    if (!stat.isFile() || stat.size > READY_STAGE_MAX_BYTES) continue;
    try {
      fs.mkdirSync(dstDir, { recursive: true });
      const base = safeFileName(f.name || path.basename(f.path));
      let name = base;
      let idx = 2;
      while (usedNames.has(name.toLowerCase()) || fs.existsSync(path.join(dstDir, name))) {
        const ext = path.extname(base);
        const stem = ext ? base.slice(0, -ext.length) : base;
        name = `${stem}_${idx++}${ext}`;
      }
      usedNames.add(name.toLowerCase());
      fs.copyFileSync(f.path, path.join(dstDir, name));
      staged.push({ name, relPath: `${READY_STAGE_DIR}/${name}`, sourcePath: f.path });
    } catch {  }
  }
  if (staged.length) {
    addToIndex(
      folder,
      staged.map((s) => `- ${s.relPath} —— 原文件在「${s.sourcePath}」—— 桌宠从文件索引找到的电脑已有文件（原文件未动；核对对得上可直接复制到 产出/ 应用）`),
    );
  }
  return staged;
}

export async function offerSentFiles(o: EventOffer, client?: DashboardClient): Promise<ChatFileRef[]> {
  const chatId = chatIdOfOffer(o.id);
  if (!chatId || !o.deliver) return [];
  try {
    let c = client;
    if (!c) {
      const { wechatConfig, wechatOn } = await import("../wechat/source");
      if (!wechatOn()) return [];
      const { httpDashboard } = await import("../wechat/files");
      const cfg = wechatConfig();
      c = httpDashboard(cfg.dashboardUrl, cfg.token, 8_000);
    }
    return ownFilesSince(await c.fileMessages(chatId), askSecOfOffer(o));
  } catch (e) {
    console.warn("[提议] 没查成他发没发过文件（照常办）：", e instanceof Error ? e.message : e);
    return [];
  }
}

export async function cardForOffer(o: EventOffer, waitMs = 90_000): Promise<EventCard | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), waitMs); });
  try { return await Promise.race([cardForAsk({ ask: o.ask, from: o.from, at: o.at, quote: o.why }), late]); }
  catch (e) { console.warn("[任务文件夹] 这件事的卡没备好（照旧）：", e instanceof Error ? e.message : e); return null; }
  finally { clearTimeout(timer); }
}

export async function stageCardMaterials(c: EventCard, folder: string): Promise<{ files: string[]; raw: { name: string; text: string; note: string } | null }> {
  const direct = c.direct ?? [];
  if (!direct.length) return { files: [], raw: null };
  const from = Math.min(...direct.map((d) => d.atMs)) - 1, to = Math.max(...direct.map((d) => d.atMs)) + 1;
  const ids = new Set(direct.map((d) => d.segId));
  const segs = listSegments(from, to).filter((s) => ids.has(s.id));
  const texts = new Map(buildCards(segs, []).map((x) => [x.segId, x.text]));
  const raw = { name: "找到的材料原文.txt", note: "桌宠从别的聊天和截图里找到的原文（对话和转写，可能有错字）—— 弄清这件事", text: segs.map((s) => `${new Date(s.at).toLocaleString("zh-CN", { timeZone: getAppTimeZone(), hour12: false })} ${s.label}\n${texts.get(s.id) ?? s.gist}`).join("\n\n") };
  const files: string[] = [];
  try {
    const { wechatConfig, wechatOn } = await import("../wechat/source");
    if (wechatOn()) {
      const { httpDashboard, stageMatchingChatFiles } = await import("../wechat/files");
      const cfg = wechatConfig();
      const client = httpDashboard(cfg.dashboardUrl, cfg.token);
      for (const s of segs.filter((x) => x.ref.startsWith("wx:"))) {
        const text = texts.get(s.id) ?? "";
        const got = await stageMatchingChatFiles(client, s.ref.split(":")[1] ?? "", path.join(folder, SOURCES_DIR_NAME), (n) => text.includes(n) || text.includes(n.replace(/\(\d+\)(?=\.)/, "")));
        for (const g of got) if (!files.includes(g.name)) files.push(g.name);
      }
    }
  } catch (e) { console.warn("[任务文件夹] 别的聊天里的文件没取成（不影响）：", e instanceof Error ? e.message : e); }
  return { files, raw };
}

export function addToIndex(folder: string, lines: readonly string[]): void {
  if (!lines.length) return;
  const idx = path.join(folder, SOURCES_DIR_NAME, SOURCES_INDEX_NAME);
  try {
    const md = fs.readFileSync(idx, "utf8").replace("（还没有）\n", "").replace("## 文件\n\n", `## 文件\n\n${lines.join("\n")}\n`);
    fs.writeFileSync(idx, md, "utf8");
  } catch {  }
}

const handedOf = (c: EventCard): string[] => [...(c.direct ?? []).map((d) => d.segId), ...c.sources.map((s) => s.key)];
const LATER_FILE = "开工后新来的.txt";

export async function syncCardFolder(c: EventCard, now = Date.now()): Promise<number> {
  const t = c.task;
  if (!t || !fs.existsSync(t.folder)) return 0;
  const handed = new Set(t.handed ?? []);
  const mats = (c.direct ?? []).filter((d) => !handed.has(d.segId));
  const says = c.sources.filter((s) => !handed.has(s.key));
  if (!mats.length && !says.length) return 0;
  const got = await stageCardMaterials({ ...c, direct: mats }, t.folder);
  const when = new Date(now).toLocaleString("zh-CN", { timeZone: getAppTimeZone(), hour12: false });
  const parts = [`—— ${when} 新来的 ——`, ...says.map((s) => `又说起：${s.where}：${s.title}${s.quote ? `（原话：${s.quote}）` : ""}`), ...mats.map((d) => `${d.where}：${d.use}（「${d.quote}」）`), ...(got.raw ? [got.raw.text] : [])];
  fs.appendFileSync(path.join(t.folder, SOURCES_DIR_NAME, LATER_FILE), `${parts.join("\n")}\n\n`, "utf8");
  addToIndex(t.folder, [...(handed.size && fs.existsSync(path.join(t.folder, SOURCES_DIR_NAME, LATER_FILE)) ? [`- ${LATER_FILE} —— 开工以后才来的材料和说法（${when} 更新）—— 跟前面对不上的以新的为准`] : []), ...got.files.map((n) => `- ${n} —— 开工以后才来的原件`)]);
  const n = mats.length + says.length;
  appendLog(t.folder, `又来了 ${n} 样新东西，放在 素材/${LATER_FILE}${got.files.length ? `，还有文件：${got.files.join("、")}` : ""}`, now);
  t.handed = [...handed, ...mats.map((d) => d.segId), ...says.map((s) => s.key)];
  t.newCount = (t.newCount ?? 0) + n;
  return n;
}

export async function folderForCard(c: EventCard, now = Date.now(), root = outputDir(), guide = ""): Promise<{ folder: string; agent: TaskAgent; instruction: string; files: string[] }> {
  const picked = resolveDeliverAgent(deliverAgentId() || undefined, undefined, now);
  const agent = picked.agent;
  if (picked.skipped.length) console.log(`[路由兜底] ${picked.skipped.map((s) => `「${s.cooldown.agentName}」冷却中（${s.cooldown.reason}，至 ${formatCooldownUntil(s.cooldown.until, now)}）`).join("、")} → 改交 ${agent.name}`);
  const where = [...new Set(c.sources.map((s) => s.where).filter(Boolean))].join(" / ");
  refreshCardFiles(c, now, undefined, { probeFresh: true });
  const top = c.files?.[0];
  const appTask = c.filesDone && top
    ? `核对「${c.title}」：电脑里「${dirTail(top.dir)}」的「${top.name}」像是已经做好了，先核对是不是就是要交的，对得上就不重做`
    : `把「${c.title}」这件事先做出来`;
  const lore = deliverLoreNotes(`${c.title} ${appTask}`);
  const workKb = collectWorkKnowledge(`${c.title} ${appTask}`, {
    excludePaths: (c.files ?? []).map((f) => f.path),
  });
  const knowledgeLines = buildKnowledgeBriefLines(workKb);
  const folder = createTaskFolder(root, {
    ...(c.files?.length ? { ready: { lines: readyBrief(c.files, now), done: !!c.filesDone } } : {}),
    userTodo: c.title, appTask, where, fromMs: c.at, toMs: c.endAt, matter: matterOf(c), guide,
    sources: c.sources.map((s) => ({ at: s.atMs, where: s.where, text: s.quote ? `${s.title}（原话：${s.quote}）` : s.title })),
    files: null, quote: null, agentName: agent.name, approvedAt: now,
    ...(lore.length ? { lore } : {}),
    ...(knowledgeLines.length ? { knowledgeLines } : {}),
  });
  const got = await stageCardMaterials(c, folder);
  if (got.raw) fs.writeFileSync(path.join(folder, SOURCES_DIR_NAME, got.raw.name), got.raw.text, "utf8");
  addToIndex(folder, [...(got.raw ? [`- ${got.raw.name} —— ${got.raw.note}`] : []), ...got.files.map((n) => `- ${n} —— 从微信取下来的原件 —— 这件事的材料（先读）`)]);
  stageReadyFiles(c.files, folder);
  stageWorkKnowledgeIntoFolder(folder, `${c.title} ${appTask}`, workKb);
  markCardTask(c.id, { folder, agent: agent.name, agentId: agent.id, at: now, handed: handedOf(c) });
  try {
    const open = new Set(openTodos(200).map((x) => x.id));
    for (const tid of ticketTodoIds(c.sources, readDecisions())) {
      if (open.has(tid) && !todoTaskOf(tid)) markTodoTask(tid, { folder, agent: agent.name, at: now });
    }
  } catch {  }
  return { folder, agent, instruction: agentInstruction(appTask, folder), files: got.files };
}

export async function folderForDeliverOffer(o: EventOffer, said: string, now = Date.now(), root = outputDir(), card: EventCard | null = null, guide = ""): Promise<{ folder: string; agent: TaskAgent; instruction: string; files: string[]; ready: { files: ReadyFile[]; done: boolean } | null }> {
  const picked = resolveDeliverAgent(deliverAgentId() || undefined, undefined, now);
  const agent = picked.agent;
  if (picked.skipped.length) console.log(`[路由兜底] ${picked.skipped.map((s) => `「${s.cooldown.agentName}」冷却中（${s.cooldown.reason}，至 ${formatCooldownUntil(s.cooldown.until, now)}）`).join("、")} → 改交 ${agent.name}`);
  const todo = o.deliver?.todo ?? o.task;
  const ready = readyForOffer(o, now);
  if (ready) console.log(`[任务文件夹] 电脑里对得上的 ${ready.files.length} 份${ready.done ? "（像是已经做好了，让手先核对）" : ""}：${ready.files.map((f) => f.name).join("、")}`);
  const lore = deliverLoreNotes(`${o.deliver?.files ?? ""} ${o.task} ${todo}`);
  const workKb = collectWorkKnowledge(`${todo} ${o.task}`, {
    excludePaths: (ready?.files ?? []).map((f) => f.path),
  });
  const knowledgeLines = buildKnowledgeBriefLines(workKb);
  const parsedFrom = parseChatSource(o.from);
  const cleanFromName = parsedFrom ? parsedFrom.label : o.from.replace(/^微信·?/, "");
  const fromPlatform = parsedFrom ? parsedFrom.platformLabel : "聊天";
  const folder = createTaskFolder(root, {
    ...(ready ? { ready: { lines: readyBrief(ready.files, now), done: ready.done } } : {}),
    userTodo: todo, appTask: o.task, where: o.from, fromMs: o.at, toMs: o.at,
    sources: [{ at: o.at, where: o.from, text: o.why }],
    raws: o.material?.length ? [{ name: `聊天原文_${cleanFromName}.txt`, text: o.material.join("\n") }] : [],
    files: o.deliver?.files ?? null,
    quote: null, agentName: agent.name, approvedAt: now, guide,
    ...(card ? { matter: matterOf(card) } : {}),
    ...(lore.length ? { lore } : {}),
    ...(knowledgeLines.length ? { knowledgeLines } : {}),
  });
  const fromCard = card ? await stageCardMaterials(card, folder) : { files: [], raw: null };
  if (fromCard.raw) fs.writeFileSync(path.join(folder, SOURCES_DIR_NAME, fromCard.raw.name), fromCard.raw.text, "utf8");
  addToIndex(folder, [...(fromCard.raw ? [`- ${fromCard.raw.name} —— ${fromCard.raw.note}`] : []), ...fromCard.files.map((n) => `- ${n} —— 从微信取下来的原件 —— 这件事的材料（先读）`)]);
  stageReadyFiles(ready?.files, folder);
  stageWorkKnowledgeIntoFolder(folder, `${todo} ${o.task}`, workKb);
  if (card) markCardTask(card.id, { folder, agent: agent.name, agentId: agent.id, at: now, handed: handedOf(card) });
  const files: string[] = [...fromCard.files];
  const chatId = chatIdOfOffer(o.id);
  if (chatId) {
    try {
      const { wechatConfig, wechatOn } = await import("../wechat/source");
      if (wechatOn()) {
        const { httpDashboard, stageRecentChatFiles } = await import("../wechat/files");
        const cfg = wechatConfig();
        const got = await stageRecentChatFiles(httpDashboard(cfg.dashboardUrl, cfg.token), chatId, path.join(folder, SOURCES_DIR_NAME), Math.floor((now - FILES_SINCE_MS) / 1000));
        for (const g of got) if (!files.includes(g.name)) files.push(g.name);
      }
    } catch (e) { console.warn("[任务文件夹] 聊天文件没取成（不影响）：", e instanceof Error ? e.message : e); }
  }
  if (files.length || said.trim()) {
    const idx = path.join(folder, SOURCES_DIR_NAME, SOURCES_INDEX_NAME);
    const add = [
      ...files.map((n) => `- ${n} —— 从${fromPlatform}「${cleanFromName}」取下来的原件 —— 这件活的材料（大纲 / 模板 / 要求，先读）`),
      ...(said.trim() ? [`- 主人点头时说的：「${said.trim().slice(0, 100)}」`] : []),
    ];
    try {
      const md = fs.readFileSync(idx, "utf8").replace("（还没有）\n\n## 桌宠记下的要点", "## 桌宠记下的要点").replace("## 桌宠记下的要点", `${add.join("\n")}\n\n## 桌宠记下的要点`);
      fs.writeFileSync(idx, md, "utf8");
    } catch {  }
  }
  return { folder, agent, instruction: agentInstruction(o.task, folder), files, ready };
}
