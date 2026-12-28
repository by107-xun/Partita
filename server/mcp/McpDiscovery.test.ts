import assert from "node:assert/strict";
import { test } from "node:test";
import { assessRisk, commandCandidate, parseInstallInput, splitCommand, suggestId } from "./McpDiscovery";

test("认得出主人给的是哪一种东西", () => {
  assert.deepEqual(parseInstallInput("https://github.com/modelcontextprotocol/servers"),
    { kind: "github", owner: "modelcontextprotocol", repo: "servers" });
  assert.deepEqual(parseInstallInput("github.com/owner/repo.git"), { kind: "github", owner: "owner", repo: "repo" });
  assert.deepEqual(parseInstallInput("https://github.com/a/b/tree/main/src"), { kind: "github", owner: "a", repo: "b" });

  assert.deepEqual(parseInstallInput("@modelcontextprotocol/server-filesystem"),
    { kind: "npm", pkg: "@modelcontextprotocol/server-filesystem" });
  assert.deepEqual(parseInstallInput("some-mcp-server"), { kind: "npm", pkg: "some-mcp-server" });

  assert.deepEqual(parseInstallInput("npx -y @foo/bar"), { kind: "command", command: "npx", args: ["-y", "@foo/bar"] });
  assert.deepEqual(parseInstallInput("uvx mcp-server-git"), { kind: "command", command: "uvx", args: ["mcp-server-git"] });

  assert.deepEqual(parseInstallInput("装个能读文件的"), { kind: "name", text: "装个能读文件的" });
  assert.deepEqual(parseInstallInput("   "), { kind: "name", text: "" });
});

test("命令切分别把带空格的路径切碎", () => {
  assert.deepEqual(splitCommand('npx -y @a/b "E:/我的 文件夹"'), ["npx", "-y", "@a/b", "E:/我的 文件夹"]);
  assert.deepEqual(splitCommand("node  x.mjs   --flag"), ["node", "x.mjs", "--flag"]);
});

test("从包名推一个短点的服务器名", () => {
  assert.equal(suggestId("@modelcontextprotocol/server-filesystem"), "filesystem");
  assert.equal(suggestId("mcp-server-git"), "git");
  assert.equal(suggestId("playwright-mcp"), "playwright");
  assert.equal(suggestId("weird"), "weird");
});

test("★ 该提醒的地方要提醒——桌宠帮着看，但不替主人决定", () => {
  const now = Date.now();
  const days = (n: number) => new Date(now - n * 86400000).toISOString();

  const 新包 = assessRisk({ firstPublished: days(10), lastPublished: days(1), weeklyDownloads: 5, maintainers: ["某人"], description: "x", warnings: [] });
  assert.ok(新包.some((w) => w.includes("才发布")), "刚发布的包值得多看两眼");
  assert.ok(新包.some((w) => w.includes("周下载量")));
  assert.ok(新包.some((w) => w.includes("一个人维护")));

  const 老牌 = assessRisk({
    firstPublished: days(600), lastPublished: days(30), weeklyDownloads: 50000,
    maintainers: ["a", "b", "c"], description: "MCP server for filesystem access", warnings: [],
  });
  assert.deepEqual(老牌, [], "站得住的包就别瞎报警，不然警告会变成噪音没人看");

  assert.ok(assessRisk({ firstPublished: days(900), lastPublished: days(700), description: "x", maintainers: ["a", "b"], warnings: [] })
    .some((w) => w.includes("没更新")));
  assert.ok(assessRisk({ warnings: [] }).some((w) => w.includes("没写说明")));
});

test("主人自己给的命令照收，但得说清没凭据可核", () => {
  const c = commandCandidate("npx", ["-y", "@foo/bar"]);
  assert.equal(c.source, "command");
  assert.equal(c.command, "npx");
  assert.deepEqual(c.args, ["-y", "@foo/bar"]);
  assert.equal(c.id, "@foo/bar".split("/").pop());
  assert.ok(c.evidence.warnings.some((w) => w.includes("自己给的")), "不能假装我核实过");
});
