import fs from "node:fs";
import type {
  AvatarCapabilityReportPayload,
  AvatarCapabilityViewMsg,
  AvatarClipInfo,
  AvatarSemanticBindingRow,
} from "../../shared/protocol";
import type { AvatarItem } from "../state/avatarItem";
import { normalizeAvatarUrlKeys } from "../../shared/protocol";
import { EMOTION_KEYS, EMOTION_LABELS } from "../../shared/embodiment/Emotions";
import { SEMANTIC_ACTIONS } from "../../shared/behavior/SemanticAction";
import { fbxMotionAssetStore, vmdMotionAssetStore, vrmaMotionAssetStore } from "../assets/avatarServer";
import { getAvatarSettings } from "../avatarStore";
import type { ActionDecisionLog } from "../conn/chatContextHelpers";
import { CHAT_MODEL, dchat } from "../llm";
import { dataPath } from "../paths";
import { avatarMapState } from "../state/avatarMapState";
import { broadcast } from "../ws/hub";
import {
  actionRegistrationsFromProfile,
  avatarActionRegistryLifecycle,
  buildAvatarCapabilityProfile,
  capabilityAssetsFromReport,
  type AvatarCapabilityAsset,
} from "../runtime/embodiment/AvatarCapabilityAdapter";

export const EMO_KEYS: readonly string[] = EMOTION_KEYS;
export const EMO_LABELS: Record<string, string> = EMOTION_LABELS;

const AVATAR_MAP_FILE = dataPath("avatar-maps.json");
try {
  avatarMapState.avatarMaps = normalizeAvatarUrlKeys(JSON.parse(fs.readFileSync(AVATAR_MAP_FILE, "utf8")));
} catch {
  avatarMapState.avatarMaps = {};
}

export function saveAvatarMaps(): void {
  try {
    fs.writeFileSync(AVATAR_MAP_FILE, JSON.stringify(avatarMapState.avatarMaps, null, 2));
  } catch {  }
}

export const avatarMotionNames = new Map<string, string[]>();
export const avatarCapabilityReports = new Map<string, AvatarCapabilityReportPayload>();

let actionLogSeq = 1;
export const actionLogs: ActionDecisionLog[] = [];

export function detectEmotion(text: string): { emotion: string; intensity: number } {
  if (/对不起|抱歉|难过|伤心|失望|遗憾|可惜|唉|呜呜|😢|😭/.test(text))
    return { emotion: "sad", intensity: 0.8 };
  if (/居然|竟然|哇|天[哪呐]|不会吧|难以置信|！？|？！|‼|😮|😲|🤯/.test(text))
    return { emotion: "surprised", intensity: 0.9 };
  if (/哈哈|嘿嘿|嘻嘻|开心|高兴|太好了|棒|喜欢|爱你|耶|😊|😄|🥰|😆|💕/.test(text))
    return { emotion: "happy", intensity: 0.9 };
  if (/[？\?]\s*$|[吗呢呀]\s*[？\?]|不确定|也许|可能|疑惑|为什么|怎么/.test(text))
    return { emotion: "curious", intensity: 0.7 };
  return { emotion: "neutral", intensity: 0.5 };
}

export function actionCooldownMs(): number {
  const p = getAvatarSettings().actionPolicy || { mode: "normal", cooldownSec: 30 };
  if (p.mode === "calm") return 60000;
  if (p.mode === "active") return 12000;
  const sec = p.mode === "custom" ? Number(p.cooldownSec) : 30;
  return Math.max(0, Math.min(600, Number.isFinite(sec) ? sec : 30)) * 1000;
}

export function pushActionLog(log: Omit<ActionDecisionLog, "id" | "at">): void {
  const item: ActionDecisionLog = { id: actionLogSeq++, at: new Date().toISOString(), ...log };
  actionLogs.unshift(item);
  if (actionLogs.length > 80) actionLogs.length = 80;
  broadcast({ type: "action_log", payload: item });
}

