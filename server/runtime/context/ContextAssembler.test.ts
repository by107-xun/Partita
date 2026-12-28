import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleConversationContext } from "./ContextAssembler";
import { formatConversationContext } from "./ContextFormatter";
import { legacyProfileCandidates } from "./LegacyContextAdapter";
import { resolveContextRolloutMode, selectConversationMessages } from "./ContextRollout";
import { logContextDarkLaunch } from "./ContextTrace";
import type {
  ContextBudget,
  ContextCandidate,
  ConversationContextRequest,
} from "./ContextTypes";
import { createInitialRuntimeState } from "../state/RuntimeState";
import type { RuntimeIdentity } from "../state/RuntimeIdentity";

const identity: RuntimeIdentity = {
  userId: "local-user",
  companionId: "partita",
  conversationId: "default",
  sessionId: "session-1",
  deviceId: "desktop-pet",
};

function request(candidates: ContextCandidate[], overrides: Partial<ConversationContextRequest> = {}): ConversationContextRequest {
  return {
    identity,
    userMessage: "我们今天吃火锅吧",
    mode: "conversation",
    persona: "Persona core",
    runtimeState: createInitialRuntimeState(identity, 1_000),
    runtimeStateText: "Runtime state",
    recentConversation: [{ role: "user", content: "我们今天吃火锅吧" }],
    candidates,
    ...overrides,
  };
}

test("relevant legacy preference enters while unrelated preference is suppressed", () => {
  const candidates = legacyProfileCandidates([
    "· [名字] 用户叫小明",
    "· [喜好] 用户喜欢吃火锅",
    "· [喜好] 用户喜欢蓝色鼠标垫",
  ].join("\n"));
  const result = assembleConversationContext(request(candidates));

  assert.deepEqual(result.blocks.map((block) => block.id), [
    "persona:core",
    "runtime:state",
    "legacy-profile:1",
    "legacy-profile:2",
  ]);
  const unrelated = result.trace.find((entry) => entry.candidateId === "legacy-profile:3");
  assert.equal(unrelated?.decision, "rejected");
  assert.deepEqual(unrelated?.reasons, ["rejected:irrelevant"]);
});

test("stable biography enters as profile core without depending on dialogue inference", () => {
  const candidates = legacyProfileCandidates([
    "· [名字] 用户叫小明",
    "· [其他] 本科专业是工商管理",
    "· [其他] 9月即将开学读研",
    "· [喜好] 喜欢看赛车",
  ].join("\n"));
  const result = assembleConversationContext(request(candidates, { userMessage: "今天心情怎么样？" }));

  const biography = result.blocks.find((block) => block.id === "legacy-profile:2");
  assert.equal(biography?.kind, "profile_core");
  assert.equal(biography?.reasonCodes.includes("selected:high_priority"), true);
  assert.equal(result.blocks.some((block) => block.id === "legacy-profile:3"), false);
  assert.equal(result.blocks.some((block) => block.id === "legacy-profile:4"), false);
});

test("near-duplicate preferences keep the more complete candidate", () => {
  const candidates = legacyProfileCandidates([
    "· [喜好] 喜欢看无畏契约比赛，常看TeamC和FNC",
    "· [喜好] 喜欢看无畏契约比赛，常看TeamC、FNC、TeamB、G2、TH和LEV等战队",
    "· [喜好] 喜欢吃巧克力",
  ].join("\n")).map((candidate) => ({ ...candidate, relevance: 0.8 }));
  const result = assembleConversationContext(request(candidates));

  assert.equal(result.blocks.some((block) => block.id === "legacy-profile:2"), true);
  assert.equal(result.blocks.some((block) => block.id === "legacy-profile:1"), false);
  assert.deepEqual(
    result.trace.find((entry) => entry.candidateId === "legacy-profile:1")?.reasons,
    ["rejected:duplicate"],
  );
});

