import crypto from "node:crypto";
import fs from "node:fs";
import { CHAT_MODEL, dchat } from "../llm";
import { archiveMessage } from "../consoleActions";
import { phoneBluetoothView } from "../devices/bluetooth";
import { healthContextLine, isLightsOutResting } from "../devices/health";
import { ownerDayBanterCue } from "../ownerDayState";
import { formatUnifiedBriefForProactive, readUnifiedContext } from "../context/contextHub";
import { currentMotion } from "../phone/steps";
import { embedReady, embedText } from "../embed";
import { listEpisodes, profileForPromptRelevant } from "../memory";
import { buildBanterMemeContext } from "../meme";
import { dataPath } from "../paths";
import { listPersonaCards } from "../persona";
import { readNowSnapshot } from "../perception/nowSnapshot";
import { type AmbientDevice, sameSpokenUtterance } from "../phone/multiMic";
import { livePhoneSessions, liveWatchSessions } from "../phone/session";
import { privacyOn } from "../privacy";
import { holdSpeechForFocus } from "../state/attentionNow";
import { clients } from "../state/clients";
import { envState } from "../state/envState";
import { talkToPhone } from "../state/phoneTalk";
import { broadcast } from "../ws/hub";
import { GAME_RECENT_MS } from "../judge/callGate";
import { currentGameVoiceMode } from "../screenrec/recorder";
import {
  BANTER_PRESETS,
  BANTER_STALE_MS,
  BEAT_DEBOUNCE_LIVE_MS,
  BEAT_MAX_HOLD_MS,
  type BanterDraft,
  type BanterHistoryEntry,
  type BanterMode,
  banterTodayCount,
  canEmitBanter,
  canEvaluateBanter,
  decideBanterDelivery,
  parseBanterJson,
} from "./banterTiming";
export type { BanterMode };

export interface AmbientBanterInput {
  atMs: number;
  text: string;
  self?: boolean;
  who?: string;
  speaker?: string;
  device: AmbientDevice;
}

export interface BufferedLine {
  atMs: number;
  text: string;
  self?: boolean;
  who?: string;
  speaker?: string;
  device: AmbientDevice;
}

const BUFFER_MAX = 14;
const BUFFER_KEEP_MS = 2 * 60_000;
const BG_MAX_LINES = 4;
const HISTORY_MAX = 40;
const LIVE_MIN_REACT_MS = 1_400;

export function partitionBanterLines(lines: readonly BufferedLine[], now: number): {
  fresh: BufferedLine[];
  background: BufferedLine[];
  freshChars: number;
} {
  const fresh: BufferedLine[] = [];
  const background: BufferedLine[] = [];
  for (const l of lines) {
    const age = now - l.atMs;
    if (age > BUFFER_KEEP_MS) continue;
    if (age <= BANTER_STALE_MS) fresh.push(l);
    else background.push(l);
  }
  return {
    fresh: fresh.slice(-10),
    background: background.slice(-BG_MAX_LINES),
    freshChars: fresh.reduce((n, l) => n + l.text.length, 0),
  };
}

export function formatBanterLine(l: Readonly<BufferedLine>, now: number): string {
  const sec = Math.max(0, Math.round((now - l.atMs) / 1000));
  const who = l.self
    ? "用户"
    : l.who
      ? `旁边(${l.who})`
      : l.speaker
        ? `旁人(${l.speaker})`
        : "旁人(未分清谁说)";
  return `[${sec}s前 · ${who}] ${l.text}`;
}

export interface BanterSettings {
  mode: BanterMode;
  whisper: boolean;
  respectFocus: boolean;
}

const VALID_MODES = new Set<BanterMode>(["off", "quiet", "normal", "chatty"]);
const settingsFile = () => dataPath("banter-settings.json");
const historyFile = () => dataPath("banter-history.json");

function loadSettings(): BanterSettings {
  const def: BanterSettings = { mode: "normal", whisper: true, respectFocus: true };
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), "utf8")) as Partial<BanterSettings>;
    return {
      mode: raw.mode && VALID_MODES.has(raw.mode) ? raw.mode : def.mode,
      whisper: typeof raw.whisper === "boolean" ? raw.whisper : def.whisper,
      respectFocus: typeof raw.respectFocus === "boolean" ? raw.respectFocus : def.respectFocus,
    };
  } catch { return def; }
}

