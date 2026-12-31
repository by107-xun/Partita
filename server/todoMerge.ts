import fs from "node:fs";
import type { JudgeChat } from "./judge/JudgeChat";
import { privateLongJudge } from "./judge/privateLong";
import { CHAT_MODEL, slotChat } from "./llm";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { addTodo, closeTodo, listTodos, mergeIntoTodo, onTodoClosed, openTodos, type NewTodo, type TodoRow } from "./todos";
import { mailProgress } from "./google/progress";
import { transferTodoTask } from "./appTasks/todoTasks";
import { transferWatchTodo } from "./goals/watch";
import { type ChatPick, type PoolRef, type SameFinder, type TodoForSame, listSame, pickSame, planPicks, richFromNote } from "./todoSame";
import { compactQuoteCore, isScreenshotLikeSource } from "./screenrec/offers";
import { canonicalAppsOf, extractAnchorTokens, isLightweightMiniProgramTodo } from "./wechat/miniProgramMatch";
import { appHm, appMdHm, getAppTimeZone } from "./timezone";
import { DEFAULT_HOUR } from "./judge/todoJudge";

const settingFile = () => dataPath("todo-same.json");
export function todoSameCloud(): boolean {
  if (privacyOn()) return false;
  try { return (JSON.parse(fs.readFileSync(settingFile(), "utf8")) as { cloud?: unknown }).cloud !== false; } catch { return true; }
}
export function todoSameCloudSetting(): boolean {
  try { return (JSON.parse(fs.readFileSync(settingFile(), "utf8")) as { cloud?: unknown }).cloud !== false; } catch { return true; }
}
export function setTodoSameCloud(on: boolean): void {
  try { fs.writeFileSync(settingFile(), JSON.stringify({ cloud: on }), "utf8"); } catch {  }
  console.log(`[待办] 判「是不是同一件事」改成${on ? "走云端（DeepSeek）" : "只走本机"}`);
}

const cloudJudge: JudgeChat = async (req) => {
  const r = await slotChat("social_todo", { model: CHAT_MODEL, temperature: 0, max_tokens: req.maxTokens, response_format: { type: "json_object" }, messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }] });
  return String(r.choices?.[0]?.message?.content ?? "").trim();
};

export const defaultFinder: SameFinder = async (fresh, pool) => {
  if (todoSameCloud()) {
    const r = await listSame(fresh, pool, cloudJudge);
    if (r !== null) return r;
    console.log("[待办] 云端没判成，这条改问本机");
  }
  return pickSame(fresh, pool, privateLongJudge);
};

const comparable = (): TodoRow[] => openTodos(200).filter((t) => t.origin !== "residue");
export const atDefaultHour = (iso: string): boolean => { const t = Date.parse(iso); return Number.isFinite(t) && appHm(t) === DEFAULT_HOUR; };
export const asSame = (t: TodoRow): TodoForSame => {
  const { from, quote, said } = richFromNote(t.originNote);
  return { what: t.what, ...(t.dueAt ? { dueAt: t.dueAt } : {}), ...(from ? { from } : {}), quote, ...(said ? { said } : {}) };
};

export async function addTodoUnlessSame(t: NewTodo, find: SameFinder = defaultFinder): Promise<{ id: number; merged: boolean }> {
  const open = comparable();
  const k = open.length ? await find({ what: t.what, ...(t.dueAt ? { dueAt: t.dueAt } : {}), quote: t.originNote ?? "" }, open.map(asSame)) : -1;
  if (k !== null && k >= 0 && mergeIntoTodo(open[k].id, { note: t.originNote || t.what, ...(t.dueAt ? { dueAt: t.dueAt } : {}) }, `跟新来的「${t.what.slice(0, 24)}」是同一件事`)) {
    return { id: open[k].id, merged: true };
  }
  return { id: addTodo(t), merged: false };
}

const hm = (ms: number) => new Date(ms).toLocaleString("zh-CN", { timeZone: getAppTimeZone(), hour12: false }).slice(0, -3);

