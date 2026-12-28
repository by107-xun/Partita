import assert from "node:assert/strict";
import { test } from "node:test";
import { MmdExpressionRuntime } from "./MmdExpression";

const MODELS: Record<string, string[]> = {
  "示例3D角色A": ["まばたき", "笑い", "にこり", "困る", "怒り", "真面目", "じと目", "びっくり", "照れ", "なごみ",
    "あ", "い", "う", "え", "お", "にやり", "∧", "口角上げ", "口角下げ", "上", "下"],
  "示例角色B（嘴部标准 morph 全无）": ["まばたき", "笑い", "にこり", "困る", "怒り", "真面目", "じと目", "びっくり", "涙", "照れ", "なごみ",
    "あ", "い", "う", "え", "お", "上", "下"],
  "维斯卡（没有 照れ/なごみ/涙）": ["まばたき", "笑い", "にこり", "困る", "怒り", "真面目", "じと目", "びっくり",
    "あ", "い", "う", "え", "お", "にやり", "口角上げ", "口角下げ", "上", "下"],
  "TohsakaRin（没有 にこり）": ["まばたき", "笑い", "困る", "怒り", "真面目", "じと目", "びっくり", "涙", "照れ", "なごみ",
    "あ", "い", "う", "え", "お", "にやり", "∧", "口角上げ", "口角下げ", "上", "下"],
};

const EYE_CHANNEL = ["笑い", "にっこり", "びっくり", "驚き", "じと目", "怒り"];

function runtimeFor(names: string[], invisible?: string[]) {
  const influences = new Array(names.length).fill(0);
  const dict = Object.fromEntries(names.map((n, i) => [n, i]));
  const root = { traverse(fn: (node: unknown) => void) { fn({ morphTargetDictionary: dict, morphTargetInfluences: influences }); } };
  const intel = invisible ? { invisible: new Set(invisible) } : undefined;
  return { runtime: new MmdExpressionRuntime(root, intel), influences, dict };
}

function settle(runtime: MmdExpressionRuntime, emotion: string, mouth: number, energy = 0.6) {
  for (let i = 0; i < 400; i++) runtime.update(1 / 60, emotion, mouth, energy);
}
const valueOf = (f: number[], d: Record<string, number>, name: string) => (name in d ? f[d[name]!]! : 0);
const maxOf = (f: number[], d: Record<string, number>, names: string[]) =>
  names.reduce((best, n) => Math.max(best, valueOf(f, d, n)), 0);

const EMOTIONS = ["happy", "delighted", "excited", "content", "tender", "proud", "surprised", "curious",
  "sad", "aggrieved", "angry", "afraid", "nervous", "shy", "coy", "wry", "speechless", "sleepy"];

test("every model can actually play the emotions its morphs support", () => {
  for (const [label, names] of Object.entries(MODELS)) {
    const playable = runtimeFor(names).runtime.diagnostics().emotions;
    assert.ok(playable.length >= 15, `${label} 只判出 ${playable.length} 种可演情绪`);
    for (const must of ["happy", "sad", "angry", "surprised"]) {
      assert.ok(playable.includes(must), `${label} 连 ${must} 都演不了`);
    }
  }
});

test("每种情绪都得动到眼睛，不能只靠眉毛和嘴", () => {
  for (const [label, names] of Object.entries(MODELS)) {
    const { runtime, influences, dict } = runtimeFor(names);
    for (const emo of EMOTIONS) {
      settle(runtime, emo, 0);
      assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15,
        `${label} 的 ${emo} 没有动到任何一路眼睛，脸上看不出来`);
    }
  }
});

