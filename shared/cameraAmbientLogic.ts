export type CameraAmbientScene = "auto" | "classroom" | "outing" | "social" | "desk";
export type CameraAmbientTriggerKind = "slide_flip" | "gaze_dwell" | "speech_cue" | "command" | "periodic_check";
export type AmbientSensorSource = "visual_only" | "phone_imu" | "glasses_head_imu";

export const AMBIENT_GRID_W = 64;
export const AMBIENT_GRID_H = 36;
export const AMBIENT_CELL_DELTA = 22;
export const AMBIENT_DARK_FLOOR = 14;
export const AMBIENT_BRIGHT_CEIL = 246;
export const AMBIENT_MAX_PER_MIN = 4;

export const AMBIENT_IMU_MOVING_RAD_S = 0.35;
export const AMBIENT_IMU_STILL_RAD_S = 0.14;

export interface AmbientSceneTuning {
  noveltyThreshold: number;
  centerNoveltyThreshold?: number;
  stillThreshold: number;
  settleMs: number;
  cooldownMs: number;
  periodicRefreshMs?: number;
  defaultTrigger: "slide_flip" | "gaze_dwell";
}

export const AMBIENT_SCENE_TUNING: Readonly<Record<CameraAmbientScene, AmbientSceneTuning>> = {
  desk: {
    noveltyThreshold: 0.32,
    centerNoveltyThreshold: 0.45,
    stillThreshold: 0.055,
    settleMs: 1600,
    cooldownMs: 12_000,
    periodicRefreshMs: 10 * 60_000,
    defaultTrigger: "gaze_dwell",
  },
  classroom: {
    noveltyThreshold: 0.16,
    stillThreshold: 0.055,
    settleMs: 1800,
    cooldownMs: 18_000,
    defaultTrigger: "slide_flip",
  },
  outing: {
    noveltyThreshold: 0.26,
    stillThreshold: 0.06,
    settleMs: 2000,
    cooldownMs: 20_000,
    defaultTrigger: "gaze_dwell",
  },
  social: {
    noveltyThreshold: 0.28,
    stillThreshold: 0.06,
    settleMs: 2200,
    cooldownMs: 25_000,
    defaultTrigger: "gaze_dwell",
  },
  auto: {
    noveltyThreshold: 0.22,
    stillThreshold: 0.06,
    settleMs: 2000,
    cooldownMs: 20_000,
    defaultTrigger: "gaze_dwell",
  },
};

export interface AmbientSensorHint {
  motionScore?: number;
  movedRecently?: boolean;
  proximityCovered?: boolean;
  sensorSource?: AmbientSensorSource;
}

export function computeGrayDelta(a: Uint8Array | null, b: Uint8Array | null): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 1;
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > AMBIENT_CELL_DELTA) changed++;
  }
  return changed / a.length;
}

function hasFrameTexture(frame: Uint8Array): boolean {
  if (frame.length < 16) return false;
  const mean = computeMeanLuma(frame);
  let mad = 0;
  for (let i = 0; i < frame.length; i++) mad += Math.abs(frame[i] - mean);
  return mad / frame.length >= 6;
}

export function computeContrastGrayDelta(
  a: Uint8Array | null,
  b: Uint8Array | null,
  region?: { x0: number; x1: number; y0: number; y1: number; w: number },
): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 1;
  const w = region?.w ?? a.length;
  const x0 = region?.x0 ?? 0;
  const x1 = region?.x1 ?? w;
  const y0 = region?.y0 ?? 0;
  const y1 = region?.y1 ?? 1;
  let sumA = 0;
  let sumB = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * w;
    for (let x = x0; x < x1; x++) {
      const idx = row + x;
      sumA += a[idx];
      sumB += b[idx];
      total++;
    }
  }
  if (!total) return 1;
  const shift = (sumB - sumA) / total;
  let changed = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * w;
    for (let x = x0; x < x1; x++) {
      const idx = row + x;
      if (Math.abs((b[idx] - a[idx]) - shift) > AMBIENT_CELL_DELTA) changed++;
    }
  }
  return changed / total;
}

