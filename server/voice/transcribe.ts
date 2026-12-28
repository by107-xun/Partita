import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { initOfflineAsr, recognizeOffline } from "../asr-offline";
import { cloudTimeoutMs, recognizeCloud } from "../asrCloud";
import { applyAsrFixes, ASR_FIX_ENV, asrFixesFromEnv } from "../asrFix";
import { cosine, embed, initSpeaker, loadOwner, loadOwnerWatch, loadOwnerWechat } from "../speaker";
import { loadOfflineOwner } from "./enrollOwner";
import { alternation, recluster } from "./recluster";
import { modelPath } from "../paths";
import { OWNER_THRESHOLD } from "../conn/voiceIn";
import { type RecordingClock, atOffset, fmt, resolveRecordingClock } from "./recordingClock";
import { transcribeScreenrecDir } from "../screenrec/transcribeWorker";
import { tryDiarizeWithSortformer, type DiarizedTurn } from "./sortformerAdapter";
import { analyzeOwnerPresence } from "./ownerPresence";
import { loadOptionalPackage } from "../system/optionalModules";

const getSherpa = () => {
  const s = loadOptionalPackage<any>("sherpa-onnx-node", "voice-local");
  if (!s) throw new Error("未安装本地语音引擎模块（voice-local），请在控制台「设置 → 模块与模型」一键安装");
  return s;
};
const sherpa = new Proxy({} as Record<string, any>, {
  get(_t, prop) { return getSherpa()[prop as string]; },
});

const SR = 16000;
const DEFAULT_CHUNK_SEC = 15;
export const EMPTY_MARK = "（没识别出内容）";
const MIN_EMBED_SEC = 0.6;

export function mmss(sec: number): string {
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function readPcm16Wav(buf: Buffer): Float32Array {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("不是 wav");
  }
  let off = 12, fmtc: { ch: number; rate: number; bits: number } | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt ") {
      fmtc = { ch: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
      if (buf.readUInt16LE(body) !== 1) throw new Error("不是未压缩 PCM");
    } else if (id === "data") {
      if (!fmtc) throw new Error("data 块在 fmt 之前，读不了");
      if (fmtc.ch !== 1 || fmtc.rate !== SR || fmtc.bits !== 16) {
        throw new Error(`要 16k 单声道 16bit，这个是 ${fmtc.rate}Hz/${fmtc.ch}声道/${fmtc.bits}bit`);
      }
      const n = Math.min(size, buf.length - body) >> 1;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(body + i * 2) / 32768;
      return out;
    }
    off = body + size + (size & 1);
  }
  throw new Error("wav 里没找到 data 块");
}

function ffmpegBin(): string {
  const fromEnv = process.env.PARTITA_FFMPEG;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  return "ffmpeg";
}

function decode(file: string): Buffer {
  const dir = fs.mkdtempSync(path.join(process.env.TEMP || ".", "sl-asr-"));
  const out = path.join(dir, "a.wav");
  try {
    execFileSync(ffmpegBin(), ["-v", "error", "-i", file, "-ac", "1", "-ar", String(SR), "-f", "wav", out], { stdio: "pipe", windowsHide: true });
  } catch {
    throw new Error(`解不开 ${path.extname(file)}：PATH 里没有 ffmpeg。`
      + "要么把 PARTITA_FFMPEG 指到 ffmpeg.exe，要么先自己导出成 16k 单声道 wav。");
  }
  const buf = fs.readFileSync(out);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {  }
  return buf;
}

export function noiseCeiling(sims: number[]): { max: number; p99: number; p95: number; suggest: number } | null {
  const xs = sims.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const q = (p: number) => xs[Math.max(0, Math.min(xs.length - 1, Math.ceil(p * xs.length) - 1))];
  const max = xs[xs.length - 1];
  return { max, p99: q(0.99), p95: q(0.95), suggest: Math.ceil((max + 0.04) * 20) / 20 };
}

export function writeWav(file: string, chunks: Float32Array[], gapSec = 0.4): void {
  const gap = new Float32Array(Math.round(gapSec * SR));
  const parts: Float32Array[] = [];
  for (const c of chunks) { parts.push(c, gap); }
  const n = parts.reduce((a, b) => a + b.length, 0);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0, "ascii"); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii"); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii"); buf.writeUInt32LE(n * 2, 40);
  let o = 44;
  for (const part of parts) {
    for (const v of part) { buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32768))), o); o += 2; }
  }
  fs.writeFileSync(file, buf);
}

