import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import {
  _resetMemeLearnerForTest,
  _resetMemeRetrievalForTest,
  absorbOwnerAnswerForCircleCandidate,
  BATCH_TAKE_MAX,
  buildBanterMemeContext,
  buildChatMemeContext,
  closeMemeStoreForTest,
  countMemeSpeechSpool,
  dailyMemeSearchLimit,
  drainSpoolBatch,
  enqueueMemeProbe,
  extractAskedMemeTerm,
  getCircleCandidate,
  getDailyMemeSearchUsed,
  handleOwnerCircleMemeTeach,
  importMemePackContent,
  inferReadyCircleCandidates,
  initMemeStore,
  isNegativeCached,
  isWorthSpoolingForMeme,
  listPendingMemeProbes,
  markCircleCandidateStatus,
  matchHeardMemes,
  memeStoreStats,
  observeCircleSpeech,
  parseDirectMemeTeach,
  pickCircleCandidateToAsk,
  processMemeProbeQueue,
  recallSituationalMemes,
  RECENT_MEME_COOLDOWN_MS,
  recordCircleCandidate,
  runLearnBatch,
  sanitizeMemeSearchQuery,
  setMemeLearnerDepsForTest,
  upsertExpression,
  upsertMeme,
  listExpressions,
  isProfanityOrVenting,
  isLearnableExpression,
  isCommonTwoCharWord,
  circleCandidateEvidenceEnough,
} from "./index";
import { vecToBuf } from "../embed";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-meme-test-"));
const testDb = path.join(tmpDir, "memes.db");

beforeEach(() => {
  _resetMemeRetrievalForTest();
  _resetMemeLearnerForTest();
  closeMemeStoreForTest();
  for (const suffix of ["", "-wal", "-shm"]) {
    try { fs.unlinkSync(testDb + suffix); } catch {  }
  }
  initMemeStore({ dbPath: testDb, seed: true, scanPacks: false });
});

after(() => {
  closeMemeStoreForTest();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
});

test("🎭 内置种子库初始化幂等 + 精确/别名/语音同音(ASR错字)三路听懂 + 零误报守卫", () => {
  const stats = memeStoreStats();
  assert.ok(stats.total >= 50, `应加载内置热梗种子库，实际 ${stats.total}`);

  const exact = matchHeardMemes("刚才这把差点给我整红温了");
  assert.equal(exact[0]?.entry.term, "红温");
  assert.equal(exact[0]?.matchKind, "exact");

  assert.equal(matchHeardMemes("他刚才打排位直接鸿文了")[0]?.entry.term, "红温");
  assert.equal(matchHeardMemes("你说的这事真都假都啊")[0]?.entry.term, "尊嘟假嘟");
  assert.equal(matchHeardMemes("听完老师点名瞬间汉留夹被")[0]?.entry.term, "汗流浃背");
  assert.equal(matchHeardMemes("楼下那只小哈机密好可爱")[0]?.entry.term, "哈基米");

  assert.equal(matchHeardMemes("我今天去楼下寄了个顺丰快递").length, 0, "寄快递不能误触发「寄了」");
  assert.equal(matchHeardMemes("下午三点去实验室写报告").length, 0, "普通日常句子不该误命中热梗");
});

test("💬 usage 与 origin 严格分离：平时顺着接梗不科普，明确问「什么梗/啥意思」才给出处", () => {
  const normal = buildChatMemeContext("笑死我了刚才被手机硬控半小时", null);
  assert.ok(normal.heardCount >= 1);
  assert.equal(normal.askedMeaning, false);
  assert.ok(normal.text.includes("绝不要主动科普定义"));
  assert.ok(!normal.text.includes("出处："));

  const asked = buildChatMemeContext("「尊嘟假嘟」是什么梗啊", null);
  assert.ok(asked.heardCount >= 1);
  assert.equal(asked.askedMeaning, true);
  assert.ok(asked.text.includes("出处："), "明确问出处时应提供 origin");

  const work = buildChatMemeContext("帮我改一下这个 PPT 里第三页的排版", null);
  assert.equal(work.text, "");
});

