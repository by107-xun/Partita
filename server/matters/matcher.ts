import { appDayKey, appParts, appTimeAt } from "../timezone";
import type { MatterCard, MatterFacetHit, MatterMatchResult, MatterScheduleSlot } from "./types";

const DOW_CN_MAP: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
const WEEKDAY_CN = ["日", "一", "二", "三", "四", "五", "六"];
const METADATA_TIMESTAMP_RE = /\d{4}[/-]\d{1,2}[/-]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?/g;
const EXPLICIT_CLOCK_RE =
  /(?:\b[01]?\d|2[0-3])\s*[:：]\s*[0-5]\d|(?:2[0-3]|1?\d|[一二两三四五六七八九十]{1,3})\s*点(?:\s*(?:半|整|[0-5]?\d\s*分?|[一二三四五六七八九十]{1,3}分))?/;

function toIsoWeekday(jsWeekday: number): number {
  return jsWeekday === 0 ? 7 : jsWeekday;
}

function hmToMin(hm?: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hm ?? "").trim());
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

function bucketOfMin(m: number): "morning" | "afternoon" | "evening" {
  if (m < 12 * 60) return "morning";
  if (m < 18 * 60) return "afternoon";
  return "evening";
}

function hasClock(text: string): boolean {
  return EXPLICIT_CLOCK_RE.test(String(text || "").replace(METADATA_TIMESTAMP_RE, " "));
}

export function normalizeSpokenNumbers(text: string): string {
  const digit: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  return String(text || "").replace(/([一二两三四五六七八九])百(?:([一二三四五六七八九])十([一二三四五六七八九])?|([一二三四五六七八九])|零([一二三四五六七八九]))?/g, (_full, h, t, o, shortT, zO) => {
    const hv = (digit[h] ?? 0) * 100;
    if (t) return String(hv + (digit[t] ?? 0) * 10 + (o ? digit[o] ?? 0 : 0));
    if (shortT) return String(hv + (digit[shortT] ?? 0) * 10);
    if (zO) return String(hv + (digit[zO] ?? 0));
    return String(hv);
  });
}

function buildingCore(place: string): string {
  const p = place.replace(/\s+/g, "").trim();
  return p.replace(/[A-Za-z]?\d{2,4}(?:室|房|号)?$/, "").trim() || p;
}

function matchesResponsibilityCue(haystack: string, cue: string): boolean {
  const c = cue.replace(/\s+/g, "").trim();
  if (c.length < 2) return false;
  if (haystack.includes(c)) return true;
  if (c.length < 4) return false;
  const stop = new Set(["一下", "一些", "自己", "工作", "事情", "日常", "有关", "相关", "处理"]);
  const parts: string[] = [];
  for (let i = 0; i + 2 <= c.length; i += 2) {
    const bg = c.slice(i, i + 2);
    if (!stop.has(bg) && /[\u4e00-\u9fff]{2}/.test(bg)) parts.push(bg);
  }
  if (parts.length < 2) return false;
  let matched = 0;
  for (const p of parts) if (haystack.includes(p)) matched++;
  return matched >= 2;
}

function parseTargetDayAndPeriod(text: string, atMs: number): {
  dayOffset: number;
  explicitDay: boolean;
  targetDayMs: number;
  targetDow: number;
  period: "morning" | "afternoon" | "evening" | null;
} {
  const baseParts = appParts(atMs);
  const curIsoDow = toIsoWeekday(baseParts.weekday);
  let dayOffset = 0;
  let explicitDay = false;
  if (/后天/.test(text)) {
    dayOffset = 2;
    explicitDay = true;
  } else if (/明天|明早|明晚/.test(text)) {
    dayOffset = 1;
    explicitDay = true;
  } else {
    const mNext = /下(?:周|星期|礼拜)([一二三四五六日天])/.exec(text);
    const mDow = /(?:这周|本周)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(text);
    if (mNext && DOW_CN_MAP[mNext[1]]) {
      dayOffset = (8 - curIsoDow) + (DOW_CN_MAP[mNext[1]] - 1);
      explicitDay = true;
    } else if (mDow && DOW_CN_MAP[mDow[1]]) {
      dayOffset = (DOW_CN_MAP[mDow[1]] - curIsoDow + 7) % 7;
      explicitDay = true;
    }
  }
  const targetDayMs = atMs + dayOffset * 86_400_000;
  const targetDow = toIsoWeekday(appParts(targetDayMs).weekday);

  let period: "morning" | "afternoon" | "evening" | null = null;
  if (/早[上晨]|上午|明早/.test(text)) period = "morning";
  else if (/下午|午饭后|午休后|饭后|中午后/.test(text)) period = "afternoon";
  else if (/晚上|今晚|明晚|夜班|晚班/.test(text)) period = "evening";

  return { dayOffset, explicitDay, targetDayMs, targetDow, period };
}

