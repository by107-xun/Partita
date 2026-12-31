import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_HORIZON_MS, PAST_SLACK_MS,
  cleanWhat, groundedDueAt, makeTodoExtractor, mightHaveFutureTodo, whatOverlap, WHAT_MIN_OVERLAP,
  AMBIENT_RECORD_MIN, AMBIENT_ASK_MIN,
} from "./todoJudge";
import { DEFAULT_LEAD_MIN, MAX_LEAD_MIN } from "../todoLogic";

const NOW = Date.parse("2026-09-21T09:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

test("★ 有将来时间影子的都放过去", () => {
  for (const s of [
    "下午三点去会议室开会", "明天要交报告", "记得提醒我五点吃药",
    "周五之前得弄完", "6月14号去西湖", "15:30 开会", "晚点再说这事",
  ]) assert.equal(mightHaveFutureTodo(s), true, s);
});

test("★★ 完全不沾边的才砍掉 —— 宁可放过不可挡错", () => {
  for (const s of ["今天天气不错", "你觉得呢", "嗯"]) {
    assert.equal(mightHaveFutureTodo(s), false, s);
  }
});

test("★ 前置只看「有没有时间影子」，不判是不是待办", () => {
  assert.equal(mightHaveFutureTodo("我下午三点开完会了"), true);
});

test("太短的不可能是一件事", () => {
  assert.equal(mightHaveFutureTodo("三点"), false);
});

test("★★★ 模型给的时间不许直接信 —— 解析不出就不收", () => {
  for (const bad of ["", "   ", "明天下午", "不知道", null, undefined, 123, {}]) {
    assert.equal(groundedDueAt(bad, NOW), "", String(bad));
  }
});

test("★★★ 已经过去的不收 —— 但留一点点余量", () => {
  assert.notEqual(groundedDueAt(iso(NOW - PAST_SLACK_MS + 1000), NOW), "");
  assert.equal(groundedDueAt(iso(NOW - PAST_SLACK_MS - 1000), NOW), "", "真的过去了就不收");
});

test("★★★ 远到离谱的不收 —— 多半是它把年份编错了", () => {
  assert.notEqual(groundedDueAt(iso(NOW + MAX_HORIZON_MS - 1000), NOW), "");
  assert.equal(groundedDueAt(iso(NOW + MAX_HORIZON_MS + 1000), NOW), "");
  assert.equal(groundedDueAt("2099-01-01T00:00:00Z", NOW), "");
});

test("收下的一律归一成 ISO", () => {
  const got = groundedDueAt("2026-09-21T23:00:00+08:00", NOW);
  assert.equal(got, new Date("2026-09-21T23:00:00+08:00").toISOString());
});

test("「做什么」太短太长都不收，引号剥掉", () => {
  assert.equal(cleanWhat("「去会议室开会」"), "去会议室开会");
  assert.equal(cleanWhat("去"), "");
  assert.equal(cleanWhat("啊".repeat(41)), "");
  assert.equal(cleanWhat(42), "");
});

const picker = (best: "YES" | "NO", confidence: number | null) =>
  (async () => ({ best, p: null, confidence, from: confidence === null ? "text" : "logprobs", mass: 1 })) as never;
const chatOf = (reply: string) => (async () => reply) as never;
const nowText = () => "2026年9月21日 17:00";

test("★ 三段都过 → 抽出来，而且把握跟着带出来", async () => {
  const ex = makeTodoExtractor(
    picker("YES", 0.93),
    chatOf(JSON.stringify({ what: "去会议室开会", when: iso(NOW + 3600_000) })),
    nowText,
  );
  const r = await ex("下午三点去会议室开会", NOW);
  assert.equal(r.draft?.what, "去会议室开会");
  assert.equal(r.confidence, 0.93);
});

test("★★ 前置就砍掉 → 一次模型都不问", async () => {
  let called = 0;
  const ex = makeTodoExtractor(
    (async () => { called++; return { best: "YES", p: null, confidence: 1, from: "logprobs", mass: 1 }; }) as never,
    chatOf("{}"), nowText,
  );
  const r = await ex("今天天气不错", NOW);
  assert.equal(called, 0, "★ 绝大多数轮次就该到此为止，别给最常见的情况付最贵的价");
  assert.equal(r.draft, null);
});

test("② 说没有 → 不进第三段，但把握仍然报出来", async () => {
  let called = 0;
  const ex = makeTodoExtractor(
    picker("NO", 0.88),
    (async () => { called++; return "{}"; }) as never,
    nowText,
  );
  const r = await ex("我下午三点开完会了", NOW);
  assert.equal(called, 0);
  assert.equal(r.draft, null);
  assert.equal(r.confidence, 0.88);
});

test("★★★ 模型编了一个原话里没有的时间 → 不信它，当没时间点的记，绝不替他安日程", async () => {
  const ex = makeTodoExtractor(
    picker("YES", 0.9),
    chatOf(JSON.stringify({ what: "安排这个会", when: "2099-01-01T00:00:00Z" })),
    nowText,
  );
  const r = await ex("帮我把这个会安排一下", NOW);
  assert.equal(r.draft?.dueAt, "", "★ 编出来的时间一个字都不许进日程");
  const r2 = await makeTodoExtractor(
    picker("YES", 0.9), chatOf(JSON.stringify({ what: "安排这个会", when: "下午三点" })), nowText,
  )("帮我把这个会安排一下", NOW);
  assert.equal(r2.draft?.dueAt, "", "★ 原话里没有「下午三点」，那就是它编的");
});

test("★★★ 认出来了、但在过去 → 还是不记（那是过去的事）", async () => {
  const ex = makeTodoExtractor(
    picker("YES", 0.9), chatOf(JSON.stringify({ what: "开会", when: "早上七点" })), nowText,
  );
  const r = await ex("早上七点开会", NOW);
  assert.equal(r.draft, null);
  assert.match(r.why, /宁可漏/);
});

test("★★★ 没说时间的具体事 → 照记，dueAt 留空（主人 2026-09-23 批的）", async () => {
  const ex = makeTodoExtractor(
    picker("YES", 0.8), chatOf(JSON.stringify({ what: "去楼上305找王主任", when: "" })), nowText,
  );
  const r = await ex("你去楼上三零五去找一下王主任", NOW);
  assert.equal(r.draft?.what, "去楼上305找王主任");
  assert.equal(r.draft?.dueAt, "");
  const r2 = await makeTodoExtractor(
    picker("YES", 0.8), chatOf(JSON.stringify({ what: "通知他们", when: "等会" })), nowText,
  )("等会通知一下他们", NOW);
  assert.equal(r2.draft?.dueAt, "");
});

test("★★★ 模型把提示词里的例子原样抄出来 → 不记（2026-09-23 真实录音上撞到的）", async () => {
  const said = "那个不是这个是我刚接的东西你把这个拿着";
  const copyExample = chatOf(JSON.stringify({ what: "去楼上305找王主任", when: "" }));
  const r0 = await makeTodoExtractor(picker("YES", 0.53), copyExample, nowText)(said, NOW);
  assert.equal(r0.draft, null, "★ 原话里一个「楼」「王」字都没有");
  assert.equal(r0.verdict, "skip");
  assert.match(r0.why, /对不上/);
  const r = await makeTodoExtractor(picker("YES", 0.9), copyExample, nowText, () => "", "ambient")(said, NOW);
  assert.equal(r.verdict, "ask", "★ 把握再高也不许直接记 —— 模型连这句在说什么都没看懂");
  assert.equal(r.draft?.what, said, "★ 用原话，一个字也不编");
  assert.match(r.why, /对不上/);
  assert.ok(whatOverlap("签协议", "这张你签一下") >= WHAT_MIN_OVERLAP);
  assert.ok(whatOverlap("去楼上4082找李老师", "然后到楼上四零八二找李老师就行了") > 0.8, "202 ≈ 二零二");
});

test("★★★ 旁听录音分三档：≥0.7 记下｜0.5~0.7 问主人｜不知道把握也问（主人 2026-09-24：尽量少误报）", async () => {
  const said = "你帮我把快递拿上来";
  const out = () => chatOf(JSON.stringify({ what: "拿快递", when: "" }));
  const run = (c: number | null, heard?: "ambient") =>
    makeTodoExtractor(picker("YES", c), out(), nowText, () => "", heard)(said, NOW);
  assert.equal((await run(0.85, "ambient")).verdict, "record");
  assert.equal((await run(AMBIENT_RECORD_MIN, "ambient")).verdict, "record", "门槛上算记下");
  const mid = await run(0.6, "ambient");
  assert.equal(mid.verdict, "ask");
  assert.equal(mid.draft?.what, "拿快递", "★ 问的时候要说得出是哪件事，draft 得带着");
  assert.equal((await run(null, "ambient")).verdict, "ask", "★ 不知道把握 → 迟疑，问一句");
  assert.equal((await run(0.6)).verdict, "record");
  assert.ok(AMBIENT_ASK_MIN < AMBIENT_RECORD_MIN);
});

test("★★ 跟桌宠说的 vs 录音里旁听的 —— 问的不是同一道题", async () => {
  const seen: string[] = [];
  const spy = (async (req: { system: string }) => { seen.push(req.system); return { best: "NO", p: null, confidence: 0.9, from: "logprobs", mass: 1 }; }) as never;
  await makeTodoExtractor(spy, chatOf("{}"), nowText)("你去楼上305找一下王主任", NOW);
  await makeTodoExtractor(spy, chatOf("{}"), nowText, () => "", "ambient")("你去楼上305找一下王主任", NOW);
  assert.match(seen[0], /叫你（这个虚拟伙伴）现在就去办的事/, "★ 跟桌宠说话时，使唤它当场办的不算待办");
  assert.match(seen[1], /录音/);
  assert.match(seen[1], /转述别人/);
  assert.notEqual(seen[0], seen[1]);
});

test("★★★ 原话里有时间 → 代码自己找，模型吐的坏时间【不起作用】", async () => {
  const ex = makeTodoExtractor(
    picker("YES", 0.9),
    chatOf(JSON.stringify({ what: "去开会", when: "2099-01-01T00:00:00Z" })),
    nowText,
  );
  const r = await ex("明天去开会", NOW);
  assert.ok(r.draft, "★ 原话里那个「明天」救回来了");
  assert.match(r.draft!.dueAt, /^2026-09-2/);
});

test("★★ 模型吐坏 JSON → 当没抽出来，绝不把这一轮对话带崩", async () => {
  const ex = makeTodoExtractor(picker("YES", 0.9), chatOf("我觉得是…"), nowText);
  const r = await ex("明天去开会", NOW);
  assert.equal(r.draft, null);
  assert.match(r.why, /抽取出错/);
});

test("★ 把握是 null（不知道）也照样能抽出来 —— 只是到点时会用没把握那种口气", async () => {
  const ex = makeTodoExtractor(
    picker("YES", null),
    chatOf(JSON.stringify({ what: "交报告", when: iso(NOW + 86400_000) })),
    nowText,
  );
  const r = await ex("明天要交报告", NOW);
  assert.equal(r.draft?.what, "交报告");
  assert.equal(r.confidence, null);
});

test("★ 提前量跟着抽出来，而且已经夹过", async () => {
  const ex = makeTodoExtractor(
    picker("YES", 0.93),
    chatOf(JSON.stringify({ what: "赶航班", when: iso(NOW + 86400_000), lead: 150 })),
    nowText,
  );
  const r = await ex("明天上午十点的航班", NOW);
  assert.equal(r.draft?.leadMin, 150);
});

test("★★ 它把提前量算飞了 → 夹住，不是丢掉整条待办", async () => {
  const ex = makeTodoExtractor(
    picker("YES", 0.9),
    chatOf(JSON.stringify({ what: "开会", when: iso(NOW + 7200_000), lead: 99999 })),
    nowText,
  );
  const r = await ex("下午三点开会", NOW);
  assert.equal(r.draft?.what, "开会", "★ 待办本身是真的，只是不知道该多早说");
  assert.equal(r.draft?.leadMin, MAX_LEAD_MIN);
});

test("★ 它压根没给提前量 → 先按常理给（交报告 60），这条照收", async () => {
  const ex = makeTodoExtractor(
    picker("YES", 0.9),
    chatOf(JSON.stringify({ what: "交报告", when: iso(NOW + 86400_000) })),
    nowText,
  );
  const r = await ex("明天要交报告", NOW);
  assert.equal(r.draft?.leadMin, 60);
});

test("★ 它没给提前量、常理也给不出 → 才用固定值，这条照收", async () => {
  const ex = makeTodoExtractor(
    picker("YES", 0.9),
    chatOf(JSON.stringify({ what: "整理桌面", when: iso(NOW + 86400_000) })),
    nowText,
  );
  const r = await ex("明天要整理桌面", NOW);
  assert.equal(r.draft?.leadMin, DEFAULT_LEAD_MIN);
});

test("★ 他这会儿在干什么会进提示词；没有新鲜信号就一个字都不提", async () => {
  const seen: string[] = [];
  const spy = (async (req: { system: string }) => {
    seen.push(req.system);
    return JSON.stringify({ what: "开会", when: iso(NOW + 7200_000), lead: 20 });
  }) as never;

  await makeTodoExtractor(picker("YES", 0.9), spy, nowText, () => "写代码")("下午三点开会", NOW);
  assert.match(seen[0], /他这会儿在写代码/);

  await makeTodoExtractor(picker("YES", 0.9), spy, nowText, () => "")("下午三点开会", NOW);
  assert.doesNotMatch(seen[1], /他这会儿在/, "★ 不知道就别编一个「他在」——同环境察觉那条铁律");
});

import { DEFAULT_HOUR, composeDueAt, resolveDay, resolveTime, shanghaiToday, splitWhen } from "./todoJudge";

const MON = Date.parse("2026-09-21T01:00:00Z");
const bj = (ms: number) => new Date(ms).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });

