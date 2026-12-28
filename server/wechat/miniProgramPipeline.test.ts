import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "mini-prog-test-"));
process.env.PARTITA_DATA_DIR = TMP;

import { isCollabMiniProgramText, linkText, mapDashMsg, miniProgramWebUrl, parseMiniProgramMeta } from "./dashClient";
import { WX_TYPE, type WxMessage } from "./pullClient";
import { matchesTimetableCourseGroup, urgentAllTaskInGroup } from "./source";
import { preScreenChatter } from "../judge/contentGate";
import { isPromoOrNoiseGist } from "../ownerDayState";
import { extractLegacyDocTextFromStreams, extractRtfText, readLegacyDoc } from "../readDoc";
import {
  isLightweightMiniProgramTodo,
  matchMiniProgramAnchors,
} from "./miniProgramMatch";
import {
  isWeChatMiniProgramApp,
  MiniProgramWatcher,
  shouldWatchMiniProgramTitle,
} from "./miniProgramWatch";
import { sameChatAs } from "../todoMerge";
import { initMemory } from "../memory";
import { addTodo, initTodos, listTodos, mergeIntoTodo } from "../todos";
import { addChatTodoOffer, pendingOffers, upgradePendingOfferItem } from "../screenrec/offers";
import { todoPoints } from "../phone/shots";
import { shotTimeline } from "../phone/shotTimeline";
import { inferDeliverableFile } from "../todoV2/commitmentExtractor";
import { deliverOfferFor } from "../goals/eventOffers";
import { eventCardFlowLines, sharedGroupFlowLines } from "./replyFlow";
import { pickCrossChatHints } from "../goals/crossChatContext";

test("🧩 小程序 XML 解析：提取 pagepath 真实文件名、金山/腾讯文档网页链接、且无 xp.title 不静默丢弃", () => {
  const kdocsRaw = `<msg><appmsg><title>分组情况</title><des>金山文档丨WPS云文档</des><type>36</type><sourcedisplayname>金山文档丨WPS云文档</sourcedisplayname><weappinfo><pagepath><![CDATA[/pages/share/share.html?sid=abCD12ef34&fname=%E5%88%86%E7%BB%84%E5%90%8D%E5%8D%95.xlsx]]></pagepath></weappinfo></appmsg></msg>`;
  const meta = parseMiniProgramMeta({ app_type: 36, appname: "金山文档丨WPS云文档", title: "分组情况", des: "金山文档丨WPS云文档" }, kdocsRaw);
  assert.equal(meta.fileName, "分组名单.xlsx");
  assert.equal(meta.webUrl, "https://www.kdocs.cn/l/abCD12ef34");

  const txt = linkText(36, { app_type: 36, appname: "金山文档丨WPS云文档", title: "分组情况", des: "金山文档丨WPS云文档" }, kdocsRaw);
  assert.match(txt, /^\[小程序·金山文档丨WPS云文档\] 分组情况（文件：分组名单\.xlsx；网页：https:\/\/www\.kdocs\.cn\/l\/abCD12ef34）$/);
  assert.equal(isCollabMiniProgramText(txt), true);

  assert.equal(
    miniProgramWebUrl("腾讯文档", "/pages/detail/index?url=https%3A%2F%2Fdocs.qq.com%2Fsheet%2FDQ123456"),
    "https://docs.qq.com/sheet/DQ123456",
  );

  const rawOnly = `<msg><appmsg><title>期末作业提交</title><type>33</type><sourcedisplayname>腾讯收集表</sourcedisplayname><weappinfo><pagepath>/pages/form?id=998</pagepath></weappinfo></appmsg></msg>`;
  const mapped = mapDashMsg({ create_time: 1000, msg_type: 49, sender_name: "甲", xml_parsed: {}, content_raw: rawOnly })!;
  assert.equal(mapped.type, WX_TYPE.LINK);
  assert.match(mapped.content, /\[小程序·腾讯收集表\] 期末作业提交/);

  assert.equal(isCollabMiniProgramText("[小程序·某咖啡商城] 联名拿铁领券下单"), false);
});