export function computeCenterGrayDelta(
  a: Uint8Array | null,
  b: Uint8Array | null,
  w = AMBIENT_GRID_W,
  h = AMBIENT_GRID_H,
): number {
  if (!a || !b || a.length !== b.length || a.length < w * h || w < 4 || h < 4) return 1;
  const x0 = Math.floor(w / 4);
  const x1 = Math.ceil((w * 3) / 4);
  const y0 = Math.floor(h / 4);
  const y1 = Math.ceil((h * 3) / 4);
  let changed = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * w;
    for (let x = x0; x < x1; x++) {
      const idx = row + x;
      if (Math.abs(a[idx] - b[idx]) > AMBIENT_CELL_DELTA) changed++;
      total++;
    }
  }
  return total > 0 ? changed / total : 1;
}

export function computeMeanLuma(frame: Uint8Array): number {
  if (!frame.length) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i];
  return sum / frame.length;
}

export function rgbaToGrayFingerprint(rgba: Uint8ClampedArray | Uint8Array, pixelCount: number): Uint8Array {
  const out = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    out[i] = Math.round((rgba[o] * 30 + rgba[o + 1] * 59 + rgba[o + 2] * 11) / 100);
  }
  return out;
}

export interface AmbientTickInput {
  now: number;
  deltaFromPrev: number;
  deltaFromRef: number;
  centerDeltaFromRef?: number;
  deltaFromLastSnap?: number;
  centerDeltaFromLastSnap?: number;
  meanLuma: number;
  scene: CameraAmbientScene;
  busy?: boolean;
  sensor?: AmbientSensorHint;
}

export interface DeskBaselineMetrics {
  deltaFromBg: number;
  centerDeltaFromBg: number;
  deltaFromLastSnap: number;
  centerDeltaFromLastSnap: number;
}

export class DeskBackgroundTracker {
  private bg: Float32Array | null = null;
  private lastSnap: Uint8Array | null = null;
  private deviatedSteadySince: number | null = null;
  private returnedToBgSince: number | null = null;

  constructor(
    private readonly w = AMBIENT_GRID_W,
    private readonly h = AMBIENT_GRID_H,
  ) {}

  reset(): void {
    this.bg = null;
    this.lastSnap = null;
    this.deviatedSteadySince = null;
    this.returnedToBgSince = null;
  }

  noteCaptured(gray: Uint8Array): void {
    this.lastSnap = new Uint8Array(gray);
    if (!this.bg) {
      this.bg = Float32Array.from(gray);
    }
  }

  private bgAsUint8(): Uint8Array | null {
    if (!this.bg) return null;
    const out = new Uint8Array(this.bg.length);
    for (let i = 0; i < this.bg.length; i++) out[i] = Math.round(this.bg[i]);
    return out;
  }

