import assert from "node:assert/strict";
import { test } from "node:test";
import { type AttentionTickInput, ONGOING_GONE_MS, ONGOING_STALE_MS, VOICEPRINT_PRESENT_MS, createAttentionShadow, registerBuiltinPresenceSources, registerVoiceprintPresence } from "./run";
import { clearPresenceSources, readPresence, setHomeTurf } from "./signals";

const T0 = 1_700_000_000_000;
const min = (n: number) => n * 60_000;

const quiet = (over: Partial<AttentionTickInput> = {}): AttentionTickInput => ({
  lastOwnerSpokeAt: 0, pendingFollowUp: null,
  ownerState: null, envCategory: "", envFresh: false, ongoing: null,
  ...over,
});

const probed = (label: string, at = T0): Partial<AttentionTickInput> => ({
  ownerState: label
    ? { label, basis: "probed" as const, since: at, updatedAt: at, freshness: "active" as const, urgency: 0.1 }
    : null,
  envCategory: label, envFresh: true,
});

function muted<T>(fn: () => T): T {
  const real = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = real; }
}

test("什么都没发生 → 没有焦点，也不炸", () => {
  const a = createAttentionShadow();
  const d = muted(() => a.tick(T0, quiet()));
  assert.equal(d.winner, null);
  assert.equal(a.peek(), null);
});

test("★ 主人刚说话 → 上位；而且它配得上打断通道", () => {
  const a = createAttentionShadow();
  muted(() => a.tick(T0, quiet({ lastOwnerSpokeAt: T0 })));
  assert.equal(a.peek()?.signature, "user/spoke");
});

test("★★★ 没人喂 → 焦点自己饿死（这就是「结束」，不靠检测）", () => {
  const a = createAttentionShadow();
  muted(() => a.tick(T0, quiet({ lastOwnerSpokeAt: T0 })));
  assert.ok(a.peek(), "先上位");
  let t = T0;
  for (let i = 0; i < 200 && a.peek(); i++) { t += min(1); muted(() => a.tick(t, quiet())); }
  assert.equal(a.peek(), null, "没人喂它就该自己退场，不需要谁去检测「这事结束了吗」");
});

test("★★ 一直有人喂 → 焦点留得住（不会被租金无缘无故饿死）", () => {
  const a = createAttentionShadow();
  let t = T0;
  for (let i = 0; i < 50; i++) {
    muted(() => a.tick(t, quiet({ lastOwnerSpokeAt: t })));
    t += min(1);
  }
  assert.equal(a.peek()?.signature, "user/spoke", "还在喂就不该退场");
});

test("★★★ 被打断之后【不需要恢复逻辑】—— ACT-R 的历史项自己把它带回来", () => {
  const a = createAttentionShadow();
  const goal = { id: "g1", label: "改bug", urgency: 0.5, status: "active", updatedAt: T0 };
  let t = T0;
  for (let i = 0; i < 6; i++) { muted(() => a.tick(t, quiet({ ongoing: goal }))); t += min(1); }
  assert.equal(a.peek()?.signature, "task/g1");

  muted(() => a.tick(t, quiet({ ongoing: goal, lastOwnerSpokeAt: t })));
  assert.equal(a.peek()?.signature, "user/spoke", "该被打断");
  t += min(2);

  for (let i = 0; i < 12 && a.peek()?.signature !== "task/g1"; i++) {
    muted(() => a.tick(t, quiet({ ongoing: goal })));
    t += min(1);
  }
  assert.equal(a.peek()?.signature, "task/g1", "被打断的那件事该自己回来");
});

test("★★ 回来是【重新竞争】出来的，不是把快照回滚", () => {
  const a = createAttentionShadow();
  const goal = { id: "g1", label: "改bug", urgency: 0.5, status: "active", updatedAt: T0 };
  let t = T0;
  for (let i = 0; i < 8; i++) { muted(() => a.tick(t, quiet({ ongoing: goal }))); t += min(1); }
  const atInterrupt = a.peek()!.focusStrength;

  muted(() => a.tick(t, quiet({ ongoing: goal, lastOwnerSpokeAt: t })));
  assert.equal(a.peek()?.signature, "user/spoke");
  t += min(2);

  const back = muted(() => a.tick(t, quiet({ ongoing: goal })));
  assert.equal(a.peek()?.signature, "task/g1", "该自己回来");
  assert.notEqual(a.peek()!.focusStrength, atInterrupt, "如果相等，说明有人把快照存下来又塞回去了");
  assert.ok(["挑战者胜出", "原来没有焦点"].includes(back.why), `实际走的是「${back.why}」`);
});

