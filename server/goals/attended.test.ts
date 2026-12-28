import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attendScene,
  attendedVerdict,
  classifyVisualTodoDomain,
  personCoPresenceBubble,
  personCoPresenceVerdict,
  photoMatchesVisualDomain,
  placeArrivedBubble,
  placeArrivedVerdict,
  visualActivityVerdict,
  type CoPresenceSegment,
} from "./attended";
import { floorFrom, floorOfPlace } from "../devices/floorTrack";
import type { SceneState } from "../attention/scene";
import type { SemanticPlace } from "../whereSemantic";
import type { Stay } from "../whereTrail";

const DUE = Date.parse("2026-11-30T12:15:00+08:00");
const todo = { id: 1, what: "12:15到816开会", dueAt: new Date(DUE).toISOString() };
const scene = (s: Partial<SceneState>): SceneState => ({ scene: "开会", basis: ["会议日程", "麦克风·手机"], since: DUE - 10 * 60_000, at: DUE, ...s });

test("🏢 房间号 / 几楼 → 楼层；钟点、日期、年份不算", () => {
  assert.equal(floorOfPlace("12:15到816开会"), 8);
  assert.equal(floorOfPlace("下午去1203会议室"), 12);
  assert.equal(floorOfPlace("在A314上课"), 3);
  assert.equal(floorOfPlace("九楼集合"), 9);
  assert.equal(floorOfPlace("去3F报到"), 3);
  assert.equal(floorOfPlace("11月30日14:30开会"), null);
  assert.equal(floorOfPlace("2026年的总结会"), null);
});

test("🏢 气压 → 第几层：从地面走上来的算得出；一直待在楼上（没爬高）说不准", () => {
  const t0 = DUE - 30 * 60_000;
  const up = [{ hPa: 1017.0, atMs: t0 }, { hPa: 1015.5, atMs: t0 + 10 * 60_000 }, { hPa: 1014.0, atMs: t0 + 20 * 60_000 }];
  const g = floorFrom(up, t0 + 21 * 60_000);
  assert.ok(g && g.floor >= 8 && g.floor <= 10, JSON.stringify(g));
  assert.equal(floorFrom([{ hPa: 1014.0, atMs: t0 }, { hPa: 1014.0, atMs: t0 + 10 * 60_000 }], t0 + 11 * 60_000), null, "没爬高");
  assert.equal(floorFrom(up, t0 + 90 * 60_000), null, "最新的太旧了");
});

test("📍 要人到场的事才算；线上会不算", () => {
  assert.equal(attendScene("12:15到816开会"), "开会");
  assert.equal(attendScene("下午去上课"), "上课");
  assert.equal(attendScene("九楼集合"), "任意");
  assert.equal(attendScene("晚上腾讯会议开会"), null);
  assert.equal(attendScene("交学费补助材料"), null);
});

test("📍 到点时场合层真听到在开会 → 认他到了（楼层对得上再加一句）", () => {
  const v = attendedVerdict(todo, DUE - 5 * 60_000, scene({}), { floor: 8, heightM: 23 });
  assert.ok(v);
  assert.match(v!.why, /麦克风·手机/);
  assert.match(v!.why, /8 楼左右/);
  assert.ok(attendedVerdict(todo, DUE, scene({}), null), "算不出楼层也认（只是少一句）");
});

test("📍 不认：只凭日程 / 场合对不上 / 不在时间窗 / 早就在开别的会 / 明显在别的楼层", () => {
  assert.equal(attendedVerdict(todo, DUE, scene({ basis: ["会议日程"] }), null), null, "只凭这条待办自己 = 循环论证");
  assert.equal(attendedVerdict(todo, DUE, scene({ scene: "上课" }), null), null);
  assert.equal(attendedVerdict(todo, DUE, scene({ scene: null }), null), null);
  assert.equal(attendedVerdict(todo, DUE - 30 * 60_000, scene({}), null), null, "太早");
  assert.equal(attendedVerdict(todo, DUE + 3 * 3_600_000, scene({}), null), null, "太晚");
  assert.equal(attendedVerdict(todo, DUE, scene({ since: DUE - 3 * 3_600_000 }), null), null, "三小时前就在开的会");
  assert.equal(attendedVerdict(todo, DUE, scene({}), { floor: 3, heightM: 7 }), null, "在 3 楼，不是 8 楼");
  assert.equal(attendedVerdict({ ...todo, dueAt: "" }, DUE, scene({}), null), null, "没时间点");
});

test("↩ 关掉一天内能恢复；恢复过的记着（自动划掉别再关它）；超过一天、本来开着的不动", async () => {
  const { addTodo, closeTodo, reopenTodo, reopenedByOwner, listTodos, initTodos } = await import("../todos");
  const { initMemory } = await import("../memory");
  initMemory(); initTodos();
  const id = addTodo({ what: "到816开会", origin: "extracted", discharge: "at_time", confidence: null, originNote: "编的", dueAt: new Date(Date.now() + 3_600_000).toISOString() });
  assert.ok(id, "待办库开了，应该记得下");
  if (!id) return;
  try {
    assert.equal(reopenTodo(id), false, "开着的不用恢复");
    closeTodo(id, "done", "到点时听着你在开会");
    assert.equal(reopenTodo(id, Date.now() + 25 * 3_600_000), false, "超过一天");
    assert.equal(reopenTodo(id), true);
    const t = listTodos(500).find((x) => x.id === id);
    assert.equal(t?.state, "open");
    assert.match(t?.closedWhy ?? "", /主人恢复了.*到点时听着你在开会/, "原来为什么关的留着");
    assert.ok(reopenedByOwner(id));
  } finally { closeTodo(id, "dropped", "测试"); }
});

