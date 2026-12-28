import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeRecentActivity, type RecentSession } from "./screentime";
import { recentActivityCandidate, recentActivityText, screenTimeContextMatch } from "./recentActivityBlock";
import { assembleConversationContext } from "./runtime/context/ContextAssembler";
import type { ContextCandidate } from "./runtime/context/ContextTypes";
import { createInitialRuntimeState } from "./runtime/state/RuntimeState";
import type { RuntimeIdentity } from "./runtime/state/RuntimeIdentity";

const MIN = 60_000;
const T = (h: number, m: number) => Date.UTC(2026, 10, 28, h, m);
const now = T(22, 43);

function gamingNight(): RecentSession[] {
  const s: RecentSession[] = [];
  let t = T(18, 24);
  while (t < T(22, 34)) {
    const end = Math.min(t + 40 * MIN, T(22, 34));
    s.push({ process: "valorant", category: "打游戏", startMs: t, endMs: end, activeSec: (end - t) / 1000 });
    if (end < T(22, 34)) s.push({ process: "weixin", category: "聊天", startMs: end, endMs: end + 2 * MIN, activeSec: 120 });
    t = end + 2 * MIN;
  }
  s.push({ process: "msedge", category: "看视频", startMs: T(22, 34), endMs: now, activeSec: 9 * 60 });
  return s;
}

test("🕰 刚结束 4 小时游戏、切去看视频 9 分钟：一行里有「约9分钟前刚结束了约4小时的打游戏」和此刻在看视频", () => {
  const line = summarizeRecentActivity(gamingNight(), now);
  assert.ok(line.includes("约9分钟前刚结束了约4小时的打游戏（valorant）"), line);
  assert.ok(line.includes("此刻在看视频"), line);
  assert.ok(line.length <= 80, `一行别太长：${line.length} 字`);
  assert.ok(!line.includes("聊天"), "中间切出去回微信那几分钟不算一件事");
});

test("🕰 还在打（切出去看一眼）不会让几小时的游戏从这一行消失；没有长活动就只说此刻；啥都没有就空", () => {
  const sessions = gamingNight().filter((s) => s.process !== "msedge");
  const stillGaming = summarizeRecentActivity(sessions, T(22, 34) + 30_000);
  assert.ok(stillGaming.includes("打游戏"), stillGaming);
  assert.ok(stillGaming.includes("连着约4小时"), stillGaming);

  const shortOnly = summarizeRecentActivity([{ process: "code", category: "写代码", startMs: now - 5 * MIN, endMs: now, activeSec: 300 }], now);
  assert.equal(shortOnly, "此刻在写代码");
  assert.equal(summarizeRecentActivity([{ process: "x", category: "", startMs: now - 5 * MIN, endMs: now, activeSec: 300 }], now), "", "认不出类别不声称");
  assert.equal(summarizeRecentActivity([], now), "");
  assert.equal(summarizeRecentActivity([{ process: "valorant", category: "打游戏", startMs: now - 7 * 3600_000, endMs: now - 3.5 * 3600_000, activeSec: 3 * 3600 }], now), "");
});

const identity: RuntimeIdentity = { userId: "local-user", companionId: "partita", conversationId: "default", sessionId: "s", deviceId: "desktop-pet" };

test("🕰 普通闲聊（不提屏幕 / 干嘛 / 多久）也会被装配器选进去，不再 rejected:irrelevant；文案防失忆也防查岗", () => {
  const line = summarizeRecentActivity(gamingNight(), now);
  const userMessage = "那个表格我弄好了，你帮我记一下";
  const cand = recentActivityCandidate(line, userMessage, false, now)!;
  assert.equal(cand.contextMatch, 0.55);
  assert.equal(recentActivityCandidate(line, "好累啊", false)!.contextMatch, 1);
  assert.equal(recentActivityCandidate("", userMessage, false), null, "没数据 / 隐私模式不带");

  const oldScreen: ContextCandidate = {
    id: "world:screen-time", kind: "world_state", text: "最近屏幕时间统计：今天到现在：打游戏(valorant)累计约4.2小时。",
    source: "screen_time", contextMatch: screenTimeContextMatch(userMessage), confidence: 0.9, temporalScope: "historical", priority: 58,
  };
  const health: ContextCandidate = {
    id: "world:watch-health", kind: "world_state", text: "主人手表的实时体征与穿戴状态（戴着）。", source: "watch_health",
    contextMatch: 0.45, confidence: 0.85, freshness: "fresh", temporalScope: "current", priority: 56,
  };
  const result = assembleConversationContext({
    identity, userMessage, mode: "conversation", persona: "Persona core",
    runtimeState: createInitialRuntimeState(identity, 1_000), runtimeStateText: "Runtime state",
    recentConversation: [{ role: "user", content: userMessage }],
    candidates: [oldScreen, health, cand],
  });
  const ids = result.blocks.map((b) => b.id);
  assert.ok(ids.includes("world:recent-activity"), `应选入：${ids.join(",")}`);
  assert.equal(result.trace.find((t) => t.candidateId === "world:recent-activity")?.decision, "selected");
  assert.deepEqual(result.trace.find((t) => t.candidateId === "world:screen-time")?.reasons, ["rejected:irrelevant"]);

  const text = recentActivityText(line);
  assert.ok(text.includes("刚忙完"), "点名不许问出相反的寒暄");
  assert.ok(text.includes("查岗"), "也不许查岗");
});

test("🕰 屏幕时间块：聊到今天 / 累 / 玩放宽到 0.5，问多久 / 屏幕照旧 1，别的照旧 0", () => {
  assert.equal(screenTimeContextMatch("今天打了多久"), 1);
  assert.equal(screenTimeContextMatch("今天好累"), 0.5);
  assert.equal(screenTimeContextMatch("太晚了不玩了"), 0.5);
  assert.equal(screenTimeContextMatch("帮我查个快递"), 0);
});
