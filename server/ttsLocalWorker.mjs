import readline from "node:readline";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);

function moduleSearchPaths() {
  const base = (process.env.PARTITA_MODULES_DIR || "").trim();
  const dirs = [];
  if (base) {
    const pref = path.join(base, "voice-local", "node_modules");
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

function loadSherpa() {
  try { return require("sherpa-onnx-node"); } catch {  }
  for (const nm of moduleSearchPaths()) {
    try {
      const mReq = createRequire(path.join(nm, "_anchor.cjs"));
      return mReq("sherpa-onnx-node");
    } catch {  }
  }
  return null;
}

function float32ToWavBuffer(samples, sampleRate) {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const s16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buf.writeInt16LE(s16, 44 + i * 2);
  }
  return buf;
}

let ttsEngine = null;
let loadedLabel = "";

function reply(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function handleMessage(msg) {
  const id = msg?.id ?? 0;
  const cmd = msg?.cmd;
  if (cmd === "shutdown") {
    reply({ id, ok: true });
    process.exit(0);
  }
  if (cmd === "init") {
    try {
      if (!ttsEngine) {
        const sherpa = loadSherpa();
        if (!sherpa?.OfflineTts) {
          reply({ id, ok: false, error: "sherpa_onnx_missing" });
          return;
        }
        ttsEngine = new sherpa.OfflineTts(msg.cfg);
        loadedLabel = String(msg.label || "本机离线神经语音");
      }
      reply({ id, ok: true, label: loadedLabel });
    } catch (e) {
      reply({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  if (cmd === "synth") {
    try {
      if (!ttsEngine) {
        reply({ id, ok: false, error: "not_initialized" });
        return;
      }
      const text = String(msg.text || "").trim();
      if (!text) {
        reply({ id, ok: false, error: "empty_text" });
        return;
      }
      const sid = Number.isInteger(msg.sid) ? Number(msg.sid) : 0;
      const speed = Math.max(0.6, Math.min(1.6, Number(msg.speed) || 1.05));
      const out = ttsEngine.generate({ text, sid, speed });
      if (!out?.samples || out.samples.length === 0) {
        reply({ id, ok: false, error: "local_onnx_tts_empty_audio" });
        return;
      }
      const samples = out.samples instanceof Float32Array ? out.samples : new Float32Array(out.samples);
      const wav = float32ToWavBuffer(samples, Number(out.sampleRate) || 44100);
      reply({ id, ok: true, dataB64: wav.toString("base64"), format: "audio/wav" });
    } catch (e) {
      reply({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  reply({ id, ok: false, error: `unknown_cmd:${String(cmd)}` });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch { return; }
  handleMessage(msg);
});
rl.on("close", () => process.exit(0));