test("superseded and contradicted candidates stay out of normal context", () => {
  const result = assembleConversationContext(request([
    {
      id: "belief:old",
      kind: "memory_fact",
      text: "Old belief",
      source: "belief",
      relevance: 1,
      status: "superseded",
    },
    {
      id: "belief:conflicted",
      kind: "memory_fact",
      text: "Conflicted belief",
      source: "belief",
      relevance: 1,
      status: "contradicted",
    },
  ]));

  assert.equal(result.blocks.some((block) => block.id.startsWith("belief:")), false);
  assert.deepEqual(
    result.trace.find((entry) => entry.candidateId === "belief:old")?.reasons,
    ["rejected:superseded"],
  );
  assert.deepEqual(
    result.trace.find((entry) => entry.candidateId === "belief:conflicted")?.reasons,
    ["rejected:contradicted"],
  );
});

test("stale current location is formatted only as last-known information", () => {
  const result = assembleConversationContext(request([{
    id: "location:last",
    kind: "world_state",
    text: "用户位于实验楼",
    source: "location",
    relevance: 0.8,
    confidence: 0.9,
    freshness: "stale",
    temporalScope: "current",
  }], { userMessage: "我刚才在哪？" }));
  const block = result.blocks.find((item) => item.id === "location:last");
  const formatted = formatConversationContext(result);

  assert.equal(block?.framing, "last_known");
  assert.equal(block?.reasonCodes.includes("selected:last_known"), true);
  assert.equal(formatted.some((message) => message.content.includes("不代表现在仍然如此")), true);
});

test("budget selection is deterministic and reports truncation and rejection", () => {
  const budget: ContextBudget = {
    maxTotalChars: 45,
    maxBlocks: 4,
    maxBlockChars: 12,
    perKind: { memory_episode: { maxItems: 1, maxChars: 10 } },
  };
  const candidates: ContextCandidate[] = [
    {
      id: "episode:lower",
      kind: "memory_episode",
      text: "lower priority episode",
      source: "fixture",
      relevance: 0.7,
      priority: 50,
    },
    {
      id: "episode:higher",
      kind: "memory_episode",
      text: "higher priority episode",
      source: "fixture",
      relevance: 0.9,
      priority: 70,
    },
  ];
  const result = assembleConversationContext(request(candidates, {
    persona: "persona",
    runtimeStateText: "state",
    budget,
  }));

  assert.deepEqual(result.blocks.map((block) => block.id), ["persona:core", "runtime:state", "episode:higher"]);
  assert.equal(result.blocks[2]?.text.length, 10);
  assert.equal(result.blocks[2]?.reasonCodes.includes("selected:truncated"), true);
  assert.deepEqual(
    result.trace.find((entry) => entry.candidateId === "episode:lower")?.reasons,
    ["rejected:kind_item_budget"],
  );
  assert.equal(result.budget.selectedChars <= budget.maxTotalChars, true);
});

test("formatted key block order stays stable before recent conversation", () => {
  const result = assembleConversationContext(request([
    { id: "memory:1", kind: "memory_episode", text: "火锅往事", source: "fixture", relevance: 1 },
    { id: "work:1", kind: "work_result", text: "工作完成", source: "fixture", priority: 95 },
    { id: "focus:1", kind: "focus", text: "正在准备晚饭", source: "fixture", priority: 90 },
    { id: "anchor:1", kind: "conversation_anchor", text: "优先回应当前消息", source: "fixture", required: true },
    { id: "constraint:1", kind: "explicit_constraint", text: "不要放香菜", source: "fixture" },
  ]));

  assert.deepEqual(result.blocks.map((block) => block.id), [
    "persona:core",
    "runtime:state",
    "constraint:1",
    "focus:1",
    "work:1",
    "memory:1",
    "anchor:1",
  ]);
  assert.equal(formatConversationContext(result).at(-1)?.role, "user");
});

