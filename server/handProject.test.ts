import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServerConfig } from "./mcp/McpClient";
import { matchHand, projectInto, toMcpConfigFile } from "./handProject";

function tmp(): string { return fs.mkdtempSync(path.join(os.tmpdir(), "proj-")); }

const ONE: McpServerConfig[] = [{ id: "记事", command: "npx", args: ["-y", "@x/notes"], env: { K: "secret" } }];
const CLAUDE = `claude -p "{输入}" --output-format stream-json --verbose`;

test("桌宠的登记转成手要的格式", () => {
  const c = toMcpConfigFile(ONE);
  assert.deepEqual(c.mcpServers["记事"], { command: "npx", args: ["-y", "@x/notes"], env: { K: "secret" } });
});

test("空字段不往外写，别塞一堆空数组给对面", () => {
  const c = toMcpConfigFile([{ id: "a", command: "x" }]);
  assert.deepEqual(c.mcpServers.a, { command: "x" });
});

test("没 id 或没命令的登记直接跳过，不是崩", () => {
  const c = toMcpConfigFile([{ id: "", command: "x" }, { id: "b", command: "" }] as McpServerConfig[]);
  assert.equal(Object.keys(c.mcpServers).length, 0);
});

test("认得出是哪只手 —— 光名字、带扩展名、带完整路径都要认", () => {
  assert.equal(matchHand(CLAUDE)?.id, "claude");
  assert.equal(matchHand(`claude.cmd -p "x"`)?.id, "claude");
  assert.equal(matchHand(`"C:\\Users\\me\\.local\\bin\\claude.exe" -p "x"`)?.id, "claude");
  assert.equal(matchHand(`codex exec "x"`)?.id, "codex");
});

test("认不出来的命令返回 undefined —— 主人可以登记任意命令", () => {
  assert.equal(matchHand("python build.py"), undefined);
  assert.equal(matchHand(""), undefined);
});

test("投进去：加配置开关 + strict，路径带空格要引起来", () => {
  const dir = path.join(tmp(), "有 空格");
  const r = projectInto(CLAUDE, ONE, dir);
  assert.equal(r.count, 1);
  assert.match(r.command, /--mcp-config "/);
  assert.match(r.command, /--strict-mcp-config/);
  const file = /--mcp-config "([^"]+)"/.exec(r.command)?.[1] ?? "";
  assert.ok(fs.existsSync(file), "给了开关就必须真有那个文件");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), toMcpConfigFile(ONE));
});

test("★ 一台服务器都没登记时，一个字都不许改", () => {
  const r = projectInto(CLAUDE, [], tmp());
  assert.equal(r.command, CLAUDE, "空配置 + strict = 把它自己的 MCP 全关掉，比不投更糟");
  assert.equal(r.count, 0);
  assert.match(r.why, /没什么可投/);
});

test("★ 投影开关没实测过的手不投 —— 投不下去比不投更糟", () => {
  const r = projectInto(`codex exec "{输入}"`, ONE, tmp());
  assert.equal(r.count, 0);
  assert.match(r.why, /验/);
});

test("认不出是哪只手就不投", () => {
  const r = projectInto(`python build.py`, ONE, tmp());
  assert.equal(r.count, 0);
  assert.match(r.why, /认不出/);
});

test("★ 主人自己写了 --mcp-config 就不插手 —— 他写的比我们猜的准", () => {
  const mine = `${CLAUDE} --mcp-config "D:\\my.json"`;
  const r = projectInto(mine, ONE, tmp());
  assert.equal(r.command, mine);
  assert.equal(r.count, 0);
});

test("主人已经写了 strict，就不重复加一遍", () => {
  const r = projectInto(`${CLAUDE} --strict-mcp-config`, ONE, tmp());
  assert.equal((r.command.match(/--strict-mcp-config/g) ?? []).length, 1);
  assert.equal(r.count, 1);
});

test("写不出配置文件就别投 —— 给了开关没给文件，整只手都起不来", () => {
  const f = path.join(tmp(), "占位");
  fs.writeFileSync(f, "");
  const r = projectInto(CLAUDE, ONE, f);
  assert.equal(r.command, CLAUDE);
  assert.equal(r.count, 0);
});

test("★ 带 key 的配置绝不写进主人的工作目录", () => {
  const dir = tmp();
  const r = projectInto(CLAUDE, ONE, dir);
  const file = /--mcp-config "([^"]+)"/.exec(r.command)?.[1] ?? "";
  assert.equal(path.dirname(file), dir, "落点必须是调用方给的那个目录（server/.hand-mcp），不是技能的 cwd");
  assert.match(fs.readFileSync(file, "utf8"), /secret/, "env 是要投下去的，所以更不能落在桌面那种地方");
});

test("🧰 桌宠自己的工具也投下去（2026-11-09）：只有它时不加 strict（不关掉手自己那套）；主人登记了服务器才 strict", () => {
  const OWN: McpServerConfig[] = [{ id: "partita", command: "node", args: ["tools.mjs"] }];
  const a = projectInto(CLAUDE, [], tmp(), OWN);
  assert.equal(a.count, 1);
  assert.match(a.command, /--mcp-config "/);
  assert.doesNotMatch(a.command, /--strict-mcp-config/, "只投桌宠自己的工具，不该关掉它自己的 MCP");
  assert.equal(a.strict, false);
  const b = projectInto(CLAUDE, ONE, tmp(), OWN);
  assert.equal(b.count, 2);
  assert.match(b.command, /--strict-mcp-config/);
  const file = /--mcp-config "([^"]+)"/.exec(b.command)?.[1] ?? "";
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers).sort(), ["partita", "记事"].sort());
});
