import type http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { allowedOrigin, isLoopback } from "./access";
import { invalidateKnownFacesCache, validateSingleFaceImage } from "./ownerFace";
import { dataPath } from "./paths";
import { importOptionalPackage } from "./system/optionalModules";

const MAX_FACE_BYTES = 30 * 1024 * 1024;

const dir = () => dataPath("people-faces");
const avatarDir = () => dataPath("people-avatars");
export function faceFile(id: number): string | null {
  if (!Number.isInteger(id) || id <= 0) return null;
  const f = path.join(dir(), `${id}.jpg`);
  return fs.existsSync(f) ? f : null;
}

export function hasFace(id: number): boolean { return faceFile(id) !== null; }

export function avatarFile(id: number): string | null {
  if (!Number.isInteger(id) || id <= 0) return null;
  const f = path.join(avatarDir(), `${id}.jpg`);
  return fs.existsSync(f) ? f : null;
}

export function hasAvatar(id: number): boolean { return avatarFile(id) !== null; }

export async function setPersonFace(id: number, image: Buffer): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0 || !image.length) return false;
  try {
    const sharpMod = await importOptionalPackage<any>("sharp", "local-connectors");
    const sharp = sharpMod?.default ?? sharpMod;
    if (!sharp) { console.warn("[人物形象] 未安装图像处理模块（local-connectors）"); return false; }
    const jpeg = await sharp(image, { failOn: "none" }).rotate().resize(512, 512, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    fs.mkdirSync(dir(), { recursive: true });
    const f = path.join(dir(), `${id}.jpg`);
    fs.writeFileSync(`${f}.part`, jpeg);
    fs.renameSync(`${f}.part`, f);
    invalidateKnownFacesCache();
    return true;
  } catch (e) { console.error("[人物形象] 存照片失败：", e instanceof Error ? e.message : e); return false; }
}

export async function setPersonAvatar(id: number, image: Buffer): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0 || !image.length) return false;
  try {
    const sharpMod = await importOptionalPackage<any>("sharp", "local-connectors");
    const sharp = sharpMod?.default ?? sharpMod;
    if (!sharp) { console.warn("[人物头像] 未安装图像处理模块（local-connectors）"); return false; }
    const jpeg = await sharp(image, { failOn: "none" }).rotate().resize(512, 512, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    fs.mkdirSync(avatarDir(), { recursive: true });
    const f = path.join(avatarDir(), `${id}.jpg`);
    fs.writeFileSync(`${f}.part`, jpeg);
    fs.renameSync(`${f}.part`, f);
    return true;
  } catch (e) { console.error("[人物头像] 存照片失败：", e instanceof Error ? e.message : e); return false; }
}

export function clearPersonAvatar(id: number): boolean {
  const f = avatarFile(id);
  if (!f) return false;
  try { fs.unlinkSync(f); return true; } catch { return false; }
}

export function clearPersonFace(id: number): boolean {
  const f = faceFile(id);
  if (!f) return false;
  try { fs.unlinkSync(f); invalidateKnownFacesCache(); return true; } catch { return false; }
}

export function mergePersonMedia(keep: number, drop: number): void {
  try {
    const df = faceFile(drop);
    if (df && !faceFile(keep)) {
      fs.mkdirSync(dir(), { recursive: true });
      fs.copyFileSync(df, path.join(dir(), `${keep}.jpg`));
    }
    if (df) clearPersonFace(drop);
  } catch {  }
  try {
    const da = avatarFile(drop);
    if (da && !avatarFile(keep)) {
      fs.mkdirSync(avatarDir(), { recursive: true });
      fs.copyFileSync(da, path.join(avatarDir(), `${keep}.jpg`));
    }
    if (da) clearPersonAvatar(drop);
  } catch {  }
}

export function dropFaces(personIds?: number[]): void {
  try {
    if (fs.existsSync(dir())) {
      if (!personIds) fs.rmSync(dir(), { recursive: true, force: true });
      else for (const id of personIds) clearPersonFace(id);
      invalidateKnownFacesCache();
    }
  } catch {  }
  try {
    if (fs.existsSync(avatarDir())) {
      if (!personIds) fs.rmSync(avatarDir(), { recursive: true, force: true });
      else for (const id of personIds) clearPersonAvatar(id);
    }
  } catch {  }
}

export function servePersonAvatar(req: http.IncomingMessage, res: http.ServerResponse): void {
  const id = Number(new URL(req.url ?? "", "http://x").searchParams.get("id"));
  const f = avatarFile(id);
  if (!f) { res.statusCode = 404; res.end(); return; }
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "no-cache");
  fs.createReadStream(f).pipe(res);
}

export async function handlePersonAvatarUpload(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const reply = (code: number, body: object) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
  };
  if (!isLoopback(req.socket.remoteAddress) || !allowedOrigin(req.headers.origin)) { reply(403, { error: "只收这台电脑自己的控制台传来的照片" }); return; }
  const id = Number(new URL(req.url ?? "", "http://x").searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) { reply(400, { error: "没说是谁" }); return; }
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      req.on("data", (c: Buffer) => { bytes += c.length; if (bytes > MAX_FACE_BYTES) { req.destroy(); reject(new Error("too_big")); } else chunks.push(c); });
      req.on("end", () => resolve());
      req.on("error", reject);
    });
  } catch (e) { reply(e instanceof Error && e.message === "too_big" ? 413 : 500, { error: e instanceof Error && e.message === "too_big" ? "图太大了（上限 30 MB）" : "没收下来" }); return; }
  const ok = await setPersonAvatar(id, Buffer.concat(chunks));
  reply(ok ? 200 : 400, ok ? { ok: true, id } : { error: "这张图解不开，换一张常见的 jpg / png 试试" });
}

export function servePersonFace(req: http.IncomingMessage, res: http.ServerResponse): void {
  const id = Number(new URL(req.url ?? "", "http://x").searchParams.get("id"));
  const f = faceFile(id);
  if (!f) { res.statusCode = 404; res.end(); return; }
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "no-cache");
  fs.createReadStream(f).pipe(res);
}

export async function handlePersonFaceUpload(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const reply = (code: number, body: object) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
  };
  if (!isLoopback(req.socket.remoteAddress) || !allowedOrigin(req.headers.origin)) { reply(403, { error: "只收这台电脑自己的控制台传来的照片" }); return; }
  const id = Number(new URL(req.url ?? "", "http://x").searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) { reply(400, { error: "没说是谁" }); return; }
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      req.on("data", (c: Buffer) => { bytes += c.length; if (bytes > MAX_FACE_BYTES) { req.destroy(); reject(new Error("too_big")); } else chunks.push(c); });
      req.on("end", () => resolve());
      req.on("error", reject);
    });
  } catch (e) { reply(e instanceof Error && e.message === "too_big" ? 413 : 500, { error: e instanceof Error && e.message === "too_big" ? "图太大了（上限 30 MB）" : "没收下来" }); return; }
  const rawBuf = Buffer.concat(chunks);
  const check = await validateSingleFaceImage(rawBuf);
  if (!check.ok) {
    reply(400, { error: check.message, faceRejected: true, reason: check.reason });
    return;
  }
  const ok = await setPersonFace(id, rawBuf);
  reply(ok ? 200 : 400, ok ? { ok: true } : { error: "这张图存不了，换一张照片试试" });
}
