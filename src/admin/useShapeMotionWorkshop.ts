import { computed, ref, type ComputedRef, type Ref } from "vue";
import type { SemanticAction } from "../../shared/behavior/SemanticAction";
import type { FbxMotionIntakeResult } from "../../shared/embodiment/AssetCapabilities";
import { AVATAR_BASE } from "../avatars";
import { avatarKindOf } from "../avatarKind";
import { importedAvatars, pushImported } from "../avatarSettings";

export interface ShapeMotionWorkshopDeps {
  previewUrl: Ref<string>;
  isPreviewPmx: ComputedRef<boolean>;
  stageRef: Ref<{ reloadMotions?: () => void | Promise<void> } | null>;
  bindableClips: ComputedRef<Array<{ name: string; label?: string }>>;
  requestCapabilityView: () => void;
  spriteCharacter: Ref<string>;
  isConnected: () => boolean;
  wsSend: (msg: unknown) => void;
}

export function useShapeMotionWorkshop(deps: ShapeMotionWorkshopDeps) {
  const { previewUrl, isPreviewPmx, stageRef, bindableClips, requestCapabilityView, spriteCharacter, isConnected, wsSend } = deps;

  type MotionCatalogItem = {
    source: { assetId: string; format: string; originalFileName: string; byteLength: number; importedAt: string };
    binding: { modelIds: string[]; globallyAvailable: boolean; semanticActions?: SemanticAction[] };
  };
  const MOTION_BODY_FIT: Record<string, { body: string; native: boolean; note: string }> = {
    vrma: { body: "VRM", native: true, note: "原生，直接播不会变形" },
    vmd: { body: "MMD / PMX", native: true, note: "原生，直接播不会变形" },
    fbx: { body: "VRM", native: false, note: "需重定向，可能变形；建议先转成 VRMA" },
  };
  const motionCatalog = ref<MotionCatalogItem[]>([]);
  const motionFiles = ref<File[]>([]);
  const motionScope = ref<"model" | "global">("global");
  const motionBusy = ref(false);
  const motionStatus = ref("");
  const motionInput = ref<HTMLInputElement | null>(null);
  function chooseMotionFiles() { motionInput.value?.click(); }
  function onMotionFilesPicked(e: Event) {
    const input = e.target as HTMLInputElement;
    motionFiles.value = [...(input.files ?? [])];
    input.value = "";
  }
  type Live2dLearnedMotion = { id: string; label: string; fileName: string; url: string; duration: number; triggers: string[]; source: string; createdAt: number };
  const live2dMotions = ref<Live2dLearnedMotion[]>([]);
  const videoMotionInput = ref<HTMLInputElement | null>(null);
  const videoMotionFile = ref<File | null>(null);
  const videoMotionName = ref("");
  const videoMotionStart = ref(0);
  const videoMotionDuration = ref(8);
  const videoMotionSemantic = ref("");
  const videoMotionBackend = ref<"auto" | "mediapipe" | "gvhmr">("auto");
  const videoMotionWantVrma = ref(true);
  const videoMotionWantVmd = ref(true);
  const videoMotionWantLive2d = ref(true);
  const videoMotionBusy = ref(false);
  const videoMotionStatus = ref("");
  type MotionHwPreflight = {
    gpuName: string;
    vramTotalMb: number;
    vramFreeMb: number;
    ollamaLoadedModels: Array<{ name: string; vramMb: number }>;
    gvhmrInstalled: boolean;
    estimatedGvhmrVramMb: number;
    recommendedBackend: "mediapipe" | "gvhmr";
    severity: "ok" | "warn" | "info";
    clearanceHint: string;
  };
  const motionHwPreflight = ref<MotionHwPreflight | null>(null);
  const motionHwBusy = ref(false);
  async function refreshMotionHwPreflight() {
    motionHwBusy.value = true;
    try {
      const r = await fetch(`${AVATAR_BASE}/__video_to_motion_preflight`);
      if (r.ok) motionHwPreflight.value = await r.json() as MotionHwPreflight;
    } catch {  } finally {
      motionHwBusy.value = false;
    }
  }
  async function clearOllamaVramForMotion() {
    motionHwBusy.value = true;
    try {
      const r = await fetch(`${AVATAR_BASE}/__video_to_motion_clear_vram`, { method: "POST" });
      if (r.ok) {
        const data = await r.json() as MotionHwPreflight & { unloaded?: string[] };
        motionHwPreflight.value = data;
        const list = data.unloaded?.length ? `已临时卸载：${data.unloaded.join("、")}` : "Ollama 当前未占用显存";
        videoMotionStatus.value = `${list}，当前空闲显存 ${(data.vramFreeMb / 1024).toFixed(1)} GB。`;
      }
    } catch {  } finally {
      motionHwBusy.value = false;
    }
  }
  function chooseVideoMotionFile() { videoMotionInput.value?.click(); }
  function onVideoMotionPicked(e: Event) {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0] ?? null;
    input.value = "";
    videoMotionFile.value = f;
    if (f && !videoMotionName.value.trim()) {
      videoMotionName.value = f.name.replace(/\.[^.]+$/, "").slice(0, 24);
    }
    videoMotionStatus.value = "";
    void refreshMotionHwPreflight();
  }
  async function refreshLive2dMotions() {
    try {
      const r = await fetch(`${AVATAR_BASE}/__live2d_motions`);
      if (!r.ok) return;
      const data = await r.json() as { items?: Live2dLearnedMotion[] };
      live2dMotions.value = Array.isArray(data.items) ? data.items : [];
    } catch {  }
  }
  async function extractMotionFromVideo() {
    const file = videoMotionFile.value;
    if (!file || videoMotionBusy.value) return;
    const targets = [
      videoMotionWantVrma.value ? "vrma" : "",
      videoMotionWantVmd.value ? "vmd" : "",
      videoMotionWantLive2d.value ? "live2d" : "",
    ].filter(Boolean);
    if (!targets.length) {
      videoMotionStatus.value = "请至少勾选一种目标动作格式（VRMA / VMD / Live2D）";
      return;
    }
    await refreshMotionHwPreflight();
    const hw = motionHwPreflight.value;
    const wantGpuGvhmr = videoMotionBackend.value === "gvhmr" || (videoMotionBackend.value === "auto" && Boolean(hw?.gvhmrInstalled));
    if (wantGpuGvhmr && hw && (hw.severity === "warn" || hw.vramFreeMb < hw.estimatedGvhmrVramMb)) {
      const go = window.confirm(
        `[显存让路提示]\n${hw.clearanceHint}\n\n是否仍继续以「${videoMotionBackend.value === "gvhmr" ? "GPU GVHMR" : "自动"}」模式提取？（点取消可先点「暂卸 Ollama 腾显存」或改选CPU 模式（不占显存））`,
      );
      if (!go) return;
    }
    videoMotionBusy.value = true;
    videoMotionStatus.value = wantGpuGvhmr
      ? "正在运行 GPU GVHMR 全身 3D 提姿并融合表情（建议期间暂停大型 3D 游戏，完成后会自动释放显存）…"
      : "正在用本机CPU 模式（不占显存） 提取视频姿态与面部关键帧（请稍候几秒）…";
    try {
      const fd = new FormData();
      fd.append("file", file, file.name);
      const qs = new URLSearchParams({
        name: videoMotionName.value.trim() || file.name.replace(/\.[^.]+$/, ""),
        targets: targets.join(","),
        backend: videoMotionBackend.value,
        start: String(Math.max(0, Number(videoMotionStart.value) || 0)),
        duration: String(Math.max(1, Math.min(12, Number(videoMotionDuration.value) || 8))),
        scope: motionScope.value,
      });
      if (motionScope.value === "model" && previewUrl.value) qs.set("modelId", previewUrl.value);
      if (videoMotionSemantic.value.trim()) qs.set("semantic", videoMotionSemantic.value.trim());
      const r = await fetch(`${AVATAR_BASE}/__video_to_motion?${qs.toString()}`, { method: "POST", body: fd });
      if (!r.ok) throw new Error(await r.text());
      const res = await r.json() as { label: string; duration: number; frameCount: number; backend?: string; backendNote?: string; saved: Record<string, unknown> };
      const kinds = Object.keys(res.saved || {}).map((k) => ({ vrma: "3D VRMA", vmd: "MMD VMD", live2d: "Live2D motion3" }[k] || k)).join(" + ");
      const engineTag = res.backend === "gvhmr" ? "GPU GVHMR" : "CPU MediaPipe";
      videoMotionStatus.value = `学会了「${res.label}」（${engineTag} · ${res.frameCount} 帧 / ${res.duration}s），已自动入库：${kinds}！${res.backendNote ? `（${res.backendNote}）` : ""}`;
      videoMotionFile.value = null;
      await Promise.all([refreshMotionCatalog(), refreshLive2dMotions()]);
      (stageRef.value as any)?.refreshExternalMotions?.();
    } catch (e) {
      videoMotionStatus.value = `提取失败：${e instanceof Error ? e.message : String(e)}`;
    } finally {
      videoMotionBusy.value = false;
    }
  }
  function previewLive2dExternalMotion(item: Live2dLearnedMotion) {
    (stageRef.value as any)?.playExternalMotion?.(item.url, item.duration);
  }
  async function deleteLive2dMotionItem(item: Live2dLearnedMotion) {
    try {
      await fetch(`${AVATAR_BASE}/__live2d_motion_delete?id=${encodeURIComponent(item.id)}`, { method: "POST" });
      await refreshLive2dMotions();
      (stageRef.value as any)?.refreshExternalMotions?.();
    } catch {  }
  }
  void refreshLive2dMotions();
  type MotionIdeaView = { id: string; title: string; platform: string; url: string; suggestedSlot: string; suggestedLabel: string; why: string; status: "pending" | "learned" | "dismissed"; learnedPrompt?: string };
  type MotionLearnStateView = {
    prefs: { enabled: boolean; fromRana: boolean; allow2dAiGen: boolean; dailyQuotaMax: number; dailyUsedCount: number };
    ranaReady: boolean;
    quotaRemaining: number;
    ideas: MotionIdeaView[];
  };
  const motionLearnState = ref<MotionLearnStateView | null>(null);
  const motionLearnBusy = ref(false);
  const motionLearnMsg = ref("");
  async function refreshMotionLearnState() {
    try {
      const r = await fetch(`${AVATAR_BASE}/__motion_learn_state`);
      if (r.ok) motionLearnState.value = await r.json() as MotionLearnStateView;
    } catch {  }
  }
  async function updateMotionLearnPref(patch: Record<string, unknown>) {
    try {
      const r = await fetch(`${AVATAR_BASE}/__motion_learn_prefs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (r.ok) {
        const res = await r.json() as { state?: MotionLearnStateView };
        if (res.state) motionLearnState.value = res.state;
      }
    } catch {  }
  }
  async function scanRanaMotionIdeas() {
    motionLearnBusy.value = true;
    motionLearnMsg.value = "正在从 rana 收藏库筛选动作灵感…";
    try {
      const r = await fetch(`${AVATAR_BASE}/__motion_learn_scan`, { method: "POST" });
      const res = await r.json() as { message?: string; state?: MotionLearnStateView };
      if (res.state) motionLearnState.value = res.state;
      motionLearnMsg.value = res.message || "扫描完成";
    } catch (e) {
      motionLearnMsg.value = `扫描失败：${e instanceof Error ? e.message : String(e)}`;
    } finally {
      motionLearnBusy.value = false;
    }
  }
  async function actOnMotionIdea(id: string, decision: "dismiss" | "learn") {
    try {
      const r = await fetch(`${AVATAR_BASE}/__motion_learn_decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, decision, characterDesc: spriteCharacter.value }),
      });
      const res = await r.json() as { message?: string; state?: MotionLearnStateView };
      if (res.state) motionLearnState.value = res.state;
      motionLearnMsg.value = res.message || "";
    } catch {  }
  }
  void refreshMotionLearnState();
  const genPrompt = ref("站着不动时的自然小动作，比如换重心、看看四周、理一下头发");
  const genCount = ref(4);
  const genBusy = ref(false);
  const genStatus = ref("");
  const genPending = ref(0);
  async function generateMotions() {
    if (!genPrompt.value.trim() || !isConnected()) return;
    genBusy.value = true;
    genPending.value = genCount.value;
    genStatus.value = `正在生成 ${genCount.value} 条…（每条约 5 秒）`;
    wsSend({ type: "generate_motion", payload: { prompt: genPrompt.value.trim(), count: genCount.value, bodyKind: isPreviewPmx.value ? "pmx" : "vrm" } });
  }
  async function onMotionSpec(payload: { spec: unknown | null; bodyKind: "vrm" | "pmx"; prompt: string; warnings?: string[]; error?: string }) {
    genPending.value = Math.max(0, genPending.value - 1);
    if (!payload.spec) {
      genStatus.value = `有一条生成失败：${payload.error ?? "未知原因"}`;
    } else {
      try {
        const isPmx = payload.bodyKind === "pmx";
        const spec = payload.spec as { name?: string; duration?: number; durationFrames?: number };
        const bytes: ArrayBuffer | Uint8Array = isPmx
          ? (await import("../embodiment/vmdWriter")).buildVMD(payload.spec as never)
          : (await import("../embodiment/vrmaBuilder.js")).buildVRMA(payload.spec as never);
        const ext = isPmx ? "vmd" : "vrma";
        const seconds = isPmx ? (spec.durationFrames ?? 0) / 30 : (spec.duration ?? 0);
        const name = `AI-${(spec.name || payload.prompt).replace(/[^\w一-龥-]/g, "_").slice(0, 30)}-${Date.now().toString(36).slice(-4)}.${ext}`;
        const fd = new FormData();
        fd.append("file", new File([bytes as BlobPart], name, { type: "application/octet-stream" }), name);
        const scope = motionScope.value === "model" ? `?modelId=${encodeURIComponent(previewUrl.value)}` : "";
        const r = await fetch(`${AVATAR_BASE}/__import_motion_${ext}${scope}`, { method: "POST", body: fd });
        if (!r.ok) throw new Error(await r.text());
        genStatus.value = `已入库：${name}（${seconds.toFixed(1)}s）`
          + (payload.warnings?.length ? `｜注意：${payload.warnings.slice(0, 3).join("；")}${payload.warnings.length > 3 ? `（还有 ${payload.warnings.length - 3} 条）` : ""}` : "");
        await refreshMotionCatalog();
      } catch (err) {
        genStatus.value = `转换/入库失败：${err instanceof Error ? err.message : String(err)}`;
      }
    }
    if (genPending.value === 0) {
      genBusy.value = false;
      genStatus.value += "　全部完成。换到该模型后可在下面的语义动作绑定里选它。";
    }
  }
  async function refreshMotionCatalog() {
    try {
      const r = await fetch(`${AVATAR_BASE}/__motion_catalog`);
      const data = await r.json() as { items?: MotionCatalogItem[] };
      motionCatalog.value = data.items ?? [];
    } catch { motionCatalog.value = []; }
  }
  async function importMotions() {
    const files = motionFiles.value;
    if (!files.length) return;
    motionBusy.value = true;
    let ok = 0; const failed: string[] = [];
    for (const file of files) {
      const ext = file.name.toLowerCase().split(".").pop() ?? "";
      if (ext !== "vrma" && ext !== "vmd") { failed.push(`${file.name}（只收 .vrma / .vmd；fbx 请用上面那个动作导入）`); continue; }
      try {
        const fd = new FormData();
        fd.append("file", file, file.name);
        const scope = motionScope.value === "model" ? `?modelId=${encodeURIComponent(previewUrl.value)}` : "";
        const r = await fetch(`${AVATAR_BASE}/__import_motion_${ext}${scope}`, { method: "POST", body: fd });
        if (!r.ok) throw new Error(await r.text());
        ok++;
      } catch (err) { failed.push(`${file.name}（${err instanceof Error ? err.message : String(err)}）`); }
    }
    motionFiles.value = [];
    motionBusy.value = false;
    motionStatus.value = `导入 ${ok} 个动作${failed.length ? `；${failed.length} 个失败：${failed.slice(0, 2).join("、")}` : ""}。` +
      (ok ? "换到该模型后就能在下面的「语义动作绑定」里选它了。" : "");
    await refreshMotionCatalog();
  }
  function clipDisplayName(name: string | undefined): string {
    if (!name) return "";
    return bindableClips.value.find((clip) => clip.name === name)?.label ?? name;
  }
  function motionFitOf(format: string) { return MOTION_BODY_FIT[format] ?? { body: "未知", native: false, note: "" }; }
  function motionScopeLabel(item: MotionCatalogItem): string {
    if (item.binding.globallyAvailable) return "所有模型";
    const n = item.binding.modelIds.length;
    return n ? `${n} 个模型` : "未绑定模型";
  }
  const scopeBusy = ref("");
  async function setMotionScope(item: MotionCatalogItem, scope: "global" | "model") {
    scopeBusy.value = item.source.assetId;
    try {
      const model = scope === "model" ? `&modelId=${encodeURIComponent(previewUrl.value)}` : "";
      const r = await fetch(`${AVATAR_BASE}/__motion_scope?assetId=${encodeURIComponent(item.source.assetId)}&scope=${scope}${model}`, { method: "POST" });
      if (!r.ok) throw new Error(await r.text());
      motionStatus.value = `「${item.source.originalFileName}」改为${scope === "global" ? "所有模型可用" : "只给当前模型"}。`;
      await refreshMotionCatalog();
      requestCapabilityView();
    } catch (err) {
      motionStatus.value = `改适用范围失败：${err instanceof Error ? err.message : String(err)}`;
    } finally { scopeBusy.value = ""; }
  }
  async function makeAllMotionsGlobal() {
    scopeBusy.value = "all";
    try {
      const r = await fetch(`${AVATAR_BASE}/__motion_scope_all_global`, { method: "POST" });
      if (!r.ok) throw new Error(await r.text());
      const data = await r.json() as { changed?: number };
      motionStatus.value = data.changed
        ? `已把 ${data.changed} 条动作改成所有模型可用。`
        : "动作库里本来就都是全局可用的，没有需要改的。";
      await refreshMotionCatalog();
      requestCapabilityView();
    } catch (err) {
      motionStatus.value = `批量改适用范围失败：${err instanceof Error ? err.message : String(err)}`;
    } finally { scopeBusy.value = ""; }
  }
  const modelScopedCount = computed(() => motionCatalog.value.filter((item) => !item.binding.globallyAvailable).length);
  const importedList = computed(() => importedAvatars());

  async function deleteMotion(item: MotionCatalogItem) {
    const semantics = item.binding.semanticActions ?? [];
    const warn = semantics.length
      ? `\n\n它正被这些动作用着：${semantics.join("、")}。删掉之后这些动作会退回其它片段或没有表现。`
      : "";
    if (!confirm(`确定删除「${item.source.originalFileName}」？${warn}\n\n文件会从素材库里真的删掉，无法撤销。`)) return;
    scopeBusy.value = item.source.assetId;
    try {
      const r = await fetch(`${AVATAR_BASE}/__motion_delete?assetId=${encodeURIComponent(item.source.assetId)}`, { method: "POST" });
      if (!r.ok) throw new Error(await r.text());
      motionStatus.value = `已删除「${item.source.originalFileName}」${semantics.length ? `（原本绑着 ${semantics.join("、")}）` : ""}。`;
      await refreshMotionCatalog();
      requestCapabilityView();
    } catch (err) {
      motionStatus.value = `删除失败：${err instanceof Error ? err.message : String(err)}`;
    } finally { scopeBusy.value = ""; }
  }

  const avatarBusy = ref("");
  const renamingRel = ref("");
  const renamingName = ref("");
  function startRename(entry: { label: string; rel: string }) {
    renamingRel.value = entry.rel;
    renamingName.value = entry.label;
  }
  function commitRename(entry: { label: string; rel: string }) {
    if (renamingRel.value !== entry.rel) return;
    const name = renamingName.value.trim();
    renamingRel.value = "";
    if (!name || name === entry.label) return;
    pushImported(importedAvatars().map((it) => (it.rel === entry.rel ? { ...it, label: name } : it)));
    motionStatus.value = `已改名：「${entry.label}」→「${name}」。`;
  }

  async function deleteAvatar(entry: { label: string; rel: string }) {
    const inUse = previewUrl.value.includes(entry.rel);
    if (!confirm(`确定删除形象「${entry.label}」？${inUse ? "\n\n它正是当前预览的形象。" : ""}`
      + "\n\n模型文件会从磁盘上真的删掉，无法撤销（动作素材库不受影响）。")) return;
    avatarBusy.value = entry.rel;
    try {
      const keep = importedAvatars().filter((it) => it.rel !== entry.rel).map((it) => `keep=${encodeURIComponent(it.rel)}`).join("&");
      const r = await fetch(`${AVATAR_BASE}/__avatar_delete?rel=${encodeURIComponent(entry.rel)}${keep ? `&${keep}` : ""}`, { method: "POST" });
      if (!r.ok) throw new Error(await r.text());
      const data = await r.json() as { keptForOthers?: boolean; files?: number };
      pushImported(importedAvatars().filter((it) => it.rel !== entry.rel));
      motionStatus.value = data.keptForOthers
        ? `「${entry.label}」已从列表移除；它和别的形象共用同一个目录，文件保留了。`
        : `已删除形象「${entry.label}」（${data.files ?? 0} 个文件）。`;
    } catch (err) {
      motionStatus.value = `删除形象失败：${err instanceof Error ? err.message : String(err)}`;
    } finally { avatarBusy.value = ""; }
  }

  const fbxMotionInput = ref<HTMLInputElement | null>(null);
  const fbxMotionFile = ref<File | null>(null);
  const fbxMotionBusy = ref(false);
  const fbxMotionStatus = ref("");
  function chooseFbxMotion() { fbxMotionInput.value?.click(); }
  function onFbxMotionFile(e: Event) {
    const input = e.target as HTMLInputElement;
    fbxMotionFile.value = input.files?.[0] ?? null;
    input.value = "";
    fbxMotionStatus.value = "";
  }
  async function importFbxMotion() {
    const file = fbxMotionFile.value;
    if (!file) return;
    fbxMotionBusy.value = true;
    fbxMotionStatus.value = "正在扫描骨骼与动画轨道…";
    try {
      const { inspectFbxMotion } = await import("../embodiment/FbxMotionIntake");
      const kind = avatarKindOf(previewUrl.value);
      const intake = await inspectFbxMotion(file, kind === "vrm" || kind === "gltf" ? previewUrl.value : undefined);
      const fd = new FormData();
      fd.append("file", file, file.name);
      fd.append("profile", new Blob([JSON.stringify(intake)], { type: "application/json" }), "asset-control-profile.json");
      const response = await fetch(`${AVATAR_BASE}/__import_motion_fbx`, { method: "POST", body: fd });
      if (!response.ok) throw new Error(await response.text());
      const result = await response.json() as FbxMotionIntakeResult;
      const classes = [...new Set(result.profiles.map((profile) => profile.motionClass))].join(" / ");
      const tracks = result.profiles.reduce((sum, profile) => sum + profile.tracks.length, 0);
      fbxMotionStatus.value = `已保留原始 FBX，扫描 ${result.profiles.length} 个 clip、${tracks} 条轨道（${classes}）。3D 真实动作接管仍关闭。`;
    } catch (error) {
      fbxMotionStatus.value = `FBX 导入失败：${error instanceof Error ? error.message : String(error)}`;
    } finally {
      fbxMotionBusy.value = false;
    }
  }

  return {
    MOTION_BODY_FIT,
    motionCatalog,
    motionFiles,
    motionScope,
    motionBusy,
    motionStatus,
    motionInput,
    chooseMotionFiles,
    onMotionFilesPicked,
    live2dMotions,
    videoMotionInput,
    videoMotionFile,
    videoMotionName,
    videoMotionStart,
    videoMotionDuration,
    videoMotionSemantic,
    videoMotionBackend,
    videoMotionWantVrma,
    videoMotionWantVmd,
    videoMotionWantLive2d,
    videoMotionBusy,
    videoMotionStatus,
    motionHwPreflight,
    motionHwBusy,
    refreshMotionHwPreflight,
    clearOllamaVramForMotion,
    chooseVideoMotionFile,
    onVideoMotionPicked,
    refreshLive2dMotions,
    extractMotionFromVideo,
    previewLive2dExternalMotion,
    deleteLive2dMotionItem,
    motionLearnState,
    motionLearnBusy,
    motionLearnMsg,
    refreshMotionLearnState,
    updateMotionLearnPref,
    scanRanaMotionIdeas,
    actOnMotionIdea,
    genPrompt,
    genCount,
    genBusy,
    genStatus,
    genPending,
    generateMotions,
    onMotionSpec,
    refreshMotionCatalog,
    importMotions,
    clipDisplayName,
    motionFitOf,
    motionScopeLabel,
    scopeBusy,
    setMotionScope,
    makeAllMotionsGlobal,
    modelScopedCount,
    importedList,
    deleteMotion,
    avatarBusy,
    renamingRel,
    renamingName,
    startRename,
    commitRename,
    deleteAvatar,
    fbxMotionInput,
    fbxMotionFile,
    fbxMotionBusy,
    fbxMotionStatus,
    chooseFbxMotion,
    onFbxMotionFile,
    importFbxMotion,
  };
}
