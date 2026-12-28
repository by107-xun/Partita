import type http from "node:http";
import { zipSync } from "fflate";
import { isLoopback } from "../access";
import { listEpisodes, listFacts, type Episode, type Fact } from "../memory";
import { privacyOn } from "../privacy";
import { listRanaKnowledge, type RanaKnowledgeRecord } from "../ranaKnowledge";
import { listPeriodicReports, type PeriodicReport } from "../reports/periodicReports";
import { filterSecrets } from "../secretFilter";
import { appDayKey, appIsoLocal } from "../timezone";
import { getCampaignDetail, listCampaigns, type CampaignDetail } from "../workspace/campaignView";
import { getMemoryControl } from "./memoryTransparency";

export interface SecondBrainExportResult {
  fileName: string;
  zipBuffer: Buffer;
  fileList: string[];
  stats: {
    facts: number;
    episodes: number;
    campaigns: number;
    reports: number;
    ranaItems: number;
  };
}

export interface SecondBrainExportDeps {
  privacy?: boolean;
  nowMs?: number;
  includeFaded?: boolean;
  facts?: readonly Fact[];
  episodes?: readonly Episode[];
  campaigns?: readonly CampaignDetail[];
  reports?: readonly PeriodicReport[];
  ranaItems?: readonly RanaKnowledgeRecord[];
}

