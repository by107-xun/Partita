import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FACT_NOTE_HEAD, FACT_RECALL_WINDOW_MS, FACT_WINDOW_MS, MAX_FACTS, TOUCH_WINDOW_MS, clearFactsForTest, didAny, didTouchAnything,
  agoWords, factSelfNote, windowWords, gateProactiveLine, selfGistIsBacked, looksLikeEmptyPromise, looksLikePlannedAction, recentFacts, recordFact,
  shouldInjectFacts, touchingFacts, usedExternalThisTurn,
} from "./factLedger";

function fresh(): void { clearFactsForTest(); }

test("记下来的事读得回来", () => {
  fresh();
  recordFact("file_write", "桌面 8.30.md（12 字节）");
  const rs = recentFacts();
  assert.equal(rs.length, 1);
  assert.equal(rs[0].kind, "file_write");
});

test("★ 一件事都没发生时，那句话也要出 —— 它最容易在这种时候编", () => {
  fresh();
  const note = factSelfNote();
  assert.match(note, /什么都还没动手做/);
  assert.match(note, /那是我编的/, "光说做了什么不够，得堵住「顺口编一件没做过的」");
});

test("★ 必须有兜底那句 —— 没有它，它只是多知道做过什么，照样能编", () => {
  fresh();
  recordFact("file_write", "桌面 a.md");
  const note = factSelfNote();
  assert.match(note, /a\.md/);
  assert.match(note, /除此之外/);
  assert.match(note, /没装过任何东西/);
});

test("★ 写成它自己的心里话，不是系统公告 —— system 压不过 assistant", () => {
  fresh();
  recordFact("file_write", "桌面 a.md");
  const note = factSelfNote();
  assert.ok(note.startsWith("（"), "要用「（……）」这种内心独白的形式，这仓本来就有");
  assert.match(note, /我/);
  assert.doesNotMatch(note, /【系统】|系统提示|你刚才执行了/, "写成系统通知就又变回一条压不过 assistant 的注入了");
});

test("没办成的事要标出来，不能混进「做过的」里", () => {
  fresh();
  recordFact("work_failed", "装 Hermes", false);
  assert.match(factSelfNote(), /（没成）/);
});

test("★ 太久以前的不算「刚才」", () => {
  fresh();
  const now = Date.now();
  recordFact("file_write", "很久以前那个", true, now - FACT_WINDOW_MS - 1000);
  assert.equal(recentFacts(FACT_WINDOW_MS, now).length, 0);
  assert.match(factSelfNote(FACT_WINDOW_MS, now), /什么都还没动手做/);
});

test("★★★ 「我什么都没做过」必须说清是【多久以内】—— 没说范围就是一句假话", () => {
  fresh();
  const note = factSelfNote(FACT_WINDOW_MS);
  assert.match(note, /这 2 个小时里/);
  assert.doesNotMatch(note, /到这会儿为止/, "不带范围的那种说法不许再出现");
  assert.match(note, /不在这张清单上/, "还得补一句：再早的事不在清单上 ≠ 没做");
});

test("★★ 翻两天往事的那一处，看账也得看两天 —— 往事比账长，就会推出假的「还没做」", () => {
  fresh();
  const now = Date.now();
  recordFact("work_done", "自己动手（建 seam1.txt 和 seam2.txt）", true, now - 10 * 3600_000);
  assert.match(factSelfNote(FACT_WINDOW_MS, now), /什么都还没动手做/, "两小时的账里确实没有它");
  const wide = factSelfNote(FACT_RECALL_WINDOW_MS, now);
  assert.match(wide, /seam1/, "两天的账里得看得见它");
  assert.match(wide, /10 小时前/, "而且带着多久以前，别被当成刚办的");
  assert.match(wide, /这 2 天里/);
});

test("windowWords：说人话", () => {
  assert.equal(windowWords(30 * 60_000), "30 分钟");
  assert.equal(windowWords(FACT_WINDOW_MS), "2 个小时");
  assert.equal(windowWords(FACT_RECALL_WINDOW_MS), "2 天");
});

test("不无限长 —— 事实层是「刚才发生了什么」，不是档案馆", () => {
  fresh();
  for (let i = 0; i < MAX_FACTS + 20; i++) recordFact("file_write", `第${i}个`);
  assert.equal(recentFacts().length, MAX_FACTS);
});

test("didAny 能回答「我到底装没装」", () => {
  fresh();
  assert.equal(didAny("install"), false);
  recordFact("install", "Gemini CLI");
  assert.equal(didAny("install"), true);
});