test("formatter preserves memory, rule, environment, and search safety semantics", () => {
  const result = assembleConversationContext(request([
    { id: "episode:1", kind: "memory_episode", text: "[六月] 用户当时在赶火车", source: "fixture", relevance: 1, temporalScope: "historical" },
    { id: "rule:1", kind: "memory_rule", text: "比赛采用十二分赛点", source: "fixture", relevance: 1 },
    { id: "environment:1", kind: "environment", text: "窗口标题：直播页面", source: "fixture", relevance: 1 },
    { id: "search:1", kind: "external_search", text: "检索结果", source: "fixture", relevance: 1 },
  ]));
  const text = formatConversationContext(result).map((message) => message.content).join("\n");

  assert.match(text, /不得把旧事件描述成正在发生/);
  assert.match(text, /确认后才能迁移/);
  assert.match(text, /不要抖出窗口标题/);
  assert.match(text, /搜不到不等于不存在/);
});

test("rollout defaults active and provides shadow, legacy, and failure fallback", () => {
  const legacy = [{ role: "system" as const, content: "legacy" }];
  const assembled = [{ role: "system" as const, content: "assembled" }];

  assert.equal(resolveContextRolloutMode(undefined), "active");
  assert.equal(resolveContextRolloutMode("shadow"), "shadow");
  assert.equal(resolveContextRolloutMode(undefined, "0"), "legacy");
  assert.deepEqual(selectConversationMessages("active", legacy, assembled), {
    messages: assembled,
    source: "assembler",
  });
  assert.equal(selectConversationMessages("shadow", legacy, assembled).source, "legacy");
  assert.equal(selectConversationMessages("active", legacy, null).source, "legacy_fallback");
});

test("dark-launch logs include decisions but never candidate or conversation text", () => {
  const secret = "PRIVATE-CANDIDATE-CONTENT";
  const userSecret = "PRIVATE-USER-CONTENT";
  const result = assembleConversationContext(request([{
    id: "private:1",
    kind: "transient",
    text: secret,
    source: "fixture",
    priority: 90,
  }], {
    userMessage: userSecret,
    recentConversation: [{ role: "user", content: userSecret }],
  }));
  const assembled = formatConversationContext(result);
  const lines: string[] = [];
  const summary = logContextDarkLaunch(result, request([]).recentConversation, assembled, (line) => lines.push(line));

  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.includes("private:1"), true);
  assert.equal(lines[0]?.includes(secret), false);
  assert.equal(lines[0]?.includes(userSecret), false);
  assert.equal(summary.selectedIds.includes("private:1"), true);
});

test("★ 本轮真实发生的动作必须照着说，不能等用户问", () => {
  const result = assembleConversationContext(request([
    { id: "work:now", kind: "work_result", text: "【干活·先确认】你已经把活派出去了，跟主人确认一句", source: "fixture", priority: 98 },
  ]));
  const text = formatConversationContext(result).map((m) => m.content).join("\n");

  assert.doesNotMatch(text, /用户问起结果或进展时据此回答/,
    "这句是【背景】那半的规矩，套在本轮动作上等于让它闭嘴");
  assert.match(text, /这一轮真实发生的动作以这里为准/);
  assert.match(text, /哪怕你上一轮对同一件事说过相反的话/,
    "★同一句话它照抄了自己上一轮的答案——历史比一条注入更响，得明写压过它");
  assert.match(text, /未发生的动作不得声称已经完成/, "反向那条别丢了");
});

test("★ 递过来的东西那一档，绝不能是「问了再说」", () => {
  const result = assembleConversationContext(request([
    { id: "given:1", kind: "given_by_user", text: "主人拖了个文件给你", source: "fixture", priority: 99 },
  ]));
  const text = formatConversationContext(result).map((m) => m.content).join("\n");
  assert.match(text, /这一轮必须先回应它/);
  assert.match(text, /哪怕他一个字都没说/, "★他很可能只拖了个文件、一个字没打");
});

