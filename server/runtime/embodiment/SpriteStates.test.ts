import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { HEADROOM_PX, BOTTOM_RESERVE_MAX_PX, BOTTOM_RESERVE_RATIO, bottomReservePx } from "../../../src/embodiment/stageFraming";
import { EMOTION_KEYS, EMOTION_LABELS } from "../../../shared/embodiment/Emotions";
import {
  SPRITE_EMOTION_KEYS, SPRITE_SLOTS, SPRITE_STATE_KEYS,
  isSpriteState, spriteSlotGroups,
} from "../../../shared/embodiment/SpriteStates";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("★ 立绘的情绪槽必须盖住大脑真会发的每一种——当初就是这儿漏了 13 项没人发现", () => {
  const covered = new Set([...SPRITE_EMOTION_KEYS, "default", "sleepy"]);
  const missing = EMOTION_KEYS.filter((e) => !covered.has(e) && e !== "neutral");
  assert.deepEqual(missing, [], `大脑会发这些情绪，立绘却没地方配图：${missing.join("、")}`);
});

test("反过来也不许多：立绘不该有大脑发不出来的情绪槽", () => {
  const known = new Set<string>(EMOTION_KEYS);
  const extra = SPRITE_EMOTION_KEYS.filter((k) => !known.has(k));
  assert.deepEqual(extra, [], `这些槽永远等不到信号，等于让作者白画：${extra.join("、")}`);
});

test("每个情绪槽的中文名要跟大脑的标签对得上，不然控制台和日志两套说法", () => {
  for (const k of SPRITE_EMOTION_KEYS) {
    const slot = SPRITE_SLOTS.find((s) => s.key === k)!;
    const label = EMOTION_LABELS[k as keyof typeof EMOTION_LABELS];
    const head = label.replace(/\(.*\)$/, "").trim();
    assert.ok(
      slot.label.includes(head) || head.includes(slot.label.replace(/\s/g, "")),
      `「${k}」控制台叫「${slot.label}」，大脑叫「${label}」——对不上主人会懵`,
    );
  }
});

test("状态键必须干净：导入时按 [a-z]+ 匹配文件名，带数字/连字符的进不来", () => {
  for (const k of SPRITE_STATE_KEYS) {
    assert.match(k, /^[a-z]+$/, `「${k}」不符合导入正则，作者传了也会被默默丢掉`);
  }
  assert.equal(new Set(SPRITE_STATE_KEYS).size, SPRITE_STATE_KEYS.length, "键不能重");
  assert.ok(isSpriteState("default"));
  assert.ok(!isSpriteState("随便编的"));
});

test("默认必须排第一——它是所有回退的终点", () => {
  assert.equal(SPRITE_SLOTS[0].key, "default");
  assert.equal(SPRITE_SLOTS.filter((s) => s.tier === "基础").length, 1);
});

test("分组不打散顺序：优先级链是靠声明顺序表达的", () => {
  const groups = spriteSlotGroups();
  const flat = groups.flatMap((g) => g.slots.map((s) => s.key));
  assert.deepEqual(flat, [...SPRITE_STATE_KEYS], "分组只是排版，不该重排优先级");
  const tiers = groups.map((g) => g.name);
  assert.ok(tiers.indexOf("交互") < tiers.indexOf("干活 / 认知"));
  assert.ok(tiers.indexOf("干活 / 认知") < tiers.indexOf("表达"));
  assert.ok(tiers.indexOf("表达") < tiers.indexOf("感知"));
  assert.ok(tiers.indexOf("感知") < tiers.indexOf("生活 / 待机"));
});

test("干活那几档得跟上——它今年变成了会干活的智能体", () => {
  const work = SPRITE_SLOTS.filter((s) => s.tier === "干活 / 认知").map((s) => s.key);
  for (const must of ["done", "failed", "waiting", "working", "thinking"]) {
    assert.ok(work.includes(must), `少了「${must}」——这是真会发生的状态`);
  }
  assert.ok(work.indexOf("done") < work.indexOf("working"));
  assert.ok(work.indexOf("failed") < work.indexOf("working"));
  assert.ok(work.indexOf("waiting") < work.indexOf("working"));
});

test("🔒 状态表只能有一份：别的地方不许再手抄一张", () => {
  for (const rel of ["server/index.ts", "src/admin/Admin.vue", "src/SpriteStage.vue"]) {
    const src = fs.readFileSync(path.join(REPO, rel), "utf8");
    assert.ok(
      !/\[\s*"default"\s*,\s*"happy"/.test(src) && !/new Set\(\[\s*"default"/.test(src),
      `${rel} 里又出现了手抄的状态表——当初两份表差了 13 项就是这么来的`,
    );
  }
});

test("★ 立绘的取景不许再手抄常数——四种身体已经因此框得不一样过", () => {
  const src = fs.readFileSync(path.join(REPO, "src", "SpriteStage.vue"), "utf8");
  assert.ok(src.includes("HEADROOM_PX"), "顶部留白得引共享契约");
  assert.ok(src.includes("bottomReservePx"), "底部留白得引共享契约");
  const code = src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  assert.ok(!/\d+vh/.test(code), "别再用 vh 手算底部留白，那是漂移的来源");
});

test("取景契约本身别被随手改坏", () => {
  assert.equal(HEADROOM_PX, 54, "顶部要放得下气泡");
  assert.equal(BOTTOM_RESERVE_MAX_PX, 120);
  assert.equal(BOTTOM_RESERVE_RATIO, 0.26);
  assert.equal(bottomReservePx(400), 104);
  assert.equal(bottomReservePx(1000), 120);
});

test("★ 情绪词表不许再手抄——曾经有五份，其中两份只剩 5 种", () => {
  const files = [
    "server/index.ts",
    "server/embodiment/avatarAssetsBridge.ts",
    "src/admin/Admin.vue",
    "src/expression.ts",
    "src/SpriteStage.vue",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(REPO, rel), "utf8");
    const code = src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    assert.ok(
      !/"neutral"\s*,\s*"happy"/.test(code) && !/"happy"\s*,\s*"surprised"\s*,\s*"curious"/.test(code),
      `${rel} 里又出现了手抄的情绪词表`,
    );
  }
});

test("大脑给模型归类表情时，19 种都得认——归错成 action 就永远接不上情绪", () => {
  const src = fs.readFileSync(path.join(REPO, "server", "embodiment", "avatarAssetsBridge.ts"), "utf8");
  assert.match(src, /new Set<string>\(EMOTION_KEYS\)/, "归类的校验集得引真源");
  assert.ok(src.includes("EMOTION_KEYS.map((k) => `${k}(${EMOTION_LABELS[k]})`)"), "提示词得列出全部可选情绪");
  assert.ok(!src.includes("5种之外的神情"), "提示词里还留着把神情往 action 塞的旧规则");
});
