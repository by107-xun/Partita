import { recordedCallPurpose, type CallPurpose } from "./callPurpose";
import { gameAudioSource, isEntertainmentLivestream } from "./sources";
import fs from "node:fs";
import type { ScreenrecNoteView } from "../../shared/protocol";
import { cnToNum } from "../judge/todoJudge";
import { localJudgeConfig } from "../judge/LocalJudge";
import { ollamaNativeChat } from "../modelRouter";
import { localLongJudge, privateLongJudge } from "../judge/privateLong";
import { reviewSpokenPoints } from "./spokenPoints";
import { nearbySpeech, offlineSpokenTodos, reviewSpokenTodos } from "../goals/spokenTodo";
import { applyFollowups, openItemsFrom } from "../goals/chatFollowup";
import { runFollowupReferee, type RefereeChatFn } from "../goals/followupReferee";
import { CHAT_MODEL, privateJudge, slotChat } from "../llm";
import { privateViaCloudOn, localJudgeOn } from "../localModel";
import { addEpisode, backupMemoryNow, listEpisodes, removeEpisode } from "../memory";
import { unifyNames } from "../nameUnify";
import { peopleAliasTable } from "../people";
import { embedEpisode } from "../memoryVec";
import { ownerMatterText, ownerRelatedPoints } from "../observed/bridge";
import { CHANNELS, channelOfSound } from "../observed/channels";
import { deleteObservedGroup, getObserved, linkEpisode, observedReady, recordObserved } from "../observed/store";
import { ownerAliases } from "../ownerAliases";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { ambientSourceLabel } from "../phone/multiMic";
import { decideCanSend } from "../privacyGate";
import { clients } from "../state/clients";
import { closedWindows, groundPoint, pointOwnerFix, segmentReady, whenNote, windowScene, type Piece } from "./logic";
import { SCENE_LOOKBACK_MS, type Scene } from "../attention/scene";
import { sceneNow } from "../state/attentionNow";
import { gameOverlapRatio } from "../envAwareness";
import { GAME_WINDOW_RATIO, gameWindowPlan } from "../phone/mic";

export function pcGameSkip(ratio: number, scene: string | null, srcKind: string | null, on = process.env.PARTITA_GAME_QUIET_PC !== "0"): boolean {
  if (!on || (srcKind && srcKind !== "other")) return false;
  return gameWindowPlan(ratio, scene, "", true).quiet;
}
import { KIND_LABEL, sourceLabel, type SoundKind } from "./sources";
import { endedMeeting, heardInput, keepGameRange, pendingAudioBefore, screenrecPieces } from "./recorder";
import { addChatTodoOffer, buildOffer, fallbackTitle, offerFor, selfTitle } from "./offers";
import { ownerQuotes } from "./ownerQuotes";
import type { JudgeChat } from "../judge/JudgeChat";
import { considerHelpFrom } from "../goals/eventOffers";
import { goalsForHelp } from "../goals/ownerGoals";
import { openTodos } from "../todos";
import { getAppTimeZone } from "../timezone";

interface Note {
  id: string;
  fromMs: number;
  toMs: number;
  doing: string;
  points: string[];
  dropped: { text: string; why: string }[];
  blocked: boolean;
  episodeId: number | null;
  observedIds?: string[];
  episodeIds?: number[];
  createdAt: string;
  source?: string;
  kind?: SoundKind;
  callPurpose?: CallPurpose;
}

const notesFile = () => dataPath("screenrec-notes.json");
const stateFile = () => dataPath("screenrec-state.json");

function readJson<T>(f: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(f, "utf8")) as T; } catch { return fallback; }
}
const MAX_SCREENREC_NOTES = 800;
function writeJson(f: string, v: unknown): void {
  const payload = f === notesFile() && Array.isArray(v) && v.length > MAX_SCREENREC_NOTES
    ? v.slice(-MAX_SCREENREC_NOTES)
    : v;
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(payload, null, 2), "utf8");
  try {
    fs.renameSync(`${f}.tmp`, f);
  } catch {
    fs.copyFileSync(`${f}.tmp`, f);
    try { fs.rmSync(`${f}.tmp`, { force: true }); } catch {  }
  }
}
const loadNotes = () => readJson<Note[]>(notesFile(), []);

export const SYS = `你在帮主人整理他电脑里放出来的声音的转写（可能是线上会议、视频、网课）。
转写是机器听写的：有错别字、有「呃」「然后」这种口头语，人名常常听错。主人自己说的话一般不在里面。
规矩：
- 只根据转写写。转写里没有的，一个字都不许补；听不出来就不写。
- 人名照转写原样写，不要猜、不要改。
- doing：一句话说这段在干什么，不超过 20 字。
- points：最多 3 条要点，每条不超过 40 字，写具体的事（谁负责什么、什么时候交、定了什么）。
  不要写「讨论了工作」这种空话。没有值得过后记得的（纯音乐、广告、零碎听不懂的）就给空数组。`;

