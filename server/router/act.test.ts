import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkSkill } from "../../shared/protocol";
import type { OpenTarget } from "../openTarget";
import { type RouteActDeps, routeToWork } from "./act";
import { gateRoute, looksLikeStop } from "./gate";
import { pickMcpCap } from "./mcpPick";
import type { RouteResult } from "./route";

const skill = (id: string, name: string): WorkSkill => ({ id, name, desc: "", kind: "command", target: "x", cwd: "", confirm: false, timeoutSec: 0 } as WorkSkill);
const SKILLS = [skill("s1", "清理下载文件夹"), skill("hub", "AgentHub 长任务")];
const CALC: OpenTarget = { kind: "app", name: "计算器", target: "calc.exe" } as OpenTarget;
const deps = (over: Partial<RouteActDeps> = {}): RouteActDeps => ({
  userText: "帮我办件事", skills: SKILLS,
  resolveOpen: (q: string) => (q.includes("计算器") ? CALC : null),
  isAgentHub: (s: WorkSkill) => s.id === "hub",
  ...over,
});
const R = (o: Partial<RouteResult>): RouteResult => ({ decision: "use", reads: [], act: null, ask: "", why: "", ok: true, ...o });

test("🧭 R3：点头 / 不用 / 叫停 原样翻过去；没有「做」就是 none", () => {
  assert.equal(routeToWork(R({ act: { cap: "confirm", arg: "", sure: true } }), deps()).decision.do, "yes");
  assert.equal(routeToWork(R({ act: { cap: "deny", arg: "", sure: true } }), deps()).decision.do, "no");
  assert.equal(routeToWork(R({ act: { cap: "cancel", arg: "", sure: true } }), deps()).decision.do, "cancel");
  assert.equal(routeToWork(R({ decision: "none" }), deps()).decision.do, "none", "路由说不做，老判断器想做也不做");
});

test("🧭 R3：dsh 口气明确 → 交给 dsh（lack）；话没说满 → 不动手，挂一条「要我去…吗」", () => {
  const sure = routeToWork(R({ act: { cap: "dsh", arg: "在 D 盘建个 notes 文件夹", sure: true } }), deps());
  assert.deepEqual(sure.decision, { do: "lack", want: "在 D 盘建个 notes 文件夹" });
  const unsure = routeToWork(R({ act: { cap: "dsh", arg: "整理一下桌面", sure: false } }), deps());
  assert.equal(unsure.decision.do, "none");
  assert.equal(unsure.offer?.task, "整理一下桌面");
  assert.match(unsure.offer!.ask, /要我去整理一下桌面吗？/);
});

test("🧭 技能按名字找，「｜」后面是给它的话；打开走闭集；兑现不了当本机的活", () => {
  const run = routeToWork(R({ act: { cap: "skill", arg: "清理下载文件夹｜只清压缩包", sure: true } }), deps()).decision;
  assert.equal(run.do === "run" && run.skill.id, "s1");
  assert.equal(run.do === "run" && run.input, "只清压缩包");
  const noInput = routeToWork(R({ act: { cap: "skill", arg: "清理下载文件夹", sure: true } }), deps()).decision;
  assert.equal(noInput.do === "run" && noInput.input, "");
  const open = routeToWork(R({ act: { cap: "open", arg: "计算器", sure: false } }), deps()).decision;
  assert.equal(open.do === "open" && open.sure, false);
  assert.deepEqual(routeToWork(R({ act: { cap: "open", arg: "某个没装的东西", sure: true } }), deps()).decision, { do: "lack", want: "帮我办件事" });
  const unsure = routeToWork(R({ act: { cap: "skill", arg: "清单里没有", sure: false } }), deps());
  assert.equal(unsure.decision.do, "none");
  assert.equal(unsure.offer?.task, "帮我办件事", "话没说满就先问，不直接动手");
});

