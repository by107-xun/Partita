import { CubismFramework, Option, LogLevel } from "../../vendor/CubismWebFramework/src/live2dcubismframework";
import { CubismModelSettingJson } from "../../vendor/CubismWebFramework/src/cubismmodelsettingjson";
import { CubismUserModel } from "../../vendor/CubismWebFramework/src/model/cubismusermodel";
import { CubismMatrix44 } from "../../vendor/CubismWebFramework/src/math/cubismmatrix44";
import { CubismWebGLOffscreenManager } from "../../vendor/CubismWebFramework/src/rendering/cubismoffscreenmanager";
import { CubismEyeBlink } from "../../vendor/CubismWebFramework/src/effect/cubismeyeblink";
import type { CubismModel } from "../../vendor/CubismWebFramework/src/model/cubismmodel";
import type { CubismIdHandle } from "../../vendor/CubismWebFramework/src/id/cubismid";
import { AVATAR_PORT } from "../../shared/protocol";

const SHADER_PATH = "/vendor/CubismWebFramework/Shaders/WebGL/";

let cubismCoreLoading: Promise<void> | null = null;
async function ensureCubismCoreLoaded(): Promise<void> {
  if ((window as any).Live2DCubismCore) return;
  if (!cubismCoreLoading) {
    cubismCoreLoading = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `http://localhost:${AVATAR_PORT}/__module_asset/live2dcubismcore.min.js`;
      script.async = true;
      script.onload = () => {
        if ((window as any).Live2DCubismCore) resolve();
        else reject(new Error("Live2D Cubism 核心脚本已加载但未初始化"));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error("未安装可选的 Live2D Cubism 核心脚本，请按 README 说明自行下载配置"));
      };
      document.head.appendChild(script);
    }).catch((err) => {
      cubismCoreLoading = null;
      throw err;
    });
  }
  await cubismCoreLoading;
}

let frameworkStarted = false;
function startFramework() {
  if (frameworkStarted) return;
  const opt = new Option();
  opt.logFunction = (msg: string) => console.log("[cubism]", msg);
  opt.loggingLevel = LogLevel.LogLevel_Warning;
  CubismFramework.startUp(opt);
  CubismFramework.initialize();
  frameworkStarted = true;
}

function fetchBuf(url: string): Promise<ArrayBuffer> {
  return fetch(url).then((r) => {
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return r.arrayBuffer();
  });
}
function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((ok, no) => {
    const i = new Image();
    i.crossOrigin = "anonymous";
    i.onload = () => ok(i);
    i.onerror = () => no(new Error("贴图加载失败 " + url));
    i.src = url;
  });
}

export class Vec2 {
  x = 0;
  y = 0;
  set(x: number, y?: number) { this.x = x; this.y = y ?? x; }
}

export interface Bounds { x: number; y: number; width: number; height: number }

export class CoreFacade {
  private idCache = new Map<string, CubismIdHandle>();
  private partIndexCache = new Map<string, number>();
  readonly partChildren: number[][] = [];
  readonly partIds: string[];

  constructor(readonly m: CubismModel) {
    const raw = m.getModel();
    this.partIds = Array.from(raw.parts.ids);
    const parents = raw.drawables.parentPartIndices;
    for (let i = 0; i < this.partIds.length; i++) this.partChildren.push([]);
    for (let di = 0; di < parents.length; di++) {
      const pi = parents[di];
      if (pi >= 0 && pi < this.partChildren.length) this.partChildren[pi].push(di);
    }
  }

  private id(s: string): CubismIdHandle {
    let h = this.idCache.get(s);
    if (!h) { h = CubismFramework.getIdManager().getId(s); this.idCache.set(s, h); }
    return h;
  }

  getParameterValueById(id: string): number { return this.m.getParameterValueById(this.id(id)); }
  setParameterValueById(id: string, value: number, weight = 1): void { this.m.setParameterValueById(this.id(id), value, weight); }
  addParameterValueById(id: string, value: number, weight = 1): void { this.m.addParameterValueById(this.id(id), value, weight); }
  hasParameter(id: string): boolean { return this.m.getParameterIndex(this.id(id)) >= 0; }
  paramRange(id: string): { min: number; max: number; def: number } | null {
    const idx = this.m.getParameterIndex(this.id(id));
    if (idx < 0) return null;
    return { min: this.m.getParameterMinimumValue(idx), max: this.m.getParameterMaximumValue(idx), def: this.m.getParameterDefaultValue(idx) };
  }

