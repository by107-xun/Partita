import crypto from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { BRAIN_PORT } from "../../shared/protocol";
import { dataPath } from "../paths";

const execFileAsync = promisify(execFile);

export type PcDeckAction =
  | "media_play_pause"
  | "media_prev"
  | "media_next"
  | "vol_mute"
  | "vol_down"
  | "vol_up"
  | "lock_pc"
  | "show_desktop";

const VK_MAP: Partial<Record<PcDeckAction, { vk: number; repeat?: number; label: string }>> = {
  media_play_pause: { vk: 0xb3, label: "已切换播放 / 暂停" },
  media_prev: { vk: 0xb1, label: "已切到上一首" },
  media_next: { vk: 0xb0, label: "已切到下一首" },
  vol_mute: { vk: 0xad, label: "已切换电脑静音" },
  vol_down: { vk: 0xae, repeat: 2, label: "音量已调低" },
  vol_up: { vk: 0xaf, repeat: 2, label: "音量已调高" },
};

export interface WindowsDisplayInfo {
  index: number;
  deviceName: string;
  primary: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExtendedDisplayEnv {
  displays: WindowsDisplayInfo[];
  hasSecondary: boolean;
  spacedeskInstalled: boolean;
  superDisplayInstalled: boolean;
  spacedeskServiceRunning?: boolean;
  spacedeskListening?: boolean;
  spacedeskClientCount?: number;
  spacedeskTrayRunning?: boolean;
  lastSpacedeskClientIp?: string;
}

export interface VirtualDisplayBootResult {
  attemptedStartService: boolean;
  serviceStarted: boolean;
  launchedTray: boolean;
  launchedConsole: boolean;
  adbWakeAttempted: boolean;
  adbWokeDevice: boolean;
  adbDeviceLabel?: string;
  adbDeviceModel?: string;
  adbLaunchedApp?: string;
  adbProvisionedWireless?: boolean;
  adbUnauthorized?: boolean;
  adbUnauthorizedWireless?: boolean;
  usbPortableWithoutAdb?: boolean;
  launchedBrowserDesk?: boolean;
  deskLanUrl?: string;
  note: string;
}

export interface WindowsNowPlaying {
  status: "playing" | "paused" | "stopped";
  title: string;
  artist: string;
  album: string;
  app: string;
  artKey?: string;
  updatedAt: number;
}

const DECK_WORKER_SCRIPT = [
  "$ProgressPreference = 'SilentlyContinue'",
  "[Console]::InputEncoding = [System.Text.Encoding]::UTF8",
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "$cs = @'",
  "using System;",
  "using System.Collections.Generic;",
  "using System.Diagnostics;",
  "using System.Runtime.InteropServices;",
  "using System.Text;",
  "namespace Win32 {",
  "  public static class PartitaDeckVk {",
  "    [DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, int dwFlags, int dwExtraInfo);",
  "    private delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);",
  "    [DllImport(\"user32.dll\")] private static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);",
  "    [DllImport(\"user32.dll\")] private static extern bool IsWindowVisible(IntPtr hWnd);",
  "    [DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);",
  "    [DllImport(\"user32.dll\")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);",
  "    public static string FindLivePlayerTitle(string appId) {",
  "      if (string.IsNullOrEmpty(appId)) return \"\";",
  "      string lower = appId.ToLowerInvariant();",
  "      bool isBili = lower.Contains(\"bilibili\");",
  "      if (!isBili) return \"\";",
  "      var biliPids = new HashSet<int>();",
  "      foreach (var p in Process.GetProcesses()) {",
  "        try {",
  "          var pn = p.ProcessName ?? \"\";",
  "          if (pn.IndexOf(\"bilibili\", StringComparison.OrdinalIgnoreCase) >= 0 || pn.Contains(\"哔哩\")) biliPids.Add(p.Id);",
  "        } catch {}",
  "      }",
  "      if (biliPids.Count == 0) return \"\";",
  "      string best = \"\";",
  "      EnumWindows((h, l) => {",
  "        if (!IsWindowVisible(h)) return true;",
  "        uint pid; GetWindowThreadProcessId(h, out pid);",
  "        if (!biliPids.Contains((int)pid)) return true;",
  "        var sb = new StringBuilder(256);",
  "        if (GetWindowText(h, sb, 256) <= 0) return true;",
  "        string t = sb.ToString().Trim();",
  "        if (t.Length < 2) return true;",
  "        if (t == \"哔哩哔哩\" || t.Equals(\"bilibili\", StringComparison.OrdinalIgnoreCase) || t.Contains(\"干杯~-bilibili\") || t == \"设置\" || t == \"登录\" || t == \"小窗播放\") return true;",
  "        if (string.IsNullOrEmpty(best)) best = t;",
  "        return true;",
  "      }, IntPtr.Zero);",
  "      return best;",
  "    }",
  "  }",
  "  [ComImport, Guid(\"BCDE0395-E52F-467C-8E3D-C4579291692E\")]",
  "  internal class MMDeviceEnumeratorComObject {}",
  "  [Guid(\"A95664D2-9614-4F35-A746-DE8DB63617E6\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
  "  internal interface IMMDeviceEnumerator {",
  "    int NotImpl1();",
  "    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);",
  "  }",
  "  [Guid(\"D666063F-1587-4E43-81F1-B948E807363F\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
  "  internal interface IMMDevice {",
  "    [PreserveSig] int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);",
  "  }",
  "  [Guid(\"5CDF2C82-841E-4546-9722-0CF74078229A\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
  "  internal interface IAudioEndpointVolume {",
  "    int RegisterControlChangeNotify(IntPtr pNotify);",
  "    int UnregisterControlChangeNotify(IntPtr pNotify);",
  "    int GetChannelCount(out int pnChannelCount);",
  "    int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);",
  "    int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);",
  "    int GetMasterVolumeLevel(out float pfLevelDB);",
  "    int GetMasterVolumeLevelScalar(out float pfLevel);",
  "    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);",
  "    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);",
  "    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);",
  "    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);",
  "    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);",
  "    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);",
  "  }",
  "  public static class PartitaAudio {",
  "    private static IAudioEndpointVolume GetEp() {",
  "      var en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());",
  "      IMMDevice dev;",
  "      int hr = en.GetDefaultAudioEndpoint(0, 1, out dev);",
  "      if (hr != 0 || dev == null) throw new Exception(\"no_audio_device\");",
  "      Guid iid = typeof(IAudioEndpointVolume).GUID;",
  "      object o;",
  "      hr = dev.Activate(ref iid, 23, IntPtr.Zero, out o);",
  "      if (hr != 0 || o == null) throw new Exception(\"activate_audio_failed\");",
  "      return (IAudioEndpointVolume)o;",
  "    }",
  "    public static string Control(string op, int val) {",
  "      var ep = GetEp();",
  "      float curScalar; ep.GetMasterVolumeLevelScalar(out curScalar);",
  "      bool curMute; ep.GetMute(out curMute);",
  "      int before = (int)Math.Round(curScalar * 100.0);",
  "      int after = before;",
  "      bool muted = curMute;",
  "      Guid ctx = Guid.Empty;",
  "      if (op == \"set\") {",
  "        after = Math.Max(0, Math.Min(100, val));",
  "        ep.SetMasterVolumeLevelScalar(after / 100.0f, ref ctx);",
  "        if (after > 0 && muted) { ep.SetMute(false, ref ctx); muted = false; }",
  "      } else if (op == \"delta\") {",
  "        after = Math.Max(0, Math.Min(100, before + val));",
  "        ep.SetMasterVolumeLevelScalar(after / 100.0f, ref ctx);",
  "        if (val > 0 && muted) { ep.SetMute(false, ref ctx); muted = false; }",
  "      } else if (op == \"mute\") {",
  "        ep.SetMute(true, ref ctx); muted = true;",
  "      } else if (op == \"unmute\") {",
  "        ep.SetMute(false, ref ctx); muted = false;",
  "      } else if (op == \"toggle_mute\") {",
  "        muted = !curMute; ep.SetMute(muted, ref ctx);",
  "      }",
  "      float rbScalar; ep.GetMasterVolumeLevelScalar(out rbScalar);",
  "      bool rbMute; ep.GetMute(out rbMute);",
  "      int readback = (int)Math.Round(rbScalar * 100.0);",
  "      return \"{\\\"before\\\":\" + before + \",\\\"after\\\":\" + readback + \",\\\"muted\\\":\" + (rbMute ? \"true\" : \"false\") + \"}\";",
  "    }",
  "  }",
  "  public static class PartitaWindow {",
  "    private delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);",
  "    [DllImport(\"user32.dll\")] private static extern IntPtr GetForegroundWindow();",
  "    [DllImport(\"user32.dll\")] private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);",
  "    [DllImport(\"user32.dll\")] private static extern bool IsIconic(IntPtr hWnd);",
  "    [DllImport(\"user32.dll\")] private static extern bool IsWindowVisible(IntPtr hWnd);",
  "    [DllImport(\"user32.dll\")] private static extern bool SetForegroundWindow(IntPtr hWnd);",
  "    [DllImport(\"user32.dll\")] private static extern bool BringWindowToTop(IntPtr hWnd);",
  "    [DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);",
  "    [DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);",
  "    [DllImport(\"user32.dll\")] private static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);",
  "    [DllImport(\"user32.dll\")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);",
  "    [DllImport(\"user32.dll\")] private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);",
  "    private const uint WM_CLOSE = 0x0010;",
  "    private static bool IsShellClass(string cls) {",
  "      return cls == \"Progman\" || cls == \"WorkerW\" || cls == \"Shell_TrayWnd\" || cls == \"NotifyIconOverflowWindow\";",
  "    }",
  "    private static string GetProcName(IntPtr h) {",
  "      try {",
  "        uint pid; GetWindowThreadProcessId(h, out pid);",
  "        return (Process.GetProcessById((int)pid).ProcessName ?? \"\").ToLowerInvariant();",
  "      } catch { return \"\"; }",
  "    }",
  "    private static bool IsProtectedSelf(IntPtr h, string title) {",
  "      string proc = GetProcName(h);",
  "      string tl = (title ?? \"\").ToLowerInvariant();",
  "      if (proc == \"partita\" || proc.Contains(\"partita\")) return true;",
  "      if (proc == \"electron\" && tl.Contains(\"partita\")) return true;",
  "      return false;",
  "    }",
  "    private static bool HasUnexpectedAuxTitle(string titleLower, string queryLower) {",
  "      string[] aux = new[] { \"投稿\", \"直播姬\" };",
  "      foreach (var k in aux) {",
  "        if (titleLower.Contains(k) && !queryLower.Contains(k)) return true;",
  "      }",
  "      return false;",
  "    }",
  "    private static string Esc(string s) {",
  "      if (string.IsNullOrEmpty(s)) return \"\";",
  "      return s.Replace(\"\\\\\", \"\\\\\\\\\").Replace(\"\\\"\", \"\\\\\\\"\").Replace(\"\\r\", \" \").Replace(\"\\n\", \" \");",
  "    }",
  "    private static string GetTitle(IntPtr h) {",
  "      var sb = new StringBuilder(256);",
  "      GetWindowText(h, sb, 256);",
  "      return sb.ToString().Trim();",
  "    }",
  "    private static string GetCls(IntPtr h) {",
  "      var sb = new StringBuilder(128);",
  "      GetClassName(h, sb, 128);",
  "      return sb.ToString().Trim();",
  "    }",
  "    private static void Combo(byte modVk, byte keyVk) {",
  "      PartitaDeckVk.keybd_event(modVk, 0, 0, 0);",
  "      PartitaDeckVk.keybd_event(keyVk, 0, 0, 0);",
  "      PartitaDeckVk.keybd_event(keyVk, 0, 2, 0);",
  "      PartitaDeckVk.keybd_event(modVk, 0, 2, 0);",
  "    }",
  "    private static string[] ExpandAliases(string q) {",
  "      string l = q.ToLowerInvariant();",
  "      var list = new List<string> { l };",
  "      if (l.Contains(\"微信\")) { list.Add(\"wechat\"); list.Add(\"weixin\"); }",
  "      if (l.Contains(\"浏览器\")) { list.Add(\"chrome\"); list.Add(\"msedge\"); list.Add(\"edge\"); list.Add(\"firefox\"); list.Add(\"brave\"); }",
  "      if (l.Contains(\"谷歌\") || l.Contains(\"chrome\")) { list.Add(\"chrome\"); }",
  "      if (l.Contains(\"edge\")) { list.Add(\"msedge\"); }",
  "      if (l.Contains(\"网易云\")) { list.Add(\"cloudmusic\"); list.Add(\"网易云音乐\"); }",
  "      if (l.Contains(\"qq音乐\")) { list.Add(\"qqmusic\"); }",
  "      if (l.Contains(\"音乐\") && !l.Contains(\"网易云\") && !l.Contains(\"qq\")) { list.Add(\"cloudmusic\"); list.Add(\"qqmusic\"); list.Add(\"spotify\"); }",
  "      if (l.Contains(\"飞书\")) { list.Add(\"feishu\"); list.Add(\"lark\"); }",
  "      if (l.Contains(\"钉钉\")) { list.Add(\"dingtalk\"); }",
  "      if (l.Contains(\"b站\") || l.Contains(\"哔哩\")) { list.Add(\"bilibili\"); list.Add(\"哔哩哔哩\"); }",
  "      if (l.Contains(\"vscode\") || l.Contains(\"vs code\") || l.Contains(\"代码编辑器\")) { list.Add(\"code\"); list.Add(\"visual studio code\"); }",
  "      if (l.Contains(\"终端\") || l.Contains(\"命令行\") || l.Contains(\"powershell\")) { list.Add(\"windowsterminal\"); list.Add(\"powershell\"); list.Add(\"cmd\"); }",
  "      if (l.Contains(\"资源管理器\") || l.Contains(\"文件夹\")) { list.Add(\"explorer\"); }",
  "      if (l.Contains(\"word\")) { list.Add(\"winword\"); }",
  "      if (l.Contains(\"excel\")) { list.Add(\"excel\"); }",
  "      if (l.Contains(\"ppt\") || l.Contains(\"powerpoint\")) { list.Add(\"powerpnt\"); }",
  "      if (l.Contains(\"wps\")) { list.Add(\"wps\"); }",
  "      if (l.Contains(\"记事本\")) { list.Add(\"notepad\"); }",
  "      return list.ToArray();",
  "    }",
  "    public static string Control(string action, string query) {",
  "      if (action == \"snap_left\") { Combo(0x5B, 0x25); return \"{\\\"ok\\\":true,\\\"action\\\":\\\"snap_left\\\"}\"; }",
  "      if (action == \"snap_right\") { Combo(0x5B, 0x27); return \"{\\\"ok\\\":true,\\\"action\\\":\\\"snap_right\\\"}\"; }",
  "      if (action == \"switch_prev\") { Combo(0x12, 0x09); return \"{\\\"ok\\\":true,\\\"action\\\":\\\"switch_prev\\\"}\"; }",
  "      if (action == \"minimize\" || action == \"maximize\" || action == \"restore\") {",
  "        IntPtr fg = GetForegroundWindow();",
  "        if (fg == IntPtr.Zero) return \"{\\\"ok\\\":false,\\\"error\\\":\\\"no_foreground_window\\\"}\";",
  "        string cls = GetCls(fg);",
  "        if (cls == \"Progman\" || cls == \"WorkerW\" || cls == \"Shell_TrayWnd\") return \"{\\\"ok\\\":false,\\\"error\\\":\\\"desktop_shell\\\"}\";",
  "        string title = GetTitle(fg);",
  "        int cmd = action == \"minimize\" ? 6 : action == \"maximize\" ? 3 : 9;",
  "        ShowWindow(fg, cmd);",
  "        return \"{\\\"ok\\\":true,\\\"action\\\":\\\"\" + action + \"\\\",\\\"title\\\":\\\"\" + Esc(title) + \"\\\"}\";",
  "      }",
  "      if (action == \"focus\" || action == \"close\") {",
  "        if (action == \"close\" && string.IsNullOrWhiteSpace(query)) {",
  "          IntPtr fg = GetForegroundWindow();",
  "          if (fg == IntPtr.Zero) return \"{\\\"ok\\\":false,\\\"error\\\":\\\"no_foreground_window\\\"}\";",
  "          string cls = GetCls(fg);",
  "          if (IsShellClass(cls)) return \"{\\\"ok\\\":false,\\\"error\\\":\\\"desktop_shell\\\"}\";",
  "          string title = GetTitle(fg);",
  "          if (IsProtectedSelf(fg, title)) return \"{\\\"ok\\\":false,\\\"error\\\":\\\"protected_window\\\"}\";",
  "          PostMessage(fg, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);",
  "          return \"{\\\"ok\\\":true,\\\"action\\\":\\\"close\\\",\\\"title\\\":\\\"\" + Esc(title) + \"\\\",\\\"proc\\\":\\\"\" + Esc(GetProcName(fg)) + \"\\\"}\";",
  "        }",
  "        if (string.IsNullOrWhiteSpace(query)) return \"{\\\"ok\\\":false,\\\"error\\\":\\\"empty_query\\\"}\";",
  "        string qTrim = query.Trim();",
  "        string qLower = qTrim.ToLowerInvariant();",
  "        string[] keys = ExpandAliases(qTrim);",
  "        IntPtr best = IntPtr.Zero;",
  "        string bestTitle = \"\";",
  "        string bestProc = \"\";",
  "        int bestScore = 0;",
  "        EnumWindows((h, l) => {",
  "          if (!IsWindowVisible(h)) return true;",
  "          string t = GetTitle(h);",
  "          if (string.IsNullOrEmpty(t)) return true;",
  "          string cls = GetCls(h);",
  "          if (IsShellClass(cls)) return true;",
  "          if (action == \"close\" && IsProtectedSelf(h, t)) return true;",
  "          string proc = GetProcName(h);",
  "          string tl = t.ToLowerInvariant();",
  "          if (HasUnexpectedAuxTitle(tl, qLower)) return true;",
  "          int score = 0;",
  "          foreach (var k in keys) {",
  "            if (proc == k) score = Math.Max(score, 100);",
  "            else if (tl == k) score = Math.Max(score, 95);",
  "            else if (proc.Contains(k)) score = Math.Max(score, 80);",
  "            else if (tl.Contains(k)) score = Math.Max(score, 70);",
  "          }",
  "          if (score > bestScore) { bestScore = score; best = h; bestTitle = t; bestProc = proc; }",
  "          return true;",
  "        }, IntPtr.Zero);",
  "        if (best == IntPtr.Zero) return \"{\\\"ok\\\":false,\\\"error\\\":\\\"window_not_found\\\"}\";",
  "        if (action == \"close\") {",
  "          PostMessage(best, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);",
  "          return \"{\\\"ok\\\":true,\\\"action\\\":\\\"close\\\",\\\"title\\\":\\\"\" + Esc(bestTitle) + \"\\\",\\\"proc\\\":\\\"\" + Esc(bestProc) + \"\\\"}\";",
  "        }",
  "        if (IsIconic(best)) ShowWindow(best, 9);",
  "        PartitaDeckVk.keybd_event(0x12, 0, 0, 0);",
  "        PartitaDeckVk.keybd_event(0x12, 0, 2, 0);",
  "        BringWindowToTop(best);",
  "        SetForegroundWindow(best);",
  "        return \"{\\\"ok\\\":true,\\\"action\\\":\\\"focus\\\",\\\"title\\\":\\\"\" + Esc(bestTitle) + \"\\\",\\\"proc\\\":\\\"\" + Esc(bestProc) + \"\\\"}\";",
  "      }",
  "      return \"{\\\"ok\\\":false,\\\"error\\\":\\\"unknown_action\\\"}\";",
  "    }",
  "  }",
  "}",
  "'@",
  "Add-Type -TypeDefinition $cs",
  "$k = [Win32.PartitaDeckVk]",
  "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
  "$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
  "function Await($WinRtTask, $ResultType) { $asTask = $asTaskGeneric.MakeGenericMethod($ResultType); $netTask = $asTask.Invoke($null, @($WinRtTask)); $netTask.Wait(2000) | Out-Null; $netTask.Result }",
  "[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null",
  "[Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null",
  "[Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null",
  "$mgr = $null",
  "$smtcCount = 0",
  "$lastArtTrack = ''",
  "try { $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]) } catch {}",
  "[Console]::Out.WriteLine('READY')",
  "[Console]::Out.Flush()",
  "while (($line = [Console]::In.ReadLine()) -ne $null) {",
  "  $parts = $line.Split('|')",
  "  $cmd = $parts[0]",
  "  $id = if ($parts.Length -gt 1) { $parts[1] } else { '' }",
  "  try {",
  "    if ($cmd -eq 'VK' -and $parts.Length -ge 4) {",
  "      $vk = [byte][int]$parts[2]",
  "      $rep = [Math]::Max(1, [Math]::Min(10, [int]$parts[3]))",
  "      for ($i = 0; $i -lt $rep; $i++) { $k::keybd_event($vk, 0, 0, 0); $k::keybd_event($vk, 0, 2, 0) }",
  "      [Console]::Out.WriteLine('OK|' + $id)",
  "    } elseif ($cmd -eq 'DESKTOP') {",
  "      (New-Object -ComObject Shell.Application).ToggleDesktop()",
  "      [Console]::Out.WriteLine('OK|' + $id)",
  "    } elseif ($cmd -eq 'VOL' -and $parts.Length -ge 4) {",
  "      $op = [string]$parts[2]",
  "      $val = [int]$parts[3]",
  "      $res = [Win32.PartitaAudio]::Control($op, $val)",
  "      [Console]::Out.WriteLine('VOL|' + $id + '|' + $res)",
  "    } elseif ($cmd -eq 'BRI' -and $parts.Length -ge 4) {",
  "      $op = [string]$parts[2]",
  "      $val = [int]$parts[3]",
  "      $mon = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1",
  "      if (-not $mon) { throw 'no_wmi_brightness' }",
  "      $before = [int]$mon.CurrentBrightness",
  "      $after = $before",
  "      if ($op -eq 'set') {",
  "        $after = [Math]::Max(0, [Math]::Min(100, $val))",
  "        $meth = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1",
  "        Invoke-CimMethod -InputObject $meth -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]0; Brightness = [byte]$after } | Out-Null",
  "      } elseif ($op -eq 'delta') {",
  "        $after = [Math]::Max(5, [Math]::Min(100, $before + $val))",
  "        $meth = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1",
  "        Invoke-CimMethod -InputObject $meth -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]0; Brightness = [byte]$after } | Out-Null",
  "      }",
  "      [Console]::Out.WriteLine('BRI|' + $id + '|{\"before\":' + $before + ',\"after\":' + $after + '}')",
  "    } elseif ($cmd -eq 'WIN' -and $parts.Length -ge 4) {",
  "      $act = [string]$parts[2]",
  "      $qB64 = [string]$parts[3]",
  "      $q = if ($qB64.Length -gt 0) { [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($qB64)) } else { '' }",
  "      $res = [Win32.PartitaWindow]::Control($act, $q)",
  "      [Console]::Out.WriteLine('WIN|' + $id + '|' + $res)",
  "    } elseif ($cmd -eq 'SMTC') {",
  "      $smtcCount++",
  "      if (-not $mgr -or ($smtcCount % 30) -eq 0) {",
  "        try { $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]) } catch {}",
  "      }",
  "      $cur = if ($mgr) { $mgr.GetCurrentSession() } else { $null }",
  "      $all = if ($mgr) { $mgr.GetSessions() } else { @() }",
  "      $sess = $null",
  "      if ($cur) {",
  "        try { if (([string]$cur.GetPlaybackInfo().PlaybackStatus).ToLowerInvariant() -eq 'playing') { $sess = $cur } } catch {}",
  "      }",
  "      if (-not $sess -and $all) {",
  "        foreach ($s in $all) {",
  "          try { if (([string]$s.GetPlaybackInfo().PlaybackStatus).ToLowerInvariant() -eq 'playing') { $sess = $s; break } } catch {}",
  "        }",
  "      }",
  "      if (-not $sess -and $cur) {",
  "        try { $st0 = ([string]$cur.GetPlaybackInfo().PlaybackStatus).ToLowerInvariant(); if ($st0 -eq 'paused') { $sess = $cur } } catch {}",
  "      }",
  "      if (-not $sess -and $all) {",
  "        foreach ($s in $all) {",
  "          try { if (([string]$s.GetPlaybackInfo().PlaybackStatus).ToLowerInvariant() -eq 'paused') { $sess = $s; break } } catch {}",
  "        }",
  "      }",
  "      if (-not $sess) {",
  "        $lastArtTrack = ''",
  "        [Console]::Out.WriteLine('SMTC|' + $id + '|{\"status\":\"stopped\",\"title\":\"\",\"artist\":\"\",\"album\":\"\",\"app\":\"\",\"artChanged\":true}')",
  "      } else {",
  "        $info = $sess.GetPlaybackInfo()",
  "        $pbStatus = ([string]$info.PlaybackStatus).ToLowerInvariant()",
  "        $props = Await ($sess.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])",
  "        $appId = [string]$sess.SourceAppUserModelId",
  "        $title = if ($props) { ([string]$props.Title).Trim() } else { '' }",
  "        $artist = if ($props) { ([string]$props.Artist).Trim() } else { '' }",
  "        $album = if ($props) { ([string]$props.AlbumTitle).Trim() } else { '' }",
  "        if ($pbStatus -eq 'playing' -or $pbStatus -eq 'paused') {",
  "          $needLive = ($title.Length -eq 0 -or $title -eq '哔哩哔哩' -or $title.ToLowerInvariant() -eq 'bilibili')",
  "          if ($needLive) {",
  "            $liveTitle = $k::FindLivePlayerTitle($appId)",
  "            if ($liveTitle -and $liveTitle.Length -gt 0) { $title = $liveTitle }",
  "          }",
  "        }",
  "        $trackSig = $title + '|' + $artist + '|' + $album + '|' + $appId",
  "        $artChanged = $false",
  "        $artB64 = ''",
  "        $artMime = ''",
  "        if ($trackSig -ne $lastArtTrack) {",
  "          $lastArtTrack = $trackSig",
  "          $artChanged = $true",
  "          if ($props -and $props.Thumbnail) {",
  "            try {",
  "              $st = Await ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])",
  "              if ($st -and $st.Size -gt 32 -and $st.Size -le 450000) {",
  "                $sz = [uint32]$st.Size",
  "                $dr = [Windows.Storage.Streams.DataReader]::new($st.GetInputStreamAt(0))",
  "                $null = Await ($dr.LoadAsync($sz)) ([uint32])",
  "                $bytes = New-Object byte[] $sz",
  "                $dr.ReadBytes($bytes)",
  "                $artB64 = [Convert]::ToBase64String($bytes)",
  "                $artMime = [string]$st.ContentType",
  "                $dr.Dispose()",
  "                $st.Dispose()",
  "              }",
  "            } catch {}",
  "          }",
  "        }",
  "        $obj = [PSCustomObject]@{ status = $pbStatus; title = $title; artist = $artist; album = $album; app = $appId; artChanged = $artChanged }",
  "        if ($artChanged -and $artB64.Length -gt 0) {",
  "          $obj | Add-Member -NotePropertyName artB64 -NotePropertyValue $artB64",
  "          $obj | Add-Member -NotePropertyName artMime -NotePropertyValue $artMime",
  "        }",
  "        $json = $obj | ConvertTo-Json -Compress",
  "        [Console]::Out.WriteLine('SMTC|' + $id + '|' + $json)",
  "      }",
  "    } else {",
  "      [Console]::Out.WriteLine('ERR|' + $id + '|unknown_cmd')",
  "    }",
  "  } catch {",
  "    $msg = ($_.Exception.Message -replace '[\\r\\n]+', ' ')",
  "    [Console]::Out.WriteLine('ERR|' + $id + '|' + $msg)",
  "  }",
  "  [Console]::Out.Flush()",
  "}",
].join("\n");
const DECK_WORKER_B64 = Buffer.from(DECK_WORKER_SCRIPT, "utf16le").toString("base64");

type WorkerPending = { resolve: (val: string) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> };
let deckWorker: ChildProcess | null = null;
let deckWorkerReady = false;
let deckWorkerReadyPromise: Promise<void> | null = null;
let deckWorkerBuf = "";
let deckWorkerSeq = 0;
const deckWorkerPending = new Map<string, WorkerPending>();
let deckWorkerExitHooked = false;

function cleanupDeckWorker(): void {
  const child = deckWorker;
  deckWorker = null;
  deckWorkerReady = false;
  deckWorkerReadyPromise = null;
  deckWorkerBuf = "";
  for (const [, p] of deckWorkerPending) {
    clearTimeout(p.timer);
    p.reject(new Error("deck_worker_closed"));
  }
  deckWorkerPending.clear();
  if (child && !child.killed) {
    try { child.stdin?.end(); } catch {  }
    try { child.kill(); } catch {  }
  }
}

function ensureDeckWorker(): Promise<void> {
  if (process.platform !== "win32") return Promise.reject(new Error("win32_only"));
  if (deckWorker && deckWorkerReady && !deckWorker.killed && deckWorker.exitCode === null) {
    return Promise.resolve();
  }
  if (deckWorkerReadyPromise) return deckWorkerReadyPromise;

  if (!deckWorkerExitHooked) {
    deckWorkerExitHooked = true;
    process.once("exit", cleanupDeckWorker);
  }

  deckWorkerReadyPromise = new Promise<void>((resolve, reject) => {
    const workerScriptPath = path.join(os.tmpdir(), "partita-pc-deck-worker.ps1");
    try {
      const content = `\uFEFF${DECK_WORKER_SCRIPT}`;
      let needWrite = true;
      try {
        if (fs.readFileSync(workerScriptPath, "utf8") === content) needWrite = false;
      } catch {  }
      if (needWrite) fs.writeFileSync(workerScriptPath, content, "utf8");
    } catch (e) {
      deckWorkerReadyPromise = null;
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", workerScriptPath],
      { stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
    );
    deckWorker = child;
    deckWorkerReady = false;
    deckWorkerBuf = "";
    child.unref?.();

    const startTimeout = setTimeout(() => {
      if (!deckWorkerReady) {
        cleanupDeckWorker();
        reject(new Error("deck_worker_start_timeout"));
      }
    }, 8_000);
    startTimeout.unref?.();

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      deckWorkerBuf += chunk;
      let nl: number;
      while ((nl = deckWorkerBuf.indexOf("\n")) >= 0) {
        const line = deckWorkerBuf.slice(0, nl).replace(/\r$/, "");
        deckWorkerBuf = deckWorkerBuf.slice(nl + 1);
        if (!line) continue;
        if (line === "READY") {
          deckWorkerReady = true;
          clearTimeout(startTimeout);
          resolve();
          continue;
        }
        const p1 = line.indexOf("|");
        if (p1 < 0) continue;
        const tag = line.slice(0, p1);
        const rest = line.slice(p1 + 1);
        const p2 = rest.indexOf("|");
        const id = p2 >= 0 ? rest.slice(0, p2) : rest;
        const payload = p2 >= 0 ? rest.slice(p2 + 1) : "";
        const pending = deckWorkerPending.get(id);
        if (!pending) continue;
        deckWorkerPending.delete(id);
        clearTimeout(pending.timer);
        if (tag === "ERR") pending.reject(new Error(payload || "worker_error"));
        else pending.resolve(payload);
      }
    });

    const onEnd = () => {
      clearTimeout(startTimeout);
      const wasReady = deckWorkerReady;
      if (deckWorker === child) cleanupDeckWorker();
      if (!wasReady) reject(new Error("deck_worker_exited"));
    };
    child.once("exit", onEnd);
    child.once("error", onEnd);
  });

