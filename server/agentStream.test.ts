import assert from "node:assert/strict";
import { test } from "node:test";
import { humanizeAgentLine, humanizeChunk } from "./agentStream";

test("不是 JSON 的原样放行 —— 普通 CLI 走这条，行为一个字都不能变", () => {
  assert.equal(humanizeAgentLine("已创建 8.28.md"), "已创建 8.28.md");
  assert.equal(humanizeAgentLine("   "), null);
});

test("★ 它调了什么工具，得看得见", () => {
  const line = JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "C:/Users/me/Desktop/8.28.md" } }] },
  });
  const out = humanizeAgentLine(line) ?? "";
  assert.match(out, /用了「Write」/);
  assert.match(out, /8\.28\.md/, "动的是哪个文件要说出来，不然主人还是不知道它在干嘛");
});

test("工具结果只报成没成 —— 读了一整个文件的话，全铺出来没人看", () => {
  const ok = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "很长很长的文件内容".repeat(50) }] } });
  assert.equal(humanizeAgentLine(ok), "  ↳ 好了");
  const bad = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", is_error: true, content: "boom" }] } });
  assert.equal(humanizeAgentLine(bad), "  ↳ 没成");
});

test("最终答复原样留下 —— 那是最要紧的一条", () => {
  assert.equal(humanizeAgentLine(JSON.stringify({ type: "result", result: "文件建好了" })), "文件建好了");
});

test("会话初始化那类不显示", () => {
  assert.equal(humanizeAgentLine(JSON.stringify({ type: "system", subtype: "init" })), null);
});

test("★ 被切断的半行要留住 —— chunk 的边界不认行", () => {
  const full = JSON.stringify({ type: "result", result: "好了" });
  const a = humanizeChunk("", full.slice(0, 12));
  assert.equal(a.text, "", "半行还不能显示");
  assert.equal(a.rest, full.slice(0, 12));
  const b = humanizeChunk(a.rest, full.slice(12) + "\n");
  assert.equal(b.text.trim(), "好了");
  assert.equal(b.rest, "");
});

test("★ 坏 JSON 不许把整条流带崩 —— 上游是别人的 CLI，它改版本我们不该跟着挂", () => {
  assert.equal(humanizeAgentLine('{"type":"result",'), '{"type":"result",');
  const r = humanizeChunk("", '{"坏的\n正常一行\n');
  assert.match(r.text, /正常一行/);
});

test("★ Antigravity CLI（agy）stream-json：过滤 init/中间片段，展示工具调用、子代理与最终答复/报错", () => {
  assert.equal(
    humanizeAgentLine(JSON.stringify({ event: "init", conversation_id: "c1", init: { cwd: "/tmp", tools: ["run_command"] } })),
    null,
  );
  assert.equal(
    humanizeAgentLine(JSON.stringify({ event: "step_update", step_update: { step_index: 0, state: "DONE", step_type: "user_input" } })),
    null,
  );
  assert.equal(
    humanizeAgentLine(JSON.stringify({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "半句" } })),
    null,
  );

  const toolOk = humanizeAgentLine(JSON.stringify({
    event: "step_update",
    step_update: {
      step_index: 2,
      state: "DONE",
      step_type: "tool",
      tool_name: "run_command",
      tool_info: { name: "run_command", parameters: { CommandLine: "npm test" }, output: "ok" },
    },
  })) ?? "";
  assert.match(toolOk, /用了「run_command」：npm test/);
  assert.match(toolOk, /↳ 好了/);

  const toolFail = humanizeAgentLine(JSON.stringify({
    event: "step_update",
    step_update: {
      step_index: 3,
      state: "DONE",
      step_type: "tool",
      tool_name: "write_to_file",
      tool_info: { name: "write_to_file", parameters: { TargetFile: "D:/demo/out.md" }, error: { message: "permission denied" } },
    },
  })) ?? "";
  assert.match(toolFail, /用了「write_to_file」：D:\/demo\/out\.md/);
  assert.match(toolFail, /↳ 没成：permission denied/);

  const sub = humanizeAgentLine(JSON.stringify({
    event: "step_update",
    step_update: {
      step_index: 4,
      state: "DONE",
      step_type: "subagent",
      subagent_info: { subagents: [{ role: "Code Researcher", type_name: "research" }] },
    },
  })) ?? "";
  assert.match(sub, /派了子代理：Code Researcher/);

  assert.equal(
    humanizeAgentLine(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "已经整理好了\n" } })),
    "已经整理好了",
  );
  assert.equal(
    humanizeAgentLine(JSON.stringify({ event: "result", result: { status: "ERROR", response: "", error: "authentication required" } })),
    "authentication required",
  );
  assert.equal(
    humanizeAgentLine('AGY_ERROR: {"short_error":"Model quota exhausted","status":"RESOURCE_EXHAUSTED","retryable":false}'),
    "RESOURCE_EXHAUSTED: Model quota exhausted",
  );
  assert.equal(
    humanizeAgentLine(JSON.stringify({ conversation_id: "c2", status: "SUCCESS", response: "单包 JSON 返回" })),
    "单包 JSON 返回",
  );
});
