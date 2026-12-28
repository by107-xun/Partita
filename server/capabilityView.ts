import type { FilePolicyMsg, WorkSkill } from "../shared/protocol";
import { allowedRoots, autoLevel, backupConfig, FORBIDDEN_DIRS, outputDir } from "./filePolicy";
import { buildHandbook, readRules } from "./handbook";
import { detectHands } from "./hands";
import { localModelUpCached } from "./localModel";
import { resolveSlotPlan } from "./modelRouter";
import { searchEnabled } from "./search";
import { getVisionConfig } from "./vision";
import { listWorkSkills } from "./work";
import { allLore } from "./worklog";

export function fallbackSkill(): WorkSkill | undefined {
  return listWorkSkills().find((k) => k.fallback && k.kind !== "app");
}

export function canSeeScreenCached(): boolean {
  const v = getVisionConfig();
  if (!v.enabled) return false;
  if (v.provider !== "local") return true;
  const plan = resolveSlotPlan("vision");
  const cloudReady =
    (plan.primary.mode === "cloud" && !!plan.primary.apiKey) ||
    (plan.fallback?.mode === "cloud" && !!plan.fallback.apiKey);
  return cloudReady || localModelUpCached();
}

export function filePolicyView(): FilePolicyMsg["payload"] {
  const rules = readRules();
  return {
    backup: backupConfig(),
    outDir: backupConfig().outDir,
    outShortcut: backupConfig().outShortcut,
    outLnk: backupConfig().outLnk,
    auto: autoLevel(),
    outboundAsk: backupConfig().outboundAsk,
    freePlaces: workRoots(),
    forbidden: FORBIDDEN_DIRS(),
    rules,
    handbook: buildHandbook({
      builtin: [
        "建/写/读文件、列目录",
        ...(searchEnabled() ? ["联网搜索"] : []),
        ...(canSeeScreenCached() ? ["看屏幕"] : []),
        "打开应用或网站",
      ],
      hands: detectHands().filter((h) => h.enabled).map((h) => h.name),
      lore: allLore(12).map((n) => n.note),
      cwd: outputDir(),
    }),
  };
}

export function workRoots(): string[] {
  return allowedRoots([outputDir(), fallbackSkill()?.cwd || ""].filter(Boolean));
}
