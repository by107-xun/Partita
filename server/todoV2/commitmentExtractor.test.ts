import assert from "node:assert/strict";
import { test } from "node:test";
import {
  actionAlreadyHasFinalTime,
  buildCommitmentV2UserPrompt,
  enrichCollapsedNoticeCommitment,
  fixPastYearDatePrefix,
  inferDeliverableFile,
  isMultiSlotScheduleBatch,
  parseCommitmentV2Output,
  stripAtNicknameDateNoise,
} from "./commitmentExtractor";
import {
  claimHints,
  deliverOfferFor,
  explicitAtOtherInGroup,
  parseNumberedClaims,
  wrongClaimedGroupTodo,
} from "../goals/eventOffers";
import { petCantDo } from "../goals/petCan";
import { pickNearbySignals } from "../context/groundingPacket";
import { expandWechatNickAliases } from "../peopleGraph";

test("🧭 Todo V2：兼容代码块 JSON、言语行为过滤、改期时间自动补全、多人排班与环境麦硬护栏", () => {
  const rawFence = "```json\n" + JSON.stringify({
    commitments: [
      { action: "帮老周拍一下下午两点PPT", speech_act: "directive", assignee: "owner", requester: "老周", final_time: "下午两点", line_idx: 1, quote: "下午两点那节课帮我拍一下PPT吧", status_in_batch: "open" },
      { action: "跟老师说老周旷课", speech_act: "banter", assignee: "owner", requester: "", final_time: "", line_idx: 2, quote: "顺便帮你跟老师说你要旷课了哈哈", status_in_batch: "open" },
      { action: "回复进度", speech_act: "answered_qa", assignee: "owner", requester: "老李", final_time: "", line_idx: 1, quote: "报下来了吗", status_in_batch: "open" },
      { action: "已经发完的表", speech_act: "directive", assignee: "owner", requester: "周老师", final_time: "", line_idx: 1, quote: "发我一下", status_in_batch: "done" },
    ],
  }) + "\n```";
  const res1 = parseCommitmentV2Output(rawFence, {
    from: "微信·老周",
    points: [
      "老周：下午两点那节课帮我拍一下PPT吧",
      "我（主人自己）：行啊，顺便帮你跟老师说你要旷课了哈哈",
    ],
    aliases: ["林小橙", "小橙"],
  });
  assert.equal(res1.length, 1);
  assert.match(res1[0].what, /PPT/);

  const resTime = parseCommitmentV2Output(JSON.stringify({
    commitments: [
      { action: "到302参加小组进度会", speech_act: "schedule", assignee: "owner", requester: "李助教", final_time: "明天下午三点", line_idx: 2, quote: "改成下午三点", status_in_batch: "open" },
    ],
  }), {
    from: "微信·李助教",
    points: ["李助教：明天下午两点在302开会", "李助教：顺延一小时改成下午三点"],
    aliases: ["林小橙"],
  });
  assert.equal(resTime.length, 1);
  assert.match(resTime[0].what, /三点/);

  const roster = "赵师兄：12日下午：A102 14-16点 陈一、周二 13日下午：A101 14-16点 孙三、林小橙";
  const resRoster = parseCommitmentV2Output(JSON.stringify({
    commitments: [
      { action: "12日去A102监考", speech_act: "directive", assignee: "owner", requester: "赵师兄", final_time: "12日14-16点", line_idx: 1, quote: roster, status_in_batch: "open" },
      { action: "13日去A101监考", speech_act: "directive", assignee: "owner", requester: "赵师兄", final_time: "13日14-16点", line_idx: 1, quote: roster, status_in_batch: "open" },
    ],
  }), {
    from: "微信·赵师兄",
    points: [roster, "我（主人自己）：好的师兄"],
    aliases: ["林小橙", "小橙"],
  });
  assert.equal(resRoster.length, 1);
  assert.match(resRoster[0].what, /A101/);

  const resMic = parseCommitmentV2Output(JSON.stringify({
    commitments: [
      { action: "改一下数据表发王哥", speech_act: "directive", assignee: "owner", requester: "旁边的人", final_time: "", line_idx: 1, quote: "你待会去把那个数据表改一下发王哥", status_in_batch: "open" },
    ],
  }), {
    from: "电脑麦克风",
    points: ["旁边的人：你待会去把那个数据表改一下发王哥"],
    aliases: ["林小橙"],
  });
  assert.equal(resMic.length, 0);

  const prompt = buildCommitmentV2UserPrompt({
    from: "微信·赵师兄",
    before: ["赵师兄：明天有空吗"],
    points: ["我（主人自己）：有空的"],
    aliases: ["林小橙", "小橙"],
  });
  assert.match(prompt, /林小橙、小橙/);
  assert.match(prompt, /\[1\] 我（主人自己）：有空的/);
});

