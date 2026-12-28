import type { WorkSkill } from "../../shared/protocol";
import { listWorkSkills } from "../work";

export const DSH_AGENT_ID = "dsh";

export interface TaskAgent { id: string; name: string; skill?: WorkSkill }

export function taskAgents(skills: readonly WorkSkill[] = listWorkSkills()): TaskAgent[] {
  return [
    { id: DSH_AGENT_ID, name: "dsh（默认）" },
    ...skills.filter((s) => s.kind === "agent").map((s) => ({ id: `skill:${s.id}`, name: s.name, skill: s })),
  ];
}

export function pickAgent(id: string | undefined, agents: readonly TaskAgent[] = taskAgents()): TaskAgent {
  return agents.find((a) => a.id === id) ?? agents[0];
}