test("🧭 真机栽过：建文件却挑了「打开b站」→ 不跑；有事等点头时这句当没听准，不另起一件活", () => {
  const bili = skill("b", "打开b站客户端");
  const d = deps({ userText: "在桌面建个 8.29.md", skills: [{ ...bili, kind: "app" }] });
  assert.deepEqual(routeToWork(R({ act: { cap: "skill", arg: "打开b站客户端", sure: true } }), d).decision, { do: "lack", want: "在桌面建个 8.29.md" });
  assert.deepEqual(routeToWork(R({ act: { cap: "skill", arg: "打开b站客户端", sure: true } }), { ...d, pending: true }).decision, { do: "none" });
});

test("🧭 他登记过打开这个的技能就用他的，没有才走内置打开", () => {
  const d = deps({ userText: "帮我打开b站", skills: [{ ...skill("b", "打开B站客户端"), kind: "app" }] });
  const got = routeToWork(R({ act: { cap: "open", arg: "b站", sure: true } }), d).decision;
  assert.equal(got.do === "run" && got.skill.id, "b");
  assert.equal(routeToWork(R({ act: { cap: "open", arg: "计算器", sure: true } }), d).decision.do, "open");
});

test("🧭「提醒我 / 记一下」归待办，路由判成做也不动手；写进文件、叫停、点头不算", () => {
  const remind = deps({ userText: "提醒我明天交报告" });
  assert.equal(routeToWork(R({ act: { cap: "dsh", arg: "交报告", sure: true } }), remind).decision.do, "none");
  assert.equal(routeToWork(R({ act: { cap: "cancel", arg: "", sure: true } }), remind).decision.do, "cancel");
  const file = deps({ userText: "记一下这个写进备忘录里" });
  assert.equal(routeToWork(R({ act: { cap: "dsh", arg: "写进备忘录", sure: true } }), file).decision.do, "lack");
});

test("🧭 MCP 用挑好的那一个；路由没把握就先问；没挑出来当本机的活", () => {
  const cap = { id: "m1", name: "天气" } as never;
  const got = routeToWork(R({ act: { cap: "mcp", arg: "查天气", sure: false } }), deps({ mcpCap: cap })).decision;
  assert.equal(got.do === "mcp" && got.sure, false);
  assert.equal(got.do === "mcp" && got.task, "查天气");
  assert.deepEqual(routeToWork(R({ act: { cap: "mcp", arg: "查天气", sure: true } }), deps()).decision, { do: "lack", want: "查天气" });
});

test("🖱️ R3：一等路由能力 skydive（及 skydive-computer-use MCP）直走视觉手眼引擎，不落进 dsh", () => {
  const sure = routeToWork(R({ act: { cap: "skydive", arg: "点开当前浏览器页面上的网页版入口", sure: true } }), deps());
  assert.deepEqual(sure.decision, { do: "skydive", goal: "点开当前浏览器页面上的网页版入口", sure: true });
  const unsure = routeToWork(R({ act: { cap: "skydive", arg: "把右上角弹窗关掉", sure: false } }), deps());
  assert.equal(unsure.decision.do, "none");
  assert.match(unsure.offer!.ask, /要我直接动手把右上角弹窗关掉吗/);
  const mcpSkydive = routeToWork(
    R({ act: { cap: "mcp", arg: "打开浏览器搜一下选课系统", sure: true } }),
    deps({ mcpCap: { id: "skydive-computer-use:run", serverId: "skydive-computer-use", name: "run" } as never }),
  );
  assert.deepEqual(mcpSkydive.decision, { do: "skydive", goal: "打开浏览器搜一下选课系统", sure: true });
});

test("🧭 R3：缺信息 → 只问那一句；办不到 → 实话，都不动手（以前「办不到」也会塞给 dsh）", () => {
  const ask = routeToWork(R({ decision: "ask", ask: "要删哪个文件？" }), deps());
  assert.equal(ask.decision.do, "none");
  assert.match(ask.note!, /要删哪个文件？/);
  const lack = routeToWork(R({ decision: "lack" }), deps());
  assert.equal(lack.decision.do, "none");
  assert.match(lack.note!, /办不到/);
});

