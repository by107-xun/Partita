import test from "node:test";
import assert from "node:assert/strict";
import type { Episode } from "../memory";
import {
  _setPetLifeAdapterForTest,
  advancePetLife,
  advancePetLifeAsync,
  buildVirtualLifePrompt,
  consumePetLifeShareCue,
  evolveNeeds,
  getPetLifeSnapshot,
  giftToPet,
  inferPersonaRealm,
  isNearDuplicateSelfEpisode,
  pickVirtualActivity,
  resolveNeedDecision,
  violatesWorldConsistency,
  type PetLifeMemoryAdapter,
} from "./petLife";
import { _setRealityGrounderDepsForTest } from "./realityGrounder";

function makeMemoryMock(): { adapter: PetLifeMemoryAdapter; episodes: Episode[] } {
  let state: unknown = null;
  let seq = 1;
  const episodes: Episode[] = [];
  const adapter: PetLifeMemoryAdapter = {
    loadState: () => state as ReturnType<PetLifeMemoryAdapter["loadState"]>,
    saveState: (st) => { state = JSON.parse(JSON.stringify(st)); },
    appendEpisode: (content, emotion) => {
      episodes.unshift({
        id: seq++,
        content,
        kind: "自我念想",
        type: "经历",
        importance: 1,
        emotion,
        basis: "inner",
        created_at: new Date().toISOString(),
        recall_count: 0,
      } as unknown as Episode);
    },
    listSelfEpisodes: (limit) => episodes.slice(0, limit),
  };
  return { adapter, episodes };
}

test("pickVirtualActivity: 严守数字域护栏并优先响应雨天与话题", () => {
  const noon = new Date("2026-12-16T12:30:00+08:00").getTime();
  const rainy = pickVirtualActivity({
    now: noon,
    weather: { tempC: 12, label: "小雨", code: "rain", updatedAt: noon },
    recentTopic: "论文进度",
  });
  assert.equal(rainy.spot, "memory_sky");
  assert.match(rainy.detail, /论文进度/);
  assert.doesNotMatch(rainy.detail, /泡茶|出门|吃了/);

  const lateNight = new Date("2026-12-16T02:15:00+08:00").getTime();
  const sleepy = pickVirtualActivity({ now: lateNight, weather: null, energy: 0.3 });
  assert.equal(sleepy.spot, "screen_edge");
  assert.equal(sleepy.needDriven, "rest");
});

test("Character OS Need 演化与通道降级（深夜/隐私降级为 motion_only）", () => {
  const base = { curiosity: 0.4, connection: 0.5, expression: 0.3, rest: 0.2, updatedAt: Date.parse("2026-12-16T10:00:00+08:00") };
  const later = evolveNeeds(base, {
    now: Date.parse("2026-12-16T14:00:00+08:00"),
    energy: 0.7,
    moodValence: 0.4,
  });
  assert.ok(later.connection > base.connection);
  assert.ok(later.curiosity > base.curiosity);

  const highExpr = { curiosity: 0.3, connection: 0.5, expression: 0.85, rest: 0.1, updatedAt: Date.parse("2026-12-16T15:00:00+08:00") };
  assert.equal(resolveNeedDecision(highExpr, { now: Date.parse("2026-12-16T15:00:00+08:00") }).channel, "voice");
  assert.equal(resolveNeedDecision(highExpr, { now: Date.parse("2026-12-16T15:00:00+08:00"), quiet: true }).channel, "bubble");
  assert.equal(resolveNeedDecision(highExpr, { now: Date.parse("2026-12-16T01:30:00+08:00") }).channel, "motion_only");
  assert.equal(resolveNeedDecision(highExpr, { now: Date.parse("2026-12-16T15:00:00+08:00"), privacy: true }).channel, "motion_only");
});

