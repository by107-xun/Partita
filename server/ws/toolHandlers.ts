import { WebSocket } from "ws";
import { handsView, mcpPresetViews, mcpServerViews, toolRunViews } from "../consoleViews";
import { writeDshBrief, writeDshGate } from "../dshAcp";
import {
  disableMiniSkydiveDeepLink,
  emergencyStopMiniSkydive,
  enableMiniSkydiveDeepLink,
  getMiniSkydiveStatus,
  startMiniSkydiveDaemon,
  stopMiniSkydiveDaemon,
  syncPartitaModelToMiniSkydive,
} from "../devices/miniSkydiveBridge";
import { installPlan, runInstall, runUninstall } from "../handInstall";
import { getCliHandsHealth, knownHand, setCliHandCooldown, setHandEnabled } from "../hands";
import { deliverAgentView } from "./eventHandlers";
import { installMcpServer, reconnectMcpServer, setMcpToolTrust, uninstallMcpServer } from "../mcp/McpRegistry";
import {
  cancelMailWrite, confirmMailWrite, mailConfigView, saveMailConfig,
  stageMailWritePreview, syncMailInbox, testMailConnection,
} from "../mail/qqMail";
import { calendarEntries } from "../phone/calendarAgenda";
import {
  calendarCapabilities, cancelCalendarWrite, confirmCalendarWrite,
  pendingCalendarPreviewViews, stageCalendarWritePreview,
} from "../phone/calendarWrite";
import {
  deleteStoredSkill, discoverAgentSkills, importSkillToStore, previewSkillImport, setAgentSkillEnabled,
} from "../skills/SkillRegistry";
import { loadRanaStoredConfig, ranaConfigView, saveRanaStoredConfig, testRanaConnection } from "../rana";
import {
  cancelBilibiliQrLogin,
  captureRanaBrowserLogin,
  closeRanaLoginBrowser,
  importRanaPlatformCookie,
  logoutRanaPlatform,
  openRanaBrowserLogin,
  pollBilibiliQrLogin,
  startBilibiliQrLogin,
  verifyRanaPlatformLogin,
} from "../ranaLocal/loginFlow";
import { generateBuiltinRanaDailyDigest, runBuiltinRanaSync } from "../ranaLocal/syncEngine";
import { ranaKnowledgeStats, syncRanaKnowledgeAndMemes } from "../ranaKnowledge";
import { personaToneView } from "../personaTone";
import { recordToolRun } from "../tools";
import { broadcast, type ClientMsg, send } from "./hub";

