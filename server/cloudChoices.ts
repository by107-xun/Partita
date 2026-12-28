import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths";

export type CloudChoiceKey = "routinesCloud" | "liveStrict" | "arrivalCloud";
export type CloudChoices = Record<CloudChoiceKey, boolean>;

let fileOverride: string | null = null;
export function _setCloudChoicesFile(file: string | null): void { fileOverride = file; }
const file = () => fileOverride ?? dataPath("cloud-choices.json");

export function cloudChoices(): CloudChoices {
  let j: Partial<Record<CloudChoiceKey, unknown>> = {};
  try { j = JSON.parse(fs.readFileSync(file(), "utf8")) as typeof j; } catch {  }
  return { routinesCloud: j.routinesCloud === true, liveStrict: j.liveStrict === true, arrivalCloud: j.arrivalCloud !== false };
}

export function routinesCloudOn(): boolean {
  return process.env.PARTITA_ROUTINES_CLOUD === "1" || cloudChoices().routinesCloud;
}

export function liveStrictOn(): boolean { return cloudChoices().liveStrict; }

export function arrivalCloudOn(): boolean { return cloudChoices().arrivalCloud; }

export function isCloudChoiceKey(k: unknown): k is CloudChoiceKey { return k === "routinesCloud" || k === "liveStrict" || k === "arrivalCloud"; }

export function setCloudChoice(key: CloudChoiceKey, on: boolean): boolean {
  const f = file();
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(`${f}.tmp`, JSON.stringify({ ...cloudChoices(), [key]: on }), "utf8");
    fs.renameSync(`${f}.tmp`, f);
    return true;
  } catch (e) {
    console.warn("[上云开关] 没存上：", e instanceof Error ? e.message : e);
    return false;
  }
}
