import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { dataPath } from "../paths";
import { listPersonaCards } from "../persona";
import { privacyOn } from "../privacy";
import { slotChat } from "../modelRouter";
import type { RichBubbleCard } from "../../shared/protocol";

export interface StageCastMember {
  id: string;
  name: string;
  side: "left" | "right";
  styleHint?: string;
}

export interface StageScriptLine {
  speakerId: string;
  speakerName: string;
  side: "left" | "right";
  emotion: "happy" | "curious" | "surprised" | "shy" | "angry" | "neutral";
  text: string;
  delayMs: number;
}

export interface MultiPersonaScript {
  id: string;
  title: string;
  scene: string;
  topic: string;
  createdAt: number;
  cast: StageCastMember[];
  lines: StageScriptLine[];
}

export const STAGE_SCENE_PRESETS = [
  { id: "cafe", label: "午后咖啡馆闲聊", topic: "聊聊今天打算怎么摸鱼和充电" },
  { id: "study", label: "学习监督双簧", topic: "一个唱红脸鼓励，一个唱白脸催进度" },
  { id: "latenight", label: "深夜吐槽大会", topic: "吐槽熬夜习惯顺便劝早点歇着" },
  { id: "game", label: "游戏复盘互怼", topic: "复盘刚才那局谁在背锅谁在带飞" },
] as const;

let storeOverride: string | null = null;
let playingTimer: NodeJS.Timeout | null = null;
let activePlayId = "";
let activeLineIndex = -1;

export function _setMultiPersonaStoreForTest(p: string | null): void {
  storeOverride = p;
  stopMultiPersonaPlayback();
}

function storeFile(): string {
  return storeOverride ?? dataPath("multi-persona-scripts.json");
}

export function listMultiPersonaScripts(): MultiPersonaScript[] {
  try {
    const arr = JSON.parse(fs.readFileSync(storeFile(), "utf8"));
    return Array.isArray(arr) ? arr.slice(0, 20) : [];
  } catch {
    return [];
  }
}

function saveScripts(list: MultiPersonaScript[]): void {
  try {
    const p = storeFile();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(list.slice(0, 20), null, 2), "utf8");
  } catch {  }
}

export function buildFallbackMultiPersonaScript(
  cast: readonly StageCastMember[],
  scene: string,
  topic: string,
  now = Date.now(),
): MultiPersonaScript {
  const a = cast[0] ?? { id: "default", name: "小帕", side: "left" as const };
  const b = cast[1] ?? { id: "guest", name: "客串搭档", side: "right" as const };
  const cleanTopic = topic.trim() || "今天的日常安排";
  const lines: StageScriptLine[] = [
    {
      speakerId: a.id,
      speakerName: a.name,
      side: "left",
      emotion: "curious",
      text: `喂，${b.name}，今天说到「${cleanTopic.slice(0, 18)}」，你怎么看？`,
      delayMs: 0,
    },
    {
      speakerId: b.id,
      speakerName: b.name,
      side: "right",
      emotion: "happy",
      text: `先别急嘛，把最要紧的那件先勾掉，剩下的咱俩轮流盯进度。`,
      delayMs: 4200,
    },
    {
      speakerId: a.id,
      speakerName: a.name,
      side: "left",
      emotion: "surprised",
      text: `难得听你这么靠谱！那说好了，我负责提醒歇歇，你负责加油打气。`,
      delayMs: 4400,
    },
    {
      speakerId: b.id,
      speakerName: b.name,
      side: "right",
      emotion: "happy",
      text: `成交～桌面这儿交给我们双人值班，你安心忙自己的就行！`,
      delayMs: 4200,
    },
  ];
  return {
    id: `mp_${now.toString(36)}`,
    title: `${a.name} × ${b.name} · ${scene}`,
    scene,
    topic: cleanTopic,
    createdAt: now,
    cast: [a, b],
    lines,
  };
}

export function buildStageLineRichBubble(script: MultiPersonaScript, idx: number): RichBubbleCard {
  const line = script.lines[idx];
  const sideTag = line.side === "left" ? "左席" : "右席";
  const progress = `${idx + 1}/${script.lines.length}`;
  return {
    id: `mp-play:${script.id}:${idx}`,
    kind: "confirm",
    badge: `🎭 同屏剧场 · ${sideTag} ${line.speakerName} (${progress})`,
    title: script.title,
    body: line.text,
    stayMs: 5200,
    actions: [
      { id: "ok", label: "收起剧场", tone: "ghost", kind: "dismiss" },
    ],
  };
}

