import { CHAT_MODEL, slotChat } from "../llm";
import { listFacts } from "../memory";
import { privacyOn } from "../privacy";
import { hitsForPrompt, searchEnabled, type SearchHit, webSearch } from "../search";
import { appParts } from "../timezone";
import { readImageJson } from "../vision";
import { type TermConfig, teachingWeekAt } from "./logic";
import { setTermConfig, termConfig } from "./store";

export interface SchoolProfileHint {
  school: string;
  level: string;
}

export interface TermWindowSpec {
  academicYear: string;
  termLabel: string;
  seasonLabel: string;
  minStart: string;
  maxStart: string;
}

const SCHOOL_NAME_RE = /([\u4e00-\u9fff]{2,16}(?:大学|学院|职业技术学院|师范学院|医学院|药科大学|理工大学|科技大学|工业大学|农业大学|财经大学|政法大学|外国语大学|航空航天大学))/;

const SCHOOL_PREFIX_STRIP = /^(?:目前|现在)?(?:本科|硕士|研究生|博士|大专)?(?:就读于|就读|在读于|毕业于|毕业自|考上了|考入|录取于|学校(?:是|为)?[：:]?|在|读于|位于)\s*/;
const CITY_PREFIX_STRIP = /^(?:北京|上海|天津|重庆|南京|杭州|广州|深圳|武汉|成都|西安|苏州|合肥|长沙|郑州|济南|青岛|哈尔滨|长春|沈阳|大连|厦门|福州|昆明|兰州|南昌|太原|石家庄|南宁|贵阳|海口|珠海|无锡|宁波|温州|徐州)/;

function cleanSchoolMatch(raw: string): string {
  let s = String(raw || "").trim();
  s = s.replace(/^.*?(?:就读于|在读于|毕业于|毕业自|考上了|考入|录取于|起在|开始在|目前在|现在在|学校(?:是|为)?[：:]?)\s*/, "");
  for (let i = 0; i < 3; i++) {
    const next = s.replace(SCHOOL_PREFIX_STRIP, "").replace(/^(?:年|月|日|起|在|于|的)+/, "").trim();
    if (next === s) break;
    s = next;
  }
  const withoutCity = s.replace(CITY_PREFIX_STRIP, "");
  if (withoutCity !== s && /^(?:中国|中央|华东|华南|华北|华中|西南|西北|东北)/.test(withoutCity)) {
    s = withoutCity;
  }
  return s;
}

export function extractSchoolFromFacts(facts: readonly { category: string; content: string }[]): SchoolProfileHint | null {
  const schoolFacts = facts.filter((f) => f.category === "学校");
  const all = [...schoolFacts, ...facts.filter((f) => f.category !== "学校")];
  const candidates: { school: string; priority: number }[] = [];
  for (const f of all) {
    const clauses = String(f.content || "").split(/[，,。；;\n]+/).map((x) => x.trim()).filter(Boolean);
    for (const clause of clauses) {
      const cleaned = cleanSchoolMatch(clause);
      const m = SCHOOL_NAME_RE.exec(cleaned);
      if (!m) continue;
      const name = cleanSchoolMatch(m[1]);
      if (name.length < 3) continue;
      let prio = f.category === "学校" ? 10 : 5;
      if (/目前|在读|读研|读博|研一|研二|研三|大一|大二|大三|大四|起在/.test(clause)) prio += 10;
      if (/毕业于|毕业自/.test(clause)) prio -= 8;
      candidates.push({ school: name, priority: prio });
    }
  }
  candidates.sort((a, b) => b.priority - a.priority);
  let school = candidates[0]?.school ?? "";
  if (!school && schoolFacts.length) {
    const raw = cleanSchoolMatch(String(schoolFacts[0].content || ""))
      .replace(/(?:在读|读研|读博|本科|研究生|硕士|博士).*$/, "")
      .trim();
    if (raw.length >= 2 && raw.length <= 20) school = raw;
  }
  if (!school) return null;
  const joined = facts.map((f) => f.content).join(" ");
  let level = "";
  if (/博士/.test(joined)) level = "研究生";
  else if (/研究生|硕士|专硕|学硕|研一|研二|研三|读研/.test(joined)) level = "研究生";
  else if (/本科|大一|大二|大三|大四/.test(joined)) level = "本科";
  return { school, level };
}

