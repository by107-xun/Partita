import fs from "node:fs";
import path from "node:path";
import { dataPath, resPath } from "../paths";

export const NONE_CLASS_LABEL = "__NONE__";

export interface LinearHeadMetrics {
  trainedAt: string;
  trainCount: number;
  holdoutCount: number;
  trainAcc: number;
  holdoutDomainAcc: number;
  holdoutGreenRecall: number;
  holdoutFalsePositiveRate: number;
  nllBeforeTemp: number;
  nllAfterTemp: number;
}

export interface SerializedLinearHead {
  version: 1;
  model: string;
  dim: number;
  labels: string[];
  temperature: number;
  bias: number[];
  weightsB64: string;
  metrics?: LinearHeadMetrics;
}

export interface LoadedLinearHead {
  model: string;
  dim: number;
  labels: readonly string[];
  labelToIndex: ReadonlyMap<string, number>;
  noneIdx: number;
  temperature: number;
  bias: Float32Array;
  weights: Float32Array;
  metrics?: LinearHeadMetrics;
  sourcePath?: string;
}

export interface LinearHeadPrediction {
  probs: Float32Array;
  top1Idx: number;
  top1Label: string;
  top1Prob: number;
  top2Idx: number;
  top2Label: string;
  top2Prob: number;
  noneProb: number;
}

export const BUILTIN_LINEAR_HEAD_PATH = resPath("router", "linear-head-weights.json");
export const LOCAL_LINEAR_HEAD_PATH = dataPath("route-linear-head.local.json");

export function encodeFloat32B64(arr: Float32Array): string {
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength).toString("base64");
}

export function decodeFloat32B64(b64: string, expectedLen: number): Float32Array | null {
  try {
    const buf = Buffer.from(b64, "base64");
    if (buf.byteLength !== expectedLen * 4) return null;
    const aligned = new ArrayBuffer(buf.byteLength);
    new Uint8Array(aligned).set(buf);
    return new Float32Array(aligned);
  } catch {
    return null;
  }
}

export function serializeLinearHead(head: LoadedLinearHead): SerializedLinearHead {
  return {
    version: 1,
    model: head.model,
    dim: head.dim,
    labels: [...head.labels],
    temperature: Number(head.temperature.toFixed(4)),
    bias: Array.from(head.bias, (v) => Number(v.toFixed(6))),
    weightsB64: encodeFloat32B64(head.weights),
    ...(head.metrics ? { metrics: head.metrics } : {}),
  };
}

export function deserializeLinearHead(raw: unknown, sourcePath?: string): LoadedLinearHead | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<SerializedLinearHead>;
  if (obj.version !== 1 || !Array.isArray(obj.labels) || !Array.isArray(obj.bias)) return null;
  const dim = Number(obj.dim);
  const numClasses = obj.labels.length;
  if (!Number.isInteger(dim) || dim < 4 || numClasses < 2 || obj.bias.length !== numClasses) return null;
  const temperature = Number(obj.temperature);
  if (!Number.isFinite(temperature) || temperature <= 0.05 || temperature > 20) return null;
  if (typeof obj.weightsB64 !== "string" || !obj.weightsB64) return null;
  const weights = decodeFloat32B64(obj.weightsB64, numClasses * dim);
  if (!weights) return null;
  const bias = Float32Array.from(obj.bias.map((x) => (Number.isFinite(Number(x)) ? Number(x) : 0)));
  const labelToIndex = new Map<string, number>();
  obj.labels.forEach((l, i) => labelToIndex.set(String(l), i));
  const noneIdx = labelToIndex.get(NONE_CLASS_LABEL) ?? -1;
  return {
    model: String(obj.model || "Xenova/bge-small-zh-v1.5"),
    dim,
    labels: obj.labels.map(String),
    labelToIndex,
    noneIdx,
    temperature,
    bias,
    weights,
    metrics: obj.metrics,
    sourcePath,
  };
}

export function loadLinearHeadFromDisk(
  expectedLabels: readonly string[],
  customPaths?: readonly string[],
): LoadedLinearHead | null {
  const candidates = customPaths ?? [LOCAL_LINEAR_HEAD_PATH, BUILTIN_LINEAR_HEAD_PATH];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      const head = deserializeLinearHead(parsed, file);
      if (!head) continue;
      if (head.labels.length !== expectedLabels.length) continue;
      let match = true;
      for (let i = 0; i < expectedLabels.length; i++) {
        if (head.labels[i] !== expectedLabels[i]) {
          match = false;
          break;
        }
      }
      if (match) return head;
    } catch {  }
  }
  return null;
}

