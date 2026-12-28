import { type Episode, timeMetaIsGrounded } from "./memory";
import { getAppTimeZone } from "./timezone";

export function nowString(): string {
  return new Date().toLocaleString("zh-CN", {
    timeZone: getAppTimeZone(),
    year: "numeric", month: "long", day: "numeric",
    weekday: "long", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

function whenLabel(iso: string): string {
  const tz = getAppTimeZone();
  const bjDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: tz });
  const md = new Date(iso).toLocaleDateString("zh-CN", { timeZone: tz, month: "long", day: "numeric" });
  const t0 = new Date(bjDay(new Date(iso)) + "T00:00:00Z").getTime();
  const t1 = new Date(bjDay(new Date()) + "T00:00:00Z").getTime();
  const diff = Math.round((t1 - t0) / 86400000);
  if (diff <= 0) return `今天(${md})`;
  if (diff === 1) return `昨天(${md})`;
  if (diff === 2) return `前天(${md})`;
  if (diff <= 6) return `${diff}天前(${md})`;
  const sameYear = bjDay(new Date(iso)).slice(0, 4) === bjDay(new Date()).slice(0, 4);
  return new Date(iso).toLocaleDateString("zh-CN", {
    timeZone: tz,
    ...(sameYear ? {} : { year: "numeric" }),
    month: "long", day: "numeric",
  });
}
export function episodeTimeLabel(e: Pick<Episode, "created_at" | "happened_at" | "time_note">): string {
  const recorded = whenLabel(e.created_at);
  const happened = e.happened_at?.trim();
  const note = e.time_note?.trim();
  if (happened) return `发生于${whenLabel(happened)}；记录/提到于${recorded}`;
  if (note) return `${note}；记录/提到于${recorded}`;
  return `记录/提到于${recorded}`;
}

export function groundedHappenedAt(v: unknown, material: string): string {
  const iso = cleanIsoMaybe(v);
  if (!iso) return "";
  if (timeMetaIsGrounded(iso, material, new Date().toISOString())) return iso;
  console.log(`[记忆·对账] 声称发生在别的日子，可素材里一个时间线索都没有 → 不认这个时间戳：${iso}`);
  return "";
}

function cleanIsoMaybe(v: unknown): string {
  if (typeof v !== "string") return "";
  const s = v.trim();
  if (!s || /^(无|空|空串|null|none|n\/?a|不知道|不确定)$/i.test(s)) return "";
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d.toISOString() : "";
}
export function cleanNoteMaybe(v: unknown): string {
  if (typeof v !== "string") return "";
  const s = v.trim();
  if (!s || /^(无|空|空串|null|none|n\/?a)$/i.test(s)) return "";
  return s.slice(0, 80);
}