test("📍 语义地点到场自动销账：到工位/公司待过一阵后自动划掉纯到场杂事，但绝不误划交付型待办", () => {
  const dueMs = Date.parse("2026-10-12T23:00:00.000Z");
  const now = dueMs + 4 * 3600_000;
  const workPlace = {
    id: "sp_work_1",
    lat: 31.2304,
    lon: 121.4737,
    radiusM: 150,
    label: "工位",
    category: "work" as const,
    source: "user" as const,
    confidence: 1,
    visits: 5,
    totalHours: 20,
    lastSeenAt: now - 3600_000,
    evidence: "主人手动标记",
    updatedAt: now,
  };
  const stays = [
    { lat: 31.2305, lon: 121.4738, from: dueMs + 2 * 3600_000, last: dueMs + 2.5 * 3600_000 },
  ];
  const fix = { lat: 31.2304, lon: 121.4737, atMs: dueMs + 2.5 * 3600_000 };

  const v = placeArrivedVerdict(
    { id: 1, what: "明早去工位收拾东西", dueAt: new Date(dueMs).toISOString() },
    now,
    [workPlace],
    stays,
    fix,
  );
  assert.ok(v, "到点后已在匹配语义地点停留超过 15 分钟应触发到场销账");
  assert.equal(v.placeLabel, "工位");
  assert.match(placeArrivedBubble("明早去工位收拾东西", v.placeLabel), /一天内能恢复/);

  const deliv = placeArrivedVerdict(
    { id: 2, what: "去公司提交季度报销单", dueAt: new Date(dueMs).toISOString() },
    now,
    [workPlace],
    stays,
    fix,
  );
  assert.equal(deliv, null, "交付/提交类待办不能因人到了公司就自动销账");
});

test("🤝 线下声纹同框共处 + 散场离开自动销账：满足共处≥20分钟且已离开才划掉，绝不误划路过或交付型待办", () => {
  const dueMs = Date.parse("2026-10-13T03:30:00.000Z");
  const segs = [
    { at: dueMs + 75 * 60_000, endAt: dueMs + 79 * 60_000, channel: "recording", gist: "像是小周说：这块先一起擦一下" },
    { at: dueMs + 140 * 60_000, endAt: dueMs + 144 * 60_000, channel: "recording", gist: "像是小周说：差不多弄完了，回去吧" },
  ];
  const stays = [
    { lat: 31.2300, lon: 121.4700, from: dueMs + 70 * 60_000, last: dueMs + 145 * 60_000, left: dueMs + 148 * 60_000 },
    { lat: 31.2350, lon: 121.4700, from: dueMs + 150 * 60_000, last: dueMs + 155 * 60_000 },
  ];
  const todo = {
    id: 10,
    what: "小周让去活动室一起擦玻璃",
    dueAt: new Date(dueMs).toISOString(),
    originNote: "微信原话（微信·小周，2026/10/13 11:20，叫到你）：过来帮我擦剩下的玻璃吧",
  };

  const stillThere = personCoPresenceVerdict(
    todo,
    dueMs + 150 * 60_000,
    segs,
    [stays[0]],
    ["小周"],
    { lat: 31.2301, lon: 121.4701, atMs: dueMs + 149 * 60_000 },
  );
  assert.equal(stillThere, null, "还在同框现场未离开时不应提前划掉");

  const departed = personCoPresenceVerdict(todo, dueMs + 158 * 60_000, segs, stays, ["小周"]);
  assert.ok(departed, "共处超过 20 分钟且 GPS 离开现场应触发自动销账");
  assert.equal(departed.person, "小周");
  assert.ok(departed.spanMin >= 60);
  assert.match(personCoPresenceBubble(todo.what, departed.person, departed.spanMin), /一天内能恢复/);

  const quietGone = personCoPresenceVerdict(todo, dueMs + 180 * 60_000, segs, [stays[0]], ["小周"]);
  assert.ok(quietGone, "同框结束满 30 分钟无新声纹命中应视为已散场");

  const brief = personCoPresenceVerdict(todo, dueMs + 180 * 60_000, [segs[0]], stays, ["小周"]);
  assert.equal(brief, null, "仅单次声纹命中不误划");

  const deliv = personCoPresenceVerdict(
    { ...todo, id: 11, what: "给小周提交季度项目报告" },
    dueMs + 180 * 60_000,
    segs,
    stays,
    ["小周"],
  );
  assert.equal(deliv, null, "交付型待办不得由线下共处自动销账");
});

