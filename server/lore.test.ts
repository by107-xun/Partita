import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "./judge/JudgeChat";
import { decideNextStep } from "./judge/loopJudge";
import { distillLore, worthDistilling } from "./judge/loreJudge";
import { fillMcpArgs } from "./judge/mcpArgsJudge";

import { learnFromRun, skillLoreId } from "./lore";
import {
  LORE_PER_CAP, addLore, allLore, bumpLore, closeWorklog, initWorklog,
  loreFor, loreLine, removeLore, similarEnough,
} from "./worklog";

const say = (reply: string): JudgeChat => async () => reply;
function fresh() { closeWorklog(); initWorklog(":memory:"); }

test("★ 顺顺当当跑完的别浪费调用——每次都总结既贵又吵", () => {
  assert.equal(worthDistilling({ ok: true }), false);
  assert.equal(worthDistilling({ ok: true, retries: 1 }), false);
});

test("砸了、主人说不对、绕了好几步才成——这三种才学得到东西", () => {
  assert.equal(worthDistilling({ ok: false }), true, "失败最该学");
  assert.equal(worthDistilling({ ok: true, badFeedback: true }), true, "「成了但不对」比失败还值钱");
  assert.equal(worthDistilling({ ok: true, retries: 2 }), true, "绕了几步说明有坑");
});

const base = { capId: "mcp:文件:read", capName: "读文件", task: "读那份合同", ok: false, outcome: "文件不存在" };

test("提炼出可迁移的用法就留下", async () => {
  assert.deepEqual(await distillLore(say("路径要用绝对路径，相对路径它不认"), base),
    { kind: "new", note: "路径要用绝对路径，相对路径它不认" });
});

test("★ 模型认领「这是老坑第几条」——语义去重靠它，不靠字面比对", async () => {
  const known = ["路径要用绝对路径", "文件太大会超时"];
  assert.deepEqual(await distillLore(say("SAME:1"), { ...base, known }), { kind: "same", index: 1 });
  assert.deepEqual(await distillLore(say("SAME：0"), { ...base, known }), { kind: "same", index: 0 },
    "中文冒号也得认，模型经常混着用");
});

test("★ 编个不存在的编号就当没说——宁可漏一次印证，也别记到别条头上", async () => {
  const known = ["就一条"];
  assert.deepEqual(await distillLore(say("SAME:7"), { ...base, known }), { kind: "none" });
  assert.deepEqual(await distillLore(say("SAME:0"), base), { kind: "none" }, "一条都没有时更不能认领");
});

test("★ 模型说没什么可学的，就一条都别记", async () => {
  for (const reply of ["NONE", "none", "无", "没有", "暂无", "没什么", "  NONE  ", ""]) {
    assert.deepEqual(await distillLore(say(reply), base), { kind: "none" }, `「${reply}」该当成没心得`);
  }
});

test("列表符号和引号要剥掉，不然存进去一堆符号", async () => {
  assert.deepEqual(await distillLore(say("· 「先列目录再读」"), base), { kind: "new", note: "先列目录再读" });
  assert.deepEqual(await distillLore(say("- 先看文件大小"), base), { kind: "new", note: "先看文件大小" });
});

test("太长的不是心得，是它在写小作文", async () => {
  assert.deepEqual(await distillLore(say("要".repeat(200)), base), { kind: "none" });
});

test("提炼失败不能把主流程带崩", async () => {
  const boom: JudgeChat = async () => { throw new Error("超时"); };
  assert.deepEqual(await distillLore(boom, base), { kind: "none" });
});

test("★ 提示词里必须把「一次性事实不算心得」讲死——不然表里全是垃圾", async () => {
  const seen: string[] = [];
  const chat: JudgeChat = async (req) => { seen.push(req.system); return "NONE"; };
  await distillLore(chat, base);
  assert.match(seen[0], /一次性事实/);
  assert.match(seen[0], /换个场景还成立/);
  assert.match(seen[0], /拿不准就 NONE/);
});

test("已经知道的心得要喂回去，免得它换个说法再说一遍", async () => {
  const seen: string[] = [];
  const chat: JudgeChat = async (req) => { seen.push(req.user); return "NONE"; };
  await distillLore(chat, { ...base, known: ["路径要用绝对路径"], usedArgs: '{"path":"./x"}' });
  assert.match(seen[0], /路径要用绝对路径/);
  assert.match(seen[0], /\{"path":"\.\/x"\}/, "实际传的参数得让它看见，不然说不出参数该怎么填");
});

