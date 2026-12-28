import type http from "node:http";
import { BRAIN_PORT } from "../../shared/protocol";
import { isLoopback } from "../access";
import { lanAddresses } from "../phone/index";
import { livePhoneSessions } from "../phone/session";
import { getPetLifeSnapshot } from "../life/petLife";
import { getMood } from "../mood";
import { notifyPhonesAvatarChanged, requestDesktopPoseCaptureIfMissing } from "../phone/arSync";
import {
  readActiveAvatarImageForSync,
  resolveActiveAvatar,
  saveCapturedAvatarPortrait,
  setActiveAvatarBodyForm,
} from "./activeAvatar";

export function buildArCompanionHtml(): string {
  const active = resolveActiveAvatar();
  const safeLabel = active.label.replace(/[<>&"']/g, "");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover" />
<title>Partita · 实景 AR 空间陪伴（${safeLabel}）</title>
<style>
  :root {
    --gold: #d9a86c;
    --ink: #f4f1ea;
    --sub: #b7b2a8;
    --glass: rgba(14, 16, 22, 0.72);
    --line: rgba(255, 255, 255, 0.14);
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body {
    margin: 0; width: 100%; height: 100%; overflow: hidden;
    background: radial-gradient(circle at 50% 25%, #1d2236 0%, #090b12 72%);
    color: var(--ink);
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  }
  #cam {
    position: fixed; inset: 0; width: 100%; height: 100%;
    object-fit: cover; z-index: 0; background: #090b12;
  }
  .vignette {
    position: fixed; inset: 0; z-index: 1; pointer-events: none;
    background: radial-gradient(circle at 50% 50%, transparent 45%, rgba(0, 0, 0, 0.45) 100%);
  }
  .hud-top {
    position: fixed; top: max(12px, env(safe-area-inset-top)); left: 12px; right: 12px;
    z-index: 10; display: flex; justify-content: space-between; align-items: center; gap: 8px;
  }
  .pill {
    display: inline-flex; align-items: center; gap: 7px; padding: 6px 12px;
    border-radius: 999px; background: var(--glass); border: 1px solid var(--line);
    backdrop-filter: blur(14px); font-size: 12px; color: var(--ink);
  }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: #5bc493; box-shadow: 0 0 8px #5bc493; }
  .dot.off { background: #e0a958; box-shadow: none; }
  .btn {
    border: 1px solid var(--line); background: var(--glass); color: var(--ink);
    border-radius: 999px; padding: 6px 12px; font-size: 12px; cursor: pointer;
    backdrop-filter: blur(14px);
  }
  .btn.gold { background: rgba(217,168,108,0.22); border-color: rgba(217,168,108,0.6); color: #f6e7cf; }

  #stage {
    position: fixed; inset: 0; z-index: 5; touch-action: none;
  }
  #petAnchor {
    position: absolute; left: 50%; top: 64%;
    transform: translate(-50%, -100%);
    display: flex; flex-direction: column; align-items: center;
    cursor: grab; user-select: none;
  }
  #petAnchor:active { cursor: grabbing; }
  .bubble {
    max-width: min(270px, 78vw); padding: 9px 13px; margin-bottom: 10px;
    border-radius: 15px; background: rgba(15, 17, 24, 0.88);
    border: 1px solid rgba(217, 168, 108, 0.45);
    backdrop-filter: blur(16px); font-size: 13px; line-height: 1.48;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
    text-align: center;
  }
  .pet-body {
    width: 220px; height: 240px; display: flex; align-items: flex-end; justify-content: center;
    animation: arBreathe 3.8s ease-in-out infinite;
    transform-origin: bottom center;
    position: relative;
  }
  .pet-body.bounce { animation: arBounce 0.4s cubic-bezier(.22,.61,.36,1); }
  @keyframes arBreathe {
    0%, 100% { transform: translateY(0) scaleY(1); }
    50% { transform: translateY(-4px) scaleY(1.018); }
  }
  @keyframes arBounce {
    0% { transform: scale(1, 1); }
    35% { transform: scale(1.07, 0.93); }
    70% { transform: scale(0.97, 1.04); }
    100% { transform: scale(1, 1); }
  }
  #avatarImg {
    max-width: 100%; max-height: 100%; object-fit: contain;
    filter: drop-shadow(0 12px 24px rgba(0, 0, 0, 0.55));
    pointer-events: none; user-select: none;
  }
  .emo-tag {
    margin-top: 4px;
    font-size: 11px; padding: 3px 10px; border-radius: 999px;
    background: rgba(15, 17, 24, 0.78); border: 1px solid rgba(217, 168, 108, 0.36);
    color: #f6e7cf; letter-spacing: 0.03em;
  }
  .ground-shadow {
    width: 148px; height: 24px; margin-top: -12px; border-radius: 50%;
    background: radial-gradient(ellipse at center, rgba(0,0,0,0.65) 0%, rgba(0,0,0,0) 74%);
    pointer-events: none;
  }
  .hud-bottom {
    position: fixed; left: 12px; right: 12px; bottom: max(14px, env(safe-area-inset-bottom));
    z-index: 10; display: flex; flex-direction: column; gap: 8px;
  }
  .scale-row {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 6px 12px; border-radius: 12px; background: var(--glass);
    border: 1px solid var(--line); backdrop-filter: blur(14px); font-size: 11px; color: var(--sub);
  }
  .scale-row input[type=range] { flex: 1; accent-color: var(--gold); }
  .chat-bar {
    display: flex; gap: 8px; padding: 6px; border-radius: 999px;
    background: rgba(15, 17, 24, 0.88); border: 1px solid var(--line);
    backdrop-filter: blur(18px);
  }
  .chat-bar input {
    flex: 1; border: 0; background: transparent; color: var(--ink);
    padding: 8px 12px; font-size: 14px; outline: none;
  }
  .chat-bar button {
    border: 0; border-radius: 999px; padding: 8px 16px;
    background: var(--gold); color: #1a130b; font-weight: 600; font-size: 13px; cursor: pointer;
  }
</style>
</head>
<body>
  <video id="cam" autoplay playsinline muted></video>
  <div class="vignette"></div>

  <div class="hud-top">
    <div class="pill"><span id="connDot" class="dot off"></span><span id="connTxt">连接大脑中…</span></div>
    <div style="display:flex;gap:6px">
      <button id="camBtn" class="btn gold" type="button">开启实景摄像头</button>
      <button id="xrBtn" class="btn" type="button" style="display:none">WebXR</button>
    </div>
  </div>

  <div id="stage">
    <div id="petAnchor">
      <div id="bubble" class="bubble">点桌面任意位置可以把我放上去，拖动可挪位～</div>
      <div id="petBody" class="pet-body">
        <img id="avatarImg" src="/api/embodiment/avatar-portrait?state=idle&v=${encodeURIComponent(active.versionHash)}" alt="${safeLabel}" />
      </div>
      <div class="ground-shadow"></div>
      <span id="emoTag" class="emo-tag">${safeLabel}</span>
    </div>
  </div>

  <div class="hud-bottom">
    <div class="scale-row">
      <span>大小</span>
      <input id="scaleSlider" type="range" min="0.55" max="1.95" step="0.05" value="1" />
      <span id="xrHint">已绑定当前形象：${safeLabel}（${active.kind.toUpperCase()}）</span>
    </div>
    <form id="chatForm" class="chat-bar">
      <input id="chatInput" placeholder="对着实景里的她说句话…" autocomplete="off" />
      <button type="submit">发送</button>
    </form>
  </div>

<script>
(function () {
  const cam = document.getElementById("cam");
  const camBtn = document.getElementById("camBtn");
  const xrBtn = document.getElementById("xrBtn");
  const xrHint = document.getElementById("xrHint");
  const stage = document.getElementById("stage");
  const anchor = document.getElementById("petAnchor");
  const petBody = document.getElementById("petBody");
  const avatarImg = document.getElementById("avatarImg");
  const emoTag = document.getElementById("emoTag");
  const bubble = document.getElementById("bubble");
  const scaleSlider = document.getElementById("scaleSlider");
  const connDot = document.getElementById("connDot");
  const connTxt = document.getElementById("connTxt");
  const chatForm = document.getElementById("chatForm");
  const chatInput = document.getElementById("chatInput");

  let posX = window.innerWidth * 0.5;
  let posY = window.innerHeight * 0.66;
  let scale = 1;
  let dragging = false;
  let moved = false;
  let avatarMeta = null;

  const EMO_CN = {
    neutral: "平静", happy: "开心", curious: "好奇", sad: "低落",
    surprised: "惊讶", angry: "气鼓鼓", shy: "害羞", sleepy: "犯困"
  };

  function applyPose() {
    anchor.style.left = posX + "px";
    anchor.style.top = posY + "px";
    petBody.style.transform = "scale(" + scale + ")";
  }
  applyPose();

  scaleSlider.addEventListener("input", () => {
    scale = Number(scaleSlider.value) || 1;
    applyPose();
  });

  function setEmotionVisual(emo) {
    if (!emo) return;
    const label = EMO_CN[emo] || emo;
    emoTag.textContent = (avatarMeta ? avatarMeta.label + " · " : "") + label;
    if (avatarMeta && avatarMeta.states && avatarMeta.states.includes(emo)) {
      avatarImg.src = "/api/embodiment/avatar-portrait?state=" + encodeURIComponent(emo) + "&v=" + encodeURIComponent(avatarMeta.versionHash);
    }
  }

  function bouncePet(msg, emo) {
    petBody.classList.remove("bounce");
    void petBody.offsetWidth;
    petBody.classList.add("bounce");
    if (msg) bubble.textContent = msg;
    if (emo) setEmotionVisual(emo);
  }

  fetch("/api/embodiment/active-avatar").then((r) => r.json()).then((d) => {
    if (d && d.ok) {
      avatarMeta = d;
      emoTag.textContent = d.label;
      xrHint.textContent = "已绑定当前形象：" + d.label + "（" + String(d.kind || "").toUpperCase() + "）· 外出推荐用手机 App 原生 AR";
    }
  }).catch(() => {});

  stage.addEventListener("pointerdown", (e) => {
    const onPet = anchor.contains(e.target);
    dragging = true;
    moved = false;
    if (!onPet) {
      posX = e.clientX;
      posY = e.clientY;
      applyPose();
      bouncePet("好呀，我就待在这儿陪你～", "happy");
    }
  });
  stage.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    moved = true;
    posX = e.clientX;
    posY = e.clientY;
    applyPose();
  });
  stage.addEventListener("pointerup", () => {
    if (dragging && !moved) bouncePet("嗯哼，摸到我啦～", "happy");
    dragging = false;
  });

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      xrHint.textContent = "浏览器 HTTP 限制摄像头：外出请直接用手机端 App 原生 AR（支持 4G/5G 公网中继）";
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      cam.srcObject = stream;
      camBtn.textContent = "实景摄像头已开";
    } catch {
      xrHint.textContent = "摄像头未授权，已保持午夜桌面光影背景";
    }
  }
  camBtn.addEventListener("click", startCamera);

  if (navigator.xr && navigator.xr.isSessionSupported) {
    navigator.xr.isSessionSupported("immersive-ar").then((ok) => {
      if (ok) {
        xrBtn.style.display = "inline-block";
        xrBtn.textContent = "支持 WebXR AR";
      }
    }).catch(() => {});
  }

  fetch("/api/pet-life").then((r) => r.json()).then((d) => {
    if (d && d.current) {
      bubble.textContent = "刚才在" + d.current.spotLabel + d.current.activity + "，现在到你这边来啦～";
    }
  }).catch(() => {});

  const wsProto = location.protocol === "https:" ? "wss:" : "ws:";
  let ws = null;
  function connectBrain() {
    ws = new WebSocket(wsProto + "//" + location.host);
    ws.onopen = () => {
      connDot.classList.remove("off");
      connTxt.textContent = "已连上同一灵魂";
      ws.send(JSON.stringify({ type: "hello", payload: { role: "pet", client: "ar_web" } }));
    };
    ws.onclose = () => {
      connDot.classList.add("off");
      connTxt.textContent = "重连大脑中…";
      setTimeout(connectBrain, 2500);
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "reply" && msg.payload && msg.payload.text) {
          bouncePet(msg.payload.text, msg.payload.emotion);
        } else if (msg.type === "emotion" && msg.payload && msg.payload.emotion) {
          setEmotionVisual(msg.payload.emotion);
        } else if (msg.type === "reply_delta" && msg.payload && msg.payload.delta) {
          bubble.textContent = (bubble.textContent === "思考中…" ? "" : bubble.textContent) + msg.payload.delta;
        } else if (msg.type === "idle_thought" && msg.payload && msg.payload.text) {
          bouncePet(msg.payload.text, msg.payload.emotion);
        }
      } catch {}
    };
  }
  connectBrain();

  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text || !ws || ws.readyState !== 1) return;
    chatInput.value = "";
    bubble.textContent = "思考中…";
    ws.send(JSON.stringify({ type: "chat", payload: { text, source: "ar_web" } }));
  });
})();
</script>
</body>
</html>`;
}

export function getArCompanionUrls(port = BRAIN_PORT): { localUrl: string; lanUrls: string[] } {
  const ips = lanAddresses();
  return {
    localUrl: `http://127.0.0.1:${port}/ar`,
    lanUrls: ips.map((raw) => {
      const host = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      return `http://${host.includes(":") ? host : `${host}:${port}`}/ar`;
    }),
  };
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(payload));
}