test("今天是哪天，按北京时间算", () => {
  assert.equal(shanghaiToday(MON), "2026-09-21");
  assert.equal(shanghaiToday(Date.parse("2026-09-20T16:30:00Z")), "2026-09-21");
});

test("★★★ 日子的加减法归代码 —— 模型只说一个词", () => {
  assert.equal(resolveDay("", MON), "2026-09-21", "没说哪天 = 今天");
  assert.equal(resolveDay("今天", MON), "2026-09-21");
  assert.equal(resolveDay("明天", MON), "2026-09-22");
  assert.equal(resolveDay("后天", MON), "2026-09-23");
  assert.equal(resolveDay("大后天", MON), "2026-09-24");
  assert.equal(resolveDay("+10", MON), "2026-10-01", "跨月");
  assert.equal(resolveDay("tomorrow", MON), "2026-09-22", "它有时说英文");
});

test("★ 星期几取从今天起的下一个，含今天", () => {
  assert.equal(resolveDay("周五", MON), "2026-09-25");
  assert.equal(resolveDay("周一", MON), "2026-09-21", "今天就是周一 → 就是今天");
  assert.equal(resolveDay("周日", MON), "2026-09-27");
  assert.equal(resolveDay("下周三", MON), "2026-09-30", "★「下周三」不是「这周三」");
  assert.equal(resolveDay("星期五", MON), "2026-09-25");
});

