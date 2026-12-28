import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BANTER_STALE_MS,
  BUDGET_30M,
  COOLDOWN_SPICE2_MS,
  COOLDOWN_SPICE3_MS,
  MIN_EVAL_GAP_MS,
  STREAK_BACKOFF_MS,
  type BanterHistoryEntry,
  canEmitBanter,
  canEvaluateBanter,
  decideBanterDelivery,
  parseBanterJson,
} from "./banterTiming";
import { companionStreamCount, computeCompanionLagSec, handlePhoneCompanion, phoneCompanionClosed } from "./stream";
import { allowBanterDraft, formatBanterLine, partitionBanterLines } from "./banter";
import type { PhoneSession } from "../phone/session";

const T = 1_800_000_000_000;

test("⏱️ 随身吐槽分级动态冷却：普通好梗 3 分钟，绝杀神梗 75 秒可破常规冷却，绝不连发两条神梗", () => {
  const h1: BanterHistoryEntry[] = [{ at: T, spice: 2, text: "刚立的早睡 flag 这就碎了" }];
  assert.equal(canEmitBanter(2, h1, T + 90_000).ok, false, "90s 未到普通 3 分钟冷却");
  assert.equal(canEmitBanter(3, h1, T + COOLDOWN_SPICE3_MS + 1000).ok, true, "绝杀神梗 76s 可破常规冷却");
  assert.equal(canEmitBanter(2, h1, T + COOLDOWN_SPICE2_MS + 1000).ok, true, "过 3 分钟普通梗放行");

  const hSpice3: BanterHistoryEntry[] = [{ at: T, spice: 3, text: "神反转" }];
  assert.equal(canEmitBanter(3, hSpice3, T + 90_000).ok, false, "上一条已是 spice=3，禁止连发神梗刷屏");
});

test("⏱️ 连发潜水退避 + 滑动预算令牌桶 + 时效死线（不吐冷梗）", () => {
  const streak: BanterHistoryEntry[] = [
    { at: T - 3 * 60_000, spice: 2, text: "第一句" },
    { at: T, spice: 3, text: "第二句" },
  ];
  assert.equal(canEmitBanter(3, streak, T + 4 * 60_000).ok, false, "连发后进入 8 分钟潜水退避");
  assert.equal(canEmitBanter(2, streak, T + STREAK_BACKOFF_MS + 1000).ok, true, "潜水结束恢复");

  const full30m: BanterHistoryEntry[] = Array.from({ length: BUDGET_30M }, (_, i) => ({
    at: T - (BUDGET_30M - i) * 9 * 60_000,
    spice: 2,
    text: `第 ${i + 1} 条`,
  }));
  assert.equal(canEmitBanter(3, full30m, T).ok, false);

  assert.equal(canEvaluateBanter({
    now: T,
    latestAtMs: T - BANTER_STALE_MS - 1000,
    privacyOn: false,
    scene: null,
    inGame: false,
    busyTalking: false,
    lastEvalAt: 0,
    history: [],
    bufferChars: 30,
  }).ok, false);

  for (const scene of ["上课", "开会", "考试"]) {
    assert.equal(canEvaluateBanter({
      now: T, latestAtMs: T - 5_000, privacyOn: false, scene,
      inGame: false, busyTalking: false, lastEvalAt: 0, history: [], bufferChars: 30,
    }).ok, false, scene);
  }
  assert.equal(canEvaluateBanter({
    now: T, latestAtMs: T - 5_000, privacyOn: false, scene: null,
    inGame: false, busyTalking: false, lastEvalAt: T - MIN_EVAL_GAP_MS + 1000, history: [], bufferChars: 30,
  }).ok, false);
});

