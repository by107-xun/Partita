import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { askedAboutObserved, pickObserved, type RecallItem } from "../observed/recall";
import { _resetNotifyForTest, appSkipped, defaultSkipWhy, handlePhoneNotification, isClutterNotification, isDuplicateChatNotice, isPromoNotification, noticeLine, phoneNoticesView, setNoticeApp } from "./notifications";
import { extractActionableNotification } from "./notifyAction";
import { pushPhoneNotice } from "./notice";
import { addSteps, motionOf, type StepState } from "./steps";

const none = { skip: [], allow: [] };
const AT = Date.parse("2026-09-21T09:00:00+08:00");
const n = (o: Partial<{ pkg: string; app: string; title: string; text: string; at: number }>) => ({ pkg: "com.example.delivery", app: "快递助手", title: "包裹到了", text: "放在楼下柜子", at: AT, ...o });

test("🔔 一条通知变成一句话，验证码滤掉", () => {
  assert.equal(noticeLine(n({}), none), "快递助手的通知：包裹到了：放在楼下柜子");
  assert.equal(noticeLine(n({ title: "", text: "只有正文" }), none), "快递助手的通知：只有正文");
  assert.equal(noticeLine(n({ title: "同一句", text: "同一句" }), none), "快递助手的通知：同一句");
  const code = noticeLine(n({ title: "短信", text: "你的验证码是 482913，五分钟内有效" }), none)!;
  assert.ok(!code.includes("482913"), code);
  assert.match(code, /已滤掉/);
});

test("🔔 系统、充电下载、空的不存；微信和银行默认不读，能改", () => {
  assert.equal(noticeLine(n({ pkg: "com.android.systemui" }), none), null);
  assert.equal(noticeLine(n({ pkg: "com.partita.phone" }), none), null);
  assert.equal(noticeLine(n({ title: "", text: "" }), none), null);
  assert.equal(noticeLine(n({ text: "正在下载 40%" }), none), null);
  assert.ok(defaultSkipWhy("com.tencent.mm", "微信"));
  assert.ok(defaultSkipWhy("com.example.x", "某某银行"));
  assert.ok(defaultSkipWhy("com.eg.android.AlipayGphone", "支付宝"));
  assert.equal(defaultSkipWhy("com.example.delivery", "快递助手"), "");
  assert.equal(noticeLine(n({ pkg: "com.tencent.mm", app: "微信" }), none), null);
  assert.ok(noticeLine(n({ pkg: "com.tencent.mm", app: "微信" }), { skip: [], allow: ["com.tencent.mm"] }));
  assert.equal(appSkipped("com.example.delivery", "快递助手", { skip: ["com.example.delivery"], allow: [] }), true);
});

test("🔔 过滤运营商/营销广告短信，同时保留快递、出行、挂号与欠费实用通知", () => {
  assert.equal(isPromoNotification("信息", "10086", "登录移动APP领AI豆，限时福利等你来拿，回复TD退订"), true);
  assert.equal(noticeLine(n({ pkg: "com.android.mms", app: "信息", title: "10086", text: "登录移动APP领AI豆，积分兑换好礼" }), none), null);
  assert.equal(noticeLine(n({ pkg: "com.android.mms", app: "信息", title: "商城", text: "双十二大促满300减50优惠券限时抢购，回复TD退订" }), none), null);
  assert.ok(noticeLine(n({ pkg: "com.android.mms", app: "信息", title: "菜鸟驿站", text: "您的快递已到南门驿站，凭取件码领取" }), none));
  assert.ok(noticeLine(n({ pkg: "com.android.mms", app: "信息", title: "航旅提醒", text: "您预订的CA1234航班将于明日15:20起飞，请提前办理值机" }), none));
  assert.ok(noticeLine(n({ pkg: "com.android.mms", app: "信息", title: "医院通知", text: "您预约的周六上午口腔科复诊请按时签到" }), none));
});

