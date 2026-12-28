import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { privacyOn, setPrivacy } from "../privacy";
import { closedWindows } from "../screenrec/logic";
import { extractLocalPhoneTodos } from "../screenrec/extract";
import {
  _setMicFile, absorbLines, ambientSourceLabel, beijingDay, dedupeMultiMic, dropPcEcho, dropPetTalkEcho,
  rawHeard, forgetHeard, handlePhoneAudio, heardThrough, notePcMicLine, notePetDialogueLine, pcMicLinesIn,
  PHONE_LAG_MS, phoneHeardLine, recentPetLines, usefulHeardLines,
} from "./mic";

const at = (ms: number) => new Date(ms).toISOString();

test("📱🎙 随身听：一段转写的句子攒起来，声纹认出是他的标 self，空句丢掉", () => {
  const s = { doneUntilMs: 0, pieces: [] as ReturnType<typeof absorbLines> };
  const t0 = Date.UTC(2026, 9, 23, 2, 0);
  absorbLines(s, [
    { at: at(t0 + 5000), text: "阿木说读书会改到周四晚上", isOwner: false },
    { at: at(t0 + 1000), text: "好的我记一下", isOwner: true },
    { at: at(t0 + 9000), text: "  ", isOwner: false },
  ]);
  assert.equal(s.pieces.length, 2);
  assert.equal(s.pieces[0].text, "好的我记一下", "按时间排好");
  assert.equal(s.pieces[0].self, true);
  assert.equal(s.pieces[1].self, undefined);
});

test("📱🎙 随身听：★ 句子到得晚，往回拨 3 分钟再判一窗结束 —— 别在每段接缝处把一场对话切开", () => {
  const t0 = Date.UTC(2026, 9, 23, 2, 0);
  const pieces = Array.from({ length: 12 }, (_, i) => ({ atMs: t0 + i * 10_000, text: `第${i}句，读书会周四晚上七点在三零二教室`, event: "" }));
  const now = t0 + 110_000 + 2 * 60_000;
  assert.equal(closedWindows(pieces, 0, now).windows.length, 1, "录屏那套不拨的话：这时候就切了");
  assert.equal(closedWindows(pieces, 0, now - PHONE_LAG_MS).windows.length, 0, "拨回 3 分钟：还不切，等下一段");
  assert.equal(closedWindows(pieces, 0, now + 3 * 60_000 - PHONE_LAG_MS).windows.length, 1, "真静下来了才切");
});

test("📱🎙 随身听：隐私模式开着收到的一段，不收", () => {
  const was = privacyOn();
  setPrivacy(true);
  try {
    assert.doesNotThrow(() => handlePhoneAudio({ phoneId: "p", via: "lan", kind: "audio", name: "a.m4a", mime: "audio/mp4", size: 1, at: Date.now(), file: "Z:/不存在/a.m4a" }));
  } finally { setPrivacy(was); }
});

test("📱🎙 随身听：问到「说了 / 会上」才把最近几段带进回话，标明是手机麦克风、别说成「你说」", () => {
  const now = Date.UTC(2026, 9, 23, 11, 10);
  const segs = [{ fromMs: now - 12 * 60_000, toMs: now - 9 * 60_000, doing: "讨论读书会安排", points: ["读书会改到周四晚上七点", "带第三章笔记"] }];
  assert.equal(phoneHeardLine("今天天气怎么样", now, segs, []), "");
  const line = phoneHeardLine("刚才阿木说了什么", now, segs, []);
  assert.ok(line.includes("读书会改到周四晚上七点；带第三章笔记"));
  assert.ok(line.includes("手机麦克风 · 18:58–19:01"), "北京时间、写出这段的起止");
  assert.ok(line.includes("别说成「你说」"));
  assert.equal(phoneHeardLine("会上定了什么", now + 7 * 3600_000, segs, []), "", "六小时前的不带");
});