test("🛡 防社死出口路由：戴蓝牙耳机才许耳语；无耳机和手表一律静默短卡；隐私/上课全静默", () => {
  const withBt = decideBanterDelivery({
    privacyOn: false, scene: null, quietNow: false, audioPrivate: true,
    hasPhoneOnline: true, hasWatchOnline: true, hasPetSocket: false, activeDevice: "手机", sourceDevice: "live",
  });
  assert.equal(withBt.deliver, true);
  assert.equal(withBt.phoneChannel, "whisper");
  assert.equal(withBt.watchCard, true);
  assert.equal(withBt.desktopBubble, false);

  const noBt = decideBanterDelivery({
    privacyOn: false, scene: null, quietNow: false, audioPrivate: false,
    hasPhoneOnline: true, hasWatchOnline: true, hasPetSocket: false, activeDevice: "手机", sourceDevice: "live",
  });
  assert.equal(noBt.phoneChannel, "card");
  assert.equal(noBt.watchCard, true);

  const atPc = decideBanterDelivery({
    privacyOn: false, scene: null, quietNow: false, audioPrivate: false,
    hasPhoneOnline: false, hasWatchOnline: true, hasPetSocket: true, activeDevice: "电脑", sourceDevice: "pc_mic",
  });
  assert.equal(atPc.desktopBubble, true);
  assert.equal(atPc.watchCard, true);

  assert.equal(decideBanterDelivery({
    privacyOn: true, scene: null, quietNow: false, audioPrivate: true,
    hasPhoneOnline: true, hasWatchOnline: true, hasPetSocket: true, activeDevice: "电脑", sourceDevice: "live",
  }).deliver, false);
  assert.equal(decideBanterDelivery({
    privacyOn: false, scene: "上课", quietNow: true, audioPrivate: true,
    hasPhoneOnline: true, hasWatchOnline: true, hasPetSocket: true, activeDevice: "手机", sourceDevice: "live",
  }).deliver, false);
});

test("💬 群友风格吐槽解析：过滤 AI 客服腔与 pass，去掉端庄句号", () => {
  assert.equal(parseBanterJson('{"pass":true}'), null);
  assert.equal(parseBanterJson('{"pass":false,"spice":1,"angle":"洞察","text":"嗯确实"}'), null, "spice=1 不发");
  assert.equal(parseBanterJson('{"pass":false,"spice":2,"angle":"护短","text":"听起来你们聊得很开心呢！"}'), null, "过滤 AI 味");
  assert.equal(parseBanterJson('{"pass":false,"spice":2,"angle":"拆台","text":"作为AI建议你早点睡"}'), null, "过滤 AI 客服腔");

  const ok = parseBanterJson('{"pass":false,"spice":3,"angle":"拆台","text":"昨天还说十点睡，今晚又立新旗了。"}');
  assert.deepEqual(ok, { spice: 3, angle: "拆台", text: "昨天还说十点睡，今晚又立新旗了" });
});

test("🔋 电量梯度守卫：手机可开实时陪伴流，手表硬拒连续实时流（保持分段随身听）", () => {
  const sentWatch: unknown[] = [];
  const fakeWatch = {
    sid: "w-1",
    deviceKind: "watch",
    via: "relay",
    phone: { id: "watch1", name: "Demo Watch" },
    send: (m: unknown) => sentWatch.push(m),
    toLocalTime: (t: number) => t,
  } as unknown as PhoneSession;
  handlePhoneCompanion(fakeWatch, { type: "companion", on: true }, Buffer.alloc(0));
  assert.equal(companionStreamCount(), 0);
  assert.equal((sentWatch[0] as { on: boolean }).on, false);

  const sentPhone: unknown[] = [];
  const fakePhone = {
    sid: "p-1",
    deviceKind: "phone",
    via: "lan",
    phone: { id: "phone1", name: "我的手机" },
    send: (m: unknown) => sentPhone.push(m),
    toLocalTime: (t: number) => t,
  } as unknown as PhoneSession;
  handlePhoneCompanion(fakePhone, { type: "companion", on: true }, Buffer.alloc(0));
  assert.equal(companionStreamCount(), 1);
  assert.equal((sentPhone[0] as { on: boolean }).on, true);
  phoneCompanionClosed(fakePhone);
  assert.equal(companionStreamCount(), 0);
});