test("🧭 Todo V2：主人口头反问自嘲硬拦截 + 帮办交付文件识别 + wxid 群昵称自动剥离日期后缀", () => {
  const resOwn = parseCommitmentV2Output(JSON.stringify({
    commitments: [
      { action: "决定戒酒多久", speech_act: "commissive", assignee: "owner", requester: "", final_time: "", line_idx: 1, quote: "周末打算睡到几点啊", status_in_batch: "open" },
      { action: "明晚六点一起吃火锅", speech_act: "schedule", assignee: "owner", requester: "老周", final_time: "明晚六点", line_idx: 2, quote: "明晚六点老地方吃火锅吧", status_in_batch: "open" },
    ],
  }), {
    from: "微信·老周",
    points: [
      "我（主人自己）：周末打算睡到几点啊",
      "我（主人自己）：明晚六点老地方吃火锅吧",
    ],
    aliases: ["林小橙"],
  });
  assert.equal(resOwn.length, 1);
  assert.match(resOwn[0].what, /火锅/);

  assert.equal(inferDeliverableFile("周五前做好汇报PPT", "周五前把汇报PPT做好发群里"), "PPT");
  assert.equal(inferDeliverableFile("整理组内统计表", "麻烦把统计表汇总一下"), "Excel表格");
  assert.equal(inferDeliverableFile("去A101找老师签字盖章", "下午去A101找老师签字盖章"), undefined);

  const expanded = expandWechatNickAliases([
    "主人",
    "我",
    "wxid_demo123",
    "林小橙（11.22）",
    "外联部-小橙(08.15)",
    "橙子同学",
  ]);
  assert.deepEqual(expanded, [
    "林小橙（11.22）",
    "林小橙",
    "外联部-小橙(08.15)",
    "外联部-小橙",
    "橙子同学",
  ]);
});

test("🧭 回归：同批相邻行发来PDF标注任务生成帮办 + 群聊@主人带括号日期昵称不误吞且不污染时间", () => {
  const batch = [
    "阿明：我出门了没来得及",
    "阿明：帮我搞一下",
    "阿明：甲店、乙店、丙店",
    "阿明：这几家是直营店，标注一下",
    "阿明 发来文件：城西门店对比图_A3打印版.pdf",
  ];
  assert.equal(
    inferDeliverableFile("在城西门店对比图中标注直营店", "这个是直营店，标注一下", batch),
    "PDF",
  );
  const v2Pdf = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "在城西门店对比图中标注直营店",
      speech_act: "directive",
      assignee: "owner",
      requester: "阿明",
      final_time: "",
      line_idx: 4,
      quote: "这几家是直营店，标注一下",
      status_in_batch: "open",
    }],
  }), {
    from: "微信·阿明",
    points: batch,
    aliases: ["林小橙"],
  });
  assert.equal(v2Pdf.length, 1);
  assert.equal(v2Pdf[0].file, "PDF");
  const offer = deliverOfferFor([{ what: v2Pdf[0].what, quote: v2Pdf[0].quote, mine: true, file: v2Pdf[0].file }], batch);
  assert.ok(offer, "PDF 标注任务必须形成帮办");
  assert.match(offer.ask, /帮你处理/);
  assert.equal(offer.deliver.files, "PDF");

  const gamePoints = [
    "队友甲：几点",
    "队友乙：没回去呢",
    "队友甲：@云端行者（11.22) 7：00",
  ];
  assert.equal(stripAtNicknameDateNoise("11.22 7:00", gamePoints), "7:00");
  assert.equal(stripAtNicknameDateNoise("11.22 7:00", ["队友甲：11.22 7:00 集合"]), "11.22 7:00");

  const v2Game = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "@云端行者（11.22) 今晚7:00和队友甲打无畏契约",
      speech_act: "schedule",
      assignee: "owner",
      requester: "队友甲",
      final_time: "11.22 7:00",
      line_idx: 3,
      quote: "队友甲：@云端行者（11.22) 7：00",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「开黑小队」",
    before: ["队友甲：晚上瓦吗"],
    points: gamePoints,
    aliases: ["林小橙", "云端行者（8.7)", "云端行者"],
  });
  assert.equal(v2Game.length, 1);
  assert.equal(v2Game[0].finalTime, "7:00", "昵称里的 11.22 不得污染 finalTime");
  assert.doesNotMatch(v2Game[0].what, /^@云端行者/);
  assert.match(v2Game[0].what, /7:00/);
});

test("🧭 回归：跨天 beforeTimes 日期标注 + 随身麦拆字缩写归一化 + 声纹灰区紧邻主人对话放行", () => {
  const tOld = Date.parse("2026-12-21T18:36:00+08:00");
  const tNow = Date.parse("2026-12-23T11:30:00+08:00");
  const prompt = buildCommitmentV2UserPrompt({
    from: "微信群「排练小队」",
    before: [
      "队友甲 发来文件：年会合唱分工与排练卡.docx",
      "我（主人自己）：看大家时间调",
    ],
    beforeTimes: [tOld, tOld + 60_000],
    points: ["队友丙：今天下午吗", "队友甲：15:30？"],
    aliases: ["林小橙"],
    atMs: tNow,
  });
  assert.match(prompt, /\(12-21 18:36\) 队友甲 发来文件：年会合唱分工与排练卡\.docx/);
  assert.match(prompt, /\(12-21 18:37\) 我（主人自己）：看大家时间调/);

  const micPrompt = buildCommitmentV2UserPrompt({
    from: "随身实时麦",
    points: [
      "旁边的人（声音有点像我，没确认是我）：哦 k t v 确定是明天是",
      "我（主人自己）：明天我和策划说一声",
    ],
    aliases: ["林小橙"],
    atMs: Date.parse("2026-12-22T15:18:36+08:00"),
  });
  assert.match(micPrompt, /ktv/i);

  const resLikeSelf = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "明天去KTV排练并和策划确认",
      speech_act: "schedule",
      assignee: "owner",
      requester: "",
      final_time: "明天",
      line_idx: 1,
      quote: "哦 k t v 确定是明天是",
      status_in_batch: "open",
    }],
  }), {
    from: "随身实时麦",
    points: [
      "旁边的人（声音有点像我，没确认是我）：哦 k t v 确定是明天是",
      "我（主人自己）：明天我和策划说一声",
    ],
    aliases: ["林小橙"],
  });
  assert.equal(resLikeSelf.length, 1);

  const resStranger = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "明天去KTV",
      speech_act: "schedule",
      assignee: "owner",
      requester: "",
      final_time: "明天",
      line_idx: 1,
      quote: "哦 k t v 确定是明天是",
      status_in_batch: "open",
    }],
  }), {
    from: "随身实时麦",
    points: [
      "旁边的人：哦 k t v 确定是明天是",
      "旁边的人：那你明天早点过去",
    ],
    aliases: ["林小橙"],
  });
  assert.equal(resStranger.length, 0, "整窗无主人发言且未点名时仍严格拦截");
});

