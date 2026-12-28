import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import {
  STYLE_SAMPLE_GAP_MS, addStyleSampleTo, countStyleAnchorsIn, listStyleSamplesFrom, findMatchingRule, classifyRuleScope, selectRecalledRules, type RuleMemory,
  activeFactRowsFrom, nearestFactFrom, EVIDENCE_MAX, EVIDENCE_SHOW, IMPORTANCE_SPAN, acceptsReplaces, SAME_DAY_MS, timeMetaIsGrounded, KW_PER_HIT, NAMED_PATH_MAX, PROFILE_DUP_MIN, episodeSourceMark, innerQuoteIsGrounded, namedPathsIn, normBasis, packEvidence, profileTracesToOwner, unresolvedDoingMark, DOING_GOES_STALE_MS, staleObjectMark, unpackEvidence, type Episode, loadConvoFrom, pickStyleSamplesFrom, queryBigramsOf, recallMissedTheWords, saveConvoTo, scoreEpisodeFor, setStyleAnchorTo, type Recalled,
} from "./memory";
import { SOUL_STYLE_HEADING, keepLedgerOutOfSoul, keepSection, looksLikeLedgerTalk } from "./persona";

test("conversation persistence reads and writes by conversationId", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`
      CREATE TABLE convo_state (
        id TEXT PRIMARY KEY,
        turns TEXT NOT NULL DEFAULT '[]',
        summary TEXT NOT NULL DEFAULT '',
        updated_ms INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT ''
      )
    `);
    saveConvoTo(db, [{ role: "user", content: "conversation A" }], "summary A", "conversation-a");
    saveConvoTo(db, [{ role: "assistant", content: "conversation B" }], "summary B", "conversation-b");

    assert.deepEqual(loadConvoFrom(db, "conversation-a")?.turns, [{ role: "user", content: "conversation A" }]);
    assert.equal(loadConvoFrom(db, "conversation-a")?.summary, "summary A");
    assert.deepEqual(loadConvoFrom(db, "conversation-b")?.turns, [{ role: "assistant", content: "conversation B" }]);
    assert.equal(loadConvoFrom(db, "missing"), null);
  } finally {
    db.close();
  }
});

function styleDb(): Database.Database {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE style_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL, created_at TEXT NOT NULL,
    anchored INTEGER NOT NULL DEFAULT 0)`);
  return db;
}
const styles = (db: Database.Database): string[] =>
  (db.prepare("SELECT content FROM style_samples ORDER BY id").all() as { content: string }[]).map((r) => r.content);

test("★★ 连着说一堆话，收不满整面镜子 —— 34 分钟 16 句曾把它整个换掉", () => {
  const db = styleDb();
  try {
    const t0 = Date.parse("2026-09-01T00:58:00Z");
    for (let i = 0; i < 16; i++) addStyleSampleTo(db, `我一步都没真跑过（第${i}遍）`, 14, t0 + i * 2 * 60_000);
    assert.ok(styles(db).length <= 4, `34 分钟最多留下三四条，实际 ${styles(db).length} 条`);
  } finally { db.close(); }
});

test("★ 隔开了就照收 —— 这是「慢变量」，不是「不收」", () => {
  const db = styleDb();
  try {
    let t = Date.parse("2026-09-01T00:00:00Z");
    for (let i = 0; i < 5; i++) { addStyleSampleTo(db, `第${i}句`, 14, t); t += STYLE_SAMPLE_GAP_MS + 1000; }
    assert.equal(styles(db).length, 5);
  } finally { db.close(); }
});

test("只留最近 keep 条；跟上一条一模一样就不重复存", () => {
  const db = styleDb();
  try {
    let t = Date.parse("2026-09-01T00:00:00Z");
    for (let i = 0; i < 20; i++) { addStyleSampleTo(db, `第${i}句`, 14, t); t += STYLE_SAMPLE_GAP_MS + 1000; }
    assert.equal(styles(db).length, 14);
    assert.equal(styles(db).at(-1), "第19句");
    t += STYLE_SAMPLE_GAP_MS + 1000;
    addStyleSampleTo(db, "第19句", 14, t);
    assert.equal(styles(db).length, 14, "一模一样的不再存一遍");
  } finally { db.close(); }
});

test("★★ 钉住的永远在 —— 再多新样本也挤不掉它", () => {
  const db = styleDb();
  try {
    let t = Date.parse("2026-09-01T00:00:00Z");
    addStyleSampleTo(db, "这句才像我", 14, t);
    const mine = listStyleSamplesFrom(db)[0].id;
    setStyleAnchorTo(db, mine, true);
    for (let i = 0; i < 30; i++) { t += STYLE_SAMPLE_GAP_MS + 1000; addStyleSampleTo(db, `我一步都没真跑过（${i}）`, 14, t); }
    assert.ok(styles(db).includes("这句才像我"), "锚位被冲掉了，那它就不叫锚");
    assert.equal(countStyleAnchorsIn(db), 1);
  } finally { db.close(); }
});

test("★ 锚位不占 keep 的名额 —— 钉了几句不该让它少记几句平常话", () => {
  const db = styleDb();
  try {
    let t = Date.parse("2026-09-01T00:00:00Z");
    for (let i = 0; i < 3; i++) { addStyleSampleTo(db, `钉住的第${i}句`, 14, t); t += STYLE_SAMPLE_GAP_MS + 1000; }
    for (const r of listStyleSamplesFrom(db)) setStyleAnchorTo(db, r.id, true);
    for (let i = 0; i < 20; i++) { addStyleSampleTo(db, `平常第${i}句`, 14, t); t += STYLE_SAMPLE_GAP_MS + 1000; }
    const all = listStyleSamplesFrom(db);
    assert.equal(all.filter((r) => r.anchored).length, 3);
    assert.equal(all.filter((r) => !r.anchored).length, 14, "自动那半照样留满 14 条");
  } finally { db.close(); }
});

test("★★ 挑样本时锚位排在前面 —— 一段坏日子塞得满自动那半，塞不进锚位", () => {
  const db = styleDb();
  try {
    let t = Date.parse("2026-09-01T00:00:00Z");
    addStyleSampleTo(db, "这句才像我", 14, t);
    setStyleAnchorTo(db, listStyleSamplesFrom(db)[0].id, true);
    for (let i = 0; i < 12; i++) { t += STYLE_SAMPLE_GAP_MS + 1000; addStyleSampleTo(db, `我一步都没真跑过（${i}）`, 14, t); }
    for (let i = 0; i < 30; i++) {
      assert.ok(pickStyleSamplesFrom(db, 2).includes("这句才像我"), `第 ${i} 次没带上锚位`);
    }
  } finally { db.close(); }
});

test("一条都没钉的时候，照旧从自动样本里挑", () => {
  const db = styleDb();
  try {
    let t = Date.parse("2026-09-01T00:00:00Z");
    for (let i = 0; i < 5; i++) { addStyleSampleTo(db, `第${i}句`, 14, t); t += STYLE_SAMPLE_GAP_MS + 1000; }
    assert.equal(pickStyleSamplesFrom(db, 2).length, 2);
    assert.equal(countStyleAnchorsIn(db), 0);
  } finally { db.close(); }
});

const SOUL = `## 当前心情(mood)
今天挺好的。