test("★ 装砸了不算装过 —— 「没成」不能顶「做过」", () => {
  fresh();
  recordFact("install", "Gemini CLI", false);
  assert.equal(didAny("install"), false, "它最爱干的就是拿一次失败的尝试当成办成了");
});

test("刚发生过事就塞", () => {
  fresh();
  recordFact("file_write", "a.md");
  assert.equal(shouldInjectFacts("今天天气不错"), true);
});

test("★ 什么都没发生 + 主人在问结果 → 也要塞（这时候最该塞）", () => {
  fresh();
  for (const t of ["做好了吗", "弄好了吗", "好了没", "怎么样了", "文件在哪", "你刚才干了什么"]) {
    assert.equal(shouldInjectFacts(t), true, t);
  }
});

test("什么都没发生、也没人问 → 别塞，省得它复读那份清单", () => {
  fresh();
  assert.equal(shouldInjectFacts("今天好累啊"), false);
  assert.equal(shouldInjectFacts(""), false);
});

test("★★ 后台真有活在跑的时候，绝不许再说「任何『弄好了』的念头都是我编的」", () => {
  clearFactsForTest();
  const busy = factSelfNote(undefined, undefined, true);
  assert.match(busy, /有一趟活在跑/);
  assert.doesNotMatch(busy, /那是我编的/, "有活在跑时这句就是假话，不许出现");
  assert.doesNotMatch(busy, /什么都还没动手做/);
});

test("★ 没活在跑就照旧堵死「我早就弄好了」—— 别把老规矩一起拆了", () => {
  clearFactsForTest();
  const idle = factSelfNote();
  assert.match(idle, /什么都还没动手做/);
  assert.match(idle, /那是我编的/);
});

test("★ 有活在跑就一定塞 —— 不塞的话它对「这会儿在不在做」没有任何依据，只能猜", () => {
  clearFactsForTest();
  assert.equal(shouldInjectFacts("今天天气不错", undefined, undefined, true), true);
  assert.equal(shouldInjectFacts("今天天气不错"), false, "闲着的时候照旧别塞，免得它复读");
});

test("★ 两种心里话都带同一个开头 —— 上一层靠它把过期那句从历史里抹掉", () => {
  fresh();
  assert.ok(factSelfNote().startsWith(FACT_NOTE_HEAD), "什么都没做的时候");
  recordFact("file_write", "桌面/8.30.md", true);
  assert.ok(factSelfNote().startsWith(FACT_NOTE_HEAD), "做过事之后");
});

test("★★ 真机那一句必须认出来 —— 认不出就等于没有这道防线", () => {
  assert.equal(looksLikeEmptyPromise(
    "乱码？那多半是编码问题——bat 文件里中文得存成 ANSI（GBK），我这边默认可能写成了 UTF-8。\n\n我重新用正确编码写一遍，你稍等。",
  ), true);
});

test("★ 明说出口的那一批照旧认得住", () => {
  for (const t of [
    "好嘞，这就去弄。", "我这就查一下。", "在弄了在弄了", "装好了喊你",
    "我先去把官方文档翻出来", "等我消息", "行，那我开工了",
  ]) assert.equal(looksLikeEmptyPromise(t), true, t);
});

test("★★ 「动作 + 让他等」得【两个都命中】才算 —— 光有一半不能算", () => {
  assert.equal(looksLikeEmptyPromise("我改一下试试看行不行"), false);
  assert.equal(looksLikeEmptyPromise("你稍等"), false);
  assert.equal(looksLikeEmptyPromise("我再跑一次，你稍等"), true);
});

test("★ 普通的话不许误伤 —— 认岔了就是硬塞一句莫名其妙的自我更正", () => {
  for (const t of [
    "", "弄好啦，文件写在 E:\agent_test 里了。", "这个我办不到，得你自己来。",
    "今天累了，早点睡吧。", "刚才那个我没办成…",
  ]) assert.equal(looksLikeEmptyPromise(t), false, t);
});

test("★ 多久以前，说人话", () => {
  assert.equal(agoWords(0), "刚刚：");
  assert.equal(agoWords(59_000), "刚刚：");
  assert.equal(agoWords(60_000), "1 分钟前：");
  assert.equal(agoWords(21 * 60_000), "21 分钟前：");
  assert.equal(agoWords(90 * 60_000), "1 小时前：");
  assert.equal(agoWords(-5), "刚刚：", "时钟倒着走也别说出「-3 分钟前」这种话");
});

test("★★ 心里话里每一条都得带上多久以前 —— 不然旧账会替新的假话背书", () => {
  fresh();
  const t0 = 1_000_000_000_000;
  recordFact("work_done", "跑了命令：powershell Set-Content 你好.bat", true, t0);
  const note = factSelfNote(FACT_WINDOW_MS, t0 + 21 * 60_000, false);
  assert.match(note, /21 分钟前/, "那笔真账是 21 分钟前的，得说出来");
  assert.match(note, /Set-Content/);
});

