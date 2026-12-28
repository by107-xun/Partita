import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { detectToolDirs, resolveToolLaunch } from "./launcher";

const has = (...files: string[]) => (p: string) => files.some((f) => path.normalize(f) === path.normalize(p));

test("🚀 微信工具：认得打包版 exe（填文件夹或直接填 exe 都行）", () => {
  const dir = "D:\\tools\\wx";
  const exe = path.join(dir, "wechat_exp.exe");
  assert.deepEqual(resolveToolLaunch(dir, has(exe)), { cmd: exe, args: [], cwd: dir, how: "exe" });
  assert.equal(resolveToolLaunch(exe, has(exe))?.cmd, exe);
  assert.equal(resolveToolLaunch(`"${exe}"`, has(exe))?.how, "exe", "从资源管理器复制的路径带引号也认");
});

test("🚀 微信工具：源码版有 .venv 用 .venv 的 python，没有就用系统 python；exe 优先", () => {
  const dir = "D:\\tools\\wx";
  const main = path.join(dir, "src", "main.py");
  const venv = path.join(dir, ".venv", "Scripts", "python.exe");
  assert.equal(resolveToolLaunch(dir, has(main, venv))?.cmd, venv);
  assert.equal(resolveToolLaunch(dir, has(main))?.cmd, "python");
  assert.deepEqual(resolveToolLaunch(dir, has(main))?.args, [path.join("src", "main.py")]);
  assert.equal(resolveToolLaunch(dir, has(main, path.join(dir, "wechat_exp.exe")))?.how, "exe");
});

test("🚀 微信工具：认不出 / 没填 → null，不瞎起", () => {
  assert.equal(resolveToolLaunch("", has()), null);
  assert.equal(resolveToolLaunch("D:\\随便一个文件夹", has()), null);
  assert.equal(resolveToolLaunch("D:\\x\\别的.exe", has()), null);
});

test("🚀 微信工具：在附近找——认 wechat_exp.spec / exe，两层以内，跳过 node_modules", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wxtool-"));
  try {
    const a = path.join(root, "exp-wechat", "pc_wechat_exp");
    fs.mkdirSync(a, { recursive: true });
    fs.writeFileSync(path.join(a, "wechat_exp.spec"), "");
    const deep = path.join(root, "a", "b", "c");
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, "wechat_exp.exe"), "");
    const nm = path.join(root, "node_modules", "x");
    fs.mkdirSync(nm, { recursive: true });
    fs.writeFileSync(path.join(nm, "wechat_exp.exe"), "");
    assert.deepEqual(detectToolDirs([root]), [a]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