export function applyManualAvatarMap(modelId: string, items: AvatarItem[]): AvatarItem[] {
  const manual = getAvatarSettings().assetMap?.[modelId] || {};
  if (!Object.keys(manual).length) return items;
  const out = items.map((it) => ({ ...it }));
  const byName = new Map(out.map((it) => [it.name, it]));
  for (const [name, m] of Object.entries(manual)) {
    if (!m) continue;
    const old = byName.get(name);
    const kind = m.kind ?? old?.kind ?? "action";
    const entry: AvatarItem = {
      name,
      kind,
      ...(kind === "emotion" && m.emotion ? { emotion: m.emotion } : {}),
      ...(kind === "emotion" && m.intensity ? { intensity: m.intensity } : {}),
      ...(m.triggers?.length ? { triggers: m.triggers } : {}),
      ...(m.semantic?.length ? { semantic: m.semantic } : {}),
      ...(kind === "toggle" && m.pair ? { pair: m.pair } : {}),
    };
    if (old) Object.assign(old, entry);
    else out.push(entry);
  }
  return out;
}

function summarizeParams(pairs: { id: string; v: number }[]): string {
  const s = pairs
    .filter((p) => Math.abs(p.v) > 0.08)
    .sort((a, b) => Math.abs(b.v) - Math.abs(a.v))
    .slice(0, 10)
    .map((p) => `${p.id}=${p.v}`)
    .join(",");
  return s || "(无明显参数)";
}

export async function classifyAvatarAssets(
  exps: { name: string; params?: { id: string; value: number }[] }[],
  mots: { name: string; group?: string; moved?: { id: string; peak: number }[] }[],
): Promise<AvatarItem[]> {
  const lines: string[] = [];
  for (const e of exps) lines.push(`表情|${e.name}|组=-|${summarizeParams((e.params || []).map((p) => ({ id: p.id, v: p.value })))}`);
  for (const m of mots) lines.push(`动作|${m.name}|组=${m.group || "-"}|${summarizeParams((m.moved || []).map((x) => ({ id: x.id, v: x.peak })))}`);
  if (!lines.length) return [];
  try {
    const r = await dchat({
      model: CHAT_MODEL, temperature: 0.2, max_tokens: 1500,
      messages: [
        { role: "system", content:
          `给 Live2D 桌宠的"表情/动作"清单归类。每行 = 类型|原名|组=作者分组名|参数摘要(它动了哪些 Live2D 参数·值/峰值)。\n` +
          `输出 JSON 数组，每项 {"name":原名照抄,"kind":..,"emotion":..(仅 kind=emotion 时给),"intensity":"low|mid|high"(仅 kind=emotion 时可给),"triggers":[触发语义词]}。\n` +
          `**判定优先级：① 名字语义；② 作者分组(组=Idle→kind 多半是 idle；组里含 Tap/TapBody→多半是 tap)；③ 名字组都看不出(纯编号)就【看参数摘要】推断身体在做什么。**\n` +
          `kind 五选一：\n` +
          `- "emotion"：面部表情，能归到下面任意一种情绪。参数线索：嘴角 ParamMouthForm、笑眼 EyeLSmile/RSmile、张嘴 MouthOpenY、眉 BrowLY/RY、脸红 Cheek、泪 Tear。\n` +
          `  可选情绪（只能从这里挑，原样输出英文键）：${EMOTION_KEYS.map((k) => `${k}(${EMOTION_LABELS[k]})`).join("、")}。\n` +
          `- "idle"：挂机待机——平和的小幅身体律动(ParamAngle/BodyAngle 小幅摆、呼吸 Breath，无强烈表情)，适合没事时循环。\n` +
          `- "tap"：摸头/被碰的反应——明显的互动反应(惊讶后仰/害羞/突然笑，常伴大幅头动 ParamAngle 或表情突变)。\n` +
          `- "action"：可主动挑的日常动作/姿势(看手机/记笔记/吹泡泡/抱胸/招手…)。⚠ 是神情就归 emotion，别往这儿塞——上面那张情绪表已经把各种神情铺满了。\n` +
          `- "other"：换装/隐藏配饰/水印/月卡 等杂项，或参数也实在判不出的(兜底，不丢弃)。\n` +
          `triggers：给 0~6 个中文短词/短语，描述什么时候适合触发它；例如 记笔记/写下/记住、困了/想睡/累、你好/早安/挥手、生气/不爽/哼、害羞/脸红。other 通常给空数组。\n` +
          `intensity：情绪表情强度。普通微笑/平静=low，常规开心/惊讶/难过=mid，爱心眼/大哭/黑脸/强烈害羞或夸张表情=high。\n` +
          `规则：每个输入项在输出里恰好出现一次。只输出 JSON 数组，别的都不要。`,
        },
        { role: "user", content: lines.join("\n") },
      ],
    });
    const raw = (r.choices[0]?.message?.content ?? "").trim();
    const arr = JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1));
    const EMO = new Set<string>(EMOTION_KEYS);
    const KIND = new Set(["emotion", "idle", "tap", "action", "other"]);
    const items: AvatarItem[] = [];
    for (const o of (Array.isArray(arr) ? arr : [])) {
      const name = String(o?.name ?? "").trim().replace(/^(表情|动作)\s*[:：|]+\s*/, "");
      if (!name) continue;
      let kind: AvatarItem["kind"] = KIND.has(o?.kind) ? o.kind : "other";
      const emotion = kind === "emotion" && EMO.has(o?.emotion) ? o.emotion : undefined;
      if (kind === "emotion" && !emotion) kind = "action";
      const triggers: string[] = Array.isArray(o?.triggers)
        ? Array.from(new Set<string>(o.triggers.map((x: unknown) => String(x).trim()).filter((x: string) => Boolean(x)))).slice(0, 8)
        : [];
      const intensity = kind === "emotion" && (o?.intensity === "low" || o?.intensity === "mid" || o?.intensity === "high") ? o.intensity : undefined;
      items.push({ name, kind, emotion, ...(intensity ? { intensity } : {}), ...(triggers.length ? { triggers } : {}) });
    }
    return items;
  } catch (e) {
    console.warn("[形象] 归类失败", e);
    return [];
  }
}

