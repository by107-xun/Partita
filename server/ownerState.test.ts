import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PROBED_FRESH_MS, SAID_GONE_MS, SAID_STALE_MS,
  heardBusy, mergeOwnerState, ownerStateKnown,
} from "./ownerState";

const T0 = 1_700_000_000_000;
const said = (label: string, at: number, watching = false) => ({ label, since: at, updatedAt: at, watching });
const probed = (label: string, at: number) => ({ label, since: at, updatedAt: at });
const NONE = { label: "", since: 0, updatedAt: 0 };

test("★★ 他说的压过探到的 —— 具体的那个才提得出口", () => {
  const s = mergeOwnerState(said("整理数据", T0), probed("写代码", T0), T0);
  assert.equal(s.label, "整理数据");
  assert.equal(s.basis, "said");
});

test("★ 他说的过期了 → 退回探到的，不是退回「不知道」", () => {
  const s = mergeOwnerState(said("整理数据", T0), probed("写代码", T0 + SAID_GONE_MS), T0 + SAID_GONE_MS);
  assert.equal(s.label, "写代码");
  assert.equal(s.basis, "probed");
});

test("★★★ 两个都没有 → none。⚠ 这【不代表他闲着】，代表我不知道", () => {
  const s = mergeOwnerState(NONE, NONE, T0);
  assert.equal(s.basis, "none");
  assert.equal(ownerStateKnown(s), false);
  assert.equal(s.label, "", "绝不许编一个『他在发呆』出来");
});

test("说的那件事放久了 → waiting，但还在", () => {
  const at = T0 - SAID_STALE_MS - 1000;
  const s = mergeOwnerState(said("整理数据", at), NONE, T0);
  assert.equal(s.freshness, "waiting");
  assert.equal(s.label, "整理数据");
});

test("说的放到过期 + 探的也过期 → 什么都没有", () => {
  const s = mergeOwnerState(
    said("整理数据", T0 - SAID_GONE_MS - 1000),
    probed("写代码", T0 - PROBED_FRESH_MS - 1000),
    T0,
  );
  assert.equal(s.basis, "none");
});

test("★ 探到的那一档没有 waiting —— 过了 2 分钟就是没有，不是『搁着』", () => {
  assert.equal(mergeOwnerState(NONE, probed("写代码", T0), T0).freshness, "active");
  assert.equal(mergeOwnerState(NONE, probed("写代码", T0 - PROBED_FRESH_MS - 1), T0).basis, "none");
});

test("★★ urgency 是老链原样搬过来的，不是新指标", () => {
  assert.equal(mergeOwnerState(said("等编译", T0, true), NONE, T0).urgency, 0.7);
  assert.equal(mergeOwnerState(said("等编译", T0, false), NONE, T0).urgency, 0.45);
  assert.equal(mergeOwnerState(NONE, probed("写代码", T0), T0).urgency, 0.1);
  assert.equal(mergeOwnerState(NONE, NONE, T0).urgency, 0);
});

test("★ since 拿不到就退回 updatedAt —— 别报 0", () => {
  const s = mergeOwnerState({ label: "整理数据", since: 0, updatedAt: T0 }, NONE, T0);
  assert.equal(s.since, T0);
});

test("since 有就用 since —— 那才是这件事起头的时刻", () => {
  const s = mergeOwnerState({ label: "整理数据", since: T0 - 60_000, updatedAt: T0 }, NONE, T0);
  assert.equal(s.since, T0 - 60_000);
  assert.equal(s.updatedAt, T0, "上次确认是另一回事，两个都得留着");
});

const heard = (phase: "ongoing" | "ended", label: string, kind = "meeting") => ({ phase, label, kind, since: T0 - 600_000, updatedAt: T0 });

test("★★ 听出来在开会：压过前台窗口（开会时前台可能是别的软件），但压不过他自己说的", () => {
  const h = heard("ongoing", "在开会（腾讯会议）");
  const s = mergeOwnerState(NONE, probed("写代码", T0), T0, h);
  assert.equal(s.basis, "heard");
  assert.equal(s.label, "在开会（腾讯会议）");
  assert.ok(heardBusy(h));
  assert.equal(mergeOwnerState(said("整理数据", T0), probed("写代码", T0), T0, h).basis, "said");
});

test("★★ 刚开完会：挂在前台那句后面，不把「在写代码」挤掉；没有前台信号就单说这件", () => {
  const h = heard("ended", "刚开完会（腾讯会议，15:31–15:46）");
  const s = mergeOwnerState(NONE, probed("写代码", T0), T0, h);
  assert.equal(s.label, "写代码（刚开完会（腾讯会议，15:31–15:46））");
  assert.equal(s.basis, "probed");
  const alone = mergeOwnerState(NONE, NONE, T0, h);
  assert.deepEqual([alone.basis, alone.freshness], ["heard", "waiting"]);
  assert.ok(!heardBusy(h), "开完了就不算忙");
});

test("看视频不算「忙到不能打扰」；已确认开黑/闲聊语音不锁死成开会档，未确认通话仍从严", () => {
  assert.ok(!heardBusy(heard("ongoing", "在看视频（…）", "video")));
  assert.equal(mergeOwnerState(NONE, NONE, T0, null).basis, "none");

  const gameCall = { ...heard("ongoing", "在通话（微信）", "call"), callPurpose: "game" as const };
  assert.equal(heardBusy(gameCall), false);
  const sg = mergeOwnerState(NONE, NONE, T0, gameCall);
  assert.equal(sg.activity, "打游戏");
  assert.equal(sg.urgency, 0.1);

  const casualCall = { ...heard("ongoing", "在通话（QQ）", "call"), callPurpose: "casual" as const };
  assert.equal(heardBusy(casualCall), false);
  assert.equal(mergeOwnerState(NONE, NONE, T0, casualCall).activity, "聊天");

  const unknownCall = { ...heard("ongoing", "在通话（微信）", "call"), callPurpose: "unknown" as const };
  assert.equal(heardBusy(unknownCall), true, "未确认用途的通话照旧从严");
  assert.equal(mergeOwnerState(NONE, NONE, T0, unknownCall).activity, "通话");
});
