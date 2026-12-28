import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { agentBusy, TERMINAL_ACTIVE_MS, lastCwdIn, mainRepoFromGitFile, pickActive, projectNameOf } from "./terminalProject";

test("⌨ 会话日志里取最后一个 cwd（JSON 转义的反斜杠要还原）", () => {
  const log = '{"type":"user","cwd":"D:\\\\work\\\\old-proj"}\n{"type":"assistant","cwd":"D:\\\\work\\\\fish pond"}\n';
  assert.equal(lastCwdIn(log), "D:\\work\\fish pond");
  assert.equal(lastCwdIn('{"type":"x"}'), undefined);
});

test("⌨ 项目名：往上找仓库根；工作树换成主仓库名；不在仓库里就用目录名", () => {
  const root = path.resolve("D:/work/fishpond");
  const repo = (d: string) => (d === root ? "fishpond" : undefined);
  assert.equal(projectNameOf("D:/work/fishpond/src/ui", repo), "fishpond");
  assert.equal(projectNameOf("D:/misc/notes", () => undefined), "notes");
  assert.equal(mainRepoFromGitFile("gitdir: D:/work/fishpond/.git/worktrees/fishpond-feat\n"), "fishpond");
  assert.equal(mainRepoFromGitFile("gitdir: D:\\work\\fishpond\\.git\\worktrees\\x"), "fishpond");
  assert.equal(mainRepoFromGitFile("随便什么"), undefined);
});

test("⌨ 只认最近几分钟还在写的会话，几份都在写取最新的；都停了就不知道", () => {
  const now = 10_000_000;
  const s = [{ mtimeMs: now - 60_000, cwd: "a" }, { mtimeMs: now - 10_000, cwd: "b" }, { mtimeMs: now - TERMINAL_ACTIVE_MS - 1, cwd: "c" }];
  assert.equal(pickActive(s, now)?.cwd, "b");
  assert.equal(pickActive([s[2]], now), undefined);
});

test("⏳ 终端里的 AI 在不在跑：会话日志 20 秒内还在写才算", () => {
  const now = 1_800_000_000_000;
  assert.equal(agentBusy([{ mtimeMs: now - 5_000, cwd: "x" }], now), true);
  assert.equal(agentBusy([{ mtimeMs: now - 60_000, cwd: "x" }], now), false, "停了一分钟：在等他，不是他在等");
  assert.equal(agentBusy([], now), false);
});