test("⏱️ 随身吐槽新鲜窗与说话人区分：超过 75 秒的旧句只进背景不触发冷梗，旁人按说话人簇标明防揉成一人自相矛盾", () => {
  const lines = [
    { atMs: T - 150_000, text: "很早之前的过时废话", device: "phone" as const },
    { atMs: T - 105_000, text: "为什么你有这个东西", speaker: "spk0", device: "phone" as const },
    { atMs: T - 100_000, text: "借来的啦", speaker: "spk1", device: "watch" as const },
    { atMs: T - 18_000, text: "刚聊到今天吃什么", self: true, device: "phone" as const },
    { atMs: T - 10_000, text: "去楼下吃面条吧", speaker: "spk0", device: "phone" as const },
  ];
  const part = partitionBanterLines(lines, T);
  assert.deepEqual(part.fresh.map((l) => l.text), ["刚聊到今天吃什么", "去楼下吃面条吧"]);
  assert.deepEqual(part.background.map((l) => l.text), ["为什么你有这个东西", "借来的啦"]);
  assert.equal(part.freshChars, "刚聊到今天吃什么".length + "去楼下吃面条吧".length);

  assert.match(formatBanterLine({ atMs: T - 10_000, text: "测试", self: true, device: "phone" }, T), /用户/);
  assert.match(formatBanterLine({ atMs: T - 10_000, text: "测试", who: "小林", device: "phone" }, T), /旁边\(小林\)/);
  assert.match(formatBanterLine({ atMs: T - 10_000, text: "测试", speaker: "spk1", device: "phone" }, T), /旁人\(spk1\)/);
  assert.match(formatBanterLine({ atMs: T - 10_000, text: "测试", device: "phone" }, T), /旁人\(未分清谁说\)/);
});

test("🛡️ 随身吐槽归属护栏：75 秒内无主人确认发言时硬拦「拆台/反差」，防止错把旁人说的话套主人画像反吐槽", () => {
  const onlyOthers = [{ self: false }, { self: undefined }];
  const withOwner = [{ self: false }, { self: true }];
  assert.equal(allowBanterDraft({ spice: 2, angle: "拆台", text: "平时自己都不吃夜宵，管人倒挺凶" }, onlyOthers).ok, false);
  assert.equal(allowBanterDraft({ spice: 2, angle: "反差", text: "嘴上淡定心率其实绷着呢" }, onlyOthers).ok, false);
  assert.equal(allowBanterDraft({ spice: 2, angle: "洞察", text: "把打游戏叫学习一门游戏，这说法真清奇" }, onlyOthers).ok, true);
  assert.equal(allowBanterDraft({ spice: 2, angle: "拆台", text: "刚说早睡又熬夜了" }, withOwner).ok, true);
});

test("🎛️ 随身吐槽频率档位、专注度拦截与去舞台腔解析", () => {
  const h: BanterHistoryEntry[] = [{ at: T, spice: 2, text: "刚立的 flag" }];
  assert.equal(canEmitBanter(3, [], T, "off").ok, false);
  assert.equal(canEmitBanter(2, h, T + 5 * 60_000, "normal").ok, false);
  assert.equal(canEmitBanter(2, h, T + 9 * 60_000, "normal").ok, true);
  assert.equal(canEmitBanter(2, h, T + 10 * 60_000, "quiet").ok, false);
  assert.equal(canEmitBanter(3, h, T + 10 * 60_000, "quiet").ok, false, "30分钟已达 1/1 上限");

  const evalBase = {
    now: T + 10 * 60_000, latestAtMs: T + 10 * 60_000 - 5000,
    privacyOn: false, scene: null, inGame: false, busyTalking: false,
    lastEvalAt: 0, history: [], bufferChars: 20, focusQuiet: true,
  };
  assert.equal(canEvaluateBanter({ ...evalBase, mode: "normal" }).ok, false);
  assert.equal(canEvaluateBanter({ ...evalBase, mode: "quiet" }).ok, false);
  assert.equal(canEvaluateBanter({ ...evalBase, mode: "chatty" }).ok, true);

  const quietPlan = decideBanterDelivery({
    privacyOn: false, scene: null, quietNow: false, audioPrivate: true,
    hasPhoneOnline: true, hasWatchOnline: true, hasPetSocket: true,
    activeDevice: "电脑", sourceDevice: "phone", whisperEnabled: true, focusQuiet: true,
  });
  assert.equal(quietPlan.phoneChannel, "card", "专注态禁止耳机耳语");
  assert.equal(quietPlan.watchCard, false, "专注态禁止手表震动");

  const noWhisper = decideBanterDelivery({
    privacyOn: false, scene: null, quietNow: false, audioPrivate: true,
    hasPhoneOnline: true, hasWatchOnline: true, hasPetSocket: true,
    activeDevice: "电脑", sourceDevice: "phone", whisperEnabled: false, focusQuiet: false,
  });
  assert.equal(noWhisper.phoneChannel, "card");

  const unverifiedPhone = decideBanterDelivery({
    privacyOn: false, scene: null, quietNow: false, audioPrivate: true, audioRouteVerified: false,
    hasPhoneOnline: true, hasWatchOnline: true, hasPetSocket: true,
    activeDevice: "电脑", sourceDevice: "phone", whisperEnabled: true, focusQuiet: false,
  });
  assert.equal(unverifiedPhone.deliver, true);
  assert.equal(unverifiedPhone.phoneChannel, "card", "未经过端侧媒体路由核验禁止下发语音耳语");

  assert.equal(parseBanterJson('{"pass":false,"spice":2,"angle":"洞察","text":"（托腮）省那两块够买瓶水不"}')?.text, "省那两块够买瓶水不");
  assert.equal(parseBanterJson('{"pass":false,"spice":2,"angle":"洞察","text":"我在数据流里看愣了"}'), null);
  assert.equal(parseBanterJson('{"pass":false,"spice":2,"angle":"洞察","text":"这精打细算堪比财务总监"}'), null);
});