export function currentEnabledEmotions(): string[] {
  try {
    const s = getAvatarSettings();
    const configured = s.emotionTags?.[s.current];
    if (Array.isArray(configured)) return [...new Set(configured.map((v) => String(v).trim()).filter(Boolean))];
    const m = s.emotionMap[s.current] || {};
    const am = s.assetMap?.[s.current] || {};
    const labels = s.customEmotions?.[s.current] || [];
    const std = new Set(EMO_KEYS);
    const custom = [
      ...labels.filter((v) => v && !std.has(v)),
      ...Object.values(m).filter((v) => v && !std.has(v)),
      ...Object.values(am).filter((v) => v?.kind === "emotion" && v.emotion && !std.has(v.emotion)).map((v) => v.emotion!),
    ];
    return [...new Set([...EMO_KEYS, ...custom])] as string[];
  } catch { return [...EMO_KEYS]; }
}

export async function judgeEmotionMix(
  text: string,
  actions: { name: string; triggers?: string[] }[] = [],
): Promise<{ mix: Record<string, number>; dominant: string; action?: string }> {
  const wantAction = actions.length > 0;
  const enabled = currentEnabledEmotions();
  const fallbackEmotion = enabled.includes("neutral") ? "neutral" : (enabled[0] || "neutral");
  const emotionLine = `当前角色可用情绪只有这些，必须从中选择并按名字原样输出：${enabled.map((e) => EMO_LABELS[e] ? `${e}(${EMO_LABELS[e]})` : e).join("、")}。\n`;
  const actionNames = actions.map((a) => a.name);
  const actionLine = actions.map((a) => a.triggers?.length ? `${a.name}（触发：${a.triggers.join("、")}）` : a.name).join("、");
  try {
    const r = await dchat({
      model: CHAT_MODEL,
      temperature: 0.3,
      max_tokens: wantAction ? 120 : 60,
      messages: [
        {
          role: "system",
          content: wantAction
            ? `你是"神情+动作判定器"。读角色【即将说出口的这句话】，做两件事：\n` +
              `①判断说这句时脸上的神情(最多3种基本情绪按比例混合)；②【偶尔】决定要不要配一个肢体动作。\n` +
              emotionLine +
              `可挑的动作(只能从这里挑，返回时只写动作名；括号里的触发语义帮助你判断)：${actionLine}\n` +
              `只输出 JSON：{"mix":{"某个可用情绪名":0.6},"action":"动作名"}。规则：\n` +
              `- mix：权重0~1、没有的省略；复杂神情可以混合多个可用情绪。\n` +
              `- action：**多数情况省略**(留空/不写)。只有当这句话明显适合某个动作时才配，且必须与内容/情境贴合\n` +
              `  (例：说要记下来→记笔记；说累了/困了→趴或睡；提到换衣服→换装；惊到→捂脸/后仰)。不贴合就【省略】，宁可不配也别硬配。\n` +
              `只输出 JSON。`
            : `你是"神情判定器"。读角色【即将说出口的这句话】，判断它说这句时脸上的神情，` +
              `用最多 3 种基本情绪【按比例混合】表达（像调颜料）。\n` +
              emotionLine +
              `规则：\n` +
              `- 只输出 JSON，形如 {"某个可用情绪名":0.6,"另一个可用情绪名":0.3}，权重 0~1，和不必为 1，没有的情绪【省略】。\n` +
              `- 复杂神情就混合多个可用情绪；强度靠权重浓淡表达。\n` +
              `- 平淡叙述就选最接近平静的可用情绪，别硬加情绪。\n` +
              `只输出 JSON，不要任何别的字。`,
        },
        { role: "user", content: text },
      ],
    });
    const raw = (r.choices[0]?.message?.content ?? "").trim();
    const obj = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    const src = wantAction ? (obj.mix || {}) : obj;
    const mix: Record<string, number> = {};
    for (const k of enabled) {
      const v = Number(src[k]);
      if (Number.isFinite(v) && v > 0) mix[k] = Math.min(1, v);
    }
    if (Object.keys(mix).length === 0) mix[fallbackEmotion] = 1;
    const dominant = Object.entries(mix).sort((a, b) => b[1] - a[1])[0][0];
    let action: string | undefined;
    if (wantAction) {
      const rawA = (typeof obj.action === "string" ? obj.action : "").trim();
      if (rawA) {
        const norm = (s: string) => s.trim().toLowerCase().replace(/^[\d\s]+/, "");
        const rn = norm(rawA);
        action = actionNames.includes(rawA) ? rawA
          : (actionNames.find((p) => norm(p) === rn) || actionNames.find((p) => { const pn = norm(p); return !!pn && (pn.includes(rn) || rn.includes(pn)); }));
      }
      console.log(`[动作判定] 池(${actions.length})=${actionLine || "空"} | AI选=${rawA || "(无)"} | 采纳=${action || "(否)"}`);
    }
    return { mix, dominant, action };
  } catch {
    const e = detectEmotion(text);
    const enabledList = currentEnabledEmotions();
    const emotion = enabledList.includes(e.emotion) ? e.emotion : (enabledList.includes("neutral") ? "neutral" : (enabledList[0] || "neutral"));
    return { mix: { [emotion]: e.intensity }, dominant: emotion };
  }
}

