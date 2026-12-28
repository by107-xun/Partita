export type MatterCategory = "duty" | "work" | "study" | "project" | "life" | "other";

export type MatterSource = "timetable_seed" | "auto_learned" | "user";

export interface MatterScheduleSlot {
  weekday?: number;
  startHm?: string;
  endHm?: string;
  period?: "morning" | "afternoon" | "evening";
  flexible?: boolean;
}

export interface MatterCard {
  id: string;
  name: string;
  category: MatterCategory;
  aliases: string[];
  schedules: MatterScheduleSlot[];
  places: string[];
  people: string[];
  responsibilities: string[];
  outcomes: string[];
  source: MatterSource;
  evidence: string[];
  confidence: number;
  updatedAt: number;
}

export type MatterFacetKind = "name" | "outcome" | "place" | "person" | "responsibility" | "alias" | "schedule";

export interface MatterFacetHit {
  facet: MatterFacetKind;
  cue: string;
  weight: number;
}

export interface MatterMatchResult {
  card: MatterCard;
  score: number;
  strongScore: number;
  hits: MatterFacetHit[];
  conflicted: boolean;
  dueAt?: string;
  matchedSlot?: MatterScheduleSlot;
  suggestedTitle: string;
  reason: string;
}

export interface MatterObservedSignal {
  sourceLabel: string;
  text: string;
  atMs: number;
  channel?: string;
  localOnly?: boolean;
}
