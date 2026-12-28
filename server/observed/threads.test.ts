import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "../judge/JudgeChat";
import type { Segment } from "./segments";
import { type Thread, episodesOf, parseSame, parseTopic, pickCandidates, scoreThreads, threadSegments } from "./threads";

const T = Date.parse("2026-10-27T10:00:00+08:00");
const H = 3600_000, M = 60_000;
const seg = (id: string, at: number, gist: string, label = "天文社群", people: string[] = [], channel: Segment["channel"] = "chat"): Segment => ({
  id, at, endAt: at, channel, label, doing: "", gist, people: people.map((who) => ({ who, role: "说话", sure: "确定" })), ref: id,
});

test("🧵 段落：同一个聊天 1 小时内连着 / 录音 15 分钟内连着 = 一段落；截图一张一个", () => {
  const eps = episodesOf([
    seg("a", T, "小林：周六去山顶看流星雨"), seg("b", T + 40 * M, "小林：几点集合"), seg("c", T + 3 * H, "小林：带厚衣服"),
    seg("r1", T, "老师讲星等", "手机麦克风", [], "recording"), seg("r2", T + 10 * M, "老师讲视差", "手机麦克风", [], "recording"),
    seg("p1", T + 5 * M, "截图：报名表", "", [], "phone"), seg("p2", T + 6 * M, "截图：缴费页", "", [], "phone"),
  ]);
  assert.deepEqual(eps.map((e) => e.segs.map((s) => s.id).join("+")), ["a+b", "r1+r2", "p1", "p2", "c"]);
  assert.match(eps[0].gist, /流星雨 \/ 小林：几点集合/);
});

test("🧵 候选：同一个聊天 / 有同一个人往前排；7 天没动静的不当候选", () => {
  const [a] = episodesOf([seg("a", T, "小林：周六去山顶看流星雨", "天文社群", ["小林"])]);
  const [b] = episodesOf([seg("b", T, "老周：实验报告周四交", "物理课群", ["老周"])]);
  const [c] = episodesOf([seg("c", T - 8 * 86_400_000, "很久以前的一件", "天文社群")]);
  const th = (id: string, e: typeof a): Thread => ({ id, title: id, segIds: [e.id], episodeIds: [e.id], firstAt: e.at, lastAt: e.endAt, last: e });
  const [now] = episodesOf([seg("n", T + 2 * 86_400_000, "小林：几点集合", "天文社群", ["小林"])]);
  const got = pickCandidates(now, [th("tb", b), th("ta", a), th("tc", c)], new Map([a, b, c].map((e) => [e.id, e])), () => 0.4);
  assert.deepEqual(got.map((t) => t.id), ["ta", "tb"]);
});

test("🧵 解析：闲聊 / 起名（原话换成原文）/ 第几件；越界、坏 JSON = 答不上来", () => {
  const [e] = episodesOf([seg("x", T, "小林：周六晚上去山顶看流星雨 / 我（主人自己）：好啊")]);
  assert.equal(parseTopic(`{"topic": null}`, e), "chat");
  const t = parseTopic(`{"topic":"周六山顶看流星雨","quote":"周六晚上去山顶看流星雨"}`, e);
  assert.ok(t && t !== "chat" && t.topic === "周六山顶看流星雨" && t.quote?.includes("山顶"));
  assert.equal(parseTopic("不是 JSON", e), null);
  const cands = [{ id: "t1", title: "流星雨" }] as Thread[];
  assert.equal(parseSame(`{"same":0}`, cands), "new");
  assert.equal((parseSame(`{"same":1}`, cands) as Thread).id, "t1");
  assert.equal(parseSame(`{"same":3}`, cands), null);
});

