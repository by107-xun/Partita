import { nearbySpeech, reviewSpokenTodos } from "./spokenTodo";
import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeTodoWorth, parseTodoWorth, splitByWorth, todoWorthUser } from "./todoWorth";

const pick = (what: string) => ({ what, quote: `原话：${what}`, mine: true });

test("📝 记不记：认得出的才算，乱回的算判不出来", () => {
  assert.equal(parseTodoWorth('{"keep":true}'), true);
  assert.equal(parseTodoWorth('好的 {"keep":false}'), false);
  assert.equal(parseTodoWorth('{"keep":"yes"}'), null);
  assert.equal(parseTodoWorth("不是 JSON"), null);
});

test("📝 判的时候带上来源、标题、原话", async () => {
  let seen = "";
  assert.equal(await judgeTodoWorth(async (r) => { seen = r.user; return '{"keep":true}'; }, { what: "交表", quote: "周三交表", from: "某群" }), true);
  assert.equal(seen, todoWorthUser({ what: "交表", quote: "周三交表", from: "某群" }));
});

test("📝 只有明确判不是的才不问；判不出来、模型出错都照问，真事不能悄悄没了", async () => {
  const answers: Record<string, string> = { 甲: '{"keep":true}', 乙: '{"keep":false}', 丙: "乱回" };
  const r = await splitByWorth(async (q) => {
    const k = Object.keys(answers).find((a) => q.user.includes(`准备记成：${a}`));
    if (!k) throw new Error("模型挂了");
    return answers[k];
  }, [pick("甲"), pick("乙"), pick("丙"), pick("丁")], "某群");
  assert.deepEqual(r.keep.map((p) => p.what), ["甲", "丙", "丁"]);
  assert.deepEqual(r.doubt.map((p) => p.what), ["乙"]);
});

test("📝 开关关着全部照问，也不调模型", async () => {
  const old = process.env.PARTITA_TODO_WORTH;
  process.env.PARTITA_TODO_WORTH = "0";
  let called = 0;
  const r = await splitByWorth(async () => { called++; return '{"keep":false}'; }, [pick("甲")], "某群");
  if (old === undefined) delete process.env.PARTITA_TODO_WORTH; else process.env.PARTITA_TODO_WORTH = old;
  assert.equal(called, 0);
  assert.equal(r.keep.length, 1);
});

test("📝 判的时候带上理由和前后的话，太多太长的截断；没有就不写", async () => {
  const many = Array.from({ length: 12 }, (_, i) => `第${i}句${"字".repeat(200)}`);
  let seen = "";
  await splitByWorth(async (q) => { seen = q.user; return '{"keep":true}'; }, [pick("甲")], "某群", many);
  assert.match(seen, /挑它的理由：叫到你/);
  assert.match(seen, /前后的话：/);
  assert.ok(!seen.includes("第3句"), "只留最近几句");
  assert.ok(seen.includes("第11句"));
  assert.ok(!seen.includes("字".repeat(150)), "一句太长要截");
  await splitByWorth(async (q) => { seen = q.user; return '{"keep":true}'; }, [{ ...pick("乙"), mine: false }], "某群");
  assert.match(seen, /挑它的理由：对所有人/);
  assert.ok(!seen.includes("前后的话"));
});

test("录音候选须有未完成状态、完整短标题和对应原句；返回空也是有效结果", async () => {
  const rows = [{ what: "归档", quote: "旧底片我下周拿去归档" }, { what: "分装试剂", quote: "试剂已经分装好了" }];
  const decide = async () => JSON.stringify({ items: [
    { id: 1, state: "completed", title: "分装试剂", evidence: rows[1].quote },
    { id: 0, state: "pending", title: "归档旧底片", evidence: "我可没这么说过" },
    { id: 0, state: "pending", title: "归档旧底片", evidence: rows[0].quote },
  ] });
  const result = await reviewSpokenTodos(decide, rows, () => []);
  assert.deepEqual(result, [{ ...rows[0], what: "归档旧底片" }]);
  assert.deepEqual(await reviewSpokenTodos(async () => '{"items":[]}', rows, () => []), []);
  await assert.rejects(reviewSpokenTodos(async () => '{}', rows, () => []));
  const lines = [{ atMs: 0, text: "过去的交代" }, { atMs: 180_000, text: "明早我会去归档", self: true }];
  assert.deepEqual(nearbySpeech(lines, 180_000), ["主人：明早我会去归档"]);
});

