import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function shortcutPathFor(target: string, desktop: string, taken: (p: string) => boolean): string {
  const base = path.basename(path.resolve(target)) || "做出来的东西";
  for (let i = 1; i < 50; i++) {
    const p = path.join(desktop, `${base}${i === 1 ? "" : ` (${i})`}.lnk`);
    if (!taken(p)) return p;
  }
  return path.join(desktop, `${base} (${Date.now()}).lnk`);
}

const MAKE_PS = `
$ErrorActionPreference = 'Stop'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:SL_LNK)
$s.TargetPath = $env:SL_TARGET
$s.Save()
'ok'
`;

export function makeShortcut(lnk: string, target: string): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== "win32") return Promise.resolve({ ok: false, error: "只有 Windows 能建快捷方式" });
  const encoded = Buffer.from(MAKE_PS, "utf16le").toString("base64");
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: 20_000, encoding: "utf8", env: { ...process.env, SL_LNK: lnk, SL_TARGET: target } },
      (err, stdout, stderr) => resolve(err || !/ok/.test(stdout) ? { ok: false, error: String(stderr || err?.message || "没建成").trim().slice(0, 200) } : { ok: true }));
  });
}

export async function syncOutShortcut(want: boolean, target: string, desktop: string, old: string): Promise<{ lnk: string; error?: string }> {
  const ours = old && fs.existsSync(old) ? old : "";
  const drop = () => { if (ours) { try { fs.unlinkSync(ours); } catch {  } } };
  if (!want || !target || path.resolve(target).toLowerCase() === path.resolve(desktop).toLowerCase()) {
    drop();
    return { lnk: "" };
  }
  try { fs.mkdirSync(target, { recursive: true }); } catch (e) { return { lnk: ours, error: `文件夹建不了：${e instanceof Error ? e.message : e}` }; }
  const desired = shortcutPathFor(target, desktop, (p) => p !== ours && fs.existsSync(p));
  if (ours && ours.toLowerCase() === desired.toLowerCase()) {
    const r = await makeShortcut(ours, target);
    return r.ok ? { lnk: ours } : { lnk: ours, error: r.error };
  }
  const r = await makeShortcut(desired, target);
  if (!r.ok) return { lnk: ours, error: r.error };
  drop();
  return { lnk: desired };
}
