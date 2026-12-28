import assert from "node:assert/strict";
import { test } from "node:test";
import { canJudge, judgePermit, parsePermitJudge, permitJudgeUser } from "./permitJudge";

const WS = "C:\\Users\\me\\Desktop\\tasks\\job1";
const f = (why: string, plan: "ask" | "floor", targets: string[] = []) => ({ why, plan, targets, workspace: WS });

test("🤖 能交给模型看的：越界读写 / 看不出动哪儿 / 任务文件夹里面删临时东西", () => {
  assert.equal(canJudge(f("越界到没授权过的地方：D:\\资料\\课件", "ask", ["D:\\资料\\课件"])), true);
  assert.equal(canJudge(f("看不出要动哪儿", "ask")), true);
  assert.equal(canJudge(f("硬地板：整片删除", "floor", [`${WS}\\out\\tmp`])), true);
});

test("🤖 永远问他、模型碰都不碰的", () => {
  assert.equal(canJudge(f("别的机器：登录别的机器", "ask")), false, "登录他的服务器");
  assert.equal(canJudge(f("外发：传文件到别的机器", "ask")), false);
  for (const why of ["硬地板：要提权（提权之后沙箱就不作数了）", "硬地板：改这台机器（注册表/服务/计划任务/防火墙）", "硬地板：装东西", "硬地板：写一个能被执行的文件", "硬地板：动系统目录", "硬地板：碰了不许动的地方（AgentHub 那几个目录）"]) {
    assert.equal(canJudge(f(why, "floor", [`${WS}\\x`])), false, why);
  }
  assert.equal(canJudge(f("硬地板：整片删除", "floor", ["D:\\别的\\东西"])), false, "删任务文件夹外面的");
  assert.equal(canJudge(f("硬地板：整片删除", "floor", [WS])), false, "删任务文件夹本身");
  assert.equal(canJudge(f("硬地板：整片删除", "floor", [`${WS}\\产出`])), false, "删整个产出");
  assert.equal(canJudge(f("硬地板：整片删除", "floor", [`${WS}\\素材\\`])), false, "删整个素材");
  assert.equal(canJudge(f("硬地板：整片删除", "floor", [])), false, "看不出删哪儿");
  assert.equal(canJudge({ ...f("越界到没授权过的地方：D:\\x", "ask"), plan: "auto" }), false);
});

test("🤖 模型那句：只认明明白白的 allow + 理由，别的一律问他", () => {
  assert.deepEqual(parsePermitJudge('{"decision":"allow","reason":"读课件找要求，只读"}'), { reason: "读课件找要求，只读" });
  assert.equal(parsePermitJudge('{"decision":"ask","reason":"要动他的照片"}'), null);
  assert.equal(parsePermitJudge('{"decision":"allow"}'), null, "没理由不放");
  assert.equal(parsePermitJudge("好的可以"), null);
  assert.equal(parsePermitJudge(""), null);
});

test("🤖 出错 / 超时 = 问他；给模型的东西里有任务、命令、为什么拦", async () => {
  const boom = async () => { throw new Error("超时"); };
  assert.equal(await judgePermit(boom, { task: "整理课件", title: "读 D 盘", why: "越界", workspace: WS }), null);
  const u = permitJudgeUser({ task: "整理课件要点", title: "读 D 盘的课件", command: "Get-ChildItem D:\\课件", why: "越界到没授权过的地方", workspace: WS });
  for (const must of [/整理课件要点/, /Get-ChildItem/, /越界/, /job1/]) assert.match(u, must);
});

test("🛡 路径穿越（..\\）被 path.resolve 拦下；隐私模式下 judgePermit 不外发直接返回 null（2026-12-08）", async () => {
  const { privacyOn, setPrivacy } = await import("./privacy");
  const { routeJudgeFor } = await import("./router/live");
  assert.equal(canJudge(f("硬地板：整片删除", "floor", [`${WS}\\out\\..\\..\\other`])), false, "..\\ 穿越出任务文件夹必须拦截");
  assert.equal(canJudge(f("硬地板：整片删除", "floor", [`${WS}\\out\\..\\产出`])), false, "..\\ 指向产出目录必须拦截");

  const wasPriv = privacyOn();
  setPrivacy(true);
  try {
    let called = false;
    const res = await judgePermit(async () => { called = true; return '{"decision":"allow","reason":"ok"}'; }, {
      task: "整理课件", title: "读目录", why: "越界", workspace: WS,
    });
    assert.equal(res, null);
    assert.equal(called, false, "隐私模式开启时不调云端 permitJudge");
    const localStub = async () => "local";
    const rj = routeJudgeFor(false, { local: localStub, localOn: () => true });
    assert.equal(rj, localStub, "隐私模式开启时主意图路由必须锁本机，不走 cloudJudge");
  } finally {
    setPrivacy(wasPriv);
  }
});
