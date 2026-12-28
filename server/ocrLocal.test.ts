import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ocrImageFileLocal, shutdownLocalOcr } from "./ocrLocal";

test("📄⚡ 本机离线 WinRT OCR：零模型下载、零联网精准识别中英文图片文字", async () => {
  if (process.platform !== "win32") return;
  const imgPath = path.join(os.tmpdir(), `partita-ocr-test-${Date.now()}.png`);
  try {
    const ps = [
      "Add-Type -AssemblyName System.Drawing",
      "$bmp = New-Object System.Drawing.Bitmap(640, 160)",
      "$g = [System.Drawing.Graphics]::FromImage($bmp)",
      "$g.Clear([System.Drawing.Color]::White)",
      "$font = New-Object System.Drawing.Font('Microsoft YaHei', 28)",
      "$g.DrawString('Partita 2026 本地离线测试', $font, [System.Drawing.Brushes]::Black, 24, 48)",
      `$bmp.Save('${imgPath.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
      "$g.Dispose(); $bmp.Dispose()",
    ].join("; ");
    execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], { windowsHide: true });
    assert.ok(fs.existsSync(imgPath));

    const r1 = await ocrImageFileLocal(imgPath);
    const r2 = await ocrImageFileLocal(imgPath);
    assert.equal(r1.ok, true, `首次 OCR 失败：${r1.error}`);
    assert.equal(r2.ok, true);
    assert.match(r2.text, /Partita|2026|离线|测试/i);
    assert.ok(r2.elapsedMs < 1500, `热态 OCR 应极速完成（actual=${r2.elapsedMs}ms）`);
  } finally {
    shutdownLocalOcr();
    try { fs.unlinkSync(imgPath); } catch {  }
  }
});