  return deckWorkerReadyPromise;
}

let deckWorkerConsecutiveTimeouts = 0;
async function callDeckWorker(cmd: string, timeoutMs = 3_000): Promise<string> {
  await ensureDeckWorker();
  const child = deckWorker;
  if (!child || !child.stdin || child.killed || child.exitCode !== null) {
    throw new Error("deck_worker_unavailable");
  }
  const id = String(++deckWorkerSeq);
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      deckWorkerPending.delete(id);
      deckWorkerConsecutiveTimeouts++;
      if (deckWorkerConsecutiveTimeouts >= 2) {
        deckWorkerConsecutiveTimeouts = 0;
        cleanupDeckWorker();
      }
      reject(new Error("deck_worker_timeout"));
    }, timeoutMs);
    timer.unref?.();
    deckWorkerPending.set(id, {
      resolve: (v) => { deckWorkerConsecutiveTimeouts = 0; resolve(v); },
      reject,
      timer,
    });
    try {
      child.stdin!.write(`${cmd.replace("{id}", id)}\n`, "utf8");
    } catch (e) {
      clearTimeout(timer);
      deckWorkerPending.delete(id);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

export function warmPcDeck(): void {
  if (process.platform !== "win32") return;
  void ensureDeckWorker().catch(() => {});
}

export interface WindowsVolumeResult {
  ok: boolean;
  before?: number;
  after?: number;
  muted?: boolean;
  detail: string;
}

export async function adjustWindowsMasterVolume(opts: {
  op: "get" | "set" | "delta" | "mute" | "unmute" | "toggle_mute";
  value?: number;
}): Promise<WindowsVolumeResult> {
  if (process.platform !== "win32") {
    return { ok: false, detail: "当前非 Windows 系统，暂不支持直接调节系统主音量" };
  }
  const val = Number.isFinite(Number(opts.value)) ? Math.round(Number(opts.value)) : 0;
  try {
    const raw = await callDeckWorker(`VOL|{id}|${opts.op}|${val}`, 3_500);
    const j = JSON.parse(raw) as { before: number; after: number; muted: boolean };
    if (opts.op === "get") {
      return {
        ok: true,
        before: j.before,
        after: j.after,
        muted: j.muted,
        detail: `当前电脑系统主音量是 ${j.after}%${j.muted ? "（静音状态）" : ""}`,
      };
    }
    if (opts.op === "mute") {
      return { ok: true, before: j.before, after: j.after, muted: j.muted, detail: `已将电脑系统静音（原音量 ${j.before}%）` };
    }
    if (opts.op === "unmute") {
      return { ok: true, before: j.before, after: j.after, muted: j.muted, detail: `已取消电脑静音，当前系统主音量 ${j.after}%` };
    }
    if (opts.op === "toggle_mute") {
      return { ok: true, before: j.before, after: j.after, muted: j.muted, detail: j.muted ? "已将电脑系统静音" : `已取消电脑静音，当前音量 ${j.after}%` };
    }
    if (opts.op === "set") {
      return {
        ok: true,
        before: j.before,
        after: j.after,
        muted: j.muted,
        detail: `系统主音量已从 ${j.before}% 调到 ${j.after}%`,
      };
    }
    const diff = j.after - j.before;
    const verb = diff === 0 ? "保持在" : diff < 0 ? `已从 ${j.before}% 调低 ${Math.abs(diff)}% 到` : `已从 ${j.before}% 调高 ${diff}% 到`;
    return {
      ok: true,
      before: j.before,
      after: j.after,
      muted: j.muted,
      detail: `系统主音量${verb} ${j.after}%`,
    };
  } catch (e) {
    if (opts.op === "delta" && val < 0) { const fb = await runPcDeckAction("vol_down"); return { ok: fb.ok, detail: fb.message }; }
    if (opts.op === "delta" && val > 0) { const fb = await runPcDeckAction("vol_up"); return { ok: fb.ok, detail: fb.message }; }
    if (opts.op === "mute" || opts.op === "unmute" || opts.op === "toggle_mute") { const fb = await runPcDeckAction("vol_mute"); return { ok: fb.ok, detail: fb.message }; }
    return { ok: false, detail: `本机音频接口不可用（${e instanceof Error ? e.message : String(e)}）` };
  }
}

export interface WindowsBrightnessResult {
  ok: boolean;
  before?: number;
  after?: number;
  detail: string;
}

export async function adjustWindowsBrightness(opts: {
  op: "get" | "set" | "delta";
  value?: number;
}): Promise<WindowsBrightnessResult> {
  if (process.platform !== "win32") {
    return { ok: false, detail: "当前非 Windows 系统，暂不支持直接调节屏幕亮度" };
  }
  const val = Number.isFinite(Number(opts.value)) ? Math.round(Number(opts.value)) : 0;
  try {
    const raw = await callDeckWorker(`BRI|{id}|${opts.op}|${val}`, 3_500);
    const j = JSON.parse(raw) as { before: number; after: number };
    if (opts.op === "get") {
      return { ok: true, before: j.before, after: j.after, detail: `当前电脑屏幕亮度是 ${j.after}%` };
    }
    if (opts.op === "set") {
      return { ok: true, before: j.before, after: j.after, detail: `电脑屏幕亮度已从 ${j.before}% 调到 ${j.after}%` };
    }
    const diff = j.after - j.before;
    const verb = diff === 0 ? "保持在" : diff < 0 ? `已从 ${j.before}% 调暗 ${Math.abs(diff)}% 到` : `已从 ${j.before}% 调亮 ${diff}% 到`;
    return { ok: true, before: j.before, after: j.after, detail: `电脑屏幕亮度${verb} ${j.after}%` };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      detail: /no_wmi_brightness|not supported|Invalid class/i.test(msg)
        ? "当前显示器不支持 Windows WMI 亮度直控（常见于外接台式显示器，需用显示器实体键或 DDC 工具）"
        : `本机屏幕亮度接口不可用（${msg}）`,
    };
  }
}

