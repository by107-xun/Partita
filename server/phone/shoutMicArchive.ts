import fs from "node:fs";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { cosine } from "../vecMath";

export interface FarfieldSampleRecord {
  at: number;
  rms: number;
  anchorSim: number;
  source: string;
  vec: number[];
}

export interface FarfieldArchiveFile {
  version: 1;
  updatedAt: number;
  sampleCount: number;
  centroid: number[];
  samples: FarfieldSampleRecord[];
}

export interface FarfieldIngestResult {
  accepted: boolean;
  reason: string;
  sampleCount: number;
  anchorSim: number;
}

const MAX_SAMPLES = 24;
const MIN_RMS = 0.015;
const MAX_CLIP_RATIO = 0.08;
const MIN_ANCHOR_SIM = 0.24;

let customArchivePath: string | null = null;
let cachedArchive: { path: string; mtimeMs: number; vec: Float32Array | null } | null = null;

export function _setFarfieldArchivePathForTest(p: string | null): void {
  customArchivePath = p;
  cachedArchive = null;
}

function archivePath(): string {
  return customArchivePath ?? dataPath("owner-voiceprint-farfield.json");
}

function unitNorm(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  let sum = 0;
  for (let i = 0; i < v.length; i++) {
    const x = Number(v[i]) || 0;
    out[i] = x;
    sum += x * x;
  }
  const n = Math.sqrt(sum) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

function readArchive(): FarfieldArchiveFile | null {
  try {
    const raw = JSON.parse(fs.readFileSync(archivePath(), "utf8")) as Partial<FarfieldArchiveFile>;
    if (!Array.isArray(raw.centroid) || raw.centroid.length < 16) return null;
    return {
      version: 1,
      updatedAt: Number(raw.updatedAt || 0),
      sampleCount: Number(raw.sampleCount || 0),
      centroid: raw.centroid.map((x) => Number(x) || 0),
      samples: Array.isArray(raw.samples) ? raw.samples : [],
    };
  } catch {
    return null;
  }
}

export function loadOwnerFarfield(): Float32Array | null {
  const p = archivePath();
  try {
    const st = fs.statSync(p);
    if (cachedArchive && cachedArchive.path === p && cachedArchive.mtimeMs === st.mtimeMs) {
      return cachedArchive.vec;
    }
    const data = readArchive();
    const vec = data?.centroid?.length ? unitNorm(data.centroid) : null;
    cachedArchive = { path: p, mtimeMs: st.mtimeMs, vec };
    return vec;
  } catch {
    cachedArchive = { path: p, mtimeMs: -1, vec: null };
    return null;
  }
}

export function archiveFarfieldOwnerSample(params: {
  vec: ArrayLike<number>;
  anchorVecs: readonly ArrayLike<number>[];
  rms: number;
  clipRatio?: number;
  source?: string;
  nowMs?: number;
}): FarfieldIngestResult {
  if (privacyOn()) {
    return { accepted: false, reason: "privacy_on", sampleCount: 0, anchorSim: 0 };
  }
  if (!params.vec || params.vec.length < 16) {
    return { accepted: false, reason: "invalid_vec", sampleCount: 0, anchorSim: 0 };
  }
  if (params.rms < MIN_RMS) {
    return { accepted: false, reason: "too_quiet", sampleCount: 0, anchorSim: 0 };
  }
  if ((params.clipRatio ?? 0) > MAX_CLIP_RATIO) {
    return { accepted: false, reason: "clipped", sampleCount: 0, anchorSim: 0 };
  }
  const validAnchors = params.anchorVecs.filter((a) => a && a.length === params.vec.length);
  if (!validAnchors.length) {
    return { accepted: false, reason: "no_owner_anchor", sampleCount: 0, anchorSim: 0 };
  }

  const u = unitNorm(params.vec);
  const anchorSim = Math.max(...validAnchors.map((a) => cosine(u, a)));
  if (anchorSim < MIN_ANCHOR_SIM) {
    return { accepted: false, reason: "anchor_mismatch", sampleCount: 0, anchorSim: Number(anchorSim.toFixed(4)) };
  }

  const now = params.nowMs ?? Date.now();
  const prev = readArchive();
  const samples: FarfieldSampleRecord[] = [
    ...(prev?.samples ?? []).filter((s) => Array.isArray(s.vec) && s.vec.length === u.length),
    {
      at: now,
      rms: Number(params.rms.toFixed(4)),
      anchorSim: Number(anchorSim.toFixed(4)),
      source: String(params.source || "shout_mic").slice(0, 32),
      vec: Array.from(u),
    },
  ].slice(-MAX_SAMPLES);

  const sum = new Float32Array(u.length);
  for (const s of samples) {
    const w = 0.6 + Math.max(0, Math.min(1, s.anchorSim)) * 0.4;
    for (let i = 0; i < u.length; i++) sum[i] += s.vec[i] * w;
  }
  const centroid = unitNorm(sum);
  const out: FarfieldArchiveFile = {
    version: 1,
    updatedAt: now,
    sampleCount: samples.length,
    centroid: Array.from(centroid),
    samples,
  };
  const p = archivePath();
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out), "utf8");
  fs.renameSync(tmp, p);
  cachedArchive = null;
  return {
    accepted: true,
    reason: "archived",
    sampleCount: samples.length,
    anchorSim: Number(anchorSim.toFixed(4)),
  };
}

export function adaptiveFarfieldClusterThresholds(params: {
  clusterSize: number;
  baseAllTop: number;
  baseGroupTop: number;
  baseMargin: number;
  lowClips?: boolean;
}): { allTop: number; groupTop: number; margin: number } {
  const { clusterSize, baseAllTop, baseGroupTop, baseMargin, lowClips } = params;
  if (lowClips) {
    return {
      allTop: Number((baseAllTop + 0.06).toFixed(3)),
      groupTop: Number((baseGroupTop + 0.05).toFixed(3)),
      margin: Number(Math.max(baseMargin, 0.09).toFixed(3)),
    };
  }
  if (clusterSize >= 60) {
    return {
      allTop: Number(Math.max(0.16, baseAllTop - 0.02).toFixed(3)),
      groupTop: Number(Math.max(0.12, baseGroupTop - 0.02).toFixed(3)),
      margin: Number(Math.max(baseMargin, 0.08).toFixed(3)),
    };
  }
  if (clusterSize < 30) {
    return {
      allTop: Number((baseAllTop + 0.03).toFixed(3)),
      groupTop: Number((baseGroupTop + 0.03).toFixed(3)),
      margin: Number((baseMargin + 0.02).toFixed(3)),
    };
  }
  return { allTop: baseAllTop, groupTop: baseGroupTop, margin: baseMargin };
}
