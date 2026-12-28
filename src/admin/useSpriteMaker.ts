import { computed, onUnmounted, reactive, ref } from "vue";
import { unzipSync } from "fflate";
import { SPRITE_SLOTS, spriteSlotGroups as spriteSlotGroupsShared } from "../../shared/embodiment/SpriteStates";
import { planShimejiPackMapping } from "../../shared/embodiment/shimejiImport";
import {
  CHROMA_RGB,
  buildMasterSpritePrompt,
  parseDroppedSpriteStem,
  slotPromptsForMasterMode,
  slotsForPackTier,
  type SpriteAnimatedSubmode,
  type SpriteGenCapability,
  type SpritePackTier,
} from "../../shared/embodiment/SpritePrompts";
import { AVATAR_BASE } from "../avatars";
import { importedAvatars, pushImported } from "../avatarSettings";
import { removeChromaBackground } from "./chromaKey";

export function useSpriteMaker() {
  const spriteSlotGroups = computed(() => spriteSlotGroupsShared());
  const spriteName = ref("");
  const spriteFiles = reactive<Record<string, File | null>>({});
  const spritePreviews = reactive<Record<string, string>>({});
  const spritePreviewIsVideo = reactive<Record<string, boolean>>({});
  const spriteExtraVariants = reactive<Record<string, File[]>>({});
  const spriteCustomActions = ref<Array<{ slug: string; label: string; file: File | null; preview: string; isVideo: boolean }>>([]);
  const customActionDraftLabel = ref("");
  const spriteFilledCount = computed(() => {
    const base = SPRITE_SLOTS.filter((s) => spritePreviews[s.key]).length;
    const extra = Object.values(spriteExtraVariants).reduce((n, arr) => n + arr.length, 0);
    const custom = spriteCustomActions.value.filter((a) => !!a.file).length;
    return base + extra + custom;
  });
  const spriteCanImportExisting = computed(() => {
    const n = spriteName.value.trim();
    return !!n && importedAvatars().some((it) => it.label === n);
  });

  const spriteCharacter = ref("");
  const promptOpen = ref(false);
  const promptCapability = ref<SpriteGenCapability>("static");
  const promptAnimatedSubmode = ref<SpriteAnimatedSubmode>("direct_gif");
  const promptPackTier = ref<SpritePackTier>("standard");
  const copiedKey = ref("");
  const masterPromptSlotCount = computed(() => slotsForPackTier(promptPackTier.value).length);
  const masterSpritePromptText = computed(() => buildMasterSpritePrompt({
    capability: promptCapability.value,
    animatedSubmode: promptAnimatedSubmode.value,
    tier: promptPackTier.value,
    character: spriteCharacter.value,
  }));
  const spritePrompts = computed(() => slotPromptsForMasterMode({
    capability: promptCapability.value,
    animatedSubmode: promptAnimatedSubmode.value,
    tier: promptPackTier.value,
    character: spriteCharacter.value,
  }));
  async function copyPrompt(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copiedKey.value = key;
      setTimeout(() => { if (copiedKey.value === key) copiedKey.value = ""; }, 1400);
    } catch {  }
  }

  function addCustomSpriteActionSlot() {
    const label = customActionDraftLabel.value.trim().slice(0, 16);
    if (!label) return;
    const idx = spriteCustomActions.value.length + 1;
    const ascii = label.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const slug = (ascii || `act${idx}`).slice(0, 18);
    spriteCustomActions.value.push({ slug, label, file: null, preview: "", isVideo: false });
    customActionDraftLabel.value = "";
  }

  function removeCustomSpriteActionSlot(index: number) {
    const item = spriteCustomActions.value[index];
    if (item?.preview) URL.revokeObjectURL(item.preview);
    spriteCustomActions.value.splice(index, 1);
  }

  async function onCustomSpriteActionFile(index: number, ev: Event) {
    const input = ev.target as HTMLInputElement;
    const f = input.files?.[0] ?? null;
    input.value = "";
    const item = spriteCustomActions.value[index];
    if (!item) return;
    let use = f;
    const isVid = !!f && (/^video\//i.test(f.type) || /\.(mp4|webm|mov|m4v)$/i.test(f.name));
    if (f && !isVid) {
      const r = await removeChromaBackground(f, CHROMA_RGB);
      use = r.file;
      if (r.keyed) keyedCount.value++;
    }
    item.file = use;
    item.isVideo = isVid;
    if (item.preview) URL.revokeObjectURL(item.preview);
    item.preview = use ? URL.createObjectURL(use) : "";
  }

  const dropHint = ref("");
  const spriteBatchInput = ref<HTMLInputElement | null>(null);
  const SPRITE_MEDIA_MIME: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".apng": "image/apng",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".m4v": "video/mp4",
  };

  function chooseSpriteBatch() {
    spriteBatchInput.value?.click();
  }

  async function onSpriteBatchPicked(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const list = Array.from(input.files ?? []);
    input.value = "";
    if (!list.length) return;
    await ingestSpriteFiles(list);
  }

  async function expandSpriteBatchFiles(rawFiles: File[]): Promise<{ files: File[]; zipCount: number; zipErrors: string[] }> {
    const expanded: File[] = [];
    let zipCount = 0;
    const zipErrors: string[] = [];
    for (const f of rawFiles) {
      if (/\.zip$/i.test(f.name) || f.type === "application/zip" || f.type === "application/x-zip-compressed") {
        zipCount++;
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          const entries = unzipSync(bytes);
          for (const [entryPath, data] of Object.entries(entries)) {
            if (!data || data.length === 0) continue;
            const cleanPath = entryPath.replace(/\\/g, "/");
            if (cleanPath.endsWith("/") || cleanPath.includes("__MACOSX/")) continue;
            const baseName = cleanPath.split("/").pop() || "";
            if (!baseName || baseName.startsWith("._") || baseName.startsWith(".")) continue;
            const extMatch = baseName.match(/(\.[a-z0-9]+)$/i);
            const ext = extMatch ? extMatch[1].toLowerCase() : "";
            const mime = SPRITE_MEDIA_MIME[ext];
            if (!mime) continue;
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            expanded.push(new File([copy], baseName, { type: mime }));
          }
        } catch {
          zipErrors.push(f.name);
        }
      } else {
        expanded.push(f);
      }
    }
    return { files: expanded, zipCount, zipErrors };
  }

  async function ingestSpriteFiles(rawFiles: File[]) {
    if (!rawFiles.length) return;
    const firstZipName = rawFiles.find((f) => /\.zip$/i.test(f.name))?.name.replace(/\.zip$/i, "").trim() ?? "";
    const { files, zipCount, zipErrors } = await expandSpriteBatchFiles(rawFiles);
    let hit = 0;
    let variantHits = 0;
    const miss: string[] = [];
    const unmatchedFiles: File[] = [];
    for (const f of files) {
      const parsed = parseDroppedSpriteStem(f.name);
      if (parsed) {
        if (parsed.variantIdx && parsed.variantIdx >= 2) {
          const arr = spriteExtraVariants[parsed.key] ?? [];
          arr.push(f);
          spriteExtraVariants[parsed.key] = arr;
          variantHits++;
        } else {
          await setSpriteFile(parsed.key, f);
        }
        hit++;
      } else {
        unmatchedFiles.push(f);
      }
    }
    let shimejiHits = 0;
    if (unmatchedFiles.length) {
      const byName = new Map(unmatchedFiles.map((f) => [f.name, f]));
      const plan = planShimejiPackMapping(unmatchedFiles.map((f) => f.name));
      for (const m of plan.mapped) {
        const f = byName.get(m.originalName);
        if (!f) continue;
        if (m.variantIdx && m.variantIdx >= 2) {
          const arr = spriteExtraVariants[m.slotKey] ?? [];
          arr.push(f);
          spriteExtraVariants[m.slotKey] = arr;
          variantHits++;
        } else if (!spriteFiles[m.slotKey]) {
          await setSpriteFile(m.slotKey, f);
        } else {
          const arr = spriteExtraVariants[m.slotKey] ?? [];
          arr.push(f);
          spriteExtraVariants[m.slotKey] = arr;
          variantHits++;
        }
        hit++;
        shimejiHits++;
      }
      for (const s of plan.skipped) miss.push(s);
      if (shimejiHits >= 3 && !spriteName.value.trim() && firstZipName) {
        spriteName.value = firstZipName.slice(0, 24);
      }
    }
    const parts: string[] = [];
    if (shimejiHits >= 3) {
      parts.push(`已识别 Shimeji 贴图包，自动映射 ${hit} 帧${variantHits ? `（含 ${variantHits} 份同槽多变体）` : ""}`);
    } else {
      parts.push(`${zipCount ? "已从压缩包自动匹配" : "已匹配"} ${hit} 份${variantHits ? `（含 ${variantHits} 份同槽变体）` : ""}`);
    }
    if (zipErrors.length) parts.push(`压缩包解压失败：${zipErrors.join("、")}`);
    if (miss.length) parts.push(`未识别已跳过：${miss.slice(0, 5).join("、")}${miss.length > 5 ? " 等" : ""}`);
    dropHint.value = parts.join("；");
  }

  const videoGenOpen = ref(false);
  const videoGenProvider = ref<"siliconflow" | "openai_compatible" | "custom">("siliconflow");
  const videoGenBaseUrl = ref("https://api.siliconflow.cn/v1/video/submit");
  const videoGenStatusUrl = ref("https://api.siliconflow.cn/v1/video/status");
  const videoGenModel = ref("Wan-AI/Wan2.1-I2V-14B-720P");
  const videoGenChromaMode = ref<"auto" | "magenta" | "green" | "none">("auto");
  const videoGenApiKey = ref("");
  const videoGenHasKey = ref(false);
  const videoGenKeyPreview = ref("");
  const videoGenTargetRel = ref("");
  const videoGenSlotKey = ref("wave");
  const videoGenAsVariant = ref(false);
  const videoGenPrompt = ref("");
  const videoGenBusy = ref(false);
  const videoGenStatus = ref("");
  const importedSpriteAvatars = computed(() =>
    importedAvatars().filter((it) => it.rel.endsWith("sprite.json")),
  );

  async function loadVideoGenConfigUi() {
    try {
      const r = await fetch(`${AVATAR_BASE}/__sprite_video_gen_config`);
      if (!r.ok) return;
      const j = await r.json() as {
        ok?: boolean;
        config?: {
          provider: "siliconflow" | "openai_compatible" | "custom";
          baseUrl: string;
          statusUrl: string;
          model: string;
          chromaMode: "auto" | "magenta" | "green" | "none";
          hasKey: boolean;
          keyPreview: string;
        };
      };
      if (j.config) {
        videoGenProvider.value = j.config.provider;
        videoGenBaseUrl.value = j.config.baseUrl;
        videoGenStatusUrl.value = j.config.statusUrl;
        videoGenModel.value = j.config.model;
        videoGenChromaMode.value = j.config.chromaMode;
        videoGenHasKey.value = j.config.hasKey;
        videoGenKeyPreview.value = j.config.keyPreview;
      }
      if (!videoGenTargetRel.value && importedSpriteAvatars.value.length) {
        videoGenTargetRel.value = importedSpriteAvatars.value[0].rel;
      }
    } catch {  }
  }

  async function saveVideoGenConfigUi() {
    videoGenStatus.value = "正在保存生视频 API 配置…";
    try {
      const r = await fetch(`${AVATAR_BASE}/__sprite_video_gen_config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: videoGenProvider.value,
          baseUrl: videoGenBaseUrl.value,
          statusUrl: videoGenStatusUrl.value,
          model: videoGenModel.value,
          chromaMode: videoGenChromaMode.value,
          ...(videoGenApiKey.value.trim() ? { apiKey: videoGenApiKey.value.trim() } : {}),
        }),
      });
      const j = await r.json() as { ok?: boolean; config?: { hasKey: boolean; keyPreview: string }; error?: string };
      if (!r.ok || !j.ok) throw new Error(j.error || "保存失败");
      videoGenHasKey.value = Boolean(j.config?.hasKey);
      videoGenKeyPreview.value = j.config?.keyPreview ?? "";
      videoGenApiKey.value = "";
      videoGenStatus.value = videoGenHasKey.value ? `已保存（当前 Key：${videoGenKeyPreview.value}）` : "已保存（尚未填 Key）";
    } catch (e) {
      videoGenStatus.value = `保存失败：${e instanceof Error ? e.message : String(e)}`;
    }
  }

  async function runVideoGenAutoSlot() {
    if (!videoGenTargetRel.value) {
      videoGenStatus.value = "请先选择一个已导入的 2D 差分形象";
      return;
    }
    videoGenBusy.value = true;
    videoGenStatus.value = "正在调用生视频 API 并自动抠图转透明 WebP（约 30~90 秒）…";
    try {
      const r = await fetch(`${AVATAR_BASE}/__sprite_video_gen_slot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rel: videoGenTargetRel.value,
          slotKey: videoGenSlotKey.value,
          asVariant: videoGenAsVariant.value,
          character: spriteCharacter.value,
          prompt: videoGenPrompt.value,
        }),
      });
      const j = await r.json() as { ok?: boolean; fileName?: string; slotKey?: string; chroma?: string; error?: string };
      if (!r.ok || !j.ok) throw new Error(j.error || "生成失败");
      videoGenStatus.value = `已生成并自动添加到动作槽：${j.fileName}（色键：${j.chroma || "auto"}），切换或刷新形象即可生效`;
    } catch (e) {
      videoGenStatus.value = `生成失败：${e instanceof Error ? e.message : String(e)}`;
    } finally {
      videoGenBusy.value = false;
    }
  }

  async function onSpriteDrop(ev: DragEvent) {
    const list = Array.from(ev.dataTransfer?.files ?? []);
    if (!list.length) return;
    await ingestSpriteFiles(list);
  }
  const spriteBusy = ref(false);
  const spriteStatus = ref("");
  async function setSpriteFile(key: string, f: File | null) {
    let use = f;
    const isVid = !!f && (/^video\//i.test(f.type) || /\.(mp4|webm|mov|m4v)$/i.test(f.name));
    if (f && !isVid) {
      const r = await removeChromaBackground(f, CHROMA_RGB);
      use = r.file;
      if (r.keyed) keyedCount.value++;
    }
    spriteFiles[key] = use;
    spritePreviewIsVideo[key] = isVid;
    if (spritePreviews[key]) URL.revokeObjectURL(spritePreviews[key]);
    spritePreviews[key] = use ? URL.createObjectURL(use) : "";
  }
  const keyedCount = ref(0);
  function onSpriteFile(key: string, ev: Event) {
    const input = ev.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length) return;
    void setSpriteFile(key, files[0]);
    if (files.length > 1) {
      spriteExtraVariants[key] = [...(spriteExtraVariants[key] ?? []), ...files.slice(1)];
    }
  }
  async function importSprite() {
    const name = spriteName.value.trim();
    if (!name || (!spriteFiles.default && !spriteCanImportExisting.value)) return;
    spriteBusy.value = true;
    spriteStatus.value = "正在上传并处理动图/去背…";
    try {
      const fd = new FormData();
      for (const s of SPRITE_SLOTS) {
        const f = spriteFiles[s.key];
        if (f) {
          const ext = (f.name.match(/\.[a-z0-9]+$/i)?.[0] || ".png").toLowerCase();
          fd.append(`file:${s.key}${ext}`, f, f.name);
        }
        const extras = spriteExtraVariants[s.key] ?? [];
        extras.forEach((ef, i) => {
          const ext = (ef.name.match(/\.[a-z0-9]+$/i)?.[0] || ".webp").toLowerCase();
          fd.append(`file:${s.key}_${i + 2}${ext}`, ef, ef.name);
        });
      }
      for (const ca of spriteCustomActions.value) {
        if (!ca.file) continue;
        const ext = (ca.file.name.match(/\.[a-z0-9]+$/i)?.[0] || ".webp").toLowerCase();
        fd.append(`file:action:${ca.slug}:${ca.label}${ext}`, ca.file, ca.file.name);
      }
      const r = await fetch(`${AVATAR_BASE}/__import_sprite?label=${encodeURIComponent(name)}`, { method: "POST", body: fd });
      if (!r.ok) throw new Error(await r.text());
      const res = await r.json() as { rel: string; label: string; stateCount: number; variantCount?: number; actionCount?: number; convertedCount?: number };
      if (!importedAvatars().some((it) => it.rel === res.rel)) pushImported([...importedAvatars(), { label: res.label, rel: res.rel }]);
      const extraInfo = [
        res.variantCount ? `${res.variantCount} 个多变体` : "",
        res.actionCount ? `${res.actionCount} 个自定义动作` : "",
        res.convertedCount ? `${res.convertedCount} 段视频已自动转透明 WebP` : "",
      ].filter(Boolean).join("、");
      spriteStatus.value = `已导入「${res.label}」，共 ${res.stateCount} 个状态${extraInfo ? `（${extraInfo}）` : ""}。可直接说「换成${res.label}」启用；同名再次上传可继续增量补动作。`;
    } catch (err) {
      spriteStatus.value = `导入失败：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      spriteBusy.value = false;
    }
  }

  onUnmounted(() => {
    for (const key of Object.keys(spritePreviews)) {
      if (spritePreviews[key]) {
        URL.revokeObjectURL(spritePreviews[key]);
        spritePreviews[key] = "";
      }
    }
    for (const ca of spriteCustomActions.value) {
      if (ca.preview) {
        URL.revokeObjectURL(ca.preview);
        ca.preview = "";
      }
    }
  });

  return {
    spriteSlotGroups,
    spriteName,
    spriteFiles,
    spritePreviews,
    spritePreviewIsVideo,
    spriteExtraVariants,
    spriteCustomActions,
    customActionDraftLabel,
    spriteFilledCount,
    spriteCanImportExisting,
    spriteCharacter,
    promptOpen,
    promptCapability,
    promptAnimatedSubmode,
    promptPackTier,
    copiedKey,
    masterPromptSlotCount,
    masterSpritePromptText,
    spritePrompts,
    copyPrompt,
    addCustomSpriteActionSlot,
    removeCustomSpriteActionSlot,
    onCustomSpriteActionFile,
    dropHint,
    spriteBatchInput,
    SPRITE_MEDIA_MIME,
    chooseSpriteBatch,
    onSpriteBatchPicked,
    expandSpriteBatchFiles,
    ingestSpriteFiles,
    onSpriteDrop,
    spriteBusy,
    spriteStatus,
    setSpriteFile,
    keyedCount,
    onSpriteFile,
    importSprite,
    videoGenOpen,
    videoGenProvider,
    videoGenBaseUrl,
    videoGenStatusUrl,
    videoGenModel,
    videoGenChromaMode,
    videoGenApiKey,
    videoGenHasKey,
    videoGenKeyPreview,
    videoGenTargetRel,
    videoGenSlotKey,
    videoGenAsVariant,
    videoGenPrompt,
    videoGenBusy,
    videoGenStatus,
    importedSpriteAvatars,
    loadVideoGenConfigUi,
    saveVideoGenConfigUi,
    runVideoGenAutoSlot,
  };
}
