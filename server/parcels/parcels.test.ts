import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { extractActionableNotification } from "../phone/notifyAction";
import {
  extractAllPickupCodes,
  extractPickupCode,
  extractStation,
  extractTrackingNumbers,
  inferCarrierFromTrackingNo,
  isParcelAdNoise,
  looksLikeParcelAdPage,
  looksLikeParcelScreenshot,
  parseParcelSignal,
  parseParcelSignals,
  stripParcelAdNoiseLines,
} from "./parser";
import {
  _setParcelsFileForTest,
  deleteParcel,
  getTrackingStatus,
  ingestParcelText,
  learnParcelStationLocation,
  listParcels,
  listParcelStations,
  markParcelPickedUp,
  parcelGeofenceHint,
  parcelQueryContext,
  pollParcelsNow,
  saveTrackingConfig,
  upsertManualParcel,
} from "./store";
import {
  _resetParcelGeofenceProbeForTest,
  evaluateParcelGeofenceOnWhere,
  learnStationFromPickup,
} from "./geofence";
import { formatCloudParcelMemoryLine, formatParcelQueryContext, matchParcelGeofence } from "./query";
import { nameFromRegeo, stationPoisFromRegeo } from "../wherePlace";
import { classifyTrackingTraces, dueParcelsForPoll } from "./tracker";
import { parseVoiceCapabilityIntent } from "../voice/voiceCapabilities";

const T0 = Date.parse("2026-12-18T10:00:00+08:00");

test("🔍 快递截图与通知解析：精准识别各大快递单号、取件码、驿站名，绝不误把手机号/验证码/日期当单号或取件码", () => {
  assert.equal(inferCarrierFromTrackingNo("SF1420987654321"), "顺丰");
  assert.equal(inferCarrierFromTrackingNo("JDVA09123456789"), "京东物流");
  assert.equal(inferCarrierFromTrackingNo("YT7482910384756"), "圆通");
  assert.equal(inferCarrierFromTrackingNo("78812345678901"), "中通");

  const shotText = "物流详情\n顺丰速运 运单号：SF1420987654321\n商品名称：机械键盘轴体\n2026-12-18 已发往青石转运中心\n收件人电话 13812345678";
  assert.equal(looksLikeParcelScreenshot(shotText, "手机购物物流页面截图"), true);
  assert.deepEqual(extractTrackingNumbers(shotText), ["SF1420987654321"]);
  assert.equal(extractPickupCode(shotText), "");

  assert.equal(extractPickupCode("您的登录验证码是 482913，五分钟内有效"), "");
  assert.equal(extractPickupCode("您的包裹已到达南门菜鸟驿站，取件码：3-2-1048，请凭码领取"), "3-2-1048");
  assert.equal(extractStation("您的包裹已到达南门菜鸟驿站，取件码：3-2-1048"), "南门菜鸟驿站");

  assert.equal(looksLikeParcelScreenshot("2026学期课表 星期一 星期二 第1节 统计学 第2节 英语", "课程表"), false);

  assert.equal(parseParcelSignal({ text: "菜鸟裹裹双十二寄件立减5元", sourceLabel: "菜鸟", origin: "notify" }), null);
});