test("明确说了几月几号就按几月几号，⚠ 不猜『是不是该跳到明年』", () => {
  assert.equal(resolveDay("09-25", MON), "2026-09-25");
  assert.equal(resolveDay("2027-01-01", MON), "2027-01-01");
  assert.equal(resolveDay("看情况", MON), "", "认不出就是认不出");
});

test("★★★ 点钟也归代码 —— 实测模型只认得出「下午X」", () => {
  assert.equal(resolveTime("下午三点"), "15:00");
  assert.equal(resolveTime("上午十点"), "10:00");
  assert.equal(resolveTime("晚上八点"), "20:00");
  assert.equal(resolveTime("早上九点"), "09:00");
  assert.equal(resolveTime("下午两点半"), "14:30");
  assert.equal(resolveTime("中午十二点"), "12:00");
  assert.equal(resolveTime("中午一点"), "13:00");
  assert.equal(resolveTime("15:30"), "15:30");
  assert.equal(resolveTime("8点"), "08:00");
  assert.equal(resolveTime("七点一刻"), "07:15");
});

test("★ 没说上午下午就原样收 —— 不猜「他多半是指晚上」", () => {
  assert.equal(resolveTime("八点"), "08:00", "猜成 20:00 就是替他挪了个时间");
  assert.equal(resolveTime(""), DEFAULT_HOUR, "压根没说几点 → 当天默认钟点");
  assert.equal(resolveTime("回头"), "", "认不出 → 空串，后面整条不收");
  assert.equal(resolveTime("25点"), "");
});

test("★★★ 一整句时间原话，劈成日子和点钟", () => {
  assert.deepEqual(splitWhen("明天上午十点"), { day: "明天", time: "上午十点" });
  assert.deepEqual(splitWhen("晚上八点"), { day: "", time: "晚上八点" });
  assert.deepEqual(splitWhen("周五"), { day: "周五", time: "" });
  assert.deepEqual(splitWhen("周五之前"), { day: "周五", time: "" }, "「之前」不是时间，剥掉");
  assert.deepEqual(splitWhen("下周三下午两点半"), { day: "下周三", time: "下午两点半" });
  assert.deepEqual(splitWhen("星期五"), { day: "周五", time: "" }, "星期/礼拜都归一成周");
  assert.deepEqual(splitWhen("15:30"), { day: "", time: "15:30" });
  assert.deepEqual(splitWhen(""), { day: "", time: "" });
});

test("★ 它偶尔还是吐时间戳 → 照样收，别为了格式丢一条真待办", () => {
  assert.deepEqual(splitWhen("2026-09-22T10:00:00+08:00"), { day: "2026-09-22", time: "10:00" });
});

test("★★ 拼起来：哪一段认不出都不收 —— 宁可漏，不替他编日程", () => {
  assert.equal(bj(Date.parse(composeDueAt("明天", "上午十点", MON))), "2026-09-22 10:00:00");
  assert.equal(bj(Date.parse(composeDueAt("周五", "", MON))), "2026-09-25 09:00:00");
  assert.equal(composeDueAt("看情况", "下午三点", MON), "", "日子认不出");
  assert.equal(composeDueAt("明天", "回头再说", MON), "", "点钟认不出");
});

test("★ 故意【不】做「这个点今天过了就顺延到明天」—— 那是替他改日程", () => {
  const evening = Date.parse("2026-09-21T10:00:00Z");
  const at = composeDueAt("", "下午三点", evening);
  assert.equal(bj(Date.parse(at)), "2026-09-21 15:00:00");
  assert.equal(groundedDueAt(at, evening), "");
});

