import { allowedOrigin, checkAccess, isLoopback } from "../../access";
import { privacyOn } from "../../privacy";
import { buildDeterministicCapabilityProfile, describeCapabilityProfileForVoice, getDeviceCapabilityProfile, profileSmartDeviceCapabilities, saveDeviceCapabilityProfile } from "../capabilityProfiler";
import { clearDeskQrOverlay } from "../deskControl";
import { formatEnvStateLine, getEnvironmentState, noteCameraAmbientLuma, PRESET_DEVICE_AREAS } from "../envState";
import { abortUniversalIntegrationFlow, FEATURED_INTEGRATIONS, getActiveUniversalFlow, getUniversalFlowQrPng, listHaAvailableHandlers, listHaConfiguredEntries, startUniversalIntegrationFlow, submitUniversalIntegrationStep } from "../haIntegrationFlow";
import { closePrimaryScreenQrWindow } from "../pcDeck";
import { discoverHabitProposals, getManualOverrideRemainingMin, listRecentHabitEvents, markHabitProposalDismissed, markHabitProposalPromoted } from "../smartHabits";
import { buildSceneFromHabitProposal, compileNaturalScene, compileNaturalScenes, computeEffectiveSceneCooldown, deleteSmartScene, describeSceneAction, diagnoseSceneConditions, listSmartScenes, resolveSceneActions, sanitizeSceneInput, setSmartSceneEnabled, upsertSmartScene, upsertSmartSceneSmart } from "../smartScenes";
import type http from "node:http";
import { activeClient, adoptSmartDevice, buildDeviceLiveView, discoverSmartDevices, formatSmartHomeUserNotice, getPendingSmartHomeOffer, getSmartHomeHubConfig, ignoreSmartDevice, isLocalHubUrl, loadStore, removeAdoptedSmartDevice, renameAdoptedSmartDevice, resolveAdoptedDeviceArea, setSmartHomeHubConfig, updateSmartDeviceArea, updateSmartDeviceFaceRecognition, updateSmartDevicePurpose } from "./haClient";
import { detectLocalHubEnvironment, ensureLocalHomeAssistantRunning, getLocalHubInstallState, isLoopbackHubUrl, startLocalHubInstall } from "./hubSupervisor";
import { actSmartDeviceStructured, buildLiveDeviceSnapshots, handleOfflinePresenceProbe, probeSmartCameraFace, runBatchControls } from "./runtimeWatcher";
import { MAX_HTTP_BODY_BYTES, lastCameraDeviceProbeDiag, sh } from "./state";
import type { HaEntityState } from "./types";
import { commitAndApplyCompiledScenes, handleSmartHomeUtterance, makeLocalHaFlowAdapter, renderPrimaryQrPopupHtml, syncFlowQrToDesk } from "./utterance";
import { bootstrapLocalHomeAssistant, checkXiaomiIntegrationConfigured, completeXiaomiHomeAuth, startXiaomiHomeAuth } from "./xiaomiOAuth";

function sendJson(res: http.ServerResponse, status: number, body: unknown, origin?: string): void {
  res.statusCode = status;
  if (origin && allowedOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > MAX_HTTP_BODY_BYTES) { req.destroy(); reject(new Error("请求体过大")); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const s = Buffer.concat(chunks).toString("utf8").trim();
        resolve(s ? (JSON.parse(s) as Record<string, unknown>) : {});
      } catch { reject(new Error("非法 JSON")); }
    });
    req.on("error", reject);
  });
}