test("🏨 正式大会/协同会到场识别 + 临时外出场所 POI 轨迹销账（通用，不依赖常驻语义地点）", async () => {
  const { extractTodoVenues, matchTempVenueStay } = await import("./attended");
  assert.equal(attendScene("8:00到星海万豪酒店4楼会场参加区域产业协同会"), "开会");
  assert.equal(attendScene("下午到国际会展中心参会"), "开会");
  assert.deepEqual(extractTodoVenues("12月20日7:50到星海万豪酒店4楼会场参加协同会"), ["星海万豪酒店"]);
  assert.deepEqual(extractTodoVenues("去7325 广场集合"), ["7325广场"]);
  assert.equal(matchTempVenueStay(["星海万豪酒店"], { poi: "某区星海·双子塔西(主干道)", place: "某市某区主干道" }), "星海万豪酒店");
  assert.equal(matchTempVenueStay(["国际会议中心"], { poi: "某区国际广场", place: "某市某区" }), null, "泛前缀「国际」不得误匹配");

  const dueMs = Date.parse("2026-12-19T23:50:00.000Z");
  const now = dueMs + 35 * 60_000;
  const stays = [
    { lat: 31.2001, lon: 121.4001, from: dueMs - 8 * 60_000, last: dueMs - 8 * 60_000, place: "某市某区主干道", poi: "某区星海·双子塔西(主干道)" },
  ];
  const oldFix = { lat: 31.2001, lon: 121.4001, atMs: dueMs - 8 * 60_000 };
  const attendance = { id: 20, what: "到星海万豪酒店4楼会场参加产业协同会", dueAt: new Date(dueMs).toISOString() };
  assert.equal(placeArrivedVerdict(attendance, now, [], stays, oldFix), null, "同一次上报不能证明一直在现场");
  assert.equal(placeArrivedVerdict(attendance, now, [], [{ ...stays[0], left: now }], null), null, "离开时间不能充当最后一次现场采样");
  const fix = { ...oldFix, atMs: now - 60_000 };
  const v = placeArrivedVerdict(
    { id: 20, what: "12月20日7:50到星海万豪酒店4楼会场参加产业协同会", dueAt: new Date(dueMs).toISOString() },
    now,
    [],
    stays,
    fix,
  );
  assert.ok(v, "未建常驻语义地点的临时外出酒店待办，命中 POI 并停留满 15 分钟应触发到场销账");
  assert.equal(v.placeLabel, "星海万豪酒店");
  assert.match(v.why, /定位 POI/);
});

test("🎓 课表补全标题识别为上课 + 随身听课堂回溯销账 + 宿舍同处与室内漂移严防误销", async () => {
  const { recordedClassVerdict, offlineTodoPersonTargets } = await import("./attended");
  const dueMs = Date.parse("2026-12-16T05:30:00.000Z");
  const classTodo = {
    id: 31,
    what: "去上数量分析1班（教学楼D楼D108 · 某老师）",
    dueAt: new Date(dueMs).toISOString(),
    originNote: "会上原话（手机随身听，2026/12/16 12:56）：我去上课\n又提到：微信原话（微信·室友甲，2026/12/16 13:11）：帮我定位签到一下",
  };
  assert.equal(attendScene(classTodo.what, classTodo.originNote), "上课");
  assert.equal(attendScene("下午去上班（同事乙提醒）"), null);
  assert.equal(attendScene("明天去上海出差"), null);
  assert.equal(attendScene("今晚去上晚班"), null);
  assert.equal(attendScene("下午去上自习"), null);
  assert.equal(attendScene("去教室拿落下的伞"), null);

  const classSegs = [
    { at: dueMs + 4 * 60_000, endAt: dueMs + 8 * 60_000, channel: "recording", gist: "课上：讲回归模型与因子分析" },
    { at: dueMs + 45 * 60_000, endAt: dueMs + 49 * 60_000, channel: "recording", gist: "课上：讲结构方程模型路径图" },
  ];
  const recClass = recordedClassVerdict(classTodo, dueMs + 120 * 60_000, classSegs);
  assert.ok(recClass, "时间窗内命中多段课上录音应走课堂回溯销账");
  assert.match(recClass.why, /随身听课堂记录确认已上课/);
  const nextClassDue = dueMs + 50 * 60_000;
  const skippedNext = recordedClassVerdict(
    { id: 39, what: "去上概率论1班（教学楼B202）", dueAt: new Date(nextClassDue).toISOString() },
    nextClassDue + 90 * 60_000,
    classSegs,
  );
  assert.equal(skippedNext, null, "上一节课的尾段录音不得串消下一节没去的课");

  assert.deepEqual(offlineTodoPersonTargets(classTodo, ["室友甲"]), []);
  const homePlaces = [
    {
      id: "sp_home",
      lat: 31.2300,
      lon: 121.4700,
      radiusM: 150,
      label: "松林苑宿舍",
      category: "home" as const,
      source: "auto_night" as const,
      confidence: 0.95,
      visits: 10,
      totalHours: 80,
      lastSeenAt: dueMs,
      evidence: "过夜常驻",
      updatedAt: dueMs,
    },
  ];
  const dormSegs = [
    { at: dueMs + 250 * 60_000, endAt: dueMs + 255 * 60_000, channel: "recording", gist: "像是室友甲说：今天外卖到了" },
    { at: dueMs + 430 * 60_000, endAt: dueMs + 435 * 60_000, channel: "recording", gist: "像是室友甲说：早点休息" },
  ];
  const dormStays = [
    { lat: 31.2300, lon: 121.4700, acc: 30, from: dueMs + 240 * 60_000, last: dueMs + 435 * 60_000, left: dueMs + 438 * 60_000, poi: "松林苑宿舍" },
    { lat: 31.2280, lon: 121.4682, acc: 100, from: dueMs + 438 * 60_000, last: dueMs + 440 * 60_000, poi: "松林苑宿舍" },
  ];
  assert.equal(
    personCoPresenceVerdict(classTodo, dueMs + 441 * 60_000, dormSegs, dormStays, ["室友甲"], null, homePlaces),
    null,
    "上课待办绝不能由宿舍室友共处误销",
  );

  const outsideErrand = {
    id: 32,
    what: "下午去广场找室友甲取东西",
    dueAt: new Date(dueMs).toISOString(),
    originNote: "微信原话（微信·室友甲，2026/12/16 12:00）：下午过来取一下",
  };
  assert.equal(
    personCoPresenceVerdict(outsideErrand, dueMs + 470 * 60_000, dormSegs, dormStays, ["室友甲"], null, homePlaces),
    null,
    "外出待办在宿舍内与室友共处不得当成外出办完",
  );
});