test("★★★ 等太久的义务会作废 —— 不许变成永生候选", () => {
  const a = createAttentionShadow();
  const pending = { line: "这两个方案你选哪个", askedAt: T0 };
  const early = muted(() => a.tick(T0 + min(1), quiet({ pendingFollowUp: pending })));
  const oblEarly = early.scored.find((c) => c.source === "OBLIGATION")!;
  assert.ok(oblEarly.finalScore > 0, "刚问完该有分量");
  const late = muted(() => a.tick(T0 + min(180), quiet({ pendingFollowUp: pending })));
  const oblLate = late.scored.find((c) => c.source === "OBLIGATION")!;
  assert.equal(oblLate.finalScore, 0, "等太久就该彻底掉出去，否则半年后还挂在注意力里");
});

test("★★ 认不出主人在干嘛 → 【不造候选】，不是造一个弱的", () => {
  const a = createAttentionShadow();
  const d = muted(() => a.tick(T0, quiet(probed(""))));
  assert.equal(d.scored.filter((c) => c.signature.startsWith("owner-doing/")).length, 0);
});

test("信号不新鲜 → 同样不造候选", () => {
  const a = createAttentionShadow();
  const d = muted(() => a.tick(T0, quiet({ ownerState: null, envFresh: false, envCategory: "写代码" })));
  assert.equal(d.scored.filter((c) => c.signature.startsWith("owner-doing/")).length, 0);
});

test("★★★ 「他在写代码」是 STATE 不是 EVENT —— 写三小时也不许被习惯化磨没", () => {
  const a = createAttentionShadow();
  const env = probed("写代码");
  const first = muted(() => a.tick(T0, quiet(env)));
  let last = first;
  for (let i = 1; i < 30; i++) last = muted(() => a.tick(T0 + i * 1000, quiet(env)));
  const f = first.scored.find((c) => c.signature === "owner-doing/probed/写代码")!;
  const l = last.scored.find((c) => c.signature === "owner-doing/probed/写代码")!;
  assert.equal(f.source, "STATE");
  assert.equal(l.habituationPenalty, 0, "STATE 不许被习惯化");
  assert.ok(l.finalScore >= f.finalScore, `连续 30 轮这个事实不许变弱：${f.finalScore} → ${l.finalScore}`);
});

test("★★ 换了一类事 → 这才是 EVENT（状态的导数，方案 R1）", () => {
  const a = createAttentionShadow();
  muted(() => a.tick(T0, quiet(probed("写代码"))));
  const d = muted(() => a.tick(T0 + 1000, quiet(probed("看视频", T0 + 1000))));
  const ev = d.scored.find((c) => c.source === "EVENT" && c.signature.startsWith("env-changed/"));
  assert.ok(ev, "换类别应当产生一条 EVENT");
  assert.equal(ev!.signature, "env-changed/看视频");
  assert.ok(d.scored.some((c) => c.source === "STATE" && c.signature === "owner-doing/probed/看视频"));
});

test("★ 没换就不该有变化事件", () => {
  const a = createAttentionShadow();
  muted(() => a.tick(T0, quiet(probed("写代码"))));
  const d = muted(() => a.tick(T0 + 1000, quiet(probed("写代码", T0 + 1000))));
  assert.equal(d.scored.filter((c) => c.signature.startsWith("env-changed/")).length, 0);
});

test("★★★ 「认不出」不是「变了」—— 识别抖一下不许伪造一次切换", () => {
  const a = createAttentionShadow();
  muted(() => a.tick(T0, quiet(probed("写代码"))));
  muted(() => a.tick(T0 + 1000, quiet(probed(""))));
  const back = muted(() => a.tick(T0 + 2000, quiet(probed("写代码", T0 + 2000))));
  assert.equal(back.scored.filter((c) => c.signature.startsWith("env-changed/")).length, 0,
    "认不出那一轮不该把 lastKnownEnv 冲掉，否则回到同一件事会被当成『换了』");
});

