import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chatEvidence, closeObservedForTest, initObserved, recordObserved } from "../observed/store";
import { chatLabelOf, directInfoSubmissionLine, matchCrossChatOwnDone, offerDoneSince, ownDoneLine, pastRecapInChat, pastRecapSince, sentAndAckedDetail, sentAndAckedSince } from "./ownDone";

test("✔ 他在同一批里说办完了：认得出（紧跟着回的，或者说的是同一件事）", () => {
  const lines = ["阿杰：报名表周五截止", "我（主人自己）：好的，已经提交了"];
  assert.equal(ownDoneLine("周五前交报名表", "报名表周五截止", lines), "好的，已经提交了", "紧跟着回的");
  const later = ["阿杰：报名表周五截止", "阿杰：今晚吃啥", "阿杰：去食堂吗", "我（主人自己）：报名表交了"];
  assert.equal(ownDoneLine("周五前交报名表", "报名表周五截止", later), "报名表交了", "隔得远但说的是同一件事");
});

test("✔ 不算办完：别人说的、否定的、在问的、别的事、当初那句本身", () => {
  const q = "报名表周五截止";
  const w = "周五前交报名表";
  assert.equal(ownDoneLine(w, q, ["阿杰：报名表周五截止", "小林：我已经提交了"]), "", "别人交的不算");
  assert.equal(ownDoneLine(w, q, ["阿杰：报名表周五截止", "我（主人自己）：还没交了"]), "", "否定");
  assert.equal(ownDoneLine(w, q, ["阿杰：报名表周五截止", "我（主人自己）：你交了吗"]), "", "在问");
  assert.equal(ownDoneLine(w, q, ["阿杰：报名表周五截止", "阿杰：吃饭吗", "阿杰：去哪", "我（主人自己）：快递寄了，论文改完了"]), "", "别的事");
  assert.equal(ownDoneLine("把稿子发给阿杰", "我（主人自己）：稿子发过去了", ["我（主人自己）：稿子发过去了"]), "", "当初那句不能当凭据");
});

test("✔ 聊天来源 → 见闻库里的名字", () => {
  assert.equal(chatLabelOf("微信·阿杰"), "阿杰");
  assert.equal(chatLabelOf("微信群「读书会」"), "读书会");
  assert.equal(chatLabelOf("手机截图"), "");
});

test("✔ 只发文件不算他说办完：可能是草稿；文件名里的字也不算", () => {
  const q = "周五交海报的PPT";
  const w = "做海报PPT";
  assert.equal(ownDoneLine(w, q, ["阿杰：周五交海报的PPT", "我（主人自己） 发来文件：海报PPT已完成版.pptx"]), "", "紧跟着发文件");
  assert.equal(ownDoneLine(w, q, ["阿杰：周五交海报的PPT", "我（主人自己） 发了图片：海报已做好"]), "");
  assert.equal(ownDoneLine(w, q, ["阿杰：周五交海报的PPT", "我（主人自己）：ppt发你了"]), "ppt发你了", "说了才算");
});

test("✔ 补记那条后面跟着别人的话，不算他说的", () => {
  assert.equal(ownDoneLine("交报名表", "", ["我（主人自己）：看看（当时前后在说：阿杰：报名表交了）"]), "");
});

test("★★ 点「去办」之前：查他在那个聊天里说过办完没有（2026-11-04）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-owndone-"));
  closeObservedForTest();
  assert.ok(initObserved(path.join(dir, "observed.db")));
  const t0 = Date.now() - 3600_000;
  const say = (label: string, line: string, at: number) => recordObserved({ channel: "chat", points: [line], sourceLabel: label, doing: `微信·${label}`, fromMs: at, toMs: at, groupId: `wx:${label}:${at}` });
  say("阿杰", "阿杰：周五交海报的ppt", t0);
  say("阿杰", "我（主人自己）：ppt发你了", t0 + 60_000);
  say("小林", "小林：周五交海报的ppt", t0);
  say("小林", "我（主人自己） 发来文件：海报.pptx", t0 + 60_000);
  const offer = (from: string) => ({ from, ask: "要我先帮你起草「海报PPT」吗？", task: "起草「周五交海报的PPT」，要交的是PPT", at: t0, deliver: { todo: "周五交海报的PPT" } });
  try {
    assert.deepEqual(offerDoneSince(offer("微信·阿杰")), { chat: "阿杰", line: "ppt发你了" });
    assert.equal(offerDoneSince(offer("微信·小林")), null, "只发了文件，照常办");
    assert.equal(offerDoneSince(offer("会议·某软件")), null, "不是微信来的不查");
    say("小周", "小周：周五交海报的ppt", t0);
    say("小周", "我（主人自己）：收到", t0 + 60_000);
    say("小周", "我（主人自己）：收到，ppt已提交", t0 + 61_000);
    assert.equal(chatEvidence("小周", t0 - 1000, Date.now()).length, 3, "原话一句不少");
    assert.deepEqual(offerDoneSince(offer("微信·小周")), { chat: "小周", line: "收到，ppt已提交" });
  } finally { closeObservedForTest(); }
});

