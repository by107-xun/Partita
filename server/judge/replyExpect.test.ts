import assert from "node:assert/strict";
import { test } from "node:test";
import { FOLLOW_UP_WINDOW, decideReplyExpect, followUpDelayMs } from "./replyExpectJudge";

const fake = (reply: string) => async () => reply;
const boom = async () => { throw new Error("模型挂了"); };

test("★★★ 判断失败一律 NONE —— 拿不准就【不追问】", () => {
  return decideReplyExpect(boom, { name: "小七", petLine: "那个报错解决了吗？" })
    .then((r) => assert.equal(r, "NONE"));
});

test("★ 空话不排追问", async () => {
  assert.equal(await decideReplyExpect(fake("WAIT"), { name: "小七", petLine: "   " }), "NONE");
});

test("★ 四档都认得出来", async () => {
  for (const lv of ["WAIT", "CURIOUS", "CASUAL", "NONE"] as const) {
    assert.equal(await decideReplyExpect(fake(lv), { name: "小七", petLine: "问一句" }), lv);
  }
});

test("★★ 模型吐预期外的东西 → NONE（同失效方向）", async () => {
  for (const weird of ["", "不确定", "嗯", "MAYBE"]) {
    assert.equal(await decideReplyExpect(fake(weird), { name: "小七", petLine: "问一句" }), "NONE",
      `吐「${weird}」时应该不追问`);
  }
});

test("★★★ NONE 返回 0 = 根本不排（主人定的：问完就放下）", () => {
  assert.equal(followUpDelayMs("NONE"), 0);
  assert.equal(followUpDelayMs("NONE", () => 0.999), 0, "随机数再大也是 0");
});

test("★★ 越想知道等得越短，四档不许交叠", () => {
  const hi = (lv: Parameters<typeof followUpDelayMs>[0]) => followUpDelayMs(lv, () => 1);
  const lo = (lv: Parameters<typeof followUpDelayMs>[0]) => followUpDelayMs(lv, () => 0);
  assert.ok(hi("WAIT") <= lo("CURIOUS"), `WAIT 上界 ${hi("WAIT")} 该 ≤ CURIOUS 下界 ${lo("CURIOUS")}`);
  assert.ok(hi("CURIOUS") <= lo("CASUAL"), `CURIOUS 上界 ${hi("CURIOUS")} 该 ≤ CASUAL 下界 ${lo("CASUAL")}`);
});

test("★ 档内是【随机】的 —— 别让它像个定时闹钟", () => {
  const a = followUpDelayMs("CURIOUS", () => 0);
  const b = followUpDelayMs("CURIOUS", () => 1);
  assert.ok(b > a, "随机数不同就该给出不同的延迟");
  assert.equal(a, FOLLOW_UP_WINDOW.CURIOUS[0]);
  assert.equal(b, FOLLOW_UP_WINDOW.CURIOUS[1]);
});