test("★ 正在跑的活单独一档 —— 别跟「最近跑过的」揉成一块", async () => {
  const result = assembleConversationContext(request([
    { id: "run:1", kind: "work_running", text: "「干活的手」已经跑了 60 秒，还没有结果。", source: "fixture", priority: 97 },
    { id: "led:1", kind: "work_result", text: "【你真正跑过的活·两小时内】…", source: "fixture", priority: 96 },
  ]));
  const texts = formatConversationContext(result).map((m) => m.content);
  const running = texts.find((t) => t.includes("你现在正在办的事")) ?? "";
  assert.ok(running, "得是独立一块——真机里两段揉成 872 字，它只挑对了一半");
  assert.match(running, /不许说已经办完了/);
  assert.match(running, /不许说"我还没动手"/,
    "★真机原话：「对，还没好。刚才光顾着跟你贫嘴了，还没真动手」——后半句是错的，活正在跑");
  assert.doesNotMatch(running, /你真正跑过的活/, "两档不能合并");
});

test("★★ 待办那一块带着规矩：表里没有就不许说记下了（）", () => {
  const out = formatConversationContext({
    blocks: [{ id: "transient:todo-ledger", kind: "todo_ledger", source: "todo_ledger", text: "他现在没有记着的待办。", framing: "direct", priority: 96, score: 1, reasonCodes: [] }],
    recentConversation: [],
  } as never);
  const all = JSON.stringify(out);
  assert.match(all, /唯一真源/);
  assert.match(all, /不许说/);
  assert.match(all, /他现在没有记着的待办/);
});

test("本轮查到的原始记录(retrieved_record)：不被包成「历史背景」，权威规则在栏头、长了也砍不掉（2026-10-09 真机编时间戳）", () => {
  const rows = Array.from({ length: 60 }, (_, i) => `昨天 1${i % 10}:0${i % 6} 甲：第${i}条消息内容占位`).join("\n");
  const result = assembleConversationContext(request([{
    id: "transient:wechat-lookup",
    kind: "retrieved_record",
    text: `【微信·按需查】主人问起和「甲」的聊天。\n${rows}`,
    source: "wechat_lookup",
    required: true,
    relevance: 1,
    confidence: 1,
    temporalScope: "current",
    priority: 96,
  }], { userMessage: "他几点发的", recentConversation: [{ role: "assistant", content: "最新那条是昨晚 22:47 发的" }, { role: "user", content: "他几点发的" }] }));
  const block = result.blocks.find((b) => b.kind === "retrieved_record");
  assert.ok(block, "记录必须进上下文");
  assert.equal(block!.framing, "direct", "不许被标成 historical");
  const msgs = formatConversationContext(result);
  const sys = msgs.find((m) => m.role === "system" && m.content.includes("本轮刚查到的原始记录"));
  assert.ok(sys, "要有专门的栏头");
  assert.ok(!sys!.content.includes("历史信息，只能作为回忆或背景"), "不许被包成历史背景");
  assert.match(sys!.content, /以这里为准/);
  assert.match(sys!.content, /当场改口/);
  assert.match(sys!.content, /置信度：高/);
});

test("🌐 contextHub 注入统一此刻与未来日程后，不再把当日状态与手表体征挤出 world_state 配额（2026-12-08）", () => {
  const result = assembleConversationContext(request([
    { id: "hub:present-unified", kind: "world_state", text: "【统一此刻视图】：当前活跃设备：电脑；当前位置：实验室。", source: "context_hub_present", confidence: 0.9, priority: 72, contextMatch: 0.45, freshness: "fresh" },
    { id: "hub:future-schedule", kind: "world_state", text: "【统一未来日程】：今日课表 14:00–15:30 天体力学。", source: "context_hub_future", confidence: 0.9, priority: 70, contextMatch: 0.4, freshness: "fresh" },
    { id: "world:recent-activity", kind: "world_state", text: "近期在电脑上：写了 40 分钟论文代码。", source: "recent_activity", confidence: 0.85, priority: 64, contextMatch: 0.55, freshness: "fresh" },
    { id: "world:owner-day-state", kind: "world_state", text: "今日状态：上午在自习，下午有一节专业课。", source: "owner_day_state", confidence: 0.8, priority: 62, contextMatch: 0.45, freshness: "fresh" },
    { id: "world:watch-health", kind: "world_state", text: "手表体征背景：佩戴中，心率平稳。", source: "watch_health", confidence: 0.85, priority: 56, contextMatch: 0.45, freshness: "fresh" },
  ], { userMessage: "有点饿了" }));
  const ids = new Set(result.blocks.map((b) => b.id));
  assert.ok(ids.has("hub:present-unified"), "统一此刻视图入围");
  assert.ok(ids.has("hub:future-schedule"), "统一未来日程入围");
  assert.ok(ids.has("world:owner-day-state"), "当日综合状态不被挤掉");
  assert.ok(ids.has("world:watch-health"), "手表体征背景不被挤掉");
});