export type PcWindowAction = "minimize" | "maximize" | "restore" | "snap_left" | "snap_right" | "switch_prev" | "focus" | "close";

export interface WindowsWindowResult {
  ok: boolean;
  title?: string;
  detail: string;
}

export async function controlWindowsWindow(opts: {
  action: PcWindowAction;
  target?: string;
  fallbackForeground?: boolean;
}): Promise<WindowsWindowResult> {
  if (process.platform !== "win32") {
    return { ok: false, detail: "当前非 Windows 系统，暂不支持本机窗口控制" };
  }
  const qB64 = opts.target ? Buffer.from(opts.target.trim(), "utf8").toString("base64") : "";
  try {
    const raw = await callDeckWorker(`WIN|{id}|${opts.action}|${qB64}`, 3_000);
    const j = JSON.parse(raw) as { ok?: boolean; title?: string; error?: string };
    if (!j.ok) {
      if (j.error === "window_not_found" && opts.action === "close" && opts.target && opts.fallbackForeground) {
        return controlWindowsWindow({ action: "close" });
      }
      if (j.error === "window_not_found") {
        return { ok: false, detail: `当前没找到已打开的「${opts.target || "目标"}」窗口` };
      }
      if (j.error === "desktop_shell") {
        return { ok: false, detail: "当前焦点已经在桌面或任务栏上，没有可操作的应用窗口" };
      }
      if (j.error === "protected_window") {
        return { ok: false, detail: "当前最前面是 Partita 自身窗口，已跳过直接关闭" };
      }
      return { ok: false, detail: `窗口操作未生效（${j.error || "未知原因"}）` };
    }
    const labelMap: Record<PcWindowAction, string> = {
      minimize: j.title ? `已最小化窗口「${j.title.slice(0, 28)}」` : "已最小化当前窗口",
      maximize: j.title ? `已最大化窗口「${j.title.slice(0, 28)}」` : "已最大化当前窗口",
      restore: j.title ? `已还原窗口「${j.title.slice(0, 28)}」大小` : "已还原当前窗口大小",
      snap_left: "已将当前窗口靠左分屏",
      snap_right: "已将当前窗口靠右分屏",
      switch_prev: "已切回上一个窗口",
      focus: j.title ? `已切换到窗口「${j.title.slice(0, 28)}」` : `已切换到「${opts.target || "目标窗口"}」`,
      close: j.title ? `已关闭窗口「${j.title.slice(0, 28)}」` : (opts.target ? `已关闭「${opts.target}」窗口` : "已关闭当前窗口"),
    };
    return { ok: true, title: j.title, detail: labelMap[opts.action] };
  } catch (e) {
    return { ok: false, detail: `窗口控制失败（${e instanceof Error ? e.message : String(e)}）` };
  }
}

