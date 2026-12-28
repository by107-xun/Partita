use std::collections::VecDeque;
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};

static REF_BUF: Mutex<VecDeque<f32>> = Mutex::new(VecDeque::new());
static MOUTH_LEVEL: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static MOUTH_VISEMES: AtomicU64 = AtomicU64::new(0);
static AUDIO_UNPLUG_GUARD_UNTIL_MS: AtomicU64 = AtomicU64::new(0);

fn unix_now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_headphone_device_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let kw = [
        "headphone", "headset", "earphone", "earbud", "airpods", "buds", "freebuds",
        "wh-1000", "wf-1000", "hands-free", "bluetooth", "bose", "jabra", "sennheiser",
        "usb audio", "dac", "耳机", "耳麦", "头戴", "蓝牙",
    ];
    kw.iter().any(|k| lower.contains(k) || name.contains(k))
}

fn is_unplug_transition(prev: &str, next: &str) -> bool {
    let p = prev.trim();
    let n = next.trim();
    if p.is_empty() || n.is_empty() || p == n {
        return false;
    }
    is_headphone_device_name(p) && !is_headphone_device_name(n)
}

const FORMANT_COEFFS: [f32; 5] = [1.9879145, 1.9585118, 1.9070720, 1.7633558, 1.2689795];

fn pack_visemes(v: [f32; 5]) -> u64 {
    let mut out = 0u64;
    for (i, &w) in v.iter().enumerate() {
        let q = (w.clamp(0.0, 1.0) * 255.0).round() as u64;
        out |= (q & 0xFF) << (i * 8);
    }
    out
}

fn unpack_visemes(bits: u64) -> [f32; 5] {
    let mut out = [0.0f32; 5];
    for i in 0..5 {
        out[i] = ((bits >> (i * 8)) & 0xFF) as f32 / 255.0;
    }
    out
}

struct Tee<S: rodio::Source<Item = f32>> {
    inner: S,
    channels: u16,
    ratio: f64,
    pos: f64,
    idx: f64,
    prev: f32,
    chan_i: u16,
    mix: f32,
    env_sq: f32,
    env_n: u32,
    g_s1: [f32; 5],
    g_s2: [f32; 5],
    g_n: u32,
}
impl<S: rodio::Source<Item = f32>> Tee<S> {
    fn new(inner: S) -> Self {
        let channels = inner.channels().max(1);
        let ratio = (inner.sample_rate().max(8000)) as f64 / 16000.0;
        Tee {
            inner,
            channels,
            ratio,
            pos: 0.0,
            idx: 0.0,
            prev: 0.0,
            chan_i: 0,
            mix: 0.0,
            env_sq: 0.0,
            env_n: 0,
            g_s1: [0.0; 5],
            g_s2: [0.0; 5],
            g_n: 0,
        }
    }
    fn push_16k_formant(&mut self, s: f32) {
        for k in 0..5 {
            let s0 = s + FORMANT_COEFFS[k] * self.g_s1[k] - self.g_s2[k];
            self.g_s2[k] = self.g_s1[k];
            self.g_s1[k] = s0;
        }
        self.g_n += 1;
        if self.g_n >= 256 {
            let mut b = [0.0f32; 5];
            for k in 0..5 {
                let s1 = self.g_s1[k];
                let s2 = self.g_s2[k];
                let p = (s1 * s1 + s2 * s2 - FORMANT_COEFFS[k] * s1 * s2).max(0.0);
                b[k] = p.sqrt() / 128.0;
                self.g_s1[k] = 0.0;
                self.g_s2[k] = 0.0;
            }
            self.g_n = 0;
            let raw = [
                b[2] * 0.65 + b[3] * 0.55,
                b[0] * 0.30 + b[4] * 0.90,
                b[0] * 0.72 + b[1] * 0.48,
                b[1] * 0.45 + b[4] * 0.68,
                b[1] * 0.56 + b[2] * 0.56,
            ];
            let max_v = raw.iter().copied().fold(0.0f32, f32::max);
            if max_v > 0.008 {
                let mut norm = [0.0f32; 5];
                for i in 0..5 {
                    norm[i] = (raw[i] / max_v).powf(1.35).clamp(0.0, 1.0);
                }
                MOUTH_VISEMES.store(pack_visemes(norm), Ordering::Relaxed);
            } else {
                MOUTH_VISEMES.store(0, Ordering::Relaxed);
            }
        }
    }
    fn push_mono(&mut self, cur: f32) {
        self.env_sq += cur * cur;
        self.env_n += 1;
        if self.env_n >= 256 {
            let rms = (self.env_sq / self.env_n as f32).sqrt();
            MOUTH_LEVEL.store(rms.to_bits(), Ordering::Relaxed);
            self.env_sq = 0.0;
            self.env_n = 0;
        }
        while self.pos <= self.idx {
            let f = (self.pos - (self.idx - 1.0)).clamp(0.0, 1.0) as f32;
            let s = self.prev * (1.0 - f) + cur * f;
            self.push_16k_formant(s);
            let mut buf = REF_BUF.lock().unwrap();
            buf.push_back(s);
            let cap = 16000 * 3;
            while buf.len() > cap {
                buf.pop_front();
            }
            self.pos += self.ratio;
        }
        self.prev = cur;
        self.idx += 1.0;
    }
}
impl<S: rodio::Source<Item = f32>> Iterator for Tee<S> {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        let v = self.inner.next()?;
        self.mix += v;
        self.chan_i += 1;
        if self.chan_i >= self.channels {
            let m = self.mix / self.channels as f32;
            self.chan_i = 0;
            self.mix = 0.0;
            self.push_mono(m);
        }
        Some(v)
    }
}
impl<S: rodio::Source<Item = f32>> rodio::Source for Tee<S> {
    fn current_frame_len(&self) -> Option<usize> {
        self.inner.current_frame_len()
    }
    fn channels(&self) -> u16 {
        self.inner.channels()
    }
    fn sample_rate(&self) -> u32 {
        self.inner.sample_rate()
    }
    fn total_duration(&self) -> Option<std::time::Duration> {
        self.inner.total_duration()
    }
}
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager,
};

static ENV_WATCH_ON: AtomicBool = AtomicBool::new(true);
static MUTED: AtomicBool = AtomicBool::new(false);

struct TrayState {
    toggle: MenuItem<tauri::Wry>,
    mute: CheckMenuItem<tauri::Wry>,
    privacy: CheckMenuItem<tauri::Wry>,
}

fn tray_tooltip_text(private: bool, muted: bool) -> &'static str {
    match (private, muted) {
        (true, true) => "Partita · 隐私模式 · 已静音",
        (true, false) => "Partita · 隐私模式",
        (false, true) => "Partita · 已静音",
        (false, false) => "Partita",
    }
}

fn update_tray_tooltip(app: &tauri::AppHandle) {
    let private = !ENV_WATCH_ON.load(Ordering::Relaxed);
    let muted = MUTED.load(Ordering::Relaxed);
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(tray_tooltip_text(private, muted)));
    }
}

fn apply_privacy_state(app: &tauri::AppHandle, private: bool) {
    ENV_WATCH_ON.store(!private, Ordering::Relaxed);
    if let Some(st) = app.try_state::<TrayState>() {
        let _ = st.privacy.set_checked(private);
    }
    update_tray_tooltip(app);
    if let Some(p) = privacy_flag_path(app) {
        if private {
            if let Some(parent) = p.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(&p, b"1");
        } else {
            let _ = std::fs::remove_file(&p);
        }
    }
    if private {
        let _ = app.emit("env-activity", serde_json::json!({ "app": "", "title": "", "idleSec": 0 }));
    }
    let _ = app.emit("privacy-mode", private);
}

fn apply_mute_state(app: &tauri::AppHandle, muted: bool) {
    MUTED.store(muted, Ordering::Relaxed);
    if let Some(st) = app.try_state::<TrayState>() {
        let _ = st.mute.set_checked(muted);
    }
    update_tray_tooltip(app);
    let _ = app.emit("set-mute", muted);
}

fn set_pet_visible(app: &tauri::AppHandle, visible: bool) {
    if let Some(win) = app.get_webview_window("main") {
        if visible {
            let _ = win.show();
            let _ = win.set_focus();
        } else {
            let _ = win.hide();
        }
    }
    if let Some(st) = app.try_state::<TrayState>() {
        let _ = st.toggle.set_text(if visible { "隐藏桌宠" } else { "显示桌宠" });
    }
}

static KEY_PRESSES: AtomicU32 = AtomicU32::new(0);

