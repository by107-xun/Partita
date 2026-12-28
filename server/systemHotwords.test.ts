import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isFastEndpointReady,
  isHypotheticalOrNarrativeCommand,
  normalizeSystemFeatureHotwords,
} from "./systemHotwords";
import { parseVoiceControlIntent } from "./voiceSettings";

test("🎯 正向命中：带明确指令动词框的系统功能同音错字可准确纠偏并命中语音控制意图", () => {
  const cases: Array<[string, string, string]> = [
    ["打开格空手势", "打开隔空手势", "air_gesture"],
    ["开启隔空首饰", "开启隔空手势", "air_gesture"],
    ["关闭隔空摇控", "关闭隔空遥控", "air_gesture"],
    ["帮我开启隐身模式", "帮我开启隐私模式", "privacy"],
    ["开启饮食模式", "开启隐私模式", "privacy"],
    ["关闭一直停", "关闭一直听", "listen"],
    ["打开一直接听", "打开一直听", "listen"],
    ["开启只停我", "开启只听我", "owner_only"],
    ["打开控制太", "打开控制台", "open_admin"],
    ["关闭随声吐槽", "关闭随身吐槽", "banter"],
    ["开启长住视觉", "开启常驻视觉", "ambient_camera"],
    ["关闭自主排照", "关闭自主拍照", "camera_auto"],
    ["开启美塔模式", "开启Meta模式", "meta_toggle"],
    ["取消净音", "取消静音", "mute"],
    ["先贴编收起", "先贴边收起", "docked"],
    ["取消至顶", "取消置顶", "always_on_top"],
    ["隐藏名字蓝", "隐藏名字栏", "caption"],
    ["继续标柱", "继续标注", "desktop_guide"],
    ["退出桌面标助", "退出桌面标注", "desktop_guide"],
  ];

  for (const [input, expectedText, expectedKind] of cases) {
    const r = normalizeSystemFeatureHotwords(input);
    assert.equal(r.changed, true, `应当纠偏: ${input}`);
    assert.equal(r.text, expectedText, `纠偏目标不对: ${input} -> ${r.text}`);
    const intent = parseVoiceControlIntent(r.text);
    assert.ok(intent, `纠偏后应命中语音控制: ${r.text}`);
    assert.equal(intent.kind, expectedKind, `意图类型不对: ${input}`);
  }
});

test("🎯 高影响标记：涉及摄像头/隐私/静音/一直听/控制台的纠偏必须标 hasHighImpactFix=true", () => {
  for (const s of ["开启格空遥控", "开启饮食模式", "关闭一直停", "打开控制太", "取消净音", "开启长住视觉"]) {
    const r = normalizeSystemFeatureHotwords(s);
    assert.equal(r.changed, true, s);
    assert.equal(r.hasHighImpactFix, true, `高影响功能必须标 true: ${s}`);
  }
  const low = normalizeSystemFeatureHotwords("关闭随声吐槽");
  assert.equal(low.changed, true);
  assert.equal(low.hasHighImpactFix, false, "轻量吐槽不属于高影响硬件/模式开关");
});

test("🛡 严防误唤醒：日常闲聊、条件句、疑问句、旁人语境、长句绝不纠偏", () => {
  const negatives = [
    "我今天买了一个隔空首饰很好看",
    "电视收视率最近不太行",
    "车一直停在路边没动",
    "别一直停在路边挡路了",
    "最近想调整一下饮食模式减肥",
    "医生建议我换个健康的饮食模式",
    "我想去一个常住世界旅游",
    "这个隐身模式在游戏里太强了",
    "打开浏览器的控制太看看报错",
    "如果我打开了控制太就熄屏",
    "每当开启格空手势的时候就亮灯",
    "隔空首饰是什么东西呀",
    "饮食模式干嘛用的",
    "隐身模式好用吗",
    "室友说他打开了隐身模式",
    "朋友刚买了隔空首饰送人",
    "刚才视频里说关闭一直停",
    "今天下午我跟同学聊天的时候顺口提到要是以后打开格空手势会不会觉得手很酸啊哈哈哈",
  ];

  for (const s of negatives) {
    const r = normalizeSystemFeatureHotwords(s);
    assert.equal(r.changed, false, `不应纠偏误唤醒: "${s}" -> "${r.text}"`);
    assert.equal(r.text, s);
  }
});