test("🔔 杂项噪音拦截与微信/QQ 跨渠道防重：拦截纯图片占位/QQ空间动态/设备杂项，且与电脑聊天库同文自动去重", () => {
  assert.equal(isClutterNotification("QQ", "小张", "[图片]"), true);
  assert.equal(isClutterNotification("QQ", "QQ空间那年今日", "9年前你写下了1段回忆"), true);
  assert.equal(noticeLine(n({ pkg: "com.tencent.mobileqq", app: "QQ", title: "小张", text: "[图片]" }), none), null);
  assert.equal(noticeLine(n({ pkg: "com.iqoo.powersaving", app: "电池", title: "省电", text: "已开启省电模式" }), none), null);
  assert.ok(noticeLine(n({ pkg: "com.chaoxing.mobile", app: "学习通", title: "作业提醒", text: "《工程伦理》第3次作业明晚截止" }), none));

  const dup = isDuplicateChatNotice(
    { pkg: "com.tencent.mm", title: "小林", text: "小林: 明天下午两点东楼开会别忘了", at: AT },
    [{ sourceLabel: "微信·小林", text: "小林：明天下午两点东楼开会别忘了", atMs: AT - 15_000 }],
  );
  assert.equal(dup, true);
  const distinct = isDuplicateChatNotice(
    { pkg: "com.tencent.mm", title: "小林", text: "小林: 帮我带一份打印稿", at: AT },
    [{ sourceLabel: "微信·小林", text: "小林：明天下午两点东楼开会别忘了", atMs: AT - 15_000 }],
  );
  assert.equal(distinct, false);
});

test("🔔 同样的一小时内只存一次；没读的 App 也在列表里能打开；隔了一小时再存", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "notify-"));
  _resetNotifyForTest(path.join(d, "n.json"));
  const wrote: string[] = [];
  const w = (l: string) => { wrote.push(l); };
  assert.equal(handlePhoneNotification(n({}), w), true);
  assert.equal(handlePhoneNotification(n({ at: AT + 60_000 }), w), false);
  assert.equal(handlePhoneNotification(n({ at: AT + 2 * 3_600_000 }), w), true);
  assert.equal(handlePhoneNotification(n({ pkg: "com.tencent.mm", app: "微信", at: AT + 1 }), w), false);
  assert.equal(wrote.length, 2);
  const view = phoneNoticesView();
  assert.equal(view.apps.find((a) => a.pkg === "com.tencent.mm")?.skipped, true);
  assert.equal(view.apps.find((a) => a.pkg === "com.example.delivery")?.n, 3);
  setNoticeApp("com.example.delivery", false);
  setNoticeApp("com.tencent.mm", true);
  assert.equal(handlePhoneNotification(n({ text: "新的一条", at: AT + 3 * 3_600_000 }), w), false);
  assert.equal(handlePhoneNotification(n({ pkg: "com.tencent.mm", app: "微信", at: AT + 3 * 3_600_000 }), w), true);
  _resetNotifyForTest(path.join(d, "n.json"));
  assert.equal(phoneNoticesView().apps.find((a) => a.pkg === "com.example.delivery")?.skipped, true);
  _resetNotifyForTest(null);
  fs.rmSync(d, { recursive: true, force: true });
});

const item = (o: Partial<RecallItem>): RecallItem => ({ id: "x", channel: "notify", statement: "快递助手的通知：包裹到了", doing: "手机收到通知", sourceLabel: "快递助手", confidence: 0.6, fromMs: AT, groupId: "g", vec: null, lastRecalledAt: null, ...o });

test("🔔 他问起才答；没问时不顺带提；学校的通知不算手机通知", () => {
  const asked = askedAboutObserved("手机上有什么通知");
  assert.equal(asked.asked, true);
  assert.equal(asked.channel, "notify");
  assert.notEqual(askedAboutObserved("学校的通知说了什么").channel, "notify");
  const q = { bigrams: ["快递", "包裹", "通知"], vec: null, now: AT + 60_000, proactive: false };
  assert.equal(pickObserved([item({})], { ...q, asked }).length, 1);
  assert.equal(pickObserved([item({})], { ...q, asked: askedAboutObserved("包裹到了吗快递助手通知") }).length, 0);
});

const empty: StepState = { days: {}, pieces: [], lastAt: 0 };

