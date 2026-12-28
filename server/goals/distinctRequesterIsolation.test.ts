import assert from "node:assert/strict";
import { test } from "node:test";
import {
  distinctDmRequesterConflict,
  listSame,
  pickSame,
  resolveAuthoritativeLineSource,
  richFromNote,
  type TodoForSame,
} from "../todoSame";
import {
  originSourcesOf,
  parseFollowups,
  peerOwnSameCategoryConflict,
  validCrossChatDone,
  type FollowItem,
} from "./chatFollowup";
import { formatCrossChatBlock, misattributedCrossChatRecipient } from "./crossChatContext";
import { ownDoneLine, sharesActionVerbDone } from "./ownDone";
import { buildFollowupRefereePrompt } from "./followupReferee";

const SAID = Date.parse("2026-12-18T16:05:00+08:00");
const NOW = Date.parse("2026-12-18T16:07:00+08:00");

test("🛡 转发截图来源脱污染：微信·乙 里转贴「｜甲：…」不再把微信·乙算作直属来源，而还原真实托办人微信·甲", () => {
  const pollutedOriginNote = [
    "会上原话（手机随身听，2026/12/18 11:23，叫到你）：我（主人自己）：午饭后去值班",
    "[事件综合更新|1797577375543|旧:午饭后去值班] 结合「午饭后去值班」更新：新证据明确任务为代签报销单交财务处，需找赵老师，地点在东楼。",
    "又提到：微信原话（微信·陈同学，2026/12/18 14:56，叫到你）：你拿上去找赵老师代签下交财务处去｜林老师：下午在东楼不，我请孙老师帮忙打印了个报销单，你拿上去找赵老师代签下交财务处去",
    "事项档案：事项档案命中「部门学生助理」（place=东楼130、person=林老师）",
  ].join("\n");

  assert.deepEqual(
    resolveAuthoritativeLineSource(
      "微信·陈同学",
      "你拿上去找赵老师代签下交财务处去｜林老师：下午在东楼不，我请孙老师帮忙打印了个报销单",
    ),
    { authoritativeFrom: "微信·林老师", relayedVia: "微信·陈同学", innerSpeaker: "林老师" },
  );

  const sources = originSourcesOf(pollutedOriginNote);
  assert.ok(sources.includes("微信·林老师"), "应还原真实托办来源 微信·林老师");
  assert.ok(!sources.includes("微信·陈同学"), "转发截图的二手聊天 微信·陈同学 绝不能当直属来源");

  const rich = richFromNote(pollutedOriginNote);
  assert.equal(rich.from, "微信·林老师", "首行仅笼统语音时，richFromNote 应提升真实聊天出处");
  assert.ok(rich.requesters.includes("林老师"));
  assert.ok(!rich.requesters.includes("陈同学"));
  assert.match(rich.quote, /林老师：/);
});

test("🛡 正常多方牵线/对接链不受影响：非转发截图的多条私聊来源照常保留", () => {
  const referralNote = [
    "微信原话（微信·牵线人A，2026/12/9 17:55，叫到你）：确定主题后初稿一天给",
    "又提到：微信原话（微信·Alex小周，2026/12/10 23:07，叫到你）：选一个试剪",
    "又提到：微信原话（微信·客户B，2026/12/11 10:00）：确认报价",
  ].join("\n");
  assert.deepEqual(originSourcesOf(referralNote), ["微信·牵线人A", "微信·Alex小周", "微信·客户B"]);
});

test("🛡 不同托办人的同类物件差事绝不误合并：陈同学桌上报销单 ≠ 林老师请孙老师打印的报销单", async () => {
  const existingLin: TodoForSame = {
    what: "下午去东楼找赵老师代签报销单并交财务处",
    from: "微信·林老师",
    quote: "午饭后去值班｜林老师：我请孙老师帮忙打印了个报销单，找赵老师代签交财务处",
  };
  const freshChen: TodoForSame = {
    what: "帮陈同学把桌子上报销单送了",
    from: "微信·陈同学",
    quote: "陈同学：帮我把桌子上报销单送了吧",
  };

  assert.equal(distinctDmRequesterConflict(freshChen, existingLin), true);

  const alwaysSameJudge = async () => '{"same": 1}';
  assert.equal(await listSame(freshChen, [existingLin], alwaysSameJudge), -1);
  assert.equal(await pickSame(freshChen, [existingLin], alwaysSameJudge), -1);

  const existingMeeting: TodoForSame = {
    what: "下午三点东楼302开组会",
    from: "微信·林老师",
    quote: "林老师：下午三点东楼302开组会别忘了",
  };
  const freshMeeting: TodoForSame = {
    what: "下午三点去东楼302开组会",
    from: "微信·陈同学",
    quote: "陈同学：三点在302开组会你记得来",
  };
  assert.equal(distinctDmRequesterConflict(freshMeeting, existingMeeting), false);
  assert.equal(await listSame(freshMeeting, [existingMeeting], alwaysSameJudge), 0);

  const freshMentionLin: TodoForSame = {
    what: "把林老师的报销单送财务处",
    from: "微信·陈同学",
    quote: "陈同学：帮我把林老师那份报销单一起送了吧",
  };
  assert.equal(distinctDmRequesterConflict(freshMentionLin, existingLin), false);
});