export function currentTermSpec(now = Date.now()): TermWindowSpec {
  const p = appParts(now);
  if (p.month >= 8) {
    const y = p.year;
    return {
      academicYear: `${y}-${y + 1}学年`,
      termLabel: `${y}-${y + 1}学年第一学期`,
      seasonLabel: `${y}年秋季学期`,
      minStart: `${y}-08-15`,
      maxStart: `${y}-10-15`,
    };
  }
  if (p.month === 1) {
    const y = p.year - 1;
    return {
      academicYear: `${y}-${y + 1}学年`,
      termLabel: `${y}-${y + 1}学年第一学期`,
      seasonLabel: `${y}年秋季学期`,
      minStart: `${y}-08-15`,
      maxStart: `${y}-10-15`,
    };
  }
  const y = p.year;
  return {
    academicYear: `${y - 1}-${y}学年`,
    termLabel: `${y - 1}-${y}学年第二学期`,
    seasonLabel: `${y}年春季学期`,
    minStart: `${y}-02-10`,
    maxStart: `${y}-03-31`,
  };
}

const SKIP_IMG_URL_RE = /(?:logo|icon|favicon|qrcode|ewm|wechat|weixin|avatar|header|footer|banner|nav|bg[_-]|spacer|pixel|blank|emoji|emoticon|share|btn|arrow|loading|close)\b|二维码|校徽|\.(?:svg|ico|gif)(?:\?|$)/i;
const PREFER_IMG_RE = /(?:校历|calendar|xl|xiaoli|_upload|upload\/|article|mmbiz\.qpic\.cn)/i;

