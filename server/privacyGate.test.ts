import assert from "node:assert/strict";
import { test } from "node:test";
import { blockedPlaceholder, decideCanSend, shapeGateHit } from "./privacyGate";

const ok = async () => "OK";
const block = async () => "BLOCK";
const weird = async () => "我觉得应该没问题吧";
const boom = async () => { throw new Error("本机模型没起来"); };

test("★★ 层2 形状闸：零模型，最确定的那几样", () => {
  assert.equal(shapeGateHit("我身份证是 11010119900307123X"), "身份证");
  assert.equal(shapeGateHit("打我手机 13812345678"), "手机号");
  assert.equal(shapeGateHit("卡号 6222021234567890123"), "银行卡");
  assert.equal(shapeGateHit("key 是 sk-abcdefghijklmnop123"), "密钥");
});

test("★★★ 宁可少也别误伤 —— 正则误杀是【哑掉】，比漏判更容易让人关掉整个功能", () => {
  for (const t of [
    "今天是 2026 年 9 月 18 日",
    "跑了 1234 次都没问题",
    "端口 18765 连不上",
    "第 3 章第 15 节",
    "版本 1.12.19",
  ]) assert.equal(shapeGateHit(t), "", `不该拦：${t}`);
});

test("★★★ 本机模型不在 → 【拦】，不是放行、更不是回退云端", async () => {
  const v = await decideCanSend(boom, "今天去医院查了个报告", true);
  assert.equal(v.send, false);
  assert.ok(v.why.includes("不在"), v.why);
});

test("★★ 模型没给准话也当【拦】", async () => {
  const v = await decideCanSend(weird, "随便说点什么", true);
  assert.equal(v.send, false, "小模型啰嗦/答非所问时，不许当成放行");
});

test("★★★ 隐私模式关着时，层2 照样跑 —— 身份证号什么时候都不该发出去", async () => {
  const v = await decideCanSend(ok, "我身份证 11010119900307123X", false);
  assert.equal(v.send, false, "deep=false 也要被形状闸拦住");
  assert.ok(v.why.startsWith("形状闸"), v.why);
});

test("★ 隐私模式关着 + 形状没命中 → 放行，且【不花模型】", async () => {
  let called = 0;
  const spy = async () => { called++; return "BLOCK"; };
  const v = await decideCanSend(spy, "今天天气不错", false);
  assert.equal(v.send, true);
  assert.equal(called, 0, "deep=false 时一次模型都不该调");
});

test("★ 隐私模式开着：模型说 BLOCK 就拦，说 OK 就放", async () => {
  assert.equal((await decideCanSend(block, "工资涨到两万八了", true)).send, false);
  assert.equal((await decideCanSend(ok, "今天天气不错", true)).send, true);
});

test("★ 空话直接放行，不惊动任何一层", async () => {
  let called = 0;
  const spy = async () => { called++; return "BLOCK"; };
  assert.equal((await decideCanSend(spy, "   ", true)).send, true);
  assert.equal(called, 0);
});

test("★★ 占位行里【不许】出现原文，也不许说为什么被拦", () => {
  const p = blockedPlaceholder();
  assert.ok(!p.includes("身份证") && !p.includes("医院"), "不许带内容");
  assert.ok(!p.includes("形状闸") && !p.includes("模型"), `不该说被哪一层拦的：${p}`);
  assert.ok(p.includes("隐私"), "但要让它知道发生过一句、能接上话");
});