export function handleArCompanionHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  let u: URL;
  try {
    u = new URL(req.url ?? "/", "http://127.0.0.1");
  } catch {
    sendJson(res, 400, { ok: false });
    return true;
  }
  const pathname = u.pathname;

  if (req.method === "GET" && pathname === "/ar") {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(buildArCompanionHtml());
    return true;
  }

  if (req.method === "GET" && pathname === "/api/embodiment/active-avatar") {
    const active = resolveActiveAvatar();
    sendJson(res, 200, {
      ok: true,
      id: active.id,
      url: active.url,
      label: active.label,
      kind: active.kind,
      bodyForm: active.bodyForm,
      versionHash: active.versionHash,
      hasPortrait: Boolean(active.portraitPath),
      states: active.states,
      portraitUrl: `/api/embodiment/avatar-portrait?state=idle&v=${encodeURIComponent(active.versionHash)}`,
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/embodiment/recapture") {
    if (!isLoopback(req.socket?.remoteAddress)) { sendJson(res, 403, { ok: false, error: "loopback only" }); return true; }
    requestDesktopPoseCaptureIfMissing(true);
    sendJson(res, 200, { ok: true, triggered: true });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/embodiment/body-form") {
    if (!isLoopback(req.socket?.remoteAddress)) { sendJson(res, 403, { ok: false, error: "loopback only" }); return true; }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 16_384) { tooBig = true; return; }
      chunks.push(c);
    });
    req.on("error", () => { if (!res.writableEnded) sendJson(res, 400, { ok: false }); });
    req.on("end", () => {
      if (tooBig) { sendJson(res, 413, { ok: false, error: "Payload Too Large" }); return; }
      try {
        const j = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { url?: string; bodyForm?: string };
        const form = j.bodyForm === "chibi" ? "chibi" : "humanoid";
        setActiveAvatarBodyForm(j.url || "", form);
        notifyPhonesAvatarChanged();
        const active = resolveActiveAvatar();
        sendJson(res, 200, { ok: true, bodyForm: active.bodyForm, versionHash: active.versionHash });
      } catch {
        sendJson(res, 400, { ok: false });
      }
    });
    return true;
  }

  if (req.method === "OPTIONS" && pathname.startsWith("/api/embodiment/")) {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return true;
  }

  if (req.method === "POST" && pathname === "/api/embodiment/avatar-portrait") {
    if (!isLoopback(req.socket?.remoteAddress)) { sendJson(res, 403, { ok: false, error: "loopback only" }); return true; }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= 2_400_000) chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks);
        let targetUrl = "";
        let pose = "idle";
        let bodyForm: "chibi" | "humanoid" | undefined;
        let pngBuf: Buffer | null = null;
        const ct = String(req.headers["content-type"] || "").toLowerCase();
        if (ct.includes("application/json")) {
          const j = JSON.parse(raw.toString("utf8")) as { url?: string; pose?: string; bodyForm?: string; dataUrl?: string };
          targetUrl = typeof j.url === "string" ? j.url : "";
          if (typeof j.pose === "string") pose = j.pose;
          if (j.bodyForm === "chibi" || j.bodyForm === "humanoid") bodyForm = j.bodyForm;
          const m = typeof j.dataUrl === "string" ? /^data:image\/(?:png|webp);base64,(.+)$/i.exec(j.dataUrl.trim()) : null;
          if (m) pngBuf = Buffer.from(m[1], "base64");
        } else if (raw.length > 32) {
          targetUrl = u.searchParams.get("url") || "";
          pose = u.searchParams.get("pose") || "idle";
          pngBuf = raw;
        }
        if (!pngBuf) {
          sendJson(res, 400, { ok: false, error: "invalid image payload" });
          return;
        }
        const saved = saveCapturedAvatarPortrait(targetUrl, pngBuf, { pose, bodyForm });
        if (!saved.ok) {
          sendJson(res, 400, { ok: false, error: "failed to save portrait" });
          return;
        }
        notifyPhonesAvatarChanged();
        sendJson(res, 200, { ok: true, pose: saved.pose, bodyForm: saved.bodyForm, versionHash: saved.versionHash });
      } catch {
        sendJson(res, 400, { ok: false, error: "bad request" });
      }
    });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/embodiment/avatar-portrait") {
    const state = u.searchParams.get("state") || "idle";
    void readActiveAvatarImageForSync(state).then((img) => {
      if (res.writableEnded) return;
      if (!img) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("avatar portrait not found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": img.mime,
        "Cache-Control": "public, max-age=3600",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(img.buf);
    }).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("avatar portrait error");
      }
    });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/embodiment/ar/status") {
    const urls = getArCompanionUrls();
    const life = getPetLifeSnapshot();
    const active = resolveActiveAvatar();
    const mood = (() => { try { return getMood(); } catch { return { valence: 0, arousal: 0 }; } })();
    const phones = livePhoneSessions().filter((s) => !s.closed && s.deviceKind !== "watch");
    sendJson(res, 200, {
      ok: true,
      ...urls,
      activeAvatar: {
        id: active.id,
        label: active.label,
        kind: active.kind,
        bodyForm: active.bodyForm,
        versionHash: active.versionHash,
        hasPortrait: Boolean(active.portraitPath),
        states: active.states,
        portraitUrl: `/api/embodiment/avatar-portrait?state=idle&v=${encodeURIComponent(active.versionHash)}`,
      },
      phoneAr: {
        ready: true,
        worksOutsideLan: true,
        connectedPhones: phones.length,
        via: phones[0]?.via ?? "offline",
      },
      currentLife: life.current,
      mood,
      capabilities: [
        "phone_native_ar_cloud_relay",
        "bound_active_avatar",
        "camera_passthrough",
        "gyro_parallax_anchor",
        "touch_to_place",
        "same_soul_ws",
      ],
    });
    return true;
  }

  return false;
}