test("存进去读得出来，没心得时给空串而不是硬凑一句", () => {
  fresh();
  try {
    assert.equal(loreLine("mcp:文件:read"), "", "空的就是空的，别占判断器的地方");
    addLore("mcp:文件:read", "路径要用绝对路径");
    assert.deepEqual(loreFor("mcp:文件:read").map((n) => n.note), ["路径要用绝对路径"]);
    assert.match(loreLine("mcp:文件:read"), /绝对路径/);
    assert.equal(loreLine("别的能力"), "", "不同能力的心得不许串");
  } finally { closeWorklog(); }
});

test("★ 同一个坑撞三次，不该变成三行字", () => {
  fresh();
  try {
    for (let i = 0; i < 3; i++) addLore("x", "路径要用绝对路径，相对路径它不认");
    const notes = loreFor("x");
    assert.equal(notes.length, 1, "逐字一样的该合并成一条");
    assert.equal(notes[0].hits, 3, "而是把印证次数加上去——撞得越多越可信");
  } finally { closeWorklog(); }
});

test("★ 换了说法的字面上【不合并】——语义那步是模型的活，不是字符串的活", () => {
  fresh();
  try {
    addLore("x", "路径要用绝对路径，相对路径它不认");
    addLore("x", "路径必须用绝对路径，相对路径不认");
    assert.equal(loreFor("x").length, 2,
      "字面比对拦不住换说法。这是【故意】的：宁可多留一条差不多的（顶多吵），" +
      "也不能把两条不同的悄悄并掉（那是丢信息）。真正的语义去重走 learnFromRun 里的 SAME");
  } finally { closeWorklog(); }
});

test("★ 只差一个词的不许并——「读txt会超时」和「读pdf会超时」是两回事", () => {
  fresh();
  try {
    addLore("x", "读 txt 会超时");
    addLore("x", "读 pdf 会超时");
    assert.equal(loreFor("x").length, 2, "并掉一条就等于悄悄丢了一半信息");
  } finally { closeWorklog(); }
});

test("意思不同的要分开存", () => {
  fresh();
  try {
    addLore("x", "路径要用绝对路径");
    addLore("x", "文件超过几 MB 会超时，先看大小");
    assert.equal(loreFor("x").length, 2);
  } finally { closeWorklog(); }
});

test("撞得多的排前面——反复被印证的更可信", () => {
  fresh();
  try {
    addLore("x", "偶尔才撞上的那条");
    for (let i = 0; i < 3; i++) addLore("x", "老是撞上的那条");
    assert.equal(loreFor("x")[0].note, "老是撞上的那条");
  } finally { closeWorklog(); }
});

test("★ 每个能力封顶，挤掉最不常撞上的——判断器读不过来那么多", () => {
  fresh();
  try {
    for (let i = 0; i < 3; i++) addLore("x", "常撞的那条");
    for (let i = 0; i < LORE_PER_CAP + 4; i++) addLore("x", `第${i}条零散心得`);
    const notes = loreFor("x");
    assert.equal(notes.length, LORE_PER_CAP);
    assert.ok(notes.some((n) => n.note === "常撞的那条"), "撞得最多的那条不该被挤掉");
  } finally { closeWorklog(); }
});

test("空的、超长的、没能力 id 的都不存", () => {
  fresh();
  try {
    addLore("x", "");
    addLore("x", "   ");
    addLore("", "有内容但没说是哪个能力");
    assert.equal(loreFor("x").length, 0);
    addLore("x", "长".repeat(500));
    assert.ok(loreFor("x")[0].note.length <= 200, "太长的要截断，别撑爆提示词");
  } finally { closeWorklog(); }
});

test("主人说这条不对，能删掉", () => {
  fresh();
  try {
    addLore("x", "一条错的心得");
    const [n] = loreFor("x");
    removeLore(n.id);
    assert.equal(loreFor("x").length, 0);
  } finally { closeWorklog(); }
});

test("控制台要能列全部", () => {
  fresh();
  try {
    addLore("甲", "甲的心得");
    addLore("乙", "乙的心得");
    assert.equal(allLore().length, 2);
  } finally { closeWorklog(); }
});

test("库没开时一律安静返回，别炸", () => {
  closeWorklog();
  addLore("x", "随便");
  assert.deepEqual(loreFor("x"), []);
  assert.equal(loreLine("x"), "");
  assert.deepEqual(allLore(), []);
  removeLore(1);
});

test("★ 字面判定只拦【几乎逐字】重复，标点差异不算数", () => {
  assert.equal(similarEnough("路径要用绝对路径", "路径要用绝对路径"), true);
  assert.equal(similarEnough("路径要用绝对路径。", "路径要用绝对路径"), true, "标点不该算差异");
  assert.equal(similarEnough("路径要用绝对路径", "文件太大会超时"), false);
  assert.equal(similarEnough("", "x"), false);
  assert.equal(similarEnough("读 txt 会超时", "读 pdf 会超时"), false);
});

const run = {
  capId: "mcp:文件:read", capName: "读文件",
  task: "读那份合同", ok: false, outcome: "路径不对",
};

