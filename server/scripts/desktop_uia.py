#!/usr/bin/env python3
# -*- coding: utf-8 -*-

import base64
import ctypes
import ctypes.wintypes as wt
import io
import json
import math
import os
import sys
import threading
import time

try:
    from PIL import Image, ImageGrab  # type: ignore
except Exception:
    Image = None
    ImageGrab = None

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

try:
    import uiautomation as auto  # type: ignore
except Exception as e:
    auto = None
    UIA_IMPORT_ERR = str(e)
else:
    UIA_IMPORT_ERR = ""

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
psapi = ctypes.windll.psapi

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass

INTERACTIVE_ROLES = {
    "ButtonControl": "button",
    "EditControl": "input",
    "DocumentControl": "document",
    "MenuItemControl": "menu_item",
    "TabItemControl": "tab",
    "ListItemControl": "list_item",
    "TreeItemControl": "tree_item",
    "CheckBoxControl": "checkbox",
    "RadioButtonControl": "radio",
    "ComboBoxControl": "combobox",
    "HyperlinkControl": "link",
    "SliderControl": "slider",
    "DataItemControl": "data_item",
    "SplitButtonControl": "button",
    "MenuBarControl": "menu",
}

SENSITIVE_APP_HINTS = (
    "valorant", "riotclient", "leagueclient", "cs2", "dota2", "genshinimpact",
    "starrail", "yuanshen", "naraka", "pubg", "apex", "overwatch", "steamwebhelper",
    "alipay", "tenpay", "bank", "icbc", "cmb", "boc", "ccb", "abc", "uac", "consent",
)

OUT_LOCK = threading.Lock()

def emit(obj: dict) -> None:
    line = json.dumps(obj, ensure_ascii=True, separators=(",", ":"))
    with OUT_LOCK:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()

class POINT(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

class LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("dwTime", wt.DWORD)]

OWN_APP_NAMES = {"partita.exe", "partita"}
OWN_TITLE_PREFIXES = ("partita", "partita overlay", "partita desk")

def get_input_idle_ms() -> int:
    lii = LASTINPUTINFO()
    lii.cbSize = ctypes.sizeof(LASTINPUTINFO)
    if user32.GetLastInputInfo(ctypes.byref(lii)):
        now_tick = int(kernel32.GetTickCount()) & 0xFFFFFFFF
        diff = (now_tick - int(lii.dwTime)) & 0xFFFFFFFF
        return int(diff)
    return 0

def is_own_partita_window(pid: int, app: str, title: str, exclude_pids: set[int]) -> bool:
    if pid in exclude_pids:
        return True
    low_app = (app or "").strip().lower()
    low_title = (title or "").strip().lower()
    if low_app in OWN_APP_NAMES:
        return True
    if low_title in OWN_TITLE_PREFIXES or low_title.startswith("partita overlay"):
        return True
    return False

class RECT(ctypes.Structure):
    _fields_ = [
        ("left", ctypes.c_long),
        ("top", ctypes.c_long),
        ("right", ctypes.c_long),
        ("bottom", ctypes.c_long),
    ]

def get_cursor_pos() -> tuple[int, int]:
    pt = POINT()
    if user32.GetCursorPos(ctypes.byref(pt)):
        return int(pt.x), int(pt.y)
    return 0, 0

def get_process_name(pid: int) -> str:
    if not pid:
        return ""
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(260)
        size = wt.DWORD(260)
        if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            return os.path.basename(buf.value)
        return ""
    finally:
        kernel32.CloseHandle(h)

def read_window_info(hwnd: int) -> dict:
    if not hwnd:
        return {"hwnd": 0, "pid": 0, "app": "", "title": "", "rect": {"x": 0, "y": 0, "w": 0, "h": 0}}
    pid = wt.DWORD(0)
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    length = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(max(1, length + 1))
    user32.GetWindowTextW(hwnd, buf, len(buf))
    rc = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rc))
    app = get_process_name(int(pid.value))
    title = buf.value.strip()
    return {
        "hwnd": int(hwnd),
        "pid": int(pid.value),
        "app": app,
        "title": title,
        "rect": {
            "x": int(rc.left),
            "y": int(rc.top),
            "w": max(0, int(rc.right - rc.left)),
            "h": max(0, int(rc.bottom - rc.top)),
        },
    }

