import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { _resetChannelBusForTest, type ChannelHelpSeg } from "./ingest";
import {
  _resetQqConnectorForTest,
  convertOneBotEventToEnvelope,
  getQqStatusView,
  handleQqHttpRequest,
  importQqTranscript,
  ingestOneBotEvents,
  ingestQqNotificationEnvelope,
  isSafeLocalEndpoint,
  onebotSegmentsToMessage,
  parseQqTxtExport,
  pullOneBotHistoryNow,
  testOneBotConnection,
  updateQqConfig,
} from "./qqConnector";

test("🐧 OneBot 11 消息段/CQ码解析 + 事件转信封 + 端点安全护栏", () => {
  assert.equal(isSafeLocalEndpoint("http://127.0.0.1:3000"), true);
  assert.equal(isSafeLocalEndpoint("ws://localhost:3001"), true);
  assert.equal(isSafeLocalEndpoint("http://192.168.1.25:3000"), true);
  assert.equal(isSafeLocalEndpoint("http://evil.example.com:3000"), false);

  const segRes = onebotSegmentsToMessage([
    { type: "reply", data: { id: "99", text: "上次的汇报模板" } },
    { type: "at", data: { qq: "all" } },
    { type: "text", data: { text: "周三前交初稿" } },
    { type: "file", data: { name: "汇报模板.pptx" } },
  ]);
  assert.match(segRes.text, /@所有人 周三前交初稿/);
  assert.equal(segRes.quoteText, "上次的汇报模板");
  assert.equal(segRes.attachment?.name, "汇报模板.pptx");

  const cqRes = onebotSegmentsToMessage("[CQ:at,qq=10001,name=小林] 明天下午三点开会");
  assert.equal(cqRes.text, "@小林 明天下午三点开会");

  const grpEnv = convertOneBotEventToEnvelope(
    {
      post_type: "message",
      message_type: "group",
      self_id: 20001,
      group_id: 888001,
      group_name: "课题讨论群",
      user_id: 10002,
      message_id: 501,
      time: 1798365000,
      sender: { card: "组长甲", nickname: "甲" },
      message: [{ type: "text", data: { text: "周五中午前发初稿" } }],
    },
    { selfUin: "20001" },
  );
  assert.ok(grpEnv);
  assert.equal(grpEnv.platform, "qq");
  assert.equal(grpEnv.conversationType, "group");
  assert.equal(grpEnv.conversationName, "课题讨论群");
  assert.equal(grpEnv.sender.name, "组长甲");
  assert.equal(grpEnv.sender.isSelf, false);

  const fileEnv = convertOneBotEventToEnvelope(
    {
      post_type: "notice",
      notice_type: "group_upload",
      self_id: 20001,
      group_id: 888001,
      user_id: 10002,
      time: 1798365010,
      file: { id: "f1", name: "实验数据表.xlsx" },
    },
    { selfUin: "20001", groupNameMap: new Map([["888001", "课题讨论群"]]) },
  );
  assert.ok(fileEnv);
  assert.equal(fileEnv.kind, "file");
  assert.equal(fileEnv.attachment?.name, "实验数据表.xlsx");
});