test("📢 泛化通知类抽取优化：防尾部确认坍缩、纠正报备反向、保留红线约束并透传 details", () => {
  const holidayQuote = "@所有人 放假通知已发，大家注意在大群查看。各位同学可购买24日及之后的车票回家（切勿提前）。请各位同学确定好回家时间及车票后和我说一下";
  const parsedHoliday = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "向小陈确认回家时间及车票信息",
      speech_act: "directive",
      assignee: "all",
      requester: "小陈",
      final_time: "",
      line_idx: 1,
      quote: holidayQuote,
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「年级小群」",
    points: [`小陈：${holidayQuote}`],
    aliases: ["林小橙"],
  });
  assert.equal(parsedHoliday.length, 1);
  assert.match(parsedHoliday[0].what, /放假通知（大群查看）/);
  assert.match(parsedHoliday[0].what, /24日及之后的车票.*切勿提前/);
  assert.match(parsedHoliday[0].what, /确定回家时间及车票信息后告知小陈/);
  assert.doesNotMatch(parsedHoliday[0].what, /^向小陈确认/);
  assert.ok((parsedHoliday[0].details ?? "").includes("切勿提前"));

  const meetEnriched = enrichCollapsedNoticeCommitment(
    "回复收到",
    "@所有人 周日7:50到教学楼报告厅落座（勿迟到，中午午餐自理），收到请回复",
    "",
  );
  assert.match(meetEnriched.action, /勿迟到/);
  assert.match(meetEnriched.action, /并回复确认/);
  assert.ok(meetEnriched.details.includes("午餐自理"));

  const alreadyGood = enrichCollapsedNoticeCommitment(
    "寒假放假通知（大群查看）：可买24日后车票勿提前，定好后告知小陈",
    holidayQuote,
    "放假1.24-2.21；1.23下午大组会；勿提前购票",
  );
  assert.equal(alreadyGood.action, "寒假放假通知（大群查看）：可买24日后车票勿提前，定好后告知小陈");
  assert.equal(alreadyGood.details, "放假1.24-2.21；1.23下午大组会；勿提前购票");
});

test("🎓 回答同学打听课堂内容时说出「下节课汇报」：不因 answered_qa 漏抽，也不被主人自述护栏误拦", () => {
  const res = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "应用统计学1班：下节课汇报",
      speech_act: "schedule",
      assignee: "owner",
      requester: "",
      final_time: "下节课",
      line_idx: 1,
      quote: "下节课汇报",
      status_in_batch: "open",
    }],
  }), {
    from: "微信·同学甲",
    before: [
      "同学甲：今天下午的课你去了吗",
      "同学甲：讲的啥，有说期末吗",
    ],
    points: [
      "我（主人自己）：下节课汇报",
      "我（主人自己）：就没了",
    ],
    aliases: ["林小橙"],
  });
  assert.equal(res.length, 1);
  assert.equal(res[0].what, "应用统计学1班：下节课汇报");
  assert.equal(res[0].finalTime, "下节课");
});