#[cfg(windows)]
fn spawn_key_counter(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        use windows_sys::Win32::System::SystemInformation::GetTickCount;
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, GetLastInputInfo, LASTINPUTINFO};
        let mut down = [false; 256];
        let mut last_input: u32 = 0;
        let mut last_pulse = std::time::Instant::now() - std::time::Duration::from_secs(1);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(20));
            if !ENV_WATCH_ON.load(Ordering::Relaxed) {
                continue;
            }
            let mut pressed_this_tick: u32 = 0;
            unsafe {
                let mut lii = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
                if GetLastInputInfo(&mut lii) != 0 {
                    let fresh = lii.dwTime != last_input || GetTickCount().wrapping_sub(lii.dwTime) < 1000;
                    last_input = lii.dwTime;
                    if !fresh && !down.iter().any(|d| *d) {
                        continue;
                    }
                }
                for vk in 0x08usize..=0xFE {
                    if (0x10..=0x12).contains(&vk) {
                        continue;
                    }
                    let now_down = (GetAsyncKeyState(vk as i32) as u16) & 0x8000 != 0;
                    if now_down && !down[vk] {
                        KEY_PRESSES.fetch_add(1, Ordering::Relaxed);
                        pressed_this_tick += 1;
                    }
                    down[vk] = now_down;
                }
            }
            if pressed_this_tick > 0 && last_pulse.elapsed() >= std::time::Duration::from_millis(45) {
                last_pulse = std::time::Instant::now();
                let _ = app.emit("typing-pulse", pressed_this_tick);
            }
        }
    });
}

fn privacy_flag_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("env-watch-off.flag"))
}

static BRAIN: Mutex<Option<std::process::Child>> = Mutex::new(None);

///
fn brain_log(app: &tauri::AppHandle, line: &str) {
    use std::io::Write;
    let Ok(dir) = app.path().app_data_dir() else { return };
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("sidecar.log")) {
        let _ = writeln!(f, "{line}");
    }
}

///
fn plain_path(p: &std::path::Path) -> std::path::PathBuf {
    let s = p.to_string_lossy().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if let Some(unc) = rest.strip_prefix(r"UNC\") {
            return std::path::PathBuf::from(format!(r"\\{unc}"));
        }
        return std::path::PathBuf::from(rest);
    }
    p.to_path_buf()
}

