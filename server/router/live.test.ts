import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "../judge/JudgeChat";
import { buildRoutePrompt } from "./route";
import { type RouteEnv, routeJudgeFor, routeTurn } from "./live";

const env: RouteEnv = { on: { subagent: false }, skills: [], pending: "", running: false };
const said = (tag: string, out = '{"d":"use","r":[["search","明天天气"]],"a":null}') => {
  const calls: string[] = [];
  const j: JudgeChat = async () => { calls.push(tag); return out; };
  return { j, calls };
};

test("🧭 R2 路由：别人的话只走本机、绝不上云；本机没开就判不了（退回老判断器）", async () => {
  const cloud = said("cloud"), local = said("local");
  const j = routeJudgeFor(true, { cloud: cloud.j, local: local.j, localOn: () => true, cloudAllowed: () => false })!;
  await j({ system: "", user: "", maxTokens: 10 });
  assert.deepEqual([...cloud.calls, ...local.calls], ["local"]);
  assert.equal(routeJudgeFor(true, { cloud: cloud.j, local: local.j, localOn: () => false, cloudAllowed: () => false }), null);
});

test("🧭 R2 路由：主人打开了「隐私相关的也走云端」→ 别人的话也先问云端（不管本机在不在），云端出错本机兜底", async () => {
  const cloud = said("cloud"), local = said("local");
  await routeJudgeFor(true, { cloud: cloud.j, local: local.j, localOn: () => false, cloudAllowed: () => true })!({ system: "", user: "", maxTokens: 10 });
  await routeJudgeFor(true, { cloud: cloud.j, local: local.j, localOn: () => true, cloudAllowed: () => true })!({ system: "", user: "", maxTokens: 10 });
  assert.deepEqual(cloud.calls, ["cloud", "cloud"], "本机在也先云端");
  assert.deepEqual(local.calls, []);
  const bad: JudgeChat = async () => { throw new Error("断网"); };
  await routeJudgeFor(true, { cloud: bad, local: local.j, localOn: () => true, cloudAllowed: () => true })!({ system: "", user: "", maxTokens: 10 });
  assert.deepEqual(local.calls, ["local"]);
});

test("🔒 privateJudge：开关关着只走本机（本机不在就抛错、绝不上云）；开着先云端、云端出错本机兜底", async () => {
  const { privateJudgeOf } = await import("../llm");
  const cloud = said("cloud"), local = said("local");
  const dead: JudgeChat = async () => { throw new Error("本机不在"); };
  await assert.rejects(privateJudgeOf(cloud.j, dead, () => false)({ system: "", user: "", maxTokens: 4 }));
  assert.deepEqual(cloud.calls, [], "关着时一个字都不发云端");
  await privateJudgeOf(cloud.j, local.j, () => true)({ system: "", user: "", maxTokens: 4 });
  assert.deepEqual([...cloud.calls, ...local.calls], ["cloud"]);
  const bad: JudgeChat = async () => { throw new Error("断网"); };
  await privateJudgeOf(bad, local.j, () => true)({ system: "", user: "", maxTokens: 4 });
  assert.deepEqual(local.calls, ["local"]);
});

test("🧭 R2 路由：主人的话先云端；云端出错换本机", async () => {
  const local = said("local");
  const ok = said("cloud");
  await routeJudgeFor(false, { cloud: ok.j, local: local.j, localOn: () => true })!({ system: "", user: "", maxTokens: 10 });
  assert.deepEqual(ok.calls, ["cloud"]);
  assert.deepEqual(local.calls, []);
  const bad: JudgeChat = async () => { throw new Error("断网"); };
  await routeJudgeFor(false, { cloud: bad, local: local.j, localOn: () => true })!({ system: "", user: "", maxTokens: 10 });
  assert.deepEqual(local.calls, ["local"]);
});

test("🧭 R2 路由：判出来就给结果；输出坏了 / 没有判断器 → null（这一句退回老判断器）", async () => {
  const r = await routeTurn("明天天气怎么样", "", env, false, said("x").j);
  assert.equal(r?.reads[0]?.cap, "search");
  assert.equal(r?.reads[0]?.arg, "明天天气");
  assert.equal(await routeTurn("明天天气怎么样", "", env, false, said("x", "乱七八糟").j, null), null);
  assert.equal(await routeTurn("明天天气怎么样", "", env, false, null, null), null);
});

test("🧭 老判断器删了：第一路没答上来，主人的话再走一次判断器那条链；别人的话不走；都不行才是 null", async () => {
  const ok = said("retry");
  const r = await routeTurn("明天天气怎么样", "", env, false, said("x", "乱七八糟").j, ok.j);
  assert.equal(r?.reads[0]?.cap, "search");
  assert.deepEqual(ok.calls, ["retry"]);
  const guest = said("retry");
  assert.equal(await routeTurn("明天天气怎么样", "", env, true, null), null, "别人的话没有判断器就是判不了，不上云");
  assert.deepEqual(guest.calls, []);
});

test("🧭 门卫一眼能定的不靠模型：模型全挂了，点头和喊停照样认", async () => {
  const stop = await routeTurn("停，别做了", "", { ...env, running: true }, false, null, null);
  assert.equal(stop?.act?.cap, "cancel");
  const yes = await routeTurn("好的动手吧", "", { ...env, pending: "清理下载文件夹：清压缩包" }, false, null, null);
  assert.equal(yes?.act?.cap, "confirm");
});

test("🧭 路由看得到手上的活和技能说明：「再试试」这种话才有东西可指", () => {
  const { system, user } = buildRoutePrompt({ userText: "再试试", caps: [], skills: ["清理下载（跑命令）：删旧压缩包【经验】先列再删"], job: "上一件：改报告｜把表格列宽调整（没成）" });
  assert.match(user, /【手上或上一件活】上一件：改报告/);
  assert.match(user, /清理下载（跑命令）：删旧压缩包【经验】先列再删/);
  assert.match(system, /再试试/);
});