test("🧩 群分组键帽编号认领（1️⃣/2️⃣）、泛指 @某组 不误杀、防串组与二维码有效期套话硬护栏", () => {
  const listLine = "组长：期末按上次分工，分两个任务组： 1️⃣文献资料：4人 负责找文献、列大纲 2️⃣PPT制作和汇报：6人 负责制作PPT并整合内容；需要补充可以直接在群里@文献组的同学找资料";
  const batchLines = [
    listLine,
    "同学甲：1",
    "同学乙：1",
    "我（主人自己）：2",
    "同学丙：1",
    "组长：文献组满啦",
    "组长：@. 同学麻烦进群",
  ];

  const parsed = parseNumberedClaims(batchLines);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].num, 2);
  assert.match(parsed[0].claimedItem, /PPT制作和汇报/);
  assert.equal(parsed[0].unclaimedItems.length, 1);
  assert.match(parsed[0].unclaimedItems[0], /文献资料/);
  const hints = claimHints(batchLines);
  assert.equal(hints.length, 1);
  assert.match(hints[0], /PPT制作和汇报/);
  assert.match(hints[0], /不是主人选的组/);

  assert.equal(wrongClaimedGroupTodo("重新进入群聊完成文献组任务", "文献组满啦", batchLines), true);
  assert.equal(wrongClaimedGroupTodo("完成课程A小组作业PPT制作", "我（主人自己）：2", batchLines), false);

  assert.equal(explicitAtOtherInGroup("微信群「课程A小组作业」", listLine, ["林小橙"]), false);
  assert.equal(explicitAtOtherInGroup("微信群「课程A小组作业」", "组长：@. 同学麻烦进群", ["林小橙"]), true);
  assert.equal(explicitAtOtherInGroup("微信群「课程A小组作业」", "组长：@同学甲 麻烦把资料发一下", ["林小橙"]), true);

  const atDec25 = Date.parse("2026-12-25T06:23:00.000Z");
  const dropped: string[] = [];
  const res = parseCommitmentV2Output(JSON.stringify({
    commitments: [
      {
        action: "2026-01-01 1月1日前重新进入群聊完成文献组任务",
        speech_act: "directive",
        assignee: "owner",
        requester: "",
        final_time: "2026-01-01",
        line_idx: 2,
        quote: "请三日内 (1 月 1 日前) 有效，重新进入将更新",
        status_in_batch: "open",
      },
      {
        action: "加入期末文献组群聊",
        speech_act: "directive",
        assignee: "owner",
        requester: "组长",
        final_time: "",
        line_idx: 1,
        quote: "文献组满啦",
        status_in_batch: "open",
      },
      {
        action: "2026-01-01 提交课程A小组PPT初稿",
        speech_act: "commissive",
        assignee: "owner",
        requester: "",
        final_time: "2026-01-01",
        line_idx: 3,
        quote: "我（主人自己）：2",
        status_in_batch: "open",
      },
    ],
  }), {
    from: "微信群「课程A小组作业」",
    before: [listLine, "同学甲：1"],
    points: [
      "组长：文献组满啦",
      "请三日内 (1 月 1 日前) 有效，重新进入将更新",
      "我（主人自己）：2",
    ],
    aliases: ["林小橙"],
    atMs: atDec25,
  }, (d) => dropped.push(d.reason));

  assert.equal(res.length, 1);
  assert.equal(res[0].what, "2027-01-01 提交课程A小组PPT初稿");
  assert.equal(res[0].finalTime, "2027-01-01");
  assert.equal(fixPastYearDatePrefix("2026-01-01", "1月1日前有效", atDec25), "2027-01-01");
  assert.equal(dropped.length, 2);

  const nearby = pickNearbySignals(
    "微信群「课程A小组作业」\n我（主人自己）：2",
    "微信群「课程A小组作业」",
    [
      { sourceLabel: "同学甲", text: "同学甲：那个课程A你觉得谁汇报", atMs: atDec25 - 9 * 60_000, channel: "chat" },
      { sourceLabel: "同学甲", text: "同学甲：那我们还是做PPT / 我（主人自己）：OK", atMs: atDec25 - 5 * 60_000, channel: "chat" },
    ],
    atDec25,
    { maxItems: 4 },
  );
  assert.ok(nearby.some((x) => x.text.includes("那我们还是做PPT")), "应把同私聊 4 分钟后的做PPT决定一并补齐进跨会话上下文");

  assert.ok(petCantDo("打开微信，识别同学甲发的二维码图片，加入「课程A PPT」群聊"));
});

test("🛡 同群互斥分工隔离：主人已挂 Part3 时，群友讨论/提交 Part1 与 Part2 绝不误抽成主人待办", async () => {
  const {
    buildCommitmentV2UserPrompt,
    extractDivisionSlots,
    peerSubmittedDivisionInBatch,
    wrongExistingDivisionTodo,
  } = await import("./commitmentExtractor");

  assert.deepEqual([...extractDivisionSlots("完成课程B小组作业 Part3（英文分析报告）")], ["part:3"]);
  assert.deepEqual([...extractDivisionSlots("Group2_Part1三条核心规则.docx")], ["part:1"]);
  assert.deepEqual([...extractDivisionSlots("第一部分：核心规则总结.docx")], ["part:1"]);
  assert.deepEqual([...extractDivisionSlots("Group2 Sentence patterns(1).docx")], []);
  assert.deepEqual([...extractDivisionSlots("负责模块B接口联调")], ["mod:b"]);

  const peerBatch = [
    "队友甲 发来文件：Group2_CaseStudy(1).docx",
    "队友乙：我们要做的第二部分需要对应第一部分的rules",
    "队友甲：嗷嗷，所以我们要第一部分先做完是不",
    "队友乙：应该是的，到时候按第一部分和你做的匹配一下",
    "队友丙 发来文件：第一部分：核心规则总结（三条）.docx",
    "队友丁 发来文件：Group2_Part1三条核心规则.docx",
    "队友丁：共6条",
  ];
  const sameChatTodos = [{ what: "完成课程B小组作业 Part3（英文分析报告）" }];

  const userPrompt = buildCommitmentV2UserPrompt({
    from: "微信群「课程B小组」",
    points: peerBatch,
    aliases: ["林小橙"],
    sameChatTodos,
  });
  assert.match(userPrompt, /本会话主人已挂在案的待办与已知分工/);
  assert.match(userPrompt, /Part3/);

  const dropped: string[] = [];
  const blocked = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "完成课程B小组作业 Part1（核心规则总结）并匹配 Part2 案例",
      speech_act: "directive",
      assignee: "owner",
      requester: "队友乙",
      final_time: "",
      line_idx: 2,
      quote: "队友乙：我们要做的第二部分需要对应第一部分的rules",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「课程B小组」",
    points: peerBatch,
    aliases: ["林小橙"],
    sameChatTodos,
  }, (d) => dropped.push(d.reason));
  assert.equal(blocked.length, 0);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /part:3/);

  assert.ok(
    peerSubmittedDivisionInBatch(
      "完成课程B小组作业 Part1（核心规则总结）",
      "队友乙：我们要做的第二部分需要对应第一部分的rules",
      peerBatch,
      ["林小橙"],
      true,
    ),
  );

  assert.equal(
    wrongExistingDivisionTodo("补充课程B小组作业 Part3 附录", "队友乙：Part3 记得加附录", sameChatTodos, ["队友乙：Part3 记得加附录"], ["林小橙"], true),
    "",
  );
  assert.equal(
    wrongExistingDivisionTodo("帮忙核对 Part1", "队友乙：@林小橙 Part1 也麻烦你帮忙看一下", sameChatTodos, ["队友乙：@林小橙 Part1 也麻烦你帮忙看一下"], ["林小橙"], true),
    "",
  );
  assert.equal(
    wrongExistingDivisionTodo("核对 Part1 规则", "组长：@所有人 大家核对一下 Part1", sameChatTodos, ["组长：@所有人 大家核对一下 Part1"], ["林小橙"], true),
    "",
  );
});