test("🧭 向量语境抛梗召回：高阈值宁缺毋滥 + 20 分钟防复读冷却 + 小圈子表达融合", () => {
  const vA = new Float32Array([1, 0, 0, 0]);
  const vB = new Float32Array([0, 1, 0, 0]);
  const vNearA = new Float32Array([0.96, 0.28, 0, 0]);

  upsertMeme({
    term: "测试专属梗",
    source: "personal",
    meaning: "舍友又在半夜点炸鸡",
    usage: "调侃一句「深夜罪恶热量准时打卡」",
    situations: "半夜点外卖 吃炸鸡 嘴硬减肥",
    vec: vecToBuf(vA),
  });
  upsertExpression("有人嘴硬说再也不熬夜", "先轻笑拆台说昨天也是这么讲的", "personal", vecToBuf(vA));

  const t0 = 1_800_000_000_000;
  const miss = recallSituationalMemes("随便聊点别的无关话题", vB, { now: t0 });
  assert.equal(miss.memes.length, 0);
  assert.equal(miss.expressions.length, 0);

  const hit1 = recallSituationalMemes("我真的再也不点夜宵炸鸡了", vNearA, { now: t0 });
  assert.equal(hit1.memes[0]?.entry.term, "测试专属梗");
  assert.equal(hit1.expressions[0]?.entry.situation, "有人嘴硬说再也不熬夜");

  const hit2 = recallSituationalMemes("又想吃炸鸡夜宵了", vNearA, { now: t0 + 5 * 60_000 });
  assert.equal(hit2.memes.some((m) => m.entry.term === "测试专属梗"), false);

  const hit3 = recallSituationalMemes("又想吃炸鸡夜宵了", vNearA, { now: t0 + RECENT_MEME_COOLDOWN_MS + 1000 });
  assert.equal(hit3.memes[0]?.entry.term, "测试专属梗");

  const banterCtx = buildBanterMemeContext("这波直接鸿文了，气得我想点炸鸡", vNearA, t0 + RECENT_MEME_COOLDOWN_MS * 2 + 2000);
  assert.ok(banterCtx.includes("红温"));
  assert.ok(banterCtx.includes("测试专属梗"));
});

test("📦 外部梗包兼容导入：astrbot-rag-kb chunks.jsonl + dsh JSON + 简单 KV 词典 + 个人私梗防覆写", () => {
  upsertMeme({ term: "宿舍暗号", source: "personal", meaning: "一起去吃宵夜", usage: "问一句今晚还吃吗" });

  const jsonl = [
    JSON.stringify({ id: 1, text: "【绝绝子】释义：极度夸张地夸赞太绝了。用法：形容离谱好看或反讽拉满。出处：饭圈流行语" }),
    JSON.stringify({ id: 2, text: "【宿舍暗号】释义：外部试图覆盖的释义" }),
  ].join("\n");
  const n1 = importMemePackContent(jsonl, ".jsonl", "import");
  assert.equal(n1, 1, "只应导入新增词条，绝不覆盖 personal 私梗");
  assert.equal(matchHeardMemes("今晚发宿舍暗号")[0]?.entry.meaning, "一起去吃宵夜");
  assert.equal(matchHeardMemes("这也太绝绝子了吧")[0]?.entry.term, "绝绝子");

  const kv = JSON.stringify({ "老六": "藏在暗处阴人、爱偷袭或悄悄搞事的家伙" });
  const n2 = importMemePackContent(kv, ".json", "import");
  assert.equal(n2, 1);
  assert.equal(matchHeardMemes("对面有个老六蹲草丛")[0]?.entry.term, "老六");

  assert.equal(extractAskedMemeTerm("「那很有生活了」是什么梗？"), "那很有生活了");
  assert.equal(extractAskedMemeTerm("请问哈基米啥意思"), "哈基米");
  assert.equal(extractAskedMemeTerm("这个是什么意思"), "");
});

