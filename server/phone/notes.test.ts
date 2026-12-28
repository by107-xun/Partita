import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { initMemory } from "../memory";
import { dataDir } from "../paths";
import { askedAboutObserved, countBlockedLocalOnly, pickObserved } from "../observed/recall";
import { listSegments } from "../observed/segments";
import { closeObservedForTest, initObserved, observedForRecall } from "../observed/store";
import { closeTodo, initTodos, todoById } from "../todos";
import { eventCardFlowLines, sharedGroupFlowLines, workResultFlowLines } from "../wechat/replyFlow";
import {
  _closePhoneNotesForTest,
  classifyNoteIntent,
  containsSensitiveNoteContent,
  deleteNoteFromBrain,
  getPhoneNote,
  initPhoneNotes,
  listPhoneNotes,
  markNoteChecklistDone,
  parseNoteChecklist,
  shouldAcceptIncomingNote,
  upsertNoteFromBrain,
  upsertNoteFromPhone,
} from "./notes";
import { handlePhoneShot, recentPhoneItems, setPhoneOnHelp } from "./shots";

test("📝 敏感便签自动升格 localOnly（保留本机原文、不进待办）与语义自动分流", () => {
  assert.equal(containsSensitiveNoteContent("", "门禁密码是 884210"), true);
  assert.equal(containsSensitiveNoteContent("API Key", "sk-1234567890abcdef"), true);
  assert.equal(containsSensitiveNoteContent("下午安排", "两点给老周发季度报告"), false);

  assert.equal(classifyNoteIntent("", "门禁密码是 884210", true).kind, "info");
  assert.equal(classifyNoteIntent("参考资料", "某规范第三章关于抽样方法说明", false).kind, "info");

  const t1 = classifyNoteIntent("", "明天下午两点给老周发季度报告", false);
  assert.equal(t1.kind, "todo");
  assert.match(t1.todoWhat ?? "", /季度报告/);

  const clOpen = classifyNoteIntent("周会清单", "- [ ] 整理实验记录\n- [x] 核对分组名单", false);
  assert.equal(clOpen.kind, "todo");
  assert.equal(clOpen.todoWhat, "整理实验记录");
  assert.equal(parseNoteChecklist("- [x] 已完成1\n- [x] 已完成2").allDone, true);

  const marked = markNoteChecklistDone("- [ ] 整理实验记录\n- [x] 核对分组名单");
  assert.equal(marked.changed, true);
  assert.equal(parseNoteChecklist(marked.body).allDone, true);
});

test("📝 LWW 冲突判定与软删墓碑：旧离线缓存绝不复活已删便签", () => {
  assert.equal(shouldAcceptIncomingNote(null, { updatedAt: 1000, rev: 1 }), true);
  assert.equal(shouldAcceptIncomingNote({ updatedAt: 2000, rev: 2 }, { updatedAt: 1500, rev: 9 }), false);
  assert.equal(shouldAcceptIncomingNote({ updatedAt: 2000, rev: 2 }, { updatedAt: 2000, rev: 3 }), true);
  assert.equal(shouldAcceptIncomingNote({ updatedAt: 2000, rev: 2 }, { updatedAt: 2000, rev: 2 }), false);
});

