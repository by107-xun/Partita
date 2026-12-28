import readline from "node:readline";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extractWhisperMel80 } from "./voice/whisperMel.mjs";

const require = createRequire(import.meta.url);

function moduleSearchPaths() {
  const base = (process.env.PARTITA_MODULES_DIR || "").trim();
  const dirs = [];
  if (base) {
    const pref = path.join(base, "semantic-local", "node_modules");
    if (fs.existsSync(pref)) dirs.push(pref);
    if (fs.existsSync(base)) {
      try {
        for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
          if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
          const nm = path.join(base, ent.name, "node_modules");
          if (fs.existsSync(nm) && !dirs.includes(nm)) dirs.push(nm);
        }
      } catch {  }
    }
  }
  return dirs;
}

function resolvePkg(pkgName) {
  try { return require.resolve(pkgName); } catch {  }
  for (const nm of moduleSearchPaths()) {
    try {
      const mReq = createRequire(path.join(nm, "_anchor.cjs"));
      return mReq.resolve(pkgName);
    } catch {  }
  }
  return null;
}

const MODEL = (process.env.PARTITA_EMBED_MODEL || "").trim() || "Xenova/bge-small-zh-v1.5";
let extractor = null;
let loadedDim = 512;
let smartTurnSession = null;
let smartTurnModelLoaded = "";
let ortMod = null;

function loadOrt() {
  if (ortMod) return ortMod;
  const direct = resolvePkg("onnxruntime-node");
  if (direct) {
    ortMod = createRequire(direct)(direct);
    return ortMod;
  }
  const hfEntry = resolvePkg("@huggingface/transformers");
  if (!hfEntry) throw new Error("未安装本地语义向量模块（semantic-local）");
  const hfDir = path.dirname(hfEntry);
  const hfReq = createRequire(hfEntry);
  ortMod = hfReq(hfReq.resolve("onnxruntime-node", { paths: [hfDir, path.join(hfDir, "..")] }));
  return ortMod;
}

function reply(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleMessage(msg) {
  const id = msg?.id ?? 0;
  const cmd = msg?.cmd;
  if (cmd === "shutdown") {
    reply({ id, ok: true });
    process.exit(0);
  }
  if (cmd === "init") {
    try {
      if (!extractor) {
        let mod;
        let isV3 = false;
        const hfEntry = resolvePkg("@huggingface/transformers");
        if (hfEntry) {
          mod = await import(pathToFileURL(hfEntry).href);
          isV3 = true;
        } else {
          try {
            mod = await import("@huggingface/transformers");
            isV3 = true;
          } catch {
            mod = await import("@xenova/transformers");
          }
        }
        const { pipeline, env } = mod;
        env.remoteHost = "https://hf-mirror.com";
        if (typeof msg.cacheDir === "string" && msg.cacheDir) {
          env.cacheDir = msg.cacheDir;
        }
        env.allowLocalModels = false;
        extractor = await pipeline("feature-extraction", MODEL, isV3 ? { dtype: "q8" } : undefined);
        const probe = await extractor("hi", { pooling: "mean", normalize: true });
        loadedDim = probe?.data?.length || 512;
      }
      reply({ id, ok: true, dim: loadedDim });
    } catch (e) {
      reply({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  if (cmd === "embed") {
    try {
      if (!extractor) {
        reply({ id, ok: false, error: "not_initialized" });
        return;
      }
      const text = String(msg.text ?? "").trim();
      if (!text) {
        reply({ id, ok: false, error: "empty" });
        return;
      }
      const out = await extractor(text, { pooling: "mean", normalize: true });
      const arr = Float32Array.from(out.data);
      const b64 = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength).toString("base64");
      reply({ id, ok: true, b64 });
    } catch (e) {
      reply({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  if (cmd === "embed_batch") {
    try {
      if (!extractor) {
        reply({ id, ok: false, error: "not_initialized" });
        return;
      }
      const texts = Array.isArray(msg.texts) ? msg.texts : [];
      if (!texts.length) {
        reply({ id, ok: true, dim: loadedDim, count: 0, b64: "", valid: [] });
        return;
      }
      const packed = new Float32Array(texts.length * loadedDim);
      const valid = new Array(texts.length).fill(false);
      for (let i = 0; i < texts.length; i++) {
        const text = String(texts[i] ?? "").trim();
        if (!text) continue;
        const out = await extractor(text, { pooling: "mean", normalize: true });
        if (out?.data && out.data.length === loadedDim) {
          packed.set(out.data, i * loadedDim);
          valid[i] = true;
        }
      }
      const b64 = Buffer.from(packed.buffer, packed.byteOffset, packed.byteLength).toString("base64");
      reply({ id, ok: true, dim: loadedDim, count: texts.length, b64, valid });
    } catch (e) {
      reply({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  if (cmd === "smart_turn") {
    try {
      const modelFile = String(msg.modelFile ?? "").trim();
      const b64 = String(msg.pcmB64 ?? "");
      if (!modelFile || !fs.existsSync(modelFile) || !b64) {
        reply({ id, ok: false, error: "smart_turn_unavailable" });
        return;
      }
      const ort = loadOrt();
      if (!smartTurnSession || smartTurnModelLoaded !== modelFile) {
        smartTurnSession = await ort.InferenceSession.create(modelFile, {
          executionProviders: ["cpu"],
          intraOpNumThreads: 2,
        });
        smartTurnModelLoaded = modelFile;
      }
      const buf = Buffer.from(b64, "base64");
      const aligned = new ArrayBuffer(buf.byteLength);
      new Uint8Array(aligned).set(buf);
      const pcm = new Float32Array(aligned);
      const mel = extractWhisperMel80(pcm);
      const out = await smartTurnSession.run({
        input_features: new ort.Tensor("float32", mel, [1, 80, 800]),
      });
      const logit = Number(out.logits?.data?.[0] ?? 0);
      const prob = 1 / (1 + Math.exp(-logit));
      reply({ id, ok: true, prob, complete: prob >= 0.5 });
    } catch (e) {
      reply({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  reply({ id, ok: false, error: "unknown_cmd" });
}

let chain = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  let parsed = null;
  try { parsed = JSON.parse(s); } catch { return; }
  chain = chain.then(() => handleMessage(parsed)).catch(() => {});
});
rl.on("close", () => {
  process.exit(0);
});
