#!/usr/bin/env python3
import argparse
import base64
import ctypes
from ctypes import wintypes
import json
import math
import os
import queue
import sys
import threading
import time
from collections import deque
from pathlib import Path
from urllib.request import urlretrieve

import cv2
import numpy as np
import mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

try:
    cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_ERROR)
except AttributeError:
    pass

MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/"
    "hand_landmarker/float16/1/hand_landmarker.task"
)
DEFAULT_MODEL_PATH = Path(__file__).resolve().parent.parent / "models" / "hand_landmarker.task"

try:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

def emit(obj: dict) -> None:
    try:
        sys.stdout.write(json.dumps(obj, ensure_ascii=True) + "\n")
        sys.stdout.flush()
    except Exception:
        pass

user32 = ctypes.windll.user32 if os.name == "nt" else None
dwmapi = ctypes.windll.dwmapi if os.name == "nt" else None

DWMWA_CLOAKED = 14
GWL_EXSTYLE = -20
GW_OWNER = 4
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_NOACTIVATE = 0x08000000
SW_RESTORE = 9
_WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM) if os.name == "nt" else None
_win_ring_order: list[int] = []

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
MOUSEEVENTF_WHEEL = 0x0800
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

ULONG_PTR = ctypes.c_uint64 if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_uint32

class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", ctypes.c_long),
        ("dy", ctypes.c_long),
        ("mouseData", ctypes.c_ulong),
        ("dwFlags", ctypes.c_ulong),
        ("time", ctypes.c_ulong),
        ("dwExtraInfo", ULONG_PTR),
    ]

class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", ctypes.c_ushort),
        ("wScan", ctypes.c_ushort),
        ("dwFlags", ctypes.c_ulong),
        ("time", ctypes.c_ulong),
        ("dwExtraInfo", ULONG_PTR),
    ]

class _INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT)]

class INPUT(ctypes.Structure):
    _fields_ = [("type", ctypes.c_ulong), ("u", _INPUT_UNION)]

def _send_inputs(*inputs: INPUT) -> None:
    if not user32:
        return
    arr = (INPUT * len(inputs))(*inputs)
    user32.SendInput(len(inputs), ctypes.byref(arr), ctypes.sizeof(INPUT))

def screen_size() -> tuple[int, int]:
    if not user32:
        return (1920, 1080)
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass
    return (int(user32.GetSystemMetrics(0)) or 1920, int(user32.GetSystemMetrics(1)) or 1080)

def win_mouse_wheel(delta: int) -> None:
    if delta == 0:
        return
    inp = INPUT(
        type=INPUT_MOUSE,
        u=_INPUT_UNION(mi=MOUSEINPUT(dx=0, dy=0, mouseData=delta & 0xFFFFFFFF, dwFlags=MOUSEEVENTF_WHEEL, time=0, dwExtraInfo=0)),
    )
    _send_inputs(inp)

class POINT(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]

def cursor_in_foreground_window() -> bool:
    """判断鼠标光标当前是否停留在前台焦点窗口内（若光标停在桌面/任务栏/桌宠上，滚轮会滚不到目标网页）。"""
    if not user32:
        return True
    try:
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return True
        pt = POINT()
        rc = RECT()
        if not user32.GetCursorPos(ctypes.byref(pt)):
            return True
        if not user32.GetWindowRect(hwnd, ctypes.byref(rc)):
            return True
        return rc.left <= pt.x <= rc.right and rc.top <= pt.y <= rc.bottom
    except Exception:
        return True

def win_smooth_scroll_page(direction: str, strength: float = 1.0) -> None:
    """丝滑翻屏：光标在前台窗口内走 6 步惯性滚轮，光标在窗口外自动改发 PageDown/PageUp 确保必能翻动当前正在看的窗口。"""
    if not cursor_in_foreground_window():
        win_press_combo(*NAMED_KEYS["page_down" if direction == "down" else "page_up"])
        return
    sign = -1 if direction == "down" else 1
    total = int(round(620 * max(0.5, min(2.2, strength))))
    steps = [0.22, 0.24, 0.20, 0.16, 0.11, 0.07]

    def _run():
        for w in steps:
            win_mouse_wheel(int(round(sign * total * w)))
            time.sleep(0.022)

    threading.Thread(target=_run, daemon=True).start()