export async function keepNewChatPicks<P extends ChatPick>(
  source: string,
  picks: readonly P[],
  atMs: number,
  find: SameFinder = defaultFinder,
  material = "",
  opts: { immediate?: boolean; onDroppedToOffer?: (offerId: number) => void } = {},
): Promise<P[]> {
  const { pendingOffers, upgradePendingOfferItem } = await import("./screenrec/offers");
  const { clockWithoutDay, mentionsClassEnd, GUESSED_NEXT_DAY, dueFromBareClock, dueFromQuote, quoteDayOnly } = await import("./judge/todoJudge");
  const pool: (TodoForSame & { ref: PoolRef })[] = [
    ...comparable().map((t) => ({ ...asSame(t), ref: { kind: "todo" as const, id: t.id } })),
    ...pendingOffers().filter((o) => !o.quiet || o.immediate).flatMap((o) => o.items.map((it, itemIdx) => ({
      what: it.title,
      quote: it.text,
      from: o.source,
      ...(it.atMs ? { said: appMdHm(it.atMs) } : {}),
      ref: { kind: "offer" as const, offerId: o.id, itemIdx },
    }))),
  ].map((x) => (sameChatAs(source, material, x) ? { ...x, sameChat: true } : x));
  const linked = pool.filter((x) => x.sameChat).length;
  if (linked) console.log(`[待办·微信里的] 「${source}」跟挂着的 ${linked} 条出自同一段聊天（截图 / 转发 / 聊天记录各读了一遍），一定拿来比`);
  const now = Date.now();
  const dated = picks.map((p) => {
    const said = p.atMs ?? atMs;
    if (p.dueAt) return { ...p, atMs: said, clock: p.when ? clockWithoutDay(p.when, said) : "" };
    const fromQuote = dueFromQuote(p.quote, said, now);
    const dueAt = fromQuote || (p.when && !mentionsClassEnd(p.quote) ? dueFromQuote(p.when, said, now) : "");
    const guess = dueAt ? "" : dueFromBareClock(p.quote, said, now);
    const clock = clockWithoutDay(fromQuote || !p.when ? p.quote : p.when, said);
    return { ...p, clock, atMs: said, ...(dueAt ? { dueAt, dayOnly: quoteDayOnly(fromQuote ? p.quote : p.when ?? "", said) } : {}), ...(guess ? { guess } : {}) };
  });
  const plan = await planPicks(dated, pool, find, source);
  for (const { pick, id } of plan.toTodo) {
    const { dueAt, dayOnly, clock } = pick;
    const guess = (pick as { guess?: string }).guess;
    const time = dueAt ? { dueAt, dayOnly: !!dayOnly } : guess ? { dueAt: guess, guessed: true } : {};
    const mergedOk = mergeIntoTodo(id, { note: `微信原话（${source}，${hm(pick.atMs)}）：${pick.quote}${guess ? GUESSED_NEXT_DAY : ""}`, ...time, clock, quote: pick.quote, upgradeWhat: pick.what, evidenceAt: pick.atMs }, `跟「${source}」里新说的「${pick.what.slice(0, 24)}」是同一件事`);
    if (mergedOk) {
      void import("./observed/eventCards").then(({ scheduleCardRefineSoon }) => scheduleCardRefineSoon()).catch(() => {});
    }
  }
  for (const { pick, what, offerId, itemIdx } of plan.dropped) {
    if (offerId !== undefined) opts.onDroppedToOffer?.(offerId);
    const upgraded =
      offerId !== undefined && itemIdx !== undefined
        ? upgradePendingOfferItem(offerId, itemIdx, {
            source,
            title: pick.what,
            quote: pick.quote,
            ...(pick.when ? { when: pick.when } : {}),
            ...(pick.dueAt ? { dueAt: pick.dueAt } : {}),
            ...(!opts.immediate ? { promoteFromImmediate: true } : {}),
          })
        : false;
    console.log(`[待办·微信里的] 「${pick.what.slice(0, 24)}」跟还没答的「${what.slice(0, 24)}」是同一件事，不再另问${upgraded ? "（已顺手把待确认卡片细化为最新说法）" : ""}`);
  }
  const merged = picks.length - plan.kept.length - plan.toTodo.length - plan.dropped.length;
  if (merged > 0) console.log(`[待办·微信里的] 「${source}」这批里有 ${merged} 条跟前面的是同一件事，合成一条问`);
  return plan.kept;
}