export const NEAR_MISS_FROM = 0.18;

export const OFFLINE_OWNER_THRESHOLD = 0.35;

export interface Utterance {
  from: number;
  to: number;
  at: string;
  speaker: string;
  who: string;
  ownerSim: number | null;
  rms: number;
  voiceprint: number[] | null;
  overlap?: boolean;
  text: string;
}

function segmentsOf(pcm: Float32Array, diarize: boolean, clusters?: number): { segments: DiarizedTurn[]; engine: "none" | "sortformer" | "pyannote" } {
  if (!diarize) {
    const out: DiarizedTurn[] = [];
    for (let i = 0; i < pcm.length; i += DEFAULT_CHUNK_SEC * SR) {
      out.push({ start: i / SR, end: Math.min(i + DEFAULT_CHUNK_SEC * SR, pcm.length) / SR, speaker: -1 });
    }
    return { segments: out, engine: "none" };
  }
  if (!clusters) {
    const sf = tryDiarizeWithSortformer(pcm);
    if (sf && sf.segments.length > 0) {
      return { segments: sf.segments, engine: "sortformer" };
    }
  }
  const segModel = modelPath("sherpa-onnx-pyannote-segmentation-3-0", "model.onnx");
  const embModel = modelPath("speaker.onnx");
  for (const [what, f] of [["分割模型", segModel], ["声纹模型", embModel]] as const) {
    if (!fs.existsSync(f)) throw new Error(`${what}还没下载（要放这儿：${f}）。不想分说话人就加 --no-diarize`);
  }
  const key = clusters ?? 0;
  let sd = sdCache.get(key);
  if (!sd) {
    if (sdCache.size >= 2) {
      const oldestKey = sdCache.keys().next().value;
      if (oldestKey !== undefined) sdCache.delete(oldestKey);
    }
    const diarizeThreads = Math.max(
      1,
      Math.min(4, Number(process.env.PARTITA_DIARIZE_THREADS) || Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2)))),
    );
    sd = new sherpa.OfflineSpeakerDiarization({
      segmentation: { pyannote: { model: segModel }, numThreads: diarizeThreads, debug: 0 },
      embedding: { model: embModel, numThreads: diarizeThreads, debug: 0 },
      clustering: clusters ? { numClusters: clusters } : { threshold: 0.5 },
      minDurationOn: 0.2,
      minDurationOff: 0.3,
    });
    sdCache.set(key, sd);
  }
  return { segments: sd.process(pcm) as DiarizedTurn[], engine: "pyannote" };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sdCache = new Map<number, any>();

const PROGRESS = process.env.PARTITA_PROGRESS === "1";
function progress(phase: "diarize" | "recognize" | "done", done: number, total: number): void {
  if (PROGRESS) console.log(`@@progress ${phase} ${done} ${total}`);
}

let offlineAsrReady = false;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--") && !isAtValue(args, a));
  const ai = args.indexOf("--at");
  const given = ai >= 0 ? args[ai + 1] : undefined;
  const diarize = !args.includes("--no-diarize");
  const noOwner = args.includes("--no-owner");
  if (!file || !fs.existsSync(file)) {
    console.error('用法：npm run asr:offline -- "<音频文件>" [--at "2026-09-18 11:18"] [--no-diarize]');
    process.exit(1);
  }
  offlineAsrReady = initOfflineAsr();
  if (!offlineAsrReady) { console.error("离线模型没就绪（见上面那行）"); process.exit(1); }
  initSpeaker();
  await transcribeFile(file, given, diarize, noOwner);
}