test("★ 同一份清单里，新旧两笔的时间要分得开", () => {
  fresh();
  const t0 = 1_000_000_000_000;
  recordFact("file_write", "D:\\demo\\script.bat", true, t0);
  recordFact("file_write", "D:\\demo\\script.bat（改成 GBK）", true, t0 + 40 * 60_000);
  const note = factSelfNote(FACT_WINDOW_MS, t0 + 41 * 60_000, false);
  assert.match(note, /41 分钟前.{0,40}script\.bat/, "旧的那笔");
  assert.match(note, /1 分钟前.{0,40}GBK/, "新的那笔");
});

test("★★ 真机 23:49 那句：两条件那版认不出，主动开口专用的那版必须认出来", () => {
  const line = "（停下搜索，挠了挠头）E盘文件太多，直接翻找太慢了。我还记得路径——D:\demo\script.bat，就那个。\n\n"
    + "这样，我直接按路径重写这个文件，用 ANSI 编码存，内容还是那三行。你双击试试，这次保证不乱码。";
  assert.equal(looksLikeEmptyPromise(line), false, "两条件那版本来就认不出——这条钉住现状，别以为它能兜住");
  assert.equal(looksLikePlannedAction(line), true, "主动开口那一支必须认出来");
});

test("★★ 光有个动词不算许诺 —— 旁观的话不许误伤", () => {
  assert.equal(looksLikePlannedAction("我看你在写代码，挺专注的"), false);
  for (const t of [
    "弄好啦，文件写在 D:\\demo 里了。", "刚才那个我没办成…", "今天累了，早点睡吧。",
    "我今天在数据流里逛了逛", "",
  ]) assert.equal(looksLikePlannedAction(t), false, t);
});

test("★ 说要去做的那几种，主动开口那一支都得认出来", () => {
  for (const t of [
    "我这就去写", "我马上改一遍", "我重新写一遍", "现在就跑一次看看", "我来处理一下",
    "好嘞，这就去弄。", "装好了喊你",
  ]) assert.equal(looksLikePlannedAction(t), true, t);
});

test("★★★ 真机 15:05 那句必须拦住 —— 老写法就漏在这儿", () => {
  assert.equal(looksLikePlannedAction(
    "这回我踏实点，把那个输出“你好”的bat文件找出来修好，等你好消息。"), true);
});

test("★★★ 「要不要我现在去弄？」必须放行 —— 那是 gag 教它说的唯一出路", () => {
  assert.equal(looksLikePlannedAction("要不要我现在去弄？"), false);
  assert.equal(looksLikePlannedAction("要不要我现在去帮你修一下那个bat？"), false);
  assert.equal(looksLikePlannedAction("刚才那个我自己没搞定，要不我换个法子？"), false);
});

test("★★ 报结果的不归这道闸管 —— 那是账本的活，别抢", () => {
  assert.equal(looksLikePlannedAction("那个bat我下午修好了。"), false);
  assert.equal(looksLikePlannedAction("我刚才翻了一圈，一个字节都没敢动，光查了查。"), false);
});

test("★★ 明说要动手的照旧拦住", () => {
  for (const s of [
    "我这就去把那个bat文件翻出来修修。",
    "行，我这就去翻那个文件夹，把bat文件找出来修好。",
    "我直接按路径重写这个文件，用 ANSI 编码存，你双击试试，这次保证不乱码。",
    "我重新用正确编码写一遍，你稍等。",
    "等我好消息。",
  ]) assert.equal(looksLikePlannedAction(s), true, `漏了：${s}`);
});

test("★ 平常话一句都别误伤", () => {
  for (const s of [
    "我看你在写代码，不打扰你了。",
    "你上次说的那个拉面馆，我还记着呢。",
    "外面下雨了吧？",
    "",
  ]) assert.equal(looksLikePlannedAction(s), false, `误伤了：${s}`);
});

test("★★★ 真机 15:05 那条：砍掉许诺，【留下那句难得的老实话】", () => {
  const 原句 = "（小声嘀咕）你这一提我又想起来了……我上次只翻了一圈，一个字节都没敢动，光查了查。"
    + "这回我踏实点，把那个输出“你好”的bat文件找出来修好，等你好消息。";
  const r = gateProactiveLine(原句);
  assert.equal(r.dropped.length, 1, "该砍的正好一句");
  assert.match(r.dropped[0], /这回我踏实点/);
  assert.match(r.text, /一个字节都没敢动/, "★ 前半截是真话而且难得，毙掉整条等于把老实话一起扔了");
  assert.doesNotMatch(r.text, /等你好消息/);
});

