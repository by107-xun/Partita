export class Vec2 {
  x = 0;
  y = 0;
  set(x: number, y?: number) {
    this.x = x;
    this.y = y ?? x;
  }
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class CoreFacade {
  readonly partChildren: number[][] = [];
  readonly partIds: string[] = [];

  getParameterValueById(_id: string): number { return 0; }
  setParameterValueById(_id: string, _value: number, _weight = 1): void {}
  addParameterValueById(_id: string, _value: number, _weight = 1): void {}
  hasParameter(_id: string): boolean { return false; }
  paramRange(_id: string): { min: number; max: number; def: number } | null { return null; }

  getPartCount(): number { return 0; }
  getPartIndex(_partId: string): number { return -1; }
  setPartOpacityByIndex(_index: number, _opacity: number): void {}

  getDrawableCount(): number { return 0; }
  getDrawableOpacity(_i: number): number { return 0; }
  getDrawableDynamicFlagIsVisible(_i: number): boolean { return false; }
}

export class OfficialModel {
  readonly anchor = new Vec2();
  readonly position = new Vec2();
  readonly scale = new Vec2();

  width = 0;
  height = 0;

  core = new CoreFacade();
  url = "";
  mocVersion = 0;

  onFeedPhysics: ((dt: number) => void) | null = null;
  onFace: ((dt: number) => void) | null = null;

  static async load(_url: string, _gl: WebGL2RenderingContext, _canvasW: number, _canvasH: number): Promise<OfficialModel> {
    throw new Error("当前未安装可选的 Live2D Cubism SDK，请按 README 说明自行下载到本地后重新构建，或改用内置的 2D/3D 形象。");
  }

  setBlinkInterval(_sec: number): void {}
  resize(_w: number, _h: number): void {}
  applyParams(): void {}
  async playMotion(_file: string, _minFadeIn = 0.55, _minFadeOut = 0.7): Promise<void> {}
  isMotionFinished(): boolean { return true; }
  stopAllMotions(): void {}
  update(_dtMs: number): void {}
  draw(_w: number, _h: number): void {}
  getDrawableBounds(_index: number): Bounds | null { return null; }
  dispose(): void {}
}

export function beginFrame(_gl: WebGL2RenderingContext): void {}
export function endFrame(_gl: WebGL2RenderingContext): void {}
