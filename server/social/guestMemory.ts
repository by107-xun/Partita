import { isJunkText, looksGarbled } from "../heardText";
import { addEpisode, memoryDb, type Episode } from "../memory";
import { OWNER_TAG } from "../provenance";
import { privacyOn } from "../privacy";
import { shapeGateHit } from "../privacyGate";

export const MIN_GUEST_EVENT_CHARS = 6;

const FILLER_ONLY = /^(?:嗯+|啊+|哦+|哈+|哈哈+|好的|好吧|行吧|可以|谢谢|你好|再见|拜拜|没关系|没事|知道啦|知道了|是的|对的|对呀|对对对)$/;

export interface NonOwnerEpisodeInput {
  speakerTag: string;
  personId?: number;
  text: string;
  at?: string;
}

export interface NonOwnerEpisodeDeps {
  privacyEnabled?: () => boolean;
  saveEpisode?: typeof addEpisode;
}

export function cleanSpeakerDisplay(speakerTag: string): string {
  const s = String(speakerTag || "").trim();
  const named = /^(?:访客|旁人)（([^）]+)）$/.exec(s);
  return named ? named[1].trim() : s;
}

export function shouldRecordNonOwnerTurn(text: string): boolean {
  const raw = String(text || "").trim();
  if (!raw || isJunkText(raw) || looksGarbled(raw)) return false;
  const bare = raw.replace(/[\s，。、！？,.!?；;：:""''（）()\[\]【】~…—-]/g, "");
  if (bare.length < MIN_GUEST_EVENT_CHARS) return false;
  if (FILLER_ONLY.test(bare)) return false;
  return true;
}

export function recordNonOwnerEpisode(
  input: NonOwnerEpisodeInput,
  deps: NonOwnerEpisodeDeps = {},
): Episode | null {
  const isPriv = deps.privacyEnabled ?? privacyOn;
  if (isPriv()) return null;

  const speaker = String(input.speakerTag || "").trim();
  if (!speaker || speaker === OWNER_TAG || speaker === "owner") return null;

  const text = String(input.text || "").replace(/\s+/g, " ").trim();
  if (!shouldRecordNonOwnerTurn(text)) return null;
  if (shapeGateHit(text)) return null;

  const display = cleanSpeakerDisplay(speaker);
  const clipped = text.length > 120 ? `${text.slice(0, 120)}…` : text;
  const save = deps.saveEpisode ?? addEpisode;
  return save(`${display}在场说：${clipped}`, {
    type: "多人",
    kind: "互动",
    basis: "said",
    importance: 2,
    entities: display,
    speaker,
    speaker_person_id: Number.isSafeInteger(input.personId) && (input.personId as number) > 0 ? Number(input.personId) : 0,
    ...(input.at ? { at: input.at } : {}),
  });
}

export function recentNonOwnerEpisodesForPerson(personId: number, limit = 2): string[] {
  if (!personId || personId <= 0 || privacyOn()) return [];
  const db = memoryDb();
  if (!db) return [];
  try {
    const rows = db.prepare(
      "select summary from episodes where speaker_person_id = ? order by id desc limit ?",
    ).all(personId, Math.max(1, Math.min(4, limit))) as { summary: string }[];
    return rows.map((r) => String(r.summary || "").replace(/\s+/g, " ").trim().slice(0, 70)).filter(Boolean);
  } catch {
    return [];
  }
}
