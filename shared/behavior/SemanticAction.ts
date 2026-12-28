export const SEMANTIC_ACTIONS = [
  "idle",
  "greet",
  "think",
  "listen",
  "speak",
  "agree",
  "disagree",
  "happy",
  "sad",
  "surprised",
  "look_at_user",
  "small_wave",
  "nod",
  "shake_head",
  "touch_reaction",
] as const;

export type SemanticAction = (typeof SEMANTIC_ACTIONS)[number];
