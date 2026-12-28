import { intensityScale, moodTint } from "./faceMood";
import { ONSET_FALL_SECONDS, ONSET_HOLD_SECONDS, onsetEnvelope } from "./faceOnset";
import { BlinkReflex } from "./faceBlink";
import { MmdMorphWriter, regionOverlap, type MorphRegion } from "./MmdMorphProbe";
import type { MouthVisemes } from "./mouthEnvelope";

type MorphCandidates = readonly string[];

const BLINK: MorphCandidates = ["まばたき", "またたき", "blink", "Blink"];

const BROW_SMILE: MorphCandidates = ["にこり", "笑顔"];
const SMILE_EYES: MorphCandidates = ["笑い", "にっこり"];
const EYES_WIDE: MorphCandidates = ["びっくり", "驚き"];
const EYES_HALF: MorphCandidates = ["じと目"];
const SUSTAINED_LID_CAP = 0.3;
const VOWELS = {
  a: ["あ", "A", "a"],
  i: ["い", "I", "i"],
  u: ["う", "U", "u"],
  e: ["え", "E", "e"],
  o: ["お", "O", "o"],
} as const;

const MOUTH_SMILE: MorphCandidates = ["口角上げ", "にやり", "にっこり", "ω"];
const MOUTH_FROWN: MorphCandidates = ["口角下げ", "へ", "∧"];
const MOUTH_OPEN_SHOCK: MorphCandidates = ["▲", "お"];
const MOUTH_TIGHT: MorphCandidates = ["∧", "ω"];
const BROW_UP: MorphCandidates = ["上", "眉上"];
const BROW_DOWN: MorphCandidates = ["下", "眉下"];

interface EmotionMorph {
  candidates: MorphCandidates;
  weight: number;
  peak?: number;
  duck?: true;
}

