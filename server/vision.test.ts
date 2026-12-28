import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "vision.ts"), "utf8",
);

test("★ 事实边界提示词全仓只有一份——三条来源共用，抄第二份就一定会漂", () => {
  const hits = SRC.match(/只报告画面中能直接看见的内容/g) ?? [];
  assert.equal(hits.length, 1,
    "这段字是拦住「看图编故事」的唯一一道闸。实测过：不给它，模型会把画面碎片编成没发生的事。" +
    "每个 provider 各抄一份，早晚有一份漏改。");
  assert.match(SRC, /askLocal[\s\S]*VISION_SYSTEM/, "本机那条要用共用提示词");
  assert.match(SRC, /askVision[\s\S]*VISION_SYSTEM/, "云端/复用对话那条也要用共用提示词");
});

test("★ 本机那条路一个字节的 Key 都不该带上——画面不出这台电脑，凭据也没有出口", () => {
  const local = SRC.slice(SRC.indexOf("async function askLocal"), SRC.indexOf("export async function analyzeVision"));
  assert.ok(local.length > 200, "没截到 askLocal，测试本身失效了");
  assert.doesNotMatch(local, /apiKey|Authorization|chatSource/, "本机走 127.0.0.1，不该出现任何凭据");
});

test("★ 对外只报「有没有 Key」，绝不回传原文（两把都是）", () => {
  const view = SRC.slice(SRC.indexOf("export function getVisionConfig"), SRC.indexOf("export function patchVisionConfig"));
  assert.match(view, /apiKeySet: !!config\.apiKey/);
  assert.match(view, /chatKeySet: !!chatSource\.apiKey/);
  assert.doesNotMatch(view, /apiKey:\s*(config|chatSource)\.apiKey/, "不许把 Key 原文放进回给前端的那份");
});

test("本机走 ollama 原生口，图片是裸 base64（带 data: 前缀它认不出来）", () => {
  assert.match(SRC, /\/api\/chat/);
  assert.match(SRC, /images:\s*\[base64\]/);
  assert.match(SRC, /(?:opts\.)?imageDataUrl\.slice\((?:opts\.)?imageDataUrl\.indexOf\(","\) \+ 1\)/, "得把 data:...;base64, 前缀剥掉");
});

test("★ 本机超时不能沿用判断器那个 1.5 秒——冷启动实测二十几秒", () => {
  const m = SRC.match(/LOCAL_TIMEOUT_MS = ([\d_]+)/);
  assert.ok(m, "没找到本机超时常量");
  assert.ok(Number(m[1].replace(/_/g, "")) >= 60_000, "看图比判断慢一个量级，超时得单独给");
});

test("默认走本机：不花钱、不用再配 Key，而且画面不出这台电脑", () => {
  const d = SRC.slice(SRC.indexOf("function defaults()"), SRC.indexOf("let config = defaults()"));
  assert.match(d, /provider:\s*"local"/);
});

test("老配置里的 model 要接过来当 cloudModel，别让人重填一遍", () => {
  assert.match(SRC, /saved\.model === "string" \? saved\.model\.trim\(\)/);
});

test("★ 会持续截屏的东西，默认必须关——开不开是主人的决定", () => {
  const d = SRC.slice(SRC.indexOf("function defaults()"), SRC.indexOf("let config = defaults()"));
  assert.match(d, /watchEnabled:\s*false/);
});

test("★ 配置文件里没这一项时也必须是关的——别让缺省值把它打开", () => {
  assert.match(SRC, /watchEnabled:\s*saved\.watchEnabled === true/,
    "得写成「明确存过 true 才算开」，写成 !== false 的话，一个隔代的旧配置就能把它打开");
});

test("视觉总开关关着时，瞥一眼也不该跑", () => {
  assert.match(SRC, /visionWatchOn[\s\S]{0,120}config\.enabled && config\.watchEnabled/);
});

test("★ 自己瞥见的，绝不能说成是主人给你看的", () => {
  const line = SRC.slice(SRC.indexOf("export function visionContextLine"));
  assert.match(line, /currentAuto/, "两种来源必须分开措辞");
  assert.match(line, /他并没有给你看什么/,
    "主人明明什么都没给，桌宠张口就是「你给我看的那张图」——那不只是说错话，" +
    "是让他觉得这东西在偷看还装成是他自己给的");
  assert.match(line, /别主动提/, "自己瞥见的要更克制：知道 ≠ 随便说");
});

test("看到的东西只当短期背景，过期就丢——不进任何记忆库", () => {
  assert.match(SRC, /Date\.now\(\) >= Date\.parse\(currentResult\.expiresAt\)/);
  assert.doesNotMatch(SRC, /rememberFact|addEpisode|saveMemory/, "视觉结果绝不写记忆");
});

test("清掉画面上下文时，来源标记也要一起清", () => {
  const clear = SRC.slice(SRC.indexOf("export function clearVisionContext"), SRC.indexOf("export function visionContextLine"));
  assert.match(clear, /currentAuto = false/, "只清结果不清标记，下一张手动图会被当成自动瞥见的");
});

import { parseVisionJson, textOfField } from "./vision";

test("🖼 图上的字：模型给成对象 / 数组时取出里面的字，不存成 [object Object]（2026-11-29）", () => {
  assert.equal(textOfField("周三开会"), "周三开会");
  assert.equal(textOfField({ 标题: "座位表", 内容: ["第一排 甲 乙", "第二排 丙"] }), "座位表 / 第一排 甲 乙 / 第二排 丙");
  assert.equal(textOfField(null), "");
  assert.notEqual(textOfField({ a: { b: "x" } }), "[object Object]");
});

test("👀 只看一眼（brief）走精简系统提示且截断 JSON 能安全抢救 summary（2026-12-09 回归）", () => {
  assert.match(SRC, /VISION_BRIEF_SYSTEM/);
  assert.match(SRC, /brief \? VISION_BRIEF_SYSTEM : VISION_SYSTEM/);
  assert.deepEqual(
    parseVisionJson('<think>先看下</think>\n```json\n{"summary":"正在看代码编辑器","activity":"写代码","sensitive":false}\n```'),
    { summary: "正在看代码编辑器", activity: "写代码", sensitive: false },
  );
  const truncated = '{"summary": "用户在文件资源管理器里整理项目资料", "activity": "整理文件", "text": "很长的一段被截断';
  assert.deepEqual(parseVisionJson(truncated), {
    summary: "用户在文件资源管理器里整理项目资料",
    activity: "整理文件",
    sensitive: false,
  });
  assert.throws(() => parseVisionJson("这是一段普通废话"), /视觉模型没有返回可读取的结构化结果/);
});

test("🎥 常驻桌前视觉持久化：默认关闭、旧配置缺省不误开，且保留用户选择的场景（2026-12-10）", () => {
  const d = SRC.slice(SRC.indexOf("function defaults()"), SRC.indexOf("let config = defaults()"));
  assert.match(d, /ambientCameraEnabled:\s*false/);
  assert.match(d, /ambientCameraScene:\s*"desk"/);
  assert.match(SRC, /ambientCameraEnabled:\s*saved\.ambientCameraEnabled === true/);
});
