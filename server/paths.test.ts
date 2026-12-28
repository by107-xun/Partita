import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_IDENTIFIER, migrateLegacyAppData } from "./paths";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("★★ 标识符只能有一份 —— 大脑里的常量必须和 tauri.conf.json 逐字一致", () => {
  const conf = JSON.parse(fs.readFileSync(path.join(REPO, "src-tauri", "tauri.conf.json"), "utf8"));
  assert.equal(
    conf.identifier,
    APP_IDENTIFIER,
    `tauri.conf.json 的 identifier(${conf.identifier}) 和 paths.ts 的 APP_IDENTIFIER(${APP_IDENTIFIER}) 对不上`,
  );
});

test("标识符不能再退回占位符", () => {
  assert.notEqual(APP_IDENTIFIER, "vue");
  assert.ok(APP_IDENTIFIER.includes("."), "Tauri 的 identifier 要是反向域名那种带点的形式");
  assert.ok(!APP_IDENTIFIER.endsWith(".app"));
});

function tempRoaming(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sl-roaming-"));
}
const oldDir = (base: string) => path.join(base, "vue");
const newDir = (base: string) => path.join(base, APP_IDENTIFIER);

test("规矩1 新目录已经在了 → 什么都不做（哪怕老的也还在）", () => {
  const base = tempRoaming();
  fs.mkdirSync(path.join(oldDir(base), "avatars"), { recursive: true });
  fs.writeFileSync(path.join(oldDir(base), "avatars", "老的.txt"), "old");
  fs.mkdirSync(path.join(newDir(base), "avatars"), { recursive: true });
  fs.writeFileSync(path.join(newDir(base), "avatars", "新的.txt"), "new");

  assert.equal(migrateLegacyAppData(base), null);
  assert.ok(fs.existsSync(path.join(newDir(base), "avatars", "新的.txt")));
  assert.ok(!fs.existsSync(path.join(newDir(base), "avatars", "老的.txt")));
  assert.ok(fs.existsSync(path.join(oldDir(base), "avatars", "老的.txt")), "老目录留成孤儿，也不许被吞掉");
});

test("规矩2 老目录不在 → 什么都不做", () => {
  assert.equal(migrateLegacyAppData(tempRoaming()), null);
});

test("规矩3 老目录在、但不像是我们的 → 不碰它", () => {
  const base = tempRoaming();
  fs.mkdirSync(path.join(oldDir(base), "某个前端工具的缓存"), { recursive: true });

  const said = migrateLegacyAppData(base);
  assert.match(String(said), /没动它/);
  assert.ok(!fs.existsSync(newDir(base)), "不认识的目录不许被搬走");
  assert.ok(fs.existsSync(oldDir(base)));
});

test("规矩4 认得出是我们的 → 整个目录搬过来", () => {
  const base = tempRoaming();
  fs.mkdirSync(path.join(oldDir(base), "avatars", "团子"), { recursive: true });
  fs.writeFileSync(path.join(oldDir(base), "avatars", "团子", "model3.json"), "{}");

  const said = migrateLegacyAppData(base);
  assert.match(String(said), /搬过来/);
  assert.ok(fs.existsSync(path.join(newDir(base), "avatars", "团子", "model3.json")));
  assert.ok(!fs.existsSync(oldDir(base)));
});

test("★ 隐私标志也得跟着搬 —— 漏了它，用户开着的隐私模式会被静默关掉", () => {
  const base = tempRoaming();
  fs.mkdirSync(oldDir(base), { recursive: true });
  fs.writeFileSync(path.join(oldDir(base), "env-watch-off.flag"), "");

  migrateLegacyAppData(base);
  assert.ok(fs.existsSync(path.join(newDir(base), "env-watch-off.flag")));
});

test("★ 可以重复执行 —— 跑第二遍不会再搬一次，也不会报错", () => {
  const base = tempRoaming();
  fs.mkdirSync(path.join(oldDir(base), "avatars"), { recursive: true });
  fs.writeFileSync(path.join(oldDir(base), "avatars", "a.txt"), "x");

  assert.match(String(migrateLegacyAppData(base)), /搬过来/);
  assert.equal(migrateLegacyAppData(base), null);
  assert.equal(migrateLegacyAppData(base), null);
  assert.ok(fs.existsSync(path.join(newDir(base), "avatars", "a.txt")));
});
