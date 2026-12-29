import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KNOWN_HANDS, detectHands, resolveBin, setHandEnabled, usableHands } from "./hands";

function fakeEnv(bins: string[]): { env: NodeJS.ProcessEnv; dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hands-"));
  for (const b of bins) fs.writeFileSync(path.join(dir, b), "");
  return {
    env: { PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" },
    dir,
    file: path.join(dir, "hands.json"),
  };
}

test("在 PATH 里找得到就算装了，找不到就是没装", () => {
  const { env } = fakeEnv(["claude"]);
  assert.notEqual(resolveBin("claude", env), "");
  assert.equal(resolveBin("codex", env), "");
});

test("★ Windows 上要认 PATHEXT —— claude 实际可能是 claude.cmd", () => {
  const { env } = fakeEnv(["codex.CMD"]);
  assert.notEqual(resolveBin("codex", env), "", "只找光名字会漏掉 .cmd 那种");
});

test("空名字不会把整个 PATH 翻一遍", () => {
  const { env } = fakeEnv(["claude"]);
  assert.equal(resolveBin("", env), "");
});

test("扫出来的手，装了的标 installed，没装的不标", () => {
  const { env, file } = fakeEnv(["claude"]);
  const hands = detectHands(env, file);
  assert.equal(hands.find((h) => h.id === "claude")?.installed, true);
  assert.equal(hands.find((h) => h.id === "codex")?.installed, false);
  assert.equal(hands.length, KNOWN_HANDS.length, "认得的手一只都不能漏报，没装也要列出来给主人看");
});

test("★ 扫到 ≠ 能用 —— 主人没点开的手，一律不是 enabled", () => {
  const { env, file } = fakeEnv(["claude", "codex"]);
  for (const h of detectHands(env, file)) {
    assert.equal(h.enabled, false, `${h.id}：安全要的是执行权归我们，扫到只是知情权`);
  }
  assert.equal(usableHands(env, file).length, 0);
});

test("主人点开之后才算能用", () => {
  const { env, file } = fakeEnv(["claude"]);
  setHandEnabled("claude", true, file);
  const usable = usableHands(env, file);
  assert.deepEqual(usable.map((h) => h.id), ["claude"]);
});

test("★ 没装的手不许是开着的 —— 不然控制台上会有一只「开着但用不了」的手", () => {
  const { env, file } = fakeEnv([]);
  setHandEnabled("claude", true, file);
  assert.equal(detectHands(env, file).find((h) => h.id === "claude")?.enabled, false);
  assert.equal(usableHands(env, file).length, 0);
});

test("关掉就不能用了", () => {
  const { env, file } = fakeEnv(["claude"]);
  setHandEnabled("claude", true, file);
  setHandEnabled("claude", false, file);
  assert.equal(usableHands(env, file).length, 0);
});

test("改一只手不会把另一只手的开关弄丢", () => {
  const { env, file } = fakeEnv(["claude", "codex"]);
  setHandEnabled("claude", true, file);
  setHandEnabled("codex", true, file);
  assert.deepEqual(usableHands(env, file).map((h) => h.id).sort(), ["claude", "codex"]);
});

test("配置文件坏了当作一只都没开，不是崩", () => {
  const { env, file } = fakeEnv(["claude"]);
  fs.writeFileSync(file, "{ 这不是 JSON");
  assert.equal(usableHands(env, file).length, 0);
  assert.equal(detectHands(env, file).find((h) => h.id === "claude")?.installed, true, "配置坏了不影响「装没装」");
});

test("★ 投影开关没实测过的手，不许说自己投得下去", () => {
  const { env, file } = fakeEnv(["claude", "codex"]);
  const hands = detectHands(env, file);
  assert.equal(hands.find((h) => h.id === "claude")?.canProject, true);
  assert.equal(
    hands.find((h) => h.id === "codex")?.canProject, false,
    "投不下去比不投更糟：主人以为技能给它了，它其实一个都看不见",
  );
});

test("没装的手就算写了投影也投不下去", () => {
  const { env, file } = fakeEnv([]);
  assert.equal(detectHands(env, file).find((h) => h.id === "claude")?.canProject, false);
});

test("Antigravity CLI（agy）默认用无头 print + stream-json，且未验投影不虚报 canProject", () => {
  const agy = KNOWN_HANDS.find((h) => h.id === "agy");
  assert.ok(agy, "KNOWN_HANDS 必须登记 agy");
  assert.match(agy.run, /\bagy\s+-p\s+"\{输入\}"/, "必须走 -p 无头模式，不能起交互式 TUI 卡死");
  assert.match(agy.run, /--output-format\s+stream-json/);
  const { env, file } = fakeEnv(["agy.exe"]);
  setHandEnabled("agy", true, file);
  const st = detectHands(env, file).find((h) => h.id === "agy");
  assert.equal(st?.installed, true);
  assert.equal(st?.enabled, true);
  assert.equal(st?.canProject, false);
});
