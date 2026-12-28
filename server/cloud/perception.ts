import crypto from "node:crypto";
import type { PhoneCalendarItem, PhoneToBrain } from "../../shared/protocol";
import { handlePhoneBluetooth, phoneBluetoothView } from "../devices/bluetooth";
import { handlePhoneHealth, healthContextLine, startHealthRestSource } from "../devices/health";
import { handlePhoneSteps, phoneStepsView } from "../phone/steps";
import { filterSecrets, looksLikeOtpNotice } from "../secretFilter";
import { acceptPhoneFix, bestPlaceLabelForFix, currentWhere } from "../whereNow";
import type { CloudPhoneClient } from "./gateway";
import type { CloudStore } from "./store";
import { appDayKey, appHm, appParts } from "../timezone";

const DEFAULT_SKIP_NOTIFY_PKG = /(tencent\.mm|alipay|eg\.android\.AlipayGphone|unionpay|icbc|ccb|abchina|boc\.|cmb\.|bank|wallet|pay)/i;
const CLOUD_WORK_NOTIFY_PKG = /^(?:com\.tencent\.wework|com\.ss\.android\.lark|com\.alibaba\.android\.rimet|com\.microsoft\.teams|com\.tencent\.androidqqmail|com\.netease\.mail)$/i;
const CLOUD_WORK_APP_NAME_RE = /企业微信|wework|企微|飞书|lark|feishu|钉钉|dingtalk|teams/i;
const WORK_SHOT_GUARD_MS = 5 * 60_000;
const CALENDAR_FRESH_MS = 6 * 3_600_000;

interface UsageSnapshot {
  screenOn: boolean;
  app: string;
  at: number;
}

export class CloudPerceptionHub {
  private usage: UsageSnapshot = { screenOn: false, app: "", at: 0 };
  private lastWorkNotifyAt = 0;
  private calendarItems: PhoneCalendarItem[] = [];
  private calendarSyncedAt = 0;
  private pendingCalIds = new Map<string, string>();
  private cachedByType = new Map<string, Record<string, unknown>>();

  constructor(
    private readonly store: CloudStore,
    private readonly isPrivacyOn: () => boolean,
  ) {
    startHealthRestSource();
    const saved = this.store.getJsonKv<{ at: number; items: PhoneCalendarItem[] }>("cloud_phone_calendar", { at: 0, items: [] });
    if (saved.at && Array.isArray(saved.items)) {
      this.calendarSyncedAt = saved.at;
      this.calendarItems = saved.items;
    }
  }

  requestCalendarRefresh(client: CloudPhoneClient): boolean {
    if (this.isPrivacyOn() || !client.calendarReadable) return false;
    const id = crypto.randomBytes(12).toString("hex");
    this.pendingCalIds.set(client.id, id);
    return client.send({ type: "calendar_query", id });
  }