import { EXTRACT_MIN_CONFIDENCE } from "./todoJudge";

test("★★★ 门槛已按真机样本校准到 0.56（挡掉 0.51/0.54 假待办，放行 >=0.64 真待办）", () => {
  assert.equal(EXTRACT_MIN_CONFIDENCE, 0.56);
});

test("★ 0.51 / 0.54 这类低把握假待办现在会被门槛拦住，0.64 真待办照常通过", async () => {
  const lowEx = makeTodoExtractor(picker("YES", 0.51),
    chatOf(JSON.stringify({ what: "去上学", when: "明天" })), nowText);
  const lowR = await lowEx("他说明天要是还不行的话就去打工然后去上学", NOW);
  assert.equal(lowR.draft, null, "0.51 <= 0.56 应被拦住");
  assert.equal(lowR.has, "YES");
  assert.match(lowR.why, /没过创建门槛/);

  const okEx = makeTodoExtractor(picker("YES", 0.64),
    chatOf(JSON.stringify({ what: "提醒我吃药", when: "晚上八点" })), nowText);
  const okR = await okEx("晚上八点记得提醒我吃药", NOW);
  assert.ok(okR.draft, "0.64 > 0.56 真待办应照常通过");
});

test("★★ 旋钮真的接着线：把握等于门槛也不收（要求严格高于）", async () => {
  const ex = makeTodoExtractor(picker("YES", EXTRACT_MIN_CONFIDENCE),
    chatOf(JSON.stringify({ what: "去上学", when: "明天" })), nowText);
  const r = await ex("明天上午去上学", NOW);
  assert.equal(r.draft, null, "把握【等于】门槛也不收 —— 要求是「高于」");
  assert.match(r.why, /没过创建门槛/);
});

test("★ 拿不到把握照旧放过 —— 那是「不知道」不是「低」", async () => {
  const ex = makeTodoExtractor(picker("YES", null),
    chatOf(JSON.stringify({ what: "交报告", when: "明天" })), nowText);
  assert.ok((await ex("明天要交报告", NOW)).draft);
});

test("★★ ② 判了什么要单独记 —— 光看把握读不出意思", async () => {
  assert.equal((await makeTodoExtractor(picker("NO", 0.92), chatOf("{}"), nowText)("明天天气不错", NOW)).has, "NO");
  assert.equal((await makeTodoExtractor(picker("YES", 0.92),
    chatOf(JSON.stringify({ what: "交报告", when: "明天" })), nowText)("明天要交报告", NOW)).has, "YES");
  assert.equal((await makeTodoExtractor(picker("YES", 0.9), chatOf("{}"), nowText)("今天天气不错", NOW)).has, null,
    "零模型前置就砍掉的，② 压根没判过 —— 别记成 NO");
});

import { looksLikeAssignment } from "./todoJudge";

test("★★★ 派活句没有时间词，照样得放行", () => {
  for (const s of [
    "你去楼上三零五嗯去找一下王主任",
    "帮我把这个表填了", "这个你来弄一下", "麻烦你把材料交一下",
    "一会你去220找人",
  ]) assert.equal(mightHaveFutureTodo(s), true, s);
});

test("★★★ 第二次加宽：这几种说法原先全死在闸门上（召回 50% → 90%）", () => {
  for (const s of [
    "我回头再问问他",
    "我直接发给你吧",
    "我在群里发个消息",
    "我们就给他补上",
    "你先做一部分看看",
    "让他重新开一张票",
    "他去找老李签个字",
    "你跟王老师说一声",
    "弄完放到我这就行",
    "拿回来给我",
    "按比例分一下",
    "还要去领一件工作服",
    "我过两天把这个整理出来",
    "十月八号之后统一收上来",
  ]) assert.equal(mightHaveFutureTodo(s), true, s);
});

test("★★ 加宽了也不许把闲聊放进来", () => {
  for (const s of ["我觉得挺好的", "他是哪个学院的", "今天好热啊", "那确实挺夸张的", "这个申请表格"]) {
    assert.equal(mightHaveFutureTodo(s), false, s);
  }
});

test("★★ 收得紧一点：见到「你」就放行等于把闸拆了", () => {
  for (const s of ["你好烦啊", "今天天气不错", "你觉得这个怎么样", "哈哈是吧"]) {
    assert.equal(mightHaveFutureTodo(s), false, s);
  }
});

test("★ 两条判据是【并列】的，各自能单独放行", () => {
  assert.equal(looksLikeAssignment("明天上午十点的航班"), false, "纯日程不算派活");
  assert.equal(mightHaveFutureTodo("明天上午十点的航班"), true, "但时间那条放它过");
  assert.equal(looksLikeAssignment("帮我把这个表填了"), true, "纯派活没有时间词");
  assert.equal(mightHaveFutureTodo("帮我把这个表填了"), true);
});

test("★★★ 只喂【他说的话】—— 把时间戳拼进去会把这道闸整个拆掉", () => {
  assert.equal(mightHaveFutureTodo("今天天气不错"), false);
  assert.equal(mightHaveFutureTodo("11:30 今天天气不错"), true,
    "★ 这就是那个陷阱：`\d{1,2}[:：]\d{2}` 命中了，而那不是他说的话");
  assert.equal(mightHaveFutureTodo("[2026-09-18 11:30] 哈哈"), true, "同上");
});

import { bareHour } from "./todoJudge";

const bjTime = (ms: number) => new Date(ms).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });

const MORNING = Date.parse("2026-09-23T01:00:00.000Z");

test("★★★ 早上九点听见「七点开个会」→ 是晚上七点，不是丢掉", () => {
  const at = composeDueAt("", "七点", MORNING);
  assert.equal(bjTime(Date.parse(at)), "2026-09-23 19:00:00");
  assert.notEqual(groundedDueAt(at, MORNING), "", "这下收得下了");
});

test("★★ 但说了「早上七点」而那已经过去了 —— 不许顺延，那才叫替他改日程", () => {
  const at = composeDueAt("", "早上七点", MORNING);
  assert.equal(bjTime(Date.parse(at)), "2026-09-23 07:00:00");
  assert.equal(groundedDueAt(at, MORNING), "", "★ 他明说了早上，那就是真的过去了");
});