def win_list_app_windows() -> list[tuple[int, str]]:
    """枚举当前任务栏可切换的真实顶层窗口（过滤隐身 UWP、工具浮窗、桌面外壳与 Partita 桌宠自身）。"""
    if not user32 or not _WNDENUMPROC:
        return []
    found: list[tuple[int, str]] = []

    def _cb(hwnd, _lp):
        try:
            if not user32.IsWindowVisible(hwnd):
                return True
            if user32.GetWindow(hwnd, GW_OWNER):
                return True
            ex = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
            if (ex & WS_EX_TOOLWINDOW) or (ex & WS_EX_NOACTIVATE):
                return True
            if dwmapi is not None:
                cloaked = ctypes.c_int(0)
                if dwmapi.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, ctypes.byref(cloaked), ctypes.sizeof(cloaked)) == 0 and cloaked.value != 0:
                    return True
            ln = user32.GetWindowTextLengthW(hwnd)
            if ln <= 0:
                return True
            buf = ctypes.create_unicode_buffer(ln + 1)
            user32.GetWindowTextW(hwnd, buf, ln + 1)
            title = buf.value.strip()
            if not title or title in ("Program Manager", "Microsoft Text Input Application", "Windows Input Experience"):
                return True
            if "partita" in title.lower():
                return True
            found.append((int(hwnd), title))
        except Exception:
            pass
        return True

    user32.EnumWindows(_WNDENUMPROC(_cb), 0)
    live_map = {h: t for h, t in found}
    _win_ring_order[:] = [h for h in _win_ring_order if h in live_map]
    for h, _ in found:
        if h not in _win_ring_order:
            _win_ring_order.append(h)
    return [(h, live_map[h]) for h in _win_ring_order]

def win_cycle_window(direction: str) -> str:
    """真正循环切换上一个/下一个窗口（支持多窗口 A→B→C→D 及逆向 D→C→B→A，并自动还原最小化窗口）。"""
    if not user32:
        return ""
    wins = win_list_app_windows()
    if len(wins) < 2:
        return wins[0][1] if wins else ""
    fg = int(user32.GetForegroundWindow() or 0)
    idx = -1
    for i, (h, _) in enumerate(wins):
        if h == fg:
            idx = i
            break
    if idx < 0:
        target_idx = 0 if direction == "next" else len(wins) - 1
    else:
        target_idx = (idx + 1) % len(wins) if direction == "next" else (idx - 1) % len(wins)
    target_hwnd, target_title = wins[target_idx]
    try:
        if user32.IsIconic(target_hwnd):
            user32.ShowWindow(target_hwnd, SW_RESTORE)
        _send_inputs(win_key_vk(0x12, False), win_key_vk(0x12, True))
        user32.BringWindowToTop(target_hwnd)
        user32.SetForegroundWindow(target_hwnd)
    except Exception:
        if direction == "next":
            win_press_combo(0x12, 0x1B)
        else:
            win_press_combo(0x12, 0x10, 0x1B)
    return target_title

def win_key_vk(vk: int, up: bool = False) -> INPUT:
    return INPUT(
        type=INPUT_KEYBOARD,
        u=_INPUT_UNION(ki=KEYBDINPUT(wVk=vk, wScan=0, dwFlags=KEYEVENTF_KEYUP if up else 0, time=0, dwExtraInfo=0)),
    )

def win_press_combo(*vks: int) -> None:
    downs = [win_key_vk(k, False) for k in vks]
    ups = [win_key_vk(k, True) for k in reversed(vks)]
    _send_inputs(*downs, *ups)

def win_type_text(text: str) -> None:
    if not text:
        return
    inps: list[INPUT] = []
    for ch in text:
        code = ord(ch)
        if code == 10:
            inps.append(win_key_vk(0x0D, False))
            inps.append(win_key_vk(0x0D, True))
        else:
            inps.append(INPUT(type=INPUT_KEYBOARD, u=_INPUT_UNION(ki=KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE, time=0, dwExtraInfo=0))))
            inps.append(INPUT(type=INPUT_KEYBOARD, u=_INPUT_UNION(ki=KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0))))
    if inps:
        _send_inputs(*inps)

