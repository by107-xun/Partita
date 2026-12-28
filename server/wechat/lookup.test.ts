import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveSessionByName, stamp, chatLookupBriefLine, parseRefer, formatDashMsg, type RecentFetcher } from "./lookup";
import { type PullClient, type WxSession } from "./pullClient";

const PRIOR_WX = process.env.PARTITA_WECHAT;
function setWechatEnv(v: string) { process.env.PARTITA_WECHAT = v; }
function restoreWechatEnv() { if (PRIOR_WX === undefined) delete process.env.PARTITA_WECHAT; else process.env.PARTITA_WECHAT = PRIOR_WX; }

const NOW = new Date(2026, 9, 9, 15, 0, 0).getTime();

function fakeClient(sessions: WxSession[]): PullClient {
  return {
    async health() { return true; },
    async sessions() { return sessions; },
    async messages() { return { messages: [], nextSince: 0, hasMore: false }; },
  };
}
function fakeRecent(byId: Record<string, string[]>): RecentFetcher {
  return async (chatId) => byId[chatId] ?? [];
}

test("🔎 resolveSessionByName：取最长命中、忽略单字名、没命中返回 null", () => {
  const ss: WxSession[] = [
    { id: "a", name: "阿", isGroup: false },
    { id: "b", name: "项目", isGroup: true },
    { id: "c", name: "项目讨论组", isGroup: true },
  ];
  assert.equal(resolveSessionByName(ss, "项目讨论组最近聊了啥")?.id, "c");
  assert.equal(resolveSessionByName(ss, "随便说说阿")?.id ?? null, null);
  assert.equal(resolveSessionByName(ss, "今天天气不错"), null);
});

test("🔎 stamp：今天/昨天/前天/同年日期各自成形", () => {
  assert.match(stamp(Math.floor(NOW / 1000), NOW), /^今天 15:00$/);
  assert.match(stamp(Math.floor((NOW - 86400000) / 1000), NOW), /^昨天 /);
  assert.match(stamp(Math.floor((NOW - 2 * 86400000) / 1000), NOW), /^前天 /);
  assert.match(stamp(Math.floor((NOW - 11 * 86400000) / 1000), NOW), /^09-28 /);
  assert.equal(stamp(0, NOW), "时间不详");
});

test("🔎 parseRefer：从原始XML抠被引用的人和原话（内容我编的）", () => {
  assert.deepEqual(parseRefer("<appmsg><refermsg><displayname>甲</displayname><content>明天几点集合</content></refermsg></appmsg>"), { name: "甲", text: "明天几点集合" });
  assert.equal(parseRefer("<refermsg><displayname>乙</displayname><content>1 &lt; 2 对吧</content></refermsg>")?.text, "1 < 2 对吧");
  const c = parseRefer("<refermsg><displayname>丙</displayname><content><msg><img/></msg></content></refermsg>");
  assert.equal(c?.name, "丙"); assert.equal(c?.text, "");
  assert.equal(parseRefer("<msg><text>普通消息</text></msg>"), null);
  assert.equal(parseRefer(""), null);
});

test("🔎 parseRefer：被引的不是文字（真机都是转义了一层的）→ 按类型写，不把 XML 当原话（内容我编的）", () => {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const refer = (type: number, inner: string) => `<msg><appmsg><title>好的</title><type>57</type><refermsg><type>${type}</type><displayname>丁</displayname><content>${esc(inner)}</content></refermsg></appmsg></msg>`;
  assert.equal(parseRefer(refer(3, `<?xml version="1.0"?><msg><img aeskey="x"/></msg>`))?.text, "[图片]");
  assert.equal(parseRefer(refer(49, `<?xml version="1.0"?><msg><appmsg><title>读书会提纲.docx</title><type>6</type></appmsg></msg>`))?.text, "[文件] 读书会提纲.docx");
  assert.equal(parseRefer(refer(49, `<msg><appmsg><title>这段我觉得可以再细一点</title><type>57</type><refermsg/></appmsg></msg>`))?.text, "这段我觉得可以再细一点", "引用的引用：取它说的那句");
  assert.equal(parseRefer(refer(49, `<msg><appmsg><title>#接龙\n周三谁有空\n1. 甲</title><type>53</type></appmsg></msg>`))?.text, "[接龙] 周三谁有空 1. 甲");
  assert.equal(parseRefer(refer(1, "1 < 2 对吧"))?.text, "1 < 2 对吧", "文字照旧，转义还原");
  assert.doesNotMatch(parseRefer(refer(43, `<msg><videomsg/></msg>`))?.text ?? "", /</);
});