test("✔ 上下文消除（2026-11-23）：导入完毕词表、发文件+回收到闭环、改稿重置、以及过去式复述不误当新待办", async () => {
  assert.equal(ownDoneLine("录入实训名单", "明天下午新课开第二轮", ["周老师：明天下午新课开第二轮", "我（主人自己）：好的，导入完毕，账号不变"]), "好的，导入完毕，账号不变");
  assert.equal(ownDoneLine("录入实训名单", "明天下午新课开第二轮", ["周老师：明天下午新课开第二轮", "我（主人自己）：还没导入完毕"]), "");

  const fileFlow = [
    "师姐：好的尽快哈，周日前结果给对方",
    "我（主人自己）：好的，拿到电脑就发",
    "我（主人自己） 发来文件：观测基线_补充.csv",
    "我（主人自己）：刚拿到电脑发您了",
    "师姐：收到",
  ];
  assert.deepEqual(sentAndAckedDetail("好的尽快哈，周日前结果给对方", fileFlow, { requireQuote: true }), { file: "观测基线_补充.csv", ack: "收到" });
  assert.equal(sentAndAckedDetail("好的尽快哈，周日前结果给对方", fileFlow.slice(0, 4), { requireQuote: true }), null, "只发文件没回收到不算");
  const revised = [
    ...fileFlow.slice(0, 3),
    "师姐：这里小数位还要改一下",
    "师姐：好的",
  ];
  assert.equal(sentAndAckedDetail("好的尽快哈，周日前结果给对方", revised, { requireQuote: true }), null, "提了修改后旧文件不算完结");
  const revisedOk = [
    ...revised,
    "我（主人自己） 发来文件：观测基线_补充_v2.csv",
    "师姐：收到了，谢谢",
  ];
  assert.deepEqual(sentAndAckedDetail("好的尽快哈，周日前结果给对方", revisedOk, { requireQuote: true }), { file: "观测基线_补充_v2.csv", ack: "收到了，谢谢" });

  const recapLines = [
    "周老师：明天下午实训课重新起头开第二轮",
    "我（主人自己）：需要重新录入名单吗",
    "周老师：名单不用重录",
    "我（主人自己）：好的，导入完毕，账号保持一致",
    "周老师：🙆",
    "我（主人自己）：老师说到这周四下午课点名了",
    "周老师：那昨晚你们做啥了",
    "我（主人自己）：答案是按要求去听会，晚上录入实训班级",
  ];
  const hitRecap = pastRecapInChat("周四下午课点名，需按周老师要求听会并录入实训班级", "老师说到这周四下午课点名了", recapLines);
  assert.ok(hitRecap, "应识别出回答昨晚做啥了 / 此前已导入完毕");

  const freshReassign = [
    "周老师：周报周五前交一下",
    "我（主人自己）：好的，已提交",
    "周老师：收到",
    "周老师：下周五前把新一期周报再发我一份",
  ];
  assert.equal(pastRecapInChat("下周五前交新一期周报", "下周五前把新一期周报再发我一份", freshReassign), null, "别人新派的活绝不能因上周做完而误拦");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-sweep-"));
  const prevData = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = dir;
  closeObservedForTest();
  assert.ok(initObserved(path.join(dir, "observed.db")));
  try {
    const t0 = Date.now() - 48 * 3600_000;
    const say = (label: string, line: string, at: number) =>
      recordObserved({ channel: "chat", points: [line], sourceLabel: label, doing: `微信·${label}`, fromMs: at, toMs: at, groupId: `wx:${label}:${at}` });
    say("师姐A", "师姐A：周日前把结果表发我一下", t0);
    say("师姐A", "我（主人自己） 发来文件：结果表.csv", t0 + 3600_000);
    say("师姐A", "师姐A：收到", t0 + 7200_000);
    say("周老师B", "周老师B：明天实训课开第二轮", t0 - 24 * 3600_000);
    say("周老师B", "我（主人自己）：好的，导入完毕", t0 - 22 * 3600_000);
    say("周老师B", "周老师B：🙆", t0 - 22 * 3600_000 + 1000);
    say("周老师B", "我（主人自己）：周四下午课点名了", t0);
    say("周老师B", "周老师B：那昨晚你们做啥了", t0 + 60_000);
    say("周老师B", "我（主人自己）：晚上去听会并录入实训班级", t0 + 120_000);
    say("陈老师C", "陈老师C：报告PPT回头分享我一下", t0);
    say("陈老师C", "我（主人自己） 发来文件：汇报.pptx", t0 + 3600_000);

    assert.equal(sentAndAckedSince("微信·师姐A", "周日前把结果表发我一下", t0 + 7200_000)?.file, "结果表.csv");
    assert.ok(pastRecapSince("微信·周老师B", "听会并录入实训班级", "周四下午课点名了", t0 + 3600_000));
    assert.equal(sentAndAckedSince("微信·陈老师C", "报告PPT回头分享我一下", t0 + 3600_000), null);

    const { addChatTodoOffer, pendingOffers, sweepResolvedOffers } = await import("../screenrec/offers");
    addChatTodoOffer("微信·师姐A", [{ what: "周日前把结果表发给师姐A", quote: "周日前把结果表发我一下", mine: true }], t0 + 7200_000);
    addChatTodoOffer("微信·周老师B", [{ what: "听会并录入实训班级", quote: "周四下午课点名了", mine: true }], t0 + 3600_000);
    addChatTodoOffer("微信·陈老师C", [{ what: "把汇报PPT分享给陈老师C", quote: "报告PPT回头分享我一下", mine: true }], t0 + 3600_000);
    addChatTodoOffer("微信群「活动组」", [{ what: "明早九点到502冲刺", quote: "明早九点到502冲刺", mine: true }], t0);

    const res = sweepResolvedOffers(Date.now());
    assert.equal(res.dropped, 2, "只消师姐A(发文件+回收到)与周老师B(过去复述/导入完毕)");
    const leftSources = pendingOffers().map((o) => o.source).sort();
    assert.deepEqual(leftSources, ["微信·陈老师C", "微信群「活动组」"], "未回收到与线下任务必须留着不误消");
  } finally {
    closeObservedForTest();
    if (prevData === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = prevData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🪪 直接报送姓名学号 / 手机号 / 邮箱自动认办完，且不误判别人发言、推迟或重文件任务（2026-12-05 回归）", () => {
  const lines = [
    "老周：看下有没有什么问题，然后发下姓名学号",
    "小林：小林 2026041301",
    "小赵：小赵 2026041302",
  ];
  assert.equal(directInfoSubmissionLine("老周要看报告有没有问题并回姓名学号", "看下有没有什么问题，然后发下姓名学号", lines), "", "只有群友发学号绝不算主人办完");

  const withOwner = [...lines, "我（主人自己）：小陈 2026041309"];
  assert.equal(directInfoSubmissionLine("老周要看报告有没有问题并回姓名学号", "看下有没有什么问题，然后发下姓名学号", withOwner), "小陈 2026041309");
  assert.equal(ownDoneLine("老周要看报告有没有问题并回姓名学号", "看下有没有什么问题，然后发下姓名学号", withOwner), "小陈 2026041309");

  assert.equal(directInfoSubmissionLine("发下姓名学号", "发下姓名学号", ["我（主人自己）：第3页有点问题，改完再发 2026041309"]), "");
  assert.equal(directInfoSubmissionLine("发下姓名学号", "发下姓名学号", ["我（主人自己）：学号是 2026041309 吗？"]), "");

  assert.equal(directInfoSubmissionLine("周五前提交年度报告并附学号", "把年度报告交一下附学号", withOwner), "");

  assert.equal(directInfoSubmissionLine("把手机号发群里登记", "大家发一下手机号", ["我（主人自己）：小陈 13800138000"]), "小陈 13800138000");
  assert.equal(directInfoSubmissionLine("回复一下收件邮箱", "请发下邮箱", ["我（主人自己）：demo@example.com"]), "demo@example.com");
});

test("✍️ 短动作完成语（签好了 / 签了 / 投完了 / 盖好了）跨多句认出办完，不误碰同聊天别的事与否定/未来说法（2026-12-07 回归）", () => {
  const lines = [
    "小林：晚上的课你去吗",
    "我（主人自己）：应该会过去的",
    "小林：能麻烦你帮我签个到吗",
    "我（主人自己）：OK",
    "小林：如果有什么事，能麻烦你和我说一声吗",
    "我（主人自己）：OK",
    "我（主人自己）：没啥麻不麻烦的",
    "我（主人自己）：签好了",
  ];
  assert.equal(ownDoneLine("帮小林晚上上课签到", "能麻烦你帮我签个到吗", lines), "签好了");
  assert.equal(ownDoneLine("晚上课有事跟小林说一声", "如果有什么事，能麻烦你和我说一声吗", lines), "", "签好了绝不误销『有事说一声』");
  assert.equal(ownDoneLine("帮阿杰代签", "你能不能帮签了", ["阿杰：你能不能帮签了", "我（主人自己）：签了"]), "签了");
  assert.equal(ownDoneLine("帮小林晚上上课签到", "能麻烦你帮我签个到吗", [...lines.slice(0, -1), "我（主人自己）：还没签呢"]), "");
  assert.equal(ownDoneLine("帮小林晚上上课签到", "能麻烦你帮我签个到吗", [...lines.slice(0, -1), "我（主人自己）：待会签"]), "");
  assert.equal(ownDoneLine("帮小林晚上上课签到", "能麻烦你帮我签个到吗", [...lines.slice(0, -1), "小林：签好了"]), "", "别人说的不算");
});

test("🌐 chatLabelOf 多渠道统一：飞书 / 钉钉 / 企微私聊与群聊均可提取会话名（2026-12-08）", () => {
  assert.equal(chatLabelOf("飞书·小陈"), "小陈");
  assert.equal(chatLabelOf("飞书群「卫星观测组」"), "卫星观测组");
  assert.equal(chatLabelOf("钉钉·老周"), "老周");
  assert.equal(chatLabelOf("企微群「星图研发」"), "星图研发");
  assert.equal(chatLabelOf("QQ邮箱 · partner@example.com"), "");
});

test("带条件的流程和转述他人完成不能作为本人的回执", () => {
  const check = (s: string) => ownDoneLine("寄展板", "寄出展板", ["同伴：寄出展板", "我（主人自己）：" + s]);
  for (const s of ["你寄好了之后再登记", "如果展板寄出了就通知我", "他已经寄了展板", "发票填好了", "等我寄好了再去登记"]) {
    assert.equal(check(s), "", s);
  }
  assert.equal(check("（回复 乙「展板寄好了」）[引用] 麻烦告诉我编码"), "");
  assert.equal(check("（回复 乙「寄出去了吗」）[引用] 已经寄了"), "已经寄了");
  assert.equal(check("我已经寄出展板了"), "我已经寄出展板了");
  assert.equal(check("寄好了"), "寄好了");
  assert.equal(check("寄好了，等我通知再去拿"), "寄好了，等我通知再去拿");
});

test("🔁 随身听/会议延迟建单跨微信回溯：先在微信说「拿了，开始打分 / 我拿了」再出待办时自动识别已办，且绝不误杀无关「拿了手机」（2026-12-15）", () => {
  const what = "未领打分表的组派代表到前面领表并负责打分";
  const quote = "然后我确认一下还有哪个组是没有过来拿那个打分表的，派个代表到前面来一下负责打分然后领一下打分表";

  const hit1 = matchCrossChatOwnDone(what, quote, new Map([
    ["讨论群", [
      "我（主人自己）：我们有人拿表吗",
      "我（主人自己）：拿了，装模作样开始打分",
    ]],
  ]));
  assert.ok(hit1, "应识别微信里「拿了，装模作样开始打分」已完成领打分表");
  assert.equal(hit1?.chat, "讨论群");

  const hit2 = matchCrossChatOwnDone(what, quote, new Map([
    ["讨论群", [
      "我（主人自己）：我们有人拿表吗",
      "同伴：我们组有人拿了吧",
      "我（主人自己）：我拿了",
    ]],
  ]));
  assert.ok(hit2, "应结合紧邻前文「拿表」上下文识别「我拿了」已完成领表");

  const miss = matchCrossChatOwnDone(what, quote, new Map([
    ["闲聊群", [
      "同伴：你手机放桌上了吗",
      "我（主人自己）：我拿了",
    ]],
  ]));
  assert.equal(miss, null, "无关物体的「我拿了」绝不得误杀领打分表待办");
});

test("📍 群聊协同「到达后发定位」结项识别：队友发门口照/楼层+原提问人回 ok 或主人发房间号均判办完，推迟句不误销", () => {
  const what = "到达后发定位给林小阳";
  const quote = "林小阳：你们到了发个定位";

  const done1 = ownDoneLine(what, quote, [
    "林小阳：你们到了发个定位",
    "我（主人自己）：OK",
    "队友乙 发了图片：[图片] 画面：星辰酒店入口与二楼KTV指示牌",
    "队友乙：这里的二楼",
    "林小阳：ok",
    "我（主人自己）：v13",
  ]);
  assert.equal(done1, "v13");

  const done2 = ownDoneLine(what, quote, [
    "林小阳：你们到了发个定位",
    "队友乙：这里的二楼，火锅店旁边",
    "林小阳：ok",
  ]);
  assert.equal(done2, "林小阳：ok");

  const notYet = ownDoneLine(what, quote, [
    "林小阳：你们到了发个定位",
    "我（主人自己）：还没到，一会发",
  ]);
  assert.equal(notYet, "");

  const nonLoc = ownDoneLine("把项目报告发给林小阳", "林小阳：报告弄好了发我", [
    "林小阳：报告弄好了发我",
    "我（主人自己）：v13",
  ]);
  assert.equal(nonLoc, "");
});
