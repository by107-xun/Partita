import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLeaveHomeChecklist, isLeaveHomeUtterance, queryLeaveHomeContext } from "./leaveHomeCheck";

const NOW = Date.parse("2026-12-26T13:30:00+08:00");

test("🚪 出门 10 秒检查卡：降雨带伞 + 待取快递 + 3h 内待办 + 随身物位置全部精准收拢", () => {
  assert.equal(isLeaveHomeUtterance("我准备出门了"), true);
  assert.equal(isLeaveHomeUtterance("今天天气怎么样"), false);

  const chk = buildLeaveHomeChecklist({
    privacy: false,
    nowMs: NOW,
    weather: { tempC: 8, label: "小雨", code: "rain" } as any,
    parcels: [
      { id: "p1", status: "ready", station: "西门菜鸟驿站", pickupCode: "12-3-4567", itemSummary: "实验耗材" } as any,
    ],
    openTodosList: [
      {
        id: 1, what: "去教务处盖章", dueAt: "2026-12-26T15:00:00+08:00",
        createdAt: "2026-12-25T10:00:00+08:00", origin: "told", originNote: "", confidence: 1, discharge: "on_say_done",
        state: "open", askedAt: "", remindedAt: "", leadMin: 15, closedAt: "", closedWhy: "",
      },
    ],
    itemLocations: [
      { id: "i1", item: "雨伞", aliases: [], location: "玄关鞋柜左侧", note: "", source: "user_text", seenAt: NOW - 3600_000, history: [] },
      { id: "i2", item: "耳机", aliases: [], location: "书桌显示器下方", note: "", source: "camera_pc", seenAt: NOW - 1800_000, history: [] },
    ],
  });

  assert.equal(chk.hasAny, true);
  assert.equal(chk.items.length, 4);
  assert.match(chk.summaryText, /带伞/);
  assert.match(chk.summaryText, /12-3-4567/);
  assert.match(chk.summaryText, /盖章/);
  assert.match(chk.summaryText, /玄关鞋柜左侧/);

  const ctx = queryLeaveHomeContext("我要出门了", {
    privacy: false,
    nowMs: NOW,
    weather: { tempC: 8, label: "小雨", code: "rain" } as any,
    parcels: [],
    openTodosList: [],
    itemLocations: [],
  });
  assert.match(ctx, /出门 10 秒检查/);
  assert.match(ctx, /带伞/);
});

test("🔒 出门检查卡：无事项不废话，隐私模式严格清空", () => {
  const empty = buildLeaveHomeChecklist({
    privacy: false,
    nowMs: NOW,
    weather: { tempC: 20, label: "晴", code: "clear" } as any,
    parcels: [],
    openTodosList: [],
    itemLocations: [],
  });
  assert.equal(empty.hasAny, false);

  const priv = buildLeaveHomeChecklist({
    privacy: true,
    nowMs: NOW,
    weather: { tempC: 2, label: "暴雨", code: "rain" } as any,
  });
  assert.equal(priv.privacyMasked, true);
  assert.equal(priv.hasAny, false);
});