def get_foreground_info(exclude_pids: set[int] | None = None) -> dict:
    """取当前最靠前的真实用户窗口：若前台正好是 Partita 桌宠/透明层，自动沿 Z 序向下找真实目标窗口。"""
    ex = exclude_pids or set()
    hwnd = user32.GetForegroundWindow()
    first = read_window_info(hwnd)
    if not hwnd or not is_own_partita_window(first["pid"], first["app"], first["title"], ex):
        return first

    GW_HWNDNEXT = 2
    cur = user32.GetWindow(hwnd, GW_HWNDNEXT)
    hops = 0
    while cur and hops < 40:
        hops += 1
        if user32.IsWindowVisible(cur) and not user32.IsIconic(cur):
            info = read_window_info(cur)
            if (
                info["hwnd"]
                and info["rect"]["w"] >= 120
                and info["rect"]["h"] >= 80
                and info["title"]
                and info["app"].lower() not in ("textinputhost.exe", "shellexperiencehost.exe")
                and not is_own_partita_window(info["pid"], info["app"], info["title"], ex)
            ):
                return info
        cur = user32.GetWindow(cur, GW_HWNDNEXT)
    return first

class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.DWORD),
        ("rcMonitor", RECT),
        ("rcWork", RECT),
        ("dwFlags", wt.DWORD),
    ]

def get_monitor_rect_for_hwnd(hwnd: int) -> dict:
    MONITOR_DEFAULTTOPRIMARY = 1
    hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY) if hwnd else 0
    if hmon:
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        if user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            r = mi.rcMonitor
            return {
                "x": int(r.left),
                "y": int(r.top),
                "w": max(1, int(r.right - r.left)),
                "h": max(1, int(r.bottom - r.top)),
            }
    return {"x": 0, "y": 0, "w": int(user32.GetSystemMetrics(0)), "h": int(user32.GetSystemMetrics(1))}

def get_screen_size() -> dict:
    w = int(user32.GetSystemMetrics(0))
    h = int(user32.GetSystemMetrics(1))
    return {"w": w, "h": h}

def is_sensitive_app(app: str, title: str) -> str:
    low = f"{app} {title}".lower()
    for hint in SENSITIVE_APP_HINTS:
        if hint in low:
            return hint
    if "支付" in title or "网银" in title or "付款" in title or "密码" in title:
        return "payment_or_password_window"
    return ""

def read_control_state(ctrl) -> tuple[str, bool, bool | None, bool | None]:
    """返回 (value, is_password, checked, selected)，密码框绝不读明文。"""
    is_pwd = False
    try:
        is_pwd = bool(ctrl.IsPassword)
    except Exception:
        is_pwd = False
    if is_pwd:
        return ("", True, None, None)

    val = ""
    try:
        vp = ctrl.GetPattern(auto.PatternId.ValuePattern)
        if vp:
            raw = vp.Value or ""
            val = str(raw).replace("\r", " ").replace("\n", " ").strip()[:80]
    except Exception:
        val = ""

    checked = None
    try:
        tp = ctrl.GetPattern(auto.PatternId.TogglePattern)
        if tp:
            checked = bool(tp.ToggleState == 1)
    except Exception:
        checked = None

    selected = None
    try:
        sp = ctrl.GetPattern(auto.PatternId.SelectionItemPattern)
        if sp:
            selected = bool(sp.IsSelected)
    except Exception:
        selected = None

    return (val, is_pwd, checked, selected)