  update(gray: Uint8Array, now: number, deltaFromPrev: number, stillThreshold: number): DeskBaselineMetrics {
    const bgU8 = this.bgAsUint8();
    if (!bgU8) {
      return { deltaFromBg: 1, centerDeltaFromBg: 1, deltaFromLastSnap: 1, centerDeltaFromLastSnap: 1 };
    }
    const useContrast = hasFrameTexture(bgU8) && hasFrameTexture(gray);
    const centerRegion = {
      x0: Math.floor(this.w / 4),
      x1: Math.ceil((this.w * 3) / 4),
      y0: Math.floor(this.h / 4),
      y1: Math.ceil((this.h * 3) / 4),
      w: this.w,
    };
    const deltaFromBg = useContrast
      ? computeContrastGrayDelta(bgU8, gray, { x0: 0, x1: this.w, y0: 0, y1: this.h, w: this.w })
      : computeGrayDelta(bgU8, gray);
    const centerDeltaFromBg = useContrast
      ? computeContrastGrayDelta(bgU8, gray, centerRegion)
      : computeCenterGrayDelta(bgU8, gray, this.w, this.h);
    const deltaFromLastSnap = this.lastSnap
      ? (useContrast ? computeContrastGrayDelta(this.lastSnap, gray, { x0: 0, x1: this.w, y0: 0, y1: this.h, w: this.w }) : computeGrayDelta(this.lastSnap, gray))
      : deltaFromBg;
    const centerDeltaFromLastSnap = this.lastSnap
      ? (useContrast ? computeContrastGrayDelta(this.lastSnap, gray, centerRegion) : computeCenterGrayDelta(this.lastSnap, gray, this.w, this.h))
      : centerDeltaFromBg;

    if (deltaFromPrev < stillThreshold) {
      if (deltaFromBg < 0.24 && centerDeltaFromBg < 0.30) {
        for (let i = 0; i < this.bg!.length; i++) {
          this.bg![i] = this.bg![i] * 0.90 + gray[i] * 0.10;
        }
        this.deviatedSteadySince = null;
        if (this.lastSnap) {
          if (this.returnedToBgSince === null) this.returnedToBgSince = now;
          else if (now - this.returnedToBgSince >= 3000) {
            this.lastSnap = null;
            this.returnedToBgSince = null;
          }
        }
      } else {
        this.returnedToBgSince = null;
        if (this.deviatedSteadySince === null) {
          this.deviatedSteadySince = now;
        } else if (now - this.deviatedSteadySince >= 12_000) {
          this.bg = Float32Array.from(gray);
          this.deviatedSteadySince = null;
        }
      }
    } else {
      this.deviatedSteadySince = null;
      this.returnedToBgSince = null;
    }

    return { deltaFromBg, centerDeltaFromBg, deltaFromLastSnap, centerDeltaFromLastSnap };
  }
}

export type AmbientTickVerdict =
  | { snap: false; why: string; code: "busy" | "dark_or_covered" | "moving" | "cooldown" | "rate_cap" | "same_scene" | "settling" }
  | { snap: true; trigger: "slide_flip" | "gaze_dwell" | "periodic_check"; why: string; bySensor?: boolean };

export class AmbientVisualTrigger {
  private lastCaptureAt = 0;
  private captureTimes: number[] = [];
  private stableSince: number | null = null;
  private hasAnalyzedOnce = false;
  private sawChangeSinceCapture = false;
  private sawSensorPanSinceCapture = false;

  reset(): void {
    this.lastCaptureAt = 0;
    this.captureTimes = [];
    this.stableSince = null;
    this.hasAnalyzedOnce = false;
    this.sawChangeSinceCapture = false;
    this.sawSensorPanSinceCapture = false;
  }

  noteCaptured(now: number, countTowardsRate = true): void {
    this.lastCaptureAt = now;
    this.hasAnalyzedOnce = true;
    this.sawChangeSinceCapture = false;
    this.sawSensorPanSinceCapture = false;
    this.stableSince = null;
    if (countTowardsRate) {
      this.captureTimes = this.captureTimes.filter((t) => now - t < 60_000);
      this.captureTimes.push(now);
    }
  }