test("情绪登场时冲一下，然后落回能长期挂着的强度", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["维斯卡（没有 照れ/なごみ/涙）"]!);
  settle(runtime, "neutral", 0);
  let peak = 0;
  for (let i = 0; i < 40; i++) {
    runtime.update(1 / 60, "happy", 0, 0.6);
    peak = Math.max(peak, valueOf(influences, dict, "笑い"));
  }
  settle(runtime, "happy", 0);
  const sustained = valueOf(influences, dict, "笑い");
  assert.ok(peak > 0.6, `切到开心时笑眼只到 ${peak.toFixed(2)}，那一下看不出来`);
  assert.ok(sustained < 0.45, `笑眼长期停在 ${sustained.toFixed(2)}，这个区间读作"睁不开眼"而不是"在笑"`);
  assert.ok(peak > sustained * 1.8, "峰和常态几乎一样高，等于没有登场");
});

test("笑眼绝不能长期停在那个'睁不开眼'的中间地带", () => {
  for (const [label, names] of Object.entries(MODELS)) {
    const { runtime, influences, dict } = runtimeFor(names);
    for (const emo of EMOTIONS) {
      settle(runtime, emo, 0);
      const lid = valueOf(influences, dict, "笑い") + valueOf(influences, dict, "じと目");
      assert.ok(lid < 0.62 || valueOf(influences, dict, "笑い") < 0.45,
        `${label} 的 ${emo} 长期把眼皮压到 ${lid.toFixed(2)}`);
    }
  }
});

test("a happy face moves the mouth too, when the model has a mouth morph at all", () => {
  for (const [label, names] of Object.entries(MODELS)) {
    const { runtime, influences, dict } = runtimeFor(names);
    const hasMouth = ["口角上げ", "にやり", "にっこり", "ω"].some((n) => n in dict);
    settle(runtime, "happy", 0);
    const mouth = maxOf(influences, dict, ["口角上げ", "にやり", "にっこり", "ω"]);
    if (hasMouth) assert.ok(mouth > 0.2, `${label} 开心时嘴没有任何变化`);
    else assert.equal(mouth, 0, `${label} 没有嘴部 morph，不该凭空写出值`);
  }
});

test("the emotional mouth yields while speaking instead of fighting the vowels", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例3D角色A"]!);
  settle(runtime, "happy", 0);
  const quiet = valueOf(influences, dict, "口角上げ");
  settle(runtime, "happy", 1);
  const loud = valueOf(influences, dict, "口角上げ");
  assert.ok(loud < quiet * 0.15, `张大嘴说话时情绪口型还剩 ${loud.toFixed(2)}（安静时 ${quiet.toFixed(2)}）`);
  assert.ok(valueOf(influences, dict, "あ") > 0.9, "元音要拿到嘴的控制权");

  settle(runtime, "happy", 0.3);
  assert.ok(valueOf(influences, dict, "口角上げ") > quiet * 0.5, "轻声说话就把笑意抹光了，太粗暴");
});

test("缺 にこり 的模型不许把笑眉退化成闭眼的笑い", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["TohsakaRin（没有 にこり）"]!);
  settle(runtime, "happy", 0);
  assert.ok(valueOf(influences, dict, "笑い") < 0.45, "笑眉缺席时不能拿闭眼的笑眼来顶");
});

test("switching emotions eases instead of snapping", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例3D角色A"]!);
  settle(runtime, "angry", 0);
  const before = valueOf(influences, dict, "怒り");
  runtime.update(1 / 60, "happy", 0, 0.6);
  const after = valueOf(influences, dict, "怒り");
  assert.ok(after > before * 0.7, `一帧之内怒气从 ${before.toFixed(2)} 掉到 ${after.toFixed(2)}，是跳闸不是缓动`);
});

test("a model missing a morph degrades quietly instead of throwing", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["维斯卡（没有 照れ/なごみ/涙）"]!);
  settle(runtime, "shy", 0);
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15, "主 morph 缺席时，剩下的通道也该顶上");
  const { runtime: bare } = runtimeFor(["あ"]);
  settle(bare, "happy", 0.5);
  assert.equal(bare.diagnostics().blink, false);
});

