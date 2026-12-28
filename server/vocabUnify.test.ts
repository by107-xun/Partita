import assert from "node:assert/strict";
import { test } from "node:test";
import { applyAsrFixes } from "./asrFix";
import { unifyNames } from "./nameUnify";
import { buildPersonalVocab, isSafeVocabTerm } from "./vocabUnify";

test("📚 个人高可信词表：收 ≥3 字课表课程、全名老师、推进目标与高频英文专名；拒收 2 字词、纯数字与口语虚词短语", () => {
  assert.equal(isSafeVocabTerm("计量经济学"), true);
  assert.equal(isSafeVocabTerm("周明远老师"), true);
  assert.equal(isSafeVocabTerm("星图桌宠"), true);
  assert.equal(isSafeVocabTerm("Live2D"), true);

  assert.equal(isSafeVocabTerm("统计"), false, "两字中文太短不免上下文直换");
  assert.equal(isSafeVocabTerm("302"), false, "纯数字不收");
  assert.equal(isSafeVocabTerm("明天下午去"), false, "含时间和口语虚词不收");
  assert.equal(isSafeVocabTerm("把表格发给"), false, "含虚词不收");

  const vocab = buildPersonalVocab({
    courses: [
      { course: "计量经济学（周二晚）", teacher: "周明远" },
      { course: "药物化学实验", teacher: "林海教授" },
      { course: "体育", teacher: "王" },
    ],
    goals: [
      { statement: "在推进「星图桌宠」" },
      { statement: "在追「全国大学生天文赛」" },
    ],
    confirmedTitles: [
      "调试 Stata 回归脚本",
      "交 Stata 实证结果",
      "交「青年学者论坛」海报",
      "一次性孤立词 AlphaOne 不收",
    ],
  });
  const names = vocab.map((v) => v.alias);
  assert.ok(names.includes("计量经济学"));
  assert.ok(names.includes("周明远"));
  assert.ok(names.includes("周明远老师"));
  assert.ok(names.includes("林海老师"));
  assert.ok(names.includes("星图桌宠"));
  assert.ok(names.includes("青年学者论坛"));
  assert.ok(names.includes("Stata"), "跨两条重复出现的英文工具名收进词表");
  assert.ok(!names.includes("体育"), "两字课名不收");
  assert.ok(!names.includes("王老师"), "单字姓+老师不收，防撞口语");
  assert.ok(!names.includes("AlphaOne"), "只出现一次的裸英文词不收");
});

test("🎧 随身听转写前移校准：先过纠错表，再按同音换回课程名 / 老师名 / 项目名，且人名优先不乱撞", () => {
  const fixes = [{ wrong: "思塔塔", right: "Stata" }];
  const vocab = buildPersonalVocab({
    courses: [{ course: "计量经济学", teacher: "周明远" }],
    goals: [{ statement: "在推进「星图桌宠」" }],
    confirmedTitles: [],
  });
  const ownerAndPeople = [{ alias: "陈志远" }];
  const polish = (raw: string) => unifyNames(applyAsrFixes(raw, fixes), [...ownerAndPeople, ...vocab]).text;

  assert.equal(
    polish("下周二交纪量经济学作业给周明园老师，还要测一下星途桌宠和思塔塔"),
    "下周二交计量经济学作业给周明远老师，还要测一下星图桌宠和Stata",
  );
  assert.equal(polish("大家都很老实，今天去支援一下"), "大家都很老实，今天去支援一下");
});