export function saveLinearHeadToDisk(head: LoadedLinearHead, targetPath = BUILTIN_LINEAR_HEAD_PATH): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify(serializeLinearHead(head));
  const tmp = `${targetPath}.tmp`;
  fs.writeFileSync(tmp, payload, "utf8");
  fs.renameSync(tmp, targetPath);
}

export function predictLinearHead(head: LoadedLinearHead, qvec: Float32Array): LinearHeadPrediction | null {
  if (qvec.length !== head.dim) return null;
  const C = head.labels.length;
  const D = head.dim;
  const W = head.weights;
  const b = head.bias;
  const invT = 1 / head.temperature;

  const logits = new Float32Array(C);
  let maxLogit = -Infinity;
  for (let c = 0; c < C; c++) {
    let s = b[c];
    const base = c * D;
    for (let j = 0; j < D; j++) s += W[base + j] * qvec[j];
    const z = s * invT;
    logits[c] = z;
    if (z > maxLogit) maxLogit = z;
  }

  const probs = new Float32Array(C);
  let sumExp = 0;
  for (let c = 0; c < C; c++) {
    const e = Math.exp(logits[c] - maxLogit);
    probs[c] = e;
    sumExp += e;
  }
  const invSum = sumExp > 0 ? 1 / sumExp : 1 / C;
  for (let c = 0; c < C; c++) probs[c] *= invSum;

  const noneProb = head.noneIdx >= 0 ? probs[head.noneIdx] : 0;
  let top1Idx = -1;
  let top1Prob = -1;
  let top2Idx = -1;
  let top2Prob = -1;

  for (let c = 0; c < C; c++) {
    if (c === head.noneIdx) continue;
    const p = probs[c];
    if (p > top1Prob) {
      top2Idx = top1Idx;
      top2Prob = top1Prob;
      top1Idx = c;
      top1Prob = p;
    } else if (p > top2Prob) {
      top2Idx = c;
      top2Prob = p;
    }
  }

  return {
    probs,
    top1Idx,
    top1Label: top1Idx >= 0 ? head.labels[top1Idx] : NONE_CLASS_LABEL,
    top1Prob: Math.max(0, top1Prob),
    top2Idx,
    top2Label: top2Idx >= 0 ? head.labels[top2Idx] : NONE_CLASS_LABEL,
    top2Prob: Math.max(0, top2Prob),
    noneProb,
  };
}

export interface LinearTrainSample {
  vec: Float32Array;
  label: string;
  weight?: number;
}

export interface LinearTrainOpts {
  labels: readonly string[];
  model?: string;
  epochs?: number;
  learningRate?: number;
  l2?: number;
  noneClassWeight?: number;
  momentum?: number;
}