const EMOTION_MORPHS: Record<string, ReadonlyArray<EmotionMorph>> = {
  happy:      [{ candidates: SMILE_EYES, weight: 0.35, peak: 0.95 }, { candidates: BROW_SMILE, weight: 1.0 },
               { candidates: MOUTH_SMILE, weight: 0.75, duck: true }],
  delighted:  [{ candidates: SMILE_EYES, weight: 0.45, peak: 1.0 }, { candidates: EYES_WIDE, weight: 0.3 },
               { candidates: BROW_SMILE, weight: 1.0 }, { candidates: MOUTH_SMILE, weight: 0.9, duck: true }],
  excited:    [{ candidates: EYES_WIDE, weight: 0.5, peak: 0.85 }, { candidates: BROW_SMILE, weight: 0.9 },
               { candidates: BROW_UP, weight: 0.3 }, { candidates: MOUTH_SMILE, weight: 0.85, duck: true }],
  content:    [{ candidates: SMILE_EYES, weight: 0.3, peak: 0.55 }, { candidates: BROW_SMILE, weight: 0.55 },
               { candidates: MOUTH_SMILE, weight: 0.4, duck: true }],
  tender:     [{ candidates: SMILE_EYES, weight: 0.3, peak: 0.6 }, { candidates: ["なごみ"], weight: 0.6 },
               { candidates: BROW_SMILE, weight: 0.5 }, { candidates: MOUTH_SMILE, weight: 0.45, duck: true }],
  proud:      [{ candidates: EYES_HALF, weight: 0.25, peak: 0.45 }, { candidates: BROW_SMILE, weight: 0.6 },
               { candidates: ["真面目"], weight: 0.4 }, { candidates: ["にやり", "口角上げ"], weight: 0.7, duck: true }],
  surprised:  [{ candidates: EYES_WIDE, weight: 0.7, peak: 1.0 }, { candidates: BROW_UP, weight: 0.6 },
               { candidates: MOUTH_OPEN_SHOCK, weight: 0.55, duck: true }],
  curious:    [{ candidates: EYES_WIDE, weight: 0.35, peak: 0.6 }, { candidates: ["困る", "困り"], weight: 0.35 },
               { candidates: BROW_UP, weight: 0.35 }],
  sad:        [{ candidates: EYES_HALF, weight: 0.3, peak: 0.5 }, { candidates: ["困る", "困り"], weight: 0.9 },
               { candidates: MOUTH_FROWN, weight: 0.65, duck: true }],
  aggrieved:  [{ candidates: EYES_HALF, weight: 0.35, peak: 0.55 }, { candidates: ["困る", "困り"], weight: 1.0 },
               { candidates: ["涙"], weight: 0.45 }, { candidates: MOUTH_FROWN, weight: 0.8, duck: true }],
  angry:      [{ candidates: ["怒り"], weight: 1.0 }, { candidates: BROW_DOWN, weight: 0.5 },
               { candidates: MOUTH_TIGHT, weight: 0.6, duck: true }],
  afraid:     [{ candidates: EYES_WIDE, weight: 0.5, peak: 0.8 }, { candidates: ["困る", "困り"], weight: 0.8 },
               { candidates: MOUTH_OPEN_SHOCK, weight: 0.4, duck: true }],
  nervous:    [{ candidates: EYES_HALF, weight: 0.2, peak: 0.4 }, { candidates: ["困る", "困り"], weight: 0.6 },
               { candidates: ["照れ"], weight: 0.3 }, { candidates: MOUTH_TIGHT, weight: 0.45, duck: true }],
  shy:        [{ candidates: SMILE_EYES, weight: 0.3, peak: 0.7 }, { candidates: ["照れ"], weight: 1.0 },
               { candidates: BROW_SMILE, weight: 0.35 }, { candidates: MOUTH_TIGHT, weight: 0.4, duck: true }],
  coy:        [{ candidates: SMILE_EYES, weight: 0.3, peak: 0.8 }, { candidates: ["照れ"], weight: 0.8 },
               { candidates: BROW_SMILE, weight: 0.5 }, { candidates: ["にやり", "口角上げ"], weight: 0.6, duck: true }],
  wry:        [{ candidates: EYES_HALF, weight: 0.3, peak: 0.5 }, { candidates: BROW_SMILE, weight: 0.45 },
               { candidates: ["困る", "困り"], weight: 0.45 }, { candidates: ["にやり", "口角上げ"], weight: 0.5, duck: true }],
  speechless: [{ candidates: EYES_HALF, weight: 0.9 }, { candidates: MOUTH_TIGHT, weight: 0.5, duck: true }],
  sleepy:     [{ candidates: EYES_HALF, weight: 0.6 }, { candidates: ["なごみ"], weight: 0.4 },
               { candidates: BROW_DOWN, weight: 0.25 }],
  neutral:    [],
};

export interface MmdExpressionDiagnostics {
  blink: boolean;
  vowels: number;
  emotions: string[];
  totalMorphs: number;
  deadMorphs: string[];
  moodTint: number;
}

export function expressionMorphCandidates(): string[] {
  const all = new Set<string>([...BLINK, ...Object.values(VOWELS).flat()]);
  for (const items of Object.values(EMOTION_MORPHS)) {
    for (const item of items) for (const name of item.candidates) all.add(name);
  }
  return [...all];
}

export interface MmdExpressionIntel {
  expansion?: Map<string, Array<{ name: string; factor: number }>>;
  invisible?: ReadonlySet<string>;
  regions?: ReadonlyMap<string, MorphRegion>;
}

const EYE_CONTEST_OVERLAP = 0.35;

const OVERRIDE_BEAT_SECONDS = 2.4;
export type MmdEmotionOverrides = Readonly<Record<string, readonly string[]>>;

export class MmdExpressionRuntime {
  private readonly writer: MmdMorphWriter;
  private readonly invisible: ReadonlySet<string>;
  private readonly regions: ReadonlyMap<string, MorphRegion>;
  private readonly contestsBlink = new Map<string, boolean>();
  private overrides: Record<string, string[]> = {};
  private overrideLeft = 0;
  private readonly blinkReflex = new BlinkReflex();
  private blinkValue = 0;
  private drowsy = 0;
  private emotionCur: Record<string, number> = {};
  private emotionKey = "";
  private onsetLeft = 0;
  private moodTint = 0;
  private accent: string[] = [];
  private accentLeft = 0;

