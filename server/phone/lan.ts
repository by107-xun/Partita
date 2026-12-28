import { WebSocket } from "ws";
import { PHONE_ID_RE } from "./envelope";
import { phoneById } from "./pairing";
import { PhoneSession, type PhoneSink } from "./session";

const HELLO_TIMEOUT_MS = 10_000;
const AUTH_FRAME_TIMEOUT_MS = 15_000;
const LAN_PING_MS = 25_000;

export function onPhoneLanSocket(socket: WebSocket, sink: PhoneSink, privacy: () => boolean): void {
  let session: PhoneSession | null = null;
  let authTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pongAlive = true;
  const clearAll = () => {
    clearTimeout(t);
    if (authTimer) { clearTimeout(authTimer); authTimer = null; }
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
  };
  const t = setTimeout(() => { if (!session) socket.close(4004, "hello timeout"); }, HELLO_TIMEOUT_MS);
  socket.on("pong", () => { pongAlive = true; });
  socket.on("message", (data, isBinary) => {
    pongAlive = true;
    if (!session) {
      if (isBinary) { socket.close(4004, "bad hello"); return; }
      let m: { t?: string; id?: string } = {};
      try { m = JSON.parse(String(data)); } catch {  }
      const phone = m.t === "hello" && typeof m.id === "string" && PHONE_ID_RE.test(m.id) ? phoneById(m.id) : undefined;
      if (!phone) { console.warn("[手机·直连] 不认识的手机，断开"); socket.close(4003, "denied"); return; }
      clearTimeout(t);
      session = new PhoneSession(phone, {
        via: "lan",
        send: (frame) => {
          if (socket.readyState !== WebSocket.OPEN) return false;
          try { socket.send(frame); return true; } catch { return false; }
        },
        close: () => socket.close(4003, "closed"),
      }, sink, privacy);
      authTimer = setTimeout(() => {
        if (!session?.ready) socket.close(4004, "auth timeout");
      }, AUTH_FRAME_TIMEOUT_MS);
      authTimer.unref?.();
      pingTimer = setInterval(() => {
        if (socket.readyState !== WebSocket.OPEN) { clearAll(); return; }
        if (!pongAlive) {
          clearAll();
          try { socket.terminate(); } catch {  }
          return;
        }
        pongAlive = false;
        try { socket.ping(); } catch {  }
      }, LAN_PING_MS);
      pingTimer.unref?.();
      return;
    }
    if (!isBinary) return;
    session.onFrame(data as Buffer);
    if (session.ready && authTimer) { clearTimeout(authTimer); authTimer = null; }
  });
  socket.on("close", () => { clearAll(); session?.dropped(); });
  socket.on("error", () => {  });
}
