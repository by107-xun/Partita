import { WebSocket } from "ws";
import { fileIndexDb, fileIndexSettings, fileIndexView, lookAtImages, markFolderOwner, runFileJob, saveFileIndexSettings } from "../fileIndex";
import { habitCard, habitsMaking, refreshHabits } from "../fileHabits";
import { broadcast, type ClientMsg, send } from "./hub";

export function pushFileIndex(to: WebSocket | null): void {
  const payload = { ...fileIndexView(), habits: habitCard(), makingHabits: habitsMaking() };
  if (to) send(to, { type: "file_index", payload });
  else broadcast({ type: "file_index", payload });
}

export function onGetFileIndex(socket: WebSocket, _msg: ClientMsg<"get_file_index">): void {
  pushFileIndex(socket);
}

export function onSetFileIndex(_socket: WebSocket, msg: ClientMsg<"set_file_index">): void {
  const p = msg.payload || {};
  const s = fileIndexSettings();
  let rescan = p.rescan === true;
  if (p.drive && /^[A-Z]$/i.test(p.drive.letter)) {
    const letter = p.drive.letter.toUpperCase();
    const dc = { ...s.driveChoice };
    if (p.drive.on === null) delete dc[letter]; else dc[letter] = p.drive.on;
    saveFileIndexSettings({ driveChoice: dc });
    console.log(`[文件索引] 主人改了 ${letter} 盘：${p.drive.on === null ? "交回自动判" : p.drive.on ? "要扫" : "不扫"}`);
    rescan = true;
  }
  if (p.images === "off" || p.images === "cloud" || p.images === "local") {
    saveFileIndexSettings({ images: p.images });
    console.log(`[文件索引] 主人改了看图：${{ off: "不看", cloud: "云端看", local: "本机看（只看指定的文件夹）" }[p.images]}`);
  }
  if (typeof p.addImageFolder === "string" && p.addImageFolder.trim()) {
    const dir = p.addImageFolder.trim().replace(/^"|"$/g, "");
    saveFileIndexSettings({ imageFolders: Array.from(new Set([...fileIndexSettings().imageFolders, dir])) });
  }
  if (typeof p.removeImageFolder === "string") saveFileIndexSettings({ imageFolders: fileIndexSettings().imageFolders.filter((d) => d !== p.removeImageFolder) });
  if (p.markFolder && typeof p.markFolder.path === "string") markFolderOwner(p.markFolder.path, p.markFolder.owner);
  if (p.redoHabits) { const d = fileIndexDb(); if (d) void refreshHabits(d, true).then(() => pushFileIndex(null)); }
  if (rescan) void runFileJob("force");
  else void lookAtImages();
  pushFileIndex(null);
}