function findMatchingScheduleSlot(
  card: MatterCard,
  target: ReturnType<typeof parseTargetDayAndPeriod>,
  atMs: number,
  now: number,
): { slot: MatterScheduleSlot; dueAt: string } | null {
  if (!card.schedules.length) return null;
  const baseParts = appParts(atMs);
  const curMin = baseParts.hour * 60 + baseParts.minute;
  for (const s of card.schedules) {
    if (s.flexible || !s.startHm || typeof s.weekday !== "number") continue;
    if (s.weekday !== target.targetDow) continue;
    const startMin = hmToMin(s.startHm);
    if (startMin < 0) continue;
    if (target.period && bucketOfMin(startMin) !== target.period) continue;
    if (!target.explicitDay && !target.period && startMin < curMin - 20) continue;
    const [hh, mm] = s.startHm.split(":").map(Number);
    const dueMs = appTimeAt(target.targetDayMs, hh, mm);
    if (dueMs < now - 45 * 60_000) continue;
    return { slot: s, dueAt: new Date(dueMs).toISOString() };
  }
  return null;
}

const EXPLICIT_PLACE_CUE_RE = /(?:公司|工位|写字楼|总部|厂区|研发中心|工作室|实验室|课题组|医院|诊所|图书馆|自习室|宿舍|寝室|家里|[\u4e00-\u9fffA-Za-z]{1,6}(?:教学楼|实验楼|办公楼|科技楼|综合楼|楼|馆|大厦|广场|园区|校区)\d{0,4})/g;
const CASUAL_PLACE_ERRAND_RE = /(?:放(?:个|一下|张)?(?:纸条|便签|东西|文件|快递|包|伞|水杯|钥匙)|(?:去|回|到)[^，,。]{1,8}(?:一趟|一下)[^，,。]{0,6}(?:放|拿|取|送|还|找|丢|留)|(?:拿|取|还|找)(?:个|一下|回)?(?:东西|纸条|快递|耳机|充电器|水杯|包|钥匙|书|材料|文件)|(?:落|忘)在[^，,。]{1,8})/;
const DUTY_OR_WORK_INTENT_RE = /(?:值班|坐班|排班|轮班|助理|助管|例会|开会|组会|工作|支持|汇报|补贴|工资|搬|盖章|跑腿|录入|整理)/;

function hasDirectExternalPlaceConflict(utterance: string, card: MatterCard): boolean {
  const cardAll = `${card.name} ${card.places.join(" ")} ${card.people.join(" ")} ${card.responsibilities.join(" ")}`.replace(/\s+/g, "");
  const cardCores = card.places.map(buildingCore).filter((x) => x.length >= 2);
  for (const m of utterance.matchAll(EXPLICIT_PLACE_CUE_RE)) {
    const cue = m[0].trim();
    if (cue.length < 2 || /^(?:去楼|在楼|到楼|下楼|上楼|大楼)$/.test(cue)) continue;
    const cueCore = buildingCore(cue);
    const hitCard =
      cardAll.includes(cue) ||
      (cueCore.length >= 2 && (cardAll.includes(cueCore) || cardCores.some((cc) => cc.includes(cueCore) || cueCore.includes(cc))));
    if (!hitCard && card.places.length > 0) {
      if (/^(?:公司|工位|写字楼|总部|厂区|实验室|课题组|医院|图书馆)$/.test(cue) || /(?:楼|馆|大厦|园区)\d*$/.test(cue)) {
        return true;
      }
    }
  }
  return false;
}