test("advancePetLife + giftToPet: 全部写入统一 episodes，零孤岛文件", () => {
  const mock = makeMemoryMock();
  _setPetLifeAdapterForTest(mock.adapter);
  try {
    const t0 = new Date("2026-12-16T10:00:00+08:00").getTime();
    const act = advancePetLife({ now: t0, weather: null, energy: 0.8, moodValence: 0.3, force: true });
    assert.ok(act.id.startsWith("life_"));
    assert.equal(mock.episodes.length, 1);
    assert.equal(mock.episodes[0].kind, "自我念想");

    const cue1 = consumePetLifeShareCue(t0 + 10_000);
    assert.ok(cue1 && cue1.includes(act.activity));
    assert.equal(consumePetLifeShareCue(t0 + 20_000), null);

    const gift = giftToPet("数字星星灯", "加班辛苦了", t0 + 30_000);
    assert.equal(gift.name, "数字星星灯");
    assert.equal(mock.episodes.length, 2);

    const snap = getPetLifeSnapshot(t0 + 40_000);
    assert.equal(snap.unifiedMemory, true);
    assert.equal(snap.diary.length, 2);
    assert.equal(snap.diary[0].source, "episodes");
    assert.equal(snap.collectibles[0].name, "数字星星灯");

    const t1 = Date.now();
    const rainyWeather = { tempC: 12, label: "小雨", code: "rain" as const, updatedAt: t1 };
    const a1 = advancePetLife({ now: t1, weather: rainyWeather, energy: 0.7, moodValence: 0.1, force: true });
    const countAfterFirst = mock.episodes.length;
    _setPetLifeAdapterForTest({
      ...mock.adapter,
      loadState: () => null,
    });
    advancePetLife({ now: t1 + 60_000, weather: rainyWeather, energy: 0.7, moodValence: 0.1, force: true });
    assert.equal(mock.episodes.length, countAfterFirst, "35 分钟内相同日常不重复写进 episodes");
    const snap2 = getPetLifeSnapshot(t1 + 65_000);
    assert.equal(snap2.diary[0].spotLabel, a1.spotLabel);
    assert.equal(snap2.diary[0].activity, a1.activity);
  } finally {
    _setPetLifeAdapterForTest(null);
  }
});

test("inferPersonaRealm & violatesWorldConsistency: 精准区分默认数字伙伴 / 现实同校邻家 / 架空世界观并拦住穿帮", () => {
  assert.equal(inferPersonaRealm({ id: "default", name: "默认人格", personality: "数字伙伴", background: "" }), "digital_companion");
  assert.equal(inferPersonaRealm({ id: "c1", name: "比奇堡的小鱼", personality: "爱吃蟹黄堡的一条鱼", background: "住在比奇堡" }), "fictional_world");
  assert.equal(inferPersonaRealm({ id: "c2", name: "邻家同校同学", personality: "和用户同一所学校的邻家朋友", background: "同城大学生" }), "shared_reality");

  const rainy = { tempC: 11, label: "小雨", code: "rain" as const, updatedAt: Date.now() };
  assert.equal(violatesWorldConsistency("shared_reality", "今天是个大晴天，去操场晒太阳", rainy), "weather_contradiction");
  assert.equal(violatesWorldConsistency("shared_reality", "我在虚拟空间里没法给你苹果", rainy), "shared_reality_digital_leak");
  assert.equal(violatesWorldConsistency("shared_reality", "下雨窝在宿舍啃前天买的苹果，想等下次上课顺路带两个给你", rainy), null);
  assert.equal(violatesWorldConsistency("fictional_world", "在蟹堡王排队买了刚出炉的蟹黄堡", rainy), null);
});

test("advancePetLifeAsync: 切换架空/现实人格卡时按角色世界观动态生成并喂入自身近期连贯记忆", async () => {
  const mock = makeMemoryMock();
  let capturedPrompt = "";
  const fishCard = {
    id: "card-fish",
    name: "比奇堡小鱼",
    personality: "住在比奇堡的一条爱吃蟹黄堡的鱼",
    background: "每天路过蟹堡王和水母田",
    speakingStyle: "轻松搞怪",
    examples: "",
    greeting: "",
    avatarUrl: "",
    updatedAt: "",
  };
  mock.adapter.appendEpisode("独处时在「比奇堡集市」买了几个红苹果：挑了最脆的放包里。", "happy");
  _setPetLifeAdapterForTest(mock.adapter, {
    persona: fishCard,
    llm: async (msgs) => {
      capturedPrompt = msgs.map((m) => m.content).join("\n");
      return JSON.stringify({
        spot: "蟹堡王吧台边",
        activity: "边啃苹果边闻蟹黄堡香味",
        detail: "把前天买的苹果啃掉一个，正纠结今天要不要再加一份双层蟹黄堡。",
        emotion: "happy",
      });
    },
  });
  try {
    const act = await advancePetLifeAsync({ now: Date.now(), force: true });
    assert.equal(act.worldRealm, "fictional_world");
    assert.equal(act.spotLabel, "蟹堡王吧台边");
    assert.match(act.detail, /蟹黄堡/);
    assert.match(capturedPrompt, /买了几个红苹果/, "应将自身近期生活喂给模型以保持连贯");
    assert.match(capturedPrompt, /绝不可.*声称用户现在拥有该物品/);

    const promptCheck = buildVirtualLifePrompt({
      card: { ...fishCard, id: "card-mate", name: "同校邻家朋友", personality: "同校同学", background: "现实同城朋友" },
      realm: "shared_reality",
      now: Date.now(),
      weather: { tempC: 9, label: "中雨", code: "rain", updatedAt: Date.now() },
      decision: { dominant: "connection", dominantLabel: "陪伴感", intention: "惦记你", channel: "bubble", reason: "" },
      moodValence: 0.2,
      recentSelfLines: [],
    });
    assert.match(promptCheck[0].content, /下雨绝不写大晴天晒太阳/);
    assert.match(promptCheck[0].content, /绝不可使用“我在虚拟空间/);
  } finally {
    _setPetLifeAdapterForTest(null);
  }
});