test("🧭 回归：群聊改字玩梗复读与休闲邀约下排他性「我们」借口护栏（且不误伤真开会/改期/已确认）", async () => {
  const {
    parodyOrMemeEchoTodo,
    peerBusyExcuseToLeisureInvite,
  } = await import("./commitmentExtractor");

  const gamingParodyBatch = [
    "我（主人自己）：oopz",
    "我（主人自己）：@队友甲",
    "我（主人自己）：@队友乙 @队友丙 瓦瓦？",
    "队友甲：我们三点四十五开个线上会，我没太看懂你们改得意思",
    "我（主人自己）：我们三点四十五开个线上会，我没太看懂你们打得意思",
    "队友乙：没时间",
    "队友丙：我们三点四十五开个线上会，我没太看懂你们打得意思",
  ];

  const dropped1: string[] = [];
  const blockedBoth = parseCommitmentV2Output(JSON.stringify({
    commitments: [
      {
        action: "参加 15:45 线上会议（澄清修改意图）",
        speech_act: "schedule",
        assignee: "owner",
        requester: "队友甲",
        final_time: "15:45",
        line_idx: 4,
        quote: "队友甲：我们三点四十五开个线上会，我没太看懂你们改得意思",
        status_in_batch: "open",
      },
      {
        action: "15:45 开线上会复盘游戏打法",
        speech_act: "schedule",
        assignee: "owner",
        requester: "",
        final_time: "15:45",
        line_idx: 5,
        quote: "我（主人自己）：我们三点四十五开个线上会，我没太看懂你们打得意思",
        status_in_batch: "open",
      },
    ],
  }), {
    from: "微信群「开黑小队」",
    points: gamingParodyBatch,
    aliases: ["林小橙"],
  }, (d) => dropped1.push(d.reason));
  assert.equal(blockedBoth.length, 0);
  assert.equal(dropped1.length, 2);
  assert.ok(dropped1.every((r) => /玩梗复读/.test(r)));

  const excuseOnlyBatch = [
    "我（主人自己）：@队友甲 @队友乙 瓦瓦？",
    "队友甲：我们三点四十五开个线上会，我没太看懂你们改得意思",
    "队友乙：没时间",
  ];
  assert.ok(
    peerBusyExcuseToLeisureInvite(
      excuseOnlyBatch[1],
      excuseOnlyBatch[1],
      excuseOnlyBatch,
      ["林小橙"],
      true,
    ),
  );
  const blockedExcuse = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "参加 15:45 线上会议",
      speech_act: "schedule",
      assignee: "owner",
      requester: "队友甲",
      final_time: "15:45",
      line_idx: 2,
      quote: excuseOnlyBatch[1],
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「开黑小队」",
    points: excuseOnlyBatch,
    aliases: ["林小橙"],
  });
  assert.equal(blockedExcuse.length, 0);

  const echoChain = [
    "队友甲：明天早上八点准时在天台召开失败者复盘大会",
    "队友乙：明天早上八点准时在天台召开失败者复盘大会",
    "队友丙：明天早上八点准时在天台召开失败者复盘大会",
  ];
  assert.ok(parodyOrMemeEchoTodo(echoChain[0], echoChain[0], echoChain, true));

  const rescheduleBatch = [
    "队友甲：明天下午三点半在302开会讨论方案",
    "我（主人自己）：明天下午四点半在302开会讨论方案",
  ];
  assert.equal(parodyOrMemeEchoTodo(rescheduleBatch[1], rescheduleBatch[1], rescheduleBatch, true), "");
  const keptReschedule = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "明天下午四点半在302开会讨论方案",
      speech_act: "schedule",
      assignee: "owner",
      requester: "队友甲",
      final_time: "明天下午四点半",
      line_idx: 2,
      quote: rescheduleBatch[1],
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「项目研讨群」",
    points: rescheduleBatch,
    aliases: ["林小橙"],
  });
  assert.equal(keptReschedule.length, 1);

  const realMeetingBatch = [
    "队友甲：刚才把修改版方案传群里了",
    "队友乙：我们三点四十五开个线上会，我没太看懂你们改得意思",
  ];
  const keptReal = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "参加 15:45 线上会议讨论方案修改",
      speech_act: "schedule",
      assignee: "all",
      requester: "队友乙",
      final_time: "15:45",
      line_idx: 2,
      quote: realMeetingBatch[1],
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「项目研讨群」",
    points: realMeetingBatch,
    aliases: ["林小橙"],
  });
  assert.equal(keptReal.length, 1);

  const acceptedBatch = [
    "我（主人自己）：@队友甲 瓦瓦？",
    "队友甲：我们三点四十五开个线上会，先别打游戏",
    "队友乙：没时间",
    "我（主人自己）：好的，发下腾讯会议号",
  ];
  assert.equal(
    peerBusyExcuseToLeisureInvite(acceptedBatch[1], acceptedBatch[1], acceptedBatch, ["林小橙"], true),
    "",
  );
});