test("🛡️ 门卫与今日状态：放行协作类小程序、继续过滤营销小程序", () => {
  assert.equal(preScreenChatter(["甲 分享了：[小程序·群投票] 汇报顺序"]), "pass");
  assert.equal(preScreenChatter(["甲 分享了：[小程序·金山文档丨WPS云文档] 分组情况"]), "pass");
  assert.equal(isPromoOrNoiseGist("甲 分享了：[小程序·金山文档丨WPS云文档] 分组情况"), false);
  assert.equal(isPromoOrNoiseGist("某品牌分享了：[小程序·优惠下单] 福利领券"), true);
});

test("🎓 课表联动自动勾群：课程群遇文件/作业/协作小程序/表情应声可自动入列，营销群永不入列", () => {
  const courses = ["数据建模与分析1班", "科研写作实践7班"];
  assert.equal(matchesTimetableCourseGroup("数据建模与分析", courses), true);
  assert.equal(matchesTimetableCourseGroup("科研写作", courses), true);
  assert.equal(matchesTimetableCourseGroup("校园外卖福利群", courses), false);

  const mkMsg = (p: Partial<WxMessage>): WxMessage => ({
    id: "m1", sender: "u1", name: "甲", ts: 100, type: WX_TYPE.TEXT, content: "", self: false, ...p,
  });

  const hitFile = urgentAllTaskInGroup(
    { isGroup: true, name: "科研写作" },
    [
      mkMsg({ type: WX_TYPE.FILE, content: "[文件] 小组作业说明.doc" }),
      mkMsg({ self: true, type: WX_TYPE.STICKER, content: "[表情]" }),
    ],
    [],
    courses,
  );
  assert.ok(hitFile);

  const hitMini = urgentAllTaskInGroup(
    { isGroup: true, name: "数据建模与分析" },
    [mkMsg({ type: WX_TYPE.LINK, content: "[小程序·金山文档丨WPS云文档] 分组情况" })],
    [],
    courses,
  );
  assert.ok(hitMini);

  const promoMiss = urgentAllTaskInGroup(
    { isGroup: true, name: "科研写作优惠福利群" },
    [mkMsg({ type: WX_TYPE.FILE, content: "[文件] 作业说明.doc" })],
    [],
    courses,
  );
  assert.equal(promoMiss, undefined);

  const formalHit = urgentAllTaskInGroup(
    { isGroup: true, name: "课题组大群" },
    [mkMsg({ content: "各位同学大家好，关于课题组寒假安排，请大家查收：1月23日下午举行大组会，24日正式放假，可购买24日及之后车票并向负责人报备。" })],
    [],
    courses,
  );
  assert.ok(formalHit);

  const quoteAllHit = urgentAllTaskInGroup(
    { isGroup: true, name: "课题组大群" },
    [mkMsg({ type: WX_TYPE.QUOTE, content: "（回复 甲「关于寒假安排请大家查收」）@所有人 大家注意查收" })],
    [],
    courses,
  );
  assert.ok(quoteAllHit);

  const spamMiss = urgentAllTaskInGroup(
    { isGroup: true, name: "校园信息群" },
    [mkMsg({ content: "各位同学大家好，寒假家教安排，每周一次每次2小时，报价160一小时，需要有经验的同学联系" })],
    [],
    courses,
  );
  assert.equal(spamMiss, undefined);
});