  constructor(root: { traverse(fn: (node: any) => void): void }, intel?: MmdExpressionIntel) {
    this.writer = new MmdMorphWriter(root, intel?.expansion);
    this.invisible = intel?.invisible ?? new Set();
    this.regions = intel?.regions ?? new Map();
  }

  setEmotionOverrides(overrides: MmdEmotionOverrides | null | undefined): void {
    const next: Record<string, string[]> = {};
    for (const [emotion, names] of Object.entries(overrides ?? {})) {
      const usable = (names ?? []).filter((name) => name && this.writer.has(name));
      if (usable.length) next[emotion] = [...usable];
    }
    this.overrides = next;
    this.contestsBlink.clear();
  }

  playAccent(names: readonly string[]): boolean {
    const usable = names.filter((name) => this.writer.has(name));
    if (!usable.length) return false;
    this.accent = usable;
    this.accentLeft = OVERRIDE_BEAT_SECONDS;
    return true;
  }

  private resolvedKey(candidates: MorphCandidates): string | undefined {
    return candidates.find((name) => this.writer.has(name) && !this.invisible.has(name));
  }

  private write(candidates: MorphCandidates, value: number): boolean {
    const name = this.resolvedKey(candidates);
    return name === undefined ? false : this.writer.add(name, value);
  }

  private contendsWithBlink(name: string): boolean {
    const cached = this.contestsBlink.get(name);
    if (cached !== undefined) return cached;
    const blinkKey = this.resolvedKey(BLINK);
    const blinkRegion = blinkKey ? this.regions.get(blinkKey) : undefined;
    const own = this.regions.get(name);
    const verdict = blinkRegion && own
      ? regionOverlap(blinkRegion, own) >= EYE_CONTEST_OVERLAP
      : ([...SMILE_EYES, ...EYES_HALF, ...EYES_WIDE] as string[]).includes(name);
    this.contestsBlink.set(name, verdict);
    return verdict;
  }

