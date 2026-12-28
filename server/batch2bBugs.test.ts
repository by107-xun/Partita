import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CloudClock } from "./cloud/clock";
import type { CloudPhoneClient } from "./cloud/gateway";
import { CloudStore } from "./cloud/store";
import { applyCloudTodosToLocal, collectLocalEdgePush } from "./edge/startEdge";
import { openItemsFrom } from "./goals/chatFollowup";
import { addPerson, closePeopleForTest, initPeople } from "./people";
import { eventsOn } from "./observed/segments";
import { initMemory } from "./memory";
import { addTodo, closeTodo, initTodos, listTodos } from "./todos";
import { petJustOffered } from "./router/decision";
import { assembleConversationContext } from "./runtime/context/ContextAssembler";
import { createInitialRuntimeState } from "./runtime/state/RuntimeState";
import { cleanWechatFileName } from "./wechat/files";

test("🧩 ContextAssembler：persona_core(rule.md) 超过 3500 字不再被腰斩，retrieved_record 完整放行至 5200 字，且 36 块预算不饿死 memory_rule", () => {
  const longPersona = `${"基础人设描述".repeat(500)}\n## 铁律规则\n${"不可违背的核心规则条目；".repeat(120)}`;
  assert.ok(longPersona.length > 4000);
  const longRecord = `微信原话记录：${"关键对话条目。".repeat(650)}`;
  assert.ok(longRecord.length > 4200 && longRecord.length < 5200);

  const state = createInitialRuntimeState(
    { userId: "owner", companionId: "pet", conversationId: "c1", sessionId: "s1", deviceId: "pc" },
    Date.now(),
  );
  const candidates = [
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `profile:${i}`,
      kind: "profile_core" as const,
      text: `主人画像特征编号_${i}_测试内容`,
      source: "profile",
      confidence: 0.9,
      priority: 80,
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `graph:${i}`,
      kind: "graph_evidence" as const,
      text: `图谱线索_${i}_项目资料`,
      source: "graph",
      confidence: 0.9,
      priority: 75,
      contextMatch: 0.9,
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      id: `world:${i}`,
      kind: "world_state" as const,
      text: `世界状态_${i}_项目资料`,
      source: "world",
      confidence: 0.9,
      priority: 75,
      contextMatch: 0.9,
    })),
    ...Array.from({ length: 2 }, (_, i) => ({
      id: `env:${i}`,
      kind: "environment" as const,
      text: `环境状态_${i}_项目资料`,
      source: "env",
      confidence: 0.9,
      priority: 75,
      contextMatch: 0.9,
    })),
    {
      id: "rec:wx1",
      kind: "retrieved_record" as const,
      text: longRecord,
      source: "wechat_lookup",
      confidence: 1,
      priority: 90,
    },
    {
      id: "rule:important",
      kind: "memory_rule" as const,
      text: "规则：遇到项目资料要先核对版本号再回复",
      source: "memory",
      confidence: 1,
      priority: 85,
      contextMatch: 1,
    },
    {
      id: "fact:important",
      kind: "memory_fact" as const,
      text: "事实：项目资料存放在工作区目录里",
      source: "memory",
      confidence: 1,
      priority: 85,
      contextMatch: 1,
    },
  ];

  const out = assembleConversationContext({
    identity: state.identity,
    userMessage: "帮我看下项目资料和版本号",
    mode: "conversation",
    persona: longPersona,
    runtimeState: state,
    recentConversation: [],
    candidates,
  });

  const personaBlock = out.blocks.find((b) => b.kind === "persona_core");
  assert.ok(personaBlock);
  assert.ok(personaBlock.text.includes("不可违背的核心规则条目"), "persona_core 末尾 rule.md 不得被 3500 字截断");
  const recBlock = out.blocks.find((b) => b.kind === "retrieved_record");
  assert.ok(recBlock);
  assert.equal(recBlock.text.length, longRecord.length, "retrieved_record 应按 5200 预算完整保留");
  assert.ok(out.blocks.some((b) => b.id === "rule:important"), "memory_rule 不得被 maxBlocks=20 饿死");
  assert.ok(out.blocks.some((b) => b.id === "fact:important"), "memory_fact 不得被 maxBlocks=20 饿死");
});

test("🧵 segments 默认开启 + petJustOffered 同时认「你：」与「你（桌宠）：」+ cleanWechatFileName 剥离正文尾巴", () => {
  const prev = process.env.PARTITA_EVENTS;
  delete process.env.PARTITA_EVENTS;
  try {
    assert.equal(eventsOn(), true, "未显式设 PARTITA_EVENTS=0 时应默认开启片段写入");
    process.env.PARTITA_EVENTS = "0";
    assert.equal(eventsOn(), false);
  } finally {
    if (prev === undefined) delete process.env.PARTITA_EVENTS;
    else process.env.PARTITA_EVENTS = prev;
  }

  assert.equal(petJustOffered("用户：发个表\n你：要我现在去整理吗？"), true);
  assert.equal(petJustOffered("用户：发个表\n你（桌宠）：要不要我帮你整理？"), true);
  assert.equal(petJustOffered("你：好的收到了。"), false);

  assert.equal(cleanWechatFileName("季度汇报.docx，正文：「详见第三页数据」"), "季度汇报.docx");
  assert.equal(cleanWechatFileName("排班表.xlsx（已读正文）"), "排班表.xlsx");
  assert.equal(cleanWechatFileName("纯文件名.pdf"), "纯文件名.pdf");
});

