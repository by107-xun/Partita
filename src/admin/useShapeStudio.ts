import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import {
  AVATAR_PORT,
  type AvatarAssetKind,
  type AvatarAssetMapEntry,
  type AvatarCapabilityReportPayload,
  type AvatarCapabilityViewMsg,
  type AvatarClipInfo,
  type EmotionIntensityLayer,
  type ServerToClient,
} from "../../shared/protocol";
import { EMOTION_KEYS, EMOTION_LABELS } from "../../shared/embodiment/Emotions";
import { SPRITE_SLOTS } from "../../shared/embodiment/SpriteStates";
import type { SemanticAction } from "../../shared/behavior/SemanticAction";
import { planAutoBind } from "../../shared/behavior/AutoBindMotions";
import type { BehaviorTakeoverPolicy, TakeoverMode, TakeoverRenderer } from "../../shared/behavior/RealTakeover";
import { HEADROOM_PX, bottomReservePx } from "../embodiment/stageFraming";
import { AVATAR_BASE, AVATARS, getAvatarOptions } from "../avatars";
import { avatarKindOf, isThreeAvatar } from "../avatarKind";
import {
  CARD_DEFAULT,
  FRAME_DEFAULT,
  SWAY_DEFAULT,
  SWAY_SOURCE_PROCEDURAL,
  THREE_DEFAULT,
  clearCard,
  clearFrame,
  clearPosture,
  clearSway,
  clearThree,
  getCard,
  getFrame,
  getPosture,
  getSway,
  getThree,
  saveCard,
  saveFrame,
  savePosture,
  saveSway,
  saveThree,
  type CardCfg,
  type FrameCfg,
  type PostureCfg,
  type SwayCfg,
  type ThreeCfg,
} from "../avatarTuning";
import { clearOverride, overrideFor, saveOverride } from "../avatarOverrides";
import {
  assetMapOf,
  avatarSettings,
  customEmotionsOf,
  emotionMapOf,
  emotionTagsOf,
  importedAvatars,
  motionExcludeOf,
  pushAssetMap,
  pushCurrent,
  pushCustomEmotions,
  pushEmotionMap,
  pushEmotionTags,
  pushImported,
  pushMotionExclude,
} from "../avatarSettings";
import { extractAvatarAssets } from "../avatarAssets";

export interface ShapeStudioDeps {
  isConnected: () => boolean;
  isActive: () => boolean;
  wsSend: (msg: unknown) => void;
}