test("💼 「下午去上班/值班」识别为 work 语义地点到场销账，且不被住处旁漂移误触发", async () => {
  const dueMs = Date.parse("2026-12-16T06:00:00.000Z");
  const workTodo = {
    id: 41,
    what: "下午去上班（同事乙提醒）",
    dueAt: new Date(dueMs).toISOString(),
  };
  const places = [
    {
      id: "sp_home",
      lat: 31.2300,
      lon: 121.4700,
      radiusM: 150,
      label: "松林苑宿舍",
      category: "home" as const,
      source: "auto_night" as const,
      confidence: 0.95,
      visits: 10,
      totalHours: 80,
      lastSeenAt: dueMs,
      evidence: "过夜常驻",
      updatedAt: dueMs,
    },
    {
      id: "sp_work_real",
      lat: 31.2400,
      lon: 121.4800,
      radiusM: 150,
      label: "研发楼（常驻办公/工位）",
      category: "work" as const,
      source: "auto_work" as const,
      confidence: 0.86,
      visits: 5,
      totalHours: 20,
      lastSeenAt: dueMs,
      evidence: "白天常驻",
      updatedAt: dueMs,
    },
    {
      id: "sp_work_drift",
      lat: 31.2302,
      lon: 121.4702,
      radiusM: 150,
      label: "宿舍旁误标办公点",
      category: "work" as const,
      source: "auto_work" as const,
      confidence: 0.80,
      visits: 3,
      totalHours: 10,
      lastSeenAt: dueMs,
      evidence: "漂移",
      updatedAt: dueMs,
    },
  ];
  const atHomeStay = [
    { lat: 31.2301, lon: 121.4701, acc: 30, from: dueMs + 10 * 60_000, last: dueMs + 120 * 60_000, poi: "松林苑宿舍" },
  ];
  assert.equal(placeArrivedVerdict(workTodo, dueMs + 130 * 60_000, places, atHomeStay), null, "待在宿舍不得误判已去上班");

  const atWorkStay = [
    { lat: 31.2401, lon: 121.4801, acc: 30, from: dueMs + 70 * 60_000, last: dueMs + 180 * 60_000, poi: "研发楼" },
  ];
  const hit = placeArrivedVerdict(workTodo, dueMs + 190 * 60_000, places, atWorkStay);
  assert.ok(hit, "到常驻办公点停留满 15 分钟应触发「去上班」自动销账");
  assert.equal(hit.placeLabel, "研发楼");
  assert.ok(
    placeArrivedVerdict({ id: 42, what: "今晚去上晚班", dueAt: new Date(dueMs).toISOString() }, dueMs + 190 * 60_000, places, atWorkStay),
    "「去上晚班」也应匹配 work 地点到场销账",
  );
  assert.equal(
    placeArrivedVerdict({ id: 43, what: "上班前去银行办卡", dueAt: new Date(dueMs).toISOString() }, dueMs + 190 * 60_000, places, atWorkStay),
    null,
    "「上班前…」是时间背景，到了工位不得误销",
  );
  assert.equal(
    placeArrivedVerdict({ id: 44, what: "去公司记得带合同", dueAt: new Date(dueMs).toISOString() }, dueMs + 190 * 60_000, places, atWorkStay),
    null,
    "「记得带物品」到场不能证明已带，不得误销",
  );
});

