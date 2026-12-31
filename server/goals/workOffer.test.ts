import assert from "node:assert/strict";
import { test } from "node:test";
import { offerBrief, offerSafe, parseOffer } from "./workOffer";

test("🙋 提议只许新做出来的东西：碰他已有文件 / 装卸 / 发出去 / 花钱的，代码直接挡掉", () => {
  assert.equal(offerSafe({ ask: "要不要我先查查这本书的资料？", task: "上网查这本书的作者和主要观点，整理成一份笔记放工作目录" }), true);
  assert.equal(offerSafe({ ask: "要不要我帮你把报告改一下？", task: "修改他的报告" }), false);
  assert.equal(offerSafe({ ask: "要不要我把旧文件清理掉？", task: "删掉桌面上的旧文件" }), false);
  assert.equal(offerSafe({ ask: "要不要我先装个插件？", task: "安装一个浏览器插件" }), false);
  assert.equal(offerSafe({ ask: "要不要我替你回个消息？", task: "回复群里的消息" }), false);
  assert.equal(offerSafe({ ask: "要我查资料", task: "查资料整理成文档" }), false, "不是问句不算提议");
});

test("🙋 放宽后（2026-10-17）：从他的微信 / 电脑里找材料、汇总成新文档可以提；替他转发出去照样挡", () => {
  assert.equal(offerSafe({ ask: "要我把阿强发的报销单找出来吗？", task: "从微信聊天记录和转发的聊天记录里找阿强发的报销单，整理成一份新清单" }), true);
  assert.equal(offerSafe({ ask: "要我在电脑里找找那份合同吗？", task: "在他电脑里找项目合同（只看不改），把名单上的人列成一份新文档" }), true);
  assert.equal(offerSafe({ ask: "要我把这份表转发给他吗？", task: "把表格转发给阿强" }), false);
  assert.equal(offerSafe({ ask: "要我帮你转发到群里吗？", task: "帮他转发到群里" }), false);
});

test("模型输出 → 提议：JSON 坏了 / 想不出来 / 不安全都是 null", () => {
  assert.deepEqual(parseOffer('{"ask":"要不要我先查查这本书的资料？","task":"查这本书的资料整理成一份笔记"}'),
    { ask: "要不要我先查查这本书的资料？", task: "查这本书的资料整理成一份笔记" });
  assert.equal(parseOffer('{"ask":"","task":""}'), null);
  assert.equal(parseOffer("我觉得可以帮他查资料"), null);
  assert.equal(parseOffer('{"ask":"要不要我把报告提交了？","task":"提交报告"}'), null);
});

test("点头之后的任务书：第一行带它问的原话和他答的原话，不改写", () => {
  const b = offerBrief({ ask: "要不要我先查查这本书的资料？", task: "查这本书的资料整理成一份笔记" }, "好啊");
  assert.equal(b.want, "查这本书的资料整理成一份笔记");
  assert.match(b.said, /要不要我先查查这本书的资料？/);
  assert.match(b.said, /好啊/);
});

test("点头时他说的整句都带上（带着长路径也不截）", () => {
  const reply = "好，放到 E:/某个很长的目录名/再长一点的子目录/还要再长一点/最后一层 里";
  const b = offerBrief({ ask: "要不要我先查查资料？", task: "查资料整理成笔记" }, reply);
  assert.ok(b.said.includes(reply));
});

test("🔎 快查的提议：task 带标记、取得回搜索词；整理成文档那件不带标记", async () => {
  const { QUICK_MARK, quickQuery, quickTask, quickToDoc } = await import("./workOffer");
  const t = quickTask("某规范 实验室条款");
  assert.ok(t.startsWith(QUICK_MARK));
  assert.equal(quickQuery(t), "某规范 实验室条款");
  assert.equal(quickQuery("上网查某规范，整理成一份新文档放到工作目录"), "", "不是快查");
  assert.equal(quickQuery(quickToDoc("某规范")), "", "要文档那件交给 dsh");
  assert.ok(offerSafe({ ask: "要我查查某规范吗？", task: t }));
});

test("🙋 控制台点去办时替他说的那句带上是哪件事：连派几件不会变成同一句话说几遍（事情是编的）", async () => {
  const { nodText } = await import("./workOffer");
  assert.equal(nodText("要我先整理读书会书单吗？"), "好，整理读书会书单吧");
  assert.equal(nodText("要我帮你查一下报名表吗？"), "好，查一下报名表吧");
  assert.notEqual(nodText("要我先做甲吗？"), nodText("要我先做乙吗？"));
  assert.equal(nodText(""), "好，去办吧");
});

