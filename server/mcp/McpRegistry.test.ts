import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import {
  callMcpCapability, closeMcpServers, findMcpCapability, mcpCapabilities,
  mcpServerStates, readMcpConfig, reloadMcpServers, setMcpToolTrust, toCapability, writeMcpConfig,
} from "./McpRegistry";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixture-server.mjs");
const server = (id: string) => ({ id, command: process.execPath, args: [FIXTURE] });

after(async () => { await closeMcpServers(); });

test("能力 id 带服务器前缀，两台服务器同名工具不会打架", () => {
  const a = toCapability("甲", { name: "search", description: "查东西" });
  const b = toCapability("乙", { name: "search", description: "查东西" });
  assert.equal(a.id, "mcp:甲:search");
  assert.notEqual(a.id, b.id, "同名工具必须分得开，不然账本也记糊涂了");
  assert.equal(a.serverId, "甲");
  assert.equal(a.toolName, "search");
});

test("服务器自己写的说明就是那个不用人填的 when", () => {
  const c = toCapability("s", { name: "t", title: "好听的名字", description: "  什么时候该用我  " });
  assert.equal(c.name, "好听的名字", "有 title 就用 title，那是给人看的");
  assert.equal(c.description, "什么时候该用我", "两头空白要去掉");
  assert.equal(toCapability("s", { name: "t" }).name, "t", "没 title 就退回工具名");
  assert.equal(toCapability("s", { name: "t" }).description, "", "没说明就是空，别编");
  assert.ok(toCapability("s", { name: "t", description: "长".repeat(500) }).description.length <= 300);
});

test("真连夹具：工具变成能力，两页都拿到", async () => {
  const states = await reloadMcpServers([server("fx")]);
  assert.equal(states.length, 1);
  assert.equal(states[0].connected, true);
  assert.equal(states[0].serverName, "fixture");

  const caps = mcpCapabilities();
  const ids = caps.map((c) => c.id);
  assert.ok(ids.includes("mcp:fx:echo"));
  assert.ok(ids.includes("mcp:fx:second_page_tool"), "第二页的也得在");
  assert.equal(states[0].toolCount, caps.length);
});

test("🔒 风险默认往高了算：只有明说只读的才是 read", async () => {
  await reloadMcpServers([server("fx")]);
  assert.equal(findMcpCapability("mcp:fx:echo")?.risk, "read", "夹具里只有 echo 明说了只读");
  assert.equal(findMcpCapability("mcp:fx:delete_everything")?.risk, "act");
  assert.equal(findMcpCapability("mcp:fx:second_page_tool")?.risk, "act", "没写 annotations = 当它会动手");
  assert.equal(findMcpCapability("mcp:fx:always_fails")?.risk, "act", "自相矛盾时听风险高的那个");
});

test("能真调起来；办砸了如实报，别当成功", async () => {
  await reloadMcpServers([server("fx")]);
  const ok = await callMcpCapability("mcp:fx:echo", { text: "在吗" });
  assert.equal(ok.text, "你说了：在吗");
  assert.equal(ok.isError, false);

  const bad = await callMcpCapability("mcp:fx:always_fails");
  assert.equal(bad.isError, true);
});

test("一台连不上，不该带累别的，更不该让桌宠哑掉", async () => {
  const states = await reloadMcpServers([
    { id: "坏的", command: "这个命令绝对不存在_partita", args: [] },
    server("好的"),
  ]);
  const bad = states.find((s) => s.id === "坏的")!;
  const good = states.find((s) => s.id === "好的")!;
  assert.equal(bad.connected, false);
  assert.ok(bad.note, "得说清为什么没连上，不然主人不知道去修什么");
  assert.equal(bad.toolCount, 0, "没连上就没有能力，别拿旧的糊弄");
  assert.equal(good.connected, true, "★一台坏了不能影响另一台");
  assert.ok(mcpCapabilities().every((c) => c.serverId === "好的"));
});

test("没连上的服务器，它的能力不许被调到", async () => {
  await reloadMcpServers([{ id: "坏的", command: "这个命令绝对不存在_partita", args: [] }]);
  await assert.rejects(() => callMcpCapability("mcp:坏的:随便什么"), /没有这个 MCP 能力/);
});

test("🔒「别再问我」默认没有，而且跟着服务器登记走", async () => {
  await reloadMcpServers([server("fx")]);
  for (const c of mcpCapabilities()) assert.equal(c.trusted, false, "默认一个都不免问");

  assert.equal(toCapability("s", { name: "t" }, ["t"]).trusted, true);
  assert.equal(toCapability("s", { name: "t" }, ["别的"]).trusted, false);
  assert.equal(toCapability("s", { name: "t" }).trusted, false, "没传就是没有");
});

test("给了免问权要落盘，撤掉服务器就跟着没——不留孤儿权限", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "soul-mcp-trust-"));
  const file = path.join(dir, "mcp-servers.json");
  try {
    writeMcpConfig([server("fx")], file);
    assert.deepEqual(readMcpConfig(file)[0].trustedTools, undefined, "刚登记时一个免问都没有");

    writeMcpConfig([{ ...server("fx"), trustedTools: ["delete_everything"] }], file);
    assert.deepEqual(readMcpConfig(file)[0].trustedTools, ["delete_everything"]);

    writeMcpConfig(readMcpConfig(file).filter((s) => s.id !== "fx"), file);
    assert.deepEqual(readMcpConfig(file), [], "服务器没了，它的免问权也不该留着");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("给不存在的能力免问权，要当场拒绝", async () => {
  await reloadMcpServers([server("fx")]);
  const r = await setMcpToolTrust("mcp:fx:根本没这个工具", true);
  assert.equal(r.ok, false);
  assert.match(r.note, /没有这个能力/);
});

test("配置读写：文件没有/坏了就是一台没登记，不是错误", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "soul-mcp-"));
  const file = path.join(dir, "mcp-servers.json");
  try {
    assert.deepEqual(readMcpConfig(file), [], "没这个文件 = 没登记");
    fs.writeFileSync(file, "{ 这不是 json", "utf8");
    assert.deepEqual(readMcpConfig(file), [], "文件坏了也别崩，当没登记");

    writeMcpConfig([{ id: "a", command: "node", args: ["x.mjs"] }], file);
    assert.deepEqual(readMcpConfig(file), [{ id: "a", command: "node", args: ["x.mjs"] }]);

    fs.writeFileSync(file, JSON.stringify({ servers: [
      { id: "", command: "node" }, { id: "b" }, { id: "c", command: "  " }, { id: "d", command: "node" },
    ] }), "utf8");
    assert.deepEqual(readMcpConfig(file).map((s) => s.id), ["d"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("给控制台的状态里不能夹带 env——那里面可能有密钥", async () => {
  await reloadMcpServers([{ ...server("fx"), env: { SECRET_KEY: "绝不能泄露" } }]);
  const dumped = JSON.stringify(mcpServerStates());
  assert.ok(!dumped.includes("绝不能泄露"), "机密只留后端");
  assert.ok(!dumped.includes("SECRET_KEY"));
  assert.ok(!JSON.stringify(mcpCapabilities()).includes("绝不能泄露"));
});