test("🧵 顺着时间理：闲聊不进事；隔天同一件归进去；对答案的两两配对", async () => {
  const segs = [seg("1", T, "小林：周六去山顶看流星雨"), seg("2", T + 3 * H, "哈哈哈今天好冷", "宿舍群"), seg("3", T + 26 * H, "小林：周六六点山脚集合")];
  const judge: JudgeChat = async (req) => {
    if (req.user.includes("好冷")) return `{"topic": null}`;
    if (req.system.includes("又出现一段")) return `{"same": 1}`;
    return `{"topic":"周六看流星雨","quote":"周六"}`;
  };
  const run = await threadSegments(segs, judge, async () => null);
  assert.equal(run.threads.length, 1);
  assert.deepEqual(run.threads[0].segIds, ["1", "3"]);
  assert.equal(run.picks.get("2")?.kind, "chat");
  const sc = scoreThreads(new Map([["1", "流星雨"], ["2", null], ["3", "流星雨"]]), run.threads);
  assert.deepEqual(sc.pairs, { tp: 1, fp: 0, fn: 0 });
  assert.deepEqual(sc.isEvent, { tp: 2, fp: 0, fn: 0 });
});

test("📝 一件事 → 几条要做的：没写 userTodo 的丢掉、原话换成原文；对答案时按片段找重叠的那几件", async () => {
  const { parseThreadTodo, matchThreads } = await import("./threadTodo");
  const eps = episodesOf([seg("1", T, "小林：周六晚上去山顶看流星雨 / 小林：记得带望远镜")]);
  const t = { id: "t1", title: "流星雨", segIds: ["1"], episodeIds: ["1"], firstAt: T, lastAt: T, last: eps[0] } as Thread;
  const got = parseThreadTodo(`{"todos":[{"userTodo":"周六去山顶","appTask":"查周六天气","quote":"周六晚上去山顶看流星雨"},{"userTodo":null}]}`, t, eps)!;
  assert.equal(got.length, 1);
  assert.equal(got[0].appTask, "查周六天气");
  assert.ok(got[0].quote?.includes("山顶"));
  assert.equal(parseThreadTodo(`{"userTodo":"老格式"}`, t, eps), null);
  const cant = parseThreadTodo(`{"todos":[{"userTodo":"在群里通知大家带望远镜","appTask":"在群里发布艾特全体的通知","kind":"quick","quote":"记得带望远镜"},{"userTodo":"周六去山顶","appTask":"提醒他周六去山顶","quote":"周六晚上去山顶看流星雨"}]}`, t, eps)!;
  assert.deepEqual(cant.map((x) => [x.userTodo, x.appTask, x.kind ?? null]), [["在群里通知大家带望远镜", null, null], ["周六去山顶", null, null]]);
  const m = matchThreads(new Map([["1", "流星雨"], ["2", null]]), [t]);
  assert.deepEqual(m.get("流星雨"), [{ threadId: "t1", overlap: 1 }]);
});

test("🎙 录音段落带原话：提示词里有原话、凭据可以出自原话；分「查一下 / 要交文件」两档，档位跟字段对得上", async () => {
  const { parseThreadTodo, todoPrompt } = await import("./threadTodo");
  const eps = episodesOf([seg("r1", T, "主人问：那家店几点关门", "手机麦克风", [], "recording")]);
  const t = { id: "t2", title: "（一个段落）", segIds: ["r1"], episodeIds: [eps[0].id], firstAt: T, lastAt: T, last: eps[0] } as Thread;
  const raw = new Map([["r1", "19:00:01 旁边：小林你把上个月的问卷整理一下做个对比表\n19:00:05 他说：那家店几点关门\n19:00:09 旁边：下周三之前给我"]]);
  const p = todoPrompt(t, eps, raw);
  assert.match(p, /原话（机器转写）/);
  assert.match(p, /问卷整理一下做个对比表/);
  const got = parseThreadTodo(JSON.stringify({ todos: [
    { userTodo: "下周三前交问卷对比表", appTask: "整理问卷做对比表", kind: "deliver", files: "表格、文档", query: "不该留", quote: "你把上个月的问卷整理一下做个对比表" },
    { userTodo: "问店几点关门", appTask: "查那家店几点关门", kind: "quick", files: "不该留", query: "那家店营业时间", quote: "那家店几点关门" },
    { userTodo: "核对问卷", appTask: null, kind: "deliver", quote: "你把上个月的问卷整理一下做个对比表" },
    { userTodo: "没有任何录音凭据", appTask: null, quote: null },
  ] }), t, eps, raw, ["小林"])!;
  assert.deepEqual(got.map((x) => [x.kind, x.files, x.query]), [["deliver", "表格、文档", null], ["quick", null, "那家店营业时间"], [null, null, null]]);
  assert.ok(got[0].quote?.includes("对比表"), "凭据出自原话也认");
  const { clipRaw } = await import("./segmentRaw");
  const long = Array.from({ length: 200 }, (_, i) => `19:${String(i).padStart(2, "0")} 旁边：第${i}句话说了点什么`).join("\n");
  const c = clipRaw(long, 800);
  assert.ok(c.length <= 820 && c.includes("第0句") && /中间隔着取/.test(c));
});