test("🚶 步数按北京时间算到当天，重发的不算，离谱的不算", () => {
  let s = addSteps(empty, { delta: 300, sinceMs: AT - 300_000, atMs: AT });
  assert.equal(s.days["2026-09-21"], 300);
  s = addSteps(s, { delta: 300, sinceMs: AT - 300_000, atMs: AT });
  assert.equal(s.days["2026-09-21"], 300, "同一时刻重发");
  assert.equal(addSteps(s, { delta: 99_999, sinceMs: AT, atMs: AT + 1 }), s);
  assert.equal(addSteps(s, { delta: 0, sinceMs: AT, atMs: AT + 1 }), s);
  const night = Date.parse("2026-09-21T23:59:00+08:00");
  s = addSteps(s, { delta: 10, sinceMs: night - 60_000, atMs: night });
  s = addSteps(s, { delta: 20, sinceMs: night, atMs: night + 120_000 });
  assert.equal(s.days["2026-09-21"], 310);
  assert.equal(s.days["2026-09-22"], 20);
});

test("🚶 走路、坐车、手机没动、不知道", () => {
  const walk = [{ at: AT, steps: 500, ms: 300_000 }];
  assert.equal(motionOf(walk, [], AT + 60_000), "walking");
  assert.equal(motionOf(walk, [], AT + 30 * 60_000), null, "太久以前的不算这会儿");
  const few = [{ at: AT, steps: 10, ms: 300_000 }];
  assert.equal(motionOf(few, [], AT + 60_000), "still");
  const stay = (lat: number, from: number, last: number) => ({ lat, lon: 121, from, last }) as never;
  const moved = [stay(31, AT - 1_200_000, AT - 600_000), stay(31.05, AT, AT)];
  assert.equal(motionOf(few, moved, AT + 60_000), "riding");
  assert.equal(motionOf([], [], AT), null);
});

test("🚴 多源运动融合：骑行 / 跑步 / 爬楼 / 堵车坐车 / 车机蓝牙 / 双端计步不翻倍", () => {
  const few = [{ at: AT, steps: 8, ms: 300_000 }];
  assert.equal(
    motionOf(few, [], AT + 30_000, {
      gpsSpeedMps: 4.2,
      gpsSpeedAt: AT + 20_000,
      watch: { onWrist: true, charging: false, motionMg: 75, motionHint: "cycling_like", cadenceSpm: 0, at: AT + 20_000 },
    }),
    "cycling",
  );
  assert.equal(
    motionOf(few, [], AT + 30_000, {
      gpsSpeedMps: 4.2,
      gpsSpeedAt: AT + 20_000,
      watch: { onWrist: true, charging: false, motionMg: 12, motionHint: "still", cadenceSpm: 0, heartRateBpm: 68, restingBpm: 64, at: AT + 20_000 },
    }),
    "riding",
  );
  assert.equal(
    motionOf(few, [], AT + 30_000, { gpsSpeedMps: 4.5, gpsSpeedAt: AT + 20_000, carConnected: true }),
    "riding",
  );
  assert.equal(
    motionOf([], [], AT + 30_000, {
      watch: { onWrist: true, charging: false, motionMg: 82, motionHint: "cycling_like", cadenceSpm: 0, ambientLux: 6500, at: AT + 20_000 },
    }),
    "cycling",
  );
  assert.equal(
    motionOf([], [], AT + 30_000, {
      watch: { onWrist: true, charging: false, motionMg: 420, cadenceSpm: 158, motionHint: "running", at: AT + 20_000 },
    }),
    "running",
  );
  assert.equal(
    motionOf([], [], AT + 30_000, {
      watch: { onWrist: true, charging: false, motionMg: 140, cadenceSpm: 72, altitudeDeltaM: 4.2, altitudeAt: AT + 25_000, motionHint: "climbing", at: AT + 25_000 },
    }),
    "climbing",
  );
  let st = addSteps(empty, { delta: 400, source: "phone", sinceMs: AT - 300_000, atMs: AT });
  st = addSteps(st, { steps: 350, source: "watch", sinceMs: AT - 300_000, atMs: AT + 1_000 });
  assert.equal(st.days["2026-09-21"], 400);
  assert.equal(st.watchDays?.["2026-09-21"], 350);
});

