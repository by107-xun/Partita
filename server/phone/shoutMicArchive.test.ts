import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setPrivacy } from "../privacy";
import { cosine } from "../vecMath";
import {
  _setFarfieldArchivePathForTest,
  adaptiveFarfieldClusterThresholds,
  archiveFarfieldOwnerSample,
  loadOwnerFarfield,
} from "./shoutMicArchive";

function makeBasisVec(dim: number, primaryIdx: number, secondaryIdx: number, secWeight = 0.2): Float32Array {
  const v = new Float32Array(dim);
  v[primaryIdx] = 1.0;
  v[secondaryIdx] = secWeight;
  return v;
}

test("📢🎙️ 远场喊麦样本归档：锚点校验防旁人污染、削波/过轻拒收、滚动质心收敛与隐私闸", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-farfield-"));
  const file = path.join(tmp, "owner-voiceprint-farfield.json");
  _setFarfieldArchivePathForTest(file);
  setPrivacy(false);
  try {
    const ownerAnchor = makeBasisVec(64, 0, 1, 0.15);
    const farfieldLike1 = makeBasisVec(64, 0, 2, 0.55);
    const farfieldLike2 = makeBasisVec(64, 0, 3, 0.45);
    const stranger = makeBasisVec(64, 10, 11, 0.2);

    assert.equal(archiveFarfieldOwnerSample({ vec: farfieldLike1, anchorVecs: [ownerAnchor], rms: 0.005 }).reason, "too_quiet");
    assert.equal(archiveFarfieldOwnerSample({ vec: farfieldLike1, anchorVecs: [ownerAnchor], rms: 0.08, clipRatio: 0.15 }).reason, "clipped");
    assert.equal(archiveFarfieldOwnerSample({ vec: stranger, anchorVecs: [ownerAnchor], rms: 0.06 }).reason, "anchor_mismatch");
    assert.equal(loadOwnerFarfield(), null);

    const r1 = archiveFarfieldOwnerSample({ vec: farfieldLike1, anchorVecs: [ownerAnchor], rms: 0.05 });
    assert.equal(r1.accepted, true);
    assert.equal(r1.sampleCount, 1);

    const r2 = archiveFarfieldOwnerSample({ vec: farfieldLike2, anchorVecs: [ownerAnchor], rms: 0.06 });
    assert.equal(r2.accepted, true);
    assert.equal(r2.sampleCount, 2);

    const centroid = loadOwnerFarfield();
    assert.ok(centroid);
    assert.ok(cosine(centroid!, farfieldLike1) > 0.85);
    assert.ok(cosine(centroid!, ownerAnchor) > 0.80);

    setPrivacy(true);
    assert.equal(archiveFarfieldOwnerSample({ vec: farfieldLike1, anchorVecs: [ownerAnchor], rms: 0.05 }).reason, "privacy_on");
  } finally {
    setPrivacy(false);
    _setFarfieldArchivePathForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("🎚 跨录音远场多说话人聚类自适应门槛：大簇温和宽容混响、小簇与低切片严格防抢名", () => {
  const big = adaptiveFarfieldClusterThresholds({ clusterSize: 80, baseAllTop: 0.20, baseGroupTop: 0.15, baseMargin: 0.08 });
  assert.equal(big.allTop, 0.18);
  assert.equal(big.groupTop, 0.13);
  assert.equal(big.margin, 0.08);

  const small = adaptiveFarfieldClusterThresholds({ clusterSize: 20, baseAllTop: 0.20, baseGroupTop: 0.15, baseMargin: 0.08 });
  assert.equal(small.allTop, 0.23);
  assert.equal(small.margin, 0.10);

  const low = adaptiveFarfieldClusterThresholds({ clusterSize: 80, baseAllTop: 0.20, baseGroupTop: 0.15, baseMargin: 0.08, lowClips: true });
  assert.equal(low.allTop, 0.26);
  assert.equal(low.groupTop, 0.20);
});

test("🎚 voiceNames.nameClusters 实线接入自适应门槛：70 句大簇 0.185 稳定认人，30 句小簇同分保守不抢名", async () => {
  const { nameClusters } = await import("./voiceNames");
  const makeVec = (c0: number, c1: number) => {
    const v = new Float64Array(16);
    v[0] = c0;
    v[1] = c1;
    const n = Math.hypot(c0, c1) || 1;
    v[0] /= n;
    v[1] /= n;
    return v;
  };
  const candA = { id: 1, label: "林小橙", vecs: [makeVec(1, 0)], groups: ["测试群"] };
  const candB = { id: 2, label: "周小蓝", vecs: [makeVec(0, 1)], groups: ["测试群"] };
  const centroid = new Float64Array(16);
  centroid[0] = 0.185;
  centroid[2] = Math.sqrt(1 - 0.185 * 0.185);

  const bigMembers = Array.from({ length: 70 }, (_, i) => i);
  const smallMembers = Array.from({ length: 30 }, (_, i) => i);
  const bigNamed = nameClusters([{ members: bigMembers, centroid }], [candA, candB]);
  const smallNamed = nameClusters([{ members: smallMembers, centroid }], [candA, candB]);
  assert.equal(bigNamed[0]?.label, "林小橙", "70 句远场大簇经自适应宽容门槛应稳定认出");
  assert.equal(smallNamed[0], null, "30 句常规小簇在 0.185 < 0.20 时仍保守留白不抢名");
});
