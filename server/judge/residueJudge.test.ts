import assert from "node:assert/strict";
import { test } from "node:test";
import { RESIDUE_MIN_CONFIDENCE, RESIDUE_MIN_MS, makeResidueJudge, worthResidue } from "./residueJudge";

const NOW = Date.parse("2026-09-21T09:00:00.000Z");
const long = NOW - RESIDUE_MIN_MS - 1000;

test("★★ 待得够久、真换了件事 → 才值得问一句", () => {
  assert.equal(worthResidue("整理数据", "吃饭", long, NOW), true);
});

test("★★★ 刚起头就换走的不算「做到一半」—— 聊天里焦点几分钟一换是常事", () => {
  assert.equal(worthResidue("整理数据", "吃饭", NOW - 60_000, NOW), false);
  assert.equal(worthResidue("整理数据", "吃饭", 0, NOW), false, "压根没记起头时间");
});

test("★ 换了个说法不算换了件事", () => {
  assert.equal(worthResidue("整理数据", "继续整理数据", long, NOW), false);
  assert.equal(worthResidue("整理数据", "整理数据", long, NOW), false);
});

test("太短的焦点不像一件事", () => {
  assert.equal(worthResidue("忙", "吃饭", long, NOW), false);
  assert.equal(worthResidue("", "吃饭", long, NOW), false);
});

test("★ 焦点被清空也算换走 —— 那正是「他不在这件事上了」", () => {
  assert.equal(worthResidue("整理数据", "", long, NOW), true);
});

const picker = (best: string, confidence: number | null) =>
  (async () => ({ best, p: null, confidence, from: confidence === null ? "text" : "logprobs", mass: 1 })) as never;

test("★★★ 只有【搁下了】才记 —— 看不出来一律不记", async () => {
  assert.equal((await makeResidueJudge(picker("LEFT", 0.9))("整理数据", "先去吃饭")).leftUnfinished, true);
  assert.equal((await makeResidueJudge(picker("DONE", 0.9))("整理数据", "弄完了")).leftUnfinished, false);
  assert.equal((await makeResidueJudge(picker("UNKNOWN", 0.4))("整理数据", "嗯")).leftUnfinished, false);
});

test("★★ 三选而不是二选：逼它在做完/搁下里二选一，看不出来时只能瞎猜", async () => {
  const r = await makeResidueJudge(picker("UNKNOWN", 0.55))("在听歌", "今天天气不错");
  assert.equal(r.leftUnfinished, false);
  assert.match(r.why, /UNKNOWN/);
});

test("★ 把握带出来 —— 它决定提的时候什么口气", async () => {
  assert.equal((await makeResidueJudge(picker("LEFT", 0.62))("整理数据", "先去吃饭")).confidence, 0.62);
  assert.equal((await makeResidueJudge(picker("LEFT", null))("整理数据", "先去吃饭")).confidence, null,
    "不知道就是 null，绝不用 1 顶替");
});

test("★★ 判挂了 → 不记，绝不把这一轮对话带崩", async () => {
  const boom = (async () => { throw new Error("ollama 没应"); }) as never;
  const r = await makeResidueJudge(boom)("整理数据", "先去吃饭");
  assert.equal(r.leftUnfinished, false);
  assert.match(r.why, /判残留出错/);
});

test("★★★ 判了 LEFT 但把握不够 → 还是不记", async () => {
  for (const c of [0.51, 0.69, 0.72, 0.87]) {
    const r = await makeResidueJudge(picker("LEFT", c))("整理数据", "随便一句");
    assert.equal(r.leftUnfinished, false, String(c));
    assert.match(r.why, /宁可漏/);
  }
  assert.equal((await makeResidueJudge(picker("LEFT", RESIDUE_MIN_CONFIDENCE))("整理数据", "先去吃饭")).leftUnfinished, true);
});

test("★★ 这是 §10.3 唯一能用的那个方向：低把握→迟疑，不是高把握→当它对", async () => {
  const r = await makeResidueJudge(picker("DONE", 0.99))("整理数据", "弄完了");
  assert.equal(r.leftUnfinished, false, "DONE 再有把握也只是不记，不会反过来变成记");
});

test("★ 拿不到把握（没走本机）→ 丢，别蒙着记", async () => {
  const r = await makeResidueJudge(picker("LEFT", null))("整理数据", "先去吃饭");
  assert.equal(r.leftUnfinished, false);
  assert.match(r.why, /拿不准就丢/);
});
