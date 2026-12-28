import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  deleteMotionAsset,
  makeAllMotionAssetsGlobal,
  sha256FromAssetId,
  updateMotionAssetScope,
} from "./MotionAssetBindingStore";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function library(entries: Array<{ sha256: string; fileName: string; modelIds: string[]; global: boolean; semantics?: string[] }>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-motion-"));
  for (const entry of entries) {
    const dir = path.join(root, "sources", entry.sha256);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "source-asset.json"), JSON.stringify({
      schemaVersion: 1,
      assetId: `source:sha256:${entry.sha256}`,
      role: "motion",
      format: "vrma",
      originalFileName: entry.fileName,
      mediaType: "model/gltf-binary",
      byteLength: 1,
      sha256: entry.sha256,
      importedAt: "2026-08-18T00:00:00.000Z",
      storage: { kind: "managed_source", relativePath: `sources/${entry.sha256}/${entry.fileName}` },
    }));
    fs.writeFileSync(path.join(dir, "model-bindings.json"), JSON.stringify({
      schemaVersion: 1,
      sourceAssetId: `source:sha256:${entry.sha256}`,
      modelIds: entry.modelIds,
      globallyAvailable: entry.global,
      ...(entry.semantics ? { semanticActions: entry.semantics } : {}),
      updatedAt: "2026-08-18T00:00:00.000Z",
    }));
  }
  return root;
}

function bindingOf(root: string, sha256: string) {
  return JSON.parse(fs.readFileSync(path.join(root, "sources", sha256, "model-bindings.json"), "utf8"));
}

test("asset ids only resolve to a directory when they are well formed", () => {
  assert.equal(sha256FromAssetId(`source:sha256:${HASH_A}`), HASH_A);
  assert.equal(sha256FromAssetId("source:sha256:../../etc"), undefined);
  assert.equal(sha256FromAssetId("nonsense"), undefined);
  assert.equal(sha256FromAssetId(`source:sha256:${"a".repeat(63)}`), undefined);
});

test("going global drops the per-model list so the scope never reads two ways at once", () => {
  const root = library([{ sha256: HASH_A, fileName: "idle.vrma", modelIds: ["a.vrm"], global: false }]);
  const result = updateMotionAssetScope(root, `source:sha256:${HASH_A}`, { scope: "global" });
  assert.equal(result.binding.globallyAvailable, true);
  assert.deepEqual(result.binding.modelIds, []);
  assert.deepEqual(bindingOf(root, HASH_A).modelIds, []);
});

test("a global asset can be pulled back to a single model — the import path could never do this", () => {
  const root = library([{ sha256: HASH_A, fileName: "idle.vrma", modelIds: [], global: true }]);
  const result = updateMotionAssetScope(root, `source:sha256:${HASH_A}`, { scope: "model", modelId: "only.vrm" });
  assert.equal(result.binding.globallyAvailable, false);
  assert.deepEqual(result.binding.modelIds, ["only.vrm"]);
});

test("semantic bindings are replaced, not merged, so unbinding actually unbinds", () => {
  const root = library([{ sha256: HASH_A, fileName: "greeting.vrma", modelIds: [], global: true, semantics: ["greet", "touch_reaction"] }]);
  const trimmed = updateMotionAssetScope(root, `source:sha256:${HASH_A}`, { scope: "global", semanticActions: ["greet"] });
  assert.deepEqual(trimmed.binding.semanticActions, ["greet"]);

  const cleared = updateMotionAssetScope(root, `source:sha256:${HASH_A}`, { scope: "global", semanticActions: [] });
  assert.equal(cleared.binding.semanticActions, undefined);
  assert.equal("semanticActions" in bindingOf(root, HASH_A), false);
});

test("omitting semanticActions leaves the existing bindings alone", () => {
  const root = library([{ sha256: HASH_A, fileName: "nod.vrma", modelIds: ["a.vrm"], global: false, semantics: ["nod"] }]);
  const result = updateMotionAssetScope(root, `source:sha256:${HASH_A}`, { scope: "global" });
  assert.deepEqual(result.binding.semanticActions, ["nod"]);
});

test("narrowing to no model at all is refused instead of silently orphaning the asset", () => {
  const root = library([{ sha256: HASH_A, fileName: "idle.vrma", modelIds: [], global: true }]);
  assert.throws(() => updateMotionAssetScope(root, `source:sha256:${HASH_A}`, { scope: "model" }), /至少要有一个模型/);
  assert.equal(bindingOf(root, HASH_A).globallyAvailable, true, "失败时不能留下半改的状态");
});

test("the bulk switch only reports what it actually changed", () => {
  const root = library([
    { sha256: HASH_A, fileName: "a.vrma", modelIds: ["old.vrm"], global: false },
    { sha256: HASH_B, fileName: "b.vrma", modelIds: [], global: true },
  ]);
  const changed = makeAllMotionAssetsGlobal(root);
  assert.equal(changed.length, 1, "本来就是全局的不该重复计数");
  assert.equal(changed[0].originalFileName, "a.vrma");
  assert.equal(bindingOf(root, HASH_A).globallyAvailable, true);
  assert.equal(makeAllMotionAssetsGlobal(root).length, 0, "再跑一次应该没有可改的");
});

test("deleting an asset reports what was lost, because deletion cannot be undone", () => {
  const root = library([{ sha256: HASH_A, fileName: "wave.vrma", modelIds: ["猫"], global: false, semantics: ["greet", "small_wave"] }]);
  const result = deleteMotionAsset(root, `source:sha256:${HASH_A}`);
  assert.equal(result.originalFileName, "wave.vrma");
  assert.deepEqual(result.semanticActions, ["greet", "small_wave"]);
  assert.deepEqual(result.boundModels, ["猫"]);
  assert.equal(fs.existsSync(path.join(root, "sources", HASH_A)), false, "源目录要真的没了");
});

test("derived caches built from that source go with it", () => {
  const root = library([{ sha256: HASH_A, fileName: "a.vrma", modelIds: [], global: true }]);
  const mine = path.join(root, "derived", "d1");
  const other = path.join(root, "derived", "d2");
  fs.mkdirSync(mine, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(mine, "derived-asset.json"), JSON.stringify({ sourceAssetId: `source:sha256:${HASH_A}` }));
  fs.writeFileSync(path.join(other, "derived-asset.json"), JSON.stringify({ sourceAssetId: `source:sha256:${HASH_B}` }));
  const result = deleteMotionAsset(root, `source:sha256:${HASH_A}`);
  assert.equal(result.derivedRemoved, 1);
  assert.equal(fs.existsSync(mine), false);
  assert.equal(fs.existsSync(other), true, "别人的缓存不许动");
});

test("a bad id or an already-deleted asset is refused, not silently ignored", () => {
  const root = library([{ sha256: HASH_A, fileName: "a.vrma", modelIds: [], global: true }]);
  assert.throws(() => deleteMotionAsset(root, "source:sha256:nope"), /不合法/);
  assert.throws(() => deleteMotionAsset(root, `source:sha256:${HASH_B}`), /不存在|已被删除/);
  assert.equal(fs.existsSync(path.join(root, "sources", HASH_A)), true, "别人的源不许受牵连");
});
