import { activityDetail } from "../envAwareness";
import { terminalProject } from "../terminalProject";
import { refinedActivityFor } from "../observed/screenSeen";
import { heardInput } from "../screenrec/recorder";
import { envState } from "../state/envState";
import { focus } from "../state/focus";
import { type Observation, registerObservationSource } from "./observations";

export const SAID_SOURCE = "你说的";
export const WINDOW_SOURCE = "前台窗口";
export const HEARD_SOURCE = "电脑声音";

let registered = false;

export function registerBuiltinActivitySources(): void {
  if (registered) return;
  registered = true;
  registerObservationSource({
    name: SAID_SOURCE,
    read(): Observation[] {
      if (!focus.currentFocus) return [];
      return [{
        source: SAID_SOURCE, scope: "person", subject: "owner", kind: "activity", basis: "said",
        value: focus.currentFocus, confidence: 0.8, at: focus.focusAt, since: focus.focusSince,
        extra: { watching: focus.currentMode === "task_watch" },
      }];
    },
  });
  registerObservationSource({
    name: WINDOW_SOURCE,
    read(now): Observation[] {
      if (!envState.envCategory) return [];
      const value = (envState.envCategory === "上网" && refinedActivityFor(envState.envStableTitle, now)) || envState.envCategory;
      const detail = activityDetail(envState.envCategory, envState.envStableTitle)
        || (envState.envCategory === "敲命令行" ? terminalProject(now) : "");
      return [{
        source: WINDOW_SOURCE, scope: "device", subject: "owner", kind: "activity", basis: "probed",
        value, ...(detail ? { detail } : {}), confidence: 0.5, at: envState.envUpdatedAt, since: envState.envSince,
      }];
    },
  });
  registerObservationSource({
    name: HEARD_SOURCE,
    read(now): Observation[] {
      const h = heardInput(now);
      if (!h) return [];
      return [{
        source: HEARD_SOURCE, scope: "device", subject: "owner", kind: "activity", basis: "heard",
        value: h.label, confidence: 0.7, at: h.updatedAt, since: h.since,
        extra: { phase: h.phase, kind: h.kind, ...(h.source ? { source: h.source } : {}) },
      }];
    },
  });
}