test("📱🎙 时间线：按北京时间分天（凌晨一点还算今天，不是 UTC 的昨天）", () => {
  const now = Date.UTC(2026, 9, 23, 17, 30);
  const today = beijingDay(0, now);
  assert.equal(today.fromMs, Date.UTC(2026, 9, 23, 16, 0));
  assert.equal(today.toMs - today.fromMs, 24 * 3600_000);
  assert.equal(beijingDay(1, now).toMs, today.fromMs, "昨天紧挨着今天");
});

test("📱🎙 时间线：★ 删只认手机那一路 —— 拖进来的录音 / 别的渠道的见闻不许顺手删", () => {
  assert.equal(forgetHeard({ clipId: "notphone" }), false);
  assert.equal(forgetHeard({ clipId: "../../x" }), false);
  assert.equal(forgetHeard({ group: "1792750000000" }), false, "录屏那路的组");
  assert.equal(forgetHeard({}), false);
});

test("📱🎙 随身听：★ 电脑录屏也录到了的句子不再整理（他自己说的、电脑没出声时身边人说的都留着）", () => {
  const t0 = Date.UTC(2026, 9, 24, 3, 0);
  const pc = [
    { atMs: t0 + 2_000, text: "今天我们来聊一聊这台老式收音机是怎么修好的", event: "" },
    { atMs: t0 + 15_000, text: "先把后盖拆下来看看里面的电容有没有鼓包", event: "" },
    { atMs: t0 + 30_000, text: "我先去倒杯水", event: "", self: true },
  ];
  const phone = [
    { atMs: t0 + 3_000, text: "今天我们来聊聊这台老式收音机怎么修好的", event: "" },
    { atMs: t0 + 9_000, text: "我有点饿了待会儿下楼买个面包", event: "", self: true },
    { atMs: t0 + 16_000, text: "好的", event: "" },
    { atMs: t0 + 18_000, text: "楼下快递柜的取件码是三六九二", event: "" },
    { atMs: t0 + 200_000, text: "嗯", event: "" },
  ];
  assert.deepEqual(dropPcEcho(phone, pc).map((p) => p.atMs), [t0 + 9_000, t0 + 18_000, t0 + 200_000]);
  assert.equal(dropPcEcho(phone, []).length, phone.length, "电脑没在录：一句不丢");
});

test("📱🎙 随身听：转完到哪儿 —— 碰到没转完的一段就停在它开头；手机标了「停了」的那段之后都算完", () => {
  const t0 = Date.UTC(2026, 9, 24, 3, 0), now = t0 + 10 * 60_000, L = 30_000;
  const seg = (k: number, state: string, last?: boolean) => ({ at: t0 + k * L, endAt: t0 + (k + 1) * L - 300, state, ...(last ? { last } : {}) });
  assert.equal(heardThrough([seg(0, "done"), seg(1, "done")], now), t0 + 2 * L - 300);
  assert.equal(heardThrough([seg(0, "done"), seg(1, "queued"), seg(2, "done")], now), t0 + L - 300, "中间一段还在排队：后面转完的也不算");
  assert.equal(heardThrough([seg(0, "done"), seg(1, "done", true)], now), now, "随身听停了：后面没有了");
  assert.equal(heardThrough([seg(0, "done", true), seg(1, "transcribing")], now), t0 + L, "停了又开：停在新那段开头");
  assert.equal(heardThrough([{ at: t0, state: "done", endAt: t0 + 20_000 }], now), t0 + 20_000, "★ 段短不等于停了（段长跟着停顿走）");
  assert.equal(heardThrough([{ at: t0, state: "done" }], now), t0, "不知道录到几点：只算到开头");
  assert.equal(heardThrough([], now), 0);
});

