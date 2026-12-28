import { privacyOn } from "./privacy";
import { filterSecrets } from "./secretFilter";

const BOCHA_KEY = process.env.BOCHA_API_KEY || "";
const BOCHA_URL = "https://api.bochaai.com/v1/web-search";
const dsKey = () => (process.env.PARTITA_SEARCH === "bocha" ? "" : process.env.DEEPSEEK_API_KEY || "");
const DS_SEARCH_URL = "https://api.deepseek.com/v1/tools/search";

export function searchEnabled(): boolean {
  return !!dsKey() || !!BOCHA_KEY;
}

export function searchProviders(): string {
  return [dsKey() ? "DeepSeek" : "", BOCHA_KEY ? (dsKey() ? "博查（后备）" : "博查") : ""].filter(Boolean).join(" + ");
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  site: string;
  date: string;
}

function inferFreshness(q: string): string {
  if (/今天|今晚|今日|现在|刚刚|刚才|最新|实时|昨天|本轮|目前|这场|本场/.test(q)) return "oneWeek";
  if (/赛果|比分|赛程|赛事|大师赛|锦标赛|冠军赛|联赛|季后赛|小组赛|比赛|对阵|夺冠|晋级|淘汰|冠军|排名|榜单|股价|价格|汇率|行情|天气|新闻|发布|上线|更新/.test(q)) return "oneMonth";
  if (/本周|这周|近期|最近|本月|近日/.test(q)) return "oneWeek";
  return "noLimit";
}

export function mapDeepSeekResults(j: unknown, count: number): SearchHit[] {
  const arr: any[] = Array.isArray((j as { results?: unknown })?.results) ? (j as { results: any[] }).results : [];
  return arr.slice(0, count).map((w) => ({
    title: String(w?.title ?? "").trim(),
    url: String(w?.url ?? "").trim(),
    snippet: String(w?.summary || w?.snippet || "").trim(),
    site: String(w?.site_name ?? "").trim(),
    date: String(w?.date ?? "").trim(),
  })).filter((h) => h.title && h.snippet);
}

async function deepseekSearch(q: string, count: number, ori: string): Promise<SearchHit[]> {
  try {
    const resp = await fetch(DS_SEARCH_URL, {
      method: "POST",
      headers: { "Authorization": `Bearer ${dsKey()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: q.slice(0, 128), count, ...(ori.trim() ? { ori_question: ori.trim().slice(0, 128) } : {}) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      if (resp.status === 402) console.warn("[搜索] ⚠⚠ DeepSeek 余额不足 —— 搜索和聊天都会失败，去 DeepSeek 充值");
      else console.warn(`[搜索] DeepSeek 返回 ${resp.status}（忽略）`);
      return [];
    }
    return mapDeepSeekResults(await resp.json(), count);
  } catch (e: any) {
    console.warn("[搜索] DeepSeek 失败（忽略）：", e?.message ?? e);
    return [];
  }
}

export async function webSearch(query: string, count = 5, ori = ""): Promise<SearchHit[]> {
  if (privacyOn()) return [];
  const q = filterSecrets((query || "").trim());
  const cleanOri = ori ? filterSecrets(ori) : "";
  if (!q) return [];
  if (dsKey()) {
    const hits = await deepseekSearch(q, count, cleanOri);
    if (hits.length || !BOCHA_KEY) { console.log(`[搜索] "${q}" → ${hits.length} 条（DeepSeek）`); return hits; }
    console.log(`[搜索] "${q}" DeepSeek 没结果 → 问博查`);
  }
  return bochaSearch(q, count);
}

async function bochaSearch(q: string, count: number): Promise<SearchHit[]> {
  if (!BOCHA_KEY) return [];
  try {
    const resp = await fetch(BOCHA_URL, {
      method: "POST",
      headers: { "Authorization": `Bearer ${BOCHA_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: q, summary: true, count, freshness: inferFreshness(q) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      if (/money|quota/i.test(body)) console.warn("[搜索] ⚠⚠ 博查额度用完了（账户余额 / 套餐不够）—— 联网搜索现在全部查不到，去博查充值");
      else console.warn(`[搜索] 博查返回 ${resp.status}（忽略）`);
      return [];
    }
    const j: any = await resp.json();
    const arr: any[] = j?.data?.webPages?.value ?? j?.webPages?.value ?? j?.data?.value ?? [];
    const hits: SearchHit[] = arr.slice(0, count).map((w: any) => ({
      title: String(w?.name ?? "").trim(),
      url: String(w?.url ?? "").trim(),
      snippet: String(w?.summary || w?.snippet || "").trim(),
      site: String(w?.siteName ?? "").trim(),
      date: String(w?.datePublished ?? w?.dateLastCrawled ?? "").trim(),
    })).filter((h) => h.title && h.snippet);
    console.log(`[搜索] "${q}" → ${hits.length} 条（博查）`);
    return hits;
  } catch (e: any) {
    console.warn("[搜索] 失败（忽略）：", e?.message ?? e);
    return [];
  }
}

export function hitsForPrompt(hits: SearchHit[], maxHits = 4, maxChars = 200): string {
  return hits
    .slice(0, maxHits)
    .map((h, i) => {
      const head = `[${i + 1}] ${h.title}${h.date ? `（${h.date.slice(0, 10)}）` : ""}`;
      const from = [h.site, h.url].filter(Boolean).join(" ");
      return `${head}\n${trimSnippet(h.snippet, maxChars)}${from ? `\n— 来源：${from}` : ""}`;
    })
    .join("\n\n");
}

function trimSnippet(s: string, maxChars: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= maxChars) return t;
  const head = t.slice(0, maxChars);
  const cut = Math.max(head.lastIndexOf("。"), head.lastIndexOf("！"), head.lastIndexOf("？"), head.lastIndexOf("；"));
  return cut >= maxChars * 0.5 ? head.slice(0, cut + 1) : head.replace(/[，、\s]+$/, "") + "…";
}