  ingest(client: CloudPhoneClient, m: PhoneToBrain, now = Date.now()): Record<string, unknown> | null {
    if (this.isPrivacyOn()) return null;
    switch (m.type) {
      case "where": {
        const norm = { ...m, atMs: client.toLocalTime(Number(m.atMs) || now) };
        acceptPhoneFix(norm);
        this.cachedByType.set("where", norm as unknown as Record<string, unknown>);
        return norm as unknown as Record<string, unknown>;
      }
      case "usage": {
        const at = client.toLocalTime(Number(m.at) || now);
        this.usage = {
          screenOn: m.screenOn === true,
          app: m.screenOn === true ? String(m.app ?? "").trim().slice(0, 40) : "",
          at,
        };
        const norm = { type: "usage", screenOn: this.usage.screenOn, app: this.usage.app, at };
        this.cachedByType.set("usage", norm);
        return norm;
      }
      case "steps": {
        const norm = { ...m, atMs: client.toLocalTime(Number(m.atMs) || now), sinceMs: client.toLocalTime(Number(m.sinceMs) || now) };
        handlePhoneSteps(norm, now);
        this.cachedByType.set("steps", norm as unknown as Record<string, unknown>);
        return norm as unknown as Record<string, unknown>;
      }
      case "bluetooth": {
        const norm = { ...m, at: client.toLocalTime(Number(m.at) || now) };
        handlePhoneBluetooth(norm, now);
        this.cachedByType.set("bluetooth", norm as unknown as Record<string, unknown>);
        return norm as unknown as Record<string, unknown>;
      }
      case "health": {
        const norm = {
          ...m,
          at: client.toLocalTime(Number(m.at) || now),
          ...(Array.isArray(m.sleep)
            ? {
                sleep: m.sleep.map((seg) => ({
                  startMs: client.toLocalTime(Number(seg.startMs)),
                  endMs: client.toLocalTime(Number(seg.endMs)),
                  ...(seg.source ? { source: seg.source } : {}),
                })),
              }
            : {}),
          ...(m.heartRate ? { heartRate: { bpm: m.heartRate.bpm, atMs: client.toLocalTime(Number(m.heartRate.atMs) || now) } } : {}),
          ...(m.hrv ? { hrv: { ...m.hrv, atMs: client.toLocalTime(Number(m.hrv.atMs) || now) } } : {}),
          ...(typeof m.ambientLuxAt === "number" ? { ambientLuxAt: client.toLocalTime(m.ambientLuxAt) } : {}),
          ...(typeof m.lastWristTiltAt === "number" ? { lastWristTiltAt: client.toLocalTime(m.lastWristTiltAt) } : {}),
          ...(typeof m.lastSigMotionAt === "number" ? { lastSigMotionAt: client.toLocalTime(m.lastSigMotionAt) } : {}),
        };
        handlePhoneHealth(norm, now);
        const srcKey = String(m.source ?? client.id ?? "default").trim().slice(0, 32) || "default";
        this.cachedByType.set(`health:${srcKey}`, norm as unknown as Record<string, unknown>);
        return norm as unknown as Record<string, unknown>;
      }
      case "app_time": {
        const rec = m as unknown as Record<string, unknown>;
        this.cachedByType.set("app_time", rec);
        return rec;
      }
      case "calendar_changed":
        this.requestCalendarRefresh(client);
        return m as unknown as Record<string, unknown>;
      case "calendar_result": {
        const expected = this.pendingCalIds.get(client.id);
        if (!expected || m.id !== expected) {
          return m as unknown as Record<string, unknown>;
        }
        this.pendingCalIds.delete(client.id);
        if (m.status === "off" || m.status === "permission") {
          this.calendarItems = [];
          this.calendarSyncedAt = 0;
          this.store.setJsonKv("cloud_phone_calendar", { at: 0, items: [] }, now);
          return m as unknown as Record<string, unknown>;
        }
        if (m.status !== "ok" || !Array.isArray(m.items)) return m as unknown as Record<string, unknown>;
        const clean: PhoneCalendarItem[] = [];
        for (const it of m.items.slice(0, 50)) {
          if (!it || typeof it.id !== "string" || !Number.isFinite(it.start) || !Number.isFinite(it.end) || it.end < it.start) continue;
          clean.push({
            id: it.id,
            title: filterSecrets(String(it.title ?? "")).replace(/\s+/g, " ").trim().slice(0, 120) || "（无标题）",
            start: it.start,
            end: it.end,
            allDay: it.allDay === true,
          });
        }
        clean.sort((a, b) => a.start - b.start);
        this.calendarItems = clean;
        this.calendarSyncedAt = now;
        this.store.setJsonKv("cloud_phone_calendar", { at: now, items: clean }, now);
        return m as unknown as Record<string, unknown>;
      }
      case "parcel_screen": {
        const at = client.toLocalTime(Number(m.at) || now);
        const rec = { ...m, at } as unknown as Record<string, unknown>;
        this.cachedByType.set("parcel_screen", rec);
        return rec;
      }
      case "notification": {
        const pkg = String(m.pkg ?? "").trim();
        const at = client.toLocalTime(Number(m.at) || now);
        if (String(m.title ?? "").trim() === "[PARCEL_SCREEN]") {
          const rec = { ...m, at } as unknown as Record<string, unknown>;
          this.cachedByType.set("parcel_screen_notify", rec);
          return rec;
        }
        if (CLOUD_WORK_NOTIFY_PKG.test(pkg)) {
          if (at >= this.lastWorkNotifyAt) this.lastWorkNotifyAt = at;
          return { ...m, at } as unknown as Record<string, unknown>;
        }
        if (DEFAULT_SKIP_NOTIFY_PKG.test(pkg)) return null;
        const raw = `${m.title ? `${m.title}：` : ""}${m.text ?? ""}`.trim();
        if (!raw || looksLikeOtpNotice(raw)) return null;
        const safe = filterSecrets(raw).replace(/\s+/g, " ").trim().slice(0, 200);
        if (!safe) return null;
        const app = String(m.app || pkg || "手机通知").slice(0, 32);
        const id = `notify:${crypto.createHash("sha1").update(`${pkg}|${safe}|${Math.floor(at / 60_000)}`).digest("hex").slice(0, 16)}`;
        this.store.upsertMemory({
          id,
          kind: "notification",
          title: app,
          content: safe,
          importance: 0.4,
          atMs: at,
          source: `手机通知·${app}`,
        });
        return { ...m, at } as unknown as Record<string, unknown>;
      }
      default:
        return null;
    }
  }