test("📱🎙 随身听：★ 还没整理成要点的原话也带上 —— 他刚说完就问，不用等整理", () => {
  const now = Date.UTC(2026, 9, 24, 3, 20);
  const seg = { fromMs: now - 12 * 60_000, toMs: now - 10 * 60_000, doing: "", points: ["主人说：周末去爬山"] };
  const pieces = [
    { atMs: now - 30 * 60_000, text: "很久以前的一句", event: "" },
    { atMs: now - 11 * 60_000, text: "周末去爬山吧", event: "", self: true },
    { atMs: now - 90_000, text: "我待会儿去取快递", event: "", self: true },
    { atMs: now - 80_000, text: "顺便帮我带瓶酱油回来", event: "" },
    { atMs: now - 60_000, text: "接下来我们看看这款耳机的音质表现怎么样", event: "" },
  ];
  const pc = [{ atMs: now - 62_000, text: "接下来我们看看这款耳机的音质表现到底怎么样", event: "" }];
  const raw = rawHeard(pieces, [seg], pc, now);
  assert.deepEqual(raw.map((p) => p.text), ["我待会儿去取快递", "顺便帮我带瓶酱油回来"]);
  const line = phoneHeardLine("我刚才说了什么", now, [seg], raw);
  assert.ok(line.includes("主人说：周末去爬山"), "要点照带");
  assert.ok(line.includes("11:18:30 他说：我待会儿去取快递"), "原话带到秒、标出是他");
  assert.ok(line.includes("11:18:40 旁边：顺便帮我带瓶酱油回来"));
  assert.ok(!line.includes("耳机"), "电脑也录到的不带");
  assert.ok(phoneHeardLine("我刚才说了什么", now, [], raw).includes("他说：我待会儿去取快递"), "还没有要点时光有原话也带");
});

test("📱🎙 随身听：原话太多只带最新的那些", () => {
  const now = Date.UTC(2026, 9, 24, 3, 20);
  const pieces = Array.from({ length: 60 }, (_, i) => ({ atMs: now - 600_000 + i * 5_000, text: `第${i}句随便说点什么凑够字数`, event: "" }));
  const raw = rawHeard(pieces, [], [], now);
  assert.ok(raw.length < 60 && raw.length > 10);
  assert.equal(raw[raw.length - 1].text, pieces[59].text, "最新那句一定在");
});

test("🛡⌚ 隐私闸拦下时的本机随身听待办抽取：规则原话 + 本机模型补召回，且只采信原文里真存在的原句", async () => {
  const t0 = Date.UTC(2026, 10, 24, 9, 30);
  const w = [
    { atMs: t0, text: "小陈你这周五前把接口评审方案整理发出来", event: "" },
    { atMs: t0 + 8_000, text: "好的没问题我来负责把评审方案整理好", event: "", self: true },
    { atMs: t0 + 18_000, text: "另外把测试账号权限明天上午申请下来", event: "" },
  ];
  const fakeLocalJudge = async (req: { user: string }) => {
    if (req.user.startsWith("[")) {
      const candidates = JSON.parse(req.user) as { id: number; quote: string }[];
      return JSON.stringify({ items: candidates.flatMap(c => {
        const title = c.quote.includes("接口评审方案") ? "整理接口评审方案" : c.quote.includes("测试账号权限") ? "申请测试账号权限" : "";
        return title ? [{ id: c.id, state: "pending", title, evidence: c.quote }] : [];
      }) });
    }
    return JSON.stringify({
    todos: [
      { what: "明天上午申请测试账号权限", quote: "把测试账号权限明天上午申请下来", when: "明天上午" },
      { what: "凭空编造的一件事", quote: "这段原文里根本不存在的句子", when: "" },
    ],
  }); };
  const picks = await extractLocalPhoneTodos(w, "开会", {
    names: ["小陈"],
    useModel: true,
    judge: fakeLocalJudge,
  });
  assert.ok(picks.some((p) => p.quote.includes("接口评审方案")), "规则原话命中主人的指派或答应");
  assert.ok(picks.some((p) => p.what.includes("测试账号权限") && p.when === "明天上午"), "本机模型补召回真实原句待办");
  assert.ok(!picks.some((p) => p.what.includes("凭空编造")), "原文不存在的编造项必须被原文核对拦截");
});