test("🌐 主动多轮联网查证闭环：从他人对话抓未知语音同音梗 → 第 1 轮模糊 → 第 2 轮改词纠偏入库并自动记录原错字别名", async () => {
  const searchedQueries: string[] = [];
  let chatStep = 0;

  setMemeLearnerDepsForTest({
    searchAvailable: () => true,
    sleep: async () => {},
    search: async (q) => {
      searchedQueries.push(q);
      if (searchedQueries.length === 1) {
        return [{ title: "奥特曼玩具百科", url: "https://example.com/1", snippet: "普通商品介绍，无明确梗义", site: "test", date: "" }];
      }
      return [{
        title: "曼巴out是什么梗",
        url: "https://example.com/2",
        snippet: "源自科比告别演讲 Mamba Out，中文圈常用于潇洒退场、下班跑路或游戏彻底凉了的幽默收尾",
        site: "test",
        date: "",
      }];
    },
    chat: async () => {
      chatStep++;
      if (chatStep === 1) {
        return JSON.stringify({
          web_candidates: [
            { term: "曼巴奥特", asrGuess: "曼巴out", hint: "日常/体育梗", queries: ["曼巴奥特 是什么梗 网络用语", "曼巴out 是什么梗 怎么接梗"] },
          ],
          circle_jargon: [
            { term: "三食堂红油", meaning: "宿舍楼下某家超辣拌面", usage: "聊夜宵时顺口提一嘴", situations: "夜宵 吃面 很辣" },
          ],
          expressions: [
            { situation: "舍友又在吹明天早起", style: "轻飘飘回一句「明天早八咱走着瞧」" },
          ],
        });
      }
      if (chatStep === 2) {
        return JSON.stringify({
          status: "need_more",
          nextQuery: "曼巴out 是什么梗 怎么接梗",
          reason: "首轮搜到奥特曼商品，疑似语音同音把 out 听成了奥特",
        });
      }
      return JSON.stringify({
        status: "confirmed",
        term: "曼巴out",
        aliases: ["mamba out"],
        meaning: "潇洒收工退场，或彻底凉凉退出的幽默说法",
        usage: "下课下班秒溜或游戏翻车退场时补一句「直接曼巴out了」",
        origin: "源自科比退役演讲名言 Mamba Out",
        situations: "下班 下课 溜了 退场 结束 放弃",
        tags: ["谐音梗", "日常"],
      });
    },
  });

  const t0 = 1_800_000_000_000;
  const res = await runLearnBatch([
    { text: "下完这节课我直接曼巴奥特回宿舍", self: false, who: "舍友", channel: "ambient_voice" },
    { text: "顺便去吃三食堂红油吗", self: true, channel: "ambient_voice" },
  ], { now: t0 });

  assert.deepEqual(res.enqueued, ["曼巴奥特"]);
  assert.deepEqual(res.learnedPersonal, ["三食堂红油"]);
  assert.equal(res.learnedExpressions, 1);
  assert.deepEqual(res.learnedWeb, ["曼巴out"]);
  assert.equal(searchedQueries.length, 2, "应自动执行 2 轮渐进式联网查证");
  assert.equal(listPendingMemeProbes(10).length, 0, "查证完成后应从队列移除");

  const hitByTypo = matchHeardMemes("刚交完卷直接曼巴奥特");
  assert.equal(hitByTypo[0]?.entry.term, "曼巴out");
  assert.equal(hitByTypo[0]?.entry.source, "web_learned");
});

test("🛡 非梗 14 天阴性缓存 + 搜索词隐私脱敏 + 每日配额用尽保留队列待续查", async () => {
  const prevLimit = process.env.PARTITA_MEME_DAILY_SEARCHES;
  try {
    const scrubbed = sanitizeMemeSearchQuery("看看 https://a.com test@example.com 13812345678 某热梗 是什么梗");
    assert.ok(!scrubbed.includes("http"));
    assert.ok(!scrubbed.includes("@"));
    assert.ok(!scrubbed.includes("13812345678"));
    assert.ok(scrubbed.includes("某热梗"));

    const t0 = 1_800_100_000_000;
    process.env.PARTITA_MEME_DAILY_SEARCHES = "1";
    let calls = 0;
    setMemeLearnerDepsForTest({
      searchAvailable: () => true,
      sleep: async () => {},
      search: async () => {
        calls++;
        return [{ title: "普通物理教材", url: "https://example.com/p", snippet: "普通专业术语", site: "test", date: "" }];
      },
      chat: async () => JSON.stringify({ status: "not_meme", reason: "普通课程名词" }),
    });

    assert.equal(enqueueMemeProbe({ term: "普通热力学词", now: t0 }), true);
    assert.equal(enqueueMemeProbe({ term: "排第二的候选词", now: t0 + 10 }), true);
    await processMemeProbeQueue(5, t0 + 20);

    assert.equal(calls, 1, "当日配额 1 次，查完第一条应停手");
    assert.equal(getDailyMemeSearchUsed(t0 + 20), 1);
    assert.equal(isNegativeCached("普通热力学词", t0 + 30), true, "非梗应进入阴性缓存");
    assert.equal(enqueueMemeProbe({ term: "普通热力学词", now: t0 + 30 }), false, "阴性缓存内绝不再重复入队");
    assert.equal(listPendingMemeProbes(5).map((p) => p.term).includes("排第二的候选词"), true, "配额用尽时未查词条应留在队列待续查");
  } finally {
    if (prevLimit === undefined) delete process.env.PARTITA_MEME_DAILY_SEARCHES;
    else process.env.PARTITA_MEME_DAILY_SEARCHES = prevLimit;
  }
});

