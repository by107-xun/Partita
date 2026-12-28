import assert from "node:assert/strict";
import { test } from "node:test";
import {
  _resetSourceCardsForTest,
  evaluateSourceHealth,
  inspectAllSources,
  isSourceCloudAllowed,
  listSourceCards,
  makeIngressRecord,
  registerBuiltinSourceCards,
  registerSourceCard,
} from "./sourceCards";

const T = 1_800_000_000_000;

test("🪪 来源卡：新鲜 / 过期 / 无读数 / 探针异常 / 隐私暂停 —— 断了一律 unknown/stale，绝不当没有", () => {
  _resetSourceCardsForTest();
  try {
    let lastAt = T - 10_000;
    let shouldThrow = false;
    let configured = true;
    const off = registerSourceCard({
      id: "test.thermometer",
      name: "室内温度计",
      device: "—",
      shapes: ["reading"],
      scope: "world",
      staleAfterMs: 60_000,
      cloudPolicy: "allowed",
      pauseInPrivacy: true,
      retention: "仅内存",
      probe: () => {
        if (shouldThrow) throw new Error("sensor offline");
        return { lastAt, configured, detail: "24℃" };
      },
    });
    try {
      const card = listSourceCards().find((c) => c.id === "test.thermometer")!;
      const fresh = evaluateSourceHealth(card, T, false);
      assert.equal(fresh.state, "fresh");
      assert.equal(fresh.ageSec, 10);

      lastAt = T - 120_000;
      const stale = evaluateSourceHealth(card, T, false);
      assert.equal(stale.state, "stale");
      assert.match(stale.detail, /按不知道处理/);

      lastAt = 0;
      const empty = evaluateSourceHealth(card, T, false);
      assert.equal(empty.state, "unknown");

      shouldThrow = true;
      const broken = evaluateSourceHealth(card, T, false);
      assert.equal(broken.state, "unknown");
      assert.match(broken.detail, /不知道/);

      shouldThrow = false;
      configured = false;
      const unconf = evaluateSourceHealth(card, T, false);
      assert.equal(unconf.state, "unknown");

      configured = true;
      lastAt = T - 5_000;
      const paused = evaluateSourceHealth(card, T, true);
      assert.equal(paused.state, "paused_privacy");
    } finally {
      off();
    }
  } finally {
    _resetSourceCardsForTest();
  }
});

test("🪪 进门统一记录与上云策略守卫：local_only 永不上云，隐私模式全关，未登记或形状不符拒收", () => {
  _resetSourceCardsForTest();
  try {
    registerSourceCard({
      id: "test.band",
      name: "示例手环",
      device: "手机",
      shapes: ["reading"],
      scope: "person",
      staleAfterMs: 10 * 60_000,
      cloudPolicy: "local_only",
      pauseInPrivacy: true,
      retention: "仅内存",
      probe: () => ({ lastAt: T }),
    });
    registerSourceCard({
      id: "test.mail",
      name: "示例邮箱",
      device: "云端",
      shapes: ["utterance", "artifact"],
      scope: "person",
      staleAfterMs: 24 * 3_600_000,
      cloudPolicy: "privacy_gated",
      pauseInPrivacy: true,
      retention: "摘要入见闻",
      probe: () => ({ lastAt: T }),
    });

    assert.equal(isSourceCloudAllowed({ cloudPolicy: "local_only" }, false), false);
    assert.equal(isSourceCloudAllowed({ cloudPolicy: "privacy_gated" }, false), true);
    assert.equal(isSourceCloudAllowed({ cloudPolicy: "privacy_gated" }, true), false);

    assert.equal(makeIngressRecord("unknown.src", { subject: "owner", shape: "reading", confidence: 0.8, summary: "心率 70" }, { now: T, privacyEnabled: false }), null);
    assert.equal(makeIngressRecord("test.band", { subject: "owner", shape: "utterance", confidence: 0.8, summary: "说了句啥" }, { now: T, privacyEnabled: false }), null);

    const bandRec = makeIngressRecord("test.band", { subject: "owner", shape: "reading", confidence: 1.5, summary: "心率 68" }, { now: T, privacyEnabled: false });
    assert.ok(bandRec);
    assert.equal(bandRec.cloudAllowed, false);
    assert.equal(bandRec.confidence, 1);

    const mailNormal = makeIngressRecord("test.mail", { subject: "other", shape: "utterance", confidence: 0.7, summary: "读书会改期通知", ticketId: "t_1" }, { now: T, privacyEnabled: false });
    const mailPriv = makeIngressRecord("test.mail", { subject: "other", shape: "utterance", confidence: 0.7, summary: "读书会改期通知" }, { now: T, privacyEnabled: true });
    assert.equal(mailNormal?.cloudAllowed, true);
    assert.equal(mailNormal?.ticketId, "t_1");
    assert.equal(mailPriv?.cloudAllowed, false);
  } finally {
    _resetSourceCardsForTest();
  }
});

test("🪪 内置来源卡全量登记：每路有效过期线 + 敏感来源严守 local_only", () => {
  _resetSourceCardsForTest();
  try {
    registerBuiltinSourceCards();
    const all = listSourceCards();
    assert.ok(all.length >= 14, `应登记全套内置来源卡，实际 ${all.length}`);
    const ids = new Set(all.map((c) => c.id));
    for (const must of ["pc.window", "pc.audio", "pc.mic", "phone.usage", "phone.where", "phone.calendar", "phone.steps", "wechat.chat", "gmail.inbox", "scene.detector", "rest.window"]) {
      assert.ok(ids.has(must), `缺少内置来源卡 ${must}`);
    }
    for (const c of all) {
      assert.ok(c.staleAfterMs > 0, `${c.id} staleAfterMs 必须 > 0`);
      assert.ok(c.shapes.length > 0, `${c.id} 必须声明至少一种形状`);
    }
    for (const localId of ["pc.mic", "phone.mic", "phone.where", "phone.calendar", "wechat.chat"]) {
      assert.equal(all.find((c) => c.id === localId)?.cloudPolicy, "local_only", `${localId} 必须为 local_only`);
    }
    const views = inspectAllSources(T, true);
    assert.equal(views.find((v) => v.id === "pc.window")?.state, "paused_privacy");
    assert.equal(views.find((v) => v.id === "gmail.inbox")?.state, "paused_privacy");
  } finally {
    _resetSourceCardsForTest();
  }
});