test("本机未开启和在核对阶段断线都保住明确交代；规则不把通告或不完整应声写成行动", async () => {
  const w = [
    { atMs: 1000, text: "所有人都要注意保管物品", event: "" },
    { atMs: 2000, text: "我来预约设备检修", self: true, event: "" },
    { atMs: 3000, text: "小杭，请你核对库房清单", event: "" },
    { atMs: 4000, text: "好的", self: true, event: "" },
  ];
  const expected = ["预约设备检修", "核对库房清单"];
  const off = await extractLocalPhoneTodos(w, "开会", { useModel: false, names: ["小杭"] });
  assert.deepEqual(off.map(p => p.what), expected);
  let unavailable = 0;
  const interrupted = await extractLocalPhoneTodos(w, "开会", {
    useModel: true, names: ["小杭"], onUnavailable: () => { unavailable++; },
    judge: async req => {
      if (req.user.startsWith("[")) throw new Error("fetch failed");
      return '{"todos":[]}';
    },
  });
  assert.deepEqual(interrupted, off);
  assert.equal(unavailable, 1);
});

test("🎙 多麦去重：手机+手表+电脑麦同时录到同一句时择优留一份（声纹认出 > 字更完整 > 电脑麦 > 手表 > 手机，含主人本人语句）", () => {
  const t0 = Date.UTC(2026, 10, 25, 10, 0);
  const input = [
    { atMs: t0 + 1_000, text: "周三下午三点我们把实验数据核对完", event: "", device: "phone" as const },
    { atMs: t0 + 2_500, text: "周三下午三点我们把实验数据核对完", event: "", self: true, device: "watch" as const },
    { atMs: t0 + 30_000, text: "好的我明早把汇总表发到群里啊", event: "", self: true, device: "watch" as const },
    { atMs: t0 + 31_000, text: "好的我明早把汇总表发到群里", event: "", self: true, device: "pc_mic" as const },
    { atMs: t0 + 60_000, text: "下周二汇报", event: "", device: "watch" as const },
    { atMs: t0 + 61_500, text: "下周二汇报每人准备十分钟的展示材料", event: "", device: "phone" as const },
    { atMs: t0 + 95_000, text: "先检查仪器校准记录然后更新实验台账", event: "", device: "pc_mic" as const },
    { atMs: t0 + 95_500, text: "先检查仪器校准记录", event: "", device: "watch" as const },
    { atMs: t0 + 99_000, text: "然后更新实验台账", event: "", device: "watch" as const },
    { atMs: t0 + 140_000, text: "等一下等一下先别关", event: "", device: "watch" as const },
    { atMs: t0 + 143_000, text: "等一下等一下先别关", event: "", device: "watch" as const },
  ];
  const out = dedupeMultiMic(input);
  assert.equal(out.length, 6);
  assert.equal(out[0].device, "watch");
  assert.equal(out[0].self, true);
  assert.equal(out[1].device, "pc_mic");
  assert.equal(out[2].device, "phone");
  assert.equal(out[2].text, "下周二汇报每人准备十分钟的展示材料");
  assert.equal(out[3].device, "pc_mic");
  assert.equal(out[3].text, "先检查仪器校准记录然后更新实验台账");
  assert.equal(out[4].text, "等一下等一下先别关");
  assert.equal(out[5].text, "等一下等一下先别关");
});

