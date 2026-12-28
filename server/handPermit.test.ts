import assert from "node:assert/strict";
import { test } from "node:test";
import { CLAUDE_TOOLS, currentAllowed, permissionWall, permitWords, widenAllowedTools } from "./handPermit";

const REAL = 'claude -p "{输入}" --output-format stream-json --verbose --permission-mode acceptEdits --allowedTools "Bash"';
const WALL = "**PowerShell 执行权限** —— 至少放开 `Get-Volume`、`winget`、以及下载/运行安装程序。"
  + "另外需要 WebSearch 权限查官网，还要往 E 盘写入的权限。我停在第 1 步了，没有安装任何东西。";

test("★ 真机那段原话 → 认得出它在要哪几样", () => {
  const got = permissionWall(WALL);
  assert.ok(got.includes("WebSearch"), "它明说了要查官网");
  assert.ok(got.includes("Write"), "它明说了要往 E 盘写");
  assert.ok(got.includes("Bash"), "它明说了要执行权限");
});

test("★ 一段正常汇报不算要权限 —— 不然'读文件'三个字就把主人吵一遍", () => {
  assert.deepEqual(permissionWall("我读文件看了一下，已经写好了，放在桌面上。"), []);
  assert.deepEqual(permissionWall(""), []);
});

test("认得出命令行现在放了哪几样", () => {
  assert.deepEqual(currentAllowed(REAL), ["Bash"]);
  assert.deepEqual(currentAllowed('claude --allowedTools "Bash,Write, Read"'), ["Bash", "Write", "Read"]);
  assert.equal(currentAllowed("claude -p x"), null, "没写这个参数要能分辨出来");
});

test("★ 加宽只往白名单里追加，命令行别的地方一个字都不动", () => {
  const w = widenAllowedTools(REAL, ["WebSearch", "Write"]);
  assert.deepEqual(w.added, ["WebSearch", "Write"]);
  assert.match(w.command, /--allowedTools "Bash,WebSearch,Write"/);
  assert.match(w.command, /--permission-mode acceptEdits/, "别的参数原样还在");
  assert.match(w.command, /\{输入\}/, "占位符不能被吃掉");
});

test("★★ 闭集：手的原话一个字都进不了命令行", () => {
  const w = widenAllowedTools(REAL, ["Bash; rm -rf /", "WebSearch", "随便什么词"]);
  assert.deepEqual(w.added, ["WebSearch"], "不认得的一律丢掉");
  assert.equal(w.command.includes("rm -rf"), false);
  for (const t of CLAUDE_TOOLS) void t;
});

test("★ 已经有了就别加 —— 不然会跟主人说'加上了'然后撞同一堵墙", () => {
  const w = widenAllowedTools(REAL, ["Bash"]);
  assert.deepEqual(w.added, []);
  assert.match(w.why, /本来就有/);
  assert.equal(w.command, REAL, "一个字都不该动");
});

test("★ 命令行里没有 --allowedTools → 原样不动，不替主人发明一个白名单", () => {
  const cmd = 'claude -p "{输入}" --verbose';
  const w = widenAllowedTools(cmd, ["WebSearch"]);
  assert.deepEqual(w.added, []);
  assert.equal(w.command, cmd);
  assert.match(w.why, /没写|不替/);
});

test("说给主人听的是人话，不是工具名", () => {
  const s = permitWords(["WebSearch", "Write"]);
  assert.match(s, /联网查资料/);
  assert.match(s, /写文件/);
  assert.equal(s.includes("WebSearch"), false, "别把工具名念出来当交代");
});
