import type { SemanticAction } from "../../shared/behavior/SemanticAction";
export type AvatarItem = { name: string; kind: "emotion" | "idle" | "tap" | "action" | "other" | "toggle"; emotion?: string; intensity?: "low" | "mid" | "high"; triggers?: string[]; pair?: string; semantic?: SemanticAction[] };