test("💬 多麦对话剔重：主人对着桌宠说的话（包括 self=true）从随身听记忆池里剔除，旁人讨论照留", () => {
  const t0 = Date.UTC(2026, 10, 25, 11, 0);
  const pieces = [
    { atMs: t0 + 1_000, text: "小七帮我查一下明天杭州天气怎么样", event: "", self: true, device: "watch" as const },
    { atMs: t0 + 4_000, text: "小七帮我查下明天杭州天气怎么样", event: "", self: true, device: "phone" as const },
    { atMs: t0 + 25_000, text: "周五下午两点在三楼会议室核对初稿", event: "", device: "watch" as const },
  ];
  const petLines = [{ atMs: t0 + 500, text: "小七帮我查一下明天杭州天气怎么样" }];
  const kept = dropPetTalkEcho(dedupeMultiMic(pieces), petLines);
  assert.deepEqual(kept.map((p) => p.text), ["周五下午两点在三楼会议室核对初稿"]);
  const raw = rawHeard(pieces, [], [], t0 + 60_000, petLines);
  assert.deepEqual(raw.map((p) => p.text), ["周五下午两点在三楼会议室核对初稿"]);
});

test("🎙 多设备 heardThrough：双端活跃互相短暂等齐；一端停录不提前抢跑；一端卡在陈旧段不拖死健康端", () => {
  const t0 = Date.UTC(2026, 10, 25, 12, 0), L = 30_000;
  const now1 = t0 + 70_000;
  assert.equal(heardThrough([
    { at: t0, endAt: t0 + L, state: "done", device: "watch" },
    { at: t0 + L, endAt: t0 + 2 * L, state: "done", device: "watch" },
    { at: t0, endAt: t0 + L, state: "done", device: "phone" },
    { at: t0 + L, endAt: t0 + 2 * L, state: "transcribing", device: "phone" },
  ], now1), t0 + L);
  assert.equal(heardThrough([
    { at: t0, endAt: t0 + L, state: "done", last: true, device: "phone" },
    { at: t0, endAt: t0 + 2 * L, state: "done", device: "watch" },
  ], now1), t0 + 2 * L);
  const now3 = t0 + 20 * 60_000;
  assert.equal(heardThrough([
    { at: now3 - 15 * 60_000, endAt: now3 - 14 * 60_000, state: "queued", device: "watch" },
    { at: now3 - 40_000, endAt: now3 - 10_000, state: "done", device: "phone" },
  ], now3), now3 - 10_000);
  assert.equal(heardThrough([
    { at: t0, endAt: t0 + L, state: "done", last: true, device: "phone" },
    { at: t0, endAt: t0 + L, state: "done", last: true, device: "watch" },
  ], now1), now1);
});