test("★ 哪些算「裸钟点」", () => {
  assert.equal(bareHour("七点"), true);
  assert.equal(bareHour("7点半"), true);
  assert.equal(bareHour("7:30"), true, "不带前导零的 1~11 点冒号写法在聊天里常指晚上");
  assert.equal(bareHour("7：30"), true);
  assert.equal(bareHour("07:30"), false, "带前导零按 24 小时制不消歧");
  assert.equal(bareHour("晚上七点"), false, "说了晚上就没歧义");
  assert.equal(bareHour("早上七点"), false);
  assert.equal(bareHour("19:00"), false, "24 小时制本来就没歧义");
  assert.equal(bareHour("12:30"), false);
  assert.equal(bareHour(""), false);
  const eve = Date.parse("2026-09-23T10:38:00.000Z");
  assert.equal(bjTime(Date.parse(composeDueAt("", "7：30", eve))), "2026-09-23 19:30:00");
  assert.equal(bjTime(Date.parse(composeDueAt("", "07:30", eve))), "2026-09-23 07:30:00");
});

test("★ 还没过去的裸钟点不动它 —— 别把「十点」推成晚上十点", () => {
  const at = composeDueAt("", "十点", MORNING);
  assert.equal(bjTime(Date.parse(at)), "2026-09-23 10:00:00");
});

test("★ 下午的裸钟点本来就不该再加 12", () => {
  const afternoon = Date.parse("2026-09-23T08:00:00.000Z");
  assert.equal(bjTime(Date.parse(composeDueAt("", "十点", afternoon))), "2026-09-23 22:00:00");
});

test("★★ 明确说了哪天的，一样不顺延 —— 顺延只治「今天的裸钟点」", () => {
  assert.equal(bjTime(Date.parse(composeDueAt("明天", "七点", MORNING))), "2026-09-24 07:00:00");
});

import { findTimeSpan } from "./todoJudge";

test("★★★ 一句话里三个数字，代码照样挑得出时间那一段", () => {
  assert.equal(findTimeSpan("205五点去308c开个会", MORNING), "五点");
  assert.equal(findTimeSpan("要05五点去308c开个会", MORNING), "五点");
});

test("★★ 代码认的是【结构】不是数字 —— 所以名字和房间号干扰不到它", () => {
  assert.equal(findTimeSpan("把205号文件给我", MORNING), "", "没有时间就是没有");
  assert.equal(findTimeSpan("我们七个二十一个人一个小时", MORNING), "", "★ 那是人数不是钟点");
  assert.equal(findTimeSpan("去308c那屋", MORNING), "");
});

test("★ 日子和钟点中间夹了口头语（录音转写里常见）：照样连成一段，不按默认九点记", () => {
  assert.equal(findTimeSpan("后天呃下午三点把表交上来", MORNING), "后天下午三点");
  assert.equal(findTimeSpan("明天对对早上七点集合", MORNING), "明天早上七点");
  assert.equal(findTimeSpan("明天的会记得参加", MORNING), "明天", "后面没跟钟点的「的」不动");
});

test("★ 日子＋钟点要当成一段，不能只抓到「明天」就收工", () => {
  assert.equal(findTimeSpan("明天上午十点的航班要登机", MORNING), "明天上午十点");
  assert.equal(findTimeSpan("后天早上九点体检", MORNING), "后天早上九点");
});

test("只有日子、没有钟点，照样算一段", () => {
  assert.equal(findTimeSpan("周五之前得把报告交了", MORNING), "周五");
});

test("★★★ 一句话好几个时间 → 选法不靠新拍的启发式，靠现成那道闸", () => {
  const evening = Date.parse("2026-09-23T10:00:00.000Z");
  const s = "我下午三点开完会了，明天要交报告";
  assert.equal(findTimeSpan(s, evening), "明天", "★ 跳过已经过去的「下午三点」");
  assert.equal(findTimeSpan(s, MORNING), "下午三点");
});

test("★ 全是过去的时间 → 一段都不给，别硬挑一个", () => {
  assert.equal(findTimeSpan("我早上七点就起了", MORNING), "");
});

test("24 小时制那种也认", () => {
  assert.equal(findTimeSpan("15:30 开会", MORNING), "15:30");
});

test("★★★ 全中文数字连写 → 断在末尾那个合法钟点上", () => {
  assert.equal(findTimeSpan("二零五五点去三零八c开个会", MORNING), "五点");
  assert.equal(findTimeSpan("两零五五点去开会", MORNING), "五点");
  assert.equal(findTimeSpan("二零五五点半开会", MORNING), "五点半");
});

test("★ 阿拉伯数字这侧同一套断法", () => {
  assert.equal(findTimeSpan("205五点去308c开个会", MORNING), "五点");
  assert.equal(findTimeSpan("2055点开会", MORNING), "5点", "★ 20、205 后面都不是「点」，只有 5 试得通");
});

test("★★ 没有「点」就不是钟点 —— 光有数字不算", () => {
  assert.equal(findTimeSpan("我房间是二零二", MORNING), "");
  assert.equal(findTimeSpan("编号幺三五", MORNING), "");
  assert.equal(findTimeSpan("我房间是二零二号", MORNING), "", "★「二零二」不是合法日子，判死");
});

test("★★ 小数里的「点」不是钟点", () => {
  assert.equal(findTimeSpan("二零二点五个小时就够了", MORNING), "");
  assert.equal(findTimeSpan("大概三点五个人", MORNING), "");
  assert.equal(findTimeSpan("三点五十开会", MORNING), "三点五十");
  assert.equal(findTimeSpan("下午三点二十开会", MORNING), "下午三点二十");
});

test("★ 中文写的月日也认", () => {
  assert.equal(findTimeSpan("十二月三号交", MORNING), "十二月三号");
  assert.equal(findTimeSpan("12月3号交", MORNING), "12月3号");
});