test("🧩 任务起手分工建账 & 严禁未经主人同意改派他人下游角色（如格式整理/摘要）", () => {
  const startLines = [
    "手机截图：群抽签分工 Part1 1/1 Part2 1/1 Part3 1/1 已抽中 您已完成分工",
    "队友甲：那我做摘要和格式整理吧",
  ];
  const created = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "完成课程B小组作业 Part3（英文分析报告）",
      speech_act: "commissive",
      assignee: "owner",
      requester: "",
      final_time: "",
      line_idx: 1,
      quote: startLines[0],
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「课程B小组」",
    points: startLines,
    aliases: ["林小橙"],
  });
  assert.equal(created.length, 1);
  assert.match(created[0].details ?? "", /\[分工归属\|本人:Part3\|他人:/);
  assert.match(created[0].details ?? "", /格式整合=队友甲/);

  const sameChatWithLedger = [{
    what: "完成课程B小组作业 Part3（英文分析报告）",
    originNote: `关键口径：${created[0].details}`,
  }];
  const dropped1: string[] = [];
  const blockedPeerFormat = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "明天下午前整合课程B小组作业格式并发群里",
      speech_act: "directive",
      assignee: "owner",
      requester: "队友甲",
      final_time: "明天下午前",
      line_idx: 1,
      quote: "队友甲：收到收到 我明天下午前整合好发在群里哦",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「课程B小组」",
    points: ["队友甲：收到收到 我明天下午前整合好发在群里哦"],
    aliases: ["林小橙"],
    sameChatTodos: sameChatWithLedger,
  }, (d) => dropped1.push(d.reason));
  assert.equal(blockedPeerFormat.length, 0);
  assert.equal(dropped1.length, 1);

  const dropped2: string[] = [];
  const blockedUnacceptedReassign = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "负责课程B小组作业格式整合",
      speech_act: "directive",
      assignee: "owner",
      requester: "队友甲",
      final_time: "",
      line_idx: 1,
      quote: "队友甲：@林小橙 我明天有事，格式整合要不换你来做？",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「课程B小组」",
    points: ["队友甲：@林小橙 我明天有事，格式整合要不换你来做？"],
    aliases: ["林小橙"],
    sameChatTodos: sameChatWithLedger,
  }, (d) => dropped2.push(d.reason));
  assert.equal(blockedUnacceptedReassign.length, 0, "明确是他人分工，仅提议改派但主人未回复同意时绝不重新分配待办");
  assert.equal(dropped2.length, 1);

  const acceptedReassign = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "负责课程B小组作业格式整合",
      speech_act: "commissive",
      assignee: "owner",
      requester: "队友甲",
      final_time: "",
      line_idx: 2,
      quote: "我（主人自己）：好呀没问题，发我吧我来整合格式",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「课程B小组」",
    points: [
      "队友甲：@林小橙 我明天有事，格式整合换你来做吧",
      "我（主人自己）：好呀没问题，发我吧我来整合格式",
    ],
    aliases: ["林小橙"],
    sameChatTodos: sameChatWithLedger,
  });
  assert.equal(acceptedReassign.length, 1);
});

