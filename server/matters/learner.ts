import crypto from "node:crypto";
import type { TimetableEntry } from "../schedule/logic";
import type { SemanticPlace } from "../whereSemantic";
import { appParts } from "../timezone";
import type { MatterCard, MatterCategory, MatterObservedSignal, MatterScheduleSlot } from "./types";

const DUTY_TITLE_RE = /值班|坐班|排班|轮班|助管|助理|助教|兼职|实习|勤工|值守|坐诊|门诊|跟诊|带班|前台|导班|志愿服务|志愿岗/;
const MEETING_TITLE_RE = /例会|周会|组会|会议|汇报|研讨|评审|答辩|面试|班会|复盘/;
const DUTY_ALIAS_RE = /值班|坐班|排班|轮班|助管|助理|助教|勤工|兼职|实习|坐诊|跟诊/g;
const MEETING_ALIAS_RE = /开会|例会|周会|组会|汇报|研讨|班会/g;
const ROLE_WORD_RE = /导员|辅导员|导师|师兄|师姐|课题组|主管|经理|老板|客户/g;
const OUTCOME_AMOUNT_RE = /(?:(?:工资|补贴|补助|报销|奖金|稿费|酬劳|兼职费|低保|到账|赚|挣|领)[^\d\n，,。！？!?]{0,4}(\d{2,4}(?:\.\d+)?)\s*(?:元|块)?|(\d{2,5})\s*(?:元|块)[^\n，,。]{0,6}(?:工资|补贴|补助|报销|到账|低保|兼职|值班)|(\d{2,4})\s*(?:到账|补贴|补助|工资|低保))/g;
const OUTCOME_WORD_RE = /补贴|补助|工资|薪资|报销|学分|绩效|奖金|稿费|低保|周报/g;
const RESP_PHRASE_RE = /(?:跑跑?腿|搬(?:东西|屏风|桌子|椅子|物资|箱子|展架|设备|书)|盖章|签字|收发(?:材料|文件|快递|通知)|处理(?:导员|日常|行政|办公)(?:问题|事务|工作)?|整理(?:材料|名单|表格|文件|数据|文档)|打分|接待|值守|守台|支持[\u4e00-\u9fff]{1,4}工作|做自己的?事|写代码|做实验|改稿|排版|录入)/g;

const THREAD_WINDOW_MS = 10 * 60_000;

