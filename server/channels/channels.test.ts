import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  formatChatDoing,
  formatChatGroupId,
  formatChatSource,
  formatEnvelopeLine,
  isChatSource,
  isDmChatSource,
  isGroupChatSource,
  isSelfTransferSource,
  normalizeEnvelope,
  parseChatGroupId,
  parseChatSource,
} from "./protocol";
import {
  _resetChannelBusForTest,
  type ChannelHelpSeg,
  handleChannelHttpRequest,
  ingestMessages,
  listChannels,
  registerChannel,
  scanChannelInbox,
} from "./ingest";
import { chatLabelOf } from "../goals/ownDone";
import { chatOfferBlocked, checkNeed, notForOwner, otherTookIt } from "../goals/eventOffers";
import { privateChatPartner } from "../goals/crossChatContext";
import { cardLaneOf, chatNameOf } from "../observed/eventCards";
import { setPrivacy } from "../privacy";

test("📡 通用消息协议：兼容微信旧格式并泛化 QQ / 企微 / 飞书 / Telegram / 自定义平台，非聊天来源不误认", () => {
  assert.equal(formatChatSource("wechat", "小林", "dm"), "微信·小林");
  assert.equal(formatChatSource("wechat", "天文社", "group"), "微信群「天文社」");
  assert.equal(formatChatDoing("wechat", "天文社", "group"), "微信群聊·天文社");
  assert.equal(formatChatGroupId("wechat", "room_01", 1796800000_000), "wx:room_01:1796800000");

  assert.equal(formatChatSource("qq", "小周", "dm"), "QQ·小周");
  assert.equal(formatChatSource("qq", "开黑小队", "group"), "QQ群「开黑小队」");
  assert.equal(formatChatSource("wecom", "研发群", "group"), "企微群「研发群」");
  assert.equal(formatChatSource("telegram", "Alex", "dm"), "Telegram·Alex");
  assert.equal(formatChatGroupId("qq", "grp_99", 1796800000_000), "ch:qq:grp_99:1796800000");

  assert.deepEqual(parseChatSource("QQ群「开黑小队」"), {
    platform: "qq", platformLabel: "QQ", conversationType: "group", label: "开黑小队", isSelfTransfer: false,
  });
  assert.deepEqual(parseChatSource("企业微信·产品总监"), {
    platform: "wecom", platformLabel: "企微", conversationType: "dm", label: "产品总监", isSelfTransfer: false,
  });
  assert.deepEqual(parseChatSource("Teams·Alice"), {
    platform: "teams", platformLabel: "Teams", conversationType: "dm", label: "Alice", isSelfTransfer: false,
  });
  assert.equal(isSelfTransferSource("微信·文件传输助手"), true);
  assert.equal(isSelfTransferSource("QQ·我的电脑"), true);
  assert.equal(isSelfTransferSource("Telegram·Saved Messages"), true);

  for (const nonChat of ["会议·某会议软件", "视频·某站", "课堂纪要·高数", "邮件·Gmail", "手机随身听", "一直听", "手机截图"]) {
    assert.equal(isChatSource(nonChat), false, `${nonChat} 不是聊天来源`);
    assert.equal(parseChatSource(nonChat), null);
  }

  assert.deepEqual(parseChatGroupId("event:wx:wxid_demo:1796800000"), {
    platform: "wechat", conversationId: "wxid_demo", tsSec: 1796800000,
  });
  assert.deepEqual(parseChatGroupId("ch:feishu:oc_123:1796800000"), {
    platform: "feishu", conversationId: "oc_123", tsSec: 1796800000,
  });

  const env = normalizeEnvelope({
    platform: "qq",
    conversationId: "u_1",
    conversationName: "小林",
    conversationType: "dm",
    sender: { name: "小林", isSelf: false },
    sentAt: 1796800000,
    text: "模板我传好了",
    attachment: { name: "汇报模板.pptx", kind: "file", textPreview: "第一页封面" },
  });
  assert.ok(env && env.sentAt === 1796800000_000, "秒级时间戳自动归一化为毫秒");
  assert.equal(formatEnvelopeLine(env!), "小林 发来文件：汇报模板.pptx，正文：「第一页封面」（附言：模板我传好了）");
});