test("💰 持久化暂存池 + 2 字短梗放行 + 零成本水词过滤 + 大包批抽断电不漏句", async () => {
  assert.equal(dailyMemeSearchLimit(), 12, "默认每日联网搜索上限应为 12 次");

  assert.equal(isWorthSpoolingForMeme("嗯嗯"), false);
  assert.equal(isWorthSpoolingForMeme("好的！"), false);
  assert.equal(isWorthSpoolingForMeme("哈哈哈哈"), false);
  assert.equal(isWorthSpoolingForMeme("红温了"), false, "已精确认识的短梗不必重复花钱抽");
  assert.equal(isWorthSpoolingForMeme("绝绝子"), true, "3 字未知热梗必须放行");
  assert.equal(isWorthSpoolingForMeme("老六"), true, "2 字未知黑话必须放行");

  const t0 = 1_800_200_000_000;
  const burst = Array.from({ length: 40 }, (_, i) => ({
    text: `宿舍聊天第${i + 1}句带新词测试`,
    self: i % 2 === 0,
    channel: "wechat" as const,
  }));
  const spooled = observeCircleSpeech([...burst, { text: "好的", channel: "wechat" }, { text: "嗯嗯", channel: "wechat" }], null, "wechat", { schedule: false, now: t0 });
  assert.equal(spooled, 40, "40 句有效话全落盘，2 句水词被零成本滤掉");
  assert.equal(countMemeSpeechSpool(), 40);

  closeMemeStoreForTest();
  initMemeStore({ dbPath: testDb, seed: true, scanPacks: false });
  assert.equal(countMemeSpeechSpool(), 40, "重启后暂存池里的 40 句完整保留，零丢句");

  const seenBatchSizes: number[] = [];
  setMemeLearnerDepsForTest({
    searchAvailable: () => false,
    sleep: async () => {},
    search: async () => [],
    chat: async (_sys, user) => {
      const m = /共 (\d+) 句/.exec(user);
      seenBatchSizes.push(Number(m?.[1] ?? 0));
      return JSON.stringify({ web_candidates: [], circle_jargon: [], expressions: [] });
    },
  });

  await drainSpoolBatch({ now: t0 + 1000 });
  assert.equal(seenBatchSizes[0], BATCH_TAKE_MAX, "首轮应合并打包 32 句只调 1 次模型");
  assert.equal(countMemeSpeechSpool(), 40 - BATCH_TAKE_MAX, "剩余 8 句保留等下一批");

  await drainSpoolBatch({ now: t0 + 2000 });
  assert.equal(seenBatchSizes[1], 40 - BATCH_TAKE_MAX, "第二批应把剩余 8 句全部抽完");
  assert.equal(countMemeSpeechSpool(), 0, "全部抽完后暂存池清空");
});

test("🤫 圈内搜不到的私梗闭环：联网搜偏转圈内观察池（不拉黑）→ 跨次零成本累加语境 → 联合推断转正", async () => {
  const t0 = 1_800_300_000_000;
  setMemeLearnerDepsForTest({
    searchAvailable: () => true,
    sleep: async () => {},
    search: async () => [],
    chat: async (sys) => {
      if (sys.includes("多轮联网查证裁判")) {
        return JSON.stringify({ status: "maybe_circle", reason: "网上搜不到，看着像宿舍私下暗号" });
      }
      return JSON.stringify({
        status: "confirmed",
        confidence: 0.9,
        meaning: "学校北门那家通宵烧烤摊",
        usage: "半夜嘴馋或考完试时调侃「又要去北门副本报到了」",
        situations: "夜宵 烧烤 半夜 嘴馋 考完",
      });
    },
  });

  enqueueMemeProbe({ term: "北门副本", sampleContext: "考完试今晚去北门副本搓一顿", now: t0 });
  await processMemeProbeQueue(1, t0 + 100);
  assert.equal(isNegativeCached("北门副本", t0 + 200), false, "疑似圈内暗号绝不能进阴性黑名单");
  assert.equal(getCircleCandidate("北门副本")?.seenCount, 1);

  observeCircleSpeech([{ text: "半夜饿疯了，北门副本的烤茄子真香", channel: "wechat" }], null, "wechat", { schedule: false, now: t0 + 3600_000 });
  const c2 = getCircleCandidate("北门副本");
  assert.equal(c2?.seenCount, 2);
  assert.equal(c2?.contexts.length, 2);

  const promoted = await inferReadyCircleCandidates(t0 + 3700_000);
  assert.deepEqual(promoted, ["北门副本"]);
  assert.equal(getCircleCandidate("北门副本")?.status, "promoted");
  const hit = matchHeardMemes("今晚还去北门副本不");
  assert.equal(hit[0]?.entry.term, "北门副本");
  assert.equal(hit[0]?.entry.source, "personal");
});