test("🔎 formatDashMsg：带时间+谁、文字/文件/引用成形，图片等跳过，只别人发可过滤", () => {
  const ts = Math.floor((NOW - 86400000) / 1000);
  assert.match(formatDashMsg({ create_time: ts, is_sender: false, sender_name: "阿强", msg_type: 1, content: "帮我订个会议室" }, NOW, false, 0), /^昨天 .* 阿强：帮我订个会议室$/);
  assert.equal(formatDashMsg({ create_time: ts, is_sender: true, sender_name: "我", msg_type: 1, content: "好的" }, NOW, true, 0), "");
  assert.match(formatDashMsg({ create_time: ts, is_sender: false, sender_name: "阿强", msg_type: 3, content: "<xml/>", media_info: { md5: "nosuchmd5forlookuptest", local_path: "p.dat" } }, NOW, false, 0), /^昨天 .* 阿强：\[图片·还没看\]$/);
  assert.equal(formatDashMsg({ create_time: ts, is_sender: false, msg_type: 47, content: "<xml/>" }, NOW, false, 0), "");
  const q = formatDashMsg({ create_time: ts, is_sender: false, sender_name: "阿强", msg_type: 49, content_raw: "<refermsg><displayname>我</displayname><content>周五交方案</content></refermsg>", xml_parsed: { text: "收到" } }, NOW, false, 0);
  assert.match(q, /回复.*周五交方案.*收到/);
  assert.match(formatDashMsg({ create_time: ts, is_sender: false, sender_name: "阿强", msg_type: 49, media_info: { media_type: 6, file_name: "季度表.xlsx" } }, NOW, false, 0), /发来文件：季度表\.xlsx/);
  assert.equal(formatDashMsg({ create_time: ts, is_sender: false, sender_name: "阿强", msg_type: 1, content: "太早了" }, NOW, false, Math.floor(NOW / 1000)), "");
});

test("📎 附件跟最近聊天拼在一起：附件在前（更早）、聊天在后；超长先删最早的聊天，附件留着", async () => {
  const { composeLookupBody } = await import("./lookup");
  const attach = ["昨天 22:10 甲：发来文件：要求.docx，正文：「引言写背景」", "今天 10:15 乙：[图片] 图上的字：「不少于300字」"];
  const lines = Array.from({ length: 30 }, (_, i) => `今天 11:${String(i).padStart(2, "0")} 丙：闲聊第${i}句`);
  const full = composeLookupBody({ lines, attach }, 10_000);
  assert.ok(full.indexOf("要求.docx") < full.indexOf("不少于300字") && full.indexOf("不少于300字") < full.indexOf("闲聊第0句"), "按时间从早到晚");
  const tight = composeLookupBody({ lines, attach }, 300);
  assert.match(tight, /要求\.docx/);
  assert.match(tight, /不少于300字/);
  assert.match(tight, /闲聊第29句/, "最新的聊天留着");
  assert.doesNotMatch(tight, /闲聊第0句/, "最早的聊天先删");
  assert.equal(composeLookupBody(["只有一句"], 100), "只有一句", "老写法（只回数组）照旧");
});

test("🔎 不像在问聊天 → 直接空", async () => {
  setWechatEnv("1");
  try {
    const out = await chatLookupBriefLine("今天天气真好", {
      client: fakeClient([{ id: "g1", name: "项目群", isGroup: true }]), recent: fakeRecent({}), now: NOW,
    });
    assert.equal(out, "");
  } finally { restoreWechatEnv(); }
});