export async function onGetToolRuns(socket: WebSocket, msg: ClientMsg<"get_tool_runs">) { send(socket, { type: "tool_runs", payload: { runs: toolRunViews(msg.payload?.limit) } }); return; }
export async function onGetMcp(socket: WebSocket, msg: ClientMsg<"get_mcp">) {
  send(socket, { type: "mcp", payload: { servers: mcpServerViews(), presets: mcpPresetViews() } });
  return;
}
export async function onMcpInstall(socket: WebSocket, msg: ClientMsg<"mcp_install">) {
  void (async () => {
    const p = msg.payload;
    const r = await installMcpServer({
      id: p.id,
      transport: p.transport,
      command: p.command,
      args: p.args ?? [],
      env: p.env,
      cwd: p.cwd,
      url: p.url,
      headers: p.headers,
      presetId: p.presetId,
    });
    send(socket, { type: "mcp", payload: { servers: mcpServerViews(), presets: mcpPresetViews(), note: r.note } });
  })();
  return;
}
export async function onMcpReconnect(socket: WebSocket, msg: ClientMsg<"mcp_reconnect">) {
  void (async () => {
    const r = await reconnectMcpServer(msg.payload?.id ?? "");
    send(socket, { type: "mcp", payload: { servers: mcpServerViews(), presets: mcpPresetViews(), note: r.note } });
  })();
  return;
}
export async function onMcpTrust(socket: WebSocket, msg: ClientMsg<"mcp_trust">) {
  void (async () => {
    const r = await setMcpToolTrust(msg.payload?.capId ?? "", !!msg.payload?.trusted);
    send(socket, { type: "mcp", payload: { servers: mcpServerViews(), presets: mcpPresetViews(), note: r.note } });
  })();
  return;
}
export async function onGetHands(socket: WebSocket, msg: ClientMsg<"get_hands">) { send(socket, { type: "hands", payload: { hands: handsView() } }); return; }
export async function onInstallOrUninstallHand(socket: WebSocket, msg: ClientMsg<"install_hand" | "uninstall_hand">) {
  const id = String(msg.payload?.id ?? "");
  const plan = installPlan(id);
  const undo = msg.type === "uninstall_hand";
  if (!plan) { send(socket, { type: "hand_install_log", payload: { id, line: "不认得这只手，没有装法", done: true, ok: false } }); return; }
  console.log(`[装手] 主人在控制台点了${undo ? "卸载" : "安装"}：${undo ? plan.undo : plan.command}`);
  void (async () => {
    const push = (line: string) => broadcast({ type: "hand_install_log", payload: { id, line } });
    const r = undo ? await runUninstall(plan, { onLine: push }) : await runInstall(plan, { onLine: push });
    recordToolRun("work", { arg: `${undo ? "卸手" : "装手"}·${plan.hand.name}`, ok: r.ok, result: r.note, note: r.ok ? "" : r.output.slice(-200), source: "manual" });
    if (r.ok) setHandEnabled(id, !undo);
    broadcast({ type: "hand_install_log", payload: { id, line: r.note, done: true, ok: r.ok } });
    broadcast({ type: "hands", payload: { hands: handsView() } });
  })();
  return;
}
export async function onSetHandEnabled(socket: WebSocket, msg: ClientMsg<"set_hand_enabled">) {
  const id = String(msg.payload?.id ?? "");
  const on = Boolean(msg.payload?.on);
  if (id) {
    setHandEnabled(id, on);
    console.log(`[手] 主人${on ? "点开了" : "关掉了"}「${knownHand(id)?.name || id}」`);
  }
  broadcast({ type: "hands", payload: { hands: handsView() } });
  return;
}
export async function onProbeHandsHealth(socket: WebSocket, msg: ClientMsg<"probe_hands_health">) {
  void (async () => {
    const res = await getCliHandsHealth({ force: Boolean(msg.payload?.force) });
    send(socket, { type: "hands_health", payload: res });
  })();
  return;
}
export async function onMarkHandCooldown(_socket: WebSocket, msg: ClientMsg<"mark_hand_cooldown">) {
  const id = String(msg.payload?.id ?? "").trim();
  if (!id) return;
  const cooldown = Boolean(msg.payload?.cooldown);
  setCliHandCooldown(id, { cooldown, reason: msg.payload?.reason });
  const res = await getCliHandsHealth({ force: true });
  broadcast({ type: "hands_health", payload: res });
  broadcast({ type: "deliver_agent", payload: deliverAgentView() });
  return;
}
export async function onMcpUninstall(socket: WebSocket, msg: ClientMsg<"mcp_uninstall">) {
  void (async () => {
    const r = await uninstallMcpServer(msg.payload?.id ?? "");
    send(socket, { type: "mcp", payload: { servers: mcpServerViews(), presets: mcpPresetViews(), note: r.note } });
  })();
  return;
}