def collect_taskbar_landmarks(start_id: int, mon_rect: dict) -> list[dict]:
    """顺手采集主任务栏关键入口（开始菜单 / 搜索框 / 任务视图），让「找控制面板/设置」这类系统引导立刻有标可画。"""
    if auto is None:
        return []
    out: list[dict] = []
    try:
        tray_hwnd = user32.FindWindowW("Shell_TrayWnd", None)
        if not tray_hwnd:
            return []
        root = auto.ControlFromHandle(tray_hwnd)
        if root is None:
            return []
        deadline = time.monotonic() + 0.12
        queue: list[tuple[object, int]] = [(root, 0)]
        seen: set[str] = set()
        nid = start_id
        WANT_HINTS = ("开始", "start", "搜索", "search", "任务视图", "task view", "资源管理器", "文件资源管理器", "设置")
        while queue and len(out) < 6 and time.monotonic() < deadline:
            node, depth = queue.pop(0)
            if depth > 5:
                continue
            try:
                ctype = node.ControlTypeName
                name = (node.Name or "").strip()[:40]
                auto_id = (getattr(node, "AutomationId", "") or "").strip()[:48]
            except Exception:
                continue
            if depth > 0 and ctype in ("ButtonControl", "EditControl", "ToggleButtonControl") and name:
                low = f"{name} {auto_id}".lower()
                if any(h in low for h in WANT_HINTS):
                    try:
                        rc = node.BoundingRectangle
                        w = int(rc.right - rc.left)
                        h = int(rc.bottom - rc.top)
                        if w >= 16 and h >= 16 and name not in seen:
                            cx = int(rc.left) + w // 2
                            if mon_rect["x"] - 20 <= cx <= mon_rect["x"] + mon_rect["w"] + 20:
                                seen.add(name)
                                out.append({
                                    "id": f"tb{nid}",
                                    "role": "taskbar_button",
                                    "name": f"任务栏·{name}",
                                    "automationId": auto_id,
                                    "rect": {"x": int(rc.left), "y": int(rc.top), "w": w, "h": h},
                                    "isPassword": False,
                                    "valueLen": 0,
                                    "value": "",
                                    "checked": None,
                                    "selected": None,
                                })
                                nid += 1
                    except Exception:
                        pass
            if depth < 5:
                try:
                    for ch in node.GetChildren()[:24]:
                        queue.append((ch, depth + 1))
                except Exception:
                    pass
    except Exception:
        pass
    return out

def capture_uia_snapshot(exclude_pids: set[int], max_controls: int = 60, max_depth: int = 7) -> dict:
    t0 = time.monotonic()
    fg = get_foreground_info(exclude_pids)
    screen = get_screen_size()
    sens = is_sensitive_app(fg["app"], fg["title"])
    mon_rect = get_monitor_rect_for_hwnd(fg["hwnd"])
    base = {
        "at": int(time.time() * 1000),
        "hwnd": fg["hwnd"],
        "pid": fg["pid"],
        "app": fg["app"],
        "title": fg["title"],
        "windowRect": fg["rect"],
        "monitorRect": mon_rect,
        "screen": screen,
        "inputIdleMs": get_input_idle_ms(),
        "sensitiveReason": sens,
        "focused": None,
        "controls": [],
        "elapsedMs": 0,
    }
    if is_own_partita_window(fg["pid"], fg["app"], fg["title"], exclude_pids) or fg["hwnd"] == 0:
        base["skippedOwnWindow"] = True
        base["elapsedMs"] = int((time.monotonic() - t0) * 1000)
        return base

    if auto is None:
        base["error"] = f"uiautomation_unavailable:{UIA_IMPORT_ERR}"
        base["elapsedMs"] = int((time.monotonic() - t0) * 1000)
        return base

    controls: list[dict] = []
    focused_info = None
    try:
        with auto.UIAutomationInitializerInThread(debug=False):
            root = auto.ControlFromHandle(fg["hwnd"])
            if root is None:
                base["elapsedMs"] = int((time.monotonic() - t0) * 1000)
                return base

            try:
                fc = auto.GetFocusedControl()
                if fc is not None and getattr(fc, "ProcessId", 0) == fg["pid"]:
                    rc = fc.BoundingRectangle
                    val, is_pwd, checked, selected = read_control_state(fc)
                    focused_info = {
                        "role": INTERACTIVE_ROLES.get(fc.ControlTypeName, fc.ControlTypeName),
                        "name": (fc.Name or "").strip()[:60],
                        "automationId": (getattr(fc, "AutomationId", "") or "").strip()[:48],
                        "rect": {
                            "x": int(rc.left),
                            "y": int(rc.top),
                            "w": max(0, int(rc.right - rc.left)),
                            "h": max(0, int(rc.bottom - rc.top)),
                        },
                        "isPassword": is_pwd,
                        "valueLen": len(val) if not is_pwd else 0,
                        "value": "" if is_pwd else val,
                        "checked": checked,
                        "selected": selected,
                    }
            except Exception:
                focused_info = None

            deadline = t0 + 0.35
            queue: list[tuple[object, int]] = [(root, 0)]
            seen_rects: set[tuple[int, int, int, int, str]] = set()
            next_id = 1

            while queue and len(controls) < max_controls and time.monotonic() < deadline:
                node, depth = queue.pop(0)
                if depth > max_depth:
                    continue
                try:
                    ctype = node.ControlTypeName
                except Exception:
                    continue

                if depth > 0 and ctype in INTERACTIVE_ROLES:
                    try:
                        if not getattr(node, "IsOffscreen", False) and getattr(node, "IsEnabled", True):
                            rc = node.BoundingRectangle
                            w = int(rc.right - rc.left)
                            h = int(rc.bottom - rc.top)
                            name = (node.Name or "").strip()[:60]
                            auto_id = (getattr(node, "AutomationId", "") or "").strip()[:48]
                            if w >= 8 and h >= 8 and (name or auto_id or ctype in ("EditControl", "ComboBoxControl")):
                                key = (int(rc.left), int(rc.top), w, h, name)
                                if key not in seen_rects:
                                    seen_rects.add(key)
                                    val, is_pwd, checked, selected = read_control_state(node)
                                    controls.append({
                                        "id": f"c{next_id}",
                                        "role": INTERACTIVE_ROLES[ctype],
                                        "name": name,
                                        "automationId": auto_id,
                                        "rect": {
                                            "x": int(rc.left),
                                            "y": int(rc.top),
                                            "w": w,
                                            "h": h,
                                        },
                                        "isPassword": is_pwd,
                                        "valueLen": len(val) if not is_pwd else 0,
                                        "value": "" if is_pwd else val,
                                        "checked": checked,
                                        "selected": selected,
                                    })
                                    next_id += 1
                    except Exception:
                        pass

                if depth < max_depth:
                    try:
                        children = node.GetChildren()
                        for ch in children[:48]:
                            queue.append((ch, depth + 1))
                    except Exception:
                        pass
            tb_items = collect_taskbar_landmarks(next_id, mon_rect)
            controls.extend(tb_items)
    except Exception as e:
        base["error"] = f"uia_walk_err:{str(e)[:120]}"

    base["focused"] = focused_info
    base["controls"] = controls
    base["elapsedMs"] = int((time.monotonic() - t0) * 1000)
    return base