fn spawn_brain(app: &tauri::AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    brain_log(app, &format!("[{}] 打包模式，准备拉起大脑", now_hms()));
    let res = match app.path().resource_dir() {
        Ok(p) => plain_path(&p.join("brain")),
        Err(e) => {
            brain_log(app, &format!("取资源目录失败：{e}"));
            return;
        }
    };
    let node = res.join("node.exe");
    let entry = res.join("brain.mjs");
    if !node.exists() || !entry.exists() {
        brain_log(app, &format!("包里没找到大脑（{}），桌宠会连不上", res.display()));
        return;
    }
    brain_log(app, &format!("node = {:?}", node));
    brain_log(app, &format!("entry = {:?}", entry));

    let data_dir = match app.path().app_data_dir() {
        Ok(p) => plain_path(&p),
        Err(e) => {
            brain_log(app, &format!("取数据目录失败：{e}"));
            return;
        }
    };
    let cache_dir = app
        .path()
        .app_local_data_dir()
        .map(|p| plain_path(&p))
        .unwrap_or_else(|_| data_dir.join("cache"));
    let _ = std::fs::create_dir_all(&data_dir);
    let _ = std::fs::create_dir_all(&cache_dir);

    let sidecar_log_path = data_dir.join("sidecar.log");
    if let Ok(meta) = std::fs::metadata(&sidecar_log_path) {
        if meta.len() > 5 * 1024 * 1024 {
            let _ = std::fs::rename(&sidecar_log_path, data_dir.join("sidecar.log.prev"));
        }
    }
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&sidecar_log_path)
        .ok();

    let target_port: u16 = std::env::var("PARTITA_BRAIN_PORT")
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(18765);
    if std::net::TcpStream::connect_timeout(
        &std::net::SocketAddr::from(([127, 0, 0, 1], target_port)),
        std::time::Duration::from_millis(180),
    )
    .is_ok()
    {
        brain_log(
            app,
            &format!("检测到 127.0.0.1:{target_port} 已有运行中的大脑实例，跳过重复拉起 sidecar"),
        );
        return;
    }

    let mut cmd = std::process::Command::new(&node);
    cmd.arg("--max-old-space-size=1536")
        .arg(&entry)
        .current_dir(&res)
        .stdin(std::process::Stdio::piped())
        .env("PARTITA_PACKAGED", "1")
        .env("PARTITA_DATA_DIR", &data_dir)
        .env("PARTITA_CACHE_DIR", &cache_dir)
        .env("PARTITA_RES_DIR", res.join("res"))
        .env("PARTITA_APP_DATA", &data_dir);
    if let Some(f) = log {
        if let Ok(f2) = f.try_clone() {
            cmd.stdout(std::process::Stdio::from(f));
            cmd.stderr(std::process::Stdio::from(f2));
        } else {
            cmd.stdout(std::process::Stdio::from(f));
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.spawn() {
        Ok(child) => {
            #[cfg(windows)]
            attach_child_to_kill_job(&child);
            brain_log(app, &format!("sidecar 已拉起，pid {}", child.id()));
            *BRAIN.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
        }
        Err(e) => brain_log(app, &format!("sidecar 起不来：{e}")),
    }
}

#[cfg(windows)]
static BRAIN_JOB: Mutex<Option<isize>> = Mutex::new(None);

#[cfg(windows)]
fn attach_child_to_kill_job(child: &std::process::Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    unsafe {
        let mut guard = BRAIN_JOB.lock().unwrap_or_else(|e| e.into_inner());
        let job = match *guard {
            Some(h) if h != 0 => h as *mut core::ffi::c_void,
            _ => {
                let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if h.is_null() {
                    return;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let _ = SetInformationJobObject(
                    h,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const core::ffi::c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                *guard = Some(h as isize);
                h
            }
        };
        let _ = AssignProcessToJobObject(job, child.as_raw_handle() as *mut core::ffi::c_void);
    }
}

fn now_hms() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let d = secs % 86_400;
    format!("{:02}:{:02}:{:02}", d / 3600, (d % 3600) / 60, d % 60)
}

fn kill_brain() {
    let mut guard = BRAIN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut child) = guard.take() {
        drop(child.stdin.take());
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(800);
        while std::time::Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(40));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

///
///
fn migrate_legacy_app_data(app: &tauri::AppHandle) {
    let to = match app.path().app_data_dir() {
        Ok(p) => p,
        Err(_) => return,
    };
    if to.exists() {
        return;
    }
    let roaming = match to.parent() {
        Some(p) => p.to_path_buf(),
        None => return,
    };
    let from = roaming.join("vue");
    if !from.exists() {
        return;
    }
    if !from.join("avatars").exists() && !from.join("env-watch-off.flag").exists() {
        eprintln!("[数据] {} 不像是桌宠的目录，没动它", from.display());
        return;
    }
    match std::fs::rename(&from, &to) {
        Ok(_) => println!("[数据] 形象库等已从旧目录搬过来：{} → {}", from.display(), to.display()),
        Err(e) => eprintln!("[数据] ⚠ 旧 AppData 搬迁失败（不影响启动）：{e}"),
    }
}

///
#[tauri::command]
fn privacy_on() -> bool {
    !ENV_WATCH_ON.load(Ordering::Relaxed)
}

#[tauri::command]
fn set_privacy_mode(app: tauri::AppHandle, on: bool) {
    apply_privacy_state(&app, on);
}

#[tauri::command]
fn set_mute_mode(app: tauri::AppHandle, on: bool) {
    apply_mute_state(&app, on);
}

#[tauri::command]
fn hide_pet_window(app: tauri::AppHandle) {
    set_pet_visible(&app, false);
}

enum AudioCmd {
    Play(Vec<u8>),
    StreamStart(u32, u32),
    Stop,
}

struct AudioState {
    tx: Mutex<Sender<AudioCmd>>,
}

struct StreamBuf {
    samples: Mutex<VecDeque<i16>>,
    ended: AtomicBool,
}
static STREAMS: Mutex<std::collections::BTreeMap<u32, Arc<StreamBuf>>> =
    Mutex::new(std::collections::BTreeMap::new());

struct StreamSource {
    sid: u32,
    buf: Arc<StreamBuf>,
    sample_rate: u32,
    starved: u32,
    need: u32,
    rebuf: u32,
    strict: bool,
    graced: u32,
    gain: f32,
    last: f32,
}
impl Iterator for StreamSource {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        let fade = 1.0 / 128.0;
        if self.starved > self.sample_rate.saturating_mul(8) {
            return None;
        }
        if self.need > 0 {
            let buffered = self.buf.samples.lock().unwrap().len() as u32;
            if buffered >= self.need || self.buf.ended.load(Ordering::SeqCst) {
                self.need = 0;
            } else if !self.strict && buffered > 0 {
                self.graced += 1;
                if self.graced > self.sample_rate * 2 / 5 {
                    self.need = 0;
                }
            }
            if self.need > 0 {
                self.starved += 1;
                self.gain = (self.gain - fade).max(0.0);
                return Some(self.last * self.gain);
            }
        }
        let popped = self.buf.samples.lock().unwrap().pop_front();
        match popped {
            Some(v) => {
                self.starved = 0;
                self.last = v as f32 / 32768.0;
                self.gain = (self.gain + fade).min(1.0);
                Some(self.last * self.gain)
            }
            None => {
                if self.buf.ended.load(Ordering::SeqCst) {
                    return None;
                }
                self.need = self.rebuf;
                self.strict = true;
                self.rebuf = self.rebuf.saturating_mul(2).min(self.sample_rate * 3);
                self.starved += 1;
                self.gain = (self.gain - fade).max(0.0);
                Some(self.last * self.gain)
            }
        }
    }
}
impl rodio::Source for StreamSource {
    fn current_frame_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> u16 {
        1
    }
    fn sample_rate(&self) -> u32 {
        self.sample_rate
    }
    fn total_duration(&self) -> Option<std::time::Duration> {
        None
    }
}
impl Drop for StreamSource {
    fn drop(&mut self) {
        STREAMS.lock().unwrap().remove(&self.sid);
    }
}

#[tauri::command]
fn play_audio(bytes: Vec<u8>, state: tauri::State<AudioState>) {
    let _ = state.tx.lock().unwrap().send(AudioCmd::Play(bytes));
}

#[tauri::command]
fn stop_audio_native(state: tauri::State<AudioState>) {
    let _ = state.tx.lock().unwrap().send(AudioCmd::Stop);
}

#[tauri::command]
fn audio_unplug_guard_clear() {
    AUDIO_UNPLUG_GUARD_UNTIL_MS.store(0, Ordering::SeqCst);
}

#[tauri::command]
fn audio_stream_probe() {}

#[tauri::command]
fn audio_stream_start(sid: u32, sample_rate: u32, state: tauri::State<AudioState>) {
    let buf = Arc::new(StreamBuf {
        samples: Mutex::new(VecDeque::new()),
        ended: AtomicBool::new(false),
    });
    {
        let mut m = STREAMS.lock().unwrap();
        if let Some(old) = m.insert(sid, buf) {
            old.ended.store(true, Ordering::SeqCst);
            old.samples.lock().unwrap().clear();
        }
        if m.len() > 16 {
            m.retain(|k, v| *k == sid || !v.ended.load(Ordering::SeqCst) || !v.samples.lock().unwrap().is_empty());
        }
    }
    let _ = state.tx.lock().unwrap().send(AudioCmd::StreamStart(sid, sample_rate.max(8000)));
}

#[tauri::command]
fn audio_stream_push(sid: u32, bytes: Vec<u8>) {
    if let Some(buf) = STREAMS.lock().unwrap().get(&sid) {
        let mut q = buf.samples.lock().unwrap();
        for ch in bytes.chunks_exact(2) {
            q.push_back(i16::from_le_bytes([ch[0], ch[1]]));
        }
    }
}

#[tauri::command]
fn audio_stream_end(sid: u32) {
    if let Some(buf) = STREAMS.lock().unwrap().get(&sid) {
        buf.ended.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
fn mic_probe(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
        let host = cpal::default_host();
        let device = match host.default_input_device() {
            Some(d) => d,
            None => {
                println!("[原生麦] 没有默认输入设备");
                return;
            }
        };
        let config = match device.default_input_config() {
            Ok(c) => c,
            Err(e) => {
                println!("[原生麦] 取配置失败：{e}");
                return;
            }
        };
        let fmt = config.sample_format();
        let ch = config.channels() as usize;
        let rate = config.sample_rate().0;
        let stream_config: cpal::StreamConfig = config.into();
        let buf = Arc::new(Mutex::new(Vec::<f32>::new()));
        let b2 = buf.clone();
        let err_fn = |e| println!("[原生麦] 流错误：{e}");
        let stream = match fmt {
            cpal::SampleFormat::F32 => device.build_input_stream(
                &stream_config,
                move |data: &[f32], _: &_| b2.lock().unwrap().extend_from_slice(data),
                err_fn,
                None,
            ),
            cpal::SampleFormat::I16 => device.build_input_stream(
                &stream_config,
                move |data: &[i16], _: &_| {
                    let mut g = b2.lock().unwrap();
                    for &v in data {
                        g.push(v as f32 / 32768.0);
                    }
                },
                err_fn,
                None,
            ),
            other => {
                println!("[原生麦] 暂不支持的采样格式：{other:?}");
                return;
            }
        };
        let stream = match stream {
            Ok(s) => s,
            Err(e) => {
                println!("[原生麦] 建流失败：{e}");
                return;
            }
        };
        let _ = stream.play();
        println!("[原生麦] 开始采集 3 秒…（现在说话/或让它说话同时说话）");
        std::thread::sleep(std::time::Duration::from_secs(3));
        drop(stream);
        let g = buf.lock().unwrap();
        let win = 512 * ch.max(1);
        let mut peak = 0.0f32;
        let mut i = 0;
        while i + win <= g.len() {
            let mut e = 0.0f32;
            for j in i..i + win {
                e += g[j] * g[j];
            }
            let r = (e / win as f32).sqrt();
            if r > peak {
                peak = r;
            }
            i += win;
        }
        println!(
            "[原生麦] ★3秒采集峰值 rms≈{peak:.3}（采样率{rate} 声道{ch}）★ ← 和WebView播放时的0.003比"
        );
        let _ = app.emit("mic-probe-result", peak);
    });
}

struct Resampler {
    carry: Vec<f32>,
    pos: f64,
    acc: Vec<i16>,
    ratio: f64,
    channels: usize,
    tx: Sender<Vec<i16>>,
}
impl Resampler {
    fn feed_f32(&mut self, data: &[f32]) {
        if self.channels >= 2 {
            for fr in data.chunks(self.channels) {
                self.carry.push(fr[0]);
            }
        } else {
            self.carry.extend_from_slice(data);
        }
        self.resample();
    }
    fn feed_i16(&mut self, data: &[i16]) {
        if self.channels >= 2 {
            for fr in data.chunks(self.channels) {
                self.carry.push(fr[0] as f32 / 32768.0);
            }
        } else {
            for &x in data {
                self.carry.push(x as f32 / 32768.0);
            }
        }
        self.resample();
    }
    fn resample(&mut self) {
        let n = self.ratio.round() as usize;
        if n >= 1 && (self.ratio - n as f64).abs() < 1e-6 {
            let mut i = 0;
            while i + n <= self.carry.len() {
                let s: f32 = self.carry[i..i + n].iter().sum::<f32>() / n as f32;
                self.acc.push((s.clamp(-1.0, 1.0) * 32767.0) as i16);
                i += n;
                if self.acc.len() >= 480 {
                    let _ = self.tx.send(std::mem::take(&mut self.acc));
                }
            }
            self.carry.drain(0..i);
            return;
        }
        while (self.pos as usize) + 1 < self.carry.len() {
            let i = self.pos as usize;
            let f = (self.pos - i as f64) as f32;
            let s = self.carry[i] * (1.0 - f) + self.carry[i + 1] * f;
            self.acc.push((s.clamp(-1.0, 1.0) * 32767.0) as i16);
            self.pos += self.ratio;
            if self.acc.len() >= 480 {
                let _ = self.tx.send(std::mem::take(&mut self.acc));
            }
        }
        let consumed = self.pos as usize;
        if consumed > 0 {
            let n = consumed.min(self.carry.len());
            self.carry.drain(0..n);
            self.pos -= n as f64;
        }
    }
}

struct MicState {
    running: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
}

#[tauri::command]
fn start_native_mic(app: tauri::AppHandle, state: tauri::State<MicState>) {
    state.stop.store(false, Ordering::SeqCst);
    if state.running.swap(true, Ordering::SeqCst) {
        return;
    }
    let stop = state.stop.clone();
    let running = state.running.clone();
    std::thread::spawn(move || {
        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
        let finish = |running: &Arc<AtomicBool>| running.store(false, Ordering::SeqCst);
        loop {
        let host = cpal::default_host();
        let device = match host.default_input_device() {
            Some(d) => d,
            None => {
                eprintln!("[原生麦] 无输入设备");
                finish(&running);
                return;
            }
        };
        let config = match device.default_input_config() {
            Ok(c) => c,
            Err(e) => {
                eprintln!("[原生麦] 取配置失败：{e}");
                finish(&running);
                return;
            }
        };
        let fmt = config.sample_format();
        let channels = config.channels() as usize;
        let in_rate = config.sample_rate().0 as f64;
        let stream_config: cpal::StreamConfig = config.into();
        let (tx, rx) = channel::<Vec<i16>>();
        let resampler = Arc::new(Mutex::new(Resampler {
            carry: Vec::new(),
            pos: 0.0,
            acc: Vec::new(),
            ratio: in_rate / 16000.0,
            channels,
            tx,
        }));
        let r2 = resampler.clone();
        let err_fn = |e| eprintln!("[原生麦] 流错误：{e}");
        let stream = match fmt {
            cpal::SampleFormat::F32 => device.build_input_stream(
                &stream_config,
                move |d: &[f32], _: &_| r2.lock().unwrap().feed_f32(d),
                err_fn,
                None,
            ),
            cpal::SampleFormat::I16 => device.build_input_stream(
                &stream_config,
                move |d: &[i16], _: &_| r2.lock().unwrap().feed_i16(d),
                err_fn,
                None,
            ),
            other => {
                eprintln!("[原生麦] 暂不支持的采样格式：{other:?}");
                finish(&running);
                return;
            }
        };
        let stream = match stream {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[原生麦] 建流失败：{e}");
                finish(&running);
                return;
            }
        };
        let _ = stream.play();
        println!("[原生麦] 开始采集（{in_rate}Hz {channels}声道 → 16k 单声道，AEC 开）");
        use aec3::nodes::audio::AudioFormat;
        use aec3::pipelines::linear;
        let fmt = AudioFormat::ten_ms(16000, 1);
        let mut aec = linear::builder(fmt, fmt)
            .initial_delay_ms(80)
            .enable_gain_controller2(false)
            .enable_noise_suppression(false)
            .build()
            .ok();
        if aec.is_none() {
            println!("[AEC] 管线创建失败，退回不消回声");
        }
        let mut pend: Vec<i16> = Vec::new();
        loop {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            match rx.recv_timeout(std::time::Duration::from_millis(100)) {
                Ok(chunk) => {
                    let out_chunk: Vec<i16> = if let Some(p) = aec.as_mut() {
                        pend.extend_from_slice(&chunk);
                        let mut cleaned: Vec<i16> = Vec::with_capacity(pend.len());
                        let mut consumed = 0;
                        while pend.len() - consumed >= 160 {
                            for _ in 0..2 {
                                let r: Option<Vec<f32>> = {
                                    let mut b = REF_BUF.lock().unwrap();
                                    if b.len() > 3200 {
                                        let drop_n = b.len() - 3200;
                                        b.drain(0..drop_n);
                                    }
                                    if b.len() >= 160 {
                                        Some(b.drain(0..160).collect())
                                    } else {
                                        None
                                    }
                                };
                                match r {
                                    Some(fr) => {
                                        let _ = p.handle_render_frame(&fr);
                                    }
                                    None => break,
                                }
                            }
                            let frame: Vec<f32> = pend[consumed..consumed + 160]
                                .iter()
                                .map(|&x| x as f32 / 32768.0)
                                .collect();
                            let mut out = vec![0.0f32; 160];
                            match p.process_capture_frame(&frame, &mut out) {
                                Ok(true) => cleaned.extend(
                                    out.iter().map(|&s| (s.clamp(-1.0, 1.0) * 32767.0) as i16),
                                ),
                                _ => cleaned.extend_from_slice(&pend[consumed..consumed + 160]),
                            }
                            consumed += 160;
                        }
                        pend.drain(0..consumed);
                        cleaned
                    } else {
                        chunk
                    };
                    if !out_chunk.is_empty() {
                        let _ = app.emit("native-mic-frame", out_chunk);
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => break,
            }
        }
        drop(stream);
        println!("[原生麦] 停止采集");
        if stop.load(Ordering::SeqCst) {
            finish(&running);
            if stop.load(Ordering::SeqCst) {
                break;
            }
            if running.swap(true, Ordering::SeqCst) {
                break;
            }
            continue;
        }
        finish(&running);
        break;
        }
    });
}

#[tauri::command]
fn stop_native_mic(state: tauri::State<MicState>) {
    state.stop.store(true, Ordering::SeqCst);
}

struct LoopbackState {
    running: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
}

fn open_loopback(
    tx: Sender<Vec<i16>>,
) -> Result<(cpal::Stream, String), String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    let host = cpal::default_host();
    let device = host.default_output_device().ok_or("没有输出设备")?;
    let name = device.name().unwrap_or_default();
    let config = device.default_output_config().map_err(|e| format!("取配置失败：{e}"))?;
    let channels = config.channels() as usize;
    let in_rate = config.sample_rate().0 as f64;
    let fmt = config.sample_format();
    let stream_config: cpal::StreamConfig = config.into();
    let resampler = Arc::new(Mutex::new(Resampler {
        carry: Vec::new(),
        pos: 0.0,
        acc: Vec::new(),
        ratio: in_rate / 16000.0,
        channels: 1,
        tx,
    }));
    let r2 = resampler.clone();
    let err_fn = |e| eprintln!("[电脑声音] 流错误：{e}");
    let stream = match fmt {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &stream_config,
            move |d: &[f32], _: &_| {
                let mono: Vec<f32> = d
                    .chunks(channels)
                    .map(|fr| fr.iter().sum::<f32>() / channels as f32)
                    .collect();
                r2.lock().unwrap().feed_f32(&mono);
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &stream_config,
            move |d: &[i16], _: &_| {
                let mono: Vec<f32> = d
                    .chunks(channels)
                    .map(|fr| fr.iter().map(|&x| x as f32 / 32768.0).sum::<f32>() / channels as f32)
                    .collect();
                r2.lock().unwrap().feed_f32(&mono);
            },
            err_fn,
            None,
        ),
        other => return Err(format!("暂不支持的采样格式：{other:?}")),
    }
    .map_err(|e| format!("建回环流失败：{e}"))?;
    stream.play().map_err(|e| format!("开流失败：{e}"))?;
    println!("[电脑声音] 开始抓：{name}（{in_rate}Hz {channels}声道 → 16k 单声道）");
    Ok((stream, name))
}

#[tauri::command]
fn start_loopback_capture(app: tauri::AppHandle, state: tauri::State<LoopbackState>) {
    if state.running.swap(true, Ordering::SeqCst) {
        return;
    }
    state.stop.store(false, Ordering::SeqCst);
    let stop = state.stop.clone();
    let running = state.running.clone();
    std::thread::spawn(move || {
        use cpal::traits::{DeviceTrait, HostTrait};
        let (tx, rx) = channel::<Vec<i16>>();
        let mut current: Option<(cpal::Stream, String)> = None;
        let mut last_check = std::time::Instant::now() - std::time::Duration::from_secs(10);
        let mut last_sources = std::time::Instant::now();
        let own_pid = std::process::id();
        loop {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            #[cfg(windows)]
            if last_sources.elapsed() >= std::time::Duration::from_secs(1) {
                last_sources = std::time::Instant::now();
                let list: Vec<serde_json::Value> = audio_sources(own_pid)
                    .into_iter()
                    .map(|(a, t, p)| serde_json::json!({ "app": a, "title": t, "peak": p }))
                    .collect();
                let _ = app.emit("loopback-sources", list);
            }
            if last_check.elapsed() >= std::time::Duration::from_secs(2) {
                last_check = std::time::Instant::now();
                let now_name = cpal::default_host()
                    .default_output_device()
                    .and_then(|d| d.name().ok());
                let changed = match (&current, &now_name) {
                    (Some((_, n)), Some(m)) => n != m,
                    (None, _) => true,
                    (Some(_), None) => true,
                };
                if changed {
                    current = None;
                    match open_loopback(tx.clone()) {
                        Ok(s) => current = Some(s),
                        Err(e) => eprintln!("[电脑声音] {e}（2 秒后再试）"),
                    }
                }
            }
            match rx.recv_timeout(std::time::Duration::from_millis(100)) {
                Ok(chunk) => {
                    let _ = app.emit("loopback-frame", chunk);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => break,
            }
        }
        drop(current);
        println!("[电脑声音] 停止");
        running.store(false, Ordering::SeqCst);
    });
}

#[tauri::command]
fn stop_loopback_capture(state: tauri::State<LoopbackState>) {
    state.stop.store(true, Ordering::SeqCst);
}

fn spawn_audio_thread(app: tauri::AppHandle) -> Sender<AudioCmd> {
    use cpal::traits::{DeviceTrait, HostTrait};
    let (tx, rx) = channel::<AudioCmd>();
    std::thread::spawn(move || {
        let host = cpal::default_host();
        let mut cur_name = String::new();
        let mut last_default_name = host
            .default_output_device()
            .and_then(|d| d.name().ok())
            .unwrap_or_default();
        let mut device_poll_ticks: u32 = 0;
        let mut io: Option<(rodio::OutputStream, rodio::Sink)> = None;
        let mut was_playing = false;
        loop {
            let cmd = match rx.recv_timeout(std::time::Duration::from_millis(50)) {
                Ok(c) => Some(c),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => None,
                Err(_) => break,
            };
            device_poll_ticks = device_poll_ticks.wrapping_add(1);
            if device_poll_ticks % 5 == 0 {
                let now_default = host
                    .default_output_device()
                    .and_then(|d| d.name().ok())
                    .unwrap_or_default();
                if !now_default.is_empty() && now_default != last_default_name {
                    let unplugged = is_unplug_transition(&last_default_name, &now_default);
                    let prev_name = last_default_name.clone();
                    last_default_name = now_default.clone();
                    if unplugged {
                        let until = unix_now_ms().saturating_add(1000);
                        AUDIO_UNPLUG_GUARD_UNTIL_MS.store(until, Ordering::SeqCst);
                        {
                            let mut m = STREAMS.lock().unwrap();
                            for (_, b) in m.iter() {
                                b.ended.store(true, Ordering::SeqCst);
                                b.samples.lock().unwrap().clear();
                            }
                            m.clear();
                        }
                        if let Some((_s, sink)) = &io {
                            sink.clear();
                            sink.play();
                        }
                        REF_BUF.lock().unwrap().clear();
                        println!("[原生音频·防外放] 检测到耳机断开（{prev_name} → {now_default}），已触发 1s 静默保护");
                        let _ = app.emit(
                            "audio-output-unplugged",
                            serde_json::json!({ "from": prev_name, "to": now_default, "guardMs": 1000 }),
                        );
                    }
                }
            }
            let playing_now = io.as_ref().map(|(_, s)| !s.empty()).unwrap_or(false);
            if playing_now != was_playing {
                was_playing = playing_now;
                let _ = app.emit("native-playing", playing_now);
                if !playing_now {
                    MOUTH_LEVEL.store(0, Ordering::Relaxed);
                    MOUTH_VISEMES.store(0, Ordering::Relaxed);
                    let _ = app.emit("mouth-level", 0.0f32);
                    let _ = app.emit("mouth-visemes", [0.0f32; 5]);
                }
            }
            if playing_now {
                let lvl = f32::from_bits(MOUTH_LEVEL.load(Ordering::Relaxed));
                let vis = unpack_visemes(MOUTH_VISEMES.load(Ordering::Relaxed));
                let _ = app.emit("mouth-level", lvl);
                let _ = app.emit("mouth-visemes", vis);
            }
            let cmd = match cmd {
                Some(c) => c,
                None => continue,
            };
            match cmd {
                cmd @ (AudioCmd::Play(_) | AudioCmd::StreamStart(_, _)) => {
                    if unix_now_ms() < AUDIO_UNPLUG_GUARD_UNTIL_MS.load(Ordering::SeqCst) {
                        if let AudioCmd::StreamStart(sid, _) = cmd {
                            if let Some(buf) = STREAMS.lock().unwrap().remove(&sid) {
                                buf.ended.store(true, Ordering::SeqCst);
                                buf.samples.lock().unwrap().clear();
                            }
                        }
                        continue;
                    }
                    let now = host
                        .default_output_device()
                        .and_then(|d| d.name().ok())
                        .unwrap_or_default();
                    if io.is_none() || now != cur_name {
                        if let Some(dev) = host.default_output_device() {
                            if let Ok((stream, handle)) = rodio::OutputStream::try_from_device(&dev)
                            {
                                if let Ok(sink) = rodio::Sink::try_new(&handle) {
                                    cur_name = dev.name().unwrap_or_default();
                                    io = Some((stream, sink));
                                    println!("[原生音频] 输出设备：{cur_name}");
                                }
                            }
                        }
                    }
                    if let Some((_s, sink)) = &io {
                        match cmd {
                            AudioCmd::Play(bytes) => {
                                if let Ok(dec) = rodio::Decoder::new(Cursor::new(bytes)) {
                                    use rodio::Source;
                                    sink.append(Tee::new(dec.convert_samples::<f32>()));
                                }
                            }
                            AudioCmd::StreamStart(sid, sr) => {
                                let buf = STREAMS.lock().unwrap().get(&sid).cloned();
                                if let Some(buf) = buf {
                                    let sr = sr.max(8000);
                                    sink.append(Tee::new(StreamSource {
                                        sid,
                                        buf,
                                        sample_rate: sr,
                                        starved: 0,
                                        need: sr / 2,
                                        rebuf: sr / 2,
                                        strict: false,
                                        graced: 0,
                                        gain: 0.0,
                                        last: 0.0,
                                    }));
                                }
                            }
                            AudioCmd::Stop => unreachable!(),
                        }
                    }
                }
                AudioCmd::Stop => {
                    {
                        let mut m = STREAMS.lock().unwrap();
                        for (_, b) in m.iter() {
                            b.ended.store(true, Ordering::SeqCst);
                            b.samples.lock().unwrap().clear();
                        }
                        m.clear();
                    }
                    if let Some((_s, sink)) = &io {
                        sink.clear();
                        sink.play();
                    }
                    REF_BUF.lock().unwrap().clear();
                }
            }
        }
    });
    tx
}

fn copy_dir_all(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_all(&from, &to)?;
        } else {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

fn collect_files(root: &std::path::Path, dir: &std::path::Path, suffix: &str, out: &mut Vec<String>) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                collect_files(root, &p, suffix, out);
            } else if p.file_name().and_then(|s| s.to_str()).map(|s| s.to_lowercase().ends_with(suffix)).unwrap_or(false) {
                if let Ok(rel) = p.strip_prefix(root) {
                    out.push(rel.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
}

fn find_model3(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let mut subdirs = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                subdirs.push(p);
            } else if p.file_name().and_then(|s| s.to_str()).map(|s| s.to_lowercase().ends_with(".model3.json")).unwrap_or(false) {
                return Some(p);
            }
        }
    }
    for d in subdirs {
        if let Some(m) = find_model3(&d) { return Some(m); }
    }
    None
}

fn read_moc_version(p: &std::path::Path) -> u32 {
    use std::io::Read;
    let mut f = match std::fs::File::open(p) { Ok(f) => f, Err(_) => return 0 };
    let mut h = [0u8; 8];
    if f.read_exact(&mut h).is_ok() { h[4] as u32 } else { 0 }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportResult {
    rel: String,
    moc_version: u32,
}

#[tauri::command]
fn import_avatar(app: tauri::AppHandle, src_path: String) -> Result<ImportResult, String> {
    let src = std::path::PathBuf::from(&src_path);
    if !src.exists() {
        return Err("路径不存在".into());
    }
    let is_iki_file = src.is_file() && src.to_str().map(|s| {
        let low = s.to_lowercase();
        low.ends_with(".iki") || low.ends_with(".iki.json")
    }).unwrap_or(false);
    if is_iki_file {
        let fname = src.file_name().and_then(|s| s.to_str()).ok_or("iki 文件名无效")?.to_string();
        let stem = fname.trim_end_matches(".json").trim_end_matches(".iki").trim().to_string();
        let folder = if stem.is_empty() { "imported_iki".to_string() } else { stem };
        let base = app.path().app_data_dir().map_err(|e| format!("取数据目录失败:{e}"))?;
        let dest_dir = base.join("avatars").join(&folder);
        std::fs::create_dir_all(&dest_dir).map_err(|e| format!("创建形象目录失败:{e}"))?;
        let dest_file = dest_dir.join(&fname);
        std::fs::copy(&src, &dest_file).map_err(|e| format!("拷贝 .iki 失败:{e}"))?;
        println!("[形象导入] 单文件 Iki {} → {}", folder, dest_file.display());
        return Ok(ImportResult { rel: format!("{}/{}", folder, fname), moc_version: 0 });
    }
    let model3 = if src.is_file() && src.to_str().map(|s| s.to_lowercase().ends_with(".model3.json")).unwrap_or(false) {
        src.clone()
    } else if src.is_dir() {
        find_model3(&src).ok_or("这个文件夹里没找到 .model3.json（确认已解压、且选的是模型文件夹；或直接选择 .iki 单文件）")?
    } else {
        return Err("请选模型文件夹（或 .model3.json / .iki 文件）".into());
    };
    let model_root = model3.parent().ok_or("找不到模型根目录")?;
    let model3_file = model3.file_name().and_then(|s| s.to_str()).ok_or("model3 文件名无效")?.to_string();
    let stem = model3_file.trim_end_matches(".model3.json").to_string();
    let picked_name = if src.is_dir() { src.file_name() } else { model_root.file_name() }
        .and_then(|s| s.to_str()).unwrap_or("").to_string();
    let generic = |n: &str| { let l = n.to_lowercase(); l.is_empty() || ["runtime", "model", "live2d", "models", "res", "resources", "assets"].contains(&l.as_str()) };
    let folder = if !generic(&picked_name) { picked_name }
        else if !generic(&stem) { stem }
        else { model_root.file_name().and_then(|s| s.to_str()).unwrap_or("imported").to_string() };
    let base = app.path().app_data_dir().map_err(|e| format!("取数据目录失败:{e}"))?;
    let dest_dir = base.join("avatars").join(&folder);
    copy_dir_all(model_root, &dest_dir).map_err(|e| format!("拷贝失败:{e}"))?;
    let m3 = dest_dir.join(&model3_file);
    let content = std::fs::read_to_string(&m3).map_err(|e| format!("读 model3 失败:{e}"))?;
    let mut v: serde_json::Value = serde_json::from_str(&content).map_err(|e| format!("model3 解析失败:{e}"))?;
    let stem = |rel: &str| -> String {
        let file = rel.rsplit('/').next().unwrap_or(rel);
        file.trim_end_matches(".exp3.json").trim_end_matches(".motion3.json").to_string()
    };
    let mut exps = Vec::new();
    let mut mots = Vec::new();
    collect_files(&dest_dir, &dest_dir, ".exp3.json", &mut exps);
    collect_files(&dest_dir, &dest_dir, ".motion3.json", &mut mots);
    if !v.get("FileReferences").map(|x| x.is_object()).unwrap_or(false) {
        v["FileReferences"] = serde_json::json!({});
    }
    let fr = v["FileReferences"].as_object_mut().unwrap();
    let mut have_exp = std::collections::HashSet::new();
    if let Some(arr) = fr.get("Expressions").and_then(|x| x.as_array()) {
        for it in arr {
            if let Some(f) = it.get("File").and_then(|x| x.as_str()) { have_exp.insert(f.replace('\\', "/")); }
        }
    }
    let mut exp_arr = fr.get("Expressions").and_then(|x| x.as_array()).cloned().unwrap_or_default();
    for rel in &exps {
        if !have_exp.contains(rel) { exp_arr.push(serde_json::json!({"Name": stem(rel), "File": rel})); }
    }
    if !exp_arr.is_empty() { fr.insert("Expressions".into(), serde_json::Value::Array(exp_arr)); }
    let mut have_mot = std::collections::HashSet::new();
    if let Some(obj) = fr.get("Motions").and_then(|x| x.as_object()) {
        for (_g, arr) in obj {
            if let Some(a) = arr.as_array() {
                for it in a {
                    if let Some(f) = it.get("File").and_then(|x| x.as_str()) { have_mot.insert(f.replace('\\', "/")); }
                }
            }
        }
    }
    let missing: Vec<String> = mots.iter().filter(|r| !have_mot.contains(*r)).cloned().collect();
    if !missing.is_empty() {
        if !fr.get("Motions").map(|x| x.is_object()).unwrap_or(false) { fr.insert("Motions".into(), serde_json::json!({})); }
        let motions = fr.get_mut("Motions").unwrap().as_object_mut().unwrap();
        let mut action = motions.get("Action").and_then(|x| x.as_array()).cloned().unwrap_or_default();
        for rel in missing { action.push(serde_json::json!({"File": rel})); }
        motions.insert("Action".into(), serde_json::Value::Array(action));
    }
    std::fs::write(&m3, serde_json::to_string_pretty(&v).map_err(|e| format!("序列化失败:{e}"))?)
        .map_err(|e| format!("写 model3 失败:{e}"))?;
    let moc_version = v["FileReferences"]["Moc"].as_str().map(|m| read_moc_version(&dest_dir.join(m))).unwrap_or(0);
    println!("[形象导入] {} → {} (exp {}, motion {}, moc v{})", folder, m3.display(), exps.len(), mots.len(), moc_version);
    Ok(ImportResult { rel: format!("{}/{}", folder, model3_file), moc_version })
}

#[cfg(windows)]
fn read_foreground() -> (String, String, u64, bool) {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId,
    };
    unsafe {
        let mut lii = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        let idle_sec = if GetLastInputInfo(&mut lii) != 0 {
            (GetTickCount().wrapping_sub(lii.dwTime) / 1000) as u64
        } else {
            0
        };
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return (String::new(), String::new(), idle_sec, false);
        }
        let mut wr: RECT = std::mem::zeroed();
        let fullscreen = if GetWindowRect(hwnd, &mut wr) != 0 {
            let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let mut mi: MONITORINFO = std::mem::zeroed();
            mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            GetMonitorInfoW(mon, &mut mi) != 0
                && wr.left <= mi.rcMonitor.left
                && wr.top <= mi.rcMonitor.top
                && wr.right >= mi.rcMonitor.right
                && wr.bottom >= mi.rcMonitor.bottom
        } else {
            false
        };
        let mut tbuf = [0u16; 512];
        let tlen = GetWindowTextW(hwnd, tbuf.as_mut_ptr(), tbuf.len() as i32);
        let title = if tlen > 0 {
            String::from_utf16_lossy(&tbuf[..tlen as usize])
        } else {
            String::new()
        };
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        (exe_name_of(pid), title, idle_sec, fullscreen)
    }
}