test("★ 顺顺当当跑完的，一次模型都不调", async () => {
  fresh();
  try {
    let asked = 0;
    const chat: JudgeChat = async () => { asked++; return "随便一条心得"; };
    assert.equal(await learnFromRun(chat, { ...run, ok: true }), "");
    assert.equal(asked, 0, "没摩擦就没什么可学，问了就是白花钱");
    assert.equal(loreFor(run.capId).length, 0);
  } finally { closeWorklog(); }
});

test("砸了就学一条，存得下来", async () => {
  fresh();
  try {
    const note = await learnFromRun(say("路径要用绝对路径"), run);
    assert.equal(note, "路径要用绝对路径");
    assert.deepEqual(loreFor(run.capId).map((n) => n.note), ["路径要用绝对路径"]);
  } finally { closeWorklog(); }
});

test("★ 模型说是老坑，就只加印证、不添新条", async () => {
  fresh();
  try {
    addLore(run.capId, "路径要用绝对路径");
    const note = await learnFromRun(say("SAME:0"), run);
    assert.equal(note, "路径要用绝对路径", "返回被印证的那条，方便日志里看得见");
    const notes = loreFor(run.capId);
    assert.equal(notes.length, 1, "不该多出一条");
    assert.equal(notes[0].hits, 2, "而该把印证次数加上去");
  } finally { closeWorklog(); }
});

test("已经知道的要按编号喂给模型，不然它没法认领", async () => {
  fresh();
  try {
    addLore(run.capId, "甲心得");
    addLore(run.capId, "乙心得");
    const seen: string[] = [];
    const chat: JudgeChat = async (req) => { seen.push(req.user); return "NONE"; };
    await learnFromRun(chat, run);
    assert.match(seen[0], /[01]\. 甲心得/);
    assert.match(seen[0], /[01]\. 乙心得/);
  } finally { closeWorklog(); }
});

test("★ 学不到东西是小事，因为学不到把主人的事搞砸是大事", async () => {
  fresh();
  try {
    const boom: JudgeChat = async () => { throw new Error("模型挂了"); };
    assert.equal(await learnFromRun(boom, run), "");
    assert.equal(await learnFromRun(say("心得"), { ...run, capId: "" }), "", "没能力 id 也别炸");
  } finally { closeWorklog(); }
});

test("主人说不对，比失败还值钱——那是「成了但不是我要的」", async () => {
  fresh();
  try {
    const note = await learnFromRun(say("他要的是本月的，默认拿的是上月"), { ...run, ok: true, badFeedback: true });
    assert.equal(note, "他要的是本月的，默认拿的是上月");
  } finally { closeWorklog(); }
});

test("印证 +1 能单独调（控制台/别处要用）", () => {
  fresh();
  try {
    addLore("x", "一条心得");
    bumpLore(loreFor("x")[0].id);
    assert.equal(loreFor("x")[0].hits, 2);
  } finally { closeWorklog(); }
});

test("★ 填参数时要把这个工具的心得摆出来", async () => {
  const seen: string[] = [];
  const chat: JudgeChat = async (req) => { seen.push(req.system); return "{}"; };
  await fillMcpArgs(chat, {
    toolName: "读文件", description: "读一个文件",
    schema: { type: "object", properties: { path: { type: "string" } } },
    task: "读合同", lore: ["路径要用绝对路径，相对路径它不认"],
  });
  assert.match(seen[0], /路径要用绝对路径/);
  assert.match(seen[0], /实打实撞出来的/, "得告诉模型这比参数说明靠谱，不然它会当耳边风");
});

test("没心得时别在提示词里留个空壳", async () => {
  const seen: string[] = [];
  const chat: JudgeChat = async (req) => { seen.push(req.system); return "{}"; };
  await fillMcpArgs(chat, {
    toolName: "读文件", description: "读一个文件",
    schema: { type: "object", properties: { path: { type: "string" } } },
    task: "读合同",
  });
  assert.doesNotMatch(seen[0], /踩过的坑/);
});

test("★ 挑下一步查什么时，也要看得见头号经验", async () => {
  const seen: string[] = [];
  const chat: JudgeChat = async (req) => { seen.push(req.system); return '{"done":true}'; };
  await decideNextStep(chat, {
    goal: "找合同", stepsLeft: 3, steps: [],
    caps: [{ id: "a", name: "读文件", description: "读一个文件", lore: "它只能读文本，图片得换别的" }],
  });
  assert.match(seen[0], /它只能读文本/);
  assert.match(seen[0], /别去撞已经知道会撞的墙/);
});

test("技能和 MCP 共用一张心得表，但各带各的前缀，别串了", () => {
  assert.notEqual(skillLoreId("read"), "read");
  assert.match(skillLoreId("cc"), /^work:/);
});
