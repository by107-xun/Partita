export interface MouthEnvelopeOptions {
  noiseFloor?: number;
  gain?: number;
  curve?: number;
  attackMs?: number;
  releaseMs?: number;
  inputDecayMs?: number;
}

export interface MouthVisemes {
  aa: number;
  ih: number;
  ou: number;
  ee: number;
  oh: number;
}

export interface MouthEnvelopeSample {
  open: number;
  formOffset: number;
  cadence: number;
  visemes: MouthVisemes;
}

const ZERO_VISEMES: MouthVisemes = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

export class MouthEnvelopeTracker {
  private readonly noiseFloor: number;
  private readonly gain: number;
  private readonly curve: number;
  private readonly attackMs: number;
  private readonly releaseMs: number;
  private readonly inputDecayMs: number;

  private rawLevel = 0;
  private envelope = 0;
  private cadenceSmooth = 0;
  private phaseRad = 0;
  private rawVisemes: MouthVisemes = { ...ZERO_VISEMES };
  private smoothVisemes: MouthVisemes = { ...ZERO_VISEMES };
  private hasAcousticVisemes = false;

  constructor(opts: MouthEnvelopeOptions = {}) {
    this.noiseFloor = opts.noiseFloor ?? 0.014;
    this.gain = opts.gain ?? 4.6;
    this.curve = opts.curve ?? 0.72;
    this.attackMs = Math.max(5, opts.attackMs ?? 28);
    this.releaseMs = Math.max(15, opts.releaseMs ?? 95);
    this.inputDecayMs = Math.max(30, opts.inputDecayMs ?? 140);
  }

  pushRms(rms: number): void {
    const clean = Number.isFinite(rms) && rms > 0 ? rms : 0;
    this.rawLevel = Math.max(clean, this.rawLevel * 0.65);
  }

  pushVisemes(arr: readonly number[]): void {
    if (!Array.isArray(arr) || arr.length < 5) return;
    const clamp = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
    this.rawVisemes = {
      aa: clamp(arr[0]),
      ih: clamp(arr[1]),
      ou: clamp(arr[2]),
      ee: clamp(arr[3]),
      oh: clamp(arr[4]),
    };
    this.hasAcousticVisemes = true;
  }

  reset(): void {
    this.rawLevel = 0;
    this.envelope = 0;
    this.cadenceSmooth = 0;
    this.rawVisemes = { ...ZERO_VISEMES };
    this.smoothVisemes = { ...ZERO_VISEMES };
    this.hasAcousticVisemes = false;
  }

  step(dtMs: number, webAudioRms = 0): MouthEnvelopeSample {
    const dt = Math.max(1, Math.min(100, Number.isFinite(dtMs) ? dtMs : 16.67));
    const combinedRms = Math.max(this.rawLevel, Number.isFinite(webAudioRms) && webAudioRms > 0 ? webAudioRms : 0);

    let target = 0;
    if (combinedRms > this.noiseFloor) {
      const above = (combinedRms - this.noiseFloor) * this.gain;
      const soft = above / (1 + 0.18 * above);
      target = Math.max(0, Math.min(1, Math.pow(Math.min(1, soft), this.curve)));
    }

    const tau = target > this.envelope ? this.attackMs : this.releaseMs;
    const alpha = 1 - Math.exp(-dt / tau);
    this.envelope += (target - this.envelope) * alpha;
    if (this.envelope < 0.004 && target === 0) this.envelope = 0;

    this.rawLevel *= Math.pow(0.5, dt / this.inputDecayMs);
    if (this.rawLevel < 0.001) this.rawLevel = 0;

    if (this.envelope > 0.08) {
      this.phaseRad = (this.phaseRad + (dt / 1000) * (7.2 + this.envelope * 4.5)) % (Math.PI * 200);
    }
    const cadenceTarget = this.envelope > 0.08 ? Math.min(1, this.envelope * (0.72 + 0.28 * Math.sin(this.phaseRad))) : 0;
    const cadAlpha = 1 - Math.exp(-dt / 110);
    this.cadenceSmooth += (cadenceTarget - this.cadenceSmooth) * cadAlpha;
    if (this.cadenceSmooth < 0.004 && cadenceTarget === 0) this.cadenceSmooth = 0;

    const visTarget: MouthVisemes = this.envelope > 0.03
      ? (this.hasAcousticVisemes
          ? {
              aa: this.rawVisemes.aa * this.envelope,
              ih: this.rawVisemes.ih * this.envelope * 0.85,
              ou: this.rawVisemes.ou * this.envelope * 0.85,
              ee: this.rawVisemes.ee * this.envelope * 0.85,
              oh: this.rawVisemes.oh * this.envelope * 0.88,
            }
          : {
              aa: this.envelope * (0.55 + 0.35 * Math.max(0, Math.sin(this.phaseRad))),
              ih: this.envelope * 0.25 * Math.max(0, Math.sin(this.phaseRad + 1.3)),
              ou: this.envelope * 0.28 * Math.max(0, Math.sin(this.phaseRad + 2.6)),
              ee: this.envelope * 0.22 * Math.max(0, Math.sin(this.phaseRad + 3.9)),
              oh: this.envelope * 0.30 * Math.max(0, Math.sin(this.phaseRad + 5.1)),
            })
      : ZERO_VISEMES;

    const vKeys: Array<keyof MouthVisemes> = ["aa", "ih", "ou", "ee", "oh"];
    for (const k of vKeys) {
      const vt = visTarget[k];
      const vTau = vt > this.smoothVisemes[k] ? 32 : 85;
      const vAlpha = 1 - Math.exp(-dt / vTau);
      this.smoothVisemes[k] += (vt - this.smoothVisemes[k]) * vAlpha;
      if (this.smoothVisemes[k] < 0.004 && vt === 0) this.smoothVisemes[k] = 0;
    }

    const acousticSpread = (this.smoothVisemes.ee + this.smoothVisemes.ih * 0.8) - (this.smoothVisemes.ou + this.smoothVisemes.oh * 0.7);
    const formOffset = this.envelope > 0.06
      ? (this.hasAcousticVisemes
          ? Math.max(-0.22, Math.min(0.22, acousticSpread * 0.24))
          : Math.sin(this.phaseRad * 0.65) * 0.11 * Math.min(1, this.envelope * 1.25))
      : 0;

    return {
      open: this.envelope,
      formOffset,
      cadence: this.cadenceSmooth,
      visemes: { ...this.smoothVisemes },
    };
  }
}