NAMED_KEYS = {
    "enter": (0x0D,),
    "backspace": (0x08,),
    "space": (0x20,),
    "tab": (0x09,),
    "esc": (0x1B,),
    "page_up": (0x21,),
    "page_down": (0x22,),
    "up": (0x26,),
    "down": (0x28,),
    "left": (0x25,),
    "right": (0x27,),
    "copy": (0x11, 0x43),
    "paste": (0x11, 0x56),
    "undo": (0x11, 0x5A),
    "select_all": (0x11, 0x41),
    "win_d": (0x5B, 0x44),
    "alt_tab": (0x12, 0x09),
    "play_pause": (0xB3,),
    "next_track": (0xB0,),
    "prev_track": (0xB1,),
    "vol_up": (0xAF,),
    "vol_down": (0xAE,),
    "vol_mute": (0xAD,),
}

_GAMMA_LUT_LOW = np.array([min(255, int(((i / 255.0) ** 0.58) * 255.0 + 0.5)) for i in range(256)], dtype=np.uint8)
_GAMMA_LUT_VERY_LOW = np.array([min(255, int(((i / 255.0) ** 0.46) * 255.0 + 0.5)) for i in range(256)], dtype=np.uint8)

def boost_for_hand_detection(bgr_img, mean_luma: float):
    """仅对送入 MediaPipe 的检测副本做暗光伽马提亮（<0.2ms 查表，绝不污染环境光亮度测量），大幅提升暗室/远距离见手率。"""
    if mean_luma < 52.0:
        return cv2.LUT(bgr_img, _GAMMA_LUT_VERY_LOW)
    if mean_luma < 88.0:
        return cv2.LUT(bgr_img, _GAMMA_LUT_LOW)
    return bgr_img

def dist2d(a, b) -> float:
    return math.hypot(a.x - b.x, a.y - b.y)

def finger_states(lm) -> tuple[bool, bool, bool, bool, bool]:
    """全角度兼容：返回 (thumb, index, middle, ring, pinky) 是否伸直。"""
    wrist = lm[0]
    palm = max(0.05, dist2d(wrist, lm[9]))
    thumb = dist2d(lm[4], lm[17]) > palm * 0.86 and dist2d(lm[4], lm[5]) > palm * 0.44
    idx = dist2d(wrist, lm[8]) > dist2d(wrist, lm[6]) * 1.14
    mid = dist2d(wrist, lm[12]) > dist2d(wrist, lm[10]) * 1.14
    ring = dist2d(wrist, lm[16]) > dist2d(wrist, lm[14]) * 1.13
    pinky = dist2d(wrist, lm[20]) > dist2d(wrist, lm[18]) * 1.13
    return (thumb, idx, mid, ring, pinky)