test("实测无效的候选会被跳过，让位给链上后面那个", () => {
  const names = MODELS["示例3D角色A"]!;
  const { runtime, influences, dict } = runtimeFor(names, ["口角上げ"]);
  settle(runtime, "happy", 0);
  assert.equal(valueOf(influences, dict, "口角上げ"), 0, "被判无效的还在写");
  assert.ok(valueOf(influences, dict, "にやり") > 0.2, "没有落到下一个候选上");
  assert.deepEqual(runtime.diagnostics().deadMorphs, ["口角上げ"]);
});

test("整条链都无效时安静降级，不许硬写一个没用的", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例3D角色A"]!, ["口角上げ", "にやり", "にっこり", "ω"]);
  settle(runtime, "happy", 0);
  assert.equal(maxOf(influences, dict, ["口角上げ", "にやり", "ω"]), 0);
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15, "嘴整条哑掉时，眼睛这一路还得照常演");
});

test("探针不可信时当作没测过，绝不把整张脸判死", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例3D角色A"]!);
  settle(runtime, "happy", 0);
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15);
  assert.deepEqual(runtime.diagnostics().deadMorphs, []);
});

function play(runtime: MmdExpressionRuntime, emotion: string, seconds: number, mouth = 0) {
  for (let i = 0; i < Math.round(seconds * 60); i++) runtime.update(1 / 60, emotion, mouth, 0.6);
}

test("整脸表情只是开头那一下标点，情绪还挂着它也得交还", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Joy_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["Joy_A"] });
  play(runtime, "happy", 1);
  assert.equal(valueOf(influences, dict, "Joy_A"), 1, "刚切过去该演整脸表情");
  assert.equal(valueOf(influences, dict, "笑い"), 0, "这期间底座不许往同一张脸上写");
  play(runtime, "happy", 20);
  assert.equal(valueOf(influences, dict, "Joy_A"), 0, "这一下演完该交还，不能顶着一整句话");
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15, "交还之后底座要接上，脸不能空着");
  play(runtime, "sad", 5);
  assert.equal(valueOf(influences, dict, "Joy_A"), 0);
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15, "没指定的情绪该照常走通用底座");
});

test("情绪撤得比这一下还早，脸就得跟着撤", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Joy_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["Joy_A"] });
  play(runtime, "happy", 0.5);
  assert.equal(valueOf(influences, dict, "Joy_A"), 1);
  play(runtime, "neutral", 1 / 60);
  assert.equal(valueOf(influences, dict, "Joy_A"), 0, "情绪都没了，这张脸还挂着");
});

test("整脸表情占着脸的时候，底座仍然全程在算", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Joy_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["Joy_A"] });
  play(runtime, "happy", 2);
  assert.equal(maxOf(influences, dict, EYE_CHANNEL), 0, "整脸表情期间底座不该往脸上写");
  runtime.setEmotionOverrides({});
  play(runtime, "happy", 1 / 60);
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15, "交还当下底座是空的，脸会闪一下");
});

test("整脸表情不挡眨眼和口型", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Joy_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["Joy_A"] });
  play(runtime, "happy", 1, 1);
  assert.ok(valueOf(influences, dict, "あ") > 0.9, "说话时元音要照常拿到嘴");
  assert.equal(valueOf(influences, dict, "Joy_A"), 1, "说话不该把整脸表情压下去");
});

test("指到模型没有的 morph 就当没指定，不是把脸弄空", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["维斯卡（没有 照れ/なごみ/涙）"]!);
  runtime.setEmotionOverrides({ happy: ["Joy_A"] });
  settle(runtime, "happy", 0);
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15, "指了个不存在的表情，结果整张脸不动了");
});

test("指定过的情绪即使底座全缺也算能演", () => {
  const { runtime } = runtimeFor(["Joy_A"]);
  runtime.setEmotionOverrides({ happy: ["Joy_A"] });
  assert.ok(runtime.diagnostics().emotions.includes("happy"));
});