test("🔎 点名问某人 → 捞最近消息、含分析提醒与防旧当新", async () => {
  setWechatEnv("1");
  try {
    const out = await chatLookupBriefLine("老王最近问过我什么", {
      client: fakeClient([{ id: "u1", name: "老王", isGroup: false }]),
      recent: fakeRecent({ u1: ["昨天 14:00 老王：周五的方案你看了吗", "昨天 14:01 我：还没"] }),
      now: NOW,
    });
    assert.ok(out.includes("老王") && out.includes("周五的方案你看了吗"));
    assert.ok(out.includes("昨天 "));
    assert.ok(/别把昨天|不是刚才|当时发的/.test(out));
    assert.ok(/分析/.test(out));
  } finally { restoreWechatEnv(); }
});

test("🔎 像在问但没对上任何真实会话名 → 空", async () => {
  setWechatEnv("1");
  try {
    const out = await chatLookupBriefLine("张三最近找过我吗", {
      client: fakeClient([{ id: "u1", name: "老王", isGroup: false }]), recent: fakeRecent({}), now: NOW,
    });
    assert.equal(out, "");
  } finally { restoreWechatEnv(); }
});

test("🔎 泛指群 + 有勾选的群 → 汇总那些群最近别人发的", async () => {
  setWechatEnv("1");
  try {
    const out = await chatLookupBriefLine("帮我看看群里有什么要办的吗", {
      client: fakeClient([{ id: "48653@chatroom", name: "项目群", isGroup: true }]),
      recent: fakeRecent({ "48653@chatroom": ["今天 09:00 阿强：这个谁跟进一下"] }),
      now: NOW,
    });
    assert.ok(out.includes("勾选"));
  } finally { restoreWechatEnv(); }
});

test("🔎 短消息只打「群里」也算问群（主人常这么打）", async () => {
  setWechatEnv("1");
  try {
    const out = await chatLookupBriefLine("群里", {
      client: fakeClient([{ id: "g1", name: "项目群", isGroup: true }]), recent: fakeRecent({}), now: NOW,
    });
    assert.ok(out.includes("勾选"));
  } finally { restoreWechatEnv(); }
});

test("🔎 triggered（判断器已决定读）绕过正则闸：只给 who「老王」也能查", async () => {
  setWechatEnv("1");
  try {
    const out = await chatLookupBriefLine("老王", {
      triggered: true,
      client: fakeClient([{ id: "u1", name: "老王", isGroup: false }]),
      recent: fakeRecent({ u1: ["今天 10:00 老王：在吗"] }), now: NOW,
    });
    assert.ok(out.includes("老王") && out.includes("在吗"));
  } finally { restoreWechatEnv(); }
});

test("🔎 点名命中但没内容 → 如实说没查到（不编）", async () => {
  setWechatEnv("1");
  try {
    const out = await chatLookupBriefLine("老王问过我什么", {
      client: fakeClient([{ id: "u1", name: "老王", isGroup: false }]), recent: fakeRecent({ u1: [] }), now: NOW,
    });
    assert.ok(out.includes("没查到"));
  } finally { restoreWechatEnv(); }
});

test("🔎 微信没开 → 空", async () => {
  setWechatEnv("0");
  try {
    const out = await chatLookupBriefLine("老王问过我什么", {
      client: fakeClient([{ id: "u1", name: "老王", isGroup: false }]), recent: fakeRecent({ u1: ["x"] }), now: NOW,
    });
    assert.equal(out, "");
  } finally { restoreWechatEnv(); }
});

test("🔊 resolveSessionByName：字面对不上时对 2~3 字中文私聊名做唯一语音同音纠偏", () => {
  const sessions = [
    { id: "u1", name: "林思远", isGroup: false },
    { id: "u2", name: "赵子明", isGroup: false },
    { id: "u3", name: "赵子铭", isGroup: false },
    { id: "g1", name: "林思远项目群", isGroup: true },
  ];
  assert.equal(resolveSessionByName(sessions, "林思源刚才找我说了啥")?.id, "u1", "唯一同音私聊自动命中");
  assert.equal(resolveSessionByName(sessions, "赵子鸣刚才说了啥"), null, "多位同音联系人不瞎猜");
});
