import assert from "node:assert/strict";
import { test } from "node:test";
import { createAttentionShadow } from "./attention/run";
import {
  clearPresenceSources,
  isHomeTurf,
  readPresence,
  registerPersonDevicePresenceSources,
  registerPresenceSource,
  setHomeTurf,
} from "./attention/signals";
import {
  buildUnifiedContextCandidates,
  formatUnifiedBriefForProactive,
  readUnifiedContext,
} from "./context/contextHub";
import { setPrivacy } from "./privacy";
import { decideSpeak, topicsFromAttention } from "./proactiveWorth";
import { projectLike } from "./appTasks/projectAuto";

test("🧠 注意力 1B 升级：临近待办进 OBLIGATION、离机手机/地点进 STATE、外部动态进 EVENT、proactiveWorth 作为输出层", () => {
  const shadow = createAttentionShadow();
  const now = Date.parse("2026-12-07T14:00:00+08:00");

  const d = shadow.tick(now, {
    lastOwnerSpokeAt: now - 30 * 60_000,
    pendingFollowUp: null,
    ownerState: { basis: "none", label: "", activity: "", freshness: "gone", urgency: 0, updatedAt: 0 } as never,
    envCategory: "",
    envFresh: false,
    ongoing: null,
    urgentTodos: [{ id: 101, what: "提交软件工程课程设计", dueMs: now + 10 * 60_000 }],
    pendingOffers: [{ id: "off1", label: "整理资料大纲", atMs: now - 60_000, source: "微信·项目群" }],
    ambient: { phoneApp: "微信读书", wherePlace: "图书馆", scene: null, atMs: now },
    externalEvents: [{ id: "wx1", channel: "wechat", label: "组长@你确认版本", atMs: now - 30_000, urgent: true }],
  });

  assert.ok(d.scored.some((s) => s.source === "OBLIGATION" && s.signature === "obligation/todo/101"), "临近待办必须进入 OBLIGATION");
  assert.ok(d.scored.some((s) => s.source === "STATE" && s.signature.startsWith("owner-doing/ambient/")), "离机手机 App 必须补位进 STATE");
  assert.ok(d.scored.some((s) => s.source === "EVENT" && s.signature === "ext/wechat/wx1"), "外部新鲜事件必须进入 EVENT");
  assert.ok(d.scored.some((s) => s.source === "GOAL" && s.signature === "pet-offer/off1"), "待确认提议必须进入 GOAL");

  const sum = shadow.peekSummary();
  assert.ok(sum.topObligations.some((o) => o.id === "todo:101"), "peekSummary 必须透出未了结 OBLIGATION");

  const topics = topicsFromAttention({
    winnerSource: sum.winner?.source ?? "",
    winnerLabel: sum.winner?.target.label ?? "",
    winnerScore: sum.winner?.finalScore ?? 0,
    topObligations: sum.topObligations,
  });
  assert.ok(topics.length >= 1, "proactiveWorth 输出层应接住注意力高优先话题");
  const speak = decideSpeak(topics, 0.2);
  assert.equal(speak.speak, true);
});

test("📡 person 级手机/手表在场源：非主场时压过 device 级降级，且静默/息屏绝不瞎报 idle", () => {
  const prevHome = isHomeTurf();
  clearPresenceSources();
  try {
    const now = Date.parse("2026-12-07T15:00:00+08:00");
    registerPresenceSource({
      name: "键鼠",
      scope: "device",
      read: () => ({ presence: "idle", note: "10 分钟没动" }),
    });
    let state = { phoneScreenOn: false, phoneAt: 0, watchOnWrist: false, watchAt: 0 };
    registerPersonDevicePresenceSources(() => state);

    setHomeTurf(false);
    assert.equal(readPresence(now).presence, "unknown");

    state = { phoneScreenOn: true, phoneAt: now - 30_000, watchOnWrist: false, watchAt: 0 };
    const v1 = readPresence(now);
    assert.equal(v1.presence, "active");
    assert.equal(v1.scope, "person");

    state = { phoneScreenOn: false, phoneAt: now - 10_000, watchOnWrist: true, watchAt: now - 60_000 };
    assert.equal(readPresence(now).presence, "active");

    state = { phoneScreenOn: false, phoneAt: now - 10_000, watchOnWrist: false, watchAt: now - 10_000 };
    assert.equal(readPresence(now).presence, "unknown");
  } finally {
    clearPresenceSources();
    setHomeTurf(prevHome);
  }
});

test("🌐 统一三层上下文枢纽（Present/Past/Future）：隐私模式硬截断 + 非隐私生成标准候选与紧凑摘要", () => {
  const now = Date.parse("2026-12-07T16:00:00+08:00");
  try {
    setPrivacy(true);
    const privCtx = readUnifiedContext(now, { privacyEnabled: true });
    assert.equal(privCtx.privacyOn, true);
    assert.equal(privCtx.present.phoneApp, "");
    assert.equal(privCtx.present.recentCameraSummary, "");
    assert.equal(privCtx.pastDay.daySummary, "");
    assert.deepEqual(privCtx.future.upcomingCalendar, []);
    assert.deepEqual(buildUnifiedContextCandidates(privCtx, "我在哪"), []);
    assert.equal(formatUnifiedBriefForProactive(privCtx), "");

    setPrivacy(false);
    const fakeSnap = readUnifiedContext(now, { privacyEnabled: false });
    fakeSnap.present.phoneApp = "哔哩哔哩";
    fakeSnap.present.snapshot.where = { source: "phone", place: "自习室", hasCoords: false, atMs: now };
    fakeSnap.future.todayClasses = [{ title: "操作系统实验", start: "16:30", end: "18:00" }];
    fakeSnap.pastDay.daySummary = "今天上午复习，下午在自习室写实验";
    const cands = buildUnifiedContextCandidates(fakeSnap, "我今天还有什么课？我在哪？");
    assert.ok(cands.some((c) => c.id === "hub:present-unified" && c.text.includes("哔哩哔哩") && c.text.includes("自习室")));
    assert.ok(cands.some((c) => c.id === "hub:future-schedule" && c.text.includes("操作系统实验")));
    const brief = formatUnifiedBriefForProactive(fakeSnap);
    assert.ok(brief.includes("自习室") && brief.includes("哔哩哔哩") && brief.includes("今日脉络"));
  } finally {
    setPrivacy(false);
  }
});

test("🛑 Ask-First 边界验证：projectLike 识别开发/比赛项目（先问再做），普通文书起草不误伤", () => {
  assert.equal(projectLike("参加创新挑战赛开发一个原型并部署"), true);
  assert.equal(projectLike("撰写活动报告"), false);
});
