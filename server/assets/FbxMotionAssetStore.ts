import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AssetControlProfile,
  DerivedAsset,
  FbxMotionIntakePayload,
  FbxMotionIntakeResult,
  MotionAssetBinding,
  MotionAssetCatalogEntry,
  RetargetedMotionCachePayload,
  RetargetedMotionCacheResult,
  SourceAsset,
} from "../../shared/embodiment/AssetCapabilities";
import { retargetCacheKeyMaterial } from "../../shared/embodiment/MotionRetarget";

function safeFileName(name: string): string {
  const cleaned = path.basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  return cleaned.toLowerCase().endsWith(".fbx") ? cleaned : `${cleaned || "motion"}.fbx`;
}

function relative(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}

function validatePayload(payload: FbxMotionIntakePayload): void {
  if (payload.schemaVersion !== 1) throw new Error("不支持的 FBX 扫描清单版本");
  if (!payload.scanner.trim() || !payload.scannerVersion.trim()) throw new Error("FBX 扫描器信息缺失");
  if (!Array.isArray(payload.profiles) || !payload.profiles.length) throw new Error("FBX 中没有可登记的动作轨道");
  for (const profile of payload.profiles) {
    if (profile.schemaVersion !== 1 || profile.sourceFormat !== "fbx") throw new Error("FBX AssetControlProfile 格式无效");
    if (!profile.clipName.trim() || !Array.isArray(profile.tracks) || !profile.tracks.length) throw new Error("FBX 动作没有可读取的轨道");
  }
}

export class FbxMotionAssetStore {
  constructor(private readonly rootDir: string) {}

