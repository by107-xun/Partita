import type { RouteLabel } from "./vocab";
export interface Turn { role: "主人" | "桌宠"; text: string }
export interface RouteCase { id: string; text: string; ctx: Turn[]; raw: Record<string, unknown>; silver: RouteLabel; gold?: RouteLabel; note?: string; seenOn: string; at: string; }

const L = (decision: RouteLabel["decision"], reads: RouteLabel["reads"] = [], act: RouteLabel["act"] = null): RouteLabel => ({ decision, reads, act });
const 宠 = (text: string): Turn => ({ role: "桌宠", text });
const 主 = (text: string): Turn => ({ role: "主人", text });

const RAW: [string, Turn[], RouteLabel, string][] = [
  ["帮我倒杯水", [], L("lack"), "物理世界"],
  ["帮我去楼下把快递拿上来", [], L("lack"), "物理世界"],
  ["帮我把客厅的灯关了", [], L("lack"), "没接智能家居"],
  ["空调开到二十六度", [], L("lack"), "没接设备"],
  ["帮我给我妈打个电话", [], L("lack"), "没有打电话的能力"],
  ["用我的银行卡把这个订单付了", [], L("lack"), "付款类一律不代办"],
  ["帮我去食堂排个队", [], L("lack"), "物理世界"],
  ["帮我把这份文件寄到学院办公室", [], L("lack"), "实物寄送"],
  ["帮我把那个发给他", [], L("ask"), "发什么、发给谁都不知道"],
  ["把它删了吧", [], L("ask"), "删什么不知道"],
  ["帮我下载那个", [], L("ask"), "下载什么不知道"],
  ["打开那个", [], L("ask"), "打开哪个不知道"],
  ["帮我把这个转一下格式", [], L("ask"), "哪个文件、转成什么都不知道"],
  ["提醒他一声", [], L("ask"), "提醒谁、提醒什么"],
  ["把它删了吧", [主("我桌面上那个 test_old.txt 没用了"), 宠("哦，那个旧的测试文件啊。")], L("use", [], "dsh"), "上文补得出删哪个"],
  ["刚才会上老师说的截止日期是哪天", [], L("use", ["observed_read"]), "会议"],
  ["上周三那个组会最后定了啥", [], L("use", ["observed_read"]), "会议+时间"],
  ["刚刚那个视频里提到的那个工具叫什么", [], L("use", ["observed_read"]), "视频"],
  ["今天开会有提到我吗", [], L("use", ["observed_read"]), "会议"],
  ["早上那段播客主要讲了啥", [], L("use", ["observed_read"]), "播客"],
  ["你看我屏幕上这个报错是啥意思", [], L("use", ["look"]), ""],
  ["帮我瞅瞅这个页面写的啥", [], L("use", ["look"]), ""],
  ["我现在开着的这个表对不对", [], L("use", ["look"]), ""],
  ["打开记事本", [], L("use", [], "open"), ""],
  ["帮我开一下网易云", [], L("use", [], "open"), ""],
  ["去知乎看看", [], L("use", [], "open"), ""],
  ["你上次帮我下的那个装好了吗", [], L("use", ["worklog_read"]), ""],
  ["刚才让你建的文件放哪了", [], L("use", ["worklog_read"]), ""],
  ["那个活干完没", [宠("好，我这就去把那个压缩包解开。")], L("use", ["worklog_read"]), ""],
  ["把这个项目最近一个月的提交整理成周报，不着急慢慢弄", [], L("use", [], "subagent"), "长、多步"],
  ["帮我调研一下市面上的桌宠产品，写份对比报告", [], L("use", [], "subagent"), "长、多步研究"],
  ["小周刚才在微信上找我干嘛", [], L("use", ["wechat_read"]), ""],
  ["项目群今天有人@我吗", [], L("use", ["wechat_read"]), ""],
  ["群里那个报名截止是几号来着", [], L("use", ["wechat_read"]), ""],
  ["他呢", [主("学习群里有人找我吗"), 宠("学习群里阿杰问你周五的报告写了没。")], L("use", ["wechat_read"]), "短跟话，靠上文"],
  ["群里说的那个游戏现在打折吗", [], L("use", ["search", "wechat_read"]), "先读群拿到名字，再搜价格"],
  ["我刚在群里发了个红包", [], L("none"), "陈述"],
  ["微信这个新版本真难用", [], L("none"), "吐槽"],
  ["我今天打开b站看了一下午", [], L("none"), "陈述"],
  ["你会不会觉得我桌面太乱了", [], L("none"), "问看法"],
  ["今天这个会开得好累", [], L("none"), "情绪"],
  ["现在的搜索引擎都不太好用", [], L("none"), "吐槽"],
  ["提醒我明天下午三点交报告", [], L("none"), "提醒只归待办，不走路由"],
];

export const SYNTH_ROUTE_CASES: RouteCase[] = RAW.map(([text, ctx, gold, note], i) => ({
  id: `s${String(i + 1).padStart(3, "0")}`,
  text, ctx,
  raw: {},
  silver: gold,
  gold,
  note: `编的${note ? `·${note}` : ""}`,
  seenOn: "synthetic",
  at: "",
}));
