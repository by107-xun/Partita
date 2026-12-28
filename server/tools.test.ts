import assert from "node:assert/strict";
import { test } from "node:test";
import { listTools, runTool, toolHistoryLine, type ToolTransport } from "./tools";
import { routeCapabilityByCap } from "./router/capabilities";
import { closeWorklog, initWorklog, recentToolRuns } from "./worklog";

test("工具表里每件事都有稳定 id 和风险档", () => {
  const ids = listTools().map((t) => t.id);
  assert.deepEqual(ids, ["search", "screen", "open", "work", "agenthub:general"]);
  assert.equal(new Set(ids).size, ids.length, "id 不能重");
  for (const t of listTools()) {
    assert.ok(t.name, `${t.id} 得有个给人看的名字`);
    assert.ok(t.risk === "read" || t.risk === "act");
    assert.equal(typeof t.available(), "boolean");
  }
});

test("每个能力都得写清'什么时候用我'——判断器只读这一栏", () => {
  for (const t of listTools()) {
    assert.ok(t.when.length >= 10, `${t.id} 的 when 太短，判断器读不出边界`);
    assert.ok(
      (["local", "registered", "mcp", "agenthub"] as ToolTransport[]).includes(t.transport),
      `${t.id} 得说清怎么被调起来（现在是「${t.transport}」）`,
    );
  }
});

test("内置能力不用主人先登记就能用", () => {
  const open = listTools().find((t) => t.id === "open");
  assert.equal(open?.available(), true, "打开应用/网站是内置的，永远在线");
  assert.equal(open?.risk, "act");
  assert.equal(open?.transport, "local");
  assert.equal(listTools().find((t) => t.id === "work")?.transport, "registered");
});

test("跑通一次就记一笔，带结果摘要", async () => {
  closeWorklog(); initWorklog(":memory:");
  try {
    const hits = await runTool("search", "今天谁赢了", async () => ["a", "b"], {
      source: "chat", summarize: (h) => `命中 ${h.length} 条`,
    });
    assert.deepEqual(hits, ["a", "b"]);

    const [run] = recentToolRuns(5, "search");
    assert.equal(run?.ok, true);
    assert.equal(run?.arg, "今天谁赢了");
    assert.equal(run?.result, "命中 2 条");
    assert.equal(run?.source, "chat");
  } finally { closeWorklog(); }
});

test("★出错要记一笔，但异常必须原样抛回去——调用方原本怎么接还怎么接", async () => {
  closeWorklog(); initWorklog(":memory:");
  try {
    await assert.rejects(
      () => runTool("screen", "手动截取的画面", async () => { throw new Error("视觉模型没配"); }),
      /视觉模型没配/,
    );
    const [run] = recentToolRuns(5, "screen");
    assert.equal(run?.ok, false);
    assert.equal(run?.note, "视觉模型没配");
  } finally { closeWorklog(); }
});

test("一句话战绩：跑过几次、成了几次、上次怎么失败的", async () => {
  closeWorklog(); initWorklog(":memory:");
  try {
    await runTool("work", "打包", async () => "ok");
    await assert.rejects(() => runTool("work", "打包", async () => { throw new Error("退出码 1"); }));

    const line = toolHistoryLine("work", 30, "打包");
    assert.match(line, /跑过 2 次成了 1 次/);
    assert.match(line, /上次失败：退出码 1/);
    assert.equal(toolHistoryLine("work", 30, "没跑过的"), "", "没记录就别硬凑一句");
  } finally { closeWorklog(); }
});

test("🧭 tools.ts 与 router/capabilities.ts 共用同一份 when 口径，不再漂移", () => {
  const byId = new Map(listTools().map((t) => [t.id, t]));
  assert.equal(byId.get("search")?.when, routeCapabilityByCap("search")?.when);
  assert.equal(byId.get("screen")?.when, routeCapabilityByCap("look")?.when);
  assert.equal(byId.get("open")?.when, routeCapabilityByCap("open")?.when);
  assert.equal(byId.get("work")?.when, routeCapabilityByCap("skill")?.when);
});