export function trainMultinomialLinearHead(
  samples: readonly LinearTrainSample[],
  opts: LinearTrainOpts,
): LoadedLinearHead {
  const labels = [...opts.labels];
  const labelToIndex = new Map<string, number>();
  labels.forEach((l, i) => labelToIndex.set(l, i));
  const noneIdx = labelToIndex.get(NONE_CLASS_LABEL) ?? -1;

  const valid: Array<{ vec: Float32Array; y: number; w: number }> = [];
  let dim = 0;
  for (const s of samples) {
    const idx = labelToIndex.get(s.label);
    if (idx === undefined || !s.vec?.length) continue;
    if (!dim) dim = s.vec.length;
    if (s.vec.length !== dim) continue;
    const baseW = s.weight ?? 1;
    valid.push({ vec: s.vec, y: idx, w: baseW });
  }
  if (!valid.length || !dim) {
    throw new Error("trainMultinomialLinearHead: 无有效训练样本");
  }

  const C = labels.length;
  const N = valid.length;
  const classCounts = new Float64Array(C);
  for (const s of valid) classCounts[s.y] += 1;
  const meanCount = N / C;
  const noneBoost = opts.noneClassWeight ?? 1.25;
  const classScale = new Float64Array(C);
  for (let c = 0; c < C; c++) {
    const cnt = Math.max(1, classCounts[c]);
    classScale[c] = Math.min(2.2, Math.max(0.65, Math.sqrt(meanCount / cnt)));
    if (c === noneIdx) classScale[c] *= noneBoost;
  }

  let totalWeight = 0;
  const effW = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    effW[i] = valid[i].w * classScale[valid[i].y];
    totalWeight += effW[i];
  }
  const invTotalW = 1 / Math.max(1e-9, totalWeight);

  const W = new Float64Array(C * dim);
  const b = new Float64Array(C);
  for (let i = 0; i < N; i++) {
    const base = valid[i].y * dim;
    const v = valid[i].vec;
    const invCnt = 1 / Math.max(1, classCounts[valid[i].y]);
    for (let j = 0; j < dim; j++) W[base + j] += v[j] * invCnt;
  }

  const vW = new Float64Array(C * dim);
  const vB = new Float64Array(C);
  const gW = new Float64Array(C * dim);
  const gB = new Float64Array(C);
  const logits = new Float64Array(C);
  const probs = new Float64Array(C);

  const epochs = opts.epochs ?? 450;
  const lr0 = opts.learningRate ?? 3.2;
  const l2 = opts.l2 ?? 0.004;
  const mu = opts.momentum ?? 0.9;

  for (let ep = 0; ep < epochs; ep++) {
    const lr = lr0 * (0.05 + 0.95 * 0.5 * (1 + Math.cos((Math.PI * ep) / epochs)));
    gW.fill(0);
    gB.fill(0);

    for (let i = 0; i < N; i++) {
      const x = valid[i].vec;
      const y = valid[i].y;
      const wi = effW[i] * invTotalW;

      let maxL = -Infinity;
      for (let c = 0; c < C; c++) {
        let s = b[c];
        const base = c * dim;
        for (let j = 0; j < dim; j++) s += W[base + j] * x[j];
        logits[c] = s;
        if (s > maxL) maxL = s;
      }

      let sumExp = 0;
      for (let c = 0; c < C; c++) {
        const e = Math.exp(logits[c] - maxL);
        probs[c] = e;
        sumExp += e;
      }
      const invSum = 1 / sumExp;

      for (let c = 0; c < C; c++) {
        const diff = (probs[c] * invSum - (c === y ? 1 : 0)) * wi;
        if (diff === 0) continue;
        gB[c] += diff;
        const base = c * dim;
        for (let j = 0; j < dim; j++) gW[base + j] += diff * x[j];
      }
    }

    for (let idx = 0; idx < W.length; idx++) {
      const grad = gW[idx] + l2 * W[idx];
      const prevV = vW[idx];
      const nextV = mu * prevV - lr * grad;
      vW[idx] = nextV;
      W[idx] += -mu * prevV + (1 + mu) * nextV;
    }
    for (let c = 0; c < C; c++) {
      const prevV = vB[c];
      const nextV = mu * prevV - lr * gB[c];
      vB[c] = nextV;
      b[c] += -mu * prevV + (1 + mu) * nextV;
    }
  }

  return {
    model: opts.model ?? "Xenova/bge-small-zh-v1.5",
    dim,
    labels,
    labelToIndex,
    noneIdx,
    temperature: 1.0,
    bias: Float32Array.from(b),
    weights: Float32Array.from(W),
  };
}

export function calibrateTemperature(
  head: LoadedLinearHead,
  valSamples: readonly LinearTrainSample[],
): { temperature: number; nllBefore: number; nllAfter: number } {
  const valid = valSamples
    .map((s) => ({ vec: s.vec, y: head.labelToIndex.get(s.label) ?? -1 }))
    .filter((s) => s.y >= 0 && s.vec.length === head.dim);
  if (!valid.length) return { temperature: 1.0, nllBefore: 0, nllAfter: 0 };

  const C = head.labels.length;
  const D = head.dim;
  const rawLogits: Float32Array[] = valid.map(({ vec }) => {
    const out = new Float32Array(C);
    for (let c = 0; c < C; c++) {
      let s = head.bias[c];
      const base = c * D;
      for (let j = 0; j < D; j++) s += head.weights[base + j] * vec[j];
      out[c] = s;
    }
    return out;
  });

  const evalNll = (T: number): number => {
    const invT = 1 / T;
    let total = 0;
    for (let i = 0; i < valid.length; i++) {
      const z = rawLogits[i];
      let maxL = -Infinity;
      for (let c = 0; c < C; c++) {
        const v = z[c] * invT;
        if (v > maxL) maxL = v;
      }
      let sumExp = 0;
      for (let c = 0; c < C; c++) sumExp += Math.exp(z[c] * invT - maxL);
      const logProb = z[valid[i].y] * invT - maxL - Math.log(sumExp);
      total -= logProb;
    }
    return total / valid.length;
  };

  const nllBefore = evalNll(1.0);
  let bestT = 1.0;
  let bestNll = nllBefore;

  for (let t = 0.25; t <= 3.0; t += 0.05) {
    const nll = evalNll(t);
    if (nll < bestNll) {
      bestNll = nll;
      bestT = t;
    }
  }
  const lo = Math.max(0.15, bestT - 0.06);
  const hi = bestT + 0.06;
  for (let t = lo; t <= hi; t += 0.01) {
    const nll = evalNll(t);
    if (nll < bestNll) {
      bestNll = nll;
      bestT = t;
    }
  }

  head.temperature = Number(bestT.toFixed(3));
  return { temperature: head.temperature, nllBefore, nllAfter: bestNll };
}