test("★★★ 说了年份就用他的 —— 去年的记录不许变成今年的待办", () => {
  assert.equal(findTimeSpan("二一年三月五号那天的记录", MORNING), "", "★ 那是去年的记录");
  assert.equal(findTimeSpan("2024年12月9号交", MORNING), "");
  assert.equal(findTimeSpan("二二年的六月然后十二月八号结束", MORNING), "十二月八号");
  assert.equal(resolveDay("二一年三月五号", MORNING), "2021-03-05");
  assert.equal(resolveDay("21年3月5号", MORNING), "2021-03-05");
  assert.equal(resolveDay("二零二一年三月五号", MORNING), "2021-03-05");
  assert.equal(resolveDay("十二月三号", MORNING), "2026-12-03");
});

test("★★ 光秃秃的「三号」也是日子，哪个月往后顺", () => {
  assert.equal(findTimeSpan("三号要交", MORNING), "三号");
  assert.equal(resolveDay("三号", MORNING), "2026-10-03");
  assert.equal(resolveDay("30号", MORNING), "2026-09-30", "★ 本月还没到就是本月");
});

test("★★★ 时间后面紧跟「的」= 修饰语，让位给真正的期限", () => {
  assert.equal(findTimeSpan("把十二月三号的文件给我，三号要", MORNING), "三号");
  assert.equal(findTimeSpan("下午三点的会改到明天上午十点", MORNING), "明天上午十点");
  assert.equal(findTimeSpan("明天的会记得参加", MORNING), "明天");
});

test("★★ 「今天晚上」「明天下午」「今晚」这种认得出，钟点由代码按时段定", () => {
  const NOON = Date.parse("2026-09-18T04:07:00Z");
  const at = (s: string, now = NOON) => {
    const w = splitWhen(findTimeSpan(s, now));
    return bjTime(Date.parse(groundedDueAt(composeDueAt(w.day, w.time, now), now)));
  };
  assert.equal(findTimeSpan("今天晚上得去通知一下大家", NOON), "今天晚上");
  assert.equal(at("今天晚上得去通知一下大家"), "2026-09-18 19:00:00", "时段还没到 → 取开头");
  assert.equal(at("今晚得通知一下他们"), "2026-09-18 19:00:00");
  assert.equal(at("明天下午把表交了"), "2026-09-19 14:00:00");
  assert.equal(at("明早去拿快递"), "2026-09-19 07:00:00");
  assert.equal(at("今天晚上得去通知一下大家", Date.parse("2026-09-18T12:00:00Z")), "2026-09-18 22:00:00");
});

test("★ 光秃秃的「上午」「下午」排最后 —— 同一句里有更具体的就用更具体的", () => {
  const TEN = Date.parse("2026-09-18T02:00:00Z");
  assert.equal(findTimeSpan("上午他说下午三点开会", TEN), "下午三点");
  assert.equal(findTimeSpan("下午去一趟财务处", TEN), "下午", "只剩它自己时照样用");
  assert.equal(findTimeSpan("明天上午十点开会", TEN), "明天上午十点", "带钟点的不许被拆成光时段");
});

test("★「号」不是日子的那些", () => {
  assert.equal(findTimeSpan("坐3号线过来", MORNING), "");
  assert.equal(findTimeSpan("把10号码头的货清了", MORNING), "");
  assert.equal(findTimeSpan("住202号房间", MORNING), "", "★ 前面粘着数字的不许切出「02号」");
});

test("★ 正常的钟点一个都不许丢", () => {
  assert.equal(findTimeSpan("三点开会", MORNING), "三点");
  assert.equal(findTimeSpan("十点开会", MORNING), "十点");
  assert.equal(findTimeSpan("十一点开会", MORNING), "十一点");
  assert.equal(findTimeSpan("两点半开会", MORNING), "两点半");
  assert.equal(findTimeSpan("下午三点开会", MORNING), "下午三点");
});

import { PERIOD_WORDS, resolveTime as resolveTime2, bareHour as bareHour2 } from "./todoJudge";

test("★★ 时段词只有一份：换算钟点、裸钟点判断、前置闸都得认全每一个", () => {
  for (const w of PERIOD_WORDS) {
    assert.notEqual(resolveTime2(`${w}三点`), "", `resolveTime 那条长正则漏了「${w}」`);
    assert.equal(bareHour2(`${w}三点`), false, `bareHour 漏了「${w}」`);
    assert.equal(mightHaveFutureTodo(`${w}再说吧`), true, `前置闸漏了「${w}」`);
  }
});

import { dueFromQuote } from "./todoJudge";

const SUN_EVE = Date.parse("2026-10-18T18:12:00+08:00");
const WED = Date.parse("2026-10-21T10:00:00+08:00");

test("★ 下周X 按周一起算：周日说「下周二」是后天，周三说是 6 天后", () => {
  assert.equal(resolveDay("下周二", SUN_EVE), "2026-10-20");
  assert.equal(resolveDay("下周二", WED), "2026-10-27");
  assert.equal(resolveDay("下周一", WED), "2026-10-26");
  assert.equal(resolveDay("下周", WED), "2026-10-26", "光说下周 = 下周一");
});

test("⏰ ddl 写法、括号里的星期、「晚19:00」都认得出", () => {
  assert.equal(dueFromQuote("截止下周二24点前交初稿", SUN_EVE, SUN_EVE), "2026-10-20T15:59:00.000Z");
  assert.equal(dueFromQuote("读书会定在 2026年10月25日（周日）18:30–20:00", SUN_EVE, SUN_EVE), "2026-10-25T10:30:00.000Z");
  assert.equal(findTimeSpan("周日晚19:00开会", SUN_EVE), "周日晚19:00");
  assert.equal(resolveTime("晚19:00"), "19:00");
  assert.equal(resolveTime("下午3:30"), "15:30");
  assert.equal(resolveTime("24点"), "23:59");
});

test("⏰ 只说日子的期限（X日前 / 之前 / 截止 / 最晚）= 那天结束前；不是期限的照旧早上九点（2026-11-30 真机，句子是编的）", () => {
  const monPm = Date.parse("2026-11-30T15:46:00+08:00");
  assert.equal(dueFromQuote("11月30日前交作品和两张截图", monPm, monPm), "2026-11-30T15:59:00.000Z", "当天下午说「今天前」，没过");
  assert.equal(dueFromQuote("12月3日之前把表发我", monPm, monPm), "2026-12-03T15:59:00.000Z");
  assert.equal(dueFromQuote("截止日期：12月5日", monPm, monPm), "2026-12-05T15:59:00.000Z");
  assert.equal(dueFromQuote("最晚周三交", monPm, monPm), "2026-12-02T15:59:00.000Z");
  assert.equal(dueFromQuote("12月3日交报告", monPm, monPm), "2026-12-03T01:00:00.000Z", "没说「前」：还是九点");
  assert.equal(dueFromQuote("12月3日下午三点前交", monPm, monPm), "2026-12-03T07:00:00.000Z", "说了钟点就用钟点");
  assert.equal(findTimeSpan("11月30日前交", monPm), "11月30日", "findTimeSpan 也认得出（以前当天下午返回空）");
});