export async function generateMultiPersonaScript(
  input: {
    castIds?: readonly string[];
    scene?: string;
    topic?: string;
    useLlm?: boolean;
  },
  now = Date.now(),
): Promise<MultiPersonaScript> {
  const { cards } = listPersonaCards();
  const pickCard = (id: string) => cards.find((c) => c.id === id);
  const chosen: StageCastMember[] = [];
  for (const id of input.castIds ?? []) {
    const c = pickCard(id);
    if (c && !chosen.some((x) => x.id === c.id)) {
      chosen.push({
        id: c.id,
        name: c.name,
        side: chosen.length % 2 === 0 ? "left" : "right",
        styleHint: (c.speakingStyle || c.personality || "").slice(0, 90),
      });
    }
    if (chosen.length >= 2) break;
  }
  if (chosen.length < 2) {
    for (const c of cards) {
      if (!chosen.some((x) => x.id === c.id)) {
        chosen.push({
          id: c.id,
          name: c.name,
          side: chosen.length % 2 === 0 ? "left" : "right",
          styleHint: (c.speakingStyle || c.personality || "").slice(0, 90),
        });
      }
      if (chosen.length >= 2) break;
    }
  }
  if (chosen.length < 2) {
    chosen.push({ id: "guest_echo", name: "星尘客串", side: "right", styleHint: "轻快活泼、爱接梗" });
  }

  const preset = STAGE_SCENE_PRESETS.find((p) => p.id === input.scene || p.label === input.scene);
  const sceneLabel = preset?.label || (input.scene || "桌面同屏小剧场").trim().slice(0, 24);
  const topicText = (input.topic || preset?.topic || "聊聊今天的日常").trim().slice(0, 60);

  let script = buildFallbackMultiPersonaScript(chosen, sceneLabel, topicText, now);

  if (input.useLlm !== false && !privacyOn()) {
    try {
      const prompt = [
        `请为两位桌面同伴角色编写一段 4 句简短自然的同屏互动小剧场（每句 12~34 字，口语自然不端着）。`,
        `场景：${sceneLabel}；主题：${topicText}`,
        `左席角色：${chosen[0].name}（风格：${chosen[0].styleHint || "温和熟人"}）`,
        `右席角色：${chosen[1].name}（风格：${chosen[1].styleHint || "活泼机灵"}）`,
        `只输出 JSON：{"lines":[{"side":"left","emotion":"happy|curious|surprised|shy|angry|neutral","text":"..."}]}`,
      ].join("\n");
      const r: any = await slotChat(
        "chat",
        {
          temperature: 0.7,
          max_tokens: 320,
          messages: [
            { role: "system", content: "你是轻量桌面同伴小剧场编剧，只输出合法 JSON。" },
            { role: "user", content: prompt },
          ],
        },
        { caller: "multi_persona_stage", priority: "interactive", timeout: 12_000 },
      );
      const raw = String(r?.choices?.[0]?.message?.content ?? "").trim();
      const s = raw.indexOf("{");
      const e = raw.lastIndexOf("}");
      if (s >= 0 && e > s) {
        const parsed = JSON.parse(raw.slice(s, e + 1)) as { lines?: Array<{ side?: string; emotion?: string; text?: string }> };
        const validLines: StageScriptLine[] = [];
        for (const item of (parsed.lines ?? []).slice(0, 6)) {
          const text = String(item?.text || "").trim().slice(0, 68);
          if (!text) continue;
          const side: "left" | "right" = item.side === "right" ? "right" : "left";
          const sp = side === "left" ? chosen[0] : chosen[1];
          const emo = ["happy", "curious", "surprised", "shy", "angry", "neutral"].includes(String(item.emotion))
            ? (item.emotion as StageScriptLine["emotion"])
            : "happy";
          validLines.push({
            speakerId: sp.id,
            speakerName: sp.name,
            side,
            emotion: emo,
            text,
            delayMs: validLines.length === 0 ? 0 : 4400,
          });
        }
        if (validLines.length >= 2) {
          script = { ...script, lines: validLines };
        }
      }
    } catch {  }
  }

  const list = [script, ...listMultiPersonaScripts().filter((x) => x.id !== script.id)].slice(0, 20);
  saveScripts(list);
  return script;
}