const PHONE_WHO = /^(主人说|旁边有人说|有人说|视频里|课上|会上|像是[^:：]{1,12}说)[:：]\s*/;
const PHONE_SYS = `你在帮主人整理他手机随身录下的身边声音的转写（他自己和身边的人说话，可能在上课、开会、吃饭、路上）。
转写是机器听写的：有错别字、有口头语、有杂音听出来的乱字，人名常常听错。
每句前面标了是谁：（主人自己说）= 声纹认出是他本人；（不是主人）= 身边的人，或者手机 / 电脑 / 电视外放出来的声音；
（不是主人，声音像某某）= 整段声音跟某某的声音像，只是像、没确认 —— 写要点时可以写「像是某某说」，别写成确定是他。
（声音有点像主人，没确认是他）= 可能是他、也可能是旁边的人 —— 写要点时写「像是主人说」，不许写成「主人说」。
规矩：
- 只根据转写写。转写里没有的，一个字都不许补；听不出来就不写。
- 人名照转写原样写，不要猜、不要改。
- ★ 标了（不是主人）的话，绝不许写成主人说的、主人做的、主人推荐的。
- doing：一句话说这段在干什么，不超过 20 字；同样不许把别人 / 视频里的话算到主人头上。
- points：最多 3 条要点，每条不超过 40 字，写具体的事（谁说了什么安排、什么时候、在哪、要带什么、定了什么）。
  每条开头写清是谁：「主人说：」/「旁边有人说：」/「视频里：」（听着像解说、台词、网课、直播、广告的，算视频里）。
  可以按主题概括清楚的注意事项。广播叫号、广告、反复但不连贯的听写不写入要点。混合窗口只保留能从连续原话讲清楚的事实，无可靠信息就给空数组。`;

const PHONE_SCENE_NOTE: Record<string, string> = {
  上课: "\n这段录音时他正在上课：场合只供参考。原话确实在讲课才写「课上：」。",
  开会: "\n这段录音时他正在开会：场合只供参考。原话确实在讨论会议事项才写「会上：」。",
};

const KIND_GUIDE: Record<SoundKind, string> = {
  meeting: "这段来自会议。points 优先写：派给谁的活、什么时候交、定下来的决定。",
  call: "这段来自通话或语音消息。points 写对方说了什么要紧的事。",
  video: "这段来自视频或直播。points 写这段内容讲了什么、有什么有用的信息，最多 2 条；不要写成「谁负责什么」。",
  music: "",
  browser: "这段来自浏览器，不确定是会议还是视频：只照原样概括，不要往会议上套。",
  other: "这段来自别的程序，不确定是什么：只照原样概括。",
};

const SCHEMA = {
  type: "object",
  properties: {
    doing: { type: "string" },
    points: { type: "array", items: { type: "string" }, maxItems: 3 },
  },
  required: ["doing", "points"],
};

export function extractorBlocked(): string {
  if (!localJudgeOn() && !privateViaCloudOn()) return "本机模型没开（⚙️设置里打开），开了才会整理 —— 这些内容不发到云端";
  return "";
}

export async function askModel(text: string, fromMs: number, src: { label: string; kind: SoundKind } | null, sys = SYS): Promise<{ doing: string; points: string[] }> {
  if (!privateViaCloudOn()) return askLocal(text, fromMs, src, sys);
  try { return await askCloudText(text, fromMs, src, sys); }
  catch (e) { if (localJudgeOn()) return askLocal(text, fromMs, src, sys); throw e; }
}

async function askCloudText(text: string, fromMs: number, src: { label: string; kind: SoundKind } | null, sys: string): Promise<{ doing: string; points: string[] }> {
  const r = await slotChat("extract", {
    model: CHAT_MODEL, temperature: 0, max_tokens: 400, response_format: { type: "json_object" },
    messages: [
      { role: "system", content: `${src ? `${sys}\n- ${KIND_GUIDE[src.kind]}` : sys}\n只输出 JSON：{"doing":"…","points":["…"]}` },
      { role: "user", content: `${src ? `声音来源：${src.label}（${KIND_LABEL[src.kind]}）\n` : ""}${new Date(fromMs).toLocaleTimeString("zh-CN", { timeZone: getAppTimeZone(), hour12: false })} 起的转写：\n${text}` },
    ],
  });
  const raw = String(r.choices?.[0]?.message?.content ?? "{}");
  const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1) || "{}") as { doing?: unknown; points?: unknown };
  const clip = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");
  return {
    doing: clip(j.doing, 30),
    points: Array.isArray(j.points) ? j.points.map((p) => clip(p, 60)).filter(Boolean).slice(0, 3) : [],
  };
}