function saveSettings(s: BanterSettings): void {
  try {
    const f = settingsFile(), tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), "utf8");
    fs.renameSync(tmp, f);
  } catch (e) { console.warn("[随身吐槽] 保存设置失败：", e instanceof Error ? e.message : e); }
}

function loadHistory(): BanterHistoryEntry[] {
  try {
    const arr = JSON.parse(fs.readFileSync(historyFile(), "utf8"));
    if (!Array.isArray(arr)) return [];
    const cutoff = Date.now() - 36 * 3_600_000;
    return arr
      .filter((x): x is BanterHistoryEntry => !!x && typeof x.at === "number" && x.at >= cutoff && (x.spice === 2 || x.spice === 3) && typeof x.text === "string")
      .slice(-HISTORY_MAX);
  } catch { return []; }
}

function saveHistory(list: readonly BanterHistoryEntry[]): void {
  try {
    const f = historyFile(), tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list.slice(-HISTORY_MAX)), "utf8");
    fs.renameSync(tmp, f);
  } catch {  }
}

let settings: BanterSettings = loadSettings();
const buffer: BufferedLine[] = [];
const history: BanterHistoryEntry[] = loadHistory();
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let holdStartAt = 0;
let lastEvalAt = 0;
let evaluating = false;
let latestSourceDevice: AmbientDevice = "live";
let isPetReplying: () => boolean = () => false;
let synthWhisperAudio: ((text: string) => Promise<{ dataB64: string; format: string } | null>) | null = null;

export function setBanterReplyingProbe(fn: () => boolean): void {
  isPetReplying = fn;
}

export function setBanterHooks(hooks: {
  isReplying?: () => boolean;
  synthWhisper?: (text: string) => Promise<{ dataB64: string; format: string } | null>;
}): void {
  if (hooks.isReplying) isPetReplying = hooks.isReplying;
  if (hooks.synthWhisper) synthWhisperAudio = hooks.synthWhisper;
}

export function banterSettings(): BanterSettings {
  return { ...settings };
}

export function setBanterSettings(patch: Partial<BanterSettings>): BanterSettings {
  const next: BanterSettings = {
    mode: patch.mode && VALID_MODES.has(patch.mode) ? patch.mode : settings.mode,
    whisper: typeof patch.whisper === "boolean" ? patch.whisper : settings.whisper,
    respectFocus: typeof patch.respectFocus === "boolean" ? patch.respectFocus : settings.respectFocus,
  };
  settings = next;
  saveSettings(next);
  console.log(`[随身吐槽] 设置更新：档位=${BANTER_PRESETS[next.mode].label}(${next.mode})，耳机耳语=${next.whisper ? "开" : "关"}，专注静音=${next.respectFocus ? "开" : "关"}`);
  return { ...settings };
}

export function banterView(now = Date.now()) {
  const p = BANTER_PRESETS[settings.mode];
  return {
    mode: settings.mode,
    whisper: settings.whisper,
    respectFocus: settings.respectFocus,
    envDisabled: process.env.PARTITA_COMPANION_BANTER === "0",
    todayCount: banterTodayCount(history, now),
    todayLimit: p.budgetDay,
    focusQuietNow: settings.respectFocus && holdSpeechForFocus(now),
  };
}

export function banterEnabled(): boolean {
  return process.env.PARTITA_COMPANION_BANTER !== "0" && settings.mode !== "off";
}

function inGameNow(now: number): boolean {
  return !!envState.envLastGameAt && now - envState.envLastGameAt < GAME_RECENT_MS;
}