#[derive(serde::Serialize)]
struct ForegroundWindowRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    width: i32,
    height: i32,
    app: String,
    title: String,
    maximized: bool,
}

#[cfg(windows)]
#[tauri::command]
fn get_foreground_window_rect() -> Option<ForegroundWindowRect> {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetTopWindow, GetWindow, GetWindowLongW, GetWindowRect,
        GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE,
        GW_HWNDNEXT, WS_EX_TOOLWINDOW,
    };
    let own_pid = std::process::id();
    let inspect_hwnd = |hwnd: windows_sys::Win32::Foundation::HWND| -> Option<ForegroundWindowRect> {
        unsafe {
            if hwnd.is_null() || IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return None;
            }
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if (ex & WS_EX_TOOLWINDOW) != 0 {
                return None;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 || pid == own_pid {
                return None;
            }
            let app = exe_name_of(pid);
            let app_low = app.to_ascii_lowercase();
            if app_low.is_empty()
                || app_low.contains("partita")
                || matches!(
                    app_low.as_str(),
                    "searchhost.exe"
                        | "startmenuexperiencehost.exe"
                        | "shellexperiencehost.exe"
                        | "shellhost.exe"
                        | "textinputhost.exe"
                        | "lockapp.exe"
                        | "applicationframehost.exe"
                )
            {
                return None;
            }
            let mut tbuf = [0u16; 256];
            let tlen = GetWindowTextW(hwnd, tbuf.as_mut_ptr(), tbuf.len() as i32);
            let title = if tlen > 0 {
                String::from_utf16_lossy(&tbuf[..tlen as usize])
            } else {
                String::new()
            };
            let title_trim = title.trim();
            if title_trim.is_empty()
                || title_trim == "Program Manager"
                || title_trim.contains("Partita")
            {
                return None;
            }
            let mut wr: RECT = std::mem::zeroed();
            if GetWindowRect(hwnd, &mut wr) == 0 {
                return None;
            }
            let width = wr.right - wr.left;
            let height = wr.bottom - wr.top;
            if width < 320 || height < 200 {
                return None;
            }
            let mut maximized = false;
            let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            if !mon.is_null() {
                let mut mi: MONITORINFO = std::mem::zeroed();
                mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                if GetMonitorInfoW(mon, &mut mi) != 0 {
                    let work_w = mi.rcWork.right - mi.rcWork.left;
                    let work_h = mi.rcWork.bottom - mi.rcWork.top;
                    maximized = width >= work_w - 24 && height >= work_h - 24;
                }
            }
            Some(ForegroundWindowRect {
                left: wr.left,
                top: wr.top,
                right: wr.right,
                bottom: wr.bottom,
                width,
                height,
                app,
                title,
                maximized,
            })
        }
    };
    unsafe {
        let fg = GetForegroundWindow();
        if let Some(hit) = inspect_hwnd(fg) {
            return Some(hit);
        }
        let mut cur = if !fg.is_null() {
            GetWindow(fg, GW_HWNDNEXT)
        } else {
            GetTopWindow(std::ptr::null_mut())
        };
        for _ in 0..64 {
            if cur.is_null() {
                break;
            }
            if let Some(hit) = inspect_hwnd(cur) {
                return Some(hit);
            }
            cur = GetWindow(cur, GW_HWNDNEXT);
        }
        let mut top = GetTopWindow(std::ptr::null_mut());
        for _ in 0..64 {
            if top.is_null() {
                break;
            }
            if let Some(hit) = inspect_hwnd(top) {
                return Some(hit);
            }
            top = GetWindow(top, GW_HWNDNEXT);
        }
        None
    }
}

