function clamp(v: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, v)); }
function lerp(a: number, b: number, u: number): number { return a + (b - a) * u; }
function smoothstep(u: number): number { const t = clamp(u, 0, 1); return t * t * (3 - 2 * t); }

export interface GazePhase { x: number; y: number; open: number; wander: number; dur: number; }
export interface GazeScript { phases: GazePhase[]; }

export interface GazeOut { gx: number; gy: number; openMul: number; wander: number; w: number; }

export type GazeMode = "idle" | "watching" | "thinking" | "focused";

export const GAZE_SCRIPTS: Partial<Record<string, GazeScript>> = {
  shy: { phases: [
    { x: 0.02, y: 0.05, open: 0.85, wander: 0.15, dur: 0.7 },
    { x: 0.55, y: 0.18, open: 0.68, wander: 0.12, dur: 1.5 },
    { x: -0.05, y: 0.02, open: 0.9, wander: 0.10, dur: 0.5 },
    { x: 0.45, y: 0.14, open: 0.72, wander: 0.15, dur: 1.2 },
  ] },
  aggrieved: { phases: [
    { x: 0.0, y: 0.30, open: 1.12, wander: 0.10, dur: 1.7 },
    { x: -0.08, y: -0.15, open: 0.80, wander: 0.10, dur: 0.7 },
    { x: 0.05, y: 0.32, open: 1.15, wander: 0.08, dur: 1.5 },
  ] },
  nervous: { phases: [
    { x: 0.38, y: 0.05, open: 1.0, wander: 0.55, dur: 0.5 },
    { x: -0.32, y: 0.12, open: 0.95, wander: 0.55, dur: 0.4 },
    { x: 0.15, y: -0.18, open: 1.0, wander: 0.60, dur: 0.45 },
    { x: -0.1, y: 0.06, open: 0.95, wander: 0.60, dur: 0.4 },
  ] },
  wry: { phases: [
    { x: 0.0, y: 0.0, open: 0.62, wander: 0.15, dur: 0.6 },
    { x: 0.12, y: -0.18, open: 0.60, wander: 0.12, dur: 0.7 },
    { x: 0.42, y: -0.05, open: 0.60, wander: 0.15, dur: 1.5 },
  ] },
  curious: { phases: [
    { x: 0.40, y: 0.12, open: 1.0, wander: 0.25, dur: 0.8 },
    { x: 0.32, y: -0.16, open: 1.0, wander: 0.25, dur: 0.7 },
    { x: -0.08, y: 0.02, open: 1.05, wander: 0.20, dur: 0.6 },
    { x: 0.35, y: 0.05, open: 1.0, wander: 0.25, dur: 0.7 },
  ] },
  sad: { phases: [
    { x: -0.10, y: -0.45, open: 0.50, wander: 0.15, dur: 2.2 },
    { x: 0.06, y: -0.55, open: 0.45, wander: 0.12, dur: 1.4 },
    { x: -0.05, y: -0.40, open: 0.52, wander: 0.15, dur: 1.8 },
  ] },
};

export const GAZE_MODE_SCRIPTS: Partial<Record<GazeMode, GazeScript>> = {
  thinking: { phases: [
    { x: 0.35, y: -0.35, open: 0.90, wander: 0.20, dur: 1.6 },
    { x: -0.25, y: -0.28, open: 0.90, wander: 0.20, dur: 1.4 },
    { x: 0.10, y: 0.00, open: 0.96, wander: 0.15, dur: 0.7 },
    { x: -0.30, y: -0.32, open: 0.88, wander: 0.20, dur: 1.5 },
  ] },
  watching: { phases: [
    { x: 0.0, y: 0.03, open: 1.0, wander: 0.12, dur: 2.0 },
    { x: 0.08, y: 0.0, open: 1.0, wander: 0.12, dur: 1.2 },
    { x: -0.06, y: 0.05, open: 1.02, wander: 0.10, dur: 1.4 },
  ] },
  focused: { phases: [
    { x: 0.0, y: 0.02, open: 1.0, wander: 0.20, dur: 1.4 },
    { x: 0.12, y: 0.06, open: 1.0, wander: 0.20, dur: 0.9 },
    { x: -0.10, y: 0.0, open: 1.0, wander: 0.18, dur: 1.0 },
  ] },
};