test("🔗 下游模块跨平台复用：QQ / 飞书 / Telegram 同样享有私聊/群聊判定、自传过滤、待办提取与事件卡归类", () => {
  assert.equal(chatLabelOf("QQ·小林"), "小林");
  assert.equal(chatLabelOf("Telegram群「星图项目」"), "星图项目");
  assert.equal(privateChatPartner("QQ·小林-25级"), "小林");
  assert.equal(chatNameOf("飞书群「读书会」"), "读书会");
  assert.equal(isDmChatSource("Slack·Bob"), true);
  assert.equal(isGroupChatSource("Discord群「开发组」"), true);

  const q = "这个周末体育馆开吗？";
  const raw = JSON.stringify({ need: "有人等他", use: "回复小林", quote: q });
  assert.ok(!("blocked" in checkNeed(raw, { from: "QQ·小林", points: [`小林：${q}`] }, [])));
  assert.ok("blocked" in checkNeed(raw, { from: "QQ群「羽毛球」", points: [`小林：${q}`] }, []));

  assert.equal(notForOwner("飞书·阿木", "我晚点自己弄"), "私聊里不是他的事");
  assert.equal(notForOwner("QQ群「天文社」", "星图缺封面谁有空画"), "群里在找人接，没叫他");
  assert.equal(otherTookIt("Telegram群「天文社」", ["阿杰：我来吧"], "阿杰：我来吧"), "阿杰：我来吧");
  assert.match(chatOfferBlocked({ from: "QQ·我的电脑", points: ["我（主人自己）：发个文件"] }, "{}", Date.now()), /自己倒文件/);

  const lane = cardLaneOf({
    title: "下周活动安排",
    sources: [{ key: "s1", kind: "ask", title: "下周活动安排", quote: "", where: "QQ群「星图社」", atMs: Date.now(), said: "open" }],
  }, { entries: [] });
  assert.equal(lane, "👥 群「星图社」");
});

