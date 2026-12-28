import assert from "node:assert/strict";
import { test } from "node:test";
import { canProduceFile, petCanLines, petCanList, petCantDo, petCanShort } from "./petCan";
import { ROUTE_CAPABILITIES } from "../router/capabilities";
import { TOOLS, TOOL_BRIEF } from "../dshTools.mjs";

test("🧰 能做什么是拼出来的：能力表里写了 offer 的每一样都在，手上的桌宠工具（含转写）也在", () => {
  const lines = petCanLines();
  for (const c of ROUTE_CAPABILITIES.filter((x) => x.offer)) assert.ok(lines.includes(c.offer!), c.cap);
  assert.ok(lines.some((l) => l.includes("转成文字稿")), "转写在里面");
  assert.ok(lines.some((l) => /电脑上能做的几乎都能做/.test(l)), "dsh 那一行");
  assert.match(petCanList(), /^· /);
  assert.match(petCanShort(), /转成文字稿/);
});

test("🧰 没开的不列（比如读微信关着）", () => {
  const lines = petCanLines({ wechat_read: false });
  assert.ok(!lines.some((l) => l.startsWith("读他的微信")));
  assert.ok(lines.some((l) => l.startsWith("上网查")));
});

test("🧰 每样桌宠工具都有一句短话（加了工具忘了写，这里就红）", () => {
  for (const t of TOOLS) assert.ok(TOOL_BRIEF[t.name], t.name);
  assert.deepEqual(Object.keys(TOOL_BRIEF).sort(), TOOLS.map((t) => t.name).sort());
});

test("🧰 它做不了的：替他发出去 / 交上去 / 付钱 / 登录，整件只是提醒；拟稿、整理带提醒的不算", () => {
  assert.ok(petCantDo("在读书会群里发布艾特全体的通知"));
  assert.ok(petCantDo("帮他把报名表提交到系统"));
  assert.ok(petCantDo("提醒他周三去取快递"));
  assert.equal(petCantDo("起草一条报名用的私聊消息"), "");
  assert.equal(petCantDo("整理活动须知并提醒截止时间"), "");
  assert.equal(petCantDo("查一下报销要哪些材料"), "");
});

test("📁 要交的东西它做得出来吗：文档表格演示稿代码能，视频照片实物签字不能", () => {
  for (const f of ["PPT", "Word", "Excel", "表格", "代码"]) assert.ok(canProduceFile(f), f);
  for (const f of ["视频", "竖版视频", "照片", "纸质签字版", "实物", "用印件", ""]) assert.equal(canProduceFile(f), false, f);
});

test("🏃 纯线下跑腿（盖章 / 贴公示栏 / 拿纸质件拍照）：拦伪帮办，但允许真正需要电脑改文档的前置准备", async () => {
  const { isSubstantiveOfflineErrand, offlineErrandOfferBlocked } = await import("./petCan");
  const quote = "我办公桌上有份活动公告，用印单已经写好了，麻烦拿着去305盖个章，再贴到一楼公告栏用磁吸贴好并拍照发我";
  const use = "把办公桌上的活动公告拿去305盖章，再贴到一楼公告栏并拍照发给王老师";
  assert.equal(isSubstantiveOfflineErrand("去305盖章并贴一楼公告栏", quote), true);
  assert.equal(isSubstantiveOfflineErrand("去 512 找阿木", "你来 512 吧"), false, "当场碰头不算实质线下事务");

  assert.ok(petCantDo("把活动公告拿去305盖章并贴到一楼公告栏"));
  assert.ok(
    offlineErrandOfferBlocked(
      { ask: "要我先去查公告和用印单在哪吗？", task: "翻微信聊天记录找王老师发的公告和用印单消息与文件，确认位置后整理成一份说明" },
      use,
      quote,
    ),
    "不能把纯线下盖章+贴公示栏硬包装成翻聊天查位置当帮办",
  );
  assert.equal(
    offlineErrandOfferBlocked(
      { ask: "要我先帮你修改申请表的编号和落款吗？", task: "修改电子版申请表中的编号和落款，方便后续打印盖章" },
      "修改电子版申请表编号和落款后再打印盖章",
      "王老师：你先把电子版申请表编号和落款改一下再打印盖章",
    ),
    "",
  );
});