export class GazeEngine {
  private script: GazeScript | null = null;
  private emoKey = "";
  private gazeModeKey: GazeMode = "idle";
  private activeId = "";
  private idx = 0;
  private tPhase = 0;
  private curDur = 1;
  private w = 0;
  private familiar = 0.6;
  private cur: { gx: number; gy: number; openMul: number; wander: number } =
    { gx: 0, gy: 0, openMul: 1, wander: 1 };
  private startX = 0; private startY = 0; private startO = 1; private startW = 1;
  private tgtX = 0; private tgtY = 0; private tgtO = 1; private tgtW = 1;

  private enterPhase(i: number): void {
    if (!this.script) return;
    const p = this.script.phases[i];
    this.idx = i; this.tPhase = 0; this.curDur = jitterDur(p.dur);
    this.startX = this.cur.gx; this.startY = this.cur.gy; this.startO = this.cur.openMul; this.startW = this.cur.wander;
    this.tgtX = p.x + rnd(0.08); this.tgtY = p.y + rnd(0.06);
    this.tgtO = p.open + rnd(0.03); this.tgtW = Math.max(0, p.wander + rnd(0.03));
  }

  private recompute(): void {
    const emoS = GAZE_SCRIPTS[this.emoKey];
    const id = emoS ? "emo:" + this.emoKey
      : (GAZE_MODE_SCRIPTS[this.gazeModeKey] ? "gaze:" + this.gazeModeKey : "");
    if (id === this.activeId) return;
    this.activeId = id;
    this.script = emoS ?? GAZE_MODE_SCRIPTS[this.gazeModeKey] ?? null;
    if (this.script) this.enterPhase(Math.floor(Math.random() * this.script.phases.length));
    else { this.idx = 0; this.tPhase = 0; }
  }

  setEmotion(e: string): void { if (e === this.emoKey) return; this.emoKey = e; this.recompute(); }

  setGazeMode(a: GazeMode): void { if (a === this.gazeModeKey) return; this.gazeModeKey = a; this.recompute(); }

  setFamiliarity(f: number): void { this.familiar = Math.max(0, Math.min(1, f)); }

  reset(): void { this.script = null; this.emoKey = ""; this.gazeModeKey = "idle"; this.activeId = "";
    this.idx = 0; this.tPhase = 0; this.w = 0;
    this.cur = { gx: 0, gy: 0, openMul: 1, wander: 1 }; }

  update(dt: number): void {
    const d = clamp(dt, 0, 0.05);
    this.w += ((this.script ? 1 : 0) - this.w) * (1 - Math.exp(-d / 0.3));
    if (!this.script) return;
    const ph = this.script.phases;
    this.tPhase += d;
    if (this.tPhase >= this.curDur) this.enterPhase((this.idx + 1) % ph.length);
    const moveT = Math.max(0.12, this.curDur * 0.4);
    const u = smoothstep(this.tPhase / moveT);
    const tgtX = lerp(this.startX, this.tgtX, u);
    const tgtY = lerp(this.startY, this.tgtY, u);
    const tgtO = lerp(this.startO, this.tgtO, u);
    const tgtW = lerp(this.startW, this.tgtW, u);
    const k = 1 - Math.exp(-d / 0.05);
    this.cur.gx += (tgtX - this.cur.gx) * k;
    this.cur.gy += (tgtY - this.cur.gy) * k;
    this.cur.openMul += (tgtO - this.cur.openMul) * k;
    this.cur.wander += (tgtW - this.cur.wander) * k;
  }

  get(): GazeOut {
    let gx = this.cur.gx, openMul = this.cur.openMul;
    if (this.activeId.startsWith("gaze:")) {
      const shy = 1 - this.familiar;
      gx += shy * 0.18;
      openMul *= 0.9 + 0.1 * this.familiar;
    }
    return { gx, gy: this.cur.gy, openMul, wander: this.cur.wander, w: this.w };
  }
}

function jitterDur(base: number): number { return base * (0.85 + Math.random() * 0.3); }
function rnd(a: number): number { return (Math.random() * 2 - 1) * a; }