test("🛡 跨私聊不同人同类差事防串账：在陈同学私聊回「交完了」绝不误销林老师的报销单，而在林老师私聊回「已交完」正常销账", () => {
  const linItemCross: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 165,
    what: "下午去东楼找赵老师代签报销单并交财务处",
    quote: "林老师：我请孙老师帮忙打印了个报销单，找赵老师代签交财务处",
    hasDue: true,
    dueAt: "2026-12-18T08:15:00.000Z",
    createdAt: Date.parse("2026-12-18T11:27:00+08:00"),
    crossChat: true,
    requesters: ["林老师"],
  };

  const chenBefore = [
    "陈同学：帮我把桌子上报销单送了吧",
    "我（主人自己）：拿到了，一会去送报销单",
    "陈同学：我桌子上",
    "我（主人自己）：我一会半个小时左右过去",
  ];
  const chenPoints = ["我（主人自己）：交完了", "陈同学：感谢"];

  assert.equal(
    peerOwnSameCategoryConflict(linItemCross, "交完了", [...chenBefore, ...chenPoints], "微信·陈同学"),
    true,
  );
  assert.equal(
    validCrossChatDone(linItemCross, "我（主人自己）：交完了", chenPoints, chenBefore, NOW, "微信·陈同学"),
    false,
    "在陈同学私聊对陈同学自己托办的报销单回「交完了」，绝不能跨聊销掉林老师的待办",
  );
  const rawDone = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：交完了" }] });
  assert.deepEqual(
    parseFollowups(rawDone, chenPoints, [linItemCross], SAID, NOW, "微信·陈同学", chenBefore),
    [],
    "即使模型强行标 done，parseFollowups 也必须拦截",
  );

  const explicitPoints = ["我（主人自己）：林老师那份找赵老师签完也交财务处了，你的也交完了"];
  assert.equal(
    validCrossChatDone(linItemCross, explicitPoints[0], explicitPoints, chenBefore, NOW, "微信·陈同学"),
    true,
  );

  const discussOnlyBefore = ["我（主人自己）：今天东楼那个报销单排队好长", "陈同学：财务处下午人多"];
  assert.equal(
    validCrossChatDone(linItemCross, "我（主人自己）：交完了", ["我（主人自己）：交完了"], discussOnlyBefore, NOW, "微信·陈同学"),
    true,
  );

  const linItemDirect: FollowItem = { ...linItemCross, crossChat: false, destination: true };
  const linPoints = ["我（主人自己）：已交完"];
  const rawLinDone = JSON.stringify({ followups: [{ ref: 1, state: "done", when: "", quote: "我（主人自己）：已交完" }] });
  const got = parseFollowups(rawLinDone, linPoints, [linItemDirect], SAID, NOW, "微信·林老师");
  assert.equal(got.length, 1);
  assert.equal(got[0].state, "done");
  assert.equal(got[0].quote, "我（主人自己）：已交完");

  const prompt = buildFollowupRefereePrompt({
    from: "微信·陈同学",
    items: [linItemCross],
    priorLines: chenBefore,
    batchLines: chenPoints,
    sentFiles: [],
    now: NOW,
  });
  assert.match(prompt.user, /原托办人\/对象：林老师/);
  assert.match(prompt.system, /不同人的同类差事严禁串账/);
});

test("🛡 跨群护栏不误拦当前私聊对象亲自托办的新同类差事", () => {
  const hints = [
    {
      what: "下午去东楼找赵老师代签报销单并交财务处",
      source: "微信·林老师",
      quote: "林老师：我请孙老师帮忙打印了个报销单，找赵老师代签交财务处",
    },
  ];
  const chatLines = [
    "陈同学：帮我把桌子上报销单送了吧",
    "我（主人自己）：拿到了，一会去送报销单",
    "陈同学：我桌子上",
  ];
  assert.equal(
    misattributedCrossChatRecipient("帮陈同学送桌上的报销单", "我（主人自己）：拿到了，一会去送报销单", "微信·陈同学", hints, chatLines),
    null,
    "陈同学亲自开口「帮我把桌子上报销单送了吧」，绝不能被跨群省略对象护栏误拦",
  );
  assert.match(formatCrossChatBlock(hints), /两个人的两件独立待办/);
});

test("🛡 前置拿件动作（拿了/拿好了）不能提前销掉需要后续送交/提交的待办，纯领件任务仍正常销账", () => {
  const sendLines = [
    "陈同学：帮我把桌子上报销单拿去送了吧",
    "我（主人自己）：拿到了，一会去送报销单",
  ];
  assert.equal(ownDoneLine("帮陈同学把桌子上报销单拿去送了", "帮我把桌子上报销单拿去送了吧", sendLines), "");
  assert.equal(
    ownDoneLine("帮陈同学把桌子上报销单拿去送了", "帮我把桌子上报销单拿去送了吧", [
      "陈同学：帮我把桌子上报销单拿去送了吧",
      "我（主人自己）：拿好了",
    ]),
    "",
    "仅「拿好了」未送交不算办完",
  );
  assert.equal(sharesActionVerbDone("拿好了", "帮陈同学把桌子上报销单拿去送了"), false);
  assert.equal(
    ownDoneLine("帮陈同学把桌子上报销单拿去送了", "帮我把桌子上报销单拿去送了吧", [
      "陈同学：帮我把桌子上报销单拿去送了吧",
      "我（主人自己）：送完了",
    ]),
    "送完了",
    "真正送完了才算办完",
  );
  assert.equal(sharesActionVerbDone("领了", "去前排领打分表"), true);
  assert.equal(sharesActionVerbDone("拿了", "去前排拿打分表"), true);
  assert.equal(
    ownDoneLine("去前排拿打分表", "派代表去前排拿打分表", ["同学：有人拿表吗", "我（主人自己）：拿了"]),
    "拿了",
  );
});