test("🧭 R3：交给后台跑 → AgentHub 那条技能；没接上就当本机活", () => {
  const hub = routeToWork(R({ act: { cap: "subagent", arg: "调研三款笔记软件", sure: true } }), deps()).decision;
  assert.equal(hub.do === "run" && hub.skill.id, "hub");
  const noHub = routeToWork(R({ act: { cap: "subagent", arg: "调研", sure: true } }), { ...deps(), skills: [] }).decision;
  assert.equal(noHub.do, "lack");
});

test("🧭 挑外部工具：只有一次模型调用，挑不出来是 null，id 不在清单里也是 null", async () => {
  const caps = [{ id: "m1", name: "天气", description: "查天气" }, { id: "m2", name: "日历", description: "读日历" }] as never[];
  const ask = (out: string) => (async () => out) as never;
  assert.equal((await pickMcpCap(ask('{"cap":"m2"}'), "看看明天的安排", caps))?.id, "m2");
  assert.equal(await pickMcpCap(ask('{"cap":""}'), "x", caps), null);
  assert.equal(await pickMcpCap(ask('{"cap":"编的"}'), "x", caps), null);
  assert.equal(await pickMcpCap(ask("乱七八糟"), "x", caps), null);
  assert.equal(await pickMcpCap(ask('{"cap":"m1"}'), "x", []), null);
});

test("🧭 喊停认宽一点；有活在跑才算喊停；它上一句问了要不要弄，他回好呀交给模型看上文", () => {
  for (const t of ["停", "停，别做了", "别做了", "算了别弄了", "不用做了", "好了停下来", "别跑了"]) assert.equal(looksLikeStop(t), true, t);
  for (const t of ["停车场在哪", "别做梦了哈哈", "不做饭了今天吃外卖吧", "我今天不想动"]) assert.equal(looksLikeStop(t), false, t);
  assert.equal(gateRoute({ userText: "停，别做了", running: true })?.act?.cap, "cancel");
  assert.equal(gateRoute({ userText: "停，别做了", running: false }), null);
  assert.equal(gateRoute({ userText: "好呀" })?.decision, "none");
  assert.equal(gateRoute({ userText: "好呀", recentCtx: "你（桌宠）：要现在弄不？" }), null);
});

test("🎮 R3：语义路由命中 game_teammate 或把合作游戏误判成 open/dsh 时，统一切进游戏队友、绝不落进 dsh", () => {
  const direct = routeToWork(
    R({ act: { cap: "game_teammate", arg: "星露谷物语｜浇水", sure: true } }),
    deps({ userText: "走，去农场帮我浇水" }),
  );
  assert.deepEqual(direct.decision, {
    do: "game_teammate",
    gameHint: "星露谷物语",
    orderHint: "浇水",
    sure: true,
  });

  const soft = routeToWork(
    R({ act: { cap: "game_teammate", arg: "双人成行", sure: false } }),
    deps({ userText: "感觉一个人玩有点孤单" }),
  );
  assert.deepEqual(soft.decision, {
    do: "game_teammate",
    gameHint: "双人成行",
    sure: false,
  });

  const fromOpen = routeToWork(
    R({ act: { cap: "open", arg: "星露谷", sure: false } }),
    deps({ userText: "来玩星露谷吧" }),
  );
  assert.equal(fromOpen.decision.do, "game_teammate");

  const fromDsh = routeToWork(
    R({ act: { cap: "dsh", arg: "打开星露谷", sure: true } }),
    deps({ userText: "开一把星露谷吧" }),
  );
  assert.equal(fromDsh.decision.do, "game_teammate");

  const fuzzyInGame = routeToWork(
    R({ act: { cap: "game_teammate", arg: "去帮我赚点金币", sure: true } }),
    deps({ userText: "我缺钱了，你去整点金币", activeGame: { gameId: "stardew_valley", gameName: "星露谷物语" } }),
  );
  assert.deepEqual(fuzzyInGame.decision, {
    do: "game_teammate",
    gameHint: "星露谷物语",
    orderHint: "去帮我赚点金币",
    sure: true,
  });

  const blocked = routeToWork(
    R({ act: { cap: "game_teammate", arg: "无畏契约", sure: true } }),
    deps({ userText: "来打一把无畏契约" }),
  );
  assert.equal(blocked.decision.do, "none");
  assert.match(blocked.note!, /反作弊/);
});