test("📷📍 多模态（现场照片 + 外出定位）通用活动销账：菜名待办无字面重合也能消，在家/截图/前餐饮品/歧义/非消费类全拦截", () => {
  const dueMs = Date.parse("2026-12-17T17:30:00+08:00");
  const createdIso = new Date(dueMs - 6 * 3600_000).toISOString();
  const dinnerTodo = {
    id: 101,
    what: "周四和朋友去吃东北炖/锅包肉",
    dueAt: new Date(dueMs).toISOString(),
    createdAt: createdIso,
  };
  const places = [
    {
      id: "home_1",
      lat: 30.5000,
      lon: 120.5000,
      radiusM: 180,
      label: "宿舍",
      category: "home" as const,
      source: "user" as const,
      confidence: 1,
      visits: 30,
      totalHours: 300,
      lastSeenAt: dueMs,
      evidence: "用户标定",
      updatedAt: dueMs,
    },
  ];

  const awayStays = [
    { lat: 30.5001, lon: 120.5001, acc: 30, from: dueMs - 120 * 60_000, last: dueMs - 45 * 60_000, left: dueMs - 45 * 60_000, poi: "宿舍" },
    { lat: 30.5200, lon: 120.5100, acc: 10, from: dueMs - 24 * 60_000, last: dueMs - 24 * 60_000, poi: "星耀广场" },
  ];
  const mealPhotos = [
    { atMs: dueMs - 12 * 60_000, statement: "照片：桌上有一碗白米饭和一盘撒了芝麻的红烧肉", source: "phone" as const },
    { atMs: dueMs - 10 * 60_000, statement: "我（主人自己）发了图片（一张餐桌上的食物照片，前景是一碗白米饭）", source: "chat" as const },
    { atMs: dueMs - 2 * 60_000, statement: "照片：餐桌上有几道中式菜肴，包括糖醋里脊、红烧肉和炸物", source: "phone" as const },
  ];
  const hit = visualActivityVerdict(dinnerTodo, dueMs + 5 * 60_000, mealPhotos, awayStays, places, [dinnerTodo]);
  assert.ok(hit, "外出定位 + 餐桌饭菜现场照应触发约饭自动销账");
  assert.equal(hit.domain, "meal");
  assert.equal(hit.awayPlace, "星耀广场");
  assert.equal(hit.photoCount, 3);

  const atHomeStays = [
    { lat: 30.5001, lon: 120.5001, acc: 25, from: dueMs - 180 * 60_000, last: dueMs - 5 * 60_000, poi: "宿舍" },
  ];
  assert.equal(
    visualActivityVerdict(dinnerTodo, dueMs + 5 * 60_000, mealPhotos, atHomeStays, places, [dinnerTodo]),
    null,
    "定位确认仍在宿舍/家，拍饭菜照绝不能误消外出约饭",
  );

  const returnedHomeStays = [
    { lat: 30.5200, lon: 120.5100, acc: 15, from: dueMs - 60 * 60_000, last: dueMs - 40 * 60_000, left: dueMs - 38 * 60_000, poi: "星耀广场" },
    { lat: 30.5001, lon: 120.5001, acc: 20, from: dueMs - 30 * 60_000, last: dueMs - 10 * 60_000, poi: "宿舍" },
  ];
  assert.equal(
    visualActivityVerdict(dinnerTodo, dueMs + 5 * 60_000, mealPhotos, returnedHomeStays, places, [dinnerTodo]),
    null,
    "拍照时刻已经回到家/宿舍，不能用早先外出轨迹误消",
  );

  const badPhotos = [
    { atMs: dueMs - 10 * 60_000, statement: "截图：外卖订单详情，红烧肉一份", source: "phone" as const },
    { atMs: dueMs - 8 * 60_000, statement: "照片：餐桌上有一碗白米饭和红烧肉（原拍于 12-10 18:00，刚分享）", source: "phone" as const },
    { atMs: dueMs - 6 * 60_000, statement: "照片：手里拿着一杯冰奶茶", source: "phone" as const },
  ];
  assert.equal(
    visualActivityVerdict(dinnerTodo, dueMs + 5 * 60_000, badPhotos, awayStays, places, [dinnerTodo]),
    null,
    "截图、旧图分享、单杯奶茶都不能消正餐待办",
  );

  const dupSinglePhoto = [
    { atMs: dueMs - 10 * 60_000, statement: "照片：餐桌上有一碗白米饭和红烧肉", source: "phone" as const },
    { atMs: dueMs - 10 * 60_000 + 25_000, statement: "我（主人自己）发了图片（餐桌上的红烧肉和白米饭）", source: "chat" as const },
  ];
  assert.equal(
    visualActivityVerdict(dinnerTodo, dueMs + 5 * 60_000, dupSinglePhoto, [], places, [dinnerTodo]),
    null,
    "无定位且仅 1 张独立照片（拍照+秒发微信）不应盲目销账",
  );
  assert.ok(
    visualActivityVerdict(dinnerTodo, dueMs + 5 * 60_000, mealPhotos, [], places, [dinnerTodo]),
    "无定位但在饭点窗内连续拍到 ≥2 张独立餐桌实拍应可销账",
  );

  const dinner2 = { id: 102, what: "晚上和室友聚餐", dueAt: new Date(dueMs + 30 * 60_000).toISOString(), createdAt: createdIso };
  assert.equal(
    visualActivityVerdict(dinnerTodo, dueMs + 5 * 60_000, mealPhotos, awayStays, places, [dinnerTodo, dinner2]),
    null,
    "同窗多条同类待办存在歧义，保持原状",
  );

  assert.equal(classifyVisualTodoDomain("晚上去影院看电影"), "movie_show");
  assert.equal(classifyVisualTodoDomain("下午和朋友喝咖啡"), "drink");
  assert.equal(classifyVisualTodoDomain("给室友带饭"), null);
  assert.equal(classifyVisualTodoDomain("提前订餐厅位置"), null);
  assert.equal(classifyVisualTodoDomain("去吃午饭前买菜"), null);
  assert.equal(classifyVisualTodoDomain("期末考试"), null);
  assert.equal(classifyVisualTodoDomain("组会汇报"), null);
  assert.equal(photoMatchesVisualDomain("照片：电影院银幕和票根", "movie_show"), true);
  const movieTodo = { id: 103, what: "晚上去看电影", dueAt: new Date(dueMs).toISOString(), createdAt: createdIso };
  const movieHit = visualActivityVerdict(
    movieTodo,
    dueMs + 10 * 60_000,
    [{ atMs: dueMs - 5 * 60_000, statement: "照片：电影院影厅银幕和两张电影票根", source: "phone" }],
    awayStays,
    places,
    [movieTodo],
  );
  assert.ok(movieHit && movieHit.domain === "movie_show", "观影现场照 + 外出定位也应通用销账");
});