export function useShapeStudio(deps: ShapeStudioDeps) {
  const { isConnected, isActive, wsSend } = deps;

  const avatarOpts = computed(() => getAvatarOptions());
  const live2dAvatarOpts = computed(() => avatarOpts.value.filter((o) => avatarKindOf(o.url) === "live2d"));
  const tunableAvatarOpts = computed(() => avatarOpts.value);
  const previewUrl = ref(avatarSettings.current && avatarKindOf(avatarSettings.current) !== "sprite" ? avatarSettings.current : AVATARS[0].url);
  const previewKind = computed(() => avatarKindOf(previewUrl.value));
  const isPreviewLive2D = computed(() => previewKind.value === "live2d");
  const isPreviewJ4 = computed(() => previewKind.value === "j4");
  const isPreviewIki = computed(() => previewKind.value === "iki");
  const isPreviewThree = computed(() => isThreeAvatar(previewKind.value));
  const isPreviewPmx = computed(() => previewKind.value === "pmx");
  const isPreviewSprite = computed(() => previewKind.value === "sprite");
  const previewHasBody = computed(() => isPreviewLive2D.value || isPreviewJ4.value || isPreviewIki.value || isPreviewThree.value || isPreviewPmx.value || isPreviewSprite.value);
  const previewIkiBust = ref(false);
  const previewIkiSpeaking = ref(false);
  const previewIkiPoke = ref(0);
  const previewIkiIdleAct = ref(0);
  function triggerPreviewIkiAction(name: string) {
    (stageRef.value as { playAction?: (n: string) => boolean } | null)?.playAction?.(name);
  }
  const previewSpriteBust = ref(false);
  const previewSpriteSpeaking = ref(false);
  const previewSpriteTap = ref(0);
  const previewSpritePoke = ref(0);
  const previewSpriteCursor = ref<{ x: number; y: number } | null>(null);
  const previewSpriteStates = ref<string[]>([]);
  const previewSpriteManualState = ref("");
  const previewSpriteSlotTab = ref<"daily" | "interact" | "emotion" | "work" | "all">("daily");
  const previewSpriteSyncPet = ref(true);
  const previewSpriteHoldPet = ref(false);
  function onPreviewSpriteCapabilities(report: { modelId: string; bodyKind: "sprite"; states: string[] }) {
    previewSpriteStates.value = Array.isArray(report.states) ? [...report.states] : [];
  }
  const previewSpriteSlotList = computed(() => {
    const avail = new Set(previewSpriteStates.value);
    const known = new Map(SPRITE_SLOTS.map((s) => [s.key, s] as const));
    const items: Array<{ key: string; label: string; group: "daily" | "interact" | "emotion" | "work" }> = [];
    for (const s of SPRITE_SLOTS) {
      if (avail.size > 0 && !avail.has(s.key)) continue;
      const group: "daily" | "interact" | "emotion" | "work" =
        s.tier === "日常 · 动作" || s.tier === "生活 / 待机" ? "daily"
          : s.tier === "交互" || s.tier === "基础" ? "interact"
            : s.tier === "表达 · 情绪" ? "emotion" : "work";
      items.push({ key: s.key, label: s.label, group });
    }
    for (const k of previewSpriteStates.value) {
      if (!known.has(k)) items.push({ key: k, label: k, group: "daily" });
    }
    return items;
  });
  const filteredPreviewSpriteSlots = computed(() => {
    if (previewSpriteSlotTab.value === "all") return previewSpriteSlotList.value;
    return previewSpriteSlotList.value.filter((x) => x.group === previewSpriteSlotTab.value);
  });
  function triggerPreviewSpriteSlot(key: string) {
    previewSpriteManualState.value = key;
    if (previewSpriteSyncPet.value) {
      wsSend({
        type: "trigger_sprite_state",
        payload: { state: key, durationMs: 8000, hold: previewSpriteHoldPet.value },
      });
    }
  }
  function clearPreviewSpriteSlot() {
    previewSpriteManualState.value = "";
    if (previewSpriteSyncPet.value) {
      wsSend({ type: "trigger_sprite_state", payload: { state: "", hold: false } });
    }
  }
  watch(previewUrl, () => {
    previewSpriteManualState.value = "";
    previewSpriteStates.value = [];
  });
  function onPreviewStageMove(e: MouseEvent) {
    previewSpriteCursor.value = { x: e.clientX, y: e.clientY };
  }
  function onPreviewStageLeave() {
    previewSpriteCursor.value = null;
  }
  let previewTapSeq: number[] = [];
  function triggerPreviewSpriteTap() {
    for (const t of previewTapSeq) window.clearTimeout(t);
    previewTapSeq = [];
    for (let i = 0; i < 6; i++) {
      previewTapSeq.push(window.setTimeout(() => { previewSpriteTap.value++; }, i * 150));
    }
  }
  const previewBox = ref<HTMLElement | null>(null);
  const importInput = ref<HTMLInputElement | null>(null);
  const ikiInput = ref<HTMLInputElement | null>(null);
  const importBusy = ref(false);
  const importStatus = ref("");
  function chooseImportFolder() { importInput.value?.click(); }
  function chooseIkiFile() { ikiInput.value?.click(); }
  async function onIkiFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    importBusy.value = true;
    importStatus.value = `正在导入单文件 .iki「${file.name}」…`;
    try {
      const fd = new FormData();
      fd.append(`file:${file.name}`, file, file.name);
      const r = await fetch(`http://localhost:${AVATAR_PORT}/__import_avatar`, { method: "POST", body: fd });
      if (!r.ok) throw new Error(await r.text());
      const res = await r.json() as { rel: string; label: string; expressionCount: number; motionCount: number };
      if (!importedAvatars().some((it) => it.rel === res.rel)) pushImported([...importedAvatars(), { label: res.label, rel: res.rel }]);
      const url = `${AVATAR_BASE}/${res.rel}`;
      previewUrl.value = url;
      pushCurrent(url);
      importStatus.value = `已一键导入「${res.label}」（.iki 开源 2D 骨骼：${res.expressionCount} 表情 / ${res.motionCount} 动作），已切换到桌宠。`;
    } catch (err) {
      importStatus.value = `导入 .iki 失败：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      importBusy.value = false;
    }
  }
  async function onImportFolder(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files || []) as (File & { webkitRelativePath?: string })[];
    input.value = "";
    if (!files.length) return;
    importBusy.value = true;
    importStatus.value = `正在上传 ${files.length} 个文件…`;
    try {
      const fd = new FormData();
      for (const f of files) fd.append(`file:${f.webkitRelativePath || f.name}`, f, f.name);
      const r = await fetch(`http://localhost:${AVATAR_PORT}/__import_avatar`, { method: "POST", body: fd });
      if (!r.ok) throw new Error(await r.text());
      const res = await r.json() as { rel: string; label: string; mocVersion: number; expressionCount: number; motionCount: number };
      const coreMax = (window as any).Live2DCubismCore?.Version?.csmGetLatestMocVersion?.() ?? 0;
      if (coreMax <= 0) {
        importStatus.value = `已保存「${res.label}」，但尚未安装 Live2D Cubism 渲染核心；请先在「设置 → 模块与模型」中启用「Live2D Cubism 渲染扩展」后再切换预览。`;
        return;
      }
      if (res.mocVersion > coreMax) {
        importStatus.value = `导入了「${res.label}」，但 moc v${res.mocVersion} 超过当前核心 v${coreMax}，暂时显示不了。`;
        return;
      }
      if (!importedAvatars().some((it) => it.rel === res.rel)) pushImported([...importedAvatars(), { label: res.label, rel: res.rel }]);
      const url = `${AVATAR_BASE}/${res.rel}`;
      previewUrl.value = url;
      pushCurrent(url);
      importStatus.value = `已导入「${res.label}」：${res.expressionCount} 表情 / ${res.motionCount} 动作，正在读取资源与归类。`;
    } catch (err) {
      importStatus.value = `导入失败：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      importBusy.value = false;
    }
  }
  const threeInput = ref<HTMLInputElement | null>(null);
  const threeName = ref("");
  const threeFile = ref<File | null>(null);
  const threeBusy = ref(false);
  const threeStatus = ref("");
  function chooseThreeFile() { threeInput.value?.click(); }
  function onThreeFile(e: Event) {
    const input = e.target as HTMLInputElement;
    threeFile.value = input.files?.[0] ?? null;
    input.value = "";
    if (threeFile.value && !threeName.value.trim()) threeName.value = threeFile.value.name.replace(/\.(vrm|glb)$/i, "");
  }
  const pmxFile = ref<File | null>(null);
  const pmxName = ref("");
  const pmxBusy = ref(false);
  const pmxStatus = ref("");
  const pmxInput = ref<HTMLInputElement | null>(null);
  function choosePmx() { pmxInput.value?.click(); }
  function onPmxPicked(e: Event) {
    const input = e.target as HTMLInputElement;
    pmxFile.value = input.files?.[0] ?? null;
    input.value = "";
    if (pmxFile.value) pmxName.value = pmxFile.value.name.replace(/\.(zip|rar|7z)$/i, "").slice(0, 30);
  }
  async function importPmx() {
    const file = pmxFile.value;
    if (!file) return;
    pmxBusy.value = true;
    pmxStatus.value = "正在上传并解压…（模型较大时要等一会）";
    try {
      const fd = new FormData();
      fd.append("file", file, file.name);
      const name = pmxName.value.trim();
      const r = await fetch(`${AVATAR_BASE}/__import_pmx${name ? `?label=${encodeURIComponent(name)}` : ""}`, { method: "POST", body: fd });
      const res = await r.json() as { rel?: string; label?: string; boneScore?: number; pmxCount?: number; error?: string };
      if (!r.ok || res.error) throw new Error(res.error || "导入失败");
      if (!importedAvatars().some((it) => it.rel === res.rel)) pushImported([...importedAvatars(), { label: res.label!, rel: res.rel! }]);
      const url = `${AVATAR_BASE}/${res.rel}`;
      previewUrl.value = url;
      pushCurrent(url);
      const multi = (res.pmxCount ?? 1) > 1 ? `（包里有 ${res.pmxCount} 个 pmx，已挑骨骼最全的那个）` : "";
      pmxStatus.value = `已导入「${res.label}」并切换到桌宠${multi}。标准 MMD 骨 ${res.boneScore}/10，裙摆头发的物理会自动启用。`;
      pmxFile.value = null;
      pmxName.value = "";
    } catch (err) {
      pmxStatus.value = `导入失败：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      pmxBusy.value = false;
    }
  }

  async function importThree() {
    const file = threeFile.value;
    if (!file) return;
    threeBusy.value = true;
    threeStatus.value = "正在上传并登记 3D 形象…";
    try {
      const fd = new FormData();
      fd.append("file", file, file.name);
      const name = threeName.value.trim();
      const r = await fetch(`${AVATAR_BASE}/__import_3d${name ? `?label=${encodeURIComponent(name)}` : ""}`, { method: "POST", body: fd });
      if (!r.ok) throw new Error(await r.text());
      const res = await r.json() as { rel: string; label: string; kind: "vrm" | "gltf" };
      if (!importedAvatars().some((it) => it.rel === res.rel)) pushImported([...importedAvatars(), { label: res.label, rel: res.rel }]);
      const url = `${AVATAR_BASE}/${res.rel}`;
      previewUrl.value = url;
      pushCurrent(url);
      threeStatus.value = `已导入「${res.label}」并切换到桌宠。${res.kind === "vrm" ? "标准 VRM 表情、眨眼和口型会自动接入。" : "普通 GLB 已启用自动取景与待机悠摆。"}`;
    } catch (err) {
      threeStatus.value = `导入失败：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      threeBusy.value = false;
    }
  }

  const shapeMode = ref<"basic" | "advanced">("basic");
  const shapeLibOpen = ref(false);
  const shapeLibTab = ref<"manage" | "three" | "sprite">("manage");
  function openSpriteMaker() {
    shapeLibOpen.value = true;
    shapeLibTab.value = "sprite";
  }

  const swayCfg = ref<SwayCfg>(getSway(previewUrl.value));
  watch([previewUrl, () => avatarSettings.tuning], () => { swayCfg.value = getSway(previewUrl.value); }, { deep: true });
  let previewRestored = false;
  function saveSwayCfg() { saveSway(previewUrl.value, { ...swayCfg.value }); }
  function resetSwayCfg() { clearSway(previewUrl.value); swayCfg.value = { ...SWAY_DEFAULT }; }

  const frameCfg = ref<FrameCfg>(getFrame(previewUrl.value));
  watch([previewUrl, () => avatarSettings.tuning], () => { frameCfg.value = getFrame(previewUrl.value); }, { deep: true });
  function saveFrameCfg() { saveFrame(previewUrl.value, { ...frameCfg.value }); }
  function resetFrameCfg() { clearFrame(previewUrl.value); frameCfg.value = { ...FRAME_DEFAULT }; }

  const cardCfg = ref<CardCfg>(getCard(previewUrl.value) ?? { ...CARD_DEFAULT });
  watch([previewUrl, () => avatarSettings.tuning], () => { cardCfg.value = getCard(previewUrl.value) ?? { ...CARD_DEFAULT }; }, { deep: true });
  const CARD_AREA_W = 352, CARD_AREA_H = 520;
  const previewScale = computed(() => Math.min(CARD_AREA_W / cardCfg.value.w, CARD_AREA_H / cardCfg.value.h, 1));
  const cardBoxStyle = computed(() => ({ width: Math.round(cardCfg.value.w * previewScale.value) + "px", height: Math.round(cardCfg.value.h * previewScale.value) + "px" }));
  const previewFullH = computed(() => cardCfg.value.h * previewScale.value);
  const topReservePx = computed(() => Math.round(HEADROOM_PX * previewScale.value));
  const botReservePx = computed(() => Math.round(bottomReservePx(cardCfg.value.h * previewScale.value)));
  function clampCardW(w: number) { return Math.max(180, Math.min(680, Math.round(w))); }
  function clampCardH(h: number) { return Math.max(180, Math.min(1160, Math.round(h))); }
  function onCardWInput(v: number) { cardCfg.value.w = clampCardW(v || CARD_DEFAULT.w); }
  function onCardHInput(v: number) { cardCfg.value.h = clampCardH(v || CARD_DEFAULT.h); }
  let cardRz = { on: false, sx: 0, sy: 0, sw: 0, sh: 0, scale: 1 };
  function cardRzDown(e: PointerEvent) {
    if (e.button !== 0) return;
    cardRz = { on: true, sx: e.screenX, sy: e.screenY, sw: cardCfg.value.w, sh: cardCfg.value.h, scale: previewScale.value || 1 };
    try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch {  }
    e.preventDefault();
  }
  function cardRzMove(e: PointerEvent) {
    if (!cardRz.on) return;
    cardCfg.value.w = clampCardW(cardRz.sw + (e.screenX - cardRz.sx) / cardRz.scale);
    cardCfg.value.h = clampCardH(cardRz.sh + (e.screenY - cardRz.sy) / cardRz.scale);
  }
  function cardRzUp(e: PointerEvent) {
    if (!cardRz.on) return;
    cardRz.on = false;
    try { (e.target as HTMLElement).releasePointerCapture(e.pointerId); } catch {  }
  }
  function saveCardCfg() { saveCard(previewUrl.value, { ...cardCfg.value }); }
  function resetCardCfg() { clearCard(previewUrl.value); cardCfg.value = { ...CARD_DEFAULT }; }

  const threeCfg = ref<ThreeCfg>(getThree(previewUrl.value));
  watch([previewUrl, () => avatarSettings.tuning], () => { threeCfg.value = getThree(previewUrl.value); }, { deep: true });
  function saveThreeCfg() { saveThree(previewUrl.value, { ...threeCfg.value }); }
  function resetThreeCfg() { clearThree(previewUrl.value); threeCfg.value = { ...THREE_DEFAULT }; }
  function saveThreePanel() { saveThreeCfg(); saveCardCfg(); }

  const POSTURE_EMOS = [{ v: "happy", label: "开心" }, { v: "surprised", label: "惊讶" }, { v: "curious", label: "好奇" }, { v: "sad", label: "难过" }, { v: "neutral", label: "平静" }];
  const POSTURE_LABELS: Record<string, string> = {
    ParamAngleX: "转头",
    ParamAngleY: "抬头",
    ParamAngleZ: "歪头",
    ParamBodyAngleX: "前后",
    ParamBodyAngleY: "浮动",
    ParamBodyAngleZ: "侧倾",
  };
  const postureCfg = ref<PostureCfg>(getPosture(previewUrl.value));
  const postureEmotion = ref("neutral");

  const FACE_TEST_EMOS = EMOTION_KEYS.map((v) => ({ v, label: EMOTION_LABELS[v] }));
  const faceMouth = ref(0);
  const faceEnergy = ref(0.7);
  const faceMood = ref(0);
  const faceIntensity = ref(0.8);
  const faceState = ref<{ emotions: string[]; blink: boolean; vowels: number; totalMorphs: number; deadMorphs: string[]; moodTint: number; active: Array<{ name: string; value: number }> } | null>(null);
  let faceTimer = 0;
  const bodyFitHint = ref("");
  function pollFaceState() {
    if (!isPreviewPmx.value) { if (faceState.value) faceState.value = null; bodyFitHint.value = ""; return; }
    faceState.value = stageRef.value?.faceDiagnostics?.() ?? null;
    bodyFitHint.value = stageRef.value?.bodyFit?.()?.hint ?? "";
    if (faceState.value && faceScannedFor !== previewUrl.value) scanFaceMorphs();
  }
  const faceMorphs = ref<Array<{ name: string; composite: boolean; pixels: number }>>([]);
  const faceScanStatus = ref("");
  let faceScannedFor = "";
  function scanFaceMorphs() {
    const list = stageRef.value?.listFaceMorphs?.();
    faceScannedFor = previewUrl.value;
    faceMorphs.value = list ?? [];
    const composites = faceMorphs.value.filter((m) => m.composite).length;
    faceScanStatus.value = !faceMorphs.value.length
      ? "没读到可用的表情 morph。"
      : composites
        ? `这只模型有 ${composites} 个整脸表情可用（另有 ${faceMorphs.value.length - composites} 个单件）。`
        : `这只模型没有整脸表情，只有 ${faceMorphs.value.length} 个单件 morph——通用底座对它已经够用，一般不用改。`;
  }
  const faceEmotionMorphs = computed(() => {
    const out: Record<string, string[]> = {};
    for (const [name, entry] of Object.entries(assetMap.value)) {
      if (entry?.kind === "emotion" && entry.emotion) (out[entry.emotion] ??= []).push(name);
    }
    return out;
  });
  function addFaceEmotionMorph(emotion: string, name: string) {
    if (!name) return;
    const next: Record<string, AvatarAssetMapEntry> = {};
    for (const [key, entry] of Object.entries(assetMap.value)) next[key] = { ...entry };
    next[name] = { ...(next[name] ?? {}), kind: "emotion", emotion };
    assetMap.value = next;
    pushAssetMap(previewUrl.value, next);
  }
  function removeFaceEmotionMorph(name: string) {
    const next: Record<string, AvatarAssetMapEntry> = {};
    for (const [key, entry] of Object.entries(assetMap.value)) {
      if (key === name) continue;
      next[key] = { ...entry };
    }
    assetMap.value = next;
    pushAssetMap(previewUrl.value, next);
  }
  function faceMorphLabel(m: { name: string; composite: boolean; pixels: number }): string {
    return `${m.composite ? "【整脸】" : ""}${m.name}　${m.pixels} px`;
  }
  const FACE_PREVIEW_MS = 2600;
  let facePreviewTimer = 0;
  function previewFaceEmotion(emotion: string) {
    if (facePreviewTimer) clearTimeout(facePreviewTimer);
    postureEmotion.value = "neutral";
    nextTick(() => {
      postureEmotion.value = emotion;
      facePreviewTimer = window.setTimeout(() => {
        facePreviewTimer = 0;
        if (postureEmotion.value === emotion) postureEmotion.value = "neutral";
      }, FACE_PREVIEW_MS);
    });
  }
  function setTestEmotion(emotion: string) {
    if (facePreviewTimer) { clearTimeout(facePreviewTimer); facePreviewTimer = 0; }
    postureEmotion.value = emotion;
  }
  const previewFaceMap = computed(() => Object.entries(assetMap.value)
    .map(([name, entry]) => ({
      name, kind: entry?.kind ?? "other", emotion: entry?.emotion,
      ...(entry?.faces?.length ? { faces: entry.faces } : {}),
    })));

  const faceEmotionSupported = computed(() => new Set(faceState.value?.emotions ?? []));
  function faceEmotionTitle(v: string): string {
    if (!faceState.value) return "";
    return faceEmotionSupported.value.has(v) ? "" : "这只模型缺这个情绪要用的 morph，点了脸不会变";
  }
  function clonePosture(cfg: PostureCfg): PostureCfg {
    const out: PostureCfg = {};
    for (const [emo, row] of Object.entries(cfg)) out[emo] = { ...row };
    return out;
  }
  watch([previewUrl, () => avatarSettings.tuning], () => { postureCfg.value = clonePosture(getPosture(previewUrl.value)); }, { deep: true });
  watch(previewUrl, () => {
    if (facePreviewTimer) { clearTimeout(facePreviewTimer); facePreviewTimer = 0; }
    postureEmotion.value = "neutral"; faceMorphs.value = []; faceScanStatus.value = ""; faceScannedFor = "";
  });
  function postureVal(id: string): number { return postureCfg.value[postureEmotion.value]?.[id] ?? 0; }
  function setPostureVal(id: string, v: number) {
    const emo = postureEmotion.value;
    const row = { ...(postureCfg.value[emo] ?? {}) };
    if (!Number.isFinite(v) || Math.abs(v) <= 0.001) delete row[id];
    else row[id] = v;
    const next = clonePosture(postureCfg.value);
    if (Object.keys(row).length) next[emo] = row; else delete next[emo];
    postureCfg.value = next;
  }
  function resetPostureEmotion() {
    const next = clonePosture(postureCfg.value);
    delete next[postureEmotion.value];
    postureCfg.value = next;
  }
  function savePostureCfg() { savePosture(previewUrl.value, postureCfg.value); }
  function resetPostureCfg() { clearPosture(previewUrl.value); postureCfg.value = {}; }

  const stageRef = ref<{ getModelUrl?: () => string; assetsReady?: () => boolean; listParts?: () => Promise<{ id: string; name: string }[]>; listMotions?: () => { name: string; group?: string }[]; listExpressions?: () => string[]; playAction?: (name: string) => boolean; previewAction?: (name: string) => boolean; applyTakeoverPolicy?: (policy: BehaviorTakeoverPolicy) => void; reloadMotions?: () => void | Promise<void>; faceDiagnostics?: () => { emotions: string[]; blink: boolean; vowels: number; totalMorphs: number; deadMorphs: string[]; moodTint: number; active: Array<{ name: string; value: number }> } | null;
    bodyFit?: () => { missing: string[]; fingers: number; headRatio: number; hint: string } | null;
   listFaceMorphs?: () => Array<{ name: string; composite: boolean; pixels: number }> } | null>(null);
  function stagePlay(name: string): boolean | undefined {
    const stage = stageRef.value;
    return stage?.previewAction ? stage.previewAction(name) : stage?.playAction?.(name);
  }
  const listsReady = ref(false);
  async function loadModelLists(tries = 30) {
    if (!isActive()) return;
    if (!isPreviewLive2D.value) { listsReady.value = true; return; }
    const st = stageRef.value;
    if (st?.getModelUrl?.() === previewUrl.value && st?.assetsReady?.()) {
      partList.value = (await st.listParts?.()) ?? [];
      motionList.value = st.listMotions?.() ?? [];
      exprList.value = st.listExpressions?.() ?? [];
      listsReady.value = true;
      return;
    }
    if (tries > 0) setTimeout(() => loadModelLists(tries - 1), 400);
    else listsReady.value = true;
  }
  function resetModelLists() { partList.value = []; motionList.value = []; exprList.value = []; flashPartId.value = null; listsReady.value = false; loadModelLists(); }
  const hideParts = ref<string[]>(overrideFor(previewUrl.value).hide?.parts ?? []);
  const partList = ref<{ id: string; name: string }[]>([]);
  const partSearch = ref("");
  const flashPartId = ref<string | null>(null);
  const hideDirty = ref(false);
  const filteredParts = computed(() => {
    const q = partSearch.value.trim().toLowerCase();
    return q ? partList.value.filter((p) => p.id.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)) : partList.value;
  });
  function togglePartHidden(id: string) {
    const i = hideParts.value.indexOf(id);
    if (i >= 0) hideParts.value.splice(i, 1); else hideParts.value.push(id);
    hideDirty.value = true;
  }
  function saveHide() {
    const ov = overrideFor(previewUrl.value);
    saveOverride(previewUrl.value, { ...ov, hide: { parts: [...hideParts.value], params: ov.hide?.params ?? [] } });
    hideDirty.value = false;
  }
  function resetHide() { clearOverride(previewUrl.value); hideParts.value = overrideFor(previewUrl.value).hide?.parts ?? []; hideDirty.value = false; }
  watch([previewUrl, () => avatarSettings.overrides], () => {
    hideParts.value = overrideFor(previewUrl.value).hide?.parts ?? [];
    hideDirty.value = false;
  }, { deep: true });

  const motionList = ref<{ name: string; group?: string }[]>([]);
  const swaySourceOptions = computed(() => {
    const rows = motionList.value.map((m) => ({ name: m.name, label: `${m.name}${m.group ? ` (${m.group})` : ""}` }));
    const cur = swayCfg.value.source;
    if (cur && !rows.some((m) => m.name === cur)) rows.unshift({ name: cur, label: `${cur}（已保存，当前清单未读到）` });
    return rows;
  });
  const excludeM = ref<string[]>(motionExcludeOf(previewUrl.value));
  function toggleExcludeM(name: string) {
    const i = excludeM.value.indexOf(name);
    if (i >= 0) excludeM.value.splice(i, 1); else excludeM.value.push(name);
  }
  function previewMotion(name: string) { stagePlay(name); }
  function previewSwaySource() { if (swayCfg.value.source && swayCfg.value.source !== SWAY_SOURCE_PROCEDURAL) previewMotion(swayCfg.value.source); }
  function saveMotions() { pushMotionExclude(previewUrl.value, [...excludeM.value]); }
  function resetMotions() { excludeM.value = []; pushMotionExclude(previewUrl.value, []); }
  watch([previewUrl, () => avatarSettings.motionExclude], () => { excludeM.value = motionExcludeOf(previewUrl.value); }, { deep: true });

  const exprList = ref<string[]>([]);
  const emoMap = ref<Record<string, string>>({ ...emotionMapOf(previewUrl.value) });
  const EMO_PRESETS = EMOTION_KEYS.map((v) => ({ v, label: EMOTION_LABELS[v] }));
  const EMO_DEFAULTS = EMOTION_KEYS;
  type EmotionTagRow = { id: number; original: string; value: string; label: string; builtin: boolean };
  let emotionTagRowId = 1;
  const emotionTagRows = ref<EmotionTagRow[]>([]);
  const newEmotionTag = ref("");
  const emotionCopyTarget = ref("");
  const selectedEmotion = ref("");
  const quickBindName = ref("");
  const emotionTestStatus = ref("");
  const presetEmotions = computed(() => new Set<string>(EMO_PRESETS.map((o) => o.v)));
  const otherAvatarOpts = computed(() => live2dAvatarOpts.value.filter((o) => o.url !== previewUrl.value));
  function emotionDisplay(value: string): string { return EMO_PRESETS.find((o) => o.v === value)?.label ?? value; }
  function saveEmotionTags(labels: string[], url = previewUrl.value) {
    const clean = [...new Set(labels.map((x) => x.trim()).filter(Boolean))];
    pushEmotionTags(url, clean);
    pushCustomEmotions(url, clean.filter((x) => !presetEmotions.value.has(x)));
    setTimeout(sendPreviewAvatarAssets, 50);
  }
  function currentEmotionLabels(): string[] {
    const configured = emotionTagsOf(previewUrl.value);
    if (configured) return [...new Set(configured.map((v) => v.trim()).filter(Boolean))];
    const set = new Set<string>();
    for (const v of EMO_DEFAULTS) set.add(v);
    for (const v of customEmotionsOf(previewUrl.value)) if (v && !presetEmotions.value.has(v)) set.add(v);
    for (const v of Object.values(emoMap.value)) if (v && !presetEmotions.value.has(v)) set.add(v);
    for (const v of Object.values(assetMap.value)) if (v?.kind === "emotion" && v.emotion && !presetEmotions.value.has(v.emotion)) set.add(v.emotion);
    return [...set];
  }
  function syncEmotionRows() {
    const labels = currentEmotionLabels();
    emotionTagRows.value = labels.map((value) => ({
      id: emotionTagRowId++,
      original: value,
      value,
      label: emotionDisplay(value),
      builtin: presetEmotions.value.has(value),
    }));
    if (selectedEmotion.value && !labels.includes(selectedEmotion.value)) selectedEmotion.value = "";
  }
  function cleanEmotionRows(): { labels: string[]; byOld: Map<string, string> } {
    const labels: string[] = [];
    const seen = new Set<string>();
    const byOld = new Map<string, string>();
    for (const row of emotionTagRows.value) {
      const oldValue = row.original.trim();
      const typed = row.label.trim();
      const nextValue = row.builtin && typed === emotionDisplay(oldValue) ? oldValue : typed;
      const valid = !!nextValue;
      const keep = valid && !seen.has(nextValue);
      if (oldValue && (!valid || oldValue !== nextValue)) byOld.set(oldValue, valid ? nextValue : "");
      if (keep) { labels.push(nextValue); seen.add(nextValue); }
    }
    return { labels, byOld };
  }
  function fallbackEmotionValue(labels = cleanEmotionRows().labels): string {
    return labels.includes("neutral") ? "neutral" : (labels[0] || "neutral");
  }
  function remapEmotionReferences(byOld: Map<string, string>) {
    if (!byOld.size) return;
    const fallback = fallbackEmotionValue();
    let assetChanged = false;
    const nextAsset = { ...assetMap.value };
    for (const [name, entry] of Object.entries(nextAsset)) {
      if (entry.kind === "emotion" && entry.emotion && byOld.has(entry.emotion)) {
        nextAsset[name] = { kind: "emotion", emotion: byOld.get(entry.emotion) || fallback };
        assetChanged = true;
      }
    }
    if (assetChanged) { assetMap.value = nextAsset; pushAssetMap(previewUrl.value, nextAsset); }
    let emoChanged = false;
    const nextEmo = { ...emoMap.value };
    for (const [name, emo] of Object.entries(nextEmo)) {
      if (byOld.has(emo)) {
        const next = byOld.get(emo);
        nextEmo[name] = next || fallback;
        emoChanged = true;
      }
    }
    if (emoChanged) { emoMap.value = nextEmo; pushEmotionMap(previewUrl.value, nextEmo); }
  }
  function commitEmotionRows() {
    const { labels, byOld } = cleanEmotionRows();
    remapEmotionReferences(byOld);
    saveEmotionTags(labels);
    if (selectedEmotion.value && byOld.has(selectedEmotion.value)) selectedEmotion.value = byOld.get(selectedEmotion.value) || fallbackEmotionValue(labels);
    emotionTagRows.value = labels.map((value) => ({ id: emotionTagRowId++, original: value, value, label: emotionDisplay(value), builtin: presetEmotions.value.has(value) }));
  }
  function addEmotionTag() {
    const label = newEmotionTag.value.trim();
    if (!label) return;
    const value = EMO_PRESETS.find((o) => o.label === label)?.v ?? label;
    if (!emotionTagRows.value.some((r) => (r.builtin && r.label.trim() === emotionDisplay(r.value) ? r.value : r.label.trim()) === value)) {
      emotionTagRows.value.push({ id: emotionTagRowId++, original: "", value, label: emotionDisplay(value), builtin: presetEmotions.value.has(value) });
      commitEmotionRows();
    }
    newEmotionTag.value = "";
  }
  function removeEmotionTag(row: EmotionTagRow) {
    const oldValue = row.original || row.value || row.label.trim();
    emotionTagRows.value = emotionTagRows.value.filter((r) => r.id !== row.id);
    if (oldValue) remapEmotionReferences(new Map([[oldValue, fallbackEmotionValue()]]));
    if (selectedEmotion.value === oldValue) selectedEmotion.value = "";
    commitEmotionRows();
  }
  function applyEmotionTagsToTarget() {
    const target = emotionCopyTarget.value;
    if (!target || target === previewUrl.value) return;
    const { labels, byOld } = cleanEmotionRows();
    remapEmotionReferences(byOld);
    saveEmotionTags(labels);
    emotionTagRows.value = labels.map((value) => ({ id: emotionTagRowId++, original: value, value, label: emotionDisplay(value), builtin: presetEmotions.value.has(value) }));
    saveEmotionTags(labels, target);
    emotionCopyTarget.value = "";
  }
  const emotionOptions = computed(() => cleanEmotionRows().labels.map((v) => ({ v, label: emotionDisplay(v) })));
  function selectEmotionRow(row: EmotionTagRow) {
    const value = row.original || row.value || row.label.trim();
    selectedEmotion.value = selectedEmotion.value === value ? "" : value;
    quickBindName.value = "";
    emotionTestStatus.value = "";
  }
  function setEmo(name: string, emo: string) { if (!emo) delete emoMap.value[name]; else emoMap.value[name] = emo; }
  function onEmoSelect(name: string, val: string) {
    if (val === "__custom__") {
      const label = (prompt("自定义情绪名（如：得意、害羞、困）：") || "").trim();
      if (label) { saveEmotionTags([...cleanEmotionRows().labels, label]); setEmo(name, label); }
      return;
    }
    setEmo(name, val);
  }
  function previewExpr(name: string) { stagePlay(name); }
  function saveEmoMap() { pushEmotionMap(previewUrl.value, { ...emoMap.value }); }
  function resetEmoMap() { emoMap.value = {}; pushEmotionMap(previewUrl.value, {}); }
  watch([previewUrl, () => avatarSettings.emotionMap], () => { emoMap.value = { ...emotionMapOf(previewUrl.value) }; }, { deep: true });

  const adminAvatarMap = ref<{ name: string; kind: AvatarAssetKind; emotion?: string; intensity?: EmotionIntensityLayer; triggers?: string[] }[]>([]);
  const assetMap = ref<Record<string, AvatarAssetMapEntry>>({ ...assetMapOf(previewUrl.value) });
  const ASSET_KINDS: { v: AvatarAssetKind; label: string }[] = [
    { v: "emotion", label: "情绪表情" },
    { v: "idle", label: "挂机动作" },
    { v: "tap", label: "摸头反应" },
    { v: "action", label: "主动动作" },
    { v: "toggle", label: "形态切换" },
    { v: "other", label: "杂项" },
  ];
  const INTENSITY_LAYERS: { v: "" | EmotionIntensityLayer; label: string }[] = [
    { v: "", label: "自动" },
    { v: "low", label: "轻" },
    { v: "mid", label: "中" },
    { v: "high", label: "强" },
  ];
  watch([previewUrl, () => avatarSettings.assetMap], () => { assetMap.value = { ...assetMapOf(previewUrl.value) }; }, { deep: true });
  watch([previewUrl, () => avatarSettings.emotionTags, () => avatarSettings.customEmotions, emoMap, assetMap], syncEmotionRows, { deep: true, immediate: true });
  const autoAssetByName = computed(() => new Map(adminAvatarMap.value.map((it) => [it.name, it])));
  function parseTriggers(text: string): string[] {
    return [...new Set(text.split(/[，,、/|；;\s]+/).map((x) => x.trim()).filter(Boolean))].slice(0, 8);
  }
  const assetRows = computed(() => {
    const rows: { name: string; source: "表情" | "动作"; group?: string; autoKind?: AvatarAssetKind; autoEmotion?: string; autoIntensity?: EmotionIntensityLayer; autoTriggers?: string[]; kind: AvatarAssetKind; emotion: string; intensity?: EmotionIntensityLayer; triggers: string[]; pair: string }[] = [];
    const add = (name: string, source: "表情" | "动作", group?: string) => {
      const auto = autoAssetByName.value.get(name);
      const manual = assetMap.value[name];
      const kind = manual?.kind ?? auto?.kind ?? (source === "表情" ? "emotion" : "action");
      rows.push({
        name, source, group,
        autoKind: auto?.kind,
        autoEmotion: auto?.emotion,
        autoIntensity: auto?.intensity,
        autoTriggers: auto?.triggers,
        kind,
        emotion: manual?.emotion ?? auto?.emotion ?? "",
        intensity: manual?.intensity ?? auto?.intensity,
        triggers: manual?.triggers ?? auto?.triggers ?? [],
        pair: manual?.pair ?? "",
      });
    };
    for (const name of exprList.value) add(name, "表情");
    for (const m of motionList.value) add(m.name, "动作", m.group);
    return rows;
  });
  const resourceHealth = computed(() => {
    const rows = assetRows.value;
    const expressionCount = exprList.value.length;
    const motionCount = motionList.value.length;
    const aiMappedCount = adminAvatarMap.value.length;
    const otherRows = rows.filter((r) => r.kind === "other");
    const activeActions = rows.filter((r) => r.source === "动作" && (r.kind === "action" || r.kind === "tap" || r.kind === "emotion"));
    const actionsNoTriggers = activeActions.filter((r) => !r.triggers.length);
    const missingEmotions = emotionOptions.value.filter((o) => emotionBinding(o.v).total === 0);
    const issues: { level: "ok" | "warn" | "bad"; title: string; detail: string }[] = [];
    if (!listsReady.value) issues.push({ level: "warn", title: "资源读取中", detail: "正在等待模型表情、动作、部件清单。" });
    else if (!rows.length) issues.push({ level: "bad", title: "未读取到资源", detail: "这个模型暂时没有可映射的表情或动作。" });
    if (rows.length && !aiMappedCount) issues.push({ level: "warn", title: "AI 归类未返回", detail: "当前只按资源来源临时显示，等待大脑返回分类。" });
    if (missingEmotions.length) issues.push({ level: "warn", title: "有情绪未绑定", detail: missingEmotions.map((o) => o.label).slice(0, 6).join("、") });
    if (actionsNoTriggers.length) issues.push({ level: "warn", title: "有动作缺语义", detail: actionsNoTriggers.map((r) => r.name).slice(0, 4).join("、") });
    if (otherRows.length) issues.push({ level: "ok", title: "存在杂项资源", detail: `${otherRows.length} 个资源被归为杂项，通常是换装/水印/难判定项。` });
    if (rows.length && aiMappedCount && !missingEmotions.length && !actionsNoTriggers.length) issues.unshift({ level: "ok", title: "基础可用", detail: "资源已归类，情绪和动作语义没有明显缺口。" });
    return {
      expressionCount,
      motionCount,
      aiMappedCount,
      emotionCount: emotionOptions.value.length,
      usableActionCount: activeActions.length,
      otherCount: otherRows.length,
      manualCount: Object.keys(assetMap.value).length,
      missingEmotionCount: missingEmotions.length,
      actionNoTriggerCount: actionsNoTriggers.length,
      issues,
    };
  });
  const previewAvatarMap = computed(() => assetRows.value.map((r) => ({
    name: r.name,
    kind: r.kind,
    ...(r.kind === "emotion" && r.emotion ? { emotion: r.emotion } : {}),
    ...(r.kind === "emotion" && r.intensity ? { intensity: r.intensity } : {}),
    ...(r.triggers.length ? { triggers: r.triggers } : {}),
    ...(r.kind === "toggle" && r.pair ? { pair: r.pair } : {}),
  })));
  function emotionBinding(value: string): { expr: number; motion: number; total: number } {
    let expr = 0, motion = 0;
    for (const r of assetRows.value) {
      if (r.kind === "emotion" && r.emotion === value) {
        if (r.source === "表情") expr++;
        else motion++;
      }
    }
    return { expr, motion, total: expr + motion };
  }
  const filteredAssetRows = computed(() => {
    const emo = selectedEmotion.value;
    if (!emo) return assetRows.value;
    return assetRows.value.filter((r) => r.kind === "emotion" && r.emotion === emo);
  });
  const quickBindOptions = computed(() => {
    const emo = selectedEmotion.value;
    if (!emo) return [];
    return assetRows.value.filter((r) => r.emotion !== emo).map((r) => ({ name: r.name, label: `${r.source}｜${r.name}` }));
  });
  function setAssetKind(name: string, kind: AvatarAssetKind) {
    const row = assetRows.value.find((r) => r.name === name);
    const next = { ...assetMap.value };
    next[name] = { kind, ...(kind === "emotion" ? { emotion: row?.emotion || fallbackEmotionValue(), ...(row?.intensity ? { intensity: row.intensity } : {}) } : {}), ...(row?.triggers.length ? { triggers: row.triggers } : {}), ...(kind === "toggle" && row?.pair ? { pair: row.pair } : {}) };
    assetMap.value = next;
  }
  function onAssetKindSelect(name: string, val: string) { setAssetKind(name, val as AvatarAssetKind); }
  function setAssetPair(name: string, pair: string) {
    const row = assetRows.value.find((r) => r.name === name);
    if (!row || row.kind !== "toggle") return;
    const next = { ...assetMap.value };
    next[name] = { kind: "toggle", ...(row.triggers.length ? { triggers: row.triggers } : {}), ...(pair.trim() ? { pair: pair.trim() } : {}) };
    assetMap.value = next;
  }
  function setAssetEmotion(name: string, emotion: string) {
    const row = assetRows.value.find((r) => r.name === name);
    const next = { ...assetMap.value };
    next[name] = { kind: "emotion", emotion: emotion || fallbackEmotionValue(), ...(row?.intensity ? { intensity: row.intensity } : {}), ...(row?.triggers.length ? { triggers: row.triggers } : {}) };
    assetMap.value = next;
  }
  function setAssetIntensity(name: string, intensity: string) {
    const row = assetRows.value.find((r) => r.name === name);
    if (!row) return;
    const layer = intensity === "low" || intensity === "mid" || intensity === "high" ? intensity : undefined;
    const next = { ...assetMap.value };
    next[name] = { kind: row.kind, ...(row.kind === "emotion" ? { emotion: row.emotion || fallbackEmotionValue(), ...(layer ? { intensity: layer } : {}) } : {}), ...(row.triggers.length ? { triggers: row.triggers } : {}) };
    assetMap.value = next;
  }
  function setAssetTriggers(name: string, text: string) {
    const row = assetRows.value.find((r) => r.name === name);
    if (!row) return;
    const triggers = parseTriggers(text);
    const next = { ...assetMap.value };
    next[name] = { kind: row.kind, ...(row.kind === "emotion" ? { emotion: row.emotion || fallbackEmotionValue(), ...(row.intensity ? { intensity: row.intensity } : {}) } : {}), ...(triggers.length ? { triggers } : {}) };
    assetMap.value = next;
  }
  function quickBindEmotionAsset() {
    if (!selectedEmotion.value || !quickBindName.value) return;
    setAssetEmotion(quickBindName.value, selectedEmotion.value);
    saveAssetMapCfg();
    emotionTestStatus.value = "";
    quickBindName.value = "";
  }
  function previewAsset(name: string) { stagePlay(name); }
  function testSelectedEmotion() {
    const emo = selectedEmotion.value;
    if (!emo) return;
    postureEmotion.value = emo;
    const bound = assetRows.value.filter((r) => r.kind === "emotion" && r.emotion === emo);
    const pick = bound.find((r) => r.source === "表情") || bound[0];
    if (pick) {
      stagePlay(pick.name);
      emotionTestStatus.value = `已切到「${emotionDisplay(emo)}」，并试播：${pick.name}`;
    } else {
      emotionTestStatus.value = `已切到「${emotionDisplay(emo)}」，但这个情绪还没有绑定资源`;
    }
  }
  function saveAssetMapCfg() {
    const map: Record<string, AvatarAssetMapEntry> = {};
    for (const r of assetRows.value) map[r.name] = { kind: r.kind, ...(r.kind === "emotion" ? { emotion: r.emotion || fallbackEmotionValue(), ...(r.intensity ? { intensity: r.intensity } : {}) } : {}), ...(r.triggers.length ? { triggers: r.triggers } : {}), ...(r.kind === "toggle" && r.pair ? { pair: r.pair } : {}), ...(assetMap.value[r.name]?.semantic?.length ? { semantic: assetMap.value[r.name].semantic } : {}), ...(assetMap.value[r.name]?.faces?.length ? { faces: assetMap.value[r.name].faces } : {}) };
    for (const [name, entry] of Object.entries(assetMap.value)) {
      if (!map[name] && (entry?.semantic?.length || entry?.faces?.length)) map[name] = { ...entry };
    }
    pushAssetMap(previewUrl.value, map);
    setTimeout(sendPreviewAvatarAssets, 50);
  }
  function resetAssetMapCfg() { assetMap.value = {}; pushAssetMap(previewUrl.value, {}); setTimeout(sendPreviewAvatarAssets, 50); }

  const capabilityView = ref<AvatarCapabilityViewMsg["payload"] | null>(null);
  const SEMANTIC_LABELS: { v: SemanticAction; label: string; hint: string }[] = [
    { v: "touch_reaction", label: "被摸头", hint: "你摸它头时的反应，宜短促" },
    { v: "greet", label: "打招呼", hint: "见面 / 主动搭话时" },
    { v: "small_wave", label: "招手", hint: "轻量的挥手" },
    { v: "nod", label: "点头", hint: "赞同 / 应答" },
    { v: "shake_head", label: "摇头", hint: "否定" },
    { v: "think", label: "思考", hint: "等回复时" },
    { v: "listen", label: "在听", hint: "你说话时" },
    { v: "speak", label: "说话", hint: "它出声时" },
    { v: "agree", label: "同意", hint: "" },
    { v: "disagree", label: "不同意", hint: "" },
    { v: "happy", label: "开心", hint: "" },
    { v: "sad", label: "难过", hint: "" },
    { v: "surprised", label: "惊讶", hint: "" },
    { v: "look_at_user", label: "看向你", hint: "" },
    { v: "idle", label: "待机", hint: "没事做的时候" },
  ];
  const boundBySemantic = computed(() => {
    const out = new Map<SemanticAction, string>();
    for (const [name, entry] of Object.entries(assetMap.value)) {
      for (const semantic of entry?.semantic ?? []) if (!out.has(semantic)) out.set(semantic, name);
    }
    return out;
  });
  const bindingStatusBySemantic = computed(() =>
    new Map((capabilityView.value?.bindings ?? []).map((row) => [row.semantic, row])));
  const bindableClips = computed(() => capabilityView.value?.clips ?? []);
  const accentMorphs = computed(() => faceMorphs.value.filter((m) => m.composite));

  function effectiveResource(semantic: SemanticAction): string {
    return boundBySemantic.value.get(semantic) || bindingStatusBySemantic.value.get(semantic)?.resource || "";
  }
  function facesFor(semantic: SemanticAction): string[] {
    const res = effectiveResource(semantic);
    return res ? (assetMap.value[res]?.faces ?? []) : [];
  }
  function addFaceToAction(semantic: SemanticAction, face: string) {
    const res = effectiveResource(semantic);
    if (!res || !face) return;
    const prior = assetMap.value[res] ?? {};
    const next = { ...assetMap.value, [res]: { ...prior, faces: [...new Set([...(prior.faces ?? []), face])] } };
    assetMap.value = next;
    pushAssetMap(previewUrl.value, next);
  }
  function removeFaceFromAction(semantic: SemanticAction, face: string) {
    const res = effectiveResource(semantic);
    if (!res) return;
    const prior = assetMap.value[res] ?? {};
    const kept = (prior.faces ?? []).filter((f) => f !== face);
    const entry: AvatarAssetMapEntry = { ...prior };
    if (kept.length) entry.faces = kept; else delete entry.faces;
    const next = { ...assetMap.value, [res]: entry };
    assetMap.value = next;
    pushAssetMap(previewUrl.value, next);
  }

  const takeoverPolicy = ref<BehaviorTakeoverPolicy | null>(null);
  const previewTakeoverRenderer = computed<TakeoverRenderer | null>(() => {
    if (isPreviewPmx.value) return "pmx";
    if (previewKind.value === "vrm") return "vrm";
    if (previewKind.value === "gltf") return "gltf";
    return null;
  });
  const previewGestureMode = computed<TakeoverMode>(() => {
    const policy = takeoverPolicy.value;
    const renderer = previewTakeoverRenderer.value;
    if (!policy || !renderer) return "legacy";
    return policy.modelModes[previewUrl.value]?.channels?.gesture
      ?? policy.rendererModes[renderer]?.gesture
      ?? policy.defaultMode;
  });
  const takeoverOn = computed(() => previewGestureMode.value === "active");
  const strandedBindingCount = computed(() => boundBySemantic.value.size);
  const takeoverBlockedBy = computed(() => {
    const policy = takeoverPolicy.value;
    const renderer = previewTakeoverRenderer.value;
    if (!policy || !renderer) return "";
    if (!policy.globalEnabled) return "接管总闸关着（PARTITA_TAKEOVER_ENABLED=0）";
    if (!policy.rendererEnabled[renderer]) return `${renderer} 渲染器的接管被环境变量关着`;
    if (!policy.channelEnabled.gesture) return "gesture 通道被全局关着";
    return "";
  });
  watch([takeoverPolicy, stageRef], () => {
    if (takeoverPolicy.value) stageRef.value?.applyTakeoverPolicy?.(takeoverPolicy.value);
  }, { immediate: true });

  function setTakeover(on: boolean) {
    const renderer = previewTakeoverRenderer.value;
    if (!renderer) return;
    wsSend({ type: "set_behavior_takeover", payload: {
      modelMode: { modelId: previewUrl.value, renderer, channel: "gesture", mode: on ? "active" : null },
    } });
  }
  function clipLabel(clip: AvatarClipInfo): string {
    const unassigned = capabilityView.value?.reported && !clip.executable && clip.motionClass === "authored_performance";
    const unavailable = capabilityView.value?.reported && !clip.executable && !unassigned;
    const shown = clip.label ?? clip.name;
    const bits = [
      clip.durationSec ? `${clip.durationSec.toFixed(1)}s` : "",
      clip.motionClass === "authored_performance" ? "整段演出" : clip.motionClass === "locomotion" ? "位移" : "",
      unassigned ? "待指定" : unavailable ? "渲染器没提供" : "",
    ].filter(Boolean);
    return bits.length ? `${shown}（${bits.join(" · ")}）` : shown;
  }
  function isMeaningfulAssetEntry(entry: AvatarAssetMapEntry | undefined): boolean {
    return Boolean(entry && (entry.kind || entry.semantic?.length || entry.triggers?.length || entry.pair || entry.emotion));
  }
  function bindSemantic(semantic: SemanticAction, resource: string) {
    const next: Record<string, AvatarAssetMapEntry> = {};
    for (const [name, entry] of Object.entries(assetMap.value)) {
      const kept = (entry?.semantic ?? []).filter((s) => s !== semantic);
      const rest: AvatarAssetMapEntry = { ...entry };
      if (kept.length) rest.semantic = kept; else delete rest.semantic;
      if (isMeaningfulAssetEntry(rest)) next[name] = rest;
    }
    if (resource) {
      const prior = next[resource] ?? {};
      next[resource] = { ...prior, semantic: [...new Set([...(prior.semantic ?? []), semantic])] };
    }
    assetMap.value = next;
    pushAssetMap(previewUrl.value, next);
  }
  const autoBindablePreview = computed(() => planAutoBind(
    bindableClips.value.map((clip) => ({ name: clip.name, ...(clip.label ? { label: clip.label } : {}) })),
    new Set(boundBySemantic.value.keys()),
    new Set(boundBySemantic.value.values()),
  ));
  const showAutoBindPlan = ref(false);
  function semanticLabel(semantic: SemanticAction): string {
    return SEMANTIC_LABELS.find((item) => item.v === semantic)?.label ?? semantic;
  }
  function autoBindByName() {
    const plan = autoBindablePreview.value;
    if (!plan.length) { bindingStatus.value = "按名字没找到还能补的绑定——剩下的得手动指定。"; return; }
    const next: Record<string, AvatarAssetMapEntry> = {};
    for (const [name, entry] of Object.entries(assetMap.value)) {
      if (isMeaningfulAssetEntry(entry)) next[name] = { ...entry };
    }
    for (const { semantic, resource } of plan) {
      const prior = next[resource] ?? {};
      next[resource] = { ...prior, semantic: [...new Set([...(prior.semantic ?? []), semantic])] };
    }
    assetMap.value = next;
    pushAssetMap(previewUrl.value, next);
    showAutoBindPlan.value = false;
    const shared = plan.filter((item) => item.shared).length;
    bindingStatus.value = `按名字补了 ${plan.length} 条${shared ? `（其中 ${shared} 条和别的语义共用同一段素材）` : ""}。不满意的逐条改就行。`;
  }

  function previewSemantic(semantic: SemanticAction) {
    const name = boundBySemantic.value.get(semantic) ?? bindingStatusBySemantic.value.get(semantic)?.resource;
    if (!name) { bindingStatus.value = "这个动作还没有可播的实现。"; return; }
    const ok = stagePlay(name);
    bindingStatus.value = ok === false ? `试播失败：${name}（渲染器没接受这个动作）` : `试播：${name}`;
  }
  const bindingStatus = ref("");
  function reportPreviewCapabilities(report: AvatarCapabilityReportPayload) {
    wsSend({ type: "avatar_capabilities", payload: report });
  }
  function requestCapabilityView() {
    if (isConnected()) wsSend({ type: "get_avatar_capability", payload: { modelId: previewUrl.value } });
  }
  watch(previewUrl, () => { capabilityView.value = null; bindingStatus.value = ""; requestCapabilityView(); });

  const transformEnabled = computed(() => assetRows.value.some((r) => r.kind === "toggle"));
  const motionNames = computed(() => motionList.value.map((m) => m.name));
  function enableTransform(enter: string, exit: string, triggers: string[]) {
    if (!enter) return;
    const next = { ...assetMap.value };
    next[enter] = { kind: "toggle", ...(exit.trim() ? { pair: exit.trim() } : {}), ...(triggers.length ? { triggers } : {}) };
    if (exit.trim()) next[exit.trim()] = { kind: "other" };
    assetMap.value = next;
  }
  function disableTransform() {
    const t = assetRows.value.find((r) => r.kind === "toggle");
    if (!t) return;
    const next = { ...assetMap.value };
    delete next[t.name];
    next[t.name] = { kind: "other" };
    if (t.pair) { delete next[t.pair]; next[t.pair] = { kind: "other" }; }
    assetMap.value = next;
  }
  const tfDraftEnter = ref("");
  const tfDraftExit = ref("");
  const tfDraftTriggers = ref("");
  function syncTfDraft() {
    const t = assetRows.value.find((r) => r.kind === "toggle");
    if (t) {
      tfDraftEnter.value = t.name;
      tfDraftExit.value = t.pair ?? "";
      tfDraftTriggers.value = t.triggers.join("、") ?? "";
    }
  }
  watch([previewUrl, assetRows], syncTfDraft, { deep: true, immediate: true });
  function applyTransform() {
    const enter = tfDraftEnter.value.trim();
    const exit = tfDraftExit.value.trim();
    if (!enter) return;
    disableTransform();
    enableTransform(enter, exit, parseTriggers(tfDraftTriggers.value));
    saveAssetMapCfg();
  }
  function removeTransform() {
    disableTransform();
    saveAssetMapCfg();
  }
  function previewTransformEnter() { if (tfDraftEnter.value) stagePlay(tfDraftEnter.value); }
  function previewTransformExit() { if (tfDraftExit.value) stagePlay(tfDraftExit.value); }
  watch(previewUrl, resetModelLists);
  watch(previewUrl, () => { adminAvatarMap.value = []; sendPreviewAvatarAssets(); });

  async function sendPreviewAvatarAssets() {
    if (!isConnected()) return;
    if (!isPreviewLive2D.value) return;
    try {
      const a = await extractAvatarAssets(previewUrl.value);
      wsSend({
        type: "avatar_assets",
        payload: {
          modelId: previewUrl.value,
          expressions: a.expressions.map((e) => ({ name: e.name, params: e.params.map((p) => ({ id: p.id, value: p.value })) })),
          motions: a.motions.map((m) => ({ name: m.name, group: m.group, moved: m.moved })),
        },
      });
    } catch {  }
  }

  onMounted(() => {
    faceTimer = window.setInterval(pollFaceState, 300);
  });

  onUnmounted(() => {
    if (faceTimer) clearInterval(faceTimer);
    if (facePreviewTimer) clearTimeout(facePreviewTimer);
    for (const t of previewTapSeq) window.clearTimeout(t);
    previewTapSeq = [];
  });

  function handleStudioMessage(msg: ServerToClient) {
    if (msg.type === "avatar_settings") {
      if (!previewRestored && msg.payload.current && avatarKindOf(msg.payload.current) !== "sprite") {
        previewUrl.value = msg.payload.current;
        previewRestored = true;
      }
    } else if (msg.type === "avatar_capability") {
      if (msg.payload.modelId === previewUrl.value) capabilityView.value = msg.payload;
    } else if (msg.type === "behavior_takeover_config") {
      takeoverPolicy.value = msg.payload;
    } else if (msg.type === "avatar_map") {
      if (msg.payload.modelId === previewUrl.value) adminAvatarMap.value = msg.payload.items;
    }
  }

  return {
    avatarOpts,
    live2dAvatarOpts,
    tunableAvatarOpts,
    previewUrl,
    previewKind,
    isPreviewLive2D,
    isPreviewIki,
    isPreviewJ4,
    isPreviewThree,
    isPreviewPmx,
    isPreviewSprite,
    previewHasBody,
    previewIkiBust,
    previewIkiSpeaking,
    previewIkiPoke,
    previewIkiIdleAct,
    triggerPreviewIkiAction,
    previewSpriteBust,
    previewSpriteSpeaking,
    previewSpriteTap,
    previewSpritePoke,
    previewSpriteCursor,
    previewSpriteStates,
    previewSpriteManualState,
    previewSpriteSlotTab,
    previewSpriteSyncPet,
    previewSpriteHoldPet,
    previewSpriteSlotList,
    filteredPreviewSpriteSlots,
    onPreviewSpriteCapabilities,
    triggerPreviewSpriteSlot,
    clearPreviewSpriteSlot,
    onPreviewStageMove,
    onPreviewStageLeave,
    previewTapSeq,
    triggerPreviewSpriteTap,
    previewBox,
    importInput,
    ikiInput,
    importBusy,
    importStatus,
    chooseImportFolder,
    chooseIkiFile,
    onIkiFile,
    onImportFolder,
    threeInput,
    threeName,
    threeFile,
    threeBusy,
    threeStatus,
    chooseThreeFile,
    onThreeFile,
    pmxFile,
    pmxName,
    pmxBusy,
    pmxStatus,
    pmxInput,
    choosePmx,
    onPmxPicked,
    importPmx,
    importThree,
    shapeMode,
    shapeLibOpen,
    shapeLibTab,
    openSpriteMaker,
    swayCfg,
    previewRestored,
    saveSwayCfg,
    resetSwayCfg,
    frameCfg,
    saveFrameCfg,
    resetFrameCfg,
    cardCfg,
    CARD_AREA_W,
    CARD_AREA_H,
    previewScale,
    cardBoxStyle,
    previewFullH,
    topReservePx,
    botReservePx,
    clampCardW,
    clampCardH,
    onCardWInput,
    onCardHInput,
    cardRz,
    cardRzDown,
    cardRzMove,
    cardRzUp,
    saveCardCfg,
    resetCardCfg,
    threeCfg,
    saveThreeCfg,
    resetThreeCfg,
    saveThreePanel,
    POSTURE_EMOS,
    POSTURE_LABELS,
    postureCfg,
    postureEmotion,
    FACE_TEST_EMOS,
    faceMouth,
    faceEnergy,
    faceMood,
    faceIntensity,
    faceState,
    faceTimer,
    bodyFitHint,
    pollFaceState,
    faceMorphs,
    faceScanStatus,
    faceScannedFor,
    scanFaceMorphs,
    faceEmotionMorphs,
    addFaceEmotionMorph,
    removeFaceEmotionMorph,
    faceMorphLabel,
    FACE_PREVIEW_MS,
    facePreviewTimer,
    previewFaceEmotion,
    setTestEmotion,
    previewFaceMap,
    faceEmotionSupported,
    faceEmotionTitle,
    clonePosture,
    postureVal,
    setPostureVal,
    resetPostureEmotion,
    savePostureCfg,
    resetPostureCfg,
    stageRef,
    stagePlay,
    listsReady,
    loadModelLists,
    resetModelLists,
    hideParts,
    partList,
    partSearch,
    flashPartId,
    hideDirty,
    filteredParts,
    togglePartHidden,
    saveHide,
    resetHide,
    motionList,
    swaySourceOptions,
    excludeM,
    toggleExcludeM,
    previewMotion,
    previewSwaySource,
    saveMotions,
    resetMotions,
    exprList,
    emoMap,
    EMO_PRESETS,
    EMO_DEFAULTS,
    emotionTagRowId,
    emotionTagRows,
    newEmotionTag,
    emotionCopyTarget,
    selectedEmotion,
    quickBindName,
    emotionTestStatus,
    presetEmotions,
    otherAvatarOpts,
    emotionDisplay,
    saveEmotionTags,
    currentEmotionLabels,
    syncEmotionRows,
    cleanEmotionRows,
    fallbackEmotionValue,
    remapEmotionReferences,
    commitEmotionRows,
    addEmotionTag,
    removeEmotionTag,
    applyEmotionTagsToTarget,
    emotionOptions,
    selectEmotionRow,
    setEmo,
    onEmoSelect,
    previewExpr,
    saveEmoMap,
    resetEmoMap,
    adminAvatarMap,
    assetMap,
    ASSET_KINDS,
    INTENSITY_LAYERS,
    autoAssetByName,
    parseTriggers,
    assetRows,
    resourceHealth,
    previewAvatarMap,
    emotionBinding,
    filteredAssetRows,
    quickBindOptions,
    setAssetKind,
    onAssetKindSelect,
    setAssetPair,
    setAssetEmotion,
    setAssetIntensity,
    setAssetTriggers,
    quickBindEmotionAsset,
    previewAsset,
    testSelectedEmotion,
    saveAssetMapCfg,
    resetAssetMapCfg,
    capabilityView,
    SEMANTIC_LABELS,
    boundBySemantic,
    bindingStatusBySemantic,
    bindableClips,
    accentMorphs,
    effectiveResource,
    facesFor,
    addFaceToAction,
    removeFaceFromAction,
    takeoverPolicy,
    previewTakeoverRenderer,
    previewGestureMode,
    takeoverOn,
    strandedBindingCount,
    takeoverBlockedBy,
    setTakeover,
    clipLabel,
    isMeaningfulAssetEntry,
    bindSemantic,
    autoBindablePreview,
    showAutoBindPlan,
    semanticLabel,
    autoBindByName,
    previewSemantic,
    bindingStatus,
    reportPreviewCapabilities,
    requestCapabilityView,
    transformEnabled,
    motionNames,
    enableTransform,
    disableTransform,
    tfDraftEnter,
    tfDraftExit,
    tfDraftTriggers,
    syncTfDraft,
    applyTransform,
    removeTransform,
    previewTransformEnter,
    previewTransformExit,
    sendPreviewAvatarAssets,
    handleStudioMessage,
  };
}