test("⚡ Prefix KV Cache 优化：静态前缀（persona_core / explicit_constraint / profile_core）固定前置且跨轮逐字节一致，动态状态与时钟全部后置", () => {
  const staticCandidates: ContextCandidate[] = [
    { id: "constraint:b", kind: "explicit_constraint", text: "不要凌晨打扰", source: "rule", priority: 90 },
    { id: "constraint:a", kind: "explicit_constraint", text: "回复保持口语简短", source: "rule", priority: 90 },
    { id: "profile:2", kind: "profile_core", text: "本科专业是计算机科学", source: "profile", priority: 90, relevance: 0.4 },
    { id: "profile:1", kind: "profile_core", text: "平时习惯用中文交流", source: "profile", priority: 90, relevance: 0.4 },
  ];

  const turn1 = formatConversationContext(assembleConversationContext(request([
    ...staticCandidates,
    { id: "env:1", kind: "environment", text: "当前窗口：编辑器 A", source: "env", relevance: 1 },
    { id: "time:1", kind: "current_time", text: "现在是 10:01", source: "clock", required: true },
    { id: "anchor:1", kind: "conversation_anchor", text: "优先回应当前对话", source: "policy", required: true },
  ], {
    userMessage: "聊聊计算机科学吧",
    runtimeStateText: "情绪 0.50，精力 0.80",
    recentConversation: [{ role: "user", content: "聊聊计算机科学吧" }],
  })));

  const turn2 = formatConversationContext(assembleConversationContext(request([
    ...staticCandidates,
    { id: "env:1", kind: "environment", text: "当前窗口：浏览器 B", source: "env", relevance: 1 },
    { id: "time:1", kind: "current_time", text: "现在是 10:09", source: "clock", required: true },
    { id: "anchor:1", kind: "conversation_anchor", text: "优先回应当前对话", source: "policy", required: true },
  ], {
    userMessage: "今天好累啊",
    runtimeStateText: "情绪 0.35，精力 0.40",
    recentConversation: [{ role: "user", content: "今天好累啊" }],
  })));

  assert.equal(turn1[0]?.content, turn2[0]?.content, "persona_core 逐字节一致");
  assert.equal(turn1[1]?.content, turn2[1]?.content, "explicit_constraint 逐字节一致");
  assert.equal(turn1[2]?.content, turn2[2]?.content, "profile_core 逐字节一致（不受单轮相关性得分抖动）");
  assert.match(turn1[1]!.content, /明确表达过的边界/);
  assert.match(turn1[2]!.content, /长期人物画像/);

  const runtimeIdx = turn1.findIndex((m) => m.content.includes("情绪 0.50"));
  const timeIdx = turn1.findIndex((m) => m.content.includes("现在是 10:01"));
  const anchorIdx = turn1.findIndex((m) => m.content.includes("真正正在进行的对话"));
  assert.ok(runtimeIdx >= 3, "动态 runtime_state 不得插在静态前缀中间破坏 KV Cache");
  assert.ok(timeIdx > runtimeIdx, "current_time 位于动态区尾部");
  assert.equal(anchorIdx, turn1.length - 2, "conversation_anchor 紧贴 recentConversation 之前");
  assert.equal(turn1.at(-1)?.role, "user");
});