test("🤝 定时碰头/见面防「期末括号」误判考试 + 按时声纹碰头即消（不误伤真考试/宿舍同框/交付任务）", () => {
  assert.equal(attendScene("2026-12-20 18:00 晚上 6 点在 502 与小张见面（考研/期末相关）"), null);
  assert.equal(attendScene("下午跟小张碰头聊期末安排"), "开会");
  assert.equal(attendScene("2026-12-20 18:00 期末考试"), "考试");
  assert.equal(attendScene("明天上午毕业论文答辩"), "考试");
  assert.equal(attendScene("周三下午高数期末（三教201）"), "考试");

  const dueMs = Date.parse("2026-12-20T10:00:00.000Z");
  const homePlaces = [
    {
      id: "home-1",
      label: "家 / 住处",
      category: "home" as const,
      lat: 31.9051,
      lon: 118.9166,
      radiusM: 150,
      source: "auto_night" as const,
      confidence: 0.95,
      visits: 20,
      totalHours: 120,
      lastSeenAt: dueMs,
      evidence: "夜间常驻",
      updatedAt: dueMs,
    },
  ];
  const awayStays = [
    { lat: 31.9027, lon: 118.9120, acc: 36, from: dueMs - 10 * 60_000, last: dueMs + 48 * 60_000, poi: "教学楼区" },
  ];
  const homeStays = [
    { lat: 31.9051, lon: 118.9166, acc: 30, from: dueMs - 10 * 60_000, last: dueMs + 48 * 60_000, poi: "宿舍区" },
  ];
  const meetupTodo = {
    id: 171,
    what: "2026-12-20 18:00 晚上 6 点在 502 与小张见面（考研/期末相关）",
    dueAt: new Date(dueMs).toISOString(),
    originNote: "微信原话（微信·小张，2026/12/20 13:15，叫到你）：晚上 6 点，502",
  };
  const segs = [
    { at: dueMs + 39 * 60_000, endAt: dueMs + 43 * 60_000, channel: "recording", gist: "像是小张说：先调研整理选品方向" },
    { at: dueMs + 47 * 60_000, endAt: dueMs + 48 * 60_000, channel: "recording", gist: "像是小张说：第一步先铺完货源" },
  ];

  const hit = personCoPresenceVerdict(
    meetupTodo,
    dueMs + 49 * 60_000,
    segs,
    awayStays,
    ["小张"],
    { lat: 31.9030, lon: 118.9120, atMs: dueMs + 48 * 60_000, acc: 40 },
    homePlaces,
  );
  assert.ok(hit, "到点离开住处并命中 2 段目标熟人声纹后应认定已碰头");
  assert.equal(hit.person, "小张");
  assert.equal(hit.meetupArrived, true);
  assert.match(personCoPresenceBubble(meetupTodo.what, hit.person, hit.spanMin, hit.meetupArrived), /碰上头在聊了/);

  assert.equal(
    personCoPresenceVerdict(meetupTodo, dueMs + 49 * 60_000, [segs[0]], awayStays, ["小张"], null, homePlaces),
    null,
  );

  const tooEarlySegs = [
    { at: dueMs - 50 * 60_000, endAt: dueMs - 46 * 60_000, channel: "recording", gist: "像是小张说：待会六点见" },
    { at: dueMs - 44 * 60_000, endAt: dueMs - 40 * 60_000, channel: "recording", gist: "像是小张说：好的一会聊" },
  ];
  assert.equal(
    personCoPresenceVerdict(meetupTodo, dueMs + 15 * 60_000, tooEarlySegs, awayStays, ["小张"], null, homePlaces),
    null,
    "提前 40 分钟以上的旧对话不得冒充约定时间的碰头",
  );

  assert.equal(
    personCoPresenceVerdict(meetupTodo, dueMs + 49 * 60_000, segs, homeStays, ["小张"], null, homePlaces),
    null,
    "全程在宿舍/家里不得误消外出见面待办",
  );

  assert.equal(
    personCoPresenceVerdict(
      { ...meetupTodo, id: 172, what: "18:00 与小张见面提交项目报告" },
      dueMs + 49 * 60_000,
      segs,
      awayStays,
      ["小张"],
      null,
      homePlaces,
    ),
    null,
  );
  assert.equal(
    personCoPresenceVerdict(
      { ...meetupTodo, id: 173, what: "18:00 和小张一起参加期末考试" },
      dueMs + 49 * 60_000,
      segs,
      awayStays,
      ["小张"],
      null,
      homePlaces,
    ),
    null,
  );
});