  import(sourceBytes: Buffer, payload: FbxMotionIntakePayload, importedAt = new Date().toISOString()): FbxMotionIntakeResult {
    validatePayload(payload);
    if (!sourceBytes.length) throw new Error("FBX 原始文件为空");
    const sha256 = crypto.createHash("sha256").update(sourceBytes).digest("hex");
    const assetId = `source:sha256:${sha256}`;
    const sourceDir = path.join(this.rootDir, "sources", sha256);
    fs.mkdirSync(sourceDir, { recursive: true });
    const sourceMetadataPath = path.join(sourceDir, "source-asset.json");
    let source: SourceAsset;
    let legacyBoundModelId: string | undefined;
    if (fs.existsSync(sourceMetadataPath)) {
      const stored = JSON.parse(fs.readFileSync(sourceMetadataPath, "utf8")) as SourceAsset & { modelId?: string };
      const { modelId, ...canonical } = stored;
      legacyBoundModelId = modelId;
      source = canonical;
      if (source.assetId !== assetId || source.sha256 !== sha256 || source.byteLength !== sourceBytes.length) {
        throw new Error("stored source metadata does not match immutable FBX content");
      }
      const sourcePath = path.join(this.rootDir, ...source.storage.relativePath.split("/"));
      if (!fs.existsSync(sourcePath)) fs.writeFileSync(sourcePath, sourceBytes);
      else if (crypto.createHash("sha256").update(fs.readFileSync(sourcePath)).digest("hex") !== sha256) {
        throw new Error("managed FBX source bytes changed after import");
      }
      if (modelId !== undefined) fs.writeFileSync(sourceMetadataPath, JSON.stringify(source, null, 2), "utf8");
    } else {
      const sourcePath = path.join(sourceDir, safeFileName(payload.originalFileName));
      fs.writeFileSync(sourcePath, sourceBytes);
      source = {
        schemaVersion: 1,
        assetId,
        role: "motion",
        format: "fbx",
        originalFileName: payload.originalFileName,
        mediaType: "application/octet-stream",
        byteLength: sourceBytes.length,
        sha256,
        importedAt,
        storage: { kind: "managed_source", relativePath: relative(this.rootDir, sourcePath) },
      };
      fs.writeFileSync(sourceMetadataPath, JSON.stringify(source, null, 2), "utf8");
    }

    const bindingPath = path.join(sourceDir, "model-bindings.json");
    let binding: MotionAssetBinding = {
      schemaVersion: 1,
      sourceAssetId: assetId,
      modelIds: [],
      globallyAvailable: false,
      updatedAt: importedAt,
    };
    if (fs.existsSync(bindingPath)) {
      try { binding = JSON.parse(fs.readFileSync(bindingPath, "utf8")) as MotionAssetBinding; } catch {  }
    }
    const modelIds = new Set(binding.modelIds ?? []);
    if (legacyBoundModelId) modelIds.add(legacyBoundModelId);
    if (payload.modelId) modelIds.add(payload.modelId);
    binding = {
      schemaVersion: 1,
      sourceAssetId: assetId,
      modelIds: [...modelIds].sort(),
      globallyAvailable: binding.globallyAvailable || !payload.modelId,
      semanticActions: [...new Set([...(binding.semanticActions ?? []), ...(payload.semanticActions ?? [])])],
      updatedAt: importedAt,
    };
    fs.writeFileSync(bindingPath, JSON.stringify(binding, null, 2), "utf8");

    const cacheKey = crypto.createHash("sha256")
      .update(`${sha256}\0${payload.scanner}\0${payload.scannerVersion}`)
      .digest("hex");
    const cacheDir = path.join(this.rootDir, "derived", cacheKey);
    const profilePath = path.join(cacheDir, "asset-control-profile.json");
    fs.mkdirSync(cacheDir, { recursive: true });
    const profiles: AssetControlProfile[] = payload.profiles.map((profile) => ({ ...profile, sourceAssetId: assetId }));
    fs.writeFileSync(profilePath, JSON.stringify({ source, profiles, sourceSkeleton: payload.sourceSkeleton }, null, 2), "utf8");
    fs.writeFileSync(path.join(sourceDir, "motion-manifest.json"), JSON.stringify({ source, profiles, sourceSkeleton: payload.sourceSkeleton }, null, 2), "utf8");
    const derived: DerivedAsset = {
      schemaVersion: 1,
      cacheId: `derived:sha256:${cacheKey}`,
      kind: "asset_control_profile",
      sourceAssetId: assetId,
      sourceSha256: sha256,
      generator: payload.scanner,
      generatorVersion: payload.scannerVersion,
      generatedAt: importedAt,
      rebuildable: true,
      storage: { kind: "derived_cache", relativePath: relative(this.rootDir, profilePath) },
    };
    fs.writeFileSync(path.join(cacheDir, "derived-asset.json"), JSON.stringify(derived, null, 2), "utf8");
    return { source, derived, profiles };
  }

