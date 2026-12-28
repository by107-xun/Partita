import type { LiveStateView, PreparedAnswerView, ServerToClient } from "../../shared/protocol";
import { asrIsEndpoint, asrPartial, asrReset, feedAsrStream, newAsrStream, streamReady } from "../asr-stream";
import { autoAnswerPaused, dismissAutoScene, noteHeardLines, onSceneChange, refreshScene, type Scene } from "../attention/scene";
import { onAmbientSpeechHeard } from "../cameraAmbient";
import { addPrepared } from "../goals/prepared";
import { liveStrictOn } from "../cloudChoices";
import { privateJudge } from "../llm";
import { livePhoneSessions, type PhoneSession } from "../phone/session";
import { privacyOn } from "../privacy";
import { decideCanSend } from "../privacyGate";
import { meetingSceneSourceNow } from "../screenrec/recorder";
import { sceneNow as attentionScene } from "../state/attentionNow";
import { answerLive } from "./answer";
import { LIVE_OFF, type LiveMode, sceneSettled, setManual, shouldTellAutoOn, stepMode } from "./mode";
import { QuestionWatcher, type RecognizerPort } from "./trigger";

export function liveEnabled(): boolean { return process.env.PARTITA_LIVE_ANSWER === "1"; }

type Src = "phone" | "pc";
let mode: LiveMode = LIVE_OFF;
const watchers = new Map<Src, QuestionWatcher>();
let answered = 0;

interface Outputs {
  console?: (msg: ServerToClient) => void;
  bubble?: (text: string) => void;
}
let out: Outputs = {};
export function setLiveOutputs(o: Outputs): void { out = o; }

export function liveView(): LiveStateView {
  return { enabled: liveEnabled(), on: mode.on, by: mode.by, scene: mode.scene, muted: mode.muted, since: mode.since };
}

function toPhones(msg: Parameters<PhoneSession["send"]>[0], only?: PhoneSession): void {
  for (const s of only ? [only] : livePhoneSessions()) { try { s.send(msg); } catch {  } }
}

function announce(hint?: string, only?: PhoneSession): void {
  toPhones({ type: "live_state", on: mode.on, by: mode.by, scene: mode.scene, ...(hint ? { hint } : {}) }, only);
  if (!only) out.console?.({ type: "live_state", payload: liveView() });
}

function resetWatchers(): void { watchers.clear(); }

function sceneNow(now: number): Scene | null {
  return (attentionScene(now) ?? refreshScene(now)).scene;
}

export function liveTick(now = Date.now()): void {
  if (!liveEnabled()) return;
  if (privacyOn()) {
    if (mode.on) { mode = LIVE_OFF; resetWatchers(); announce(); console.log("[实时答题] 隐私模式开了，关掉"); }
    return;
  }
  const was = mode.scene;
  const sc = sceneNow(now);
  const { next, event } = stepMode(mode, mode.on || sceneSettled(attentionScene(now)?.since, now) ? sc : null, now);
  mode = next;
  if (event === "auto_on") {
    answered = 0;
    if (shouldTellAutoOn(attentionScene(now)?.since, now)) {
      const hint = `像在${mode.scene}，我开了实时答题，有人提问我会在手机上给答案；不用就关掉`;
      console.log(`[实时答题] ${hint}`);
      announce(hint);
      out.bubble?.(hint);
    } else {
      console.log(`[实时答题] 重启前就在${mode.scene}，接着开，不再提示`);
      announce();
    }
  } else if (event === "auto_off") {
    resetWatchers();
    const hint = answered ? `${was ?? "这一场"}像是结束了，实时答题关了。刚才答了 ${answered} 题，控制台待办页里都有` : "";
    console.log(`[实时答题] 场合结束，关掉（答了 ${answered} 题）`);
    announce(hint || undefined);
    if (hint) out.bubble?.(hint);
  }
}

