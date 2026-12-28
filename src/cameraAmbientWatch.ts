import {
  AMBIENT_GRID_H,
  AMBIENT_GRID_W,
  AMBIENT_SCENE_TUNING,
  AmbientLightShiftDetector,
  AmbientVisualTrigger,
  DeskBackgroundTracker,
  computeAntiBacklightAmbientLuma,
  computeCenterGrayDelta,
  computeContrastGrayDelta,
  computeGrayDelta,
  computeMeanLuma,
  rgbaToGrayFingerprint,
  type CameraAmbientScene,
  type CameraAmbientTriggerKind,
} from "../shared/cameraAmbientLogic";

export interface FastLightShiftEvent {
  kind: "luma_only" | "presence_probe";
  luma: number;
  reason: string;
}

export interface PcAmbientTelemetry {
  deltaFromPrev: number;
  deltaFromRef: number;
  centerDeltaFromRef: number;
  meanLuma: number;
  statusText: string;
}

export interface PcAmbientCapturePayload {
  imageDataUrl: string;
  trigger: CameraAmbientTriggerKind;
  scene: CameraAmbientScene;
  cueText?: string;
  mandatory: boolean;
}

export class PcAmbientCameraWatcher {
  private readonly trigger = new AmbientVisualTrigger();
  private readonly deskBg = new DeskBackgroundTracker(AMBIENT_GRID_W, AMBIENT_GRID_H);
  private readonly lightShift = new AmbientLightShiftDetector();
  private readonly tinyCanvas: HTMLCanvasElement;
  private readonly tinyCtx: CanvasRenderingContext2D | null;
  private timer: number | null = null;
  private prevGray: Uint8Array | null = null;
  private refGray: Uint8Array | null = null;
  private scene: CameraAmbientScene = "desk";
  private busy = false;

  constructor(
    private readonly getVideo: () => HTMLVideoElement | null,
    private readonly onCapture: (frame: PcAmbientCapturePayload) => void,
    private readonly onTelemetry?: (t: PcAmbientTelemetry) => void,
    private readonly onFastLightShift?: (ev: FastLightShiftEvent) => void,
  ) {
    this.tinyCanvas = document.createElement("canvas");
    this.tinyCanvas.width = AMBIENT_GRID_W;
    this.tinyCanvas.height = AMBIENT_GRID_H;
    this.tinyCtx = this.tinyCanvas.getContext("2d", { willReadFrequently: true });
  }

  setScene(scene: CameraAmbientScene): void {
    if (this.scene !== scene && (this.scene === "desk" || scene === "desk")) {
      this.deskBg.reset();
    }
    this.scene = scene;
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
  }

  start(scene: CameraAmbientScene): void {
    this.stop();
    this.scene = scene;
    this.trigger.reset();
    this.deskBg.reset();
    this.lightShift.reset();
    this.prevGray = null;
    this.refGray = null;
    this.timer = window.setInterval(() => this.tick(), 1000);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.prevGray = null;
    this.refGray = null;
    this.trigger.reset();
    this.deskBg.reset();
    this.lightShift.reset();
  }

  noteExternalLumaReport(luma: number, now = Date.now()): void {
    this.lightShift.noteExternalReport(luma, now);
  }

  snapNow(opts: { trigger: CameraAmbientTriggerKind; scene?: CameraAmbientScene; cueText?: string; mandatory: boolean }): boolean {
    const video = this.getVideo();
    const imageDataUrl = this.encodeVideoJpeg(video);
    if (!imageDataUrl) return false;
    const gray = this.sampleGray(video);
    if (gray) {
      this.prevGray = gray;
      this.refGray = gray;
      this.deskBg.noteCaptured(gray);
    }
    this.trigger.noteCaptured(Date.now(), !opts.mandatory);
    this.onCapture({
      imageDataUrl,
      trigger: opts.trigger,
      scene: opts.scene ?? this.scene,
      cueText: opts.cueText,
      mandatory: opts.mandatory,
    });
    return true;
  }

  private sampleGrayAndLuma(video: HTMLVideoElement | null): { gray: Uint8Array; antiBacklightLuma: number | null } | null {
    if (!video || !video.videoWidth || !video.videoHeight || !this.tinyCtx) return null;
    this.tinyCtx.drawImage(video, 0, 0, AMBIENT_GRID_W, AMBIENT_GRID_H);
    const data = this.tinyCtx.getImageData(0, 0, AMBIENT_GRID_W, AMBIENT_GRID_H).data;
    const anti = computeAntiBacklightAmbientLuma(data, AMBIENT_GRID_W, AMBIENT_GRID_H);
    return {
      gray: rgbaToGrayFingerprint(data, AMBIENT_GRID_W * AMBIENT_GRID_H),
      antiBacklightLuma: anti ? anti.luma : null,
    };
  }

  private sampleGray(video: HTMLVideoElement | null): Uint8Array | null {
    return this.sampleGrayAndLuma(video)?.gray ?? null;
  }

  private encodeVideoJpeg(video: HTMLVideoElement | null): string | null {
    if (!video || !video.videoWidth || !video.videoHeight) return null;
    const maxEdge = 960;
    const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  }

