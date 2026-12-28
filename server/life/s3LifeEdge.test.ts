import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  _setBriefingStatePathForTest,
  buildDailyBriefing,
  getBriefingPrefs,
  parseRssTitles,
  pickDueScheduledBriefing,
  saveBriefingPrefs,
} from "../context/dailyBriefing";
import { buildFreeBusyIcs } from "../schedule/icsExport";
import {
  _resetWorkWechatBatchForTest,
  enqueueSilentWechatItem,
  flushWorkWechatBatch,
  peekWorkWechatBatch,
} from "../wechat/workBatch";
import {
  _resetTunnelWatchForTest,
  checkRelayTunnelNow,
  evaluateTunnelChange,
} from "../phone/tunnelWatch";

test("🌅 每日早间简报播报开关 + RSS 头条解析 + 禁用时不触发推送", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-s34-brief-"));
  _setBriefingStatePathForTest(path.join(tmpDir, "briefing-state.json"));
  try {
    const saved = saveBriefingPrefs({
      morningEnabled: false,
      voiceSpeakMorning: true,
      includeNewsDigest: true,
      newsTopics: ["AI", "芯片"],
    });
    assert.equal(saved.morningEnabled, false);
    assert.equal(saved.voiceSpeakMorning, true);
    assert.equal(getBriefingPrefs().includeNewsDigest, true);

    const morning0815 = Date.parse("2026-12-24T08:15:00+08:00");
    assert.equal(pickDueScheduledBriefing(morning0815), null, "关闭早间简报开关时不得触发");

    saveBriefingPrefs({ morningEnabled: true });
    assert.equal(pickDueScheduledBriefing(morning0815), "morning");

    const titles = parseRssTitles("<rss><channel><item><title><![CDATA[开源端侧语音模型新突破]]></title></item><item><title>桌面智能体标准草案发布</title></item></channel></rss>");
    assert.deepEqual(titles, ["开源端侧语音模型新突破", "桌面智能体标准草案发布"]);

    const b = buildDailyBriefing("morning", morning0815, { timetable: [], openTodos: [], weather: null, runs: [], turnTracked: [], news: titles });
    assert.match(b.summary, /早报速览：开源端侧语音模型新突破｜桌面智能体标准草案发布/);
  } finally {
    _setBriefingStatePathForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("🔒 只读脱敏 Free/Busy .ics 订阅：只暴露忙碌时段，彻底剔除标题、教室、老师与备注", () => {
  const now = Date.parse("2026-12-24T09:00:00+08:00");
  const ics = buildFreeBusyIcs({
    now,
    tz: "Asia/Shanghai",
    timetable: [
      { id: "c1", course: "机密项目评审课", weekday: 4, start: "13:30", end: "15:10", place: "实验楼808", teacher: "林教授", source: "手打", createdAt: now },
    ],
    todos: [
      {
        id: 7,
        what: "去医院复诊拿私密检验单",
        dueAt: "2026-12-25T02:00:00.000Z",
        createdAt: "2026-12-24T00:00:00.000Z",
        origin: "told",
        originNote: "私密备注",
        confidence: 1,
        discharge: "at_time",
        state: "open",
        askedAt: "",
        leadMin: 15,
        remindedAt: "",
        closedAt: "",
        closedWhy: "",
      },
    ],
    recurring: [],
  });
  assert.match(ics, /SUMMARY:忙碌/);
  assert.match(ics, /TRANSP:OPAQUE/);
  assert.match(ics, /CLASS:PRIVATE/);
  assert.doesNotMatch(ics, /机密项目评审课|实验楼808|林教授|医院复诊|检验单|VALARM/);
});

test("🔕 上班地理围栏私人微信静默攒批：去重入队并在离开时合并汇总释放", () => {
  _resetWorkWechatBatchForTest();
  const now = Date.now();
  enqueueSilentWechatItem({ from: "微信·同学甲", preview: "晚上吃火锅吗", kind: "todo", atMs: now });
  enqueueSilentWechatItem({ from: "微信·同学甲", preview: "晚上吃火锅吗", kind: "todo", atMs: now + 30_000 });
  enqueueSilentWechatItem({ from: "微信群「羽毛球」", preview: "周六球场定好了", kind: "help", atMs: now + 60_000 });
  assert.equal(peekWorkWechatBatch().count, 2);

  const flushed = flushWorkWechatBatch();
  assert.ok(flushed);
  assert.equal(flushed.count, 2);
  assert.match(flushed.summary, /静默攒下 2 条私人微信动态/);
  assert.match(flushed.summary, /1 条疑似待办/);
  assert.equal(peekWorkWechatBatch().count, 0);
});

test("🌐 公网中转 IP / 隧道变动提醒：准确捕捉 DNS IP 变更、持续断连与恢复在线", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-s34-tunnel-"));
  _resetTunnelWatchForTest(path.join(tmpDir, "tunnel-watch.json"));
  try {
    const t0 = 1_700_000_000_000;
    const ev1 = await checkRelayTunnelNow({
      relayUrlOverride: "wss://relay.example.test:8443",
      relayStateOverride: "online",
      resolveFn: async () => ["203.0.113.10"],
      now: t0,
    });
    assert.ok(ev1);
    assert.equal(ev1.changed, false);

    const ev2 = await checkRelayTunnelNow({
      relayUrlOverride: "wss://relay.example.test:8443",
      relayStateOverride: "online",
      resolveFn: async () => ["203.0.113.99"],
      now: t0 + 60_000,
    });
    assert.ok(ev2);
    assert.equal(ev2.changed, true);
    assert.equal(ev2.alerts[0].kind, "dns_ip_changed");
    assert.match(ev2.alerts[0].message, /203\.0\.113\.10 → 203\.0\.113\.99/);

    const offStart = evaluateTunnelChange(ev2.next, { relayUrl: "wss://relay.example.test:8443", relayState: "offline" }, t0 + 120_000);
    assert.equal(offStart.changed, false);
    const offLong = evaluateTunnelChange(offStart.next, { relayUrl: "wss://relay.example.test:8443", relayState: "offline" }, t0 + 120_000 + 240_000);
    assert.equal(offLong.changed, true);
    assert.equal(offLong.alerts[0].kind, "relay_sustained_offline");
    const backOnline = evaluateTunnelChange(offLong.next, { relayUrl: "wss://relay.example.test:8443", relayState: "online" }, t0 + 120_000 + 300_000);
    assert.equal(backOnline.changed, true);
    assert.equal(backOnline.alerts[0].kind, "relay_recovered");
  } finally {
    _resetTunnelWatchForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