  getPartCount(): number { return this.m.getPartCount(); }
  getPartIndex(partId: string): number {
    let k = this.partIndexCache.get(partId);
    if (k === undefined) { k = this.partIds.indexOf(partId); this.partIndexCache.set(partId, k); }
    return k;
  }
  setPartOpacityByIndex(index: number, opacity: number): void {
    if (index >= 0) this.m.setPartOpacityByIndex(index, opacity);
  }

  getDrawableCount(): number { return this.m.getDrawableCount(); }
  getDrawableOpacity(i: number): number { return this.m.getDrawableOpacity(i); }
  getDrawableDynamicFlagIsVisible(i: number): boolean { return this.m.getDrawableDynamicFlagIsVisible(i); }
}

export class OfficialModel extends CubismUserModel {
  readonly anchor = new Vec2();
  readonly position = new Vec2();
  readonly scale = new Vec2();

  width = 0;
  height = 0;

  core!: CoreFacade;
  url = "";
  mocVersion = 0;

  onFeedPhysics: ((dt: number) => void) | null = null;
  onFace: ((dt: number) => void) | null = null;

  private ppu = 1;
  private originX = 0;
  private originY = 0;
  private eyeBlinkIds: CubismIdHandle[] = [];
  private lipSyncIds: CubismIdHandle[] = [];
  private motions = new Map<string, ACubismMotionLike>();
  private dir = "";
  private textures: WebGLTexture[] = [];
  private gl!: WebGL2RenderingContext;
  private mvp = new CubismMatrix44();
  private disposed = false;

