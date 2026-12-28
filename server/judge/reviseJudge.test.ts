import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "./JudgeChat";
import { decideRevise } from "./reviseJudge";

const say = (out: string): JudgeChat => async () => out;
const boom = (): JudgeChat => async () => { throw new Error("判断器崩了"); };
const ask = { asked: "我得写 agent_test 里的 a.exe，行吗？", said: "" };

test("★ 三档各自认得出来", async () => {
  assert.equal(await decideRevise(say('{"do":"reject"}'), ask), "reject");
  assert.equal(await decideRevise(say('{"do":"revise"}'), ask), "revise");
  assert.equal(await decideRevise(say('{"do":"unrelated"}'), ask), "unrelated");
});

test("★★★ 判不出来一律 unrelated —— 那是最保守的一档", async () => {
  assert.equal(await decideRevise(say('{"do":"allow"}'), ask), "unrelated", "模型编个表外的词也不许当放行");
  assert.equal(await decideRevise(say("好啊"), ask), "unrelated", "不是 JSON");
  assert.equal(await decideRevise(say(""), ask), "unrelated");
  assert.equal(await decideRevise(say('{"do":"reject"} 另外…'), ask), "unrelated", "JSON 后面粘东西 → 解析失败");
});

test("★★ 判断器崩了也不许放行、也不许误杀", async () => {
  assert.equal(await decideRevise(boom(), ask), "unrelated");
});

test("★★ 要 JSON 就得在解码层堵 —— 这个判断器得带 json 标记", async () => {
  let seen: Record<string, unknown> | null = null;
  const spy: JudgeChat = async (req) => { seen = req as unknown as Record<string, unknown>; return '{"do":"reject"}'; };
  await decideRevise(spy, ask);
  assert.equal(seen!.json, true);
  assert.equal(seen!.temperature, 0);
});