export function avatarCapabilityProfile(modelId: string) {
  const settings = getAvatarSettings();
  const effectiveItems = applyManualAvatarMap(modelId, avatarMapState.avatarMaps[modelId] ?? []);
  const report = avatarCapabilityReports.get(modelId);
  const manualNames = new Set(Object.keys(settings.assetMap?.[modelId] ?? {}));
  const reportedAssets: AvatarCapabilityAsset[] = report
    ? capabilityAssetsFromReport(report).map((asset) => ({ ...asset, provenance: "builtin" }))
    : [];
  const mergedAssets = new Map(reportedAssets.map((asset) => [asset.name, asset]));
  for (const asset of effectiveItems) {
    const reported = mergedAssets.get(asset.name);
    mergedAssets.set(asset.name, {
      ...reported,
      ...asset,
      ...(reported?.controlProfile ? { controlProfile: reported.controlProfile } : {}),
      provenance: manualNames.has(asset.name) ? "user_mapped" : "ai_classified",
    });
  }
  return buildAvatarCapabilityProfile({
    modelId,
    assets: [...mergedAssets.values()],
    motionNames: [...new Set([...(avatarMotionNames.get(modelId) ?? []), ...(report?.animations ?? [])])],
    hasPostureConfig: Boolean(settings.tuning?.[modelId]?.posture),
    reported: Boolean(report),
    capabilityManifest: report?.capabilityManifest,
  });
}