test("🙋 RISKY 词表：发她 / 发他 / 发过去 / 发出去照样挡，找别人发来的材料不误伤（2026-11-20）", () => {
  assert.equal(offerSafe({ ask: "要我把资料发她吗？", task: "把星图资料发她" }), false);
  assert.equal(offerSafe({ ask: "要我把文件发他吗？", task: "把文档发他" }), false);
  assert.equal(offerSafe({ ask: "要我帮你把表发过去吗？", task: "把整理好的表发出去" }), false);
  assert.equal(offerSafe({ ask: "要我找他发来的那份提纲吗？", task: "从微信聊天里找他发来的提纲整理成文档" }), true);
});

test("🛡 帮办安全红线：直接「补进/填进/写进」已有 PPT/文档/问卷一律拦下，只整理成新文档允许", () => {
  assert.equal(
    offerSafe({
      ask: "要我从微信里找组员的学号姓名吗？",
      task: "翻你的微信聊天记录找出组员学号和姓名，整理成一份名单文档给你，再把名单补进你的PPT。",
    }),
    false,
    "即使前一句提到整理成名单文档，后面写着补进你的PPT仍必须拦截",
  );
  assert.equal(
    offerSafe({
      ask: "要我把表格数据填进原报告吗？",
      task: "把整理好的数据填进原Word报告里",
    }),
    false,
  );
  assert.equal(
    offerSafe({
      ask: "要我从微信里找组员的学号姓名整理成清单吗？",
      task: "翻微信聊天记录找出组员发过的学号和姓名，整理成一份新名单文档放到工作目录",
    }),
    true,
  );
});

test("🙋 长度上限放宽：40~60 字具体中文问法与 90~180 字完整任务描述不再被静默拦截，安全红线仍生效", async () => {
  const { offerSafeReason } = await import("./workOffer");
  const richOffer = {
    ask: "「下周四 13:30 公共政策专题汇报」要我先帮你检索最新数据并准备 PPT 与讲稿初稿吗？",
    task: "结合聊天记录和电脑里的课程资料，先检索近三年的公开政策与行业统计数据，整理核心论点框架并起草汇报 PPT 与讲稿初稿放到任务目录（只产出文件，不替他发送）",
  };
  assert.equal(offerSafeReason(richOffer), "");
  assert.equal(offerSafe(richOffer), true);
  assert.notEqual(offerSafeReason({ ask: "a".repeat(70) + "？", task: "整理成一份新文档放到工作目录" }), "");
});

test("🛡️ 安全闸门去误杀：医保支付机制等学术词与纯查/转写/整理放行，真付钱与真外发仍拦截", async () => {
  const { offerSafeReason } = await import("./workOffer");
  assert.equal(
    offerSafeReason({
      ask: "要我先帮你整理这段会议录音，提取德国和日本医保支付机制的要点吗？",
      task: "根据会议录音整理德国和日本医保支付机制与支付方式改革的核心要点，生成笔记文档",
    }),
    "",
  );
  assert.equal(
    offerSafeReason({
      ask: "要我帮你查微信里有没有发过文件给林同学吗？",
      task: "翻微信记录确认之前有没有发过文件给他，把结果告诉主人",
    }),
    "",
  );
  assert.equal(
    offerSafeReason({
      ask: "周同学发来的语音没转成文字，要我帮你把这几条语音转成文字稿吗？",
      task: "找到周同学发来的几条语音并转成文字稿放到任务目录，不替他发送",
    }),
    "",
  );
  assert.equal(
    offerSafeReason({
      ask: "要我先帮你查一下公共政策评估课底到底交不交作业吗？",
      task: "从课程群聊天记录里核对课底要不要提交作业以及截止要求",
    }),
    "",
  );
  assert.notEqual(
    offerSafeReason({ ask: "要我帮你支付这笔电费账单吗？", task: "扫码支付电费账单" }),
    "",
    "真实付款支付必须拦截",
  );
  assert.notEqual(
    offerSafeReason({ ask: "要我帮你把文件发给张同学吗？", task: "把整理好的文件发送给张同学" }),
    "",
    "真实外发必须拦截",
  );
});
