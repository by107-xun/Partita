import { WebSocket } from "ws";
import { detectBackupDbDirsFromConfig, decryptsLastHour, extractAndPoll, saveWechatConfig, scanPastGroups, wechatConfig, wechatStatus } from "../wechat/source";
import { harvestStickersFromRecentChat } from "../wechat/stickers";
import { startWechatTool, stopWechatTool } from "../wechat/launcher";
import { wechatWatch } from "../wechat/watch";
import { downloadFfmpegViaTool, findFfmpegFiles, installFfmpegForTool, probeAll } from "../wechat/ffmpeg";
import { findFfmpeg, setFfmpegPath } from "../recordings";
import { broadcast, type ClientMsg, send } from "./hub";

async function pushStatus(to: WebSocket | null): Promise<void> {
  const base = await wechatStatus();
  const c = wechatConfig(), w = wechatWatch(), now = Date.now();
  const payload = { ...base, watch: {
    dingQuietSec: c.dingQuietSec, dingMaxSec: c.dingMaxSec, walMinMin: c.walMinMin, walMaxMin: c.walMaxMin, hourlyMax: c.hourlyMax,
    dingsToday: w.dingsToday, decryptsHour: decryptsLastHour(now), lastReadAt: w.lastReadAt, lastReason: w.lastReason, walBackoffMin: w.walBackoffMin,
  } };
  if (to) send(to, { type: "wechat_status", payload });
  else broadcast({ type: "wechat_status", payload });
}

export async function onGetWechat(socket: WebSocket, _msg: ClientMsg<"get_wechat">): Promise<void> {
  await pushStatus(socket);
}

export async function onSetWechat(socket: WebSocket, msg: ClientMsg<"set_wechat">): Promise<void> {
  const p = msg.payload || {};
  const patch: Parameters<typeof saveWechatConfig>[0] = {};
  if (typeof p.enabled === "boolean") patch.enabled = p.enabled;
  if (typeof p.pullUrl === "string" && p.pullUrl.trim()) patch.pullUrl = p.pullUrl.trim();
  if (typeof p.dashboardUrl === "string" && p.dashboardUrl.trim()) patch.dashboardUrl = p.dashboardUrl.trim();
  if (typeof p.addGroup === "string" && p.addGroup) {
    const add = p.addGroup;
    patch.groups = Array.from(new Set([...wechatConfig().groups, add]));
    patch.groupsOff = wechatConfig().groupsOff.filter((g) => g !== add);
  }
  if (typeof p.removeGroup === "string" && p.removeGroup) {
    const rm = p.removeGroup, c = wechatConfig();
    patch.groups = c.groups.filter((g) => g !== rm);
    patch.groupsOff = Array.from(new Set([...c.groupsOff, rm]));
    const { [rm]: _gone, ...rest } = c.groupsAuto;
    patch.groupsAuto = rest;
  }
  if (typeof p.autoGroups === "boolean") patch.autoGroups = p.autoGroups;
  if (typeof p.lookbackDays === "number") patch.lookbackDays = p.lookbackDays;
  if (typeof p.lookupLines === "number") patch.lookupLines = p.lookupLines;
  if (typeof p.activeDays === "number") patch.activeDays = p.activeDays;
  if (Array.isArray(p.backupDbDirs)) patch.backupDbDirs = p.backupDbDirs.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
  if (typeof p.backupOutputDir === "string") patch.backupOutputDir = p.backupOutputDir.trim();
  if (typeof p.toolPath === "string") patch.toolPath = p.toolPath.trim().replace(/^"|"$/g, "");
  if (typeof p.toolAutoStart === "boolean") patch.toolAutoStart = p.toolAutoStart;
  if (typeof p.imageCloud === "boolean") patch.imageCloud = p.imageCloud;
  for (const k of ["dingQuietSec", "dingMaxSec", "walMinMin", "walMaxMin", "hourlyMax"] as const) if (typeof p[k] === "number") patch[k] = p[k];
  const turningOn = p.autoGroups === true && !wechatConfig().autoGroups;
  const next = saveWechatConfig(patch);
  console.log(`[微信] 主人改了配置：${next.enabled ? "开" : "关"}｜${next.pullUrl}｜群白名单 ${next.groups.length} 个｜说话自动勾群 ${next.autoGroups ? "开" : "关"}`);
  if (next.autoGroups && (turningOn || p.scanGroups === true)) {
    void scanPastGroups().finally(() => { void pushStatus(null); });
  }
  await pushStatus(null);
}