function agentSkillViews() {
  return discoverAgentSkills().map(({ dir: _dir, allowedTools: _allowedTools, ...view }) => view);
}
export async function onGetAgentSkills(socket: WebSocket) {
  send(socket, { type: "agent_skills", payload: { skills: agentSkillViews() } });
  return;
}
export async function onSetAgentSkillEnabled(socket: WebSocket, msg: ClientMsg<"set_agent_skill_enabled">) {
  const r = setAgentSkillEnabled(msg.payload?.id ?? "", !!msg.payload?.enabled);
  try { writeDshBrief(); } catch {  }
  send(socket, { type: "agent_skills", payload: { skills: agentSkillViews(), note: r.note } });
  return;
}
export async function onPreviewAgentSkill(socket: WebSocket, msg: ClientMsg<"preview_agent_skill">) {
  void (async () => {
    const p = msg.payload;
    const r = await previewSkillImport({ kind: p.kind, content: p.content, slugHint: p.slugHint });
    if (r.ok) send(socket, { type: "agent_skill_preview", payload: { ok: true, preview: r.preview } });
    else send(socket, { type: "agent_skill_preview", payload: { ok: false, note: r.note } });
  })();
  return;
}
export async function onImportAgentSkill(socket: WebSocket, msg: ClientMsg<"import_agent_skill">) {
  const p = msg.payload;
  const r = importSkillToStore({
    slug: p.slug,
    rawMarkdown: p.rawMarkdown,
    folderPath: p.folderPath,
    enable: p.enable,
  });
  try { writeDshBrief(); } catch {  }
  send(socket, { type: "agent_skills", payload: { skills: agentSkillViews(), note: r.note } });
  return;
}
export async function onDeleteAgentSkill(socket: WebSocket, msg: ClientMsg<"delete_agent_skill">) {
  const r = deleteStoredSkill(msg.payload?.id ?? "");
  try { writeDshBrief(); } catch {  }
  send(socket, { type: "agent_skills", payload: { skills: agentSkillViews(), note: r.note } });
  return;
}

function sendCalendarState(socket: WebSocket, note?: string) {
  const caps = calendarCapabilities();
  const items = calendarEntries().map(({ phoneId: _pid, ...it }) => it);
  send(socket, {
    type: "phone_calendar_state",
    payload: {
      items,
      readable: caps.readable,
      writable: caps.writable,
      pendingPreviews: pendingCalendarPreviewViews(),
      ...(note ? { note } : {}),
    },
  });
}
export async function onGetPhoneCalendar(socket: WebSocket) {
  sendCalendarState(socket);
  return;
}
export async function onCalendarWritePreview(socket: WebSocket, msg: ClientMsg<"calendar_write_preview">) {
  const r = stageCalendarWritePreview(msg.payload);
  sendCalendarState(socket, r.ok ? `已生成预览：${r.preview.summary}，请核对后点确认写入` : r.reason);
  return;
}
export async function onCalendarWriteConfirm(socket: WebSocket, msg: ClientMsg<"calendar_write_confirm">) {
  void (async () => {
    const previewId = msg.payload?.previewId ?? "";
    const r = await confirmCalendarWrite(previewId, { source: "console" });
    send(socket, {
      type: "write_action_result",
      payload: { channel: "calendar", ok: r.ok, verified: r.verified, detail: r.detail, previewId },
    });
    sendCalendarState(socket, r.detail);
  })();
  return;
}
export async function onCalendarWriteCancel(socket: WebSocket, msg: ClientMsg<"calendar_write_cancel">) {
  const ok = cancelCalendarWrite(msg.payload?.previewId ?? "");
  sendCalendarState(socket, ok ? "已取消该日程变更预览" : "该预览已不存在");
  return;
}

function sendMailState(socket: WebSocket, note?: string) {
  const view = mailConfigView();
  send(socket, { type: "mail_state", payload: { ...view, ...(note ? { note } : {}) } });
}
export async function onGetMailState(socket: WebSocket) {
  sendMailState(socket);
  return;
}
export async function onSaveMailConfig(socket: WebSocket, msg: ClientMsg<"save_mail_config">) {
  saveMailConfig(msg.payload);
  sendMailState(socket, "邮箱配置已保存（授权码仅留本机，不回传界面）");
  return;
}
export async function onTestMailConnection(socket: WebSocket) {
  void (async () => {
    const r = await testMailConnection();
    sendMailState(socket, r.ok ? `✅ ${r.note}` : `连接失败：${r.note}`);
  })();
  return;
}
export async function onSyncMailInbox(socket: WebSocket) {
  void (async () => {
    const r = await syncMailInbox();
    sendMailState(socket, r.note);
  })();
  return;
}
export async function onMailWritePreview(socket: WebSocket, msg: ClientMsg<"mail_write_preview">) {
  const r = stageMailWritePreview(msg.payload);
  sendMailState(socket, r.ok ? `已生成预览：${r.preview.summary}，请核对后点确认` : r.reason);
  return;
}
export async function onMailWriteConfirm(socket: WebSocket, msg: ClientMsg<"mail_write_confirm">) {
  void (async () => {
    const previewId = msg.payload?.previewId ?? "";
    const r = await confirmMailWrite(previewId, { source: "console" });
    send(socket, {
      type: "write_action_result",
      payload: { channel: "mail", ok: r.ok, verified: r.verified, detail: r.detail, previewId },
    });
    sendMailState(socket, r.detail);
  })();
  return;
}
export async function onMailWriteCancel(socket: WebSocket, msg: ClientMsg<"mail_write_cancel">) {
  const ok = cancelMailWrite(msg.payload?.previewId ?? "");
  sendMailState(socket, ok ? "已取消该邮件变更预览" : "该预览已不存在");
  return;
}