test("📦 快递全生命周期闭环：截图自动记单号(在途) → 通知尾号命中升级待取件(取件码) → 到驿站围栏提醒 → 签收自动归档", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-parcels-"));
  _setParcelsFileForTest(path.join(dir, "parcels.json"));
  try {
    const r1 = ingestParcelText({
      text: "查看物流\n顺丰速运 运单号：SF1420987654321\n商品名称：无线鼠标\n已揽收，运输中",
      desc: "购物 App 物流详情截图",
      origin: "screenshot",
      atMs: T0,
    });
    assert.ok(r1);
    assert.equal(r1.parcel.status, "waiting_arrival");
    assert.equal(r1.parcel.trackingNo, "SF1420987654321");
    assert.equal(r1.parcel.carrier, "顺丰");
    assert.equal(r1.parcel.itemSummary, "无线鼠标");

    const r2 = ingestParcelText({
      text: "【菜鸟驿站】尾号4321的顺丰包裹已到达青石南门菜鸟驿站，取件码 5-1-2088，请及时取件",
      sourceLabel: "信息",
      origin: "notify",
      atMs: T0 + 24 * 3_600_000,
    });
    assert.ok(r2);
    assert.equal(r2.created, false, "应按尾号自动合并到先前截图记下的单号记录，而非重复新建");
    assert.equal(r2.parcel.id, r1.parcel.id);
    assert.equal(r2.parcel.status, "ready_for_pickup");
    assert.equal(r2.parcel.pickupCode, "5-1-2088");
    assert.equal(r2.parcel.station, "青石南门菜鸟驿站");
    assert.deepEqual(r2.parcel.origins, ["screenshot", "notify"]);

    const ctx = parcelQueryContext("我有什么快递取件码是多少", T0 + 24 * 3_600_000 + 60_000);
    assert.match(ctx, /5-1-2088/);
    assert.match(ctx, /青石南门菜鸟驿站/);
    assert.match(ctx, /无线鼠标/);

    const hint1 = parcelGeofenceHint("青石南门菜鸟驿站", T0 + 24 * 3_600_000 + 120_000);
    assert.match(hint1, /5-1-2088/);
    const hintDup = parcelGeofenceHint("青石南门菜鸟驿站", T0 + 24 * 3_600_000 + 180_000);
    assert.equal(hintDup, "", "冷却期内不重复提醒");

    const r3 = ingestParcelText({
      text: "签收通知：您在青石南门菜鸟驿站取件成功，尾号4321包裹已出库",
      sourceLabel: "菜鸟",
      origin: "notify",
      atMs: T0 + 24 * 3_600_000 + 300_000,
    });
    assert.ok(r3);
    assert.equal(r3.parcel.id, r1.parcel.id);
    assert.equal(r3.parcel.status, "picked_up");
    assert.equal(listParcels(T0 + 24 * 3_600_000 + 300_000).filter((p) => p.status !== "picked_up").length, 0);

    const man = upsertManualParcel({ trackingNo: "YT9988776655443", itemSummary: "教材", now: T0 });
    assert.ok(man);
    assert.equal(man.carrier, "圆通");
    assert.equal(markParcelPickedUp(man.id, T0 + 1000)?.status, "picked_up");
    assert.equal(deleteParcel(man.id), true);
  } finally {
    _setParcelsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("⚡ 高价值实用通知结构化提炼：精准提炼学习通作业、腾讯会议、高铁航班与就诊预约，过滤广告与验证码", () => {
  const course = extractActionableNotification({
    pkg: "com.chaoxing.mobile",
    app: "学习通",
    title: "作业提醒",
    text: "《应用统计》第4次作业将于明天23:00截止提交",
    at: T0,
  }, T0);
  assert.ok(course);
  assert.equal(course.kind, "course");
  assert.ok(course.dueAt, "带截止时间的作业通知应抽出精确 dueAt");

  const meeting = extractActionableNotification({
    pkg: "com.tencent.wemeet.app",
    app: "腾讯会议",
    title: "会议提醒",
    text: "项目周会将于今天15:00即将开始，会议号 123-456-789",
    at: T0,
  }, T0);
  assert.ok(meeting);
  assert.equal(meeting.kind, "meeting");
  assert.ok(meeting.dueAt);

  const travel = extractActionableNotification({
    pkg: "com.android.mms.service",
    app: "信息",
    title: "铁路12306",
    text: "您购买的G1234次列车将于明天09:20发车，请提前检票进站",
    at: T0,
  }, T0);
  assert.ok(travel);
  assert.equal(travel.kind, "travel");
  assert.ok(travel.dueAt);

  const medical = extractActionableNotification({
    pkg: "com.android.mms.service",
    app: "信息",
    title: "医院通知",
    text: "您预约的明天上午9:30口腔科复诊已成功，请按时签到就诊",
    at: T0,
  }, T0);
  assert.ok(medical);
  assert.equal(medical.kind, "medical");

  assert.equal(
    extractActionableNotification({ pkg: "com.android.mms.service", app: "信息", title: "商城", text: "满300减50优惠券限时特惠", at: T0 }, T0),
    null,
  );
  assert.equal(
    extractActionableNotification({ pkg: "com.android.mms.service", app: "信息", title: "短信", text: "您的验证码 123456，请勿泄露", at: T0 }, T0),
    null,
  );
});

test("📸 菜鸟多件待取件列表截图 + 智能问答（「我买的电脑到了吗」「到了几个都有取件号吗」「取了几个剩几个都是什么」）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-cainiao-multi-"));
  _setParcelsFileForTest(path.join(dir, "parcels.json"));
  try {
    const laptop = ingestParcelText({
      text: "物流详情\n顺丰速运 运单号：SF1420987654321\n商品名称：笔记本电脑\n运输中",
      origin: "screenshot",
      atMs: T0 - 3_600_000,
    });
    assert.ok(laptop);
    const oldBook = upsertManualParcel({ trackingNo: "YT1122334455667", itemSummary: "专业教材", station: "青石南门菜鸟驿站", now: T0 - 7_200_000 });
    assert.ok(oldBook);
    markParcelPickedUp(oldBook.id, T0 - 1_800_000);

    const cainiaoList = [
      "青石南门菜鸟驿站",
      "5-1-2088",
      "顺丰速运 尾号4321",
      "去取件",
      "3-2-1048",
      "圆通速递",
      "蓝牙耳机",
      "1-4-0312",
      "中通快递",
      "手机保护壳",
    ].join("\n");

    assert.equal(extractAllPickupCodes(cainiaoList).length, 3);
    const parsed = parseParcelSignals({ text: cainiaoList, desc: "菜鸟待取件页面截图", origin: "screenshot" });
    assert.equal(parsed.length, 3, "一张菜鸟列表截图应拆出 3 条独立待取件");

    const res = ingestParcelText({ text: cainiaoList, desc: "菜鸟待取件页面截图", origin: "screenshot", atMs: T0 });
    assert.ok(res);
    assert.equal(res.count, 3);

    const all = listParcels(T0);
    const ready = all.filter((p) => p.status === "ready_for_pickup");
    assert.equal(ready.length, 3);
    const mergedLaptop = ready.find((p) => p.trackingNo === "SF1420987654321");
    assert.ok(mergedLaptop);
    assert.equal(mergedLaptop.itemSummary, "笔记本电脑");
    assert.equal(mergedLaptop.pickupCode, "5-1-2088");
    assert.equal(mergedLaptop.station, "青石南门菜鸟驿站");

    upsertManualParcel({ trackingNo: "JDVA00001111222", itemSummary: "充电器", station: "青石南门菜鸟驿站", status: "ready_for_pickup", now: T0 });

    const q1 = parcelQueryContext("到了几个快递都有取件号吗", T0 + 60_000);
    assert.match(q1, /待取件 4 件（其中有取件码 3 件、暂无取件码 1 件）/);

    const q2 = parcelQueryContext("我买的电脑到了吗，到了的话取件码是多少", T0 + 60_000);
    assert.match(q2, /笔记本电脑.*取件码=5-1-2088/);

    const q3 = parcelQueryContext("我都取了几个还有几个没取，都是什么", T0 + 60_000);
    assert.match(q3, /今日已取 1 件/);
    assert.match(q3, /专业教材/);
    assert.match(q3, /蓝牙耳机/);
    assert.match(q3, /手机保护壳/);
  } finally {
    _setParcelsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🚚 路径 A 自动查物流轮询：自动识别驿站代收（不误判已签收）与真正签收，并按间隔节流", async () => {
  const arrived = classifyTrackingTraces(
    [{ time: "2026-12-18 11:20", text: "快件已被青石南门菜鸟驿站代收，请及时取件" }],
    "signed",
  );
  assert.equal(arrived.state, "ready_for_pickup");
  assert.equal(arrived.station, "青石南门菜鸟驿站");

  const signed = classifyTrackingTraces(
    [{ time: "2026-12-18 14:10", text: "您已在青石南门菜鸟驿站凭取件码签收，取件成功" }],
    "signed",
  );
  assert.equal(signed.state, "picked_up");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-parcel-poll-"));
  _setParcelsFileForTest(path.join(dir, "parcels.json"));
  try {
    const p = upsertManualParcel({ trackingNo: "SF1420987654321", itemSummary: "机械键盘", now: T0 });
    assert.ok(p);
    assert.equal(dueParcelsForPoll(listParcels(T0), T0).length, 1);

    const cfg = saveTrackingConfig({ provider: "kuaidi100", apiKey: "test-key", customerId: "test-cust", phoneLast4: "8899" });
    assert.equal(cfg.configured, true);
    assert.equal(getTrackingStatus().phoneLast4Set, true);

    const notices: string[] = [];
    const s1 = await pollParcelsNow({
      now: T0 + 10_000,
      notify: (m) => notices.push(m),
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: "200",
          state: "3",
          data: [{ ftime: "2026-12-18 10:05", context: "您的快件已被青石南门菜鸟驿站代收，请尽快取件" }],
        }),
      }),
    });
    assert.equal(s1.checked, 1);
    assert.equal(s1.arrived, 1);
    assert.equal(s1.pickedUp, 0);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /机械键盘.*已到站.*青石南门菜鸟驿站/);
    assert.equal(listParcels(T0 + 10_000)[0].status, "ready_for_pickup");

    assert.equal(dueParcelsForPoll(listParcels(T0 + 300_000), T0 + 300_000).length, 0);

    const s2 = await pollParcelsNow({
      now: T0 + 2 * 3_600_000,
      notify: (m) => notices.push(m),
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: "200",
          state: "3",
          data: [{ ftime: "2026-12-18 11:30", context: "收件人已签收（凭取件码签收）" }],
        }),
      }),
    });
    assert.equal(s2.pickedUp, 1);
    assert.equal(listParcels(T0 + 2 * 3_600_000)[0].status, "picked_up");
    assert.equal(dueParcelsForPoll(listParcels(T0 + 5 * 3_600_000), T0 + 5 * 3_600_000).length, 0, "已签收不再轮询");
  } finally {
    _setParcelsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("💬 口语问取件码全命中 + 已签收仍保留原取件码 + 云端共享台账格式化", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-parcel-ask-"));
  _setParcelsFileForTest(path.join(dir, "parcels.json"));
  try {
    const p = upsertManualParcel({
      pickupCode: "88-2-4019",
      station: "菜鸟驿站",
      itemSummary: "保温杯",
      status: "ready_for_pickup",
      now: T0,
    });
    assert.ok(p);

    const naturalAsks = [
      "取件码",
      "我的取件码呢",
      "取件码多少",
      "取件码报一下",
      "告诉我取件码",
      "菜鸟取件码",
      "帮我查下取件码",
      "菜鸟那边有我的码吗",
    ];
    for (const q of naturalAsks) {
      const ctx = parcelQueryContext(q, T0 + 60_000);
      assert.match(ctx, /88-2-4019/, `问法「${q}」必须注入取件码台账`);
    }

    const memLine = formatCloudParcelMemoryLine(listParcels(T0 + 60_000), T0 + 60_000);
    assert.match(memLine, /取件码/);
    assert.match(memLine, /88-2-4019/);
    assert.match(memLine, /菜鸟驿站/);

    markParcelPickedUp(p.id, T0 + 120_000);
    const afterCtx = formatParcelQueryContext("我的取件码呢", listParcels(T0 + 180_000), T0 + 180_000);
    assert.match(afterCtx, /原取件码=88-2-4019/);
    assert.match(afterCtx, /已签收/);
  } finally {
    _setParcelsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("📍 驿站围栏增强：通用路名/楼栋名下靠已学坐标命中 + 首次外出主动搜附近160m驿站并自学习 + 逆地理子POI提取", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-parcel-geo-"));
  _setParcelsFileForTest(path.join(dir, "parcels.json"));
  _resetParcelGeofenceProbeForTest();
  try {
    const p1 = upsertManualParcel({
      pickupCode: "12-4-7788",
      station: "菜鸟驿站",
      itemSummary: "数据线",
      status: "ready_for_pickup",
      now: T0,
    });
    assert.ok(p1);

    const pushed: string[] = [];
    let searchCalls = 0;
    const r1 = evaluateParcelGeofenceOnWhere({
      labels: ["青石大道", "东区3栋"],
      lat: 30.1234,
      lon: 120.1234,
      accuracyM: 20,
      isAtHome: false,
      now: T0 + 10_000,
      searchPois: async (_at, kw) => {
        searchCalls++;
        assert.equal(kw, "菜鸟驿站");
        return [{ name: "菜鸟驿站(东区3栋店)", distM: 42, category: "生活服务", lat: 30.1235, lon: 120.1235 }];
      },
      pushNotice: (txt) => pushed.push(txt),
    });
    assert.equal(r1.pushedSync, false);
    assert.equal(r1.probedAsync, true);
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(searchCalls, 1);
    assert.equal(pushed.length, 1);
    assert.match(pushed[0], /12-4-7788/);
    assert.equal(listParcelStations().length, 1);

    const p2 = upsertManualParcel({
      pickupCode: "99-1-3344",
      station: "菜鸟驿站",
      itemSummary: "笔记本",
      status: "ready_for_pickup",
      now: T0 + 24 * 3_600_000,
    });
    assert.ok(p2);
    markParcelPickedUp(p1.id, T0 + 3_600_000);
    const r2 = evaluateParcelGeofenceOnWhere({
      labels: ["青石大道"],
      lat: 30.12345,
      lon: 120.12345,
      accuracyM: 25,
      isAtHome: false,
      now: T0 + 24 * 3_600_000 + 60_000,
      searchPois: async () => {
        searchCalls++;
        return [];
      },
      pushNotice: (txt) => pushed.push(txt),
    });
    assert.equal(r2.pushedSync, true, "已学会坐标后必须本地零延迟命中");
    assert.equal(r2.probedAsync, false);
    assert.equal(searchCalls, 1, "不得再次外发附近搜索");
    assert.match(r2.hint, /99-1-3344/);

    const learned = learnStationFromPickup({
      station: "丰巢快递柜",
      atMs: T0 + 25 * 3_600_000,
      fix: { lat: 30.2000, lon: 120.2000, accuracyM: 18 },
    });
    assert.equal(learned, true);
    const p3 = upsertManualParcel({
      pickupCode: "602918",
      station: "丰巢快递柜",
      status: "ready_for_pickup",
      now: T0 + 26 * 3_600_000,
    });
    assert.ok(p3);
    const cloudHit = matchParcelGeofence(listParcels(T0 + 26 * 3_600_000), listParcelStations(), {
      labels: ["青石南路"],
      lat: 30.2002,
      lon: 120.2001,
      accuracyM: 30,
    });
    assert.ok(cloudHit);
    assert.equal(cloudHit.matchedBy, "station_spot");
    assert.equal(cloudHit.matched[0].pickupCode, "602918");

    const fakeRegeo = {
      status: 0,
      result: {
        formatted_addresses: { recommend: "青石大学(东校区)" },
        pois: [
          { title: "青石大学东区5号楼", _distance: 35, category: "教育学校:教育学校附属" },
          { title: "菜鸟驿站(东区5号楼店)", _distance: 48, category: "生活服务:快递" },
        ],
      },
    };
    assert.equal(nameFromRegeo(fakeRegeo), "青石大学东区5号楼");
    const subStations = stationPoisFromRegeo(fakeRegeo, { lat: 30.3, lon: 120.3 }, 160);
    assert.equal(subStations.length, 1);
    assert.equal(subStations[0].name, "菜鸟驿站(东区5号楼店)");

    const mSpot = learnParcelStationLocation({
      station: "菜鸟驿站(东区3栋店)",
      lat: 30.12352,
      lon: 120.12352,
      learnedFrom: "manual",
      now: T0 + 27 * 3_600_000,
    });
    assert.ok(mSpot);
    assert.ok(mSpot.samples >= 2);
  } finally {
    _resetParcelGeofenceProbeForTest();
    _setParcelsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🧹 快递防幽灵重复件 & OCR 驿站错字 & 泛化签收自动销账 & 口语前缀核销回归", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-parcel-discharge-"));
  _setParcelsFileForTest(path.join(dir, "parcels.json"));
  try {
    const r1 = ingestParcelText({
      text: "您有新的快递了，点击查看：申通快递:773000011110739",
      sourceLabel: "小V建议",
      origin: "notify",
      atMs: T0,
    });
    assert.ok(r1);
    assert.equal(r1.parcel.status, "waiting_arrival");
    assert.equal(r1.parcel.carrier, "申通");
    assert.ok(!r1.parcel.itemSummary || r1.parcel.itemSummary !== "小V建议", "App 名绝不能污染商品名");

    const r2 = ingestParcelText({
      text: "取件通知\n您的包裹到站啦！点击查看取件码，实景地图找包裹>>",
      sourceLabel: "菜鸟",
      origin: "notify",
      atMs: T0 + 3600_000,
    });
    assert.ok(r2);
    assert.equal(r2.created, false, "无标识到站通知应升级现有在途件，不得另建空壳重复件");
    assert.equal(listParcels(T0 + 3600_000).length, 1);

    const r3 = ingestParcelText({
      text: "采当驿站\n66-3-0739\n去取件",
      desc: "手机快递列表截图",
      sourceLabel: "手机截图",
      origin: "screenshot",
      atMs: T0 + 2 * 3600_000,
    });
    assert.ok(r3);
    assert.equal(listParcels(T0 + 2 * 3600_000).length, 1);
    const merged = listParcels(T0 + 2 * 3600_000)[0];
    assert.equal(merged.pickupCode, "66-3-0739");
    assert.equal(merged.station, "菜鸟驿站", "OCR 错字「采当驿站」应自动归一化为「菜鸟驿站」");

    ingestParcelText({
      text: "包裹待取通知\n您今日还有1个包裹待取，点击查看>",
      sourceLabel: "菜鸟",
      origin: "notify",
      atMs: T0 + 3 * 3600_000,
    });
    assert.equal(listParcels(T0 + 3 * 3600_000).length, 1);

    const r4 = ingestParcelText({
      text: "📍 青石大学菜鸟驿站签收成功\n您好，您的包裹已在青石大学菜鸟驿站办理签收手续，请查收。",
      sourceLabel: "菜鸟",
      origin: "notify",
      atMs: T0 + 4 * 3600_000,
    });
    assert.ok(r4);
    assert.equal(r4.parcel.status, "picked_up");
    assert.equal(r4.parcel.station, "青石大学菜鸟驿站");
    assert.equal(listParcels(T0 + 4 * 3600_000).filter((p) => p.status !== "picked_up").length, 0);

    upsertManualParcel({ pickupCode: "11-1-0001", station: "菜鸟驿站", itemSummary: "书籍", status: "ready_for_pickup", now: T0 + 5 * 3600_000 });
    upsertManualParcel({ pickupCode: "11-1-0002", station: "菜鸟驿站", itemSummary: "文具", status: "ready_for_pickup", now: T0 + 5 * 3600_000 });
    const rBatch = ingestParcelText({
      text: "📦签收通知\n您签收了2个包裹对吗？",
      sourceLabel: "菜鸟",
      origin: "notify",
      atMs: T0 + 6 * 3600_000,
    });
    assert.ok(rBatch);
    assert.equal(rBatch.parcels.length, 2);
    assert.equal(listParcels(T0 + 6 * 3600_000).filter((p) => p.status !== "picked_up").length, 0);

    const intent = parseVoiceCapabilityIntent("66-3那个已经取走了");
    assert.ok(intent && intent.kind === "parcel_mark_picked");
    if (intent && intent.kind === "parcel_mark_picked") {
      assert.equal(intent.query, "66-3");
    }
  } finally {
    _setParcelsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🚫 菜鸟强抗广告过滤：拦截开屏/弹窗/果园/裹酱/万人团广告页，从夹杂广告的菜鸟读屏文本里精准提纯包裹", () => {
  const splashAd = [
    "跳过广告 3s",
    "菜鸟果园",
    "免费领水果 0元领 2个碗",
    "摇一摇跳转第三方应用",
    "欢乐赢红包 立即领取",
  ].join("\n");
  assert.equal(looksLikeParcelAdPage(splashAd), true);
  assert.deepEqual(parseParcelSignals({ text: splashAd, sourceLabel: "菜鸟页同步", origin: "screen_sync" }), []);

  assert.equal(isParcelAdNoise("您有一个红包包裹待领取，点击0元领纸巾"), true);
  assert.equal(
    parseParcelSignal({
      text: "裹酱积分提醒：您有一个福利包裹待领取，满20减10马上抢",
      sourceLabel: "菜鸟",
      origin: "notify",
    }),
    null,
  );

  const messyCainiaoScreen = [
    "查全网电商包裹 不漏取",
    "搜索",
    "取包裹",
    "寄包裹",
    "同城闪送",
    "出库码",
    "裹酱积分",
    "万人团",
    "欢乐赢红包",
    "菜鸟回收",
    "2个碗",
    "查收2· 寄退0",
    "拼多多、抖音包裹不漏取，点击添加>>",
    "青石大学菜鸟驿站",
    "12-3-4088",
    "中通快递 尾号4088",
    "机械键盘键帽",
    "去取件",
    "8-1-2091",
    "顺丰速运",
    "降噪耳机保护套",
    "去取件",
    "猜你喜欢",
    "窗框晾衣架卡扣式小型免打孔",
    "券后 ¥9.9 马上抢",
    "已售 1.2万件",
    "赢现金",
    "191 206",
  ].join("\n");

  const cleaned = stripParcelAdNoiseLines(messyCainiaoScreen);
  assert.doesNotMatch(cleaned, /裹酱积分|万人团|欢乐赢红包|2个碗|窗框晾衣架|券后|赢现金|191 206/);
  assert.match(cleaned, /12-3-4088/);
  assert.match(cleaned, /机械键盘键帽/);

  const sigs = parseParcelSignals({
    text: messyCainiaoScreen,
    sourceLabel: "菜鸟页同步",
    origin: "screen_sync",
  });
  assert.equal(sigs.length, 2, "夹杂大量菜鸟广告的页面也应只精准拆出 2 件真实包裹");
  assert.equal(sigs[0].pickupCode, "12-3-4088");
  assert.equal(sigs[0].itemSummary, "机械键盘键帽");
  assert.doesNotMatch(sigs[0].note, /裹酱积分|万人团|2个碗/);
  assert.equal(sigs[1].pickupCode, "8-1-2091");
  assert.equal(sigs[1].itemSummary, "降噪耳机保护套");
});

test("📦 菜鸟真实混合主页（1件到站+2件运输中+侧滑按钮+底栏积分广告）→ 全量精准拆分、全称驿站与重复刷屏零冗余", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-cainiao-mix-"));
  _setParcelsFileForTest(path.join(dir, "parcels.json"));
  try {
    const mixedHome = [
      "取包裹，",
      "同城闪送，5折",
      "查收3",
      "寄退0",
      "设置",
      "到站包裹 1件",
      "菜鸟驿站",
      "青石大学菜鸟驿站",
      "18-4-2099",
      "运单号查过的包裹",
      "圆通速递 | 已入站2天",
      "左滑查看更多",
      "备注",
      "隐藏",
      "删除",
      "身份码取件",
      "运输中 2件",
      "运输中",
      "90%概率今天送达",
      "香辣海带零食礼盒",
      "申通快递 | 已离开云海市发往林州市",
      "左滑查看更多",
      "备注",
      "隐藏",
      "删除",
      "13 小时后",
      "超时享权益消失",
      "立即激活",
      "运输中",
      "90%概率今天送达",
      "薄荷草本润喉糖",
      "韵达快递 | 已离开星河市发往林州市",
      "左滑查看更多",
      "备注",
      "隐藏",
      "删除",
      "相册，按钮",
      "积分当钱花，支付时可抵扣",
      "扫一扫，按钮",
      "发现",
      "new",
      "99+",
    ].join("\n");

    const r1 = ingestParcelText({ text: mixedHome, sourceLabel: "菜鸟同步", origin: "screen_sync", atMs: T0 });
    assert.ok(r1 && r1.changed);
    const list1 = listParcels(T0 + 1000);
    assert.equal(list1.length, 3, "混合主页必须拆出 1 件待取 + 2 件运输中");

    const ready = list1.find((p) => p.status === "ready_for_pickup");
    assert.ok(ready);
    assert.equal(ready.pickupCode, "18-4-2099");
    assert.equal(ready.carrier, "圆通");
    assert.equal(ready.station, "青石大学菜鸟驿站", "应优先取完整具体驿站全称，而非泛称「菜鸟驿站」");
    assert.ok(!ready.itemSummary || !/取包裹|同城闪送/.test(ready.itemSummary), "绝不能把「取包裹，」误抽为商品名");

    const waiting = list1.filter((p) => p.status === "waiting_arrival");
    assert.equal(waiting.length, 2);
    assert.ok(waiting.some((p) => p.carrier === "申通" && p.itemSummary === "香辣海带零食礼盒"));
    assert.ok(waiting.some((p) => p.carrier === "韵达" && p.itemSummary === "薄荷草本润喉糖"));

    ingestParcelText({ text: mixedHome, sourceLabel: "菜鸟同步", origin: "screen_sync", atMs: T0 + 30_000 });
    assert.equal(listParcels(T0 + 31_000).length, 3, "重复同步同一混合菜鸟页必须严格去重");
  } finally {
    _setParcelsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("📦 菜鸟二次同步严格去重（过滤 1件/2件 数量噪声）+ 详情聚焦归属通用签收通知 + 首页缺席核销", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-cainiao-dedup-pickup-"));
  _setParcelsFileForTest(path.join(dir, "parcels.json"));
  try {
    const cainiaoHome1 = [
      "清旧物",
      "包裹星球",
      "搬家拉货",
      "到站包裹 3件",
      "青石大学菜鸟驿站",
      "56-6-5660",
      "1件",
      "圆通速递 | 已入站2天",
      "69-5-9322",
      "2件",
      "申通快递 | 已入站1天",
      "220-3-8532",
      "百亿小贴品牌薄荷润喉含片",
      "韵达快递 | 今日入站",
      "运输中",
      "1件",
      "运输中",
      "品牌香辣豆干零食礼盒_",
      "申通快递 | 【衡阳市】快件已发往 星河转运中心",
    ].join("\n");

    const r1 = ingestParcelText({ text: cainiaoHome1, sourceLabel: "菜鸟同步", origin: "screen_sync", atMs: T0 });
    assert.ok(r1 && r1.changed);
    const list1 = listParcels(T0 + 1000);
    assert.equal(list1.length, 4, "3 件待取 + 1 件在途");
    const transit = list1.find((p) => p.status === "waiting_arrival");
    assert.ok(transit);
    assert.equal(transit.itemSummary, "香辣豆干零食礼盒", "应跳过「1件」并清理「品牌/_」抽到真实商品名");
    assert.ok(list1.every((p) => p.itemSummary !== "1件" && p.itemSummary !== "2件"), "绝不把 1件/2件 写进商品名");

    ingestParcelText({ text: cainiaoHome1, sourceLabel: "菜鸟同步", origin: "screen_sync", atMs: T0 + 3 * 3_600_000 });
    assert.equal(listParcels(T0 + 3 * 3_600_000 + 1000).length, 4, "二次看菜鸟绝不重复新建在途包裹");

    const detail69 = [
      "WVUCWebView",
      "回到地图模式",
      "申通快递 777476167979322",
      "服务已失效>",
      "青石大学菜鸟驿站",
      "69-5-9322",
    ].join("\n");
    ingestParcelText({ text: detail69, sourceLabel: "菜鸟同步", origin: "screen_sync", atMs: T0 + 3 * 3_600_000 + 5_000 });
    const pickupNotice = ingestParcelText({
      text: "签收通知\n重要消息！你有一条包裹签收提醒，立即查看>>",
      sourceLabel: "菜鸟",
      origin: "notify",
      atMs: T0 + 3 * 3_600_000 + 85_000,
    });
    assert.ok(pickupNotice && pickupNotice.changed);
    assert.equal(pickupNotice.parcel.pickupCode, "69-5-9322");
    assert.equal(pickupNotice.parcel.status, "picked_up");
    assert.equal(listParcels(T0 + 3 * 3_600_000 + 90_000).filter((p) => p.status === "ready_for_pickup").length, 2);

    const signedDetail = ingestParcelText({
      text: "圆通速递\n56-6-5660\n已由本人签收",
      sourceLabel: "菜鸟同步",
      origin: "screen_sync",
      atMs: T0 + 3 * 3_600_000 + 120_000,
    });
    assert.ok(signedDetail && signedDetail.parcel.status === "picked_up");
    assert.equal(signedDetail.parcel.pickupCode, "56-6-5660");

    const cainiaoHomeAfterAllPicked = [
      "取包裹",
      "寄包裹",
      "查收 1",
      "到站包裹 0件",
      "运输中 1件",
      "品牌香辣豆干零食礼盒_",
      "申通快递 | 【衡阳市】快件已发往 星河转运中心",
    ].join("\n");
    const rReconcile = ingestParcelText({
      text: cainiaoHomeAfterAllPicked,
      sourceLabel: "菜鸟同步",
      origin: "screen_sync",
      atMs: T0 + 3 * 3_600_000 + 240_000,
    });
    assert.ok(rReconcile && rReconcile.changed);
    const afterAll = listParcels(T0 + 3 * 3_600_000 + 245_000);
    assert.equal(afterAll.filter((p) => p.status === "ready_for_pickup").length, 0, "取完后再看菜鸟首页应自动清空已取待取件");
    assert.equal(afterAll.filter((p) => p.status === "waiting_arrival").length, 1, "在途包裹保留且不重复");
  } finally {
    _setParcelsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("📦 菜鸟首页待取区闭合对账：已取件自动核销只留剩余待取件，且折叠/下滑/详情页绝不误销", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-cainiao-closed-reconcile-"));
  _setParcelsFileForTest(path.join(dir, "parcels.json"));
  try {
    // 1. 先录 3 件菜鸟待取件（模拟前一日状态）
    const initHome = [
      "到站包裹 3件",
      "菜鸟驿站",
      "青石大学菜鸟驿站",
      "12-3-4567",
      "示例零食礼盒_",
      "申通快递 | 已入站1天",
      "34-5-6789",
      "圆通速递 | 已入站2天",
      "78-9-0123",
      "示例文具套装",
      "韵达快递 | 今日入站",
    ].join("\n");
    ingestParcelText({ text: initHome, sourceLabel: "菜鸟同步", origin: "screen_sync", atMs: T0 });
    assert.equal(listParcels(T0 + 1000).filter((p) => p.status === "ready_for_pickup").length, 3);

    // 2. 安全防线 A：单件详情页（带 WVUCWebView / 运单号）绝不误销其余 2 件
    ingestParcelText({
      text: "WVUCWebView\n回到地图模式\n申通快递 777000000000001\n青石大学菜鸟驿站\n12-3-4567",
      sourceLabel: "菜鸟同步",
      origin: "screen_sync",
      atMs: T0 + 120_000,
    });
    assert.equal(listParcels(T0 + 121_000).filter((p) => p.status === "ready_for_pickup").length, 3);

    // 3. 安全防线 B：列表被「展开全部」折叠或头部声明「到站包裹 3件」但仅露 1 件时，绝不误销
    ingestParcelText({
      text: "到站包裹 3件\n菜鸟驿站\n青石大学菜鸟驿站\n12-3-4567\n申通快递 | 已入站1天\n展开全部\n近日签收\n全部包裹，18件",
      sourceLabel: "菜鸟同步",
      origin: "screen_sync",
      atMs: T0 + 240_000,
    });
    assert.equal(listParcels(T0 + 241_000).filter((p) => p.status === "ready_for_pickup").length, 3);

    // 4. 安全防线 C：用户下滑到列表下半截（丢失上方驿站/首页顶栏锚点，只露 1 件+近日签收）绝不误销
    ingestParcelText({
      text: "12-3-4567\n申通快递 | 已入站1天\n近日签收\n全部包裹，18件",
      sourceLabel: "菜鸟同步",
      origin: "screen_sync",
      atMs: T0 + 300_000,
    });
    assert.equal(listParcels(T0 + 301_000).filter((p) => p.status === "ready_for_pickup").length, 3);

    // 5. 真实场景：取走 2 件后打开菜鸟首页（即使旧版手机没传「到站包裹 1件」，仍看到「菜鸟驿站 → 12-3-4567 → 近日签收 → 全部包裹，18件」）
    const afterPickTwo = [
      "菜鸟驿站",
      "青石大学菜鸟驿站",
      "12-3-4567",
      "示例零食礼盒_",
      "申通快递 | 已入站1天",
      "近日签收",
      "全部包裹，18件",
      "线上选车全程手机操作，车型丰富又齐全",
    ].join("\n");
    const rReconcile = ingestParcelText({
      text: afterPickTwo,
      sourceLabel: "菜鸟同步",
      origin: "screen_sync",
      atMs: T0 + 600_000,
    });
    assert.ok(rReconcile && rReconcile.changed);
    const leftReady = listParcels(T0 + 601_000).filter((p) => p.status === "ready_for_pickup");
    assert.equal(leftReady.length, 1, "已取的 2 件应自动核销，只保留剩下的待取件");
    assert.equal(leftReady[0].pickupCode, "12-3-4567");
    assert.doesNotMatch(leftReady[0].lastNote, /线上选车/, "近日签收下方的广告不得混入包裹备注");

    // 6. 最后一件也取完后再打开菜鸟首页（查收 0 + 近日签收 + 全部包裹，19件）→ 全部清零
    const afterPickAll = [
      "查收 0",
      "近日签收",
      "全部包裹，19件",
    ].join("\n");
    const rZero = ingestParcelText({
      text: afterPickAll,
      sourceLabel: "菜鸟同步",
      origin: "screen_sync",
      atMs: T0 + 900_000,
    });
    assert.ok(rZero && rZero.changed);
    assert.equal(listParcels(T0 + 901_000).filter((p) => p.status === "ready_for_pickup").length, 0);
  } finally {
    _setParcelsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
