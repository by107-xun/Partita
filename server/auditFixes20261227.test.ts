import assert from "node:assert/strict";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { applyPendingCoreRestore } from "./storage/coreBackup";
import { hardenHttpCors } from "./ws/hub";
import { initObserved, recordObserved, listObserved, closeObservedForTest } from "./observed/store";
import { schoolFromFacts } from "./goals/notices";
import { queryLifeWishlistContext } from "./life/lifeWishlist";
import { buildPreMeetBrief } from "./social/preMeetBrief";
import { buildLeaveHomeChecklist } from "./life/leaveHomeCheck";
import { buildDailyBriefing } from "./context/dailyBriefing";
import { serviceReceiptVerdict } from "./goals/receiptDischarge";
import { evaluateSpatialContinuity } from "./devices/spatialContinuity";
import { buildActionablePrepCards } from "./goals/prepCards";

test("🔐 CORS 收敛：hardenHttpCors 禁止向未知外站返回 *，且仅向受信任本机来源反射 Origin + Vary", () => {
  const makeMockRes = () => {
    const headers: Record<string, string> = {};
    const res = {
      setHeader(k: string, v: string) { headers[k.toLowerCase()] = String(v); return res; },
      writeHead(_code: number, h?: Record<string, string>) {
        if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v);
        return res;
      },
    } as unknown as http.ServerResponse;
    return { res, headers };
  };

  const evil = makeMockRes();
  hardenHttpCors({ headers: { origin: "https://evil.example" } } as http.IncomingMessage, evil.res, false);
  evil.res.writeHead(200, { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" });
  assert.equal(evil.headers["access-control-allow-origin"], undefined);

  const local = makeMockRes();
  hardenHttpCors({ headers: { origin: "http://localhost:5173" } } as http.IncomingMessage, local.res, false);
  local.res.writeHead(200, { "Access-Control-Allow-Origin": "*" });
  assert.equal(local.headers["access-control-allow-origin"], "http://localhost:5173");
  assert.equal(local.headers["vary"], "Origin");
});

test("💾 换机恢复安全：applyPendingCoreRestore 在开库前原子替换 pending-restore/*.db 并清除残留 -wal/-shm", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-pending-restore-"));
  try {
    const liveDb = path.join(dir, "memory.db");
    fs.writeFileSync(liveDb, "OLD_DB_BYTES", "utf8");
    fs.writeFileSync(`${liveDb}-wal`, "STALE_WAL", "utf8");
    fs.writeFileSync(`${liveDb}-shm`, "STALE_SHM", "utf8");

    const pendingDir = path.join(dir, "pending-restore");
    fs.mkdirSync(pendingDir, { recursive: true });
    fs.writeFileSync(path.join(pendingDir, "memory.db"), "RESTORED_DB_BYTES", "utf8");

    const restored = applyPendingCoreRestore(dir);
    assert.deepEqual(restored, ["memory.db"]);
    assert.equal(fs.readFileSync(liveDb, "utf8"), "RESTORED_DB_BYTES");
    assert.equal(fs.existsSync(`${liveDb}-wal`), false);
    assert.equal(fs.existsSync(`${liveDb}-shm`), false);
    assert.equal(fs.existsSync(path.join(pendingDir, "memory.db")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔎 listObserved SQL 时间窗：传入 sinceMs/untilMs 可直接精确检索跨日历史而不被近期条目截断", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-obs-window-"));
  try {
    const dbFile = path.join(dir, "observed.db");
    assert.equal(initObserved(dbFile), true);
    const now = Date.parse("2026-12-27T12:00:00+08:00");
    const tenDaysAgo = now - 10 * 86_400_000;
    recordObserved({
      channel: "email",
      points: ["劳务补贴发放通知 800 元"],
      sourceLabel: "测试邮箱",
      doing: "收邮件",
      fromMs: tenDaysAgo,
      toMs: tenDaysAgo,
      groupId: "mail:old1",
    });
    for (let i = 0; i < 6; i++) {
      recordObserved({
        channel: "chat",
        points: [`今日群聊消息 ${i}`],
        sourceLabel: "测试群",
        doing: "聊天",
        fromMs: now - i * 60_000,
        toMs: now - i * 60_000,
        groupId: `wx:recent:${i}`,
      });
    }
    const hits = listObserved({
      channel: "email",
      sinceMs: tenDaysAgo - 3600_000,
      untilMs: tenDaysAgo + 3600_000,
      limit: 2,
    });
    assert.equal(hits.length, 1);
    assert.match(hits[0].statement, /劳务补贴/);
  } finally {
    closeObservedForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🎓 schoolFromFacts：当前在读院校权重高于已毕业母校", () => {
  const school = schoolFromFacts([
    "本科毕业于星海理工大学",
    "之前已从星海理工大学毕业",
    "目前在云岚科技大学读研",
  ]);
  assert.equal(school, "云岚科技大学");
});

test("🌿 queryLifeWishlistContext：对话可直查生活愿望单与补货/退货倒计时，隐私模式严格拦截", () => {
  const now = Date.parse("2026-12-27T12:00:00+08:00");
  const ctx = queryLifeWishlistContext("看看我的愿望单和补货清单", now, {
    privacy: false,
    wishes: [{
      id: "w1", kind: "food", title: "潮汕牛肉火锅", tags: ["暖胃热食"], note: "冬天去",
      source: "chat", status: "active", createdAt: now, updatedAt: now,
    }],
    recurring: [{
      id: "r1", kind: "restock", title: "补货：牙膏", placeHint: "超市", dueAtMs: null,
      source: "chat", status: "active", createdAt: now, updatedAt: now,
    }],
  });
  assert.match(ctx, /潮汕牛肉火锅/);
  assert.match(ctx, /补货：牙膏/);

  const priv = queryLifeWishlistContext("看看我的愿望单", now, {
    privacy: true,
    wishes: [{
      id: "w1", kind: "food", title: "潮汕牛肉火锅", tags: [], note: "",
      source: "chat", status: "active", createdAt: now, updatedAt: now,
    }],
    recurring: [],
  });
  assert.equal(priv, "");
});

test("🤝 preMeetBrief：融合朋友圈动态与共同圈子熟梗，并在隐私模式返回 null", () => {
  const now = Date.parse("2026-12-27T14:00:00+08:00");
  const brief = buildPreMeetBrief(
    { name: "测试同学" },
    {
      privacy: false,
      nowMs: now,
      peopleList: [{
        id: 7,
        label: "测试同学",
        relation: "同学",
        tags: ["实验搭档"],
        commonGroups: ["算法小组"],
        likes: ["手冲咖啡"],
        dislikes: [],
        bio: "",
        lastContactAt: "2026-12-25T10:00:00+08:00",
      }],
      sharedByPerson: () => [],
      observedByName: () => [],
      openTodosList: [],
      graphAvoidHints: () => [],
      momentsHint: () => "12-26 刚跑完半马",
      circleHints: () => ["「开卷」：小组黑话，指提前写完实验报告"],
    },
  );
  assert.ok(brief);
  assert.match(brief!.momentsSummary ?? "", /半马/);
  assert.equal(brief!.circlePhrases?.length, 1);
  assert.ok(brief!.bullets.some((b) => b.includes("朋友圈")));
  assert.ok(brief!.bullets.some((b) => b.includes("共同圈子熟梗")));
  assert.equal(buildPreMeetBrief({ name: "测试同学" }, { privacy: true }), null);
});

test("🚪 leaveHomeCheck + 🌅 dailyBriefing + 🎙 prepCards + 🧭 spatialContinuity + 🧾 receiptDischarge 跨源联动验证", () => {
  const now = Date.parse("2026-12-27T08:00:00+08:00");

  const leave = buildLeaveHomeChecklist({
    privacy: false,
    nowMs: now,
    weather: { tempC: 18, label: "晴", code: "clear" } as any,
    parcels: [],
    openTodosList: [],
    itemLocations: [],
    activeHomeDevices: [{ alias: "书房吸顶灯" }],
    calendarList: [{ id: "c1", phoneId: "p1", title: "实验室周例会", start: now + 60 * 60_000, end: now + 120 * 60_000, allDay: false }],
    recurringItems: [{
      id: "rec1", kind: "restock", title: "补货：抽纸", placeHint: "超市", dueAtMs: null,
      source: "chat", status: "active", createdAt: now, updatedAt: now,
    }],
  });
  assert.equal(leave.hasAny, true);
  assert.match(leave.summaryText, /书房吸顶灯/);
  assert.match(leave.summaryText, /实验室周例会/);
  assert.match(leave.summaryText, /补货：抽纸/);

  const morning = buildDailyBriefing("morning", now, {
    timetable: [],
    openTodos: [],
    weather: null,
    runs: [],
    turnTracked: [],
    sleepMin: 340,
    readyParcelsCount: 2,
    calendarEvents: [{ id: "c2", phoneId: "p1", title: "导师一对一讨论", start: now + 2 * 3600_000, end: now + 3 * 3600_000, allDay: false }],
  });
  assert.match(morning.summary, /睡眠约 5\.7 小时/);
  assert.match(morning.summary, /2 件待取快递/);
  assert.match(morning.summary, /导师一对一讨论/);

  const evening = buildDailyBriefing("evening", now, {
    timetable: [],
    openTodos: [],
    weather: null,
    runs: [],
    turnTracked: [],
    wellnessNote: null,
    safetyNetPendingCount: 3,
    prepReadyCount: 2,
  });
  assert.match(evening.summary, /3 条疑似未结事项/);
  assert.match(evening.summary, /2 份待办筹备资料/);

  const classStart = Date.parse("2026-12-27T10:00:00+08:00");
  const prepCards = buildActionablePrepCards({
    now,
    privacy: false,
    todos: [],
    weather: null,
    timetableEntries: [{
      id: "tt1",
      course: "现代数值分析",
      weekday: 7,
      start: "10:00",
      end: "11:40",
      place: "教A-204",
      teacher: "示例老师",
      weeks: "",
      source: "手打",
      createdAt: now,
    }],
    recentObsLookup: () => [],
    readyFilesLookup: () => [],
    sessionsLookup: () => [{
      id: "s1",
      kind: "上课",
      fromMs: classStart - 7 * 86_400_000,
      toMs: classStart - 7 * 86_400_000 + 5400_000,
      chars: 2000,
      status: "好了",
      course: "现代数值分析",
      summary: {
        topic: "共轭梯度法收敛分析",
        outline: ["矩阵条件数影响", "预处理矩阵构造"],
        maybe: [],
        dropped: [],
        questions: [{ kind: "ask", question: "下周需推导预处理共轭梯度误差界", quote: "下周需推导", atMs: classStart - 7 * 86_400_000 }],
      },
      createdAt: classStart - 7 * 86_400_000,
    }],
  });
  assert.equal(prepCards.length, 1);
  assert.ok(prepCards[0].checklist.some((c) => c.text.includes("上节课留有 1 个问题")));

  const spatial = evaluateSpatialContinuity({
    now,
    pcFullscreen: false,
    pcActivity: "idle",
    pcActiveApp: "",
    pcIdleSec: 1200,
    seatState: "empty",
    seatVerified: true,
    awaySec: 1200,
    homeState: "away",
    homeLabel: "高架路段",
    sleeping: false,
    watchOnWrist: true,
    carConnected: true,
    openTodosCount: 1,
    topTodoTitle: "示例任务",
    safetyNetPendingCount: 0,
    privacyOn: false,
  });
  assert.equal(spatial.snapshot.mode, "mobile_away");
  assert.match(spatial.snapshot.subline, /车机蓝牙/);

  const verdict = serviceReceiptVerdict(
    { id: 99, what: "提交雨课堂作业", createdAt: new Date(now - 3600_000).toISOString() },
    now,
    [{ atMs: now - 300_000, sourceLabel: "雨课堂", statement: "雨课堂作业已提交" }],
    [],
    [{ atMs: now - 180_000, text: "我（主人自己）：雨课堂作业已经交完了" }],
  );
  assert.ok(verdict);
  assert.equal(verdict!.category, "online_submit");

  const memDb = new Database(":memory:");
  memDb.close();
});