function buildRanaFusionView() {
  const kb = ranaKnowledgeStats();
  const tone = personaToneView();
  return {
    total: kb.total,
    videoCount: kb.videoCount,
    articleCount: kb.articleCount,
    digestCount: kb.digestCount,
    videoMemesLearned: kb.videoMemesLearned,
    topTopics: kb.topTopics,
    lastSyncAt: kb.lastSyncAt,
    toneSampleCount: tone.sampleCount,
    toneHabits: tone.distilledHabits,
  };
}
function sendRanaState(
  socket: WebSocket,
  note?: string,
  qr?: { ok: boolean; status: "waiting" | "scanned" | "confirmed" | "expired" | "error"; qrcodeKey?: string; qrDataUrl?: string; expiresAt?: number; note: string } | null,
) {
  send(socket, {
    type: "rana_state",
    payload: {
      config: ranaConfigView(),
      fusion: buildRanaFusionView(),
      ...(qr !== undefined ? { qr } : {}),
      ...(note ? { note } : {}),
    },
  });
}
export async function onGetRanaState(socket: WebSocket) {
  sendRanaState(socket);
  return;
}
export async function onSaveRanaConfig(socket: WebSocket, msg: ClientMsg<"save_rana_config">) {
  const r = saveRanaStoredConfig(msg.payload ?? {});
  sendRanaState(socket, r.note);
  return;
}
export async function onTestRanaConnection(socket: WebSocket) {
  void (async () => {
    const r = await testRanaConnection();
    sendRanaState(socket, r.ok ? `✅ ${r.note}` : `连接失败：${r.note}`);
  })();
  return;
}
export async function onSyncRanaKnowledge(socket: WebSocket) {
  void (async () => {
    const cfg = loadRanaStoredConfig();
    const curView = ranaConfigView();
    if (curView.activeRoute === "builtin") {
      const br = await runBuiltinRanaSync({
        enableAiNotes: cfg.builtinAiNotes,
        afterSync: async () => { await syncRanaKnowledgeAndMemes(); },
      });
      sendRanaState(socket, br.ok ? `✅ ${br.note}` : `同步提示：${br.note}`);
      return;
    }
    const r = await syncRanaKnowledgeAndMemes();
    sendRanaState(socket, r.ok ? `✅ ${r.note}` : `沉淀未完成：${r.note}`);
  })();
  return;
}
export async function onRanaAuthAction(socket: WebSocket, msg: ClientMsg<"rana_auth_action">) {
  const p = msg.payload ?? { action: "verify" as const };
  const platform = p.platform === "douyin" ? "douyin" : "bilibili";
  void (async () => {
    try {
      switch (p.action) {
        case "bili_qr_start": {
          const qr = await startBilibiliQrLogin();
          sendRanaState(socket, qr.note, qr);
          return;
        }
        case "bili_qr_poll": {
          const qr = await pollBilibiliQrLogin(p.qrcodeKey);
          sendRanaState(socket, qr.note, qr.status === "confirmed" || qr.status === "expired" ? null : qr);
          return;
        }
        case "bili_qr_cancel": {
          cancelBilibiliQrLogin();
          sendRanaState(socket, "已取消 B站扫码登录", null);
          return;
        }
        case "browser_open": {
          const res = await openRanaBrowserLogin(platform);
          sendRanaState(socket, res.note);
          return;
        }
        case "browser_capture": {
          const res = await captureRanaBrowserLogin(platform);
          sendRanaState(socket, res.note);
          return;
        }
        case "browser_close": {
          const res = await closeRanaLoginBrowser();
          sendRanaState(socket, res.note);
          return;
        }
        case "import_cookie": {
          const res = await importRanaPlatformCookie(platform, p.rawCookie || "");
          sendRanaState(socket, res.ok ? `✅ ${res.note}` : `导入失败：${res.note}`);
          return;
        }
        case "verify": {
          const res = await verifyRanaPlatformLogin(platform);
          sendRanaState(socket, res.note);
          return;
        }
        case "logout": {
          const res = logoutRanaPlatform(platform);
          sendRanaState(socket, res.note);
          return;
        }
        case "sync_builtin": {
          const cfg = loadRanaStoredConfig();
          const res = await runBuiltinRanaSync({
            enableAiNotes: cfg.builtinAiNotes,
            afterSync: async () => { await syncRanaKnowledgeAndMemes(); },
          });
          sendRanaState(socket, res.ok ? `✅ ${res.note}` : `同步提示：${res.note}`);
          return;
        }
        case "generate_digest": {
          const cfg = loadRanaStoredConfig();
          const dg = await generateBuiltinRanaDailyDigest({ enableAi: cfg.builtinAiNotes });
          if (dg.ok) await syncRanaKnowledgeAndMemes().catch(() => null);
          sendRanaState(socket, dg.ok ? `✅ ${dg.note}` : dg.note);
          return;
        }
      }
    } catch (e) {
      sendRanaState(socket, `Rana 操作异常：${e instanceof Error ? e.message : String(e)}`);
    }
  })();
  return;
}

