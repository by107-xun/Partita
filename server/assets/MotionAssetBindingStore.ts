import fs from "node:fs";
import path from "node:path";
import { SEMANTIC_ACTIONS, type SemanticAction } from "../../shared/behavior/SemanticAction";
import type { MotionAssetBinding, SourceAsset } from "../../shared/embodiment/AssetCapabilities";

export type MotionAssetScope = "global" | "model";

export interface MotionAssetScopeUpdate {
  scope: MotionAssetScope;
  modelId?: string;
  semanticActions?: readonly string[];
}

export interface MotionAssetScopeResult {
  sha256: string;
  format: SourceAsset["format"];
  originalFileName: string;
  binding: MotionAssetBinding;
}

export function sha256FromAssetId(assetId: string): string | undefined {
  const match = /^source:sha256:([0-9a-f]{64})$/.exec(assetId.trim());
  return match?.[1];
}

function normalizedSemantics(values: readonly string[]): SemanticAction[] {
  const supported = new Set<string>(SEMANTIC_ACTIONS);
  return [...new Set(values.filter((value): value is SemanticAction => supported.has(value)))].sort();
}

function bindingPathOf(rootDir: string, sha256: string): string {
  return path.join(rootDir, "sources", sha256, "model-bindings.json");
}

function readSource(rootDir: string, sha256: string): SourceAsset {
  const file = path.join(rootDir, "sources", sha256, "source-asset.json");
  if (!fs.existsSync(file)) throw new Error("动作素材不存在或已被删除");
  return JSON.parse(fs.readFileSync(file, "utf8")) as SourceAsset;
}

export function updateMotionAssetScope(
  rootDir: string,
  assetId: string,
  update: MotionAssetScopeUpdate,
  updatedAt = new Date().toISOString(),
): MotionAssetScopeResult {
  const sha256 = sha256FromAssetId(assetId);
  if (!sha256) throw new Error("动作素材 id 不合法");
  const source = readSource(rootDir, sha256);
  const file = bindingPathOf(rootDir, sha256);

  let previous: MotionAssetBinding | undefined;
  try {
    if (fs.existsSync(file)) previous = JSON.parse(fs.readFileSync(file, "utf8")) as MotionAssetBinding;
  } catch {  }

  const global = update.scope === "global";
  const modelIds = global
    ? []
    : [...new Set([
      ...(update.modelId?.trim() ? [update.modelId.trim()] : previous?.modelIds ?? []),
    ])].sort();
  if (!global && !modelIds.length) throw new Error("改成仅限指定模型时，至少要有一个模型");

  const binding: MotionAssetBinding = {
    schemaVersion: 1,
    sourceAssetId: source.assetId,
    modelIds,
    globallyAvailable: global,
    ...(update.semanticActions
      ? (() => {
        const next = normalizedSemantics(update.semanticActions!);
        return next.length ? { semanticActions: next } : {};
      })()
      : previous?.semanticActions?.length ? { semanticActions: [...previous.semanticActions] } : {}),
    updatedAt,
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(binding, null, 2), "utf8");
  return { sha256, format: source.format, originalFileName: source.originalFileName, binding };
}

export function makeAllMotionAssetsGlobal(rootDir: string, updatedAt = new Date().toISOString()): MotionAssetScopeResult[] {
  const sourceRoot = path.join(rootDir, "sources");
  if (!fs.existsSync(sourceRoot)) return [];
  const changed: MotionAssetScopeResult[] = [];
  for (const sha256 of fs.readdirSync(sourceRoot)) {
    const file = bindingPathOf(rootDir, sha256);
    if (!fs.existsSync(file)) continue;
    try {
      const binding = JSON.parse(fs.readFileSync(file, "utf8")) as MotionAssetBinding;
      if (binding.globallyAvailable) continue;
      changed.push(updateMotionAssetScope(rootDir, binding.sourceAssetId, { scope: "global" }, updatedAt));
    } catch {  }
  }
  return changed;
}

export interface MotionAssetDeleteResult {
  originalFileName: string;
  format: string;
  semanticActions: SemanticAction[];
  boundModels: string[];
  derivedRemoved: number;
}

function derivedBelongsTo(rootDir: string, derivedId: string, sha256: string): boolean {
  const file = path.join(rootDir, "derived", derivedId, "derived-asset.json");
  if (!fs.existsSync(file)) return false;
  return fs.readFileSync(file, "utf8").includes(sha256);
}

export function deleteMotionAsset(rootDir: string, assetId: string): MotionAssetDeleteResult {
  const sha256 = sha256FromAssetId(assetId);
  if (!sha256) throw new Error("动作素材 id 不合法");
  const source = readSource(rootDir, sha256);
  const bindingPath = bindingPathOf(rootDir, sha256);
  let semanticActions: SemanticAction[] = [];
  let boundModels: string[] = [];
  if (fs.existsSync(bindingPath)) {
    const binding = JSON.parse(fs.readFileSync(bindingPath, "utf8")) as MotionAssetBinding;
    semanticActions = normalizedSemantics(binding.semanticActions ?? []);
    boundModels = binding.globallyAvailable ? [] : [...(binding.modelIds ?? [])];
  }

  const derivedRoot = path.join(rootDir, "derived");
  let derivedRemoved = 0;
  if (fs.existsSync(derivedRoot)) {
    for (const derivedId of fs.readdirSync(derivedRoot)) {
      if (!derivedBelongsTo(rootDir, derivedId, sha256)) continue;
      fs.rmSync(path.join(derivedRoot, derivedId), { recursive: true, force: true });
      derivedRemoved++;
    }
  }
  fs.rmSync(path.join(rootDir, "sources", sha256), { recursive: true, force: true });
  return { originalFileName: source.originalFileName, format: source.format, semanticActions, boundModels, derivedRemoved };
}
