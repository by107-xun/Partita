import fs from "node:fs";
import type { CloudTodoRecord, CloudWorkJobRecord, EdgeSyncPushPayload } from "../../shared/cloudProtocol";
import { phoneImageCloud } from "../localImage";
import { memoryDb } from "../memory";
import { dataPath } from "../paths";
import { peopleDb } from "../people";
import { personaForPrompt } from "../persona";
import { handlePhoneBluetooth } from "../devices/bluetooth";
import { handlePhoneHealth } from "../devices/health";
import { recordLiveBluetooth, recordLiveHealth, recordLiveSteps } from "../devices/activityTimeline";
import { markDeliveryReceipt } from "../devices/outbox";
import { handleAmbientCameraFrame, setPhoneAmbientPreview, triggerRemoteSnapFromWatch } from "../cameraAmbient";
import { setManualMeeting } from "../attention/scene";
import { calendarEdited, finishCalendarRequest } from "../phone/calendar";
import { finishCalendarWriteRequest } from "../phone/calendarWrite";
import { handlePhoneCameraLook } from "../phone/cameraLook";
import { lastArrived } from "../phone/inbox";
import { handlePhoneNotification } from "../phone/notifications";
import { handleParcelScreenEvent, isParcelScreenMarkerTitle } from "../phone/parcelScreen";
import { phoneById, relayConf } from "../phone/pairing";
import { hydrateCloudPhoneSession, sendRelayControl, setEdgeCloudHooks } from "../phone/relayLink";
import { livePhoneSessions } from "../phone/session";
import { handlePhoneSteps, refreshMotionEvidence } from "../phone/steps";
import { handlePhoneUsage } from "../phone/usage";
import { handleIncomingPhoneWhere } from "../phone/whereProcess";
import { formatCloudParcelMemoryLine } from "../parcels/query";
import { listParcels, listParcelStations, onParcelChanged } from "../parcels/store";
import { privacyOn, setPrivacy } from "../privacy";
import { savePhoneAppDay } from "../screentime";
import { cameraAutoModeNow } from "../vision";
import { timetable } from "../schedule/store";
import { progressFor } from "../goals/eventTracking";
import { addTodo, closeTodo, listTodos, onScheduleChange, onTodoAdded, onTodoClosed, onTodoReopened, todoBySyncUuid } from "../todos";
import { getAppTimeZone, getTimezoneState, markDeviceTimezoneOffline, onTimezoneChanged, reportDeviceTimezone } from "../timezone";
import { PcEdgeBridge, setActiveEdgeBridge } from "./bridge";

interface EdgeStateFile {
  cloudToLocalTodo: Record<string, number>;
  localReopenedAt: Record<string, number>;
}

const REOPEN_KEEP_MS = 14 * 86_400_000;
let stateOverride: string | null = null;
const statePath = () => stateOverride ?? dataPath("edge-state.json");
export function _setEdgeStateFileForTest(p: string | null): void { stateOverride = p; }

function loadEdgeState(): EdgeStateFile {
  try {
    const j = JSON.parse(fs.readFileSync(statePath(), "utf8")) as Partial<EdgeStateFile>;
    return {
      cloudToLocalTodo: j?.cloudToLocalTodo && typeof j.cloudToLocalTodo === "object" ? j.cloudToLocalTodo : {},
      localReopenedAt: j?.localReopenedAt && typeof j.localReopenedAt === "object" ? j.localReopenedAt : {},
    };
  } catch {
    return { cloudToLocalTodo: {}, localReopenedAt: {} };
  }
}

export function recordLocalTodoReopened(localId: number, atMs = Date.now()): void {
  const st = loadEdgeState();
  const prev = Number(st.localReopenedAt[String(localId)]) || 0;
  st.localReopenedAt[String(localId)] = Math.max(atMs, prev + 1);
  for (const [k, ts] of Object.entries(st.localReopenedAt)) {
    if (!Number.isFinite(ts) || atMs - ts > REOPEN_KEEP_MS) delete st.localReopenedAt[k];
  }
  saveEdgeState(st);
}

