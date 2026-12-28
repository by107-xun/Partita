import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { McpClient, mcpToolRisk, resolveExecutable, type McpToolSpec } from "./McpClient";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixture-server.mjs");
const open = (timeoutMs = 8000) =>
  new McpClient({ id: "fixture", command: process.execPath, args: [FIXTURE] }, timeoutMs);

const alive: McpClient[] = [];
async function connected(timeoutMs?: number): Promise<McpClient> {
  const c = open(timeoutMs);
  alive.push(c);
  await c.connect();
  return c;
}
after(async () => { for (const c of alive) await c.close(); });

test("握手走完三步，拿得到服务器的名字", async () => {
  const c = await connected();
  assert.equal(c.serverName, "fixture");
  assert.equal(c.alive, true);
});

test("stdout 里的垃圾行要忽略，stderr 不当协议消息——真实世界的 server 就这样", async () => {
  const c = await connected();
  const tools = await c.listTools();
  assert.ok(tools.length > 0, "垃圾行不该影响后面的消息");
});

test("tools/list 要跟着 nextCursor 翻页，不然会漏工具", async () => {
  const c = await connected();
  const names = (await c.listTools()).map((t) => t.name);
  assert.ok(names.includes("echo"), "第一页的");
  assert.ok(names.includes("second_page_tool"), "★第二页的——不翻页就漏了");
  assert.equal(new Set(names).size, names.length, "别把同一个工具收两遍");
});

test("能真的调起来，拿得到文本结果", async () => {
  const c = await connected();
  const r = await c.callTool("echo", { text: "你好" });
  assert.equal(r.text, "你说了：你好");
  assert.equal(r.isError, false);
});

test("服务器说这次办砸了，要如实报上来，不能当成功", async () => {
  const c = await connected();
  const r = await c.callTool("always_fails");
  assert.equal(r.isError, true, "isError 是业务失败，不是协议错误，不能吞");
  assert.match(r.text, /就是不给你办/);
});

test("协议层的错误要抛出来", async () => {
  const c = await connected();
  await assert.rejects(() => c.callTool("根本没这个工具"), /没有这个工具/);
});

test("服务器装死不能把大脑挂住", async () => {
  const c = await connected(1200);
  await assert.rejects(() => c.callTool("never_answers"), /超时/);
  assert.equal((await c.callTool("echo", { text: "还活着" })).text, "你说了：还活着");
});

test("连接断了，还等着的请求要据实失败，别让调用方永远挂着", async () => {
  const c = open(8000);
  await c.connect();
  const settled = c.callTool("never_answers").then(() => null, (e: unknown) => e);
  await c.close();
  const err = await settled;
  assert.ok(err instanceof Error, "不能就这么挂着，得给个说法");
  assert.match(err.message, /关|退出|断/);
  assert.equal(c.alive, false);
});

test("🔒 风险默认往高了算：只有明说只读才降级", () => {
  const t = (a: McpToolSpec["annotations"]): McpToolSpec => ({ name: "x", annotations: a });
  assert.equal(mcpToolRisk(t({ readOnlyHint: true })), "read");
  assert.equal(mcpToolRisk(t({ readOnlyHint: false })), "act");
  assert.equal(mcpToolRisk(t(undefined)), "act", "没说 = 当它会动手");
  assert.equal(mcpToolRisk(t({})), "act");
  assert.equal(mcpToolRisk(t({ destructiveHint: true })), "act");
  assert.equal(mcpToolRisk(t({ readOnlyHint: true, destructiveHint: true })), "act");
});

test("★ Windows 上 npx 得绕开 .cmd 垫片——两个坑叠着，真机踩过", () => {
  const win = process.platform === "win32";
  const r = resolveExecutable("npx", ["-y", "@foo/bar", "E:/带 空格的 路径"]);

  assert.deepEqual(r.args.slice(-3), ["-y", "@foo/bar", "E:/带 空格的 路径"]);
  if (win) {
    assert.ok(!/\.(cmd|bat)$/i.test(r.command), "绝不能落到 .cmd 上，那是 EINVAL");
    if (r.command !== "npx") {
      assert.equal(r.command, process.execPath, "该用当前的 node 去跑");
      assert.match(r.args[0], /npx-cli\.js$/);
    }
  } else {
    assert.equal(r.command, "npx", "非 Windows 不用绕");
  }
});

test("认不出来的命令原样交出去——让 spawn 自己报错，比我们编的准", () => {
  const r = resolveExecutable("这个命令绝对不存在_partita", ["x"]);
  assert.equal(r.command, "这个命令绝对不存在_partita");
  assert.deepEqual(r.args, ["x"]);
});

test("绝不起 shell：命令和参数分开交，注入不了", async () => {
  const c = new McpClient({ id: "x", command: process.execPath, args: [FIXTURE, "& echo 被注入了"] }, 5000);
  await c.connect();
  assert.equal(c.serverName, "fixture", "多余的参数被夹具忽略，没被当命令执行");
  await c.close();
});

test("同一个客户端不许连两次", async () => {
  const c = await connected();
  await assert.rejects(() => c.connect(), /开过/);
});

test("命令根本不存在时，连接要干净地失败", async () => {
  const c = new McpClient({ id: "bad", command: "这个命令绝对不存在_partita", args: [] }, 3000);
  await assert.rejects(() => c.connect());
  await c.close();
});