def _compute_tile_signature(img) -> list[int]:
    """把图片压到 8x8 灰度网格（64 个 0..255 亮度值），用于 0 成本毫秒级像素变化读回。"""
    small = img.convert("L").resize((8, 8))
    return [int(v) for v in small.getdata()]

def capture_foreground_window(
    exclude_pids: set[int],
    max_dim: int = 1280,
    quality: int = 75,
    hash_only: bool = False,
    crop_rect: dict | None = None,
) -> dict:
    """只抓取当前目标前台窗口（或指定局部区域），敏感窗 / 密码框 / Partita 自身一律拒绝上云。"""
    t0 = time.monotonic()
    fg = get_foreground_info(exclude_pids)
    sens = is_sensitive_app(fg["app"], fg["title"])
    if is_own_partita_window(fg["pid"], fg["app"], fg["title"], exclude_pids) or fg["hwnd"] == 0:
        return {"ok": False, "error": "skipped_own_window", "elapsedMs": int((time.monotonic() - t0) * 1000)}
    if sens and not hash_only:
        return {"ok": False, "error": f"sensitive_blocked:{sens}", "sensitiveReason": sens, "elapsedMs": int((time.monotonic() - t0) * 1000)}
    if ImageGrab is None or Image is None:
        return {"ok": False, "error": "pillow_unavailable", "elapsedMs": int((time.monotonic() - t0) * 1000)}

    if not hash_only and auto is not None:
        try:
            with auto.UIAutomationInitializerInThread(debug=False):
                fc = auto.GetFocusedControl()
                if fc is not None and getattr(fc, "ProcessId", 0) == fg["pid"] and bool(getattr(fc, "IsPassword", False)):
                    return {"ok": False, "error": "password_focus_blocked", "elapsedMs": int((time.monotonic() - t0) * 1000)}
        except Exception:
            pass

    mon = get_monitor_rect_for_hwnd(fg["hwnd"])
    base_rc = crop_rect if (crop_rect and crop_rect.get("w", 0) >= 24 and crop_rect.get("h", 0) >= 24) else fg["rect"]
    left = max(mon["x"], int(base_rc["x"]))
    top = max(mon["y"], int(base_rc["y"]))
    right = min(mon["x"] + mon["w"], int(base_rc["x"] + base_rc["w"]))
    bottom = min(mon["y"] + mon["h"], int(base_rc["y"] + base_rc["h"]))
    w = right - left
    h = bottom - top
    if w < 24 or h < 24:
        return {"ok": False, "error": "empty_window_rect", "elapsedMs": int((time.monotonic() - t0) * 1000)}

    try:
        img = ImageGrab.grab(bbox=(left, top, right, bottom), all_screens=True)
        tiles = _compute_tile_signature(img)
        if hash_only:
            return {
                "ok": True,
                "hwnd": fg["hwnd"],
                "app": fg["app"],
                "title": fg["title"],
                "origRect": {"x": left, "y": top, "w": w, "h": h},
                "tiles": tiles,
                "elapsedMs": int((time.monotonic() - t0) * 1000),
            }

        img_w, img_h = img.size
        cap = max(320, min(1600, int(max_dim)))
        if max(img_w, img_h) > cap:
            scale = cap / float(max(img_w, img_h))
            img = img.resize((max(1, int(img_w * scale)), max(1, int(img_h * scale))), Image.Resampling.LANCZOS)
            img_w, img_h = img.size

        buf = io.BytesIO()
        img.convert("RGB").save(buf, format="JPEG", quality=max(45, min(90, int(quality))), optimize=True)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return {
            "ok": True,
            "hwnd": fg["hwnd"],
            "app": fg["app"],
            "title": fg["title"],
            "origRect": {"x": left, "y": top, "w": w, "h": h},
            "imgW": img_w,
            "imgH": img_h,
            "bytes": len(buf.getvalue()),
            "tiles": tiles,
            "jpegBase64": b64,
            "elapsedMs": int((time.monotonic() - t0) * 1000),
        }
    except Exception as e:
        return {"ok": False, "error": f"capture_err:{str(e)[:120]}", "elapsedMs": int((time.monotonic() - t0) * 1000)}

