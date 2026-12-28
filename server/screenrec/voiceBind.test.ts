import assert from "node:assert/strict";
import { test } from "node:test";
import type { Candidate } from "../phone/voiceNames";
import { buildScreenrecClusters, type ScreenrecVoicePiece } from "./voiceBind";

const vec = (k: number, jitter = 0, d = 8): number[] =>
  Array.from({ length: d }, (_, i) => (i === k ? 1 : 0) + ((i * 5 + jitter) % 3) * 0.02);

test("💻🪪 会议/通话录屏声纹点名：按近场人声聚类、匹配已有候选、裁剪 10 秒试听并支持忽略", () => {
  const base = Date.parse("2026-11-27T06:00:00Z");
  const pieces: ScreenrecVoicePiece[] = [
    ...Array.from({ length: 4 }, (_, i) => ({
      clip: `173270000000${i}-173270002000${i}`, at: base + i * 20_000, from: 0, to: 16,
      text: `阿木汇报第 ${i + 1} 段`, vp: vec(1, i), sourceKind: "meeting" as const, sourceName: "会议·腾讯会议",
    })),
    ...Array.from({ length: 2 }, (_, i) => ({
      clip: `173270010000${i}-173270012000${i}`, at: base + 120_000 + i * 20_000, from: 2, to: 16,
      text: `新同学补充第 ${i + 1} 段`, vp: vec(3, i), sourceKind: "call" as const, sourceName: "通话/聊天软件·微信",
    })),
    { clip: "1732700200000-1732700205000", at: base + 200_000, from: 0, to: 4, text: "喂", vp: vec(5, 0), sourceKind: "meeting", sourceName: "会议·腾讯会议" },
  ];
  const cands: Candidate[] = [
    { id: 0, label: "主人", vecs: [vec(0)], groups: [], owner: true },
    { id: 10, label: "阿木", vecs: [vec(1)], groups: [] },
    { id: 20, label: "小周", vecs: [vec(2)], groups: [] },
  ];
  const audioOk = new Set(pieces.map((p) => p.clip));
  const res = buildScreenrecClusters(0, pieces, cands, audioOk, new Set());
  assert.equal(res.clusters.length, 2);
  assert.equal(res.clusters[0].size, 4);
  assert.equal(res.clusters[0].audioKind, "screenrec");
  assert.equal(res.clusters[0].source, "会议·腾讯会议");
  assert.match(res.clusters[0].named, /^阿木（近场/);
  assert.equal(res.clusters[0].samples.length, 3);
  assert.equal(res.clusters[0].samples[0].to - res.clusters[0].samples[0].from, 10, "试听单段最长截 10 秒");
  assert.equal(res.clusters[1].size, 2);
  assert.equal(res.clusters[1].named, "", "陌生人自动不乱起名");

  const afterIgnore = buildScreenrecClusters(0, pieces, cands, audioOk, new Set([res.clusters[1].key]));
  assert.equal(afterIgnore.clusters.length, 1);
});

test("🎮 游戏语音的簇也能点名，存的时候标成 game（不进随身听认人）", () => {
  const base = Date.parse("2026-12-01T12:30:00Z");
  const pieces: ScreenrecVoicePiece[] = Array.from({ length: 3 }, (_, i) => ({
    clip: `179600000000${i}-179600001000${i}`, at: base + i * 15_000, from: 0, to: 9,
    text: `左边有人第 ${i + 1} 句`, vp: vec(2, i), sourceKind: "game" as const, sourceName: "游戏语音·某游戏",
  }));
  const cands: Candidate[] = [{ id: 20, label: "小周", vecs: [vec(2)], groups: [] }];
  const res = buildScreenrecClusters(0, pieces, cands, new Set(pieces.map((p) => p.clip)), new Set());
  assert.equal(res.clusters.length, 1);
  assert.equal(res.clusters[0].source, "游戏语音·某游戏");
  assert.equal([...res.entries.values()][0].sourceKind, "game");
});
