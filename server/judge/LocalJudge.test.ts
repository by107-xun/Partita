import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "./JudgeChat";
import { localJudgeConfig, makeLocalJudge, makeLocalPicker, probeLocalJudge, withFallback, LOCAL_JUDGE_DEFAULTS, LOCAL_CTX, LOCAL_GPU_LAYERS } from "./LocalJudge";

const CFG = { enabled: true, host: "http://127.0.0.1:11434", model: "qwen3.5:2b", keepAlive: "30m", timeoutMs: 1500 };

function fakeFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const calls: { url: string; body: Record<string, unknown> | null }[] = [];
  const f = (async (url: unknown, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), body });
    const out = handler(String(url), init);
    if (out instanceof Error) throw out;
    return { ok: true, status: 200, json: async () => out } as Response;
  }) as unknown as typeof fetch;
  return { f, calls };
}

test("默认关着，走环境变量才开——别让本地悄悄接管", () => {
  assert.equal(localJudgeConfig({}).enabled, false);
  assert.equal(localJudgeConfig({ PARTITA_LOCAL_JUDGE: "0" }).enabled, false);
  assert.equal(localJudgeConfig({ PARTITA_LOCAL_JUDGE: "1" }).enabled, true);

  const d = localJudgeConfig({});
  assert.equal(d.host, LOCAL_JUDGE_DEFAULTS.host);
  assert.equal(d.model, LOCAL_JUDGE_DEFAULTS.model);
  assert.equal(d.timeoutMs, LOCAL_JUDGE_DEFAULTS.timeoutMs);

  const c = localJudgeConfig({
    PARTITA_LOCAL_JUDGE_HOST: "http://box:11434/", PARTITA_LOCAL_JUDGE_MODEL: "qwen3.5:4b",
    PARTITA_LOCAL_JUDGE_TIMEOUT_MS: "800",
  });
  assert.equal(c.host, "http://box:11434", "末尾斜杠要抹掉，不然拼出双斜杠");
  assert.equal(c.model, "qwen3.5:4b");
  assert.equal(c.timeoutMs, 800);
  assert.equal(localJudgeConfig({ PARTITA_LOCAL_JUDGE_TIMEOUT_MS: "呵呵" }).timeoutMs, LOCAL_JUDGE_DEFAULTS.timeoutMs);
  assert.equal(localJudgeConfig({ PARTITA_LOCAL_JUDGE_TIMEOUT_MS: "-5" }).timeoutMs, LOCAL_JUDGE_DEFAULTS.timeoutMs);
});

test("判断器不许想：think 必须是 false，token 上限照请求走", async () => {
  const { f, calls } = fakeFetch(() => ({ message: { content: " 杭州今天天气 " } }));
  const out = await makeLocalJudge(CFG, f)({ system: "你是判断器", user: "今天天气", maxTokens: 30, temperature: 0 });
  assert.equal(out, "杭州今天天气");
  assert.equal(calls[0].url, "http://127.0.0.1:11434/api/chat");
  const b = calls[0].body!;
  assert.equal(b.think, false, "想一下就把延迟优势吃光了");
  assert.equal(b.stream, false);
  assert.equal(b.keep_alive, "30m", "得钉住常驻，不然每次现加载");
  assert.deepEqual(b.options, { temperature: 0, num_predict: 30, num_gpu: LOCAL_GPU_LAYERS, num_ctx: LOCAL_CTX });
  assert.deepEqual(b.messages, [
    { role: "system", content: "你是判断器" },
    { role: "user", content: "今天天气" },
  ]);
});