  step(input: AmbientTickInput): AmbientTickVerdict {
    const tuning = AMBIENT_SCENE_TUNING[input.scene] ?? AMBIENT_SCENE_TUNING.auto;
    const sensor = input.sensor;

    if (input.busy) {
      this.stableSince = null;
      return { snap: false, code: "busy", why: "上一帧还在分析，稍等一下" };
    }

    if (sensor?.proximityCovered) {
      this.stableSince = null;
      return { snap: false, code: "dark_or_covered", why: "距离传感器检测到遮挡/口袋状态，暂停省电" };
    }

    if (input.meanLuma < AMBIENT_DARK_FLOOR || input.meanLuma > AMBIENT_BRIGHT_CEIL) {
      this.stableSince = null;
      return { snap: false, code: "dark_or_covered", why: "镜头太暗或被遮住，先不拍" };
    }

    const hasImu = typeof sensor?.motionScore === "number" && Number.isFinite(sensor.motionScore);
    const imuMoving = hasImu && sensor!.motionScore! >= AMBIENT_IMU_MOVING_RAD_S;
    if (imuMoving || sensor?.movedRecently) {
      this.sawSensorPanSinceCapture = true;
    }
    if (imuMoving) {
      if (input.deltaFromRef >= tuning.noveltyThreshold * 0.8) {
        this.sawChangeSinceCapture = true;
      }
      this.stableSince = null;
      return { snap: false, code: "moving", why: `传感器检测到移动/转向（${sensor!.motionScore!.toFixed(2)} rad/s），等稳住再拍` };
    }

    const centerNovel =
      typeof tuning.centerNoveltyThreshold === "number" &&
      typeof input.centerDeltaFromRef === "number" &&
      Number.isFinite(input.centerDeltaFromRef) &&
      input.centerDeltaFromRef >= tuning.centerNoveltyThreshold;

    if (input.deltaFromPrev >= tuning.stillThreshold) {
      if (input.deltaFromRef >= tuning.noveltyThreshold || centerNovel) {
        this.sawChangeSinceCapture = true;
      }
      this.stableSince = null;
      return { snap: false, code: "moving", why: `画面还在动（${Math.round(input.deltaFromPrev * 100)}%），等稳住再拍` };
    }

    if (this.stableSince === null) {
      this.stableSince = input.now;
    }

    if (this.lastCaptureAt > 0 && input.now - this.lastCaptureAt < tuning.cooldownMs) {
      return { snap: false, code: "cooldown", why: "刚看没多久，冷却中不重复打扰" };
    }
    this.captureTimes = this.captureTimes.filter((t) => input.now - t < 60_000);
    if (this.captureTimes.length >= AMBIENT_MAX_PER_MIN) {
      return { snap: false, code: "rate_cap", why: "一分钟内已看够 4 次，先歇一下省电护显卡" };
    }

    const effectiveNovelty =
      this.sawSensorPanSinceCapture && input.scene !== "classroom"
        ? tuning.noveltyThreshold * 0.75
        : tuning.noveltyThreshold;
    const isGlassesSensorWake = sensor?.sensorSource === "glasses_head_imu" && this.sawSensorPanSinceCapture && hasImu && sensor!.motionScore! <= AMBIENT_IMU_STILL_RAD_S;
    const periodicDue =
      this.hasAnalyzedOnce &&
      typeof tuning.periodicRefreshMs === "number" &&
      this.lastCaptureAt > 0 &&
      input.now - this.lastCaptureAt >= tuning.periodicRefreshMs;

    const hasLastSnapDelta =
      typeof input.deltaFromLastSnap === "number" || typeof input.centerDeltaFromLastSnap === "number";
    const sameAsLastSnap =
      this.hasAnalyzedOnce &&
      hasLastSnapDelta &&
      (input.deltaFromLastSnap ?? input.deltaFromRef) < 0.20 &&
      (input.centerDeltaFromLastSnap ?? input.centerDeltaFromRef ?? input.deltaFromRef) < 0.26;

    if (
      this.hasAnalyzedOnce &&
      !periodicDue &&
      (sameAsLastSnap || (input.deltaFromRef < effectiveNovelty && !centerNovel && !isGlassesSensorWake))
    ) {
      if (typeof tuning.periodicRefreshMs === "number" && this.lastCaptureAt > 0) {
        const remainMin = Math.max(1, Math.ceil((tuning.periodicRefreshMs - (input.now - this.lastCaptureAt)) / 60_000));
        const centerPct = Math.round((input.centerDeltaFromRef ?? 0) * 100);
        return {
          snap: false,
          code: "same_scene",
          why: sameAsLastSnap
            ? `与刚拍画面一致，等待新变化（约 ${remainMin} 分钟后低频巡检）`
            : `桌前日常稳态（全屏 ${Math.round(input.deltaFromRef * 100)}% / 中央 ${centerPct}%，举物凑近中央稳住即可识别）`,
        };
      }
      return { snap: false, code: "same_scene", why: `画面和刚看过的基本一致（变化 ${Math.round(input.deltaFromRef * 100)}%）` };
    }

    const needSettle = this.hasAnalyzedOnce ? tuning.settleMs : Math.min(1500, tuning.settleMs);
    const settledFor = input.now - this.stableSince;
    if (settledFor < needSettle) {
      return { snap: false, code: "settling", why: `画面已停稳（${(settledFor / 1000).toFixed(1)}s / ${(needSettle / 1000).toFixed(1)}s）` };
    }

    const bySensor = this.sawSensorPanSinceCapture;
    const isPeriodicOnly = periodicDue && (sameAsLastSnap || (input.deltaFromRef < effectiveNovelty && !centerNovel && !isGlassesSensorWake));
    const trigger: "slide_flip" | "gaze_dwell" | "periodic_check" = isPeriodicOnly
      ? "periodic_check"
      : input.scene === "classroom" && !bySensor
        ? "slide_flip"
        : bySensor || this.sawChangeSinceCapture || centerNovel
          ? "gaze_dwell"
          : tuning.defaultTrigger;
    const why = !this.hasAnalyzedOnce
      ? "镜头刚对准并稳住，初看一眼当前画面"
      : isPeriodicOnly
        ? "桌前画面长时间稳定，执行一次低频巡检确认状态"
        : bySensor
          ? `传感器检测到转向新目标并凝视停稳（画面变化 ${Math.round(input.deltaFromRef * 100)}%）`
          : centerNovel && input.deltaFromRef < effectiveNovelty
            ? `检测到镜头中央出现新物体并稳住（中央变化 ${Math.round((input.centerDeltaFromRef ?? 0) * 100)}%）`
            : trigger === "slide_flip"
              ? `检测到画面切换并稳住（变化 ${Math.round(input.deltaFromRef * 100)}%）`
              : `检测到停顿凝视新目标并稳住（变化 ${Math.round(input.deltaFromRef * 100)}%）`;
    this.noteCaptured(input.now, true);
    return { snap: true, trigger, why, ...(bySensor ? { bySensor: true } : {}) };
  }
}

