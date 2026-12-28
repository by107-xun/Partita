import assert from "node:assert/strict";
import { test } from "node:test";
import { noteDecision, offerOrigin, readDecisions, resetDecisionsForTest, resolveWorkOfferReply } from "./ownerDecisions";
import { decisionsFromLog, decisionsFromOffers, mergeBackfill } from "./ownerDecisionsBackfill";

test("✅ 点头账：记一笔能读回来；坏行跳过；提议从哪来看 goalId 前缀", () => {
  resetDecisionsForTest();
  noteDecision({ kind: "work_offer", via: "console", choice: "no", ask: "要我帮你查下天气吗？" });
  const rows = readDecisions();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].choice, "no");
  assert.ok(rows[0].at, "没给时刻就记现在");
  assert.equal(readDecisions('{"at":"x","kind":"work_offer"}\n坏了的一行\n').length, 1);
  assert.equal(offerOrigin("promise:12"), "promise");
  assert.equal(offerOrigin("event:wx:abc:1"), "event");
  assert.equal(offerOrigin("goal:7"), "goal");
});

test("补老账·日志：控制台去办 / 不用各一行；去办之后紧跟的「点头了 → 交给 dsh」不当口头点头；单独的才算口头", () => {
  const log = [
    "[09:00:00] [提议] 主人在控制台点了「不用」：要我帮你查下附近的书店吗？",
    "[09:01:00] [提议] 主人在控制台点了「去办」：整理一份周末菜谱放到工作目录",
    "[09:01:01] [提议] 主人点头了 → 交给 dsh：整理一份周末菜谱放到工作目录",
    "[09:30:00] [提议] 主人点头了 → 交给 dsh：查一下明天的火车时刻",
    "[09:31:00] [搜索] 别的日志行",
  ].join("\n");
  const offers = [{ id: "event:mt:1", ask: "要我帮你查下附近的书店吗？", task: "查附近书店", from: "会议·某软件", why: "会上提到要买书", at: Date.parse("2026-10-11T08:00:00+08:00") }];
  const rows = decisionsFromLog("2026-10-11", log, offers);
  assert.deepEqual(rows.map((r) => `${r.via}/${r.choice}`), ["console/no", "console/yes", "voice/yes"]);
  assert.equal(rows[0].from, "会议·某软件", "event-offers 里还留着的，补上来源和理由");
  assert.equal(rows[0].task, "查附近书店");
  assert.equal(rows[0].backfill, "log");
  assert.equal(rows[2].task, "查一下明天的火车时刻");
});

test("补老账·清单：全勾 / 全没勾一眼看出；勾了一部分拿待办原话对", () => {
  const item = (text: string, why = "named") => ({ atMs: 0, text, why, title: text.slice(0, 6) });
  const offers = [
    { id: 1, toMs: 0, source: "微信群「甲」", items: [item("周五前把表交上来")], state: "done", decidedAt: "2026-10-11T01:00:00.000Z", todoIds: [5] },
    { id: 2, toMs: 0, source: "微信群「乙」", items: [item("下周一开会"), item("大家记得签到", "everyone")], state: "done", decidedAt: "2026-10-11T02:00:00.000Z", todoIds: [] },
    { id: 3, toMs: 0, source: "某会议", items: [item("你把方案改一下"), item("记得交报销单")], state: "done", decidedAt: "2026-10-11T03:00:00.000Z", todoIds: [9] },
    { id: 4, toMs: 0, source: "某会议", items: [item("还没答的")], state: "pending" },
  ];
  const todos = [{ id: 9, what: "交报销单", originNote: "会上原话（某会议，…）：记得交报销单" }];
  const rows = decisionsFromOffers(offers, todos);
  assert.deepEqual(rows.map((r) => `${r.id}:${r.choice}${r.todoId ? `#${r.todoId}` : ""}`), ["1:yes#5", "2:no", "2:no", "3:no", "3:yes#9"]);
  assert.equal(rows[2].reason, "对所有人说的");
  assert.ok(rows.every((r) => r.via === "unknown" && r.backfill === "offers-file"));
});

test("补老账能反复跑：丢掉上回补的、只补第一条实时记录之前的，不跟实时记的重复", () => {
  const live = { at: "2026-10-13T05:00:00.000Z", kind: "work_offer" as const, via: "console" as const, choice: "yes" as const };
  const oldFill = { at: "2026-10-11T00:00:00.000Z", kind: "work_offer" as const, via: "console" as const, choice: "no" as const, backfill: "log" as const };
  const fill = [
    { ...oldFill, at: "2026-10-12T00:00:00.000Z" },
    { ...oldFill, at: "2026-10-13T06:00:00.000Z", choice: "yes" as const },
  ];
  const merged = mergeBackfill([oldFill, live], fill);
  assert.deepEqual(merged.map((d) => d.at), ["2026-10-12T00:00:00.000Z", "2026-10-13T05:00:00.000Z"]);
});

test("🙋 帮办动作解析：「我已做完」记 yes + dryRun 且不触发干活，区别于去办与不用", () => {
  assert.deepEqual(resolveWorkOfferReply({ ok: true, alreadyDone: true }, false), {
    mode: "already_done",
    choice: "yes",
    dryRun: true,
    quote: "我已做完",
  });
  assert.deepEqual(resolveWorkOfferReply({ ok: false, alreadyDone: true }, false), {
    mode: "already_done",
    choice: "yes",
    dryRun: true,
    quote: "我已做完",
  });
  assert.deepEqual(resolveWorkOfferReply({ ok: true }, false), {
    mode: "run",
    choice: "yes",
    dryRun: false,
  });
  assert.deepEqual(resolveWorkOfferReply({ ok: true }, true), {
    mode: "dry_run",
    choice: "yes",
    dryRun: true,
  });
  assert.deepEqual(resolveWorkOfferReply({ ok: false }, false), {
    mode: "decline",
    choice: "no",
    dryRun: false,
  });
});