test("📥 渠道总线入库：幂等去重、20 分钟切段、企微默认 localOnly 严禁外发云端、离线 JSONL 投递箱增量尾读", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-ch-test-"));
  const cursorPath = path.join(tmp, "cursors.json");
  const inboxDir = path.join(tmp, "inbox");
  fs.mkdirSync(inboxDir, { recursive: true });
  _resetChannelBusForTest({ cursorPath, inboxDir });

  try {
    const recorded: Array<{ sourceLabel: string; doing: string; points: string[]; groupId: string; localOnly?: boolean }> = [];
    const helped: ChannelHelpSeg[] = [];
    const deps = {
      record: (x: { sourceLabel: string; doing: string; points: string[]; groupId: string; localOnly?: boolean }) => recorded.push(x),
      recentLines: () => ["小林：上次说的星图稿子还在改"],
      onHelp: (seg: ChannelHelpSeg) => helped.push(seg),
      now: Date.parse("2026-12-09T14:00:00+08:00"),
    };

    const t0 = Date.parse("2026-12-09T13:00:00+08:00");
    const batch = [
      { id: "m1", platform: "qq", conversationId: "u_lin", conversationName: "小林", conversationType: "dm", sender: { name: "小林", isSelf: false }, sentAt: t0, text: "周五前把星图表格发我一下" },
      { id: "m2", platform: "qq", conversationId: "u_lin", conversationName: "小林", conversationType: "dm", sender: { name: "我", isSelf: true }, sentAt: t0 + 35 * 60_000, text: "好的我明晚弄完发你" },
      { id: "w1", platform: "wecom", conversationId: "grp_work", conversationName: "项目同步群", conversationType: "group", sender: { name: "主管", isSelf: false }, sentAt: t0 + 1000, text: "下周一交内部评审稿" },
      { id: "s1", platform: "qq", conversationId: "self_pc", conversationName: "我的电脑", conversationType: "self_transfer", sender: { name: "我", isSelf: true }, sentAt: t0 + 2000, text: "备忘文档" },
    ];

    const r1 = ingestMessages(batch, { acquireMode: "db_export", deps });
    assert.equal(r1.accepted, 4);
    assert.equal(r1.deduped, 0);
    assert.equal(r1.conversations, 3);
    assert.equal(r1.localOnlyCount, 1);

    assert.equal(recorded.length, 4);
    const wecomRec = recorded.find((x) => x.doing === "企微群聊·项目同步群");
    assert.ok(wecomRec && wecomRec.localOnly === true, "企微必须默认标 localOnly=true");
    assert.equal(helped.length, 1);
    assert.equal(helped[0].from, "QQ·小林");
    assert.deepEqual(helped[0].before, ["小林：上次说的星图稿子还在改"]);
    assert.equal(helped[0].points.length, 2);

    const r2 = ingestMessages(batch, { acquireMode: "db_export", deps });
    assert.equal(r2.accepted, 0);
    assert.equal(r2.deduped, 4);

    setPrivacy(true);
    const rPriv = ingestMessages([
      { id: "m3", platform: "feishu", conversationId: "u_z", conversationName: "小周", conversationType: "dm", sender: { name: "小周", isSelf: false }, sentAt: t0 + 40 * 60_000, text: "明天开会" },
    ], { deps });
    setPrivacy(false);
    assert.equal(rPriv.accepted, 1);
    assert.equal(helped.length, 1, "隐私模式开启时不发往云端 onHelp");

    const inboxFile = path.join(inboxDir, "telegram.jsonl");
    fs.writeFileSync(inboxFile, JSON.stringify({
      id: "tg1", conversationId: "tg_1", conversationName: "Alex", conversationType: "dm",
      sender: { name: "Alex", isSelf: false }, sentAt: t0 + 50 * 60_000, text: "Send the draft by Friday",
    }) + "\n", "utf8");
    const s1 = scanChannelInbox(deps);
    assert.equal(s1.accepted, 1);
    assert.equal(helped.length, 2);
    assert.equal(helped[1].from, "Telegram·Alex");

    fs.appendFileSync(inboxFile, JSON.stringify({
      id: "tg2", conversationId: "tg_1", conversationName: "Alex", conversationType: "dm",
      sender: { name: "Alex", isSelf: false }, sentAt: t0 + 51 * 60_000, text: "Thanks!",
    }) + "\n", "utf8");
    const s2 = scanChannelInbox(deps);
    assert.equal(s2.accepted, 1);
    assert.equal(s2.deduped, 0, "按字节偏移增量尾读，旧行不重复扫");

    const chs = listChannels();
    assert.ok(chs.some((c) => c.platform === "qq" && c.capabilities.canSend === false));
    assert.ok(chs.some((c) => c.platform === "wecom" && c.defaultLocalOnly === true));
  } finally {
    setPrivacy(false);
    _resetChannelBusForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("🔐 本机回环 HTTP 渠道接口：允许 127.0.0.1 登记与推送，拒绝跨站 Origin 与非回环 IP", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-ch-http-"));
  _resetChannelBusForTest({ cursorPath: path.join(tmp, "c.json"), inboxDir: path.join(tmp, "inbox") });

  const recorded: unknown[] = [];
  const deps = {
    record: (x: unknown) => recorded.push(x),
    recentLines: () => [],
    onHelp: () => {},
  };

  const srv = http.createServer((req, res) => {
    void handleChannelHttpRequest(req, res, deps).then((handled) => {
      if (!handled && !res.writableEnded) { res.statusCode = 404; res.end(); }
    });
  });

  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const port = (srv.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const rReg = await fetch(`${base}/api/channels/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform: "dingtalk", acquireMode: "webhook", capabilities: { canSend: true, isRealtime: true } }),
    });
    assert.equal(rReg.status, 200);
    const jReg = await rReg.json() as { ok: boolean; channel: { platform: string; capabilities: { canSend: boolean } } };
    assert.equal(jReg.ok, true);
    assert.equal(jReg.channel.platform, "dingtalk");
    assert.equal(jReg.channel.capabilities.canSend, false, "只读硬红线：外部登记绝不能开启 canSend");

    const rIng = await fetch(`${base}/api/channels/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{
          id: "dt1", platform: "dingtalk", conversationId: "c1", conversationName: "研发群", conversationType: "group",
          sender: { name: "阿木", isSelf: false }, sentAt: Date.now(), text: "大家周四前交一下周报",
        }],
      }),
    });
    assert.equal(rIng.status, 200);
    const jIng = await rIng.json() as { ok: boolean; accepted: number };
    assert.equal(jIng.accepted, 1);
    assert.equal(recorded.length, 1);

    const rSt = await fetch(`${base}/api/channels/status`);
    assert.equal(rSt.status, 200);
    const jSt = await rSt.json() as { ok: boolean; channels: { platform: string }[] };
    assert.ok(jSt.channels.some((c) => c.platform === "dingtalk"));

    const rEvilOrigin = await fetch(`${base}/api/channels/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(rEvilOrigin.status, 403);

    registerChannel({ platform: "qq", acquireMode: "api" });
    let remoteStatus = 0;
    const fakeReq = {
      url: "/api/channels/status",
      method: "GET",
      headers: {},
      socket: { remoteAddress: "192.168.1.99" },
    } as unknown as http.IncomingMessage;
    const fakeRes = {
      statusCode: 0,
      setHeader: () => {},
      end: () => { remoteStatus = fakeRes.statusCode; },
    } as unknown as http.ServerResponse;
    await handleChannelHttpRequest(fakeReq, fakeRes, deps);
    assert.equal(remoteStatus, 403, "远端 IP 绝不放行消息写入/读取入口");
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    _resetChannelBusForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