export function sanitizeAvatarMapAgainstReport(report: AvatarCapabilityReportPayload): void {
  const existing = avatarMapState.avatarMaps[report.modelId];
  if (!existing?.length) return;
  const known = new Set([...(report.expressions ?? []), ...(report.animations ?? []), ...(report.states ?? [])]);
  if (!known.size) return;
  const kept = existing.filter((item) => known.has(item.name));
  if (kept.length === existing.length) return;
  const dropped = existing.filter((item) => !known.has(item.name)).map((item) => item.name);
  if (kept.length) avatarMapState.avatarMaps[report.modelId] = kept;
  else delete avatarMapState.avatarMaps[report.modelId];
  saveAvatarMaps();
  console.log(`[形象映射·清洗] ${report.modelId}：删掉 ${dropped.length} 条这个模型根本没有的资源（${dropped.slice(0, 6).join("、")}${dropped.length > 6 ? "…" : ""}），保留 ${kept.length} 条`);
}

export function avatarCapabilityView(modelId: string): AvatarCapabilityViewMsg["payload"] {
  const profile = avatarCapabilityProfile(modelId);
  avatarActionRegistryLifecycle.synchronizeAvatar(
    modelId,
    actionRegistrationsFromProfile(profile),
    { synchronizedAt: Date.now() },
  );
  const motionLabels = new Map<string, string>();
  for (const entry of [...fbxMotionAssetStore.list(modelId), ...vrmaMotionAssetStore.list(modelId), ...vmdMotionAssetStore.list(modelId)]) {
    motionLabels.set(entry.source.sha256.slice(0, 12), entry.source.originalFileName);
  }
  const labelFor = (clipName: string): string | undefined => {
    const hash = /^(?:vrma|vmd|fbx):([0-9a-f]{12}):/.exec(clipName)?.[1];
    return hash ? motionLabels.get(hash) : undefined;
  };
  const clips: AvatarClipInfo[] = profile.resources
    .filter((resource) => resource.kind !== "emotion")
    .map((resource) => ({
      name: resource.name,
      ...(labelFor(resource.name) ? { label: labelFor(resource.name)! } : {}),
      kind: resource.kind,
      executable: resource.executable,
      ...(resource.controlProfile?.motionClass ? { motionClass: resource.controlProfile.motionClass } : {}),
      ...(Number.isFinite(resource.controlProfile?.durationSec)
        ? { durationSec: resource.controlProfile!.durationSec }
        : {}),
      ...(resource.controlProfile?.sourceFormat ? { sourceFormat: resource.controlProfile.sourceFormat } : {}),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  const bindings: AvatarSemanticBindingRow[] = SEMANTIC_ACTIONS.map((semantic) => {
    const resolution = avatarActionRegistryLifecycle.resolve(modelId, semantic);
    const registration = resolution.registration;
    if (!registration) return { semantic, status: "missing" as const };
    const resolvedSemantic = resolution.resolvedSemantic ?? semantic;
    return {
      semantic,
      ...(registration.implementation.resource ? { resource: registration.implementation.resource } : {}),
      provenance: registration.provenance,
      confidence: registration.confidence,
      status: resolvedSemantic === semantic ? ("resolved" as const) : ("fallback" as const),
      ...(resolvedSemantic === semantic ? {} : { fallbackFrom: resolvedSemantic }),
    };
  });
  return { modelId, bodyKind: profile.bodyKind, reported: Boolean(avatarCapabilityReports.get(modelId)), clips, bindings };
}
