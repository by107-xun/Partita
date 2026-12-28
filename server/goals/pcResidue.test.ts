import assert from "node:assert/strict";
import { test } from "node:test";
import { residueCheck } from "../todoLogic";
import { STRETCH_BREAK_MS, noteSustainTick, resetGoalsForTest, takeLeft } from "./ownerGoals";
import { interrupterOf, residueFromLeft, windowStillOpen } from "./pcResidue";

const T = Date.parse("2026-10-27T12:00:00+08:00");
const MIN = 60_000;
const left = (activity: string, detail: string, mins: number) => ({ key: `${activity}：${detail}`, activity, detail, stretchMs: mins * MIN, leftAt: T });

test("🍚 刚才那一段：连着做才算一段；中途切出去看一眼（3 分钟内回来）不算断；离开够久才报，每件只报一次", () => {
  resetGoalsForTest();
  for (let i = 0; i <= 40; i++) noteSustainTick({ activity: "敲命令行", detail: "小鱼塘" }, 0.5, T + i * 30_000);
  noteSustainTick({ activity: "上网", detail: "某文档站" }, 0.5, T + 20.5 * MIN);
  for (let i = 0; i <= 10; i++) noteSustainTick({ activity: "敲命令行", detail: "小鱼塘" }, 0.5, T + 22 * MIN + i * 30_000);
  assert.deepEqual(takeLeft(T + 24 * MIN).map((l) => l.detail), ["某文档站"], "小鱼塘刚离开、还没够 3 分钟；查资料那一下早过了 3 分钟，算离开（太短，后面判不算一段）");
  noteSustainTick({ activity: "看视频", detail: "某系列" }, 0.5, T + 30 * MIN);
  const got = takeLeft(T + 30 * MIN);
  const fish = got.find((l) => l.detail === "小鱼塘")!;
  assert.equal(fish.stretchMs, 27 * MIN, "中途那一下没把这一段切断");

  assert.deepEqual(takeLeft(T + 30 * MIN + STRETCH_BREAK_MS).filter((l) => l.detail === "小鱼塘"), [], "只报一次");
});

test("🍚 停在半路要有证据：代码有没提交的改动 / 文档做了够久、离开时窗口还开着；看视频、做得太短、全提交了都不算", () => {
  assert.deepEqual(residueFromLeft(left("敲命令行", "小鱼塘", 40), { uncommitted: 3, stillOpen: false }), { what: "小鱼塘 改到一半（3 个文件没提交）", confidence: 0.8 });
  assert.equal(residueFromLeft(left("敲命令行", "小鱼塘", 40), { uncommitted: 0, stillOpen: true }), null, "全提交了 = 告一段落");
  assert.equal(residueFromLeft(left("敲命令行", "小鱼塘", 10), { uncommitted: 3, stillOpen: false }), null, "才做 10 分钟");
  assert.deepEqual(residueFromLeft(left("看文档/办公", "实验数据.xlsx", 45), { stillOpen: true }), { what: "实验数据.xlsx 做到一半（离开时还开着）", confidence: 0.5 });
  assert.equal(residueFromLeft(left("看文档/办公", "实验数据.xlsx", 25), { stillOpen: true }), null, "文档只凭窗口开着，要做得更久");
  assert.equal(residueFromLeft(left("看文档/办公", "实验数据.xlsx", 45), { stillOpen: false }), null, "关掉了 = 多半弄完了");
  assert.equal(residueFromLeft(left("看视频", "某系列", 90), { stillOpen: true }), null, "看视频不是要做完的事");
});

test("🍚 打断它的是什么；窗口还开没开（标题里有名字，不分大小写）", () => {
  assert.equal(interrupterOf({ away: true }), "休息");
  assert.equal(interrupterOf({ away: false, activity: "看视频", detail: "某系列" }), "看视频「某系列」");
  assert.equal(windowStillOpen("实验数据.xlsx", [{ title: "实验数据.xlsx - Excel" }]), true);
  assert.equal(windowStillOpen("Xiaoyu", [{ title: "xiaoyu - 编辑器" }]), true);
  assert.equal(windowStillOpen("实验数据.xlsx", [{ title: "别的.docx - Word" }]), false);
});

test("🍚 接上原来那套：电脑上回到那件事 = 销账；还在做打断它的那件 = 等", () => {
  const t = { id: 1, what: "小鱼塘 改到一半（3 个文件没提交）", origin: "residue" as const, originNote: "看视频「某系列」", state: "open" as const, createdAt: new Date(T).toISOString(), dueAt: "", discharge: "on_resume" as const, confidence: 0.8, askedAt: "", remindedAt: "", leadMin: 30 };
  assert.equal(residueCheck(t, "小鱼塘", T + 60 * MIN).act, "discharge");
  assert.equal(residueCheck(t, "某系列", T + 60 * MIN).act, "wait", "还在看那个视频");
  assert.equal(residueCheck(t, "", T + 60 * MIN).act, "ask", "那件事过去了才提一句");
});
