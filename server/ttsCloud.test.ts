import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CLOUD_FAILS_TO_REST, CLOUD_REST_MS, cloudRequest, cloudResting, cloudSynth, noteCloudResult, refDataUri, resetCloudRest } from "./ttsCloud";

const FAKE_KEY = "sk-test-0000000000000000";
const env = { MIMO_API_KEY: FAKE_KEY, SILICONFLOW_API_KEY: FAKE_KEY } as NodeJS.ProcessEnv;
function tmpRef(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ttscloud-"));
  const f = path.join(dir, "ref.wav");
  fs.writeFileSync(f, Buffer.from("RIFF-假装是参考音"));
  return f;
}

test("☁ 两家的请求：小米文字放 assistant、参考音放 audio.voice；硅基放 references 带原话", () => {
  const uri = "data:audio/wav;base64,AAAA";
  const m = cloudRequest("mimo", "好呀，那我等你。", uri, "参考原话", FAKE_KEY);
  assert.equal(m.url, "https://api.xiaomimimo.com/v1/chat/completions");
  const mb = JSON.parse(String(m.init.body));
  assert.equal(mb.model, "mimo-v2.5-tts-voiceclone");
  assert.deepEqual(mb.messages.at(-1), { role: "assistant", content: "好呀，那我等你。" });
  assert.equal(mb.audio.voice, uri);
  const s = cloudRequest("siliconflow", "好呀，那我等你。", uri, "参考原话", FAKE_KEY);
  assert.equal(s.url, "https://api.siliconflow.cn/v1/audio/speech");
  const sb = JSON.parse(String(s.init.body));
  assert.equal(sb.input, "好呀，那我等你。");
  assert.deepEqual(sb.references, [{ audio: uri, text: "参考原话" }]);
  assert.equal((s.init.headers as Record<string, string>).Authorization, `Bearer ${FAKE_KEY}`);
});

test("☁ 参考音转 data URI：按扩展名给类型，文件改了重读", () => {
  const f = tmpRef();
  const a = refDataUri(f);
  assert.match(a, /^data:audio\/wav;base64,/);
  fs.writeFileSync(f, Buffer.from("换了一段"));
  fs.utimesSync(f, new Date(), new Date(Date.now() + 5000));
  assert.notEqual(refDataUri(f), a);
});

test("☁ 合成：小米从 JSON 里取 wav、硅基直接收 mp3；没 key / 没参考音 / 硅基缺原话 / 超时都抛（交给上层回落）", async () => {
  const ref = { audioPath: tmpRef(), promptText: "参考原话", promptLang: "zh" };
  const mimoFetch = (async () => new Response(JSON.stringify({ choices: [{ message: { audio: { data: "UklGRg==" } } }] }))) as typeof fetch;
  assert.deepEqual(await cloudSynth("mimo", "你好。", ref, { timeoutMs: 1000, fetcher: mimoFetch, env }), { dataB64: "UklGRg==", format: "audio/wav" });
  const sfFetch = (async () => new Response(Buffer.from("ID3假的mp3"))) as typeof fetch;
  const sf = await cloudSynth("siliconflow", "你好。", ref, { timeoutMs: 1000, fetcher: sfFetch, env });
  assert.equal(sf.format, "audio/mpeg");
  assert.equal(Buffer.from(sf.dataB64, "base64").toString(), "ID3假的mp3");

  await assert.rejects(cloudSynth("mimo", "你好。", ref, { timeoutMs: 1000, fetcher: mimoFetch, env: {} }), /还没配 key/);
  await assert.rejects(cloudSynth("mimo", "你好。", null, { timeoutMs: 1000, fetcher: mimoFetch, env }), /参考音/);
  await assert.rejects(cloudSynth("siliconflow", "你好。", { ...ref, promptText: "" }, { timeoutMs: 1000, fetcher: sfFetch, env }), /原话/);
  await assert.rejects(cloudSynth("mimo", "你好。", ref, { timeoutMs: 1000, fetcher: (async () => new Response("忙", { status: 429 })) as typeof fetch, env }), /HTTP 429/);
  await assert.rejects(cloudSynth("mimo", "你好。", ref, { timeoutMs: 1000, fetcher: (async () => new Response(JSON.stringify({ choices: [] }))) as typeof fetch, env }), /没有声音/);
  const hang = ((_u: unknown, init?: RequestInit) => new Promise<Response>((_r, rej) => {
    const keep = setTimeout(() => rej(new Error("没被叫停")), 5000);
    init?.signal?.addEventListener("abort", () => { clearTimeout(keep); rej(init.signal!.reason); });
  })) as typeof fetch;
  await assert.rejects(cloudSynth("mimo", "你好。", ref, { timeoutMs: 50, fetcher: hang, env }), /秒没回来/);
});

test("☁ 连着没成就歇一会儿；成一次就清零；歇够了再试", () => {
  resetCloudRest();
  const t0 = 1_000_000;
  for (let i = 1; i < CLOUD_FAILS_TO_REST; i++) assert.equal(noteCloudResult(false, t0), false);
  assert.equal(noteCloudResult(true, t0), false, "中间成一次 → 从头数");
  for (let i = 1; i < CLOUD_FAILS_TO_REST; i++) noteCloudResult(false, t0);
  assert.equal(noteCloudResult(false, t0), true, "够数了 → 歇");
  assert.ok(cloudResting(t0 + 1000));
  assert.ok(!cloudResting(t0 + CLOUD_REST_MS + 1));
  resetCloudRest();
});

test("🔒 一轮回复一种声音：第一句先试云端，成了这轮只等云端，没成这轮全用微软（主人 11-30）", async () => {
  const { voiceStep } = await import("./ttsCloud");
  const lock: { engine: "cloud" | "msedge" | null } = { engine: null };
  assert.equal(voiceStep(lock), "cloud-first");
  lock.engine = "cloud";
  assert.equal(voiceStep(lock), "cloud-only", "第一句云端成了：后面只等云端，不换微软");
  lock.engine = "msedge";
  assert.equal(voiceStep(lock), "edge", "第一句没成：这轮全用微软");
});
