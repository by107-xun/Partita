import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat, JudgeRequest } from "./JudgeChat";
import { decideFollowUp } from "./followUpJudge";

const say = (out: string): JudgeChat => async () => out;
const boom = (): JudgeChat => async () => { throw new Error("判断器崩了"); };
const one = [{ goal: "在 E:\\agent_test 里建 seam1.txt 写一行 ok", place: "E:\\agent_test" }];
const two = [...one, { goal: "把 7zip 下到 D:\\下载", place: "D:\\下载" }];

test("★ 改手上那件 → 认得出改的是【哪一件】", async () => {
  assert.deepEqual(
    await decideFollowUp(say('{"do":"revise","job":2}'), { jobs: two, said: "不对，下 64 位的" }),
    { kind: "revise", job: 1 },
  );
  assert.deepEqual(
    await decideFollowUp(say('{"do":"revise","job":1}'), { jobs: one, said: "换成hello吧" }),
    { kind: "revise", job: 0 },
  );
});

test("★★★ 那一句：另起一件 → another，照常派出去", async () => {
  assert.deepEqual(
    await decideFollowUp(say('{"do":"another"}'), {
      jobs: one, said: "在 E 盘那个 agent_test 文件夹里建两个文件 seam3.txt 和 seam4.txt，都写一行 ok",
    }),
    { kind: "another" },
  );
});

test("★★ 拿不准一律 another —— 判错 revise 会把他正在跑的活停掉", async () => {
  const s = { jobs: two, said: "嗯" };
  assert.deepEqual(await decideFollowUp(say("好啊"), s), { kind: "another" }, "不是 JSON");
  assert.deepEqual(await decideFollowUp(say(""), s), { kind: "another" });
  assert.deepEqual(await decideFollowUp(say('{"do":"cancel"}'), s), { kind: "another" }, "表外的词");
  assert.deepEqual(await decideFollowUp(boom(), s), { kind: "another" }, "判断器崩了");
});

test("★★ 说是改、却没说改哪件：一件在办就是它；好几件就别猜", async () => {
  assert.deepEqual(await decideFollowUp(say('{"do":"revise"}'), { jobs: one, said: "名字改一下" }), { kind: "revise", job: 0 });
  assert.deepEqual(await decideFollowUp(say('{"do":"revise"}'), { jobs: two, said: "名字改一下" }), { kind: "another" });
  assert.deepEqual(await decideFollowUp(say('{"do":"revise","job":9}'), { jobs: two, said: "x" }), { kind: "another" }, "编号越界");
});

test("手上没活 → 不问模型，直接当另一件", async () => {
  let asked = false;
  const spy: JudgeChat = async () => { asked = true; return '{"do":"revise","job":1}'; };
  assert.deepEqual(await decideFollowUp(spy, { jobs: [], said: "x" }), { kind: "another" });
  assert.equal(asked, false);
});

test("★ 判断器看得见每一件【在哪儿】，而且要 JSON、温度 0", async () => {
  let seen: JudgeRequest | null = null;
  const spy: JudgeChat = async (req) => { seen = req; return '{"do":"another"}'; };
  await decideFollowUp(spy, { jobs: two, said: "顺便把 b.txt 也建了" });
  const req = seen as unknown as JudgeRequest;
  assert.ok(req.user.includes("E:\\agent_test") && req.user.includes("D:\\下载"), "两件都得带上地方");
  assert.ok(req.user.includes("顺便把 b.txt 也建了"));
  assert.equal(req.json, true);
  assert.equal(req.temperature, 0);
});