test("📣 推提醒：连着才算推了", () => {
  const sent: unknown[] = [];
  assert.equal(pushPhoneNotice("带伞", "桌宠", () => [{ send: (m: unknown) => { sent.push(m); } } as never]), true);
  assert.equal((sent[0] as { type: string; text: string }).text, "带伞");
  assert.equal(pushPhoneNotice("带伞", "桌宠", () => []), false);
  assert.equal(pushPhoneNotice("  ", "桌宠", () => [{ send: () => undefined } as never]), false);
});

test("🚫 菜鸟广告通知拦截：绝不因为 App 名叫「菜鸟」就放行裹酱/果园/万人团/寄件立减广告，但保留真实物流与签收", () => {
  assert.equal(isPromoNotification("菜鸟", "裹酱积分提醒", "您的500裹酱即将过期，0元领2个碗"), true);
  assert.equal(isPromoNotification("菜鸟", "菜鸟果园", "免费领水果，浇水领现金红包"), true);
  assert.equal(isPromoNotification("菜鸟", "万人团特惠", "您有一个福利包裹待领取，满20减10"), true);
  assert.equal(isPromoNotification("菜鸟", "寄件优惠", "新人寄件立减5元优惠券"), true);
  assert.equal(isPromoNotification("小V建议", "快递提醒", "您有新的快递了，点击查看：申通快递:773000011110739"), false);
  assert.equal(isPromoNotification("菜鸟", "签收通知", "您好，您的包裹已在青石大学菜鸟驿站办理签收手续"), false);
  assert.equal(isPromoNotification("菜鸟", "取件通知", "取件码 12-3-4088，请及时取件"), false);
});

test("📦 [PARCEL_SCREEN] 兼容透传通知不进见闻库普通通知流，直接分流给快递管家", () => {
  const written: string[] = [];
  const saved = handlePhoneNotification(
    {
      pkg: "com.cainiao.wireless",
      app: "菜鸟",
      title: "[PARCEL_SCREEN]",
      text: "菜鸟果园\n免费领水果\n跳过广告",
      at: AT + 999_000,
    },
    (line) => written.push(line),
  );
  assert.equal(saved, false);
  assert.equal(written.length, 0, "[PARCEL_SCREEN] 绝不污染见闻库通知列表");
});

test("🚨 高风险告警短信（云账户欠费/停服/出行取消延误）直通紧急行动提炼，同时严拦充值促销与验证码", () => {
  assert.equal(isPromoNotification("信息", "云服务商", "【星河云】您的账户已欠费 18.50 元，请尽快充值以免影响服务停服"), false);
  const arrears = extractActionableNotification({
    pkg: "com.android.mms",
    app: "信息",
    title: "星河云",
    text: "您的账户已欠费 18.50 元，请尽快充值以免影响服务停服",
    at: AT,
  }, AT);
  assert.ok(arrears);
  assert.equal(arrears!.kind, "alert");
  assert.equal(arrears!.urgent, true);
  assert.match(arrears!.title, /欠费\/停服提醒/);

  const delay = extractActionableNotification({
    pkg: "com.android.mms",
    app: "信息",
    title: "航旅通知",
    text: "您预订的MU5123航班因天气原因延误2小时，请关注登机口变更",
    at: AT,
  }, AT);
  assert.ok(delay);
  assert.equal(delay!.kind, "alert");
  assert.equal(delay!.urgent, true);

  assert.equal(
    extractActionableNotification({
      pkg: "com.android.mms",
      app: "信息",
      title: "运营活动",
      text: "限时充值立减30元，特惠续费会员送积分，回复TD退订",
      at: AT,
    }, AT),
    null,
  );
  assert.equal(
    extractActionableNotification({
      pkg: "com.android.mms",
      app: "信息",
      title: "星河云",
      text: "您的账户欠费验证验证码是 901234",
      at: AT,
    }, AT),
    null,
  );
});
