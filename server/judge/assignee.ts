import { TASK_VERBS, verbGroup } from "./taskLexicon";

export type Assignee = "owner" | "other" | "unknown";

export type SpeakerId = "owner" | "unknown";

export interface AssigneeCall {
  assignee: Assignee;
  why: string;
}

const DO_VERB = verbGroup(TASK_VERBS);
const THIRD_PARTY = new RegExp([
  `(?<![申邀聘恳敬转出礼大喊])(?:让|叫|请|派|喊|安排)\\s*(?![我咱])(?:他|她|它|他们|她们|人家|大家|小?[A-Za-z一-龥]{1,3})\\s*${DO_VERB}`,
  `(?<![给向跟对帮替找问和同为])(?:他|她|他们|她们)\\s*${DO_VERB}`,
  "交给(?:他|她|他们|她们)",
  "归(?:他|她|他们)",
].join("|"), "i");

const FIRST_PERSON = new RegExp([
  `(?<![给向跟对帮替找问和同为叫让请])我\\s*${verbGroup([...TASK_VERBS, "搞"])}`,
  "交给我", "归我", "我的活", "我来吧",
].join("|"), "i");

const SECOND_PERSON = new RegExp([
  `(?:你|您|你们)\\s*${DO_VERB}`,
  "交给你", "归你", "你负责",
].join("|"), "i");

const ASK_HELP = /帮我|帮个忙|帮忙|麻烦(?:你|您)|劳驾|替我|给我(?:记|留|定|订|查|看|提醒)/i;

export function namesThirdParty(text: string): boolean { return THIRD_PARTY.test(String(text)); }
export function claimsSelf(text: string): boolean { return FIRST_PERSON.test(String(text)); }
export function asksForHelp(text: string): boolean { return ASK_HELP.test(String(text)); }
export function pointsAtListener(text: string): boolean {
  const t = String(text);
  return !ASK_HELP.test(t) && SECOND_PERSON.test(t);
}

export function decideAssignee(text: string, speaker: SpeakerId): AssigneeCall {
  const t = String(text);

  if (namesThirdParty(t)) return { assignee: "other", why: "话里指名了第三方" };

  if (speaker === "owner") {
    if (asksForHelp(t)) return { assignee: "owner", why: "主人在求人帮忙，事还是他的" };
    if (claimsSelf(t)) return { assignee: "owner", why: "主人自己说的，而且他自己揽了" };
    if (pointsAtListener(t)) return { assignee: "other", why: "主人自己说的，他把活派出去了" };
    return { assignee: "owner", why: "主人自己说的，没派给谁" };
  }

  if (pointsAtListener(t)) return { assignee: "unknown", why: "派给在场某人，主人也在场，分不出是不是他" };
  if (claimsSelf(t)) return { assignee: "unknown", why: "说话人自己揽了，但认不出说话人是谁" };
  return { assignee: "unknown", why: "话里没有人称" };
}

export function needsClaiming(call: AssigneeCall): boolean {
  return call.assignee === "unknown";
}

export function claimAsk(what: string, saidAt: string): string {
  return `${saidAt}有人说「${what}」，是让你去吗？`;
}
