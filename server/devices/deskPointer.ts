import { spawn, type ChildProcess } from "node:child_process";
import type { IncomingMessage } from "node:http";
import { isLoopback } from "../access";

export function deskPointerSignal(req: Pick<IncomingMessage, "headers" | "method">, address: string | undefined, port: number) {
  const host = "127.0.0.1:" + port;
  const origin = "http://" + host;
  if (req.method !== "POST" || !isLoopback(address) || req.headers.host !== host ||
      req.headers.origin !== origin || req.headers["sec-fetch-site"] !== "same-origin") return null;
  const ref = req.headers.referer;
  if (!ref?.startsWith(origin + "/desk?") || new URLSearchParams(ref.slice(ref.indexOf("?"))).get("display") !== "1") return null;
  const signal = req.headers["x-desk-pointer"];
  return signal === "ready" || signal === "off" || signal === "touch" || signal === "pen" ? signal : null;
}

const program = String.raw`
$ErrorActionPreference = 'Stop'
$app = Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" |
  Where-Object { $_.CommandLine -match 'desk-browser-profile' -and $_.CommandLine -match '--app=http://127\.0\.0\.1:\d+/desk\?' } |
  ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } |
  Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -like 'Partita Desk*' } |
  Select-Object -First 1
if (!$app) { exit 2 }
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class DeskPointer {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X,Y; }
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out Point pt);
    [DllImport("user32.dll")] static extern bool SetPhysicalCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(Point pt);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point pt, uint flags);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
    static readonly object mutex = new object();
    static Point last;
    static readonly Stopwatch age = new Stopwatch();
    static bool Primary(Point pt) {
        IntPtr monitor = MonitorFromPoint(pt,0);
        return monitor != IntPtr.Zero && monitor == MonitorFromPoint(new Point(),0);
    }
    static void Sample(object unused) {
        Point pt;
        lock(mutex) {
            if(GetPhysicalCursorPos(out pt) && Primary(pt)) { last = pt; age.Restart(); }
        }
    }
    static bool InPanel(Point pt, IntPtr panel) {
        return !Primary(pt) && GetAncestor(WindowFromPhysicalPoint(pt),2) == panel;
    }
    public static void Run(IntPtr panel) {
        using(var timer = new Timer(Sample,null,0,45)) {
            Console.WriteLine("ready");
            string line;
            while ((line = Console.ReadLine()) != null && IsWindow(panel)) {
                if(line != "up") continue;
                Point first,now;
                if(!GetPhysicalCursorPos(out first) || !InPanel(first,panel)) continue;
                Thread.Sleep(36);
                lock(mutex) {
                    // 手已移开后，若实体鼠标开始移动、主屏变更或已在副屏停留很久，就不干预。
                    if(!age.IsRunning || age.ElapsedMilliseconds > 1800 || !Primary(last) ||
                       !GetPhysicalCursorPos(out now) || first.X != now.X || first.Y != now.Y || !InPanel(now,panel)) continue;
                    age.Reset();
                    SetPhysicalCursorPos(last.X,last.Y);
                }
            }
        }
    }
}
'@
[DeskPointer]::Run($app.MainWindowHandle)
`;

let helper: ChildProcess | null = null;
let ready = false;
let expiry: ReturnType<typeof setTimeout> | undefined;

function stop() {
  clearTimeout(expiry);
  helper?.stdin?.end();
  helper = null;
  ready = false;
}

export function handleDeskPointer(signal: NonNullable<ReturnType<typeof deskPointerSignal>>): boolean {
  if (process.platform !== "win32") return false;
  if (signal === "off") { stop(); return false; }
  if (signal === "ready") {
    if (!helper) {
      const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand",
        Buffer.from(program, "utf16le").toString("base64")], { windowsHide: true, stdio: ["pipe","pipe","ignore"] });
      helper = proc;
      const cleanup = () => { if (helper === proc) stop(); };
      proc.stdout.on("data", (data: Buffer) => {
        if (helper === proc && data.toString().includes("ready")) ready = true;
      });
      proc.stdin.on("error", cleanup);
      proc.on("error", cleanup);
      proc.on("exit", cleanup);
    }
    clearTimeout(expiry);
    expiry = setTimeout(stop, 75_000);
    expiry.unref();
  } else if (ready && helper?.stdin?.writable) {
    helper.stdin.write("up\n");
  }
  return ready;
}
