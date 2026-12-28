import { SEMANTIC_ACTIONS, type SemanticAction } from "./SemanticAction";

export interface AutoBindRule {
  semantic: SemanticAction;
  patterns: RegExp[];
}

export const AUTO_BIND_RULES: readonly AutoBindRule[] = Object.freeze([
  { semantic: "touch_reaction", patterns: [/\bpat\b/i, /head[_\s-]?pat/i, /摸头/, /(?<!typing[-_\s])\btouch(?:ed|_reaction)?\b/i] },
  { semantic: "greet", patterns: [/greet/i, /hello/i, /\bhi\b/i, /打招呼/] },
  { semantic: "small_wave", patterns: [/wave/i, /挥手/, /招手/] },
  { semantic: "nod", patterns: [/\bnod/i, /点头/] },
  { semantic: "shake_head", patterns: [/shake/i, /摇头/] },
  { semantic: "think", patterns: [/think/i, /ponder/i, /思考/] },
  { semantic: "listen", patterns: [/listen/i, /在听/] },
  { semantic: "speak", patterns: [/speak/i, /talk/i, /说话/] },
  { semantic: "agree", patterns: [/agree/i, /\byes\b/i, /同意/] },
  { semantic: "disagree", patterns: [/disagree/i, /\bno\b/i, /refuse/i, /不同意/] },
  { semantic: "happy", patterns: [/happy/i, /joy/i, /smile/i, /laugh/i, /开心/, /高兴/] },
  { semantic: "sad", patterns: [/\bsad/i, /cry/i, /难过/, /伤心/] },
  { semantic: "surprised", patterns: [/surprise/i, /shock/i, /惊讶/] },
  { semantic: "look_at_user", patterns: [/look[_\s-]?at/i, /看向/] },
  { semantic: "idle", patterns: [/idle/i, /stand/i, /sway/i, /relax/i, /待机/, /站姿/] },
]);

export const MULTI_BIND_SEMANTICS: ReadonlySet<SemanticAction> = new Set<SemanticAction>(["idle"]);

export interface AutoBindCandidate {
  name: string;
  label?: string;
}

export interface AutoBindAssignment {
  semantic: SemanticAction;
  resource: string;
  matched: string;
  shared: boolean;
}

export function scoreOf(candidate: AutoBindCandidate, rule: AutoBindRule): { score: number; matched: string } {
  const text = candidate.label?.trim() || candidate.name;
  let best = { score: 0, matched: "" };
  for (const pattern of rule.patterns) {
    const hit = pattern.exec(text);
    if (!hit?.[0]) continue;
    if (hit[0].length > best.score) best = { score: hit[0].length, matched: hit[0] };
  }
  return best;
}

const SEMANTIC_ORDER = new Map(SEMANTIC_ACTIONS.map((semantic, index) => [semantic, index]));

export function planAutoBind(
  candidates: readonly AutoBindCandidate[],
  alreadyBound: ReadonlySet<SemanticAction>,
  takenResources: ReadonlySet<string> = new Set(),
): AutoBindAssignment[] {
  const matches: Array<{ semantic: SemanticAction; resource: string; score: number; matched: string }> = [];
  for (const rule of AUTO_BIND_RULES) {
    if (alreadyBound.has(rule.semantic) && !MULTI_BIND_SEMANTICS.has(rule.semantic)) continue;
    for (const candidate of candidates) {
      const { score, matched } = scoreOf(candidate, rule);
      if (score > 0) matches.push({ semantic: rule.semantic, resource: candidate.name, score, matched });
    }
  }
  matches.sort((left, right) => right.score - left.score
    || (SEMANTIC_ORDER.get(left.semantic)! - SEMANTIC_ORDER.get(right.semantic)!)
    || left.resource.localeCompare(right.resource));

  const usedSemantics = new Set<SemanticAction>();
  const usedResources = new Set(takenResources);
  const plan: AutoBindAssignment[] = [];

  for (const match of matches) {
    if (!MULTI_BIND_SEMANTICS.has(match.semantic)) continue;
    if (takenResources.has(match.resource)) continue;
    usedSemantics.add(match.semantic);
    plan.push({ semantic: match.semantic, resource: match.resource, matched: match.matched, shared: false });
  }

  for (const match of matches) {
    if (usedSemantics.has(match.semantic) || usedResources.has(match.resource)) continue;
    usedSemantics.add(match.semantic);
    usedResources.add(match.resource);
    plan.push({ semantic: match.semantic, resource: match.resource, matched: match.matched, shared: false });
  }
  for (const match of matches) {
    if (usedSemantics.has(match.semantic)) continue;
    usedSemantics.add(match.semantic);
    plan.push({ semantic: match.semantic, resource: match.resource, matched: match.matched, shared: true });
  }
  return plan.sort((left, right) => SEMANTIC_ORDER.get(left.semantic)! - SEMANTIC_ORDER.get(right.semantic)!
    || left.resource.localeCompare(right.resource));
}