test("💬 圈内神秘暗号 3 次猜不透 → 闲聊顺口问一嘴（24h 限 1 次，干活不插嘴）→ 主人回答/亲授立刻落库", async () => {
  const t0 = 1_800_400_000_000;
  recordCircleCandidate("七号暗号", "刚才触发七号暗号了", "ambient_voice", t0);
  recordCircleCandidate("七号暗号", "又来一次七号暗号", "wechat", t0 + 1000);
  recordCircleCandidate("七号暗号", "七号暗号真的绷不住", "ambient_voice", t0 + 2000);

  setMemeLearnerDepsForTest({
    searchAvailable: () => false,
    sleep: async () => {},
    search: async () => [],
    chat: async (sys) => {
      if (sys.includes("判断主人有没有解释清楚")) {
        return JSON.stringify({
          status: "answered",
          meaning: "宿管阿姨来查寝时的撤退暗号",
          usage: "聊到查寝或藏小电器时心领神会接一句",
          situations: "查寝 宿管 宿舍 撤退",
        });
      }
      return JSON.stringify({ status: "need_ask", reason: "太隐晦猜不透" });
    },
  });

  await inferReadyCircleCandidates(t0 + 3000);
  assert.equal(getCircleCandidate("七号暗号")?.status, "ask_owner");

  const workCtx = buildChatMemeContext("帮我改一下 PPT 的封面排版", null, t0 + 4000);
  assert.equal(workCtx.askCandidateTerm, "");

  const casualCtx = buildChatMemeContext("今天总算下课回宿舍躺平了", null, t0 + 5000);
  assert.equal(casualCtx.askCandidateTerm, "七号暗号");
  assert.ok(casualCtx.text.includes("七号暗号"));

  markCircleCandidateStatus("七号暗号", "asked", t0 + 6000);
  recordCircleCandidate("八号暗号", "八号暗号", "wechat", t0 + 6100);
  markCircleCandidateStatus("八号暗号", "ask_owner", t0 + 6200);
  assert.equal(pickCircleCandidateToAsk(t0 + 7000), null, "24h 冷却内绝不连环追问");

  const ok = await absorbOwnerAnswerForCircleCandidate(getCircleCandidate("七号暗号")!, "哈哈那是宿管阿姨查寝的撤退暗号啦", t0 + 8000);
  assert.equal(ok, true);
  assert.equal(matchHeardMemes("快跑，七号暗号来了")[0]?.entry.meaning, "宿管阿姨来查寝时的撤退暗号");

  assert.deepEqual(parseDirectMemeTeach("我们宿舍平时管教务处叫大魔王"), { term: "大魔王", meaning: "圈内对「教务处」的称呼" });
  const taught = handleOwnerCircleMemeTeach("我们宿舍平时管教务处叫大魔王", t0 + 9000);
  assert.equal(taught, "大魔王");
  assert.equal(matchHeardMemes("明天还得去大魔王盖章")[0]?.entry.source, "personal");
});