export async function reconcilePendingMailOffers(
  sourcePrefix: string,
  find: SameFinder = defaultFinder,
): Promise<{ mergedToTodo: number; mergedToOffer: number }> {
  const { pendingOffers, resolveOfferItem, upgradePendingOfferItem } = await import("./screenrec/offers");
  const allPending = pendingOffers();
  const mailOffers = allPending.filter((o) => o.source.startsWith(sourcePrefix) && o.items.length > 0);
  if (!mailOffers.length) return { mergedToTodo: 0, mergedToOffer: 0 };

  const openList = comparable();
  const otherPending = allPending.filter((o) => !o.source.startsWith(sourcePrefix) && (!o.quiet || o.immediate));
  const pool: (TodoForSame & { ref: PoolRef })[] = [
    ...openList.map((t) => ({ ...asSame(t), ref: { kind: "todo" as const, id: t.id } })),
    ...otherPending.flatMap((o) => o.items.map((it, itemIdx) => ({
      what: it.title,
      quote: it.text,
      from: o.source,
      ...(it.atMs ? { said: appMdHm(it.atMs) } : {}),
      ref: { kind: "offer" as const, offerId: o.id, itemIdx },
    }))),
  ];
  if (!pool.length) return { mergedToTodo: 0, mergedToOffer: 0 };

  let mergedToTodo = 0;
  let mergedToOffer = 0;
  for (const o of mailOffers) {
    for (let idx = o.items.length - 1; idx >= 0; idx--) {
      const it = o.items[idx];
      const fresh: TodoForSame = {
        what: it.title,
        quote: it.text,
        from: o.source,
        ...(it.atMs ? { said: appMdHm(it.atMs) } : {}),
        ...(it.dueAt ? { dueAt: it.dueAt } : {}),
      };
      const k = await find(fresh, pool);
      if (k === null || k < 0) continue;
      const hit = pool[k];
      if (hit.ref.kind === "todo") {
        const ok = mergeIntoTodo(
          hit.ref.id,
          {
            note: `邮件原话（${o.source}，${hm(it.atMs)}）：${it.text}`,
            ...(it.dueAt ? { dueAt: it.dueAt } : {}),
            quote: it.text,
            evidenceAt: it.atMs,
          },
          `跟邮件「${it.title.slice(0, 24)}」是同一件事`,
        );
        if (ok) {
          resolveOfferItem(o.id, idx, { drop: `已并入已有待办 #${hit.ref.id}` });
          mergedToTodo++;
        }
      } else if (hit.ref.kind === "offer" && hit.ref.offerId !== undefined && hit.ref.itemIdx !== undefined) {
        upgradePendingOfferItem(hit.ref.offerId, hit.ref.itemIdx, {
          title: it.title,
          quote: it.text,
          ...(it.dueAt ? { dueAt: it.dueAt } : {}),
        });
        resolveOfferItem(o.id, idx, { drop: `已并入其他渠道待确认卡片` });
        mergedToOffer++;
      }
    }
  }
  if (mergedToTodo || mergedToOffer) {
    console.log(`[待办·邮件去重] 「${sourcePrefix.trim()}」合并进已有待办 ${mergedToTodo} 条、并入已有待确认 ${mergedToOffer} 条`);
  }
  return { mergedToTodo, mergedToOffer };
}