export function ambientTextSimilarity(a: string, b: string): number {
  const clean = (s: string) => s.replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
  const sa = clean(a);
  const sb = clean(b);
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  if (sa.length < 2 || sb.length < 2) return sa === sb ? 1 : 0;
  const bigrams = (s: string): Set<string> => {
    const set = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const ba = bigrams(sa);
  const bb = bigrams(sb);
  let inter = 0;
  for (const g of ba) if (bb.has(g)) inter++;
  const union = ba.size + bb.size - inter;
  return union > 0 ? inter / union : 0;
}

export interface AntiBacklightLumaResult {
  luma: number;
  rawMean: number;
  backlit: boolean;
  p35: number;
  p90: number;
}

export function computeAntiBacklightAmbientLuma(
  rgba: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
): AntiBacklightLumaResult | null {
  if (w < 4 || h < 4 || rgba.length < w * h * 4) return null;
  const topEnd = Math.max(1, Math.floor(h / 3));
  const sideW = Math.max(1, Math.floor(w / 4));
  const bg: number[] = [];
  let sum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!(y < topEnd || x < sideW || x >= w - sideW)) continue;
      const i = (y * w + x) * 4;
      const yVal = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
      bg.push(yVal);
      sum += yVal;
    }
  }
  if (!bg.length) return null;
  bg.sort((a, b) => a - b);
  const n = bg.length;
  const rawMean = Math.round(sum / n);
  const p35 = Math.round(bg[Math.min(n - 1, Math.floor(n * 0.35))]);
  const p90 = Math.round(bg[Math.min(n - 1, Math.floor(n * 0.90))]);
  const backlit = p90 >= 175 && p90 - p35 >= 85;

  const avgSlice = (frac: number) => {
    const end = Math.max(1, Math.floor(n * frac));
    let s = 0;
    for (let k = 0; k < end; k++) s += bg[k];
    return s / end;
  };

  const luma = backlit
    ? Math.round(avgSlice(0.65) * 0.5 + p35 * 0.5)
    : Math.round(avgSlice(0.80));

  return {
    luma: Math.max(0, Math.min(255, luma)),
    rawMean,
    backlit,
    p35,
    p90,
  };
}