export async function onWechatReadNow(socket: WebSocket, _msg: ClientMsg<"wechat_read_now">): Promise<void> {
  let total = 0, primed = 0, sessions = 0;
  const progress = (text: string) => send(socket, { type: "wechat_read_progress", payload: { text } });
  try {
    const r = await extractAndPoll(undefined, Date.now(), progress, true);
    total = r.total; primed = r.primed; sessions = Object.keys(r.bySession).length;
    console.log(`[微信] 手动读取：进了 ${r.total} 条（${Object.keys(r.bySession).length} 个会话）；首次定位 ${r.primed} 个会话`);
  } catch (e) {
    console.warn("[微信] 手动读取出错：", e instanceof Error ? e.message : e);
  }
  send(socket, { type: "wechat_read_result", payload: { total, primed, sessions } });
  await pushStatus(socket);
  void harvestStickersFromRecentChat()
    .then(({ added, filled }) => { if (added || filled) console.log(`[表情] 手动读取顺手：新攒 ${added}、补意思 ${filled}`); })
    .catch(() => {  });
}

export async function onWechatDetectDbs(socket: WebSocket, _msg: ClientMsg<"wechat_detect_dbs">): Promise<void> {
  const dirs = await detectBackupDbDirsFromConfig().catch(() => []);
  send(socket, { type: "wechat_db_dirs", payload: { dirs } });
}

export async function onWechatTool(socket: WebSocket, msg: ClientMsg<"wechat_tool">): Promise<void> {
  const cfg = wechatConfig();
  const r = msg.payload?.action === "stop"
    ? await stopWechatTool(cfg.dashboardUrl)
    : await startWechatTool(cfg.toolPath, cfg.dashboardUrl);
  console.log(`[微信·工具] 控制台${msg.payload?.action === "stop" ? "停" : "起"}：${r.msg}`);
  send(socket, { type: "wechat_tool_result", payload: { ok: r.ok, msg: r.msg } });
  await pushStatus(null);
}

export async function onWechatFfmpeg(socket: WebSocket, msg: ClientMsg<"wechat_ffmpeg">): Promise<void> {
  const p = msg.payload;
  if (p?.action === "download") {
    const r = await downloadFfmpegViaTool(wechatConfig().dashboardUrl, (text) => send(socket, { type: "wechat_ffmpeg_progress", payload: { text } }));
    console.log(`[微信·ffmpeg] 让工具下载：${r.msg}`);
    send(socket, { type: "wechat_tool_result", payload: r });
    await pushStatus(null);
    return;
  }
  if (p?.action === "use") {
    const r = installFfmpegForTool(p.path, wechatConfig().toolPath);
    if (r.ok && !findFfmpeg()) { try { setFfmpegPath(p.path); } catch {  } }
    console.log(`[微信·ffmpeg] ${r.msg}（来源 ${p.path}）`);
    send(socket, { type: "wechat_tool_result", payload: r });
    await pushStatus(null);
    return;
  }
  const files = await findFfmpegFiles();
  const items = await probeAll(files);
  console.log(`[微信·ffmpeg] 本机找到 ${items.length} 个，认 H.265 的 ${items.filter((x) => x.hevc).length} 个`);
  send(socket, { type: "wechat_ffmpeg_list", payload: { items } });
}
