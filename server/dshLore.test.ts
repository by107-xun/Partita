import assert from "node:assert/strict";
import { test } from "node:test";
import { capsForTask, dshCap, runCap, runTags } from "./dshLore";

test("★★★ 那个场景走通：写 bat 的经验，下次做 bat 时找得回来", () => {
  const cap = runCap({
    paths: ["E:\\agent_test\\hi.bat"],
    commands: ['Set-Content -Path E:\\agent_test\\hi.bat -Encoding UTF8'],
  });
  assert.equal(cap, "builtin:dsh#.bat", "最具体的那个主题当桶名");

  const caps = capsForTask("帮我写个 bat 放桌面");
  assert.ok(caps.includes("builtin:dsh#.bat"), `翻得到 bat 那个桶，实际：${caps}`);
});

test("★★★ 而且【翻不到】不相干的那些 —— 这才是分桶的意义", () => {
  const caps = capsForTask("帮我写个 bat 放桌面");
  assert.ok(!caps.includes("builtin:dsh#curl"), "curl 的经验不该进候选");
  assert.ok(!caps.includes("builtin:dsh#winget"), "装东西的经验也不该");
  assert.ok(caps.includes("builtin:dsh"));
});

test("★★ 标签从【真动过什么】来，不是从话里判的", () => {
  assert.deepEqual(runTags({ paths: ["E:\\a\\x.bat"] }), [".bat"]);
  assert.deepEqual(runTags({ commands: ["curl -o a.zip https://x"] }), ["curl"]);
  assert.deepEqual(
    runTags({ paths: ["E:\\a\\x.md"], commands: ["curl -o x.md https://x"] }),
    [".md", "curl"],
  );
  assert.deepEqual(runTags({}), [], "什么都没动就没有主题");
});

test("★★ 编码那类横切的坑单独一个标签 —— 谁都可能撞上", () => {
  assert.ok(runTags({ commands: ["Set-Content a.txt -Encoding ansi"] }).includes("encoding"));
  assert.ok(runTags({ commands: ["chcp 65001"] }).includes("encoding"));
  const t = runTags({ paths: ["E:\\a\\x.bat"], commands: ["Set-Content -Encoding utf8"] });
  assert.equal(t[0], ".bat");
  assert.ok(t.includes("encoding"));
});

test("★ 只挑一个桶写 —— 散成几条的话 hits 也跟着散了", () => {
  const cap = runCap({ paths: ["E:\\a\\x.bat"], commands: ["curl -o x https://y", "chcp 65001"] });
  assert.equal(cap, "builtin:dsh#.bat");
});

test("★ 什么主题都认不出来 → 退回总桶，别丢掉", () => {
  assert.equal(runCap({}), "builtin:dsh");
  assert.equal(dshCap(), "builtin:dsh");
});

test("★★ 任务书里带路径的，扩展名照样认得出", () => {
  const caps = capsForTask("把 E:\\agent_test\\readme.md 改一下");
  assert.ok(caps.includes("builtin:dsh#.md"));
  assert.ok(!caps.includes("builtin:dsh#.bat"));
});

test("★ 别把随便一个词当扩展名 —— 只认表里那些", () => {
  const caps = capsForTask("帮我看看这个东西怎么回事");
  assert.deepEqual(caps, ["builtin:dsh"], `不该认出主题，实际：${caps}`);
});

test("★★★ 「下载」要翻得到 curl 那个桶", () => {
  const caps = capsForTask("把安装包下到 E:\\agent_test");
  assert.ok(caps.includes("builtin:dsh#curl"), `实际：${caps}`);
  assert.ok(!caps.includes("builtin:dsh#winget"), "别把装东西的经验拽进来");
});

test("★★★ 「装个 X」要翻得到 winget 那个桶", () => {
  const caps = capsForTask("帮我装个 zcode");
  assert.ok(caps.includes("builtin:dsh#winget"), `实际：${caps}`);
  assert.ok(!caps.includes("builtin:dsh#curl"), "别把下载的经验拽进来");
});

test("★★ 不是这类事的，一个都别拽 —— fetchKind 的兜底档会一律返回 install", () => {
  assert.deepEqual(capsForTask("今天天气怎么样"), ["builtin:dsh"]);
  assert.deepEqual(capsForTask("帮我看看这个东西怎么回事"), ["builtin:dsh"]);
});