class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", ctypes.c_long),
        ("dy", ctypes.c_long),
        ("mouseData", wt.DWORD),
        ("dwFlags", wt.DWORD),
        ("time", wt.DWORD),
        ("dwExtraInfo", ctypes.POINTER(ctypes.c_ulong)),
    ]

class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wt.WORD),
        ("wScan", wt.WORD),
        ("dwFlags", wt.DWORD),
        ("time", wt.DWORD),
        ("dwExtraInfo", ctypes.POINTER(ctypes.c_ulong)),
    ]

class _INPUTUNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT)]

class INPUT(ctypes.Structure):
    _fields_ = [("type", wt.DWORD), ("union", _INPUTUNION)]

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_WHEEL = 0x0800
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

SAFE_VK_MAP = {
    "enter": 0x0D,
    "return": 0x0D,
    "tab": 0x09,
    "escape": 0x1B,
    "esc": 0x1B,
    "backspace": 0x08,
    "space": 0x20,
    "up": 0x26,
    "down": 0x28,
    "left": 0x25,
    "right": 0x27,
    "home": 0x24,
    "end": 0x23,
    "pageup": 0x21,
    "pagedown": 0x22,
}

def _send_mouse_flag(flags: int, mouse_data: int = 0) -> None:
    inp = INPUT(type=INPUT_MOUSE, union=_INPUTUNION(mi=MOUSEINPUT(0, 0, mouse_data & 0xFFFFFFFF, flags, 0, None)))
    user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))

def _send_vk(vk: int, key_up: bool = False) -> None:
    flags = KEYEVENTF_KEYUP if key_up else 0
    inp = INPUT(type=INPUT_KEYBOARD, union=_INPUTUNION(ki=KEYBDINPUT(vk, 0, flags, 0, None)))
    user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))