def compute_anti_backlight_luma(frame_bgr) -> int | None:
    """与 shared/cameraAmbientLogic.ts 完全对齐的抗逆光桌面环境亮度（0..255，耗时 <0.1ms）。"""
    try:
        tiny = cv2.resize(frame_bgr, (32, 18), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(tiny, cv2.COLOR_BGR2GRAY)
        h, w = gray.shape
        top_end = max(1, h // 3)
        side_w = max(1, w // 4)
        bg = []
        for y in range(h):
            row = gray[y]
            for x in range(w):
                if y < top_end or x < side_w or x >= w - side_w:
                    bg.append(int(row[x]))
        if not bg:
            return None
        bg.sort()
        n = len(bg)
        p35 = bg[min(n - 1, int(n * 0.35))]
        p90 = bg[min(n - 1, int(n * 0.90))]
        backlit = p90 >= 175 and (p90 - p35) >= 85
        if backlit:
            end = max(1, int(n * 0.65))
            avg65 = sum(bg[:end]) / end
            val = round(avg65 * 0.5 + p35 * 0.5)
        else:
            end = max(1, int(n * 0.80))
            val = round(sum(bg[:end]) / end)
        return max(0, min(255, int(val)))
    except Exception:
        return None

def encode_probe_jpeg_data_url(frame_bgr, is_dim: bool) -> str:
    try:
        q = 88 if is_dim else 76
        ok, buf = cv2.imencode(".jpg", frame_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), q])
        if not ok:
            return ""
        b64 = base64.b64encode(buf.tobytes()).decode("ascii")
        return f"data:image/jpeg;base64,{b64}"
    except Exception:
        return ""

def light_zone(luma: int) -> str:
    if luma < 40:
        return "dark"
    if luma < 60:
        return "dim"
    if luma < 110:
        return "normal"
    return "bright"

def ensure_model(model_path: Path) -> Path:
    if model_path.exists() and model_path.stat().st_size > 1_000_000:
        return model_path
    model_path.parent.mkdir(parents=True, exist_ok=True)
    urlretrieve(MODEL_URL, str(model_path))
    return model_path

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["full", "boot", "hud"], default="full")
    parser.add_argument("--remote-profile", choices=["browse", "media", "slides"], default="browse")
    parser.add_argument("--scroll-strength", type=float, default=1.0)
    parser.add_argument("--camera", type=int, default=0)
    parser.add_argument("--max-sec", type=float, default=0.0, help=">0 时超时自动退出（用于 boot 模式防忘记释放摄像头）")
    parser.add_argument("--model", type=str, default=str(DEFAULT_MODEL_PATH))
    args = parser.parse_args()

    mode = args.mode
    remote_profile = args.remote_profile
    scroll_strength = max(0.5, min(2.2, float(args.scroll_strength)))
    preview_on = False
    stop_flag = False
    cmd_q: queue.Queue[dict] = queue.Queue()

    def stdin_reader():
        nonlocal stop_flag
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
                if msg.get("op") == "stop":
                    stop_flag = True
                    break
                cmd_q.put(msg)
            except Exception:
                pass
        stop_flag = True

    threading.Thread(target=stdin_reader, daemon=True).start()

    try:
        model_file = ensure_model(Path(args.model))
        base_opts = mp_python.BaseOptions(model_asset_buffer=model_file.read_bytes())
        options = mp_vision.HandLandmarkerOptions(
            base_options=base_opts,
            running_mode=mp_vision.RunningMode.VIDEO,
            num_hands=1,
            min_hand_detection_confidence=0.40,
            min_hand_presence_confidence=0.40,
            min_tracking_confidence=0.42,
        )
        landmarker = mp_vision.HandLandmarker.create_from_options(options)
    except Exception as e:
        emit({"event": "error", "code": "model_init", "message": str(e)})
        return

    if os.name == "nt":
        time.sleep(0.45)

    cap = None
    for attempt in range(14):
        if stop_flag:
            break
        backend = cv2.CAP_DSHOW if os.name == "nt" else cv2.CAP_ANY
        cand = cv2.VideoCapture(args.camera, backend)
        if cand.isOpened():
            cand.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
            cand.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
            cand.set(cv2.CAP_PROP_FRAME_HEIGHT, 360)
            cand.set(cv2.CAP_PROP_FPS, 30)
            cand.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            ok0, f0 = cand.read()
            t_p1 = time.monotonic()
            ok1, f1 = cand.read()
            dt1 = time.monotonic() - t_p1
            t_p2 = time.monotonic()
            ok2, f2 = cand.read()
            dt2 = time.monotonic() - t_p2
            mean_ok = (ok2 and f2 is not None and float(f2.mean()) > 2.0) or (ok1 and f1 is not None and float(f1.mean()) > 2.0)
            if ok1 and ok2 and dt1 < 0.35 and dt2 < 0.35 and mean_ok:
                cap = cand
                break
            cand.release()
        else:
            cand.release()
        time.sleep(0.28)
    if cap is None or not cap.isOpened():
        emit({"event": "error", "code": "camera_unavailable", "message": "无法打开摄像头（桌宠或其它程序仍在占用，请稍后再试）"})
        return

    sw, sh = screen_size()

    hand_hist: deque[tuple[float, float, float]] = deque(maxlen=16)
    hand_entered_at = 0.0
    last_swipe_t = 0.0
    palm_hold_since = 0.0
    palm_hold_anchor: tuple[float, float] | None = None
    palm_fired = False
    last_play_pause_t = 0.0

    thumb_dir: str | None = None
    thumb_since = 0.0
    last_vol_step_t = 0.0

    point_dir: str | None = None
    point_since = 0.0
    last_win_switch_t = 0.0

    ok_since = 0.0

    scroll_anchor_y: float | None = None
    scroll_rem = 0.0
    page_step_rem = 0.0
    boot_pinch_active = False
    cur_pose = "none"
    last_preview_t = 0.0
    last_ts_ms = 0
    started_at = time.monotonic()
    fps_frames = 0
    fps_t0 = time.monotonic()
    measured_fps = 0.0
    cached_frame_mean = 100.0

    last_env_sample_t = 0.0
    last_probe_emit_t = 0.0
    settled_luma: int | None = None
    pending_luma_dir: str | None = None
    pending_luma_streak = 0
    burst_luma_left = 0
    burst_luma_dir: str | None = None
    last_luma_emit_t = 0.0

    def set_pose(next_pose: str) -> None:
        nonlocal cur_pose
        if next_pose != cur_pose:
            cur_pose = next_pose
            emit({"event": "pose", "pose": cur_pose, "mode": mode, "remoteProfile": remote_profile})

    def fire_macro(action: str, label: str, execute_fn) -> None:
        if mode == "full":
            execute_fn()
        emit({"event": "action", "action": action, "label": label, "remoteProfile": remote_profile})

    emit({
        "event": "ready",
        "mode": mode,
        "remoteProfile": remote_profile,
        "scrollStrength": scroll_strength,
        "screen": [sw, sh],
    })

    try:
        while not stop_flag:
            now = time.monotonic()
            if args.max_sec > 0 and (now - started_at) >= args.max_sec:
                emit({"event": "timeout_exit", "mode": mode})
                break

            while not cmd_q.empty():
                c = cmd_q.get_nowait()
                op = c.get("op")
                if op == "set_mode" and c.get("mode") in ("full", "boot", "hud"):
                    mode = c["mode"]
                    hand_hist.clear()
                    scroll_anchor_y = None
                    emit({"event": "state", "mode": mode, "remoteProfile": remote_profile, "scrollStrength": scroll_strength, "pose": cur_pose})
                elif op == "set_config":
                    if c.get("remoteProfile") in ("browse", "media", "slides"):
                        remote_profile = c["remoteProfile"]
                    if isinstance(c.get("scrollStrength"), (int, float)):
                        scroll_strength = max(0.5, min(2.2, float(c["scrollStrength"])))
                    emit({"event": "state", "mode": mode, "remoteProfile": remote_profile, "scrollStrength": scroll_strength, "pose": cur_pose})
                elif op == "set_preview":
                    preview_on = bool(c.get("enabled"))
                elif op == "type_text":
                    win_type_text(str(c.get("text") or ""))
                elif op == "key":
                    vks = NAMED_KEYS.get(str(c.get("name") or "").lower())
                    if vks:
                        win_press_combo(*vks)

            ok, raw_frame = cap.read()
            if not ok or raw_frame is None:
                time.sleep(0.02)
                continue

            if mode != "boot" and (now - last_env_sample_t) >= 1.5:
                last_env_sample_t = now
                luma = compute_anti_backlight_luma(raw_frame)
                if luma is not None:
                    now_wall_ms = int(time.time() * 1000)
                    need_periodic_probe = (now - last_probe_emit_t) >= 20.0
                    if settled_luma is None:
                        settled_luma = luma
                        last_probe_emit_t = now
                        last_luma_emit_t = now
                        emit({
                            "event": "env_probe",
                            "luma": luma,
                            "imageDataUrl": encode_probe_jpeg_data_url(raw_frame, luma < 45),
                            "capturedAt": now_wall_ms,
                        })
                    elif burst_luma_left > 0 and burst_luma_dir and (now - last_luma_emit_t) >= 1.8:
                        burst_luma_left = 0
                        d_burst = burst_luma_dir
                        burst_luma_dir = None
                        settled_luma = luma
                        last_luma_emit_t = now
                        if d_burst == "darker" or light_zone(luma) in ("dark", "dim"):
                            last_probe_emit_t = now
                            emit({
                                "event": "env_probe",
                                "luma": luma,
                                "imageDataUrl": encode_probe_jpeg_data_url(raw_frame, luma < 45),
                                "capturedAt": now_wall_ms,
                            })
                        else:
                            emit({"event": "env_luma", "luma": luma, "capturedAt": now_wall_ms})
                    else:
                        delta = luma - settled_luma
                        crossed = light_zone(luma) != light_zone(settled_luma)
                        sig = (crossed and abs(delta) >= 6) or abs(delta) >= 14
                        if sig:
                            cur_dir = "darker" if delta < 0 else "brighter"
                            if pending_luma_dir == cur_dir:
                                pending_luma_streak += 1
                            else:
                                pending_luma_dir = cur_dir
                                pending_luma_streak = 1
                            if pending_luma_streak >= 2:
                                pending_luma_streak = 0
                                pending_luma_dir = None
                                burst_luma_left = 1
                                burst_luma_dir = cur_dir
                                last_luma_emit_t = now
                                if cur_dir == "darker" or light_zone(luma) in ("dark", "dim"):
                                    last_probe_emit_t = now
                                    emit({
                                        "event": "env_probe",
                                        "luma": luma,
                                        "imageDataUrl": encode_probe_jpeg_data_url(raw_frame, luma < 45),
                                        "capturedAt": now_wall_ms,
                                    })
                                else:
                                    emit({"event": "env_luma", "luma": luma, "capturedAt": now_wall_ms})
                        else:
                            pending_luma_dir = None
                            pending_luma_streak = 0
                            if not crossed:
                                settled_luma = int(round(settled_luma * 0.9 + luma * 0.1))
                            if need_periodic_probe:
                                last_probe_emit_t = now
                                last_luma_emit_t = now
                                settled_luma = luma
                                emit({
                                    "event": "env_probe",
                                    "luma": luma,
                                    "imageDataUrl": encode_probe_jpeg_data_url(raw_frame, luma < 45),
                                    "capturedAt": now_wall_ms,
                                })

            fps_frames += 1
            if fps_frames % 10 == 1:
                cached_frame_mean = float(raw_frame[::16, ::16].mean())
            if now - fps_t0 >= 2.0:
                measured_fps = round(fps_frames / max(0.1, now - fps_t0), 1)
                fps_frames = 0
                fps_t0 = now
            small = cv2.resize(raw_frame, (480, 270), interpolation=cv2.INTER_LINEAR)
            lit = boost_for_hand_detection(small, cached_frame_mean)
            frame = cv2.flip(lit, 1)
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
            ts_ms = max(last_ts_ms + 1, int((now - started_at) * 1000))
            last_ts_ms = ts_ms

            res = landmarker.detect_for_video(mp_img, ts_ms)
            if not res.hand_landmarks:
                if boot_pinch_active:
                    boot_pinch_active = False
                    emit({"event": "boot_pinch", "active": False})
                hand_hist.clear()
                hand_entered_at = 0.0
                palm_hold_since = 0.0
                palm_hold_anchor = None
                palm_fired = False
                thumb_dir = None
                thumb_since = 0.0
                point_dir = None
                point_since = 0.0
                ok_since = 0.0
                scroll_anchor_y = None
                scroll_rem = 0.0
                page_step_rem = 0.0
                set_pose("none")
                if preview_on and now - last_preview_t >= 0.09:
                    last_preview_t = now
                    emit({"event": "landmarks", "hand": False, "pose": cur_pose, "mode": mode, "fps": measured_fps})
                continue

            if hand_entered_at == 0.0:
                hand_entered_at = now

            lm = res.hand_landmarks[0]
            palm_size = max(0.055, dist2d(lm[0], lm[9]))
            thumb_u, idx_u, mid_u, ring_u, pinky_u = finger_states(lm)
            d_pinch_left = dist2d(lm[4], lm[8]) / palm_size
            cx = float(lm[9].x)
            cy = float(lm[9].y)

            if mode == "boot":
                hand_hist.append((now, cx, cy))
                if len(hand_hist) >= 3 and (now - last_swipe_t) > 0.70 and (now - hand_entered_at) >= 0.18:
                    t0, x0, _ = hand_hist[0]
                    dt_w = now - t0
                    dx_w = cx - x0
                    if 0.06 <= dt_w <= 0.40 and abs(dx_w) > max(0.12, palm_size * 1.1) and (idx_u or mid_u):
                        last_swipe_t = now
                        hand_hist.clear()
                        emit({"event": "boot_wave_skip", "dir": "right" if dx_w > 0 else "left"})
                pinch_now = d_pinch_left < (0.34 if not boot_pinch_active else 0.44)
                if pinch_now != boot_pinch_active:
                    boot_pinch_active = pinch_now
                    emit({"event": "boot_pinch", "active": boot_pinch_active})
                if preview_on and now - last_preview_t >= 0.08:
                    last_preview_t = now
                    emit({
                        "event": "landmarks",
                        "hand": True,
                        "mode": mode,
                        "fps": measured_fps,
                        "pinch": boot_pinch_active,
                        "pts": [[round(p.x, 3), round(p.y, 3)] for p in lm],
                    })
                continue

            is_ok_pose = d_pinch_left < 0.36 and mid_u and ring_u and pinky_u
            only_two = (not is_ok_pose) and idx_u and mid_u and (not ring_u) and (not pinky_u) and d_pinch_left > 0.38
            all_open = (not is_ok_pose) and thumb_u and idx_u and mid_u and ring_u and pinky_u and d_pinch_left > 0.50
            four_curled = (not idx_u) and (not mid_u) and (not ring_u) and (not pinky_u)
            thumb_only = thumb_u and four_curled and abs(lm[4].y - lm[2].y) > palm_size * 0.36
            idx_dx = lm[8].x - lm[5].x
            idx_dy = lm[8].y - lm[5].y
            point_horiz = (
                (not is_ok_pose)
                and idx_u and (not mid_u) and (not ring_u) and (not pinky_u)
                and abs(idx_dx) > palm_size * 0.42
                and abs(idx_dx) > abs(idx_dy) * 1.20
            )

            if is_ok_pose and (now - hand_entered_at) >= 0.35:
                palm_hold_since = 0.0
                palm_hold_anchor = None
                palm_fired = False
                thumb_dir = None
                point_dir = None
                scroll_anchor_y = None
                if ok_since == 0.0:
                    ok_since = now
                set_pose("ok_closing")
                if (now - ok_since) >= 0.55:
                    emit({"event": "action", "action": "ok_stop", "label": "OK · 已关闭隔空遥控", "remoteProfile": remote_profile})
                    stop_flag = True
                    break
            elif only_two:
                ok_since = 0.0
                palm_hold_since = 0.0
                palm_hold_anchor = None
                palm_fired = False
                thumb_dir = None
                point_dir = None
                point_since = 0.0
                set_pose("scroll")
                mid_y = (lm[8].y + lm[12].y) * 0.5
                if mode == "full" and scroll_anchor_y is not None:
                    dy = mid_y - scroll_anchor_y
                    if abs(dy) > 0.004:
                        if remote_profile == "slides" or not cursor_in_foreground_window():
                            page_step_rem += dy * scroll_strength
                            if page_step_rem <= -0.11:
                                win_press_combo(*NAMED_KEYS["page_down"])
                                page_step_rem = 0.0
                                emit({"event": "action", "action": "page_down", "label": "双指上滑 · 下一页", "remoteProfile": remote_profile})
                            elif page_step_rem >= 0.11:
                                win_press_combo(*NAMED_KEYS["page_up"])
                                page_step_rem = 0.0
                                emit({"event": "action", "action": "page_up", "label": "双指下滑 · 上一页", "remoteProfile": remote_profile})
                        else:
                            scroll_rem += (dy * 1800.0 * scroll_strength)
                            step = int(scroll_rem)
                            if abs(step) >= 20:
                                win_mouse_wheel(step)
                                scroll_rem -= step
                scroll_anchor_y = mid_y
            else:
                ok_since = 0.0
                scroll_anchor_y = None
                scroll_rem = 0.0
                page_step_rem = 0.0

                if point_horiz:
                    palm_hold_since = 0.0
                    palm_hold_anchor = None
                    palm_fired = False
                    thumb_dir = None
                    thumb_since = 0.0
                    cur_pd = "right" if idx_dx > 0 else "left"
                    if cur_pd != point_dir:
                        point_dir = cur_pd
                        point_since = now
                    set_pose("win_next" if cur_pd == "right" else "win_prev")
                    if (now - point_since) >= 0.36 and (now - last_win_switch_t) >= 0.95:
                        last_win_switch_t = now
                        if cur_pd == "right":
                            title = win_cycle_window("next") if mode == "full" else ""
                            short_t = (title[:10] + "…") if len(title) > 10 else title
                            lbl = f"指右 · {short_t}" if short_t else "指右 · 下一个窗口"
                            emit({"event": "action", "action": "next_window", "label": lbl, "remoteProfile": remote_profile})
                        else:
                            title = win_cycle_window("prev") if mode == "full" else ""
                            short_t = (title[:10] + "…") if len(title) > 10 else title
                            lbl = f"指左 · {short_t}" if short_t else "指左 · 上一个窗口"
                            emit({"event": "action", "action": "prev_window", "label": lbl, "remoteProfile": remote_profile})
                elif thumb_only:
                    point_dir = None
                    point_since = 0.0
                    palm_hold_since = 0.0
                    palm_hold_anchor = None
                    palm_fired = False
                    cur_td = "up" if lm[4].y < lm[2].y else "down"
                    if cur_td != thumb_dir:
                        thumb_dir = cur_td
                        thumb_since = now
                    set_pose("vol_up" if cur_td == "up" else "vol_down")
                    if (now - thumb_since) >= 0.32 and (now - last_vol_step_t) >= 0.30:
                        last_vol_step_t = now
                        if cur_td == "up":
                            fire_macro("vol_up", "竖拇指 · 音量 +", lambda: win_press_combo(*NAMED_KEYS["vol_up"]))
                        else:
                            fire_macro("vol_down", "倒拇指 · 音量 -", lambda: win_press_combo(*NAMED_KEYS["vol_down"]))
                else:
                    point_dir = None
                    point_since = 0.0
                    thumb_dir = None
                    thumb_since = 0.0

                    if all_open and (now - hand_entered_at) >= 0.45:
                        if palm_hold_anchor is None or math.hypot(cx - palm_hold_anchor[0], cy - palm_hold_anchor[1]) > 0.055:
                            palm_hold_anchor = (cx, cy)
                            palm_hold_since = now
                        elif not palm_fired and (now - palm_hold_since) >= 0.65 and (now - last_play_pause_t) >= 1.40:
                            palm_fired = True
                            last_play_pause_t = now
                            set_pose("play_pause")
                            fire_macro("play_pause", "亮掌稳停 · 播放/暂停", lambda: win_press_combo(*NAMED_KEYS["play_pause"]))
                        elif not palm_fired:
                            set_pose("palm_ready")
                    else:
                        palm_hold_since = 0.0
                        palm_hold_anchor = None
                        palm_fired = False
                        set_pose("ready")

            if preview_on and now - last_preview_t >= 0.07:
                last_preview_t = now
                emit({
                    "event": "landmarks",
                    "hand": True,
                    "mode": mode,
                    "fps": measured_fps,
                    "pose": cur_pose,
                    "remoteProfile": remote_profile,
                    "pts": [[round(p.x, 3), round(p.y, 3)] for p in lm],
                })
    finally:
        cap.release()
        try:
            landmarker.close()
        except Exception:
            pass
        emit({"event": "stopped"})

if __name__ == "__main__":
    main()
