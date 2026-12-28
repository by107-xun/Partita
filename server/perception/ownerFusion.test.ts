import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerStimulation } from "../attention/ownerWeight";
import type { Observation } from "./observations";
import { fuseOwnerActivity, stepOwnerFocus } from "./ownerFusion";

const NOW = 10_000_000;
const win = (value: string, at = NOW - 1000): Observation => ({ source: "前台窗口", scope: "device", subject: "owner", kind: "activity", basis: "probed", value, confidence: 0.5, at });
const said = (value: string, at = NOW - 60_000): Observation => ({ source: "你说的", scope: "person", subject: "owner", kind: "activity", basis: "said", value, confidence: 0.8, at });
const heard = (kind: string, phase = "ongoing"): Observation => ({ source: "电脑声音", scope: "device", subject: "owner", kind: "activity", basis: "heard", value: "在开会", confidence: 0.7, at: NOW - 1000, extra: { kind, phase } });

test("A2 只有一个来源：分布就是它一个，专注跟原来那张分量表一样", () => {
  for (const a of ["写代码", "看文档/办公", "看视频", "上网", "聊天"]) {
    const f = fuseOwnerActivity([win(a)], NOW);
    assert.deepEqual(f.activities.map((x) => [x.activity, x.p]), [[a, 1]]);
    assert.equal(f.focusInstant, Math.round(ownerStimulation({ activity: a, basis: "probed", freshness: "active" }) * 1000) / 1000, a);
  }
  const m = fuseOwnerActivity([heard("meeting")], NOW);
  assert.equal(m.activities[0].activity, "开会");
  assert.equal(m.focusInstant, 0.95);
});

test("★ A2 来源打架时两个都留着（原来只留赢家）：开会时窗口还是写代码 → 开会占大头、写代码也在", () => {
  const f = fuseOwnerActivity([heard("meeting"), win("写代码")], NOW);
  assert.deepEqual(f.activities.map((x) => x.activity), ["开会", "写代码"]);
  assert.ok(f.activities[0].p > 0.5 && f.activities[1].p > 0.3);
  assert.ok(f.focusInstant > 0.85 && f.focusInstant < 0.95, `开会和写代码都是专注的事：${f.focusInstant}`);
});

test("A2 他亲口说的：拿窗口类别兜底、分量加一点；过期了就不算；窗口过期也不算", () => {
  const f = fuseOwnerActivity([said("整理报告数据"), win("写代码")], NOW);
  assert.equal(f.activities[0].activity, "写代码");
  assert.ok(f.focusInstant > 0.8, "他说了在忙：比光看窗口更专注");
  assert.equal(fuseOwnerActivity([said("整理报告数据", NOW - 2 * 3600_000)], NOW).known, false, "两小时前说的不算了");
  assert.equal(fuseOwnerActivity([win("写代码", NOW - 10 * 60_000)], NOW).known, false, "窗口信号十分钟没来，不知道");
});

test("A2 平滑：头一回知道直接取值；之后每轮往目标靠一半；不知道了就往 0 掉（不是骤降）", () => {
  assert.equal(stepOwnerFocus(0, { focusInstant: 0.8, known: true }), 0.8);
  assert.equal(stepOwnerFocus(0.8, { focusInstant: 0.4, known: true }), 0.6);
  assert.equal(stepOwnerFocus(0.8, { focusInstant: 0, known: false }), 0.4);
});
