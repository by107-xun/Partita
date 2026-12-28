import assert from "node:assert/strict";
import { test } from "node:test";
import { HEARD, HeardActivity, heardLabel } from "./heard";
import type { SoundKind } from "./sources";

const MEET = { app: "wemeetapp.exe", title: "腾讯会议", kind: "meeting" as const };
const MIN = 60_000;

function play(h: HeardActivity, src: { app: string; title: string; kind: SoundKind } | null, t0: number, durMs: number): number {
  let t = t0;
  for (; t <= t0 + durMs; t += 10_000) h.note(src, t);
  return t;
}

test("★★ 响够 2 分钟才算在开会；弹一声不算", () => {
  const h = new HeardActivity();
  play(h, MEET, 0, 60_000);
  assert.equal(h.view(60_000), null, "1 分钟还不算");
  const t = play(h, MEET, 70_000, 90_000);
  const v = h.view(t);
  assert.equal(v?.phase, "ongoing");
  assert.equal(heardLabel(v!), "在开会（腾讯会议）");
});

test("★★ 会上冷场一会儿不算散会；停够 2 分钟才算，然后半小时内是「刚开完会」", () => {
  const h = new HeardActivity();
  let t = play(h, MEET, 0, 10 * MIN);
  assert.equal(h.view(t + 1.5 * MIN)?.phase, "ongoing", "冷场 1.5 分钟还在开");
  t = play(h, MEET, t + 1.5 * MIN, 5 * MIN);
  const end = t - 10_000;
  const v = h.view(end + HEARD.GAP_MS + 1);
  assert.equal(v?.phase, "ended");
  assert.match(heardLabel(v!), /^刚开完会（腾讯会议，\d\d:\d\d 开始、\d\d:\d\d 结束）$/);
  assert.equal(h.view(end + HEARD.ENDED_KEEP_MS + 1), null, "半小时后就不提了");
});

test("视频：看的时候算「在看视频」，看完不算一件要提的事；音乐不算", () => {
  const h = new HeardActivity();
  const vid = { app: "chrome.exe", title: "某视频_哔哩哔哩_bilibili - Google Chrome", kind: "video" as const };
  const t = play(h, vid, 0, 5 * MIN);
  assert.match(heardLabel(h.view(t)!), /^在看视频（Chrome 里的「某视频/);
  assert.equal(h.view(t + HEARD.GAP_MS + 1), null);
  const h2 = new HeardActivity();
  const t2 = play(h2, { app: "cloudmusic.exe", title: "", kind: "music" as const }, 0, 10 * MIN);
  assert.equal(h2.view(t2), null);
});

test("换了程序：前一件算结束（会议散了接着看视频）", () => {
  const h = new HeardActivity();
  let t = play(h, MEET, 0, 10 * MIN);
  const vid = { app: "chrome.exe", title: "某视频", kind: "video" as const };
  t = play(h, vid, t, 30_000);
  assert.equal(h.view(t)?.phase, "ended");
});

test("隐私模式：reset 之后什么都不知道", () => {
  const h = new HeardActivity();
  const t = play(h, MEET, 0, 5 * MIN);
  h.reset();
  assert.equal(h.view(t), null);
});

test("★★ 聊天软件的提示音不算在通话，也不算开会；真通话连着响才算（2026-11-04）", () => {
  const WX = { app: "Weixin.exe", title: "微信", kind: "call" as const };
  const ding = (h: HeardActivity, t: number) => { h.note(WX, t); h.note(WX, t + 1000); };
  const a = new HeardActivity();
  ding(a, 0);
  assert.ok(!a.meetingSounding(1500), "响一下不用闭嘴");
  assert.equal(a.meetingSceneSource(1500), "", "响一下不是开会");
  const b = new HeardActivity();
  for (let t = 0; t < 30 * MIN; t += 40_000) ding(b, t);
  const end = 30 * MIN - 1000;
  assert.ok(!b.meetingSounding(end), "一连串提示音也不用闭嘴");
  assert.equal(b.meetingSceneSource(end), "");
  assert.equal(b.view(end), null, "也不算「在通话」这件事");
  const c = new HeardActivity();
  let t = 0;
  for (; t <= 5000; t += 1000) c.note(WX, t);
  assert.ok(c.meetingSounding(t), "连着响几秒就该闭嘴了");
  assert.equal(c.meetingSceneSource(t), "", "但还不算开会");
  for (; t <= 3 * MIN; t += 1000) c.note(WX, t);
  assert.equal(c.view(t)?.phase, "ongoing");
  assert.equal(c.meetingSceneSource(t), "", "长通话本身不能证明在开会");
  assert.equal(c.meetingSceneSource(t, () => false), "");
  assert.ok(c.meetingSounding(t));
  assert.ok(c.meetingSceneSource(t, () => true), "同一通电话有会议证据");
  assert.equal(c.view(t + HEARD.GAP_MS)?.confirmedMeeting, true);
});

test("★★ 会议软件一出声就算开会，但若内容已被明确证伪为游戏/闲聊则退出开会", () => {
  const h = new HeardActivity();
  play(h, MEET, 0, 10_000);
  assert.ok(h.meetingSceneSource(10_000).includes("腾讯会议"));
  assert.equal(h.meetingSceneSource(10_000, undefined, () => true), "", "内容证伪为非会议时不再硬判开会");
  assert.equal(h.meetingSceneSource(10_000 + 61_000), "", "一分钟没声音就不算了");
});

test("★★ 「现在别出声」不等 2 分钟：会议软件一出声就算", () => {
  const h = new HeardActivity();
  play(h, MEET, 0, 20_000);
  assert.equal(h.view(20_000), null, "还不算「在开会」这件事");
  assert.ok(h.meetingSounding(20_000), "但已经不该出声了");
  assert.ok(!h.meetingSounding(20_000 + 61_000), "一分钟没声音就不拦了");
  const v = new HeardActivity();
  play(v, { app: "chrome.exe", title: "某视频", kind: "video" }, 0, 20_000);
  assert.ok(!v.meetingSounding(20_000), "看视频不拦");
});