export function extractCalendarImageUrls(html: string, pageUrl: string, limit = 4): string[] {
  const seen = new Set<string>();
  const scored: { url: string; score: number }[] = [];
  for (const m of String(html || "").matchAll(/<img\b([^>]+)>/gi)) {
    const attrs = m[1];
    const dataSrc = /\bdata-src\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const rawUrl = (dataSrc || src || "").replace(/&amp;/gi, "&").trim();
    if (!rawUrl || rawUrl.startsWith("data:") || rawUrl.startsWith("javascript:")) continue;
    let abs = "";
    try {
      const u = new URL(rawUrl, pageUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      abs = u.href;
    } catch {
      continue;
    }
    if (seen.has(abs) || SKIP_IMG_URL_RE.test(abs)) continue;
    const alt = /\b(?:alt|title)\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    if (SKIP_IMG_URL_RE.test(alt)) continue;
    seen.add(abs);
    let score = 0;
    if (/校历|calendar|xiaoli/i.test(alt)) score += 10;
    if (/校历|calendar|xiaoli/i.test(abs)) score += 6;
    if (PREFER_IMG_RE.test(abs)) score += 4;
    if (/\.(?:png|jpe?g|webp)(?:\?|$)|wx_fmt=(?:png|jpeg|jpg|webp)/i.test(abs)) score += 2;
    scored.push({ url: abs, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.url);
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,image/webp,image/png,image/jpeg,*/*;q=0.8",
      },
    });
    return res.ok ? res : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadImageAsDataUrl(imgUrl: string): Promise<string | null> {
  const res = await fetchWithTimeout(imgUrl, 9000);
  if (!res) return null;
  const ct = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const mime = /^image\/(?:png|jpeg|jpg|webp)$/.test(ct)
    ? (ct === "image/jpg" ? "image/jpeg" : ct)
    : /\.png(?:\?|$)/i.test(imgUrl) ? "image/png"
    : /\.webp(?:\?|$)/i.test(imgUrl) ? "image/webp"
    : /\.(?:jpe?g)(?:\?|$)|wx_fmt=jpe?g/i.test(imgUrl) ? "image/jpeg"
    : "";
  if (!mime) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 15 * 1024 || buf.length > 6 * 1024 * 1024) return null;
  return `data:${mime};base64,${buf.toString("base64")}`;
}

function rankCalendarPages(hits: readonly SearchHit[]): SearchHit[] {
  return [...hits]
    .filter((h) => /^https?:\/\//i.test(h.url))
    .map((h) => {
      let score = 0;
      if (/\.edu\.cn/i.test(h.url)) score += 10;
      if (/(?:jwc|yjsy|gs|dean|xgb)\./i.test(h.url)) score += 5;
      if (/mp\.weixin\.qq\.com/i.test(h.url)) score += 6;
      if (/校历/.test(h.title)) score += 8;
      if (/校历/.test(h.snippet)) score += 3;
      return { h, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((x) => x.h);
}

export function alignCalendarStartToMonday(ymd: string): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(ymd || "").trim());
  if (!m) return "";
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 2020 || y > 2040 || mo < 1 || mo > 12 || d < 1 || d > 31) return "";
  const noon = Date.UTC(y, mo - 1, d, 12, 0, 0);
  const dt = new Date(noon);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) return "";
  const wd = dt.getUTCDay();
  const offset = wd === 0 ? 1 : wd >= 5 ? 8 - wd : 1 - wd;
  const mon = new Date(noon + offset * 86_400_000);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${mon.getUTCFullYear()}-${p2(mon.getUTCMonth() + 1)}-${p2(mon.getUTCDate())}`;
}

export function mondaysInWindow(minStart: string, maxStart: string): string[] {
  const first = alignCalendarStartToMonday(minStart);
  if (!first) return [];
  const out: string[] = [];
  let curMs = Date.parse(`${first}T12:00:00Z`);
  const maxMs = Date.parse(`${maxStart}T12:00:00Z`);
  const p2 = (n: number) => String(n).padStart(2, "0");
  while (Number.isFinite(curMs) && Number.isFinite(maxMs) && curMs <= maxMs && out.length < 16) {
    const dt = new Date(curMs);
    const ymd = `${dt.getUTCFullYear()}-${p2(dt.getUTCMonth() + 1)}-${p2(dt.getUTCDate())}`;
    if (ymd >= minStart && ymd <= maxStart) out.push(ymd);
    curMs += 7 * 86_400_000;
  }
  return out;
}

async function tryReadCalendarFromPageImages(
  hits: readonly SearchHit[],
  hint: SchoolProfileHint,
  spec: TermWindowSpec,
): Promise<{ termStart: string; evidence: string; viaImage: boolean } | null> {
  const pages = rankCalendarPages(hits).slice(0, 2);
  const validMondays = mondaysInWindow(spec.minStart, spec.maxStart).join("、");
  const visionSys = [
    "你在看一张高校校历图片，请从中读出本学期「教学第 1 周周一（全校统一校历第 1 周 / 第一周对应的周一）」的日期，只输出 JSON：",
    '{"termStart":"YYYY-MM-DD或空串","evidence":"图片里能证明这个日期的一句文字（如第1周 8月31日）"}',
    `规则：1. 目标学期是「${spec.termLabel} / ${spec.seasonLabel}」，该窗口内真实周一只有：${validMondays}；`,
    "2. 找「第一周 / 1周」所在行的周一日期（若前面有「暑期学校/短学期/第0周/报到周」，要取正式秋季/春季教学第 1 周周一）；",
    "3. 如果这张图不是该学期的校历或看不清具体日期，termStart 给空串。",
  ].join("\n");

  let triedImages = 0;
  for (const page of pages) {
    const res = await fetchWithTimeout(page.url, 8000);
    if (!res) continue;
    const html = await res.text();
    const imgUrls = extractCalendarImageUrls(html, page.url, 3);
    for (const imgUrl of imgUrls) {
      if (triedImages >= 3) return null;
      triedImages++;
      const dataUrl = await downloadImageAsDataUrl(imgUrl);
      if (!dataUrl) continue;
      try {
        const obj = await readImageJson(
          dataUrl,
          visionSys,
          `这是「${hint.school}」校历页面里的图片，请读出「${spec.termLabel}」第 1 周周一的日期。`,
          { cloud: true, maxTokens: 260, fallbackLocal: false },
        );
        const parsed = parseSchoolCalendarReply(JSON.stringify(obj), spec);
        if (parsed) {
          console.log(`[课表·校历图] 视觉模型从校历图片读出 ${spec.termLabel} 第 1 周周一=${parsed.termStart}`);
          return { ...parsed, viaImage: true };
        }
      } catch (e) {
        console.warn("[课表·校历图] 读图跳过：", e instanceof Error ? e.message : e);
      }
    }
  }
  return null;
}

export function parseSchoolCalendarReply(
  raw: string,
  spec: TermWindowSpec,
): { termStart: string; evidence: string } | null {
  let j: { termStart?: unknown; evidence?: unknown } | null = null;
  try {
    j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { termStart?: unknown; evidence?: unknown };
  } catch {
    return null;
  }
  const monday = alignCalendarStartToMonday(String(j?.termStart ?? ""));
  if (!monday) return null;
  if (monday < spec.minStart || monday > spec.maxStart) return null;
  return {
    termStart: monday,
    evidence: String(j?.evidence ?? "").trim().slice(0, 80),
  };
}

export interface CalendarLookupResult {
  ok: boolean;
  school?: string;
  term?: TermConfig;
  currentWeek?: number | null;
  summary: string;
}

export async function lookupSchoolCalendar(opts: {
  force?: boolean;
  now?: number;
  schoolOverride?: string;
} = {}): Promise<CalendarLookupResult> {
  const now = opts.now ?? Date.now();
  const cur = termConfig();
  if (cur && !opts.force) {
    const w = teachingWeekAt(now, cur.termStart);
    return { ok: true, term: cur, currentWeek: w, summary: `已使用现有教学周配置（第 ${w ?? "?"} 周，开学周一 ${cur.termStart}）` };
  }
  if (privacyOn()) return { ok: false, summary: "隐私模式开着，不联网查学校校历；你可以直接在课表页手选第 1 周周一。" };
  if (!searchEnabled()) return { ok: false, summary: "尚未配置联网搜索，无法自动查校历；你可以直接在课表页手选第 1 周周一。" };

  const hint = opts.schoolOverride?.trim()
    ? { school: opts.schoolOverride.trim(), level: "" }
    : extractSchoolFromFacts(listFacts());
  if (!hint) return { ok: false, summary: "记忆画像里还没记下你的学校名称，先告诉我你在哪所学校或直接选择开学第 1 周周一吧。" };

  const spec = currentTermSpec(now);
  const validMondays = mondaysInWindow(spec.minStart, spec.maxStart).join("、");
  const queries = [
    `${hint.school} ${spec.academicYear} 校历`,
    `${hint.school} ${spec.termLabel} 正式上课 第一周 开学`,
  ];

  const promptSys = [
    "你从搜索结果里提取该高校本学期「教学第 1 周周一（全校统一校历第 1 周正式上课的周一）」的准确日期，只输出 JSON：",
    '{"termStart":"YYYY-MM-DD或空串","evidence":"搜索结果里能证明这个日期的一句原话"}',
    "规则：",
    `1. 只要「${spec.termLabel} / ${spec.seasonLabel}」的校历；该窗口内真实的周一只有：${validMondays}。如果搜索摘要里的 OCR 表格日期与真实星期矛盾（如把非周一排在周一列），不要盲信那行 OCR 错表；`,
    "2. 务必区分「报到注册/教职工上班/第0周/暑期学校」与「全校正式上课第 1 周周一」：",
    "   - 周五/周六/周日报到注册（如 8月28日周五报到、9月6日周日报到），教学第 1 周周一是紧接着的下周一（8月31日、9月7日）；",
    "   - 若老生 8月底/9月初先上课、本科新生因军训 9月下旬才上课，取全校/老生第 1 周周一；但如果学校明确设了「暑期学校/短学期」（如 8.24–9.19 暑期学校，9.20/9.21 起秋季学期授课），取正式秋季学期第 1 周周一；",
    "3. 必须是目标学校本学期的证据（别拿同城其他学校、中小学或往年校历凑数）；如果没有明确第 1 周日期，termStart 必须给空串，绝不编造。",
  ].join("\n");

  const extractFromHits = async (searchHits: readonly SearchHit[]): Promise<{ termStart: string; evidence: string } | null> => {
    if (!searchHits.length) return null;
    const promptUser = `学校：${hint.school}${hint.level ? `（${hint.level}）` : ""}\n目标学期：${spec.termLabel}\n搜索结果：\n${hitsForPrompt([...searchHits], 5, 420)}`;
    try {
      const r = await slotChat("extract", {
        model: CHAT_MODEL,
        temperature: 0,
        max_tokens: 180,
        response_format: { type: "json_object" },
        messages: [{ role: "system", content: promptSys }, { role: "user", content: promptUser }],
      }, { caller: "school_calendar", priority: "interactive" });
      const raw = String(r.choices?.[0]?.message?.content ?? "");
      return parseSchoolCalendarReply(raw, spec);
    } catch {
      return null;
    }
  };

  try {
    const hits1 = await webSearch(queries[0], 5);
    let parsed: { termStart: string; evidence: string; viaImage?: boolean } | null = await extractFromHits(hits1);

    let allHits = [...hits1];
    if (!parsed) {
      const hits2 = await webSearch(queries[1], 5);
      if (hits2.length) {
        const seenUrl = new Set(allHits.map((h) => h.url));
        for (const h of hits2) {
          if (!seenUrl.has(h.url)) { seenUrl.add(h.url); allHits.push(h); }
        }
        parsed = await extractFromHits(hits2);
      }
    }

    if (!allHits.length) {
      return { ok: false, school: hint.school, summary: `没搜到「${hint.school}」${spec.termLabel} 的公开校历，请在课表页手选第 1 周周一或直接拖入校历图片。` };
    }

    if (!parsed) {
      parsed = await tryReadCalendarFromPageImages(allHits, hint, spec);
    }
    if (!parsed) {
      return { ok: false, school: hint.school, summary: `搜到了「${hint.school}」的相关页面，但文字与图片里都没读出 ${spec.termLabel} 明确的第 1 周日期；你可以直接把校历图片拖进下方导入框，或手选开学周一。` };
    }
    const viaTag = parsed.viaImage ? "校历图片" : "校历";
    const detail = `${hint.school}${viaTag}${parsed.evidence ? `（${parsed.evidence}）` : ""}`;
    const saved = setTermConfig({
      termStart: parsed.termStart,
      termLabel: spec.termLabel,
      source: "school_calendar",
      sourceDetail: detail,
    }, { force: opts.force, now });
    const w = saved ? teachingWeekAt(now, saved.termStart) : null;
    console.log(`[课表·校历] 已查到「${hint.school}」${spec.termLabel} 第 1 周周一=${parsed.termStart}（当前第 ${w ?? "?"} 周，经${viaTag}）`);
    return {
      ok: Boolean(saved),
      school: hint.school,
      term: saved ?? undefined,
      currentWeek: w,
      summary: saved
        ? `已根据「${hint.school}」${viaTag}定好 ${spec.termLabel}：第 1 周周一为 ${saved.termStart}，本周是第 ${w ?? "?"} 周（${w && w % 2 === 1 ? "单周" : "双周"}）。`
        : "校历日期保存失败。",
    };
  } catch (e) {
    return { ok: false, school: hint.school, summary: `查校历时出错：${e instanceof Error ? e.message : String(e)}` };
  }
}