function trimTitleCleanly(text: string, maxLen: number): string {
  const s = text.trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const lastBreak = Math.max(
    cut.lastIndexOf("，"),
    cut.lastIndexOf(","),
    cut.lastIndexOf("；"),
    cut.lastIndexOf(";"),
    cut.lastIndexOf("。"),
    cut.lastIndexOf("："),
    cut.lastIndexOf(":"),
    cut.lastIndexOf("、"),
    cut.lastIndexOf(" "),
  );
  let base = (lastBreak >= Math.floor(maxLen * 0.55) ? cut.slice(0, lastBreak) : cut).trim();
  // Never leave an unclosed opening parenthesis or trailing punctuation
  const lastOpen = Math.max(base.lastIndexOf("（"), base.lastIndexOf("("));
  const lastClose = Math.max(base.lastIndexOf("）"), base.lastIndexOf(")"));
  if (lastOpen > lastClose) base = base.slice(0, lastOpen).trim();
  return base.replace(/[，,；;：:。、\s]+$/, "").trim() || cut;
}

export function buildMatterTodoTitle(rawWhat: string, card: MatterCard): string {
  // Collapse redundant leading ISO date when immediately followed by an explicit Chinese date ("2027-01-04 1 月 4 日" -> "1月4日")
  const clean = rawWhat
    .trim()
    .replace(/^20\d{2}-\d{1,2}-\d{1,2}\s+(?=\d{1,2}\s*[月.]\s*\d{1,2}\s*[日号]?)/, "")
    .replace(/(\d{1,2})\s+月\s+(\d{1,2})\s+日/g, "$1月$2日");
  const cardName = card.name.trim();
  const primaryPlace = card.places[0]?.trim() ?? "";
  const appendSuffix = (base: string, meta: string): string => {
    const suffix = meta ? `（${meta}）` : "";
    if (!suffix) return trimTitleCleanly(base, 60);
    if (base.length + suffix.length <= 60) return `${base}${suffix}`;
    const maxBase = Math.max(12, 60 - suffix.length);
    return `${trimTitleCleanly(base, maxBase)}${suffix}`;
  };
  if (!clean) return appendSuffix(cardName, primaryPlace && !cardName.includes(primaryPlace) ? primaryPlace : "");
  if (clean.includes(cardName)) {
    if (primaryPlace && !clean.includes(primaryPlace) && !clean.includes(buildingCore(primaryPlace))) {
      return appendSuffix(clean, primaryPlace);
    }
    return trimTitleCleanly(clean, 60);
  }
  const meta = [cardName, primaryPlace && !cardName.includes(primaryPlace) ? primaryPlace : ""].filter(Boolean).join(" · ");
  return appendSuffix(clean, meta);
}