export function launchOpenTargetFast(target: { kind: "app" | "site"; name: string; target: string }): { ok: boolean; detail: string } {
  if (process.platform !== "win32") {
    return { ok: false, detail: "当前非 Windows 系统" };
  }
  const dest = String(target.target || "").trim();
  if (!dest) return { ok: false, detail: "目标路径为空" };
  if (target.kind === "site" && !/^https?:\/\//i.test(dest)) {
    return { ok: false, detail: "仅允许打开 http/https 网址" };
  }
  try {
    const child = spawn("cmd.exe", ["/c", "start", "", dest], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return { ok: true, detail: `已立刻打开「${target.name}」` };
  } catch (e) {
    return { ok: false, detail: `打开「${target.name}」失败（${e instanceof Error ? e.message : String(e)}）` };
  }
}

function friendlyMediaApp(raw: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/bilibili/i.test(s)) return "哔哩哔哩";
  if (/cloudmusic|netease/i.test(s)) return "网易云音乐";
  if (/qqmusic/i.test(s)) return "QQ音乐";
  if (/spotify/i.test(s)) return "Spotify";
  if (/applemusic|itunes/i.test(s)) return "Apple Music";
  if (/potplayer/i.test(s)) return "PotPlayer";
  if (/vlc/i.test(s)) return "VLC";
  if (/msedge/i.test(s)) return "Edge 浏览器";
  if (/chrome/i.test(s)) return "Chrome 浏览器";
  if (/firefox/i.test(s)) return "Firefox";
  const seg = s.split(/[\\!]/).pop() || s;
  return seg.replace(/\.exe$/i, "").slice(0, 24);
}

let cachedNowPlaying: WindowsNowPlaying = { status: "stopped", title: "", artist: "", album: "", app: "", artKey: "", updatedAt: 0 };
let cachedNowPlayingArt: { key: string; mime: string; buf: Buffer } | null = null;
let nowPlayingInFlight: Promise<WindowsNowPlaying> | null = null;
const NOW_PLAYING_TTL_MS = 1_200;

function guessArtMime(raw: string, buf: Buffer): string {
  const s = String(raw || "").toLowerCase();
  if (s.includes("png")) return "image/png";
  if (s.includes("webp")) return "image/webp";
  if (s.includes("jpeg") || s.includes("jpg")) return "image/jpeg";
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf.length >= 4 && buf[0] === 0x52 && buf[1] === 0x49) return "image/webp";
  return "image/jpeg";
}

export function getWindowsNowPlayingArt(key?: string): { key: string; mime: string; buf: Buffer } | null {
  if (!cachedNowPlayingArt) return null;
  if (key && cachedNowPlayingArt.key !== key) return cachedNowPlayingArt;
  return cachedNowPlayingArt;
}

function parseNowPlayingPayload(raw: string): WindowsNowPlaying {
  const s = raw.indexOf("{");
  const e = raw.lastIndexOf("}");
  if (s >= 0 && e > s) {
    const parsed = JSON.parse(raw.slice(s, e + 1)) as Record<string, unknown>;
    const stRaw = String(parsed.status || "stopped").toLowerCase();
    const status: WindowsNowPlaying["status"] =
      stRaw === "playing" ? "playing" : stRaw === "paused" ? "paused" : "stopped";
    if (status === "stopped") {
      cachedNowPlayingArt = null;
    } else if (parsed.artChanged === true) {
      const b64 = typeof parsed.artB64 === "string" ? parsed.artB64 : "";
      if (b64.length > 32) {
        try {
          const buf = Buffer.from(b64, "base64");
          if (buf.length > 32 && buf.length <= 500_000) {
            const key = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 10);
            const mime = guessArtMime(String(parsed.artMime || ""), buf);
            cachedNowPlayingArt = { key, mime, buf };
          } else {
            cachedNowPlayingArt = null;
          }
        } catch {
          cachedNowPlayingArt = null;
        }
      } else {
        cachedNowPlayingArt = null;
      }
    }
    return {
      status,
      title: String(parsed.title || "").trim().slice(0, 90),
      artist: String(parsed.artist || "").trim().slice(0, 60),
      album: String(parsed.album || "").trim().slice(0, 60),
      app: friendlyMediaApp(String(parsed.app || "")),
      artKey: cachedNowPlayingArt?.key || "",
      updatedAt: Date.now(),
    };
  }
  return { ...cachedNowPlaying, updatedAt: Date.now() };
}

export async function refreshWindowsNowPlaying(): Promise<WindowsNowPlaying> {
  if (process.platform !== "win32") return { ...cachedNowPlaying };
  if (nowPlayingInFlight) return nowPlayingInFlight;
  nowPlayingInFlight = callDeckWorker("SMTC|{id}", 2_500)
    .then((payload) => {
      cachedNowPlaying = parseNowPlayingPayload(payload);
      return { ...cachedNowPlaying };
    })
    .catch(() => {
      cachedNowPlaying = { ...cachedNowPlaying, updatedAt: Date.now() };
      return { ...cachedNowPlaying };
    })
    .finally(() => {
      nowPlayingInFlight = null;
    });
  return nowPlayingInFlight;
}

export function getWindowsNowPlaying(now = Date.now()): WindowsNowPlaying {
  if (!process.env.NODE_TEST_CONTEXT && process.platform === "win32" && !nowPlayingInFlight && now - cachedNowPlaying.updatedAt >= NOW_PLAYING_TTL_MS) {
    void refreshWindowsNowPlaying();
  }
  return { ...cachedNowPlaying };
}

function runPs(script: string, timeout = 8000): Promise<string> {
  return execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
    { timeout, windowsHide: true },
  ).then((r) => (r.stdout || "").trim());
}

