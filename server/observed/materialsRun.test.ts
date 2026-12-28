import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type AttachTarget, attachMaterials, wantsMaterials } from "./materialsRun";
import { segmentOf, writeSegment } from "./segments";
import { closeObservedForTest, initObserved, recordObserved } from "./store";

const NOW = Date.parse("2026-10-20T20:00:00+08:00");
const target = (over: Partial<AttachTarget> = {}): AttachTarget => ({ id: "t1", userTodo: "准备星图课汇报", appTask: "起草汇报提纲", quote: "周二要讲半小时", kind: "deliver", where: "手机录音", endAt: NOW - 3600_000, segIds: [], ...over });

test("只给要桌宠交东西的事找；查一下就够的、找过的不找", () => {
  assert.equal(wantsMaterials(target()), true);
  assert.equal(wantsMaterials(target({ appTask: null })), false);
  assert.equal(wantsMaterials(target({ kind: "quick" })), false);
  assert.equal(wantsMaterials(target({ materials: { at: 1, direct: [], background: 0, failed: 0 } })), false);
});

test("★★ 跨来源挂材料：微信的文件挂到录音说的事上，只留直接有用的；影子不碰别的（2026-11-05）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-mat-"));
  closeObservedForTest();
  assert.ok(initObserved(path.join(dir, "observed.db")));
  try {
    const put = (label: string, points: string[], at: number, channel: "chat" | "recording" = "chat") => {
      const input = { channel, points, sourceLabel: label, doing: `微信·${label}`, fromMs: at, toMs: at, groupId: `wx:${label}:${at}` };
      recordObserved(input);
      writeSegment(segmentOf(input));
    };
    put("小周", ["小周 发来文件：星图资料汇总.xlsx", "小周：之前给天文社做的"], NOW - 7200_000);
    put("阿杰", ["阿杰：汇报好难啊"], NOW - 7000_000);
    put("小林", ["小林：今天吃什么"], NOW - 6000_000);
    const judge = async (req: { user: string }) => {
      if (req.user.includes("星图资料汇总")) return JSON.stringify({ role: "direct", use: "当底稿", quote: "星图资料汇总.xlsx" });
      if (req.user.includes("汇报好难啊")) return JSON.stringify({ role: "background", use: "", quote: "汇报好难啊" });
      return JSON.stringify({ role: "no", use: "", quote: "" });
    };
    const t = target();
    const n = await attachMaterials([t], judge as never, NOW, { ready: true, entries: [], embed: async () => new Float32Array([1, 0]) });
    assert.equal(n, 1);
    assert.deepEqual(t.materials?.direct.map((d) => [d.where, d.use, d.quote]), [["微信·小周", "当底稿", "星图资料汇总.xlsx"]]);
    assert.equal(t.materials?.background, 1);

    const broken = target({ id: "t2" });
    assert.equal(await attachMaterials([broken], (async () => { throw new Error("连不上"); }) as never, NOW, { ready: true, entries: [], embed: async () => new Float32Array([1, 0]) }), 0);
    assert.equal(broken.materials, undefined, "全问失败不算找过，下次再找");

    const off = target({ id: "t3" });
    assert.equal(await attachMaterials([off], judge as never, NOW, { ready: false }), 0, "向量没起来就不找");
  } finally { closeObservedForTest(); }
});