async function askLocal(text: string, fromMs: number, src: { label: string; kind: SoundKind } | null, sys: string): Promise<{ doing: string; points: string[] }> {
  const raw = await ollamaNativeChat({
    slot: "extract",
    localOnly: true,
    format: SCHEMA,
    temperature: 0,
    maxTokens: 400,
    timeoutMs: 60_000,
    messages: [
      { role: "system", content: src ? `${sys}\n- ${KIND_GUIDE[src.kind]}` : sys },
      { role: "user", content: `${src ? `声音来源：${src.label}（${KIND_LABEL[src.kind]}）\n` : ""}${new Date(fromMs).toLocaleTimeString("zh-CN", { timeZone: getAppTimeZone(), hour12: false })} 起的转写：\n${text}` },
    ],
  });
  const j = JSON.parse(raw || "{}") as { doing?: unknown; points?: unknown };
  const clip = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");
  return {
    doing: clip(j.doing, 30),
    points: Array.isArray(j.points) ? j.points.map((p) => clip(p, 60)).filter(Boolean).slice(0, 3) : [],
  };
}

let onChange: (() => void) | null = null;

async function extractWindow(w: Piece[], phone = false, phoneSourceLabel?: string, extraSys = ""): Promise<Note | null> {
  const fromMs = w[0].atMs, toMs = w[w.length - 1].atMs;
  const source = w.map((p) => (p.self ? `（主人自己说）${p.text}` : phone && p.likeSelf ? `（声音有点像主人，没确认是他）${p.text}` : phone ? `（不是主人${p.who ? `，声音像${p.who}` : ""}）${p.text}` : p.text)).join("\n");
  const s = phone ? undefined : (w.find((p) => !p.self) ?? w[0]).source;
  const kind = (s && s.kind in KIND_LABEL ? s.kind : "other") as SoundKind;
  const src = s ? { label: sourceLabel({ app: s.app, title: s.title, kind }), kind } : null;
  if (src?.kind === "music") return null;
  if (!phone && !s?.withMeeting && process.env.PARTITA_LIVESTREAM_QUIET !== "0" && isEntertainmentLivestream(s)) {
    console.log(`[录屏·抽取] 娱乐/赛事直播音频（${src?.label ?? "直播间"}，${w.length} 句），自动降噪跳过`);
    return null;
  }
  const gameRatio = phone ? 0 : gameOverlapRatio(fromMs, toMs);
  const callPurpose = kind === "call" ? recordedCallPurpose(s?.callPurpose, source, s?.gaming === true || gameRatio >= GAME_WINDOW_RATIO) : undefined;
  let gameLife = false;
  const sceneAtEnd = windowScene(sceneNow(), toMs, SCENE_LOOKBACK_MS);
  const gameCall = callPurpose === "game" && process.env.PARTITA_GAME_QUIET_PC !== "0";
  if (!phone && (gameCall || pcGameSkip(gameRatio, sceneAtEnd, s?.withMeeting ? "meeting" : src?.kind ?? null))) {
    if (process.env.PARTITA_GAME_LIFE_PC === "0") {
      console.log(`[录屏·抽取] 打游戏时电脑放出来的声音（${src?.label ?? "未知来源"}，${w.length} 句），不整理进见闻`);
      return null;
    }
    console.log(`[录屏·抽取] 打游戏时电脑放出来的声音（${src?.label ?? "未知来源"}，${w.length} 句）→ 只挑现实生活里的事`);
    extraSys += GAMING_PC_NOTE;
    gameLife = true;
  }
  const scene = phone ? sceneAtEnd : null;
  const got = await askModel(source, fromMs, src, phone ? PHONE_SYS + (scene ? PHONE_SCENE_NOTE[scene] : "") + extraSys : SYS + extraSys);
  const grounded: string[] = [], dropped: Note["dropped"] = [];
  for (const raw of got.points) {
    const p0 = raw.replace(/[。；;，,\s]+$/, "");
    const p = phone ? pointOwnerFix(p0, w, scene) : gameLife ? p0.replace(GAME_WHO, "") : p0;
    const g = groundPoint(phone ? p.replace(PHONE_WHO, "") : p, source, cnToNum);
    if (g.ok) grounded.push(p); else dropped.push({ text: p, why: g.why });
  }
  for (const d of dropped) console.log(`[录屏·抽取] 丢掉一条对不上原文的要点（${d.why}）`);
  const points = phone ? (await reviewSpokenPoints(privateLongJudge, grounded, w.map(p => p.text).join("\n"))).map(row => row.point)
    : gameLife ? await reviewGamePoints(privateLongJudge, grounded, source)
    : grounded;
  if (!points.length) return null;

  const doing = got.doing && groundPoint(got.doing, source, cnToNum, 0).ok ? got.doing.replace(/[。\s]+$/, "") : "";
  const micLabel = phone ? (phoneSourceLabel || ambientSourceLabel(w)) : "";
  const gameLabel = gameCall ? `游戏通话·${src?.label}` : gameAudioSource(s) ? `开黑语音·${src?.label}` : "游戏期间·未确认音源";
  const content = `${phone ? `[${micLabel}] ` : gameLife ? `[${gameLabel}] ` : src ? `[${KIND_LABEL[src.kind]}·${src.label}] ` : ""}${doing ? `${doing}：` : ""}${points.join("；")}`;
  const priv = await decideCanSend(privateJudge, content, privacyOn());
  const id = `${fromMs}`;
  let observedIds: string[] = [];
  const episodeIds: number[] = [];
  if (priv.send && observedReady() && phone) {
    observedIds = recordObserved({ channel: "recording", points, sourceLabel: micLabel, doing, fromMs, toMs, groupId: `phone-mic:${id}` });
  } else if (priv.send && observedReady()) {
    const channel = gameLife ? "ambient" : channelOfSound(src?.kind, callPurpose);
    observedIds = recordObserved({ channel, points, sourceLabel: gameLife ? gameLabel : src?.label, doing, fromMs, toMs, groupId: id });
    if (gameLife && observedIds.length) keepGameRange(fromMs, toMs);
    if (observedIds.length && (channel === "meeting" || channel === "media")) {
      void considerHelpFrom(
        {
          groupId: id,
          from: `${CHANNELS[channel].label}${src ? `·${src.label}` : ""}`,
          doing,
          points,
          ...(channel === "meeting" ? { todos: true, atMs: fromMs, inClass: true } : {}),
        },
        goalsForHelp(openTodos()),
      );
    }
    const spec = CHANNELS[channel];
    const related = channel === "ambient" ? [] : ownerRelatedPoints(points, w, ownerAliases().map((a) => a.alias));
    for (const r of related) {
      const oid = observedIds[points.indexOf(r.point)];
      if (oid && getObserved(oid)?.episodeId != null) continue;
      const ep = addEpisode(ownerMatterText(`${spec.label}${src ? `·${src.label}` : ""}`, doing, r), {
        kind: "他的事", type: spec.label, basis: "said", entities: OWNER_MATTER_HINT, importance: Math.min(5, spec.importance + 1),
        happened_at: new Date(fromMs).toISOString(),
        time_note: whenNote(fromMs),
      });
      embedEpisode(ep);
      if (!ep) continue;
      episodeIds.push(ep.id);
      if (oid) linkEpisode(oid, ep.id);
    }
    if (episodeIds.length) console.log(`[录屏·抽取] 其中 ${episodeIds.length} 条跟主人有关，也记进了经历`);
  } else if (priv.send) {
    console.log("[录屏·抽取] 见闻库没打开，这条笔记只留在本机");
  } else {
    console.log(`[录屏·抽取] 隐私闸拦下一条笔记（${priv.why}），只留在本机、不进记忆`);
  }
  return {
    id, fromMs, toMs, doing, points, dropped, ...(src ? { source: src.label, kind: src.kind } : {}), ...(callPurpose ? { callPurpose } : {}),
    blocked: !priv.send, episodeId: null, observedIds, episodeIds, createdAt: new Date().toISOString(),
  };
}

