import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _setOutboxFileForTest,
  dispatchPcDesktopBubble,
  outboxSummaryView,
  type RouteContext,
} from "./outbox";

function makeCtx(overrides: Partial<RouteContext> = {}): RouteContext {
  return {
    now: 1_700_000_000_000,
    privacyOn: false,
    activeDevice: "电脑",
    quietNow: false,
    audioPrivate: false,
    todayNonUrgentCount: 0,
    dailyNonUrgentCap: 12,
    cards: [
      {
        id: "pc.local",
        name: "本机桌面",
        category: "pc",
        state: "online",
        detail: "在线",
        powerTier: 1,
        pairing: "local",
        reachability: "local_pc",
        sources: [],
        deliveryChannels: ["bubble", "voice"],
        replyModes: ["free_text"],
        supportsAmbient: false,
        readActions: 0,
        writeActions: 0,
        hardFloorActions: 0,
        presenceHow: "local",
        lastAt: 1_700_000_000_000,
      },
    ],
    ...overrides,
  };
}

test("🫧 dispatchPcDesktopBubble：正文冷却去重、隐私/安静节流、到点提醒永不吞掉且写入发件箱回执", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-pc-outbox-"));
  _setOutboxFileForTest(path.join(dir, "outbox.json"));
  const T = 1_700_000_000_000;
  try {
    const delivered: string[] = [];

    const r1 = dispatchPcDesktopBubble({
      id: "pc:nudge:break:1",
      kind: "inform",
      title: "歇一歇",
      text: "连着在电脑前 60 分钟了，起来动一动吧",
      now: T,
      routeCtx: makeCtx({ now: T }),
      deliver: (t) => delivered.push(t),
    });
    assert.equal(r1.sent, true);
    assert.equal(delivered.length, 1);
    assert.equal(outboxSummaryView(T + 1000).delivered, 1);

    const r2 = dispatchPcDesktopBubble({
      id: "pc:nudge:break:2",
      kind: "inform",
      title: "歇一歇",
      text: "连着在电脑前 60 分钟了，起来动一动吧",
      now: T + 60_000,
      routeCtx: makeCtx({ now: T + 60_000 }),
      deliver: (t) => delivered.push(t),
    });
    assert.equal(r2.sent, false);
    assert.equal(r2.action, "dedup_recent");
    assert.equal(delivered.length, 1);

    const rPrivInform = dispatchPcDesktopBubble({
      id: "pc:life:priv",
      kind: "inform",
      title: "生活提示",
      text: "明早降温记得添衣",
      now: T + 2000,
      routeCtx: makeCtx({ now: T + 2000, privacyOn: true }),
      deliver: (t) => delivered.push(t),
    });
    assert.equal(rPrivInform.sent, false);
    assert.equal(rPrivInform.action, "blocked_privacy");

    const rPrivDue = dispatchPcDesktopBubble({
      id: "pc:due:priv",
      kind: "due_reminder",
      urgency: "high",
      title: "待办快到了",
      text: "⏰ 15:00「提交周报」，还有 10 分钟",
      now: T + 3000,
      routeCtx: makeCtx({ now: T + 3000, privacyOn: true }),
      deliver: (t) => delivered.push(t),
    });
    assert.equal(rPrivDue.sent, true);
    assert.equal(delivered.length, 2);
  } finally {
    _setOutboxFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