test("🛡 上下文反信号：前几轮正在聊饮食/珠宝/堵车/游戏时，即使短句也不误纠偏", () => {
  const dietCtx = "用户：最近在控糖减脂，想调整一下食谱\n你：那晚上少吃点碳水";
  assert.equal(normalizeSystemFeatureHotwords("开启饮食模式", { recentContext: dietCtx }).changed, false);

  const jewelryCtx = "用户：刚看中一条黄金项链和耳环\n你：听起来挺好看的";
  assert.equal(normalizeSystemFeatureHotwords("开启隔空首饰", { recentContext: jewelryCtx }).changed, false);

  const trafficCtx = "用户：前面红灯堵车了\n你：慢慢开不着急";
  assert.equal(normalizeSystemFeatureHotwords("关闭一直停", { recentContext: trafficCtx }).changed, false);

  const gameCtx = "用户：这把刺客英雄的隐身技能太烦了\n你：买真眼防一下";
  assert.equal(normalizeSystemFeatureHotwords("开隐身", { recentContext: gameCtx }).changed, false);

  const normalCtx = "用户：我待会儿要录个演示\n你：好呀";
  assert.equal(normalizeSystemFeatureHotwords("开启饮食模式", { recentContext: normalCtx }).text, "开启隐私模式");
});

test("📦🎮 新增功能域热词（快递取件码/联机游戏/副屏/伴随操作）+ lowImpactOnly 安全隔离", () => {
  assert.equal(normalizeSystemFeatureHotwords("查一下去见码是多少").text, "查一下取件码是多少");
  assert.equal(normalizeSystemFeatureHotwords("到了几个快递都有去件号吗").text, "到了几个快递都有取件号吗");
  assert.equal(normalizeSystemFeatureHotwords("去见码农朋友吃饭").changed, false);

  assert.equal(normalizeSystemFeatureHotwords("来星路谷当队友陪我浇水").text, "来星露谷当队友陪我浇水");
  assert.equal(normalizeSystemFeatureHotwords("一起玩麦快吗").text, "一起玩我的世界吗");
  assert.equal(normalizeSystemFeatureHotwords("走了好远的心路谷底").changed, false);

  assert.equal(normalizeSystemFeatureHotwords("切到复评暗屏").text, "切到副屏暗屏");
  assert.equal(normalizeSystemFeatureHotwords("这份复评报告写得不错").changed, false);
  assert.equal(normalizeSystemFeatureHotwords("帮我带点这步").text, "帮我代点这步");
  assert.equal(normalizeSystemFeatureHotwords("这盘菜带点辣挺好吃").changed, false);
  assert.equal(normalizeSystemFeatureHotwords("开启半岁操作").text, "开启伴随操作");

  assert.equal(normalizeSystemFeatureHotwords("开启饮食模式", { lowImpactOnly: true }).changed, false);
  assert.equal(normalizeSystemFeatureHotwords("打开格空手势", { lowImpactOnly: true }).changed, false);
  assert.equal(normalizeSystemFeatureHotwords("查一下去见码是多少", { lowImpactOnly: true }).text, "查一下取件码是多少");
});

test("🛡 正文防误触发闸（isHypotheticalOrNarrativeCommand）：即使原文没听错，假设/回忆/旁人句也不触发语音控制", () => {
  assert.equal(isHypotheticalOrNarrativeCommand("打开隔空手势"), false);
  assert.equal(isHypotheticalOrNarrativeCommand("关闭隐私模式"), false);
  assert.equal(isHypotheticalOrNarrativeCommand("暂停一直听"), false);

  assert.equal(isHypotheticalOrNarrativeCommand("如果打开隐私模式会怎么样"), true);
  assert.equal(isHypotheticalOrNarrativeCommand("打开隐私模式会怎么样"), true);
  assert.equal(isHypotheticalOrNarrativeCommand("昨天试了一下隔空手势"), true);
  assert.equal(isHypotheticalOrNarrativeCommand("室友打开了控制台"), true);

  assert.equal(parseVoiceControlIntent("如果关闭一直听会怎么样"), null);
  assert.equal(parseVoiceControlIntent("打开隐私模式会怎么样"), null);
  assert.equal(parseVoiceControlIntent("昨天试了一下关闭一直听"), null);
  assert.equal(parseVoiceControlIntent("室友刚才关掉了只听我"), null);
});

test("⚡ 自适应快端点（isFastEndpointReady）：仅对语义完整短指令/短问句提前收尾，绝不切碎思考停顿", () => {
  assert.equal(isFastEndpointReady("打开隔空手势", 600, 450), true);
  assert.equal(isFastEndpointReady("我买的电脑到了吗", 580, 460), true);
  assert.equal(isFastEndpointReady("取件码是多少", 600, 450), true);
  assert.equal(isFastEndpointReady("关闭隐私模式", 550, 420), true);

  assert.equal(isFastEndpointReady("打开隔空手势", 400, 450), false);
  assert.equal(isFastEndpointReady("打开隔空手势", 600, 300), false);

  assert.equal(isFastEndpointReady("因为今天", 900, 700), false);
  assert.equal(isFastEndpointReady("我感觉那个", 900, 700), false);
  assert.equal(isFastEndpointReady("帮我打开", 900, 700), false);
  assert.equal(isFastEndpointReady("所以我觉得这个东西", 900, 700), false);

  assert.equal(
    isFastEndpointReady("帮我看看今天下午有没有什么还没处理完的快递和待办事项吗", 900, 700),
    false,
  );
});