def _send_unicode_text(text: str) -> None:
    for ch in text:
        code = ord(ch)
        if code > 0xFFFF:
            u = code - 0x10000
            parts = (0xD800 + (u >> 10), 0xDC00 + (u & 0x3FF))
        else:
            parts = (code,)
        for unit in parts:
            down = INPUT(type=INPUT_KEYBOARD, union=_INPUTUNION(ki=KEYBDINPUT(0, unit, KEYEVENTF_UNICODE, 0, None)))
            up = INPUT(type=INPUT_KEYBOARD, union=_INPUTUNION(ki=KEYBDINPUT(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, 0, None)))
            arr = (INPUT * 2)(down, up)
            user32.SendInput(2, arr, ctypes.sizeof(INPUT))
        time.sleep(0.004)

def execute_gui_action(cmd: dict, exclude_pids: set[int], watcher: "InputWatcher") -> dict:
    """在 Win32 底层再次复核非敏感窗/非密码框后，执行单步点击、输入、按键或滚轮。"""
    t0 = time.monotonic()
    fg = get_foreground_info(exclude_pids)
    sens = is_sensitive_app(fg["app"], fg["title"])
    if sens:
        return {"ok": False, "blockedReason": f"sensitive_window:{sens}", "elapsedMs": int((time.monotonic() - t0) * 1000)}

    kind = str(cmd.get("kind") or "click").strip().lower()
    if kind == "type" and auto is not None:
        try:
            with auto.UIAutomationInitializerInThread(debug=False):
                fc = auto.GetFocusedControl()
                if fc is not None and getattr(fc, "ProcessId", 0) == fg["pid"] and bool(getattr(fc, "IsPassword", False)):
                    return {"ok": False, "blockedReason": "password_field_blocked", "elapsedMs": int((time.monotonic() - t0) * 1000)}
        except Exception:
            pass

    x = cmd.get("x")
    y = cmd.get("y")
    has_pt = isinstance(x, (int, float)) and isinstance(y, (int, float))

    watcher.suppress_for(0.55)
    try:
        if has_pt:
            user32.SetCursorPos(int(round(x)), int(round(y)))
            time.sleep(0.03)

        if kind == "click":
            if not has_pt:
                return {"ok": False, "error": "missing_xy"}
            _send_mouse_flag(MOUSEEVENTF_LEFTDOWN)
            time.sleep(0.025)
            _send_mouse_flag(MOUSEEVENTF_LEFTUP)
        elif kind == "double_click":
            if not has_pt:
                return {"ok": False, "error": "missing_xy"}
            for _ in range(2):
                _send_mouse_flag(MOUSEEVENTF_LEFTDOWN)
                time.sleep(0.02)
                _send_mouse_flag(MOUSEEVENTF_LEFTUP)
                time.sleep(0.05)
        elif kind == "right_click":
            if not has_pt:
                return {"ok": False, "error": "missing_xy"}
            _send_mouse_flag(MOUSEEVENTF_RIGHTDOWN)
            time.sleep(0.025)
            _send_mouse_flag(MOUSEEVENTF_RIGHTUP)
        elif kind == "scroll":
            delta = int(cmd.get("delta", -240))
            _send_mouse_flag(MOUSEEVENTF_WHEEL, delta)
        elif kind == "type":
            text = str(cmd.get("text") or "")[:200]
            if not text:
                return {"ok": False, "error": "empty_text"}
            if has_pt:
                _send_mouse_flag(MOUSEEVENTF_LEFTDOWN)
                time.sleep(0.02)
                _send_mouse_flag(MOUSEEVENTF_LEFTUP)
                time.sleep(0.06)
            if auto is not None:
                try:
                    with auto.UIAutomationInitializerInThread(debug=False):
                        fc = auto.GetFocusedControl()
                        if fc is not None and bool(getattr(fc, "IsPassword", False)):
                            return {"ok": False, "blockedReason": "password_field_blocked", "elapsedMs": int((time.monotonic() - t0) * 1000)}
                except Exception:
                    pass
            _send_unicode_text(text)
            if cmd.get("pressEnter"):
                time.sleep(0.03)
                _send_vk(0x0D, False)
                time.sleep(0.02)
                _send_vk(0x0D, True)
        elif kind == "key":
            raw_key = str(cmd.get("key") or "").strip().lower()
            if raw_key in ("ctrl+a", "ctrl+l", "ctrl+f", "ctrl+c"):
                ch = raw_key.split("+", 1)[1].upper()
                _send_vk(0x11, False)
                time.sleep(0.015)
                _send_vk(ord(ch), False)
                time.sleep(0.02)
                _send_vk(ord(ch), True)
                time.sleep(0.015)
                _send_vk(0x11, True)
            elif raw_key in SAFE_VK_MAP:
                vk = SAFE_VK_MAP[raw_key]
                _send_vk(vk, False)
                time.sleep(0.02)
                _send_vk(vk, True)
            else:
                return {"ok": False, "blockedReason": f"disallowed_key:{raw_key}"}
        else:
            return {"ok": False, "error": f"unknown_action_kind:{kind}"}

        time.sleep(0.03)
        watcher.reanchor_cursor()
        return {
            "ok": True,
            "kind": kind,
            "x": int(round(x)) if has_pt else None,
            "y": int(round(y)) if has_pt else None,
            "elapsedMs": int((time.monotonic() - t0) * 1000),
        }
    except Exception as e:
        watcher.reanchor_cursor()
        return {"ok": False, "error": f"exec_err:{str(e)[:120]}", "elapsedMs": int((time.monotonic() - t0) * 1000)}

