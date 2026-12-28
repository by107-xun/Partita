import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat, JudgeRequest } from "./JudgeChat";
import { describeSchema, fillMcpArgs, keepKnownArgs, missingRequired } from "./mcpArgsJudge";

function fakeChat(reply: string) {
  const seen: JudgeRequest[] = [];
  const chat: JudgeChat = async (req) => { seen.push(req); return reply; };
  return { chat, seen };
}
const NEVER: JudgeChat = async () => { throw new Error("这种情况不该去问模型"); };

const SCHEMA = {
  type: "object",
  properties: {
    query: { type: "string", description: "要搜什么" },
    limit: { type: "number", description: "最多几条" },
    mode: { type: "string", enum: ["fast", "deep"] },
  },
  required: ["query"],
};

test("把 JSON Schema 压成模型读得懂的几行", () => {
  const p = describeSchema(SCHEMA);
  assert.deepEqual(p.map((x) => x.name), ["query", "limit", "mode"]);
  assert.equal(p[0].required, true);
  assert.equal(p[1].required, false);
  assert.deepEqual(p[2].enum, ["fast", "deep"]);
  assert.equal(p[0].desc, "要搜什么");
});

test("认不出来的 schema 就当没有，别猜", () => {
  assert.deepEqual(describeSchema(undefined), []);
  assert.deepEqual(describeSchema({}), []);
  assert.deepEqual(describeSchema({ type: "string" }), [], "不是对象型的不管");
  assert.equal(describeSchema({ properties: { a: {} } })[0].type, "any", "没写类型就是 any，不瞎标");
});

test("只留 schema 里真有的键——模型爱补一堆它自己想象出来的参数", () => {
  const p = describeSchema(SCHEMA);
  assert.deepEqual(keepKnownArgs({ query: "天气", 我编的: 1, limit: 3 }, p), { query: "天气", limit: 3 });
  assert.deepEqual(keepKnownArgs({ query: "", limit: null }, p), {}, "空值当没填，别把空串塞给工具");
  assert.deepEqual(keepKnownArgs("不是对象", p), {});
  assert.deepEqual(keepKnownArgs([1, 2], p), {}, "数组也不行");
  assert.deepEqual(keepKnownArgs({ 随便什么: 1 }, []), { 随便什么: 1 });
});

test("必填的没齐就得报出来，别硬调让工具自己去报错", () => {
  const p = describeSchema(SCHEMA);
  assert.deepEqual(missingRequired({ limit: 3 }, p), ["query"]);
  assert.deepEqual(missingRequired({ query: "x" }, p), []);
});

test("工具不要参数时，省掉这次调用", async () => {
  const r = await fillMcpArgs(NEVER, { toolName: "ping", description: "", task: "试一下" });
  assert.deepEqual(r.args, {});
  assert.deepEqual(r.missing, []);
});

test("填出来的参数要过筛，提示词里得有参数表和主人交代的事", async () => {
  const { chat, seen } = fakeChat('好的：{"query":"杭州天气","limit":3,"瞎编的":"x"}');
  const r = await fillMcpArgs(chat, {
    toolName: "搜索", description: "查东西", schema: SCHEMA, task: "查杭州天气", recentCtx: "主人：好热",
  });
  assert.deepEqual(r.args, { query: "杭州天气", limit: 3 }, "瞎编的键要滤掉");
  assert.deepEqual(r.missing, []);
  assert.match(seen[0].system, /query（string，必填）/);
  assert.match(seen[0].system, /只能是：fast \/ deep/);
  assert.match(seen[0].user, /查杭州天气/);
  assert.match(seen[0].user, /好热/, "最近对话要带上，不然补不出主语");
});

test("模型没给出 JSON / 抽风了，都当必填没填上——外面会去问主人，不是硬调", async () => {
  for (const reply of ["我不知道该填什么", "", "```"]) {
    const { chat } = fakeChat(reply);
    const r = await fillMcpArgs(chat, { toolName: "搜索", description: "", schema: SCHEMA, task: "查点东西" });
    assert.deepEqual(r.args, {});
    assert.deepEqual(r.missing, ["query"]);
  }
  const boom: JudgeChat = async () => { throw new Error("超时"); };
  const r = await fillMcpArgs(boom, { toolName: "搜索", description: "", schema: SCHEMA, task: "查点东西" });
  assert.deepEqual(r.missing, ["query"], "填参失败不该炸，该走「去问主人」那条路");
});

test("模型只填了可选参数、漏了必填，要如实报缺", async () => {
  const { chat } = fakeChat('{"limit":5}');
  const r = await fillMcpArgs(chat, { toolName: "搜索", description: "", schema: SCHEMA, task: "查点东西" });
  assert.deepEqual(r.args, { limit: 5 });
  assert.deepEqual(r.missing, ["query"]);
});