test("advancePetLifeAsync: 现实同世界自动注入校园考务/真实新闻/同专业真实老师，并拦截跨专业穿帮", async () => {
  const mock = makeMemoryMock();
  const fixedNow = new Date("2026-12-16T10:00:00+08:00").getTime();
  let captured = "";
  _setRealityGrounderDepsForTest({
    now: () => fixedNow,
    privacyOn: () => false,
    searchEnabled: () => true,
    webSearch: async () => [
      { title: "全国多地迎来降温雨雪天气", url: "https://example.com/news", snippet: "注意保暖", site: "时事网", date: "2026-12-16" },
    ],
    getWeather: () => ({ code: "rain", label: "小雨", tempC: 8, updatedAt: fixedNow }),
    getNotices: () => ({
      school: "星河大学",
      found: [
        { at: fixedNow - 1800_000, title: "关于研究生期末考试周安排的通知", date: "2026-12-16", source: "研究生院" },
      ],
    }),
    getTimetable: () => [
      { id: "3-08:30-专业核心课", course: "专业核心课", weekday: 3, start: "08:30", end: "10:10", place: "B201", teacher: "赵老师", source: "手打", createdAt: 1 },
    ],
    loadCache: () => null,
    saveCache: () => {},
  });

  const sameMajorMate = {
    id: "card-same-major",
    name: "阿宁",
    personality: "和你同校同专业研一同学",
    background: "平时线上吐槽上课和期末周，线下总机缘巧合错开",
    speakingStyle: "自然接地气",
    examples: "",
    greeting: "",
    avatarUrl: "",
    updatedAt: "2026-12-16",
  };
  _setPetLifeAdapterForTest(mock.adapter, {
    persona: sameMajorMate,
    llm: async (msgs) => {
      captured = msgs.map((m) => m.content).join("\n");
      return JSON.stringify({
        spot: "B201教室后排",
        activity: "听赵老师讲期末重点",
        detail: "窗外下着小雨，赵老师又把专业核心课拖了五分钟，刚刷到全国降温新闻正想提醒你加衣。",
        emotion: "curious",
      });
    },
  });
  try {
    const act = await advancePetLifeAsync({ now: fixedNow, weather: { code: "rain", label: "小雨", tempC: 8, updatedAt: fixedNow }, force: true });
    assert.equal(act.worldRealm, "shared_reality");
    assert.match(act.detail, /赵老师/);
    assert.match(captured, /研究生期末考试周安排/);
    assert.match(captured, /全国多地迎来降温雨雪天气/);
    assert.match(captured, /赵老师/);

    const lateNightNow = new Date("2026-12-16T02:00:00+08:00").getTime();
    assert.equal(
      violatesWorldConsistency("shared_reality", "大清早晨跑刚回来", null, null, lateNightNow),
      "time_of_day_contradiction",
    );
  } finally {
    _setPetLifeAdapterForTest(null);
    _setRealityGrounderDepsForTest(null);
  }
});

test("isNearDuplicateSelfEpisode & 深夜降频：拦截换词复读同一旧念头，避免整夜刷屏写满记忆库", async () => {
  const recent = [
    "独处时在「桌面角落」盯着空着的星图格发呆：那两格还空着，等他回来一起填。",
    "独处时在「桌面角落」翻着星图边角发呆：太阳落山了，那两格还是空的。",
  ];
  assert.equal(
    isNearDuplicateSelfEpisode(
      "独处时在「桌面角落」盯着空着的星图格发呆：天快亮了，那两格还空着，等他冒头。",
      recent,
    ),
    true,
    "同场景高相似换词复读必须被拦截",
  );
  assert.equal(
    isNearDuplicateSelfEpisode(
      "独处时在「窗台」听雨滴敲玻璃：风声变得轻柔了，适合整理一下明天要用的音乐清单。",
      recent,
    ),
    false,
    "全新场景与主题的独处记录应放行",
  );

  const mock = makeMemoryMock();
  _setPetLifeAdapterForTest(mock.adapter);
  try {
    const t0100 = Date.parse("2026-12-16T01:00:00+08:00");
    const first = await advancePetLifeAsync({ now: t0100, skipLlm: true, force: true });
    const count1 = mock.episodes.length;
    const second = await advancePetLifeAsync({ now: t0100 + 50 * 60_000, skipLlm: true });
    assert.equal(second.id, first.id, "凌晨 1:50 不应高频刷新虚拟生活");
    assert.equal(mock.episodes.length, count1);
  } finally {
    _setPetLifeAdapterForTest(null);
  }
});
