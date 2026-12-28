export declare const SKELETON: Record<string, [string | null, [number, number, number]]>;
export declare const HIPS_HEIGHT: number;
export declare const BONE_NAMES: string[];
export declare const EXPRESSION_PRESETS: string[];
export interface VrmaMotionSpec {
  name?: string;
  duration: number;
  loop?: boolean;
  tracks: Record<string, Array<{ t: number; r: [number, number, number] }>>;
  hips?: Array<{ t: number; p: [number, number, number] }>;
  expressions?: Record<string, Array<{ t: number; w: number }>>;
}
export declare function buildVRMA(spec: VrmaMotionSpec): ArrayBuffer;
