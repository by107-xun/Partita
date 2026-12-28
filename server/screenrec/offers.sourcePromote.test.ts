import test from "node:test";
import assert from "node:assert/strict";
import { isScreenshotLikeSource, shouldPromoteOfferSource } from "./offers";
import { OFFER_WORTH_SYSTEM, offerWorthUser } from "../goals/offerWorth";

test("🔍 来源校正：转发聊天截图先落盘占了接收人来源，一手私聊原文到达时应自动升级来源为一手发信人", () => {
  assert.equal(
    isScreenshotLikeSource("微信·林同学", "我（主人自己）发了图片：[图片] 图上的字：「下午找张老师代签报清单交财务处」"),
    true,
  );
  assert.equal(
    shouldPromoteOfferSource(
      {
        source: "微信·林同学",
        text: "找张老师代签报清单交财务处（[图片] 图上的字）",
      },
      {
        source: "微信·赵老师",
        quote: "赵老师：下午在东楼不，把报销单找张老师代签下交财务处",
      },
    ),
    true,
  );

  assert.equal(
    shouldPromoteOfferSource(
      {
        source: "微信·林同学",
        text: "你拿上去找张老师代签交财务处",
      },
      {
        source: "微信·赵老师",
        quote: "赵老师：下午在东楼不，你拿上去找张老师代签交财务处",
      },
    ),
    true,
  );

  assert.equal(
    shouldPromoteOfferSource(
      { source: "手机截图", text: "明天下午三点前提交实验报告" },
      { source: "微信·王助教", quote: "王助教：明天下午三点前提交实验报告" },
    ),
    true,
  );
});

test("🛡 来源保护：一手发信人自己的聊天、或新来反而是截图/群聊转述时，绝不误改原有来源", () => {
  assert.equal(
    shouldPromoteOfferSource(
      { source: "微信·赵老师", text: "赵老师：下午找张老师代签报销单" },
      { source: "微信·林同学", quote: "我（主人自己）发了图片：[图片] 图上的字：「下午找张老师代签报清单」" },
    ),
    false,
  );

  assert.equal(
    shouldPromoteOfferSource(
      { source: "微信·赵老师", text: "赵老师：下午找张老师代签" },
      { source: "微信·赵老师", quote: "赵老师：顺便交财务处" },
    ),
    false,
  );

  assert.equal(
    shouldPromoteOfferSource(
      { source: "微信·赵老师", text: "赵老师：下周二提交方案" },
      { source: "微信群「青石项目组」", quote: "陈同学：听说下周二提交方案" },
    ),
    false,
  );
});

test("👁 强模型复核摘掉眼罩：offerWorthUser 完整附带触发原话、原始上下文与关联待办供防跨题拉郎配核验", () => {
  const prompt = offerWorthUser({
    from: "微信·陈同学",
    ask: "要我帮你拟一句问李同学的话吗？",
    task: "【只拟不发】问李同学前面没领的资料还能补领吗",
    why: "挂着的事要用「青石实务汇报」：确认是否还能领到资料",
    goal: "青石实务汇报：PPT已发群（下周截止）",
    quote: "我听李同学说好早就开始送了，你才开始领吗，前面的还领得到吗",
    context: [
      "陈同学：我听李同学说好早就开始送了，你才开始领吗，前面的还领得到吗",
      "我（主人自己）：平台十五连送免费游戏今天是第二个，第一个领不到了",
    ],
  });

  assert.ok(prompt.includes("声称关联的挂着待办：青石实务汇报"));
  assert.ok(prompt.includes("触发原话：我听李同学说好早就开始送了"));
  assert.ok(prompt.includes("原始上下文"));
  assert.ok(prompt.includes("免费游戏"));
  assert.ok(OFFER_WORTH_SYSTEM.includes("跨题拉郎配"));
});