test("🃏 损友互坑/恶搞玩笑（如「帮他给老师说要旷课/销号」）在解析闸门被拦截，真实代请假/办事不受误伤", async () => {
  const { explicitlyJoking, prankBanterTodo } = await import("./ownLine");
  const { parseChatTodos } = await import("./eventOffers");

  assert.equal(explicitlyJoking("骗你的我们组就咱俩来了"), true);
  assert.equal(explicitlyJoking("不是骗你的，明早九点交表"), false);
  assert.equal(prankBanterTodo("我帮你学习通给老师发一下要旷课了"), true);
  assert.equal(prankBanterTodo("用室友的学习通给老师发消息说他旷课"), true);
  assert.equal(prankBanterTodo("我帮你把你的号注销了"), true);
  assert.equal(prankBanterTodo("我帮你给老师发一下请假条"), false);
  assert.equal(prankBanterTodo("帮朋友注销旧手机号"), false);
  assert.equal(prankBanterTodo("帮室友跟老师说明原因迟到五分钟"), false);
  assert.equal(prankBanterTodo("帮室友定位签到一下"), false);

  const pts = [
    "室友甲：愿不愿意帮我一会儿定位签到一下",
    "我（主人自己）：我帮你学习通给老师发一下要旷课了",
  ];
  const raw = JSON.stringify({
    todos: [
      { what: "用室友甲的学习通给老师发消息说他旷课", quote: "我帮你学习通给老师发一下要旷课了", mine: true, now: false, done: false },
    ],
  });
  const parsed = parseChatTodos(raw, pts, undefined, "微信·室友甲");
  assert.deepEqual(parsed, [], "损友恶搞玩笑不得进待办");
});

test("📝 跨天长上下文超过 8 句时保住主题文件与主人参与锚点，且 reference 淘汰通过回调可见", async () => {
  const longCtx = [
    "队友甲 发来文件：年会合唱分工与排练卡.docx，正文：「五人合唱分工：队友甲、林小橙、队友乙、队友丙、队友丁」",
    "队友甲：我们啥时候排练一下",
    "我（主人自己）：周二周四晚上不行，其他看大家时间调",
    "队友乙：周三下午三四节有空",
    "队友丙：那这样就周三下午三四吧",
    "队友丙：觉得那节选修不去也没事",
    "队友丙：@队友丁",
    "队友丙：你觉得呢",
    "队友丁：我都行",
    "队友甲：我也是",
    "队友丙：今天下午吗",
    "队友甲：15:30？",
  ];
  const prompt = todoWorthUser({
    what: "15:30参加年会合唱排练",
    quote: "15:30？",
    why: "叫到你",
    from: "微信群「排练小队」",
    context: longCtx,
  });
  assert.ok(prompt.includes("年会合唱分工与排练卡.docx"), "较早的主题文件锚点不得被 8 句滑窗切掉");
  assert.ok(prompt.includes("我（主人自己）"), "较早的主人参与行不得被 8 句滑窗切掉");
  assert.ok(prompt.includes("15:30？"), "当前触发原话仍在上下文中");

  const refs: string[] = [];
  const res = await splitByWorth(
    async () => '{"keep":false,"reference":true}',
    [{ what: "15:30参加年会合唱排练", quote: "15:30？", mine: true }],
    "微信群「排练小队」",
    longCtx,
    { onReference: (item) => refs.push(item.what) },
  );
  assert.deepEqual(res.keep, []);
  assert.deepEqual(res.doubt, []);
  assert.deepEqual(refs, ["15:30参加年会合唱排练"]);
});

test("📝 记不记：透传课程群归属背景给复核器，避免把在修课程群的 @所有人 硬要求误判为无关", async () => {
  let seen = "";
  const r = await splitByWorth(
    async (q) => {
      seen = q.user;
      return '{"keep":true}';
    },
    [{ what: "下次课携带电脑完成第三次随堂作业", quote: "@所有人 各位同学，下次课完成第三次随堂作业，请大家携带电脑", mine: false }],
    "微信群「企业经营实务」",
    [],
    { groupContext: "该群对应主人课表中的在修课程「企业经营实务1班」（每周二 13:30-15:10）" },
  );
  assert.equal(r.keep.length, 1);
  assert.match(seen, /群归属：该群对应主人课表中的在修课程「企业经营实务1班」/);
});
