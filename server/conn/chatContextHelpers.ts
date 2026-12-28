import type { GivenFile, GivenImage } from "../../shared/protocol";
import { activeMiniSkydiveFastGuiGoal, emergencyStopMiniSkydive } from "../devices/miniSkydiveBridge";
import { dismissMatchingPromises } from "../goals/petGoals";
import { ownerGoalsLine, ownerGoalsNow } from "../goals/ownerGoals";
import { curiousRelevant, curiousTopicOn, petGoalsForReply, petGoalsLine, petGoalsNow } from "../goals/petGoals";
import { needLine, needNow, petNeedOn } from "../drive/socialNeed";
import { ownerStateNow } from "../ownerNow";
import { mentionBriefs } from "../peopleGraph";
import { privacyOn } from "../privacy";
import type { WorkDecision } from "../router/decision";
import type { Pending } from "../state/askTypes";
import { attentionNow, petFocusWords } from "../state/attentionNow";
import { openTodos } from "../todos";
import { cancelWorkTask, runningWorkTasks } from "../work";

export const MUTED_TEXT_GRACE_MS = 3000;

export type ActionDecisionLog = {
  id: number; at: string; text: string; emotion: string; mix: Record<string, number>; action?: string;
  accepted: boolean; reason: "sent" | "cooldown" | "none"; cooldownLeftSec?: number; cooldownSec: number; poolSize: number;
};

export interface TurnExtras {
  image?: GivenImage;
  file?: GivenFile;
  sticker?: { file: string; meaning?: string };
  forcedWork?: WorkDecision;
  forcedPending?: Pending;
  beforeRun?: () => void;
  speakerPersonId?: number;
  ambientVoice?: boolean;
}

export async function* oneLineStream(line: string) {
  yield { choices: [{ delta: { content: line } }] };
}

export function selfAwareLines(now = Date.now(), relText: string | null = null): string {
  if (process.env.PARTITA_PET_SELF === "0") return "";
  const v2 = curiousTopicOn();
  let focusOn = petFocusWords(now);
  if (v2 && focusOn && attentionNow.signature.startsWith("pet-curious/") && !(relText !== null && curiousRelevant(attentionNow.label, relText))) focusOn = "";
  const mine = petGoalsLine(v2 ? petGoalsForReply(petGoalsNow(now), relText) : petGoalsNow(now), now);
  const want = petNeedOn() ? needLine(needNow(now)) : "";
  return (focusOn ? `\n· 你这会儿心思在：${focusOn}` : "") + (mine ? `\n· ${mine}` : "") + (want ? `\n· ${want}` : "");
}

export function ownerGoalLines(now = Date.now()): string {
  if (process.env.PARTITA_OWNER_GOALS_IN_REPLY === "0") return "";
  try {
    const line = ownerGoalsLine(ownerGoalsNow(openTodos(), now), ownerStateNow(now));
    return line ? `\n· ${line}` : "";
  } catch {
    return "";
  }
}

export function peopleLines(text: string): string {
  if (process.env.PARTITA_PEOPLE_IN_REPLY === "0" || privacyOn()) return "";
  try {
    const lines = mentionBriefs(text, 4);
    if (!lines.length) return "";
    return `\n· 话里提到的人（人物库里记着的，只当背景，别逐条念出来）：${lines.join("；")}`;
  } catch {
    return "";
  }
}

export function executeEmergencyStopWorkTasks(): {
  stoppedTitles: string[];
  voiceControlNote: string;
  fixedLine: string;
} {
  const running = runningWorkTasks();
  const stoppedTitles: string[] = [];
  for (const t of running) {
    cancelWorkTask(t.id);
    const label = (t.input || t.skillName || `任务 #${t.id}`).slice(0, 32);
    stoppedTitles.push(label);
    dismissMatchingPromises(t.input || t.skillName || "");
  }
  const fastGuiGoal = activeMiniSkydiveFastGuiGoal();
  if (fastGuiGoal) {
    stoppedTitles.push(`桌面快操「${fastGuiGoal.slice(0, 24)}」`);
    dismissMatchingPromises(fastGuiGoal);
  }
  void emergencyStopMiniSkydive();
  return {
    stoppedTitles,
    voiceControlNote: stoppedTitles.length
      ? `（系统：已立刻中止正在执行的电脑操作（${stoppedTitles.join("、")}），不会再继续动鼠标或后台任务。简短自然确认已经停下就行。）`
      : "（系统：已确认当前没有在跑的后台任务。简短应一声好就行。）",
    fixedLine: stoppedTitles.length
      ? "好，已经立刻停下啦，不会再动电脑了。"
      : "好嘞，当前没有在跑的后台任务。",
  };
}