export function feedBanterLine(entry: AmbientBanterInput): void {
  if (!banterEnabled() || privacyOn()) return;
  const text = entry.text.trim();
  if (text.replace(/[^\p{L}\p{N}]/gu, "").length < 3) return;
  const now = Date.now();
  const atMs = Number.isFinite(entry.atMs) ? entry.atMs : now;
  if (now - atMs > BANTER_STALE_MS) return;

  for (let i = buffer.length - 1; i >= 0; i--) {
    const prev = buffer[i];
    if (Math.abs(atMs - prev.atMs) > 25_000) continue;
    if (prev.device !== entry.device && sameSpokenUtterance(prev, { atMs, text })) {
      if (text.length > prev.text.length || (entry.self && !prev.self)) {
        buffer[i] = { atMs, text, self: entry.self || prev.self, who: entry.who || prev.who, speaker: entry.speaker || prev.speaker, device: entry.device };
      }
      return;
    }
  }

  buffer.push({ atMs, text, self: entry.self, who: entry.who, speaker: entry.speaker, device: entry.device });
  while (buffer.length > BUFFER_MAX || (buffer.length && now - buffer[0].atMs > BUFFER_KEEP_MS)) {
    buffer.shift();
  }
  latestSourceDevice = entry.device;

  if (entry.device === "watch" || entry.device === "phone") {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    holdStartAt = 0;
    void evaluateBuffer(false);
    return;
  }

  if (!holdStartAt) holdStartAt = now;
  const elapsed = now - holdStartAt;
  const delay = elapsed >= BEAT_MAX_HOLD_MS ? 0 : Math.min(BEAT_DEBOUNCE_LIVE_MS, BEAT_MAX_HOLD_MS - elapsed);
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    holdStartAt = 0;
    void evaluateBuffer(true);
  }, delay);
  debounceTimer.unref?.();
}