test("📝 待办去重：编号越界 / 重复的丢掉；没出现的编号各自单独一组，不吞；坏 JSON = 全单独", async () => {
  const { parseDedupe } = await import("./threadTodo");
  assert.deepEqual(parseDedupe(`{"groups":[{"todo":"周六去看流星雨","items":[1,3,3,9]},{"todo":"交实验报告","items":[3]}]}`, 4),
    [{ todo: "周六去看流星雨", items: [0, 2] }, { todo: "", items: [1] }, { todo: "", items: [3] }]);
  assert.equal(parseDedupe("坏的", 3).length, 3);
});

test("🎙 录音里旁边的人说的：没叫他、不是上课对全场说的不算他的；要点写「主人说」可原话里没有一句是他 → 也不算（2026-11-09，例子是编的）", async () => {
  const { parseThreadTodo } = await import("./threadTodo");
  const one = (gist: string, raw: string, quote: string, aliases: string[] = []) => {
    const eps = episodesOf([seg("r1", T, gist, "手机麦克风", [], "recording")]);
    const t = { id: "t", title: "（一个段落）", segIds: ["r1"], episodeIds: [eps[0].id], firstAt: T, lastAt: T, last: eps[0] } as Thread;
    return parseThreadTodo(JSON.stringify({ todos: [{ userTodo: "某件事", appTask: null, kind: null, quote }] }), t, eps, new Map(raw ? [["r1", raw]] : []), aliases)!.length;
  };
  assert.equal(one("旁边有人说：让改一下编号", "10:00:01 旁边：这个编号你改一下再来盖章", "这个编号你改一下再来盖章"), 0);
  assert.equal(one("旁边有人说：让小林改编号", "10:00:01 旁边：小林这个编号你改一下再来盖章", "小林这个编号你改一下再来盖章", ["小林"]), 1);
  assert.equal(one("课上：老师让各组下周交报告", "10:00:01 旁边：各组下周把报告交上来", "各组下周把报告交上来"), 1);
  assert.equal(one("课上：有人说周三要把数据弄好", "10:00:01 旁边：周三要把那个数据弄好", "周三要把那个数据弄好"), 0);
  assert.equal(one("主人说：明天去取快递", "10:00:01 他说：我明天去取个快递", "我明天去取个快递"), 1);
  assert.equal(one("主人说：各组把海报发到群里", "10:00:01 旁边：嗯好", "主人说：各组把海报发到群里"), 0);
  const eps = episodesOf([seg("c1", T, "小周：你帮我拿下快递")]);
  const t = { id: "t", title: "x", segIds: ["c1"], episodeIds: [eps[0].id], firstAt: T, lastAt: T, last: eps[0] } as Thread;
  assert.equal(parseThreadTodo(JSON.stringify({ todos: [{ userTodo: "拿快递", quote: "小周：你帮我拿下快递" }] }), t, eps)!.length, 1);
});