test("🎙📍 外出停留散场 + 随身实时麦现场活动 + 到达发定位销账（含无 dueAt 当天钟点反推与防污染 home 护栏）", async () => {
  const {
    ambientActivityVerdict,
    effectiveEventAnchorMs,
    effectiveOriginMs,
    ephemeralArrivalPingVerdict,
  } = await import("./attended");

  const startMs = Date.parse("2026-12-23T15:30:00+08:00");
  const now = Date.parse("2026-12-23T18:03:00+08:00");

  const places: SemanticPlace[] = [
    {
      id: "home_night",
      lat: 31.205,
      lon: 121.417,
      radiusM: 120,
      label: "家 / 住处",
      category: "home",
      source: "auto_night",
      confidence: 0.9,
      visits: 10,
      totalHours: 100,
      lastSeenAt: startMs,
      evidence: "近30天过夜",
      updatedAt: startMs,
    },
    {
      id: "poison_ctx_home",
      lat: 31.195,
      lon: 121.405,
      radiusM: 75,
      label: "家 / 住处",
      category: "home",
      source: "auto_context",
      confidence: 0.6,
      visits: 1,
      totalHours: 2,
      lastSeenAt: now,
      evidence: "停留上下文提到「寝室」",
      updatedAt: now,
    },
  ];

  const stays: Stay[] = [
    { lat: 31.1950, lon: 121.4050, from: Date.parse("2026-12-23T15:48:00+08:00"), last: Date.parse("2026-12-23T16:20:00+08:00"), left: Date.parse("2026-12-23T16:35:00+08:00"), acc: 30, poi: "星河华府" },
    { lat: 31.1951, lon: 121.4043, from: Date.parse("2026-12-23T16:35:00+08:00"), last: Date.parse("2026-12-23T16:35:00+08:00"), left: Date.parse("2026-12-23T16:37:00+08:00"), acc: 40, poi: "星河华府" },
    { lat: 31.1950, lon: 121.4050, from: Date.parse("2026-12-23T16:37:00+08:00"), last: Date.parse("2026-12-23T17:40:00+08:00"), left: Date.parse("2026-12-23T17:48:00+08:00"), acc: 30, poi: "星河华府" },
    { lat: 31.1942, lon: 121.4063, from: Date.parse("2026-12-23T17:48:00+08:00"), last: Date.parse("2026-12-23T17:52:00+08:00"), acc: 10, poi: "星河路" },
  ];

  const segs: CoPresenceSegment[] = [
    { at: Date.parse("2026-12-23T15:52:00+08:00"), endAt: Date.parse("2026-12-23T15:56:00+08:00"), channel: "recording", gist: "旁人哼唱歌曲片段" },
    { at: Date.parse("2026-12-23T16:24:00+08:00"), endAt: Date.parse("2026-12-23T16:28:00+08:00"), channel: "recording", gist: "多人合唱排练，轮流练歌" },
    { at: Date.parse("2026-12-23T17:32:00+08:00"), endAt: Date.parse("2026-12-23T17:36:00+08:00"), channel: "recording", gist: "包厢里提示扫码继续翻唱" },
  ];

  const ktvTodo = {
    id: 901,
    what: "15:30 在星海KTV（星辰酒店2楼）参加合唱排练",
    dueAt: "",
    createdAt: "2026-12-23T08:41:20.000Z",
    originNote: "微信原话（微信群「排练小队」，2026/12/23 15:49，叫到你）：这里的二楼",
  };
  assert.equal(effectiveEventAnchorMs(ktvTodo), startMs, "应从标题当天钟点反推 15:30 基准时刻");
  assert.equal(effectiveOriginMs(ktvTodo), Date.parse("2026-12-23T15:49:00+08:00"), "应取消息真实时刻而非延迟点击时刻");
  const ambHit = ambientActivityVerdict(ktvTodo, now, segs, stays, places, [ktvTodo], { lat: 31.1942, lon: 121.4063, atMs: Date.parse("2026-12-23T17:52:00+08:00"), acc: 10 });
  assert.ok(ambHit, "外出 2 小时停留+散场离开+多段唱歌录音应消账，且不被误标 auto_context home 拦死");
  assert.equal(ambHit.domain, "singing_rehearsal");
  assert.equal(ambHit.segmentCount, 3);
  assert.ok(ambHit.dwellMin >= 110);

  assert.equal(effectiveEventAnchorMs({ what: "明天 15:30 去排练", dueAt: "", createdAt: ktvTodo.createdAt }), null);
  const homeOnlyStays: Stay[] = [
    { lat: 31.205, lon: 121.417, from: Date.parse("2026-12-23T15:48:00+08:00"), last: Date.parse("2026-12-23T17:40:00+08:00"), left: Date.parse("2026-12-23T17:48:00+08:00"), acc: 20, poi: "宿舍" },
  ];
  assert.equal(ambientActivityVerdict(ktvTodo, now, segs, homeOnlyStays, places, [ktvTodo], null), null, "全程在家听歌不消外出排练");
  assert.equal(
    ambientActivityVerdict({ ...ktvTodo, id: 902, what: "15:30 参加声乐期末考试" }, now, segs, stays, places, [], null),
    null,
    "考试类核心义务绝不走环境活动销账",
  );

  const pingTodo = {
    id: 903,
    what: "到达后发定位给钱小阳",
    dueAt: "",
    createdAt: "2026-12-23T08:41:20.000Z",
    originNote: "微信原话（微信群「排练小队」，2026/12/23 15:42，叫到你）：钱小阳：你们到了发个定位",
  };
  const pingHit = ephemeralArrivalPingVerdict(pingTodo, now, places, stays, { lat: 31.1942, lon: 121.4063, atMs: Date.parse("2026-12-23T17:52:00+08:00"), acc: 10 });
  assert.ok(pingHit, "外出停留并已离场后，一次性到达发定位提醒应自然销账");
  assert.equal(
    ephemeralArrivalPingVerdict({ ...pingTodo, id: 904, what: "到达后交纸质报告给钱老师" }, now, places, stays, null),
    null,
    "交付型任务绝不误走到达发定位销账",
  );
  assert.equal(
    ephemeralArrivalPingVerdict({ ...pingTodo, id: 905, what: "到达后发定位给钱小阳", dueAt: "2026-12-24T07:30:00.000Z" }, now, places, stays, null),
    null,
    "未来日期的到达发定位绝不提前销账",
  );
});