test("⏰ 别人先前说的话：「明天」按说话那天算；已经过了的不安", () => {
  const friEve = Date.parse("2026-10-16T21:00:00+08:00");
  const satMorning = Date.parse("2026-10-17T08:00:00+08:00");
  assert.equal(dueFromQuote("明天下午三点把表交上来", friEve, satMorning), "2026-10-17T07:00:00.000Z", "周五说的明天 = 周六");
  assert.equal(dueFromQuote("今天晚上八点来开会", friEve - 3 * 3600_000, satMorning), "", "昨晚的会已经过了");
  assert.equal(dueFromQuote("有空看一下那个表", friEve, satMorning), "", "没说时间就没有");
});

import { whenFromTitle } from "./todoJudge";

const MON_EVE = Date.parse("2026-10-19T18:13:00+08:00");
const CHAT = ["阿木：吉他谱明天能还我不", "我（主人自己）：下午排练完给你", "我（主人自己）：大概两点", "阿木：行，到时候放琴房门口"];

test("⏰ 原话没说时间、标题里有：前后几句里真说过才收", () => {
  const when = whenFromTitle("明天下午两点把吉他谱放琴房门口", CHAT, MON_EVE);
  assert.equal(when, "明天下午两点");
  assert.equal(dueFromQuote(when, MON_EVE, MON_EVE), "2026-10-20T06:00:00.000Z");
});

test("⏰ 标题里的时间有一块聊天里没出现过 → 不收（宁漏不编）", () => {
  assert.equal(whenFromTitle("明天下午四点把吉他谱放琴房门口", CHAT, MON_EVE), "", "钟点是编的");
  assert.equal(whenFromTitle("后天下午两点把吉他谱放琴房门口", CHAT, MON_EVE), "", "日子是编的");
  assert.equal(whenFromTitle("明天晚上两点把吉他谱放琴房门口", CHAT, MON_EVE), "", "时段是编的");
  assert.equal(whenFromTitle("排练完把吉他谱还阿木", CHAT, MON_EVE), "", "标题里没时间");
  assert.equal(whenFromTitle("明晚八点开会", ["小周：明晚八点开会别忘了"], MON_EVE), "明晚八点", "「明晚」跟「明天晚上」算一回事");
});

import { dropUnsaidTitleTime } from "./todoJudge";

test("⏰ 标题里模型自己添的时间：聊天里没人说过就删掉", () => {
  assert.equal(dropUnsaidTitleTime("18:00参加小周组织的打球", ["小周：@阿明 打球"]), "参加小周组织的打球");
  assert.equal(dropUnsaidTitleTime("今晚八点交小周的表格", ["小周：表格记得交"]), "交小周的表格", "日子和钟点都没说");
  assert.equal(dropUnsaidTitleTime("交表格（18:00）", ["小周：表格记得交"]), "交表格", "括号里的也删、空括号收掉");
});

test("⏰ 聊天里说过的时间不动（宁可留着别误删）", () => {
  assert.equal(dropUnsaidTitleTime("18:00参加打球", ["小周：六点打球来不来"]), "18:00参加打球", "六点 = 18:00，不分上下午");
  assert.equal(dropUnsaidTitleTime("明天下午两点还吉他谱", CHAT), "明天下午两点还吉他谱");
  assert.equal(dropUnsaidTitleTime("12月5日前交报告", ["老师：周五前交报告"]), "12月5日前交报告", "日子换算过的不删");
  assert.equal(dropUnsaidTitleTime("明天20:00打球", ["小周：明天来打球"]), "明天打球", "钟点编的删、日子说过留");
  assert.equal(dropUnsaidTitleTime("找小周拿钥匙", ["小周：钥匙在我这"]), "找小周拿钥匙", "标题里没时间");
});

test("⏰ 全角冒号说的钟点也算说过（「20：30」对「20:30」）", () => {
  assert.equal(dropUnsaidTitleTime("20:30参加打球", ["小周：@阿明 打球", "小周：20：30"]), "20:30参加打球");
});

import { shiftedWhen } from "./todoJudge";

const SHIFT_CHAT = ["小周：@阿明 打球", "小周：20：30", "我（主人自己）：今天是吧", "小周：不是说往后挪", "小周：半小时", "小周：吗", "我（主人自己）：行"];

test("⏰ 定了钟点、后面说往后推 / 提前 → 按改后的算（结合下文）", () => {
  assert.deepEqual(shiftedWhen("20:30参加小周的打球", "小周：@阿明 打球", SHIFT_CHAT), { when: "21:00", what: "21:00参加小周的打球" });
  assert.deepEqual(shiftedWhen("21:00参加小周的打球", "小周：@阿明 打球", SHIFT_CHAT), { when: "21:00", what: "21:00参加小周的打球" }, "标题已经按改后的写了");
  assert.deepEqual(shiftedWhen("开会", "小周：今晚八点开会", ["小周：今晚八点开会", "小周：推迟2H"]), { when: "今天22:00", what: "开会" }, "钟点在原话里（「今晚」的日子带着）");
  assert.equal(shiftedWhen("开会", "小周：今晚八点开会", ["小周：今晚八点开会", "小周：提前十分钟"])?.when, "今天19:50");
  assert.equal(shiftedWhen("明天8:00集合", "小周：明天8:00集合", ["小周：明天8:00集合", "小周：往后推2小时"])?.when, "明天10:00", "日子带着");
});

test("⏰ 没改时间 / 个人迟到 / 改时间在定钟点之前 → 不动", () => {
  assert.equal(shiftedWhen("20:30打球", "", ["小周：20：30", "小周：行"]), null);
  assert.equal(shiftedWhen("20:30打球", "", ["小周：20：30", "我（主人自己）：我晚半小时到"]), null, "个人迟到不算改时间");
  assert.equal(shiftedWhen("20:30打球", "", ["小周：推迟2H", "小周：20：30"]), null, "顺序反了：后说的钟点就是定下的");
  assert.equal(shiftedWhen("打球", "", ["小周：20：30", "小周：推迟2H"]), null, "标题和原话里都没钟点");
});