export function setLiveByOwner(on: boolean, via: string, now = Date.now()): string {
  if (!liveEnabled()) return "实时答题这个功能还没打开（要在设置里开 PARTITA_LIVE_ANSWER）";
  if (on && privacyOn()) return "隐私模式开着，实时答题开不了";
  const scene = sceneNow(now);
  mode = setManual(mode, on, scene, now);
  if (on) answered = 0;
  else {
    resetWatchers();
    dismissAutoScene(now);
  }
  console.log(`[实时答题] 他${via}${on ? "打开" : "关掉"}了${on ? "" : "（45 分钟内同地点不再按语音/课表自动进课会）"}`);
  announce();
  return on ? "实时答题开了，有人提问我会在手机上给答案" : "实时答题关了，接下来 45 分钟在这个地点不再自动拉起课会";
}

export function liveHello(s: PhoneSession): void {
  if (liveEnabled() && mode.on) announce(undefined, s);
}

function portNow(): RecognizerPort | null {
  if (!streamReady()) return null;
  const st = newAsrStream();
  return { feed: (f) => feedAsrStream(st, f), partial: () => asrPartial(st), endpoint: () => asrIsEndpoint(st), reset: () => asrReset(st) };
}

export function feedLive(src: Src, pcm: Int16Array, now = Date.now()): void {
  if (!liveEnabled() || !mode.on || privacyOn() || (mode.by === "auto" && autoAnswerPaused()) || !pcm.length) return;
  if (src === "pc" && !meetingSceneSourceNow(now)) return;
  let w = watchers.get(src);
  if (!w) {
    const p = portNow();
    if (!p) return;
    w = new QuestionWatcher(p, 16000, (text) => {
      noteHeardLines(src === "phone" ? "实时识别·手机" : "实时识别·电脑", [{ atMs: Date.now(), text }]);
      onAmbientSpeechHeard(text, { source: src === "phone" ? "live_phone" : "live_pc", sceneHint: mode.scene ?? undefined });
    });
    watchers.set(src, w);
  }
  const f = w.feed(pcm);
  if (f) void respond(src, f.tail, f.context, now);
}

async function respond(src: Src, tail: string, context: string, firedAt: number): Promise<void> {
  const since = mode.since;
  const current = () => mode.on && mode.since === since && !privacyOn() && liveEnabled() &&
    (mode.by !== "auto" || (!autoAnswerPaused() && attentionScene(Date.now())?.scene === mode.scene));
  if (!current()) return;
  const scene: Scene = mode.scene ?? (src === "pc" ? "开会" : "上课");
  try {
    const priv = await decideCanSend(privateJudge, `${context}${tail}`, scene === "开会" || liveStrictOn());
    if (!priv.send) { console.log(`[实时答题] 隐私闸拦下这一截，不发出去（${priv.why}）`); return; }
    if (!current()) return;
    const a = await answerLive(tail, context, scene);
    if (!a) return;
    if (!current()) { console.log(`[实时答题] 没答：答出来时已经关了｜「${a.q}」`); return; }
    const item: PreparedAnswerView = addPrepared({ kind: "实时答题", q: a.q, answer: a.a, from: scene, at: Date.now() });
    answered++;
    console.log(`[实时答题] 「${a.q}」→ ${a.a}（停顿后 ${item.at - firedAt} 毫秒）`);
    toPhones({ type: "live_answer", id: item.id, q: a.q, a: a.a, at: item.at });
    out.console?.({ type: "live_answer", payload: item });
    if (src === "pc") out.bubble?.(`${a.q} —— ${a.a}`);
  } catch (e) {
    console.warn("[实时答题] 这一题没答成：", e instanceof Error ? e.message : e);
  }
}

export function handlePhoneLive(s: PhoneSession, m: { type: "live"; on: boolean } | { type: "live_audio" }, body: Buffer): void {
  if (m.type === "live") {
    const text = setLiveByOwner(m.on === true, "在手机上");
    s.send({ type: "answer_result", ok: liveEnabled() && (m.on !== true || mode.on), text });
    return;
  }
  if (body.length < 2) return;
  const copy = Buffer.from(body);
  feedLive("phone", new Int16Array(copy.buffer, copy.byteOffset, copy.byteLength >> 1));
}

let started = false;
export function startLive(): void {
  if (started) return;
  started = true;
  const tick = () => { try { liveTick(); } catch (e) { console.warn("[实时答题] 推开关时出错：", e instanceof Error ? e.message : e); } };
  onSceneChange(tick);
  setInterval(tick, 10_000).unref?.();
}

export function _resetLiveForTest(): void { mode = LIVE_OFF; watchers.clear(); answered = 0; }
