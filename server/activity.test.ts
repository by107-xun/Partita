import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ACTIVITY_KEYS, MEDIA_ACTIVITIES, isActivity, normalizeActivity } from "../shared/activity";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(HERE, f), "utf8");

test("★ 认不出就是空串——绝不硬塞一个最像的", () => {
  assert.equal(normalizeActivity(""), "");
  assert.equal(normalizeActivity("在发呆"), "", "表外的词一律当没说，硬归一类会让它开口说错话");
  assert.equal(normalizeActivity("不确定"), "");
});

test("宽进严出：模型吃掉斜杠、带上标点都要认得出来", () => {
  assert.equal(normalizeActivity("看文档办公"), "看文档/办公");
  assert.equal(normalizeActivity("写代码。"), "写代码");
  assert.equal(normalizeActivity("  搞创作/设计 "), "搞创作/设计");
});

test("isActivity 只认正规写法", () => {
  assert.equal(isActivity("写代码"), true);
  assert.equal(isActivity("看文档办公"), false, "少个斜杠就不是正规写法，那种归一化的活儿交给 normalizeActivity");
});

test("不动键鼠也还在进行的那几类，必须真在词表里", () => {
  for (const m of MEDIA_ACTIVITIES) assert.ok(isActivity(m), `${m} 不在词表里，屏幕时间的放宽规则会永远命中不了`);
});

test("★ 关键词表吐出来的每个词，都必须在真源里", () => {
  const src = read("envAwareness.ts");
  const fn = src.slice(src.indexOf("function classifyActivity"), src.indexOf("// 🧩 #13 覆盖率"));
  assert.ok(fn.length > 500, "没截到 classifyActivity，测试本身失效了");
  const returned = [...fn.matchAll(/return "([^"]+)"/g)].map((m) => m[1]).filter(Boolean);
  assert.ok(returned.length >= 8, `只扫到 ${returned.length} 个返回值，扫法可能失效了`);
  for (const r of returned) {
    assert.ok(isActivity(r), `关键词表会返回「${r}」，但词表里没有——` +
      `这种漂移不报错，只会让桌宠把同一件事当成两件`);
  }
});

test("★ 别再出现第二份手抄的词表", () => {
  for (const f of ["index.ts", "envAwareness.ts", "screentime.ts", "vision.ts"]) {
    const src = read(f);
    for (const line of src.split("\n")) {
      if (line.trimStart().startsWith("//") || line.trimStart().startsWith("*")) continue;
      const hits = ACTIVITY_KEYS.filter((k) => line.includes(`"${k}"`)).length;
      assert.ok(hits < 3, `${f} 里有一行看着像手抄的词表，改成从 shared/activity.ts 派生：\n  ${line.trim().slice(0, 120)}`);
    }
  }
});

test("★ 本机识图要把 activity 锁进闭集——靠提示词叮嘱是叮嘱不住的", () => {
  const src = read("vision.ts");
  assert.match(src, /enum:\s*\[\.\.\.ACTIVITY_KEYS/, "enum 得从真源展开，别另写一串");
  assert.match(src, /format: brief \? LOCAL_BRIEF_FORMAT : LOCAL_FORMAT/,
    "实测过：不约束的话 2B 模型会写坏 JSON，一坏就整次分析抛异常");
  const at = src.indexOf("const LOCAL_BRIEF_FORMAT");
  const briefSchema = src.slice(at, src.indexOf("} as const;", at));
  assert.ok(at >= 0 && briefSchema.length > 0);
  assert.doesNotMatch(briefSchema, /activity/, "「只看一眼」不要类别 —— 要了又不锁闭集，就是放它编");
});