  offlineShotWorkBlockReason(shotAt: number): string | null {
    const fgFresh = this.usage.screenOn && !!this.usage.app && Math.abs(shotAt - this.usage.at) <= 30_000;
    if (fgFresh && CLOUD_WORK_APP_NAME_RE.test(this.usage.app)) {
      return "办公应用截屏仅在本机查看，已留待电脑开机";
    }
    if (this.lastWorkNotifyAt > 0) {
      const delta = shotAt - this.lastWorkNotifyAt;
      if (delta >= -30_000 && delta <= WORK_SHOT_GUARD_MS) {
        const fgExplicitOther = this.usage.screenOn && !!this.usage.app
          && Math.abs(shotAt - this.usage.at) <= 60_000
          && !CLOUD_WORK_APP_NAME_RE.test(this.usage.app);
        if (!fgExplicitOther) {
          return "办公通知后 5 分钟内截屏仅在本机查看，已留待电脑开机";
        }
      }
    }
    return null;
  }

  cachedEvents(): Record<string, unknown>[] {
    if (this.isPrivacyOn()) return [];
    return [...this.cachedByType.values()];
  }

  getCalendarItems(now = Date.now()): PhoneCalendarItem[] {
    if (this.isPrivacyOn()) return [];
    if (!this.calendarSyncedAt || now - this.calendarSyncedAt > CALENDAR_FRESH_MS) return [];
    return this.calendarItems.filter((e) => e.end >= now - 5 * 60_000);
  }

  getWherePlace(now = Date.now()): string {
    if (this.isPrivacyOn()) return "";
    const w = currentWhere(now);
    return bestPlaceLabelForFix(w);
  }

  describePerception(now = Date.now()): string {
    if (this.isPrivacyOn()) return "";
    const parts: string[] = [];
    const w = currentWhere(now);
    const place = bestPlaceLabelForFix(w);
    if (place) parts.push(`位置：${place}`);
    if (this.usage.at && now - this.usage.at <= 6 * 60_000 && this.usage.screenOn) {
      parts.push(this.usage.app ? `正在用手机（${this.usage.app}）` : "手机亮屏");
    }
    const st = phoneStepsView(now);
    if (st.today >= 500) parts.push(`今日计步约 ${Math.round(st.today / 100) * 100} 步${st.motion ? `（${st.motion}）` : ""}`);
    const bt = phoneBluetoothView(now, false);
    if (bt.fresh) {
      const btTags = [bt.audioPrivate ? "戴着耳机" : "", bt.carConnected ? "连着车机" : "", bt.wearableConnected ? "连着手环/手表" : ""].filter(Boolean);
      if (btTags.length) parts.push(`蓝牙：${btTags.join("、")}`);
    }
    const hLine = healthContextLine(now, "心率 压力 睡眠 腕温 血氧 电量", false);
    if (hLine) parts.push(`健康：${hLine}`);
    return parts.join("；");
  }

  describeTodayAgenda(now = Date.now()): string {
    if (this.isPrivacyOn()) return "";
    const today = appDayKey(now);
    const wd = appParts(now).weekday;
    const weekday = wd === 0 ? 7 : wd;
    const lines: string[] = [];

    const tt = this.store.getJsonKv<{ course?: string; weekday?: number; start?: string; end?: string; place?: string }[]>("timetable", []);
    for (const c of tt) {
      if (Number(c.weekday) === weekday && c.course) {
        lines.push(`课表 ${c.start ?? ""}–${c.end ?? ""} ${c.course}${c.place ? `（${c.place}）` : ""}`);
      }
    }
    for (const ev of this.getCalendarItems(now)) {
      if (appDayKey(ev.start) !== today) continue;
      lines.push(ev.allDay ? `日历 全天 ${ev.title}` : `日历 ${appHm(ev.start)} ${ev.title}`);
    }
    return lines.slice(0, 10).join("\n");
  }
}
