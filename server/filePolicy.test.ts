import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FORBIDDEN_DIRS, allowedRoots, isAutoLevel, isExecutable } from "./filePolicy";

const HOME = String.raw`C:\Users\somebody`;

test("★★ 禁区每一条都得是【绝对路径】—— 差一个反斜杠，整张表就废了", () => {
  for (const d of FORBIDDEN_DIRS(HOME)) {
    assert.ok(path.isAbsolute(d), `禁区「${d}」不是绝对路径——多半是反斜杠被吃掉了`);
  }
});

test("★ 可执行认得出来 —— 但认出来是为了【问一句】，不是为了禁", () => {
  for (const n of ["a.bat", "a.exe", "a.ps1", "a.reg", "笔记.txt.bat"]) assert.equal(isExecutable(n), true, n);
  for (const n of ["a.md", "a.txt", "a.bat.txt", "无扩展名"]) assert.equal(isExecutable(n), false, n);
});

test("★ 认不出的档位一律不当档位使 —— 界面说要问、实际不问，比没这设置还糟", () => {
  for (const v of ["ask_each", "per_job", "hands_off"]) assert.equal(isAutoLevel(v), true, v);
  for (const v of ["auto", "", "HANDS_OFF", null, undefined, 1, {}]) assert.equal(isAutoLevel(v), false, String(v));
});

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "roots-"));

test("不存在的根目录不进清单 —— 留着只会让判断变复杂", () => {
  const good = tmpRoot();
  const roots = allowedRoots([good, path.join(good, "根本没有这个")], good);
  assert.ok(roots.includes(good));
  assert.equal(roots.some((r) => r.endsWith("根本没有这个")), false);
});

test("重复的根目录只留一份", () => {
  const good = tmpRoot();
  const roots = allowedRoots([good, good], good);
  assert.equal(roots.filter((r) => r === good).length, 1);
});
