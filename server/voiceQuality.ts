const SAMPLE_RATE = 16000;
export const CLIP_SAMPLE_ABS = 0.95;
export const CLIP_RATIO = 0.003;
export const SHOUT_PEAK_RMS = 0.36;
export const ENROLL_MIN_SAMPLES = Math.round(SAMPLE_RATE * 1.2);

export interface VoiceQuality {
  clipped: boolean;
  farOrWeak: boolean;
  tooShortForEnroll: boolean;
  clipRatio: number;
  maxAbs: number;
  peakRms: number;
  seconds: number;
}

export function analyzeVoiceQuality(samples: Float32Array, peakRms: number, farRms: number): VoiceQuality {
  let clippedN = 0, maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > maxAbs) maxAbs = a;
    if (a >= CLIP_SAMPLE_ABS) clippedN++;
  }
  const clipRatio = samples.length ? clippedN / samples.length : 0;
  return {
    clipped: clipRatio >= CLIP_RATIO || peakRms >= SHOUT_PEAK_RMS,
    farOrWeak: peakRms < farRms,
    tooShortForEnroll: samples.length < ENROLL_MIN_SAMPLES,
    clipRatio, maxAbs, peakRms,
    seconds: samples.length / SAMPLE_RATE,
  };
}

export function qualityFlaws(q: VoiceQuality): string {
  return [
    q.clipped ? `喊麦失真(峰值${q.peakRms.toFixed(2)}${q.clipRatio > 0 ? `·削顶${(q.clipRatio * 100).toFixed(1)}%` : ""})` : "",
    q.farOrWeak ? `远场/太轻(峰值${q.peakRms.toFixed(3)})` : "",
    q.tooShortForEnroll ? `太短(${q.seconds.toFixed(1)}秒)` : "",
  ].filter(Boolean).join("、");
}

export function strangerEnrollPolicy(q: VoiceQuality, o: { gameQuiet: boolean; calledPet: boolean }): { allowCreate: boolean; allowAppendVp: boolean; why: string } {
  if (o.gameQuiet && !o.calledPet) return { allowCreate: false, allowAppendVp: false, why: "游戏态" };
  const flaws = qualityFlaws(q);
  if (flaws) return { allowCreate: false, allowAppendVp: false, why: flaws };
  return { allowCreate: true, allowAppendVp: true, why: "" };
}

export function othersEvidenceUsable(q: VoiceQuality, inGame: boolean): boolean {
  if (q.farOrWeak) return false;
  if (inGame && q.clipped) return false;
  return true;
}