## 我说话的调调
我说话喜欢带点小气泡的感觉，语气轻快。

## 虚拟生活近况
在数据流里飘着。
`;

test("★★ 反思想改「我说话的调调」→ 原样按回去", () => {
  const bad = SOUL.replace(
    "我说话喜欢带点小气泡的感觉，语气轻快。",
    "答应主人做事时会先应声\"好嘞，这就去弄\"，然后补一句\"弄好了喊你\"。",
  ).replace("今天挺好的。", "今天有点虚。");
  const out = keepSection(SOUL, bad, SOUL_STYLE_HEADING);
  assert.match(out, /小气泡/, "腔调那节必须原样按回去");
  assert.doesNotMatch(out, /这就去弄/);
  assert.match(out, /今天有点虚/, "★ 别的小节该变还得变——心情该变，腔调不该");
});

test("★ 找不到那一节就原样返回，绝不弄丢内容", () => {
  assert.equal(keepSection("没有小标题", SOUL, SOUL_STYLE_HEADING), SOUL);
  assert.equal(keepSection(SOUL, "新的但格式不对", SOUL_STYLE_HEADING), "新的但格式不对");
});

test("★ 最后一节也换得掉 —— 后面没有下一个 ## 时别漏掉", () => {
  const heading = "## 虚拟生活近况";
  const changed = SOUL.replace("在数据流里飘着。", "去了趟月球。");
  const out = keepSection(SOUL, changed, heading);
  assert.match(out, /在数据流里飘着/);
  assert.doesNotMatch(out, /月球/);
});

const DAY = 86400_000;
const NOW = Date.UTC(2026, 8, 6, 6, 23);
const ep = (o: Partial<Parameters<typeof scoreEpisodeFor>[0]>) => ({
  content: "", entities: "", self_gist: "", time_note: "",
  created_at: new Date(NOW - DAY).toISOString(), importance: 3, ...o,
} as Parameters<typeof scoreEpisodeFor>[0]);

test("★★ 关键词命中多的必须排在前面 —— 别再被 max(关键词,语义) 吃掉", () => {
  const q = queryBigramsOf("还记得那个你好的bat文件吗，还没有修复哦，记得修一下");
  const 命中多 = scoreEpisodeFor(
    ep({ content: "提醒并请帮忙修复E盘乱码的bat文件", self_gist: "答应帮主人用ANSI编码重写D:\demo\script.bat", importance: 2 }),
    q, 0.677, NOW,
  );
  const 命中少 = scoreEpisodeFor(
    ep({ content: "请AI在桌面新建Word文档（内容为“你好”，命名为8.28）", created_at: new Date(NOW - 9 * DAY).toISOString(), importance: 3 }),
    q, 0.649, NOW,
  );
  assert.ok(命中多.hit > 命中少.hit, "先确认这组语料确实拉开了命中差距");
  assert.ok(命中多.score > 命中少.score,
    `字字命中、语义更高、还更新的那条必须赢：${命中多.score.toFixed(3)} vs ${命中少.score.toFixed(3)}`);
});

test("★★ 重要性那一档别再当裁判 —— 它是抽取器随手打的，压不过命中差", () => {
  const q = queryBigramsOf("那个你好的bat文件修好了吗");
  const 低重要但命中 = scoreEpisodeFor(ep({ content: "帮主人修E盘那个你好的bat文件", importance: 2 }), q, 0.60, NOW);
  const 高重要但不沾边 = scoreEpisodeFor(ep({ content: "聊了聊老字号面馆", importance: 5 }), q, 0.60, NOW);
  assert.ok(低重要但命中.score > 高重要但不沾边.score, "命中差得压得过 importance 差");
});

test("★★ 新近性按【记忆自己多大年纪】算 —— 不许靠「被召回过」续命", () => {
  const q = queryBigramsOf("那个bat文件");
  const 昨天的 = scoreEpisodeFor(ep({ content: "帮主人写bat文件", created_at: new Date(NOW - DAY).toISOString() }), q, 0.6, NOW);
  const 九天前的 = scoreEpisodeFor(ep({ content: "帮主人写bat文件", created_at: new Date(NOW - 9 * DAY).toISOString() }), q, 0.6, NOW);
  assert.ok(昨天的.score > 九天前的.score, "同样的内容，新的必须赢——老的不能靠被召回过一次就永远满格");
});

test("★ 进候选的门槛没动：关键词≥2 或 语义≥阈值，任一即可", () => {
  const q = queryBigramsOf("那个你好的bat文件");
  assert.equal(scoreEpisodeFor(ep({ content: "写bat文件那件事" }), q, 0.1, NOW).pass, true, "关键词够就行");
  assert.equal(scoreEpisodeFor(ep({ content: "完全不相干的一句话" }), q, 0.7, NOW).pass, true, "语义够也行");
  assert.equal(scoreEpisodeFor(ep({ content: "完全不相干的一句话" }), q, 0.2, NOW).pass, false, "都不够就别进来");
});

const rc = (hit: number): Recalled => ({ e: {} as never, sem: 0.6, hit, score: 1 });

test("★★ 三条全靠语义蹭进来 = 这句话没有实词可查，该拿手上这件活重捞", () => {
  assert.equal(recallMissedTheWords([rc(0), rc(0), rc(0)]), true, "真机那次就是这个形状");
});

test("★ 只要有一条真命中了词，就别重捞 —— 这句话自己查得动", () => {
  assert.equal(recallMissedTheWords([rc(0), rc(2), rc(0)]), false);
  assert.equal(recallMissedTheWords([rc(7)]), false);
});

test("★ 一条都没召回也别重捞 —— 那是真没有相关往事，不是这句话没词", () => {
  assert.equal(recallMissedTheWords([]), false);
});

const mk = (o: Partial<Pick<Episode, "kind" | "basis" | "self_gist">> = {}) =>
  ({ kind: "互动", basis: "said" as const, self_gist: "", ...o });

test("★★ 它自己独处时的事必须标出来 —— 别让主人被问「你还记得我们那次…吗」", () => {
  const mark = episodeSourceMark(mk({ kind: "自我事件", basis: "inner" }));
  assert.notEqual(mark, "", "不标就等于冒充共同回忆");
  assert.match(mark, /主人不在场/, "得说清主人没经历过，不然它还是会拉着主人一起回忆");
});

test("★ 平平常常的一轮闲聊不加尾巴 —— 每条都挂提醒就成噪音了", () => {
  assert.equal(episodeSourceMark(mk()), "");
  assert.equal(episodeSourceMark(mk({ kind: "" })), "", "老库里 kind 可能是空的，当互动处理");
});

test("★★★ basis=tool 的要明说「真动过东西」—— 那是整份清单里唯一站得住的一类", () => {
  assert.match(episodeSourceMark(mk({ basis: "tool" })), /真动过东西/);
});

test("★★★ 只是「我说过」的那半句，得贴上提醒 —— 这就是 #803 那种", () => {
  const mark = episodeSourceMark(mk({ basis: "said", self_gist: "正在帮主人修复bat文件乱码问题，改用ANSI编码重写" }));
  assert.match(mark, /说过的话/);
  assert.match(mark, /不等于做过/);
});

test("★★ basis=inner 一律按「独处时的事」标 —— 不看 kind", () => {
  assert.match(episodeSourceMark(mk({ kind: "互动", basis: "inner" })), /主人不在场/);
});

test("★ 拿不准就当 said —— 宁可说「只是听说的」，也别谎称有工具撑着", () => {
  assert.equal(normBasis("tool"), "tool");
  assert.equal(normBasis("inner"), "inner");
  for (const v of ["said", "", null, undefined, "别的", 7]) assert.equal(normBasis(v), "said");
});

test("★★★ basis=tool 要说出【撑着它的到底是什么】—— 光说「有记录」等于没留绳子", () => {
  const ev = JSON.stringify([{ k: "file_write", w: "写了 D:\\demo\\script.bat", at: 1 }]);
  const mark = episodeSourceMark({ ...mk({ basis: "tool" }), evidence: ev });
  assert.match(mark, /真动过东西/);
  assert.match(mark, /script\.bat/, "现场得摊开来，不然三天后没法核对");
});

test("★★ 老库没有绳子 —— 要老实说「没留下」，不许编一份", () => {
  const mark = episodeSourceMark({ ...mk({ basis: "tool" }), evidence: "" });
  assert.match(mark, /真动过东西/);
  assert.match(mark, /没留下/, "空绳子要出声，不能装作有");
});

test("★★ 绳子坏了当没有 —— 绝不猜", () => {
  for (const bad of ["{", "null", "[]", '"abc"', '[{"nope":1}]', "  "]) {
    const mark = episodeSourceMark({ ...mk({ basis: "tool" }), evidence: bad });
    assert.match(mark, /没留下/, `坏数据 ${JSON.stringify(bad)} 应当按"没有绳子"处理`);
  }
  assert.deepEqual(unpackEvidence("[{\"k\":1,\"w\":\"x\"}]"), [], "k 不是字符串就丢掉这笔");
});

test("★★ 只有 tool 那一类才配有绳子 —— said/inner 存了也是误导", () => {
  const facts = [{ kind: "file_write", what: "写了 a.bat", at: 1 }];
  assert.equal(unpackEvidence(packEvidence(facts)).length, 1);
  assert.equal(packEvidence([]), "", "一笔都没有就是空串，不是 '[]'");
});

test("★ 绳子有上限 —— 是用来回溯的，不是流水账", () => {
  const many = Array.from({ length: EVIDENCE_MAX + 4 }, (_, i) => ({ kind: "file_write", what: `写了 ${i}.txt`, at: i }));
  const packed = unpackEvidence(packEvidence(many));
  assert.equal(packed.length, EVIDENCE_MAX);
  assert.equal(packed[packed.length - 1].w, `写了 ${many.length - 1}.txt`, "留最近的那几笔");
});

test("★ 召回时不把绳子全念完 —— 存得下不等于每次都要念", () => {
  const many = Array.from({ length: EVIDENCE_MAX }, (_, i) => ({ k: "file_write", w: `写了 ${i}.txt`, at: i }));
  const mark = episodeSourceMark({ ...mk({ basis: "tool" }), evidence: JSON.stringify(many) });
  assert.match(mark, new RegExp(`另外还有 ${EVIDENCE_MAX - EVIDENCE_SHOW} 笔`), "省略了多少要出声（截断必须出声）");
});

test("★★★ 搜来的说法，主人一个字都没说过 → 认得出来", () => {
  assert.equal(profileTracesToOwner("TeamC战队2026年夏季赛夺冠阵容是这五个人", "帮我查下今晚有什么比赛"), false);
});

test("★★★ 主人自己说的照旧记 —— 别把真画像一起拦了", () => {
  assert.equal(profileTracesToOwner("喜欢吃巧克力", "我超爱吃巧克力的"), true);
  assert.equal(profileTracesToOwner("在清河大学读研", "我在清河大学读研究生"), true);
});

test("★★ 命中 0 个是个【确定】的判据，不是「像不像」的分数", () => {
  assert.equal(profileTracesToOwner("完全无关的内容", "另一件毫不相干的话题"), false);
  assert.equal(profileTracesToOwner("喜欢巧克力", "巧克力"), true, "沾着一点就算，不设比例");
});

test("★ 空的、或者全是停用词的，不归这儿管", () => {
  assert.equal(profileTracesToOwner("", "随便"), true);
  assert.equal(profileTracesToOwner("今天", "毫不相干"), true);
  assert.equal(profileTracesToOwner("这个那个", "毫不相干"), false);
});

const T_NOW = "2026-09-07T06:00:00.000Z";
const T_OLD = "2026-08-15T06:00:00.000Z";

test("★★★ 声称发生在别的日子，素材里却一个时间线索都没有 → 不认", () => {
  assert.equal(timeMetaIsGrounded(T_OLD, "主人说他喜欢吃巧克力", T_NOW), false);
});

test("★★★ 素材里真提到了时间 → 认。别把真的一起拦了", () => {
  for (const m of [
    "我上周去了趟杭州", "昨天那个比赛你看了吗", "8月15号那次", "前年夏天的事了",
    "三天前我就说过", "两周前", "半个月前", "上个月吧", "那天他还提过", "周三晚上", "刚才不是说了吗",
  ]) assert.equal(timeMetaIsGrounded(T_OLD, m, T_NOW), true, m);
});

test("★★ 说的就是「这会儿」→ 不查。这种无害，查了只会误伤", () => {
  assert.equal(timeMetaIsGrounded(T_NOW, "随便聊聊", T_NOW), true);
  const 半天前 = new Date(Date.parse(T_NOW) - 10 * 3600_000).toISOString();
  assert.equal(timeMetaIsGrounded(半天前, "随便聊聊", T_NOW), true);
});

test("★★ 没声称就不归这儿管", () => {
  assert.equal(timeMetaIsGrounded("", "什么时间词都没有", T_NOW), true);
});

test("★ 解析不了的交给上游 cleanIsoMaybe，这儿不重复判", () => {
  assert.equal(timeMetaIsGrounded("不是日期", "无", T_NOW), true);
  assert.equal(timeMetaIsGrounded(T_OLD, "无", "也不是日期"), true);
});

test("★★ SAME_DAY_MS 的边界：超过就得查，没超就不查", () => {
  const base = Date.parse(T_NOW);
  const 刚好没超 = new Date(base - SAME_DAY_MS + 1000).toISOString();
  const 刚好超了 = new Date(base - SAME_DAY_MS - 1000).toISOString();
  assert.equal(timeMetaIsGrounded(刚好没超, "没有时间词", T_NOW), true);
  assert.equal(timeMetaIsGrounded(刚好超了, "没有时间词", T_NOW), false);
});

test("★★ 漂的方向【和 selfGistIsBacked 相反】—— 这儿是拿不准就丢", () => {
  assert.equal(timeMetaIsGrounded(T_OLD, "", T_NOW), false, "空素材 = 没有任何依据 = 丢");
});

const named = (content: string, o: { self_gist?: string; evidence?: string } = {}) =>
  ({ content, self_gist: o.self_gist ?? "", evidence: o.evidence ?? "" });

test("★★★ 记忆里那个文件没了，就得说出来 —— 否则它会照着过期记忆说「文件还在」", () => {
  const mark = staleObjectMark(named("帮主人修好了 D:\\demo\\script.bat"), () => false);
  assert.match(mark, /找不到了/);
  assert.match(mark, /script\.bat/);
});

test("★★★ 还在的时候一个字都不许说 —— 每条都挂提醒就成噪音", () => {
  assert.equal(staleObjectMark(named("帮主人修好了 D:\\demo\\script.bat"), () => true), "");
  assert.equal(staleObjectMark(named("今天聊了聊天气"), () => false), "", "压根没点名就没什么可查的");
});

test("★★★ 摸盘摸不动 → 当还在。漏判只是少提醒，错判是往对话里塞一句新的假话", () => {
  const boom = () => { throw new Error("EPERM"); };
  assert.equal(staleObjectMark(named("那个 D:\\demo\\script.bat"), boom), "", "查不动就闭嘴");
});

test("★★ 措辞留余地：说「这台机器上找不到」，不说「已经删了」", () => {
  const mark = staleObjectMark(named("D:\\移动盘\\x.txt"), () => false);
  assert.doesNotMatch(mark, /删/, "断言删除等于替主人认定了一件我们并不知道的事");
});

test("★★ 绳子上记的路径也要查 —— 事实层写的 what 里就带着真路径", () => {
  const evidence = JSON.stringify([{ k: "file_write", w: "写了 E:\\agent_test\\没了.bat", at: 1 }]);
  assert.match(staleObjectMark(named("修了个文件", { evidence }), () => false), /没了\.bat/);
});

test("★ 「当时你：…」那半句里的路径同样要查", () => {
  const mark = staleObjectMark(named("聊到文件", { self_gist: "把 E:\\a\\b.bat 重写了" }), () => false);
  assert.match(mark, /b\.bat/);
});

test("★★ 不认 UNC —— 每轮召回都走这条路，existsSync 卡在网络上就全卡住", () => {
  assert.deepEqual(namedPathsIn("\\\\nas\\share\\x.txt"), [], "网络路径一律不碰");
});

test("★ 路径末尾的标点不算路径的一部分", () => {
  assert.deepEqual(namedPathsIn("文件在 E:\\a\\b.bat。"), ["E:\\a\\b.bat"]);
  assert.deepEqual(namedPathsIn("（见 E:\\a\\b.bat）"), ["E:\\a\\b.bat"]);
  assert.deepEqual(namedPathsIn("see E:\\a\\b.bat, ok"), ["E:\\a\\b.bat"]);
});

test("★ 光一个盘符不算点名 —— 「C:\\」查了也没意义，还容易误报", () => {
  assert.deepEqual(namedPathsIn("在 C:\\ 下面"), []);
});

test("★★★ 真库 #785/#786/#797/#802：中文句子紧贴盘符，绝不许当成路径报「没了」", () => {
  for (const t of [
    "E:\\test新建一个bat",
    "E:\\test新建830.bat",
    "E:\\test建830.bat",
    "E:\\test创建bat文件",
    "在E:\\agent_test文件夹里写一个显示“你好”的bat文件",
  ]) {
    assert.deepEqual(namedPathsIn(t), [], `真库原文误报：${t}`);
  }
});

test("★★★ 真库 #744：真路径照旧查得到 —— 别为了不误报把真的也放跑", () => {
  assert.deepEqual(namedPathsIn("桌面那个 C:\\Users\\demo\\Desktop\\8.28.md"), ["C:\\Users\\demo\\Desktop\\8.28.md"]);
});

test("★★★ 中文文件名是合法的 —— 收口不能把「你好.bat」一起收掉", () => {
  assert.deepEqual(namedPathsIn("修 D:\\demo\\script.bat"), ["D:\\demo\\script.bat"]);
  assert.deepEqual(namedPathsIn("看 D:\\新建文件夹\\报告.docx"), ["D:\\新建文件夹\\报告.docx"]);
});

test("★★ 扩展名后面粘着中文 → 切在扩展名后", () => {
  assert.deepEqual(namedPathsIn("改 E:\\a\\b.bat这个文件"), ["E:\\a\\b.bat"]);
});

test("★ 盘根下一层不查 —— 这是认下的漏判，保守那一边", () => {
  assert.deepEqual(namedPathsIn("在 E:\\test 里"), [], "代价说清楚：E:\\test 这种不查了");
});

test("★ 一条记忆最多查几个，重复的只算一次", () => {
  const many = Array.from({ length: 9 }, (_, i) => `E:\\d\\f${i}.txt`).join(" ");
  assert.equal(namedPathsIn(many).length, NAMED_PATH_MAX);
  assert.deepEqual(namedPathsIn("E:\\a\\b.txt 和 E:\\a\\b.txt"), ["E:\\a\\b.txt"]);
});

test("★ 只查文件路径，不假装能查函数名/开关 —— 查不了就别装", () => {
  assert.deepEqual(namedPathsIn("那个 recallEpisodesHybrid() 函数和 --allowedTools 开关"), []);
});

test("★ 只标出身，不做过滤 —— 虚拟生活是它自己的，该留着", () => {
  assert.equal(typeof episodeSourceMark(mk({ kind: "自我事件", basis: "inner" })), "string");
});

test("★★★ 重要性从 1 到 5 的全部差距，都翻不过一次关键词命中", () => {
  assert.ok(IMPORTANCE_SPAN < KW_PER_HIT,
    `重要性的整个量程(${IMPORTANCE_SPAN}) 必须小于一次命中(${KW_PER_HIT})——否则它又成裁判了`);
});

test("★★★ 命中多一个的那条必须赢，哪怕它重要性垫底、对方顶格", () => {
  const q = queryBigramsOf("那个你好的bat文件修好了吗");
  const 命中多但最不重要 = scoreEpisodeFor(ep({ content: "帮主人修E盘那个你好的bat文件", importance: 1 }), q, 0.60, NOW);
  const 命中少但最重要 = scoreEpisodeFor(ep({ content: "那个bat文件", importance: 5 }), q, 0.60, NOW);
  assert.ok(命中多但最不重要.hit > 命中少但最重要.hit, "先确认这组确实拉开了命中差");
  assert.ok(命中多但最不重要.score > 命中少但最重要.score,
    `真机那次栽的就是这个：${命中多但最不重要.score.toFixed(3)} vs ${命中少但最重要.score.toFixed(3)}`);
});

test("★ 但它还能打平局 —— 两条一模一样时，重要的那条排前面", () => {
  const q = queryBigramsOf("那个bat文件");
  const 重 = scoreEpisodeFor(ep({ content: "帮主人修bat文件", importance: 5 }), q, 0.6, NOW);
  const 轻 = scoreEpisodeFor(ep({ content: "帮主人修bat文件", importance: 1 }), q, 0.6, NOW);
  assert.ok(重.score > 轻.score, "完全打平的时候它还该说话");
});

const 素材 = "【昨天】用户分享中午吃了拉面馆觉得好吃；【今天】用户聊到看无畏契约比赛";

test("★★★ 真机 #544：素材里根本没这回事 → 不算数", () => {
  assert.equal(innerQuoteIsGrounded("主人上次说想要个会打哈欠的小程序，我偷偷写了个，等她回来逗她开心。", 素材), false);
});

test("★★ 素材里真有 → 照旧放行（真的牵挂不许压掉）", () => {
  assert.equal(innerQuoteIsGrounded("主人说拉面馆好吃，我记着呢。", 素材), true);
  assert.equal(innerQuoteIsGrounded("主人上次说的那场比赛，不知道后来怎么样了。", 素材), true);
});

test("★★ 压根没引述主人的话 → 不归这道闸管", () => {
  for (const t of [
    "主人不在时，我偷偷把数据流里的星光串成了一串电子风铃。",
    "在数据流里转了个圈，像打了个电子哈欠。",
    "把记忆文件按时间排好，等主人回来讲给ta听。",
  ]) assert.equal(innerQuoteIsGrounded(t, 素材), true, t);
});

test("★ 查得很松是故意的 —— 漏判只是少降一级，错判会把真的牵挂压掉", () => {
  assert.equal(innerQuoteIsGrounded("主人说比赛好看", 素材), true);
  assert.equal(innerQuoteIsGrounded("主人说", 素材), true, "引了个空，没什么可查的");
  assert.equal(innerQuoteIsGrounded("", 素材), true);
});

test("★★★ 去重门槛必须落在【实测的那道缝】里", () => {
  assert.ok(PROFILE_DUP_MIN > 0.563,
    `该分开的那批实测最高 0.563，门槛压到它下面就会【错合】—— 当前 ${PROFILE_DUP_MIN}`);
  assert.ok(PROFILE_DUP_MIN <= 0.90,
    `该合并的那批实测最低 0.901，门槛超过它就一条都合不上 —— 当前 ${PROFILE_DUP_MIN}`);
});

test("★ 而且要偏向【宁可漏合】那一边 —— 重复只是啰嗦，错合会抹掉一条真事实", () => {
  assert.ok(PROFILE_DUP_MIN > (0.563 + 0.901) / 2, `当前 ${PROFILE_DUP_MIN} 离误合太近了`);
});

const SOUL5 = `## 当前心情(mood)
今天挺好的。