async function transcribeFile(
  file: string,
  given: string | undefined,
  diarize: boolean,
  noOwner: boolean,
  clusters?: number,
  cloudModel?: string,
  auditClips = true,
): Promise<void> {
  const owner = loadOwner() ?? loadOfflineOwner();
  const whichPrint = loadOwner() ? "近场（owner-voiceprint.json）" : "裤兜域（⚠ 实测更差，只是近场那份不在）";
  const ownerWx = loadOwnerWechat();
  const ownerWatch = loadOwnerWatch();

  const clock: RecordingClock = resolveRecordingClock(file, given);

  const raw = fs.readFileSync(file);
  const pcm = path.extname(file).toLowerCase() === ".wav" ? readPcm16Wav(raw) : readPcm16Wav(decode(file));
  const total = pcm.length / SR;
  console.log(`【${path.basename(file)}】${mmss(total)}（${(total / 60).toFixed(1)} 分钟）`);
  console.log(`  ⏰ 录音起始：${clock.note}`);
  if (clock.basis === "mtime") console.log("     ★ 这一档最弱。抽出来的日程会歪，真要用就加 --at");
  if (!owner) console.log("  ⚠ 还没录过主人声纹 —— 分得出几个人，但认不出哪个是主人");
  else console.log(`  🔑 用的声纹：${whichPrint}${ownerWx ? " + 微信语音那份" : ""}${ownerWatch ? " + 手表麦那份" : ""}${ownerWx || ownerWatch ? "（多份取高）" : ""}｜门槛 ${OFFLINE_OWNER_THRESHOLD}`);

  const t0 = Date.now();
  progress("diarize", 0, 1);
  const { segments: segs, engine: diarEngine } = segmentsOf(pcm, diarize, clusters);
  progress("diarize", 1, 1);
  if (diarize) {
    const ovCount = segs.filter((s) => s.overlap).length;
    console.log(`  🗣 [${diarEngine}] 分出 ${segs.length} 段、${new Set(segs.filter((s) => !s.overlap).map((s) => s.speaker)).size} 个人${ovCount ? `（含 ${ovCount} 段多人重叠，已跳过混音声纹）` : ""}（用了 ${((Date.now() - t0) / 1000).toFixed(0)} 秒）`);
  }

  const utts: Utterance[] = [];
  const fixes = asrFixesFromEnv();
  const useCloudAsr = !!cloudModel && !!process.env.SILICONFLOW_API_KEY?.trim();
  let cloudOkCount = 0;
  for (const s of segs) {
    const a = Math.max(0, Math.floor(s.start * SR));
    const b = Math.min(pcm.length, Math.ceil(s.end * SR));
    if (b <= a) continue;
    const slice = pcm.subarray(a, b);
    let rawText = "";
    if (useCloudAsr) {
      const cloudText = await recognizeCloud(slice, Math.min(12_000, cloudTimeoutMs(slice.length) + 4000), fetch, cloudModel);
      if (cloudText !== null) { rawText = cloudText; cloudOkCount++; }
    }
    if (!rawText && offlineAsrReady) rawText = recognizeOffline(slice).trim();
    const text = applyAsrFixes(rawText, fixes);
    const vp = !s.overlap && (b - a) / SR >= MIN_EMBED_SEC ? embed(slice) : null;
    let sum = 0;
    for (const v of slice) sum += v * v;
    const rms = Math.sqrt(sum / Math.max(1, slice.length));
    const sim = vp && owner ? Math.max(
      cosine(vp, owner),
      ownerWx ? cosine(vp, ownerWx) : -1,
      ownerWatch ? cosine(vp, ownerWatch) : -1,
    ) : null;
    utts.push({
      from: s.start, to: s.end,
      at: new Date(atOffset(clock, s.start)).toISOString(),
      speaker: s.overlap ? "overlap" : (s.speaker < 0 ? "" : `spk${s.speaker}`),
      who: sim !== null && sim >= OFFLINE_OWNER_THRESHOLD ? "主人" : "",
      ownerSim: sim === null ? null : Number(sim.toFixed(3)),
      rms: Number(rms.toFixed(5)),
      voiceprint: vp ? Array.from(vp, (x) => Number(x.toFixed(4))) : null,
      ...(s.overlap ? { overlap: true } : {}),
      text: text || EMPTY_MARK,
    });
    if (utts.length % 40 === 0) process.stdout.write(`  …${mmss(s.start)}\r`);
    if (utts.length % 10 === 0) progress("recognize", utts.length, segs.length);
  }
  const took = (Date.now() - t0) / 1000;

  if (diarize) {
    const rc = recluster(utts.map((u) => ({ from: u.from, to: u.to, voiceprint: u.overlap ? null : u.voiceprint })));
    utts.forEach((u, i) => { u.speaker = u.overlap ? "overlap" : rc.speakers[i]; });
    const alt = alternation(rc.speakers);
    console.log(`  👥 重新聚类：${rc.count} 个人（拿 ${rc.used}/${rc.total} 段够长的算的，短的或重叠标"不知道"）`);
    console.log(`     时间上换了 ${alt.flips} 次｜最长连着同一人 ${alt.longestRun} 段`
      + "　← 真对话该频繁交替；一坨到底说明没真分开");
  }

  const base = path.join(path.dirname(file), path.basename(file, path.extname(file)));
  const engineLabel = useCloudAsr && cloudOkCount > 0 ? `云端 ASR（${cloudModel}）` : "SenseVoice（离线）";
  const head = [
    `${engineLabel}${diarize ? " ＋ 说话人分离" : "  —— 按 15 秒固定切块"}`,
    `录音起始：${fmt(clock.startedAt)}（依据：${clock.basis}）`,
    "",
  ];
  fs.writeFileSync(`${base}_转写_SenseVoice.txt`, head.concat(utts.map((u) =>
    `${mmss(u.from)}  ${u.speaker ? `[${u.who || u.speaker}] ` : ""}${u.text}`)).join("\n") + "\n", "utf8");
  fs.writeFileSync(`${base}_转写.jsonl`,
    utts.map((u) => JSON.stringify(u)).join("\n") + "\n", "utf8");

  const ownerTemplates = [owner, ownerWx, ownerWatch].filter((x): x is Float32Array => Boolean(x && x.length));
  if (ownerTemplates.length && !noOwner && pcm.length >= SR * 3) {
    try {
      const devHint = /手表|watch/i.test(path.basename(file)) ? "watch" : "phone";
      const pres = analyzeOwnerPresence(pcm, ownerTemplates, { device: devHint });
      fs.writeFileSync(`${base}_主人在场.json`, JSON.stringify({
        diarizer: diarEngine,
        device: devHint,
        ...pres,
      }, null, 2), "utf8");
      console.log(`  👂 3s 主人在场线索：窗口 ${pres.windowCount} 个，最高分 ${pres.peakSim}（${pres.calibrated ? (pres.present ? `命中 ${pres.hitCount} 窗` : "未过校准线") : "该声学条件尚未完成跨日校准，仅留线索"}）`);
    } catch {  }
  }

  const listIdx: string[] = [];
  if (auditClips) {
    const band = (lo: number, hi: number) => utts
      .map((u, i) => ({ u, i }))
      .filter(({ u }) => u.ownerSim !== null && u.ownerSim >= lo && u.ownerSim < hi);
    const hit = band(OFFLINE_OWNER_THRESHOLD, 9);
    const near = band(NEAR_MISS_FROM, OFFLINE_OWNER_THRESHOLD);
    const cut = (xs: typeof hit) => xs.map(({ u }) =>
      pcm.subarray(Math.max(0, Math.floor(u.from * SR)), Math.min(pcm.length, Math.ceil(u.to * SR))));
    for (const [tag, xs] of [["像是主人", hit], ["差一点", near]] as const) {
      if (!xs.length) continue;
      writeWav(`${base}_${tag}.wav`, cut(xs));
      listIdx.push(`  🔊 ${base}_${tag}.wav　（${xs.length} 段，按顺序）`);
      for (const { u } of xs) listIdx.push(`       ${mmss(u.from)}  相似度 ${u.ownerSim}  ${u.text.slice(0, 22)}`);
    }
  }

  if (noOwner) {
    const nc = noiseCeiling(utts.map((u) => u.ownerSim).filter((x): x is number => x !== null));
    console.log("\n★ --no-owner：这份里主人没说话，所以每一段都是【确认的负例】");
    if (!nc) console.log("  （一段声纹都没算出来，量不了）");
    else {
      console.log(`  噪声天花板 ${nc.max.toFixed(3)}｜99% ${nc.p99.toFixed(3)}｜95% ${nc.p95.toFixed(3)}`);
      console.log(`  → 想在这份材料上【零假阳性】，门槛得 > ${nc.max.toFixed(3)}，建议 ${nc.suggest.toFixed(2)}`);
      console.log(`  眼下用的是 OFFLINE_OWNER_THRESHOLD = ${OFFLINE_OWNER_THRESHOLD}`
        + `（${OFFLINE_OWNER_THRESHOLD > nc.max ? "✅ 高过天花板" : "❌ 压在噪声里，会冒假阳性"}）`);
      console.log("  ⚠ 这只管假阳性那一侧。**漏不漏一次都没量过** —— 那得有一份主人真说了话的录音。");
    }
  }

  const spoke = utts.filter((u) => u.text !== EMPTY_MARK).length;
  const mine = utts.filter((u) => u.who === "主人").length;
  console.log(`  出字 ${spoke}/${utts.length}｜认出是主人的 ${mine} 段｜共 ${took.toFixed(0)} 秒（RTF ${(took / total).toFixed(3)}）`);
  console.log(`  → ${base}_转写_SenseVoice.txt`);
  console.log(`  → ${base}_转写.jsonl   ★ 说话人 ＋ 声纹 ＋ 真实时间都在这份里`);
  progress("done", 1, 1);
  if (listIdx.length) {
    console.log("\n★ 听一遍这两段，告诉我哪些是你 —— **有了真标签，OWNER_THRESHOLD 才谈得上调**：");
    console.log(listIdx.join("\n"));
  }
}