  private tick(): void {
    const video = this.getVideo();
    const sampled = this.sampleGrayAndLuma(video);
    if (!sampled) return;
    const { gray, antiBacklightLuma } = sampled;

    const now = Date.now();
    if (antiBacklightLuma !== null && this.onFastLightShift) {
      const shift = this.lightShift.step(antiBacklightLuma, now);
      if (shift.action !== "none") {
        this.onFastLightShift({ kind: shift.action, luma: shift.luma, reason: shift.reason });
      }
    }
    const deltaFromPrev = this.prevGray
      ? (this.scene === "desk"
        ? computeContrastGrayDelta(this.prevGray, gray, { x0: 0, x1: AMBIENT_GRID_W, y0: 0, y1: AMBIENT_GRID_H, w: AMBIENT_GRID_W })
        : computeGrayDelta(this.prevGray, gray))
      : 0;
    const meanLuma = computeMeanLuma(gray);
    this.prevGray = gray;

    let deltaFromRef: number;
    let centerDeltaFromRef: number;
    let deltaFromLastSnap: number | undefined;
    let centerDeltaFromLastSnap: number | undefined;

    if (this.scene === "desk") {
      const m = this.deskBg.update(gray, now, deltaFromPrev, AMBIENT_SCENE_TUNING.desk.stillThreshold);
      deltaFromRef = m.deltaFromBg;
      centerDeltaFromRef = m.centerDeltaFromBg;
      deltaFromLastSnap = m.deltaFromLastSnap;
      centerDeltaFromLastSnap = m.centerDeltaFromLastSnap;
    } else {
      deltaFromRef = this.refGray ? computeGrayDelta(this.refGray, gray) : 1;
      centerDeltaFromRef = this.refGray ? computeCenterGrayDelta(this.refGray, gray, AMBIENT_GRID_W, AMBIENT_GRID_H) : 1;
    }

    const verdict = this.trigger.step({
      now,
      deltaFromPrev,
      deltaFromRef,
      centerDeltaFromRef,
      ...(deltaFromLastSnap !== undefined ? { deltaFromLastSnap } : {}),
      ...(centerDeltaFromLastSnap !== undefined ? { centerDeltaFromLastSnap } : {}),
      meanLuma,
      scene: this.scene,
      busy: this.busy,
      sensor: { sensorSource: "visual_only" },
    });

    this.onTelemetry?.({
      deltaFromPrev,
      deltaFromRef,
      centerDeltaFromRef,
      meanLuma,
      statusText: verdict.why,
    });

    if (!verdict.snap) return;

    const imageDataUrl = this.encodeVideoJpeg(video);
    if (!imageDataUrl) return;
    this.refGray = gray;
    if (this.scene === "desk") {
      this.deskBg.noteCaptured(gray);
    }
    this.onCapture({
      imageDataUrl,
      trigger: verdict.trigger,
      scene: this.scene,
      mandatory: false,
    });
  }
}

export function captureVideoFrameJpeg(
  video: HTMLVideoElement | null,
  maxEdge = 1280,
  quality = 0.84,
): string | null {
  if (!video || video.videoWidth < 8 || video.videoHeight < 8) return null;
  const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

export async function reportCameraAmbientLumaOnly(
  luma: number,
  brainPort: number,
): Promise<{ band?: string } | null> {
  if (!Number.isFinite(luma)) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${brainPort}/api/smarthome/env/luma`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ luma: Math.max(0, Math.min(255, Math.round(luma))) }),
    }).catch(() => null);
    if (!r || !r.ok) return null;
    return await r.json().catch(() => null) as { band?: string } | null;
  } catch { return null; }
}

export async function reportCameraPresenceProbe(
  video: HTMLVideoElement | null,
  brainPort: number,
): Promise<{ seatState?: string; band?: string; luma?: number } | null> {
  if (!video || video.videoWidth < 8 || video.videoHeight < 8) return null;
  try {
    const W = 32;
    const H = 18;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, W, H);
    const data = ctx.getImageData(0, 0, W, H).data;
    const antiBacklight = computeAntiBacklightAmbientLuma(data, W, H);
    if (!antiBacklight) return null;
    const luma = antiBacklight.luma;

    let imageDataUrl = "";
    const pCanvas = document.createElement("canvas");
    const isDim = luma < 45;
    pCanvas.width = 640;
    pCanvas.height = 360;
    const pCtx = pCanvas.getContext("2d");
    if (pCtx) {
      pCtx.drawImage(video, 0, 0, 640, 360);
      imageDataUrl = pCanvas.toDataURL("image/jpeg", isDim ? 0.90 : 0.78);
    }

    const capturedAt = Date.now();
    const r = await fetch(`http://127.0.0.1:${brainPort}/api/smarthome/env/presence-probe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ luma, imageDataUrl, capturedAt }),
    }).catch(() => null);
    if (!r || !r.ok) return null;
    const json = await r.json().catch(() => null) as { seatState?: string; band?: string } | null;
    return json ? { ...json, luma } : { luma };
  } catch {  return null; }
}
