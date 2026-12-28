import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type CrossChatTask,
  formatCrossChatBlock,
  misattributedCrossChatRecipient,
  pickCrossChatHints,
  privateChatPartner,
  sharesCrossChatTopic,
} from "./crossChatContext";

test("🔗 跨群主题匹配：同时识别中文实义词与英文项目缩写，忽略泛词与文件后缀", () => {
  assert.equal(sharesCrossChatTopic("醒了之后把 PROJECTX 的结果发过去", "把 PROJECTX 分析结果发给老周"), true);
  assert.equal(sharesCrossChatTopic("晚点把星图汇总表交过去", "周五前把星图汇总表发给王老师"), true);
  assert.equal(sharesCrossChatTopic("好的 ok 明天把结果发过去", "ok 明天把另一个结果发给老周"), false, "仅泛词与 ok 不算跨群同主题");
  assert.equal(sharesCrossChatTopic("发你一个 pdf", "帮我看下这份 pdf"), false, "文件后缀不算同主题");
  assert.equal(privateChatPartner("微信·小陈"), "小陈");
  assert.equal(privateChatPartner("微信·小陈-25级"), "小陈");
  assert.equal(privateChatPartner("飞书·小陈-研发"), "小陈");
  assert.equal(privateChatPartner("微信群「星图项目群」"), "");
  assert.equal(privateChatPartner("飞书群「星图项目群」"), "");
});

test("🛡️ 跨群省略对象误归属护栏：拦截「和乙聊起甲要的结果→错写成发给乙」，放行明确发给乙或乙主动要的", () => {
  const pool: CrossChatTask[] = [
    { what: "把 PROJECTX 分析结果发给老周", source: "微信·老周", quote: "老周：PROJECTX 结果跑完发我一下" },
    { what: "周五前交报销清单", source: "微信群「课题组」" },
  ];
  const chatWithChen = [
    "小陈：你昨晚熬那么晚现在困不困",
    "我（主人自己）：我将睡一觉，然后醒了之后把 PROJECTX 的结果发过去",
  ];

  const hints = pickCrossChatHints(chatWithChen.join("\n"), "微信·小陈", pool);
  assert.equal(hints.length, 1);
  assert.equal(hints[0].source, "微信·老周");
  assert.match(formatCrossChatBlock(hints), /微信·老周/);

  const hit = misattributedCrossChatRecipient(
    "把 PROJECTX 结果发给小陈",
    "我（主人自己）：我将睡一觉，然后醒了之后把 PROJECTX 的结果发过去",
    "微信·小陈",
    hints,
    chatWithChen,
  );
  assert.ok(hit, "必须拦截把省略对象错写成当前私聊对象");
  assert.equal(hit?.source, "微信·老周");

  assert.equal(
    misattributedCrossChatRecipient(
      "把 PROJECTX 结果发给老周",
      "我（主人自己）：我将睡一觉，然后醒了之后把 PROJECTX 的结果发过去",
      "微信·小陈",
      hints,
      chatWithChen,
    ),
    null,
  );

  assert.equal(
    misattributedCrossChatRecipient(
      "把 PROJECTX 结果发给小陈",
      "我（主人自己）：睡醒之后把 PROJECTX 结果发给你",
      "微信·小陈",
      hints,
      ["我（主人自己）：睡醒之后把 PROJECTX 结果发给你"],
    ),
    null,
  );

  const chenAsked = [
    "小陈：你跑完 PROJECTX 也发我一份看看吧",
    "我（主人自己）：好，我睡醒把 PROJECTX 结果发过去",
  ];
  assert.equal(
    misattributedCrossChatRecipient(
      "把 PROJECTX 结果发给小陈",
      "我（主人自己）：好，我睡醒把 PROJECTX 结果发过去",
      "微信·小陈",
      hints,
      chenAsked,
    ),
    null,
  );
});
