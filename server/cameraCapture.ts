import crypto from "node:crypto";
import { WebSocket } from "ws";
import { privacyOn } from "./privacy";
import { send } from "./ws/hub";

interface CameraClient {
  socket: WebSocket;
  role: "pet" | "admin";
}

interface PendingSnap {
  resolve: (res: { ok: boolean; imageDataUrl?: string; sourceLabel?: string; error?: string }) => void;
  timer: NodeJS.Timeout;
  socket: WebSocket;
}

const cameraClients = new Map<WebSocket, CameraClient>();
const pendingSnaps = new Map<string, PendingSnap>();

export function registerCameraSnapClient(socket: WebSocket, role: "pet" | "admin"): void {
  cameraClients.set(socket, { socket, role });
}

export function unregisterCameraSnapClient(socket: WebSocket): void {
  cameraClients.delete(socket);
  for (const [id, p] of [...pendingSnaps.entries()]) {
    if (p.socket === socket) {
      clearTimeout(p.timer);
      pendingSnaps.delete(id);
      p.resolve({ ok: false, error: "前端连接断开，拍照已取消" });
    }
  }
}

export function hasPcCameraSnapClient(): boolean {
  for (const c of cameraClients.values()) {
    if (c.socket.readyState === WebSocket.OPEN) return true;
  }
  return false;
}

function pickCameraClient(): CameraClient | null {
  let adminFallback: CameraClient | null = null;
  for (const c of cameraClients.values()) {
    if (c.socket.readyState !== WebSocket.OPEN) continue;
    if (c.role === "pet") return c;
    if (!adminFallback) adminFallback = c;
  }
  return adminFallback;
}

export function requestPcCameraSnap(
  goal: string,
  timeoutMs = 15_000,
): Promise<{ ok: boolean; imageDataUrl?: string; sourceLabel?: string; error?: string }> {
  if (privacyOn()) {
    return Promise.resolve({ ok: false, error: "隐私模式开着，已拦截电脑摄像头拍照" });
  }
  const client = pickCameraClient();
  if (!client) {
    return Promise.resolve({ ok: false, error: "桌宠窗口和控制台都未打开，暂时没法调用电脑摄像头" });
  }
  const requestId = `cam_${crypto.randomBytes(6).toString("hex")}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingSnaps.delete(requestId);
      resolve({ ok: false, error: "等待电脑摄像头拍照超时（可能未授予摄像头权限）" });
    }, timeoutMs);
    timer.unref?.();
    pendingSnaps.set(requestId, { resolve, timer, socket: client.socket });
    send(client.socket, {
      type: "camera_capture_request",
      payload: { requestId, goal: String(goal || "眼前画面").slice(0, 80) },
    });
  });
}

export function resolvePcCameraSnap(payload: {
  requestId: string;
  ok: boolean;
  imageDataUrl?: string;
  sourceLabel?: string;
  error?: string;
}): void {
  const p = pendingSnaps.get(payload.requestId);
  if (!p) return;
  clearTimeout(p.timer);
  pendingSnaps.delete(payload.requestId);
  if (privacyOn()) {
    p.resolve({ ok: false, error: "隐私模式已开启，画面已丢弃" });
    return;
  }
  p.resolve({
    ok: payload.ok === true && !!payload.imageDataUrl,
    ...(payload.imageDataUrl ? { imageDataUrl: payload.imageDataUrl } : {}),
    ...(payload.sourceLabel ? { sourceLabel: payload.sourceLabel } : {}),
    ...(payload.error ? { error: payload.error } : {}),
  });
}