#[cfg(not(windows))]
#[tauri::command]
fn get_foreground_window_rect() -> Option<ForegroundWindowRect> {
    None
}

#[cfg(windows)]
fn exe_name_of(pid: u32) -> String {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    if pid == 0 {
        return String::new();
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return String::new();
        }
        let mut app = String::new();
        let mut pbuf = [0u16; 260];
        let mut size = pbuf.len() as u32;
        if QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, pbuf.as_mut_ptr(), &mut size) != 0 {
            let full = String::from_utf16_lossy(&pbuf[..size as usize]);
            app = full.rsplit(['\\', '/']).next().unwrap_or(&full).to_string();
        }
        CloseHandle(h);
        app
    }
}

#[cfg(windows)]
fn window_title_of(pid: u32, exe: &str) -> String {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
    };
    unsafe extern "system" fn collect(hwnd: HWND, lp: LPARAM) -> BOOL {
        let v = &mut *(lp as *mut Vec<(u32, String, HWND)>);
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut buf = [0u16; 512];
        let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if n > 0 {
            let mut p: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut p);
            v.push((p, String::from_utf16_lossy(&buf[..n as usize]), hwnd));
        }
        1
    }
    let mut wins: Vec<(u32, String, HWND)> = Vec::new();
    unsafe {
        EnumWindows(Some(collect), &mut wins as *mut _ as LPARAM);
        if let Some(w) = wins.iter().find(|w| w.0 == pid) {
            return w.1.clone();
        }
        if exe.is_empty() {
            return String::new();
        }
        let fg = GetForegroundWindow();
        let mut same: Vec<&(u32, String, HWND)> = Vec::new();
        for w in &wins {
            if exe_name_of(w.0).eq_ignore_ascii_case(exe) {
                same.push(w);
            }
        }
        same.iter().find(|w| w.2 == fg).or(same.first()).map(|w| w.1.clone()).unwrap_or_default()
    }
}

