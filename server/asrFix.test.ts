import assert from "node:assert/strict";
import { test } from "node:test";
import { ASR_FIX_ENV, applyAsrFixes, asrFixesFromEnv, cleanAsrFixes } from "./asrFix";

test("老文件格式照认：{错词: 对词}，_ 开头的键当注释", () => {
  const fixes = cleanAsrFixes({ __说明: "注释", _示例: "也是注释", 利维塔: "利物浦" });
  assert.deepEqual(fixes, [{ wrong: "利维塔", right: "利物浦" }]);
});

test("★ 一个字的错词不收：会把整段里所有同样的字都换掉", () => {
  const fixes = cleanAsrFixes([{ wrong: "在", right: "再" }, { wrong: " 钱 ", right: "前" }, { wrong: "周五钱", right: "周五前" }]);
  assert.deepEqual(fixes, [{ wrong: "周五钱", right: "周五前" }]);
});

test("空的、换了等于没换的、重复的都不收", () => {
  const fixes = cleanAsrFixes([
    { wrong: "中欣", right: "" }, { wrong: "中旬", right: "中旬" }, { wrong: "中欣", right: "中旬" }, { wrong: "中 欣", right: "中心" },
  ]);
  assert.deepEqual(fixes, [{ wrong: "中欣", right: "中旬" }]);
});

test("换：长的先配，换上去的字不会被别的条目再换一次", () => {
  const fixes = [{ wrong: "周五钱", right: "周五前" }, { wrong: "五前", right: "午前" }];
  assert.equal(applyAsrFixes("周五钱交，别拖到五前", fixes), "周五前交，别拖到午前");
});

test("★ 识别结果里英文前后带空格、大小写不一，照样认得出", () => {
  const fixes = cleanAsrFixes({ "sta ta代码": "Stata 代码" });
  assert.equal(applyAsrFixes("让它帮你写 STA TA 代码也行", fixes), "让它帮你写 Stata 代码也行");
  assert.equal(applyAsrFixes("让它帮你写sta ta代码也行", fixes), "让它帮你写Stata 代码也行");
});

test("正则里有特殊含义的字符照字面配", () => {
  const fixes = cleanAsrFixes({ "c++代码": "C++ 代码", "a.b": "ab" });
  assert.equal(applyAsrFixes("写 c++代码，别写 axb", fixes), "写 C++ 代码，别写 axb");
});

test("没表 / 空文字原样返回", () => {
  assert.equal(applyAsrFixes("原样", []), "原样");
  assert.equal(applyAsrFixes("", [{ wrong: "原样", right: "x" }]), "");
});

test("子进程从环境变量拿表；坏的当没有", () => {
  const old = process.env[ASR_FIX_ENV];
  try {
    process.env[ASR_FIX_ENV] = JSON.stringify([{ wrong: "中欣", right: "中旬" }]);
    assert.deepEqual(asrFixesFromEnv(), [{ wrong: "中欣", right: "中旬" }]);
    process.env[ASR_FIX_ENV] = "{坏的";
    assert.deepEqual(asrFixesFromEnv(), []);
    delete process.env[ASR_FIX_ENV];
    assert.deepEqual(asrFixesFromEnv(), []);
  } finally {
    if (old === undefined) delete process.env[ASR_FIX_ENV]; else process.env[ASR_FIX_ENV] = old;
  }
});
