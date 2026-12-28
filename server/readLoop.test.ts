import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "./judge/JudgeChat";
import { stepsDigest, decideNextStep } from "./judge/loopJudge";
import { MAX_MS, MAX_STEPS, loopInjection, runReadLoop, type ReadLoopDeps } from "./readLoop";

const CAPS = [
  { id: "mcp:文件:list", name: "列目录", description: "看看某个文件夹里有什么" },
  { id: "mcp:文件:read", name: "读文件", description: "读一个文件的内容" },
];

function scripted(replies: string[]) {
  let i = 0;
  const seen: string[] = [];
  const chat: JudgeChat = async (req) => {
    seen.push(req.user);
    return i < replies.length ? replies[i++] : '{"done":true,"why":"够了"}';
  };
  return { chat, seen };
}
const okCall = async () => ({ ok: true, text: "拿到了" });

test("说够了就收工，一步都不多跑", async () => {
  const { chat } = scripted(['{"done":true,"why":"已经知道了"}']);
  const r = await runReadLoop("看看下载文件夹", { chat, caps: CAPS, call: okCall });
  assert.equal(r.stoppedBy, "done");
  assert.equal(r.steps.length, 0);
});

test("不够就接着查，结果按顺序攒起来", async () => {
  const { chat } = scripted([
    '{"done":false,"cap":"mcp:文件:list","task":"列出下载文件夹","why":"先看看有什么"}',
    '{"done":false,"cap":"mcp:文件:read","task":"读那份合同","why":"找到了，看看内容"}',
    '{"done":true,"why":"拿到了"}',
  ]);
  const r = await runReadLoop("找上周那份合同", { chat, caps: CAPS, call: okCall });
  assert.equal(r.stoppedBy, "done");
  assert.deepEqual(r.steps.map((s) => s.capId), ["mcp:文件:list", "mcp:文件:read"]);
  assert.deepEqual(r.steps.map((s) => s.task), ["列出下载文件夹", "读那份合同"]);
});

test("★ 撞步数上限要收工，而且【不能装作查完了】", async () => {
  const { chat } = scripted(
    Array(20).fill('{"done":false,"cap":"mcp:文件:list","task":"再看看","why":"还不够"}'),
  );
  const r = await runReadLoop("找东西", { chat, caps: CAPS, call: okCall });
  assert.equal(r.stoppedBy, "steps");
  assert.equal(r.steps.length, MAX_STEPS, "上限必须真的封住，不然它能一直烧下去");
  assert.match(loopInjection("找东西", r), /别说得像已经查完了/);
});

test("★ 撞时间上限也一样——主人正等着，不能让他对着不吭声的桌宠干等", async () => {
  const { chat } = scripted(
    Array(20).fill('{"done":false,"cap":"mcp:文件:list","task":"再看看","why":"还不够"}'),
  );
  let t = 0;
  const r = await runReadLoop("找东西", {
    chat, caps: CAPS, call: okCall,
    now: () => (t += MAX_MS / 2),
  });
  assert.equal(r.stoppedBy, "time");
  assert.ok(r.steps.length < MAX_STEPS, "时间先到就该按时间停");
  assert.match(loopInjection("找东西", r), /别说得像已经查完了/);
});

test("★ 主人一开口，循环当场作废——他插话时你还在闷头查，那不叫专注", async () => {
  const { chat } = scripted(
    Array(20).fill('{"done":false,"cap":"mcp:文件:list","task":"再看看","why":"还不够"}'),
  );
  let calls = 0;
  const r = await runReadLoop("找东西", {
    chat, caps: CAPS,
    call: async () => { calls++; return { ok: true, text: "x" }; },
    aborted: () => calls >= 1,
  });
  assert.equal(r.stoppedBy, "aborted");
  assert.equal(calls, 1, "开口之后不该再调");
  assert.equal(loopInjection("找东西", r), "", "被打断就别再往回复里塞东西了");
});

test("★ 上一步为什么砸的要喂回去，否则它会把同一个坑踩满整个循环", async () => {
  const { chat, seen } = scripted([
    '{"done":false,"cap":"mcp:文件:read","task":"读 合同.pdf","why":"试试"}',
    '{"done":true,"why":"读不了，算了"}',
  ]);
  await runReadLoop("读那份合同", {
    chat, caps: CAPS,
    call: async () => ({ ok: false, text: "没有这个文件" }),
  });
  assert.match(seen[1], /没成/, "第二次提问里得看得出上一步失败了");
  assert.match(seen[1], /没有这个文件/, "还得带上具体原因");
});

test("被调的能力抛异常也不能把循环带崩", async () => {
  const { chat } = scripted([
    '{"done":false,"cap":"mcp:文件:list","task":"列一下","why":"看看"}',
    '{"done":true,"why":"算了"}',
  ]);
  const r = await runReadLoop("找东西", {
    chat, caps: CAPS,
    call: async () => { throw new Error("服务器断了"); },
  });
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].ok, false);
  assert.match(r.steps[0].summary, /服务器断了/, "炸了也要如实记下来，别当没发生");
});

test("一个可用能力都没有时，别空跑", async () => {
  let asked = 0;
  const chat: JudgeChat = async () => { asked++; return '{"done":true}'; };
  const r = await runReadLoop("找东西", { chat, caps: [], call: okCall });
  assert.equal(r.stoppedBy, "empty");
  assert.equal(asked, 0, "没能力还去问模型是白花钱");
});

test("编出来的能力 id 不认——和别的判断器同一条规矩", async () => {
  for (const bad of ['{"done":false,"cap":"我编的","task":"干点啥"}', '{"done":false,"cap":"mcp:文件:list","task":""}']) {
    const chat: JudgeChat = async () => bad;
    const d = await decideNextStep(chat, { goal: "x", caps: CAPS, steps: [], stepsLeft: 3 });
    assert.equal(d.done, true, `「${bad}」该被判成收工，而不是拿去调`);
  }
});

test("★ 拿不准一律当「够了」——多查一步花钱，少查一步只是答得糙", async () => {
  for (const reply of ["我不确定", "", "```", '{"done":"maybe"}']) {
    const chat: JudgeChat = async () => reply;
    assert.equal((await decideNextStep(chat, { goal: "x", caps: CAPS, steps: [], stepsLeft: 3 })).done, true);
  }
  const boom: JudgeChat = async () => { throw new Error("超时"); };
  assert.equal((await decideNextStep(boom, { goal: "x", caps: CAPS, steps: [], stepsLeft: 3 })).done, true,
    "判断炸了也不能把主人晾在循环里");
});

test("没步数了就别再问模型", async () => {
  let asked = 0;
  const chat: JudgeChat = async () => { asked++; return '{"done":false,"cap":"mcp:文件:list","task":"x"}'; };
  assert.equal((await decideNextStep(chat, { goal: "x", caps: CAPS, steps: [], stepsLeft: 0 })).done, true);
  assert.equal(asked, 0);
});

test("提示词里要摆出已经查过什么、还剩几步", async () => {
  const { chat, seen } = scripted(['{"done":true,"why":"够了"}']);
  await decideNextStep(chat, {
    goal: "找合同", caps: CAPS, stepsLeft: 2,
    steps: [{ capId: "mcp:文件:list", task: "列目录", ok: true, summary: "四十个文件" }],
  });
  assert.match(seen[0], /找合同/);
  assert.match(seen[0], /四十个文件/, "查过什么得让它看见，不然会重复查");
});

test("没查过东西时的摘要也要说人话", () => {
  assert.match(stepsDigest([]), /还没查过/);
});