test("🎧 随身实时陪伴握手幂等与延迟计算不出现负数", () => {
  assert.equal(computeCompanionLagSec(10_200, 9_000, 1_500, 10_100), 0.1);
  assert.equal(computeCompanionLagSec(10_050, 9_000, 1_500, 10_100), 0);
  assert.equal(computeCompanionLagSec(13_000, 9_000, 1_500, 12_500), 2.5);

  const sent: unknown[] = [];
  const fakePhone = {
    sid: "p-dup",
    deviceKind: "phone",
    via: "lan",
    phone: { id: "phone-dup", name: "测试手机" },
    send: (m: unknown) => sent.push(m),
    toLocalTime: (t: number) => t,
  } as unknown as PhoneSession;
  handlePhoneCompanion(fakePhone, { type: "companion", on: true }, Buffer.alloc(0));
  handlePhoneCompanion(fakePhone, { type: "companion", on: true }, Buffer.alloc(0));
  assert.equal(companionStreamCount(), 1);
  assert.equal(sent.length, 2);
  phoneCompanionClosed(fakePhone);
  assert.equal(companionStreamCount(), 0);
});

test("🎮 游戏态吐槽门控：多人开黑静默拦截，单人游戏放行克制吐槽", () => {
  const base = {
    now: T + 10 * 60_000,
    latestAtMs: T + 10 * 60_000 - 3000,
    privacyOn: false,
    scene: null,
    inGame: true,
    busyTalking: false,
    lastEvalAt: 0,
    history: [] as BanterHistoryEntry[],
    bufferChars: 24,
    mode: "normal" as const,
  };
  assert.equal(canEvaluateBanter({ ...base, soloGame: false }).ok, false, "多人开黑语音不打岔");
  assert.equal(canEvaluateBanter({ ...base, soloGame: true }).ok, true, "单人游戏放行吐槽评估");
});

test("🎧 随身陪伴排队防丢句：队列上限 6，满队时优先合并相邻短句再入队，实在合不动才丢最早一句（2026-12-11）", async () => {
  const { enqueuePendingBurst, MAX_PENDING_BURSTS } = await import("./stream");
  assert.equal(MAX_PENDING_BURSTS, 6);
  const mk = (sec: number, startMs: number) => ({
    samples: new Float32Array(Math.round(16_000 * sec)),
    segAt: startMs,
    endedAt: startMs + sec * 1000,
  });

  const q = Array.from({ length: 6 }, (_, i) => mk(2, 10_000 + i * 2500));
  const r1 = enqueuePendingBurst(q, mk(2, 10_000 + 6 * 2500));
  assert.equal(r1.merged, true);
  assert.equal(r1.dropped, undefined, "相邻短句可合并时绝不丢句");
  assert.equal(q.length, 6);
  assert.equal(q[0].samples.length, 16_000 * 4);

  const longQ = Array.from({ length: 6 }, (_, i) => mk(10, 100_000 + i * 11_000));
  const r2 = enqueuePendingBurst(longQ, mk(10, 100_000 + 6 * 11_000));
  assert.equal(r2.merged, false);
  assert.ok(r2.dropped, "均无法合并时丢弃最早一句防止内存堆积");
  assert.equal(longQ.length, 6);
});
