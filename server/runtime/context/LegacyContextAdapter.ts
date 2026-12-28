import type { Episode, Fact, RuleMemory } from "../../memory";
import type { ContextCandidate } from "./ContextTypes";

const PROFILE_LINE = /^·?\s*\[([^\]]+)]\s*(.+)$/;
const PROFILE_CORE_CATEGORIES = new Set(["名字", "职业", "在意的人"]);
const STABLE_BIOGRAPHY_PATTERN = /本科专业|专业(?:是|为)|毕业于|学历|母校|家乡|来自|生日/;
const TEMPORAL_BIOGRAPHY_PATTERN = /今天|明天|昨天|即将|将要|将于|计划|准备|目前|现在|正在|开学|典礼|考试|答辩|\d{1,2}月\d{0,2}日?|在.+(?:读书|上学|工作)/;

function profileKind(category: string, text: string): ContextCandidate["kind"] {
  if (category === "雷区") return "explicit_constraint";
  if (category === "喜好") return "memory_preference";
  const stableBiography = !TEMPORAL_BIOGRAPHY_PATTERN.test(text)
    && (PROFILE_CORE_CATEGORIES.has(category) || STABLE_BIOGRAPHY_PATTERN.test(text));
  if (stableBiography) {
    return "profile_core";
  }
  return "memory_fact";
}

export function legacyProfileCandidates(profileText: string): ContextCandidate[] {
  return profileText.split(/\r?\n/).map((line, index): ContextCandidate | null => {
    const trimmed = line.trim();
    if (!trimmed) return null;
    const match = trimmed.match(PROFILE_LINE);
    const category = match?.[1]?.trim() || "其他";
    const text = match?.[2]?.trim() || trimmed;
    const kind = profileKind(category, text);
    const explicitConstraint = kind === "explicit_constraint";
    const stableIdentity = kind === "profile_core";
    return {
      id: `legacy-profile:${index + 1}`,
      kind,
      text: `[${category}] ${text}`,
      source: "legacy_profile",
      status: "active",
      temporalScope: category === "地点" ? "historical" : "timeless",
      priority: explicitConstraint ? 95 : stableIdentity ? 82 : 55,
      required: explicitConstraint || category === "名字",
      contexts: [category],
    };
  }).filter((candidate): candidate is ContextCandidate => candidate !== null);
}

export function legacyProfileFactCandidates(facts: readonly Fact[]): ContextCandidate[] {
  return facts.map((fact) => {
    const kind = profileKind(fact.category, fact.content);
    const explicitConstraint = kind === "explicit_constraint";
    const stableIdentity = kind === "profile_core";
    return {
      id: `legacy-profile:${fact.id}`,
      kind,
      text: `[${fact.category}] ${fact.content}`,
      source: "legacy_profile",
      status: "active",
      priority: explicitConstraint ? 95 : stableIdentity ? 82 : 55,
      required: explicitConstraint || fact.category === "名字",
      contexts: [fact.category],
      updatedAt: Date.parse(fact.updated_at),
      temporalScope: fact.category === "地点" ? "historical" : "timeless",
    } satisfies ContextCandidate;
  });
}

export function legacyEpisodeCandidates(
  episodes: readonly Episode[],
  format: (episode: Episode) => string,
): ContextCandidate[] {
  return episodes.map((episode) => ({
    id: `legacy-episode:${episode.id}`,
    kind: "memory_episode",
    text: format(episode),
    source: "legacy_episode",
    relevance: 0.8,
    confidence: 0.6,
    status: "active",
    temporalScope: "historical",
    observedAt: Date.parse(episode.happened_at || episode.created_at),
    updatedAt: Date.parse(episode.last_seen || episode.created_at),
    priority: 60 + Math.max(1, Math.min(5, episode.importance)) * 2,
    contexts: episode.entities.split(/[,，、;；\s]+/).filter(Boolean),
  }));
}

export function legacyRuleCandidates(rules: readonly RuleMemory[]): ContextCandidate[] {
  return rules.map((rule) => {
    const isShort = rule.scope === "short";
    return {
      id: `legacy-rule:${rule.id}`,
      kind: "memory_rule",
      text: `${isShort ? "[短期规则] " : ""}${rule.topic}：${rule.content}`,
      source: "legacy_rule_book",
      relevance: isShort ? 0.72 : 0.8,
      confidence: rule.source === "user" || rule.source === "manual" ? 0.85 : isShort ? 0.55 : 0.6,
      status: "active",
      temporalScope: isShort ? "current" : "timeless",
      priority: isShort ? 66 : 72,
      contexts: [rule.topic],
      updatedAt: Date.parse(rule.updated_at),
    };
  });
}
