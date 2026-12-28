import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { VrmaMotionAssetStore } from "./VrmaMotionAssetStore";

test("VRMA intake preserves immutable source bytes and explicit semantic bindings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-vrma-"));
  try {
    const store = new VrmaMotionAssetStore(root);
    const bytes = Buffer.from("vrma-fixture");
    const first = store.import(bytes, {
      schemaVersion: 1,
      modelId: "a.vrm",
      originalFileName: "Celebrate.vrma",
      semanticActions: ["happy"],
    }, "2026-08-14T01:00:00.000Z");
    const second = store.import(bytes, {
      schemaVersion: 1,
      modelId: "b.vrm",
      originalFileName: "renamed.vrma",
      semanticActions: ["greet"],
    }, "2026-08-14T02:00:00.000Z");

    assert.equal(first.source.assetId, second.source.assetId);
    assert.equal(first.source.originalFileName, "Celebrate.vrma");
    const storedPath = path.join(root, ...first.source.storage.relativePath.split("/"));
    assert.deepEqual(fs.readFileSync(storedPath), bytes);
    assert.deepEqual(second.binding.modelIds, ["a.vrm", "b.vrm"]);
    assert.deepEqual(second.binding.semanticActions, ["greet", "happy"]);
    assert.equal(store.list("a.vrm").length, 1);
    assert.equal(store.list("unbound.vrm").length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("unmapped global VRMA remains catalogued without inventing a semantic action", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-vrma-global-"));
  try {
    const store = new VrmaMotionAssetStore(root);
    const result = store.import(Buffer.from("global-vrma"), {
      schemaVersion: 1,
      originalFileName: "Unknown.vrma",
      semanticActions: ["not-a-semantic-action" as "happy"],
    });
    assert.equal(result.binding.globallyAvailable, true);
    assert.equal(result.binding.semanticActions, undefined);
    assert.equal(store.list("any.vrm")[0]?.source.format, "vrma");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