export function matchMatterCards(
  input: {
    what: string;
    quote?: string;
    contextLines?: readonly string[];
    atMs: number;
    now?: number;
  },
  cards: readonly MatterCard[],
): { winner: MatterMatchResult | null; candidates: MatterMatchResult[] } {
  if (!cards.length) return { winner: null, candidates: [] };
  const now = input.now ?? input.atMs;
  const primaryRaw = `${input.what || ""} ${input.quote || ""}`.trim();
  const contextRaw = (input.contextLines ?? []).join(" ").trim();
  if (!primaryRaw && !contextRaw) return { winner: null, candidates: [] };

  const primaryNorm = normalizeSpokenNumbers(primaryRaw).replace(/\s+/g, "");
  const fullNorm = normalizeSpokenNumbers(`${primaryRaw} ${contextRaw}`).replace(/\s+/g, "");
  const target = parseTargetDayAndPeriod(primaryRaw || contextRaw, input.atMs);
  const explicitClock = hasClock(primaryRaw);

  interface EvalRow {
    card: MatterCard;
    hits: MatterFacetHit[];
    score: number;
    strongScore: number;
    hasAlias: boolean;
    slotMatch: { slot: MatterScheduleSlot; dueAt: string } | null;
    extConflict: boolean;
  }

  const rows: EvalRow[] = [];
  for (const card of cards) {
    const hits: MatterFacetHit[] = [];
    let score = 0;
    let strongScore = 0;
    const seenCue = new Set<string>();
    const addHit = (facet: MatterFacetHit["facet"], cue: string, weight: number, strong: boolean) => {
      const k = `${facet}:${cue}`;
      if (seenCue.has(k)) return;
      seenCue.add(k);
      hits.push({ facet, cue, weight });
      score += weight;
      if (strong) strongScore += weight;
    };

    const cleanName = card.name.replace(/（[^）]*）|\([^)]*\)/g, "").trim();
    if (cleanName.length >= 2 && fullNorm.includes(cleanName)) {
      addHit("name", cleanName, primaryNorm.includes(cleanName) ? 8 : 5, true);
    }

    for (const oc of card.outcomes) {
      const o = normalizeSpokenNumbers(oc).replace(/\s+/g, "").trim();
      if (o.length < 2) continue;
      const oNum = /^(\d{2,6})(?:元|块)?$/.exec(o)?.[1];
      const hitPrimary = primaryNorm.includes(o) || (oNum ? new RegExp(`(?<!\\d)${oNum}(?!\\d)`).test(primaryNorm) : false);
      const hitCtx = !hitPrimary && (fullNorm.includes(o) || (oNum ? new RegExp(`(?<!\\d)${oNum}(?!\\d)`).test(fullNorm) : false));
      if (hitPrimary) addHit("outcome", oc, 8, true);
      else if (hitCtx) addHit("outcome", oc, 5, true);
    }

    for (const pl of card.places) {
      const p = pl.replace(/\s+/g, "").trim();
      const core = buildingCore(p);
      if (p.length < 2) continue;
      const hitPrimary = primaryNorm.includes(p) || (core.length >= 2 && primaryNorm.includes(core));
      const hitCtx = !hitPrimary && (fullNorm.includes(p) || (core.length >= 2 && fullNorm.includes(core)));
      if (hitPrimary) addHit("place", pl, 7, true);
      else if (hitCtx) addHit("place", pl, 4, true);
    }

    for (const pe of card.people) {
      const p = pe.replace(/\s+/g, "").trim();
      if (p.length < 2) continue;
      if (primaryNorm.includes(p)) addHit("person", pe, 6, true);
      else if (fullNorm.includes(p)) addHit("person", pe, 4, true);
    }

    for (const resp of card.responsibilities) {
      if (matchesResponsibilityCue(primaryNorm, resp)) addHit("responsibility", resp, 5, true);
      else if (matchesResponsibilityCue(fullNorm, resp)) addHit("responsibility", resp, 3, true);
    }

    let hasAlias = false;
    for (const al of card.aliases) {
      const a = al.replace(/\s+/g, "").trim();
      if (a.length >= 2 && primaryNorm.includes(a)) {
        hasAlias = true;
        addHit("alias", al, 1, false);
        break;
      }
    }

    const slotMatch = findMatchingScheduleSlot(card, target, input.atMs, now);
    if (slotMatch && (strongScore > 0 || hasAlias)) {
      const dayTag = typeof slotMatch.slot.weekday === "number" ? `周${WEEKDAY_CN[slotMatch.slot.weekday % 7]}` : "";
      addHit("schedule", `${dayTag}${slotMatch.slot.startHm}`, 2, false);
    }

    if (hits.length === 0) continue;
    const onlyPlaceOrGoPlace = hits.every(
      (h) => h.facet === "place" || (h.facet === "alias" && /^(?:去|到|回)/.test(h.cue)),
    );
    if (
      onlyPlaceOrGoPlace &&
      (card.category === "work" || card.category === "duty") &&
      CASUAL_PLACE_ERRAND_RE.test(primaryRaw) &&
      !DUTY_OR_WORK_INTENT_RE.test(primaryRaw)
    ) {
      continue;
    }
    const extConflict = hasDirectExternalPlaceConflict(primaryRaw, card);
    rows.push({ card, hits, score, strongScore, hasAlias, slotMatch, extConflict });
  }

  if (!rows.length) return { winner: null, candidates: [] };

  const anyStrongCard = rows.some((r) => r.strongScore >= 5 && !r.extConflict);

  const candidates: MatterMatchResult[] = rows
    .map((r) => {
      let finalScore = r.score;
      let conflicted = r.extConflict;
      if (r.extConflict) finalScore -= 10;
      if (anyStrongCard && r.strongScore === 0) {
        conflicted = true;
        finalScore -= 10;
      }
      const dueAt = !explicitClock && r.slotMatch ? r.slotMatch.dueAt : undefined;
      const hitSummary = r.hits.map((h) => `${h.facet}=${h.cue}`).join("、");
      return {
        card: r.card,
        score: finalScore,
        strongScore: r.strongScore,
        hits: r.hits,
        conflicted,
        ...(dueAt ? { dueAt } : {}),
        ...(r.slotMatch ? { matchedSlot: r.slotMatch.slot } : {}),
        suggestedTitle: buildMatterTodoTitle(input.what, r.card),
        reason: `事项档案命中「${r.card.name}」（${hitSummary}）`,
      };
    })
    .sort((a, b) => b.score - a.score || b.strongScore - a.strongScore || b.card.confidence - a.card.confidence);

  const top = candidates[0];
  const second = candidates[1];
  if (!top || top.conflicted) return { winner: null, candidates };

  const strongWin = top.strongScore >= 4 && top.score >= 5 && (!second || top.score - second.score >= 2);
  const uniqueScheduleWin =
    top.strongScore === 0 &&
    top.score >= 3 &&
    Boolean(top.matchedSlot) &&
    !candidates.some((c) => c.card.id !== top.card.id && !c.conflicted && (c.strongScore > 0 || Boolean(c.matchedSlot)));

  return {
    winner: strongWin || uniqueScheduleWin ? top : null,
    candidates,
  };
}

