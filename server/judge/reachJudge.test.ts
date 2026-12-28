import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "./JudgeChat";
import { judgeReach, parseReach, REACHABLE } from "./reachJudge";

const OFFER = { ask: "要我帮你查下琴房这周几点开门吗？", task: "上网查琴房开放时间，整理成文档", why: "阿木说周三去练琴" };

test("🧭 够不着：只放网上 / 微信 / 电脑三种，别人手里的不放", () => {
  assert.deepEqual([...REACHABLE].sort(), ["chat", "pc", "web"]);
  assert.equal(REACHABLE.has("people"), false);
});

test("🧭 解析：认得出四种；别的、坏 JSON 都是 null（调用方当够不着）", () => {
  assert.deepEqual(parseReach('{"src":"people","why":"琴房开门时间只有管理员知道"}'), { src: "people", why: "琴房开门时间只有管理员知道", who: "", q: "", whoQuote: "" });
  assert.equal(parseReach('```json\n{"src":"web","why":"公开资料"}\n```')?.src, "web");
  assert.equal(parseReach('{"src":"maybe"}'), null);
  assert.equal(parseReach("不是 JSON"), null);
});

test("🧭 判一下：问的是提议本身；模型出错 → null，不悄悄当成够得着", async () => {
  let seen = "";
  const chat: JudgeChat = async (req) => { seen = req.user; return '{"src":"people","why":"x"}'; };
  assert.equal((await judgeReach(chat, OFFER))?.src, "people");
  assert.match(seen, /琴房这周几点开门/);
  assert.match(seen, /阿木说周三去练琴/);
  const broken: JudgeChat = async () => { throw new Error("网断了"); };
  assert.equal(await judgeReach(broken, OFFER), null);
});

test("🧭 在别人手里：说得清问谁、问什么才带上；说不清两个都不要；别的来源不带", () => {
  const p = parseReach('{"src":"people","why":"只有管理员知道","who":"琴房管理员","q":"这周三几点开门"}');
  assert.deepEqual([p?.who, p?.q], ["琴房管理员", "这周三几点开门"]);
  assert.deepEqual([parseReach('{"src":"people","why":"x","who":"","q":"这周三几点开门"}')?.q], [""], "没说问谁 → 问什么也不要");
  assert.equal(parseReach('{"src":"people","why":"x","who":"一个非常非常非常长的称呼啊","q":"几点开门呀"}')?.who, "");
  assert.equal(parseReach('{"src":"web","why":"x","who":"阿木","q":"几点开门呀"}')?.who, "", "够得着的不用问人");
});

test("🧭 该问谁要有原话凭据：要信息的人不能当有信息的人；凭的那句对不上原话也不算（对话是编的）", async () => {
  const { whoGrounded } = await import("./reachJudge");
  const material = ["阿木：这些人你有认识的吗", "阿木：我明天上午才赶得回来", "阿木：得知道个签到码", "我（主人自己）：小周我认识，我问问他吧"];
  assert.equal(whoGrounded({ who: "阿木", whoQuote: "得知道个签到码" }, material), false, "他自己在要");
  assert.equal(whoGrounded({ who: "小周", whoQuote: "小周我认识，我问问他吧" }, material), true, "主人说了要去问他");
  assert.equal(whoGrounded({ who: "小周", whoQuote: "小周手里有签到码" }, material), false, "原话里没这句");
  assert.equal(whoGrounded({ who: "小周", whoQuote: "" }, material), false, "没给凭据");
  assert.equal(whoGrounded({ who: "小周", whoQuote: "小周我认识" }, []), false, "没有原话就不拟");
});

test("🧭 判一下：原话一起给模型看", async () => {
  let seen = "";
  const chat: JudgeChat = async (req) => { seen = req.user; return '{"src":"people","why":"x"}'; };
  await judgeReach(chat, OFFER, ["阿木：得知道个签到码"]);
  assert.match(seen, /原话/);
  assert.match(seen, /得知道个签到码/);
});