test("★★ 换类别【也会】被习惯化 —— 一天第 20 次切回 VSCode 不是新闻", () => {
  const a = createAttentionShadow();
  let t = T0;
  let last!: ReturnType<typeof a.tick>;
  for (let i = 0; i < 14; i++) {
    last = muted(() => a.tick(t, quiet(probed(i % 2 ? "写代码" : "看视频", t))));
    t += 1000;
  }
  const ev = last.scored.find((c) => c.signature.startsWith("env-changed/"))!;
  assert.ok(ev.habituationPenalty > 0.3, `来回横跳该被压下去，实际 ${ev.habituationPenalty}`);
});

test("★★★ GOAL 这一路【故意没有生产者】—— 让『我们还没有意图』看得见", () => {
  const a = createAttentionShadow();
  const d = muted(() => a.tick(T0, quiet({
    lastOwnerSpokeAt: T0, ...probed("写代码"),
    ongoing: { id: "g", label: "x", status: "active", updatedAt: T0 },
    pendingFollowUp: { line: "选哪个", askedAt: T0 },
  })));
  assert.ok(d.scored.length >= 3, "这一轮该有好几个候选");
  assert.equal(d.scored.filter((c) => c.source === "GOAL").length, 0, "但 GOAL 必须是空的");
});

test("★★★ 影子【一个字都不写身体】—— tick 只读参数、只打日志", () => {
  const a = createAttentionShadow();
  const b = createAttentionShadow();
  const input = quiet({ lastOwnerSpokeAt: T0, ongoing: { id: "g", label: "x", status: "active", updatedAt: T0 } });
  const da = muted(() => a.tick(T0, input));
  const db = muted(() => b.tick(T0, input));
  assert.deepEqual(
    da.scored.map((c) => [c.signature, c.finalScore]),
    db.scored.map((c) => [c.signature, c.finalScore]),
    "两个实例互不影响 —— 状态全在工厂闭包里，没有模块级 let",
  );
});

test("★ 内建的键鼠来源：登记之后能读出来", () => {
  clearPresenceSources();
  setHomeTurf(true);
  const off = registerBuiltinPresenceSources(() => ({ envUpdatedAt: T0, envIdleSec: 5 }));
  assert.equal(readPresence(T0).presence, "active");
  off();
  clearPresenceSources();
});

test("信号过期（超过 2 分钟没收到）→ 这个来源说不准，不是说没人", () => {
  clearPresenceSources();
  setHomeTurf(true);
  registerBuiltinPresenceSources(() => ({ envUpdatedAt: T0 - min(5), envIdleSec: 5 }));
  assert.equal(readPresence(T0).presence, "unknown");
  clearPresenceSources();
});

test("★★★ 主人在公司那个场景：只有键鼠、又不是主场 → unknown，不许说他没在做事", () => {
  clearPresenceSources();
  setHomeTurf(false);
  registerBuiltinPresenceSources(() => ({ envUpdatedAt: T0, envIdleSec: 3600 }));
  const v = readPresence(T0);
  assert.equal(v.presence, "unknown", "★ 不能据此判定「他离开了/他不理我」");
  assert.match(v.why, /非主场/);
  setHomeTurf(true);
  clearPresenceSources();
});

test("★★★ 过期的目标直接不造候选 —— 上游待机时根本不刷新", () => {
  const a = createAttentionShadow();
  const old = { id: "g1", label: "两小时前那件事", urgency: 0.5, status: "active", updatedAt: T0 };
  const d = muted(() => a.tick(T0 + ONGOING_GONE_MS + min(1), quiet({ ongoing: old })));
  assert.equal(d.scored.filter((c) => c.source === "STATE").length, 0, "超过 90 分钟没动过的，当它不存在");
});