test("🐧 QQ 官方 .txt 导出解析 + 群白名单/屏蔽词过滤 + localOnly 保护", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-qq-test-"));
  _resetChannelBusForTest({ cursorPath: path.join(tmp, "cursors.json"), inboxDir: path.join(tmp, "inbox") });
  _resetQqConnectorForTest({ configPath: path.join(tmp, "qq-connector.json") });

  try {
    const sampleTxt = [
      "================================================================",
      "消息分组:QQ群",
      "================================================================",
      "消息对象:课程汇报小组",
      "================================================================",
      "",
      "2026-12-27 14:20:05 队友甲(100001)",
      "周二中午前大家把各自PPT发群里",
      "",
      "2026-12-27 14:22:10 林小橙(200002)",
      "好的，我负责1-3部分",
    ].join("\n");

    const parsed = parseQqTxtExport(sampleTxt, { selfNames: ["林小橙"] });
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].conversationType, "group");
    assert.equal(parsed[0].conversationName, "课程汇报小组");
    assert.equal(parsed[0].sender.isSelf, false);
    assert.equal(parsed[1].sender.isSelf, true);

    const recorded: Array<{ sourceLabel: string; doing: string; points: string[]; localOnly?: boolean }> = [];
    const helped: ChannelHelpSeg[] = [];
    const deps = {
      record: (x: { sourceLabel: string; doing: string; points: string[]; localOnly?: boolean }) => recorded.push(x),
      recentLines: () => [],
      onHelp: (seg: ChannelHelpSeg) => helped.push(seg),
      now: Date.parse("2026-12-27T15:00:00+08:00"),
    };

    const imp = importQqTranscript({ content: sampleTxt, selfNames: ["林小橙"], deps });
    assert.equal(imp.parsedCount, 2);
    assert.equal(imp.accepted, 2);
    assert.equal(helped.length, 1);
    assert.equal(helped[0].from, "QQ群「课程汇报小组」");

    const impDup = importQqTranscript({ content: sampleTxt, selfNames: ["林小橙"], deps });
    assert.equal(impDup.accepted, 0);
    assert.equal(impDup.deduped, 2);

    updateQqConfig({ notifyBlockKeywords: ["刷屏游戏群"], notifyAllowGroups: ["科研"] });
    const blockedRes = ingestQqNotificationEnvelope({
      platform: "qq",
      conversationId: "grp:刷屏游戏群",
      conversationName: "刷屏游戏群",
      conversationType: "group",
      sender: { name: "路人", isSelf: false },
      sentAt: Date.parse("2026-12-27T15:10:00+08:00"),
      text: "今晚开黑吗",
    }, deps);
    assert.equal(blockedRes.accepted, 0);

    const allowedRes = ingestQqNotificationEnvelope({
      platform: "qq",
      conversationId: "grp:科研讨论群",
      conversationName: "科研讨论群",
      conversationType: "group",
      sender: { name: "师兄", isSelf: false },
      sentAt: Date.parse("2026-12-27T15:11:00+08:00"),
      text: "明早九点组会",
    }, deps);
    assert.equal(allowedRes.accepted, 1);

    const helpBefore = helped.length;
    updateQqConfig({ localOnly: true, notifyAllowGroups: [] });
    const localRes = ingestQqNotificationEnvelope({
      platform: "qq",
      conversationId: "dm:同事乙",
      conversationName: "同事乙",
      conversationType: "dm",
      sender: { name: "同事乙", isSelf: false },
      sentAt: Date.parse("2026-12-27T15:12:00+08:00"),
      text: "内部文档发你了",
    }, deps);
    assert.equal(localRes.accepted, 1);
    assert.equal(localRes.localOnlyCount, 1);
    assert.equal(helped.length, helpBefore, "localOnly 严禁触发云端 onHelp");
  } finally {
    _resetQqConnectorForTest();
    _resetChannelBusForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("🐧 OneBot 11 只读拉群/拉历史 + 本机回环 Webhook 鉴权与状态接口", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-qq-ob-"));
  _resetChannelBusForTest({ cursorPath: path.join(tmp, "cursors.json"), inboxDir: path.join(tmp, "inbox") });
  _resetQqConnectorForTest({ configPath: path.join(tmp, "qq-connector.json") });

  try {
    updateQqConfig({
      enabled: true,
      mode: "onebot",
      onebotHttpUrl: "http://127.0.0.1:3000",
      onebotToken: "secret-demo-token",
      groupMode: "selected",
    });

    const mockFetch = async (url: string) => {
      if (url.endsWith("/get_login_info")) {
        return { ok: true, status: 200, json: async () => ({ status: "ok", retcode: 0, data: { user_id: 20001, nickname: "林小橙" } }) };
      }
      if (url.endsWith("/get_group_list")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: "ok",
            retcode: 0,
            data: [
              { group_id: 9001, group_name: "项目核心群", member_count: 12 },
              { group_id: 9002, group_name: "未勾选闲聊群", member_count: 80 },
            ],
          }),
        };
      }
      if (url.endsWith("/get_group_msg_history")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: "ok",
            retcode: 0,
            data: {
              messages: [
                {
                  message_id: 7001,
                  user_id: 10002,
                  time: 1798366000,
                  sender: { card: "队友丙" },
                  message: [{ type: "text", data: { text: "周四下午汇报 PPT 请提前发我" } }],
                },
              ],
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const probe = await testOneBotConnection(mockFetch);
    assert.equal(probe.ok, true);
    assert.equal(probe.selfUin, "20001");
    assert.equal(probe.groupCount, 2);

    updateQqConfig({ toggleGroupId: "9001", groupEnabled: true });
    const recorded: string[] = [];
    const deps = {
      record: (x: { doing: string }) => recorded.push(x.doing),
      recentLines: () => [],
      onHelp: () => {},
      now: Date.parse("2026-12-27T16:00:00+08:00"),
    };

    const dropUnchecked = ingestOneBotEvents([{
      post_type: "message",
      message_type: "group",
      group_id: 9002,
      user_id: 10009,
      time: 1798366050,
      sender: { nickname: "路人" },
      message: "随便水一句",
    }], deps);
    assert.equal(dropUnchecked.accepted, 0);

    const synced = await pullOneBotHistoryNow({ fetchFn: mockFetch, deps });
    assert.equal(synced.ok, true);
    assert.equal(synced.groupsPolled, 1);
    assert.equal(synced.accepted, 1);
    assert.equal(recorded[0], "QQ群聊·项目核心群");

    const server = http.createServer((req, res) => {
      void handleQqHttpRequest(req, res, deps).then((handled) => {
        if (!handled) { res.statusCode = 404; res.end(); }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const stRes = await fetch(`http://127.0.0.1:${port}/api/qq/status`);
      const stJson = (await stRes.json()) as { ok: boolean; config: { hasOnebotToken: boolean; onebotToken?: string } };
      assert.equal(stJson.ok, true);
      assert.equal(stJson.config.hasOnebotToken, true);
      assert.equal(stJson.config.onebotToken, undefined, "状态接口绝不回传明文 Token");

      const unauth = await fetch(`http://127.0.0.1:${port}/api/qq/onebot-event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ post_type: "message", message_type: "group", group_id: 9001, user_id: 10002, message_id: 7002, time: 1798366100, sender: { card: "队友丙" }, message: "记得带电脑" }),
      });
      assert.equal(unauth.status, 401);

      const authed = await fetch(`http://127.0.0.1:${port}/api/qq/onebot-event`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer secret-demo-token" },
        body: JSON.stringify({ post_type: "message", message_type: "group", group_id: 9001, user_id: 10002, message_id: 7002, time: 1798366100, sender: { card: "队友丙" }, message: "记得带电脑" }),
      });
      assert.equal(authed.status, 200);
      const aj = (await authed.json()) as { ok: boolean; accepted: number };
      assert.equal(aj.accepted, 1);
      assert.equal(getQqStatusView().stats.onebotMessages, 2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    _resetQqConnectorForTest();
    _resetChannelBusForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