test("表情已经占了眼皮时，眨眼必须让位——不然眼皮被推穿", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["维斯卡（没有 照れ/なごみ/涙）"]!);
  let worst = 0;
  for (let i = 0; i < 600; i++) {
    runtime.update(1 / 60, "happy", 0, 0.6);
    worst = Math.max(worst, valueOf(influences, dict, "笑い") + valueOf(influences, dict, "まばたき"));
  }
  assert.ok(worst <= 1.02, `笑眼和眨眼叠到了 ${worst.toFixed(2)}，眼皮会被推穿`);
});

test("没有表情占着眼皮时，眨眼照常眨满", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["维斯卡（没有 照れ/なごみ/涙）"]!);
  let peak = 0;
  for (let i = 0; i < 900; i++) {
    runtime.update(1 / 60, "neutral", 0, 1);
    peak = Math.max(peak, valueOf(influences, dict, "まばたき"));
  }
  assert.ok(peak > 0.9, `中性时眨眼只到 ${peak.toFixed(2)}，被误压了`);
});

test("用户指定的整脸表情一律算它占着眼皮", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Joy_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["Joy_A"] });
  let worst = 0;
  for (let i = 0; i < 600; i++) {
    runtime.update(1 / 60, "happy", 0, 0.6);
    worst = Math.max(worst, valueOf(influences, dict, "Joy_A") + valueOf(influences, dict, "まばたき"));
  }
  assert.ok(worst <= 1.02, `整脸表情和眨眼叠到了 ${worst.toFixed(2)}`);
});

test("情绪切换途中，两张脸加眨眼也不许超过一个眼皮的行程", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Joy_A", "Sad_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["Joy_A"], sad: ["Sad_A"] });
  let worst = 0;
  const total = () => valueOf(influences, dict, "Joy_A") + valueOf(influences, dict, "Sad_A")
    + valueOf(influences, dict, "まばたき");
  for (let round = 0; round < 6; round++) {
    const emo = round % 2 ? "sad" : "happy";
    for (let i = 0; i < 200; i++) { runtime.update(1 / 60, emo, 0, 0.6); worst = Math.max(worst, total()); }
  }
  assert.ok(worst <= 1.02, `切换途中眼皮叠到了 ${worst.toFixed(2)}`);
});

test("底座情绪之间来回切也不许把眼皮叠爆", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["维斯卡（没有 照れ/なごみ/涙）"]!);
  let worst = 0;
  const total = () => valueOf(influences, dict, "笑い") + valueOf(influences, dict, "じと目")
    + valueOf(influences, dict, "びっくり") + valueOf(influences, dict, "まばたき");
  for (const emo of ["happy", "sad", "surprised", "sleepy", "happy", "speechless"]) {
    for (let i = 0; i < 150; i++) { runtime.update(1 / 60, emo, 0, 0.5); worst = Math.max(worst, total()); }
  }
  assert.ok(worst <= 1.02, `来回切之后眼皮叠到了 ${worst.toFixed(2)}`);
});

test("整脸表情永远只有 0 或 1，中间值会让那片脸沉回头里", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Joy_A", "Sad_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["Joy_A"], sad: ["Sad_A"] });
  const seen = new Set<number>();
  for (const emo of ["happy", "sad", "happy", "neutral", "sad"]) {
    for (let i = 0; i < 200; i++) {
      runtime.update(1 / 60, emo, i % 40 === 0 ? 1 : 0, 0.4);
      for (const n of ["Joy_A", "Sad_A"]) seen.add(+valueOf(influences, dict, n).toFixed(3));
    }
  }
  assert.deepEqual([...seen].sort(), [0, 1], `出现过中间值：${[...seen].sort().join(", ")}`);
});

function settleMood(runtime: MmdExpressionRuntime, emotion: string, mood: number, mouth = 0) {
  for (let i = 0; i < 400; i++) runtime.update(1 / 60, emotion, mouth, 0.6, mood);
}