test("🏷 来源标注 & 电脑一直听非对话入池：准确标出手表/电脑/随身麦克风，隐私模式硬拦", () => {
  assert.equal(ambientSourceLabel([{ device: "watch" }]), "手表麦克风");
  assert.equal(ambientSourceLabel([{ device: "pc_mic" }]), "电脑麦克风");
  assert.equal(ambientSourceLabel([{ device: "watch" }, { device: "phone" }]), "随身麦克风");
  assert.equal(ambientSourceLabel([]), "手机麦克风");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mic-pc-"));
  const was = privacyOn();
  try {
    _setMicFile(path.join(dir, "phone-mic.json"));
    setPrivacy(false);
    const t0 = Date.UTC(2026, 10, 25, 13, 0);
    assert.equal(notePcMicLine({ text: "嗯", isOwner: true, atMs: t0 }), false, "太短碎片不入池");
    assert.equal(notePcMicLine({ text: "明早九点半跟导师对一下论文初稿", isOwner: true, atMs: t0 + 1_000 }), true);
    notePetDialogueLine("小七明天记得提醒我带充电器", t0 + 2_000);
    assert.equal(pcMicLinesIn(t0, t0 + 10_000).length, 1);
    assert.equal(pcMicLinesIn(t0, t0 + 10_000)[0].device, "pc_mic");
    assert.equal(recentPetLines(t0).length, 1);

    setPrivacy(true);
    assert.equal(notePcMicLine({ text: "隐私模式下这段话绝不能写进池子", isOwner: true, atMs: t0 + 5_000 }), false);
    assert.equal(pcMicLinesIn(t0, t0 + 10_000).length, 1);
    assert.equal(
      phoneHeardLine("刚才说了什么", t0 + 60_000, [{ fromMs: t0, toMs: t0 + 30_000, doing: "核对初稿", points: ["明早九点半对论文初稿"], sourceLabel: "手表麦克风" }], []),
      "",
      "隐私模式下禁止把随身听记录注入对话提示词",
    );

    setPrivacy(false);
    const line = phoneHeardLine("刚才说了什么", t0 + 60_000, [{ fromMs: t0, toMs: t0 + 30_000, doing: "核对初稿", points: ["明早九点半对论文初稿"], sourceLabel: "手表麦克风" }], []);
    assert.ok(line.includes("手表麦克风 ·"), "明问通道展示真实设备来源");
  } finally {
    setPrivacy(was);
    _setMicFile(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🎮 游戏时间段：隔 5 分钟内接成一段、超过新开一段、6 小时前的扔掉；单点 / 窗口重叠按放宽后算", async () => {
  const { stepGameSpans, inGameSpansAt, gameSpansOverlap, GAME_SPAN_GAP_MS, GAME_SPAN_KEEP_MS } = await import("../envAwareness");
  const t0 = Date.UTC(2026, 10, 28, 10, 24);
  let spans = stepGameSpans([], t0);
  for (let t = t0 + 60_000; t <= t0 + 4 * 3600_000; t += 60_000) spans = stepGameSpans(spans, t);
  assert.equal(spans.length, 1, "连续 4 小时一段");
  assert.deepEqual(spans[0], { from: t0, to: t0 + 4 * 3600_000 });
  spans = stepGameSpans(spans, t0 + 4 * 3600_000 + GAME_SPAN_GAP_MS + 1);
  assert.equal(spans.length, 2, "隔太久再进游戏算新一段");
  const later = t0 + 4 * 3600_000 + GAME_SPAN_KEEP_MS + GAME_SPAN_GAP_MS + 10;
  spans = stepGameSpans(spans, later);
  assert.deepEqual(spans, [{ from: later, to: later }], "6 小时前结束的两段都扔掉，只剩新开的一段");

  const one = [{ from: t0, to: t0 + 3600_000 }];
  assert.equal(inGameSpansAt(one, t0 + 1800_000), true);
  assert.equal(inGameSpansAt(one, t0 + 3600_000 + 30_000), true, "切出游戏 30 秒内还算");
  assert.equal(inGameSpansAt(one, t0 + 3600_000 + 5 * 60_000), false);
  assert.equal(gameSpansOverlap(one, t0 + 600_000, t0 + 900_000), 1);
  assert.equal(gameSpansOverlap(one, t0 + 3600_000 + 5 * 60_000, t0 + 3600_000 + 9 * 60_000), 0);
  const half = gameSpansOverlap(one, t0 + 3600_000 - 60_000, t0 + 3600_000 + 5 * 60_000, 0);
  assert.ok(Math.abs(half - 1 / 6) < 1e-9, `一窗 6 分钟、1 分钟在游戏里 → ${half}`);
  assert.equal(gameSpansOverlap([], t0, t0 + 1000), 0);
});

test("🎮 随身听滞后 3 分钟闭窗：他已切出游戏，那一窗仍按当时在打判成游戏时段（看的是句子当时，不是此刻）", async () => {
  const { envState } = await import("../state/envState");
  const { noteGameSpan, gameOverlapRatio, wasInGameAt } = await import("../envAwareness");
  const { gameWindowPlan } = await import("./mic");
  const prev = envState.gameSpans;
  try {
    envState.gameSpans = [];
    const start = Date.UTC(2026, 10, 28, 10, 24);
    for (let t = start; t <= start + 4 * 3600_000; t += 30_000) noteGameSpan(t);
    const gameEnd = start + 4 * 3600_000;
    const from = gameEnd - 5 * 60_000, end = gameEnd;
    const nowWhenClosing = gameEnd + 3 * 60_000;
    assert.equal(wasInGameAt(nowWhenClosing), false, "此刻已经不在打了");
    const ratio = gameOverlapRatio(from, end);
    assert.equal(ratio, 1);
    assert.deepEqual(gameWindowPlan(ratio, null, "鸿门那边两个快回防"), { quiet: true, offer: false });
    assert.equal(gameOverlapRatio(gameEnd + 5 * 60_000, gameEnd + 10 * 60_000), 0);
  } finally { envState.gameSpans = prev; }
});

test("🎮 游戏时段窗口：重叠 ≥70% 跳过见闻整理与常规提议；含现实安排仍放行提议；上课 / 开会照常；开关关了照常", async () => {
  const { gameWindowPlan, gameMutesLine, GAME_WINDOW_RATIO } = await import("./mic");
  assert.equal(GAME_WINDOW_RATIO, 0.7);
  assert.deepEqual(gameWindowPlan(0.8, null, "左边两个残血"), { quiet: true, offer: false });
  assert.deepEqual(gameWindowPlan(0.8, null, "打完这把记得明天交作业"), { quiet: true, offer: true }, "碰上现实安排：提议照想");
  assert.deepEqual(gameWindowPlan(0.69, null, "左边两个残血"), { quiet: false, offer: true }, "不到七成照常");
  assert.deepEqual(gameWindowPlan(1, "开会", "左边两个残血"), { quiet: false, offer: true }, "在开会就不当游戏噪音");
  assert.deepEqual(gameWindowPlan(1, "上课", "左边两个残血"), { quiet: false, offer: true });
  assert.deepEqual(gameWindowPlan(1, null, "左边两个残血", false), { quiet: false, offer: true }, "开关关了退回原样");
  assert.equal(gameMutesLine(true, null), true);
  assert.equal(gameMutesLine(true, "考试"), false);
  assert.equal(gameMutesLine(false, null), false);
  assert.equal(gameMutesLine(true, null, false), false);
});

test("🎮 电脑放出来的声音：打游戏时（游戏音效 / 队友语音）不整理；会议软件、上课开会、开关关了照常（11-30）", async () => {
  const { pcGameSkip } = await import("../screenrec/extract");
  assert.equal(pcGameSkip(0.9, null, "video", true), false, "明确的视频音源即使人在打游戏也按视频整理");
  assert.equal(pcGameSkip(0.9, null, "other", true), true);
  assert.equal(pcGameSkip(0.5, null, "video", true), false, "不到七成在游戏里：照常");
  assert.equal(pcGameSkip(0.9, null, "meeting", true), false, "会议软件的声音永远照常");
  assert.equal(pcGameSkip(0.9, "开会", "video", true), false, "在开会：照常");
  assert.equal(pcGameSkip(0.9, null, "video", false), false, "开关关了：照常");
});

test("🌙 随身听夜里转出的「嗯」/ 单字不算听出话；正常短句照留", () => {
  const lines = [
    { text: "嗯", isOwner: false }, { text: "嗯嗯。", isOwner: true }, { text: "我", isOwner: false },
    { text: "几点了", isOwner: false }, { text: "好的明白", isOwner: true },
  ];
  assert.deepEqual(usefulHeardLines(lines).map((l) => l.text), ["几点了", "好的明白"]);
  assert.deepEqual(usefulHeardLines([]), []);
});

test("🎮→🏠 游戏时段一句一句筛：报点 / 骂人 / 碎句不要，跟队友聊到的现实生活照留；不是打游戏时说的不管（句子是编的）", async () => {
  const { gameLifeLines, GAME_LIFE_MIN_CHARS } = await import("./mic");
  const lines = [
    "左边两个残血快回防", "奶妈奶一口我没血了", "你妈的会不会玩啊", "帮我看", "他妈的这局又输了", "我就扣他身体", "今天今天听到",
    "打完这把记得明天交作业", "我妈下周要去医院做个检查", "下个月我要搬家到学校旁边", "我操我室友把外卖拿错了",
  ].map((text, i) => ({ atMs: i, text }));
  assert.deepEqual(gameLifeLines(lines, () => true).map((p) => p.text), ["打完这把记得明天交作业", "我妈下周要去医院做个检查", "下个月我要搬家到学校旁边", "我操我室友把外卖拿错了"]);
  assert.equal(gameLifeLines([{ atMs: 0, text: "左边两个残血" }], () => false).length, 1, "不是打游戏时说的照常交给整理");
  assert.ok(GAME_LIFE_MIN_CHARS < 40, "游戏时段挑出来的一两句也够整理");
});

test("🔊 随身听喂给场合判定前先滤掉电脑外放视频/网课回声，真实身边人声与主人发言照留", async () => {
  const { filterScenePcEcho } = await import("./mic");
  const t0 = Date.UTC(2026, 11, 4, 10, 0);
  const pc = [
    { atMs: t0, text: "同学们我们今天讲一下光合作用的暗反应过程和重点公式", event: "", source: { app: "chrome.exe", title: "网课_哔哩哔哩", kind: "video" as const } },
    { atMs: t0 + 8_000, text: "接下来看下一页的例题演示", event: "", source: { app: "chrome.exe", title: "网课_哔哩哔哩", kind: "video" as const } },
  ];
  const got = [
    { atMs: t0 + 1_500, text: "同学们我们今天讲一下光合作用的暗反应过程和重点公式", event: "" },
    { atMs: t0 + 8_500, text: "看下一页", event: "" },
    { atMs: t0 + 10_000, text: "我待会出去取个快递顺便买咖啡", event: "", self: true },
    { atMs: t0 + 12_000, text: "等会儿下楼帮我带一瓶矿泉水上来吧", event: "" },
  ];
  const kept = filterScenePcEcho(got, pc);
  assert.deepEqual(kept.map((p) => p.text), [
    "我待会出去取个快递顺便买咖啡",
    "等会儿下楼帮我带一瓶矿泉水上来吧",
  ], "电脑外放长句与视频短回声被滤掉，主人和身边真人的话保留");
});

test("🎙 同手机 live + phone 双路嘈杂同音错字去重：近同时同音异字只留优胜一份，不同句照留", () => {
  const t0 = Date.UTC(2026, 11, 17, 10, 0);
  const input = [
    { atMs: t0 + 1_000, text: "这少还坏了不封了", event: "", device: "live" as const },
    { atMs: t0 + 1_000, text: "这手还坏了都风了", event: "", self: true, device: "phone" as const },
    { atMs: t0 + 20_000, text: "明天下午三点开会", event: "", device: "live" as const },
    { atMs: t0 + 20_500, text: "老板麻烦加一份米饭", event: "", device: "phone" as const },
  ];
  const out = dedupeMultiMic(input);
  assert.equal(out.length, 3);
  assert.equal(out[0].self, true);
  assert.equal(out[0].device, "phone");
  assert.equal(out[1].text, "明天下午三点开会");
  assert.equal(out[2].text, "老板麻烦加一份米饭");
});

test("💰 流式 SSE 累计 usage 合并：多片重复上报只记一次最终最大值，绝不虚增几十倍触发预算护栏", async () => {
  const { mergeStreamUsage } = await import("../budgetGuard");
  let acc = null;
  for (let i = 1; i <= 40; i++) {
    acc = mergeStreamUsage(acc, { prompt_tokens: 4500, completion_tokens: i, prompt_cache_hit_tokens: 1024 }, "demo-model");
  }
  assert.deepEqual(acc, {
    promptTokens: 4500,
    completionTokens: 40,
    cachedTokens: 1024,
    model: "demo-model",
  });
});
