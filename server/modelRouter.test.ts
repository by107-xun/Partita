import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setPrivacy } from "./privacy";
import {
  _setModelRouterFilesForTest,
  allProviders,
  applyPreset,
  deleteCustomProvider,
  getProviderApiKey,
  getSlotConfig,
  modelRoutingView,
  probeOllamaModels,
  resolveSlotPlan,
  saveProvider,
  setSlotConfig,
  syncSlotMode,
  testModelProvider,
  visionSlotCandidates,
} from "./modelRouter";

function withTempRouter(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-mr-"));
  const routes = path.join(dir, "model-routes.json");
  const keys = path.join(dir, "model-provider-keys.json");
  const env = path.join(dir, ".env");
  const prevDs = process.env.DEEPSEEK_API_KEY;
  const prevSf = process.env.SILICONFLOW_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.SILICONFLOW_API_KEY;
  _setModelRouterFilesForTest({ routes, keys, env });
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      setPrivacy(false);
      _setModelRouterFilesForTest(null);
      if (prevDs !== undefined) process.env.DEEPSEEK_API_KEY = prevDs; else delete process.env.DEEPSEEK_API_KEY;
      if (prevSf !== undefined) process.env.SILICONFLOW_API_KEY = prevSf; else delete process.env.SILICONFLOW_API_KEY;
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test("🧭 供应商池：推荐平台最多 2 个、保存 Key 同步 .env、前端视图绝不泄露明文 Key", async () => {
  await withTempRouter(async (dir) => {
    const rec = allProviders().filter((p) => p.recommended);
    assert.deepEqual(rec.map((p) => p.id), ["deepseek", "siliconflow"], "开箱推荐不超过 2 个平台");

    const r1 = saveProvider({ id: "deepseek", apiKey: "sk-test-deepseek-1234567890" });
    assert.equal(r1.ok, true);
    assert.equal(getProviderApiKey("deepseek"), "sk-test-deepseek-1234567890");
    assert.match(fs.readFileSync(path.join(dir, ".env"), "utf8"), /DEEPSEEK_API_KEY=sk-test-deepseek-1234567890/);

    const view = await modelRoutingView();
    const json = JSON.stringify(view);
    assert.ok(!json.includes("sk-test-deepseek-1234567890"), "前端视图绝不能包含明文 API Key");
    const dsView = view.providers.find((p) => p.id === "deepseek")!;
    assert.equal(dsView.configured, true);
    assert.equal(dsView.keyTail, "7890");

    const r2 = saveProvider({ id: "deepseek", clearKey: true });
    assert.equal(r2.ok, true);
    assert.equal(getProviderApiKey("deepseek"), "");
    assert.doesNotMatch(fs.readFileSync(path.join(dir, ".env"), "utf8"), /DEEPSEEK_API_KEY=/);
  });
});

test("🧭 自定义 OpenAI 兼容端点：新增、测连通拉取模型、绑定槽位、持久化重载、删除后槽位安全回退", async () => {
  await withTempRouter(async (dir) => {
    const add = saveProvider({
      id: "my-proxy",
      kind: "custom",
      name: "我的中转站",
      baseUrl: "https://proxy.example.com/v1/",
      apiKey: "sk-proxy-abcd9999efgh",
      suggestedModels: ["custom-fast-1"],
    });
    assert.equal(add.ok, true);
    assert.equal(getProviderApiKey("my-proxy"), "sk-proxy-abcd9999efgh");

    const tested = await testModelProvider(
      { id: "my-proxy" },
      (async (url: string | URL | Request) => {
        assert.equal(String(url), "https://proxy.example.com/v1/models");
        return new Response(JSON.stringify({ data: [{ id: "model-alpha" }, { id: "model-beta" }] }), { status: 200 });
      }) as typeof fetch,
    );
    assert.equal(tested.ok, true);
    assert.deepEqual(tested.models, ["model-alpha", "model-beta"]);

    setSlotConfig({
      id: "live_answer",
      mode: "cloud",
      providerId: "my-proxy",
      model: "model-alpha",
      fallback: { enabled: true, mode: "local", providerId: "ollama", model: "qwen3.5:4b" },
    });

    _setModelRouterFilesForTest({
      routes: path.join(dir, "model-routes.json"),
      keys: path.join(dir, "model-provider-keys.json"),
      env: path.join(dir, ".env"),
    });
    const plan = resolveSlotPlan("live_answer");
    assert.equal(plan.primary.providerId, "my-proxy");
    assert.equal(plan.primary.baseUrl, "https://proxy.example.com/v1");
    assert.equal(plan.primary.model, "model-alpha");
    assert.equal(plan.fallback?.mode, "local");

    const del = deleteCustomProvider("my-proxy");
    assert.equal(del.ok, true);
    assert.equal(getSlotConfig("live_answer").providerId, "deepseek");
  });
});

test("🧭 预设套餐（含单平台硅基跑 DeepSeek-V4.1）+ 硅基完整文本模型列表不截断 + 本机 Ollama 探测 + 隐私与 localOnly 硬红线", async () => {
  await withTempRouter(async () => {
    saveProvider({ id: "siliconflow", apiKey: "sk-sf-test-1122334455" });
    applyPreset("siliconflow_only");

    const many = Array.from({ length: 85 }, (_, i) => `org/Model-${i + 1}`);
    const sfTested = await testModelProvider(
      { id: "siliconflow" },
      (async (url: string | URL | Request) => {
        assert.equal(String(url), "https://api.siliconflow.cn/v1/models?type=text");
        return new Response(JSON.stringify({ data: many.map((id) => ({ id })) }), { status: 200 });
      }) as typeof fetch,
    );
    assert.equal(sfTested.ok, true);
    assert.equal(sfTested.models?.length, 85);
    saveProvider({ id: "siliconflow", suggestedModels: sfTested.models });
    const sfAfter = allProviders().find((p) => p.id === "siliconflow")!;
    assert.ok(sfAfter.suggestedModels.length >= 85, "硅基流动完整模型列表不应在 60 条处截断");
    assert.ok(sfAfter.suggestedModels.includes("org/Model-85"));

    const chatPlan = resolveSlotPlan("chat");
    assert.equal(chatPlan.primary.providerId, "siliconflow");
    assert.equal(chatPlan.primary.model, "deepseek-ai/DeepSeek-V4.1-Flash");
    const visionPlan = visionSlotCandidates();
    assert.equal(visionPlan.preferLocal, false);
    assert.equal(visionPlan.cloudTargets[0]?.model, "Qwen/Qwen3-VL-30B-A3B-Instruct");

    const lockedChat = resolveSlotPlan("chat", { localOnly: true });
    assert.equal(lockedChat.primary.mode, "local");
    assert.equal(lockedChat.fallback, null);
    const lockedVision = visionSlotCandidates({ localOnly: true });
    assert.equal(lockedVision.preferLocal, true);
    assert.deepEqual(lockedVision.cloudTargets, []);

    setPrivacy(true);
    for (const sid of ["vision", "extract", "fast_judge", "quest_review"] as const) {
      const p = resolveSlotPlan(sid);
      assert.equal(p.primary.mode, "local", `${sid} 在隐私模式下必须强制本机`);
      assert.equal(p.fallback, null, `${sid} 在隐私模式下绝不允许云端兜底`);
    }
    setPrivacy(false);

    syncSlotMode("fast_judge", "local");
    assert.equal(getSlotConfig("fast_judge").mode, "local");
    syncSlotMode("fast_judge", "cloud");
    assert.equal(getSlotConfig("fast_judge").mode, "cloud");

    const probed = await probeOllamaModels(
      true,
      (async () => new Response(JSON.stringify({ models: [{ name: "qwen3.5:4b" }, { name: "qwen2.5vl:7b" }] }), { status: 200 })) as typeof fetch,
    );
    assert.equal(probed.running, true);
    assert.deepEqual(probed.models, ["qwen3.5:4b", "qwen2.5vl:7b"]);
  });
});

test("🛡 stripLoneSurrogates / sanitizeMessagesPayload：剥离 emoji 被 .slice 劈断的孤立代理项，保留合法 emoji 防上游 JSON 400", async () => {
  const { stripLoneSurrogates, sanitizeMessagesPayload } = await import("./modelRouter");
  const brokenHigh = `活动通知🌰现场进行${"\uD83D"}`;
  const brokenLow = `${"\uDC4D"}收到`;
  assert.equal(stripLoneSurrogates(brokenHigh), "活动通知🌰现场进行");
  assert.equal(stripLoneSurrogates(brokenLow), "收到");
  assert.equal(stripLoneSurrogates("正常文本🎉✅🚀"), "正常文本🎉✅🚀");
  const sanitized = sanitizeMessagesPayload([
    { role: "user", content: brokenHigh },
    { role: "user", content: [{ type: "text", text: brokenLow }, { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] },
  ]);
  const serialized = JSON.stringify(sanitized);
  assert.doesNotMatch(serialized, /\\ud[89a-f][0-9a-f]{2}/i);
  assert.equal((sanitized[0] as { content: string }).content, "活动通知🌰现场进行");
});

test("⚡ adaptCloudParams：硅基流动混合思考模型默认显式关 enable_thinking（防雷霆大思考），支持 PARTITA_CHAT_THINKING=1 显式开启", async () => {
  const { adaptCloudParams } = await import("./modelRouter");
  const prev = process.env.PARTITA_CHAT_THINKING;
  try {
    delete process.env.PARTITA_CHAT_THINKING;
    const sfChatTarget = {
      mode: "cloud" as const,
      providerId: "siliconflow",
      providerName: "硅基流动",
      providerKind: "siliconflow" as const,
      baseUrl: "https://api.siliconflow.cn/v1",
      apiKey: "sk-test",
      model: "deepseek-ai/DeepSeek-V4.1-Flash",
      label: "siliconflow · deepseek-ai/DeepSeek-V4.1-Flash",
    };
    const sfJudgeTarget = { ...sfChatTarget, model: "Qwen/Qwen3.5-4B" };

    const chatAdapted = adaptCloudParams(sfChatTarget, { messages: [{ role: "user", content: "hi" }], thinking: { type: "disabled" } }, "chat");
    assert.equal(chatAdapted.enable_thinking, false);
    assert.equal("thinking" in chatAdapted, false, "非 DeepSeek 供应商应剥掉 thinking 字段");

    const judgeAdapted = adaptCloudParams(sfJudgeTarget, { messages: [{ role: "user", content: "hi" }] }, "fast_judge");
    assert.equal(judgeAdapted.enable_thinking, false);

    process.env.PARTITA_CHAT_THINKING = "1";
    const chatWithThink = adaptCloudParams(sfChatTarget, { messages: [{ role: "user", content: "hi" }] }, "chat");
    assert.equal("enable_thinking" in chatWithThink, false);
    const judgeStillNoThink = adaptCloudParams(sfJudgeTarget, { messages: [{ role: "user", content: "hi" }] }, "fast_judge");
    assert.equal(judgeStillNoThink.enable_thinking, false);
  } finally {
    if (prev !== undefined) process.env.PARTITA_CHAT_THINKING = prev;
    else delete process.env.PARTITA_CHAT_THINKING;
  }
});

test("🛡️ 401/402/403 鉴权故障识别 + 跨厂商应急兜底（跳过失效厂商、遵守隐私与仅本机锁）", async () => {
  const { isProviderAuthOrBillingError, resolveEmergencyCloudFallback } = await import("./modelRouter");
  const { isTransientHelpError } = await import("./goals/eventOffers");

  assert.deepEqual(isProviderAuthOrBillingError(new Error("401 status code (no body)")), { matched: true, status: 401 });
  assert.deepEqual(isProviderAuthOrBillingError({ status: 403, message: "Forbidden" }), { matched: true, status: 403 });
  assert.deepEqual(isProviderAuthOrBillingError(new Error("insufficient balance")), { matched: true, status: 402 });
  assert.deepEqual(isProviderAuthOrBillingError(new Error("ETIMEDOUT")), { matched: false });

  assert.equal(isTransientHelpError(new Error("401 status code (no body)")), true, "401 应进入待办补抽队列防静默丢件");
  assert.equal(isTransientHelpError(new Error("403 Forbidden")), true);

  withTempRouter(() => {
    const fakeEnv = {
      SILICONFLOW_API_KEY: "pk-test-siliconflow-000000000000",
      DEEPSEEK_API_KEY: "sk-test-deepseek-00000000000000",
      ZHIPU_API_KEY: "zhipu-test-key-0000000000000000",
    } as NodeJS.ProcessEnv;

    const fb1 = resolveEmergencyCloudFallback("social_todo", new Set(["siliconflow"]), { env: fakeEnv });
    assert.equal(fb1?.providerId, "deepseek", "硅基流动 401 时应跨厂商切到 DeepSeek");

    const fb2 = resolveEmergencyCloudFallback("social_todo", new Set(["siliconflow", "deepseek"]), { env: fakeEnv });
    assert.equal(fb2?.providerId, "zhipu", "硅基流动与 DeepSeek 都排除时应继续切到智谱");

    const fbVision = resolveEmergencyCloudFallback("vision", new Set(["siliconflow"]), { env: fakeEnv });
    assert.equal(fbVision?.providerId, "zhipu", "视觉槽位只应切到支持视觉的备选厂商");

    assert.equal(
      resolveEmergencyCloudFallback("social_todo", new Set(["siliconflow"]), { env: fakeEnv, localOnly: true }),
      null,
      "仅本机数据绝不允许跨厂商走云端",
    );

    setPrivacy(true);
    assert.equal(
      resolveEmergencyCloudFallback("extract", new Set(["siliconflow"]), { env: fakeEnv }),
      null,
      "隐私模式下锁本机的槽位绝不允许云端应急兜底",
    );
    setPrivacy(false);
  });
});