export const GAMING_PC_NOTE = `
★ 这段是他打游戏时电脑里放出来的声音（多半是队友的开黑语音，也夹着游戏音效和他自己的话，没先筛过）。游戏里的事一律不记：对局、角色、战术、操作、输赢、谁打得好坏、段位装备都不算；
只记现实生活里的事（谁要去哪、工作学习、项目和比赛奖项、计划安排、家里人和朋友的近况、身体、钱和东西）。
语气粗、骂骂咧咧的话里照样可能夹着真事，别因为语气就丢掉（是不是玩笑后面还会单独再判一遍）；拿不准是游戏里还是现实的，就不记；一条都没有就返回空的要点。`;
export const GAME_WHO = /^(?:(?:队友|说话人|有人|对方)(?:说|提到|讲到|聊到)?[：:，,]?|(?:提到|讲到|聊到)[：:，,]?|说[：:])\s*/;

export async function reviewGamePoints(judge: JudgeChat, points: readonly string[], source: string): Promise<string[]> {
  if (!points.length) return [];
  try {
    const raw = await judge({
      system: "你在复核从开黑语音里挑出来的要点。原文是几个人边打游戏边说的话，很多是骂人、互损、调侃、开玩笑、夸张。"
        + "逐条判断：这条要点在原文里是不是说话的人【认真】说的、现实中真的事（比如他自己真要去哪、真要做什么、家里真发生了什么、真定了什么安排）。"
        + "以下都删掉：游戏里的事；开玩笑、调侃、夸张、起外号、拿别人打趣（说别人在干什么、是什么，听着像在损人或逗乐）；听不清、前后接不上的。"
        + "语气粗不等于开玩笑：一边骂一边认真说自己的安排，照样留。拿不准就删。输出 JSON {\"kept\":[编号, ...]}，编号从 0 开始，可以为空。",
      user: JSON.stringify({ source, points }), json: true, temperature: 0, maxTokens: 120,
    });
    const kept = (JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { kept?: unknown }).kept;
    if (!Array.isArray(kept)) return [];
    const idx = new Set(kept.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < points.length));
    const out = points.filter((_, i) => idx.has(i));
    if (out.length < points.length) console.log(`[录屏·抽取] 开黑语音复核：${points.length} 条里 ${points.length - out.length} 条像游戏 / 玩笑，去掉`);
    return out;
  } catch (e) {
    console.warn("[录屏·抽取] 开黑语音复核出错，这片宁可不记：", e instanceof Error ? e.message : e);
    return [];
  }
}

