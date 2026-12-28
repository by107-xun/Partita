import { getBootGesturePrefs } from "../devices/airGesture";
import { getAppTimeZone } from "../timezone";

export const DESK_UI_REV = "2026-12-28-avatar-sync-v8";

export function renderDeskManifest(): string {
  return JSON.stringify(
    {
      name: "Partita Desk",
      short_name: "Partita副屏",
      start_url: "/desk",
      display: "standalone",
      orientation: "landscape",
      background_color: "#000000",
      theme_color: "#000000",
      description: "Partita 极简桌面硬件副屏（时钟 · 待办 · 智能家居实时中控）",
    },
    null,
    2,
  );
}

export function renderDeskHtml(): string {
  const bootPrefs = getBootGesturePrefs();
  const bootColors = bootPrefs.bootStyle === "cyber"
    ? { a: "#5AD8F5", b: "#D9A86C" }
    : bootPrefs.bootStyle === "celestial"
      ? { a: "#8EDBCC", b: "#DB9EBC" }
      : { a: "#D9A86C", b: "#63B8A6" };
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="mobile-web-app-capable" content="yes" />
<meta name="theme-color" content="#000000" />
<link rel="manifest" href="/desk/manifest.json" />
<title>Partita Desk</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #090a10; --panel: #14151e; --elev: #20222f; --line: #30323f;
    --line-soft: #ffffff12; --ink: #f5f4fc; --ink-2: #bdbece; --ink-3: #979aad;
    --brass: #c7b6ff; --brass-soft: #c1aaff1e; --jade: #80e0c1; --jade-soft: #80e0c119;
    --warn: #ffb593; --cta-bg: var(--brass); --cta-ink: #23183e;
    --clock-font: "Bahnschrift", "Segoe UI Variable Display", system-ui, sans-serif;
    --mono: "Cascadia Mono", "Consolas", monospace;
    --sans: "Segoe UI Variable", "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif;
  }
  html.day {
    color-scheme: light;
    --bg: #ececf4; --panel: #fff; --elev: #eff0f7; --line: #dadbe7;
    --line-soft: #31245019; --ink: #1a1b2b; --ink-2: #53566a; --ink-3: #686b82;
    --brass: #654ab0; --brass-soft: #7053de16; --jade: #087555; --jade-soft: #d9f6ed;
    --warn: #b54721; --cta-ink: #fff;
  }
  button { cursor: pointer; font-family: inherit; touch-action: manipulation; }
  :focus-visible { outline: 2px solid var(--brass); outline-offset: -2px; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
    background: var(--bg); color: var(--ink); font-family: var(--sans);
    user-select: none; -webkit-user-select: none;
    transition: background 0.45s ease, color 0.35s ease;
  }

  /* 主仪器容器：支持 2.5 分钟一次 ±4px 微漂移，防止 Tab S4 AMOLED 静态烧屏 */
  .desk-shell {
    position: relative; width: 100%; height: 100%;
    padding: 14px 24px 12px;
    display: grid;
    grid-template-rows: auto minmax(0,1fr) auto;
    gap: 14px;
    transition: transform 2.4s ease-in-out, opacity 0.6s ease;
    will-change: transform;
  }
  body.dimmed .desk-shell { opacity: 0; pointer-events: none; }

  .topbar { display:flex; align-items:center; gap:20px; min-width:0; }
  .brand-tag { display:flex; align-items:center; gap:9px; font:600 22px var(--clock-font); letter-spacing:.02em; }
  .brand-tag svg { width:30px; height:30px; color:var(--brass); }
  .status-left { display:flex; align-items:center; gap:9px; min-width:0; flex:1; font-size:14px; }
  .dot { flex:none; width:8px; height:8px; border-radius:50%; background:var(--jade); }
  .dot.offline { background:#eb7787; }
  .dot.warn { background:var(--warn); }
  .status-label { white-space:nowrap; }
  .status-meta { color:var(--ink-3); font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .top-actions { display:flex; gap:4px; }
  .icon-btn { display:flex; align-items:center; justify-content:center; gap:6px; color:var(--ink-2); background:none; border:none; border-radius:12px; min-width:42px; height:42px; padding:0 10px; font-size:13px; }
  .icon-btn.on { background:var(--brass-soft); color:var(--brass); }
  .icon-btn svg { width:18px; height:18px; stroke:currentColor; fill:none; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
  .header-time { display:flex; align-items:center; gap:14px; white-space:nowrap; font-size:14px; color:var(--ink-2); padding-right:20px; border-right:1px solid var(--line); }
  #deskTime { font:500 26px var(--clock-font); color:var(--ink); font-variant-numeric:tabular-nums; }
  .main-grid { display:grid; grid-template-columns:68px minmax(0,1.07fr) minmax(0,1fr); gap:14px; min-height:0; }
  .pet-rail {
    background: var(--panel); border: 1px solid var(--line-soft); border-radius: 21px;
    padding: 12px 8px; display: flex; flex-direction: column; align-items: center; gap: 10px;
    min-height: 0;
  }
  .rail-avatar-wrap {
    position: relative; width: 46px; height: 46px; flex: none;
    border-radius: 50%; border: 1.5px solid var(--brass); background: var(--elev);
    display: grid; place-items: center; overflow: hidden;
  }
  .rail-avatar-wrap svg { width: 24px; height: 24px; stroke: var(--brass); fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .rail-avatar-img {
    position: absolute; left: 50%; top: 0;
    height: 335%; width: auto; min-width: 100%; max-width: none;
    transform: translate(-50%, -2%);
    display: none; user-select: none; -webkit-user-drag: none;
  }
  .rail-avatar-wrap.is-chibi .rail-avatar-img {
    height: 116%; top: 50%; transform: translate(-50%, -50%);
  }
  .rail-avatar-wrap.has-avatar svg { display: none; }
  .rail-avatar-wrap.has-avatar .rail-avatar-img { display: block; }
  .rail-nav { display: flex; flex-direction: column; align-items: center; gap: 6px; width: 100%; }
  .rail-btn {
    width: 46px; height: 44px; border-radius: 14px; border: 1px solid transparent;
    background: transparent; color: var(--ink-3); display: grid; place-items: center;
    padding: 0; transition: background 0.14s ease, color 0.14s ease;
  }
  .rail-btn svg { width: 20px; height: 20px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .rail-btn.on { background: var(--brass-soft); color: var(--brass); border-color: var(--line); }
  .rail-foot { margin-top: auto; display: flex; flex-direction: column; align-items: center; gap: 6px; width: 100%; }
  .col-left,.col-right { display:flex; flex-direction:column; gap:14px; min-height:0; min-width:0; }
  #heroSlot { flex:none; }
  #askSlot,#pinnedSlot { max-height:20vh; overflow-y:auto; flex:none; }
  .ask-card > div:first-child,.pinned-card > div:first-child { min-width:0; overflow-wrap:anywhere; }
  .pinned-card button { flex:none; }
  .main-grid button { touch-action:manipulation; }
  .dimmed .label,.blackout .label { animation-play-state:paused; }
  /* 左上：大号精工时钟 */
  .clock-hero {
    display: flex; align-items: flex-end; justify-content: space-between; gap: 16px;
    padding: 8px 4px 12px; border-bottom: 1px solid var(--line); flex-shrink: 0;
  }
  .clock-time {
    font-family: var(--clock-font);
    font-size: clamp(4.2rem, 8.8vw, 6.9rem);
    font-weight: 700; line-height: 0.92; letter-spacing: -0.04em;
    font-variant-numeric: tabular-nums; color: var(--ink);
    display: flex; align-items: baseline;
  }
  .clock-colon {
    margin: 0 0.04em; color: var(--brass); opacity: 0.85;
  }
  .clock-sec {
    font-family: var(--mono); font-size: clamp(1.1rem, 2.2vw, 1.7rem);
    font-weight: 500; color: var(--ink-3); margin-left: 8px;
  }
  .clock-side { text-align: right; display: flex; flex-direction: column; gap: 6px; padding-bottom: 4px; }
  .clock-date { font-size: 16px; font-weight: 600; color: var(--ink); }
  .clock-telem {
    font-family: var(--mono); font-size: 12px; color: var(--ink-2);
    display: flex; justify-content: flex-end; gap: 10px; flex-wrap: wrap;
  }
  .telem-chip {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 2px 8px; border-radius: 999px; background: var(--panel); border: 1px solid var(--line);
  }

  /* 通用模块面板 */
  .section-box {
    background: var(--panel); border: 1px solid var(--line-soft); border-radius: 21px;
    padding: 17px 21px; display: flex; flex-direction: column; min-height: 0;
  }
  .section-box.grow { flex: 1; overflow: hidden; }
  .sec-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    margin-bottom: 10px; flex-shrink: 0;
  }
  .sec-title {
    display: inline-flex; align-items: center; gap: 7px;
    font-size: 17px; font-weight: 600; color: var(--ink);
  }
  .sec-title svg { width: 19px; height: 19px; stroke: var(--brass); fill: none; stroke-width: 1.85; stroke-linecap: round; stroke-linejoin: round; }
  .sec-count { font-family: var(--sans); font-size: 14px; color: var(--ink-3); }

  /* 等你点头（仅存在时显示） */
  .ask-card {
    background: var(--brass-soft); border: 1px solid var(--brass); border-radius: 14px;
    padding: 11px 14px; flex-shrink: 0;
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
  }
  .ask-text { font-size: 14px; font-weight: 600; color: var(--ink); line-height: 1.35; }
  .ask-sub { font-size: 12px; color: var(--ink-2); margin-top: 2px; }
  .ask-btns { display: flex; gap: 8px; flex-shrink: 0; }
  .btn-pill {
    height: 34px; padding: 0 14px; border-radius: 999px; font-size: 13px; font-weight: 600;
    border: 1px solid var(--line); background: var(--panel); color: var(--ink); cursor: pointer;
  }
  .btn-pill.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; }
  .btn-pill:active { transform: scale(0.96); }

  /* 暖心生活与准备焦点卡（统一使用站点主题色，零多余占位） */
  .care-card {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 18px;
    padding: 12px 16px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .care-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .care-left { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .care-badge {
    display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px;
    background: var(--brass-soft); color: var(--brass);
    font-size: 11px; font-weight: 600; white-space: nowrap;
  }
  .care-pager { display: inline-flex; align-items: center; gap: 4px; font-family: var(--mono); font-size: 11px; color: var(--ink-3); }
  .care-nav {
    width: 24px; height: 24px; border-radius: 50%; border: 1px solid var(--line);
    background: var(--elev); color: var(--ink-2); font-size: 12px; cursor: pointer;
    display: grid; place-items: center; padding: 0;
  }
  .care-body { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .care-copy { min-width: 0; flex: 1; }
  .care-title { font-size: 14px; font-weight: 600; color: var(--ink); line-height: 1.38; }
  .care-detail { font-size: 12px; color: var(--ink-2); margin-top: 2px; line-height: 1.45; }
  .care-acts { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .btn-pill.sm { height: 30px; padding: 0 11px; font-size: 12px; }
  .telem-chip.warm {
    background: var(--brass-soft);
    border-color: var(--line);
    color: var(--brass);
    font-weight: 600;
  }
  .life-hero-greeting {
    font-size: 16px; font-weight: 600; color: var(--ink); line-height: 1.4;
  }
  .life-hero-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }

  /* 待办列表 */
  .scroll-list { overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding-right: 2px; }
  .scroll-list::-webkit-scrollbar { width: 4px; }
  .scroll-list::-webkit-scrollbar-thumb { background: var(--line); border-radius: 4px; }
  .scroll-list { overscroll-behavior:contain; scrollbar-width:thin; scrollbar-color:var(--line) transparent; }
  #todoList { gap:0; }
  .todo-row { display:flex; align-items:center; gap:10px; padding:6px 0; min-height:59px; flex:none; }
  .todo-row + .todo-row { border-top:1px solid var(--line-soft); }
  .todo-check {
    display:grid; place-items:center; width:44px; height:44px; flex:none; padding:0; margin-left:-6px;
    background:transparent; border:0; color:transparent; border-radius:50%;
  }
  .todo-check svg { width:24px; height:24px; border:2px solid var(--ink-3); border-radius:50%; padding:2px;
    stroke:currentColor; fill:none; stroke-width:2.5; stroke-linecap:round; stroke-linejoin:round; }
  .todo-check:is(:active,:focus-visible) svg { border-color:var(--jade); background:var(--jade-soft); color:var(--jade); }
  .todo-main { display:flex; align-items:center; gap:10px; flex:1; min-width:0; }
  .todo-what { font-size:16px; color:var(--ink); line-height:1.5; overflow-wrap:anywhere; flex:1; }
  .todo-meta { color:var(--ink-3); font-size:13px; white-space:nowrap; text-align:right; }
  .todo-meta b { color:var(--brass); font:500 16px var(--clock-font); font-variant-numeric:tabular-nums; margin-left:8px; }
  .todo-meta.late,.todo-meta.late b { color:var(--warn); }
  .watch-badge {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 1px 7px; border-radius: 999px;
    background: var(--brass-soft); color: var(--brass); font-family: var(--sans); font-size: 11px; font-weight: 600;
  }
  .empty-hint { font-size: 14px; color: var(--ink-3); padding: 18px 4px; text-align: center; }

  /* 右栏：通用智能家居设备卡 */
  #devList { gap:16px; }
  .dev-card { display:flex; flex-direction:column; gap:11px; padding-top:5px; }
  .dev-card + .dev-card { border-top:1px solid var(--line); padding-top:17px; }
  .dev-head { display:flex; align-items:center; gap:12px; }
  .dev-icon { display:grid; place-items:center; width:43px; height:43px; flex:none; background:var(--brass-soft); color:var(--brass); border-radius:14px; }
  .dev-icon.light { color:var(--warn); background:#fe976620; }
  .dev-icon svg { width:24px; height:24px; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
  .dev-title { flex:1; min-width:0; overflow-wrap:anywhere; }
  .dev-name { font-size:16px; font-weight:600; }
  .dev-brief { margin-top:3px; font-size:13px; color:var(--ink-3); line-height:1.4; }
  .power-btn { display:flex; align-items:center; gap:9px; padding:0; background:none; border:none; height:44px; flex:none; font-size:13px; color:var(--ink-2); }
  .power-btn::after { content:""; width:48px; height:28px; border-radius:28px; background:radial-gradient(circle at 14px center,#fff 9px,transparent 10px),#77788b; }
  .power-btn.on::after { background:radial-gradient(circle at 34px center,#fff 9px,transparent 10px),#36b393; }
  .power-btn:disabled { opacity:.52; cursor:default; }
  .metrics-grid { display:grid; gap:8px; }
  .metric-tile { background:var(--elev); border-radius:13px; padding:11px 12px; min-width:0; overflow-wrap:anywhere; }
  .metric-lb,.metric-sub { color:var(--ink-3); font-size:12px; }
  .metric-val { font:500 18px var(--clock-font); font-variant-numeric:tabular-nums; margin:5px 0 0; }
  .metric-tile.active { background:var(--jade-soft); }
  .metric-tile.active .metric-val { color:var(--jade); }
  .metric-sub { margin-top:2px; }
  .metric-tile:only-child { display:flex; align-items:center; gap:9px; padding:8px 12px; }
  .metric-tile:only-child .metric-val { margin:0 0 0 auto; font-size:16px; }
  .slider-row,.mode-row { display:flex; align-items:center; gap:8px; }
  .slider-label,.mode-label { font-size:14px; color:var(--ink-2); min-width:110px; }
  .desk-range {
    min-width:60px; margin:0 4px; flex:1; appearance:none; border-radius:10px; height:32px;
    background:linear-gradient(to right,var(--brass) var(--level),var(--line) var(--level)) center / 100% 6px no-repeat;
  }
  .desk-range::-webkit-slider-thumb { appearance:none; width:21px; height:21px; border-radius:50%; background:var(--brass); box-shadow:0 0 0 4px var(--brass-soft); cursor:pointer; }
  .mode-chip { flex:1; min-height:37px; border-radius:10px; font-size:14px; border:0; background:var(--elev); color:var(--ink-2); }
  .mode-chip.on { background:var(--brass-soft); color:var(--brass); font-weight:600; }
  /* 右栏底部：Stream Deck 电脑中控按键区 */
  .deck-panel { flex:none; gap:9px; padding:14px 20px 18px; }
  #deckVolume { display:none; }
  .with-player .deck-panel { display:grid; grid-template-columns:1fr 49%; }
  .with-player .deck-row.media { grid-template-columns:repeat(3,1fr); }
  .with-player .deck-row.media [data-pc-act^="media_"] { display:none; }
  .with-player .deck-row.quick { grid-column:1 / -1; }
  .with-player #deckVolume { display:inline; }
  .with-player .deck-panel .sec-head { margin:0 4px 0 0; }
  .deck-row { display: grid; gap: 7px; }
  .deck-row.media { grid-template-columns: repeat(6, 1fr); }
  .deck-row.quick { grid-template-columns: repeat(4, 1fr); }
  .deck-key {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
    height: 44px; padding: 4px 6px; border-radius: 12px;
    border: 1px solid transparent; background: var(--elev); color: var(--ink);
    font-family: var(--sans); font-size: 11.5px; font-weight: 600; cursor: pointer;
    transition: border-color 0.16s, background 0.16s, color 0.16s, transform 0.1s;
  }
  .deck-key.row-inline { flex-direction: row; gap: 8px; font-size: 14px; color:var(--ink-2); }
  .deck-key svg { width: 19px; height: 19px; stroke: currentColor; fill: none; stroke-width: 1.85; stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0; }
  .deck-key:active { transform: scale(0.95); border-color: var(--brass); }
  .deck-key.active { border-color: var(--brass); background: var(--brass-soft); color: var(--brass); }
  .deck-key.arm { border-color: #e06c75; background: rgba(224, 108, 117, 0.16); color: #e06c75; }

  /* 底部桌宠气泡与表情包动态条 */
  .ticker-bar {
    display: flex; align-items: center; gap: 12px;
    padding:0 6px; min-height:38px;
  }
  .ticker-ic { color: var(--brass); flex-shrink: 0; display: inline-flex; }
  .ticker-ic svg { width: 26px; height: 26px; stroke: currentColor; fill: none; stroke-width: 1.85; stroke-linecap: round; stroke-linejoin: round; }
  .ticker-text {
    flex: 1; font-size: 14px; color: var(--ink);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ticker-sticker {
    width: 38px; height: 38px; border-radius: 8px; object-fit: contain;
    background: var(--elev); flex-shrink: 0;
  }
  .ticker-time { font-family: var(--mono); font-size: 11.5px; color: var(--ink-3); flex-shrink: 0; }

  /* 离座 / 入睡极暗纯黑 AMOLED 时钟屏保（每 55 秒自动漂移防烧屏） */
  .ambient-overlay {
    position: fixed; inset: 0; z-index: 40;
    background: #000000;
    display: flex; align-items: center; justify-content: center;
    opacity: 0; pointer-events: none; transition: opacity 0.8s ease;
  }
  body.dimmed .ambient-overlay { opacity: 1; pointer-events: auto; }
  body.blackout .ambient-overlay { opacity: 1; pointer-events: auto; background: #000000; }
  body.blackout .ambient-clock-box { opacity: 0; }
  body.blackout .desk-shell { opacity: 0; pointer-events: none; }
  .pinned-card {
    background: var(--brass-soft); border: 1px solid rgba(217, 168, 108, 0.38);
    border-radius: 14px; padding: 10px 14px;
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
  }
  .pinned-text { font-size: 13.5px; font-weight: 600; color: var(--ink); line-height: 1.4; }
  .pinned-sub { font-family: var(--mono); font-size: 10.5px; color: var(--brass); margin-bottom: 2px; letter-spacing: 0.06em; }
  .ambient-clock-box {
    text-align: center; transition: transform 3s ease-in-out;
  }
  .ambient-time {
    font-family: var(--clock-font); font-size: clamp(5.8rem, 15vw, 10.5rem);
    font-weight: 700; letter-spacing: -0.04em; font-variant-numeric: tabular-nums;
    color: rgba(244, 241, 234, 0.24); line-height: 1;
  }
  .ambient-sub {
    margin-top: 12px; font-family: var(--mono); font-size: 13px; letter-spacing: 0.14em;
    color: rgba(217, 168, 108, 0.34);
  }
  .ambient-whisper-dot {
    width: 7px; height: 7px; border-radius: 50%; margin: 0 auto 20px;
    background: rgba(217, 168, 108, 0.55);
  }
  .ambient-whisper-text {
    max-width: 700px; padding: 0 28px;
    font-size: clamp(1.35rem, 2.6vw, 2.05rem); font-weight: 400; line-height: 1.65;
    letter-spacing: 0.04em; color: rgba(244, 241, 234, 0.36);
  }
  .ambient-cd-val {
    font-family: var(--clock-font); font-size: clamp(4.2rem, 11vw, 7.6rem);
    font-weight: 700; letter-spacing: -0.03em; font-variant-numeric: tabular-nums;
    color: rgba(244, 241, 234, 0.28); line-height: 1.05;
  }
  .ambient-cd-title {
    margin-top: 12px; max-width: 640px; padding: 0 24px;
    font-size: 18px; color: rgba(244, 241, 234, 0.34);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }

  /* 可切换主视觉组件（统一 21px 圆角与站点主题色，零常驻动画） */
  .hero-widget {
    min-height: 108px; padding: 14px 18px; border-radius: 21px;
    background: var(--panel); border: 1px solid var(--line-soft);
    display: flex; flex-direction: column; justify-content: center; gap: 8px;
    position: relative; overflow: hidden;
  }
  .hero-widget.bare { background: transparent; border-color: transparent; padding: 2px 2px 6px; }
  .hw-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .hw-badge {
    display: inline-flex; align-items: center; gap: 7px;
    font-family: var(--mono); font-size: 11px; color: var(--brass); letter-spacing: 0.06em;
  }
  .hw-time-mini { display:none; font-family: var(--mono); font-size: 12px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .eq-bars { display: inline-flex; align-items: flex-end; gap: 2px; height: 12px; }
  .eq-bars i {
    display: block; width: 2.5px; border-radius: 2px; background: var(--brass);
    height: 4px;
  }
  .eq-bars.playing i:nth-child(1) { height: 7px; }
  .eq-bars.playing i:nth-child(2) { height: 12px; }
  .eq-bars.playing i:nth-child(3) { height: 9px; }
  /* 极简现代音乐卡（去唱片旋转与唱臂，静态圆角方形桌宠专辑风头像，零持续 GPU 消耗） */
  .music-card {
    background: var(--panel); border: 1px solid var(--line-soft); border-radius: 21px;
    padding: 16px 20px; display: flex; align-items: center; justify-content: space-between; gap: 18px;
    min-height: 132px;
  }
  .music-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .now-source { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--brass); font-weight: 600; }
  .now-source .eq-bars i { background: var(--brass); }
  #trackName, #trackBy, #sourceName { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #trackName { font: 600 22px/1.28 var(--sans); letter-spacing: -0.02em; color: var(--ink); margin: 6px 0 3px; }
  #trackBy { color: var(--ink-2); font-size: 13px; min-height: 18px; }
  .np-ctrls { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
  .np-btn { width: 40px; height: 40px; border-radius: 50%; border: 1px solid var(--line); color: var(--ink); background: var(--elev); display: grid; place-items: center; }
  .np-btn.primary { width: 44px; height: 44px; background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; }
  .np-btn svg { width: 18px; height: 18px; fill: currentColor; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 2; }
  .pause { stroke-width: 4; }
  .music-card.playing .play, .music-card:not(.playing) .pause { display: none; }
  .music-art {
    position: relative; width: 96px; height: 96px; flex: none; border-radius: 18px; overflow: hidden;
    background: linear-gradient(145deg, var(--brass-soft), var(--elev)); border: 1px solid var(--line);
    display: grid; place-items: center;
  }
  .music-art svg { width: 32px; height: 32px; stroke: var(--brass); fill: none; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
  .music-art img {
    width: 100%; height: 100%; object-fit: cover;
    display: none; user-select: none; -webkit-user-drag: none;
  }
  .music-art.has-cover svg { display: none; }
  .music-art.has-cover img { display: block; }
  .np-title {
    font-size: 18px; font-weight: 600; color: var(--ink); line-height: 1.3;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  }
  .np-sub {
    margin-top: 3px; font-size: 12px; color: var(--ink-2);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .cd-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
  .cd-big {
    font-family: var(--clock-font); font-size: 36px; font-weight: 700;
    color: var(--ink); font-variant-numeric: tabular-nums; line-height: 1;
  }
  .cd-title {
    font-size: 14.5px; font-weight: 600; color: var(--ink);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .pomo-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .pomo-time {
    font-family: var(--clock-font); font-size: 42px; font-weight: 700;
    font-variant-numeric: tabular-nums; color: var(--ink); line-height: 1;
  }
  .pomo-btns { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .bio-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
  .bio-cell {
    background: var(--elev); border: 1px solid var(--line-soft);
    border-radius: 10px; padding: 8px 10px; text-align: center;
  }
  .bio-lb { font-size: 11px; color: var(--ink-3); }
  .bio-val { font-family: var(--mono); font-size: 16px; font-weight: 600; color: var(--ink); margin-top: 2px; }
  .pet-card-row { display: flex; align-items: center; gap: 12px; }
  .pet-energy-bar { height: 4px; border-radius: 999px; background: var(--elev); overflow: hidden; margin-top: 6px; width: 120px; }
  .pet-energy-fill { height: 100%; background: var(--brass); border-radius: 999px; }
  .photo-hero {
    min-height: 108px; padding: 0; border-radius: 16px; position: relative;
    background: var(--panel); border: 1px solid var(--line); overflow: hidden;
    display: flex; align-items: flex-end;
  }
  .photo-hero img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0.72; }
  .photo-scrim {
    position: relative; z-index: 1; width: 100%; padding: 12px 16px;
    background: linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.78) 100%);
    display: flex; align-items: flex-end; justify-content: space-between; gap: 10px;
  }
  .photo-quote { font-size: 15px; font-weight: 500; color: #f4f1ea; }

  /* 自定义组件抽屉弹窗 */
  .widget-modal {
    position: fixed; inset: 0; z-index: 55;
    background: rgba(5, 7, 12, 0.86);
    display: none; align-items: center; justify-content: center; padding: 20px;
  }
  #pointerOpt:not([hidden]) { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:14px; margin-bottom:16px; cursor:pointer; }
  #pointerOpt input { width:20px; height:20px; accent-color:var(--brass); }
  #pointerInfo { color:var(--ink-3); font-size:12px; }
  .widget-modal.show { display: flex; }
  .widget-sheet {
    width: 100%; max-width: 680px; max-height: 88vh; overflow-y: auto;
    background: var(--panel); border: 1px solid var(--line); border-radius: 20px;
    padding: 18px 20px; display: flex; flex-direction: column; gap: 14px;
  }
  .ws-head { display: flex; align-items: center; justify-content: space-between; }
  .ws-title { font-size: 15px; font-weight: 600; color: var(--ink); }
  .ws-sec-lb { font-size: 12px; color: var(--ink-2); font-weight: 600; margin-bottom: 8px; }
  .ws-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
  .ws-opt {
    padding: 10px 12px; border-radius: 12px; text-align: left; cursor: pointer;
    border: 1px solid var(--line); background: var(--elev); color: var(--ink);
    transition: border-color 0.15s, background 0.15s;
  }
  .ws-opt.on { border-color: var(--brass); background: var(--brass-soft); }
  .ws-opt-name { font-size: 13px; font-weight: 600; }
  .ws-opt-sub { font-size: 11px; color: var(--ink-2); margin-top: 2px; }
  .ws-input-row { display: flex; gap: 8px; align-items: center; }
  .ws-input {
    flex: 1; padding: 8px 12px; border-radius: 10px;
    border: 1px solid var(--line); background: var(--elev); color: var(--ink);
    font-size: 13px; font-family: var(--sans);
  }

  /* 扫码接入全屏浮层（桌宠发起涂鸦/生态扫码时毫秒级弹出，扫完自动收起） */
  .qr-overlay {
    position: fixed; inset: 0; z-index: 65; background: rgba(5,7,12,0.95);
    display: none; align-items: center; justify-content: center; padding: 20px;
  }
  .qr-overlay.show { display: flex; }
  .qr-card {
    width: 100%; max-width: 560px; background: var(--panel); border: 1px solid var(--line);
    border-radius: 22px; padding: 22px 26px; display: flex; flex-direction: column;
    align-items: center; text-align: center; gap: 14px; box-shadow: 0 20px 60px rgba(0,0,0,0.55);
  }
  .qr-badge { font-size: 11px; letter-spacing: 0.1em; color: var(--jade); font-weight: 700; text-transform: uppercase; }
  .qr-title { font-size: 20px; font-weight: 700; color: var(--ink); margin: 0; }
  .qr-sub { font-size: 13px; color: var(--ink-2); line-height: 1.5; margin: 0; max-width: 460px; }
  .qr-frame { padding: 14px; border-radius: 16px; background: #ffffff; box-shadow: 0 6px 24px rgba(0,0,0,0.35); }
  .qr-img { width: 240px; height: 240px; display: block; }
  .qr-actions { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-top: 4px; }

  /* 认证提示浮层（仅未带有效 token 访问局域网时显示） */
  .auth-gate {
    position: fixed; inset: 0; z-index: 60; background: #000000;
    display: none; align-items: center; justify-content: center; padding: 24px;
  }
  .auth-gate.show { display: flex; }
  .auth-card {
    max-width: 440px; width: 100%; background: #111318; border: 1px solid #252936;
    border-radius: 18px; padding: 24px; text-align: center;
  }
  .auth-card h2 { margin: 0 0 8px; font-size: 18px; color: #f4f1ea; }
  .auth-card p { margin: 0 0 14px; font-size: 13.5px; color: #9c9890; line-height: 1.5; }
  .auth-input {
    width: 100%; padding: 10px 12px; border-radius: 10px; border: 1px solid #2a2f3d;
    background: #181b24; color: #f4f1ea; font-family: var(--mono); font-size: 12px; margin-bottom: 12px;
  }
  .toast {
    position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%) translateY(16px);
    z-index: 70; padding: 8px 16px; border-radius: 999px;
    background: var(--cta-bg); color: var(--cta-ink); font-size: 13px; font-weight: 600;
    opacity: 0; pointer-events: none; transition: opacity 0.22s, transform 0.22s;
  }
  .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

  @media (hover:hover) {
    button:not(:disabled):hover { filter:brightness(1.13); }
    .icon-btn:hover { background:var(--elev); }
    .todo-check:hover svg { color:var(--jade); border-color:var(--jade); }
  }
  button:active { transform:scale(.96); }
  @media (min-width:1600px) and (min-height:940px) { html { zoom:1.2; } }
  @media (min-width:1850px) and (min-height:1050px) { html { zoom:1.4; } }
  @media (min-width:2240px) and (min-height:1340px) { html { zoom:1.75; } }
  @media (min-width:3000px) and (min-height:1700px) { html { zoom:2.2; } }
  @media (max-width:1160px) {
    .icon-btn:not(#btnWidgets) span { display:none; }
    .topbar { gap:12px; }
    .desk-shell { padding:10px 14px; gap:10px; }
    .main-grid,.col-left,.col-right { gap:10px; }
    .section-box { padding:12px 14px; }
    .mode-label,.slider-label { min-width:88px; font-size:12px; }
    .metric-tile { padding:8px; }
    .deck-key.row-inline { font-size:12px; gap:5px; }
    .turntable { padding:16px 19px; }
    #trackName { font-size:25px; }
    .todo-what { font-size:15px; }
    .clock-hero { flex-wrap:wrap; }
    .clock-side { text-align:left; }
    .clock-telem { justify-content:flex-start; }
  }
  @media (max-width:900px) {
    .main-grid { display:flex; flex-direction:column; overflow-y:auto; }
    .pet-rail { flex-direction:row; justify-content:space-between; padding:8px 12px; }
    .rail-nav, .rail-foot { flex-direction:row; width:auto; margin-top:0; }
    .col-left,.col-right,.section-box.grow { flex:none; overflow:visible; }
    .scroll-list { overflow:visible; }
    .topbar { flex-wrap:wrap; gap:6px 14px; }
    .header-time { border:none; padding:0; }
    .top-actions { justify-content:space-between; }
    #pinnedSlot,#askSlot { max-height:none; }
    .widget-modal { padding:10px; }
    .ticker-text { font-size:13px; }
  }
  @media (max-width:680px) {
    .top-actions { width:100%; }
    .status-meta,#deskDay { display:none; }
    .turntable { padding:14px; }
    .np-ctrls { gap:4px; margin-top:8px; }
    .tonearm { height:66%; }
    .todo-check { margin-left:-8px; }
    .todo-main { flex-wrap:wrap; gap:3px; }
    .todo-what { flex-basis:100%; }
    .sec-title { font-size:15px; }
    .sec-title svg,.with-player #deckVolume { display:none; }
    .deck-key.row-inline { flex-direction:column; height:60px; }
    .mode-row,.slider-row,.pomo-row,.ask-card { flex-wrap:wrap; }
    .mode-label,.slider-label { min-width:0; }
    .metric-val { font-size:14px; }
    .widget-sheet { padding:16px; }
    .ws-input,.icon-btn { min-width:0; }
    .ticker-time { display:none; }
    .ws-grid { grid-template-columns:repeat(2,minmax(0,1fr)); }
  }
  .desk-boot-veil {
    position:fixed; inset:0; z-index:90; display:grid; place-items:center;
    background:#07080b; transition:opacity .48s cubic-bezier(.16,1,.3,1);
    cursor:pointer; user-select:none;
  }
  .desk-boot-veil.fade { opacity:0; pointer-events:none; }
  .desk-boot-line {
    position:absolute; left:10%; right:10%; top:50%; height:1.5px;
    background:linear-gradient(90deg,transparent,#63b8a6,#fff5df 50%,#d9a86c,transparent);
    transform:scaleX(.02); transition:transform .52s cubic-bezier(.16,1,.3,1), opacity .35s ease;
    box-shadow:0 0 22px 2px rgba(217,168,108,.55);
  }
  .desk-boot-veil.step1 .desk-boot-line { transform:scaleX(1); }
  .desk-boot-veil.step2 .desk-boot-line { opacity:.18; }
  .desk-boot-core {
    position:relative; z-index:2; text-align:center; opacity:0;
    transform:scale(.88); transition:opacity .5s ease, transform .6s cubic-bezier(.16,1,.3,1);
  }
  .desk-boot-veil.step2 .desk-boot-core { opacity:1; transform:scale(1); }
  .desk-boot-title { font-size:20px; letter-spacing:.36em; text-indent:.36em; color:#f7efe0; font-weight:600; margin-top:10px; }
  .desk-boot-sub { font-size:11px; letter-spacing:.22em; color:#d9a86c; opacity:.75; margin-top:6px; font-family:ui-monospace,Menlo,Consolas,monospace; }
  @media (prefers-reduced-motion:reduce) {
    *,*::after,*::before { transition:none!important; animation:none!important; }
  }
</style>
</head>
<body>
  ${bootPrefs.bootAnimEnabled ? `<div id="deskBootVeil" class="desk-boot-veil" title="点击跳过开机仪式">
    <div class="desk-boot-line" style="background:linear-gradient(90deg,transparent,${bootColors.b},#fff5df 50%,${bootColors.a},transparent);box-shadow:0 0 22px 2px ${bootColors.a}88"></div>
    <div class="desk-boot-core">
      <svg width="64" height="64" viewBox="0 0 80 80" fill="none" aria-hidden="true">
        <circle cx="40" cy="40" r="34" stroke="${bootColors.a}" stroke-opacity=".42" stroke-width="1"/>
        <circle cx="40" cy="40" r="24" stroke="${bootColors.b}" stroke-opacity=".48" stroke-width="1" stroke-dasharray="14 8"/>
        <path d="M40 18 C42 33 47 38 62 40 C47 42 42 47 40 62 C38 47 33 42 18 40 C33 38 38 33 40 18 Z" fill="#F6E6C5"/>
      </svg>
      <div class="desk-boot-title">PARTITA</div>
      <div id="deskBootClock" class="desk-boot-sub" style="color:${bootColors.a}">INSTRUMENT DECK · SYNCING</div>
    </div>
  </div>
  <script>
    (function(){
      var v=document.getElementById("deskBootVeil");
      if(!v) return;
      if(sessionStorage.getItem("partita_desk_boot_seen")==="1" || (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)){
        v.remove();
        return;
      }
      // 独立前置硬兜底：即便下方主脚本报错，点击或 3.2s 后也必然自动撤幕，绝不黑屏卡死
      var kill=function(){ try{ var el=document.getElementById("deskBootVeil"); if(el){ el.classList.add("fade"); setTimeout(function(){ try{ el.remove(); }catch(e){} }, 420); } }catch(e){} };
      v.addEventListener("click", kill, { once: true });
      setTimeout(kill, 3200);
    })();
  </script>` : ""}
  <div id="shell" class="desk-shell">
    <header class="topbar">
      <span class="brand-tag"><svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M4 17v5m6-12v17M16 5v19m6-16v11m6-7v3" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg>Partita</span>
      <div class="status-left">
        <span id="connDot" class="dot"></span>
        <span id="seatLabel" class="status-label">连接中…</span>
        <span id="statusMeta" class="status-meta"></span>
      </div>
      <div class="header-time"><span id="deskDay"></span><span id="deskTime"></span></div>
      <div class="top-actions">
        <button id="btnWidgets" class="icon-btn" title="自定义主视图与暗屏组件">
          <svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
          <span>组件</span>
        </button>
        <button id="btnDrift" class="icon-btn on" title="AMOLED 防烧屏微位移">
          <svg viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M8 7l4-4 4 4M8 17l4 4 4-4"/></svg>
          <span>防烧屏</span>
        </button>
        <button id="btnDim" class="icon-btn" title="切换极暗时钟屏保">
          <svg viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>
          <span>暗屏</span>
        </button>
        <button id="btnBlackout" class="icon-btn" title="AMOLED 纯黑熄屏（轻点唤醒）">
          <svg viewBox="0 0 24 24"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>
          <span>熄屏</span>
        </button>
        <button id="btnTheme" class="icon-btn" title="切换黑夜/白天模式">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
          <span id="themeTxt">白天</span>
        </button>
        <button id="btnFull" class="icon-btn" title="全屏常亮">
          <svg viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
          <span>全屏</span>
        </button>
      </div>
    </header>

    <main class="main-grid">
      <aside class="pet-rail" aria-label="桌宠侧边导航">
        <div id="railAvatarWrap" class="rail-avatar-wrap" title="当前桌宠">
          <svg viewBox="0 0 28 28"><path d="M3 16Q2 11 4 4l7 4q3-1 6 0l7-4q2 7 1 12c0 11-22 11-22 0Z"/><path d="M9 13v2m10-2v2m-7 2q2 3 4 0"/></svg>
          <img id="railAvatarImg" class="rail-avatar-img" data-pet-img="rail" alt="桌宠头像" />
        </div>
        <nav class="rail-nav">
          <button class="rail-btn" data-pick-hero="clock" title="极简时钟">
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
          </button>
          <button class="rail-btn" data-pick-hero="life" title="暖心生活卡">
            <svg viewBox="0 0 24 24"><path d="M12 3l1.9 4.6L19 9.5l-4 3.4 1.2 5.1L12 15.3 7.8 18 9 12.9l-4-3.4 5.1-1.9L12 3z"/></svg>
          </button>
          <button class="rail-btn" data-pick-hero="now_playing" title="正在播放">
            <svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
          </button>
          <button class="rail-btn" data-pick-hero="pomodoro" title="专注番茄钟">
            <svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9 2h6"/></svg>
          </button>
          <button class="rail-btn" data-pick-hero="countdown" title="日程倒计时">
            <svg viewBox="0 0 24 24"><path d="M5 22h14M5 2h14M17 22v-4.2a2 2 0 0 0-.6-1.4L12 12l-4.4 4.4a2 2 0 0 0-.6 1.4V22M7 2v4.2a2 2 0 0 0 .6 1.4L12 12l4.4-4.4a2 2 0 0 0 .6-1.4V2"/></svg>
          </button>
        </nav>
        <div class="rail-foot">
          <button id="railWidgetsBtn" class="rail-btn" title="更多组件与屏保">
            <svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
          </button>
        </div>
      </aside>
      <div class="col-left">
        <div id="heroSlot">
          <section class="clock-hero">
            <div class="clock-time">
              <span id="clockH">--</span><span class="clock-colon">:</span><span id="clockM">--</span>
              <span id="clockS" class="clock-sec">--</span>
            </div>
            <div class="clock-side">
              <div id="clockDate" class="clock-date">--</div>
              <div id="clockTelem" class="clock-telem"></div>
            </div>
          </section>
        </div>

        <div id="pinnedSlot" style="display:none"></div>
        <div id="askSlot" style="display:none"></div>
        <div id="careSlot" style="display:none"></div>

        <section class="section-box grow">
          <div class="sec-head">
            <span class="sec-title">
              <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>
              待办清单
            </span>
            <span id="todoCount" class="sec-count">0 条</span>
          </div>
          <div id="todoList" class="scroll-list">
            <div class="empty-hint">等待同步电脑待办…</div>
          </div>
        </section>
      </div>

      <div class="col-right">
        <section class="section-box grow">
          <div class="sec-head">
            <span class="sec-title">
              <svg viewBox="0 0 24 24"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
              桌面设备
            </span>
            <span id="devCount" class="sec-count">0 台</span>
          </div>
          <div id="devList" class="scroll-list">
            <div class="empty-hint">正在读取已接管设备…</div>
          </div>
        </section>

        <section class="section-box deck-panel">
          <div class="sec-head" style="margin-bottom:4px">
            <span class="sec-title">
              <svg viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="18" x2="12" y2="21"/></svg>
              电脑控制
            </span>
            <span id="deckVolume" class="sec-count">音量</span>
          </div>
          <div class="deck-row media">
            <button class="deck-key" data-pc-act="media_prev" title="上一首">
              <svg viewBox="0 0 24 24"><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" y1="19" x2="5" y2="5"/></svg>
            </button>
            <button class="deck-key" data-pc-act="media_play_pause" title="播放 / 暂停">
              <svg viewBox="0 0 24 24"><polygon points="6 4 14 12 6 20 6 4"/><line x1="17" y1="5" x2="17" y2="19"/><line x1="21" y1="5" x2="21" y2="19"/></svg>
            </button>
            <button class="deck-key" data-pc-act="media_next" title="下一首">
              <svg viewBox="0 0 24 24"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>
            </button>
            <button class="deck-key" data-pc-act="vol_mute" title="静音">
              <svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>
            </button>
            <button class="deck-key" data-pc-act="vol_down" title="音量 -">
              <svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="16" y1="12" x2="22" y2="12"/></svg>
            </button>
            <button class="deck-key" data-pc-act="vol_up" title="音量 +">
              <svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="19" y1="9" x2="19" y2="15"/><line x1="16" y1="12" x2="22" y2="12"/></svg>
            </button>
          </div>
          <div class="deck-row quick">
            <button class="deck-key row-inline" data-pc-act="pet_look_screen">
              <svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
              <span>看主屏</span>
            </button>
            <button id="btnPrivacyDeck" class="deck-key row-inline" data-pc-act="toggle_privacy">
              <svg viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
              <span id="txtPrivacyDeck">隐私</span>
            </button>
            <button class="deck-key row-inline" data-pc-act="show_desktop">
              <svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="15" x2="21" y2="15"/></svg>
              <span>桌面</span>
            </button>
            <button id="btnLockDeck" class="deck-key row-inline" data-pc-act="lock_pc">
              <svg viewBox="0 0 24 24"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/></svg>
              <span id="txtLockDeck">锁屏</span>
            </button>
          </div>
        </section>
      </div>
    </main>

    <footer class="ticker-bar">
      <span class="ticker-ic" aria-hidden="true">
        <svg viewBox="0 0 28 28"><path d="M3 16Q2 11 4 4l7 4q3-1 6 0l7-4q2 7 1 12c0 11-22 11-22 0Z"/><path d="M9 13v2m10-2v2m-7 2q2 3 4 0"/></svg>
      </span>
      <div id="tickerText" class="ticker-text">Partita 副屏已就绪</div>
      <img id="tickerSticker" class="ticker-sticker" style="display:none" alt="" />
      <span id="tickerTime" class="ticker-time"></span>
    </footer>
  </div>

  <!-- 离座 / 入睡 / 控制台打开时的极暗 AMOLED 屏保（支持时钟 / 微光短句 / 倒计时 / 纯黑） -->
  <div id="ambientOverlay" class="ambient-overlay">
    <div id="ambientBox" class="ambient-clock-box">
      <div id="ambientClockView">
        <div id="ambientTime" class="ambient-time">--:--</div>
        <div id="ambientSub" class="ambient-sub">轻点屏幕唤醒</div>
      </div>
      <div id="ambientWhisperView" style="display:none">
        <div class="ambient-whisper-dot"></div>
        <div id="ambientWhisperText" class="ambient-whisper-text">夜深了，桌面替你亮着一盏微光</div>
        <div id="ambientWhisperSub" class="ambient-sub">PARTITA · 轻点唤醒</div>
      </div>
      <div id="ambientCountdownView" style="display:none">
        <div id="ambientCdVal" class="ambient-cd-val">--</div>
        <div id="ambientCdTitle" class="ambient-cd-title">暂无紧迫日程</div>
        <div id="ambientCdSub" class="ambient-sub">轻点屏幕唤醒</div>
      </div>
    </div>
  </div>

  <!-- 自定义副屏组件抽屉 -->
  <div id="widgetModal" class="widget-modal">
    <div class="widget-sheet">
      <div class="ws-head">
        <span class="ws-title">自定义副屏组件</span>
        <button id="btnCloseWidget" class="btn-pill">完成</button>
      </div>
      <div>
        <label id="pointerOpt" hidden>
          <input id="returnPointer" type="checkbox"/> 触控后鼠标回主屏
          <span id="pointerInfo"></span>
        </label>
        <div class="ws-sec-lb">主视图</div>
        <div id="heroWidgetGrid" class="ws-grid"></div>
      </div>
      <div>
        <div class="ws-sec-lb">暗屏 / 屏保样式（默认极暗时钟）</div>
        <div id="ambientWidgetGrid" class="ws-grid"></div>
      </div>
      <div>
        <div class="ws-sec-lb">微光短句 / 相框座右铭（留空则自动用桌宠最新悄悄话）</div>
        <div class="ws-input-row">
          <input id="quoteInput" class="ws-input" maxlength="80" placeholder="例如：慢慢来，一切都来得及…" />
          <button id="btnSaveQuote" class="btn-pill primary">保存</button>
        </div>
      </div>
      <div>
        <div class="ws-sec-lb">桌搭相框图片（仅存本地平板，自动压成暗夜适配图）</div>
        <div class="ws-input-row">
          <input id="photoFileInput" type="file" accept="image/*" style="display:none" />
          <button id="btnPickPhoto" class="btn-pill">选择图片</button>
          <button id="btnClearPhoto" class="btn-pill">清除图片</button>
        </div>
      </div>
    </div>
  </div>

  <!-- 局域网未配对口令提示 -->
  <div id="authGate" class="auth-gate">
    <div class="auth-card">
      <h2>需要配对桌面副屏</h2>
      <p>请在电脑控制台「连接 → 桌面副屏」扫码打开，或把页面上的 64 位配对口令粘贴在下方（仅需一次）。</p>
      <input id="tokenInput" class="auth-input" placeholder="粘贴 desk-token…" />
      <button id="tokenSave" class="btn-pill primary" style="width:100%">保存并进入副屏</button>
    </div>
  </div>

  <div id="qrOverlay" class="qr-overlay" aria-live="polite">
    <div class="qr-card">
      <div class="qr-badge">PARTITA · 设备扫码接入</div>
      <h2 id="qrTitle" class="qr-title">扫码授权</h2>
      <p id="qrSub" class="qr-sub">用对应手机 App 扫一扫确认授权，扫完跟桌宠说「扫好了」会自动关闭。</p>
      <div class="qr-frame"><img id="qrImg" class="qr-img" src="" alt="授权二维码" /></div>
      <div class="qr-actions">
        <button id="btnQrDone" class="btn-pill primary">✅ 我已扫完并确认</button>
        <button id="btnQrDismiss" class="btn-pill">收起</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast"></div>

<script>
(function () {
  const QS = new URLSearchParams(location.search);
  const PAGE_UI_REV = ${JSON.stringify(DESK_UI_REV)};
  const TOKEN_KEY = "partita_desk_token_v1";
  const THEME_KEY = "partita_desk_theme_v1";
  const DRIFT_KEY = "partita_desk_drift_v1";
  const PHOTO_KEY = "partita_desk_photo_v1";
  const POMO_KEY = "partita_desk_pomo_v1";

  if (QS.get("token")) {
    localStorage.setItem(TOKEN_KEY, QS.get("token").trim());
    try { history.replaceState(null, "", "/desk"); } catch {}
  }
  function getToken() { return localStorage.getItem(TOKEN_KEY) || ""; }

  if (location.hostname === "127.0.0.1" && QS.get("display") === "1") {
    const toggle = document.getElementById("returnPointer");
    const info = document.getElementById("pointerInfo");
    document.getElementById("pointerOpt").hidden = false;
    const key = "partita_desk_return_pointer";
    toggle.checked = localStorage.getItem(key) !== "0";
    let timer, lastInput = "";
    function signal(kind) {
      return fetch("/api/desk/pointer", { method:"POST", headers:{ "X-Desk-Pointer":kind } })
        .then(r => r.ok ? r.json() : null).catch(() => null);
    }
    async function start(retry = true) {
      clearTimeout(timer);
      if (!toggle.checked) { info.textContent = ""; await signal("off"); return; }
      const state = await signal("ready");
      if (!toggle.checked) return;
      info.textContent = state?.ready ? lastInput || "仅手指和触控笔" : retry ? "正在连接" : "暂不可用，稍后重试";
      timer = setTimeout(() => start(false), !state?.ready && retry ? 3000 : 30000);
    }
    toggle.addEventListener("change", () => {
      localStorage.setItem(key, toggle.checked ? "1" : "0");
      start();
    });
    document.addEventListener("pointerup", e => {
      if (!toggle.checked || !e.isTrusted || !e.isPrimary || e.target.closest("#pointerOpt")) return;
      if (e.pointerType === "touch" || e.pointerType === "pen") {
        lastInput = e.pointerType === "touch" ? "上次输入为手指触控" : "上次输入为触控笔";
        void signal(e.pointerType);
      } else lastInput = "上次输入为鼠标，不回位";
      info.textContent = lastInput;
    }, true);
    start();
  }

  const $ = (id) => document.getElementById(id);
  let manualDim = false;
  let manualBlackout = false;
  let manualDimAt = 0;
  let manualWakeUntil = 0;
  let autoDimActive = false;
  let awayDimActive = false;
  let lastControlKey = "";
  let activeHeroWidget = "clock";
  let activeAmbientWidget = "clock";
  let activeCustomQuote = "";
  let customPhotoData = localStorage.getItem(PHOTO_KEY) || "";
  let pomo = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(POMO_KEY) || "null");
      if (saved && typeof saved.durSec === "number") return saved;
    } catch {}
    return { durSec: 1500, remSec: 1500, running: false, endAt: 0 };
  })();
  function savePomo() { try { localStorage.setItem(POMO_KEY, JSON.stringify(pomo)); } catch {} }
  function pomoRemaining() {
    if (!pomo.running) return Math.max(0, pomo.remSec);
    const left = Math.max(0, Math.round((pomo.endAt - Date.now()) / 1000));
    if (left === 0 && pomo.running) {
      pomo.running = false;
      pomo.remSec = 0;
      savePomo();
      showToast("本轮专注计时已完成");
    }
    return left;
  }
  function fmtMmSs(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  }
  function fmtCountdown(ms) {
    const abs = Math.max(0, Math.floor(ms / 1000));
    const d = Math.floor(abs / 86400);
    const h = Math.floor((abs % 86400) / 3600);
    const m = Math.floor((abs % 3600) / 60);
    const s = abs % 60;
    if (d > 0) return d + "天 " + h + "时";
    if (h > 0) return h + "h " + String(m).padStart(2, "0") + "m";
    return m + "m " + String(s).padStart(2, "0") + "s";
  }
  function nextTimedTodo() {
    const list = (latestSnap && latestSnap.todos) || [];
    const now = Date.now();
    return list.find((t) => t.dueAt && !isNaN(Date.parse(t.dueAt)) && Date.parse(t.dueAt) >= now - 15 * 60000) || list.find((t) => t.dueAt) || null;
  }
  let driftOn = localStorage.getItem(DRIFT_KEY) !== "0";
  let driftIdx = 0;
  let wakeLock = null;
  let sliderDragging = false;
  let lastTodoHtml = "", lastDevHtml = "";
  let careIdx = 0;
  let lastCareSig = "";
  let latestSnap = null;
  let pollTimer = null;
  let mediaOptimisticUntil = 0;
  let mediaOptimisticStatus = "";
  let heroOptimisticUntil = 0;
  let heroOptimisticVal = "";
  let ambientOptimisticUntil = 0;
  let ambientOptimisticVal = "";
  let uiReloadScheduled = false;

  function petAvatarUrl(pose) {
    const av = latestSnap && latestSnap.avatar;
    if (!av || !av.hasImage) return "";
    const tok = getToken();
    return "/api/desk/avatar?pose=" + encodeURIComponent(pose || "idle") +
      "&v=" + encodeURIComponent(av.versionHash || "1") +
      (tok ? "&token=" + encodeURIComponent(tok) : "");
  }

  function syncRailNav() {
    document.querySelectorAll(".rail-btn[data-pick-hero]").forEach((btn) => {
      btn.classList.toggle("on", btn.getAttribute("data-pick-hero") === activeHeroWidget);
    });
  }

  let avatarRetryTimer = null;
  function bindPetAvatarImg(el) {
    if (!el || el._petAvatarBound) return;
    el._petAvatarBound = true;
    el.addEventListener("load", () => {
      if (el.naturalWidth > 0) {
        el.removeAttribute("data-failed-src");
        el.removeAttribute("data-retry-count");
        const wrap = el.closest(".rail-avatar-wrap");
        if (wrap) wrap.classList.add("has-avatar");
      }
    });
    el.addEventListener("error", () => {
      const failed = el.getAttribute("data-src") || "";
      const tries = Number(el.getAttribute("data-retry-count") || "0") + 1;
      el.removeAttribute("data-src");
      el.setAttribute("data-failed-src", failed);
      el.setAttribute("data-retry-count", String(tries));
      const wrap = el.closest(".rail-avatar-wrap");
      if (wrap) wrap.classList.remove("has-avatar");
      if (tries <= 6 && !document.hidden) {
        if (avatarRetryTimer) clearTimeout(avatarRetryTimer);
        avatarRetryTimer = setTimeout(() => {
          avatarRetryTimer = null;
          syncPetAvatarImages(true);
        }, Math.min(15000, 2000 * tries));
      }
    });
  }

  function syncPetAvatarImages(isRetry) {
    const av = latestSnap && latestSnap.avatar;
    const hasImg = Boolean(av && av.hasImage);
    const baseSrc = hasImg ? petAvatarUrl("idle") : "";
    const isChibi = Boolean(av && av.bodyForm === "chibi");
    const railWrap = $("railAvatarWrap");
    if (railWrap) {
      railWrap.classList.toggle("is-chibi", isChibi);
      railWrap.title = av && av.label ? "当前桌宠 · " + av.label : "当前桌宠";
      if (!hasImg) railWrap.classList.remove("has-avatar");
    }
    document.querySelectorAll("[data-pet-img]").forEach((el) => {
      bindPetAvatarImg(el);
      if (!hasImg || !baseSrc) {
        el.removeAttribute("data-src");
        el.removeAttribute("data-failed-src");
        el.removeAttribute("data-retry-count");
        if (el.getAttribute("src")) el.removeAttribute("src");
        const wrap = el.closest(".rail-avatar-wrap");
        if (wrap) wrap.classList.remove("has-avatar");
        return;
      }
      const curSrc = el.getAttribute("data-src") || "";
      if (curSrc === baseSrc && el.complete && el.naturalWidth > 0) {
        const wrap = el.closest(".rail-avatar-wrap");
        if (wrap) wrap.classList.add("has-avatar");
        return;
      }
      const failedSrc = el.getAttribute("data-failed-src") || "";
      const failedTries = Number(el.getAttribute("data-retry-count") || "0");
      if (!isRetry && failedSrc === baseSrc && failedTries > 6) return;
      if (curSrc !== baseSrc || isRetry || (el.complete && el.naturalWidth === 0)) {
        if (failedSrc !== baseSrc) el.removeAttribute("data-retry-count");
        el.setAttribute("data-src", baseSrc);
        el.src = isRetry ? baseSrc + "&r=" + Date.now() : baseSrc;
      }
    });
  }

  // 日夜主题初始化
  function applyTheme(day) {
    document.documentElement.classList.toggle("day", day);
    $("themeTxt").textContent = day ? "暗夜" : "白天";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", day ? "#ececf4" : "#090a10");
    localStorage.setItem(THEME_KEY, day ? "day" : "dark");
  }
  applyTheme(localStorage.getItem(THEME_KEY) === "day");

  function showToast(msg, undoTodoId) {
    const t = $("toast");
    t.innerHTML = "";
    const span = document.createElement("span");
    span.textContent = msg;
    t.appendChild(span);
    if (undoTodoId) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "撤销";
      btn.style.cssText = "margin-left:10px;padding:3px 10px;border-radius:999px;border:1px solid rgba(217,168,108,0.65);background:rgba(217,168,108,0.22);color:#f5e7cf;font-size:12px;font-weight:600;cursor:pointer;pointer-events:auto;";
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        t.classList.remove("show");
        apiAct({ kind: "todo_reopen", id: undoTodoId });
      });
      t.appendChild(btn);
    }
    t.style.pointerEvents = undoTodoId ? "auto" : "none";
    t.classList.add("show");
    clearTimeout(t._tm);
    t._tm = setTimeout(() => { t.classList.remove("show"); t.style.pointerEvents = "none"; }, undoTodoId ? 5500 : 2000);
  }

  // Wake Lock 常亮保护（老平板浏览器兼容降级）
  async function requestWakeLock() {
    try {
      if ("wakeLock" in navigator && document.visibilityState === "visible") {
        wakeLock = await navigator.wakeLock.request("screen");
      }
    } catch {}
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") requestWakeLock();
  });
  requestWakeLock();

  // 时钟刷新（每秒，严格按大脑应用时区显示，避免系统时区偏差）
  let activeTz = ${JSON.stringify(getAppTimeZone())};
  function tzParts(date, tz) {
    try {
      const parts = new Intl.DateTimeFormat("zh-CN", {
        timeZone: tz,
        month: "numeric",
        day: "numeric",
        weekday: "long",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).formatToParts(date);
      const map = {};
      for (const p of parts) map[p.type] = p.value;
      const h = map.hour === "24" ? "00" : String(map.hour || "00").padStart(2, "0");
      return {
        month: map.month || "--",
        day: map.day || "--",
        weekday: map.weekday || "",
        hour: h,
        minute: String(map.minute || "00").padStart(2, "0"),
        second: String(map.second || "00").padStart(2, "0"),
      };
    } catch {
      const zone = ${JSON.stringify(getAppTimeZone())};
      if (tz !== zone) return tzParts(date, zone);
      return { month: "--", day: "--", weekday: "", hour: "--", minute: "--", second: "--" };
    }
  }
  function setTxt(id, val) {
    const el = $(id);
    if (el && el.textContent !== val) el.textContent = val;
  }
  let lastClockHm = "";
  function tickClock() {
    if (document.hidden || document.body.classList.contains("blackout")) return;
    const dimmed = document.body.classList.contains("dimmed");
    const needSec = !dimmed && (activeHeroWidget === "pomodoro" || activeHeroWidget === "countdown" || activeAmbientWidget === "countdown");
    const p = tzParts(new Date(), activeTz);
    const hm = p.hour + ":" + p.minute;
    // 节能零脏帧：非秒表态只在分钟变化时更新 DOM，彻底消除扩展副屏 60fps/1fps 持续编码发热
    if (hm !== lastClockHm) {
      lastClockHm = hm;
      setTxt("deskTime", hm);
      setTxt("deskDay", p.month + "月" + p.day + "日  " + p.weekday);
      setTxt("clockH", p.hour);
      setTxt("clockM", p.minute);
      setTxt("clockDate", p.month + "月" + p.day + "日 · " + p.weekday);
      setTxt("ambientTime", hm);
      const wShort = fmtWeatherShort(latestSnap && latestSnap.weather, false);
      const subTail = latestSnap && latestSnap.presence && latestSnap.presence.sleeping ? "检测到入睡" : "轻点唤醒";
      setTxt("ambientSub", [p.month + "月" + p.day + "日 " + p.weekday, wShort, subTail].filter(Boolean).join(" · "));
      setTxt("hwMiniTime", hm);
      setTxt("ambientWhisperSub", "PARTITA · " + hm + " · " + subTail);
    }
    if (!dimmed && $("clockS")) setTxt("clockS", "");
    if (activeHeroWidget === "pomodoro") {
      setTxt("pomoClock", fmtMmSs(pomoRemaining()));
    }
    if (needSec && (activeHeroWidget === "countdown" || activeAmbientWidget === "countdown")) {
      const nt = nextTimedTodo();
      if (nt) {
        const diff = Date.parse(nt.dueAt) - Date.now();
        const txt = diff >= 0 ? fmtCountdown(diff) : "已到点";
        setTxt("cdBigVal", txt);
        setTxt("ambientCdVal", txt);
      }
    }
  }
  tickClock();
  setInterval(tickClock, 1000);

  // AMOLED 防烧屏微位移（2.5 分钟 ±4px 循环；隐藏或全黑息屏时完全跳过零 GPU 唤醒）
  const DRIFT_PTS = [[0,0],[3,-2],[4,2],[1,4],[-3,3],[-4,-1],[-2,-4],[2,-3]];
  function stepDrift() {
    if (document.hidden || document.body.classList.contains("blackout")) return;
    if (!driftOn) { $("shell").style.transform = "translate3d(0,0,0)"; return; }
    driftIdx = (driftIdx + 1) % DRIFT_PTS.length;
    const [dx, dy] = DRIFT_PTS[driftIdx];
    $("shell").style.transform = "translate3d(" + dx + "px," + dy + "px,0)";
  }
  setInterval(stepDrift, 150000);

  // 屏保时钟每 55 秒大范围缓慢漂移
  function driftAmbientClock() {
    if (document.hidden || !document.body.classList.contains("dimmed") || document.body.classList.contains("blackout")) return;
    const rx = Math.round((Math.random() - 0.5) * 180);
    const ry = Math.round((Math.random() - 0.5) * 110);
    $("ambientBox").style.transform = "translate3d(" + rx + "px," + ry + "px,0)";
  }
  setInterval(driftAmbientClock, 55000);

  function syncAmbientView() {
    const mode = activeAmbientWidget || "clock";
    if ($("ambientClockView")) $("ambientClockView").style.display = mode === "clock" ? "block" : "none";
    if ($("ambientWhisperView")) $("ambientWhisperView").style.display = mode === "whisper" ? "block" : "none";
    if ($("ambientCountdownView")) $("ambientCountdownView").style.display = mode === "countdown" ? "block" : "none";
    if ($("ambientBox")) $("ambientBox").style.opacity = mode === "blackout" ? "0" : "";
    if (mode === "whisper" && $("ambientWhisperText")) {
      const s = latestSnap || {};
      const festLine = s.todayFestival && s.todayFestival.headline ? s.todayFestival.headline : "";
      const fallback = festLine || s.warmGreeting || s.whisperText || "夜深了，桌面替你亮着一盏微光";
      $("ambientWhisperText").textContent = activeCustomQuote || fallback;
    }
    if (mode === "countdown") {
      const nt = nextTimedTodo();
      if (nt) {
        const diff = Date.parse(nt.dueAt) - Date.now();
        if ($("ambientCdVal")) $("ambientCdVal").textContent = diff >= 0 ? fmtCountdown(diff) : "已到点";
        if ($("ambientCdTitle")) $("ambientCdTitle").textContent = nt.what;
        if ($("ambientCdSub")) $("ambientCdSub").textContent = fmtDue(nt.dueAt) + " · 轻点唤醒";
      } else {
        if ($("ambientCdVal")) $("ambientCdVal").textContent = "已清空";
        if ($("ambientCdTitle")) $("ambientCdTitle").textContent = "暂无紧迫待办";
        if ($("ambientCdSub")) $("ambientCdSub").textContent = "轻点屏幕唤醒";
      }
    }
  }

  function syncDimState() {
    const now = Date.now();
    const shouldBlackout = manualBlackout || (activeAmbientWidget === "blackout" && (manualDim || (autoDimActive && now >= manualWakeUntil)));
    const shouldDim = !shouldBlackout && (manualDim || (autoDimActive && now >= manualWakeUntil));
    document.body.classList.toggle("blackout", shouldBlackout);
    document.body.classList.toggle("dimmed", shouldDim);
    $("btnDim").classList.toggle("on", manualDim && !shouldBlackout);
    if ($("btnBlackout")) $("btnBlackout").classList.toggle("on", shouldBlackout);
    if (shouldDim) syncAmbientView();
  }

  function syncLocalControl(patch) {
    fetch("/api/desk/act", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Desk-Token": getToken() },
      body: JSON.stringify(Object.assign({ kind: "desk_control", localSync: true }, patch)),
    }).catch(() => {});
  }

  $("ambientOverlay").addEventListener("click", () => {
    if (Date.now() - manualDimAt < 600) return;
    manualDim = false;
    manualBlackout = false;
    manualWakeUntil = Date.now() + 45000;
    syncDimState();
    syncLocalControl({ mode: "normal" });
    requestWakeLock();
    fetchSnapshot();
  });

  $("btnDim").addEventListener("click", (e) => {
    e.stopPropagation();
    manualBlackout = false;
    manualDim = !manualDim;
    if (manualDim) {
      manualDimAt = Date.now();
      driftAmbientClock();
    }
    syncDimState();
    syncLocalControl({ mode: manualDim ? "dim" : "normal" });
  });
  if ($("btnBlackout")) {
    $("btnBlackout").addEventListener("click", (e) => {
      e.stopPropagation();
      manualDim = false;
      manualBlackout = true;
      manualDimAt = Date.now();
      syncDimState();
      syncLocalControl({ mode: "blackout" });
    });
  }
  $("btnWidgets").addEventListener("click", () => {
    renderWidgetModal();
    $("widgetModal").classList.add("show");
  });
  if ($("railWidgetsBtn")) {
    $("railWidgetsBtn").addEventListener("click", () => {
      renderWidgetModal();
      $("widgetModal").classList.add("show");
    });
  }
  $("btnCloseWidget").addEventListener("click", () => {
    $("widgetModal").classList.remove("show");
  });
  $("widgetModal").addEventListener("click", (e) => {
    if (e.target === $("widgetModal")) $("widgetModal").classList.remove("show");
  });
  let activeQrFlowId = "";
  function syncQrOverlay(qr) {
    const mask = $("qrOverlay");
    if (!mask) return;
    if (qr && qr.qrDataUrl) {
      activeQrFlowId = qr.flowId || "";
      $("qrTitle").textContent = qr.title || "扫码授权";
      $("qrSub").textContent = qr.subtitle || "用手机 App 扫一扫确认授权，扫完说「扫好了」自动关闭。";
      if ($("qrImg").getAttribute("src") !== qr.qrDataUrl) {
        $("qrImg").setAttribute("src", qr.qrDataUrl);
      }
      mask.classList.add("show");
    } else {
      activeQrFlowId = "";
      mask.classList.remove("show");
    }
  }
  if ($("btnQrDone")) {
    $("btnQrDone").addEventListener("click", () => {
      if (!activeQrFlowId) return;
      apiAct({ kind: "integration_qr_done", flowId: activeQrFlowId });
    });
  }
  if ($("btnQrDismiss")) {
    $("btnQrDismiss").addEventListener("click", () => {
      const fid = activeQrFlowId;
      syncQrOverlay(null);
      apiAct({ kind: "integration_qr_dismiss", flowId: fid });
    });
  }

  $("btnSaveQuote").addEventListener("click", () => {
    const val = ($("quoteInput").value || "").trim().slice(0, 80);
    activeCustomQuote = val;
    apiAct({ kind: "desk_control", customQuote: val });
    syncAmbientView();
    renderHeroWidget();
  });
  $("btnPickPhoto").addEventListener("click", () => $("photoFileInput").click());
  $("btnClearPhoto").addEventListener("click", () => {
    customPhotoData = "";
    localStorage.removeItem(PHOTO_KEY);
    renderHeroWidget();
    showToast("已清除相框图片");
  });
  $("photoFileInput").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 960;
        const scale = Math.min(1, maxW / img.width);
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.width * scale);
        cv.height = Math.round(img.height * scale);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        customPhotoData = cv.toDataURL("image/jpeg", 0.82);
        try { localStorage.setItem(PHOTO_KEY, customPhotoData); } catch {}
        renderHeroWidget();
        showToast("已更新桌搭相框图片");
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  function renderWidgetModal() {
    const heroList = (latestSnap && latestSnap.catalog && latestSnap.catalog.hero) || [
      { id: "clock", label: "极简时钟", sub: "大字时间与遥测" },
      { id: "life", label: "暖心生活卡", sub: "问候、节气与生活关怀" },
      { id: "now_playing", label: "正在播放", sub: "实时媒体与切歌" },
      { id: "countdown", label: "下一件倒计时", sub: "紧迫待办倒数" },
      { id: "pomodoro", label: "专注番茄钟", sub: "25/45m 计时器" },
      { id: "pet", label: "桌宠陪伴卡", sub: "心情精力与念头" },
      { id: "biometrics", label: "体征环境仪", sub: "心率腕温与照度" },
      { id: "photo", label: "桌搭相框", sub: "自定义图与短句" },
    ];
    const ambList = (latestSnap && latestSnap.catalog && latestSnap.catalog.ambient) || [
      { id: "clock", label: "极暗时钟", sub: "默认防烧屏大时钟" },
      { id: "whisper", label: "微光短句", sub: "桌宠悄悄话或座右铭" },
      { id: "countdown", label: "极暗倒计时", sub: "下个日程一眼看清" },
      { id: "blackout", label: "纯黑熄屏", sub: "AMOLED 物理全灭" },
    ];
    $("heroWidgetGrid").innerHTML = heroList.map((w) =>
      '<button class="ws-opt ' + (w.id === activeHeroWidget ? "on" : "") + '" data-pick-hero="' + esc(w.id) + '">' +
      '<div class="ws-opt-name">' + esc(w.label) + '</div><div class="ws-opt-sub">' + esc(w.sub) + '</div></button>'
    ).join("");
    $("ambientWidgetGrid").innerHTML = ambList.map((w) =>
      '<button class="ws-opt ' + (w.id === activeAmbientWidget ? "on" : "") + '" data-pick-ambient="' + esc(w.id) + '">' +
      '<div class="ws-opt-name">' + esc(w.label) + '</div><div class="ws-opt-sub">' + esc(w.sub) + '</div></button>'
    ).join("");
    $("quoteInput").value = activeCustomQuote || "";
  }

  function fmtWeatherShort(w, withRange) {
    if (!w || typeof w.tempC !== "number") return "";
    const base = (w.label ? w.label + " " : "") + Math.round(w.tempC) + "°C";
    if (withRange && typeof w.lowC === "number" && typeof w.highC === "number") {
      return base + " · " + Math.round(w.lowC) + "°/" + Math.round(w.highC) + "°";
    }
    return base;
  }

  function buildClockTelemsHtml(s, p) {
    const chips = [];
    if (s.todayFestival && s.todayFestival.name) {
      chips.push({ text: "今日 · " + s.todayFestival.name, warm: true });
    }
    const wChip = fmtWeatherShort(s.weather, true);
    if (wChip) chips.push({ text: wChip, warm: false });
    const w = s.weather;
    if (w) {
      const drop = typeof w.highC === "number" && typeof w.tomorrowHighC === "number" ? w.highC - w.tomorrowHighC : 0;
      const tRain = w.tomorrowCode === "rain" || w.tomorrowCode === "storm" || w.tomorrowCode === "snow" || (typeof w.tomorrowRainProbPct === "number" && w.tomorrowRainProbPct >= 55);
      if (tRain || drop >= 6) {
        const parts = [];
        if (tRain) parts.push("明" + (w.tomorrowLabel || "有雨"));
        if (drop >= 6) parts.push("降" + Math.round(drop) + "°C");
        chips.push({ text: parts.join(" · "), warm: true });
      }
    }
    if (s.readyParcelsCount > 0) {
      chips.push({ text: "待取快递 " + s.readyParcelsCount + " 件", warm: true });
    }
    if (typeof p.hrBpm === "number") chips.push({ text: "心率 " + p.hrBpm + " bpm", warm: false });
    if (typeof p.wristTempC === "number") chips.push({ text: "腕温 " + p.wristTempC.toFixed(1) + "°C", warm: false });
    if (typeof p.ambientLux === "number") chips.push({ text: "照度 " + Math.round(p.ambientLux) + " lx", warm: false });
    else if (typeof p.cameraLuma === "number") chips.push({ text: "环境亮度 " + Math.round(p.cameraLuma), warm: false });
    return chips.map((c) => '<span class="telem-chip' + (c.warm ? " warm" : "") + '">' + esc(c.text) + "</span>").join("");
  }

  function collectCareItems(s) {
    const items = [];
    if (!s) return items;
    const prep = s.prepCard;
    if (prep && (prep.urgency === "imminent" || (typeof prep.minutesUntil === "number" && prep.minutesUntil <= 240))) {
      const whenTxt = typeof prep.minutesUntil === "number" && prep.minutesUntil <= 90
        ? (prep.minutesUntil <= 0 ? "即将开始" : prep.minutesUntil + " 分钟后")
        : (prep.dueHm || "今日行程");
      const subParts = [prep.departureHint, prep.weatherAdvice, prep.checklist && prep.checklist[0] ? prep.checklist[0].text : ""].filter(Boolean);
      items.push({
        key: "prep:" + (prep.cardKey || prep.what),
        badge: "行程准备 · " + whenTxt,
        title: prep.what + (prep.venue ? " · " + prep.venue : ""),
        detail: subParts.slice(0, 2).join(" · ") || "已为你核对好出行与准备清单",
        action: null,
        dismiss: null,
      });
    }
    const lifeList = Array.isArray(s.lifeCards) ? s.lifeCards : (s.lifeCare ? [s.lifeCare] : []);
    for (const c of lifeList) {
      if (!c || !c.id) continue;
      const act = c.action && c.action.kind && c.action.kind !== "none" && c.action.kind !== "open_parcels"
        ? { op: c.action.kind, id: c.action.targetId || c.id, label: c.action.label }
        : null;
      items.push({
        key: "life:" + c.id,
        badge: c.badge || "生活关怀",
        title: c.title || "",
        detail: c.detail || "",
        action: act,
        dismiss: { id: c.id, domain: c.domain || "" },
      });
    }
    const ct = s.continuity;
    if (ct && (ct.mode === "returning_home" || ct.mode === "desk_copilot")) {
      items.push({
        key: "ct:" + ct.mode,
        badge: ct.modeLabel || "空间连续性",
        title: ct.headline || "",
        detail: ct.subline || "",
        action: null,
        dismiss: null,
      });
    }
    return items;
  }

  function renderCareSpotlight(s) {
    const slot = $("careSlot");
    if (!slot) return;
    const items = collectCareItems(s);
    if (!items.length) {
      slot.style.display = "none";
      slot.innerHTML = "";
      lastCareSig = "";
      return;
    }
    if (careIdx >= items.length) careIdx = 0;
    if (careIdx < 0) careIdx = items.length - 1;
    const cur = items[careIdx];
    const sig = cur.key + "|" + careIdx + "/" + items.length + "|" + cur.title + "|" + cur.detail;
    if (sig === lastCareSig && slot.style.display === "block") return;
    lastCareSig = sig;
    slot.style.display = "block";
    const pagerHtml = items.length > 1
      ? '<span class="care-pager">' +
        '<button class="care-nav" data-care-step="-1" title="上一条">‹</button>' +
        '<span>' + (careIdx + 1) + "/" + items.length + '</span>' +
        '<button class="care-nav" data-care-step="1" title="下一条">›</button></span>'
      : "";
    const actHtml = cur.action
      ? '<button class="btn-pill sm primary" data-life-act="' + esc(cur.action.op) + '" data-life-id="' + esc(cur.action.id) + '">' + esc(cur.action.label) + "</button>"
      : "";
    const dismissHtml = cur.dismiss
      ? '<button class="btn-pill sm" data-life-dismiss="' + esc(cur.dismiss.id) + '" data-life-domain="' + esc(cur.dismiss.domain) + '">知道了</button>'
      : "";
    slot.innerHTML =
      '<div class="care-card">' +
      '<div class="care-top"><div class="care-left"><span class="care-badge">' + esc(cur.badge) + '</span>' + pagerHtml + '</div>' +
      (actHtml || dismissHtml ? '<div class="care-acts">' + actHtml + dismissHtml + '</div>' : '') +
      '</div>' +
      '<div class="care-body"><div class="care-copy">' +
      '<div class="care-title">' + esc(cur.title) + '</div>' +
      (cur.detail ? '<div class="care-detail">' + esc(cur.detail) + '</div>' : '') +
      '</div></div></div>';
  }

  function renderHeroWidget() {
    const slot = $("heroSlot");
    if (!slot) return;
    const s = latestSnap || {};
    const p = s.presence || {};
    const nowP = tzParts(new Date(), activeTz);
    const hm = nowP.hour + ":" + nowP.minute;

    document.body.classList.toggle("with-player", activeHeroWidget === "now_playing");
    syncRailNav();
    if (activeHeroWidget === "clock") {
      const festTag = s.todayFestival && s.todayFestival.name ? " · " + s.todayFestival.name : "";
      slot.innerHTML =
        '<section class="clock-hero"><div class="clock-time">' +
        '<span id="clockH">' + nowP.hour + '</span><span class="clock-colon">:</span><span id="clockM">' + nowP.minute + '</span>' +
        '<span id="clockS" class="clock-sec">' + nowP.second + '</span></div>' +
        '<div class="clock-side"><div id="clockDate" class="clock-date">' + nowP.month + "月" + nowP.day + "日 · " + nowP.weekday + esc(festTag) + '</div>' +
        '<div id="clockTelem" class="clock-telem">' + buildClockTelemsHtml(s, p) + '</div></div></section>';
      return;
    }

    if (activeHeroWidget === "life") {
      const greeting = s.warmGreeting || "就在桌边陪着你";
      const fest = s.todayFestival;
      const wShort = fmtWeatherShort(s.weather, true);
      const tags = [];
      if (fest && Array.isArray(fest.foodSuggestions)) {
        for (const f of fest.foodSuggestions.slice(0, 3)) tags.push(f);
      } else if (wShort) {
        tags.push(wShort);
      }
      if (s.readyParcelsCount > 0) tags.push("待取快递 " + s.readyParcelsCount + " 件");
      const subLine = (s.lifeCare && s.lifeCare.detail) || (fest && fest.ritualTip) || "按自己的节奏慢慢来，有急事我会提醒你";
      const petName = (s.avatar && s.avatar.label) || "PARTITA";
      slot.innerHTML =
        '<section class="hero-widget"><div class="hw-top">' +
        '<span class="hw-badge">' + esc(petName) + ' · ' + esc(fest ? "今日 " + fest.name : "暖心生活卡") + (wShort ? " · " + esc(wShort) : "") + '</span>' +
        '<span id="hwMiniTime" class="hw-time-mini" style="display:inline">' + hm + '</span></div>' +
        '<div class="life-hero-greeting">' + esc(greeting) + '</div>' +
        '<div class="np-sub">' + esc(subLine) + '</div>' +
        (tags.length ? '<div class="life-hero-tags">' + tags.map((t) => '<span class="telem-chip warm">' + esc(t) + '</span>').join("") + '</div>' : '') +
        '</section>';
      return;
    }

    if (activeHeroWidget === "now_playing") {
      const np = s.nowPlaying || { status: "stopped", title: "", artist: "", app: "" };
      const isPlaying = np.status === "playing";
      const hasTrack = Boolean(np.title);
      const srcLabel = np.app || "电脑媒体";
      if (!$("musicCard")) {
        slot.innerHTML =
          '<section id="musicCard" class="music-card">' +
          '<div class="music-main">' +
          '<div class="now-source"><span class="eq-bars"><i></i><i></i><i></i></span><span id="sourceName"></span></div>' +
          '<div id="trackName"></div><div id="trackBy"></div>' +
          '<div class="np-ctrls">' +
          '<button class="np-btn" data-pc-act="media_prev" title="上一首"><svg viewBox="0 0 24 24"><path d="M5 5v14M20 5 9 12l11 7Z"/></svg></button>' +
          '<button id="playDisc" class="np-btn primary" data-pc-act="media_play_pause" title="播放"><svg viewBox="0 0 24 24"><path class="play" d="M7 4 20 12 7 20Z"/><path class="pause" d="M8 5v14M16 5v14"/></svg></button>' +
          '<button class="np-btn" data-pc-act="media_next" title="下一首"><svg viewBox="0 0 24 24"><path d="M19 5v14M4 5l11 7-11 7Z"/></svg></button>' +
          '</div></div>' +
          '<div id="musicArt" class="music-art">' +
          '<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>' +
          '<img id="musicCoverImg" alt="专辑封面" />' +
          '</div></section>';
      }
      $("musicCard").classList.toggle("playing", isPlaying);
      slot.querySelector(".eq-bars").classList.toggle("playing", isPlaying);
      $("playDisc").title = isPlaying ? "暂停" : "播放";
      $("sourceName").textContent = srcLabel + (isPlaying ? "  ·  正在播放" : hasTrack ? "  ·  已暂停" : "");
      $("trackName").textContent = np.title || (isPlaying ? "正在播放" : "暂无播放");
      $("trackBy").textContent = [np.artist,np.album].filter(Boolean).join("  ·  ") || (hasTrack ? "" : "在电脑上播放后自动同步");
      const artBox = $("musicArt");
      const coverImg = $("musicCoverImg");
      if (artBox && coverImg) {
        const ak = np.artKey || "";
        if (ak) {
          const tok = getToken();
          const nextArtUrl = "/api/desk/media-art?k=" + encodeURIComponent(ak) + (tok ? "&token=" + encodeURIComponent(tok) : "");
          if (coverImg.getAttribute("data-art-key") !== ak) {
            coverImg.setAttribute("data-art-key", ak);
            coverImg.src = nextArtUrl;
          }
          artBox.classList.add("has-cover");
        } else {
          coverImg.removeAttribute("data-art-key");
          artBox.classList.remove("has-cover");
        }
      }
      return;
    }

    if (activeHeroWidget === "countdown") {
      const nt = nextTimedTodo();
      const diff = nt ? Date.parse(nt.dueAt) - Date.now() : 0;
      slot.innerHTML =
        '<section class="hero-widget"><div class="hw-top">' +
        '<span class="hw-badge">下一件日程倒计时</span>' +
        '<span id="hwMiniTime" class="hw-time-mini">' + (nt ? esc(fmtDue(nt.dueAt)) : hm) + '</span></div>' +
        (nt
          ? '<div class="cd-row"><span id="cdBigVal" class="cd-big">' + (diff >= 0 ? fmtCountdown(diff) : "已到点") + '</span>' +
            '<button class="btn-pill" data-todo-done="' + nt.id + '">标为完成</button></div>' +
            '<div class="cd-title">' + esc(nt.what) + '</div>'
          : '<div class="cd-big" style="font-size:24px">今日日程已清空</div><div class="np-sub">没有紧迫的定时待办，放松一下</div>') +
        '</section>';
      return;
    }

    if (activeHeroWidget === "pomodoro") {
      const actMap = { focus: "专注中", game: "游戏中", meeting: "开会", class: "上课", relax: "放松", sleep: "休眠", idle: "待机" };
      slot.innerHTML =
        '<section class="hero-widget"><div class="hw-top">' +
        '<span class="hw-badge">专注番茄钟 · ' + esc(actMap[p.activity] || "待机") + '</span>' +
        '<span id="hwMiniTime" class="hw-time-mini">' + hm + '</span></div>' +
        '<div class="pomo-row"><span id="pomoClock" class="pomo-time">' + fmtMmSs(pomoRemaining()) + '</span>' +
        '<div class="pomo-btns">' +
        '<button class="btn-pill primary" data-pomo="toggle">' + (pomo.running ? "暂停" : "开始") + '</button>' +
        '<button class="btn-pill" data-pomo="reset">重置</button>' +
        '<button class="btn-pill" data-pomo="15">15m</button>' +
        '<button class="btn-pill" data-pomo="25">25m</button>' +
        '<button class="btn-pill" data-pomo="45">45m</button>' +
        '</div></div></section>';
      return;
    }

    if (activeHeroWidget === "pet") {
      const energyPct = typeof p.energy === "number" ? Math.round(p.energy * 100) : 50;
      const moodTxt = typeof p.mood === "number" ? (p.mood > 0.2 ? "心情不错" : p.mood < -0.2 ? "有点低落" : "平稳安静") : "在线";
      const line = (s.whisperText) || (s.petTicker && s.petTicker.text) || s.warmGreeting || "就在旁边陪着你";
      const petName = (s.avatar && s.avatar.label) || "PARTITA";
      slot.innerHTML =
        '<section class="hero-widget"><div class="hw-top">' +
        '<span class="hw-badge">' + esc(petName) + ' · ' + moodTxt + ' · 精力 ' + energyPct + '%</span>' +
        '<span id="hwMiniTime" class="hw-time-mini" style="display:inline">' + hm + '</span></div>' +
        '<div class="pet-card-row"><div style="flex:1;min-width:0"><div class="np-title" style="font-size:15px">' + esc(line) + '</div>' +
        '<div class="pet-energy-bar"><div class="pet-energy-fill" style="width:' + energyPct + '%"></div></div></div>' +
        '<button class="btn-pill sm" data-pc-act="pet_look_screen">看主屏</button></div></section>';
      return;
    }

    if (activeHeroWidget === "biometrics") {
      const hr = typeof p.hrBpm === "number" ? p.hrBpm + " bpm" : "--";
      const temp = typeof p.wristTempC === "number" ? p.wristTempC.toFixed(1) + "°C" : "--";
      const light = typeof p.ambientLux === "number" ? Math.round(p.ambientLux) + " lx" : (typeof p.cameraLuma === "number" ? "亮度 " + Math.round(p.cameraLuma) : "--");
      const seat = p.seatVerified && p.seatState === "owner" ? "在座" : (p.sleeping ? "入睡" : "待命");
      slot.innerHTML =
        '<section class="hero-widget"><div class="hw-top"><span class="hw-badge">体征与桌面环境仪</span><span id="hwMiniTime" class="hw-time-mini">' + hm + '</span></div>' +
        '<div class="bio-grid">' +
        '<div class="bio-cell"><div class="bio-lb">心率</div><div class="bio-val">' + esc(hr) + '</div></div>' +
        '<div class="bio-cell"><div class="bio-lb">腕温</div><div class="bio-val">' + esc(temp) + '</div></div>' +
        '<div class="bio-cell"><div class="bio-lb">环境光</div><div class="bio-val">' + esc(light) + '</div></div>' +
        '<div class="bio-cell"><div class="bio-lb">状态</div><div class="bio-val">' + esc(seat) + '</div></div>' +
        '</div></section>';
      return;
    }

    if (activeHeroWidget === "photo") {
      const quote = activeCustomQuote || (s.whisperText) || "Partita Desk";
      slot.innerHTML =
        '<section class="photo-hero">' +
        (customPhotoData ? '<img src="' + customPhotoData + '" alt="" />' : '') +
        '<div class="photo-scrim"><div class="photo-quote">' + esc(quote) + '</div>' +
        '<button class="btn-pill" id="btnHeroPickPhoto">' + (customPhotoData ? "换图" : "选图片") + '</button></div></section>';
      if ($("btnHeroPickPhoto")) {
        $("btnHeroPickPhoto").addEventListener("click", () => $("photoFileInput").click());
      }
      return;
    }
  }

  $("btnDrift").classList.toggle("on", driftOn);
  $("btnDrift").addEventListener("click", () => {
    driftOn = !driftOn;
    localStorage.setItem(DRIFT_KEY, driftOn ? "1" : "0");
    $("btnDrift").classList.toggle("on", driftOn);
    if (!driftOn) $("shell").style.transform = "translate3d(0,0,0)";
    showToast(driftOn ? "防烧屏微位移已开启" : "已暂停微位移");
  });
  $("btnTheme").addEventListener("click", () => {
    const nextDay = !document.documentElement.classList.contains("day");
    applyTheme(nextDay);
    syncLocalControl({ theme: nextDay ? "day" : "dark" });
  });
  $("btnFull").addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        requestWakeLock();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      showToast("浏览器限制：请点右上角菜单「添加到主屏幕」以全屏运行");
    }
  });
  $("tokenSave").addEventListener("click", () => {
    const v = $("tokenInput").value.trim();
    if (!v) return;
    localStorage.setItem(TOKEN_KEY, v);
    $("authGate").classList.remove("show");
    fetchSnapshot();
  });

  async function apiAct(payload) {
    try {
      const r = await fetch("/api/desk/act", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Desk-Token": getToken() },
        body: JSON.stringify(payload),
      });
      const j = await r.json();
      if (j.message) {
        const undoId = (payload && payload.kind === "todo_done" && j.ok) ? Number(payload.id) : 0;
        showToast(j.message, undoId || undefined);
      }
      if (j.nowPlaying && latestSnap) {
        if (mediaOptimisticStatus && j.nowPlaying.status === mediaOptimisticStatus) {
          mediaOptimisticUntil = 0;
          mediaOptimisticStatus = "";
        }
        latestSnap.nowPlaying = j.nowPlaying;
        if (Date.now() < mediaOptimisticUntil && mediaOptimisticStatus) {
          latestSnap.nowPlaying = Object.assign({}, j.nowPlaying, { status: mediaOptimisticStatus });
        }
        renderHeroWidget();
      }
      setTimeout(fetchSnapshot, payload && payload.kind === "pc_deck" ? 480 : 220);
    } catch {
      mediaOptimisticUntil = 0;
      mediaOptimisticStatus = "";
      showToast("操作失败，请检查局域网连接");
    }
  }

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function fmtShortTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(5, 16).replace("T", " ");
    const p = tzParts(d, activeTz);
    return p.hour + ":" + p.minute;
  }
  function fmtDue(iso) {
    if (!iso) return "随时可做";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "时间待定";
    const p = tzParts(d, activeTz);
    const dayKey = (ms) => new Intl.DateTimeFormat("sv-SE",{ timeZone:activeTz }).format(ms);
    const now = Date.now();
    const key = dayKey(d);
    const day = key === dayKey(now) ? "今天" : key === dayKey(now + 86400000) ? "明天" : p.month + "月" + p.day + "日";
    return day + "<b>" + p.hour + ":" + p.minute + "</b>";
  }

  function renderSnapshot(s) {
    // 🔢 单调 stateRev 乱序防回退（服务热重载时 stateRev 重置为小值则放行并重置本地游标）
    if (s && typeof s.stateRev === "number") {
      if (s.stateRev <= 2 && lastDeskStateRev > 10) lastDeskStateRev = 0;
      if (s.stateRev > 0 && s.stateRev < lastDeskStateRev) return;
      lastDeskStateRev = s.stateRev;
    }
    if (s && s.nowPlaying && Date.now() < mediaOptimisticUntil && mediaOptimisticStatus) {
      if (s.nowPlaying.status === mediaOptimisticStatus) {
        mediaOptimisticUntil = 0;
        mediaOptimisticStatus = "";
      } else {
        s = Object.assign({}, s, {
          nowPlaying: Object.assign({}, s.nowPlaying, { status: mediaOptimisticStatus }),
        });
      }
    }
    latestSnap = s;
    if (s.tz && s.tz !== activeTz) {
      activeTz = s.tz;
      tickClock();
    }
    const p = s.presence || {};

    // 1. 顶部状态 + 自动暗屏判断
    const dot = $("connDot");
    dot.className = "dot" + (s.privacy ? " warn" : "");
    const privBtn = $("btnPrivacyDeck");
    if (privBtn) privBtn.classList.toggle("active", Boolean(s.privacy));
    const privTxt = $("txtPrivacyDeck");
    if (privTxt) privTxt.textContent = s.privacy ? "隐私·开" : "隐私";
    const seatTxt = s.privacy
      ? "隐私模式"
      : p.sleeping
        ? "休眠中"
        : p.seatVerified && p.seatState === "owner"
          ? "本人在座"
          : p.seatVerified && p.seatState === "empty"
            ? (p.awaySec >= 60 ? "离座 " + Math.floor(p.awaySec / 60) + "m" : "暂时离座")
            : p.remoteSuspected
              ? "远程操控"
              : "在线待命";
    $("seatLabel").textContent = seatTxt;
    const actMap = { focus: "专注", game: "游戏", meeting: "开会", class: "上课", relax: "放松", sleep: "睡眠", idle: "" };
    const metaParts = [];
    const topWeather = activeHeroWidget !== "clock" ? fmtWeatherShort(s.weather, false) : "";
    if (topWeather) metaParts.push(topWeather);
    if (s.continuity && s.continuity.mode !== "desk_active" && s.continuity.modeLabel) {
      metaParts.push(s.continuity.modeLabel);
    } else if (actMap[p.activity]) {
      metaParts.push(actMap[p.activity]);
    }
    if (p.homeLabel) metaParts.push(p.homeLabel);
    if (typeof p.energy === "number") metaParts.push("精力 " + Math.round(p.energy * 100) + "%");
    $("statusMeta").textContent = metaParts.join(" · ");

    // 1.5 响应桌宠对话 / 智能场景 / 手机App 下发的副屏远程指令与组件偏好（尊重刚点选的 2.5s 乐观锁，防旧轮询回弹）
    const ctrl = s.control;
    const nowMs = Date.now();
    if (ctrl) {
      if (ctrl.heroWidget && (nowMs >= heroOptimisticUntil || ctrl.heroWidget === heroOptimisticVal)) {
        if (ctrl.heroWidget === heroOptimisticVal) heroOptimisticUntil = 0;
        if (ctrl.heroWidget !== activeHeroWidget) activeHeroWidget = ctrl.heroWidget;
      }
      if (ctrl.ambientWidget && (nowMs >= ambientOptimisticUntil || ctrl.ambientWidget === ambientOptimisticVal)) {
        if (ctrl.ambientWidget === ambientOptimisticVal) ambientOptimisticUntil = 0;
        if (ctrl.ambientWidget !== activeAmbientWidget) activeAmbientWidget = ctrl.ambientWidget;
      }
      if (typeof ctrl.customQuote === "string" && ctrl.customQuote !== activeCustomQuote) activeCustomQuote = ctrl.customQuote;
    }
    const ctrlKey = ctrl && typeof ctrl.rev === "number" ? (ctrl.rev + ":" + (ctrl.updatedAt || 0)) : "";
    if (ctrl && ctrlKey && ctrlKey !== lastControlKey) {
      lastControlKey = ctrlKey;
      if (ctrl.mode === "blackout") {
        manualBlackout = true;
        manualDim = false;
      } else if (ctrl.mode === "dim") {
        manualBlackout = false;
        manualDim = true;
        driftAmbientClock();
      } else if (ctrl.mode === "normal") {
        manualBlackout = false;
        manualDim = false;
        manualWakeUntil = Date.now() + 45000;
      }
      if (ctrl.theme === "day") applyTheme(true);
      else if (ctrl.theme === "dark") applyTheme(false);
    }
    renderHeroWidget();
    syncAmbientView();
    syncQrOverlay(ctrl && ctrl.pinnedQr);

    // 置顶提醒卡（桌宠可随时挂在副屏焦点位）
    const pinSlot = $("pinnedSlot");
    if (pinSlot) {
      const pn = ctrl && ctrl.pinnedNotice;
      if (pn && pn.text) {
        pinSlot.style.display = "block";
        pinSlot.innerHTML =
          '<div class="pinned-card"><div><div class="pinned-sub">PARTITA 置顶提醒</div>' +
          '<div class="pinned-text">' + esc(pn.text) + '</div></div>' +
          '<button class="btn-pill" id="btnDismissPin">知道了</button></div>';
        const dBtn = $("btnDismissPin");
        if (dBtn) {
          dBtn.addEventListener("click", () => {
            pinSlot.style.display = "none";
            apiAct({ kind: "desk_control", clearNotice: true });
          });
        }
      } else {
        pinSlot.style.display = "none";
        pinSlot.innerHTML = "";
      }
    }

    // 离座进入的暗屏要等本人回来；但若服务端规则已明确要求 dim/blackout（例如正开着控制台），绝不能私自亮回 normal
    const ownerBack = p.seatVerified && p.seatState === "owner";
    if (p.seatVerified && p.seatState === "empty" && p.awaySec >= 300) awayDimActive = true;
    if (ownerBack) awayDimActive = false;
    const serverWantsDimOrOff = Boolean(ctrl && (ctrl.mode === "dim" || ctrl.mode === "blackout"));
    if (autoDimActive && ownerBack && !p.sleeping && !serverWantsDimOrOff) {
      manualDim = false;
      manualBlackout = false;
    }
    autoDimActive = Boolean(p.sleeping || awayDimActive);
    $("ambientSub").textContent = p.sleeping
      ? "检测到入睡 · 极暗省电模式 · 轻点唤醒"
      : (awayDimActive ? "离座省电 · 识别到本人后亮起 · 轻点唤醒" : "轻点屏幕唤醒");
    syncDimState();

    // 时钟右侧遥测胶囊（仅在时钟组件存在时更新，保留天气/节气/明日降温/待取快递胶囊）
    if ($("clockTelem")) {
      $("clockTelem").innerHTML = buildClockTelemsHtml(s, p);
    }

    // 1.8 暖心生活与行程准备焦点卡（零噪音、可点按切条与直接操作）
    renderCareSpotlight(s);

    // 2. 等你点头
    const askSlot = $("askSlot");
    const pend = s.asks && s.asks.pending;
    const firstOffer = s.asks && s.asks.offers && s.asks.offers[0];
    if (pend) {
      askSlot.style.display = "block";
      askSlot.innerHTML =
        '<div class="ask-card"><div><div class="ask-text">' + esc(pend.what) + '</div>' +
        (pend.detail ? '<div class="ask-sub">' + esc(pend.detail) + "</div>" : "") +
        '</div><div class="ask-btns">' +
        '<button class="btn-pill primary" data-ask="pending" data-ok="1">允许</button>' +
        '<button class="btn-pill" data-ask="pending" data-ok="0">不用</button>' +
        "</div></div>";
    } else if (firstOffer) {
      askSlot.style.display = "block";
      askSlot.innerHTML =
        '<div class="ask-card"><div><div class="ask-text">' + esc(firstOffer.ask) + '</div>' +
        '<div class="ask-sub">来自「' + esc(firstOffer.from) + '」' + (firstOffer.why ? " · " + esc(firstOffer.why) : "") + "</div>" +
        '</div><div class="ask-btns">' +
        '<button class="btn-pill primary" data-ask="event" data-id="' + esc(firstOffer.id) + '" data-ok="1">去办</button>' +
        '<button class="btn-pill" data-ask="event" data-id="' + esc(firstOffer.id) + '" data-ok="0">不用</button>' +
        "</div></div>";
    } else {
      askSlot.style.display = "none";
      askSlot.innerHTML = "";
    }

    // 3. 今日待办
    const todos = (s.todos || []).slice().sort((a,b) => (Date.parse(a.dueAt) || Infinity) - (Date.parse(b.dueAt) || Infinity));
    $("todoCount").textContent = todos.length + " 条";
    if (!todos.length) {
      $("todoList").innerHTML = '<div class="empty-hint">今日待办已清空，享受桌面时光</div>';
    } else {
      const todoHtml = todos.map((t) => {
        const due = fmtDue(t.dueAt);
        const late = Date.parse(t.dueAt) < Date.now();
        const watchHtml = t.watched ? '<span class="watch-badge">在盯</span>' : "";
        return (
          '<div class="todo-row">' +
          '<button class="todo-check" data-todo-done="' + t.id + '" title="标为完成">' +
          '<svg viewBox="0 0 24 24"><path d="M5 12.5 10 17l8.5-9.5"/></svg></button>' +
          '<div class="todo-main"><div class="todo-what">' + esc(t.what) + '</div>' +
          watchHtml + '<div class="todo-meta' + (late ? " late" : "") + '">' + due + "</div></div></div>"
        );
      }).join("");
      if (todoHtml !== lastTodoHtml || !$("todoList").querySelector(".todo-row")) {
        $("todoList").innerHTML = todoHtml;
        lastTodoHtml = todoHtml;
      }
    }

    // 4. 通用智能家居设备卡（拖动滑条时不重绘，防止断触）
    const devs = s.devices || [];
    $("devCount").textContent = devs.length + " 台";
    if (!sliderDragging) {
      if (!devs.length) {
        $("devList").innerHTML = '<div class="empty-hint">暂未接管智能设备，可在电脑控制台一键接入米家</div>';
      } else {
        const devHtml = devs.map((d) => {
          const domains = d.domains || [];
          const hasPower = domains.some((x) => x === "light" || x === "switch" || x === "fan" || x === "climate");
          const isOn = d.powerState && d.powerState !== "off" && d.powerState !== "unavailable";
          const brief = !d.online ? "离线" : (d.summary || d.briefSummary || d.stateSummary || "在线");
          const tiles = (d.metrics && d.metrics.length ? d.metrics : (d.ports || []).map((pt) => ({
            label: pt.label,
            value: pt.active ? Number(pt.powerW || 0).toFixed(1) + "W" : "空闲",
            sub: pt.active ? (pt.protocol || "") : "",
            active: !!pt.active,
          }))).slice(0, 4);

          const light = domains.includes("light");
          const icon = light ? "M8 16a7 7 0 1 1 8 0l-1 2H9l-1-2ZM10 21h4M12 17v-5l-2-2m2 2 2-2" :
            d.ports?.length ? "M14 2 4 14h7l-1 8 10-13h-7l1-7Z" : "M12 2v8M6 5a9 9 0 1 0 12 0";
          let html = '<div class="dev-card"><div class="dev-head">' +
            '<span class="dev-icon' + (light ? " light" : "") + '"><svg viewBox="0 0 24 24"><path d="' + icon + '"/></svg></span>' +
            '<div class="dev-title"><div class="dev-name">' + esc(d.alias) + '</div>' +
            (hasPower && ["已开启","已关闭","离线"].includes(brief) ? "" : '<div class="dev-brief">' + esc(brief) + "</div>") + "</div>";
          if (hasPower) {
            html += '<button role="switch" aria-checked="' + Boolean(isOn) + '" aria-label="' + esc(d.alias) + '" ' +
              (!d.online ? "disabled " : "") + 'class="power-btn ' + (isOn ? "on" : "") + '" data-dev-power="' + esc(d.deviceKey) + '" data-next="' + (isOn ? "turn_off" : "turn_on") + '">' +
              (!d.online ? "离线" : isOn ? "已开启" : "已关闭") + "</button>";
          }
          html += "</div>";

          if (tiles.length) {
            html += '<div class="metrics-grid" style="grid-template-columns:repeat(' + tiles.length + ',1fr)">' +
              tiles.map((m) =>
                '<div class="metric-tile ' + (m.active ? "active" : "") + '">' +
                '<div class="metric-lb">' + esc(m.label) + '</div>' +
                '<div class="metric-val">' + esc(m.value) + '</div>' +
                (m.sub ? '<div class="metric-sub">' + esc(m.sub) + "</div>" : "") +
                "</div>"
              ).join("") + "</div>";
          }

          const qs = d.quickSlider || (domains.includes("light") && d.online
            ? { entityId: "", domain: "light", label: "亮度", value: d.brightnessPct ?? 1, unknown: d.brightnessPct == null, min: 1, max: 100, unit: "%" }
            : null);
          if (qs && d.online && qs.max > qs.min) {
            html += '<div class="slider-row">' +
              '<span class="slider-label" data-slider-lb="' + esc(d.deviceKey) + '">' + (qs.unknown ? "设置亮度" : esc(qs.label) + " " + qs.value + esc(qs.unit || "")) + '</span>' +
              '<input type="range" class="desk-range" aria-label="' + esc(qs.label) + '" style="--level:' + (100 * (qs.value - qs.min) / (qs.max - qs.min)) + '%" min="' + qs.min + '" max="' + qs.max + '" value="' + qs.value + '" ' +
              'data-dev-key="' + esc(d.deviceKey) + '" data-domain="' + esc(qs.domain) + '" data-entity="' + esc(qs.entityId || "") + '" data-label="' + esc(qs.label) + '" data-unit="' + esc(qs.unit || "") + '" />' +
              "</div>";
          }

          const qsel = d.quickSelect;
          if (qsel && d.online && Array.isArray(qsel.options) && qsel.options.length >= 2 && qsel.options.length <= 5) {
            html += '<div class="mode-row"><span class="mode-label">' + esc(qsel.label || "模式") + '</span>' +
              qsel.options.map((opt) =>
                '<button class="mode-chip ' + (opt === qsel.current ? "on" : "") + '" ' +
                'data-sel-dev="' + esc(d.deviceKey) + '" data-sel-ent="' + esc(qsel.entityId) + '" data-sel-opt="' + esc(opt) + '">' +
                esc(opt === "OFF" ? "关闭" : opt) + "</button>"
              ).join("") + "</div>";
          }

          html += "</div>";
          return html;
        }).join("");
        if (devHtml !== lastDevHtml || !$("devList").querySelector(".dev-card")) {
          $("devList").innerHTML = devHtml;
          lastDevHtml = devHtml;
        }
      }
    }

    // 5. 底部桌宠气泡与表情包（全屏副驾驶 / 欢迎回来模式下优先展示空间交接摘要）
    const ct = s.continuity;
    const tk = s.petTicker;
    if (ct && (ct.mode === "desk_copilot" || ct.mode === "returning_home")) {
      $("tickerText").textContent = (ct.headline ? ct.headline + " — " : "") + (ct.subline || "");
      $("tickerTime").textContent = ct.modeLabel || "";
      $("tickerSticker").style.display = "none";
    } else if (tk) {
      $("tickerText").textContent = tk.text;
      $("tickerTime").textContent = fmtShortTime(tk.at);
      const stImg = $("tickerSticker");
      if (tk.stickerFile) {
        const nextSrc = "/api/desk/sticker/" + encodeURIComponent(tk.stickerFile) + (getToken() ? "?token=" + encodeURIComponent(getToken()) : "");
        if (stImg.getAttribute("data-file") !== tk.stickerFile) {
          stImg.setAttribute("data-file", tk.stickerFile);
          stImg.src = nextSrc;
        }
        stImg.style.display = "block";
      } else {
        stImg.style.display = "none";
      }
    } else if (s.warmGreeting) {
      $("tickerText").textContent = s.warmGreeting;
      $("tickerTime").textContent = (s.todayFestival && s.todayFestival.name) || "暖心陪伴";
      $("tickerSticker").style.display = "none";
    }
    syncPetAvatarImages();
  }

  // 🛡 防误触确认态：桌面副屏待办勾选需 4 秒内二次点击确认，杜绝擦屏/点亮副屏时误销账
  let armedTodoDoneId = 0;
  let armedTodoTimer = 0;
  function clearArmedTodo() {
    armedTodoDoneId = 0;
    clearTimeout(armedTodoTimer);
    document.querySelectorAll("[data-todo-done].arm-confirm").forEach((el) => {
      el.classList.remove("arm-confirm");
      el.style.borderColor = "";
      el.style.background = "";
      if (el.dataset.origLabel) el.textContent = el.dataset.origLabel;
    });
  }

  // 事件委托：待办完成（两步防误触 + 5 秒撤销） / 等你点头 / 家居开关与模式 / 滑条
  document.addEventListener("click", (e) => {
    const todoBtn = e.target.closest("[data-todo-done]");
    if (todoBtn) {
      const id = Number(todoBtn.getAttribute("data-todo-done"));
      if (armedTodoDoneId === id) {
        clearArmedTodo();
        apiAct({ kind: "todo_done", id });
      } else {
        clearArmedTodo();
        armedTodoDoneId = id;
        todoBtn.classList.add("arm-confirm");
        if (todoBtn.classList.contains("btn-pill")) {
          if (!todoBtn.dataset.origLabel) todoBtn.dataset.origLabel = todoBtn.textContent;
          todoBtn.textContent = "再点确认";
        }
        todoBtn.style.borderColor = "rgba(217,168,108,0.88)";
        todoBtn.style.background = "rgba(217,168,108,0.28)";
        showToast("防误触：4 秒内再点一次确认完成");
        armedTodoTimer = setTimeout(() => { clearArmedTodo(); }, 4000);
      }
      return;
    }
    const askBtn = e.target.closest("[data-ask]");
    if (askBtn) {
      apiAct({
        kind: "ask_answer",
        askKind: askBtn.getAttribute("data-ask"),
        id: askBtn.getAttribute("data-id") || "",
        ok: askBtn.getAttribute("data-ok") === "1",
      });
      return;
    }
    const careStepBtn = e.target.closest("[data-care-step]");
    if (careStepBtn) {
      careIdx += Number(careStepBtn.getAttribute("data-care-step") || 1);
      lastCareSig = "";
      if (latestSnap) renderCareSpotlight(latestSnap);
      return;
    }
    const lifeActBtn = e.target.closest("[data-life-act]");
    if (lifeActBtn) {
      apiAct({
        kind: "life_action",
        op: lifeActBtn.getAttribute("data-life-act") || "",
        id: lifeActBtn.getAttribute("data-life-id") || "",
      });
      return;
    }
    const lifeDismissBtn = e.target.closest("[data-life-dismiss]");
    if (lifeDismissBtn) {
      apiAct({
        kind: "life_action",
        op: "dismiss_card",
        id: lifeDismissBtn.getAttribute("data-life-dismiss") || "",
        domain: lifeDismissBtn.getAttribute("data-life-domain") || "",
      });
      return;
    }
    const pwrBtn = e.target.closest("[data-dev-power]");
    if (pwrBtn) {
      apiAct({
        kind: "smarthome",
        deviceKey: pwrBtn.getAttribute("data-dev-power"),
        action: pwrBtn.getAttribute("data-next"),
      });
      return;
    }
    const selBtn = e.target.closest("[data-sel-dev]");
    if (selBtn) {
      apiAct({
        kind: "smarthome",
        deviceKey: selBtn.getAttribute("data-sel-dev"),
        action: "select_option",
        entityId: selBtn.getAttribute("data-sel-ent"),
        option: selBtn.getAttribute("data-sel-opt"),
      });
      return;
    }
    const pickHero = e.target.closest("[data-pick-hero]");
    if (pickHero) {
      const id = pickHero.getAttribute("data-pick-hero");
      activeHeroWidget = id;
      heroOptimisticVal = id;
      heroOptimisticUntil = Date.now() + 2600;
      renderHeroWidget();
      renderWidgetModal();
      $("widgetModal").classList.remove("show");
      apiAct({ kind: "desk_control", heroWidget: id });
      return;
    }
    const pickAmb = e.target.closest("[data-pick-ambient]");
    if (pickAmb) {
      const id = pickAmb.getAttribute("data-pick-ambient");
      activeAmbientWidget = id;
      ambientOptimisticVal = id;
      ambientOptimisticUntil = Date.now() + 2600;
      syncAmbientView();
      renderWidgetModal();
      apiAct({ kind: "desk_control", ambientWidget: id });
      return;
    }
    const pomoBtn = e.target.closest("[data-pomo]");
    if (pomoBtn) {
      const act = pomoBtn.getAttribute("data-pomo");
      if (act === "toggle") {
        if (pomo.running) {
          pomo.remSec = pomoRemaining();
          pomo.running = false;
        } else {
          const base = pomo.remSec > 0 ? pomo.remSec : pomo.durSec;
          pomo.running = true;
          pomo.endAt = Date.now() + base * 1000;
        }
      } else if (act === "reset") {
        pomo.running = false;
        pomo.remSec = pomo.durSec;
      } else {
        const mins = Number(act);
        if (mins > 0) {
          pomo.durSec = mins * 60;
          pomo.remSec = mins * 60;
          pomo.running = false;
        }
      }
      savePomo();
      renderHeroWidget();
      return;
    }
    const pcBtn = e.target.closest("[data-pc-act]");
    if (pcBtn) {
      const act = pcBtn.getAttribute("data-pc-act");
      if (act === "lock_pc") {
        const now = Date.now();
        if (!pcBtn._armUntil || now > pcBtn._armUntil) {
          pcBtn._armUntil = now + 3200;
          pcBtn.classList.add("arm");
          $("txtLockDeck").textContent = "确认锁";
          showToast("3 秒内再点一次确认锁定电脑");
          clearTimeout(pcBtn._armTm);
          pcBtn._armTm = setTimeout(() => {
            pcBtn.classList.remove("arm");
            $("txtLockDeck").textContent = "锁屏";
          }, 3300);
          return;
        }
        pcBtn._armUntil = 0;
        pcBtn.classList.remove("arm");
        $("txtLockDeck").textContent = "锁屏";
      }
      if (act === "media_play_pause" && latestSnap && latestSnap.nowPlaying) {
        const cur = latestSnap.nowPlaying.status;
        if (cur === "playing" || cur === "paused") {
          const next = cur === "playing" ? "paused" : "playing";
          mediaOptimisticStatus = next;
          mediaOptimisticUntil = Date.now() + 1800;
          latestSnap.nowPlaying = Object.assign({}, latestSnap.nowPlaying, { status: next });
          renderHeroWidget();
          scheduleReconcile(2000);
        }
      }
      apiAct({ kind: "pc_deck", action: act });
    }
  });

  document.addEventListener("pointerdown", e => {
    if (e.target.closest(".desk-range")) sliderDragging = true;
  });
  const stopSliding = () => {
    if (sliderDragging) {
      sliderDragging = false;
      lastDevHtml = "";
    }
  };
  document.addEventListener("pointerup", stopSliding);
  document.addEventListener("pointercancel", stopSliding);
  window.addEventListener("blur", stopSliding);
  document.addEventListener("input", (e) => {
    const r = e.target.closest(".desk-range");
    if (!r) return;
    sliderDragging = true;
    lastDevHtml = "";
    r.style.setProperty("--level", (100 * (Number(r.value) - Number(r.min)) / (Number(r.max) - Number(r.min))) + "%");
    const key = r.getAttribute("data-dev-key");
    const lb = document.querySelector('[data-slider-lb="' + CSS.escape(key) + '"]');
    if (lb) lb.textContent = r.getAttribute("data-label") + " " + r.value + (r.getAttribute("data-unit") || "");
  });
  document.addEventListener("change", (e) => {
    const r = e.target.closest(".desk-range");
    if (!r) return;
    sliderDragging = false;
    const domain = r.getAttribute("data-domain");
    const val = Number(r.value);
    if (domain === "light") {
      apiAct({ kind: "smarthome", deviceKey: r.getAttribute("data-dev-key"), action: "set_brightness", brightnessPct: val });
    } else if (domain === "number") {
      apiAct({ kind: "smarthome", deviceKey: r.getAttribute("data-dev-key"), action: "set_number", entityId: r.getAttribute("data-entity"), value: val });
    }
  });

  let pollInFlight = false;
  let lastSnapSig = "";
  let lastDeskStateRev = 0;
  let reconcileTimer = null;
  function scheduleReconcile(delayMs) {
    if (reconcileTimer) clearTimeout(reconcileTimer);
    reconcileTimer = setTimeout(() => {
      reconcileTimer = null;
      mediaOptimisticUntil = 0;
      mediaOptimisticStatus = "";
      fetchSnapshot();
    }, delayMs || 2000);
  }
  async function fetchSnapshot() {
    if (document.hidden) {
      clearTimeout(pollTimer);
      return;
    }
    if (pollInFlight) return;
    pollInFlight = true;
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const abortTimer = ctl ? setTimeout(() => { try { ctl.abort(); } catch {} }, 7000) : null;
    try {
      const r = await fetch("/api/desk/snapshot", {
        cache: "no-store",
        headers: { "X-Desk-Token": getToken() },
        ...(ctl ? { signal: ctl.signal } : {}),
      });
      if (r.status === 401 || r.status === 403) {
        $("authGate").classList.add("show");
        $("connDot").className = "dot offline";
        $("seatLabel").textContent = "等待配对";
        return;
      }
      if (!r.ok) throw new Error("http_" + r.status);
      const data = await r.json();
      $("authGate").classList.remove("show");
      // 🔁 服务端副屏 HTML 升级后自动无感刷新页面，杜绝旧页面不识别新组件的问题
      if (data && data.uiRev && data.uiRev !== PAGE_UI_REV && !uiReloadScheduled) {
        uiReloadScheduled = true;
        setTimeout(() => { location.reload(); }, 260);
        return;
      }
      // 内容指纹未变时跳过全页 DOM 重建，大幅降低副屏 CPU 与扩展屏编码器唤醒
      const snapCopy = Object.assign({}, data, { now: 0, stateRev: 0 });
      const sig = JSON.stringify(snapCopy);
      if (sig !== lastSnapSig) {
        lastSnapSig = sig;
        renderSnapshot(data);
      }
    } catch {
      $("connDot").className = "dot offline";
      $("seatLabel").textContent = "电脑离线 / 重连中";
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
      pollInFlight = false;
      clearTimeout(pollTimer);
      if (!document.hidden) {
        const blackout = document.body.classList.contains("blackout");
        const dimmed = document.body.classList.contains("dimmed");
        const sseLive = !!(es && es.readyState === 1);
        const interval = blackout
          ? (sseLive ? 60000 : 15000)
          : dimmed
            ? (sseLive ? 25000 : 10000)
            : (sseLive ? 10000 : 4000);
        pollTimer = setTimeout(fetchSnapshot, interval);
      }
    }
  }

  // SSE 毫秒级事件流：控制台开关/桌宠口令/场景联动下发副屏切态时立刻响应，并自带断线退避重连，防止推码或热重载后副屏僵死
  let es = null;
  let esReconnectTimer = null;
  let esRetryMs = 2000;
  function connectDeskEvents() {
    try {
      if (esReconnectTimer) { clearTimeout(esReconnectTimer); esReconnectTimer = null; }
      if (es) { try { es.close(); } catch {} es = null; }
      const tok = getToken();
      const url = "/api/desk/events" + (tok ? "?token=" + encodeURIComponent(tok) : "");
      es = new EventSource(url);
      es.onopen = () => { esRetryMs = 2000; };
      es.onerror = () => {
        if (es) { try { es.close(); } catch {} es = null; }
        if (!esReconnectTimer) {
          const wait = esRetryMs;
          esRetryMs = Math.min(10000, Math.round(esRetryMs * 1.6));
          esReconnectTimer = setTimeout(() => { esReconnectTimer = null; connectDeskEvents(); fetchSnapshot(); }, wait);
        }
      };
      es.addEventListener("avatar", (ev) => {
        try {
          const av = JSON.parse(ev.data);
          if (!av) return;
          if (latestSnap) {
            latestSnap.avatar = av;
          } else {
            latestSnap = { avatar: av };
          }
          syncPetAvatarImages(false);
          if (activeHeroWidget === "pet" || activeHeroWidget === "life") renderHeroWidget();
        } catch {}
      });
      es.addEventListener("control", (ev) => {
        try {
          const ctrl = JSON.parse(ev.data);
          if (ctrl) {
            if (ctrl.heroWidget) activeHeroWidget = ctrl.heroWidget;
            if (ctrl.ambientWidget) activeAmbientWidget = ctrl.ambientWidget;
            if (typeof ctrl.customQuote === "string") activeCustomQuote = ctrl.customQuote;
          }
          const sseKey = ctrl && typeof ctrl.rev === "number" ? (ctrl.rev + ":" + (ctrl.updatedAt || 0)) : "";
          if (ctrl && sseKey && sseKey !== lastControlKey) {
            lastControlKey = sseKey;
            if (ctrl.mode === "blackout") {
              manualBlackout = true;
              manualDim = false;
            } else if (ctrl.mode === "dim") {
              manualBlackout = false;
              manualDim = true;
              driftAmbientClock();
            } else if (ctrl.mode === "normal") {
              manualBlackout = false;
              manualDim = false;
              manualWakeUntil = Date.now() + 45000;
            }
            if (ctrl.theme === "day") applyTheme(true);
            else if (ctrl.theme === "dark") applyTheme(false);
            renderHeroWidget();
            syncAmbientView();
            syncDimState();
            syncQrOverlay(ctrl && ctrl.pinnedQr);
            if (!pollInFlight) fetchSnapshot();
          }
        } catch {}
      });
    } catch {}
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      clearTimeout(pollTimer);
    } else {
      tickClock();
      if (!es || es.readyState === 2) connectDeskEvents();
      fetchSnapshot();
    }
  });
  window.addEventListener("online", () => { if (!document.hidden) { connectDeskEvents(); fetchSnapshot(); } });
  // 🎬 副屏首屏零闪烁仪盘上电演出（SSR 同步覆盖首帧，播完 1.75s 彻底 .remove() DOM，支持点击与隔空挥手跳过）
  (function runDeskBootVeil() {
    const veil = document.getElementById("deskBootVeil");
    if (!veil) return;
    sessionStorage.setItem("partita_desk_boot_seen", "1");
    let done = false;
    let bootEs = null;
    const dismiss = () => {
      if (done) return;
      done = true;
      try { if (bootEs) bootEs.close(); } catch {}
      veil.classList.add("fade");
      setTimeout(() => { try { veil.remove(); } catch {} }, 460);
    };
    veil.addEventListener("click", dismiss);
    const clockEl = document.getElementById("deskBootClock");
    const nowD = new Date();
    // tz-ok: 浏览器副屏端本地显示实时钟
    if (clockEl) clockEl.textContent = String(nowD.getHours()).padStart(2,"0") + ":" + String(nowD.getMinutes()).padStart(2,"0") + " · INSTRUMENT ONLINE";
    requestAnimationFrame(() => veil.classList.add("step1"));
    setTimeout(() => veil.classList.add("step2"), 240);
    setTimeout(dismiss, 1750);
    if (${bootPrefs.bootGestureEnabled ? "true" : "false"}) {
      try {
        bootEs = new EventSource("/api/air-gesture/stream");
        bootEs.onmessage = (ev) => {
          try {
            const m = JSON.parse(ev.data);
            if (m && (m.event === "boot_wave_skip" || m.event === "swipe")) dismiss();
          } catch {}
        };
      } catch {}
    }
  })();
  fetchSnapshot();
  connectDeskEvents();
})();
</script>
</body>
</html>`;
}