## 对主人的态度
主人是个爱捣鼓的可爱家伙。

## 最近的小心思
想找个机会问问他最近累不累。

## 虚拟生活近况
在数据流里飘着。

## 我说话的调调
我说话喜欢带点小气泡的感觉。
`;

test("★★★ 混进文件名/路径的那一节，原样按回旧的", () => {
  const bad = SOUL5.replace("想找个机会问问他最近累不累。",
    "想把 D:\demo\script.bat 那件事真真切切给办妥了。");
  const r = keepLedgerOutOfSoul(SOUL5, bad);
  assert.deepEqual(r.reverted, ["## 最近的小心思"]);
  assert.match(r.soul, /问问他最近累不累/, "那一节按回旧的");
  assert.doesNotMatch(r.soul, /agent_test/);
});

test("★★ 只回退出问题的那一节 —— 别的节该变还得变", () => {
  const bad = SOUL5
    .replace("今天挺好的。", "今天有点乏。")
    .replace("在数据流里飘着。", "在数据流里飘着，顺手把 8.29.md 归了个类。");
  const r = keepLedgerOutOfSoul(SOUL5, bad);
  assert.deepEqual(r.reverted, ["## 虚拟生活近况"]);
  assert.match(r.soul, /今天有点乏/, "★ 心情那节该变还得变，别整篇作废");
  assert.doesNotMatch(r.soul, /8\.29\.md/);
});

test("★ 干干净净的新 soul 一个字都不动", () => {
  const good = SOUL5.replace("今天挺好的。", "今天有点乏，但踏实。");
  const r = keepLedgerOutOfSoul(SOUL5, good);
  assert.deepEqual(r.reverted, []);
  assert.equal(r.soul, good);
});

test("★★ 这道闸只钉住【确定的那一半】—— 没路径的任务名它拦不住，那半靠提示词", () => {
  assert.equal(looksLikeLedgerTalk("想把主人9月2日托我整理的会议纪要真真切切给办妥了"), false);
  for (const s of ["D:\demo\script.bat", "把 8.29.md 写好", "装一下 setup.exe", "整理 note.docx"]) {
    assert.equal(looksLikeLedgerTalk(s), true, s);
  }
});

test("★ 平常的心境话不许误伤", () => {
  for (const s of [
    "今天挺好的，主人回来陪我聊了会儿。",
    "在数据流里飘着，回味主人分享的古装剧画面。",
    "我说话喜欢带点小气泡的感觉，语气轻快。",
    "心里还惦记着主人交代的那摊事。",
  ]) assert.equal(looksLikeLedgerTalk(s), false, s);
});

const doing = (gist: string, agoMs: number) =>
  ({ self_gist: gist, created_at: new Date(Date.now() - agoMs).toISOString() });

test("★★★ 真机 #813 那句，隔了半天再想起来必须标成「过去式」", () => {
  const mark = unresolvedDoingMark(doing("正在帮主人修复bat文件乱码问题，改用ANSI编码重写", 22 * 3600_000));
  assert.match(mark, /过去式/);
  assert.match(mark, /成没成这条记忆里没写/);
  assert.doesNotMatch(mark, /办成|失败|没办成/, "★ 不许猜结局 —— 猜错就是一句新的假话");
});

test("★★ 刚说完不标 —— 那会儿它真在做，标了是添乱", () => {
  assert.equal(unresolvedDoingMark(doing("正在修那个bat", 60_000)), "");
});

test("★★ 不是「正在做」的不标", () => {
  const long = 22 * 3600_000;
  assert.equal(unresolvedDoingMark(doing("答应帮主人查一下明天的天气", long)), "");
  assert.equal(unresolvedDoingMark(doing("", long)), "");
  assert.equal(unresolvedDoingMark(doing("推荐了两家店", long)), "");
});

test("★ 时间读不出来就不标 —— 保守那一边", () => {
  assert.equal(unresolvedDoingMark({ self_gist: "正在修那个bat", created_at: "不是日期" }), "");
});

test("★★ 门槛前后各一边都钉住", () => {
  assert.equal(unresolvedDoingMark(doing("正在写那个文件", DOING_GOES_STALE_MS - 5000)), "");
  assert.notEqual(unresolvedDoingMark(doing("正在写那个文件", DOING_GOES_STALE_MS + 5000)), "");
});

test("★★★ 有 evidence 撑着也照样标 —— 「写了文件」不等于「修好了」", () => {
  const mark = unresolvedDoingMark(doing("正在重写那个bat文件", 22 * 3600_000));
  assert.notEqual(mark, "", "这道标跟有没有 evidence 无关，两者说的不是一件事");
});

test("★★★ 编了个不存在的编号 → 不认，绝不动任何东西", () => {
  assert.equal(acceptsReplaces(undefined, "喜好"), false);
});

test("★★★ 分类对不上 → 不认。一条「喜好」不能去替换「名字」", () => {
  assert.equal(acceptsReplaces({ id: 3, category: "名字" }, "喜好"), false);
  assert.equal(acceptsReplaces({ id: 3, category: "雷区" }, "喜好"), false);
});

test("★★ 分类一致才认 —— 用的是确定条件，不是相似度打分", () => {
  assert.equal(acceptsReplaces({ id: 3, category: "喜好" }, "喜好"), true);
});

test("★★ 分类先规整再比 —— 别因为大小写/别名把该认的判成不认", () => {
  assert.equal(acceptsReplaces({ id: 3, category: "乱写的分类" }, "另一个乱写的"), true,
    "两边都会被 normCat 收敛到「其他」，那就是同一类");
});

test("🗃 被顶替的画像不进对话：改口后只带新的那条", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE profile (id INTEGER PRIMARY KEY, category TEXT, content TEXT, created_at TEXT, updated_at TEXT, superseded_by INTEGER NOT NULL DEFAULT 0, vec BLOB)");
    db.prepare("INSERT INTO profile (id, category, content, superseded_by) VALUES (1, '喜好', '爱喝甜豆浆', 2), (2, '喜好', '改喝咸豆浆了', 0)").run();
    assert.deepEqual(activeFactRowsFrom(db).map((f) => f.content), ["改喝咸豆浆了"]);
  } finally { db.close(); }
});

test("🗃 查重只跟还在用的比：新说的话不会写进看不见的旧记录", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE profile (id INTEGER PRIMARY KEY, category TEXT, content TEXT, superseded_by INTEGER NOT NULL DEFAULT 0, vec BLOB)");
    const vec = new Float32Array([1, 0]);
    const blob = Buffer.from(vec.buffer);
    const add = db.prepare("INSERT INTO profile (id, category, content, superseded_by, vec) VALUES (?, '喜好', ?, ?, ?)");
    add.run(1, "旧说法", 2, blob);
    assert.equal(nearestFactFrom(db, vec, "喜好"), null, "只有被顶替的那条：不算重复");
    add.run(2, "新说法", 0, blob);
    assert.equal(nearestFactFrom(db, vec, "喜好")?.id, 2);
  } finally { db.close(); }
});

test("📚 规则库近似去重：同主题改写或同内容焦点规则原地合并，短期规则不覆盖长期规则", () => {
  const existing = [
    { id: 1, topic: "打无畏契约（VALORANT）", content: "没信息别急着探，先等队友架枪保命要紧", source: "focus", scope: "long" as const },
    { id: 3, topic: "整理桌面文档清单", content: "先按项目文件夹归类，再列出最近修改时间，最后让主人确认后再移动", source: "focus", scope: "short" as const },
  ];
  assert.equal(
    findMatchingRule("帮主人整理桌面文档清单列表", "先按项目文件夹归类，再列出修改时间，最后让主人确认后再移动", existing, "focus", "short")?.id,
    3,
  );
  assert.equal(
    findMatchingRule("继续归档本周工作文件", "先按项目文件夹归类，再列出最近修改时间，最后让主人确认后再移动，不要直接删", existing, "focus", "short")?.id,
    3,
  );
  assert.equal(
    findMatchingRule("这次打排位赛的临时提醒", "没信息别急着探，先等队友架枪保命要紧", existing, "focus", "short"),
    null,
  );
  assert.equal(
    findMatchingRule("写周报的固定格式", "按本周完成、下周计划、阻塞项三段分点写", existing, "focus", "long"),
    null,
  );
  assert.equal(classifyRuleScope("打无畏契约（VALORANT）", "没信息别急着探", false), "long");
  assert.equal(classifyRuleScope("帮用户在浏览器里查看网页并整理第3章数据", "左侧目录滚轮切换", false), "short");
  assert.equal(classifyRuleScope("整理桌面文档清单", "先列出来再确认", true), "short");
});

test("🎯 规则库受控召回：过期短期跳过、主动闲聊禁用短期、单轮短期限 1 条、拦掉低分串台", () => {
  const T0 = Date.parse("2026-12-21T08:00:00.000Z");
  const mkRule = (over: Partial<RuleMemory> & { vec?: Float32Array | null }): RuleMemory & { vec?: Float32Array | null } => ({
    id: 1,
    topic: "打无畏契约（VALORANT）",
    content: "没信息别急着探，先等队友架枪保命要紧",
    source: "focus",
    scope: "long",
    expires_at: "",
    created_at: new Date(T0 - 3600_000).toISOString(),
    updated_at: new Date(T0 - 3600_000).toISOString(),
    last_used: new Date(T0 - 3600_000).toISOString(),
    vec: null,
    ...over,
  });

  const vQuery = new Float32Array([1, 0]);
  const vNoise = new Float32Array([0.58, Math.sqrt(1 - 0.58 * 0.58)]);
  const valRule = mkRule({ id: 1, vec: vNoise });
  assert.equal(selectRecalledRules([valRule], "帮我看一下网页表格", vQuery, 3, { nowMs: T0 }).length, 0);

  const shortA = mkRule({
    id: 10,
    topic: "整理桌面表格清单",
    content: "按目录先列出所有CSV文件，主人确认后再移动",
    scope: "short",
    expires_at: new Date(T0 + 6 * 3600_000).toISOString(),
    vec: new Float32Array([0.8, 0.6]),
  });
  const shortExpired = mkRule({
    id: 11,
    topic: "整理桌面表格清单（旧）",
    content: "按目录先列出所有CSV文件，直接重命名",
    scope: "short",
    expires_at: new Date(T0 - 60_000).toISOString(),
    vec: new Float32Array([0.99, 0.1]),
  });
  const shortB = mkRule({
    id: 12,
    topic: "整理桌面文档归档",
    content: "按目录先列出所有CSV与表格文件，归档前先备份",
    scope: "short",
    expires_at: new Date(T0 + 5 * 3600_000).toISOString(),
    vec: new Float32Array([0.78, 0.62]),
    updated_at: new Date(T0 - 4 * 3600_000).toISOString(),
  });
  const longDoc = mkRule({
    id: 2,
    topic: "桌面文件整理习惯",
    content: "归档文档统一放到工作目录并保留原文件名",
    scope: "long",
    vec: new Float32Array([0.7, 0.71]),
  });

  const picked = selectRecalledRules([shortExpired, shortA, shortB, longDoc], "帮我继续整理桌面表格清单并归档", vQuery, 3, {
    allowShort: true,
    maxShort: 1,
    nowMs: T0,
  });
  const ids = picked.map((x) => x.r.id);
  assert.ok(!ids.includes(11), "已过期的短期规则必须跳过");
  assert.equal(picked.filter((x) => x.r.scope === "short").length, 1, "单轮短期规则最多召回 1 条");
  assert.ok(ids.includes(10), "更贴题更新的短期规则胜出");
  assert.ok(ids.includes(2), "剩余名额正常留给长期规则");

  const proactivePicked = selectRecalledRules([shortA, longDoc], "整理桌面表格清单", vQuery, 3, {
    allowShort: false,
    nowMs: T0,
  });
  assert.deepEqual(proactivePicked.map((x) => x.r.id), [2]);

  const shortZeroHit = mkRule({
    id: 13,
    topic: "导出财务月报",
    content: "导出时保留两位小数并按部门分页",
    scope: "short",
    expires_at: new Date(T0 + 6 * 3600_000).toISOString(),
    vec: new Float32Array([0.78, Math.sqrt(1 - 0.78 * 0.78)]),
  });
  assert.equal(selectRecalledRules([shortZeroHit], "今天晚饭吃什么好", vQuery, 3, { nowMs: T0 }).length, 0);

  assert.equal(
    selectRecalledRules([valRule], "帮我打开网页窗口 Program Manager 整理文件", null, 3, { nowMs: T0 }).length,
    0,
    "Program Manager 不得靠双字母切片误召回 VALORANT",
  );
  assert.equal(
    selectRecalledRules([valRule], "今晚来打两把 valorant 排位", null, 3, { nowMs: T0 }).length,
    1,
    "真正提到完整英文词 valorant 时照常召回",
  );
  const vLow = new Float32Array([0.53, Math.sqrt(1 - 0.53 * 0.53)]);
  const longBodyRule = mkRule({
    id: 1,
    topic: "打无畏契约（VALORANT）",
    content: "没信息别急着探，知道对面漏了也不确定有没有人架枪，先等一下再动",
    vec: vLow,
  });
  assert.equal(
    selectRecalledRules([longBodyRule], "先等对面把表格确定一下", vQuery, 3, { nowMs: T0 }).length,
    0,
    "主题 0 命中且语义 0.53 时，不能靠长正文蹭 3 个日常词误召回",
  );
});