export const GAMING_LIFE_NOTE = `
★ 这几句是他边打游戏边说的（明显的报点、骂人已经先去掉了）。游戏里的事一律不记：对局、角色、战术、操作、输赢、队友表现、段位装备都不算；
只记现实生活里的事（家里人和朋友的近况、学业工作、计划安排、身体、钱和东西、出行）。拿不准是游戏里还是现实的，就不记；一条都没有就返回空的要点。`;

export async function extractPhoneMicWindow(w: Piece[], sourceLabel?: string, opts?: { gaming?: boolean }): Promise<{ points: string[]; doing: string; blocked: boolean } | null> {
  const blocked = extractorBlocked();
  if (blocked) throw new Error(blocked);
  const n = await extractWindow(w, true, sourceLabel, opts?.gaming ? GAMING_LIFE_NOTE : "");
  return n ? { points: n.points, doing: n.doing, blocked: n.blocked } : null;
}

const LOCAL_TODO_SYS = `你是本机待办抽取器。下面是随身听（会议或日常对话）的本机听写记录，只在本机处理。
请只找出**明确需要主人去做/跟进/提交，或主人已答应要办，或对全体参会人布置且有具体行动项或截止时间的待办**。
要求：
1. 只返回 JSON：{"todos":[{"what":"20字以内的具体待办","quote":"原文中真实出现的连续原句片段（至少6个字）","when":"原文提到的时间/截止（没有就留空字符串）"}]}
2. 没有明确待办就返回 {"todos":[]}，宁缺毋滥，绝不编造。
3. 别人自己的杂事、闲聊猜测不算待办。`;

