import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type http from "node:http";
import zlib from "node:zlib";
import { patchAvatarSettings } from "./avatarStore";
import { handleDeskScreenHttpRequest } from "./deskScreen";
import { DESK_UI_REV } from "./deskScreen/templates";
import { saveCapturedAvatarPortrait } from "./embodiment/activeAvatar";

function makeTinyPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((1 + width * 4) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const p = row + 1 + x * 4;
      raw[p] = rgb[0];
      raw[p + 1] = rgb[1];
      raw[p + 2] = rgb[2];
      raw[p + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function callDeskHttp(method: string, reqUrl: string): Promise<{
  handled: boolean;
  status: number;
  headers: Record<string, string | number | string[]>;
  body: Buffer;
}> {
  const req = new EventEmitter() as unknown as http.IncomingMessage;
  req.method = method;
  req.url = reqUrl;
  req.headers = {};
  (req as unknown as { socket: { remoteAddress: string } }).socket = { remoteAddress: "127.0.0.1" };

  let status = 200;
  let headers: Record<string, string | number | string[]> = {};
  const chunks: Buffer[] = [];
  const res = {
    writeHead(code: number, hdrs?: Record<string, string | number | string[]>) {
      status = code;
      headers = hdrs ?? {};
      return res;
    },
    write(chunk: Buffer | string) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return res;
    },
  } as unknown as http.ServerResponse;

  const handled = await handleDeskScreenHttpRequest(req, res);
  return { handled, status, headers, body: Buffer.concat(chunks) };
}

test("副屏快照在切换桌宠形象或更新抓拍肖像后立即失效缓存并同步最新头像", async () => {
  const urlA = "/models/desk-test-a/a.iki";
  const urlB = "/models/desk-test-b/b.iki";
  assert.equal(saveCapturedAvatarPortrait(urlA, makeTinyPng(16, 16, [255, 80, 80]), { pose: "idle", bodyForm: "chibi" }).ok, true);
  assert.equal(saveCapturedAvatarPortrait(urlB, makeTinyPng(16, 28, [80, 140, 255]), { pose: "idle", bodyForm: "humanoid" }).ok, true);

  patchAvatarSettings({ current: urlA });
  const r1 = await callDeskHttp("GET", "/api/desk/snapshot");
  assert.equal(r1.handled, true);
  assert.equal(r1.status, 200);
  const snap1 = JSON.parse(r1.body.toString("utf8")) as { uiRev: string; avatar: { label: string; bodyForm: string; versionHash: string; hasImage: boolean } };
  assert.equal(snap1.uiRev, DESK_UI_REV);
  assert.equal(snap1.avatar.label, "desk-test-a");
  assert.equal(snap1.avatar.bodyForm, "chibi");
  assert.equal(snap1.avatar.hasImage, true);

  // 立即切换形象（远小于 DESK_SNAP_CACHE_MS 2500ms），快照必须立刻反映新形象
  patchAvatarSettings({ current: urlB });
  const r2 = await callDeskHttp("GET", "/api/desk/snapshot");
  const snap2 = JSON.parse(r2.body.toString("utf8")) as { avatar: { label: string; bodyForm: string; versionHash: string; hasImage: boolean } };
  assert.equal(snap2.avatar.label, "desk-test-b");
  assert.equal(snap2.avatar.bodyForm, "humanoid");
  assert.notEqual(snap2.avatar.versionHash, snap1.avatar.versionHash);

  // GET & HEAD /api/desk/avatar 均返回 200 且带正确缓存策略
  const avGet = await callDeskHttp("GET", `/api/desk/avatar?pose=idle&v=${encodeURIComponent(snap2.avatar.versionHash)}`);
  assert.equal(avGet.status, 200);
  assert.ok(avGet.body.length > 32);
  assert.match(String(avGet.headers["Cache-Control"] || ""), /immutable/);

  const avHead = await callDeskHttp("HEAD", `/api/desk/avatar?pose=idle`);
  assert.equal(avHead.status, 200);
  assert.equal(avHead.body.length, 0);
  assert.equal(String(avHead.headers["Cache-Control"] || ""), "no-store");
});

test("副屏页面 HTML 包含 SSE avatar 实时事件监听与头像加载失败自动重试逻辑", async () => {
  const page = await callDeskHttp("GET", "/desk");
  assert.equal(page.status, 200);
  const html = page.body.toString("utf8");
  assert.match(html, /es\.addEventListener\("avatar"/);
  assert.match(html, /bindPetAvatarImg/);
  assert.match(html, /data-failed-src/);
});