test("平静不等于空脸：没有当下情绪时，脸上留着今天的心情", () => {
  for (const [label, names] of Object.entries(MODELS)) {
    const { runtime, influences, dict } = runtimeFor(names);
    settleMood(runtime, "neutral", 0);
    assert.equal(maxOf(influences, dict, EYE_CHANNEL), 0, `${label} 心情不好不坏时该是真的空脸`);

    settleMood(runtime, "neutral", 0.8);
    assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.05, `${label} 心情好，平静时脸上却什么都没剩`);
    assert.ok(runtime.diagnostics().moodTint > 0, `${label} 诊断没报出心情底色`);

    settleMood(runtime, "neutral", -0.8);
    assert.ok(valueOf(influences, dict, "困る") > 0.1, `${label} 心情低落时眉毛该耷下来`);
    assert.ok(runtime.diagnostics().moodTint < 0);
  }
});

test("心情底色是底色不是发作：比同名情绪淡得多，而且不冲登场包络", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例3D角色A"]!);
  settleMood(runtime, "happy", 0);
  const emo = valueOf(influences, dict, "にこり");
  settleMood(runtime, "neutral", 1);
  const tint = valueOf(influences, dict, "にこり");
  assert.ok(tint > 0.05 && tint < emo * 0.8, `心情底色 ${tint.toFixed(2)} 和真的开心 ${emo.toFixed(2)} 分不开`);

  const fresh = runtimeFor(MODELS["示例3D角色A"]!);
  let peak = 0;
  for (let i = 0; i < 60; i++) {
    fresh.runtime.update(1 / 60, "neutral", 0, 0.6, 1);
    peak = Math.max(peak, valueOf(fresh.influences, fresh.dict, "笑い"));
  }
  const held = valueOf(fresh.influences, fresh.dict, "笑い");
  assert.ok(peak <= held + 0.01, `心情底色登场时冲到了 ${peak.toFixed(2)}，常态才 ${held.toFixed(2)}`);
});

test("有当下情绪时，心情底色让开——不许两套配方叠成一张说不清的脸", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例3D角色A"]!);
  settleMood(runtime, "happy", -1);
  assert.equal(valueOf(influences, dict, "困る"), 0, "开心的脸上混进了坏心情的眉毛");
  assert.ok(valueOf(influences, dict, "にこり") > 0.5, "当下情绪该原样演，不被心情稀释");
  assert.equal(runtime.diagnostics().moodTint, 0, "有当下情绪时不该报心情底色");
});

test("心情底色照样受眼皮预算约束，不能把眨眼挤没", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例角色B（嘴部标准 morph 全无）"]!);
  let worst = 0;
  for (let i = 0; i < 900; i++) {
    runtime.update(1 / 60, "neutral", 0, 0.6, 1);
    worst = Math.max(worst, valueOf(influences, dict, "笑い") + valueOf(influences, dict, "まばたき"));
  }
  assert.ok(worst <= 1.02, `心情底色和眨眼叠到了 ${worst.toFixed(2)}`);
});

test("情绪强度只压【留下多少】，绝不压登场那一下", () => {
  const shots = [0.3, 0.9].map((intensity) => {
    const { runtime, influences, dict } = runtimeFor(MODELS["示例3D角色A"]!);
    let peak = 0;
    for (let i = 0; i < 40; i++) {
      runtime.update(1 / 60, "happy", 0, 0.6, 0, intensity);
      peak = Math.max(peak, valueOf(influences, dict, "笑い"));
    }
    for (let i = 0; i < 400; i++) runtime.update(1 / 60, "happy", 0, 0.6, 0, intensity);
    return { peak, held: valueOf(influences, dict, "笑い") };
  });
  const [weak, strong] = shots as [{ peak: number; held: number }, { peak: number; held: number }];
  assert.ok(Math.abs(weak.peak - strong.peak) < 0.05,
    `登场那一下被强度压掉了：弱 ${weak.peak.toFixed(2)} vs 强 ${strong.peak.toFixed(2)}`);
  assert.ok(weak.peak > 0.6, "登场那一下无论强弱都得看得见");
  assert.ok(strong.held > weak.held * 1.25,
    `强弱在余韵上分不开：弱 ${weak.held.toFixed(2)} vs 强 ${strong.held.toFixed(2)}`);
});