test("★★ 放久了但没过期的目标 → 按 waiting 那一档算，不再当 active", () => {
  const a = createAttentionShadow();
  const goal = { id: "g1", label: "改bug", urgency: 0.5, status: "active", updatedAt: T0 };
  const fresh = muted(() => a.tick(T0 + min(1), quiet({ ongoing: goal })));
  const b = createAttentionShadow();
  const stale = muted(() => b.tick(T0 + ONGOING_STALE_MS + min(1), quiet({ ongoing: goal })));
  const f = fresh.scored.find((c) => c.source === "STATE")!;
  const s = stale.scored.find((c) => c.source === "STATE")!;
  assert.ok(s.finalScore < f.finalScore, `放久了该弱一些：${f.finalScore} → ${s.finalScore}`);
});

test("新鲜的目标正常参赛", () => {
  const a = createAttentionShadow();
  const d = muted(() => a.tick(T0, quiet({ ongoing: { id: "g1", label: "改bug", urgency: 0.5, status: "active", updatedAt: T0 } })));
  assert.equal(d.scored.filter((c) => c.source === "STATE").length, 1);
});

test("⚠ 两个门槛沿用 index.ts 那套，不新造数字", () => {
  assert.equal(ONGOING_STALE_MS, 25 * 60_000, "同 index.ts 的『25 分钟转 waiting』");
  assert.equal(ONGOING_GONE_MS, 90 * 60_000, "同 index.ts 的『90 分钟当不存在』");
});

test("★★★ 桌宠自言自语【绝不能】被当成主人开口", () => {
  const a = createAttentionShadow();
  const d = muted(() => a.tick(T0, quiet({ lastOwnerSpokeAt: 0, envFresh: true, envCategory: "写代码" })));
  assert.equal(d.scored.filter((c) => c.signature === "user/spoke").length, 0, "不许凭空冒出「主人说话」");
  assert.notEqual(d.why, "打断通道", "更不许因此触发打断");
});

test("★ 主人真开口了才有 user/spoke，而且过一分钟就不算刚说了", () => {
  const a = createAttentionShadow();
  const hit = muted(() => a.tick(T0 + 1000, quiet({ lastOwnerSpokeAt: T0 })));
  assert.equal(hit.scored.filter((c) => c.signature === "user/spoke").length, 1);
  const b = createAttentionShadow();
  const miss = muted(() => b.tick(T0 + min(2), quiet({ lastOwnerSpokeAt: T0 })));
  assert.equal(miss.scored.filter((c) => c.signature === "user/spoke").length, 0);
});

test("★★★ 换了一类事必须算【换台】，不是「在位者继续」", () => {
  const a = createAttentionShadow();
  muted(() => a.tick(T0, quiet(probed("写代码"))));
  assert.equal(a.peek()?.signature, "owner-doing/probed/写代码");
  const d = muted(() => a.tick(T0 + 1000, quiet(probed("看视频", T0 + 1000))));
  assert.equal(d.switched, true, `换了件事就该换台，实际「${d.why}」`);
  assert.ok(a.peek()?.signature.includes("看视频"), `在位者要跟着换，实际 ${a.peek()?.signature}`);
});

test("★★ 每一条候选都得有 id —— 没有 id 的目标会互相塌成一个", () => {
  const a = createAttentionShadow();
  const d = muted(() => a.tick(T0, quiet({
    lastOwnerSpokeAt: T0, ...probed("写代码"),
    ongoing: { id: "g", label: "x", status: "active", updatedAt: T0 },
    pendingFollowUp: { line: "选哪个", askedAt: T0 },
  })));
  assert.ok(d.scored.length >= 4, `这一轮该有四路候选，实际 ${d.scored.length}`);
  for (const c of d.scored) {
    assert.ok(c.target.id, `${c.signature} 的 target 没填 id`);
  }
  const ids = d.scored.map((c) => `${c.target.kind}:${c.target.id}`);
  assert.equal(new Set(ids).size, ids.length, `目标身份不许撞车：${ids.join(" ")}`);
});

