import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SEMANTIC_ACTIONS, type SemanticAction } from "../../shared/behavior/SemanticAction";
import type {
  MotionAssetBinding,
  MotionAssetCatalogEntry,
  SourceAsset,
  VrmaMotionIntakePayload,
  VrmaMotionIntakeResult,
} from "../../shared/embodiment/AssetCapabilities";

function safeFileName(name: string): string {
  const cleaned = path.basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  return cleaned.toLowerCase().endsWith(".vrma") ? cleaned : `${cleaned || "performance"}.vrma`;
}

function relative(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}

function semanticActions(values: readonly string[] | undefined): SemanticAction[] {
  const supported = new Set<string>(SEMANTIC_ACTIONS);
  return [...new Set((values ?? []).filter((value): value is SemanticAction => supported.has(value)))].sort();
}

export class VrmaMotionAssetStore {
  constructor(private readonly rootDir: string) {}

  import(sourceBytes: Buffer, payload: VrmaMotionIntakePayload, importedAt = new Date().toISOString()): VrmaMotionIntakeResult {
    if (payload.schemaVersion !== 1) throw new Error("unsupported VRMA intake schema");
    if (!sourceBytes.length) throw new Error("VRMA source is empty");
    if (path.extname(payload.originalFileName).toLowerCase() !== ".vrma") throw new Error("VRMA source must keep its .vrma extension");
    const sha256 = crypto.createHash("sha256").update(sourceBytes).digest("hex");
    const assetId = `source:sha256:${sha256}`;
    const sourceDir = path.join(this.rootDir, "sources", sha256);
    const sourceMetadataPath = path.join(sourceDir, "source-asset.json");
    fs.mkdirSync(sourceDir, { recursive: true });

    let source: SourceAsset;
    if (fs.existsSync(sourceMetadataPath)) {
      source = JSON.parse(fs.readFileSync(sourceMetadataPath, "utf8")) as SourceAsset;
      if (source.assetId !== assetId || source.sha256 !== sha256 || source.format !== "vrma") {
        throw new Error("stored source metadata does not match immutable VRMA content");
      }
      const sourcePath = path.join(this.rootDir, ...source.storage.relativePath.split("/"));
      if (!fs.existsSync(sourcePath)) fs.writeFileSync(sourcePath, sourceBytes);
      else if (crypto.createHash("sha256").update(fs.readFileSync(sourcePath)).digest("hex") !== sha256) {
        throw new Error("managed VRMA source bytes changed after import");
      }
    } else {
      const sourcePath = path.join(sourceDir, safeFileName(payload.originalFileName));
      fs.writeFileSync(sourcePath, sourceBytes);
      source = {
        schemaVersion: 1,
        assetId,
        role: "motion",
        format: "vrma",
        originalFileName: payload.originalFileName,
        mediaType: "model/gltf-binary",
        byteLength: sourceBytes.length,
        sha256,
        importedAt,
        storage: { kind: "managed_source", relativePath: relative(this.rootDir, sourcePath) },
      };
      fs.writeFileSync(sourceMetadataPath, JSON.stringify(source, null, 2), "utf8");
    }

    const bindingPath = path.join(sourceDir, "model-bindings.json");
    let previous: MotionAssetBinding | undefined;
    try {
      if (fs.existsSync(bindingPath)) previous = JSON.parse(fs.readFileSync(bindingPath, "utf8")) as MotionAssetBinding;
    } catch {  }
    const modelIds = new Set(previous?.modelIds ?? []);
    if (payload.modelId) modelIds.add(payload.modelId);
    const mappedSemantics = semanticActions([...(previous?.semanticActions ?? []), ...(payload.semanticActions ?? [])]);
    const binding: MotionAssetBinding = {
      schemaVersion: 1,
      sourceAssetId: assetId,
      modelIds: [...modelIds].sort(),
      globallyAvailable: previous?.globallyAvailable === true || !payload.modelId,
      ...(mappedSemantics.length ? { semanticActions: mappedSemantics } : {}),
      updatedAt: importedAt,
    };
    fs.writeFileSync(bindingPath, JSON.stringify(binding, null, 2), "utf8");
    fs.writeFileSync(path.join(sourceDir, "motion-manifest.json"), JSON.stringify({ source, profiles: [] }, null, 2), "utf8");
    return { source, binding };
  }

  list(modelId?: string): MotionAssetCatalogEntry[] {
    const sourceRoot = path.join(this.rootDir, "sources");
    if (!fs.existsSync(sourceRoot)) return [];
    const entries: MotionAssetCatalogEntry[] = [];
    for (const hash of fs.readdirSync(sourceRoot)) {
      const sourcePath = path.join(sourceRoot, hash, "source-asset.json");
      const bindingPath = path.join(sourceRoot, hash, "model-bindings.json");
      if (!fs.existsSync(sourcePath) || !fs.existsSync(bindingPath)) continue;
      try {
        const source = JSON.parse(fs.readFileSync(sourcePath, "utf8")) as SourceAsset;
        if (source.format !== "vrma") continue;
        const binding = JSON.parse(fs.readFileSync(bindingPath, "utf8")) as MotionAssetBinding;
        if (modelId && !binding.globallyAvailable && !binding.modelIds.includes(modelId)) continue;
        entries.push({
          source,
          sourceUrl: `/_asset-library/${source.storage.relativePath}`,
          profiles: [],
          binding,
        });
      } catch {  }
    }
    return entries.sort((left, right) => left.source.importedAt.localeCompare(right.source.importedAt));
  }
}