test("再弱的情绪也留得下痕迹，不许被压成空脸", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例角色B（嘴部标准 morph 全无）"]!);
  for (let i = 0; i < 400; i++) runtime.update(1 / 60, "happy", 0, 0.6, 0, 0);
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.05, "强度 0 把脸压没了");
  assert.equal(runtime.diagnostics().moodTint, 0, "有当下情绪时不该报心情底色");
});

test("待机神态（固定送 0.35 强度）落成一层淡底色，不是发作", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例3D角色A"]!);
  for (let i = 0; i < 400; i++) runtime.update(1 / 60, "happy", 0, 0.6, 0, 0.35);
  const vibe = valueOf(influences, dict, "笑い");
  for (let i = 0; i < 400; i++) runtime.update(1 / 60, "happy", 0, 0.6, 0, 1);
  const full = valueOf(influences, dict, "笑い");
  assert.ok(vibe > 0.05 && vibe < full * 0.75, `神态 ${vibe.toFixed(2)} 和真情绪 ${full.toFixed(2)} 分不开`);
  assert.ok(vibe < 0.4, `神态落在 ${vibe.toFixed(2)}，进了"睁不开眼"那个中间地带`);
});

test("一种情绪可以绑一组 morph——MMD 的表情本来就要组合着用", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "星目", "eye off"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["星目", "eye off"] });
  play(runtime, "happy", 1);
  assert.equal(valueOf(influences, dict, "星目"), 1, "贴片没上脸");
  assert.equal(valueOf(influences, dict, "eye off"), 1, "配套的『把原眼睛藏起来』没跟着开");
  assert.equal(valueOf(influences, dict, "笑い"), 0, "这期间底座不许往同一张脸上写");

  play(runtime, "neutral", 1 / 60);
  assert.equal(valueOf(influences, dict, "星目"), 0);
  assert.equal(valueOf(influences, dict, "eye off"), 0, "整组要一起撤，不能剩一个挂着");
});

test("组里指到模型没有的那个就跳过，剩下的照常演", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "星目"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["星目", "eye off"] });
  play(runtime, "happy", 1);
  assert.equal(valueOf(influences, dict, "星目"), 1, "因为组里有个不存在的就整组作废了");
  assert.ok(runtime.diagnostics().emotions.includes("happy"));
});

test("整组一个都不存在时退回通用底座", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例角色B（嘴部标准 morph 全无）"]!);
  runtime.setEmotionOverrides({ happy: ["星目", "eye off"] });
  settle(runtime, "happy", 0);
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15, "整组都没有时该照常走底座");
});

test("整脸占着脸时，诊断不许把没写出去的底座也报出来", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Joy_A"];
  const { runtime } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["Joy_A"] });
  play(runtime, "happy", 1);
  const shown = runtime.activeMorphs().map((m) => m.name);
  assert.deepEqual(shown.filter((n) => !n.includes("整脸") && !n.startsWith("眼皮")), [],
    `整脸期间还报了底座：${shown.join("、")}`);
  assert.ok(shown.includes("Joy_A(整脸)"));
});

