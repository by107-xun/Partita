import { dchat } from "../llm";
import { resolveSlotPlan } from "../modelRouter";
import { privacyOn } from "../privacy";
import { appDayKey } from "../timezone";
import {
  getPlatformAuthView,
  getPlatformCookieHeader,
  hasAnyLoggedInPlatform,
  updatePlatformVerification,
} from "./authStore";
import { extractDouyinFavoritesFromCdp, fetchBilibiliNavProfile } from "./loginFlow";
import {
  builtinRanaStats,
  listPendingNoteItems,
  listRecentBuiltinItems,
  pruneBuiltinRanaStore,
  setBuiltinRanaMeta,
  updateBuiltinRanaItemNote,
  upsertBuiltinRanaDigest,
  upsertBuiltinRanaItem,
  type BuiltinRanaStoredItem,
} from "./store";

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const BILI_FOLDERS_URL = "https://api.bilibili.com/x/v3/fav/folder/created/list-all";
const BILI_FOLDER_ITEMS_URL = "https://api.bilibili.com/x/v3/fav/resource/list";
const DOUYIN_COLLECTION_API = "https://www.douyin.com/aweme/v1/web/aweme/listcollection/?count=20&cursor=0";

export interface PlatformSyncResult {
  platform: "bilibili" | "douyin";
  attempted: boolean;
  ok: boolean;
  fetched: number;
  upserted: number;
  note: string;
}

