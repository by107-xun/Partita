export const fallback: string;
export function loadArt(): Promise<HTMLImageElement[]>;
export interface FrameInput {
  recording: boolean; speaking: boolean; thinking: boolean; listening: boolean;
  mouth: number; form: number; cadence: number; muted: boolean; interrupted: boolean;
  simplify: boolean; working: boolean; emotion: string; typing: boolean; poke: boolean; idleAct: boolean;
}
export function createStage(canvas: HTMLCanvasElement, images: HTMLImageElement[]): {
  view(w: number,h: number,dpr: number,x: number,y: number,units: number): void;
  render(dt: number,input: FrameInput): { phase: string; gesture: string; blending: boolean };
  playAction(name: string): boolean;
  dispose(release?:boolean): void;
};
