import { outboundIntent } from "../outboundRules";
import { WebSocket } from "ws";
import { filePolicyView } from "../capabilityView";
import { desktopDirs, isAutoLevel, saveBackupConfig } from "../filePolicy";
import { syncOutShortcut } from "../outShortcut";
import { saveRules } from "../handbook";
import { writeDshBrief } from "../dshAcp";
import { cancelWorkTask, deleteWorkSkill, listWorkSkills, listWorkTasks, saveWorkSkill, scanInstalledApps } from "../work";
import { grant24hScope, revokeWorkGrant, workGrantsView } from "../workGrants";
import { deliverAgentView } from "./eventHandlers";
import { broadcast, type ClientMsg, send } from "./hub";

export async function onGetWorkSkills(socket: WebSocket, msg: ClientMsg<"get_work_skills">) { send(socket, { type: "work_skills", payload: { skills: listWorkSkills() } }); return; }
export async function onSaveWorkSkill(socket: WebSocket, msg: ClientMsg<"save_work_skill">) {
  broadcast({ type: "work_skills", payload: { skills: saveWorkSkill(msg.payload.skill) } });
  broadcast({ type: "deliver_agent", payload: deliverAgentView() });
  return;
}
export async function onDeleteWorkSkill(socket: WebSocket, msg: ClientMsg<"delete_work_skill">) {
  broadcast({ type: "work_skills", payload: { skills: deleteWorkSkill(msg.payload.id) } });
  broadcast({ type: "deliver_agent", payload: deliverAgentView() });
  return;
}
export async function onGetWorkTasks(socket: WebSocket, msg: ClientMsg<"get_work_tasks">) { send(socket, { type: "work_tasks", payload: { tasks: listWorkTasks() } }); return; }
export async function onCancelWorkTask(socket: WebSocket, msg: ClientMsg<"cancel_work_task">) { cancelWorkTask(msg.payload.id); return; }
export async function onGetInstalledApps(socket: WebSocket, msg: ClientMsg<"get_installed_apps">) { send(socket, { type: "installed_apps", payload: { apps: scanInstalledApps() } }); return; }
export async function onGetFilePolicy(socket: WebSocket, msg: ClientMsg<"get_file_policy">) { send(socket, { type: "file_policy", payload: filePolicyView() }); return; }
export async function onSetBackup(socket: WebSocket, msg: ClientMsg<"set_backup">) {
  const p = msg.payload ?? {};
  let c = saveBackupConfig({ on: p.on, dir: p.dir, outDir: p.outDir, outShortcut: p.outShortcut });
  if (typeof p.outDir === "string" || typeof p.outShortcut === "boolean") {
    console.log(`[产出] 主人改了：没说放哪时放 ${c.outDir || "桌面"}${c.outShortcut ? "，桌面放快捷方式" : ""}`);
    const r = await syncOutShortcut(c.outShortcut, c.outDir, desktopDirs()[0], c.outLnk);
    if (r.lnk !== c.outLnk) c = saveBackupConfig({ outLnk: r.lnk });
    if (r.error) console.warn(`[产出] 快捷方式没弄成：${r.error}`);
    else if (r.lnk) console.log(`[产出] 桌面快捷方式：${r.lnk}`);
  } else console.log(`[备份] 主人改了：${c.on ? `开，备到 ${c.dir}` : "关"}`);
  broadcast({ type: "file_policy", payload: filePolicyView() });
  return;
}
export async function onSetAutoLevel(socket: WebSocket, msg: ClientMsg<"set_auto_level">) {
  const want = msg.payload?.level;
  if (!isAutoLevel(want)) { console.warn(`[放手档] 认不出的档位，没改：${String(want)}`); return; }
  const c = saveBackupConfig({ auto: want });
  console.log(`[放手档] 主人改成了「${c.auto}」`
    + `${c.auto === "hands_off" ? "（位置和命令都不再问；禁区/写可执行/装东西/删覆盖 照旧要点头）" : ""}`);
  broadcast({ type: "file_policy", payload: filePolicyView() });
  return;
}
export async function onSetOutboundAsk(_socket: WebSocket, msg: ClientMsg<"set_outbound_ask">) {
  const c = saveBackupConfig({ outboundAsk: msg.payload?.on === true });
  console.log(`[外发询问] 主人${c.outboundAsk ? "打开" : "关掉"}了`);
  broadcast({ type: "file_policy", payload: filePolicyView() });
}
export function applyOutboundLine(text: string): string {
  const want = outboundIntent(text);
  if (want === null) return "";
  saveBackupConfig({ outboundAsk: want });
  console.log(`[外发询问] 他说${want ? "打开" : "关掉"}`);
  broadcast({ type: "file_policy", payload: filePolicyView() });
  return `（系统：已经改好了：干活时把东西发到外面${want ? "会先问他" : "不再问他"}。这只管干活时往外传东西，上云归隐私模式管。这件事办完了，告诉他一声就行。）`;
}
export async function onSetHandbookRules(socket: WebSocket, msg: ClientMsg<"set_handbook_rules">) {
  saveRules(String(msg.payload?.text ?? ""));
  writeDshBrief();
  console.log(`[总纲] 主人改了规矩（${String(msg.payload?.text ?? "").length} 字）`);
  broadcast({ type: "file_policy", payload: filePolicyView() });
  return;
}
export async function onGetWorkGrants(socket: WebSocket) {
  send(socket, { type: "work_grants", payload: workGrantsView() });
}
export async function onGrantWorkScope(socket: WebSocket, msg: ClientMsg<"grant_work_scope">) {
  const scope = String(msg.payload?.scope ?? "").trim();
  const note = String(msg.payload?.note ?? "").trim();
  const r = grant24hScope(scope, note);
  if (!r.ok) {
    send(socket, { type: "system", payload: { text: `🔐 未批准 24h 授权：${r.reason}` } });
    return;
  }
  console.log(`[权限总览] 主人批准 24h 临时授权：${r.grant.scope}`);
  broadcast({ type: "work_grants", payload: workGrantsView() });
}
export async function onRevokeWorkGrant(_socket: WebSocket, msg: ClientMsg<"revoke_work_grant">) {
  const id = String(msg.payload?.id ?? "");
  if (id && revokeWorkGrant(id)) console.log(`[权限总览] 主人撤销了临时授权：${id}`);
  broadcast({ type: "work_grants", payload: workGrantsView() });
}
