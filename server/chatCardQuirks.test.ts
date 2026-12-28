import assert from "node:assert/strict";
import { test } from "node:test";
import { cardSystem, peerAskedSinceOwner, peerQuirks, scrubToneItems, stripPeerQuirks } from "./chatCard";
import { replyPrompt } from "./wechat/replySuggest";
import { WX_TYPE, type WxMessage } from "./wechat/pullClient";

const T0 = 1_790_000_000;
let n = 0;
const m = (self: boolean, i: number, content: string, type: number = WX_TYPE.TEXT): WxMessage =>
  ({ id: `q:${++n}`, sender: self ? "me" : "wxid_b", name: self ? "我" : "阿青", ts: T0 + i * 60, type, content, self });

const CHAT: WxMessage[] = [
  m(false, 1, "绝绝子，这游戏太好玩了"), m(true, 2, "确实不错"),
  m(false, 3, "绝绝子！你周末来吗"), m(true, 4, "来，晚上八点"),
  m(false, 5, "绝绝子"), m(true, 6, "哈哈行"),
  m(false, 7, "那就说好了，绝绝子"), m(true, 8, "嗯 到时候喊我"),
  m(true, 9, "我先去吃饭"), m(true, 10, "回来再说"),
];

test("🗣 对方的口癖：他反复单独说、主人一次没说过才算；好的/收到这种通用的不算；主人样本太少不判", () => {
  assert.deepEqual(peerQuirks(CHAT), ["绝绝子"]);
  const generic = [...CHAT, m(false, 11, "好的"), m(false, 12, "好的"), m(false, 13, "好的")];
  assert.ok(!peerQuirks(generic).includes("好的"), "通用应答不算口癖");
  assert.deepEqual(peerQuirks(CHAT.filter((x) => !x.self).concat(m(true, 20, "嗯"))), [], "主人只说了一句，不判");
  const ownerToo = [...CHAT, m(true, 30, "绝绝子")];
  assert.deepEqual(peerQuirks(ownerToo), [], "主人自己也说过就不是对方专属");
});

test("🗣 措辞栏只留主人自己的口气：点名主人没说过的词 / 写进对方口癖的扔；附的原话不是主人的就去掉", () => {
  const items = [
    { text: "开头爱用「绝绝子」，句子短" },
    { text: "常用绝绝子起头" },
    { text: "回得短，爱用「哈哈」收尾" },
    { text: "不怎么用标点", quote: "那就说好了，绝绝子" },
  ];
  assert.deepEqual(scrubToneItems(items, CHAT), [
    { text: "回得短，爱用「哈哈」收尾" },
    { text: "不怎么用标点" },
  ]);
  assert.deepEqual(scrubToneItems(items, []), items, "没聊天材料：原样不动（不凭空删）");
});

test("🗣 拟稿剥掉对方口癖：整段 / 开头粘着都剥；剥空了那一种就不要；没口癖原样", () => {
  assert.deepEqual(stripPeerQuirks(["绝绝子，是的周六", "绝绝子我也想去", "绝绝子！", "好的"], ["绝绝子"]), ["是的周六", "我也想去", "好的"]);
  assert.deepEqual(stripPeerQuirks(["这家绝绝子好吃"], ["绝绝子"]), ["这家绝绝子好吃"], "句中当形容词用的不动（只剥整段和开头）");
  assert.deepEqual(stripPeerQuirks(["行"], []), ["行"]);
});

test("🔎 对方在主人最后一次说话之后没再问 → 不查；问了新问题 → 查", () => {
  const answered = [m(false, 1, "双十一是几号开始啊？"), m(true, 2, "昨天晚上八点就开始了"), m(false, 3, "原来如此，我看到好多打折的")];
  assert.equal(peerAskedSinceOwner(answered), false, "主人答过了，对方只是感叹");
  const followUp = [...answered, m(false, 4, "那今晚还有吗？")];
  assert.equal(peerAskedSinceOwner(followUp), true, "对方又追问");
  assert.equal(peerAskedSinceOwner([m(false, 1, "你明天几点到")]), true, "主人还没开口，对方问了");
  assert.equal(peerAskedSinceOwner([m(true, 1, "几点到？")]), false, "最后是主人自己问的");
});

