import assert from "node:assert/strict";
import { test } from "node:test";
import { readSceneObservation } from "../attention/scene";
import { interrupterOf, offPcDoing } from "../goals/pcResidue";
import { ownerStateNow } from "../ownerNow";
import { phoneActivityOf, readPhoneObservation } from "../phone/usage";
import { envState } from "../state/envState";
import { focus } from "../state/focus";
import { readWhereObservation } from "../whereNow";
import { registerObservationSource } from "./observations";
import { fuseOwnerActivity } from "./ownerFusion";

const T = 5_000_000;

test("📱 手机 App 名 → 在做哪类事（跟电脑同一套词）；QQ音乐是听音乐不是聊天；认不出 = 不声称", () => {
  assert.equal(phoneActivityOf("微信"), "聊天");
  assert.equal(phoneActivityOf("抖音"), "看视频");
  assert.equal(phoneActivityOf("哔哩哔哩"), "看视频");
  assert.equal(phoneActivityOf("QQ音乐"), "听音乐");
  assert.equal(phoneActivityOf("学习通"), "看文档/办公");
  assert.equal(phoneActivityOf("某个没见过的App"), "");
  assert.equal(phoneActivityOf(""), "");
});

test("📱 手机前台进观测层：亮屏且新鲜才报；灭屏 / 太久没报 = 不报（不知道，不是不在）", () => {
  const s = { screenOn: true, app: "抖音", at: T - 60_000, appSince: T - 300_000 };
  assert.deepEqual(readPhoneObservation(s, T), [{ source: "手机前台", scope: "person", subject: "owner", kind: "activity", basis: "phone", value: "看视频", detail: "抖音", confidence: 0.5, at: T - 60_000, since: T - 300_000 }]);
  assert.deepEqual(readPhoneObservation({ ...s, screenOn: false }, T), []);
  assert.deepEqual(readPhoneObservation({ ...s, at: T - 20 * 60_000 }, T), []);
});

test("★ 手机只进分布、不顶掉电脑前台：「他主要在做什么」跟没接手机时一字不差", () => {
  const savedEnv = { ...envState }, savedFocus = { ...focus };
  try {
    Object.assign(focus, { currentFocus: "", focusAt: 0, focusSince: 0 });
    Object.assign(envState, { envCategory: "写代码", envStableTitle: "a.ts - 某项目 - Visual Studio Code", envSince: T - 600_000, envUpdatedAt: T - 1000 });
    const before = ownerStateNow(T);
    const off = registerObservationSource({ name: "手机前台", read: (now) => readPhoneObservation({ screenOn: true, app: "微信", at: now - 1000, appSince: now - 1000 }, now) });
    try {
      const after = ownerStateNow(T);
      assert.equal(after.label, before.label);
      assert.equal(after.activity, before.activity);
      assert.equal(after.basis, before.basis);
      assert.ok(after.activities?.some((a) => a.activity === "聊天"), "分布里多了手机那一票");
      assert.ok(!before.activities?.some((a) => a.activity === "聊天"));
    } finally { off(); }
  } finally { Object.assign(envState, savedEnv); Object.assign(focus, savedFocus); }
});

test("🏫 场合「上课」进观测层；开会只有电脑声音判出的不重复报（那路已经报了），线下开会照报；分布里算工作学习", () => {
  const s = { scene: "上课" as const, basis: ["麦克风·手机"], since: T - 600_000, at: T - 5000 };
  const obs = readSceneObservation(s, T);
  assert.equal(obs[0]?.value, "上课");
  assert.deepEqual(readSceneObservation({ ...s, scene: "开会", basis: ["电脑声音（会议软件）"] }, T), [], "电脑声音那路已经报了");
  assert.deepEqual(readSceneObservation({ ...s, scene: "开会" }, T).map((o) => [o.value, o.confidence]), [["开会", 0.65]], "随身听判出的线下开会");
  assert.equal(readSceneObservation({ ...s, scene: "开会", basis: ["手表标记"] }, T)[0]?.confidence, 0.85, "手表手动标记更有把握");
  assert.deepEqual(readSceneObservation({ ...s, at: T - 5 * 60_000 }, T), [], "算出来太久了");
  const f = fuseOwnerActivity(obs, T);
  assert.deepEqual(f.activities.map((a) => [a.activity, a.domain]), [["上课", "工作学习"]]);
});

test("📍 位置进观测层：坐标换成 GCJ-02、三位小数；他说的地名原样；没有 = 不报", () => {
  const phone = readWhereObservation({ source: "phone", lat: 30.5, lon: 114.3, accuracyM: 35, atMs: T }, T)[0];
  assert.equal(phone.kind, "place");
  assert.equal(phone.source, "手机定位");
  assert.match(phone.value, /^30\.\d{3},114\.\d{3}$/);
  assert.equal(phone.detail, "误差约 35 米");
  assert.equal(readWhereObservation({ source: "said", place: "图书馆", atMs: T }, T)[0].value, "图书馆");
  assert.deepEqual(readWhereObservation(null, T), []);
});

test("🍚 离开电脑时人在干嘛（只读观测层）：在上课 > 在用手机；进「被什么打断」", () => {
  const phone = { subject: "owner" as const, kind: "activity" as const, basis: "phone" as const, value: "看视频", detail: "抖音" };
  const scene = { subject: "owner" as const, kind: "activity" as const, basis: "scene" as const, value: "上课" };
  assert.equal(offPcDoing([phone]), "在用手机（抖音）");
  assert.equal(offPcDoing([phone, scene]), "上课");
  assert.equal(offPcDoing([]), "");
  assert.equal(interrupterOf({ away: true, offPc: "在用手机（抖音）" }), "在用手机（抖音）");
  assert.equal(interrupterOf({ away: true }), "休息", "不知道人在干嘛：照旧");
});