export async function runPcDeckAction(action: PcDeckAction): Promise<{ ok: boolean; message: string; nowPlaying?: WindowsNowPlaying }> {
  if (process.platform !== "win32") {
    return { ok: false, message: "当前仅支持 Windows 电脑控制" };
  }

  if (action === "lock_pc") {
    try {
      spawn("rundll32.exe", ["user32.dll,LockWorkStation"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      return { ok: true, message: "已锁定电脑屏幕" };
    } catch (e) {
      return { ok: false, message: `锁屏失败：${e instanceof Error ? e.message : String(e)}` };
    }
  }

  if (action === "show_desktop") {
    try {
      await callDeckWorker("DESKTOP|{id}", 3_000).catch(() =>
        runPs("(New-Object -ComObject Shell.Application).ToggleDesktop()"),
      );
      return { ok: true, message: "已切换显示桌面" };
    } catch (e) {
      return { ok: false, message: `切换桌面失败：${e instanceof Error ? e.message : String(e)}` };
    }
  }

  const spec = VK_MAP[action];
  if (!spec) return { ok: false, message: "不支持的电脑指令" };

  const repeat = spec.repeat ?? 1;
  try {
    try {
      await callDeckWorker(`VK|{id}|${spec.vk}|${repeat}`, 2_500);
    } catch {
      const ps = [
        "$sig = '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, int dwFlags, int dwExtraInfo);'",
        "$k = Add-Type -MemberDefinition $sig -Name 'PartitaDeckVk' -Namespace 'Win32' -PassThru",
        `for ($i = 0; $i -lt ${repeat}; $i++) { $k::keybd_event(${spec.vk}, 0, 0, 0); $k::keybd_event(${spec.vk}, 0, 2, 0) }`,
      ].join("; ");
      await runPs(ps);
    }

    if (action === "media_play_pause" || action === "media_prev" || action === "media_next") {
      await new Promise((r) => setTimeout(r, 90));
      const nowPlaying = await refreshWindowsNowPlaying();
      setTimeout(() => { void refreshWindowsNowPlaying(); }, 450).unref?.();
      return { ok: true, message: spec.label, nowPlaying };
    }

    return { ok: true, message: spec.label };
  } catch (e) {
    return { ok: false, message: `发送快捷键失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

let cachedDisplayEnv: { at: number; value: ExtendedDisplayEnv } | null = null;

export async function detectExtendedDisplayEnv(force = false): Promise<ExtendedDisplayEnv> {
  if (process.platform !== "win32") {
    return { displays: [], hasSecondary: false, spacedeskInstalled: false, superDisplayInstalled: false };
  }
  const now = Date.now();
  if (!force && cachedDisplayEnv && now - cachedDisplayEnv.at < 10_000) {
    return cachedDisplayEnv.value;
  }

  const ps = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object -Begin { $i = 0 } -Process { $i++; [PSCustomObject]@{ index = $i; deviceName = $_.DeviceName; primary = $_.Primary; x = $_.Bounds.X; y = $_.Bounds.Y; width = $_.Bounds.Width; height = $_.Bounds.Height } })",
    "$svc = Get-Service -Name 'spacedeskService' -ErrorAction SilentlyContinue",
    "$sd = [bool]$svc",
    "$sdRun = [bool]($svc -and $svc.Status -eq 'Running')",
    "$sdListen = $false; $sdClients = 0",
    "try { $ipgp = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties(); $sdListen = [bool]($ipgp.GetActiveTcpListeners() | Where-Object { $_.Port -eq 28252 }); $sdClients = @($ipgp.GetActiveTcpConnections() | Where-Object { $_.LocalEndPoint.Port -eq 28252 -and $_.State -eq 'Established' }).Count } catch {}",
    "$tray = [bool](Get-Process -Name 'spacedeskServiceTray' -ErrorAction SilentlyContinue)",
    "$lastIp = ''",
    "try { Get-ChildItem 'HKLM:\\SOFTWARE\\datronicsoft\\spacedesk' -ErrorAction SilentlyContinue | ForEach-Object { $cd = (Get-ItemProperty $_.PSPath -Name 'ClientDescription' -ErrorAction SilentlyContinue).ClientDescription; if ($cd -and $cd -match '(\\d{1,3}(?:\\.\\d{1,3}){3})') { $lastIp = $Matches[1] } } } catch {}",
    "$sup = [bool](Get-Service -Name 'SuperDisplay*' -ErrorAction SilentlyContinue) -or (Test-Path 'C:\\Program Files\\SuperDisplay')",
    "[PSCustomObject]@{ displays = $screens; spacedeskInstalled = $sd; spacedeskServiceRunning = $sdRun; spacedeskListening = $sdListen; spacedeskClientCount = $sdClients; spacedeskTrayRunning = $tray; lastSpacedeskClientIp = $lastIp; superDisplayInstalled = $sup } | ConvertTo-Json -Depth 4 -Compress",
  ].join("; ");

  try {
    const raw = await runPs(ps, 12_000);
    const parsed = JSON.parse(raw || "{}") as {
      displays?: WindowsDisplayInfo | WindowsDisplayInfo[];
      spacedeskInstalled?: boolean;
      spacedeskServiceRunning?: boolean;
      spacedeskListening?: boolean;
      spacedeskClientCount?: number;
      spacedeskTrayRunning?: boolean;
      lastSpacedeskClientIp?: string;
      superDisplayInstalled?: boolean;
    };
    const list = Array.isArray(parsed.displays)
      ? parsed.displays
      : parsed.displays
        ? [parsed.displays]
        : [];
    const value: ExtendedDisplayEnv = {
      displays: list,
      hasSecondary: list.some((d) => !d.primary),
      spacedeskInstalled: parsed.spacedeskInstalled === true,
      spacedeskServiceRunning: parsed.spacedeskServiceRunning === true,
      spacedeskListening: parsed.spacedeskListening === true,
      spacedeskClientCount: typeof parsed.spacedeskClientCount === "number" ? parsed.spacedeskClientCount : 0,
      spacedeskTrayRunning: parsed.spacedeskTrayRunning === true,
      lastSpacedeskClientIp: typeof parsed.lastSpacedeskClientIp === "string" && parsed.lastSpacedeskClientIp ? parsed.lastSpacedeskClientIp : undefined,
      superDisplayInstalled: parsed.superDisplayInstalled === true,
    };
    cachedDisplayEnv = { at: Date.now(), value };
    return value;
  } catch {
    return cachedDisplayEnv?.value ?? { displays: [], hasSecondary: false, spacedeskInstalled: false, superDisplayInstalled: false };
  }
}

function findSpacedeskExe(filename: string): string | null {
  const candidates = [
    path.join(process.env.PROGRAMFILES || "C:\\Program Files", "datronicsoft", "spacedesk", filename),
    path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "datronicsoft", "spacedesk", filename),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) ?? null;
}

function findAdbExe(): string | null {
  const candidates = [
    process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, "platform-tools", "adb.exe") : "",
    process.env.ANDROID_SDK_ROOT ? path.join(process.env.ANDROID_SDK_ROOT, "platform-tools", "adb.exe") : "",
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", "adb.exe") : "",
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function probeTcpPort(host: string, port: number, timeoutMs = 700): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      try {
        if (ok) sock.end();
        sock.destroy();
      } catch {  }
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once("connect", () => finish(true));
    sock.once("error", () => finish(false));
  });
}

async function runAdb(adbPath: string, args: string[], timeoutMs = 4_500): Promise<string> {
  const { stdout } = await execFileAsync(adbPath, args, { timeout: timeoutMs, windowsHide: true });
  return (stdout || "").trim();
}

interface AdbParsedDevices {
  usbOnline: string[];
  tcpOnline: string[];
  unauthorized: string[];
  offline: string[];
}

function parseAdbDevicesState(devicesOut: string): AdbParsedDevices {
  const out: AdbParsedDevices = { usbOnline: [], tcpOnline: [], unauthorized: [], offline: [] };
  for (const rawLine of devicesOut.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const [serial, st] = parts;
    if (st === "device") {
      if (serial.includes(":")) out.tcpOnline.push(serial);
      else out.usbOnline.push(serial);
    } else if (st === "unauthorized") {
      out.unauthorized.push(serial);
    } else if (st === "offline") {
      out.offline.push(serial);
    }
  }
  return out;
}

interface SavedDeskAdbTablet {
  mac?: string;
  lastIp?: string;
  port?: number;
  pkg?: string;
  model?: string;
  updatedAt?: number;
}

interface SavedDeskAdbStore {
  tablets: SavedDeskAdbTablet[];
}

function deskAdbInfoPath(): string {
  return dataPath("desk-adb.json");
}

function loadSavedDeskAdbStore(): SavedDeskAdbStore {
  if (process.env.NODE_TEST_CONTEXT) return { tablets: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(deskAdbInfoPath(), "utf8")) as Partial<SavedDeskAdbStore & SavedDeskAdbTablet>;
    if (raw && Array.isArray(raw.tablets)) {
      return { tablets: raw.tablets.filter((t) => t && typeof t === "object") };
    }
    if (raw && (raw.mac || raw.lastIp)) {
      return {
        tablets: [{
          mac: raw.mac,
          lastIp: raw.lastIp,
          port: raw.port || 5555,
          pkg: raw.pkg,
          model: raw.model,
          updatedAt: raw.updatedAt,
        }],
      };
    }
  } catch {  }
  return { tablets: [] };
}

function saveDeskAdbTablet(entry: SavedDeskAdbTablet): void {
  if (process.env.NODE_TEST_CONTEXT) return;
  try {
    const store = loadSavedDeskAdbStore();
    const macNorm = entry.mac ? normalizeMac(entry.mac) : "";
    const filtered = store.tablets.filter((t) => {
      if (macNorm && t.mac && normalizeMac(t.mac) === macNorm) return false;
      if (!macNorm && entry.lastIp && t.lastIp === entry.lastIp) return false;
      return true;
    });
    const prev = store.tablets.find((t) => (macNorm && t.mac && normalizeMac(t.mac) === macNorm) || (entry.lastIp && t.lastIp === entry.lastIp));
    const merged: SavedDeskAdbTablet = {
      ...prev,
      ...entry,
      ...(macNorm ? { mac: macNorm } : {}),
      port: entry.port || prev?.port || 5555,
      updatedAt: Date.now(),
    };
    const next: SavedDeskAdbStore = { tablets: [merged, ...filtered].slice(0, 8) };
    const p = deskAdbInfoPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(next, null, 2), "utf8");
  } catch {  }
}

function normalizeMac(raw: string): string {
  return raw.trim().toLowerCase().replace(/-/g, ":");
}

function getLocalLanIpv4s(): string[] {
  const out: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const [name, entries] of Object.entries(ifaces)) {
    if (/vmware|virtual|vethernet|wsl|hyper-v|radmin|zerotier|tailscale|meta|tun|tap|clash|loopback|docker|vpn/i.test(name)) {
      continue;
    }
    for (const info of entries || []) {
      if (info.family === "IPv4" && !info.internal && info.address) {
        if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(info.address)) {
          out.push(info.address);
        }
      }
    }
  }
  return out.sort((a, b) => Number(!a.startsWith("192.168.")) - Number(!b.startsWith("192.168.")));
}

function pickBestLocalLanIp(preferPeerIp?: string): string | null {
  const ips = getLocalLanIpv4s();
  if (!ips.length) return null;
  if (preferPeerIp) {
    const peerPrefix = preferPeerIp.split(".").slice(0, 3).join(".");
    const sameSubnet = ips.find((ip) => ip.split(".").slice(0, 3).join(".") === peerPrefix);
    if (sameSubnet) return sameSubnet;
  }
  return ips[0];
}

function readOrCreateDeskToken(): string {
  const p = dataPath("desk-token");
  try {
    const raw = fs.readFileSync(p, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(raw)) return raw;
  } catch {  }
  const next = crypto.randomBytes(32).toString("hex");
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, next, "utf8");
  } catch {  }
  return next;
}

function resolveLocalDeskLanUrl(preferPeerIp?: string): string | null {
  const ip = pickBestLocalLanIp(preferPeerIp);
  if (!ip) return null;
  const port = Number(process.env.PARTITA_BRAIN_PORT) || BRAIN_PORT;
  const token = readOrCreateDeskToken();
  return `http://${ip}:${port}/desk?token=${token}`;
}

async function detectUsbPortableAndroidConnected(): Promise<boolean> {
  if (process.platform !== "win32") return false;
  try {
    const raw = await runPs(
      "$d = Get-PnpDevice -Class WPD -Status OK -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match 'USB' }; if ($d) { '1' } else { '0' }",
      5_000,
    );
    return raw.trim() === "1";
  } catch {
    return false;
  }
}

async function isLikelyTabletDevice(adbPath: string, serial: string, pkgs: string[]): Promise<boolean> {
  if (pkgs.some((p) => /partita|soullink/i.test(p))) return false;
  const [chars, sizeRaw, densityRaw] = await Promise.all([
    runAdb(adbPath, ["-s", serial, "shell", "getprop", "ro.build.characteristics"], 3_000).catch(() => ""),
    runAdb(adbPath, ["-s", serial, "shell", "wm", "size"], 3_000).catch(() => ""),
    runAdb(adbPath, ["-s", serial, "shell", "wm", "density"], 3_000).catch(() => ""),
  ]);
  if (/tablet/i.test(chars)) return true;
  const sm = sizeRaw.match(/(\d+)x(\d+)/);
  const dm = densityRaw.match(/(\d+)/);
  if (sm && dm) {
    const minPx = Math.min(Number(sm[1]), Number(sm[2]));
    const dpi = Number(dm[1]);
    if (dpi > 0 && (minPx / (dpi / 160)) >= 560) return true;
  }
  return false;
}

async function lookupArpMacMap(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const { stdout } = await execFileAsync("arp", ["-a"], { timeout: 3_000, windowsHide: true });
    for (const line of String(stdout || "").split(/\r?\n/)) {
      const m = line.match(/^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F]{2}(?:-[0-9a-fA-F]{2}){5})\b/);
      if (m) map.set(m[1], normalizeMac(m[2]));
    }
  } catch {  }
  return map;
}

async function lookupIpByMac(mac: string): Promise<string | null> {
  const target = normalizeMac(mac);
  if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(target)) return null;
  const arp = await lookupArpMacMap();
  for (const [ip, m] of arp.entries()) {
    if (m === target) return ip;
  }
  return null;
}