class InputWatcher:
    """
    轻量 45ms 轮询物理接管 & 双击 Esc 急停（仅在引导激活期间运行，休眠即停 = 0 CPU）。
    绝不记录按了什么字符，仅检测：
      - 双击 Esc（600ms 内连续 2 次按下）→ double_esc（无条件硬退出）
      - 鼠标位移 > 45px 或左/右键点击 → user_takeover(reason="mouse")
      - 非修饰键/非 Esc 按下 → user_takeover(reason="keyboard")
      - 前台窗口切换 → foreground_changed
    """

    def __init__(self, exclude_pids: set[int]) -> None:
        self.exclude_pids = exclude_pids
        self.watching = False
        self.detect_takeover = False
        self.stop_flag = False
        self.anchor_cursor = get_cursor_pos()
        self.last_esc_ts = 0.0
        self.esc_was_down = False
        self.mouse_was_down = False
        self.last_fg_sig = ""
        self.last_takeover_emit = 0.0
        self.suppress_until = 0.0
        self.lock = threading.Lock()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def suppress_for(self, seconds: float) -> None:
        with self.lock:
            self.suppress_until = max(self.suppress_until, time.monotonic() + max(0.0, seconds))
            self.anchor_cursor = get_cursor_pos()

    def reanchor_cursor(self) -> None:
        with self.lock:
            self.anchor_cursor = get_cursor_pos()
            self.mouse_was_down = bool((user32.GetAsyncKeyState(0x01) & 0x8000) or (user32.GetAsyncKeyState(0x02) & 0x8000))

    def set_mode(self, watching: bool, detect_takeover: bool) -> None:
        with self.lock:
            self.watching = watching
            self.detect_takeover = detect_takeover
            self.anchor_cursor = get_cursor_pos()
            self.esc_was_down = bool(user32.GetAsyncKeyState(0x1B) & 0x8000)
            self.mouse_was_down = bool((user32.GetAsyncKeyState(0x01) & 0x8000) or (user32.GetAsyncKeyState(0x02) & 0x8000))
            fg = get_foreground_info(self.exclude_pids)
            self.last_fg_sig = f"{fg['hwnd']}|{fg['app']}|{fg['title']}"

    def shutdown(self) -> None:
        self.stop_flag = True

    def _loop(self) -> None:
        VK_ESC = 0x1B
        VK_LBUTTON = 0x01
        VK_RBUTTON = 0x02
        while not self.stop_flag:
            with self.lock:
                watching = self.watching
                detect_takeover = self.detect_takeover
            if not watching:
                time.sleep(0.12)
                continue

            now = time.monotonic()

            esc_down = bool(user32.GetAsyncKeyState(VK_ESC) & 0x8000)
            if esc_down and not self.esc_was_down:
                if now - self.last_esc_ts <= 0.65:
                    self.last_esc_ts = 0.0
                    emit({"type": "double_esc", "at": int(time.time() * 1000)})
                else:
                    self.last_esc_ts = now
            self.esc_was_down = esc_down

            fg = get_foreground_info(self.exclude_pids)
            fg_sig = f"{fg['hwnd']}|{fg['app']}|{fg['title']}"
            if fg_sig != self.last_fg_sig and not is_own_partita_window(fg["pid"], fg["app"], fg["title"], self.exclude_pids) and fg["hwnd"] != 0:
                self.last_fg_sig = fg_sig
                emit({
                    "type": "foreground_changed",
                    "at": int(time.time() * 1000),
                    "hwnd": fg["hwnd"],
                    "pid": fg["pid"],
                    "app": fg["app"],
                    "title": fg["title"],
                    "sensitiveReason": is_sensitive_app(fg["app"], fg["title"]),
                })

            with self.lock:
                suppressed = now < self.suppress_until
            if detect_takeover and not suppressed and (now - self.last_takeover_emit) >= 0.5:
                cx, cy = get_cursor_pos()
                ax, ay = self.anchor_cursor
                dist = math.hypot(cx - ax, cy - ay)
                mouse_down = bool(
                    (user32.GetAsyncKeyState(VK_LBUTTON) & 0x8000)
                    or (user32.GetAsyncKeyState(VK_RBUTTON) & 0x8000)
                )
                reason = ""
                if dist >= 45.0:
                    reason = "mouse_move"
                elif mouse_down and not self.mouse_was_down:
                    reason = "mouse_click"
                else:
                    for vk in range(0x08, 0xDF):
                        if vk in (0x10, 0x11, 0x12, 0x1B, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5):
                            continue
                        if user32.GetAsyncKeyState(vk) & 0x8000:
                            reason = "keyboard"
                            break
                self.mouse_was_down = mouse_down
                if reason:
                    self.last_takeover_emit = now
                    with self.lock:
                        self.detect_takeover = False
                    emit({
                        "type": "user_takeover",
                        "at": int(time.time() * 1000),
                        "reason": reason,
                        "cursor": {"x": cx, "y": cy},
                        "distPx": round(dist, 1),
                    })

            time.sleep(0.045)