test("🛡 冷面玩笑续演护栏：前文大笑/荒诞沟通设定下的第一人称续演一律拦截，不误伤带真实事由或严肃声明的留言托办", () => {
  const dropped1: string[] = [];
  const blockedNoteBit = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "去工位放纸条并后续取回",
      speech_act: "commissive",
      assignee: "owner",
      requester: "",
      final_time: "",
      line_idx: 1,
      quote: "我（主人自己）：我去工位一趟放个纸条，看啥时候他看见了，写完放那我再去拿",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「游戏开黑小队」",
    before: [
      "队友甲：几点回",
      "队友甲：有微信吗",
      "队友甲：我跟他聊",
      "队友甲：😄😄😄",
      "我（主人自己）：没微信，我都是在工位留纸条的",
    ],
    points: ["我（主人自己）：我去工位一趟放个纸条，看啥时候他看见了，写完放那我再去拿"],
    aliases: ["林小橙"],
  }, (d) => dropped1.push(d.reason));
  assert.equal(blockedNoteBit.length, 0, "冷面延续「没微信留纸条」段子绝不应抽成真实待办");
  assert.equal(dropped1.length, 1);

  const blockedPigeon = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "去楼顶放信鸽等回信再取",
      speech_act: "commissive",
      assignee: "owner",
      requester: "",
      final_time: "",
      line_idx: 2,
      quote: "我（主人自己）：那我去楼顶放只鸽子，等他写完回信飞回来我再去收",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「游戏开黑小队」",
    points: [
      "我（主人自己）：不用手机，我都是飞鸽传书的",
      "我（主人自己）：那我去楼顶放只鸽子，等他写完回信飞回来我再去收",
    ],
    aliases: ["林小橙"],
  });
  assert.equal(blockedPigeon.length, 0, "泛化荒诞联络梗续演应同样拦截");

  const realNoteErrand = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "去工位留纸条提醒明天交表",
      speech_act: "commissive",
      assignee: "owner",
      requester: "",
      final_time: "",
      line_idx: 1,
      quote: "我（主人自己）：他微信一直没回，我去他工位放个纸条提醒他明天交表",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「课程项目组」",
    before: ["队友乙：小王怎么联系不上啊"],
    points: ["我（主人自己）：他微信一直没回，我去他工位放个纸条提醒他明天交表"],
    aliases: ["林小橙"],
  });
  assert.equal(realNoteErrand.length, 1, "真实线下留纸条提醒交表绝不能被误伤");

  const realAfterLaugh = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "明天下午三点开组会",
      speech_act: "schedule",
      assignee: "owner",
      requester: "",
      final_time: "明天15:00",
      line_idx: 1,
      quote: "我（主人自己）：对了明天下午三点开组会别忘了",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「课程项目组」",
    before: ["队友甲：😄😄😄 笑死我了", "我（主人自己）：没微信，我都是在工位留纸条的"],
    points: ["我（主人自己）：对了明天下午三点开组会别忘了"],
    aliases: ["林小橙"],
  });
  assert.equal(realAfterLaugh.length, 1, "笑场之后切回的正经具体会议排期必须放行");
});

test("📣 Todo V2 回归：课程群 @所有人 携带电脑与随堂作业放行，兴趣/物管/推广群低价值 @全体成员 拦截", () => {
  const courseNotice = "赵助教：@所有人 各位同学，下次课完成第三次随堂作业，请大家携带电脑，按时上课，不排除线下提交手写作业的可能";
  const kept = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "下次课携带电脑按时上课完成第三次随堂作业",
      details: "课程第三次随堂作业，需携带电脑并按时上课，不排除线下提交手写作业",
      speech_act: "directive",
      assignee: "all",
      requester: "赵助教",
      final_time: "",
      line_idx: 1,
      quote: "各位同学，下次课完成第三次随堂作业，请大家携带电脑，按时上课",
      status_in_batch: "open",
    }],
  }), {
    from: "微信群「企业经营实务」",
    points: [courseNotice],
    aliases: ["林小橙"],
    courseNames: ["企业经营实务1班"],
  });
  assert.equal(kept.length, 1, "课程群 @所有人 携带电脑/随堂作业必须保留");
  assert.equal(kept[0].assignee, "all");

  const blockedProperty = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "把卫生纸投入垃圾桶不要冲入马桶",
      speech_act: "directive",
      assignee: "all",
      requester: "物业站长",
      final_time: "",
      line_idx: 1,
      quote: "请同学们将卫生纸投入垃圾桶，不要冲入马桶",
      status_in_batch: "open",
    }],
  }), {
    from: "QQ群「南区物管站-松苑1群」",
    points: ["物业站长：@全体成员 温馨提示：请同学们将卫生纸投入垃圾桶，不要冲入马桶，其他杂物也请勿丢入下水道。"],
    aliases: ["林小橙"],
  });
  assert.equal(blockedProperty.length, 0, "物业日常卫生常识不得进待办");

  const blockedPromo = parseCommitmentV2Output(JSON.stringify({
    commitments: [{
      action: "关注分享行业资讯的账号",
      speech_act: "directive",
      assignee: "all",
      requester: "群主",
      final_time: "",
      line_idx: 1,
      quote: "学弟学妹可以帮忙点点关注 分享行业最新资讯",
      status_in_batch: "open",
    }],
  }), {
    from: "QQ群「校园逛逛二手群2」",
    points: ["群主：学弟学妹可以帮忙点点关注 分享行业最新资讯 @全体成员"],
    aliases: ["林小橙"],
  });
  assert.equal(blockedPromo.length, 0, "二手/推广群求关注 @全体成员 不得进待办");
});