test("⏰ CloudClock 重连补送离线待办提醒后，同步回写 remindedAt，下轮 tick 绝不重复发第二遍", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-clock-dedup-"));
  const store = new CloudStore(path.join(dir, "cloud.db"));
  const sent: { id: string; title: string; text: string }[] = [];
  let online: CloudPhoneClient[] = [];
  const fakePhone: CloudPhoneClient = {
    id: "p1",
    sid: "s1",
    name: "测试手机",
    deviceKind: "phone",
    deviceTz: "Asia/Shanghai",
    caps: [],
    calendarReadable: false,
    clockSkewMs: 0,
    lastSeenAt: Date.now(),
    toLocalTime: (ms) => ms,
    send: (m) => {
      if (m.type === "timed_notice") sent.push({ id: m.id, title: m.title, text: m.text });
      return true;
    },
    sendRaw: () => true,
    close: () => {},
  };
  try {
    const now = Date.parse("2026-12-07T09:55:00+08:00");
    store.upsertTodo({
      id: "ct_demo_1",
      what: "提交课程实验报告",
      dueAt: "2026-12-07T10:00:00+08:00",
      discharge: "at_time",
      leadMin: 10,
      source: "phone",
      createdAt: now - 60_000,
      updatedAt: now - 60_000,
    });

    const clock = new CloudClock(store, {
      isPrivacyOn: () => false,
      onlinePhones: () => online,
      calendarItems: () => [],
    });

    const r1 = clock.tick(now);
    assert.equal(r1.todoSent, 0);
    assert.equal(sent.length, 0);

    online = [fakePhone];
    const oldDue = store.getTodo("ct_demo_1")!.dueAt;
    clock.setTodoHold("ct_demo_1", oldDue, now + 100_000, now);
    clock.flushCatchupToPhone(fakePhone, now + 60_000);
    assert.equal(sent.filter(s => s.id.startsWith("ctodo:")).length, 0, "已在路上时不补催出发");
    assert.equal(clock.tick(now + 70_000).todoSent, 0);
    const flushed = clock.flushCatchupToPhone(fakePhone, now + 120_000);
    assert.ok(flushed >= 1);
    assert.equal(sent.filter((s) => s.id.startsWith("ctodo:")).length, 1);
    const beforeTickCount = sent.length;

    const r2 = clock.tick(now + 130_000);
    assert.equal(r2.todoSent, 0, "补送后已回写 remindedAt，常规 tick 绝不可重复发同一提醒");
    assert.equal(r2.briefSent, 0, "补送后已回写 brief_sent_ids，常规 tick 绝不可重复发早间小结");
    assert.equal(sent.length, beforeTickCount);
    const rescheduled = store.upsertTodo({ id: "ct_demo_1", what: "提交课程实验报告", dueAt: new Date(now + 600_000).toISOString(), updatedAt: now + 135_000 });
    assert.equal(rescheduled.remindedAt, undefined, "新日程需要重新提醒");
    online = [];
    clock.tick(now + 140_000);
    store.markTodoState("ct_demo_1", "done", now + 150_000);
    clock.flushCatchupToPhone(fakePhone, now + 160_000);
    assert.equal(sent.filter(s => s.id.startsWith("ctodo:")).length, 1, "手机离线期间已结项就不再发出堆积的旧提醒");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔄 Edge 同步：人物名片按真实表结构同步不报错 + 离线云端待办重连去重不建双份 + followup 保留待办优先于提议", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-edge-fix-"));
  const createdIds: number[] = [];
  try {
    initMemory();
    initTodos();
    initPeople(path.join(dir, "people.db"));
    const pid = addPerson("测试同学乙");
    assert.ok(pid > 0);

    const snap = collectLocalEdgePush();
    assert.ok(
      (snap.memories ?? []).some((m) => m.kind === "person_card" && m.title === "测试同学乙"),
      "人物名片应从 people.last_heard_at/encounter_count 正常同步",
    );

    const uniqueWhat = `整理期末复习提纲_${Date.now()}`;
    const localId = addTodo({ what: uniqueWhat, origin: "told", discharge: "on_say_done" });
    assert.ok(localId > 0);
    createdIds.push(localId);
    const res = applyCloudTodosToLocal([{
      id: `cloud_dup_${Date.now()}`,
      externalKey: "",
      origin: "cloud",
      what: uniqueWhat,
      dueAt: "",
      state: "open",
      discharge: "anytime",
      leadMin: 0,
      source: "phone",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      remindedAt: 0,
    }]);
    assert.equal(res.added, 0, "本机已有同名未结待办时只绑映射，不重复建第二条");
    assert.equal(listTodos(200).filter((t) => t.what === uniqueWhat).length, 1);

    const groupFrom = `微信群「项目群_${Date.now()}」`;
    for (let i = 0; i < 12; i++) {
      const id = addTodo({ what: `专项核对任务${i}`, origin: "extracted", originNote: `${groupFrom}｜原话：请完成专项核对任务${i}`, discharge: "on_say_done" });
      if (id > 0) createdIds.push(id);
    }
    const items = openItemsFrom(groupFrom, Date.now(), "", ["我（主人自己）：好的我来核对"]);
    assert.ok(items.length <= 12);
    assert.ok(items.some((x) => x.kind === "todo" && x.what === "专项核对任务0"), "先入列的真实待办应被保留在 slice(0, MAX_ITEMS)");
  } finally {
    for (const id of createdIds) {
      try { closeTodo(id, "dropped", "单测清理"); } catch {  }
    }
    closePeopleForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