export function deleteMultiPersonaScript(id: string): boolean {
  const list = listMultiPersonaScripts();
  const next = list.filter((x) => x.id !== id);
  if (next.length === list.length) return false;
  saveScripts(next);
  return true;
}

export function stopMultiPersonaPlayback(): void {
  if (playingTimer) {
    clearTimeout(playingTimer);
    playingTimer = null;
  }
  activePlayId = "";
  activeLineIndex = -1;
}

export function playMultiPersonaScript(
  scriptId: string,
  emitLine: (payload: { text: string; emotion: string; rich: RichBubbleCard }) => void,
): { started: boolean; script?: MultiPersonaScript } {
  const script = listMultiPersonaScripts().find((x) => x.id === scriptId);
  if (!script || !script.lines.length) return { started: false };
  stopMultiPersonaPlayback();
  activePlayId = script.id;

  const scheduleNext = (idx: number) => {
    if (activePlayId !== script.id || idx >= script.lines.length) {
      stopMultiPersonaPlayback();
      return;
    }
    activeLineIndex = idx;
    const line = script.lines[idx];
    emitLine({
      text: `${line.speakerName}：${line.text}`,
      emotion: line.emotion,
      rich: buildStageLineRichBubble(script, idx),
    });
    const nextIdx = idx + 1;
    if (nextIdx < script.lines.length) {
      playingTimer = setTimeout(() => scheduleNext(nextIdx), Math.max(2000, script.lines[nextIdx].delayMs || 4200));
      playingTimer.unref?.();
    } else {
      playingTimer = setTimeout(() => stopMultiPersonaPlayback(), 5200);
      playingTimer.unref?.();
    }
  };
  scheduleNext(0);
  return { started: true, script };
}

export function getMultiPersonaStageState() {
  const { cards, activeId } = listPersonaCards();
  return {
    ok: true,
    presets: STAGE_SCENE_PRESETS,
    castOptions: cards.map((c) => ({ id: c.id, name: c.name, active: c.id === activeId })),
    scripts: listMultiPersonaScripts(),
    playing: activePlayId ? { scriptId: activePlayId, lineIndex: activeLineIndex } : null,
  };
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total <= maxBytes) chunks.push(c);
    });
    req.on("end", () => {
      if (total > maxBytes) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>); }
      catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload));
}

export async function handleMultiPersonaHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  emitLine?: (payload: { text: string; emotion: string; rich: RichBubbleCard }) => void,
): Promise<boolean> {
  const url = (req.url ?? "").split("?")[0];
  if (!url.startsWith("/api/multi-persona")) return false;
  if (req.method === "OPTIONS") { sendJson(res, 204, {}); return true; }

  if (req.method === "GET" && url === "/api/multi-persona/state") {
    sendJson(res, 200, getMultiPersonaStageState());
    return true;
  }
  if (req.method === "POST" && url === "/api/multi-persona/generate") {
    const body = await readJsonBody(req);
    const castIds = Array.isArray(body.castIds) ? body.castIds.map(String) : undefined;
    const script = await generateMultiPersonaScript({
      castIds,
      scene: typeof body.scene === "string" ? body.scene : undefined,
      topic: typeof body.topic === "string" ? body.topic : undefined,
      useLlm: body.useLlm !== false,
    });
    sendJson(res, 200, { ...getMultiPersonaStageState(), generated: script });
    return true;
  }
  if (req.method === "POST" && url === "/api/multi-persona/play") {
    const body = await readJsonBody(req);
    const scriptId = String(body.scriptId || "");
    const played = playMultiPersonaScript(scriptId, (p) => {
      try { emitLine?.(p); } catch {  }
    });
    sendJson(res, played.started ? 200 : 404, { ...getMultiPersonaStageState(), played: played.started });
    return true;
  }
  if (req.method === "POST" && url === "/api/multi-persona/stop") {
    stopMultiPersonaPlayback();
    sendJson(res, 200, getMultiPersonaStageState());
    return true;
  }
  if (req.method === "DELETE" && url === "/api/multi-persona/script") {
    const q = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
    const id = String(q.get("id") || "");
    deleteMultiPersonaScript(id);
    sendJson(res, 200, getMultiPersonaStageState());
    return true;
  }
  return false;
}