  static async load(url: string, gl: WebGL2RenderingContext, canvasW: number, canvasH: number): Promise<OfficialModel> {
    await ensureCubismCoreLoaded();
    startFramework();
    const m = new OfficialModel();
    m.gl = gl;
    m.url = url;
    m.dir = url.slice(0, url.lastIndexOf("/") + 1);

    const sBuf = await fetchBuf(url);
    const setting = new CubismModelSettingJson(sBuf, sBuf.byteLength);

    const mocBuf = await fetchBuf(m.dir + setting.getModelFileName());
    m.mocVersion = m.getMocVersionFromBuffer(mocBuf);
    m.loadModel(mocBuf);

    const cm = m.getModel();
    const info = cm.getModel().canvasinfo;
    m.ppu = info.PixelsPerUnit;
    m.originX = info.CanvasOriginX;
    m.originY = info.CanvasOriginY;
    m.width = info.CanvasWidth;
    m.height = info.CanvasHeight;
    m.core = new CoreFacade(cm);

    const physFile = setting.getPhysicsFileName();
    if (physFile) {
      const b = await fetchBuf(m.dir + physFile);
      m.loadPhysics(b, b.byteLength);
    }
    const poseFile = setting.getPoseFileName();
    if (poseFile) {
      const b = await fetchBuf(m.dir + poseFile);
      m.loadPose(b, b.byteLength);
    }
    m._eyeBlink = CubismEyeBlink.create(setting);
    for (let i = 0; i < setting.getEyeBlinkParameterCount(); i++) m.eyeBlinkIds.push(setting.getEyeBlinkParameterId(i));
    for (let i = 0; i < setting.getLipSyncParameterCount(); i++) m.lipSyncIds.push(setting.getLipSyncParameterId(i));

    m.createRenderer(canvasW, canvasH);
    const r = m.getRenderer();
    r.startUp(gl);
    r.loadShaders(SHADER_PATH);
    const texFiles: string[] = [];
    for (let i = 0; i < setting.getTextureCount(); i++) texFiles.push(setting.getTextureFileName(i) || "");
    const imgs = await Promise.all(texFiles.map((f) => (f ? loadImage(m.dir + f) : Promise.resolve(null))));
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (!img) continue;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.bindTexture(gl.TEXTURE_2D, null);
      m.textures.push(tex);
      r.bindTexture(i, tex);
    }
    r.setIsPremultipliedAlpha(true);
    m.setRenderTargetSize(canvasW, canvasH);
    return m;
  }

  setBlinkInterval(sec: number) {
    try { this._eyeBlink?.setBlinkingInterval(sec); } catch {  }
  }

  resize(w: number, h: number) {
    try { this.setRenderTargetSize(w, h); } catch {  }
  }

  applyParams(): void { try { this.getModel().update(); } catch {  } }

  async playMotion(file: string, minFadeIn = 0.55, minFadeOut = 0.7): Promise<void> {
    if (this.disposed) return;
    let motion = this.motions.get(file);
    if (!motion) {
      const fetchUrl = /^(?:https?:\/\/|\/)/i.test(file) ? file : this.dir + file;
      const b = await fetchBuf(fetchUrl);
      if (this.disposed) return;
      motion = this.loadMotion(b, b.byteLength, file) as ACubismMotionLike;
      try { motion.setEffectIds(this.eyeBlinkIds, this.lipSyncIds); } catch {  }
      try {
        if (motion.getFadeInTime() < minFadeIn) motion.setFadeInTime(minFadeIn);
        if (motion.getFadeOutTime() < minFadeOut) motion.setFadeOutTime(minFadeOut);
      } catch {  }
      try { motion.setLoop?.(false); } catch {  }
      this.motions.set(file, motion);
    }
    this._motionManager.startMotionPriority(motion as never, false, 3);
  }
  isMotionFinished(): boolean {
    try { return this._motionManager.isFinished(); } catch { return true; }
  }
  stopAllMotions(): void {
    try { this._motionManager.stopAllMotions(); } catch {  }
  }

  update(dtMs: number): void {
    if (this.disposed) return;
    const dt = Math.min(0.034, Math.max(0.001, dtMs / 1000));
    const m = this.getModel();
    if (!m) return;

    m.loadParameters();
    this._motionManager.updateMotion(m, dt);
    m.saveParameters();

    this.onFeedPhysics?.(dt);
    try { this._eyeBlink?.updateParameters(m, dt); } catch {  }
    try { this._physics?.evaluate(m, dt); } catch {  }
    try { this._pose?.updateParameters(m, dt); } catch {  }
    this.onFace?.(dt);

    m.update();
  }

  draw(W: number, H: number): void {
    if (this.disposed || !this.getModel()) return;
    const A = this.ppu * this.scale.x;
    const Bx = this.position.x + (this.originX - this.anchor.x * this.width) * this.scale.x;
    const C = -this.ppu * this.scale.y;
    const By = this.position.y + (this.originY - this.anchor.y * this.height) * this.scale.y;

    const t = new Float32Array(16);
    t[0] = (2 * A) / W;
    t[5] = (-2 * C) / H;
    t[10] = 1;
    t[12] = (2 * Bx) / W - 1;
    t[13] = 1 - (2 * By) / H;
    t[15] = 1;
    this.mvp.setMatrix(t);

    const r = this.getRenderer();
    r.setMvpMatrix(this.mvp);
    r.setRenderState(null as unknown as WebGLFramebuffer, [0, 0, this.gl.drawingBufferWidth, this.gl.drawingBufferHeight]);
    r.drawModel(SHADER_PATH);
  }

  getDrawableBounds(index: number): Bounds | null {
    try {
      const v = this.getModel().getDrawableVertices(index);
      if (!v || v.length < 4) return null;
      let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
      for (let i = 0; i < v.length; i += 2) {
        const x = v[i], y = v[i + 1];
        if (x < l) l = x; if (x > r) r = x;
        if (y < t) t = y; if (y > b) b = y;
      }
      if (!isFinite(l) || !isFinite(t)) return null;
      const px = (u: number) => this.originX + u * this.ppu;
      const py = (u: number) => this.originY - u * this.ppu;
      const x0 = px(l), x1 = px(r), y0 = py(b), y1 = py(t);
      return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    } catch { return null; }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try { this.stopAllMotions(); } catch {  }
    for (const t of this.textures) { try { this.gl.deleteTexture(t); } catch {  } }
    this.textures = [];
    this.motions.clear();
    try { this.deleteRenderer(); } catch {  }
    try { this.release(); } catch {  }
  }
}

export function beginFrame(gl: WebGL2RenderingContext) {
  CubismWebGLOffscreenManager.getInstance().beginFrameProcess(gl);
}
export function endFrame(gl: WebGL2RenderingContext) {
  const om = CubismWebGLOffscreenManager.getInstance();
  om.endFrameProcess(gl);
  om.releaseStaleRenderTextures(gl);
}

interface ACubismMotionLike {
  getFadeInTime(): number;
  setFadeInTime(v: number): void;
  getFadeOutTime(): number;
  setFadeOutTime(v: number): void;
  setEffectIds(eyeBlinkIds: CubismIdHandle[], lipSyncIds: CubismIdHandle[]): void;
  setLoop?(loop: boolean): void;
}
