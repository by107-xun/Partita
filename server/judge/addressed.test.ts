import assert from "node:assert/strict";
import { test } from "node:test";
import { decideAddressedToMe } from "./listenJudge";

const fake = (reply: string) => async () => reply;
const boom = async () => { throw new Error("模型挂了"); };

test("★★★ 判断失败一律【放行】—— 漏掉主人一句话比多回一句废话严重", () => {
  return decideAddressedToMe(boom, { name: "小七", text: "帮我看看", recentCtx: "" })
    .then((r) => assert.equal(r, "YES"));
});

test("★ 三档各自认得出", async () => {
  assert.equal(await decideAddressedToMe(fake("NO"), { name: "小七", text: "喂？", recentCtx: "" }), "NO");
  assert.equal(await decideAddressedToMe(fake("YES"), { name: "小七", text: "帮我看看", recentCtx: "" }), "YES");
  assert.equal(await decideAddressedToMe(fake("WAIT"), { name: "小七", text: "我在想要不要", recentCtx: "" }), "WAIT");
});

test("★★ 模型吐了预期外的东西 → 放行（同失效方向）", async () => {
  for (const weird of ["", "好的", "嗯我觉得是", "不确定", "YE"]) {
    assert.equal(await decideAddressedToMe(fake(weird), { name: "小七", text: "在吗", recentCtx: "" }), "YES",
      `模型吐「${weird}」时应该放行`);
  }
});

test("⚠ 但「NO」出现在任何位置都会拦 —— 这是已知的宽松匹配", async () => {
  assert.equal(await decideAddressedToMe(fake("NOPE"), { name: "小七", text: "在吗", recentCtx: "" }), "NO");
});

test("★ WAIT 比 NO 先看 —— 小模型爱吐「WAIT，不是在跟你说」这种两头带的", async () => {
  assert.equal(await decideAddressedToMe(fake("WAIT，后面还没说完"), { name: "小七", text: "那个", recentCtx: "" }), "WAIT");
  assert.equal(await decideAddressedToMe(fake("NO WAIT"), { name: "小七", text: "那个", recentCtx: "" }), "WAIT");
});

test("★ 给不给上下文，走的是不同的 user 消息（对照实验要靠这个）", async () => {
  let seen = "";
  const spy = async (req: { user?: string }) => { seen = String(req.user || ""); return "YES"; };
  await decideAddressedToMe(spy, { name: "小七", text: "那个呢", recentCtx: "" });
  assert.equal(seen, "那个呢", "不给上下文时只发这一句");
  await decideAddressedToMe(spy, { name: "小七", text: "那个呢", recentCtx: "主人：帮我查下天气" });
  assert.ok(seen.includes("最近对话") && seen.includes("帮我查下天气"), "给上下文时要带上最近对话");
});

test("★ 提示词里三档都写了（改提示词时这条会提醒你别漏掉 WAIT）", async () => {
  let sys = "";
  const spy = async (req: { system?: string }) => { sys = String(req.system || ""); return "YES"; };
  await decideAddressedToMe(spy, { name: "小七", text: "在吗", recentCtx: "" });
  for (const k of ["YES", "NO", "WAIT"]) assert.ok(sys.includes(k), `提示词里应当有 ${k} 这一档`);
  assert.ok(sys.includes("只回 YES 或 NO 或 WAIT"), "收尾那句要跟着三档一起改");
});