async function sendMiniSkydiveState(socket: WebSocket, note?: string) {
  const status = await getMiniSkydiveStatus();
  send(socket, { type: "miniskydive_state", payload: { status, ...(note ? { note } : {}) } });
}
export async function onGetMiniSkydiveState(socket: WebSocket) {
  void sendMiniSkydiveState(socket);
  return;
}
export async function onSetMiniSkydiveDeepLink(socket: WebSocket, msg: ClientMsg<"set_miniskydive_deep_link">) {
  void (async () => {
    const p = msg.payload;
    const refreshDsh = () => {
      try { writeDshGate(); } catch {  }
      try { writeDshBrief(); } catch {  }
    };
    const res = p.enabled
      ? await enableMiniSkydiveDeepLink({
          installDir: p.installDir,
          daemonPort: p.daemonPort,
          target: p.target,
          autoStartDaemon: p.autoStartDaemon,
          refreshDsh,
        })
      : await disableMiniSkydiveDeepLink({ refreshDsh });
    send(socket, { type: "miniskydive_state", payload: { status: res.status, note: res.note } });
    send(socket, { type: "mcp", payload: { servers: mcpServerViews(), presets: mcpPresetViews() } });
    send(socket, { type: "agent_skills", payload: { skills: agentSkillViews() } });
  })();
  return;
}
export async function onMiniSkydiveAction(socket: WebSocket, msg: ClientMsg<"miniskydive_action">) {
  void (async () => {
    const act = msg.payload?.action;
    let note = "";
    if (act === "start_daemon") {
      const r = await startMiniSkydiveDaemon();
      note = r.ok ? `✅ ${r.note}` : r.note;
    } else if (act === "stop_daemon") {
      const r = await stopMiniSkydiveDaemon();
      note = r.note;
    } else if (act === "sync_vision_model") {
      const r = await syncPartitaModelToMiniSkydive({ slot: "vision" });
      note = r.ok ? `✅ ${r.note}` : r.note;
    } else if (act === "sync_chat_model") {
      const r = await syncPartitaModelToMiniSkydive({ slot: "chat" });
      note = r.ok ? `✅ ${r.note}` : r.note;
    } else if (act === "emergency_stop") {
      const ok = await emergencyStopMiniSkydive();
      note = ok ? "🛑 已向 MiniSkydive 发出联合急停指令" : "MiniSkydive 当前未运行或已停止";
    }
    await sendMiniSkydiveState(socket, note);
  })();
  return;
}
