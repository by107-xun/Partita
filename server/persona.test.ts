import assert from "node:assert/strict";
import { test } from "node:test";
import { SPOKEN_MAX, isCleanStyleSample, oneBreath, personaForPrompt } from "./persona";

test("★ 本来就短的一句原样留着，一个字不动", () => {
  assert.equal(oneBreath("弄好啦，文件写在 E:\agent_test 里了。"), "弄好啦，文件写在 E:\agent_test 里了。");
  assert.equal(oneBreath(""), "");
});

test("★★ 长了要切在【句子边界】上，不许拦腰砍断", () => {
  const long = "我先看了那个文件夹，里面是空的。然后写了个 bat 文件进去，编码用的是默认的那一套。"
    + "接着我又回头读了一遍，确认内容对得上。最后跑了一下自检，四项全过。";
  const said = oneBreath(long);
  assert.ok(said.length <= SPOKEN_MAX, `念出来的不该超过 ${SPOKEN_MAX} 字，实际 ${said.length}`);
  assert.match(said, /[。！？，]$/, "得停在一个标点上，不能停在半个词中间");
  assert.ok(long.startsWith(said), "切出来的必须是原话的开头，不许改字");
});

test("★ 一整段没有标点也不能硬砍到没头没尾 —— 加个省略号说明还有下文", () => {
  const said = oneBreath("啊".repeat(200));
  assert.ok(said.length <= SPOKEN_MAX + 1, "省略号那一个字符不算超");
  assert.match(said, /…$/);
});

test("★ 边界太靠前就别切在那儿 —— 只剩几个字等于什么都没说", () => {
  const said = oneBreath(`好，${"这件事我从头到尾捋了一遍确认没有别的问题".repeat(4)}`);
  assert.ok(said.length > 12, `切得只剩 ${said.length} 个字，那句话就废了`);
});

test("🧹 语气样本过滤器：拦截括号舞台动作、赛博套话、双破折号与客服 AI 腔，放行自然人话", () => {
  assert.equal(isCleanStyleSample("（托腮）欸，我刚在数据流里翻到半截。"), false);
  assert.equal(isCleanStyleSample("(点头) 记好了，就一条。"), false);
  assert.equal(isCleanStyleSample("我刚在赛博空间里逛了一圈。"), false);
  assert.equal(isCleanStyleSample("昨晚做了个电子梦，差点笑醒。"), false);
  assert.equal(isCleanStyleSample("试了，还是断——刚才那趟又没起来。"), false);
  assert.equal(isCleanStyleSample("好的呢，随时告诉我，记得劳逸结合哦！"), false);
  assert.equal(isCleanStyleSample("又熬太晚了吧，先歇十分钟别硬撑。"), true);
  assert.equal(isCleanStyleSample("第一个看着省事多了（毕竟少改一半代码）。"), true);
  assert.equal(isCleanStyleSample("行啊，这回真让你跑通了"), true);
});

test("🧬 默认系统人格包含去 AI 味、禁括号动作、禁双破折号与自然口语约束", () => {
  const prompt = personaForPrompt("测试宠");
  assert.match(prompt, /严禁括号动作描写/);
  assert.match(prompt, /双破折号/);
  assert.match(prompt, /口语示范/);
  assert.doesNotMatch(prompt, /在数据流里发呆/);
});