function safeFileSlug(raw: string, fallback = "note"): string {
  const s = String(raw || "")
    .replace(/[\\/:*?"<>|#^\[\]]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return s || fallback;
}

const API_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g;

function cleanText(raw: string): string {
  return filterSecrets(String(raw || "")).replace(API_SECRET_TOKEN_RE, "【密钥已脱敏】");
}

function toBytes(md: string): Uint8Array {
  return new Uint8Array(Buffer.from(cleanText(md), "utf8"));
}

export function buildSecondBrainMarkdownZip(deps: SecondBrainExportDeps = {}): SecondBrainExportResult {
  if (deps.privacy ?? privacyOn()) {
    throw new Error("隐私模式已开启，已禁止导出第二大脑知识库");
  }
  const nowMs = deps.nowMs ?? Date.now();
  const day = appDayKey(nowMs);
  const iso = appIsoLocal(nowMs);
  const includeFaded = deps.includeFaded === true;

  const facts = (deps.facts ?? (() => { try { return listFacts(); } catch { return []; } })())
    .filter((f) => includeFaded || getMemoryControl("fact", f.id) !== "faded");

  const episodes = (deps.episodes ?? (() => { try { return listEpisodes(400); } catch { return []; } })())
    .filter((e) => includeFaded || getMemoryControl("episode", e.id) !== "faded");

  const campaigns: CampaignDetail[] = deps.campaigns
    ? [...deps.campaigns]
    : (() => {
        const list = listCampaigns({ privacy: false, nowMs }).campaigns;
        return list.map((c) => getCampaignDetail(c.id, { privacy: false, nowMs })).filter((x): x is CampaignDetail => x !== null);
      })();

  const reports = deps.reports ?? (() => { try { return listPeriodicReports(undefined, 60); } catch { return []; } })();
  const ranaItems = deps.ranaItems ?? (() => { try { return listRanaKnowledge(160); } catch { return []; } })();

  const files: Record<string, Uint8Array> = {};
  const addFile = (relPath: string, content: string) => {
    files[relPath] = toBytes(content);
  };

  const byCat = new Map<string, Fact[]>();
  for (const f of facts) {
    const cat = f.category || "其他";
    const arr = byCat.get(cat) ?? [];
    arr.push(f);
    byCat.set(cat, arr);
  }
  const profileLines = [
    "---",
    "title: 长期画像与核心记忆",
    `exported_at: "${iso}"`,
    "tags: [partita, profile, memory]",
    "---",
    "",
    "# 长期画像与核心记忆",
    "",
  ];
  for (const [cat, rows] of byCat.entries()) {
    profileLines.push(`## ${cat}`, "");
    for (const r of rows) {
      const ctrl = getMemoryControl("fact", r.id);
      const pinBadge = ctrl === "pinned" ? " 📌`锁死`" : ctrl === "faded" ? " `已淡化`" : "";
      profileLines.push(`- ${r.content}${pinBadge} *(记录于 ${String(r.created_at || "").slice(0, 10)})*`);
    }
    profileLines.push("");
  }
  addFile("01-Profile/长期画像与核心记忆.md", profileLines.join("\n"));

  const campaignLinks: string[] = [];
  for (const c of campaigns) {
    const slug = safeFileSlug(c.title, c.id);
    const rel = `02-Courses-Projects/${slug}.md`;
    campaignLinks.push(`- [[${slug}]]（${c.kind === "course" ? "课程" : "项目"} · 开放待办 ${c.openTodoCount}）`);
    const lines = [
      "---",
      `title: "${c.title.replace(/"/g, "'")}"`,
      `kind: ${c.kind}`,
      `exported_at: "${iso}"`,
      `tags: [partita, ${c.kind}]`,
      "---",
      "",
      `# ${c.title}`,
      "",
      ...(c.teachers.length ? [`- **任课/负责**：${c.teachers.join("、")}`] : []),
      ...(c.rooms.length ? [`- **教室/地点**：${c.rooms.join("、")}`] : []),
      ...(c.scheduleText ? [`- **时间安排**：${c.scheduleText}`] : []),
      ...(c.myDivisionLabel ? [`- **我的分工**：${c.myDivisionLabel}`] : []),
      ...(c.groupNames.length ? [`- **关联群聊**：${c.groupNames.join("、")}`] : []),
      ...(c.folderPaths.length ? [`- **本机资料目录**：${c.folderPaths.map((p) => `\`${p}\``).join("、")}`] : []),
      "",
      "## 当前待办与截止",
      "",
      ...(c.todos.length
        ? c.todos.map((t) => `- [ ] ${t.what}${t.dueLabel && t.dueLabel !== "无明确截止" ? ` （截止：${t.dueLabel}）` : ""}`)
        : ["- 暂无挂起待办"]),
      "",
      ...(c.recentChats.length
        ? ["## 近期群聊要点", "", ...c.recentChats.map((h) => `- **${h.atLabel} ${h.from}**：${h.text}`), ""]
        : []),
      ...(c.sessions.length
        ? ["## 课堂/会议纪要精华", "", ...c.sessions.flatMap((s) => [`### ${s.atLabel}（${s.kind}）`, ...s.points.map((p) => `- ${p}`), ""]), ""]
        : []),
      ...(c.ranaItems.length
        ? ["## 关联 Rana 知识", "", ...c.ranaItems.map((r) => `- [${r.title}](${r.url}) — ${r.summary}`), ""]
        : []),
    ];
    addFile(rel, lines.join("\n"));
  }

  const reportLinks: string[] = [];
  for (const rep of reports) {
    const slug = safeFileSlug(`${rep.granularity}-${rep.periodKey}`, "report");
    const rel = `03-Reports/${slug}.md`;
    reportLinks.push(`- [[${slug}]] — ${rep.title}（${rep.moodLabel}）`);
    const body = [
      "---",
      `title: "${String(rep.title || slug).replace(/"/g, "'")}"`,
      `granularity: ${rep.granularity}`,
      `period_key: "${rep.periodKey}"`,
      `mood: "${rep.moodLabel || ""}"`,
      `tags: [partita, report, ${rep.granularity}]`,
      "---",
      "",
      `# ${rep.title}`,
      "",
      rep.summaryText || "",
      "",
      ...(rep.personaNote ? [`> ${rep.personaNote}`, ""] : []),
      ...(rep.highlights?.length ? ["## 关键亮点", "", ...rep.highlights.map((h) => `- ${h.text}`), ""] : []),
    ];
    addFile(rel, body.join("\n"));
  }

  const ranaLines = [
    "---",
    "title: Rana 长期知识沉淀精选",
    `exported_at: "${iso}"`,
    "tags: [partita, rana, knowledge]",
    "---",
    "",
    "# Rana 长期知识沉淀精选",
    "",
  ];
  for (const r of ranaItems) {
    const tags = (r.topics ?? []).slice(0, 5).map((t) => `#${safeFileSlug(t, "topic")}`).join(" ");
    ranaLines.push(`## ${r.title}`);
    if (r.url) ranaLines.push(`- 来源：[${r.platform}](${r.url})${r.author ? ` · ${r.author}` : ""}`);
    if (tags) ranaLines.push(`- 主题：${tags}`);
    if (r.summary) ranaLines.push(`- 摘要：${r.summary}`);
    for (const tk of r.takeaways ?? []) ranaLines.push(`  - ${tk}`);
    ranaLines.push("");
  }
  addFile("04-Rana-Knowledge/Rana长期知识精选.md", ranaLines.join("\n"));

  const byMonth = new Map<string, Episode[]>();
  for (const e of episodes) {
    const mKey = String(e.happened_at || e.created_at || day).slice(0, 7) || day.slice(0, 7);
    const arr = byMonth.get(mKey) ?? [];
    arr.push(e);
    byMonth.set(mKey, arr);
  }
  const monthLinks: string[] = [];
  for (const [mKey, rows] of [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0]))) {
    const slug = `记忆时光轴-${mKey}`;
    monthLinks.push(`- [[${slug}]]（${rows.length} 条）`);
    const lines = [
      "---",
      `title: "${slug}"`,
      `month: "${mKey}"`,
      "tags: [partita, timeline, memory]",
      "---",
      "",
      `# ${slug}`,
      "",
      ...rows.map((e) => {
        const dt = String(e.happened_at || e.created_at || "").slice(0, 10);
        const pin = getMemoryControl("episode", e.id) === "pinned" ? " 📌" : "";
        return `- **${dt}** [${e.type || "经历"}] ${e.content}${pin}${e.self_gist ? ` *（桌宠记：${e.self_gist}）*` : ""}`;
      }),
      "",
    ];
    addFile(`05-Memory-Timeline/${slug}.md`, lines.join("\n"));
  }

  const indexMd = [
    "---",
    "title: Partita 第二大脑总览",
    `exported_at: "${iso}"`,
    "tags: [partita, index]",
    "---",
    "",
    "# Partita 第二大脑知识库",
    "",
    `> 导出时间：${iso} · 自动脱敏 · 兼容 Obsidian 双向链接与标签体系`,
    "",
    "## 核心入口",
    "",
    `- [[长期画像与核心记忆]]（${facts.length} 条）`,
    `- [[Rana长期知识精选]]（${ranaItems.length} 条）`,
    "",
    "## 课题与课程战役",
    "",
    ...(campaignLinks.length ? campaignLinks : ["- 暂无课题/课程记录"]),
    "",
    "## 周期复盘与报告",
    "",
    ...(reportLinks.length ? reportLinks : ["- 暂无周期报告"]),
    "",
    "## 情景记忆时光轴",
    "",
    ...(monthLinks.length ? monthLinks : ["- 暂无情景记忆"]),
    "",
  ].join("\n");
  addFile("00-Index.md", indexMd);

  const zipped = zipSync(files, { level: 6 });
  const zipBuffer = Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength);
  return {
    fileName: `partita-second-brain-${day}.zip`,
    zipBuffer,
    fileList: Object.keys(files).sort(),
    stats: {
      facts: facts.length,
      episodes: episodes.length,
      campaigns: campaigns.length,
      reports: reports.length,
      ranaItems: ranaItems.length,
    },
  };
}

export function handleSecondBrainExportHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (pathname !== "/api/export/second-brain.zip") return false;

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return true;
  }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环导出第二大脑知识库" }));
    return true;
  }
  if (req.method !== "GET") return false;

  try {
    const u = new URL(rawUrl, "http://127.0.0.1");
    const includeFaded = u.searchParams.get("includeFaded") === "1";
    const result = buildSecondBrainMarkdownZip({ includeFaded });
    res.writeHead(200, {
      ...cors,
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${result.fileName}"`,
      "X-Partita-File-Count": String(result.fileList.length),
    });
    res.end(result.zipBuffer);
  } catch (err) {
    res.writeHead(400, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  }
  return true;
}