function buildPersonaBrief(): string {
  try {
    const { cards, activeId } = listPersonaCards();
    const active = cards.find((c) => c.id === activeId) ?? cards[0];
    const style = (active?.speakingStyle ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    return style ? `说话调调：${style}` : "";
  } catch {
    return "";
  }
}

export function allowBanterDraft(
  draft: Readonly<BanterDraft>,
  fresh: readonly Pick<BufferedLine, "self">[],
): { ok: boolean; why?: string } {
  const ownerSpoke = fresh.some((l) => l.self === true);
  if (!ownerSpoke && (draft.angle === "拆台" || draft.angle === "反差")) {
    return { ok: false, why: `近期旁听中无本人确认发言，拦截「${draft.angle}」防错把旁人当本人吐槽` };
  }
  return { ok: true };
}

function buildBanterSystemPrompt(personaBrief: string): string {
  return `你是跟用户很熟的真人群友/损友，正悄悄旁听日常聊天。绝大多数时候你只是潜水，只有真听见让你下意识「噗嗤」或脱口想接半句的瞬间，才往耳边甩一句大白话。

${personaBrief ? `【额外口吻参考】\n${personaBrief}\n` : ""}
【首要原则：90% 的闲聊直接 PASS！】
普通聊天、没听清的残句、平淡陈述、只是稍微有点意思但不够好笑的话，一律返回 {"pass":true}。宁可一整晚不说话，也绝不为了找存在感硬憋一句评语。

怎么说才像真人朋友（核心！）：
1. **短、糙、直给（4~16 字最佳，绝不超 22 字）**：像熟人随口接的半句微信或耳边嘀咕，不用完整主谓宾，不用起承转合，别加句尾句号。
2. **严禁「AI 脱口秀评论员」公式**：
   - 绝不要先把刚才的话浓缩总结一遍，再接一个比喻或感叹收尾！
   - ❌ 机械味反面教材（严禁这样写）：
     ·「熬夜喝咖啡再喊困，这作息简直比股市还刺激」→ 像在写观察日记+硬造比喻
     ·「为了省两块绕路二十分钟，这精打细算堪比财务总监」→ 烂脱口秀腔
     ·「大家一见面就互骂，这打招呼方式也太硬核了」→ 像局外民俗解说员
   - ✅ 真人朋友正面示例（就学这种自然脱口而出的感觉）：
     ·「昨晚谁说十一点必睡的来着」
     ·「省那两块够买瓶水不」
     ·「上来就互损，真熟啊」
     ·「好家伙，中间两年直接跳过是吧」
     ·「这不纯自己找罪受吗」
3. **严禁舞台动作括号与人设套话**：不准写「（托腮）」「（笑）」「数据流」「赛博空间」；不准说「听起来…」「注意休息」「加油哦」等客服/说教腔。
4. **4 类角度（只选最自然的一个，绝不硬凑）**：
   - 拆台（**仅限明确标着「用户」的话**）：用户自己前后打脸或撞上【用户画像/往事】，轻飘飘戳一句旧账。
   - 洞察：顺着话茬直接吐一句大实话或反问，不解释前提。
   - 护短：用户被坑或吐槽奇葩事时，站在用户这边顺口帮腔一句。
   - 反差（**仅限用户发言时**，绝不报数字）：嘴硬但体征露馅时轻点一句。
5. **严分说话人（绝对红线）**：标着「旁人」或「旁边(某某)」的话**绝不是用户说的**！绝不把旁人说的话扣到用户头上（也别对着旁人的话用「你…」点评用户），也绝不拿【用户画像/往事】去拆旁人的台；不同「旁人」可能是 A 问 B 答，别揉成一人自相矛盾。
6. **热梗克制**：【话里出现的黑话/热梗】或【接梗灵感】确实顺嘴才顺手带一下，不贴合别硬塞，绝不科普词义。
7. 只吐【刚刚 75 秒内】的新鲜话，别翻【更早背景】的旧话，别和【刚才已吐过的槽】撞套路。

只输出一行严格 JSON：
- 不值得说（默认优先）：{"pass":true}
- 真正自然好笑才说：{"pass":false,"spice":2或3,"angle":"拆台|洞察|护短|反差","text":"4到22字的大白话"}
  · spice=2：确实自然、像熟人顺口接的一句
  · spice=3：极罕见的绝杀神接话或精准翻旧账（十次里最多一两次）`;
}

async function deliverBanter(draft: BanterDraft, plan: ReturnType<typeof decideBanterDelivery>, now: number): Promise<void> {
  const id = `banter-${now}-${crypto.randomBytes(3).toString("hex")}`;

  let effectivePhoneChannel = plan.phoneChannel;
  if (effectivePhoneChannel === "whisper") {
    const freshBt = phoneBluetoothView(now, privacyOn());
    if (!freshBt.fresh || !freshBt.audioPrivate || !freshBt.routeVerified) {
      effectivePhoneChannel = "card";
      console.log("[随身吐槽] 发送前复核未确认私密耳机媒体路由，降级为手机静默短卡防外放");
    }
  }
  let whisperAudio: { buf: Buffer; format: string } | null = null;
  if (effectivePhoneChannel === "whisper" && synthWhisperAudio) {
    try {
      const synth = await synthWhisperAudio(draft.text);
      if (synth?.dataB64) {
        whisperAudio = { buf: Buffer.from(synth.dataB64, "base64"), format: synth.format || "audio/mpeg" };
      }
    } catch (e) {
      console.warn("[随身吐槽] 耳语合成失败，降级为静默短卡：", e instanceof Error ? e.message : e);
    }
  }

  const byDevice = new Map<string, typeof livePhoneSessions extends () => readonly (infer T)[] ? T : never>();
  for (const s of livePhoneSessions()) {
    if (s.closed) continue;
    const prev = byDevice.get(s.phone.id);
    if (!prev || (s.via === "lan" && prev.via !== "lan" && now - s.lastSeenAt <= 60_000) || s.lastSeenAt > prev.lastSeenAt) {
      byDevice.set(s.phone.id, s);
    }
  }
  for (const s of byDevice.values()) {
    if (s.deviceKind === "watch") {
      if (!plan.watchCard) continue;
      s.send({ type: "companion_banter", id, text: draft.text, spice: draft.spice, angle: draft.angle, channel: "card", at: now });
      continue;
    }
    if (effectivePhoneChannel === "none") continue;
    if (effectivePhoneChannel === "whisper" && whisperAudio) {
      s.send(
        { type: "companion_banter", id, text: draft.text, spice: draft.spice, angle: draft.angle, channel: "whisper", at: now, format: whisperAudio.format },
        whisperAudio.buf,
      );
    } else {
      s.send({ type: "companion_banter", id, text: draft.text, spice: draft.spice, angle: draft.angle, channel: "card", at: now });
    }
  }

  if (plan.desktopBubble) {
    archiveMessage("idle_thought", draft.text, { meta: { source: "companion_banter", angle: draft.angle, spice: draft.spice } });
    broadcast({ type: "idle_thought", payload: { text: draft.text, emotion: "playful" } });
  }
}

async function evaluateBuffer(isLiveStream: boolean): Promise<void> {
  if (evaluating || !buffer.length) return;
  const now = Date.now();
  const snap = readNowSnapshot(now);
  const latest = buffer[buffer.length - 1];
  const { fresh, background, freshChars } = partitionBanterLines(buffer, now);
  if (!fresh.length) return;

  const mode = settings.mode;
  const focusQuiet = settings.respectFocus && (
    holdSpeechForFocus(now) ||
    snap.allow?.speak === "no"
  );
  const motionNow = currentMotion(now);
  const motionQuiet =
    motionNow === "cycling" ||
    motionNow === "running" ||
    motionNow === "riding" ||
    isLightsOutResting(now, snap.privacyOn);
  const inGame = inGameNow(now);
  const ownerFreshLines = fresh.filter((l) => l.self === true);
  const gameVoice = inGame
    ? currentGameVoiceMode(now, {
        inGame: true,
        recentOwnerText: ownerFreshLines.map((l) => l.text).join(" "),
        recentOwnerUtterances: ownerFreshLines.length,
      })
    : { mode: "none" as const, why: "" };
  const soloGame = gameVoice.mode === "solo_game";

  const gate = canEvaluateBanter({
    now,
    latestAtMs: latest.atMs,
    privacyOn: snap.privacyOn,
    scene: snap.scene?.scene ?? null,
    inGame,
    soloGame,
    busyTalking: talkToPhone(now) || isPetReplying(),
    lastEvalAt,
    history,
    bufferChars: freshChars,
    mode,
    focusQuiet,
    motionQuiet,
  });
  if (!gate.ok) return;

  const bt = phoneBluetoothView(now, snap.privacyOn);
  const quietNow =
    snap.situation?.verdict === "quiet" ||
    snap.situation?.verdict === "hold" ||
    snap.scene?.scene === "开会" ||
    snap.scene?.scene === "上课" ||
    snap.scene?.scene === "考试";
  const allPhones = livePhoneSessions().filter((s) => !s.closed);
  const plan = decideBanterDelivery({
    privacyOn: snap.privacyOn,
    scene: snap.scene?.scene ?? null,
    quietNow,
    audioPrivate: bt.audioPrivate,
    audioRouteVerified: bt.routeVerified,
    hasPhoneOnline: allPhones.some((s) => s.deviceKind !== "watch"),
    hasWatchOnline: liveWatchSessions().length > 0,
    hasPetSocket: !!clients.petSocket,
    activeDevice: snap.activeDevice,
    sourceDevice: latestSourceDevice,
    whisperEnabled: settings.whisper,
    focusQuiet,
  });
  if (!plan.deliver) return;

  evaluating = true;
  lastEvalAt = now;
  const startedAt = Date.now();
  try {
    const ownerSpoke = fresh.some((l) => l.self === true);
    const profileBrief = ownerSpoke
      ? (() => { try { return profileForPromptRelevant(null, 8).slice(0, 480); } catch { return ""; } })()
      : "";
    const recentEps = ownerSpoke
      ? (() => {
          try {
            return listEpisodes(8)
              .filter((e) => e.kind === "互动" && !e.speaker)
              .slice(0, 5)
              .map((e) => `· ${e.content.slice(0, 60)}`)
              .join("\n");
          } catch { return ""; }
        })()
      : "";
    const watchCue = ownerSpoke ? healthContextLine(now, "", snap.privacyOn) : "";
    const dayCue = snap.privacyOn ? "" : ownerDayBanterCue(now);
    const unifiedCue = ownerSpoke && !snap.privacyOn
      ? (() => { try { return formatUnifiedBriefForProactive(readUnifiedContext(now)); } catch { return ""; } })()
      : "";
    const recentBanters = history.slice(-5).map((h) => `· ${h.text}`).join("\n");

    const transcript = fresh.map((l) => formatBanterLine(l, now)).join("\n");
    const bgTranscript = background.length ? background.map((l) => formatBanterLine(l, now)).join("\n") : "";

    const recentLinesText = fresh.slice(-6).map((l) => l.text).join(" ");
    const memeVec = embedReady() ? await embedText(recentLinesText.slice(0, 180)) : null;
    const memeCtx = buildBanterMemeContext(recentLinesText, memeVec, now);

    const soloGameCue = soloGame
      ? `【单人游戏背景】用户此刻正在玩单人游戏${envState.envTitle ? `「${envState.envTitle.slice(0, 30)}」` : ""}，没有在多人语音开黑。如果对话里混有剧情/角色台词，那是游戏内 NPC 配音而非真人朋友；可以像坐在旁边的朋友那样对用户的反应或好玩的情节顺口吐一句短槽，但绝不剧透、不当攻略机器、不刷屏。`
      : "";
    const userPrompt = [
      bgTranscript ? `【更早之前的背景（已超过75秒，仅供理解语境，绝对禁止拿这里面的旧句吐槽）】\n${bgTranscript}` : "",
      `【刚刚（75秒内）旁听到的对话（只能针对这一段里的新鲜话吐一句槽，没有好槽点就 PASS）】\n${transcript}${ownerSpoke ? "" : "\n（重要提醒：上面这段全是旁人说的，没有确认是用户本人说的话——严禁把这些话当成用户说的，严禁吐槽或拆台用户本人；仅当旁人的话本身特别好笑/离谱时用「洞察」轻点一句，否则直接 PASS。）"}`,
      soloGameCue,
      memeCtx,
      profileBrief ? `【用户画像（仅用于拆台/反差「标着用户的话」，绝不套到旁人头上）】\n${profileBrief}` : "",
      recentEps ? `【近期往事（仅限用户本人）】\n${recentEps}` : "",
      watchCue ? `【此刻手表体征背景（绝不报数字）】${watchCue}` : "",
      dayCue ? `【用户今日状态底色（仅作语气与分寸护栏，绝不背行程、不显得监控）】${dayCue}` : "",
      unifiedCue ? `【统一此刻与日程背景（仅作语气与分寸参考，绝不显得监控）】\n${unifiedCue}` : "",
      recentBanters ? `【你刚才已经吐过的槽（绝别重复）】\n${recentBanters}` : "",
    ].filter(Boolean).join("\n\n");

    const resp = await dchat({
      model: CHAT_MODEL,
      temperature: 0.72,
      max_tokens: 100,
      messages: [
        { role: "system", content: buildBanterSystemPrompt(buildPersonaBrief()) },
        { role: "user", content: userPrompt },
      ],
    });
    const raw = resp.choices?.[0]?.message?.content ?? "";
    const draft = parseBanterJson(raw);
    if (!draft) return;

    const attribution = allowBanterDraft(draft, fresh);
    if (!attribution.ok) {
      console.log(`[随身吐槽] 拦截误归属（${attribution.why}）：「${draft.text}」`);
      return;
    }

    const doneNow = Date.now();
    if (doneNow - latest.atMs > BANTER_STALE_MS) return;
    if (privacyOn() || talkToPhone(doneNow) || isPetReplying()) return;
    const emitCheck = canEmitBanter(draft.spice, history, doneNow, settings.mode);
    if (!emitCheck.ok) {
      console.log(`[随身吐槽] 忍住没发（${emitCheck.why}）：「${draft.text}」`);
      return;
    }

    const elapsed = doneNow - startedAt;
    if (isLiveStream && elapsed < LIVE_MIN_REACT_MS) {
      await new Promise((r) => setTimeout(r, LIVE_MIN_REACT_MS - elapsed));
    }
    if (privacyOn() || talkToPhone(Date.now()) || isPetReplying()) return;

    const emitAt = Date.now();
    history.push({ at: emitAt, spice: draft.spice, text: draft.text, angle: draft.angle });
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
    saveHistory(history);

    await deliverBanter(draft, plan, emitAt);
    console.log(`[随身吐槽] 发出（${draft.angle} · spice=${draft.spice} · ${settings.mode} → ${plan.why}）：「${draft.text}」`);
  } catch (e) {
    console.warn("[随身吐槽] 裁判/发送出错（不影响主链路）：", e instanceof Error ? e.message : e);
  } finally {
    evaluating = false;
  }
}

export function banterStatus() {
  return {
    enabled: banterEnabled(),
    buffered: buffer.length,
    recentCount: history.length,
    last: history[history.length - 1] ?? null,
  };
}

export function _resetBanterForTest(): void {
  if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
  buffer.length = 0;
  history.length = 0;
  holdStartAt = 0;
  lastEvalAt = 0;
  evaluating = false;
}
