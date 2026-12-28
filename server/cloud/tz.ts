import type { TimezoneDeviceEntry } from "../../shared/protocol";
import { isValidIanaTz, resolveAutoTimezone, tzOffsetMinAt } from "../timezone";

export interface CloudTzInput {
  pcTz: string;
  pcMode: "auto" | "manual";
  pcOnline: boolean;
  devices: readonly { id: string; name: string; kind?: "phone" | "watch"; tz?: string }[];
  defaultTz: string;
  now: number;
}

export function resolveCloudTimezone(inp: CloudTzInput): { tz: string; reason: string } {
  const fallback = isValidIanaTz(inp.defaultTz) ? inp.defaultTz : "Asia/Shanghai";
  const pcTz = isValidIanaTz(inp.pcTz) ? inp.pcTz : "";
  if (pcTz && inp.pcOnline) return { tz: pcTz, reason: `按电脑同步的生效时区（${pcTz}）` };
  if (pcTz && inp.pcMode === "manual") return { tz: pcTz, reason: `电脑手动锁定（${pcTz}），电脑离线照旧` };

  const devs: TimezoneDeviceEntry[] = [
    {
      id: "pc",
      kind: "pc",
      name: "电脑（上次同步）",
      tz: pcTz || fallback,
      offsetMin: tzOffsetMinAt(pcTz || fallback, inp.now),
      online: true,
      updatedAt: inp.now,
    },
  ];
  for (const d of inp.devices) {
    const tz = String(d.tz || "").trim();
    if (!isValidIanaTz(tz)) continue;
    devs.push({
      id: d.id,
      kind: d.kind === "watch" ? "watch" : "phone",
      name: d.name || "手机",
      tz,
      offsetMin: tzOffsetMinAt(tz, inp.now),
      online: true,
      updatedAt: inp.now,
    });
  }
  if (devs.length === 1) {
    return { tz: devs[0].tz, reason: pcTz ? `电脑离线、没有设备报时区，沿用电脑上次的（${pcTz}）` : `默认时区（${fallback}）` };
  }
  const r = resolveAutoTimezone(devs, inp.now);
  return { tz: r.tz, reason: `电脑离线，${r.reason}` };
}