test("🗣🔎 提示词：出卡只按「我」的话写措辞；拟稿写明不抄对方口癖、不复查已答的事、不复读", () => {
  assert.match(cardSystem("朋友", "阿青"), /只根据「我」发的那些话总结/);
  const p = replyPrompt({ who: "阿青", relation: "朋友", recent: ["阿青：绝绝子"], mine: ["确实不错"], tone: ["回得短"], peerQuirks: ["绝绝子"] });
  assert.match(p, /主人自己跟阿青说话的口气（只描述主人）/);
  assert.match(p, /阿青自己的口头禅（主人从没这么说过）：「绝绝子」/);
  assert.match(p, /对方自己常说的口头禅，即使出现在上面的对话里，也绝不能套进主人的回复/);
  assert.match(p, /lookups 必须是 \[\]/);
  assert.match(p, /对方没再追问就别复读/);
});

test("🗣 升级口癖识别：抓英文口癖/句尾特色语气词/专属表情/称呼，不误伤技术词与通用助词", () => {
  const msgs: WxMessage[] = [
    m(false, 1, "omg 真的吗喵😭 Python 报错了"),
    m(false, 2, "OMG 我刚下班喵😭 Python 装好了"),
    m(false, 3, "omg 太离谱了喵😭 Python 又崩了"),
    m(false, 4, "大爷，快帮我看看[捂脸]"),
    m(false, 5, "大爷你到哪了[捂脸]"),
    m(false, 6, "大爷救命[捂脸]"),
    m(true, 10, "我看看报错截图"),
    m(true, 11, "先重启一下终端"),
    m(true, 12, "依赖版本不对"),
    m(true, 13, "行，一会儿发你"),
    m(true, 14, "改完了你再跑一遍"),
  ];
  const q = peerQuirks(msgs);
  assert.ok(q.includes("omg"), `应抓到英文口癖 omg：${JSON.stringify(q)}`);
  assert.ok(q.includes("…喵"), `应抓到句尾语气词 …喵：${JSON.stringify(q)}`);
  assert.ok(q.includes("😭"), `应抓到对方专属 emoji：${JSON.stringify(q)}`);
  assert.ok(q.includes("[捂脸]"), `应抓到微信表情 [捂脸]：${JSON.stringify(q)}`);
  assert.ok(!q.includes("捂脸"), `微信表情 [捂脸] 不应重复拆成裸词「捂脸」：${JSON.stringify(q)}`);
  assert.ok(q.includes("大爷"), `应抓到对方开头称呼 大爷：${JSON.stringify(q)}`);
  assert.ok(!q.some((x) => /python/i.test(x)), `绝不把正经技术词 Python 当成口癖：${JSON.stringify(q)}`);
  assert.ok(!q.includes("…了"), "通用助词「了」不算口癖");

  assert.deepEqual(
    stripPeerQuirks(["OMG 签过了喵！😭", "好的[捂脸]", "签过了喵", "喵"], ["omg", "…喵", "😭", "[捂脸]"]),
    ["签过了！", "好的", "签过了", "喵"],
  );
});

test("🗣 措辞栏加固：无条件拦「像他/照他/跟着接」、放宽长引号核对、兼容斜杠简写、无主人样本时不裸放", () => {
  const msgs: WxMessage[] = [
    m(false, 1, "大爷，明天可能要带电脑过来"),
    m(false, 2, "大爷你查到哪里了方便说吗"),
    m(true, 3, "师姐好，打扰了，明早我把文件发你"),
    m(true, 4, "收到"),
  ];
  const items = [
    { text: "用短句、带表情，像他实际说的「好哦好哦」这种" },
    { text: "照他实际的短句节奏来，他叫你大爷你可以顺着叫回去" },
    { text: "你称呼他「大爷」，比如「大爷你查到哪里了方便说吗」" },
    { text: "你叫他「师姐」，开头常是「师姐好」「打扰了/打扰啦」" },
  ];
  assert.deepEqual(
    scrubToneItems(items, []).map((x) => x.text),
    [
      "你称呼他「大爷」，比如「大爷你查到哪里了方便说吗」",
      "你叫他「师姐」，开头常是「师姐好」「打扰了/打扰啦」",
    ],
  );
  assert.deepEqual(
    scrubToneItems(items, msgs, { requireOwn: true }).map((x) => x.text),
    ["你叫他「师姐」，开头常是「师姐好」「打扰了/打扰啦」"],
  );
  assert.deepEqual(
    scrubToneItems([{ text: "语气很随意" }], [m(false, 1, "在吗")], { requireOwn: true }),
    [],
  );
});