  update(dt: number, emotion: string | undefined, mouth: number, energy: number | undefined,
         mood?: number, intensity?: number, visemes?: MouthVisemes | null): void {

    const blinkFrame = this.blinkReflex.update(dt, energy);
    this.blinkValue = blinkFrame.closure;
    this.drowsy = blinkFrame.drowsy;

    const visemePeak = visemes
      ? Math.max(visemes.aa || 0, visemes.ih || 0, visemes.ou || 0, visemes.ee || 0, visemes.oh || 0)
      : 0;
    const speech = Math.max(0, Math.min(1, Math.max(mouth, visemePeak)));
    const name = emotion ?? "neutral";
    const override = this.overrides[name];
    if (name !== this.emotionKey) {
      this.emotionKey = name;
      this.onsetLeft = ONSET_HOLD_SECONDS + ONSET_FALL_SECONDS;
      this.overrideLeft = override?.length ? OVERRIDE_BEAT_SECONDS : 0;
    } else {
      if (this.onsetLeft > 0) this.onsetLeft = Math.max(0, this.onsetLeft - dt);
      if (this.overrideLeft > 0) this.overrideLeft = Math.max(0, this.overrideLeft - dt);
    }
    if (this.accentLeft > 0) this.accentLeft = Math.max(0, this.accentLeft - dt);
    const onset = onsetEnvelope(this.onsetLeft);
    const accentOn = this.accentLeft > 0 && this.accent.length > 0;
    const face = accentOn ? this.accent : (this.overrideLeft > 0 ? override ?? null : null);
    const showOverride = Boolean(face?.length);
    const emotionTarget = EMOTION_MORPHS[name] ?? [];
    const tint = emotionTarget.length ? undefined : moodTint(mood ?? 0);
    this.moodTint = tint ? (tint.key === "happy" ? tint.scale : -tint.scale) : 0;
    const target = tint ? EMOTION_MORPHS[tint.key]! : emotionTarget;
    const scale = tint ? tint.scale : 1;
    const env = tint ? 0 : onset;
    const strength = tint ? 1 : intensityScale(intensity);
    const wanted = new Map<string, number>();
    for (const item of target) {
      const key = this.resolvedKey(item.candidates);
      if (!key) continue;
      const duck = item.duck ? 1 - speech : 1;
      const base = item.weight * duck * scale * strength;
      const weight = base + ((item.peak ?? item.weight) * duck * scale - base) * env;
      wanted.set(key, Math.max(wanted.get(key) ?? 0, weight));
    }
    const keys = new Set([...Object.keys(this.emotionCur), ...wanted.keys()]);
    const k = 1 - Math.exp(-dt / 0.18);
    for (const key of keys) {
      const goal = wanted.get(key) ?? 0;
      const next = (this.emotionCur[key] ?? 0) + (goal - (this.emotionCur[key] ?? 0)) * k;
      if (next < 0.004 && goal === 0) { delete this.emotionCur[key]; continue; }
      this.emotionCur[key] = next;
    }

    if (face) for (const key of face) this.writer.add(key, 1);

    const lidKeys: string[] = [];
    let lidOwned = showOverride ? 1 : 0;
    for (const [key, value] of Object.entries(this.emotionCur)) {
      if (showOverride || !this.contendsWithBlink(key)) continue;
      lidKeys.push(key);
      lidOwned += value;
    }
    const lidScale = lidOwned > 1 ? 1 / lidOwned : 1;
    if (lidScale < 1) lidOwned = 1;
    if (!showOverride) {
      for (const [key, value] of Object.entries(this.emotionCur)) {
        this.writer.add(key, lidKeys.includes(key) ? value * lidScale : value);
      }
    }

    const blinkRoom = Math.max(0, 1 - lidOwned);
    this.drowsy = Math.max(0, Math.min(this.drowsy, SUSTAINED_LID_CAP - lidOwned)) * blinkRoom;
    this.write(BLINK, Math.max(this.blinkValue * blinkRoom, this.drowsy));

    const hasVisemes = Boolean(visemes && visemePeak > 0.005);
    if (hasVisemes && visemes) {
      const c = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
      this.write(VOWELS.a, c(visemes.aa));
      this.write(VOWELS.i, c(visemes.ih));
      this.write(VOWELS.u, c(visemes.ou));
      this.write(VOWELS.e, c(visemes.ee));
      this.write(VOWELS.o, c(visemes.oh));
    } else {
      this.write(VOWELS.a, speech);
      this.write(VOWELS.i, speech * 0.25);
    }

    this.writer.flush();
  }

  reset(): void {
    this.writer.clear();
    this.emotionCur = {};
    this.emotionKey = "";
    this.onsetLeft = 0;
    this.overrideLeft = 0;
  }

  activeMorphs(): Array<{ name: string; value: number }> {
    const active = this.accentLeft > 0 && this.accent.length
      ? this.accent
      : (this.overrideLeft > 0 ? (this.overrides[this.emotionKey] ?? []) : []);
    const list = active.length ? [] : Object.entries(this.emotionCur)
      .filter(([, value]) => value > 0.01)
      .map(([name, value]) => ({ name, value }));
    for (const key of active) if (this.writer.has(key)) list.push({ name: `${key}(整脸)`, value: 1 });
    if (this.drowsy > 0.01) list.push({ name: `眼皮(困) ${this.resolvedKey(BLINK) ? "" : "⚠无眨眼morph"}`.trim(), value: this.drowsy });
    return list.sort((a, b) => b.value - a.value);
  }

  morphNames(): string[] {
    return this.writer.names();
  }

  diagnostics(): MmdExpressionDiagnostics {
    return {
      blink: Boolean(this.resolvedKey(BLINK)),
      vowels: Object.values(VOWELS).filter((candidates) => this.resolvedKey(candidates)).length,
      emotions: Object.keys(EMOTION_MORPHS).filter((name) =>
        (this.overrides[name]?.length ?? 0) > 0
        || (EMOTION_MORPHS[name] ?? []).some((item) => this.resolvedKey(item.candidates))),
      totalMorphs: this.writer.total,
      deadMorphs: expressionMorphCandidates().filter((name) => this.writer.has(name) && this.invisible.has(name)),
      moodTint: this.moodTint,
    };
  }
}