export interface BuiltinRanaSyncResult {
  ok: boolean;
  bilibili: PlatformSyncResult;
  douyin: PlatformSyncResult;
  notesGenerated: number;
  digestGenerated: boolean;
  note: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function syncBilibiliFavorites(opts?: {
  maxFolders?: number;
  perFolderLimit?: number;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  delayMs?: number;
}): Promise<PlatformSyncResult> {
  const empty: PlatformSyncResult = { platform: "bilibili", attempted: false, ok: false, fetched: 0, upserted: 0, note: "" };
  if (privacyOn()) return { ...empty, note: "隐私模式开启中，已跳过 B站同步" };
  const cookieHeader = getPlatformCookieHeader("bilibili");
  if (!cookieHeader) return { ...empty, note: "B站尚未登录" };

  const fetchImpl = opts?.fetchImpl ?? fetch;
  const nowMs = opts?.nowMs ?? Date.now();
  const maxFolders = Math.max(1, Math.min(12, opts?.maxFolders ?? 8));
  const perFolder = Math.max(5, Math.min(20, opts?.perFolderLimit ?? 20));
  const delayMs = opts?.delayMs ?? 240;

  const nav = await fetchBilibiliNavProfile(cookieHeader, fetchImpl);
  if (!nav.ok) {
    return { ...empty, attempted: true, note: `B站网络请求失败：${nav.error || "无法连接"}` };
  }
  if (!nav.isLogin || !nav.mid) {
    updatePlatformVerification("bilibili", { valid: false, expiresHint: "登录态已过期，请重新扫码", now: nowMs });
    return { ...empty, attempted: true, note: "B站登录态已过期，请点击「扫码登录 B站」刷新" };
  }
  updatePlatformVerification("bilibili", {
    accountName: nav.uname || undefined,
    accountId: nav.mid,
    valid: true,
    expiresHint: "登录态有效（已在线核验）",
    now: nowMs,
  });

  const headers = {
    "User-Agent": DESKTOP_UA,
    Referer: "https://www.bilibili.com/",
    Cookie: cookieHeader,
  };

  let folders: Array<{ id: number; title: string; media_count: number }> = [];
  try {
    const fr = await fetchImpl(`${BILI_FOLDERS_URL}?up_mid=${encodeURIComponent(nav.mid)}`, {
      headers,
      signal: AbortSignal.timeout(12_000),
    });
    const fj = (await fr.json()) as {
      code?: number;
      data?: { list?: Array<{ id?: number; title?: string; media_count?: number }> };
      message?: string;
    };
    if (fj.code !== 0) {
      return { ...empty, attempted: true, note: `获取 B站收藏夹列表失败：${fj.message || `code=${fj.code}`}` };
    }
    folders = (fj.data?.list ?? [])
      .filter((f) => f && Number(f.id) > 0 && Number(f.media_count ?? 1) > 0)
      .slice(0, maxFolders)
      .map((f) => ({ id: Number(f.id), title: String(f.title || "默认收藏夹"), media_count: Number(f.media_count || 0) }));
  } catch (e) {
    return { ...empty, attempted: true, note: `读取 B站收藏夹异常：${e instanceof Error ? e.message : String(e)}` };
  }

  let fetched = 0;
  let upserted = 0;
  for (let i = 0; i < folders.length; i++) {
    const folder = folders[i];
    if (i > 0 && delayMs > 0) await sleep(delayMs);
    try {
      const url = `${BILI_FOLDER_ITEMS_URL}?media_id=${folder.id}&pn=1&ps=${perFolder}&platform=web`;
      const ir = await fetchImpl(url, { headers, signal: AbortSignal.timeout(12_000) });
      const ij = (await ir.json()) as {
        code?: number;
        data?: {
          medias?: Array<{
            id?: number;
            bvid?: string;
            title?: string;
            intro?: string;
            link?: string;
            fav_time?: number;
            ctime?: number;
            duration?: number;
            upper?: { name?: string };
            attr?: number;
          }>;
        };
      };
      if (ij.code !== 0) continue;
      const medias = ij.data?.medias ?? [];
      for (const m of medias) {
        if (!m || !m.title || m.title === "已失效视频") continue;
        const bvid = String(m.bvid || (m.id ? `av${m.id}` : "")).trim();
        if (!bvid) continue;
        fetched++;
        const videoUrl = m.bvid ? `https://www.bilibili.com/video/${m.bvid}` : (m.link || "");
        const durMin = m.duration ? `（时长约 ${Math.max(1, Math.round(m.duration / 60))} 分钟）` : "";
        const rawText = [
          `收藏夹：${folder.title}${durMin}`,
          m.upper?.name ? `UP主：${m.upper.name}` : "",
          m.intro ? `简介：${m.intro}` : "",
        ].filter(Boolean).join("\n");
        const st = upsertBuiltinRanaItem({
          id: `bili:${bvid}`,
          platform: "bilibili",
          kind: "video",
          externalId: bvid,
          url: videoUrl,
          title: m.title,
          author: m.upper?.name || "",
          folderName: folder.title,
          tags: [folder.title, "B站收藏"].filter(Boolean),
          rawText,
          favTimeSec: Number(m.fav_time) || Number(m.ctime) || Math.floor(nowMs / 1000),
          firstSeenSec: Math.floor(nowMs / 1000),
        }, nowMs);
        if (st !== "unchanged") upserted++;
      }
    } catch {  }
  }

  return {
    platform: "bilibili",
    attempted: true,
    ok: true,
    fetched,
    upserted,
    note: `B站同步 ${folders.length} 个收藏夹，拉取 ${fetched} 条（新增/更新 ${upserted} 条）`,
  };
}

export async function syncDouyinFavorites(opts?: {
  fetchImpl?: typeof fetch;
  nowMs?: number;
  extractFromCdp?: typeof extractDouyinFavoritesFromCdp;
}): Promise<PlatformSyncResult> {
  const empty: PlatformSyncResult = { platform: "douyin", attempted: false, ok: false, fetched: 0, upserted: 0, note: "" };
  if (privacyOn()) return { ...empty, note: "隐私模式开启中，已跳过抖音同步" };
  const cookieHeader = getPlatformCookieHeader("douyin");
  if (!cookieHeader) return { ...empty, note: "抖音尚未登录" };

  const nowMs = opts?.nowMs ?? Date.now();
  const cdpExtractor = opts?.extractFromCdp ?? extractDouyinFavoritesFromCdp;
  const cdpRes = await cdpExtractor().catch(() => ({ ok: false, items: [], note: "" }));
  let fetched = 0;
  let upserted = 0;

  if (cdpRes.ok && cdpRes.items.length > 0) {
    for (const item of cdpRes.items) {
      fetched++;
      const st = upsertBuiltinRanaItem({
        id: item.id,
        platform: "douyin",
        kind: "video",
        externalId: item.externalId,
        url: item.url,
        title: item.title,
        author: item.author,
        folderName: "抖音收藏",
        tags: ["抖音收藏"],
        rawText: item.rawText,
        favTimeSec: Math.floor(nowMs / 1000),
        firstSeenSec: Math.floor(nowMs / 1000),
      }, nowMs);
      if (st !== "unchanged") upserted++;
    }
    return {
      platform: "douyin",
      attempted: true,
      ok: true,
      fetched,
      upserted,
      note: `抖音收藏页采集 ${fetched} 条（新增/更新 ${upserted} 条）`,
    };
  }

  const fetchImpl = opts?.fetchImpl ?? fetch;
  try {
    const r = await fetchImpl(DOUYIN_COLLECTION_API, {
      headers: {
        "User-Agent": DESKTOP_UA,
        Referer: "https://www.douyin.com/user/self?showTab=favorite_collection",
        Cookie: cookieHeader,
      },
      signal: AbortSignal.timeout(10_000),
    });
    const text = await r.text();
    if (r.ok && text.trim().startsWith("{")) {
      const j = JSON.parse(text) as {
        aweme_list?: Array<{
          aweme_id?: string;
          desc?: string;
          create_time?: number;
          author?: { nickname?: string };
        }>;
      };
      const list = Array.isArray(j.aweme_list) ? j.aweme_list : [];
      for (const a of list) {
        const aid = String(a.aweme_id || "").trim();
        const desc = String(a.desc || "").trim();
        if (!aid || desc.length < 2) continue;
        fetched++;
        const st = upsertBuiltinRanaItem({
          id: `dy:${aid}`,
          platform: "douyin",
          kind: "video",
          externalId: aid,
          url: `https://www.douyin.com/video/${aid}`,
          title: desc.slice(0, 140),
          author: a.author?.nickname || "",
          folderName: "抖音收藏",
          tags: ["抖音收藏"],
          rawText: desc,
          favTimeSec: Number(a.create_time) || Math.floor(nowMs / 1000),
          firstSeenSec: Math.floor(nowMs / 1000),
        }, nowMs);
        if (st !== "unchanged") upserted++;
      }
      if (fetched > 0) {
        return {
          platform: "douyin",
          attempted: true,
          ok: true,
          fetched,
          upserted,
          note: `抖音同步 ${fetched} 条收藏（新增/更新 ${upserted} 条）`,
        };
      }
    }
  } catch {  }

  return {
    platform: "douyin",
    attempted: true,
    ok: false,
    fetched: 0,
    upserted: 0,
    note: "抖音已保存登录态；因抖音收藏页需要浏览器页面会话，请先点「打开抖音登录窗口」停留在收藏页后再点同步",
  };
}

function buildLocalStructuredNote(item: BuiltinRanaStoredItem): string {
  const plat = item.platform === "bilibili" ? "B站" : item.platform === "douyin" ? "抖音" : item.platform;
  const lines = [
    `# ${item.title}`,
    `- 来源：${plat}${item.folderName ? ` · ${item.folderName}` : ""}${item.author ? ` · 作者 ${item.author}` : ""}`,
  ];
  const body = item.rawText.replace(/^收藏夹：.*$/gm, "").replace(/^UP主：.*$/gm, "").trim();
  if (body) lines.push(`- 要点摘录：${body.slice(0, 320)}`);
  return lines.join("\n");
}

function hasConfiguredCloudChatLlm(): boolean {
  try {
    const plan = resolveSlotPlan("chat");
    return Boolean(plan?.primary?.apiKey || plan?.primary?.mode === "local");
  } catch {
    return false;
  }
}

export async function generatePendingBuiltinNotes(opts?: {
  enableAi?: boolean;
  maxBatch?: number;
  nowMs?: number;
  llmSummarize?: (item: BuiltinRanaStoredItem) => Promise<string | null>;
}): Promise<number> {
  const pending = listPendingNoteItems(opts?.maxBatch ?? 8);
  if (!pending.length) return 0;
  const useAi = opts?.enableAi !== false && !privacyOn() && (Boolean(opts?.llmSummarize) || hasConfiguredCloudChatLlm());
  const nowMs = opts?.nowMs ?? Date.now();
  let done = 0;

  for (const item of pending) {
    let noteMd = "";
    let status: "ready" | "local" = "local";
    if (useAi) {
      try {
        const aiText = opts?.llmSummarize
          ? await opts.llmSummarize(item)
          : await summarizeItemWithPartitaLlm(item);
        if (aiText && aiText.trim().length >= 12) {
          noteMd = aiText.trim();
          status = "ready";
        }
      } catch {  }
    }
    if (!noteMd) {
      noteMd = buildLocalStructuredNote(item);
      status = "local";
    }
    if (updateBuiltinRanaItemNote(item.id, noteMd, status, undefined, nowMs)) done++;
  }
  return done;
}

async function summarizeItemWithPartitaLlm(item: BuiltinRanaStoredItem): Promise<string | null> {
  const r: any = await dchat(
    {
      temperature: 0.2,
      max_tokens: 240,
      messages: [
        {
          role: "system",
          content: "你是个人收藏知识整理助手。根据提供的收藏标题、分类和简介，输出精炼中文 Markdown 笔记（1句核心结论 + 2~3条要点，共150字以内；未提到的事实不要编造）。",
        },
        {
          role: "user",
          content: `平台：${item.platform}\n标题：${item.title}\n作者：${item.author || "未知"}\n简介/原文：\n${item.rawText.slice(0, 800)}`,
        },
      ],
    },
    { caller: "builtin_rana_note", priority: "background", timeout: 12_000, maxRetries: 0 },
  );
  const content = String(r?.choices?.[0]?.message?.content ?? "").trim();
  return content || null;
}

export async function generateBuiltinRanaDailyDigest(opts?: {
  nowMs?: number;
  enableAi?: boolean;
}): Promise<{ ok: boolean; date: string; itemCount: number; note: string }> {
  const nowMs = opts?.nowMs ?? Date.now();
  const date = appDayKey(nowMs);
  const recent = listRecentBuiltinItems(24);
  if (!recent.length) {
    return { ok: false, date, itemCount: 0, note: "内置收藏库暂无条目，请先登录 B站或抖音并同步收藏" };
  }

  const biliItems = recent.filter((x) => x.platform === "bilibili");
  const dyItems = recent.filter((x) => x.platform === "douyin");
  const topicCounts = new Map<string, number>();
  for (const it of recent) {
    if (it.folderName && it.folderName !== "默认收藏夹" && it.folderName !== "抖音收藏") {
      topicCounts.set(it.folderName, (topicCounts.get(it.folderName) ?? 0) + 1);
    }
    for (const t of it.tags) {
      if (t !== "B站收藏" && t !== "抖音收藏") topicCounts.set(t, (topicCounts.get(t) ?? 0) + 1);
    }
  }
  const topTopics = [...topicCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k);

  let summary = `近期共收录 ${recent.length} 条收藏（B站 ${biliItems.length} 条、抖音 ${dyItems.length} 条）${topTopics.length ? `，重点围绕：${topTopics.slice(0, 4).join("、")}` : ""}。`;
  let content = [
    `# ${date} 个人收藏专题日报`,
    summary,
    "",
    ...recent.slice(0, 12).map((it, idx) => `${idx + 1}. [${it.platform === "bilibili" ? "B站" : "抖音"}] ${it.title}${it.author ? `（${it.author}）` : ""}`),
  ].join("\n");

  if (opts?.enableAi !== false && !privacyOn() && hasConfiguredCloudChatLlm()) {
    try {
      const briefList = recent.slice(0, 16).map((it, i) => `${i + 1}. [${it.platform}] ${it.title}｜${it.folderName}`).join("\n");
      const r: any = await dchat(
        {
          temperature: 0.3,
          max_tokens: 360,
          messages: [
            {
              role: "system",
              content: "把用户最近的 B站/抖音收藏归纳成一份 200 字以内的专题日报摘要：按主题归类 2~4 个关注方向，每类一句话点评，语言自然克制，不编造列表外内容。",
            },
            { role: "user", content: briefList },
          ],
        },
        { caller: "builtin_rana_digest", priority: "background", timeout: 14_000, maxRetries: 0 },
      );
      const aiText = String(r?.choices?.[0]?.message?.content ?? "").trim();
      if (aiText.length >= 24) {
        summary = aiText.slice(0, 260);
        content = `# ${date} 个人收藏专题日报\n\n${aiText}\n\n---\n近期条目：\n${recent.slice(0, 10).map((it) => `- ${it.title}`).join("\n")}`;
      }
    } catch {  }
  }

  upsertBuiltinRanaDigest({
    date,
    title: `${date} 收藏专题日报`,
    summary,
    content,
    topics: topTopics,
    itemCount: recent.length,
    createdAt: nowMs,
  });
  pruneBuiltinRanaStore();
  return { ok: true, date, itemCount: recent.length, note: `已生成 ${date} 专题日报（涵盖 ${recent.length} 条收藏）` };
}

let syncRunning: Promise<BuiltinRanaSyncResult> | null = null;

export async function runBuiltinRanaSync(opts?: {
  enableAiNotes?: boolean;
  forceDigest?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  afterSync?: () => Promise<void>;
}): Promise<BuiltinRanaSyncResult> {
  if (syncRunning && !opts?.fetchImpl) return syncRunning;
  const run = async (): Promise<BuiltinRanaSyncResult> => {
    const nowMs = opts?.nowMs ?? Date.now();
    if (privacyOn()) {
      const skippedB: PlatformSyncResult = { platform: "bilibili", attempted: false, ok: false, fetched: 0, upserted: 0, note: "隐私模式已跳过" };
      const skippedD: PlatformSyncResult = { platform: "douyin", attempted: false, ok: false, fetched: 0, upserted: 0, note: "隐私模式已跳过" };
      return { ok: false, bilibili: skippedB, douyin: skippedD, notesGenerated: 0, digestGenerated: false, note: "隐私模式开启中，已暂停同步收藏" };
    }
    const biliAuth = getPlatformAuthView("bilibili");
    const dyAuth = getPlatformAuthView("douyin");
    if (!biliAuth.loggedIn && !dyAuth.loggedIn) {
      const noB: PlatformSyncResult = { platform: "bilibili", attempted: false, ok: false, fetched: 0, upserted: 0, note: "未登录" };
      const noD: PlatformSyncResult = { platform: "douyin", attempted: false, ok: false, fetched: 0, upserted: 0, note: "未登录" };
      return {
        ok: false,
        bilibili: noB,
        douyin: noD,
        notesGenerated: 0,
        digestGenerated: false,
        note: "请先在上方登录 B站或抖音账号，再点击同步收藏",
      };
    }

    const bilibili = biliAuth.loggedIn
      ? await syncBilibiliFavorites({ fetchImpl: opts?.fetchImpl, nowMs })
      : { platform: "bilibili" as const, attempted: false, ok: false, fetched: 0, upserted: 0, note: "B站未登录" };
    const douyin = dyAuth.loggedIn
      ? await syncDouyinFavorites({ fetchImpl: opts?.fetchImpl, nowMs })
      : { platform: "douyin" as const, attempted: false, ok: false, fetched: 0, upserted: 0, note: "抖音未登录" };

    const notesGenerated = await generatePendingBuiltinNotes({ enableAi: opts?.enableAiNotes, nowMs });
    const totalUpserted = bilibili.upserted + douyin.upserted;
    let digestGenerated = false;
    if (opts?.forceDigest || totalUpserted >= 3 || (builtinRanaStats().digestCount === 0 && builtinRanaStats().totalItems > 0)) {
      const dg = await generateBuiltinRanaDailyDigest({ nowMs, enableAi: opts?.enableAiNotes });
      digestGenerated = dg.ok;
    }

    pruneBuiltinRanaStore();
    setBuiltinRanaMeta("last_sync_at", String(nowMs));
    const ok = bilibili.ok || douyin.ok || notesGenerated > 0 || digestGenerated;
    const parts = [
      bilibili.attempted ? bilibili.note : "",
      douyin.attempted ? douyin.note : "",
      notesGenerated > 0 ? `整理笔记 ${notesGenerated} 条` : "",
      digestGenerated ? "已更新今日日报" : "",
    ].filter(Boolean);
    const note = parts.join("；") || "本次同步完成";
    setBuiltinRanaMeta("last_error", ok ? "" : note);

    if (ok && opts?.afterSync) {
      await opts.afterSync().catch(() => null);
    }
    return { ok, bilibili, douyin, notesGenerated, digestGenerated, note };
  };

  if (opts?.fetchImpl) return run();
  syncRunning = run().finally(() => { syncRunning = null; });
  return syncRunning;
}

let schedulerStarted = false;
export function startBuiltinRanaScheduler(opts: {
  shouldRun: () => boolean;
  isAiNotesEnabled: () => boolean;
  onSynced?: () => Promise<void>;
}): void {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const tick = () => {
    if (privacyOn() || !opts.shouldRun() || !hasAnyLoggedInPlatform()) return;
    void runBuiltinRanaSync({
      enableAiNotes: opts.isAiNotesEnabled(),
      afterSync: opts.onSynced,
    }).then((r) => {
      if (r.ok && (r.bilibili.upserted > 0 || r.douyin.upserted > 0)) {
        console.log(`[内置Rana] 定时同步完成：${r.note}`);
      }
    }).catch(() => null);
  };
  setTimeout(tick, 3 * 60_000).unref?.();
  setInterval(tick, 6 * 3_600_000).unref?.();
}