  list(modelId?: string): MotionAssetCatalogEntry[] {
    const sourceRoot = path.join(this.rootDir, "sources");
    if (!fs.existsSync(sourceRoot)) return [];
    const entries: MotionAssetCatalogEntry[] = [];
    for (const hash of fs.readdirSync(sourceRoot)) {
      const manifestPath = path.join(sourceRoot, hash, "motion-manifest.json");
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
          source: SourceAsset;
          profiles: AssetControlProfile[];
          sourceSkeleton?: MotionAssetCatalogEntry["sourceSkeleton"];
        };
        if (manifest.source.format !== "fbx") continue;
        const bindingPath = path.join(sourceRoot, hash, "model-bindings.json");
        const legacyModelId = (manifest.source as SourceAsset & { modelId?: string }).modelId;
        const binding: MotionAssetBinding = fs.existsSync(bindingPath)
          ? JSON.parse(fs.readFileSync(bindingPath, "utf8")) as MotionAssetBinding
          : {
              schemaVersion: 1,
              sourceAssetId: manifest.source.assetId,
              modelIds: legacyModelId ? [legacyModelId] : [],
              globallyAvailable: !legacyModelId,
              updatedAt: manifest.source.importedAt,
            };
        if (modelId && !binding.globallyAvailable && !binding.modelIds.includes(modelId)) continue;
        const { modelId: _legacyModelId, ...source } = manifest.source as SourceAsset & { modelId?: string };
        entries.push({
          source,
          sourceUrl: `/_asset-library/${source.storage.relativePath}`,
          profiles: manifest.profiles,
          ...(manifest.sourceSkeleton ? { sourceSkeleton: manifest.sourceSkeleton } : {}),
          binding,
        });
      } catch {  }
    }
    return entries.sort((left, right) => left.source.importedAt.localeCompare(right.source.importedAt));
  }

  listRetargeted(targetModelId: string): RetargetedMotionCachePayload[] {
    const root = path.join(this.rootDir, "derived");
    if (!fs.existsSync(root)) return [];
    const found: RetargetedMotionCachePayload[] = [];
    for (const dir of fs.readdirSync(root)) {
      const file = path.join(root, dir, "retargeted-motion.json");
      if (!fs.existsSync(file)) continue;
      try {
        const payload = JSON.parse(fs.readFileSync(file, "utf8")) as RetargetedMotionCachePayload;
        if (payload.schemaVersion === 1 && payload.targetModelId === targetModelId) found.push(payload);
      } catch {  }
    }
    return found;
  }

  storeRetargeted(payload: RetargetedMotionCachePayload, generatedAt = new Date().toISOString()): RetargetedMotionCacheResult {
    if (payload.schemaVersion !== 1 || payload.plan.schemaVersion !== 1) throw new Error("retarget cache schema is invalid");
    if (!payload.plan.executable || payload.plan.confidence === "low" || !payload.clip.tracks.length) {
      throw new Error("non-executable retarget plans cannot be cached as runtime clips");
    }
    if (payload.plan.source.assetId !== payload.sourceAssetId || payload.plan.source.sha256 !== payload.sourceSha256) {
      throw new Error("retarget source identity does not match its plan");
    }
    if (payload.plan.target.modelId !== payload.targetModelId
      || payload.plan.target.humanoidSignature !== payload.targetHumanoidSignature
      || payload.plan.retargetVersion !== payload.retargetVersion) {
      throw new Error("retarget target identity does not match its plan");
    }
    const material = retargetCacheKeyMaterial({
      sourceSha256: payload.sourceSha256,
      sourceClipName: payload.plan.source.clipName,
      targetHumanoidSignature: payload.targetHumanoidSignature,
      retargetVersion: payload.retargetVersion,
      trackPolicySignature: payload.plan.normalization.trackPolicySignature,
    });
    const identityHash = crypto.createHash("sha256").update(material).digest("hex");
    const planHash = payload.plan.cacheKey.replace(/^retarget:sha256:/, "");
    if (!/^[a-f0-9]{64}$/i.test(planHash)) throw new Error("retarget cache key is invalid");
    if (identityHash !== planHash) throw new Error("retarget cache key does not match source, target, version, and policy");
    const cacheDir = path.join(this.rootDir, "derived", planHash);
    const cachePath = path.join(cacheDir, "retargeted-motion.json");
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify({ ...payload, identityHash }, null, 2), "utf8");
    const derived: DerivedAsset = {
      schemaVersion: 1,
      cacheId: payload.plan.cacheKey,
      kind: "retargeted_motion",
      sourceAssetId: payload.sourceAssetId,
      sourceSha256: payload.sourceSha256,
      generator: "partita-humanoid-retarget",
      generatorVersion: payload.retargetVersion,
      generatedAt,
      rebuildable: true,
      dependencies: {
        targetModelId: payload.targetModelId,
        targetHumanoidSignature: payload.targetHumanoidSignature,
        retargetVersion: payload.retargetVersion,
      },
      storage: { kind: "derived_cache", relativePath: relative(this.rootDir, cachePath) },
    };
    fs.writeFileSync(path.join(cacheDir, "derived-asset.json"), JSON.stringify(derived, null, 2), "utf8");
    return { derived, plan: payload.plan, clip: payload.clip, controlProfile: payload.controlProfile };
  }
}
