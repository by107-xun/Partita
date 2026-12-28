import type http from "node:http";
import { isLoopback } from "../access";
import { readyParcels } from "../parcels/store";
import type { ParcelRecord } from "../parcels/types";
import { calendarEntries, type CalendarEntry } from "../phone/calendarAgenda";
import { privacyOn } from "../privacy";
import { appHm } from "../timezone";
import { openTodos, type TodoRow } from "../todos";
import { listItemLocations, type ItemLocationRecord } from "../vision/itemLocationMemory";
import { getCachedWeather, type WeatherSnapshot } from "../weather";
import { getCachedActiveHomeDevices } from "./lifeAutonomy";
import { listLifeRecurring, type LifeRecurringItem } from "./lifeWishlist";

export interface LeaveHomeCheckItem {
  category: "weather" | "parcel" | "item" | "todo" | "home" | "calendar" | "errand";
  badge: string;
  text: string;
}

export interface LeaveHomeChecklist {
  privacyMasked: boolean;
  hasAny: boolean;
  headline: string;
  items: LeaveHomeCheckItem[];
  summaryText: string;
  generatedAt: number;
}

export interface LeaveHomeDeps {
  privacy?: boolean;
  nowMs?: number;
  weather?: WeatherSnapshot | null;
  parcels?: readonly ParcelRecord[];
  itemLocations?: readonly ItemLocationRecord[];
  openTodosList?: readonly TodoRow[];
  activeHomeDevices?: readonly { alias: string }[];
  recurringItems?: readonly LifeRecurringItem[];
  calendarList?: readonly CalendarEntry[];
}

const LEAVE_HOME_UTTERANCE_RE =
  /(?:我要出门|准备出门|马上出门|一会儿?出门|快出门了|准备出去|我要出去|出门前.{0,8}(?:检查|带|看|提醒|忘))/;

const CARRY_ITEMS_PRIORITY = [
  "雨伞", "钥匙", "门禁卡", "校园卡", "耳机", "充电宝", "身份证", "学生证", "文件夹", "眼镜", "水杯",
];

export function isLeaveHomeUtterance(text: string): boolean {
  return LEAVE_HOME_UTTERANCE_RE.test(String(text || "").trim());
}

