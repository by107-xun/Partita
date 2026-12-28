import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarClassAt, calendarExamAt, sceneFrom } from "../attention/scene";
import { calendarEvidenceAt, collectEvidence } from "../attention/situationRun";
import { envState } from "../state/envState";
import { deriveActiveDevice, readNowSnapshot } from "./nowSnapshot";
import { _resetRoomPresenceForTest, clearRoomPresence, readRoomPresence, updateRoomPresence } from "./roomPresence";

const T = 1_800_000_000_000;

test("🧭 活跃设备推导：新鲜才认，双端失联或空闲一律 unknown", () => {
  assert.equal(deriveActiveDevice({ pcUpdatedAt: T - 10_000, pcIdleSec: 5, phoneScreenOn: false, phoneAt: 0 }, T), "电脑");
  assert.equal(deriveActiveDevice({ pcUpdatedAt: T - 10_000, pcIdleSec: 300, phoneScreenOn: true, phoneAt: T - 30_000 }, T), "手机");
  assert.equal(deriveActiveDevice({ pcUpdatedAt: T - 10_000, pcIdleSec: 10, phoneScreenOn: true, phoneAt: T - 30_000 }, T), "电脑+手机");
  assert.equal(deriveActiveDevice({ pcUpdatedAt: T - 10 * 60_000, pcIdleSec: 5, phoneScreenOn: false, phoneAt: T - 10_000 }, T), "unknown", "电脑过期 + 手机灭屏 = 未知");
  assert.equal(deriveActiveDevice({ pcUpdatedAt: 0, pcIdleSec: 0, phoneScreenOn: true, phoneAt: T - 20 * 60_000 }, T), "unknown", "手机心跳过期 = 未知");
});

test("🧭 手机系统日历进处境与场合：只收非全天、正在点上的计划，绝不靠日历单独判上课/考试", () => {
  const entries = [
    { title: "天文社讨论会", start: T + 10 * 60_000, end: T + 70 * 60_000, allDay: false },
    { title: "全天校庆", start: T - 3_600_000, end: T + 12 * 3_600_000, allDay: true },
    { title: "明天的例会", start: T + 24 * 3_600_000, end: T + 25 * 3_600_000, allDay: false },
  ];
  const r = calendarEvidenceAt(entries, T, T - 60_000);
  assert.equal(r.scheduleNow, true);
  assert.equal(r.evidence.length, 1);
  assert.equal(r.evidence[0].source, "手机日历");
  assert.equal(r.evidence[0].device, "手机");
  assert.equal(r.evidence[0].note, "计划，不代表真去了");

  assert.equal(calendarClassAt([{ title: "线性代数课", start: T - 5 * 60_000, end: T + 45 * 60_000, allDay: false }], T), true);
  assert.equal(calendarClassAt([{ title: "图书馆值班", start: T - 5 * 60_000, end: T + 45 * 60_000, allDay: false }], T), false);
  assert.equal(calendarExamAt([{ title: "期中测验", start: T - 5 * 60_000, end: T + 60 * 60_000, allDay: false }], T), true);
  assert.equal(sceneFrom({ meeting: false, lines: [], classScheduled: true, examScheduled: true }, T).scene, null, "光有计划不听到说话绝不算上课或考试");
});

test("🧭 处境证据防陈旧：电脑信号过期不再喂「刚在动」；屋里在场旁人进证据", () => {
  const saved = { ...envState };
  _resetRoomPresenceForTest();
  try {
    Object.assign(envState, {
      envUpdatedAt: T - 10 * 60_000,
      envCategory: "打游戏",
      envRawCategory: "打游戏",
      envLastApp: "demo.exe",
      envIdleSec: 5,
      envFullscreen: true,
      envOpenWindowsAt: 0,
      envOpenWindows: [],
    });
    const staleRes = collectEvidence(T, "打游戏");
    assert.ok(!staleRes.evidence.some((e) => e.source === "前台窗口" || e.source === "键鼠"), "过期电脑信号不应进处境");
    assert.equal(staleRes.fullscreenOther, false);

    updateRoomPresence("conn-1", {
      participants: [{ role: "guest", personId: 7, label: "小林", lastActive: T - 5_000 }],
      groupMode: true,
      othersPresentUntil: T + 60_000,
      updatedAt: T - 5_000,
    });
    const withRoom = collectEvidence(T, "看文档/办公");
    assert.ok(withRoom.evidence.some((e) => e.source === "在场声纹"), "应包含在场声纹证据");
    assert.ok(withRoom.othersHeard >= 3, "屋里有旁人时应触发掂量");
  } finally {
    Object.assign(envState, saved);
    _resetRoomPresenceForTest();
  }
});

test("🧭 「此刻」只读快照汇聚 + 隐私模式遮蔽 + 屋里多人去重与断线清理", () => {
  _resetRoomPresenceForTest();
  try {
    updateRoomPresence("c1", {
      participants: [
        { role: "stranger", personId: 10, label: "小林", lastActive: T - 10_000 },
        { role: "stranger", personId: 11, label: "某人2", lastActive: T - 100_000 },
      ],
      groupMode: true,
      othersPresentUntil: T + 30_000,
      updatedAt: T - 10_000,
    });
    updateRoomPresence("c2", {
      participants: [
        { role: "guest", personId: 10, label: "小林", lastActive: T - 5_000 },
      ],
      groupMode: true,
      othersPresentUntil: T + 60_000,
      updatedAt: T - 5_000,
    });

    const room = readRoomPresence(T);
    assert.equal(room.participants.length, 1);
    assert.equal(room.participants[0].role, "guest");
    assert.equal(room.guestCount, 1);
    assert.equal(room.strangerCount, 0);

    const normal = readNowSnapshot(T, { privacyEnabled: false });
    assert.equal(normal.nearby.participants.length, 1);
    assert.ok(normal.sources.cards.length >= 14);

    const priv = readNowSnapshot(T, { privacyEnabled: true });
    assert.equal(priv.privacyOn, true);
    assert.equal(priv.activeDevice, "unknown");
    assert.equal(priv.where, null);
    assert.equal(priv.nearby.participants.length, 0);
    assert.ok(priv.sources.paused > 0);

    clearRoomPresence("c1");
    clearRoomPresence("c2");
    assert.equal(readRoomPresence(T).othersPresent, false);
  } finally {
    _resetRoomPresenceForTest();
  }
});
