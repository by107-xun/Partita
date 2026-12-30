<div align="center">

<img src="./public/models/by107/ico_by107.webp" width="160" alt="Partita" />

# Partita

**A Local-First Cognitive Desktop Companion & Personal Assistant**

[简体中文](./README.md) | **English** | [Mobile & Watch Companion (Partita-Mobile)](https://github.com/by107-xun/Partita-Mobile)

Windows Transparent Pet · Event & ACT-R Attention Engine · Isolated Local SQLite Memory · Phone / Watch / Desk Screen Sync · Read-Only `partita-context` MCP

[![Partita CI](https://github.com/by107-xun/Partita/actions/workflows/ci.yml/badge.svg)](https://github.com/by107-xun/Partita/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/by107-xun/Partita?include_prereleases&label=Release)](https://github.com/by107-xun/Partita/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.15%2B-339933.svg)](https://nodejs.org/)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB.svg)](https://v2.tauri.app/)
[![Vue 3](https://img.shields.io/badge/Vue-3.x-42b883.svg)](https://vuejs.org/)

[Architecture](#architecture-overview) · [Cognitive Kernel](#1-cognitive-kernel-events-act-r-attention--interruption-control) · [Embodiment & Spatial I/O](#2-behavior-arbitration-multi-engine-pet--spatial-io) · [Voice & Multi-Device](#3-offline-voice-dsp--four-device-encrypted-sync) · [Memory & Reports](#4-isolated-memory-belief-revision-people-graph--reports) · [Event Fusion](#5-multi-source-eventcard-fusion-disambiguation--watchers) · [GUI & MCP](#6-dual-track-gui-routing-approval-gate--bidirectional-mcp) · [Extensions & Engineering](#7-extensions-modular-tiers--security-engineering) · [Quick Start](#quick-start) · [Acknowledgments](#acknowledgments)

</div>

---

Partita runs locally on your machine using a Tauri 2 transparent desktop shell, a Vue 3 management console, and a Node.js 22 cognitive runtime. Your memories, schedules, local file indexes, and periodic reviews stay on disk in SQLite. Bring any OpenAI-compatible API key to start; offline voice and semantic-search models are optional and installed on demand.

## Architecture Overview

<p align="center">
  <img src="./docs/showcase/01-system-architecture.png" width="100%" alt="Figure 1 · Partita Local-First Cognitive Architecture Overview" />
</p>

The runtime splits into three tiers: multimodal and read-only ingest on the left, a local cognitive brain listening on `127.0.0.1:18765` with four physically isolated SQLite databases in the center, and multi-device embodiment, physical/virtual actuators, and a read-only MCP server on the right. Every outbound or mutating action passes through the cross-cutting trust plane (loopback-only binding, `HTTP 423` Privacy Lock, and a 3-tier approval gate).

### Everyday Workflows

- **Before heading out**: Say "I'm heading out" to pull current weather, pending parcel pickup codes, the next 48 hours of calendar events, and previously noted item locations (keys, earbuds, access cards).
- **In class or at the office**: Switches into `quiet_office` mode based on timetable and desktop activity, blocking TTS output and displaying a silent 4-second UI cue if you speak without addressing the pet. Offline audio transcription and local file indexing keep course or project materials grouped in one place.
- **Errands & proactive tracking**: Filters parcel promo noise and deduplicates pickup notices; watches ticket-release dates, price drops, or custom thresholds and automatically closes them once booked or picked up.
- **At home & before sleep**: Triggers LAN-only Home Assistant lighting rules via presence, lux, and location; mutes immediately when headphones unplug; surfaces a 30-second nightly safety-net card for low-confidence verbal promises and rolls up daily-to-yearly reports.

---

## Core Architecture & Capabilities

### 1. Cognitive Kernel: Events, ACT-R Attention & Interruption Control

<p align="center">
  <img src="./docs/showcase/02-attention-event-runtime.png" width="100%" alt="Figure 2 · Cognitive Kernel: Event Normalization, ACT-R Attention & Interruption Arbitration" />
</p>

- **Deterministic Runtime Events (`server/runtime/`)**: Incoming device, voice, window, and task signals pass through `EventNormalizer` (assigning `EventId`, clamping future clock skew `<= 5 s`, validating sequence numbers) and reduce purely via `RuntimeStateReducer` into a single `CharacterRuntimeState` (`affect`, `activity`, `attention`, `ongoing`).
- **Budgeted Context Packing (`ContextAssembler`)**: Always anchors `persona:core` and `runtime:state`, then scores dynamic memory/event candidates via `ContextPolicy`, deduplicates via `contextTextSimilarity`, trims strictly to `maxTotalChars / maxBlocks / maxBlockChars`, and emits an auditable `ContextTrace`.
- **ACT-R Attention Competition (`server/attention/`)**: Four candidate sources (`EVENT`, `STATE`, `GOAL`, `OBLIGATION`) compete using ACT-R power-law base activation (`d = 0.5`), stimulation, and urgency, minus a 10-minute habituation penalty and 60-second Inhibition of Return (`IOR`), plus an unfinished-task floor (`0.25`). Challengers must beat the decaying `Incumbent` (`RENT = 0.12`) plus `SWITCH_COST = 0.15`, unless a high-priority interrupt (`INTERRUPT_AT >= 0.7`, such as the owner speaking) preempts directly.
- **Multi-Evidence Situation & Interruption Gate**: Collects `[source | device | age]`-tagged `Evidence[]` across PC, phone, watch, and schedule. Rule-based `workModeOf()` (`meeting / deepWork / waiting / video / game / light`) and on-demand LLM `judgeSituation()` (`quiet / hold / free`) intersect conservatively via `stricter(a, b)` to yield `Allow { speak, bubble, idleAct }`.

---

### 2. Behavior Arbitration, Multi-Engine Pet & Spatial I/O

<p align="center">
  <img src="./docs/showcase/03-embodiment-spatial.png" width="100%" alt="Figure 3 · BehaviorDirector, Multi-Engine Embodiment & Local Spatial I/O" />
</p>

- **Layered Channel Ownership**: `AttentionState`, 24-hour `EmotionLease`, `MouthEnvelopeTracker`, and touch hitboxes flow into `BehaviorDirector`, are arbitrated by `BehaviorArbiter` (`ChannelOwnershipPolicy`) and `RealTakeoverGate` (`ParameterOwnershipGuard`) to prevent motion conflicts, and dispatch through `RendererBehaviorFacade`.
- **Multi-Engine Renderer Backends**: Ships with the original MIT-licensed **real-time 2D layered mesh avatar `by107 · Winter J4`** (transparent Three.js canvas + 5 hand-painted gesture layers + live lip-sync, gaze, and physics sway), and supports local **2D Sprite sheets (44-slot state machine)**, **VRM (Three.js)**, **MMD (PMX / VMD)**, and optional `.iki` imports. An optional MIT `Live2DBehaviorAdapter` glue interface is also provided (without proprietary Live2D SDK files).
- **Zero-Occlusion Window FSM**: Stays transparent on desktop (`FloatingActive`, with interactive todo/weather/approval bubbles), docks into a slim edge tab when dragged to screen edges (`EdgeDocked`), and hands reminders off to an OLED desk screen during fullscreen focus (`FullscreenIdle`).
- **Local-Only Vision & Spatial Controls**: The camera is off by default and releases its OS device handle immediately when Privacy Lock activates; all inference stays on local CPU with zero raw frame upload. Supports seat/away/bystander detection, item-location memory, a **7.5 MB CPU MediaPipe 6-sector air-gesture radial wheel (`AirRemoteDock`)**, and a **click-through Show-Only overlay (`OverlayApp`)** that highlights UI targets without stealing mouse focus.

<details>
<summary>Quick interactions & voice command examples</summary>

| Scenario | Interaction or Example Command |
| --- | --- |
| **Hitbox / head-pat** | Click head, cheeks, hands, or body; rub across the top of the head to pet |
| **Open console / search** | Double-click pet or click system tray icon; press `Ctrl+K` inside console |
| **Edge dock** | Drag pet to left or right screen edge to dock; drag back to restore |
| **Go-out checklist** | "I'm heading out" / "Getting ready to leave" |
| **Item location memory** | "I put my access card next to the pen holder" / "Where are my earbuds?" |
| **Pre-meet brief** | "I'm meeting Alex soon, give me a quick brief" |
| **Smart watchers** | "Watch train tickets after the 24th" / "Watch these headphones below 1500" / "I bought it" |
| **Multi-step goal plan** | "Plan a weekend trip at the end of the month" / "Hotel is booked" |
| **Cross-device edit relay** | Send from phone: "Continue draft: tighten paragraph three" -> routes to PC draft |
| **Smart home** | "Turn off the desk lamp" / "Set desk light to 40%" |
| **Privacy lock** | "Turn on privacy mode" / "Turn off privacy mode" |

</details>

---

### 3. Offline Voice DSP & Four-Device Encrypted Sync

<p align="center">
  <img src="./docs/showcase/04-voice-multidevice-topology.png" width="100%" alt="Figure 4 · Adaptive Voice DSP Pipeline & Four-Device Encrypted Topology" />
</p>

- **Low-Footprint Local CPU Voice Chain**: Sliding-window multi-mic deduplication across PC, phone, and watch → **Silero VAD** + **GTCRN** denoising → **3D-Speaker** owner verification & familiar voiceprint book → **Smart Turn v3.2** semantic turn detection → **SenseVoice** offline multilingual ASR + Edge / cloud / local **MeloTTS**. Unplugging headphones triggers an instant global mute.
- **Three-Mode Ambient Policy (`AmbientPolicy`)**: `solo` allows wake-free conversation with third-party mention disambiguation; `social` restricts replies to direct calls when bystanders or other voiceprints appear; `quiet_office` suppresses TTS and displays a silent 4-second `listen_skipped` cue on screen when the owner speaks without calling the pet.
- **Dual-Channel Encrypted Topology (`DEVICE_PROTOCOL`)**: Prefers sub-10 ms **LAN `AES-256-GCM`** E2E encryption on the same Wi-Fi (keys exchanged via QR pairing), automatically failing over off-LAN to a self-hosted zero-knowledge **`wss://` relay with mandatory TLS SHA-256 certificate pinning**. Includes a persistent outbox, session-level single-device deduplication, and multi-device timezone consensus. See [DEVICE_PROTOCOL.md](./docs/DEVICE_PROTOCOL.md).

| Device | Capabilities | Transport & Security |
| --- | --- | --- |
| **Windows Desktop Hub (Tauri 2)** | Transparent pet, 6-section console, cognitive runtime, offline ASR & file index | Loopback `127.0.0.1:18765` + Nonce anti-replay |
| **Android Phone Client** ([Partita-Mobile](https://github.com/by107-xun/Partita-Mobile)) | AR photo companion, offline audio recorder, parcel/SMS/notif sync, cross-device edit relay, location & health | LAN `AES-256-GCM` / `wss://` pinned relay |
| **Wear OS Watch Client** ([Partita-Mobile](https://github.com/by107-xun/Partita-Mobile)) | Wrist voice trigger, light nudges, HR / HRV / sleep metrics & barometric floor cues | Paired via phone or standalone token |
| **OLED Desk Screen (Tablet)** | Pure-black low-power clock, schedule & todo board, fullscreen silent handoff | Authorized LAN push |

---

### 4. Isolated Memory, Belief Revision, People Graph & Reports

<p align="center">
  <img src="./docs/showcase/05-memory-belief-reports.png" width="100%" alt="Figure 5 · Memory Isolation, BeliefRevision, People Graph & Snowball Reports" />
</p>

- **Contamination Firewall**: High-noise external fragments (web pages, screen captures, notifications, external messages) stay quarantined in `observed.db` for on-demand citation only and never inject directly into the core persona prompt. Personal memory lives in `memory.db` across three tiers: **L3 Hard Rules & Boundaries** (highest priority), **L2 Episodic Events** (FTS5 + `sqlite-vec` hybrid recall with time decay), and **L1 Core Profile Facts** (pinnable, topic-gated recall).
- **Versioned Belief Revision (`server/cognition/belief/`)**: Instead of blindly overwriting text, `BeliefRevision` updates `BeliefStore` against `EvidenceStore` using explicit operations (`supersede`, `contradict`, `merge`, `split`, `relabel`, `invalidate`, `expire`) with calibrated `[0, 1]` confidence.
- **People Graph & 30-Second Pre-Meet Brief (`people.db`)**: Tracks relationships, bound voiceprints, shared memories, shortest relation paths, and QR contact cards; synthesizes a 4-part briefing (identity overlap, preferences/taboos, last conversation, open commitments) before calls or meetings.
- **Snowball Periodic Reports & Open Export**: Denoises todos, app time, sleep (with late backfill), mood, and parcel/spend logs, then rolls them up incrementally from **Daily → Weekly → Monthly/Quarterly → Yearly** without rescanning raw logs or clobbering manual annotations. Exports cleanly to **Markdown, JSON, Obsidian vaults**, and long-image posters.

---

### 5. Multi-Source `EventCard` Fusion, Disambiguation & Watchers

<p align="center">
  <img src="./docs/showcase/06-event-fusion-proactive.png" width="100%" alt="Figure 6 · Multi-Source EventCard Fusion, Role Disambiguation & Proactive Closure" />
</p>

- **Optional Input Connectors**: Indexes local files (`PDF / Office / 7z / RAR`), multi-mic recordings, IMAP / Gmail mailboxes, mobile calendars and timetables, parcel pickup notices, and the built-in local bookmarks/notes library (internal module `rana`, with local encrypted credentials). An open channel protocol is also provided for users who wish to bridge their own social messaging adapters (see [CHANNEL_PROTOCOL.md](./docs/CHANNEL_PROTOCOL.md)).
- **Disambiguation & Provenance DAG**:
  - **Role Attribution (`mySlots`)**: Separates tasks claimed/accepted by the owner from teammate duties or jokes (`notMine`), keeping unaccepted tasks out of your personal todo list.
  - **Polymorphic Matter Splitting (`mattersConflict()`)**: Splits identically named duties across different locations, schedules, or roles into separate cards to stop cross-talk.
  - **Parcel Ad Filtering & Auto Write-Off (`isPromoNotification()`)**: Strips promotional noise, splits multi-parcel codes, and retires items once picked up.
  - **Unified Material Bundles (`EventCard` · `attachMaterials()`)**: Links todos, discussion notes, local files, recording transcripts, and bookmark notes under one `EventCard`, preserving raw quotes and timestamps for 1-click rollback.
- **Proactive Closure**: Combines `EventCard` bundles and `EventOffers` with **`SmartWatchers`** (ticket release, price drops, threshold alerts that auto-close once satisfied), **`EventProgress`** multi-week milestones, and a **30-second nightly safety-net card** (capped at 5 low-confidence promises, auto-clearing at midnight).

---

### 6. Dual-Track GUI Routing, Approval Gate & Bidirectional MCP

<p align="center">
  <img src="./docs/showcase/07-dual-gui-mcp.png" width="100%" alt="Figure 7 · Dual-Track GUI Execution Router, 3-Tier Risk Gate & Bidirectional MCP" />
</p>

- **Fast-Path + Dual-Track GUI Execution**: Common local intents (weather, todos, lights, watchers) resolve in 0 ms via the local fast-path. Complex automation splits cleanly:
  - **Track A · Playwright (Headless Web)**: Preferred for locked-screen, unattended, or structured DOM / accessibility-tree tasks with zero mouse stealing.
  - **Track B · MiniSkydive (Native Desktop Vision)**: Optional local visual-grounding ReAct agent for native desktop apps with circuit-breaker fallback; completion or pause states report back consistently via `buildMiniSkydiveOutcomeReport()` + `quickReply` and retire matching promises.
- **3-Tier Risk & Approval Gate**: `Tier 1` read-only queries auto-allow with trace logging; `Tier 2` local writes prompt via bubble/modal confirmation; `Tier 3` outbound or high-risk actions require explicit approval and hard-block under Privacy Lock.
- **Bidirectional MCP (`partita-context`)**: Partita acts as an MCP Client for local tools and exposes **10 strictly read-only, redacted context tools** so **Claude Code, Codex CLI, Cursor, Antigravity, or dsh** can read your real local state without manual copy-pasting:

```json
{
  "mcpServers": {
    "partita-context": {
      "command": "node",
      "args": ["<PARTITA_DIR>/server/partitaContextMcp.mjs"],
      "env": {
        "PARTITA_BRAIN_PORT": "18765"
      }
    }
  }
}
```

| Tool Name | Purpose |
| --- | --- |
| `partita_get_event_bundle` | Aggregates a full `EventCard` bundle (todos, `mySlots`, notes, transcripts, local files & bookmark summaries) |
| `partita_now_context` | Returns live context snapshot: activity, weather, next 48h calendar, open todos, parcels & watches |
| `partita_get_todos` | Queries open todos and division ledger (`mySlots`) by keyword or status |
| `partita_search_memory` | Searches `memory.db` profile facts, episodes, hard rules & entity graph |
| `partita_get_person_brief` | Generates a 30-second Pre-Meet Brief for a specific contact |
| `partita_list_watches` | Lists active `SmartWatchers` (tickets, prices, custom metrics) |
| `partita_list_goal_plans` | Lists multi-step life/project goal plans and next milestones |
| `partita_get_daily_report` | Fetches daily report (`latest` / live `today` preview / `yesterday` / `YYYY-MM-DD`) |
| `partita_list_reports` | Queries multi-granularity snowball reports (`daily / weekly / monthly / quarterly / yearly`) |
| `partita_search_rana` | Read-only FTS5 search across the built-in local bookmarks library (`rana` module) |

> When Privacy Mode is enabled, all `127.0.0.1` context endpoints immediately reject reads with **`HTTP 423 Locked`**. See [skills/partita-context/SKILL.md](./skills/partita-context/SKILL.md).

---

### 7. Extensions, Modular Tiers & Security Engineering

<p align="center">
  <img src="./docs/showcase/08-living-modular-engineering.png" width="100%" alt="Figure 8 · Cyber-Physical Extensions, Modular Packaging & Zero-Leak CI Engineering" />
</p>

- **Cyber-Physical, Co-op Game & Virtual Extensions**:
  - **Home Assistant (LAN Only)**: Automates desk lamps, OLED display wake, and away power-off from presence, lux, and location; security devices (locks/alarms) are blocked from auto-triggering by default.
  - **Co-op Game AI Teammate (`server/gameTeammate/`)**: Direct in-game voice bypasses game mute to coordinate as an independent player in **Stardew Valley (SMAPI)** and **Minecraft (Mineflayer)**, or switches to low-intrusion solo banter mode.
  - **VRChat OSC & Living Rhythm**: Streams emotion, mouth, and pose parameters over VRChat OSC; supports scoped Persona Studio profiles, 24-hour circadian wellness nudges, and quota-capped trend learning.
- **Dynamic RAM Eviction & Zero-Leak CI**: Local inference models unload back to `0 MB` after an Idle TTL so lightweight laptops stay responsive. Releases pass a 5-stage pipeline: `check:leaks` secret/PII/IP gate, dual Node + Vue typechecking, 3,700+ unit/eval tests, and SHA-256 verified artifacts.

---

## Console Navigation (6 Sections)

The console header toggles between **Compact View (13 everyday pages)** and **Full View**:

| Section | Pages |
| --- | --- |
| **Today** | Daily Overview · Action Inbox · Chat · Periodic Reviews |
| **Tasks** | Todos & Reminders · Courses & Projects (`EventCard`) · Workbench / Permissions |
| **Knowledge** | Lectures & Recordings · Observed Store (`observed.db`) · Local File Index / Screen Time |
| **Companion** | Memories (`memory.db`) · People Graph (`people.db`) · Personas · Companion Rhythm |
| **Connections** | Social Bridges (Optional) · Phone / Watch / Desk Screen · Vision & Gestures · Smart Home · Mail & Extensions |
| **System** | Avatar Tuning · Voice & TTS · Modules & Models · Health, Logs & Backup/Restore |

---

## Quick Start

### Option 1: Windows Installer (Recommended)

1. Download the 64-bit Windows installer (`Partita_*-setup.exe`) from [GitHub Releases](https://github.com/by107-xun/Partita/releases). It bundles the runtime and the default `by107` avatar—no admin privileges, Node.js, or Python required.
2. Launch Partita and double-click the pet (or click the tray icon) to open the **Partita Console**.
3. Follow the onboarding wizard to pick a hardware tier, toggle optional connectors, and enter one OpenAI-compatible API key (OpenAI, DeepSeek, SiliconFlow, Qwen, etc.).

### Option 2: Run from Source

Requirements: **Node.js `>= 22.15`** (plus **Rust stable** to build the Tauri 2 desktop shell).

```bash
git clone https://github.com/by107-xun/Partita.git
cd Partita

# 1. Configure at least one LLM API key
cp .env.example .env

# 2. Install dependencies
npm install

# 3. Start Vite frontend + Node.js 22 local brain
npm run dev

# Or launch the full Tauri 2 transparent desktop app
npm run tauri dev
```

---

## Modular Packaging & Hardware Tiers

Optional connectors and local AI weights can be installed or uninstalled on demand inside **System → Modules & Models** (stored in the user cache directory so app upgrades preserve them):

| Preset Tier | Target Host | Est. Size | Idle RAM | Included Capabilities |
| --- | --- | ---: | ---: | --- |
| **Lite** | 8 GB Laptop / No dGPU | ~55 MB | ~220 MB | Core pet, 4 SQLite DBs, MCP & cloud LLM; heavy scanners and local models off |
| **Standard (Recommended)** | 16 GB Office PC | ~115 MB | ~480 MB | Local files, gated workbench, multi-device sync, smart home & offline voice/search |
| **Pro** | 16 GB+ Dev Machine | ~460 MB | On-demand | Full connectors + offline MeloTTS + MediaPipe hand wheel + built-in bookmarks library |

---

## Tech Stack & Repository Layout

| Layer | Technologies |
| --- | --- |
| **Desktop Shell** | Tauri 2 (Rust) · Windows Job Object Sidecar Supervision · System Tray |
| **Frontend** | Vue 3 · TypeScript · Vite |
| **Avatar Rendering** | Three.js 2D Layered Mesh (built-in Winter J4) · VRM (`@pixiv/three-vrm`) / MMD · 2D Sprite · Optional `.iki` / local Live2D glue |
| **Local Runtime** | Node.js 22+ · TypeScript (`tsx` / `esbuild`) · WebSocket + HTTP |
| **Storage & Search** | `better-sqlite3` (WAL) · SQLite FTS5 · Optional `sqlite-vec` + `@huggingface/transformers` |
| **Voice & Protocols** | `msedge-tts` · `sherpa-onnx-node` · `@agentclientprotocol/sdk` · MCP |

```text
.
├── src/                  # Vue 3 frontend (built-in Winter J4 stage src/j4/, bubbles, OverlayApp, AirRemoteDock, 6-section console)
├── src-tauri/            # Tauri 2 Rust shell (transparent window, tray, Windows Job Object cleanup)
├── server/               # Node.js 22 local cognitive brain
│   ├── runtime/          # EventNormalizer · RuntimeStateReducer · ContextAssembler · BehaviorDirector
│   ├── attention/        # ACT-R AttentionShadow · WorkMode · judgeSituation() interruption control
│   ├── cognition/        # BeliefRevision · BeliefStore · EvidenceStore
│   ├── observed/         # EventCard · EventTodo · material attachment & quarantined observed.db
│   ├── goals/            # EventOffers · EventProgress · SmartWatchers
│   ├── voice/            # Silero VAD / GTCRN / 3D-Speaker / Smart Turn / AmbientPolicy
│   ├── devices/          # Playwright / MiniSkydive bridges · Home Assistant · device protocol
│   └── gameTeammate/     # Stardew Valley (SMAPI) & Minecraft (Mineflayer) co-op adapters
├── shared/               # Shared WebSocket protocol & behavior type definitions
├── public/               # Static assets & icons (public/models/by107/)
├── skills/               # External agent skill manifest (skills/partita-context/SKILL.md)
├── scripts/              # Packaging, module builder, smoke tests & check:leaks gate
└── docs/                 # User guide, protocols & 8 architecture figures (docs/showcase/)
```

### Common Commands

```bash
# Server & frontend typechecks
npm run typecheck:server
npx vue-tsc --noEmit

# Automated tests & zero-leak security gate
npm run eval:smoke
npm run test:ci-extended
npm run test:runtime
npm run check:leaks

# Build packaged release & cold-start smoke test
npm run build:packaged
npm run smoke:packaged
```

---

## Privacy, Security & Compliance

- **Loopback by default**: Services bind strictly to `127.0.0.1`; LAN probes are rejected unless companion pairing is enabled, and public relays enforce TLS certificate pinning, token auth, and nonce anti-replay.
- **One-click Privacy Lock**: Immediately returns `HTTP 423` on external context reads, releases camera OS handles, and halts desktop vision automation.
- **Zero-leak CI gate**: `.env`, API keys, SQLite databases, voiceprints, and personal history are excluded in `.gitignore` and enforced by `npm run check:leaks` locally and in GitHub Actions.
- **Windows SmartScreen**: Community builds are unsigned and may show an "Unknown publisher" warning on first run. All release binaries are built transparently via [GitHub Actions](https://github.com/by107-xun/Partita/actions) with `SHA256SUMS.txt`.
- **Optional external integrations**: Social messaging bridges, Home Assistant, and MiniSkydive are user-configured external integrations; this repository neither bundles proprietary software nor provides private social database readers. Always follow each platform's terms of service.
- **Open-source assets & optional Live2D**: This repository contains only MIT-licensed code and original avatars (`by107`, `云团子`), with no proprietary Live2D SDK or third-party models. To enable local Live2D `.model3.json` rendering under Live2D's official license, place `CubismWebFramework` in `vendor/CubismWebFramework/`, `live2dcubismcore.min.js` in `public/live2dcubismcore.min.js`, and follow [`scripts/optional-live2d/officialModel.cubism.ts`](./scripts/optional-live2d/officialModel.cubism.ts).

---

## Acknowledgments

### AI Partners Along the Journey

From the earliest prototype to this cross-device release, Partita was built side-by-side with these AI models for architecture, coding, debugging, and iteration:

- **Claude**: Opus 5 / 5.1 / 5.2 / 5.5, Fable 5 / 5.1 / 5.2
- **GPT**: GPT-5.6 Sol / 5.6 Astra, 6 Sol, 6.1 Sol / 6.1 Astra, 6.2 Astra, 6.3 Astra
- **Gemini**: Gemini 3.1 Pro, Gemini 4 Neon
- **DeepSeek**: DeepSeek (v4–v4.1)
- **Qwen**: Qwen3.5-4B, Qwen3-VL-30B-A3B-Instruct

### Open-Source Projects & Inspiration

Thanks to the open-source projects, toolchains, and cognitive research that power or inspired Partita:

- **Desktop & Storage**: [Tauri 2](https://v2.tauri.app/), [Vue 3](https://vuejs.org/), [better-sqlite3](https://github.com/WiseLibs/better-sqlite3), [sqlite-vec](https://github.com/asg017/sqlite-vec), [Transformers.js](https://github.com/huggingface/transformers.js) (`bge-small-zh`)
- **Embodiment & Spatial I/O**: [Three.js](https://threejs.org/) (built-in Winter J4 2D mesh rig & 3D stage), [`@pixiv/three-vrm`](https://github.com/pixiv/three-vrm), [`@yohawing/three-mmd-loader`](https://github.com/yohawing/three-mmd-loader), [`@ikijs/engine`](https://www.npmjs.com/package/@ikijs/engine) (optional import), [MediaPipe Hand Landmarker](https://developers.google.com/mediapipe)
- **Offline Voice & Audio**: [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), [Silero VAD](https://github.com/snakers4/silero-vad), [GTCRN](https://github.com/Xiaobin-Rong/gtcrn), [3D-Speaker](https://github.com/modelscope/3D-Speaker), [Smart Turn](https://github.com/pipecat-ai/smart-turn), [SenseVoice](https://github.com/FunAudioLLM/SenseVoice), [MeloTTS](https://github.com/myshell-ai/MeloTTS), [aec3](https://crates.io/crates/aec3), [msedge-tts](https://github.com/andresaya/msedge-tts)
- **Cognitive Architecture & Agent Protocols**: **ACT-R** cognitive architecture (base-level activation decay & attention competition), [Model Context Protocol (MCP)](https://modelcontextprotocol.io/), [Agent Client Protocol (ACP)](https://github.com/agentclientprotocol/typescript-sdk), [Playwright](https://playwright.dev/), [`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh), and desktop visual-agent ideas (MiniSkydive)
- **Environment & Co-op Ecosystem**: [Home Assistant](https://www.home-assistant.io/), [SMAPI](https://smapi.io/), [Mineflayer](https://github.com/PrismarineJS/mineflayer), [VRChat OSC](https://docs.vrchat.com/docs/osc-overview)

---

## Documentation & License

- Full User Guide (Chinese): [docs/USER_GUIDE.md](./docs/USER_GUIDE.md)
- Channel Protocol: [docs/CHANNEL_PROTOCOL.md](./docs/CHANNEL_PROTOCOL.md)
- Device Protocol: [docs/DEVICE_PROTOCOL.md](./docs/DEVICE_PROTOCOL.md)
- External Agent Context Skill: [skills/partita-context/SKILL.md](./skills/partita-context/SKILL.md)
- License: [MIT License](./LICENSE)