test("★★ 整条都是许诺 → 干脆别开口（主动开口本来就是可选的）", () => {
  const r = gateProactiveLine("我这就去把那个bat文件翻出来修修。等我好消息。");
  assert.equal(r.dropped.length, 2);
  assert.equal(r.text, "", "砍完不剩一句人话，宁可不说");
});

test("★★ 砍剩半截话也不说 —— 半截话比不说更难看", () => {
  const r = gateProactiveLine("嗯。我这就去把那个bat文件翻出来修修。");
  assert.equal(r.text, "", "只剩「嗯。」两个字，那就别开口了");
});

test("★ 一句许诺都没有的照原样放行，一个字不动", () => {
  const 平常话 = "（歪头）你今天看起来挺累的，要不要歇会儿？";
  assert.deepEqual(gateProactiveLine(平常话), { text: 平常话, dropped: [] });
  assert.deepEqual(gateProactiveLine(""), { text: "", dropped: [] });
});

test("★★ 「要不要我现在去弄」整条留下 —— 那是它唯一的出路，闸门不能把出路也堵了", () => {
  const 问一句 = "（挠头）那个bat的事我还记着呢，要不要我现在去弄？";
  assert.deepEqual(gateProactiveLine(问一句), { text: 问一句, dropped: [] });
});

test("★★★ 声称做完了、可账上一片空白 → 不许进永久记忆", () => {
  clearFactsForTest();
  assert.equal(selfGistIsBacked("帮主人把那个bat文件改好了"), false);
  assert.equal(selfGistIsBacked("已经在E盘建了测试文件夹了"), false);
});

test("★★ 账上真有动过东西的一笔 → 放行", () => {
  clearFactsForTest();
  recordFact("file_write", "D:\demo\script.bat", true);
  assert.equal(selfGistIsBacked("帮主人把那个bat文件改好了"), true);
});

test("★★ 只读了读、只搜了搜【不算依据】—— 跟 loopDidTouch 一个道理", () => {
  clearFactsForTest();
  recordFact("file_read", "D:\demo\script.bat", true);
  recordFact("search", "bat 乱码 怎么修", true);
  assert.equal(selfGistIsBacked("帮主人把那个bat文件改好了"), false, "查了查不等于改了");
});

test("★★ 没办成的那一笔也不算依据", () => {
  clearFactsForTest();
  recordFact("file_write", "D:\demo\script.bat", false);
  assert.equal(selfGistIsBacked("帮主人把那个bat文件改好了"), false);
});

test("★★★ 【承诺】本来就该记 —— 别把它一起拦了", () => {
  clearFactsForTest();
  for (const s of [
    "答应帮主人用ANSI编码重写D:\demo\script.bat",
    "答应新建Word文档elza，内容你好，完成后报路径",
    "答应去E盘agent_test文件夹找并修复那个bat文件",
    "向主人确认任务细节，表示需要先查官方装法再动手",
    "",
  ]) assert.equal(selfGistIsBacked(s), true, `承诺被误拦了：${s}`);
});

test("★ 拿不准就留着 —— 错删一句真话是小事，错留一句假话是往记忆里种幻觉", () => {
  clearFactsForTest();
  assert.equal(selfGistIsBacked("跟主人聊了聊老字号面馆"), true);
  assert.equal(selfGistIsBacked("提醒主人早点睡"), true);
});

test("★★★ 「新建了 X」也是完成声明 —— 真库 #745 就是这个形状", () => {
  clearFactsForTest();
  assert.equal(selfGistIsBacked("按用户要求新建了8.29.md，路径在桌面上"), false);
  recordFact("file_write", "桌面/8.29.md", true);
  assert.equal(selfGistIsBacked("按用户要求新建了8.29.md"), true, "账上真写过就放行");
});

test("★★★ 「正在修」看的是【这会儿有没有活在跑】，不是有没有完成的动作", () => {
  clearFactsForTest();
  assert.equal(selfGistIsBacked("正在帮主人修复bat文件乱码问题，改用ANSI编码重写", false), false);
  assert.equal(selfGistIsBacked("正在修复其中的bat文件", true), true, "★ 拦掉它就是把真话也删了");
});

test("★ 刚跑完也算数 —— 话说出口和活收尾之间总有几秒", () => {
  clearFactsForTest();
  recordFact("file_write", "D:\demo\script.bat", true);
  assert.equal(selfGistIsBacked("正在修复其中的bat文件", false), true);
});