test("📄 安全只读老格式 .doc：兼容 RTF 中文与 OLE2 Word97-2003 FIB/CLX 二进制流", async () => {
  const rtf = "{\\rtf1\\ansi{\\fonttbl{\\f0 SimSun;}}Project \\u20316?\\u19994?\\par Deadline: Friday}";
  const rtfText = extractRtfText(rtf);
  assert.match(rtfText, /Project 作业/);
  assert.match(rtfText, /Deadline: Friday/);

  const tmpRtf = path.join(TMP, "fake_rtf.doc");
  fs.writeFileSync(tmpRtf, rtf, "latin1");
  const readBack = await readLegacyDoc(tmpRtf);
  assert.match(readBack, /Project 作业/);

  const wordDoc = Buffer.alloc(1024, 0);
  wordDoc.writeUInt16LE(0xA5EC, 0);
  wordDoc.writeUInt16LE(0x0200, 10);
  const utf16Text = "周四前提交小组汇报";
  const utf16Buf = Buffer.from(utf16Text, "utf16le");
  const utf16Off = 0x200;
  utf16Buf.copy(wordDoc, utf16Off);

  const asciiText = " PPT+Word";
  const asciiOff = 0x300;
  Buffer.from(asciiText, "latin1").copy(wordDoc, asciiOff);

  const lcbPlc = 28;
  const tableBuf = Buffer.alloc(1 + 4 + lcbPlc, 0);
  tableBuf[0] = 2;
  tableBuf.writeUInt32LE(lcbPlc, 1);
  const p = 5;
  tableBuf.writeUInt32LE(0, p);
  tableBuf.writeUInt32LE(utf16Text.length, p + 4);
  tableBuf.writeUInt32LE(utf16Text.length + asciiText.length, p + 8);
  tableBuf.writeUInt32LE(utf16Off, p + 12 + 2);
  tableBuf.writeUInt32LE(((asciiOff * 2) | 0x40000000) >>> 0, p + 12 + 8 + 2);

  wordDoc.writeUInt32LE(0, 0x01A2);
  wordDoc.writeUInt32LE(tableBuf.length, 0x01A6);

  const oleText = extractLegacyDocTextFromStreams(wordDoc, tableBuf);
  assert.equal(oleText, "周四前提交小组汇报 PPT+Word");
});

test("🔗 延迟截图 14 天跨渠道匹配：隔半分钟或隔 5 天补截小程序正文，仍能准确回链所属微信群与占位待办", () => {
  const base = Date.parse("2026-12-20T09:00:00+08:00");
  const fiveDaysLater = base + 5 * 86400_000;
  const res = matchMiniProgramAnchors(
    {
      text: "金山文档\n分组名单与截止时间\n第一组负责文献综述，12月28日23:59前提交PPT",
      desc: "手机截图，打开了一个在线表格页面",
      atMs: fiveDaysLater,
    },
    {
      chatLines: [
        {
          sourceLabel: "科研写作小组",
          text: "甲 分享了：[小程序·金山文档丨WPS云文档] 分组名单（文件：分组名单.xlsx）",
          atMs: base,
        },
        {
          sourceLabel: "闲聊水群",
          text: "乙 分享了：[小程序·某咖啡商城] 冬季新品优惠券",
          atMs: fiveDaysLater - 60_000,
        },
      ],
      openTodos: [
        {
          id: 42,
          what: "查看「科研写作小组」的金山文档小程序：分组名单",
          originNote: "微信原话（微信群「科研写作小组」）：甲 分享了：[小程序·金山文档丨WPS云文档] 分组名单",
        },
      ],
      courseNames: ["科研写作实践7班"],
    },
  );
  assert.equal(res.matchedSourceLabel, "科研写作小组");
  assert.equal(res.matchedCourse, "科研写作实践7班");
  assert.deepEqual(res.matchedTodoIds, [42]);
  assert.ok(res.beforeLines.some((l) => l.includes("科研写作小组")));
  assert.ok(res.beforeLines.some((l) => l.includes("#42")));
});