const stripPunc = (s: string) => s.replace(/[\s，。、！？,.!?：:；;“”"「」…—\-]/g, "");

export async function extractLocalPhoneTodos(
  w: readonly Piece[],
  scene: Scene | null,
  deps?: { judge?: JudgeChat; names?: readonly string[]; useModel?: boolean; onUnavailable?: () => void },
): Promise<{ what: string; quote: string; mine: boolean; when?: string; atMs: number }[]> {
  if (!w.length) return [];
  const names = deps?.names ?? ownerAliases().map((a) => a.alias);
  const picks: { what: string; quote: string; mine: boolean; when?: string; atMs: number }[] = [];
  const seenQuotes: string[] = [];
  const dupQuote = (q: string) => {
    const b = stripPunc(q);
    return b.length < 6 || seenQuotes.some((x) => x.includes(b) || b.includes(x));
  };

  const quotes = ownerQuotes(w.map((p) => ({ atMs: p.atMs, text: p.text, self: !!p.self })), names);
  const offline = () => offlineSpokenTodos(w, names).map(q => ({ what: q.what, quote: q.quote, mine: true, atMs: q.atMs }));
  const unavailable = () => { deps?.onUnavailable?.(); return offline(); };
  if (!(deps?.useModel ?? localJudgeOn())) return unavailable();
  for (const q of quotes) {
    const title = q.why === "self" ? selfTitle(q) : fallbackTitle(q, names);
    if (!title || dupQuote(q.text)) continue;
    seenQuotes.push(stripPunc(q.text));
    picks.push({ what: title, quote: q.text, mine: true, atMs: q.atMs });
  }

  const judge = deps?.judge ?? localLongJudge;
  const tagged = w.map((p) => `${p.self ? "我（主人自己）" : p.who ? `旁边（${p.who}）` : "旁边"}：${p.text.trim()}`).join("\n");
  const rawPool = stripPunc(w.map((p) => p.text).join(""));
  try {
    const hint = scene === "开会" ? "（当前处于开会场景）\n" : "";
    const out = await judge({ system: LOCAL_TODO_SYS, user: `${hint}${tagged}`, maxTokens: 420, json: true });
    const parsed = JSON.parse(out.replace(/^```json\s*|\s*```$/g, "").trim()) as { todos?: unknown[] };
    for (const item of Array.isArray(parsed.todos) ? parsed.todos : []) {
      if (!item || typeof item !== "object") continue;
      const o = item as { what?: unknown; quote?: unknown; when?: unknown };
      const what = String(o.what ?? "").trim().slice(0, 48);
      const quote = String(o.quote ?? "").trim().slice(0, 180);
      const when = String(o.when ?? "").trim().slice(0, 32);
      const flatQ = stripPunc(quote);
      if (!what || flatQ.length < 6 || !rawPool.includes(flatQ) || dupQuote(quote)) continue;
      const matched = w.find((p) => stripPunc(p.text).includes(flatQ.slice(0, Math.min(flatQ.length, 10))));
      seenQuotes.push(flatQ);
      picks.push({ what, quote, mine: true, ...(when ? { when } : {}), atMs: matched?.atMs ?? w[0].atMs });
    }
  } catch { return unavailable(); }
  return (await reviewSpokenTodos(judge, picks, p => nearbySpeech(w, p.atMs, p.quote)).catch(unavailable)).slice(0, 6);
}

export function resolveAmbientTodoSourceName(scene: string | null | undefined, deviceLabel?: string): string {
  if (scene === "开会") return "线下会议·随身听";
  const lbl = (deviceLabel || "").trim();
  if (lbl === "电脑麦克风" || lbl === "手表麦克风" || lbl === "随身麦克风" || lbl === "随身实时麦") {
    return lbl;
  }
  return "手机随身听";
}

export async function offerOfflinePhoneWindow(w: readonly Piece[], deviceLabel?: string): Promise<void> {
  if (!w.length) return;
  const picks = await extractLocalPhoneTodos(w, null, { useModel: false });
  const sourceName = resolveAmbientTodoSourceName(null, deviceLabel);
  if (picks.length && addChatTodoOffer(`${sourceName}（本机）`, picks, w[0].atMs)) onOffer?.();
}

let prevPhoneCtx: { atMs: number; lines: string[] } = { atMs: 0, lines: [] };

export async function considerPhoneWindow(w: readonly Piece[], deviceLabel?: string): Promise<void> {
  if (!w.length) return;
  const lines = w.map((p) => `${p.self ? "我（主人自己）" : p.likeSelf ? "旁边的人（声音有点像我，没确认是我）" : p.who ? `旁边的人（声音像${p.who}）` : "旁边的人"}：${p.text.trim()}`);
  const before = w[0].atMs - prevPhoneCtx.atMs <= 10 * 60_000 ? prevPhoneCtx.lines : [];
  prevPhoneCtx = { atMs: w[w.length - 1].atMs, lines: lines.slice(-6) };
  const present = [...new Set(w.map((p) => p.who).filter((x): x is string => !!x && !!x.trim()))].slice(0, 6);
  const scene = windowScene(sceneNow(), w[w.length - 1].atMs, SCENE_LOOKBACK_MS);
  const sourceName = resolveAmbientTodoSourceName(scene, deviceLabel);
  const priv = await decideCanSend(privateJudge, lines.join("\n"), privacyOn());
  if (!priv.send) {
    console.log(`[手机·随身听] 隐私闸拦下，改走本机模型抽待办（${priv.why}）`);
    const localSource = `${sourceName}（本机）`;
    if (localJudgeOn()) {
      try {
        const nowMs = Math.max(Date.now(), w[w.length - 1].atMs);
        const open = openItemsFrom(localSource, nowMs, lines.join("\n"), [...before, ...lines]);
        if (open.length) {
          const localChat: RefereeChatFn = (_slot, messages, maxTokens) => localLongJudge({
            system: messages.find((m) => m.role === "system")?.content ?? "",
            user: messages.find((m) => m.role === "user")?.content ?? "",
            maxTokens,
            temperature: 0,
            json: true,
          });
          const refRes = await runFollowupReferee({
            from: localSource,
            points: lines,
            pointTimes: w.map((p) => p.atMs),
            before,
            items: open,
            saidAt: w[w.length - 1].atMs,
            now: nowMs,
            chat: localChat,
          });
          if (refRes.followups.length) applyFollowups(refRes.followups, localSource);
        }
      } catch {  }
    }
    let deferred = false;
    const localPicks = await extractLocalPhoneTodos(w, scene, { onUnavailable: () => { deferred = true; } });
    if (localPicks.length) {
      const added = addChatTodoOffer(localSource, localPicks, w[0].atMs, false, undefined, present);
      if (added) {
        console.log(`[待办·随身听本机] 从「${sourceName}」里抽出 ${localPicks.length} 件待办候选（仅本机未上云）：${localPicks.map((p) => p.what).join("；")}`);
        onOffer?.();
      }
    }
    if (deferred && localJudgeOn()) throw new Error("本机待办核对不可用，明确交代已按原话处理");
    return;
  }
  await considerHelpFrom({
    groupId: `phone-mic:${w[0].atMs}`,
    from: sourceName,
    doing: scene === "开会" ? "线下开会" : "",
    points: lines,
    before,
    todos: true,
    atMs: w[0].atMs,
    inClass: scene === "上课" || scene === "开会",
    ...(present.length ? { present } : {}),
  }, goalsForHelp(openTodos()));
}

let running = false;

export async function extractTick(nowMs = Date.now()): Promise<void> {
  if (running || extractorBlocked() || (clients.floorProbe?.() ?? "idle") !== "idle") return;
  running = true;
  try {
    const state = readJson<{ doneUntilMs: number }>(stateFile(), { doneUntilMs: 0 });
    const { windows, doneUntilMs } = closedWindows(screenrecPieces(), state.doneUntilMs, nowMs);
    if (doneUntilMs === state.doneUntilMs) return;
    for (const w of windows) {
      const note = await extractWindow(w);
      if (note) {
        writeJson(notesFile(), [...loadNotes(), note]);
        console.log(`[录屏·抽取] 记下一条（${note.points.length} 条要点${note.blocked ? "，被隐私闸拦下只留本机" : note.observedIds?.length ? "，进了见闻库" : ""}）`);
      }
      writeJson(stateFile(), { doneUntilMs: w[w.length - 1].atMs });
    }
    writeJson(stateFile(), { doneUntilMs });
    onChange?.();
  } catch (e) {
    console.warn("[录屏·抽取] 这一轮没抽成（下次再试）：", e instanceof Error ? e.message : e);
  } finally { running = false; }
}

const OWNER_MATTER_HINT = "派给你的活 跟你有关 你负责";

const SAME_MEETING_GAP_MS = 20 * 60_000;
export function guessLegacyChannel(
  n: { kind?: string; callPurpose?: CallPurpose; doing: string } | undefined, content: string,
  prev: { channel: string; toMs: number } | null, fromMs: number,
): "meeting" | "media" | "ambient" {
  if (n?.kind === "call") return n.callPurpose === "meeting" ? "meeting" : "ambient";
  if (n?.kind) return channelOfSound(n.kind) === "meeting" ? "meeting" : "media";
  if (/会/.test(n?.doing ?? content)) return "meeting";
  if (prev?.channel === "meeting" && fromMs - prev.toMs <= SAME_MEETING_GAP_MS) return "meeting";
  return "media";
}

export function migrateLegacyScreenrecEpisodes(): number {
  if (!observedReady()) return 0;
  const legacy = listEpisodes(5000).filter((e) => e.kind === "录屏")
    .sort((a, b) => (Date.parse(a.happened_at || a.created_at) || 0) - (Date.parse(b.happened_at || b.created_at) || 0));
  if (!legacy.length) return 0;
  const backup = backupMemoryNow("observed-move");
  console.log(`[见闻库] 搬家前备份了经历库：${backup}`);
  const notes = loadNotes();
  const names = [...ownerAliases(), ...peopleAliasTable()];
  const ownerNames = ownerAliases().map((a) => a.alias);
  let prev: { channel: string; toMs: number } | null = null;
  for (const ep of legacy) {
    const n = notes.find((x) => x.episodeId === ep.id);
    const body = ep.content.replace(/^[[^]]*]s*/, "");
    const cut = body.indexOf("：");
    const doing = n?.doing ?? (cut > 0 && cut <= 30 ? body.slice(0, cut) : "");
    const points = n?.points ?? (cut > 0 && cut <= 30 ? body.slice(cut + 1) : body).split("；").map((s) => s.trim()).filter(Boolean);
    const fromMs = n?.fromMs ?? (Date.parse(ep.happened_at || ep.created_at) || Date.now());
    const channel = guessLegacyChannel(n, ep.content, prev, fromMs);
    prev = { channel, toMs: n?.toMs ?? fromMs };
    const groupId = n?.id ?? `ep${ep.id}`;
    const observedIds = recordObserved({ channel, points, sourceLabel: n?.source, doing, fromMs, toMs: n?.toMs ?? fromMs, groupId });
    if (!observedIds.length) continue;
    const unified = points.map((p) => unifyNames(p, names).text);
    const spec = CHANNELS[channel];
    const episodeIds: number[] = [];
    for (const r of ownerRelatedPoints(unified, [], ownerNames)) {
      const e = addEpisode(ownerMatterText(`${spec.label}${n?.source ? `·${n.source}` : ""}`, doing, r), {
        kind: "他的事", type: spec.label, basis: "said", entities: OWNER_MATTER_HINT, importance: Math.min(5, spec.importance + 1),
        happened_at: new Date(fromMs).toISOString(), time_note: ep.time_note || whenNote(fromMs),
      });
      if (!e) continue;
      episodeIds.push(e.id);
      const oid = observedIds[unified.indexOf(r.point)];
      if (oid) linkEpisode(oid, e.id);
    }
    removeEpisode(ep.id);
    if (n) Object.assign(n, { episodeId: null, observedIds, episodeIds });
    console.log(`[见闻库] 搬了经历 #${ep.id} → 见闻 ${observedIds.length} 条（${spec.label}）${episodeIds.length ? `，其中 ${episodeIds.length} 条跟主人有关，留在经历` : ""}`);
  }
  writeJson(notesFile(), notes);
  return legacy.length;
}

export function screenrecNotesView(): ScreenrecNoteView[] {
  return loadNotes().slice().reverse().map((n) => ({
    id: n.id,
    from: new Date(n.fromMs).toISOString(),
    to: new Date(n.toMs).toISOString(),
    doing: n.doing,
    points: n.points,
    dropped: n.dropped.length,
    blocked: n.blocked,
    inMemory: n.episodeId !== null || (n.observedIds?.length ?? 0) > 0,
    related: n.episodeIds?.length ?? 0,
    source: n.source ? `${n.kind ? `${KIND_LABEL[n.kind]}·` : ""}${n.source}` : "",
  }));
}

export function deleteScreenrecNote(id: string): boolean {
  const notes = loadNotes();
  const n = notes.find((x) => x.id === id);
  if (!n) return false;
  const eps = new Set<number>([...(n.episodeId !== null ? [n.episodeId] : []), ...(n.episodeIds ?? []), ...deleteObservedGroup(n.id)]);
  for (const e of eps) removeEpisode(e);
  writeJson(notesFile(), notes.filter((x) => x.id !== id));
  return eps.size > 0;
}

async function maybeBuildOffer(): Promise<void> {
  const hv = heardInput();
  if (!endedMeeting(hv) || offerFor(hv.since)) return;
  if (!screenrecPointsBetween(hv.since, hv.updatedAt).ready) return;
  try {
    if (await buildOffer({ since: hv.since, until: hv.updatedAt, source: hv.source ?? "" }, screenrecPieces())) onOffer?.();
  } catch (e) { console.warn("[录屏·会后清单] 没整理成（下次再试）：", e instanceof Error ? e.message : e); }
}

let onOffer: (() => void) | null = null;

export function startScreenrecExtract(opts: { onChange: () => void; onOffer?: () => void }): void {
  onChange = opts.onChange;
  onOffer = opts.onOffer ?? null;
  setInterval(() => void extractTick().then(maybeBuildOffer), 60_000).unref?.();
}

export function screenrecPointsBetween(fromMs: number, toMs: number): { ready: boolean; points: string[] } {
  const notes = loadNotes().filter((n) => n.fromMs >= fromMs - 60_000 && n.fromMs <= toMs + 60_000);
  const state = readJson<{ doneUntilMs: number }>(stateFile(), { doneUntilMs: 0 });
  const spoken = screenrecPieces()
    .filter((p) => p.atMs >= fromMs - 60_000 && p.atMs <= toMs + 60_000 && p.text.trim() && !/BGM/i.test(p.event))
    .map((p) => p.atMs);
  return {
    ready: segmentReady({ pendingAudio: pendingAudioBefore(toMs + 60_000), spokenAt: spoken, doneUntilMs: state.doneUntilMs }),
    points: notes.filter((n) => !n.blocked).flatMap((n) => n.points),
  };
}