export function buildLanSubnetScanIps(
  localIps: readonly string[],
  excludeIps: ReadonlySet<string> = new Set(),
): string[] {
  const selfSet = new Set(localIps);
  const prefixes: string[] = [];
  for (const ip of localIps) {
    if (!/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) continue;
    const prefix = ip.split(".").slice(0, 3).join(".");
    if (!prefixes.includes(prefix)) prefixes.push(prefix);
  }
  const out: string[] = [];
  for (const prefix of prefixes.slice(0, 2)) {
    for (let host = 2; host <= 254; host++) {
      const ip = `${prefix}.${host}`;
      if (selfSet.has(ip) || excludeIps.has(ip)) continue;
      out.push(ip);
    }
  }
  return out;
}

async function scanLanSubnetTcpPort(
  ips: readonly string[],
  port = 5555,
  timeoutMs = 420,
  concurrency = 48,
): Promise<string[]> {
  if (!ips.length) return [];
  const hits: string[] = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < ips.length) {
      const ip = ips[cursor++];
      if (await probeTcpPort(ip, port, timeoutMs)) {
        hits.push(ip);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ips.length) }, () => worker()));
  return hits;
}

async function listLanArpIpv4s(): Promise<string[]> {
  const localPrefixes = new Set(
    getLocalLanIpv4s()
      .map((ip) => ip.split(".").slice(0, 3).join("."))
      .filter((p) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(p)),
  );
  if (!localPrefixes.size) return [];
  const out: string[] = [];
  try {
    const { stdout } = await execFileAsync("arp", ["-a"], { timeout: 3_000, windowsHide: true });
    for (const line of String(stdout || "").split(/\r?\n/)) {
      const m = line.match(/^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F]{2}(?:-[0-9a-fA-F]{2}){5})\s+dynamic\b/i);
      if (!m) continue;
      const ip = m[1];
      const prefix = ip.split(".").slice(0, 3).join(".");
      if (localPrefixes.has(prefix) && !ip.endsWith(".1") && !ip.endsWith(".255") && !out.includes(ip)) {
        out.push(ip);
      }
    }
  } catch {  }
  return out.slice(0, 24);
}

interface UiXmlNode {
  text: string;
  resourceId: string;
  checked: boolean;
  cx: number;
  cy: number;
}

function parseUiXmlNodes(xml: string): UiXmlNode[] {
  const nodes: UiXmlNode[] = [];
  const re = /<node\b([^>]+?)\/?\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const b = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!b) continue;
    const x1 = Number(b[1]);
    const y1 = Number(b[2]);
    const x2 = Number(b[3]);
    const y2 = Number(b[4]);
    if (x2 <= x1 || y2 <= y1) continue;
    const text = (attrs.match(/text="([^"]*)"/)?.[1] ?? "").trim();
    const resourceId = (attrs.match(/resource-id="([^"]*)"/)?.[1] ?? "").trim();
    const checked = attrs.includes('checked="true"');
    nodes.push({
      text,
      resourceId,
      checked,
      cx: Math.round((x1 + x2) / 2),
      cy: Math.round((y1 + y2) / 2),
    });
  }
  return nodes;
}

async function dumpTabletUiXml(adbPath: string, serial: string): Promise<string> {
  await runAdb(adbPath, ["-s", serial, "shell", "uiautomator", "dump", "/sdcard/partita_ui.xml"], 5_000).catch(() => "");
  return runAdb(adbPath, ["-s", serial, "shell", "cat", "/sdcard/partita_ui.xml"], 4_000).catch(() => "");
}

async function driveSpacedeskAutoConnect(
  adbPath: string,
  serial: string,
  pkg: string,
): Promise<{ tappedPcIp?: string; alreadyConnected?: boolean }> {
  const localIps = getLocalLanIpv4s();
  const localIpSet = new Set(localIps);

  let xml = await dumpTabletUiXml(adbPath, serial);
  const detached = parseUiXmlNodes(xml).find((n) => n.resourceId.endsWith(":id/txtDisplayDetached"));
  const staleMatch = detached?.text.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
  const isStaleIp = Boolean(staleMatch && !localIpSet.has(staleMatch[1]));
  const inApp = xml.includes(`package="${pkg}"`);

  if (isStaleIp) {
    console.log(`[副屏·自动拉起] 检测到平板 Spacedesk 卡在旧 IP(${staleMatch![1]})，重启客户端刷新发现列表`);
    await runAdb(adbPath, ["-s", serial, "shell", "am", "force-stop", pkg], 3_000).catch(() => "");
    await runAdb(adbPath, ["-s", serial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], 4_000).catch(() => "");
    await new Promise<void>((r) => setTimeout(r, 2000));
  } else if (!inApp) {
    await runAdb(adbPath, ["-s", serial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], 4_000).catch(() => "");
    await new Promise<void>((r) => setTimeout(r, 1800));
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    xml = await dumpTabletUiXml(adbPath, serial);
    if (!xml) {
      await new Promise<void>((r) => setTimeout(r, 1000));
      continue;
    }
    const nodes = parseUiXmlNodes(xml);

    const okBtn = nodes.find((n) => n.resourceId.endsWith(":id/btnPositiveDlg"));
    if (okBtn) {
      const chk = nodes.find((n) => n.resourceId.endsWith(":id/chkDlgMain") && !n.checked);
      if (chk) {
        await runAdb(adbPath, ["-s", serial, "shell", "input", "tap", String(chk.cx), String(chk.cy)], 3_000).catch(() => "");
        await new Promise<void>((r) => setTimeout(r, 250));
      }
      await runAdb(adbPath, ["-s", serial, "shell", "input", "tap", String(okBtn.cx), String(okBtn.cy)], 3_000).catch(() => "");
      await new Promise<void>((r) => setTimeout(r, 1800));
      continue;
    }

    const connNode = nodes.find(
      (n) => !n.resourceId.endsWith(":id/txtDisplayDetached")
        && (n.resourceId.endsWith(":id/expandedListItemText") || /Connection:/i.test(n.text) || localIps.some((ip) => n.text.includes(ip)))
        && localIps.some((ip) => n.text.includes(ip)),
    );
    if (connNode) {
      const hitIp = localIps.find((ip) => connNode.text.includes(ip));
      await runAdb(adbPath, ["-s", serial, "shell", "input", "tap", String(connNode.cx), String(connNode.cy)], 3_000).catch(() => "");
      console.log(`[副屏·自动拉起] 已在平板 Spacedesk 发现列表自动点击连接本机（${hitIp}）`);
      return { tappedPcIp: hitIp };
    }

    const hasDisplay = nodes.some((n) => n.resourceId.endsWith(":id/rlDisplay"));
    const stillDetached = nodes.some((n) => n.resourceId.endsWith(":id/txtDisplayDetached"));
    if (hasDisplay && !stillDetached) {
      return { alreadyConnected: true };
    }

    if (stillDetached) {
      const det2 = nodes.find((n) => n.resourceId.endsWith(":id/txtDisplayDetached"));
      const m2 = det2?.text.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
      if (m2 && !localIpSet.has(m2[1])) {
        await runAdb(adbPath, ["-s", serial, "shell", "am", "force-stop", pkg], 3_000).catch(() => "");
        await runAdb(adbPath, ["-s", serial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], 4_000).catch(() => "");
      }
    }
    await new Promise<void>((r) => setTimeout(r, 1500));
  }

  return {};
}