export type FastLightShiftAction =
  | { action: "none" }
  | { action: "luma_only"; luma: number; reason: string }
  | { action: "presence_probe"; luma: number; reason: string };

type LightZone = "dark" | "dim" | "normal" | "bright";

function lightZoneOf(luma: number): LightZone {
  if (luma < 40) return "dark";
  if (luma < 60) return "dim";
  if (luma < 110) return "normal";
  return "bright";
}

export class AmbientLightShiftDetector {
  private settledLuma: number | null = null;
  private settledZone: LightZone | null = null;
  private pendingDir: "brighter" | "darker" | null = null;
  private pendingStreak = 0;
  private burstRemaining = 0;
  private burstDir: "brighter" | "darker" | null = null;
  private lastEmitAt = 0;
  private lastBurstAt = 0;

  reset(): void {
    this.settledLuma = null;
    this.settledZone = null;
    this.pendingDir = null;
    this.pendingStreak = 0;
    this.burstRemaining = 0;
    this.burstDir = null;
    this.lastEmitAt = 0;
    this.lastBurstAt = 0;
  }

  noteExternalReport(luma: number, now: number): void {
    if (!Number.isFinite(luma)) return;
    const clamped = Math.max(0, Math.min(255, Math.round(luma)));
    this.settledLuma = clamped;
    this.settledZone = lightZoneOf(clamped);
    this.lastEmitAt = Math.max(this.lastEmitAt, now);
  }

  step(luma: number, now: number): FastLightShiftAction {
    if (!Number.isFinite(luma)) return { action: "none" };
    const cur = Math.max(0, Math.min(255, Math.round(luma)));
    const curZone = lightZoneOf(cur);

    if (this.settledLuma === null || this.settledZone === null) {
      this.settledLuma = cur;
      this.settledZone = curZone;
      return { action: "none" };
    }

    if (this.burstRemaining > 0 && this.burstDir) {
      if (now - this.lastEmitAt < 2000) return { action: "none" };
      const stillShifted = this.burstDir === "darker"
        ? (cur <= this.settledLuma - 10 || curZone !== this.settledZone)
        : (cur >= this.settledLuma + 10 || curZone !== this.settledZone);
      const dir = this.burstDir;
      this.burstRemaining = 0;
      this.burstDir = null;
      this.pendingDir = null;
      this.pendingStreak = 0;
      if (!stillShifted) return { action: "none" };
      this.settledLuma = cur;
      this.settledZone = curZone;
      this.lastEmitAt = now;
      this.lastBurstAt = now;
      return dir === "darker"
        ? { action: "presence_probe", luma: cur, reason: "fast_light_drop_confirm" }
        : { action: "luma_only", luma: cur, reason: "fast_light_rise_confirm" };
    }

    if (this.lastBurstAt > 0 && now - this.lastBurstAt < 6000) {
      return { action: "none" };
    }

    const delta = cur - this.settledLuma;
    const crossedZone = curZone !== this.settledZone;
    const significant = (crossedZone && Math.abs(delta) >= 6) || Math.abs(delta) >= 14;
    if (!significant) {
      this.pendingDir = null;
      this.pendingStreak = 0;
      if (!crossedZone) {
        this.settledLuma = Math.round(this.settledLuma * 0.92 + cur * 0.08);
      }
      return { action: "none" };
    }

    const dir: "brighter" | "darker" = delta < 0 ? "darker" : "brighter";
    if (this.pendingDir === dir) {
      this.pendingStreak += 1;
    } else {
      this.pendingDir = dir;
      this.pendingStreak = 1;
    }

    if (this.pendingStreak < 2) return { action: "none" };
    this.pendingStreak = 0;
    this.pendingDir = null;
    this.burstRemaining = 1;
    this.burstDir = dir;
    this.lastEmitAt = now;
    const usePresence = dir === "darker" || curZone === "dark" || curZone === "dim";
    return usePresence
      ? { action: "presence_probe", luma: cur, reason: "fast_light_drop" }
      : { action: "luma_only", luma: cur, reason: "fast_light_rise" };
  }
}