test("🏢 2~6 字具名楼栋（如东楼/明德楼/A座）提取、严格 POI 匹配与跨工位防串楼", async () => {
  const { extractTodoVenues, matchTempVenueStay } = await import("./attended");

  assert.deepEqual(extractTodoVenues("去东楼 130 参加助理值班（东楼130）"), ["东楼"]);
  assert.deepEqual(extractTodoVenues("下午到明德楼204开会"), ["明德楼"]);
  assert.deepEqual(extractTodoVenues("去A座502参加面试"), ["A座"]);
  assert.deepEqual(extractTodoVenues("到3号楼201值班"), ["3号楼"]);
  assert.deepEqual(extractTodoVenues("去三楼会议室开会"), []);
  assert.deepEqual(extractTodoVenues("下楼取个快递"), []);
  assert.deepEqual(extractTodoVenues("上楼拿外套"), []);
  assert.deepEqual(extractTodoVenues("回宿舍楼拿充电器"), []);

  assert.equal(matchTempVenueStay(["东楼"], { poi: "某园区综合东楼", place: "某市某区兰香路" }), "东楼");
  assert.equal(matchTempVenueStay(["东楼"], { poi: "", place: "某市某区东楼路" }), null, "仅路名含两字楼栋不得误配");
  assert.equal(matchTempVenueStay(["东楼"], { poi: "某园区二食堂", place: "某市某区兰香路" }), null);

  const dueMs = Date.parse("2026-12-25T13:30:00+08:00");
  const dutyTodo = {
    id: 920,
    what: "去东楼 130 参加学生助理值班（东楼130）",
    dueAt: new Date(dueMs).toISOString(),
  };
  const dutyStay: Stay = {
    lat: 31.2041,
    lon: 121.4078,
    from: Date.parse("2026-12-25T13:34:00+08:00"),
    last: Date.parse("2026-12-25T14:45:00+08:00"),
    left: Date.parse("2026-12-25T15:28:00+08:00"),
    acc: 30,
    poi: "某园区综合东楼",
    place: "某市某区兰香路",
  };
  const hitNoWorkPlace = placeArrivedVerdict(dutyTodo, Date.parse("2026-12-25T14:50:00+08:00"), [], [dutyStay]);
  assert.ok(hitNoWorkPlace, "无常驻 work 地点时，具名楼栋值班停留 71 分钟应自动销账");
  assert.equal(hitNoWorkPlace.placeLabel, "东楼");
  assert.ok(hitNoWorkPlace.dwellMin >= 70);

  const otherWorkPlace: SemanticPlace = {
    id: "sp_other_work",
    lat: 31.2100,
    lon: 121.4200,
    radiusM: 120,
    label: "研发楼（常驻办公/工位）",
    category: "work",
    source: "auto_work",
    confidence: 0.85,
    visits: 10,
    totalHours: 40,
    lastSeenAt: dueMs,
    evidence: "常驻",
    updatedAt: dueMs,
  };
  const hitWithOtherWork = placeArrivedVerdict(dutyTodo, Date.parse("2026-12-25T14:50:00+08:00"), [otherWorkPlace], [dutyStay]);
  assert.ok(hitWithOtherWork, "存在其他常驻工位时，仍应优先按显式具名楼栋 POI 销账");
  assert.equal(hitWithOtherWork.placeLabel, "东楼");

  const wrongBuildingStay: Stay = {
    lat: 31.2100,
    lon: 121.4200,
    from: Date.parse("2026-12-25T13:34:00+08:00"),
    last: Date.parse("2026-12-25T14:45:00+08:00"),
    acc: 25,
    poi: "研发楼",
  };
  assert.equal(
    placeArrivedVerdict(dutyTodo, Date.parse("2026-12-25T14:50:00+08:00"), [otherWorkPlace], [wrongBuildingStay]),
    null,
    "待办显式指定去东楼值班时，待在另一栋研发楼绝不跨楼误销",
  );
});
