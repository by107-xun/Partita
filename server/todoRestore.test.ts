import assert from "node:assert/strict";
import { test } from "node:test";
import { todoLedgerText } from "./todoLogic";
import { extractRestoreQuery, parseRestoreTodoIntent, pickTodoToRestore } from "./todoRestore";
import { sortTodosByDueAt, type TodoRow } from "./todos";

function mkRow(partial: Partial<TodoRow> & { id: number; what: string; state: TodoRow["state"] }): TodoRow {
  return {
    dueAt: "",
    createdAt: "2026-12-09T03:00:00.000Z",
    origin: "extracted",
    originNote: "",
    confidence: null,
    discharge: "at_time",
    askedAt: "",
    leadMin: 15,
    remindedAt: "",
    closedAt: "",
    closedWhy: "",
    ...partial,
  };
}

test("↩ parseRestoreTodoIntent：准确识别各类恢复待办与追问澄清，不误劫持灯光/原位/标注等其他恢复指令", () => {
  assert.deepEqual(parseRestoreTodoIntent("恢复刚才的待办"), { query: "", label: "恢复刚才划掉的待办" });
  assert.deepEqual(parseRestoreTodoIntent("把刚划掉的待办恢复一下"), { query: "", label: "恢复刚才划掉的待办" });
  assert.deepEqual(parseRestoreTodoIntent("撤销刚才的消除"), { query: "", label: "恢复刚才划掉的待办" });
  assert.deepEqual(parseRestoreTodoIntent("刚才划错了，恢复一下"), { query: "", label: "恢复刚才划掉的待办" });

  const rReport = parseRestoreTodoIntent("把刚才划掉的汇报待办恢复回来");
  assert.ok(rReport);
  assert.equal(rReport.query, "汇报");
  const rNamed = parseRestoreTodoIntent("恢复那个公共政策汇报的待办");
  assert.ok(rNamed);
  assert.equal(rNamed.query, "公共政策汇报");

  const clarify = parseRestoreTodoIntent("不是我说的是那个汇报的待办", "是把刚才那条重新记回待办吗？");
  assert.ok(clarify);
  assert.equal(clarify.query, "汇报");

  for (const s of [
    "恢复灯光",
    "恢复刚才的亮度",
    "恢复原位",
    "恢复默认大小",
    "恢复出声",
    "恢复一直听",
    "恢复随身吐槽",
    "恢复自主拍照",
    "恢复置顶",
    "继续恢复桌面标注",
    "感觉今天精神恢复多了",
    "待办怎么恢复啊？",
  ]) {
    assert.equal(parseRestoreTodoIntent(s), null, `不应误命中：${s}`);
  }
  assert.equal(extractRestoreQuery("恢复刚才的待办"), "");
});

test("↩ pickTodoToRestore：无关键词优先选最近 2h 内自动划掉的待办；有关键词精准匹配且不盲猜", () => {
  const now = Date.parse("2026-12-18T11:25:00+08:00");
  const autoDropped = mkRow({
    id: 126,
    what: "12.29公共政策18组汇报：本人负责第二章上台",
    state: "dropped",
    closedAt: "2026-12-18T11:20:00+08:00",
    closedWhy: "微信·朋友A里看着取消了：「汇报取消了」",
  });
  const manualDone = mkRow({
    id: 120,
    what: "周四和朋友B去吃火锅",
    state: "done",
    closedAt: "2026-12-18T11:22:00+08:00",
    closedWhy: "主人在桌面副屏上标为做完了",
  });

  const p1 = pickTodoToRestore([manualDone, autoDropped], "", now);
  assert.equal(p1.status, "picked");
  assert.equal(p1.todo.id, 126);

  const p2 = pickTodoToRestore([manualDone, autoDropped], "火锅", now);
  assert.equal(p2.status, "picked");
  assert.equal(p2.todo.id, 120);

  const p3 = pickTodoToRestore([manualDone, autoDropped], "汇报", now);
  assert.equal(p3.status, "picked");
  assert.equal(p3.todo.id, 126);

  const p4 = pickTodoToRestore([manualDone, autoDropped], "机票", now);
  assert.equal(p4.status, "no_match");
  assert.equal(p4.candidates.length, 2);

  assert.equal(pickTodoToRestore([], "", now).status, "empty");
});

test("📋 todoLedgerText：展示 2 小时内刚划掉的待办，防止模型失忆从旧往事里乱猜", () => {
  const now = Date.parse("2026-12-18T11:25:00+08:00");
  const open = [
    mkRow({ id: 1, what: "明天下午提交实验报告", state: "open", dueAt: "2026-12-19T07:00:00.000Z" }),
  ];
  const recentClosed = [
    {
      what: "12.29公共政策18组汇报",
      state: "dropped" as const,
      closedAt: "2026-12-18T11:20:00+08:00",
      closedWhy: "微信·朋友A里看着取消了：「汇报取消了」",
    },
    {
      what: "3小时前已完成的旧任务",
      state: "done" as const,
      closedAt: "2026-12-18T08:00:00+08:00",
      closedWhy: "已办完",
    },
  ];
  const text = todoLedgerText(open, null, now, Date.parse, recentClosed);
  assert.match(text, /最近 2 小时内刚划掉\/取消的待办/);
  assert.match(text, /12\.29公共政策18组汇报/);
  assert.match(text, /5 分钟前/);
  assert.doesNotMatch(text, /3小时前已完成的旧任务/, "超过 2 小时的不占账本空间");
});

test("📋 sortTodosByDueAt：已完结待办按消除/完结时间从近到远排，较早创建但刚被消除的排最前", () => {
  const rows: TodoRow[] = [
    mkRow({ id: 200, what: "昨天完成的较新待办", state: "done", closedAt: "2026-12-17T10:00:00.000Z" }),
    mkRow({ id: 50, what: "很久前创建但刚刚被消除的待办", state: "dropped", closedAt: "2026-12-18T03:20:00.000Z" }),
    mkRow({ id: 180, what: "没写关闭时间的历史记录", state: "done", closedAt: "" }),
    mkRow({ id: 120, what: "还在进行的待办", state: "open", dueAt: "2026-12-20T09:00:00.000Z" }),
  ];
  const sorted = sortTodosByDueAt(rows);
  assert.deepEqual(sorted.map((r) => r.id), [120, 50, 200, 180]);
});

test("⏱ lastDueEvidenceAt：识别手动改定、改期消息、事件综合更新与时间来源，防旧消息回滚新时间", async () => {
  const { lastDueEvidenceAt } = await import("./todos");
  const note = "微信原话：19:00\n又提到：队友甲：7：10？\n[时间来源|1798453320000]\n[事件综合更新|1798453486526|旧:今天开黑] 更新时间为 19:10";
  assert.equal(lastDueEvidenceAt(note), 1798453486526);
  assert.equal(lastDueEvidenceAt("又提到：新消息\n[时间来源|1798453320000]"), 1798453320000);
});