function uniq(list: readonly string[], max = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const s = String(raw || "").trim();
    if (s.length < 2 || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function buildingCore(place?: string): string {
  const p = String(place || "").replace(/\s+/g, "").trim();
  if (!p) return "";
  return p.replace(/[A-Za-z]?\d{2,4}(?:室|房|号)?$/, "").trim() || p;
}

function toIsoWeekday(jsWeekday: number): number {
  return jsWeekday === 0 ? 7 : jsWeekday;
}

function slotPeriod(startHm?: string): "morning" | "afternoon" | "evening" | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(startHm ?? "");
  if (!m) return undefined;
  const min = Number(m[1]) * 60 + Number(m[2]);
  return min < 12 * 60 ? "morning" : min < 18 * 60 ? "afternoon" : "evening";
}

function dedupeSlots(slots: readonly MatterScheduleSlot[]): MatterScheduleSlot[] {
  const out: MatterScheduleSlot[] = [];
  const seen = new Set<string>();
  for (const s of slots) {
    const k = s.flexible ? "flex" : `${s.weekday ?? ""}|${s.startHm ?? ""}|${s.endHm ?? ""}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out.sort((a, b) => (a.weekday ?? 9) - (b.weekday ?? 9) || (a.startHm ?? "").localeCompare(b.startHm ?? ""));
}

function cardId(seed: string): string {
  return `mt_${crypto.createHash("sha1").update(seed).digest("hex").slice(0, 10)}`;
}

interface SignalThread {
  sourceLabel: string;
  atMs: number;
  weekday: number;
  text: string;
}

function groupIntoThreads(signals: readonly MatterObservedSignal[]): SignalThread[] {
  const clean = signals
    .filter((s) => !s.localOnly && Boolean(s.text?.trim()))
    .sort((a, b) => a.sourceLabel.localeCompare(b.sourceLabel) || a.atMs - b.atMs);
  const threads: SignalThread[] = [];
  for (const s of clean) {
    const prev = threads[threads.length - 1];
    if (prev && prev.sourceLabel === s.sourceLabel && s.atMs - prev.atMs <= THREAD_WINDOW_MS) {
      prev.text = `${prev.text}\n${s.text.trim()}`;
      prev.atMs = s.atMs;
    } else {
      threads.push({
        sourceLabel: s.sourceLabel,
        atMs: s.atMs,
        weekday: toIsoWeekday(appParts(s.atMs).weekday),
        text: s.text.trim(),
      });
    }
  }
  return threads;
}

function harvestFacetsFromText(text: string, category: MatterCategory): {
  aliases: string[];
  people: string[];
  responsibilities: string[];
  outcomes: string[];
} {
  const aliases: string[] = [];
  const people: string[] = [];
  const responsibilities: string[] = [];
  const outcomes: string[] = [];

  const aliasRe = category === "duty" ? DUTY_ALIAS_RE : MEETING_ALIAS_RE;
  for (const m of text.matchAll(aliasRe)) aliases.push(m[0]);
  for (const m of text.matchAll(ROLE_WORD_RE)) people.push(m[0]);
  for (const m of text.matchAll(RESP_PHRASE_RE)) responsibilities.push(m[0]);
  for (const m of text.matchAll(OUTCOME_AMOUNT_RE)) {
    const num = m[1] || m[2] || m[3];
    if (num && Number(num) >= 10 && Number(num) <= 99999 && !/^20[23]\d$/.test(num)) {
      outcomes.push(num);
    }
  }
  for (const m of text.matchAll(OUTCOME_WORD_RE)) outcomes.push(m[0]);

  return {
    aliases: uniq(aliases, 6),
    people: uniq(people, 6),
    responsibilities: uniq(responsibilities, 8),
    outcomes: uniq(outcomes, 6),
  };
}

export function harvestMatterCards(input: {
  timetable: readonly TimetableEntry[];
  semanticPlaces?: readonly SemanticPlace[];
  observedSignals?: readonly MatterObservedSignal[];
  existing?: readonly MatterCard[];
  now?: number;
}): MatterCard[] {
  const now = input.now ?? Date.now();
  const out: MatterCard[] = (input.existing ?? []).map((c) => ({
    ...c,
    aliases: [...c.aliases],
    schedules: c.schedules.map((s) => ({ ...s })),
    places: [...c.places],
    people: [...c.people],
    responsibilities: [...c.responsibilities],
    outcomes: [...c.outcomes],
    evidence: [...c.evidence],
  }));

  const findExisting = (id: string, name: string): MatterCard | undefined =>
    out.find((c) => c.id === id) ?? out.find((c) => c.name === name);

  const grouped = new Map<string, TimetableEntry[]>();
  for (const e of input.timetable) {
    const title = String(e.course || "").trim();
    if (!title) continue;
    const isDuty = DUTY_TITLE_RE.test(title);
    const isMeeting = MEETING_TITLE_RE.test(title);
    if (!isDuty && !isMeeting) continue;
    const list = grouped.get(title) ?? [];
    list.push(e);
    grouped.set(title, list);
  }

  for (const [title, entries] of grouped.entries()) {
    const category: MatterCategory = DUTY_TITLE_RE.test(title) ? "duty" : "project";
    const id = cardId(`tt:${title}`);
    const schedules: MatterScheduleSlot[] = dedupeSlots(
      entries.map((e) => ({
        weekday: e.weekday,
        ...(e.start ? { startHm: e.start } : {}),
        ...(e.end ? { endHm: e.end } : {}),
        ...(e.start ? { period: slotPeriod(e.start) } : {}),
      })),
    );
    const rawPlaces: string[] = [];
    const rawPeople: string[] = [];
    for (const e of entries) {
      if (e.place?.trim()) {
        rawPlaces.push(e.place.trim());
        const core = buildingCore(e.place);
        if (core && core !== e.place.trim()) rawPlaces.push(core);
      }
      if (e.teacher?.trim()) rawPeople.push(e.teacher.trim());
    }
    for (const m of title.matchAll(ROLE_WORD_RE)) rawPeople.push(m[0]);
    const defaultAliases = category === "duty" ? ["值班", "坐班", title] : ["开会", "例会", title];

    const existing = findExisting(id, title);
    if (existing) {
      if (existing.source === "user") continue;
      existing.schedules = dedupeSlots([...existing.schedules, ...schedules]);
      existing.places = uniq([...existing.places, ...rawPlaces], 6);
      existing.people = uniq([...existing.people, ...rawPeople], 8);
      existing.aliases = uniq([...existing.aliases, ...defaultAliases], 8);
      existing.updatedAt = now;
    } else {
      out.push({
        id,
        name: title,
        category,
        aliases: uniq(defaultAliases, 8),
        schedules,
        places: uniq(rawPlaces, 6),
        people: uniq(rawPeople, 8),
        responsibilities: [],
        outcomes: [],
        source: "timetable_seed",
        evidence: [`周期表固定排班（${schedules.length} 个时段）`],
        confidence: 0.85,
        updatedAt: now,
      });
    }
  }

  const threads = groupIntoThreads(input.observedSignals ?? []);
  const cardAnchorTerms = (c: MatterCard): string[] => {
    const nameCore = c.name.replace(/（[^）]*）|\([^)]*\)/g, "").trim();
    const places = c.places.map(buildingCore).filter((p) => p.length >= 2);
    const people = c.people.filter((p) => p.length >= 2 && !/^(?:同学|老师)$/.test(p));
    return uniq([nameCore, ...places, ...people], 12);
  };

  for (const card of out) {
    if (card.source === "user") continue;
    const cores = card.places.map(buildingCore).filter((p) => p.length >= 2);
    const cardNameCore = card.name.replace(/（[^）]*）|\([^)]*\)/g, "").trim();
    const rivalAnchors = out
      .filter((other) => other.id !== card.id)
      .flatMap((other) => cardAnchorTerms(other))
      .filter((term) => !cardAnchorTerms(card).includes(term));

    const matchedThreads = threads.filter((th) => {
      const mentionsName = cardNameCore.length >= 2 && th.text.includes(cardNameCore);
      const mentionsPlace = cores.some((p) => th.text.includes(p));
      const mentionsPerson = card.people.some((p) => p.length >= 2 && !/^(?:同学|老师)$/.test(p) && th.text.includes(p));
      const mentionsAlias = card.aliases.some((a) => a.length >= 2 && a !== "去工位" && th.text.includes(a));
      return mentionsName || (mentionsAlias && (mentionsPlace || mentionsPerson));
    });
    if (!matchedThreads.length) continue;

    for (const th of matchedThreads) {
      const mentionsRival = rivalAnchors.some((ra) => th.text.includes(ra));
      const cleanText = mentionsRival
        ? th.text
            .split(/\n+/)
            .filter((ln) => !rivalAnchors.some((ra) => ln.includes(ra)))
            .join("\n")
        : th.text;
      if (!cleanText.trim()) continue;
      const h = harvestFacetsFromText(cleanText, card.category);
      card.aliases = uniq([...card.aliases.filter((a) => a !== "去工位"), ...h.aliases], 8);
      const safePeople = h.people.filter((p) => !(card.name.includes("导员") && /^(?:师兄|师姐|课题组)$/.test(p)));
      card.people = uniq([...card.people, ...safePeople], 8);
      card.responsibilities = uniq([...card.responsibilities, ...h.responsibilities], 10);
      if (!mentionsRival) {
        card.outcomes = uniq([...card.outcomes, ...h.outcomes], 8);
      }
    }
    card.evidence = uniq([...card.evidence, `跨源线程印证 ${matchedThreads.length} 段`], 6);
    card.confidence = Math.min(0.95, Math.max(card.confidence, 0.82 + Math.min(0.12, matchedThreads.length * 0.03)));
    card.updatedAt = now;
  }

  const WORKSTATION_CUES = [
    {
      key: "workstation_duty",
      defaultName: "课题组工位值班",
      siteRe: /工位|课题组|实验室/,
      peopleRe: /师兄|师姐|课题组|导师|同门/,
      places: ["工位", "课题组工位"],
      people: ["师兄", "课题组"],
      responsibilities: ["支持师兄工作", "做自己事", "课题组事务"],
    },
  ];

  for (const spec of WORKSTATION_CUES) {
    const alreadyCovered = out.some(
      (c) => c.places.some((p) => spec.siteRe.test(p)) || spec.siteRe.test(c.name),
    );
    if (alreadyCovered) continue;

    const hits = threads.filter((th) => spec.siteRe.test(th.text) && (/(?:值班|坐班|坐着|工位)/.test(th.text) || spec.peopleRe.test(th.text)));
    const hasWorkPlace = (input.semanticPlaces ?? []).some((p) => p.category === "work" && spec.siteRe.test(p.label));
    if (hits.length >= 2 || (hits.length >= 1 && hasWorkPlace)) {
      const id = cardId(`auto:${spec.key}`);
      const extraResp: string[] = [];
      const extraPeople: string[] = [...spec.people];
      for (const th of hits) {
        const h = harvestFacetsFromText(th.text, "work");
        extraResp.push(...h.responsibilities);
        for (const p of h.people) if (spec.peopleRe.test(p)) extraPeople.push(p);
      }
      out.push({
        id,
        name: spec.defaultName,
        category: "work",
        aliases: ["值班", "坐班"],
        schedules: [{ flexible: true }],
        places: uniq(spec.places, 6),
        people: uniq(extraPeople, 8),
        responsibilities: uniq([...spec.responsibilities, ...extraResp], 10),
        outcomes: [],
        source: "auto_learned",
        evidence: [`跨源见闻独立场所聚类（${hits.length} 段，与固定排班隔离）`],
        confidence: 0.72,
        updatedAt: now,
      });
    }
  }

  return out
    .sort((a, b) => (b.source === "user" ? 1 : 0) - (a.source === "user" ? 1 : 0) || b.confidence - a.confidence || b.updatedAt - a.updatedAt)
    .slice(0, 40);
}