const SHOT = /^(?:手机(?:截图|拍的照片|里的文件)?|微信小程序)/;
const flatText = (s: string) => s.replace(/[\s，。,.！？!?、：:「」“”"'（）()…]+/g, "");
export function sameChatAs(source: string, material: string, item: TodoForSame): boolean {
  if (!item.from || !material || item.from === source) return false;
  const hay = flatText(material);
  if (SHOT.test(source) !== SHOT.test(item.from)) {
    const q = flatText(item.quote ?? "");
    if (q.length >= 8 && (hay.includes(q) || hay.includes(q.slice(0, 8)) || hay.includes(q.slice(-8)))) {
      return true;
    }
    const itemBlob = `${item.what ?? ""} ${item.from ?? ""} ${item.quote ?? ""}`;
    const matBlob = `${source} ${material}`;
    const hasMiniCue = isLightweightMiniProgramTodo(item.what ?? "", item.quote ?? "")
      || /\[小程序|微信小程序/.test(itemBlob)
      || /\[小程序|微信小程序/.test(matBlob);
    if (hasMiniCue) {
      const itemGroup = /微信群「([^」]+)」/.exec(item.from ?? "")?.[1]
        || /微信群「([^」]+)」/.exec(source)?.[1]
        || "";
      if (itemGroup && itemGroup.length >= 2 && (material.includes(itemGroup) || itemBlob.includes(itemGroup))) {
        return true;
      }
      const appsA = new Set(canonicalAppsOf(itemBlob));
      const appsB = canonicalAppsOf(matBlob);
      const tokA = extractAnchorTokens(itemBlob);
      const tokB = extractAnchorTokens(matBlob);
      let sharedTok = 0;
      for (const t of tokB) if (tokA.has(t)) sharedTok++;
      if ((appsB.some((a) => appsA.has(a)) && sharedTok >= 1) || sharedTok >= 3) {
        return true;
      }
    }
    return false;
  }
  if (SHOT.test(source) && SHOT.test(item.from)) return false;
  const shotLike = isScreenshotLikeSource(item.from, item.quote ?? "") || isScreenshotLikeSource(source, material);
  const minLen = shotLike ? 8 : 10;
  const hayLower = hay.toLowerCase();
  for (const seg of String(item.quote ?? "").split(/[｜|]/)) {
    const core = compactQuoteCore(seg);
    if (core.length < minLen) continue;
    if (hayLower.includes(core)) return true;
    if (core.length >= 10 && (hayLower.includes(core.slice(0, 10)) || hayLower.includes(core.slice(-10)))) return true;
  }
  return false;
}

const sweptFile = () => dataPath("todo-same-swept.json");
function lastSwept(): number { try { return Number((JSON.parse(fs.readFileSync(sweptFile(), "utf8")) as { id?: unknown }).id) || 0; } catch { return 0; } }

export async function sweepOpenDuplicates(find: SameFinder = defaultFinder): Promise<number> {
  const from = lastSwept();
  const open = comparable().sort((a, b) => a.id - b.id);
  const fresh = open.filter((t) => t.id > from);
  if (!fresh.length) return 0;
  let merged = 0, failed = false;
  const gone = new Set<number>();
  for (const t of fresh) {
    const earlier = open.filter((e) => e.id < t.id && !gone.has(e.id));
    if (!earlier.length) continue;
    const k = await find(asSame(t), earlier.map(asSame));
    if (k === null) { failed = true; continue; }
    if (k < 0) continue;
    const keep = earlier[k];
    if (mergeIntoTodo(keep.id, { note: t.originNote || t.what, ...(t.dueAt ? { dueAt: t.dueAt, dayOnly: atDefaultHour(t.dueAt) } : {}) }, `跟 #${t.id}「${t.what.slice(0, 24)}」是同一件事`)) {
      mailProgress()?.transfer(t.id, keep.id);
      transferWatchTodo(t.id, keep.id);
      transferTodoTask(t.id, keep.id);
      closeTodo(t.id, "dropped", `跟 #${keep.id} 是同一件事，并进那条了`);
      gone.add(t.id);
      merged++;
    }
  }
  if (!failed) {
    try { fs.writeFileSync(sweptFile(), JSON.stringify({ id: Math.max(...open.map((t) => t.id)), at: new Date().toISOString() }), "utf8"); }
    catch {  }
  }
  console.log(`[待办] 扫了一遍挂着的重复：看了 ${fresh.length} 条，并了 ${merged} 条${failed ? "（有的没判成，下次再扫）" : ""}`);
  return merged;
}

export async function sweepDuplicateForTodos(ids: readonly number[], find: SameFinder = defaultFinder): Promise<number> {
  const targetIds = new Set(ids.filter((x) => Number.isInteger(x) && x > 0));
  if (!targetIds.size) return 0;
  const open = comparable().sort((a, b) => a.id - b.id);
  const targets = open.filter((t) => targetIds.has(t.id));
  if (!targets.length) return 0;
  let merged = 0;
  const gone = new Set<number>();
  for (const t of targets) {
    if (gone.has(t.id)) continue;
    const earlier = open.filter((e) => e.id < t.id && !gone.has(e.id));
    if (!earlier.length) continue;
    const k = await find(asSame(t), earlier.map(asSame));
    if (k === null || k < 0) continue;
    const keep = earlier[k];
    if (mergeIntoTodo(keep.id, { note: t.originNote || t.what, ...(t.dueAt ? { dueAt: t.dueAt, dayOnly: atDefaultHour(t.dueAt) } : {}) }, `精炼后识别跟 #${t.id}「${t.what.slice(0, 24)}」是同一件事`)) {
      mailProgress()?.transfer(t.id, keep.id);
      transferWatchTodo(t.id, keep.id);
      transferTodoTask(t.id, keep.id);
      closeTodo(t.id, "dropped", `跟 #${keep.id} 是同一件事，并进那条了`);
      gone.add(t.id);
      merged++;
    }
  }
  if (merged > 0) console.log(`[待办] 精炼后复查重复：合并了 ${merged} 条`);
  return merged;
}

export function startTodoSweep(onChange: () => void): void {
  onTodoClosed(({ id, state }) => {
    if (state !== "done") return;
    const closed = listTodos(500).find((t) => t.id === id);
    if (!closed) return;
    void import("./screenrec/offers").then(({ retireOffersForClosedTodo }) => {
      if (retireOffersForClosedTodo(closed)) onChange();
    }).catch(() => {  });
  });
  const run = () => {
    void sweepOpenDuplicates().then((n) => { if (n) onChange(); }).catch(() => {  });
    void import("./screenrec/offers").then(({ sweepResolvedOffers }) => {
      if (sweepResolvedOffers().dropped) onChange();
    }).catch(() => {  });
    void import("./goals/eventOffers").then(({ sweepDuplicateOpenEventOffers }) => {
      if (sweepDuplicateOpenEventOffers() > 0) onChange();
    }).catch(() => {  });
    void import("./goals/groupPulled").then(async ({ sweepPulledGroups }) => {
      const { liveCardDeps } = await import("./chatCardRun");
      if (await sweepPulledGroups(liveCardDeps().client)) onChange();
    }).catch(() => {  });
  };
  setTimeout(run, 3 * 60_000).unref?.();
  setInterval(run, 60 * 60_000).unref?.();
}