test("📝 端到端：phone-notes.db 双向同步 + 双向勾选待办 + localOnly 零字节不出云硬闸", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-notes-test-"));
  const prevEvents = process.env.PARTITA_EVENTS;
  process.env.PARTITA_EVENTS = "1";
  try {
    assert.ok(path.resolve(dataDir()).startsWith(path.resolve(os.tmpdir())), "需要隔离的 PARTITA_DATA_DIR 临时目录");
    initMemory();
    initTodos();
    initObserved(path.join(dir, "observed.db"));
    initPhoneNotes(path.join(dir, "phone-notes.db"));

    const T = Date.parse("2026-04-12T10:00:00+08:00");

    const secretRes = upsertNoteFromPhone({
      id: "n-secret-1",
      title: "机房门禁",
      body: "门禁密码是 884210",
      domain: "work",
      localOnly: false,
      source: "widget",
      createdAt: T,
      updatedAt: T,
      rev: 1,
    }, T);
    assert.equal(secretRes.ok, true);
    assert.equal(secretRes.note?.localOnly, true);
    assert.equal(secretRes.note?.body, "门禁密码是 884210");
    assert.equal(secretRes.note?.linkedTodoId, null);

    const todoRes = upsertNoteFromPhone({
      id: "n-todo-1",
      title: "提交报销单",
      body: "- [ ] 下午三点去财务提交报销单",
      domain: "life",
      localOnly: false,
      source: "tile",
      createdAt: T + 1000,
      updatedAt: T + 1000,
      rev: 1,
    }, T + 1000);
    assert.equal(todoRes.ok, true);
    assert.equal(todoRes.note?.localOnly, false);
    const linkedId = todoRes.note?.linkedTodoId;
    assert.ok(typeof linkedId === "number" && linkedId > 0);
    assert.equal(todoById(linkedId)?.state, "open");

    const allObs = observedForRecall("note");
    const asked = askedAboutObserved("我便签里记的门禁密码是什么");
    assert.equal(asked.asked, true);
    assert.equal(asked.channel, "note");
    const cloudPicks = pickObserved(allObs, {
      bigrams: ["便签", "门禁", "密码"],
      vec: null,
      asked,
      now: T + 60_000,
      proactive: false,
      targetModel: "cloud",
    });
    assert.equal(cloudPicks.some((p) => p.item.statement.includes("884210")), false, "云端召回绝不能泄露 localOnly 正文");
    assert.equal(
      countBlockedLocalOnly(allObs, {
        bigrams: ["便签", "门禁", "密码"],
        vec: null,
        asked,
        now: T + 60_000,
        proactive: false,
        targetModel: "cloud",
      }),
      1,
    );
    const localPicks = pickObserved(allObs, {
      bigrams: ["便签", "门禁", "密码"],
      vec: null,
      asked,
      now: T + 60_000,
      proactive: false,
      targetModel: "local",
    });
    assert.equal(localPicks.some((p) => p.item.statement.includes("884210")), true);
    const segs = listSegments(T - 10_000, T + 60_000);
    assert.equal(segs.some((s) => s.gist.includes("884210")), false, "localOnly 便签严禁进入 segments");

    closeTodo(linkedId, "done", "控制台勾选完成");
    const afterDone = getPhoneNote("n-todo-1");
    assert.ok(afterDone);
    assert.equal(parseNoteChecklist(afterDone.body).allDone, true);
    assert.equal(afterDone.rev, 2);

    const brainNote = upsertNoteFromBrain({ title: "随手记", body: "周六去书店买参考书" }, T + 5000);
    assert.ok(brainNote);
    const deleted = deleteNoteFromBrain(brainNote.id, T + 6000);
    assert.equal(deleted?.deleted, true);
    const replayOld = upsertNoteFromPhone({ ...brainNote, deleted: false }, T + 7000);
    assert.equal(replayOld.accepted, false);
    assert.equal(getPhoneNote(brainNote.id)?.deleted, true);

    const existingRes = upsertNoteFromPhone({
      id: "n-dup-1",
      title: "下午去财务",
      body: "- [ ] 明天下午两点去财务处交实验报销单",
      domain: "life",
      localOnly: false,
      source: "widget",
      createdAt: T + 10_000,
      updatedAt: T + 10_000,
      rev: 1,
    }, T + 10_000);
    const firstId = existingRes.note?.linkedTodoId;
    assert.ok(firstId && firstId > 0);
    const secondNote = upsertNoteFromPhone({
      id: "n-dup-2",
      title: "报销提醒",
      body: "- [ ] 明天下午两点去财务处交实验报销单",
      domain: "life",
      localOnly: false,
      source: "widget",
      createdAt: T + 11_000,
      updatedAt: T + 11_000,
      rev: 1,
    }, T + 11_000);
    assert.equal(secondNote.note?.linkedTodoId, firstId, "与已有挂着待办重复的便签应直接关联同一待办 ID");
    assert.equal(listPhoneNotes().some((n) => n.id === brainNote.id), false);
  } finally {
    if (prevEvents === undefined) delete process.env.PARTITA_EVENTS;
    else process.env.PARTITA_EVENTS = prevEvents;
    _closePhoneNotesForTest();
    closeObservedForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔒 单向隐私防火墙：replyFlow 严禁泄露 work/localOnly；shots.ts 单条 localOnly 强制本机看图", async () => {
  const now = Date.parse("2026-04-12T12:00:00+08:00");
  const peer = { label: "老周", groups: ["测试项目群"] };

  const cardRes = eventCardFlowLines(
    [
      {
        id: "c-work", title: "季度预算审批方案", at: now - 3600_000, endAt: now - 1000,
        sources: [{ key: "s1", kind: "event", title: "季度预算审批方案", quote: "老周需要预算表", where: "微信·老周", atMs: now - 1000 }],
        localOnly: true, domain: "work",
      } as never,
    ],
    peer,
    ["老周：季度预算审批方案进展怎么样"],
    now,
  );
  assert.deepEqual(cardRes.lines, []);

  const groupRes = sharedGroupFlowLines(
    [
      {
        content: "老周：内部财务数据表已更新",
        context_json: JSON.stringify({ channel: "chat", sourceLabel: "测试项目群", groupId: "123@chatroom", localOnly: true, domain: "work" }),
        captured_at: now - 1000,
      },
    ],
    peer,
    ["财务数据表更新了吗"],
    now,
  );
  assert.deepEqual(groupRes, []);

  const workRes = workResultFlowLines(
    [
      {
        id: 1, input: "帮老周整理季度预算表", status: "done", output: "结论：已整理完内部预算表",
        endedAt: new Date(now - 1000).toISOString(), cwd: "", localOnly: true, domain: "work",
      },
    ],
    peer,
    ["老周：季度预算表好了吗"],
    [],
    [],
    now,
  );
  assert.deepEqual(workRes, []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-shots-sec-"));
  let seenLocalOnlyFlag: boolean | undefined;
  let helpCalled = false;
  try {
    initObserved(path.join(dir, "observed.db"));
    setPhoneOnHelp(() => { helpCalled = true; });
    await handlePhoneShot(
      {
        phoneId: "p1", via: "lan", kind: "shot", name: "work.png", mime: "image/png",
        size: 1234, at: now, file: path.join(dir, "work.png"), localOnly: true, domain: "work",
      },
      {
        async see(_file, opts) {
          seenLocalOnlyFlag = opts?.localOnly;
          return { desc: "内部审批页面", text: "请于周五前提交内部报价审批单" };
        },
        async read() { return ""; },
      },
    );
    assert.equal(seenLocalOnlyFlag, true);
    assert.equal(helpCalled, false, "localOnly 截图绝不送入云端待办提议");
    assert.equal(recentPhoneItems().length, 0, "默认云端上下文不返回 localOnly 截图");
    assert.equal(recentPhoneItems({ includeLocalOnly: true }).length, 1);
  } finally {
    setPhoneOnHelp(null);
    closeObservedForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