export function pickRelevantMattersForPrompt(
  text: string,
  cards: readonly MatterCard[],
  atMs: number,
  maxItems = 4,
): MatterCard[] {
  if (!text.trim() || !cards.length) return [];
  const norm = normalizeSpokenNumbers(text).replace(/\s+/g, "");
  const scored: Array<{ card: MatterCard; score: number }> = [];
  const hitAliases = new Set<string>();

  const { candidates } = matchMatterCards({ what: text, quote: text, atMs }, cards);
  const byId = new Map(candidates.map((c) => [c.card.id, c]));

  for (const card of cards) {
    const m = byId.get(card.id);
    if (m) {
      for (const h of m.hits) if (h.facet === "alias") hitAliases.add(h.cue);
      scored.push({ card, score: Math.max(1, m.strongScore + m.hits.length) });
    } else if (card.aliases.some((a) => a.length >= 2 && norm.includes(a))) {
      for (const a of card.aliases) if (a.length >= 2 && norm.includes(a)) hitAliases.add(a);
      scored.push({ card, score: 2 });
    }
  }

  if (hitAliases.size > 0) {
    for (const card of cards) {
      if (scored.some((x) => x.card.id === card.id)) continue;
      if (card.aliases.some((a) => hitAliases.has(a))) {
        scored.push({ card, score: 1.5 });
      }
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || b.card.confidence - a.card.confidence)
    .slice(0, maxItems)
    .map((x) => x.card);
}

export function formatMattersForPrompt(cards: readonly MatterCard[]): string {
  if (!cards.length) return "";
  const lines = cards.slice(0, 4).map((c) => {
    const bits: string[] = [];
    if (c.aliases.length) bits.push(`别名:${c.aliases.slice(0, 3).join("/")}`);
    if (c.schedules.length) {
      const sch = c.schedules
        .slice(0, 3)
        .map((s) => (s.flexible ? "不固定" : `${typeof s.weekday === "number" ? `周${WEEKDAY_CN[s.weekday % 7]}` : ""}${s.startHm ?? ""}${s.endHm ? `-${s.endHm}` : ""}`))
        .filter(Boolean)
        .join("/");
      if (sch) bits.push(`时间:${sch}`);
    }
    if (c.places.length) bits.push(`地点:${c.places.slice(0, 2).join("/")}`);
    if (c.people.length) bits.push(`人物:${c.people.slice(0, 3).join("/")}`);
    if (c.responsibilities.length) bits.push(`内容:${c.responsibilities.slice(0, 4).join("/")}`);
    if (c.outcomes.length) bits.push(`成果:${c.outcomes.slice(0, 3).join("/")}`);
    return `  - 【${c.name}】${bits.join("；")}`;
  });
  return `· 关联事项档案（同名不同事，按暴露的时间/内容/地点/人物/成果精准对应，绝不混为一谈）：\n${lines.join("\n")}`;
}

export function mattersConflict(
  textA: string,
  textB: string,
  cards: readonly MatterCard[],
  atMs = Date.now(),
): boolean {
  if (!cards.length || !textA.trim() || !textB.trim()) return false;
  const a = matchMatterCards({ what: textA, quote: textA, atMs, now: atMs }, cards).winner;
  if (!a || a.strongScore < 5) return false;
  const b = matchMatterCards({ what: textB, quote: textB, atMs, now: atMs }, cards).winner;
  if (!b || b.strongScore < 5) return false;
  return a.card.id !== b.card.id;
}
