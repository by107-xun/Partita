import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeWinPaths, parseJudgeJson } from "./parseJudgeJson";

test("★★★ 真机那一条：E:\\test 不许变成制表符", () => {
  const raw = '{"do":"lack","want":"在 E:\\test 里写 hello"}';
  assert.ok(String(JSON.parse(raw).want).includes("\t"), "老写法就是这么坏的");
  const fixed = parseJudgeJson<{ want: string }>(raw);
  assert.equal(fixed.want, "在 E:\\test 里写 hello");
  assert.ok(!fixed.want.includes("\t"), "不许有制表符");
});

test("★★ 其它会被吃掉的开头：\\n \\r \\b \\f \\v 一样得救回来", () => {
  for (const name of ["new", "run", "bin", "font", "var"]) {
    const raw = `{"p":"D:\\${name}\\a.txt"}`;
    assert.equal(parseJudgeJson<{ p: string }>(raw).p, `D:\\${name}\\a.txt`, name);
  }
});

test("★★★ 已经转对了的，绝不许再翻一倍", () => {
  const raw = '{"p":"E:\\\\agent_test\\\\a.md"}';
  assert.equal(parseJudgeJson<{ p: string }>(raw).p, "E:\\agent_test\\a.md");
});

test("★★ 同一句里混着好几条路径", () => {
  const raw = '{"p":"把 E:\\test\\a.md 挪到 D:\\new\\b.md"}';
  assert.equal(parseJudgeJson<{ p: string }>(raw).p, "把 E:\\test\\a.md 挪到 D:\\new\\b.md");
});

test("★ 没有路径的 JSON 一个字都别动", () => {
  assert.deepEqual(parseJudgeJson('{"do":"yes"}'), { do: "yes" });
  assert.equal(parseJudgeJson<{ s: string }>('{"s":"a\\tb"}').s, "a\tb");
  assert.equal(parseJudgeJson<{ s: string }>('{"s":"行1\\n行2"}').s, "行1\n行2");
});

test("★ 只补【路径那一段】，句子里别的反斜杠不碰", () => {
  const before = '{"s":"正则是 \\\\d+ 那种"}';
  assert.equal(parseJudgeJson<{ s: string }>(before).s, "正则是 \\d+ 那种");
});

test("★★ 补完仍然解析不了 → 原样再试一次，两次都不行才抛（各判断器自己 fail closed）", () => {
  assert.throws(() => parseJudgeJson("这不是 JSON"));
  assert.deepEqual(parseJudgeJson('{"ok":true}'), { ok: true });
});

test("★ escapeWinPaths 只动文本，不解析", () => {
  assert.equal(escapeWinPaths('"E:\\test"'), '"E:\\\\test"');
  assert.equal(escapeWinPaths('"没有路径"'), '"没有路径"');
});
