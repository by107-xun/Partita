import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import http from "node:http";
import { downloadFfmpegViaTool, findFfmpegFiles, rankFfmpeg, toolFfmpegTarget } from "./ffmpeg";

async function sseServer(events: object[]): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/wxgf/install-ffmpeg") { res.statusCode = 404; res.end(); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [i, e] of events.entries()) res.write(`id: ${i}\nevent: x\ndata: ${JSON.stringify(e)}\n\n`);
    res.end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => srv.close() };
}

test("🎞 让工具下载 ffmpeg：转进度、认完成、认失败", async () => {
  const ok = await sseServer([{ stage: "download", detail: "已下载 1.0 / 2.0 MB", progress: 0.5 }, { stage: "done", detail: "", progress: 1 }]);
  const seen: string[] = [];
  try { assert.equal((await downloadFfmpegViaTool(ok.url, (t) => seen.push(t))).ok, true); } finally { ok.close(); }
  assert.deepEqual(seen, ["已下载 1.0 / 2.0 MB"]);
  const bad = await sseServer([{ stage: "error", message: "安装失败: 网络不通", progress: 0 }]);
  try {
    const r = await downloadFfmpegViaTool(bad.url, () => {});
    assert.equal(r.ok, false);
    assert.match(r.msg, /网络不通/);
  } finally { bad.close(); }
});

test("🎞 ffmpeg 放哪：源码版＝工具目录下的 tools，打包版＝exe 旁边的 tools", () => {
  assert.equal(toolFfmpegTarget("D:\\wx"), path.join("D:\\wx", "tools", "ffmpeg.exe"));
  assert.equal(toolFfmpegTarget("D:\\wx\\wechat_exp.exe"), path.join("D:\\wx", "tools", "ffmpeg.exe"));
  assert.equal(toolFfmpegTarget(""), null);
});

test("🎞 能解 H.265 的排前面，同档新版本在前", () => {
  const r = rankFfmpeg([
    { path: "a", mb: 30, version: "7.1", hevc: false },
    { path: "b", mb: 40, version: "3.0.1", hevc: true },
    { path: "c", mb: 70, version: "n6.1", hevc: true },
  ]);
  assert.deepEqual(r.map((x) => x.path), ["c", "b", "a"]);
});

test("🎞 找 ffmpeg.exe：几百 KB 的壳不要、太深的不找", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ff-"));
  try {
    const real = path.join(root, "bili", "ffmpeg");
    fs.mkdirSync(real, { recursive: true });
    fs.writeFileSync(path.join(real, "ffmpeg.exe"), Buffer.alloc(6 * 1024 * 1024));
    const shim = path.join(root, "shim");
    fs.mkdirSync(shim);
    fs.writeFileSync(path.join(shim, "ffmpeg.exe"), Buffer.alloc(400 * 1024));
    const deep = path.join(root, "a", "b", "c", "d");
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, "ffmpeg.exe"), Buffer.alloc(6 * 1024 * 1024));
    assert.deepEqual(await findFfmpegFiles([{ dir: root, depth: 2 }]), [path.join(real, "ffmpeg.exe")]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