export async function handleSmartHomeHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  now = Date.now(),
): Promise<boolean> {
  const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
  if (!pathname.startsWith("/api/smarthome/")) return false;

  const remote = req.socket?.remoteAddress;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (!isLoopback(remote) || !allowedOrigin(origin)) {
    sendJson(res, 403, { ok: false, error: "仅允许本机回环访问智能家居接口" });
    return true;
  }
  const gate = checkAccess({ remoteAddress: remote, origin, url: req.url, door: "http" });
  if (!gate.ok) {
    sendJson(res, 403, { ok: false, error: gate.why });
    return true;
  }

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    if (origin && allowedOrigin(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }
    res.end();
    return true;
  }

  if (req.method === "GET" && pathname === "/api/smarthome/status") {
    const cfg = getSmartHomeHubConfig();
    const s = loadStore();
    const env = isLoopbackHubUrl(cfg.url)
      ? await detectLocalHubEnvironment(cfg.url)
      : { supported: false, wslAvailable: false, wslDistro: "", haInstalled: false, haRunning: false, xiaomiComponentInstalled: false };
    const xiaomiConfigured = cfg.tokenSet ? await checkXiaomiIntegrationConfigured(cfg.url, cfg.token) : false;
    const statesById = new Map<string, HaEntityState>();
    if (cfg.tokenSet && s.adopted.length > 0) {
      try {
        const allStates = await activeClient().listStates();
        for (const st of allStates) statesById.set(st.entity_id, st);
      } catch {  }
    }
    const adoptedWithLive = s.adopted.map((d) => ({
      ...d,
      area: resolveAdoptedDeviceArea(d),
      faceRecognitionEnabled: Boolean(d.faceRecognitionEnabled),
      cameraProbeDiag: lastCameraDeviceProbeDiag.get(d.deviceKey) ?? null,
      live: buildDeviceLiveView(d, statesById),
    }));
    sendJson(res, 200, {
      ok: true,
      hub: {
        url: cfg.url,
        tokenSet: cfg.tokenSet,
        local: isLocalHubUrl(cfg.url),
        xiaomiConfigured,
        managed: sh.managedHubChild !== null && !sh.managedHubChild.killed,
        runtimeState: env.haRunning ? "running" : sh.hubRuntimeState,
      },
      env,
      install: getLocalHubInstallState(),
      adopted: adoptedWithLive,
      presetAreas: [...PRESET_DEVICE_AREAS],
      ignoredCount: s.ignored.length,
      pendingDiscovery: getPendingSmartHomeOffer(now),
      activeXiaomiFlow: sh.activeXiaomiFlow && now - sh.activeXiaomiFlow.createdAt < 10 * 60_000 ? sh.activeXiaomiFlow : null,
    }, origin);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/smarthome/profiles") {
    const adopted = loadStore().adopted;
    const snapshots = await buildLiveDeviceSnapshots(adopted);
    const profiles = snapshots.map((snap) => {
      const existing = getDeviceCapabilityProfile(snap.deviceKey);
      if (existing) return { ...existing, voiceSummary: describeCapabilityProfileForVoice(existing) };
      const det = buildDeterministicCapabilityProfile(snap, now);
      saveDeviceCapabilityProfile(det);
      return { ...det, voiceSummary: describeCapabilityProfileForVoice(det) };
    });
    sendJson(res, 200, { ok: true, profiles }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/profiles/rebuild") {
    const body = await readJsonBody(req);
    const deviceKey = String(body.deviceKey ?? "").trim();
    const adopted = loadStore().adopted.filter((d) => !deviceKey || d.deviceKey === deviceKey);
    if (!adopted.length) {
      sendJson(res, 404, { ok: false, error: "未找到对应已接管设备" }, origin);
      return true;
    }
    const snapshots = await buildLiveDeviceSnapshots(adopted);
    const judge = sh.watcherJudge ?? (await import("../../llm").then((m) => m.judgeChat).catch(() => undefined));
    const rebuilt = [];
    for (const snap of snapshots) {
      const p = await profileSmartDeviceCapabilities(snap, judge, now);
      rebuilt.push({ ...p, voiceSummary: describeCapabilityProfileForVoice(p) });
    }
    sendJson(res, 200, { ok: true, profiles: rebuilt }, origin);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/smarthome/scenes") {
    const env = getEnvironmentState(now);
    const adopted = loadStore().adopted;
    const snapshots = await buildLiveDeviceSnapshots(adopted);
    const entityLabelById = new Map<string, string>();
    for (const d of snapshots) {
      for (const e of d.entities) {
        entityLabelById.set(e.entityId, e.friendlyName.replace(/^[^\s]+\s+/, "").trim() || e.friendlyName);
      }
    }
    const allScenes = listSmartScenes().map((s) => {
      const condDiag = diagnoseSceneConditions(s, env);
      let holdReason = "";
      if (s.enabled && s.triggerMode !== "phrase" && condDiag.length > 0 && condDiag.every((c) => c.met)) {
        const { effectiveCooldownMs } = computeEffectiveSceneCooldown(s, env);
        if (effectiveCooldownMs > 1000 && s.lastTriggeredAt && now - s.lastTriggeredAt < effectiveCooldownMs) {
          const leftMin = Math.max(1, Math.ceil((effectiveCooldownMs - (now - s.lastTriggeredAt)) / 60_000));
          holdReason = `冷却中（剩 ${leftMin} 分钟）`;
        } else {
          for (const a of s.actions) {
            const dev = adopted.find((d) => d.deviceKey === a.deviceKey);
            const eid = a.entityId || dev?.entityIds.find((id) => id.startsWith(`${a.domain}.`)) || "";
            const leftMin = eid ? getManualOverrideRemainingMin(eid, now) : 0;
            if (leftMin > 0) {
              holdReason = `手动调灯让路中（剩 ${leftMin} 分钟）`;
              break;
            }
          }
        }
      }
      return {
        ...s,
        actions: s.actions.map((a) => ({
          ...a,
          actionSummary: describeSceneAction(a, a.entityId ? entityLabelById.get(a.entityId) : undefined),
        })),
        condDiag,
        ...(holdReason ? { holdReason } : {}),
      };
    });
    sendJson(res, 200, {
      ok: true,
      scenes: allScenes,
      proposals: discoverHabitProposals(now),
      envState: env,
      envSummary: formatEnvStateLine(env),
      lastProbeDiag: sh.lastProbeDiag,
      recentHabits: listRecentHabitEvents(20, now),
    }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/scenes/preview-nl") {
    try {
      const body = await readJsonBody(req);
      const text = String(body.text ?? "").trim();
      if (!text) { sendJson(res, 400, { ok: false, message: "请输入场景描述" }, origin); return true; }
      if (!sh.watcherJudge) { sendJson(res, 503, { ok: false, message: "语言场景编译器尚未就绪，请稍后再试" }, origin); return true; }
      const snapshots = await buildLiveDeviceSnapshots(loadStore().adopted);
      const compiled = await compileNaturalScene(sh.watcherJudge, text, snapshots, now);
      if (!compiled) { sendJson(res, 400, { ok: false, message: "没能解析出有效设备动作，请换句话描述条件和想控制的设备" }, origin); return true; }
      const env = getEnvironmentState(now);
      const entityLabelById = new Map<string, string>();
      for (const d of snapshots) {
        for (const e of d.entities) entityLabelById.set(e.entityId, e.friendlyName);
      }
      sendJson(res, 200, {
        ok: true,
        scene: {
          ...compiled,
          actions: compiled.actions.map((a) => ({
            ...a,
            actionSummary: describeSceneAction(a, a.entityId ? entityLabelById.get(a.entityId) : undefined),
          })),
          condDiag: diagnoseSceneConditions(compiled, env),
        },
      }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/scenes/save") {
    try {
      const body = await readJsonBody(req);
      const rawScene = (body.scene && typeof body.scene === "object" ? body.scene : body) as Record<string, unknown>;
      const snapshots = await buildLiveDeviceSnapshots(loadStore().adopted);
      const existingId = typeof rawScene.id === "string" ? rawScene.id.trim() : "";
      const existing = existingId ? listSmartScenes().find((s) => s.id === existingId) ?? null : null;
      const sanitized = sanitizeSceneInput(rawScene, snapshots, existing, now);
      if (!sanitized) {
        sendJson(res, 400, { ok: false, message: "场景动作无效或超出设备支持范围，请检查所选实体与参数" }, origin);
        return true;
      }
      upsertSmartScene(sanitized);
      sendJson(res, 200, { ok: true, scene: sanitized }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/scenes/create-nl") {
    try {
      const body = await readJsonBody(req);
      const text = String(body.text ?? "").trim();
      if (!text) { sendJson(res, 400, { ok: false, message: "请输入场景描述" }, origin); return true; }
      if (!sh.watcherJudge) { sendJson(res, 503, { ok: false, message: "语言场景编译器尚未就绪，请稍后再试" }, origin); return true; }
      const snapshots = await buildLiveDeviceSnapshots(loadStore().adopted);
      const compiledList = await compileNaturalScenes(sh.watcherJudge, text, snapshots, now);
      if (!compiledList.length) { sendJson(res, 400, { ok: false, message: "没能解析出有效设备动作，请换句话描述条件和想控制的设备" }, origin); return true; }
      const env = getEnvironmentState(now);
      const { saved, executedNotes, summaryLines } = await commitAndApplyCompiledScenes(compiledList, snapshots, env, now);
      sendJson(res, 200, {
        ok: true,
        scene: saved[0],
        scenes: saved,
        executedNotes,
        summary: summaryLines.join("；"),
      }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/env/presence-probe") {
    try {
      const body = await readJsonBody(req);
      const luma = Number(body.luma);
      const imageDataUrl = typeof body.imageDataUrl === "string" ? body.imageDataUrl : "";
      const capturedAt = typeof body.capturedAt === "number" ? body.capturedAt : undefined;
      const out = await handleOfflinePresenceProbe(luma, imageDataUrl, now, capturedAt);
      sendJson(res, 200, { ok: true, ...out }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/env/luma") {
    try {
      const body = await readJsonBody(req);
      const luma = Number(body.luma);
      if (!Number.isFinite(luma)) { sendJson(res, 400, { ok: false, message: "无效亮度值" }, origin); return true; }
      if (!privacyOn()) noteCameraAmbientLuma(luma, now);
      const env = getEnvironmentState(now);
      sendJson(res, 200, { ok: true, envSummary: formatEnvStateLine(env), band: env.ambientLight.band }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/scenes/run") {
    try {
      const body = await readJsonBody(req);
      const id = String(body.id ?? "").trim();
      const scene = listSmartScenes().find((s) => s.id === id);
      if (!scene) { sendJson(res, 404, { ok: false, message: "未找到该场景" }, origin); return true; }
      const allStates = await activeClient().listStates().catch(() => [] as HaEntityState[]);
      const byId = new Map(allStates.map((s) => [s.entity_id, s]));
      const env = getEnvironmentState(now);
      const condDiag = diagnoseSceneConditions(scene, env, byId);
      const unmet = condDiag.filter((c) => !c.met);
      if (scene.conditions.length > 0 && unmet.length > 0) {
        const why = unmet.map((c) => `❌ ${c.label}`).join("、");
        sendJson(res, 200, {
          ok: true,
          triggered: false,
          condDiag,
          message: `⏸ 试跑「${scene.name}」未触发（当前条件未满足）：${why}`,
        }, origin);
        return true;
      }
      const snapshots = await buildLiveDeviceSnapshots(loadStore().adopted);
      const resolved = resolveSceneActions(scene, snapshots, env, { ignoreManualOverride: true });
      if (!resolved.actions.length) {
        const pendingHint = resolved.skippedPending.length ? `（待接入：${resolved.skippedPending.join("、")}）` : "";
        sendJson(res, 400, { ok: false, message: `场景「${scene.name}」当前没有可执行设备${pendingHint}` }, origin);
        return true;
      }
      const out = await runBatchControls(resolved.actions, now, { recordHabit: false });
      const pendingHint = resolved.skippedPending.length ? `（跳过待接入：${resolved.skippedPending.join("、")}）` : "";
      sendJson(res, 200, {
        ok: true,
        triggered: true,
        condDiag,
        message: `✅ 条件全部满足，已试跑「${scene.name}」${pendingHint}：${out.replace(/\n/g, "；")}`,
        skippedPending: resolved.skippedPending,
      }, origin);
    } catch (e) {
      sendJson(res, 500, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/scenes/toggle") {
    try {
      const body = await readJsonBody(req);
      const updated = setSmartSceneEnabled(String(body.id ?? ""), Boolean(body.enabled));
      sendJson(res, updated ? 200 : 404, { ok: Boolean(updated), scene: updated }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/scenes/delete") {
    try {
      const body = await readJsonBody(req);
      const ok = deleteSmartScene(String(body.id ?? ""));
      sendJson(res, ok ? 200 : 404, { ok }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/habits/promote") {
    try {
      const body = await readJsonBody(req);
      const id = String(body.id ?? "");
      const prop = discoverHabitProposals(now).find((p) => p.id === id);
      if (!prop) { sendJson(res, 404, { ok: false, message: "未找到该习惯建议" }, origin); return true; }
      const { scene: rule } = upsertSmartSceneSmart(buildSceneFromHabitProposal(prop, now));
      markHabitProposalPromoted(id, now);
      sendJson(res, 200, { ok: true, scene: rule }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/habits/dismiss") {
    try {
      const body = await readJsonBody(req);
      markHabitProposalDismissed(String(body.id ?? ""), now);
      sendJson(res, 200, { ok: true }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/install") {
    const st = startLocalHubInstall();
    sendJson(res, 200, { ok: true, install: st }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/start-hub") {
    const r = await ensureLocalHomeAssistantRunning({ force: true, waitReadyMs: 35_000 });
    sendJson(res, r.ok ? 200 : 502, { ok: r.ok, runtimeState: r.state, message: r.ok ? "本机家居中枢已启动并就绪 ✅" : "本机家居中枢未能启动，请检查 WSL2 与 Home Assistant 安装状态。" }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/rename") {
    try {
      const body = await readJsonBody(req);
      const r = renameAdoptedSmartDevice(String(body.deviceKey ?? ""), String(body.alias ?? ""));
      sendJson(res, r.ok ? 200 : 400, r, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/area") {
    try {
      const body = await readJsonBody(req);
      const deviceKey = String(body.deviceKey ?? "").trim();
      if (!deviceKey) { sendJson(res, 400, { ok: false, message: "缺少 deviceKey" }, origin); return true; }
      const r = updateSmartDeviceArea(deviceKey, String(body.area ?? ""));
      sendJson(res, r.ok ? 200 : 400, r, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/camera/face-recognition") {
    try {
      const body = await readJsonBody(req);
      const deviceKey = String(body.deviceKey ?? "").trim();
      if (!deviceKey) { sendJson(res, 400, { ok: false, message: "缺少 deviceKey" }, origin); return true; }
      const r = updateSmartDeviceFaceRecognition(deviceKey, Boolean(body.enabled));
      sendJson(res, r.ok ? 200 : 400, r, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/camera/probe") {
    try {
      const body = await readJsonBody(req);
      const deviceKey = String(body.deviceKey ?? "").trim();
      if (!deviceKey) { sendJson(res, 400, { ok: false, message: "缺少 deviceKey" }, origin); return true; }
      const r = await probeSmartCameraFace(deviceKey, now, { trigger: "manual" });
      sendJson(res, r.ok ? 200 : 400, r, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/purpose") {
    try {
      const body = await readJsonBody(req);
      const deviceKey = String(body.deviceKey ?? "").trim();
      if (!deviceKey) { sendJson(res, 400, { ok: false, message: "缺少 deviceKey" }, origin); return true; }
      const r = updateSmartDevicePurpose(deviceKey, String(body.purpose ?? ""));
      sendJson(res, r.ok ? 200 : 400, r, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/remove") {
    try {
      const body = await readJsonBody(req);
      const r = removeAdoptedSmartDevice(String(body.deviceKey ?? ""));
      sendJson(res, r.ok ? 200 : 400, r, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/act") {
    try {
      const body = await readJsonBody(req);
      const r = await actSmartDeviceStructured({
        deviceKey: String(body.deviceKey ?? ""),
        action: body.action as "turn_on" | "turn_off" | "set_brightness" | "set_color_temp" | "set_rgb" | "set_number" | "select_option" | "toggle_switch",
        entityId: typeof body.entityId === "string" ? body.entityId : undefined,
        brightnessPct: typeof body.brightnessPct === "number" ? body.brightnessPct : undefined,
        colorTempKelvin: typeof body.colorTempKelvin === "number" ? body.colorTempKelvin : undefined,
        rgbColor: Array.isArray(body.rgbColor) && body.rgbColor.length === 3 ? (body.rgbColor as [number, number, number]) : undefined,
        value: typeof body.value === "number" ? body.value : undefined,
        option: typeof body.option === "string" ? body.option : undefined,
        on: typeof body.on === "boolean" ? body.on : undefined,
        now,
      });
      sendJson(res, r.ok ? 200 : 400, r, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, reply: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/bootstrap") {
    const r = await bootstrapLocalHomeAssistant();
    sendJson(res, r.ok ? 200 : 502, r, origin);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/smarthome/integrations") {
    const adapter = makeLocalHaFlowAdapter();
    const [configuredEntries, allHandlers] = adapter
      ? await Promise.all([listHaConfiguredEntries(adapter), listHaAvailableHandlers(adapter)])
      : [[], []];
    sendJson(res, 200, {
      ok: true,
      hubReady: Boolean(adapter),
      configuredEntries,
      featured: FEATURED_INTEGRATIONS,
      totalHandlers: allHandlers.length,
      allHandlers,
      activeFlow: getActiveUniversalFlow(now),
    }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/integrations/start") {
    try {
      const body = await readJsonBody(req);
      const handler = String(body.handler ?? "").trim();
      if (!handler) { sendJson(res, 400, { ok: false, message: "请选择要接入的生态" }, origin); return true; }
      const boot = await bootstrapLocalHomeAssistant();
      if (!boot.ok || !boot.tokenSet) { sendJson(res, 502, { ok: false, message: boot.message }, origin); return true; }
      const adapter = makeLocalHaFlowAdapter();
      if (!adapter) { sendJson(res, 502, { ok: false, message: "本地中枢令牌尚未就绪" }, origin); return true; }
      const r = await startUniversalIntegrationFlow(adapter, handler, now);
      syncFlowQrToDesk(r.flow, r.flow?.flowId, now);
      let discovered: Awaited<ReturnType<typeof discoverSmartDevices>> | undefined;
      if (r.flow?.stepKind === "done") {
        discovered = await discoverSmartDevices(now);
      }
      sendJson(res, r.ok ? 200 : 400, { ...r, ...(discovered ? { discovered } : {}) }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/integrations/step") {
    try {
      const body = await readJsonBody(req);
      const flowId = String(body.flowId ?? "").trim();
      const adapter = makeLocalHaFlowAdapter();
      if (!adapter) { sendJson(res, 502, { ok: false, message: "本地中枢未就绪" }, origin); return true; }
      const r = await submitUniversalIntegrationStep(adapter, flowId, {
        input: body.input && typeof body.input === "object" ? (body.input as Record<string, unknown>) : undefined,
        nextStepId: typeof body.nextStepId === "string" ? body.nextStepId : undefined,
        callbackUrl: typeof body.callbackUrl === "string" ? body.callbackUrl : undefined,
        pollOnly: body.pollOnly === true,
      }, now);
      syncFlowQrToDesk(r.flow, flowId, now);
      let discovered: Awaited<ReturnType<typeof discoverSmartDevices>> | undefined;
      if (r.flow?.stepKind === "done") {
        discovered = await discoverSmartDevices(now);
      }
      sendJson(res, r.ok ? 200 : 400, { ...r, ...(discovered ? { discovered } : {}) }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/integrations/abort") {
    try {
      const body = await readJsonBody(req);
      const flowId = String(body.flowId ?? "").trim();
      const adapter = makeLocalHaFlowAdapter();
      if (adapter && flowId) await abortUniversalIntegrationFlow(adapter, flowId);
      clearDeskQrOverlay(flowId, now);
      void closePrimaryScreenQrWindow();
      sendJson(res, 200, { ok: true }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "GET" && pathname.startsWith("/api/smarthome/integrations/qr-view/")) {
    const flowId = decodeURIComponent(pathname.slice("/api/smarthome/integrations/qr-view/".length));
    const active = getActiveUniversalFlow(now);
    if (!active || active.flowId !== flowId || active.stepKind !== "qr_scan" || !active.qrDataUrl) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end("<!doctype html><html><body style='background:#0b0d14;color:#ccc;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div>扫码已完成或已过期，正在关闭…</div><script>setTimeout(()=>window.close(),600)</script></body></html>");
      return true;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(renderPrimaryQrPopupHtml(active));
    return true;
  }

  if (req.method === "GET" && pathname.startsWith("/api/smarthome/integrations/qr/") && pathname.endsWith(".png")) {
    const flowId = decodeURIComponent(pathname.slice("/api/smarthome/integrations/qr/".length, -4));
    const png = getUniversalFlowQrPng(flowId);
    if (!png) {
      sendJson(res, 404, { ok: false, error: "二维码不存在或已过期" }, origin);
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "image/png",
      "Cache-Control": "no-store",
      ...(origin && allowedOrigin(origin) ? { "Access-Control-Allow-Origin": origin } : {}),
    });
    res.end(png);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/xiaomi/start") {
    const r = await startXiaomiHomeAuth();
    sendJson(res, r.ok ? 200 : 502, r, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/xiaomi/callback") {
    try {
      const body = await readJsonBody(req);
      const r = await completeXiaomiHomeAuth({
        flowId: typeof body.flowId === "string" ? body.flowId : undefined,
        callbackUrl: typeof body.callbackUrl === "string" ? body.callbackUrl : undefined,
      });
      sendJson(res, r.ok ? 200 : 400, r, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/control") {
    try {
      const body = await readJsonBody(req);
      const text = String(body.text ?? "").trim();
      if (!text) { sendJson(res, 400, { ok: false, message: "缺少指令内容" }, origin); return true; }
      const { judgeChat } = await import("../../llm");
      const reply = await handleSmartHomeUtterance(text, now, undefined, { fuzzyJudge: judgeChat });
      sendJson(res, 200, { ok: Boolean(reply), reply: reply ? formatSmartHomeUserNotice(reply) : "未匹配到已接管设备或指令。" }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/config") {
    try {
      const body = await readJsonBody(req);
      const updated = setSmartHomeHubConfig({
        url: typeof body.url === "string" ? body.url : undefined,
        token: typeof body.token === "string" ? body.token : undefined,
      });
      sendJson(res, 200, { ok: true, hub: updated }, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/discover") {
    const r = await discoverSmartDevices(now);
    sendJson(res, r.ok ? 200 : 502, r, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/adopt") {
    try {
      const body = await readJsonBody(req);
      const deviceKey = String(body.deviceKey ?? "").trim();
      if (!deviceKey) { sendJson(res, 400, { ok: false, error: "缺少 deviceKey" }, origin); return true; }
      const r = await adoptSmartDevice({
        deviceKey,
        alias: typeof body.alias === "string" ? body.alias : undefined,
        now,
      });
      sendJson(res, r.ok ? 200 : 400, r, origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/smarthome/ignore") {
    try {
      const body = await readJsonBody(req);
      const deviceKey = String(body.deviceKey ?? "").trim();
      if (!deviceKey) { sendJson(res, 400, { ok: false, error: "缺少 deviceKey" }, origin); return true; }
      sendJson(res, 200, ignoreSmartDevice(deviceKey), origin);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  sendJson(res, 404, { ok: false, error: "未知智能家居接口" }, origin);
  return true;
}