test("🔁 小程序占位待办升级：sameChatAs 配对内页截图 + mergeIntoTodo & upgradePendingOfferItem 就地升级为具体任务标题", () => {
  assert.equal(isLightweightMiniProgramTodo("查看「科研写作小组」的金山文档小程序：分组名单"), true);
  assert.equal(isLightweightMiniProgramTodo("12月28日前提交科研写作小组PPT"), false);

  const matched = sameChatAs(
    "手机截图",
    "关联微信线索（来自「科研写作小组」）：甲 分享了：[小程序·金山文档] 分组名单\n12月28日前提交PPT",
    {
      what: "查看「科研写作小组」的金山文档小程序：分组名单",
      from: "微信群「科研写作小组」",
      quote: "甲 分享了：[小程序·金山文档丨WPS云文档] 分组名单",
    },
  );
  assert.equal(matched, true);

  initMemory();
  initTodos();
  const todoId = addTodo({
    what: "查看「科研写作小组」的金山文档小程序：分组名单",
    origin: "extracted",
    originNote: "微信原话（微信群「科研写作小组」）：甲 分享了：[小程序·金山文档] 分组名单",
    discharge: "on_say_done",
    confidence: 0.85,
  });
  const ok = mergeIntoTodo(
    todoId,
    {
      note: "微信原话（手机截图，12/24 12:00）：12月28日23:59前提交科研写作小组PPT",
      dueAt: "2026-12-28T23:59:00+08:00",
      upgradeWhat: "12月28日前提交科研写作小组PPT",
    },
    "截图补全小程序正文",
  );
  assert.equal(ok, true);
  const updated = listTodos(20).find((t) => t.id === todoId)!;
  assert.equal(updated.what, "12月28日前提交科研写作小组PPT");
  assert.equal(updated.dueAt, "2026-12-28T23:59:00+08:00");

  addChatTodoOffer(
    "微信群「科研写作小组」",
    [{ what: "查看「科研写作小组」的金山文档小程序：分组名单", quote: "[小程序·金山文档] 分组名单", mine: true }],
    Date.now(),
    false,
  );
  const offer = pendingOffers().find((o) => o.source === "微信群「科研写作小组」")!;
  const upgraded = upgradePendingOfferItem(offer.id, 0, {
    title: "周四交科研写作PPT",
    quote: "周四前提交科研写作小组PPT",
    dueAt: "2026-12-28T23:59:00+08:00",
  });
  assert.equal(upgraded, true);
  const after = pendingOffers().find((o) => o.id === offer.id)!;
  assert.equal(after.items[0].title, "周四交科研写作PPT");
});

test("⚡ PC 微信小程序快捕（WeChatAppEx）：标题过滤、1.2s 快捕、敏感丢弃、同画面哈希去重与切窗取消", async () => {
  assert.equal(isWeChatMiniProgramApp("WeChatAppEx.exe"), true);
  assert.equal(isWeChatMiniProgramApp("Weixin.exe"), false);

  assert.equal(shouldWatchMiniProgramTitle(""), false);
  assert.equal(shouldWatchMiniProgramTitle("微信支付"), false);
  assert.equal(shouldWatchMiniProgramTitle("瑞幸咖啡点单"), false);
  assert.equal(shouldWatchMiniProgramTitle("金山文档"), true);
  assert.equal(shouldWatchMiniProgramTitle("超星学习通"), true);
  assert.equal(shouldWatchMiniProgramTitle("校园选课助手", ["校园选课助手"]), true);
  assert.equal(shouldWatchMiniProgramTitle("某冷门小游戏", ["某冷门小游戏"]), false);

  const recorded: any[] = [];
  const helped: any[] = [];
  let frameImg = "data:image/jpeg;base64,FRAME_ONE_DATA";
  let sensitive = false;
  let now = Date.parse("2026-12-24T12:00:00+08:00");

  const watcher = new MiniProgramWatcher({
    capture: async () => ({ imageDataUrl: frameImg, title: "金山文档", width: 900, height: 1200 }),
    analyze: async () => ({
      text: "分组名单\n第一组：周四23:59前提交汇报PPT",
      summary: "金山文档在线表格",
      sensitive,
    }),
    matchContext: () => ({
      beforeLines: ["关联微信线索（来自「科研写作小组」，12月24日 10:00）：甲 分享了：[小程序·金山文档] 分组名单"],
      matchedSourceLabel: "科研写作小组",
      matchedCourse: "科研写作实践7班",
      matchedTodoIds: [],
    }),
    recentTitles: () => [],
    record: (a) => recorded.push(a),
    help: (s) => helped.push(s),
    canRun: () => true,
    now: () => now,
  });

  watcher.noteForeground("WeChatAppEx.exe", "金山文档", now);
  const ok1 = await watcher.captureAndAnalyze("金山文档");
  assert.equal(ok1, true);
  assert.equal(recorded.length, 1);
  assert.equal(helped.length, 1);
  assert.match(helped[0].from, /科研写作小组/);
  assert.ok(helped[0].before[0].includes("科研写作小组"));

  const okDup = await watcher.captureAndAnalyze("金山文档");
  assert.equal(okDup, false);
  assert.equal(helped.length, 1);

  frameImg = "data:image/jpeg;base64,FRAME_TWO_SENSITIVE";
  sensitive = true;
  const okSens = await watcher.captureAndAnalyze("金山文档");
  assert.equal(okSens, false);
  assert.equal(helped.length, 1);

  watcher.stop();
});