#[cfg(windows)]
fn open_windows(own_pid: u32) -> Vec<(String, String, bool)> {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowLongW, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
    };
    unsafe extern "system" fn collect(hwnd: HWND, lp: LPARAM) -> BOOL {
        let v = &mut *(lp as *mut Vec<(u32, String, bool)>);
        if IsWindowVisible(hwnd) == 0 || (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW) != 0 {
            return 1;
        }
        let mut buf = [0u16; 256];
        let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if n > 0 {
            let mut p: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut p);
            v.push((p, String::from_utf16_lossy(&buf[..n as usize]), IsIconic(hwnd) != 0));
        }
        1
    }
    let mut wins: Vec<(u32, String, bool)> = Vec::new();
    unsafe {
        EnumWindows(Some(collect), &mut wins as *mut _ as LPARAM);
    }
    let mut out: Vec<(String, String, bool)> = Vec::new();
    for (pid, title, min) in wins {
        if pid == own_pid {
            continue;
        }
        let exe = exe_name_of(pid);
        if exe.is_empty() || out.iter().any(|o| o.0 == exe && o.1 == title) {
            continue;
        }
        out.push((exe, title, min));
        if out.len() >= 40 {
            break;
        }
    }
    out
}

#[cfg(windows)]
pub fn audio_sources(own_pid: u32) -> Vec<(String, String, f32)> {
    use windows::core::Interface;
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
    let mut out = Vec::new();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let Ok(en) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL) else {
            return out;
        };
        let Ok(dev) = en.GetDefaultAudioEndpoint(eRender, eConsole) else {
            return out;
        };
        let Ok(mgr) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
            return out;
        };
        let Ok(list) = mgr.GetSessionEnumerator() else {
            return out;
        };
        let n = list.GetCount().unwrap_or(0);
        for i in 0..n {
            let Ok(ctl) = list.GetSession(i) else { continue };
            let Ok(meter) = ctl.cast::<IAudioMeterInformation>() else { continue };
            let peak = meter.GetPeakValue().unwrap_or(0.0);
            if peak < 0.01 {
                continue;
            }
            let Ok(ctl2) = ctl.cast::<IAudioSessionControl2>() else { continue };
            let pid = ctl2.GetProcessId().unwrap_or(0);
            if pid == 0 || pid == own_pid {
                continue;
            }
            let exe = exe_name_of(pid);
            let title = window_title_of(pid, &exe);
            out.push((exe, title, peak));
        }
    }
    out
}