function isAtValue(args: string[], a: string): boolean {
  const i = args.indexOf("--at");
  return i >= 0 && args[i + 1] === a;
}

function serve(): void {
  offlineAsrReady = initOfflineAsr();
  if (!offlineAsrReady && !process.env.SILICONFLOW_API_KEY?.trim()) {
    console.error("离线模型没就绪（且未配置云端转写 key）");
    process.exit(1);
  }
  initSpeaker();
  const IDLE_EXIT_MS = Math.max(60_000, Number(process.env.PARTITA_ASR_WORKER_IDLE_MS) || 10 * 60_000);
  let buf = "";
  let inFlight = 0;
  let idleTimer: NodeJS.Timeout | null = null;
  const armSelfIdleExit = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (inFlight > 0) return;
    idleTimer = setTimeout(() => {
      if (inFlight <= 0) {
        console.log("[转写常驻] 闲置超时，自动退出归还 ONNX 内存（下次按需透明拉起）");
        process.exit(0);
      }
    }, IDLE_EXIT_MS);
    idleTimer.unref?.();
  };
  armSelfIdleExit();
  let queue: Promise<void> = Promise.resolve();
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/); buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let job: {
        id?: unknown; kind?: unknown; file?: unknown; at?: unknown; fixes?: unknown; ffmpeg?: unknown;
        diarize?: unknown; clusters?: unknown; cloudAsr?: unknown; auditClips?: unknown;
        audioDir?: unknown; outDir?: unknown; srcDir?: unknown; clipsDir?: unknown; names?: unknown;
      };
      try { job = JSON.parse(line); } catch { continue; }
      inFlight++;
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      queue = queue.then(async () => {
        const id = String(job.id ?? "");
        try {
          if (job.kind === "screenrec") {
            const audioDir = typeof job.audioDir === "string" ? job.audioDir : "";
            const outDir = typeof job.outDir === "string" ? job.outDir : "";
            if (!audioDir || !outDir) throw new Error("screenrec 转写缺少目录参数");
            transcribeScreenrecDir({
              audioDir,
              outDir,
              srcDir: typeof job.srcDir === "string" && job.srcDir ? job.srcDir : undefined,
              clipsDir: typeof job.clipsDir === "string" && job.clipsDir ? job.clipsDir : undefined,
              names: Array.isArray(job.names) ? job.names : [],
              fixes: Array.isArray(job.fixes) ? job.fixes : [],
              initOfflineAsrFn: () => offlineAsrReady || (offlineAsrReady = initOfflineAsr()),
            });
            console.log(`@@done ${id} ok`);
            return;
          }
          process.env[ASR_FIX_ENV] = JSON.stringify(Array.isArray(job.fixes) ? job.fixes : []);
          if (typeof job.ffmpeg === "string" && job.ffmpeg) process.env.PARTITA_FFMPEG = job.ffmpeg; else delete process.env.PARTITA_FFMPEG;
          if (typeof job.file !== "string" || !fs.existsSync(job.file)) throw new Error("录音文件不在了");
          const cloudModel = typeof job.cloudAsr === "string" && job.cloudAsr.trim() ? job.cloudAsr.trim() : undefined;
          await transcribeFile(job.file, typeof job.at === "string" ? job.at : undefined, job.diarize !== false, false, typeof job.clusters === "number" ? job.clusters : undefined, cloudModel, job.auditClips !== false);
          console.log(`@@done ${id} ok`);
        } catch (e) {
          const msg = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");
          console.error(msg);
          console.log(`@@done ${id} error ${msg}`);
        } finally {
          inFlight = Math.max(0, inFlight - 1);
          armSelfIdleExit();
        }
      });
    }
  });
  process.stdin.on("end", () => { void queue.finally(() => process.exit(0)); });
}

if (/transcribe\.(ts|mjs)$/.test(process.argv[1] ?? "")) {
  if (process.argv.includes("--serve")) serve();
  else void main().catch((e) => { console.error(e); process.exit(1); });
}