import { quoteDayOnly } from "./todoJudge";

test("⏰ quoteDayOnly：只说了哪天 = true；说了几点 / 没说时间 = false", () => {
  const said = Date.parse("2026-11-29T20:30:00+08:00");
  assert.equal(quoteDayOnly("明天要去开会", said), true);
  assert.equal(quoteDayOnly("明天下午三点开会", said), false);
  assert.equal(quoteDayOnly("说是要开会", said), false);
});

import { dueFromBareClock, dueFromQuote as dueQ } from "./todoJudge";

test("⏰ 只说了个已经过了的钟点：兜底按第二天算；说了日子 / 还没过 / 只说时段的都不归它", () => {
  const at = (hm: string) => Date.parse(`2026-12-01T${hm}:00+08:00`);
  const loc = (iso: string) => (iso ? new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16) : "");
  assert.equal(loc(dueQ("两点四十去机房拿硬盘", at("19:02"), at("19:02"))), "", "原话那一道算不出（过点了）");
  assert.equal(loc(dueFromBareClock("两点四十去机房拿硬盘", at("19:02"), at("19:02"))), "12-02T14:40", "兜底：第二天");
  assert.equal(dueFromBareClock("明天两点四十去", at("19:02"), at("19:02")), "", "说了日子轮不到兜底");
  assert.equal(dueFromBareClock("下周三两点四十去", at("19:02"), at("19:02")), "");
  assert.equal(dueFromBareClock("两点四十去", at("10:00"), at("10:00")), "", "说的时候还没过：当天的，不归兜底");
  assert.equal(dueFromBareClock("8点开会", at("19:00"), at("19:00")), "", "下午读法还没过（今晚 8 点），不归兜底");
  assert.equal(loc(dueFromBareClock("8:30开会", at("21:00"), at("21:00"))), "12-02T08:30", "今晚 20:30 也过了 → 明早");
  assert.equal(dueFromBareClock("下午到305", at("19:02"), at("19:02")), "", "只说时段不猜");
  assert.equal(dueFromBareClock("说是要开会", at("19:02"), at("19:02")), "");
});

test("⏰ 点分月日（1.8 / 12.29）与年底跨年窗口（2026-12-15 说 1.8 → 2027-01-08），小数/版本号绝不误匹配", () => {
  const dec15 = Date.parse("2026-12-15T14:15:00+08:00");
  assert.equal(resolveDay("1.8", dec15), "2027-01-08", "年底提 1.8 落在 90 天内 → 顺到明年");
  assert.equal(resolveDay("1月8日", dec15), "2027-01-08", "年底提 1月8日 同理顺到明年");
  assert.equal(resolveDay("12.29", dec15), "2026-12-29", "同月未过仍按今年");
  assert.equal(resolveDay("12月10日", dec15), "2026-12-10", "刚过去 5 天的不跳明年（明年超 90 天）");
  assert.equal(resolveDay("2026年1月8日", dec15), "2026-01-08", "显式写明过去年份绝不顺延");
  assert.equal(findTimeSpan("你说的对但是1.8上午9点C201英语考试", dec15), "1.8上午9点");
  assert.equal(bjTime(Date.parse(dueQ("你说的对但是1.8上午9点C201英语考试", dec15, dec15))), "2027-01-08 09:00:00");
  assert.equal(findTimeSpan("12.29汇报", dec15), "12.29");
  assert.equal(bjTime(Date.parse(dueQ("1.8前把作业交了", dec15, dec15))), "2027-01-08 23:59:00");
  assert.equal(mightHaveFutureTodo("1.8考专业课"), true);
  for (const nonDate of ["买了个1.8米的床", "花了1.8小时", "考了9.5分", "v1.8更新", "版本1.8.2发布", "打8.5折", "花了3.5万", "占用1.8GB内存"]) {
    assert.equal(findTimeSpan(nonDate, dec15), "", nonDate);
  }
});

test("🍽 餐点时段词（早饭/午饭/晚饭）与默认09:00待办补齐具体时间（晚饭吃 / 五点后再说）", async () => {
  const { clockOnTodoDay } = await import("./todoJudge");
  const morning = Date.parse("2026-12-17T09:56:00+08:00");
  const noon = Date.parse("2026-12-17T13:25:00+08:00");
  const dayOnlyDue = "2026-12-17T01:00:00.000Z";

  assert.equal(findTimeSpan("晚饭吃", morning), "晚饭");
  assert.equal(bjTime(Date.parse(dueQ("晚饭吃", morning, morning))), "2026-12-17 17:30:00");
  assert.equal(bjTime(Date.parse(dueQ("明天午饭一起去", morning, morning))), "2026-12-18 11:30:00");
  assert.equal(bjTime(Date.parse(clockOnTodoDay(dayOnlyDue, "晚饭", morning))), "2026-12-17 17:30:00");
  assert.equal(bjTime(Date.parse(clockOnTodoDay(dayOnlyDue, "五点", noon))), "2026-12-17 17:00:00", "下午说「五点后再说」在默认09:00当天消歧为17:00而非已过的05:00");
});

test("🧹 dropUnsaidTitleTime 剥离未说时段后顺带清理孤立连接符（如 ，- 巡考 → ，巡考）", async () => {
  const { dropUnsaidTitleTime } = await import("./todoJudge");
  const res = dropUnsaidTitleTime("1 月 13 日 8:30 到宿舍等候，9:00-11:00 巡考", ["1 月 13 日 8:30 到宿舍等候"]);
  assert.doesNotMatch(res, /，\s*-/, "剥离未说时段后不得残留孤立连字符");
  assert.match(res, /8:30 到宿舍等候，巡考/);
  assert.equal(
    dropUnsaidTitleTime("1 月 13 日 8:30 去 A-101 巡考", ["1 月 13 日 8:30 去 A-101 巡考"]),
    "1 月 13 日 8:30 去 A-101 巡考",
    "教室号 A-101 里的连字符必须保留",
  );
});
