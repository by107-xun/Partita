import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _resetOwnerFaceForTest,
  clearOwnerFace,
  cosineSimilarity,
  enrollOwnerFace,
  getOwnerFaceStatus,
  verifyOwnerFace,
  type ExtractedFace,
} from "./ownerFace";
import { setPrivacy } from "./privacy";

function unitVec(seed: number, dim = 128): number[] {
  const arr = Array.from({ length: dim }, (_, i) => Math.sin((i + 1) * (seed + 1) * 1.37));
  const norm = Math.sqrt(arr.reduce((s, x) => s + x * x, 0));
  return arr.map((x) => x / norm);
}

function mixVec(a: number[], b: number[], weightB: number): number[] {
  const arr = a.map((v, i) => v * (1 - weightB) + b[i] * weightB);
  const norm = Math.sqrt(arr.reduce((s, x) => s + x * x, 0));
  return arr.map((x) => x / norm);
}

const FAKE_JPG = "data:image/jpeg;base64," + Buffer.alloc(96, 7).toString("base64");

test("🔒 本机本人面部核验：未录入诚实 unknown、单人录入防多人混入、三态（owner/other/unknown）与一键清除", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-owner-face-"));
  const prevDir = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = tmpDir;
  setPrivacy(false);
  _resetOwnerFaceForTest();

  const ownerV = unitVec(1);
  const ownerSlightTiltV = mixVec(ownerV, unitVec(2), 0.25);
  const otherV = unitVec(99);
  const makeFace = (vec: number[], size = 140): ExtractedFace => ({
    box: [80, 60, size, size],
    score: 0.96,
    vec,
  });

  try {
    assert.equal(getOwnerFaceStatus().enrolled, false);
    const beforeEnroll = await verifyOwnerFace(FAKE_JPG, {
      extractor: async () => [makeFace(ownerV)],
    });
    assert.equal(beforeEnroll.verdict, "unknown");
    assert.equal(beforeEnroll.reason, "not_enrolled");

    const multi = await enrollOwnerFace(FAKE_JPG, {
      extractor: async () => [makeFace(ownerV), makeFace(otherV)],
    });
    assert.equal(multi.ok, false);
    assert.equal(getOwnerFaceStatus().enrolled, false);

    const tooSmall = await enrollOwnerFace(FAKE_JPG, {
      extractor: async () => [makeFace(ownerV, 32)],
    });
    assert.equal(tooSmall.ok, false);

    const e1 = await enrollOwnerFace(FAKE_JPG, { extractor: async () => [makeFace(ownerV)], now: 1_700_000_000_000 });
    assert.equal(e1.ok, true);
    assert.equal(e1.status.enrolled, true);
    assert.equal(e1.status.sampleCount, 1);

    const badAppend = await enrollOwnerFace(FAKE_JPG, { extractor: async () => [makeFace(otherV)] });
    assert.equal(badAppend.ok, false);
    assert.equal(getOwnerFaceStatus().sampleCount, 1);

    const e2 = await enrollOwnerFace(FAKE_JPG, { extractor: async () => [makeFace(ownerSlightTiltV)] });
    assert.equal(e2.ok, true);
    assert.equal(e2.status.sampleCount, 2);

    const vOwner = await verifyOwnerFace(FAKE_JPG, { extractor: async () => [makeFace(ownerSlightTiltV)] });
    assert.equal(vOwner.verdict, "owner");
    assert.ok((vOwner.score ?? 0) >= 0.40);

    const vOther = await verifyOwnerFace(FAKE_JPG, { extractor: async () => [makeFace(otherV)] });
    assert.equal(vOther.verdict, "other");
    assert.ok((vOther.score ?? 1) < 0.36);

    const vNoFace = await verifyOwnerFace(FAKE_JPG, { extractor: async () => [] });
    assert.equal(vNoFace.verdict, "unknown");
    assert.equal(vNoFace.reason, "no_clear_face");

    const ortho = otherV.map((v, i) => v - cosineSimilarity(otherV, ownerV) * ownerV[i]);
    const oNorm = Math.sqrt(ortho.reduce((s, x) => s + x * x, 0));
    const orthoUnit = ortho.map((x) => x / oNorm);
    const borderVec = ownerV.map((v, i) => v * 0.38 + orthoUnit[i] * Math.sqrt(1 - 0.38 * 0.38));
    await enrollOwnerFace(FAKE_JPG, { extractor: async () => [makeFace(ownerV)], replace: true });
    const vBorder = await verifyOwnerFace(FAKE_JPG, { extractor: async () => [makeFace(borderVec)] });
    assert.equal(vBorder.verdict, "unknown");
    assert.equal(vBorder.reason, "borderline");

    setPrivacy(true);
    const vPriv = await verifyOwnerFace(FAKE_JPG, { extractor: async () => [makeFace(ownerV)] });
    assert.equal(vPriv.verdict, "unknown");
    assert.equal(vPriv.reason, "privacy_on");
    setPrivacy(false);

    const friendV = unitVec(42);
    const friendImg = path.join(tmpDir, "friend-7.jpg");
    fs.writeFileSync(friendImg, Buffer.from("friend7-fake-jpeg-bytes"));
    const st7 = fs.statSync(friendImg);
    const knownCandidates = [
      { id: 7, label: "室友小陈", imagePath: friendImg, mtimeMs: Math.round(st7.mtimeMs), size: st7.size },
    ];
    let extractCalls = 0;
    const friendExtractor = async (b64: string): Promise<ExtractedFace[]> => {
      extractCalls++;
      if (b64 === Buffer.from("friend7-fake-jpeg-bytes").toString("base64")) return [makeFace(friendV)];
      return [makeFace(friendV)];
    };
    const vKnown1 = await verifyOwnerFace(FAKE_JPG, { extractor: friendExtractor, knownCandidates });
    assert.equal(vKnown1.verdict, "known");
    assert.equal(vKnown1.matchedPersonId, 7);
    assert.equal(vKnown1.matchedPersonName, "室友小陈");
    assert.equal(extractCalls, 2, "first check extracts query + uncached friend portrait");

    const vKnown2 = await verifyOwnerFace(FAKE_JPG, { extractor: friendExtractor, knownCandidates });
    assert.equal(vKnown2.verdict, "known");
    assert.equal(extractCalls, 3, "second check should reuse cached friend vector");

    const vStranger = await verifyOwnerFace(FAKE_JPG, {
      extractor: async () => [makeFace(otherV)],
      knownCandidates,
    });
    assert.equal(vStranger.verdict, "other");

    const cleared = clearOwnerFace();
    assert.equal(cleared.enrolled, false);
    assert.equal(cleared.sampleCount, 0);
    assert.equal(fs.existsSync(path.join(tmpDir, "owner-face.json")), false);
  } finally {
    setPrivacy(false);
    if (prevDir === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = prevDir;
    _resetOwnerFaceForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
