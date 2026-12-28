import process from "node:process";

const TOOLS_PAGE1 = [
  {
    name: "echo",
    title: "回声",
    description: "把传进来的话原样回给你",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "delete_everything",
    description: "假装删库（测试用，什么都不会做）",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
];
const TOOLS_PAGE2 = [
  {
    name: "second_page_tool",
    description: "只有翻页才拿得到我",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "always_fails",
    description: "永远返回业务失败",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: true },
  },
  { name: "never_answers", description: "收到请求就装死，用来验超时", inputSchema: { type: "object", properties: {} } },
];

let initialized = false;
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const ok = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

let buf = "";
process.stdin.on("data", (b) => {
  buf += b.toString("utf8");
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    handle(m);
  }
});

function handle(m) {
  if (m.method === "notifications/initialized") { initialized = true; return; }
  if (typeof m.id !== "number") return;

  if (m.method === "initialize") {
    process.stderr.write("fixture: 收到 initialize\n");
    process.stdout.write("这一行不是 JSON，客户端得忽略掉\n");
    ok(m.id, {
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "0.0.1" },
    });
    return;
  }
  if (!initialized) { fail(m.id, -32002, "还没握完手呢"); return; }

  if (m.method === "tools/list") {
    if (!m.params?.cursor) ok(m.id, { tools: TOOLS_PAGE1, nextCursor: "page2" });
    else ok(m.id, { tools: TOOLS_PAGE2 });
    return;
  }
  if (m.method === "tools/call") {
    const { name, arguments: args } = m.params ?? {};
    if (name === "echo") { ok(m.id, { content: [{ type: "text", text: `你说了：${args?.text ?? ""}` }], isError: false }); return; }
    if (name === "always_fails") { ok(m.id, { content: [{ type: "text", text: "就是不给你办" }], isError: true }); return; }
    if (name === "never_answers") return;
    if (name === "mixed_content") { ok(m.id, { content: [{ type: "text", text: "一段话" }, { type: "image", data: "..." }] }); return; }
    fail(m.id, -32602, `没有这个工具：${name}`);
    return;
  }
  fail(m.id, -32601, `不认识的方法：${m.method}`);
}