test("点睛不看当前情绪，推上去就演一拍", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Surprised_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  play(runtime, "sad", 3);
  assert.ok(runtime.playAccent(["Surprised_A"]), "推不上去");
  play(runtime, "sad", 0.5);
  assert.equal(valueOf(influences, dict, "Surprised_A"), 1, "点睛没上脸");
  assert.equal(maxOf(influences, dict, EYE_CHANNEL), 0, "点睛期间底座不许往同一张脸上写");

  play(runtime, "sad", 3);
  assert.equal(valueOf(influences, dict, "Surprised_A"), 0, "点睛演完没收回去");
  assert.ok(maxOf(influences, dict, EYE_CHANNEL) > 0.15, "收回之后该交还给底座");
});

test("点睛压过情绪映射的整脸表情——事件比心情更该被看见", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Joy_A", "Surprised_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.setEmotionOverrides({ happy: ["Joy_A"] });
  play(runtime, "happy", 0.5);
  assert.equal(valueOf(influences, dict, "Joy_A"), 1);
  runtime.playAccent(["Surprised_A"]);
  play(runtime, "happy", 0.2);
  assert.equal(valueOf(influences, dict, "Surprised_A"), 1, "点睛没压过情绪映射");
  assert.equal(valueOf(influences, dict, "Joy_A"), 0, "两张脸同时挂着了");
});

test("模型没有这张脸时点睛安静失败，让调用方去回退", () => {
  const { runtime } = runtimeFor(MODELS["维斯卡（没有 照れ/なごみ/涙）"]!);
  assert.equal(runtime.playAccent(["Surprised_A"]), false);
  assert.equal(runtime.playAccent([]), false);
});

test("点睛占着脸时，眨眼照样要让位", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Surprised_A"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.playAccent(["Surprised_A"]);
  let worst = 0;
  for (let i = 0; i < 120; i++) {
    runtime.update(1 / 60, "neutral", 0, 0.6);
    worst = Math.max(worst, valueOf(influences, dict, "Surprised_A") + valueOf(influences, dict, "まばたき"));
  }
  assert.ok(worst <= 1.02, `点睛和眨眼叠到了 ${worst.toFixed(2)}`);
});

test("动作配的表情和动作【同时】演，各走各的时长", () => {
  const names = [...MODELS["示例角色B（嘴部标准 morph 全无）"]!, "Angry_A", "eye off"];
  const { runtime, influences, dict } = runtimeFor(names);
  runtime.playAccent(["Angry_A", "eye off"]);
  play(runtime, "neutral", 0.5);
  assert.equal(valueOf(influences, dict, "Angry_A"), 1, "配的表情没上脸");
  assert.equal(valueOf(influences, dict, "eye off"), 1, "配了一组时没整组上");

  play(runtime, "neutral", 3);
  assert.equal(valueOf(influences, dict, "Angry_A"), 0, "表情该演一拍就收，不跟着动作一直挂");
});

test("5-vowel visemes drive あ/い/う/え/お independently and duck emotional mouth morphs", () => {
  const { runtime, influences, dict } = runtimeFor(MODELS["示例3D角色A"]!);
  settle(runtime, "happy", 0);
  const quietSmileMouth = valueOf(influences, dict, "口角上げ");
  assert.ok(quietSmileMouth > 0.2);

  for (let i = 0; i < 60; i++) {
    runtime.update(1 / 60, "happy", 0, 0.6, 0, 1, { aa: 0.15, ih: 0.1, ou: 0.85, ee: 0.2, oh: 0.45 });
  }
  assert.ok(Math.abs(valueOf(influences, dict, "あ") - 0.15) < 0.01);
  assert.ok(Math.abs(valueOf(influences, dict, "い") - 0.1) < 0.01);
  assert.ok(Math.abs(valueOf(influences, dict, "う") - 0.85) < 0.01);
  assert.ok(Math.abs(valueOf(influences, dict, "え") - 0.2) < 0.01);
  assert.ok(Math.abs(valueOf(influences, dict, "お") - 0.45) < 0.01);
  assert.ok(valueOf(influences, dict, "口角上げ") < quietSmileMouth * 0.3, "5 元音说话时情绪嘴型应让位");
});
