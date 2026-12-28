import assert from "node:assert/strict";
import { test } from "node:test";
import { unifyNames, validAlias } from "./nameUnify";

const NAMES = ["志远", "陈志远"];

test("★★ 同音写法并回去：名 + 全名", () => {
  const r = unifyNames("小刘和智远师弟负责统计，陈治远你和师姐沟通一下", NAMES);
  assert.equal(r.text, "小刘和志远师弟负责统计，陈志远你和师姐沟通一下");
  assert.deepEqual(r.hits.map((h) => `${h.from}→${h.to}`), ["智远→志远", "陈治远→陈志远"]);
  assert.ok(r.hits.every((h) => h.sure));
});

test("★★★ 同音的常用词不许换：没有「在叫人」的迹象就不动", () => {
  const s = "这边人手不够需要支援，他报了志愿者，呃终于做完了";
  assert.equal(unifyNames(s, NAMES).text, s);
});

test("「在叫人」的迹象：前面和/跟/让，后面师弟/这边/负责", () => {
  assert.equal(unifyNames("跟智远一起做", NAMES).text, "跟志远一起做");
  assert.equal(unifyNames("然后智远这边跟着我做", NAMES).text, "然后志远这边跟着我做");
  assert.equal(unifyNames("回头治远负责检验", NAMES).text, "回头志远负责检验");
});

test("★★ 弱迹象（前后是「你」「去做」）：也换，但标不确定 —— 名字被听成同音常用词时靠它捞回来", () => {
  const r = unifyNames("这个事情呃支援你跟师姐后面再做", NAMES);
  assert.equal(r.text, "这个事情呃志远你跟师姐后面再做");
  assert.deepEqual(r.hits.map((h) => h.sure), [false]);
  assert.equal(unifyNames("让师姐带支援去做", NAMES).hits[0]?.sure, false);
});

test("本来就写对的不算一次替换；名字表是空的不动", () => {
  assert.deepEqual(unifyNames("和志远师弟", NAMES).hits, []);
  assert.equal(unifyNames("和智远师弟", []).text, "和智远师弟");
  assert.equal(unifyNames("", NAMES).text, "");
});

test("全名里的名不会被再换一遍", () => {
  const r = unifyNames("陈治远你和师姐", NAMES);
  assert.equal(r.text, "陈志远你和师姐");
  assert.equal(r.hits.length, 1);
});

test("语气词不算迹象：「呃支援到了」不动", () => {
  assert.equal(unifyNames("呃支援到了", NAMES).text, "呃支援到了");
});

const TABLE = [{ alias: "陈志远" }, { alias: "志远" }, { alias: "205" }, { alias: "ab205" }];

test("★★ 数字称呼：「二零五 / 两零五 / 幺」这类中文数字和 205 是一回事，但要看前后文", () => {
  assert.equal(unifyNames("二零五你和师姐沟通一下", TABLE).text, "205你和师姐沟通一下");
  assert.equal(unifyNames("两零五这边负责统计", TABLE).text, "205这边负责统计");
  assert.equal(unifyNames("会议室在二零五，翻到二零五页", TABLE).text, "会议室在二零五，翻到二零五页");
});

test("★ 数字只认完整的一串：「2051」里不认「205」", () => {
  assert.equal(unifyNames("和2051一起", TABLE).text, "和2051一起");
});

test("★★ 字母+数字的称呼：不分大小写、跳过空格，不用看前后文", () => {
  const r = unifyNames("然后AB 二零五把表发一下", TABLE);
  assert.equal(r.text, "然后ab205把表发一下");
  assert.equal(r.hits[0].from, "AB 二零五");
});

test("手动指定要不要看前后文：三个字的绰号也可以设成要看", () => {
  const t = [{ alias: "小胖子", strict: true }];
  assert.equal(unifyNames("这个小胖子真可爱", t).text, "这个小胖子真可爱");
  assert.equal(unifyNames("跟晓胖子说一下", t).text, "跟小胖子说一下");
  assert.equal(unifyNames("那个晓胖子真可爱", t).text, "那个晓胖子真可爱", "要看前后文、又没有迹象 → 不动");
});

test("称呼表里的不合法写法直接忽略", () => {
  assert.ok(validAlias("ab205") && validAlias("王小明") && validAlias("205"));
  assert.ok(!validAlias("a") && !validAlias("太长太长太长太长太长太长太长") && !validAlias("小明!"));
  assert.equal(unifyNames("和智远师弟", [{ alias: "!" }, "志远"]).text, "和志远师弟");
});

test("原文本来就是表里某一种写法：不动（表里同时有「205」和「二零五」）", () => {
  const r = unifyNames("二零五你和师姐沟通", [{ alias: "205" }, { alias: "二零五" }]);
  assert.equal(r.text, "二零五你和师姐沟通");
  assert.deepEqual(r.hits, []);
  assert.equal(unifyNames("两零五你和师姐", [{ alias: "205" }, { alias: "二零五" }]).hits.length, 1, "别的写法照样换");
});

test("★★ 别人的名字：几种写法统一成他的名字（to）；原文已经是他名字的不动", () => {
  const t = [{ alias: "志远" }, { alias: "得明", to: "德明" }, { alias: "德明", to: "德明" }];
  const r = unifyNames("然后德鸣师兄和得明这边，德明你看一下", t);
  assert.equal(r.text, "然后德明师兄和德明这边，德明你看一下");
  assert.deepEqual(r.hits.map((h) => `${h.from}→${h.to}`), ["德鸣→德明", "得明→德明"]);
});

test("★ 后面跟着「部门 / 小组 / 中心…」的是名词，不是人名 —— 前面有「给」也不换（2026-10-02 麦克风那路撞到）", () => {
  assert.equal(unifyNames("这件事交给支援部门", NAMES).text, "这件事交给支援部门");
  assert.equal(unifyNames("让志愿者小组去", NAMES).text, "让志愿者小组去");
  assert.equal(unifyNames("这件事交给智远", NAMES).text, "这件事交给志远", "真叫人的照样换");
});

test("★ 代词紧挨在前面（「你 / 他 + 常用词 + 来了 / 去做」）是副词的位置：只有弱迹象不换；强迹象照换", () => {
  assert.equal(unifyNames("你支援来了", NAMES).text, "你支援来了");
  assert.equal(unifyNames("他支援去做了", NAMES).text, "他支援去做了");
  assert.equal(unifyNames("我支援去做", NAMES).text, "我支援去做");
  assert.equal(unifyNames("支援你跟师姐后面再做", NAMES).text, "志远你跟师姐后面再做");
  assert.equal(unifyNames("让支援去做", NAMES).text, "让志远去做");
});

test("★ 中文人名含数字同音字（如「陈毅」听成「陈一」）：在人名语境下校准，普通词不误伤", () => {
  const t = [{ alias: "陈毅", to: "陈毅", strict: true }];
  assert.equal(unifyNames("打算六点再交陈一的活", t).text, "打算六点再交陈毅的活");
  assert.equal(unifyNames("提到陈一交代的任务已经做完", t).text, "提到陈毅交代的任务已经做完");
  assert.equal(unifyNames("把陈一那个文件发出去", t).text, "把陈毅那个文件发出去");
  assert.equal(unifyNames("某人陈一根筋到底", t).text, "某人陈一根筋到底", "无称呼语境绝不误改");
});