test("★★★ 声纹只会说 active，【永远不会说 idle】—— 没说话 ≠ 不在", () => {
  clearPresenceSources();
  setHomeTurf(true);
  let lastOwnerAt = T0;
  registerVoiceprintPresence(() => ({ lastOwnerAt }));
  assert.equal(readPresence(T0 + 1000).presence, "active", "刚说过话 → 他在");
  assert.equal(readPresence(T0 + VOICEPRINT_PRESENT_MS).presence, "unknown", "久没说 → 不知道，【不是】不在");
  lastOwnerAt = 0;
  assert.equal(readPresence(T0).presence, "unknown");
  clearPresenceSources();
});

test("★★★ 主人在公司那个场景：声纹一登记，unknown 就变成了真答案", () => {
  clearPresenceSources();
  setHomeTurf(false);
  registerBuiltinPresenceSources(() => ({ envUpdatedAt: T0, envIdleSec: 3600 }));
  assert.equal(readPresence(T0).presence, "unknown", "只有键鼠时说不准");
  registerVoiceprintPresence(() => ({ lastOwnerAt: T0 }));
  const v = readPresence(T0 + 1000);
  assert.equal(v.presence, "active");
  assert.equal(v.scope, "person");
  assert.equal(v.source, "声纹");
  setHomeTurf(true);
  clearPresenceSources();
});

test("★ 声纹压过键鼠 —— 键鼠说没动静，但他刚说过话", () => {
  clearPresenceSources();
  setHomeTurf(true);
  registerBuiltinPresenceSources(() => ({ envUpdatedAt: T0, envIdleSec: 3600 }));
  registerVoiceprintPresence(() => ({ lastOwnerAt: T0 }));
  assert.equal(readPresence(T0 + 1000).presence, "active", "他在说话，只是没在打字");
  clearPresenceSources();
});

test("★★ 专注深度按【在做什么】分开：开会 / 写代码 / 看文档在 0.6 线上，看视频 / 刷网页 / 聊天在线下（2026-10-02）", () => {
  const depthAfter = (activity: string, basis: "probed" | "heard" = "probed") => {
    const a = createAttentionShadow();
    let t = T0;
    for (let i = 0; i < 20; i++) {
      muted(() => a.tick(t, quiet({ ownerState: { label: activity, basis, activity, since: T0, updatedAt: t, freshness: "active", urgency: 0.1 } })));
      t += 30_000;
    }
    return a.peek()?.depth ?? 0;
  };
  for (const busy of ["写代码", "看文档/办公"]) assert.ok(depthAfter(busy) >= 0.6, `${busy}：${depthAfter(busy).toFixed(2)}`);
  assert.ok(depthAfter("开会", "heard") >= 0.9);
  for (const light of ["看视频", "上网", "聊天"]) assert.ok(depthAfter(light) < 0.6, `${light}：${depthAfter(light).toFixed(2)}`);
});

test("专注深度：那件事没了（没人喂）就往下掉，不会赖在高位", () => {
  const a = createAttentionShadow();
  let t = T0;
  const meeting = { label: "开会", basis: "heard" as const, activity: "开会", since: T0, updatedAt: T0, freshness: "active" as const, urgency: 0.6 };
  for (let i = 0; i < 10; i++) { muted(() => a.tick(t, quiet({ ownerState: { ...meeting, updatedAt: t } }))); t += 30_000; }
  const high = a.peek()!.depth!;
  for (let i = 0; i < 3; i++) { muted(() => a.tick(t, quiet())); t += 30_000; }
  assert.ok((a.peek()?.depth ?? 0) < high - 0.3, `开完会 1.5 分钟还在 ${(a.peek()?.depth ?? 0).toFixed(2)}`);
});

test("★ 焦点按【哪一类事】认，不按细节认：浏览器翻一页标题就变，不能因此换焦点（2026-10-02）", () => {
  const a = createAttentionShadow();
  const browse = (detail: string, at: number) => quiet({ ownerState: { label: `看文档/办公：${detail}`, basis: "probed", activity: "看文档/办公", since: T0, updatedAt: at, freshness: "active", urgency: 0.1 } });
  muted(() => a.tick(T0, browse("第一页", T0)));
  const first = a.peek()!.signature;
  const d = muted(() => a.tick(T0 + 30_000, browse("第二页", T0 + 30_000)));
  assert.equal(a.peek()!.signature, first);
  assert.equal(d.why, "在位者继续");
});