test("📊 Todo V2 回归：多场次排班表格放宽条数上限保留全部 6 场，且不再拼接重复日期前缀", () => {
  const digestLines = [
    "[表格摘要] 共 5 个工作表：全校本科、2026级",
    "[与主人相关的排班/日程命中（共 6 条，来自工作表「2026级」）]",
    "1. [2026级] | 大学语文与写作 | 时间：1月4日14:00 - 16:00 | 地点/考场：B302、B310 | 男生宿舍H：林小橙",
    "2. [2026级] | 人工智能通识 | 时间：1月6日9:00 - 11:00 | 地点/考场：D203、D211 | 男生宿舍H：林小橙",
    "3. [2026级] | 基础通论 | 时间：1月10日9:00 - 11:00 | 地点/考场：B301 | 男生宿舍H：林小橙",
    "4. [2026级] | 管理学原理 | 时间：1月12日9:00 - 11:00 | 地点/考场：E302 | 男生宿舍H：林小橙",
    "5. [2026级] | 经济数学（一） | 时间：1月13日9:00 - 11:00 | 地点/考场：B302 | 男生宿舍H：林小橙",
    "6. [2026级] | 思想道德与法治 | 时间：1月15日15：00-16：00 | 地点/考场：D207、D405 | 男生宿舍H：林小橙",
  ];
  const points = [
    `李老师 发来文件：期末考安排.xlsx，正文：「${digestLines.join(" / ")}」`,
  ];
  assert.equal(isMultiSlotScheduleBatch(points), true);
  assert.equal(actionAlreadyHasFinalTime("1 月 4 日参加期末周助理巡考", "2027-01-04"), true, "ISO 日期与带空格中文月日等价，不得拼出重复日期");
  assert.equal(actionAlreadyHasFinalTime("1月4日 14:00 参加巡考", "2027-01-04 14:00"), true);

  const slots = [
    ["大学语文与写作", "1月4日 14:00", "2027-01-04 14:00", "大学语文与写作 | 时间：1月4日14:00 - 16:00"],
    ["人工智能通识", "1月6日 9:00", "2027-01-06 09:00", "人工智能通识 | 时间：1月6日9:00 - 11:00"],
    ["基础通论", "1月10日 9:00", "2027-01-10 09:00", "基础通论 | 时间：1月10日9:00 - 11:00"],
    ["管理学原理", "1月12日 9:00", "2027-01-12 09:00", "管理学原理 | 时间：1月12日9:00 - 11:00"],
    ["经济数学（一）", "1月13日 9:00", "2027-01-13 09:00", "经济数学（一） | 时间：1月13日9:00 - 11:00"],
    ["思想道德与法治", "1月15日 15:00", "2027-01-15 15:00", "思想道德与法治 | 时间：1月15日15：00-16：00"],
  ];
  const parsed = parseCommitmentV2Output(JSON.stringify({
    commitments: slots.map(([course, label, ft, q]) => ({
      action: `${label} 期末巡考（男生宿舍H·${course}）`,
      speech_act: "schedule",
      assignee: "owner",
      requester: "李老师",
      final_time: ft,
      line_idx: 1,
      quote: q,
      status_in_batch: "open",
    })),
  }), {
    from: "微信群「26级学生骨干群」",
    points,
    aliases: ["林小橙"],
    atMs: Date.parse("2026-12-29T14:21:00+08:00"),
  });
  assert.equal(parsed.length, 6, "多场次排班表格不得被 5 条硬上限截断");
  assert.ok(!parsed[0].what.startsWith("2027-01-04 "), "标题不应重复拼接 ISO 日期前缀");
});

test("📊 Todo V2 回归：手机截图中的在线排班表自动启用多场次大预算，且 JSON 截断时能抢救已完整的班次", () => {
  const shotPoints = [
    "巡考安排表2027",
    "www.kdocs.cn",
    "Sheet1",
    "A B C D E F",
    "1 日期 考试时间 巡考考场 到达宿舍时间 A B",
    "2 1月4日 14:00 - 16:00 B302, B310, B311, B313 13:30 队友甲 林小橙",
    "3 1月6日 9:00 - 11:00 D203, D211, D212 8:30 队友甲 队友乙",
    "4 1月10日 9:00 - 11:00 B301, B302, B310 8:30 队友甲 队友乙",
    "5 1月12日 9:00 - 11:00 E302, E303, E304, E306 8:30 队友丙 林小橙",
    "6 1月13日 9:00 - 11:00 B302, B310, B311, B313, B411 8:30 队友丙 林小橙",
    "7 1月15日 15:00-16:00 D207, D405, D406 14:30 队友丙 林小橙",
  ];
  assert.equal(isMultiSlotScheduleBatch(shotPoints), true, "表格截图即使无 xlsx 附件名也必须识别为多场次排班");

  const truncatedRaw = `\`\`\`json
{
  "commitments": [
    {
      "action": "1月4日13:30到宿舍等候，14:00-16:00巡考B302/B310/B311/B313",
      "details": "到达宿舍时间13:30，考试14:00-16:00，搭档队友甲",
      "speech_act": "schedule",
      "assignee": "owner",
      "requester": "",
      "final_time": "2027-01-04 13:30",
      "line_idx": 6,
      "quote": "1月4日 14:00 - 16:00 B302, B310, B311, B313 13:30 队友甲 林小橙",
      "status_in_batch": "open"
    },
    {
      "action": "1月12日8:30到宿舍等候，9:00-11:00巡考E302/E303/E304/E306",
      "details": "到达宿舍时间8:30，考试9:00-11:00，搭档队友丙",
      "speech_act": "schedule",
      "assignee": "owner",
      "requester": "",
      "final_time": "2027-01-12 08:30",
      "line_idx": 9,
      "quote": "1月12日 9:00 - 11:00 E302, E303, E304, E306 8:30 队友丙 林小橙",
      "status_in_batch": "open"
    },
    {
      "action`;
  const salvaged = parseCommitmentV2Output(truncatedRaw, {
    from: "手机截图",
    points: shotPoints,
    aliases: ["林小橙"],
    atMs: Date.parse("2026-12-30T00:49:11.000Z"),
  });
  assert.equal(salvaged.length, 2, "截断 JSON 应抢救出前 2 条完整班次而非全军覆没");
  assert.equal(salvaged[0].finalTime, "2027-01-04 13:30");
  assert.equal(salvaged[1].finalTime, "2027-01-12 08:30");
});