async function tryWakeAndroidViewerViaAdb(
  env: ExtendedDisplayEnv,
  opts: { pairNew?: boolean } = {},
): Promise<{
  attempted: boolean;
  woke: boolean;
  deviceLabel?: string;
  deviceModel?: string;
  launchedApp?: string;
  tappedPcIp?: string;
  provisionedWireless?: boolean;
  unauthorized?: boolean;
  unauthorizedIsWireless?: boolean;
  usbPortableWithoutAdb?: boolean;
  launchedBrowserDesk?: boolean;
  deskLanUrl?: string;
}> {
  if (process.platform !== "win32") return { attempted: false, woke: false };
  const adbPath = findAdbExe();
  if (!adbPath) {
    const usbPortable = await detectUsbPortableAndroidConnected();
    return { attempted: false, woke: false, usbPortableWithoutAdb: usbPortable };
  }

  try {
    let parsed = parseAdbDevicesState(await runAdb(adbPath, ["devices"], 10_000));
    const store = loadSavedDeskAdbStore();
    const savedMacs = new Set(store.tablets.map((t) => (t.mac ? normalizeMac(t.mac) : "")).filter(Boolean));

    const connectTargetsWithHandshake = async (targets: readonly { host: string; port: number }[]) => {
      if (!targets.length) return;
      // 刚用原始 TCP 探测过 5555 端口后稍等片刻，避免 Android adbd 尚未清理完探测连接时收到 adb connect 误落入 unauthorized
      await new Promise<void>((r) => setTimeout(r, 350));
      const connectedKeys: string[] = [];
      for (const hit of targets) {
        const key = `${hit.host}:${hit.port}`;
        connectedKeys.push(key);
        await runAdb(adbPath, ["connect", key], 4_000).catch(() => "");
      }
      parsed = parseAdbDevicesState(await runAdb(adbPath, ["devices"], 4_000));
      for (let wait = 0; !parsed.tcpOnline.length && (parsed.unauthorized.length || parsed.offline.length) && wait < 4; wait++) {
        await new Promise<void>((r) => setTimeout(r, 850));
        if (wait === 1) {
          // 对已登记为 unauthorized/offline 的无线 transport 直接再次 adb connect 会被 ADB 当作 no-op，需先 disconnect 再重连触发重新握手
          const staleKeys = connectedKeys.filter((k) => parsed.offline.includes(k) || parsed.unauthorized.includes(k));
          if (staleKeys.length) {
            for (const key of staleKeys) {
              await runAdb(adbPath, ["disconnect", key], 2_500).catch(() => "");
            }
            await new Promise<void>((r) => setTimeout(r, 550));
            for (const key of staleKeys) {
              await runAdb(adbPath, ["connect", key], 4_000).catch(() => "");
            }
          }
        }
        parsed = parseAdbDevicesState(await runAdb(adbPath, ["devices"], 4_000));
      }
      for (const off of parsed.offline) {
        if (off.includes(":") && connectedKeys.includes(off)) {
          await runAdb(adbPath, ["disconnect", off], 2_500).catch(() => "");
        }
      }
      if (parsed.offline.some((off) => off.includes(":"))) {
        parsed = parseAdbDevicesState(await runAdb(adbPath, ["devices"], 4_000));
      }
    };

    if (!parsed.usbOnline.length && !parsed.tcpOnline.length) {
      for (const staleOff of parsed.offline.filter((s) => s.includes(":"))) {
        await runAdb(adbPath, ["disconnect", staleOff], 2_500).catch(() => "");
      }
      const staleUnauthTcp = parsed.unauthorized.filter((s) => s.includes(":"));
      if (staleUnauthTcp.length) {
        for (const key of staleUnauthTcp) {
          await runAdb(adbPath, ["disconnect", key], 2_500).catch(() => "");
        }
        await new Promise<void>((r) => setTimeout(r, 550));
        for (const key of staleUnauthTcp) {
          await runAdb(adbPath, ["connect", key], 4_000).catch(() => "");
        }
        parsed = parseAdbDevicesState(await runAdb(adbPath, ["devices"], 4_000));
        for (let wait = 0; !parsed.tcpOnline.length && parsed.unauthorized.length && wait < 3; wait++) {
          await new Promise<void>((r) => setTimeout(r, 800));
          parsed = parseAdbDevicesState(await runAdb(adbPath, ["devices"], 4_000));
        }
      }
    }

    if (!parsed.usbOnline.length && !parsed.tcpOnline.length && !parsed.unauthorized.length) {
      const candidates: Array<{ host: string; port: number }> = [];
      const addTarget = (raw: string | undefined, defaultPort = 5555) => {
        const s = (raw || "").trim();
        if (!s) return;
        const m = s.match(/^([^:]+):(\d+)$/);
        const host = m ? m[1] : s;
        const port = m ? Number(m[2]) : defaultPort;
        if (host && Number.isFinite(port) && !candidates.some((c) => c.host === host && c.port === port)) {
          candidates.push({ host, port });
        }
      };
      addTarget(process.env.PARTITA_DESK_ADB_TARGET);
      for (const tab of store.tablets) {
        if (tab.mac) {
          const arpIp = await lookupIpByMac(tab.mac);
          if (arpIp) addTarget(arpIp, tab.port || 5555);
        }
        addTarget(tab.lastIp, tab.port || 5555);
      }
      addTarget(env.lastSpacedeskClientIp, 5555);
      for (const lanIp of await listLanArpIpv4s()) addTarget(lanIp, 5555);

      const probed = await Promise.all(
        candidates.map(async (c) => ({ ...c, open: await probeTcpPort(c.host, c.port, 700) })),
      );
      const reachable = probed.filter((c) => c.open);
      if (reachable.length) {
        await connectTargetsWithHandshake(reachable);
      }

      if (!parsed.usbOnline.length && !parsed.tcpOnline.length && !parsed.unauthorized.length) {
        const triedHosts = new Set(candidates.map((c) => c.host));
        const scanIps = buildLanSubnetScanIps(getLocalLanIpv4s(), triedHosts);
        const foundIps = await scanLanSubnetTcpPort(scanIps, 5555, 420, 48);
        if (foundIps.length) {
          const freshArp = await lookupArpMacMap();
          const ranked = [...foundIps].sort((a, b) => {
            const ma = savedMacs.has(freshArp.get(a) ?? "") ? 0 : 1;
            const mb = savedMacs.has(freshArp.get(b) ?? "") ? 0 : 1;
            return ma - mb;
          });
          console.log(`[副屏·自动拉起] 局域网主动扫描发现 TCP 5555 候选：${ranked.join("、")}`);
          await connectTargetsWithHandshake(ranked.map((host) => ({ host, port: 5555 })));
        }
      }
    }

    const orderedSerials = [...parsed.usbOnline, ...parsed.tcpOnline];
    if (!orderedSerials.length) {
      if (parsed.unauthorized.length) {
        const isWireless = parsed.unauthorized.every((s) => s.includes(":"));
        return { attempted: true, woke: false, unauthorized: true, unauthorizedIsWireless: isWireless };
      }
      const usbPortable = await detectUsbPortableAndroidConnected();
      return { attempted: true, woke: false, usbPortableWithoutAdb: usbPortable };
    }

    let fallbackNewTablet: { serial: string; isUsb: boolean; pkgs: string[] } | null = null;

    for (const serial of orderedSerials) {
      const isUsb = !serial.includes(":");
      const pkgsRaw = await runAdb(adbPath, ["-s", serial, "shell", "pm", "list", "packages"], 4_000).catch(() => "");
      const pkgs = pkgsRaw
        .split(/\r?\n/)
        .map((l) => l.replace(/^package:/, "").trim())
        .filter(Boolean);
      const spacedeskPkg = pkgs.find((p) => /spacedesk/i.test(p));
      const superDisplayPkg = pkgs.find((p) => /superdisplay/i.test(p));
      const chosen = env.spacedeskInstalled
        ? (spacedeskPkg || superDisplayPkg)
        : (superDisplayPkg || spacedeskPkg);

      if (!chosen) {
        if (!fallbackNewTablet && (isUsb || opts.pairNew) && await isLikelyTabletDevice(adbPath, serial, pkgs)) {
          fallbackNewTablet = { serial, isUsb, pkgs };
        }
        continue;
      }

      const [modelOut, macOut, ipOut] = await Promise.all([
        runAdb(adbPath, ["-s", serial, "shell", "getprop", "ro.product.model"], 3_000).catch(() => ""),
        runAdb(adbPath, ["-s", serial, "shell", "cat", "/sys/class/net/wlan0/address"], 3_000).catch(() => ""),
        runAdb(adbPath, ["-s", serial, "shell", "ip", "-f", "inet", "addr", "show", "wlan0"], 3_000).catch(() => ""),
      ]);
      const model = modelOut.trim() || undefined;
      const mac = normalizeMac(macOut);
      const wlanIp = ipOut.match(/inet\s+(\d{1,3}(?:\.\d{1,3}){3})\//)?.[1];

      let provisionedWireless = false;
      let controlSerial = serial;
      if (isUsb && wlanIp) {
        const alreadyWireless = await probeTcpPort(wlanIp, 5555, 500);
        if (!alreadyWireless) {
          await runAdb(adbPath, ["-s", serial, "tcpip", "5555"], 5_000).catch(() => "");
          await new Promise<void>((r) => setTimeout(r, 1200));
          const connOut = await runAdb(adbPath, ["connect", `${wlanIp}:5555`], 4_000).catch(() => "");
          if (/connected to/i.test(connOut)) {
            provisionedWireless = true;
            controlSerial = `${wlanIp}:5555`;
          }
        }
      }

      saveDeskAdbTablet({
        ...( /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) ? { mac } : {} ),
        ...(wlanIp ? { lastIp: wlanIp } : {}),
        ...(model ? { model } : {}),
        port: 5555,
        pkg: chosen,
      });

      await runAdb(adbPath, ["-s", controlSerial, "shell", "input", "keyevent", "KEYCODE_WAKEUP"], 3_000).catch(() => "");
      await runAdb(adbPath, ["-s", controlSerial, "shell", "wm", "dismiss-keyguard"], 3_000).catch(() => "");

      let tappedPcIp: string | undefined;
      if (/spacedesk/i.test(chosen)) {
        const auto = await driveSpacedeskAutoConnect(adbPath, controlSerial, chosen);
        tappedPcIp = auto.tappedPcIp;
      } else {
        await runAdb(adbPath, ["-s", controlSerial, "shell", "monkey", "-p", chosen, "-c", "android.intent.category.LAUNCHER", "1"], 4_000).catch(() => "");
      }
      console.log(`[副屏·自动拉起] 已通过 ADB(${controlSerial}${model ? `/${model}` : ""}) 唤醒平板并启动 ${chosen}${tappedPcIp ? `（已自动点击连接 ${tappedPcIp}）` : ""}`);
      return {
        attempted: true,
        woke: true,
        deviceLabel: controlSerial,
        deviceModel: model,
        launchedApp: chosen,
        tappedPcIp,
        provisionedWireless,
      };
    }

    if (fallbackNewTablet) {
      const { serial, isUsb } = fallbackNewTablet;
      const [modelOut, macOut, ipOut] = await Promise.all([
        runAdb(adbPath, ["-s", serial, "shell", "getprop", "ro.product.model"], 3_000).catch(() => ""),
        runAdb(adbPath, ["-s", serial, "shell", "cat", "/sys/class/net/wlan0/address"], 3_000).catch(() => ""),
        runAdb(adbPath, ["-s", serial, "shell", "ip", "-f", "inet", "addr", "show", "wlan0"], 3_000).catch(() => ""),
      ]);
      const model = modelOut.trim() || "新平板";
      const mac = normalizeMac(macOut);
      const wlanIp = ipOut.match(/inet\s+(\d{1,3}(?:\.\d{1,3}){3})\//)?.[1];
      let provisionedWireless = false;
      let controlSerial = serial;
      if (isUsb && wlanIp) {
        const alreadyWireless = await probeTcpPort(wlanIp, 5555, 500);
        if (!alreadyWireless) {
          await runAdb(adbPath, ["-s", serial, "tcpip", "5555"], 5_000).catch(() => "");
          await new Promise<void>((r) => setTimeout(r, 1200));
          const connOut = await runAdb(adbPath, ["connect", `${wlanIp}:5555`], 4_000).catch(() => "");
          if (/connected to/i.test(connOut)) {
            provisionedWireless = true;
            controlSerial = `${wlanIp}:5555`;
          }
        }
      }

      saveDeskAdbTablet({
        ...( /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) ? { mac } : {} ),
        ...(wlanIp ? { lastIp: wlanIp } : {}),
        model,
        port: 5555,
      });

      const deskLanUrl = resolveLocalDeskLanUrl(wlanIp);
      if (deskLanUrl) {
        await runAdb(adbPath, ["-s", controlSerial, "shell", "input", "keyevent", "KEYCODE_WAKEUP"], 3_000).catch(() => "");
        await runAdb(adbPath, ["-s", controlSerial, "shell", "wm", "dismiss-keyguard"], 3_000).catch(() => "");
        await runAdb(
          adbPath,
          ["-s", controlSerial, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", deskLanUrl],
          5_000,
        ).catch(() => "");
        console.log(`[副屏·新设备接入] 新平板 ${model} 未安装 Spacedesk，已自动在平板浏览器拉起 Partita Desk 网页中控`);
        return {
          attempted: true,
          woke: true,
          deviceLabel: controlSerial,
          deviceModel: model,
          provisionedWireless,
          launchedBrowserDesk: true,
          deskLanUrl,
        };
      }
    }

    if (parsed.unauthorized.length) {
      const isWireless = parsed.unauthorized.every((s) => s.includes(":"));
      return { attempted: true, woke: false, unauthorized: true, unauthorizedIsWireless: isWireless };
    }
    return { attempted: true, woke: false };
  } catch {
    return { attempted: true, woke: false };
  }
}

export async function ensureVirtualDisplayHost(
  env: ExtendedDisplayEnv,
  opts: { pairNew?: boolean } = {},
): Promise<VirtualDisplayBootResult> {
  const res: VirtualDisplayBootResult = {
    attemptedStartService: false,
    serviceStarted: false,
    launchedTray: false,
    launchedConsole: false,
    adbWakeAttempted: false,
    adbWokeDevice: false,
    note: "",
  };
  if (process.platform !== "win32") return res;

  const notes: string[] = [];

  if (env.spacedeskInstalled) {
    if (!env.spacedeskServiceRunning) {
      res.attemptedStartService = true;
      try {
        await runPs("Start-Service -Name 'spacedeskService' -ErrorAction Stop", 8_000);
        res.serviceStarted = true;
        cachedDisplayEnv = null;
        notes.push("已自动启动 Spacedesk 服务");
      } catch {
        notes.push("尝试自动启动 Spacedesk 服务未成功（可能需要管理员权限）");
      }
    }

    if (!env.spacedeskTrayRunning) {
      const trayExe = findSpacedeskExe("spacedeskServiceTray.exe");
      if (trayExe) {
        try {
          spawn(trayExe, [], { detached: true, stdio: "ignore", windowsHide: true }).unref();
          res.launchedTray = true;
          notes.push("已拉起 Spacedesk 托盘");
        } catch {  }
      }
    }

    let listening = env.spacedeskListening === true;
    if (res.serviceStarted) {
      await new Promise<void>((r) => setTimeout(r, 1200));
      const refreshed = await detectExtendedDisplayEnv(true);
      listening = refreshed.spacedeskListening === true;
    }
    if (!listening && (env.spacedeskServiceRunning || res.serviceStarted)) {
      const consoleExe = findSpacedeskExe("spacedeskConsole.exe");
      if (consoleExe) {
        try {
          spawn(consoleExe, [], { detached: true, stdio: "ignore" }).unref();
          res.launchedConsole = true;
          notes.push("已打开 Spacedesk 控制台（服务暂未监听 28252 端口）");
        } catch {  }
      }
    }
  }

  if ((!env.hasSecondary && (env.spacedeskClientCount ?? 0) === 0) || opts.pairNew) {
    const adb = await tryWakeAndroidViewerViaAdb(env, opts);
    res.adbWakeAttempted = adb.attempted;
    res.adbWokeDevice = adb.woke;
    res.adbDeviceLabel = adb.deviceLabel;
    res.adbDeviceModel = adb.deviceModel;
    res.adbLaunchedApp = adb.launchedApp;
    res.adbProvisionedWireless = adb.provisionedWireless;
    res.adbUnauthorized = adb.unauthorized;
    res.adbUnauthorizedWireless = adb.unauthorizedIsWireless;
    res.usbPortableWithoutAdb = adb.usbPortableWithoutAdb;
    res.launchedBrowserDesk = adb.launchedBrowserDesk;
    res.deskLanUrl = adb.deskLanUrl;
    if (adb.provisionedWireless) {
      notes.push(`已为${adb.deviceModel ? `「${adb.deviceModel}」` : "新平板"}自动开启无线唤醒通道（可拔数据线）`);
    }
    if (adb.launchedBrowserDesk) {
      notes.push("已在平板浏览器直接打开 Partita 副屏中控");
    } else if (adb.woke) {
      notes.push(`已通过 ADB 唤醒平板并拉起 ${adb.launchedApp || "副屏客户端"}`);
    }
  }

  res.note = notes.join("；");
  return res;
}

function findChromiumExe(): string | null {
  const candidates = [
    path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) ?? null;
}

function excludeDeskWindowFromAeroPeek(): void {
  if (process.platform !== "win32") return;
  const ps = [
    "$code = 'using System; using System.Runtime.InteropServices; public static class DeskDwm { [DllImport(\"dwmapi.dll\")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int sz); }'",
    "Add-Type -TypeDefinition $code",
    "for ($i = 0; $i -lt 16; $i++) {",
    "  $hit = $false",
    "  $procs = Get-CimInstance Win32_Process -Filter \"Name = 'msedge.exe' OR Name = 'chrome.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'desk-browser-profile' }",
    "  foreach ($p in $procs) {",
    "    $pr = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue",
    "    if ($pr -and $pr.MainWindowHandle -ne [IntPtr]::Zero) {",
    "      $v = 1; [void][DeskDwm]::DwmSetWindowAttribute($pr.MainWindowHandle, 12, [ref]$v, 4); $hit = $true",
    "    }",
    "  }",
    "  if ($hit) { break }",
    "  Start-Sleep -Milliseconds 500",
    "}",
  ].join("; ");
  void runPs(ps, 12_000).catch(() => {});
}

export async function isDeskWindowRunning(): Promise<boolean> {
  if (process.platform !== "win32") return false;
  try {
    const out = await runPs(
      "$p = Get-CimInstance Win32_Process -Filter \"Name = 'msedge.exe' OR Name = 'chrome.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'desk-browser-profile' }; if ($p) { '1' } else { '0' }",
      6_000,
    );
    return out.trim() === "1";
  } catch {
    return false;
  }
}

export async function closeDeskOnSecondaryDisplay(): Promise<{ ok: boolean; message: string }> {
  if (process.platform !== "win32") {
    return { ok: false, message: "仅支持 Windows 端控制副屏窗口" };
  }
  try {
    await runPs(
      "Get-CimInstance Win32_Process -Filter \"Name = 'msedge.exe' OR Name = 'chrome.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'desk-browser-profile' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      6_000,
    );
    return { ok: true, message: "已收起副屏中控面板，平板现在可作为普通 Windows 扩展副屏使用" };
  } catch (e) {
    return { ok: false, message: `关闭副屏窗口失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function setWindowsDisplayMode(mode: "extend" | "internal"): Promise<{ ok: boolean; message: string }> {
  if (process.platform !== "win32") {
    return { ok: false, message: "仅支持 Windows 显示拓扑切换" };
  }
  const flag = mode === "extend" ? "/extend" : "/internal";
  try {
    await execFileAsync("DisplaySwitch.exe", [flag], { timeout: 6_000, windowsHide: true });
    cachedDisplayEnv = null;
    await new Promise<void>((r) => setTimeout(r, 1500));
    await detectExtendedDisplayEnv(true);
    return {
      ok: true,
      message: mode === "extend" ? "已开启 Windows 扩展副屏输出" : "已切回仅电脑主屏（扩展副屏已断输出熄屏）",
    };
  } catch (e) {
    return { ok: false, message: `切换显示模式失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

export interface PreferredDisplaySpec {
  deviceName?: string;
  width?: number;
  height?: number;
  displayIndex?: number;
}

export function pickTargetSecondaryDisplay(
  displays: readonly WindowsDisplayInfo[],
  pref?: PreferredDisplaySpec | null,
): WindowsDisplayInfo | null {
  const secondaries = displays.filter((d) => !d.primary);
  if (!secondaries.length) return null;
  if (pref?.displayIndex && Number.isFinite(pref.displayIndex)) {
    const byIdx = secondaries.find((d) => d.index === pref.displayIndex);
    if (byIdx) return byIdx;
  }
  if (pref?.deviceName) {
    const byDev = secondaries.find((d) => d.deviceName === pref.deviceName);
    if (byDev) return byDev;
  }
  if (pref?.width && pref?.height) {
    const bySize = secondaries.find((d) => d.width === pref.width && d.height === pref.height);
    if (bySize) return bySize;
  }
  if (secondaries.length === 1) return secondaries[0];
  return [...secondaries].sort((a, b) => (a.width * a.height) - (b.width * b.height))[0];
}

export async function launchDeskOnSecondaryDisplay(
  url: string,
  pref?: PreferredDisplaySpec | null,
): Promise<{ ok: boolean; message: string; display?: WindowsDisplayInfo }> {
  const env = await detectExtendedDisplayEnv();
  const secondary = pickTargetSecondaryDisplay(env.displays, pref);
  if (!secondary) {
    return {
      ok: false,
      message: "当前 Windows 只检测到 1 块主屏，请先连上扩展副屏或用 Spacedesk 连上平板再试。",
    };
  }
  const exe = findChromiumExe();
  if (!exe) {
    return { ok: false, message: "未找到 Edge 或 Chrome，可手动把浏览器窗口拖到副屏按 F11 全屏。" };
  }
  const panelUrl = new URL(url);
  if (panelUrl.hostname === "127.0.0.1" && panelUrl.pathname === "/desk") panelUrl.searchParams.set("display", "1");
  const profileDir = dataPath("desk-browser-profile");
  try { fs.mkdirSync(profileDir, { recursive: true }); } catch {  }
  try {
    spawn(
      exe,
      [
        `--user-data-dir=${profileDir}`,
        `--app=${panelUrl.href}`,
        `--window-position=${secondary.x},${secondary.y}`,
        `--window-size=${secondary.width},${secondary.height}`,
        "--start-fullscreen",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-extensions",
        "--disable-sync",
        "--disable-component-update",
        "--disable-background-networking",
      ],
      { detached: true, stdio: "ignore" },
    ).unref();
    excludeDeskWindowFromAeroPeek();
    return {
      ok: true,
      message: `已在扩展副屏（${secondary.width}×${secondary.height}）全屏铺开 Partita Desk`,
      display: secondary,
    };
  } catch (e) {
    return { ok: false, message: `拉起副屏窗口失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function openPrimaryScreenQrWindow(url: string): Promise<{ ok: boolean; message: string }> {
  if (process.platform !== "win32") return { ok: false, message: "仅支持 Windows 主屏弹窗" };
  const exe = findChromiumExe();
  if (!exe) return { ok: false, message: "未找到 Edge 或 Chrome" };
  await closePrimaryScreenQrWindow().catch(() => null);
  const env = await detectExtendedDisplayEnv(false);
  const primary = env.displays.find((d) => d.primary) ?? { x: 0, y: 0, width: 1280, height: 800 };
  const w = 460;
  const h = 580;
  const posX = Math.max(0, Math.round(primary.x + (primary.width - w) / 2));
  const posY = Math.max(0, Math.round(primary.y + (primary.height - h) / 2));
  const profileDir = dataPath("qr-popup-profile");
  try { fs.mkdirSync(profileDir, { recursive: true }); } catch {  }
  try {
    spawn(
      exe,
      [
        `--user-data-dir=${profileDir}`,
        `--app=${url}`,
        `--window-position=${posX},${posY}`,
        `--window-size=${w},${h}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
      { detached: true, stdio: "ignore" },
    ).unref();
    return { ok: true, message: "已在电脑主屏弹出扫码小窗" };
  } catch (e) {
    return { ok: false, message: `主屏弹出扫码窗口失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function closePrimaryScreenQrWindow(): Promise<void> {
  if (process.platform !== "win32") return;
  try {
    await runPs(
      "Get-CimInstance Win32_Process -Filter \"Name = 'msedge.exe' OR Name = 'chrome.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'qr-popup-profile' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      5_000,
    );
  } catch {  }
}