test("🧼 游戏态纵深防御：脏话宣泄 / 打游戏报点不进表达库，旁听两字词先观察不花联网配额，攒够跨时段才放行", async () => {
  let searched = 0;
  setMemeLearnerDepsForTest({
    searchAvailable: () => true,
    search: async () => { searched++; return []; },
    sleep: async () => {},
    chat: async (system) => {
      if (system.includes("主动学懂流行梗")) {
        assert.ok(system.includes("严禁把以下内容提取"), "提示词要明确禁掉报点 / 脏话 / 错字");
        return JSON.stringify({
          web_candidates: [
            { term: "鸿门", context: "鸿门那边有人", queries: ["鸿门 是什么梗"] },
          ],
          circle_jargon: [],
          circle_candidates: [{ term: "然后", context: "然后呢然后" }, { term: "卧槽", context: "卧槽" }],
          expressions: [
            { situation: "朋友抱怨作业多", style: "用脏话骂一句发泄情绪" },
            { situation: "舍友吹牛说明天早起", style: "轻飘飘回一句「走着瞧」" },
          ],
        });
      }
      return JSON.stringify({ status: "need_more" });
    },
  });
  const t0 = 1_800_000_000_000;
  const res = await runLearnBatch([
    { text: "鸿门那边有人快回防", self: true, channel: "ambient_voice" },
    { text: "舍友说明天六点起", self: false, who: "舍友", channel: "ambient_voice" },
  ], { now: t0 });

  assert.equal(res.learnedExpressions, 1, "只有正常的那条表达能进库");
  assert.deepEqual(listExpressions().filter((e) => e.source === "personal").map((e) => e.style), ["轻飘飘回一句「走着瞧」"]);
  assert.deepEqual(res.enqueued, [], "旁听两字词不直接进联网查证队列");
  assert.equal(searched, 0, "不花联网配额");
  assert.equal(getCircleCandidate("鸿门")?.seenCount, 1, "先进本机观察池攒次数");
  assert.equal(getCircleCandidate("然后"), null, "常见两字词不当暗号观察");
  assert.equal(getCircleCandidate("卧槽"), null, "脏话不当暗号观察");

  for (let i = 1; i <= 6; i++) recordCircleCandidate("鸿门", `鸿门第${i}次`, "ambient_voice", t0 + i * 60_000);
  assert.equal(circleCandidateEvidenceEnough(getCircleCandidate("鸿门")!), false);
  await inferReadyCircleCandidates(t0 + 10 * 60_000);
  assert.equal(getCircleCandidate("鸿门")?.status, "collecting");

  recordCircleCandidate("鸿门", "隔天又说鸿门", "ambient_voice", t0 + 13 * 3600_000);
  assert.equal(circleCandidateEvidenceEnough(getCircleCandidate("鸿门")!), true);
  assert.equal(circleCandidateEvidenceEnough({ term: "鸿门", seenCount: 1, sourceChannel: "wechat", createdAt: t0, lastSeenAt: t0 }), true);
  assert.equal(circleCandidateEvidenceEnough({ term: "北门副本", seenCount: 2, sourceChannel: "ambient_voice", createdAt: t0, lastSeenAt: t0 }), true);
});

test("🧼 脏话 / 宣泄判定：只认字面，正常的话不误伤", () => {
  assert.equal(isProfanityOrVenting("卧槽"), true);
  assert.equal(isProfanityOrVenting("你会不会玩啊"), true);
  assert.equal(isProfanityOrVenting("用爆粗口表达不满"), true);
  assert.equal(isProfanityOrVenting("轻飘飘回一句走着瞧"), false);
  assert.equal(isProfanityOrVenting("夸张反讽接一句"), false);
  assert.equal(isLearnableExpression("打游戏队友报点", "简短回应"), false);
  assert.equal(isLearnableExpression("舍友吹牛", "反讽接一句"), true);
  assert.equal(isCommonTwoCharWord("然后"), true);
  assert.equal(isCommonTwoCharWord("红温"), false);
});

test("🧽 梗库清理工具：只列出 / 删掉误学的，正常表达、内置梗不碰", async () => {
  const { findMemeNoise, purgeMemeNoise } = await import("./cleanup");
  upsertExpression("队友送人头", "骂一句卧槽", "personal");
  upsertExpression("舍友吹牛", "反讽接一句", "personal");
  recordCircleCandidate("然后", "然后呢", "ambient_voice", 1_800_000_000_000);
  recordCircleCandidate("鸿门", "鸿门有人", "ambient_voice", 1_800_000_000_000);
  markCircleCandidateStatus("鸿门", "ask_owner", 1_800_000_000_000);
  const before = memeStoreStats().total;
  const n = findMemeNoise();
  assert.deepEqual(n.expressions.map((e) => e.style), ["骂一句卧槽"]);
  assert.deepEqual(n.circle.map((c) => c.term).sort(), ["然后", "鸿门"].sort());
  const r = purgeMemeNoise(n);
  assert.equal(r.expressions, 1);
  assert.equal(r.circle, 2);
  assert.deepEqual(listExpressions().map((e) => e.style), ["反讽接一句"]);
  assert.equal(memeStoreStats().total, before, "内置梗一条不少");
});