test("本机判断器炸了要抛出来——好让兜底接住，别自己咽了返回空", async () => {
  const boom = (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
  await assert.rejects(() => makeLocalJudge(CFG, boom)({ system: "s", user: "u", maxTokens: 4 }));

  const bad = (async () => ({ ok: false, status: 500, json: async () => ({}) } as Response)) as unknown as typeof fetch;
  await assert.rejects(() => makeLocalJudge(CFG, bad)({ system: "s", user: "u", maxTokens: 4 }), /500/);
});

test("超时就当它没跑起来", async () => {
  const slow = (async (_u: unknown, init?: RequestInit) => new Promise<Response>((_res, rej) => {
    init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  })) as unknown as typeof fetch;
  await assert.rejects(() => makeLocalJudge({ ...CFG, timeoutMs: 20 }, slow)({ system: "s", user: "u", maxTokens: 4 }));
});

test("🔒 铁律：本地炸了立刻回退云端，桌宠不能哑", async () => {
  const local: JudgeChat = async () => { throw new Error("ollama 没起来"); };
  const cloud: JudgeChat = async () => "杭州今天天气";
  let fellBack = "";
  const chat = withFallback(local, cloud, (e) => { fellBack = e instanceof Error ? e.message : String(e); });
  assert.equal(await chat({ system: "s", user: "u", maxTokens: 30 }), "杭州今天天气");
  assert.equal(fellBack, "ollama 没起来");
});

test("本地好使就别惊动云端", async () => {
  let cloudCalls = 0;
  const local: JudgeChat = async () => "本地答的";
  const cloud: JudgeChat = async () => { cloudCalls++; return "云端答的"; };
  assert.equal(await withFallback(local, cloud)({ system: "s", user: "u", maxTokens: 4 }), "本地答的");
  assert.equal(cloudCalls, 0);
});

function fakeOllama(opts: { models: string[]; vramRatio?: number | null }) {
  return fakeFetch((url) => {
    if (url.endsWith("/api/tags")) return { models: opts.models.map((n) => ({ name: n })) };
    if (url.endsWith("/api/chat")) return { message: { content: "ok" } };
    if (url.endsWith("/api/ps")) {
      if (opts.vramRatio === null) return { models: [] };
      const size = 2356234156;
      return { models: [{ name: opts.models[0], size, size_vram: Math.round(size * (opts.vramRatio ?? 1)) }] };
    }
    return {};
  });
}

test("自检要能说清到底是哪儿不对，别只说一句「不可用」", async () => {
  const up = fakeOllama({ models: ["qwen3.5:2b-instruct-q4_K_M", "nomic-embed-text"] });
  const ok = await probeLocalJudge(CFG, up.f);
  assert.equal(ok.ok, true);
  assert.match(ok.note, /qwen3\.5:2b-instruct-q4_K_M/, "报出真正拉到的那个 tag");

  const wrong = fakeOllama({ models: ["llama3.2:3b"] });
  const miss = await probeLocalJudge(CFG, wrong.f);
  assert.equal(miss.ok, false);
  assert.match(miss.note, /llama3\.2:3b/, "得把现有的列出来，不然不知道该拉什么");

  const empty = fakeFetch(() => ({ models: [] }));
  assert.equal((await probeLocalJudge(CFG, empty.f)).ok, false);

  const down = (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
  const d = await probeLocalJudge(CFG, down);
  assert.equal(d.ok, false);
  assert.match(d.note, /没起来/);
});

test("⚠ 静默跑 CPU 必须当场报出来——这次就是被它坑了十倍性能", async () => {
  const gpu = await probeLocalJudge(CFG, fakeOllama({ models: ["qwen3.5:2b"], vramRatio: 1 }).f);
  assert.equal(gpu.onGpu, true);
  assert.match(gpu.note, /显存/);

  const cpu = await probeLocalJudge(CFG, fakeOllama({ models: ["qwen3.5:2b"], vramRatio: 0 }).f);
  assert.equal(cpu.ok, true, "能用就是能用，只是慢");
  assert.equal(cpu.onGpu, false);
  assert.match(cpu.note, /CPU/, "得把话挑明，不然它悄悄慢十倍没人知道");
  assert.match(cpu.note, /慢十倍/);
});

test("自检顺手预热一发，第一句话不用等模型加载", async () => {
  const f = fakeOllama({ models: ["qwen3.5:2b"], vramRatio: 1 });
  await probeLocalJudge(CFG, f.f);
  const warm = f.calls.find((c) => c.url.endsWith("/api/chat"));
  assert.ok(warm, "自检该打一发把模型钉进显存");
  assert.equal(warm!.body!.keep_alive, "30m");
  assert.deepEqual(warm!.body!.options, { num_predict: 1, num_gpu: LOCAL_GPU_LAYERS, num_ctx: LOCAL_CTX }, "预热只要 1 个 token，别浪费；显卡层数 / 上下文跟判断时一样，不然一判就重装");
});

test("问不出落在哪就别瞎报，当作不知道", async () => {
  const noPs = await probeLocalJudge(CFG, fakeOllama({ models: ["qwen3.5:2b"], vramRatio: null }).f);
  assert.equal(noPs.ok, true);
  assert.equal(noPs.onGpu, undefined, "拿不准就是拿不准，不许猜");
});

test("★★ 说了要 JSON，就得把 format 递给 ollama", async () => {
  const { f, calls } = fakeFetch(() => ({ message: { content: '{"do":"none"}' } }));
  const judge = makeLocalJudge(CFG, f);
  await judge({ system: "s", user: "u", maxTokens: 80, json: true });
  assert.equal(calls[0].body!.format, "json", "要 JSON 就得在解码层约束，提示词求不来");
});

test("★ 没说要 JSON 就别加 format —— 那几个judge要的是一个词，不是对象", async () => {
  const { f, calls } = fakeFetch(() => ({ message: { content: "yes" } }));
  const judge = makeLocalJudge(CFG, f);
  await judge({ system: "s", user: "u", maxTokens: 4 });
  assert.equal("format" in calls[0].body!, false);
});

test("★★ makeLocalPicker：真的把 logprobs 要回来了，而且同名 token 相加", async () => {
  const body = {
    message: { content: "SKIP" },
    logprobs: [{ top_logprobs: [
      { token: "SKIP", logprob: Math.log(0.4864) },
      { token: "OK", logprob: Math.log(0.4746) },
      { token: " SKIP", logprob: Math.log(0.0023) },
      { token: "<think>", logprob: Math.log(0.0028) },
    ] }],
  };
  let sent: any = null;
  const fake = (async (_u: string, init: any) => { sent = JSON.parse(init.body); return { ok: true, json: async () => body }; }) as any;
  const pick = makeLocalPicker(CFG, fake);
  const got = await pick({ system: "s", user: "嗯", options: ["OK", "SKIP"] as const, fallback: "OK" });
  assert.equal(sent.logprobs, true, "必须真的开了 logprobs");
  assert.ok(sent.top_logprobs >= 1);
  assert.equal(got.best, "SKIP");
  assert.equal(got.from, "logprobs");
  assert.ok(got.confidence! > 0.5 && got.confidence! < 0.52, `真边界就该勉强过半，实际 ${got.confidence}`);
});

test("★★★ 一步都没占住 → 退回读文字，把握照实说【不知道】", async () => {
  const body = {
    message: { content: "我觉得应该是 OK 吧" },
    logprobs: [{ top_logprobs: [{ token: "我", logprob: Math.log(0.9) }] }],
  };
  const fake = (async () => ({ ok: true, json: async () => body })) as any;
  const pick = makeLocalPicker(CFG, fake);
  const got = await pick({ system: "s", user: "x", options: ["OK", "SKIP"] as const, fallback: "SKIP" });
  assert.equal(got.best, "OK", "文字里认得出就用它");
  assert.equal(got.confidence, null, "★ 但绝不编一个把握出来");
  assert.equal(got.from, "text");
});

test("★ 文字里也认不出 → 退到失效方向", async () => {
  const body = { message: { content: "嗯……" }, logprobs: [] };
  const fake = (async () => ({ ok: true, json: async () => body })) as any;
  const pick = makeLocalPicker(CFG, fake);
  const got = await pick({ system: "s", user: "x", options: ["OK", "SKIP"] as const, fallback: "OK" });
  assert.equal(got.best, "OK");
  assert.equal(got.confidence, null);
});

test("🧮 所有调用点带的显卡层数 / 上下文都是同一份（不一样 ollama 就整个重装模型）", async () => {
  const { ollamaOptions } = await import("./LocalJudge");
  assert.deepEqual(ollamaOptions({ temperature: 0 }), { temperature: 0, num_gpu: LOCAL_GPU_LAYERS, num_ctx: LOCAL_CTX });
  assert.equal(LOCAL_GPU_LAYERS, 24, "默认省显存：约六成层放显卡");
  assert.equal(LOCAL_CTX, 8192);
});