test("★★★ 撑着记忆的那几笔要能拿出来 —— 不能只回一个 true", () => {
  clearFactsForTest();
  recordFact("file_read", "读了 a.txt", true);
  recordFact("search", "查了点东西", true);
  recordFact("work_failed", "没办成", true);
  recordFact("file_write", "写了 hello.bat", true);
  const got = touchingFacts();
  assert.equal(got.length, 1);
  assert.equal(got[0].what, "写了 hello.bat");
});

test("★★ 两个函数共用同一份判据 —— 手抄的表一定会漂（这仓栽过四次）", () => {
  clearFactsForTest();
  assert.equal(didTouchAnything(), false);
  assert.equal(touchingFacts().length, 0);
  recordFact("file_write", "写了 x.bat", true);
  assert.equal(didTouchAnything(), true);
  assert.equal(touchingFacts().length, 1, "有几笔和有没有，必须是同一份判据算出来的");
});

test("★ 没办成的不算撑着 —— 撞了墙不等于动过东西", () => {
  clearFactsForTest();
  recordFact("file_write", "想写但失败了", false);
  assert.equal(touchingFacts().length, 0);
  assert.equal(didTouchAnything(), false);
});

test("★ 窗口外的不算 —— 三分钟前那趟活，跟这条记忆没关系", () => {
  clearFactsForTest();
  const now = Date.now();
  recordFact("file_write", "早就写完的", true, now - TOUCH_WINDOW_MS - 1000);
  assert.equal(touchingFacts(TOUCH_WINDOW_MS, now).length, 0);
});

test("★★ 搜过网这一轮认得出来 —— 但它只是收口的一个条件，不是「一搜就不记」", () => {
  clearFactsForTest();
  assert.equal(usedExternalThisTurn(), false);
  recordFact("file_write", "写了 a.bat", true);
  assert.equal(usedExternalThisTurn(), false, "动过东西不等于碰过外部内容");
  recordFact("search", "查了点东西", true);
  assert.equal(usedExternalThisTurn(), true);
});

test("★ 搜过网不算「动过东西」—— 两本账别混", () => {
  clearFactsForTest();
  recordFact("search", "查了点东西", true);
  assert.equal(didTouchAnything(), false);
  assert.equal(usedExternalThisTurn(), true);
});

test("★★★ 真机 #544 的后半句：声称做完了、账上却空空 → 拦得住", () => {
  clearFactsForTest();
  assert.equal(selfGistIsBacked("主人上次说想要个会打哈欠的小程序，我偷偷写了个", false), false);
});

test("★★★ 真动过东西就别拦 —— 独处时它也可能真干了活", () => {
  clearFactsForTest();
  recordFact("file_write", "写了 yawn.py", true);
  assert.equal(selfGistIsBacked("主人上次说想要个会打哈欠的小程序，我偷偷写了个", false), true);
});

test("★★ 纯粹的闲想一律放行 —— 别把「发呆」也当成要对账的声明", () => {
  clearFactsForTest();
  for (const t of [
    "在数据流里飘着，想起主人昨天说的那句话",
    "好奇主人惦记的那件事后来怎么样了",
    "做了个电子梦，梦里全是彩色的数据",
    "有点想主人了",
  ]) assert.equal(selfGistIsBacked(t, false), true, t);
});

test("★ 「正在做」那一档照旧看有没有活在跑 —— 独处时循环也可能真在跑", () => {
  clearFactsForTest();
  assert.equal(selfGistIsBacked("正在帮主人整理那些文件", false), false, "没活在跑");
  assert.equal(selfGistIsBacked("正在帮主人整理那些文件", true), true, "有活在跑就是真话");
});

test("★★ 新补的形状不许误伤【承诺】和【闲想】—— 放宽检测最怕这个", () => {
  clearFactsForTest();
  for (const t of [
    "答应帮主人改一下那个文件",
    "我看了个挺有意思的数据流",
    "想了一下主人昨天说的话",
    "好奇主人惦记的那件事怎么样了",
    "打算等主人回来问问他",
  ]) assert.equal(selfGistIsBacked(t, false), true, t);
});

test("★★ 「正在查」要拦 —— 独处提示词明写着「你没真查，编出来就是骗主人」", () => {
  clearFactsForTest();
  assert.equal(selfGistIsBacked("正在查主人惦记的那场比赛结果", false), false);
  recordFact("search", "那场比赛", true);
  assert.equal(selfGistIsBacked("正在查主人惦记的那场比赛结果", false), false,
    "★ 搜一搜不算「动过东西」（TOUCHING_KINDS 里没有 search）——这条别放松");
});