def main() -> None:
    exclude_pids: set[int] = {os.getpid()}
    for arg in sys.argv[1:]:
        if arg.startswith("--exclude-pid="):
            try:
                exclude_pids.add(int(arg.split("=", 1)[1]))
            except ValueError:
                pass

    watcher = InputWatcher(exclude_pids)
    emit({"type": "ready", "uiaReady": auto is not None, "screen": get_screen_size()})

    try:
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
            except Exception:
                continue
            op = cmd.get("op")
            req_id = cmd.get("id")
            if op == "ping":
                emit({"type": "pong", "id": req_id, "at": int(time.time() * 1000)})
            elif op == "snapshot":
                max_c = int(cmd.get("maxControls", 60))
                snap = capture_uia_snapshot(exclude_pids, max_controls=max(10, min(100, max_c)))
                emit({"type": "snapshot", "id": req_id, "data": snap})
            elif op == "capture_window":
                cap = capture_foreground_window(
                    exclude_pids,
                    max_dim=int(cmd.get("maxDim", 1280)),
                    quality=int(cmd.get("quality", 75)),
                    hash_only=bool(cmd.get("hashOnly", False)),
                    crop_rect=cmd.get("cropRect") if isinstance(cmd.get("cropRect"), dict) else None,
                )
                emit({"type": "capture_window", "id": req_id, "data": cap})
            elif op == "execute_action":
                res = execute_gui_action(cmd, exclude_pids, watcher)
                emit({"type": "execute_action", "id": req_id, "data": res})
            elif op == "watch":
                watcher.set_mode(bool(cmd.get("watching", True)), bool(cmd.get("detectTakeover", False)))
                emit({"type": "watch_ack", "id": req_id, "watching": bool(cmd.get("watching", True)), "detectTakeover": bool(cmd.get("detectTakeover", False))})
            elif op == "exclude_pid":
                try:
                    exclude_pids.add(int(cmd.get("pid", 0)))
                except Exception:
                    pass
            elif op == "quit":
                break
    finally:
        watcher.shutdown()

if __name__ == "__main__":
    main()