#[cfg(windows)]
fn spawn_wechat_sound_watcher(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        use std::time::{Duration, Instant};
        use windows::core::Interface;
        use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
        use windows::Win32::Media::Audio::{
            eConsole, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
            MMDeviceEnumerator,
        };
        use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let mut names: std::collections::HashMap<u32, String> = std::collections::HashMap::new();
        let mut mgr: Option<IAudioSessionManager2> = None;
        let mut mgr_at = Instant::now() - Duration::from_secs(60);
        let mut sound_start: Option<Instant> = None;
        let mut max_peak = 0f32;
        loop {
            std::thread::sleep(Duration::from_millis(100));
            if !ENV_WATCH_ON.load(Ordering::Relaxed) {
                sound_start = None;
                continue;
            }
            if mgr.is_none() || mgr_at.elapsed() >= Duration::from_secs(10) {
                mgr_at = Instant::now();
                names.clear();
                mgr = unsafe {
                    CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
                        .ok()
                        .and_then(|en| en.GetDefaultAudioEndpoint(eRender, eConsole).ok())
                        .and_then(|dev| dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None).ok())
                };
            }
            let mut peak = 0f32;
            if let Some(m) = &mgr {
                unsafe {
                    if let Ok(list) = m.GetSessionEnumerator() {
                        let n = list.GetCount().unwrap_or(0);
                        for i in 0..n {
                            let Ok(ctl) = list.GetSession(i) else { continue };
                            let Ok(ctl2) = ctl.cast::<IAudioSessionControl2>() else { continue };
                            let pid = ctl2.GetProcessId().unwrap_or(0);
                            if pid == 0 {
                                continue;
                            }
                            let exe = names.entry(pid).or_insert_with(|| exe_name_of(pid).to_lowercase());
                            if exe != "weixin.exe" && exe != "wechat.exe" {
                                continue;
                            }
                            let Ok(meter) = ctl.cast::<IAudioMeterInformation>() else { continue };
                            let p = meter.GetPeakValue().unwrap_or(0.0);
                            if p > peak {
                                peak = p;
                            }
                        }
                    }
                }
            }
            if peak > 0.01 {
                if sound_start.is_none() {
                    sound_start = Some(Instant::now());
                    max_peak = 0.0;
                }
                if peak > max_peak {
                    max_peak = peak;
                }
            } else if let Some(s) = sound_start.take() {
                let _ = app.emit(
                    "wechat-sound",
                    serde_json::json!({ "durMs": s.elapsed().as_millis() as u64, "peak": max_peak }),
                );
            }
        }
    });
}

fn spawn_env_watcher(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut last_windows = String::new();
        let mut since_windows: u32 = 0;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            #[cfg(windows)]
            {
                if !ENV_WATCH_ON.load(Ordering::Relaxed) {
                    continue;
                }
                let (a, t, idle, full) = read_foreground();
                let keys = KEY_PRESSES.swap(0, Ordering::Relaxed);
                let _ = app.emit(
                    "env-activity",
                    serde_json::json!({ "app": a, "title": t, "idleSec": idle, "fullscreen": full, "keys": keys }),
                );
                let wins = open_windows(std::process::id());
                let sig = wins.iter().map(|w| format!("{}|{}|{}", w.0, w.1, w.2)).collect::<Vec<_>>().join("\n");
                since_windows += 1;
                if sig != last_windows || since_windows >= 30 {
                    last_windows = sig;
                    since_windows = 0;
                    let list: Vec<serde_json::Value> = wins
                        .iter()
                        .map(|w| serde_json::json!({ "app": w.0, "title": w.1, "minimized": w.2 }))
                        .collect();
                    let _ = app.emit("env-windows", serde_json::json!({ "windows": list }));
                }
            }
        }
    });
}

static OVERLAY_VISIBLE: AtomicBool = AtomicBool::new(false);
static OVERLAY_WATCHER_STARTED: AtomicBool = AtomicBool::new(false);
static OVERLAY_CAPSULE_RECT: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);

#[cfg(windows)]
fn apply_overlay_win32_bounds(win: &tauri::WebviewWindow, x: i32, y: i32, w: i32, h: i32, ignore_cursor: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST,
        SWP_NOACTIVATE, SWP_SHOWWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TRANSPARENT,
    };
    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = raw_hwnd.0 as windows_sys::Win32::Foundation::HWND;
        unsafe {
            let mut ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            ex |= WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            if ignore_cursor {
                ex |= WS_EX_TRANSPARENT;
            } else {
                ex &= !WS_EX_TRANSPARENT;
            }
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex as isize);
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                x,
                y,
                w.max(320),
                h.max(240),
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }
}

#[cfg(windows)]
fn set_overlay_win32_clickthrough(win: &tauri::WebviewWindow, ignore_cursor: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_LAYERED, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
    };
    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = raw_hwnd.0 as windows_sys::Win32::Foundation::HWND;
        unsafe {
            let mut ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            ex |= WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            if ignore_cursor {
                ex |= WS_EX_TRANSPARENT;
            } else {
                ex &= !WS_EX_TRANSPARENT;
            }
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex as isize);
        }
    }
}

#[cfg(windows)]
fn ensure_overlay_cursor_watcher(app: tauri::AppHandle) {
    if OVERLAY_WATCHER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
        let mut last_ignore = true;
        loop {
            if !OVERLAY_VISIBLE.load(Ordering::Relaxed) {
                if !last_ignore {
                    if let Some(w) = app.get_webview_window("desktop_overlay") {
                        set_overlay_win32_clickthrough(&w, true);
                        let _ = w.set_ignore_cursor_events(true);
                    }
                    last_ignore = true;
                }
                std::thread::sleep(std::time::Duration::from_millis(240));
                continue;
            }
            let rect = OVERLAY_CAPSULE_RECT.lock().ok().and_then(|g| *g);
            let mut inside = false;
            if let Some((rx, ry, rw, rh)) = rect {
                if rw > 0 && rh > 0 {
                    let mut pt = POINT { x: 0, y: 0 };
                    unsafe {
                        if GetCursorPos(&mut pt) != 0 {
                            inside = pt.x >= rx && pt.x <= rx + rw && pt.y >= ry && pt.y <= ry + rh;
                        }
                    }
                }
            }
            let want_ignore = !inside;
            if want_ignore != last_ignore {
                if let Some(w) = app.get_webview_window("desktop_overlay") {
                    set_overlay_win32_clickthrough(&w, want_ignore);
                }
                last_ignore = want_ignore;
            }
            std::thread::sleep(std::time::Duration::from_millis(55));
        }
    });
}