test("🎯 群抽签分工截图折叠与匹配：保留「< 分工」和「已抽中」并折叠成 Part3（已抽中），且回链同群讨论与占位待办", () => {
  const ocr = [
    "13:21",
    "10.7 5G 5G",
    "MB/s 100",
    "< 分工",
    "Part1.",
    "1/1",
    "Part2",
    "0/1",
    "Part3",
    "1/1",
    "已抽中",
    "Abstract",
    "1/1",
    "格式整理",
    "1/1",
    "您已完成分工",
  ].join("\n");
  const desc = "手机聊天界面中显示多个分段任务列表，包含Part1、Part2、Part3和Abstract等条目";
  const now = Date.parse("2026-12-24T13:21:00+08:00");

  assert.equal(shotTimeline(ocr, desc, now, () => []), null);

  const pts = todoPoints(ocr);
  assert.ok(pts.includes("页面标题：分工"), `expected 页面标题：分工 in ${JSON.stringify(pts)}`);
  assert.ok(pts.includes("Part3（已抽中）"), `expected Part3（已抽中） in ${JSON.stringify(pts)}`);
  assert.ok(pts.includes("您已完成分工"));

  const cardAt = now - 3 * 3600_000;
  const matched = matchMiniProgramAnchors(
    { text: ocr, desc, atMs: now },
    {
      chatLines: [
        { sourceLabel: "科研写作", text: "甲 分享了：[小程序·群抽签] 分工", atMs: cardAt },
        { sourceLabel: "科研写作", text: "乙：有三部分，就2+2+2，剩下那个人就写摘要和整合文档调整格式吧", atMs: cardAt + 60_000 },
        { sourceLabel: "科研写作", text: "甲：老师说我们从第一组和第二组的主题里任意选一个就可以", atMs: cardAt + 3600_000 },
      ],
      openTodos: [
        {
          id: 99,
          what: "查看「科研写作」群群抽签小程序：确认分工情况",
          originNote: "微信原话（微信群「科研写作」）：甲 分享了：[小程序·群抽签] 分工",
        },
      ],
      courseNames: ["科研写作实践7班"],
    },
  );
  assert.equal(matched.matchedSourceLabel, "科研写作");
  assert.equal(matched.matchedCourse, "科研写作实践7班");
  assert.deepEqual(matched.matchedTodoIds, [99]);
  assert.ok(matched.beforeLines.some((l) => l.includes("同群相关讨论") && l.includes("第一组和第二组")));
});

test("🛡️ 「小程序」不再误命中「程序→代码」，轻量占位待办绝不弹「起草代码」帮办", () => {
  assert.equal(
    inferDeliverableFile("查看「科研写作」群群抽签小程序：确认分工情况", "甲 分享了：[小程序·群抽签] 分工"),
    undefined,
  );
  assert.equal(
    inferDeliverableFile("帮我写一个数据清洗脚本程序", "把清洗脚本程序写完发我"),
    "代码",
  );
  assert.equal(
    deliverOfferFor([{
      what: "查看「科研写作」群群抽签小程序：确认分工情况",
      quote: "甲 分享了：[小程序·群抽签] 分工",
      mine: true,
      file: "代码",
    }]),
    null,
  );
});