export function buildLeaveHomeChecklist(deps: LeaveHomeDeps = {}): LeaveHomeChecklist {
  const nowMs = deps.nowMs ?? Date.now();
  if (deps.privacy ?? privacyOn()) {
    return {
      privacyMasked: true,
      hasAny: false,
      headline: "出门检查（隐私模式已隐藏）",
      items: [],
      summaryText: "",
      generatedAt: nowMs,
    };
  }

  const items: LeaveHomeCheckItem[] = [];
  const weather = deps.weather !== undefined ? deps.weather : getCachedWeather(nowMs);
  const cond = String(weather?.label || "");
  const isRain = /雨|雪|阵雨|雷/.test(cond);
  const temp = typeof weather?.tempC === "number" ? weather.tempC : null;

  if (isRain) {
    items.push({
      category: "weather",
      badge: "带伞",
      text: `外面${cond}${temp !== null ? `（约 ${Math.round(temp)}°C）` : ""}，记得带伞`,
    });
  } else if (temp !== null && temp <= 10) {
    items.push({
      category: "weather",
      badge: "添衣",
      text: `室外偏冷（约 ${Math.round(temp)}°C），多套一件厚外套或围巾`,
    });
  }

  const parcels = deps.parcels ?? (() => { try { return readyParcels(); } catch { return []; } })();
  if (parcels.length > 0) {
    const top = parcels.slice(0, 2).map((p) =>
      `${p.station || "驿站"}${p.pickupCode ? ` ${p.pickupCode}` : ""}${p.itemSummary ? `（${p.itemSummary}）` : ""}`,
    ).join("、");
    items.push({
      category: "parcel",
      badge: `快递×${parcels.length}`,
      text: `顺路有 ${parcels.length} 件待取：${top}`,
    });
  }

  const isMocked = deps.parcels !== undefined || deps.openTodosList !== undefined || deps.itemLocations !== undefined;
  const todos = deps.openTodosList ?? (() => { try { return openTodos(40); } catch { return []; } })();
  const soonTodos = todos
    .map((t) => ({ t, dueMs: t.dueAt ? Date.parse(t.dueAt) : NaN }))
    .filter((x) => Number.isFinite(x.dueMs) && x.dueMs >= nowMs - 15 * 60_000 && x.dueMs <= nowMs + 3 * 3_600_000)
    .sort((a, b) => a.dueMs - b.dueMs);
  if (soonTodos.length > 0) {
    const first = soonTodos[0];
    items.push({
      category: "todo",
      badge: appHm(first.dueMs),
      text: `近 3 小时待办：${first.t.what.slice(0, 48)}`,
    });
  } else {
    const cals = deps.calendarList ?? (isMocked ? [] : (() => { try { return calendarEntries(nowMs); } catch { return []; } })());
    const soonCal = cals
      .filter((c) => !c.allDay && c.start >= nowMs - 15 * 60_000 && c.start <= nowMs + 3 * 3_600_000)
      .sort((a, b) => a.start - b.start)[0];
    if (soonCal) {
      items.push({
        category: "calendar",
        badge: appHm(soonCal.start),
        text: `近 3 小时日历：${soonCal.title.slice(0, 48)}`,
      });
    }
  }

  const locs = deps.itemLocations ?? (() => { try { return listItemLocations(30); } catch { return []; } })();
  if (locs.length > 0 && items.length < 4) {
    const freshLocs = locs.filter((l) => nowMs - l.seenAt <= 14 * 86_400_000);
    const ranked = [...freshLocs].sort((a, b) => {
      const ia = CARRY_ITEMS_PRIORITY.indexOf(a.item);
      const ib = CARRY_ITEMS_PRIORITY.indexOf(b.item);
      if (isRain && a.item === "雨伞" && b.item !== "雨伞") return -1;
      if (isRain && b.item === "雨伞" && a.item !== "雨伞") return 1;
      const sa = ia === -1 ? 99 : ia;
      const sb = ib === -1 ? 99 : ib;
      return sa - sb || b.seenAt - a.seenAt;
    });
    const picked = ranked.filter((r) => CARRY_ITEMS_PRIORITY.includes(r.item)).slice(0, 2);
    if (picked.length > 0) {
      items.push({
        category: "item",
        badge: "随身物",
        text: `上次看到：${picked.map((p) => `${p.item}在${p.location}`).join("；")}`,
      });
    }
  }

  const homeOn = deps.activeHomeDevices ?? (isMocked ? [] : (() => { try { return getCachedActiveHomeDevices(); } catch { return []; } })());
  if (homeOn.length > 0 && items.length < 5) {
    items.push({
      category: "home",
      badge: "关设备",
      text: `家里还开着：${homeOn.slice(0, 3).map((d) => d.alias).join("、")}，出门前确认关闭`,
    });
  }

  const recurring = deps.recurringItems ?? (isMocked ? [] : (() => { try { return listLifeRecurring(); } catch { return []; } })());
  if (recurring.length > 0 && items.length < 5) {
    const dueErrands = recurring.filter((r) =>
      r.status === "active"
      && (r.kind === "restock" || (r.kind === "return_window" && typeof r.dueAtMs === "number" && r.dueAtMs - nowMs <= 48 * 3_600_000)),
    );
    if (dueErrands.length > 0) {
      items.push({
        category: "errand",
        badge: "顺手办",
        text: `出门可顺手：${dueErrands.slice(0, 2).map((r) => r.title).join("、")}`,
      });
    }
  }

  const trimmed = items.slice(0, 5);
  const summaryText = trimmed.length
    ? trimmed.map((x) => `[${x.badge}] ${x.text}`).join(" ｜ ")
    : "";

  return {
    privacyMasked: false,
    hasAny: trimmed.length > 0,
    headline: trimmed.length ? `出门 10 秒检查（${trimmed.length} 项）` : "出门检查：暂无特别需要提醒的事项",
    items: trimmed,
    summaryText,
    generatedAt: nowMs,
  };
}

export function queryLeaveHomeContext(userText: string, deps: LeaveHomeDeps = {}): string {
  if (!isLeaveHomeUtterance(userText)) return "";
  const chk = buildLeaveHomeChecklist(deps);
  if (!chk.hasAny) return "";
  return [
    `【${chk.headline}（只报下列真实条目，语气简短贴心，不啰嗦）】`,
    ...chk.items.map((it) => `- [${it.badge}] ${it.text}`),
  ].join("\n");
}

export function handleLeaveHomeCheckHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const pathname = (req.url || "").split("?")[0];
  if (pathname !== "/api/life/leave-home-check") return false;
  const cors = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return true;
  }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, cors);
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环读取出门检查卡" }));
    return true;
  }
  if (req.method !== "GET") return false;
  res.writeHead(200, cors);
  res.end(JSON.stringify({ ok: true, checklist: buildLeaveHomeChecklist() }));
  return true;
}