#[tauri::command]
async fn desktop_overlay_sync(
    app: tauri::AppHandle,
    visible: bool,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> Result<(), String> {
    if !visible {
        OVERLAY_VISIBLE.store(false, Ordering::Relaxed);
        if let Ok(mut g) = OVERLAY_CAPSULE_RECT.lock() {
            *g = None;
        }
        if let Some(win) = app.get_webview_window("desktop_overlay") {
            let win_c = win.clone();
            let _ = app.run_on_main_thread(move || {
                #[cfg(windows)]
                set_overlay_win32_clickthrough(&win_c, true);
                let _ = win_c.set_ignore_cursor_events(true);
                let _ = win_c.hide();
            });
        }
        return Ok(());
    }

    let pw = w.max(320);
    let ph = h.max(240);
    let win = if let Some(existing) = app.get_webview_window("desktop_overlay") {
        existing
    } else {
        tauri::WebviewWindowBuilder::new(
            &app,
            "desktop_overlay",
            tauri::WebviewUrl::App("overlay.html".into()),
        )
        .title("Partita Overlay")
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .shadow(false)
        .resizable(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("创建桌面标注窗口失败：{e}"))?
    };

    let win_c = win.clone();
    let _ = app.run_on_main_thread(move || {
        let _ = win_c.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)));
        let _ = win_c.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(pw as u32, ph as u32)));
        let _ = win_c.show();
        let _ = win_c.set_ignore_cursor_events(true);
        #[cfg(windows)]
        apply_overlay_win32_bounds(&win_c, x, y, pw, ph, true);
    });
    OVERLAY_VISIBLE.store(true, Ordering::Relaxed);
    #[cfg(windows)]
    ensure_overlay_cursor_watcher(app);
    Ok(())
}

fn open_admin_window_inner(app: &tauri::AppHandle, tab: Option<String>) -> Result<(), String> {
    let clean_tab = tab.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    if let Some(existing) = app.get_webview_window("admin") {
        let win_c = existing.clone();
        let tab_c = clean_tab.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = win_c.show();
            let _ = win_c.unminimize();
            let _ = win_c.set_focus();
            if let Some(t) = tab_c {
                let _ = win_c.emit("admin-navigate-tab", t);
            }
        });
        return Ok(());
    }
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        "admin",
        tauri::WebviewUrl::App("admin.html".into()),
    )
    .title("Partita 控制台")
    .inner_size(1220.0, 820.0)
    .min_inner_size(900.0, 620.0)
    .center()
    .resizable(true);
    if let Some(t) = clean_tab {
        let escaped = serde_json::to_string(&t).unwrap_or_else(|_| "\"today\"".to_string());
        builder = builder.initialization_script(&format!(
            "try {{ if (!window.location.hash) window.location.hash = '#tab=' + encodeURIComponent({escaped}); }} catch (_) {{}}"
        ));
    }
    builder.build().map_err(|e| format!("打开控制台窗口失败：{e}"))?;
    Ok(())
}

#[tauri::command]
async fn open_admin_window(app: tauri::AppHandle, tab: Option<String>) -> Result<(), String> {
    open_admin_window_inner(&app, tab)
}

#[tauri::command]
fn desktop_overlay_set_capsule_rect(x: i32, y: i32, w: i32, h: i32) {
    if let Ok(mut g) = OVERLAY_CAPSULE_RECT.lock() {
        *g = Some((x, y, w, h));
    }
}

#[tauri::command]
fn desktop_overlay_clear_capsule_rect() {
    if let Ok(mut g) = OVERLAY_CAPSULE_RECT.lock() {
        *g = None;
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            migrate_legacy_app_data(app.handle());

            spawn_brain(app.handle());

            let audio_tx = spawn_audio_thread(app.handle().clone());
            app.manage(AudioState {
                tx: Mutex::new(audio_tx),
            });
            app.manage(MicState {
                running: Arc::new(AtomicBool::new(false)),
                stop: Arc::new(AtomicBool::new(false)),
            });
            app.manage(LoopbackState {
                running: Arc::new(AtomicBool::new(false)),
                stop: Arc::new(AtomicBool::new(false)),
            });

            if let Some(p) = privacy_flag_path(app.handle()) {
                if p.exists() {
                    ENV_WATCH_ON.store(false, Ordering::Relaxed);
                }
            }
            spawn_env_watcher(app.handle().clone());
            #[cfg(windows)]
            spawn_key_counter(app.handle().clone());
            #[cfg(windows)]
            spawn_wechat_sound_watcher(app.handle().clone());

            let admin = MenuItem::with_id(app, "admin", "打开控制台", true, None::<&str>)?;
            let toggle = MenuItem::with_id(app, "toggle", "隐藏桌宠", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let privacy_on_now = !ENV_WATCH_ON.load(Ordering::Relaxed);
            let privacy = CheckMenuItem::with_id(app, "privacy", "隐私模式", true, privacy_on_now, None::<&str>)?;
            let mute = CheckMenuItem::with_id(app, "mute", "静音", true, MUTED.load(Ordering::Relaxed), None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "退出 Partita", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&admin, &toggle, &sep1, &privacy, &mute, &sep2, &quit])?;

            app.manage(TrayState {
                toggle: toggle.clone(),
                mute: mute.clone(),
                privacy: privacy.clone(),
            });

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .tooltip(tray_tooltip_text(privacy_on_now, MUTED.load(Ordering::Relaxed)))
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } => {
                        set_pet_visible(tray.app_handle(), true);
                    }
                    TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        let _ = open_admin_window_inner(tray.app_handle(), None);
                    }
                    _ => {}
                })
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "toggle" => {
                        let currently_visible = app
                            .get_webview_window("main")
                            .and_then(|w| w.is_visible().ok())
                            .unwrap_or(true);
                        set_pet_visible(app, !currently_visible);
                    }
                    "mute" => {
                        let next_muted = !MUTED.load(Ordering::Relaxed);
                        apply_mute_state(app, next_muted);
                    }
                    "privacy" => {
                        let next_private = ENV_WATCH_ON.load(Ordering::Relaxed);
                        apply_privacy_state(app, next_private);
                    }
                    "admin" => {
                        let _ = open_admin_window_inner(app, None);
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            play_audio,
            stop_audio_native,
            audio_unplug_guard_clear,
            audio_stream_probe,
            audio_stream_start,
            audio_stream_push,
            audio_stream_end,
            mic_probe,
            privacy_on,
            set_privacy_mode,
            set_mute_mode,
            hide_pet_window,
            start_native_mic,
            stop_native_mic,
            start_loopback_capture,
            stop_loopback_capture,
            import_avatar,
            desktop_overlay_sync,
            desktop_overlay_set_capsule_rect,
            desktop_overlay_clear_capsule_rect,
            get_foreground_window_rect,
            open_admin_window
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                kill_brain();
            }
        });
}

#[cfg(test)]
mod unplug_guard_tests {
    use super::{is_headphone_device_name, is_unplug_transition, tray_tooltip_text};

    #[test]
    fn tray_tooltip_reflects_privacy_and_mute() {
        assert_eq!(tray_tooltip_text(false, false), "Partita");
        assert_eq!(tray_tooltip_text(true, false), "Partita · 隐私模式");
        assert_eq!(tray_tooltip_text(false, true), "Partita · 已静音");
        assert_eq!(tray_tooltip_text(true, true), "Partita · 隐私模式 · 已静音");
    }

    #[test]
    fn detects_headphone_to_speaker_unplug_only() {
        assert!(is_headphone_device_name("Headphones (Realtek USB Audio)"));
        assert!(is_headphone_device_name("AirPods Pro Stereo"));
        assert!(is_headphone_device_name("蓝牙耳机 (Demo-BT)"));
        assert!(!is_headphone_device_name("Speakers (Realtek(R) Audio)"));
        assert!(!is_headphone_device_name("扬声器 (Realtek High Definition Audio)"));

        assert!(is_unplug_transition(
            "Headphones (Demo Wireless)",
            "Speakers (Realtek(R) Audio)"
        ));
        assert!(is_unplug_transition(
            "耳机 (USB Audio)",
            "扬声器 (Realtek(R) Audio)"
        ));
        assert!(!is_unplug_transition(
            "Speakers (Realtek(R) Audio)",
            "Headphones (Demo Wireless)"
        ));
        assert!(!is_unplug_transition(
            "Headphones (AirPods)",
            "Headset (Bluetooth)"
        ));
        assert!(!is_unplug_transition(
            "Speakers (Realtek(R) Audio)",
            "Speakers (Realtek(R) Audio)"
        ));
    }
}