test("🧭 主动回复与跨群上下文防跨课串台：私聊点名 A 课时，严禁拉入 B 课共同群/事件卡/跨群提示", () => {
  const now = Date.parse("2026-12-24T13:29:00+08:00");
  const courses = ["健康政策评估1班", "药品监管实务1班"];
  const person = {
    label: "小周",
    groups: ["药品监管实务小组", "健康政策评估小组"],
    courseNames: courses,
  };
  const activeThread = [
    "老大这个课我们要汇报吗",
    "健康政策评估这个",
    "要汇报的",
    "那我们有什么计划吗",
    "目前还没说",
    "不急",
    "我们现在准备开组会",
  ];

  const groupLines = sharedGroupFlowLines(
    [
      {
        content: "小周：OK，那应该是下周我们就是第一个吧，1月8日前提交文字版报告",
        context_json: JSON.stringify({ channel: "chat", sourceLabel: "药品监管实务小组", groupId: "wx:111@chatroom:1" }),
        captured_at: now - 20 * 3600_000,
      },
      {
        content: "小周：健康政策评估这门课的分组要求还没发",
        context_json: JSON.stringify({ channel: "chat", sourceLabel: "健康政策评估小组", groupId: "wx:222@chatroom:1" }),
        captured_at: now - 2 * 3600_000,
      },
    ],
    person,
    activeThread,
    now,
    3,
  );
  assert.equal(groupLines.some((l) => l.includes("药品监管实务")), false, `B 课群不应串台：${JSON.stringify(groupLines)}`);
  assert.equal(groupLines.some((l) => l.includes("健康政策评估")), true);

  const cardRes = eventCardFlowLines(
    [
      {
        id: "c1",
        title: "药品监管实务21组汇报",
        at: now - 24 * 3600_000,
        endAt: now - 12 * 3600_000,
        sources: [{ key: "todo:1", where: "微信群「药品监管实务小组」", title: "1月8日前提交报告", quote: "小周：下周汇报", atMs: now - 20 * 3600_000 }],
      } as any,
    ],
    person,
    activeThread,
    now,
    3,
  );
  assert.equal(cardRes.lines.length, 0);

  const crossHints = pickCrossChatHints(
    activeThread.join("\n"),
    "微信·小周",
    [
      { what: "药品监管实务21组汇报：1月8日前提交报告", source: "微信群「药品监管实务小组」", quote: "下周汇报" },
      { what: "整理健康政策评估汇报提纲", source: "微信群「健康政策评估小组」", quote: "准备汇报" },
    ],
    4,
    courses,
  );
  assert.equal(crossHints.some((h) => h.what.includes("药品监管实务")), false);
  assert.equal(crossHints.some((h) => h.what.includes("健康政策评估")), true);
});

test("🎓 跨渠道截图补全课程名：通用「综合作业」截图自动回链 7 天前手机学习通通知里的《课程名》", () => {
  const shotAt = Date.parse("2026-12-27T23:01:00+08:00");
  const notifyAt = Date.parse("2026-12-20T20:05:00+08:00");
  const res = matchMiniProgramAnchors(
    {
      text: "23:01\n作业\n综合作业\n开始时间：12-20 20:00\n截止时间：12-28 20:00\n共包含1道题目，其中其它1道。\n继续答题",
      desc: "手机屏幕显示一个作业页面，标题为作业，内容为综合作业",
      atMs: shotAt,
    },
    {
      chatLines: [],
      notifyLines: [
        {
          sourceLabel: "学习通",
          text: "学习通的通知：学习通知：作业:《星辰辅助程序设计》综合作业",
          atMs: notifyAt,
        },
      ],
      courseNames: ["星辰辅助程序设计"],
    },
  );
  assert.equal(res.matchedCourse, "星辰辅助程序设计");
  assert.ok(res.beforeLines.some((l) => l.includes("星辰辅助程序设计") && l.includes("关联课表/通知课程")));
  assert.ok(res.beforeLines.some((l) => l.includes("学习通") && l.includes("综合作业")));
});