function saveEdgeState(s: EdgeStateFile): void {
  const p = statePath();
  try {
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch {  }
}

export function collectLocalEdgePush(): EdgeSyncPushPayload {
  const st = loadEdgeState();
  const todos = listTodos(120)
    .filter((t) => !String(t.originNote ?? "").includes("仅本机"))
    .map((t) => {
      const createdMs = Date.parse(t.createdAt) || Date.now();
      const closedMs = t.closedAt ? (Date.parse(t.closedAt) || 0) : 0;
      const reopenedMs = Number(st.localReopenedAt[String(t.id)]) || 0;
      const updatedAt = t.state === "open"
        ? Math.max(createdMs, reopenedMs)
        : Math.max(createdMs, closedMs);
      return {
        id: t.syncUuid ? `todo_u_${t.syncUuid}` : `pc_todo_${t.id}`,
        externalKey: t.syncUuid ? `uuid:${t.syncUuid}` : `pc:todo:${t.id}`,
        what: t.what,
        dueAt: t.dueAt || "",
        discharge: t.discharge === "at_time" ? ("at_time" as const) : ("anytime" as const),
        leadMin: t.leadMin ?? 15,
        state: t.state === "done" ? ("done" as const) : t.state === "open" ? ("open" as const) : ("dropped" as const),
        source: t.origin || "pc",
        holdUntil: t.state === "open" ? progressFor(t)?.holdUntil ?? 0 : 0,
        ...(t.remindedAt ? { remindedAt: Date.parse(t.remindedAt) || undefined } : {}),
        createdAt: createdMs,
        updatedAt,
      };
    });

  const memories: NonNullable<EdgeSyncPushPayload["memories"]> = [];
  try {
    const mdb = memoryDb();
    if (mdb) {
      const rows = mdb.prepare(
        "SELECT id, category, content, updated_at FROM profile WHERE COALESCE(superseded_by, 0) = 0 ORDER BY updated_at DESC LIMIT 40",
      ).all() as { id: number; category: string; content: string; updated_at: string }[];
      for (const r of rows) {
        if (!r.content?.trim()) continue;
        memories.push({
          id: `profile:${r.id}`,
          kind: "profile",
          title: r.category || "画像",
          content: r.content.trim().slice(0, 200),
          importance: 0.9,
          atMs: Date.parse(r.updated_at) || Date.now(),
          source: "pc_profile",
        });
      }
    }
  } catch {  }

  try {
    const pdb = peopleDb();
    if (pdb) {
      const rows = pdb.prepare(
        `SELECT p.id, p.label, p.last_heard_at, p.encounter_count,
                (SELECT GROUP_CONCAT(DISTINCT r.kind) FROM relations r WHERE r.a_id = p.id) AS rel_kinds
           FROM people p
          WHERE p.is_owner = 0 AND TRIM(p.label) != ''
          ORDER BY p.last_heard_at DESC LIMIT 50`,
      ).all() as { id: number; label: string; last_heard_at: string | null; encounter_count: number; rel_kinds: string | null }[];
      for (const r of rows) {
        const relParts: string[] = [];
        const kinds = new Set((r.rel_kinds ?? "").split(",").filter(Boolean));
        if (kinds.has("private_chat")) relParts.push("有微信私聊");
        if (kinds.has("in_group")) relParts.push("同群认识");
        if (r.encounter_count > 0) relParts.push(`见过/听过 ${r.encounter_count} 次`);
        const desc = relParts.join("；");
        if (!desc) continue;
        memories.push({
          id: `person:${r.id}`,
          kind: "person_card",
          title: r.label.trim().slice(0, 32),
          content: desc,
          importance: 0.6,
          atMs: r.last_heard_at ? (Date.parse(r.last_heard_at) || Date.now()) : Date.now(),
          source: "pc_people",
        });
      }
    }
  } catch {  }

  let tt: unknown[] = [];
  try { tt = timetable(); } catch {  }

  let persona = "";
  try { persona = personaForPrompt("桌宠").slice(0, 2500); } catch {  }

  let parcels: NonNullable<EdgeSyncPushPayload["parcels"]> = [];
  let parcelStations: NonNullable<EdgeSyncPushPayload["parcelStations"]> = [];
  if (!privacyOn()) {
    try {
      const nowMs = Date.now();
      const allParcels = listParcels(nowMs);
      const relevant = allParcels
        .filter((p) => p.status !== "picked_up" || nowMs - (p.pickedUpAt ?? p.updatedAt) <= 7 * 86_400_000)
        .slice(0, 40);
      parcels = relevant.map((p) => ({
        id: p.id,
        ...(p.trackingNo ? { trackingNo: p.trackingNo } : {}),
        ...(p.carrier ? { carrier: p.carrier } : {}),
        ...(p.itemSummary ? { itemSummary: p.itemSummary } : {}),
        ...(p.pickupCode ? { pickupCode: p.pickupCode } : {}),
        ...(p.station ? { station: p.station } : {}),
        status: p.status,
        ...(p.lastTrace ? { lastTrace: p.lastTrace.slice(0, 120) } : {}),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        ...(p.arrivedAt ? { arrivedAt: p.arrivedAt } : {}),
        ...(p.pickedUpAt ? { pickedUpAt: p.pickedUpAt } : {}),
      }));
      parcelStations = listParcelStations().slice(0, 30);
      memories.push({
        id: "parcel:ledger",
        kind: "episode",
        title: "快递取件码实时台账",
        content: formatCloudParcelMemoryLine(allParcels, nowMs),
        importance: 0.95,
        atMs: nowMs,
        source: "pc_parcels",
      });
    } catch {  }
  }

  return {
    todos,
    memories,
    persona,
    timetable: tt,
    privacy: privacyOn(),
    cloudImageEnabled: phoneImageCloud(),
    cameraAutoMode: cameraAutoModeNow(),
    effectiveTz: getAppTimeZone(),
    tzMode: getTimezoneState().mode,
    ...(privacyOn() ? {} : { parcels, parcelStations }),
  };
}

export function applyCloudTodosToLocal(cloudTodos: readonly CloudTodoRecord[]): { added: number; closed: number } {
  const st = loadEdgeState();
  const localById = new Map(listTodos(300).map((t) => [t.id, t]));
  let added = 0;
  let closed = 0;
  let dirty = false;

  for (const ct of cloudTodos) {
    const uuidMatch = ct.externalKey ? /^uuid:([A-Za-z0-9-]{8,64})$/.exec(ct.externalKey) : null;
    if (uuidMatch) {
      const syncUuid = uuidMatch[1];
      const local = todoBySyncUuid(syncUuid);
      if (local) {
        if (local.state === "open" && (ct.state === "done" || ct.state === "dropped")) {
          const reopenedMs = Number(st.localReopenedAt[String(local.id)]) || 0;
          const cloudUpdatedAt = Number(ct.updatedAt) || 0;
          if (reopenedMs > 0 && cloudUpdatedAt <= reopenedMs) continue;
          closeTodo(local.id, ct.state === "done" ? "done" : "dropped", "跨设备同步标为已了结");
          closed++;
        }
        continue;
      }
      if (ct.state !== "open") continue;
      const newId = addTodo({
        what: ct.what,
        origin: "told",
        discharge: ct.discharge === "at_time" && ct.dueAt ? "at_time" : "on_say_done",
        ...(ct.dueAt ? { dueAt: ct.dueAt } : {}),
        originNote: `跨设备同步（${ct.source || "另一台设备"}）`,
        leadMin: ct.leadMin,
        syncUuid,
      });
      if (newId > 0) {
        st.cloudToLocalTodo[ct.id] = newId;
        dirty = true;
        added++;
      }
      continue;
    }

    const pcMatch = ct.externalKey ? /^pc:todo:(\d+)$/.exec(ct.externalKey) : null;
    if (pcMatch) {
      const localId = Number(pcMatch[1]);
      const local = localById.get(localId);
      if (local && local.state === "open" && (ct.state === "done" || ct.state === "dropped")) {
        const reopenedMs = Number(st.localReopenedAt[String(localId)]) || 0;
        const cloudUpdatedAt = Number(ct.updatedAt) || 0;
        if (reopenedMs > 0 && cloudUpdatedAt <= reopenedMs) continue;
        closeTodo(localId, ct.state === "done" ? "done" : "dropped", "在手机云端核心标为已了结");
        closed++;
      }
      continue;
    }

    const mappedId = st.cloudToLocalTodo[ct.id];
    if (mappedId) {
      const local = localById.get(mappedId);
      if (local && local.state === "open" && (ct.state === "done" || ct.state === "dropped")) {
        const reopenedMs = Number(st.localReopenedAt[String(mappedId)]) || 0;
        const cloudUpdatedAt = Number(ct.updatedAt) || 0;
        if (reopenedMs > 0 && cloudUpdatedAt <= reopenedMs) continue;
        closeTodo(mappedId, ct.state === "done" ? "done" : "dropped", "云端待办已结");
        closed++;
      }
      continue;
    }
    if (ct.state !== "open") continue;

    const normWhat = ct.what.replace(/\s+/g, "").toLowerCase();
    const existing = [...localById.values()].find(
      (t) => t.state === "open" && t.what.replace(/\s+/g, "").toLowerCase() === normWhat,
    );
    if (existing) {
      st.cloudToLocalTodo[ct.id] = existing.id;
      dirty = true;
      continue;
    }

    const newId = addTodo({
      what: ct.what,
      origin: "told",
      discharge: ct.discharge === "at_time" && ct.dueAt ? "at_time" : "on_say_done",
      ...(ct.dueAt ? { dueAt: ct.dueAt } : {}),
      originNote: `同步自云端核心（${ct.source || "手机"}）`,
      leadMin: ct.leadMin,
    });
    if (newId > 0) {
      st.cloudToLocalTodo[ct.id] = newId;
      dirty = true;
      added++;
    }
  }

  if (dirty) saveEdgeState(st);
  return { added, closed };
}

let started = false;
let workExecutor: ((job: CloudWorkJobRecord) => Promise<{ ok: boolean; summary: string }>) | null = null;

export function setEdgeWorkExecutor(fn: ((job: CloudWorkJobRecord) => Promise<{ ok: boolean; summary: string }>) | null): void {
  workExecutor = fn;
}

export function startPcEdge(): PcEdgeBridge {
  if (started) {
    return edgeInstance!;
  }
  started = true;
  const bridge = new PcEdgeBridge({
    sendControl: (m) => sendRelayControl(m),
    collectLocalPush: () => collectLocalEdgePush(),
    applyCloudTodos: (todos) => {
      const r = applyCloudTodosToLocal(todos);
      if (r.added || r.closed) console.log(`[PC边缘] 从云端同步待办：新增 ${r.added} 条、关单 ${r.closed} 条`);
    },
    executeWorkJob: async (job) => {
      if (workExecutor) return workExecutor(job);
      const id = addTodo({
        what: `【手机交代的电脑活】${job.title}`,
        origin: "told",
        discharge: "on_say_done",
        originNote: job.instruction.slice(0, 200),
      });
      return {
        ok: id > 0,
        summary: id > 0 ? `已转入本机待办 #${id}，请在桌面待办页点「让它先做」确认开工` : "未能写入本机待办",
      };
    },
    onCloudPrivacy: (on) => { setPrivacy(on); },
    onCloudPhonesOnline: (phones) => {
      const now = Date.now();
      const nextIds = new Set<string>();
      for (const p of phones) {
        nextIds.add(p.id);
        hydrateCloudPhoneSession(p);
        if (p.tz) {
          reportDeviceTimezone({
            id: p.id,
            kind: cloudDeviceKind(p.id, p.kind),
            name: p.name || phoneById(p.id)?.name || "手机",
            tz: p.tz,
            tzOffsetMin: p.tzOffsetMin,
            online: true,
          }, now);
        }
      }
      for (const prevId of lastCloudPhoneIds) {
        if (!nextIds.has(prevId)) markDeviceTimezoneOffline(prevId, now);
      }
      lastCloudPhoneIds = nextIds;
    },
    onCloudPhoneEvent: (phoneId, phoneName, raw) => {
      const t = String(raw.type ?? "");
      const now = Date.now();
      const findSession = () => livePhoneSessions().find((s) => !s.closed && s.phone.id === phoneId);
      switch (t) {
        case "where": lastArrived.where = now; handleIncomingPhoneWhere(raw as never, now); break;
        case "usage": lastArrived.usage = now; handlePhoneUsage(raw as never); break;
        case "steps": lastArrived.steps = now; handlePhoneSteps(raw as never); recordLiveSteps(Number(raw.delta) || 0, Number(raw.sinceMs) || now, Number(raw.atMs) || now, raw.source === "watch" ? "watch" : "phone", now); break;
        case "bluetooth": {
          lastArrived.bluetooth = now;
          const st = handlePhoneBluetooth(raw as never);
          if (st) recordLiveBluetooth(st.devices, st.audioPrivate, st.at, now);
          break;
        }
        case "health": lastArrived.health = now; if (handlePhoneHealth(raw as never)) { recordLiveHealth(raw as never, typeof raw.source === "string" && /watch/i.test(raw.source) ? "watch" : "phone", now); refreshMotionEvidence(); } break;
        case "calendar_changed": {
          const s = findSession();
          if (s) calendarEdited(s);
          break;
        }
        case "calendar_result": {
          const s = findSession();
          if (s) finishCalendarRequest(s, raw as never, now);
          break;
        }
        case "calendar_write_result": {
          const s = findSession();
          if (s) finishCalendarWriteRequest(s, raw as never);
          break;
        }
        case "parcel_screen":
          lastArrived.notification = now;
          handleParcelScreenEvent(raw as never);
          break;
        case "notification":
          lastArrived.notification = now;
          if (isParcelScreenMarkerTitle(raw.title)) {
            handleParcelScreenEvent(raw as never);
          } else {
            handlePhoneNotification(raw as never);
          }
          break;
        case "app_time":
          lastArrived.app_time = now;
          for (const d of Array.isArray(raw.days) ? raw.days : []) savePhoneAppDay(d as never);
          break;
        case "notice_shown":
          markDeliveryReceipt(String(raw.id ?? ""), String(raw.seen ?? ""), Number(raw.at) || now);
          break;
        case "camera_look": {
          const b64 = typeof raw.dataB64 === "string" ? raw.dataB64 : "";
          const data = b64 ? Buffer.from(b64, "base64") : Buffer.alloc(0);
          void handlePhoneCameraLook(
            {
              mime: typeof raw.mime === "string" ? raw.mime : "image/jpeg",
              data,
              prompt: typeof raw.prompt === "string" ? raw.prompt : "",
              viaLabel: "经云端协同",
            },
            (text) => { bridge.sendPhoneReply(phoneId, text); },
          );
          break;
        }
        case "camera_ambient_state": {
          const scene = raw.scene === "classroom" || raw.scene === "outing" || raw.scene === "social" || raw.scene === "desk" ? raw.scene : "auto";
          setPhoneAmbientPreview(phoneId, raw.active === true, scene, now);
          break;
        }
        case "camera_ambient_frame": {
          const b64 = typeof raw.dataB64 === "string" ? raw.dataB64 : "";
          if (!b64) break;
          const mime = typeof raw.mime === "string" && /^image\/(jpeg|jpg|png|webp)$/i.test(raw.mime) ? raw.mime.replace(/jpg/i, "jpeg") : "image/jpeg";
          const scene = raw.scene === "classroom" || raw.scene === "outing" || raw.scene === "social" || raw.scene === "desk" ? raw.scene : "auto";
          const trigger = raw.trigger === "slide_flip" || raw.trigger === "gaze_dwell" || raw.trigger === "speech_cue" || raw.trigger === "command" || raw.trigger === "periodic_check"
            ? raw.trigger
            : "gaze_dwell";
          const sensorSource = raw.sensorSource === "phone_imu" || raw.sensorSource === "glasses_head_imu" ? raw.sensorSource : "phone_imu";
          void handleAmbientCameraFrame({
            imageDataUrl: `data:${mime};base64,${b64}`,
            via: "phone",
            phoneId,
            sourceLabel: "手机眼镜预演（经云端协同）",
            trigger,
            scene,
            cueText: typeof raw.cueText === "string" ? raw.cueText : undefined,
            mandatory: raw.mandatory === true,
            sensorSource,
          });
          break;
        }
        case "watch_remote_snap": {
          const scene = raw.scene === "classroom" || raw.scene === "outing" || raw.scene === "social" || raw.scene === "desk" ? raw.scene : "auto";
          const r = triggerRemoteSnapFromWatch(scene, now);
          const s = findSession();
          if (s) s.send({ type: "answer_result", ok: r.ok, text: r.message });
          else if (!r.ok) bridge.sendPhoneReply(phoneId, r.message);
          break;
        }
        case "watch_meeting": {
          const on = raw.on === true;
          setManualMeeting(on, "手表标记", now);
          const s = findSession();
          if (s) {
            s.send({
              type: "answer_result",
              ok: true,
              text: on ? "已进入线下「开会」状态，散会后会自动在本机整理纪要与待办" : "已标记散会，几分钟内自动整理本场会议纪要与待办",
            });
          }
          break;
        }
        case "tz_update": {
          if (typeof raw.tz === "string" && raw.tz.trim()) {
            reportDeviceTimezone({
              id: phoneId,
              kind: cloudDeviceKind(phoneId, raw.deviceKind),
              name: phoneName || phoneById(phoneId)?.name || "手机",
              tz: raw.tz.trim(),
              tzOffsetMin: typeof raw.tzOffsetMin === "number" ? raw.tzOffsetMin : undefined,
              online: true,
            }, now);
          }
          break;
        }
      }
    },
    cloudUrl: () => relayConf()?.url ?? "",
  });
  edgeInstance = bridge;
  setActiveEdgeBridge(bridge);
  setEdgeCloudHooks({
    up: () => bridge.onTransportUp(),
    down: () => {
      const now = Date.now();
      for (const id of lastCloudPhoneIds) markDeviceTimezoneOffline(id, now);
      lastCloudPhoneIds.clear();
      bridge.onTransportDown();
    },
    msg: (m) => bridge.handleCloudMessage(m),
  });
  let lastPushedTz = `${getAppTimeZone()}|${getTimezoneState().mode}`;
  onTimezoneChanged((view) => {
    const key = `${view.effectiveTz}|${view.mode}`;
    if (key === lastPushedTz) return;
    if (bridge.pushTimezone(view.effectiveTz, view.mode)) lastPushedTz = key;
  });
  onScheduleChange(() => { bridge.pushTodoSnapshot(); });
  onTodoAdded(() => { bridge.pushLocalSnapshot(); });
  onTodoClosed(() => { bridge.pushLocalSnapshot(); });
  onTodoReopened(({ id, prevClosedAt, at }) => {
    recordLocalTodoReopened(id, Math.max(at, prevClosedAt + 1000));
    bridge.pushLocalSnapshot();
  });
  let parcelSyncTimer: ReturnType<typeof setTimeout> | null = null;
  onParcelChanged(() => {
    if (parcelSyncTimer) clearTimeout(parcelSyncTimer);
    parcelSyncTimer = setTimeout(() => {
      parcelSyncTimer = null;
      bridge.pushLocalSnapshot();
    }, 800);
    parcelSyncTimer.unref?.();
  });
  return bridge;
}

let lastCloudPhoneIds = new Set<string>();

export function cloudDeviceKind(id: string, raw: unknown): "phone" | "watch" {
  if (raw === "watch") return "watch";
  return phoneById(id)?.kind === "watch" ? "watch" : "phone";
}
let edgeInstance: PcEdgeBridge | null = null;
export function runningEdge(): PcEdgeBridge | null { return edgeInstance; }
