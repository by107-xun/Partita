<div align="center">

<img src="./public/models/by107/ico_by107.webp" width="160" alt="Partita" />

# Partita

**本地优先（Local-First）的桌面伴侣与个人助手系统**

**简体中文** | [English](./README_EN.md) | [手机 / 手表伴侣仓 (Partita-Mobile)](https://github.com/by107-xun/Partita-Mobile)

Windows 透明桌宠 · 事件与 ACT-R 注意力引擎 · 本地隔离 SQLite 记忆 · 手机 / 手表 / 副屏协同 · `partita-context` 只读 MCP

[![Partita CI](https://github.com/by107-xun/partita/actions/workflows/ci.yml/badge.svg)](https://github.com/by107-xun/partita/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/by107-xun/partita?include_prereleases&label=Release)](https://github.com/by107-xun/partita/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.15%2B-339933.svg)](https://nodejs.org/)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB.svg)](https://v2.tauri.app/)
[![Vue 3](https://img.shields.io/badge/Vue-3.x-42b883.svg)](https://vuejs.org/)

[总体架构](#总体架构) · [认知内核](#1-认知内核事件流act-r-注意力与打断控制) · [桌宠与交互](#2-行为仲裁多引擎桌宠与空间交互) · [语音与多端](#3-离线语音链路与四端加密通信) · [记忆与复盘](#4-分库记忆信念修正人物图谱与周期复盘) · [信息整理](#5-多源信息整理分工消歧与主动盯守) · [GUI 与 MCP](#6-双轨-gui-执行审批闸门与双向-mcp) · [扩展与工程](#7-场景扩展模块化分级与安全工程) · [快速上手](#快速上手) · [致谢](#致谢)

</div>

---

Partita 运行在你的本机电脑上，由 Tauri 2 透明桌面窗口、Vue 3 控制台和 Node.js 22 本地服务组成。个人记忆、日程、文档索引与复盘记录全部存放在本地 SQLite 中，自带任意 OpenAI 兼容 API Key 即可启动，离线语音与检索模块按需安装。

## 总体架构

<p align="center">
  <img src="./docs/showcase/01-system-architecture.png" width="100%" alt="Figure 1 · Partita Local-First Cognitive Architecture Overview" />
</p>

系统分为三层：左侧采集桌面、语音、邮箱、文档与可选外部消息源；中间是监听 `127.0.0.1:18765` 的本地认知服务与四个物理隔离的 SQLite 库；右侧驱动桌面形象、手机/手表/副屏、家居或游戏连接器，并通过只读 MCP 向外部 AI 工具提供上下文。所有外发与写操作都受底部回环监听、`HTTP 423` 隐私锁和三层审批闸门约束。

### 日常使用场景

- **出门前**：说一句「我要出门了」，汇总当前天气、待取快递、未来 48 小时日程，以及你之前交代记下的物品位置（钥匙、耳机、门禁卡等）。
- **上课 / 办公时**：结合课表与电脑状态切入 `quiet_office` 静默档，禁止语音外放；你在未点名情况下开口时，界面会给 4 秒无声提示说明已静默。同时支持离线录音转写与本机文档索引，把同一课程或项目的资料归在一起。
- **零碎事务与盯守**：过滤菜鸟广告与重复取件通知；替你盯着车票开售日期、商品降价或关注阈值，识别已买票或取走快递后自动结束提醒。
- **回家与睡前**：按在座状态、照度或回家定位联动内网 Home Assistant 控灯；拔出耳机立刻静音防外放；睡前弹出 30 秒待办对账卡确认当天可能漏记的口头承诺，并按日、周、月、季、年逐级生成复盘。

---

## 核心架构与功能

### 1. 认知内核：事件流、ACT-R 注意力与打断控制

<p align="center">
  <img src="./docs/showcase/02-attention-event-runtime.png" width="100%" alt="Figure 2 · Cognitive Kernel: Event Normalization, ACT-R Attention & Interruption Arbitration" />
</p>

- **事件归一化与状态规约（`server/runtime/`）**：各路输入先经 `EventNormalizer` 补齐 `EventId`、钳制超过 5 秒的未来时钟偏斜并校验序号，再由纯函数 `RuntimeStateReducer` 合并为统一运行状态 `CharacterRuntimeState`（包含 `affect`、`activity`、`attention`、`ongoing`）。
- **预算受控的上下文装配（`ContextAssembler`）**：固定保留人格设定（`persona:core`）和当前状态（`runtime:state`），对其余候选记忆与事件按 `ContextPolicy` 评分、`contextTextSimilarity` 去重，并在字符与块数上限内裁剪，同时留存 `ContextTrace` 方便排查。
- **ACT-R 注意力竞争（`server/attention/`）**：`EVENT`、`STATE`、`GOAL`、`OBLIGATION` 四类候选按 ACT-R 幂律基底激活（`d = 0.5`）、刺激度与紧急度计分，扣除 10 分钟习惯化惩罚和 60 秒返回抑制（`IOR`），给未完成事项保留 `0.25` 托底分，再与按 `RENT = 0.12` 衰减的现役焦点和 `0.15` 切换代价比较。主人主动发声等高优先级信号（`INTERRUPT_AT ≥ 0.7`）会直接抢占焦点。
- **多端情境判断与打断矩阵**：收集附带 `[出处 | 设备 | 时效]` 的多端 `Evidence[]`，将规则判断的 `workModeOf()`（`meeting / deepWork / waiting / video / game / light`）与冲突时触发的 `judgeSituation()`（`quiet / hold / free`）经 `stricter(a, b)` 取更严格的一侧，得出 `Allow { speak, bubble, idleAct }` 权限，决定此刻能否出声、弹气泡或做闲置动作。

---

### 2. 行为仲裁、多引擎桌宠与空间交互

<p align="center">
  <img src="./docs/showcase/03-embodiment-spatial.png" width="100%" alt="Figure 3 · BehaviorDirector, Multi-Engine Embodiment & Local Spatial I/O" />
</p>

- **动作通道仲裁**：`AttentionState`、24 小时情绪精力（`EmotionLease`）、音频口型包络（`MouthEnvelopeTracker`）和鼠标触摸事件进入 `BehaviorDirector` 生成草稿，由 `BehaviorArbiter` 与 `RealTakeoverGate` 协调通道归属，避免口型、待机和交互动作互相覆盖，最后经 `RendererBehaviorFacade` 发给前端舞台。
- **多引擎形象支持**：默认内置原创 MIT 许可 **2D 实时分层网格形象 `by107 · 冬装 J4`**（Three.js 透明画布 + 5 套手绘日常动作层 + 实时口型/凝视/物理摇曳），同时支持导入本地 **2D 精灵表（44 槽状态机）**、**VRM（Three.js）**、**MMD（PMX / VMD）** 与 `.iki` 模型。仓库内也保留了 MIT 许可的 `Live2DBehaviorAdapter` 可选本地适配层（不含 Live2D 专有 SDK）。
- **零遮挡窗口状态机**：平时透明悬浮（`FloatingActive`，可在气泡里直接勾选待办、看天气或点审批），拖到屏幕左右边缘自动缩成贴边小窗（`EdgeDocked`），全屏工作或看片时切入静默态并交由平板副屏承接提醒（`FullscreenIdle`）。
- **本机视觉与空间交互**：摄像头默认关闭，开启隐私模式立刻释放系统设备句柄，所有检测均在本机 CPU 完成、不上传原始画面。支持入座/离席/旁人检测、物品摆放记忆、**MediaPipe 7.5 MB 隔空手势 6 扇区轮盘（`AirRemoteDock`）**，以及不抢占键鼠焦点的 **Show-Only 透明画布标注（`OverlayApp`）**。

<details>
<summary>展开查看桌宠快捷交互与常用口令</summary>

| 场景 | 交互方式或示例口令 |
| --- | --- |
| **部位互动 / 摸头** | 单击头、脸颊、手、身体触发动作与气泡；头顶来回轻划触发摸头反应 |
| **打开控制台 / 搜索** | 双击桌宠或点系统托盘图标；控制台内按 `Ctrl+K` 搜索功能 |
| **贴边隐藏** | 拖到屏幕左/右边缘自动吸附贴边，拖回桌面恢复 |
| **出门检查** | 「我要出门了」「准备出发了」 |
| **物品位置记忆** | 「我把门禁卡放书桌右侧笔筒旁了」 / 「我耳机放哪了？」 |
| **见面前小抄** | 「一会儿要见 XX，帮我整理一下小抄」 |
| **长期盯守** | 「帮我盯一下 24 号及以后的车票」「帮我盯一下这款耳机降到 1500 以下」「我买好了」 |
| **多步计划** | 「帮我规划一个月底短途旅行计划」「住宿订好了」 |
| **跨端续改** | 手机发「继续改稿：把第三段改得更简洁」→ 自动归入电脑端对应草稿 |
| **智能家居** | 「把台灯关了」「开灯调到 40% 亮度」 |
| **一键隐私** | 「开启隐私模式」 / 「关闭隐私模式」 |

</details>

---

### 3. 离线语音链路与四端加密通信

<p align="center">
  <img src="./docs/showcase/04-voice-multidevice-topology.png" width="100%" alt="Figure 4 · Adaptive Voice DSP Pipeline & Four-Device Encrypted Topology" />
</p>

- **本地 CPU 语音处理**：PC、手机和手表多麦输入先按时间窗去重，依次经过 **Silero VAD** 端点检测、**GTCRN** 降噪、**3D-Speaker** 声纹认主、**Smart Turn v3.2** 停顿防抢话判断和 **SenseVoice** 多语离线转写；语音回复支持在线 Edge TTS、云端音色或本地 **MeloTTS**。拔掉耳机时会立即静音，避免突然外放。
- **三档环境策略（`AmbientPolicy`）**：独处时走 `solo` 免唤醒直接对话；检测到他人声纹或摄像头有旁人时收紧为 `social`（仅回应直呼）；上课或办公切入 `quiet_office`，禁止外放并在未点名发言时于界面显示 4 秒无声 `listen_skipped` 提示。
- **四端加密通信（`DEVICE_PROTOCOL`）**：同 Wi-Fi 下通过扫码配对密钥走局域网 **AES-256-GCM** 直连，离家后自动切到**强制 TLS SHA-256 证书固定**的自建公网零明文中转（`wss://`）。服务端配有持久化发件箱、单设备会话级去重（同挂 LAN 与 Relay 只发一份）和多端时区表决。协议细节见 [DEVICE_PROTOCOL.md](./docs/DEVICE_PROTOCOL.md)。

| 设备端 | 主要能力 | 通信方式 |
| --- | --- | --- |
| **Windows 桌面端（Tauri 2）** | 透明桌宠、6 分区 Web 控制台、本地服务、离线语音与文件索引 | 本机回环 `127.0.0.1:18765` + Nonce 防重放 |
| **Android 手机端**（[Partita-Mobile](https://github.com/by107-xun/Partita-Mobile)） | 实景 AR 合影、离线随身录音、快递/短信/通知同步、跨端续改、定位与健康 | LAN `AES-256-GCM` 直连 / `wss://` 证书固定中转 |
| **Wear OS 手表端**（[Partita-Mobile](https://github.com/by107-xun/Partita-Mobile)） | 抬腕语音、轻提醒、心率 / HRV / 睡眠体征与气压楼层辅助判定 | 随手机或独立令牌接入 |
| **OLED 桌面副屏（平板 / 闲置屏）** | 纯黑低功耗时钟、日程待办、全屏静默时接管提醒展示 | 局域网授权推送 |

---

### 4. 分库记忆、信念修正、人物图谱与周期复盘

<p align="center">
  <img src="./docs/showcase/05-memory-belief-reports.png" width="100%" alt="Figure 5 · Memory Isolation, BeliefRevision, People Graph & Snowball Reports" />
</p>

- **外部见闻与核心记忆分库**：网页、录屏、通知与外部对话碎片存放在 `observed.db`，仅用于按需查证，不直接写入核心画像提示词。个人核心记忆存放在 `memory.db`，分三层管理：**L3 行为规则与边界**（最高优先、不随对话遗忘）、**L2 经历事件**（SQLite FTS5 + `sqlite-vec` 混合检索、自然衰减）和 **L1 核心画像事实**（支持置顶、按话题按需召回）。
- **版本化信念修正（`server/cognition/belief/`）**：记忆更新不是简单覆盖旧文本，而是基于 `EvidenceStore` 证据执行 `BeliefRevision`（`supersede / contradict / merge / split / relabel / invalidate / expire`），保留 `[0, 1]` 置信度与历史版本。
- **人物图谱与 30 秒见面前小抄（`people.db`）**：记录联系人关系、声纹绑定、共同经历、最短关系路径与资料卡二维码。通话或见面前可一键生成 30 秒小抄，列出身份交集、偏好雷区、上次聊到哪里以及未完承诺。
- **滚雪球周期复盘与导出**：把待办完成、用机时长、睡眠（支持延迟补传回填）、情绪与物流收支去噪后，按 **日 → 周 → 月/季 → 年** 逐级汇总，不重复扫描原始日志，也不覆盖你的手工批注。支持导出 **Markdown / JSON / Obsidian 笔记**和复盘长图。

---

### 5. 多源信息整理、分工消歧与主动盯守

<p align="center">
  <img src="./docs/showcase/06-event-fusion-proactive.png" width="100%" alt="Figure 6 · Multi-Source EventCard Fusion, Role Disambiguation & Proactive Closure" />
</p>

- **可按需接入的信息源**：支持本机文档（PDF / Office / 7z / RAR）、多麦录音转写、IMAP / Gmail 邮箱、手机日历与课表、菜鸟/短信快递、内置本地收藏库（内部模块名 `rana`，支持 B 站扫码与抖音登录，凭证加密存本机），也提供开放渠道协议，用户可按需自行尝试连接常用社交软件消息源（见 [CHANNEL_PROTOCOL.md](./docs/CHANNEL_PROTOCOL.md)）。
- **防误抽与防串台治理**：
  - **分工归属识别（`mySlots`）**：多人讨论时区分「本人认领 / 抽签中签 / 明确同意」与「队友负责 / 开玩笑」，明确属于他人的子项记入分工账本（`notMine`），不误加进个人待办。
  - **多态事项拆档（`mattersConflict()`）**：同名但地点、时段或职责不同的事务拆为独立档案，避免待办混在一起。
  - **快递广告过滤与自动销账（`isPromoNotification()`）**：滤掉积分与促销广告，拆分多件取件码，到达驿站或口头确认取件后自动销账。
  - **课题聚合与原文溯源（`EventCard` · `attachMaterials()`）**：把同一课题下的待办、讨论要点、相关本机文件、录音大纲与本地收藏笔记挂进同一张 `EventCard`，每条变更保留原文时间戳，随时可改定或回退。
- **主动跟进**：除课题材料包与帮办建议（`EventOffers`）外，内置 **`SmartWatchers`** 盯守引擎（车票开售、商品降价、指标波动，买完或达成后自动停盯）、**`EventProgress`** 多周目标拆解，以及**睡前 30 秒兜底对账卡**（汇总当天低置信度口头承诺，上限 5 条，跨天自动清零）。

---

### 6. 双轨 GUI 执行、审批闸门与双向 MCP

<p align="center">
  <img src="./docs/showcase/07-dual-gui-mcp.png" width="100%" alt="Figure 7 · Dual-Track GUI Execution Router, 3-Tier Risk Gate & Bidirectional MCP" />
</p>

- **快车道与双轨 GUI 分流**：天气、待办、控灯、盯守等常见本地指令直接走 0 ms 快车道响应；涉及页面或桌面软件操作时自动分流：
  - **Playwright（后台网页）**：锁屏、无人值守或网页检索/填表优先走后台 DOM 与无障碍树，不抢鼠标键盘；
  - **MiniSkydive（桌面视觉代理）**：需要操作本地原生软件时对接可选本机视觉代理，带异常熔断与降级；完成或受阻时通过 `buildMiniSkydiveOutcomeReport()` 和 `quickReply` 在电脑端语音加气泡汇报结果，并自动清理对应的帮办承诺。
- **三层审批闸门**：只读查询（`Tier 1`）自动放行并记录轨迹；本机写入（`Tier 2`）先弹气泡或窗口确认；外发与高危操作（`Tier 3`）必须显式批准，且在隐私模式下直接拦截。
- **双向 MCP（`partita-context`）**：Partita 既能作为 MCP Client 调用本地扩展服务，也内置 **10 个只读、自动脱敏的上下文工具**，供 **Claude Code / Codex / Cursor / Antigravity / dsh** 直接读取你本机的真实进展，不用每次手动复制聊天和待办。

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

| 工具名 | 用途 |
| --- | --- |
| `partita_get_event_bundle` | 按课题或任务聚合 `EventCard` 材料包（待办、分工、讨论要点、录音、本机文件与本地收藏笔记） |
| `partita_now_context` | 读取当前状态、天气、近 48 小时日程、活跃待办、待取快递与在盯事项 |
| `partita_get_todos` | 按关键词或状态查询活跃待办与分工账本（`mySlots`） |
| `partita_search_memory` | 检索 `memory.db` 长期画像、历史经历、行为规则与实体关系图谱 |
| `partita_get_person_brief` | 生成指定联系人的 30 秒见面前小抄 |
| `partita_list_watches` | 查询车票倒计时、降价阈值与关注指标的 `SmartWatchers` 列表 |
| `partita_list_goal_plans` | 查询多步生活目标计划的拆解步骤与当前进度 |
| `partita_get_daily_report` | 读取指定日期（`latest` / `today` 实时预览 / `yesterday` / `YYYY-MM-DD`）复盘日报 |
| `partita_list_reports` | 查询日 / 周 / 月 / 季 / 年多粒度周期复盘报告 |
| `partita_search_rana` | 只读检索内置本地收藏库（`rana` 模块）笔记与专题摘要（FTS5） |

> 开启隐私模式后，`127.0.0.1` 全部上下文接口立即返回 **`HTTP 423 Locked`** 拒绝读取。详见 [skills/partita-context/SKILL.md](./skills/partita-context/SKILL.md)。

---

### 7. 场景扩展、模块化分级与安全工程

<p align="center">
  <img src="./docs/showcase/08-living-modular-engineering.png" width="100%" alt="Figure 8 · Cyber-Physical Extensions, Modular Packaging & Zero-Leak CI Engineering" />
</p>

- **智能家居、联机游戏与虚拟空间**：
  - **Home Assistant 内网联动**：根据在座、照度与回家定位控制书桌台灯、副屏或离席熄灯，门锁与安防设备默认禁止自动触发。
  - **联机游戏 AI 队友（`server/gameTeammate/`）**：局内语音直达绕过游戏静音限制，支持 **《星露谷物语》（SMAPI）** 与 **《Minecraft》（Mineflayer）** 作为独立角色联机协作；单人游戏时自动切换为不遮画面的轻声接梗模式。
  - **VRChat OSC 与日常陪伴**：双向同步情绪、口型与动作到 VRChat 化身；支持多套独立记忆域的人格卡、24 小时作息与熬夜久坐提醒，以及带每日配额限制的新梗学习。
- **模型内存回收与 CI 安全门禁**：本地推理模型在无任务时按 Idle TTL 自动释放回 `0 MB`，减少低配电脑内存占用；所有代码和发版构建都经过 `check:leaks` 零泄露扫描、Node/Vue 双端类型检查、3,700+ 测试回归和 SHA-256 校验。

---

## 控制台 6 大分区

控制台顶栏可在 **「精简视图（13 项常用页）」** 与 **「完整视图」** 之间一键切换：

| 分区 | 核心页面 |
| --- | --- |
| **今日** | 今日总览 · 待你处理（收件箱确认） · 聊天 · 复盘与报告 |
| **办事** | 待办与提醒 · 课程与课题（`EventCard`） · 任务工作台 / 助手与权限 |
| **资料** | 课和会 / 录音转写 · 见闻库（`observed.db`） · 本机文件索引 / 屏幕时间 |
| **桌宠** | 记忆与回忆（`memory.db`） · 人物与关系图（`people.db`） · 人格与关系 · 陪伴风格与节律 |
| **连接** | 社交软件（可选自配） · 手机 / 手表 / 副屏 · 视觉与手势 · 智能家居 · 邮箱与扩展 |
| **系统** | 形象调参 · 语音与音色 · 模型与模块管理 · 状态、日志与备份恢复 |

---

## 快速上手

### 方式一：下载 Windows 安装包（推荐）

1. 前往 [GitHub Releases](https://github.com/by107-xun/partita/releases) 下载 Windows 64 位安装包（`Partita_*-setup.exe`），已内置运行时与默认形象 `by107`，无需管理员权限，也不用预装 Node.js 或 Python。
2. 启动后双击桌宠或点击系统托盘图标打开 **Partita 控制台**。
3. 按首次启动向导选好硬件档位和需要的模块，填入 1 个 OpenAI / DeepSeek / 硅基流动 / 通义千问兼容 API Key 并测试连通即可使用。

### 方式二：从源码运行

环境要求：**Node.js `>= 22.15`**；编译桌面端壳另需 **Rust stable**。

```bash
git clone https://github.com/by107-xun/partita.git
cd partita

# 1. 复制环境变量模板并填入至少一个大模型 API Key
cp .env.example .env

# 2. 安装依赖
npm install

# 3. 启动前端与本地服务
npm run dev

# 或启动完整 Tauri 2 桌面端（透明桌宠 + 控制台 + 热重载后端）
npm run tauri dev
```

---

## 模块化安装与硬件档位

核心安装包保持精简，重型连接器与本地模型可在「系统 → 模型与设置 → 模块与模型」按需在线安装或卸载（存放在用户缓存目录，升级主程序不丢失）：

| 预设档位 | 适用设备 | 预估体积 | 常驻内存 | 包含内容 |
| --- | --- | ---: | ---: | --- |
| **Lite 轻量版** | 轻薄本 / 8 GB 内存 | ~55 MB | ~220 MB | 核心桌宠、四库 SQLite、MCP 与云端对话，关闭重型扫描与本地模型 |
| **Standard 标准版（推荐）** | 主力办公本 / 16 GB | ~115 MB | ~480 MB | 开启本机文件、受控帮办、跨端同步、智能家居与离线语音/语义检索 |
| **Pro 全功能版** | 16 GB+ 创作者设备 | ~460 MB | 按需峰值 | 全部模块 + 离线 MeloTTS + MediaPipe 隔空手势 + 内置本地收藏库 |

<details>
<summary>展开查看可选功能模块与本地 AI 模型清单</summary>

#### 可选功能模块
| 模块 | 说明 | 体积 | 未启用时表现 |
| --- | --- | ---: | --- |
| 社交软件桥接（用户自配） | 按开放渠道协议自行尝试接入常用社交软件消息与通知 | ~10 MB | 隐藏对应导航、停止后台同步 |
| 本机文件与文档索引 | 常用目录低负载索引，解析 PDF / Office / 7z / RAR | ~16 MB | 隐藏「文件」导航、停止扫描 |
| 帮办自动干活引擎 | 受控命令与文档工作台执行（受三层审批闸门约束） | ~22 MB | 隐藏执行入口、关闭执行权限 |
| 手机 / 手表 / 桌面副屏 | 跨端配对、中转、快递与健康同步、副屏投屏 | ~0.5 MB | 隐藏对应导航页 |
| 内置本地收藏库（`rana` 模块） | 本机内置 B 站扫码/抖音登录、FTS5 收藏库与笔记 | ~0.2 MB | 停止收藏同步 |
| 智能家居 & 虚拟空间 | Home Assistant 控灯/家电与 VRChat OSC 桥接 | ~0.5 MB | 隐藏对应导航页 |
| 视觉感知与隔空手势 | 摄像头离席/物品摆放感知与 MediaPipe 隔空手势轮盘 | ~12 MB | 隐藏「视觉与手势」导航 |
| `by107` 独立形象资源包 | 原创形象的离线资源与图标包（核心包已默认内置冬装 J4 实时网格） | ~3 MB | 使用核心包内置版本 |

#### 可选本地 AI 模型（未安装时自动回落云端或轻量方案）
| 硬件建议 | 模型 | 体积 | 未安装时的替代方案 |
| --- | --- | ---: | --- |
| 轻薄本无压力 | 基础语音核人包（Silero VAD + GTCRN 降噪 + 3D-Speaker 声纹） | ~32 MB | 跳过本地声纹核人，文字与普通语音正常 |
| 轻薄本无压力 | Smart Turn v3.2 轮次判断器（防停顿抢话） | ~8.3 MB | 回落静音时长阈值切句 |
| 轻薄本无压力 | 隔空手势模型（MediaPipe Hand Landmarker） | ~7.5 MB | 仅用键鼠与语音 |
| 建议 ≥ 8 GB 内存 | SenseVoice 本地离线听写（中英日韩粤 + 语调） | ~228 MB | 云端语音识别或纯文字 |
| 建议 ≥ 8 GB 内存 | MeloTTS 本地离线发音（CPU 实时合成） | ~183 MB | 在线 Edge TTS 或云端音色 |
| 建议 ≥ 8 GB 内存 | 本地语义向量检索（`bge-small-zh` + `sqlite-vec`，闲置自动卸载） | ~132 MB | SQLite FTS5 + 实体关系图谱检索 |
| 仅高配独显可选 | GPT-SoVITS 克隆音色 / 本地 VLM / 本地 Ollama LLM | 3.5–14 GB | 默认走云端 API，轻薄本无需安装 |

</details>

---

## 技术栈与目录结构

| 层级 | 技术选型 |
| --- | --- |
| **桌面壳** | Tauri 2 (Rust) · Windows Job Object Sidecar 守护 · 系统托盘 |
| **前端界面** | Vue 3 · TypeScript · Vite |
| **形象渲染** | Three.js 2D 分层网格（内置冬装 J4） · VRM (`@pixiv/three-vrm`) / MMD · 2D Sprite · 可选 `.iki` / 本地 Live2D 适配 |
| **本地服务** | Node.js 22+ · TypeScript (`tsx` / `esbuild`) · WebSocket + HTTP |
| **存储与检索** | `better-sqlite3` (WAL) · SQLite FTS5 · 可选 `sqlite-vec` + `@huggingface/transformers` |
| **语音与协议** | `msedge-tts` · `sherpa-onnx-node` · `@agentclientprotocol/sdk` · MCP |

```text
.
├── src/                  # Vue 3 前端（内置冬装 J4 舞台 src/j4/、富气泡、OverlayApp、AirRemoteDock、6 分区控制台）
├── src-tauri/            # Tauri 2 Rust 桌面壳（透明窗口、系统托盘、Sidecar 进程树回收）
├── server/               # Node.js 22 本地认知服务
│   ├── runtime/          # EventNormalizer · RuntimeStateReducer · ContextAssembler · BehaviorDirector
│   ├── attention/        # ACT-R AttentionShadow · WorkMode · judgeSituation() 打断控制
│   ├── cognition/        # BeliefRevision · BeliefStore · EvidenceStore
│   ├── observed/         # EventCard · EventTodo · 多源挂料与隔离见闻库
│   ├── goals/            # EventOffers · EventProgress · SmartWatchers
│   ├── voice/            # Silero VAD / GTCRN / 3D-Speaker / Smart Turn / AmbientPolicy
│   ├── devices/          # Playwright / MiniSkydive 桥接 · Home Assistant · 跨端协议
│   └── gameTeammate/     # 《星露谷物语》(SMAPI) & 《Minecraft》(Mineflayer) 联机队友
├── shared/               # 前后端共享 WebSocket 协议与行为类型定义
├── public/               # 静态资源与图标（public/models/by107/）
├── skills/               # 外部智能体技能定义（skills/partita-context/SKILL.md）
├── scripts/              # 打包、模块分发、冷启动冒烟与 check:leaks 门禁脚本
└── docs/                 # 使用说明、渠道协议、设备协议与架构图（docs/showcase/）
```

### 常用开发、测试与构建命令

```bash
# 双端静态类型检查
npm run typecheck:server
npx vue-tsc --noEmit

# 自动化测试与隐私防泄漏门禁
npm run eval:smoke
npm run test:ci-extended
npm run test:runtime
npm run check:leaks

# 构建精简发行版与冷启动冒烟校验
npm run build:packaged
npm run smoke:packaged

# 构建可选模块包（输出至 dist-modules/*.partita-mod.zip）
npm run build:modules
```

---

## 隐私、安全与合规说明

- **默认仅本机回环**：本地服务默认绑定 `127.0.0.1`；未开启跨端互联时拒绝局域网探测，公网中转强制 TLS 证书指纹固定、令牌鉴权与 Nonce 防重放。
- **一键隐私模式**：可语音或界面随时切换，立即切断外部上下文读取（返回 `HTTP 423`）、释放摄像头硬件句柄并暂停桌面视觉操控。
- **防泄漏门禁**：`.env`、API Key、个人数据库、声纹/人脸特征与聊天记录全部在 `.gitignore` 中排除，并由 `npm run check:leaks` 在本地与 CI 中强制拦截。
- **Windows SmartScreen 提示**：社区版安装包未购买商业代码签名证书，首次运行可能提示“未知发布者”。所有发行包均由 [GitHub Actions](https://github.com/by107-xun/partita/actions) 公开构建并附带 `SHA256SUMS.txt` 校验。
- **可选第三方连接边界**：社交软件消息桥接、Home Assistant 与 MiniSkydive 均为用户按需自行尝试配置的外部连接，本仓库与安装包不提供私有数据库读取组件，也不捆绑第三方闭源软件；接入时请遵守对应平台条款。
- **纯开源组件与可选 Live2D 支持**：本仓库仅包含 MIT 协议代码与自有原创形象（`by107`、`云团子`），不包含 Live2D 专有 SDK 或第三方版权模型。如需本地启用 Live2D `.model3.json` 渲染，请自行遵守 Live2D 官方许可协议，将官方 `CubismWebFramework` 放至 `vendor/CubismWebFramework/`、将 `live2dcubismcore.min.js` 放至 `public/live2dcubismcore.min.js`，并参考 [`scripts/optional-live2d/officialModel.cubism.ts`](./scripts/optional-live2d/officialModel.cubism.ts) 本地构建。

---

## 常见问题（FAQ）

<details>
<summary><b>Q1：没有独立显卡的轻薄本能流畅运行吗？</b></summary>

可以。选择「Lite 轻量版」或「Standard 标准版」时大模型推理走云端 API，不需要独显；离线语音与向量检索模型均为 CPU 运行，闲置后会按 Idle TTL 自动释放内存回 `0 MB`。

</details>

<details>
<summary><b>Q2：必须连接社交软件或手机端才能用吗？</b></summary>

不需要。所有外部连接默认可按需开关，未启用的模块会自动隐藏导航并停止后台任务。你可以只把它当作带注意力控制、长期记忆、待办整理和语音对话的桌面伴侣来用。

</details>

<details>
<summary><b>Q3：如何导入自己的桌宠形象？</b></summary>

在控制台进入 **系统 → 形象调参**，即可切换内置冬装 J4 / 云团子形象，或导入本地 2D 精灵表、VRM、MMD 与 `.iki` 模型并调整尺寸、锚点和动作映射。如需本地加载 Live2D `.model3.json`，请按上方「可选 Live2D 支持」说明自行配置官方 SDK。

</details>

<details>
<summary><b>Q4：数据存在哪里？换电脑怎么迁移？</b></summary>

核心数据以本地四库 SQLite（`memory.db` / `observed.db` / `people.db` / `files.db`）和配置文件存放在用户数据目录。可在 **系统 → 状态与日志** 中一键打包备份与恢复（默认排除 `.env` 密钥与大体积模型），也能在「记忆与回忆」页导出 Markdown / JSON / Obsidian 笔记。

</details>

<details>
<summary><b>Q5：如何让 Claude Code / Cursor / Codex 读取 Partita 里的待办与课题资料？</b></summary>

按上方 [`partita-context` 配置段](#6-双轨-gui-执行审批闸门与双向-mcp) 将 `server/partitaContextMcp.mjs` 注册为 MCP Server，或直接请求回环只读接口 `GET http://127.0.0.1:18765/api/context-mcp/now`。详细接口见 [skills/partita-context/SKILL.md](./skills/partita-context/SKILL.md)。

</details>

---

## 致谢

### 协助开发的 AI 伙伴

这个项目从最初原型做到现在的跨端形态，离不开一路陪着写代码、改架构、排查 Bug 和打磨细节的各位 AI 伙伴：

- **Claude**：Opus 5 / 5.1 / 5.2 / 5.5、Fable 5 / 5.1 / 5.2
- **GPT**：GPT-5.6 Sol / 5.6 Astra、6 Sol、6.1 Sol / 6.1 Astra、6.2 Astra、6.3 Astra
- **Gemini**：Gemini 3.1 Pro、Gemini 4 Neon
- **DeepSeek**：DeepSeek（v4–v4.1）
- **Qwen**：Qwen3.5-4B、Qwen3-VL-30B-A3B-Instruct

### 开源项目与参考思路

感谢以下开源项目、工具链与研究工作为 Partita 提供了底座支持和设计启发：

- **桌面框架与本地存储**：[Tauri 2](https://v2.tauri.app/)、[Vue 3](https://vuejs.org/)、[better-sqlite3](https://github.com/WiseLibs/better-sqlite3)、[sqlite-vec](https://github.com/asg017/sqlite-vec)、[Transformers.js](https://github.com/huggingface/transformers.js)（`bge-small-zh`）
- **形象渲染与空间交互**：[Three.js](https://threejs.org/)（内置冬装 J4 2D 分层网格与 3D 舞台）、[`@pixiv/three-vrm`](https://github.com/pixiv/three-vrm)、[`@yohawing/three-mmd-loader`](https://github.com/yohawing/three-mmd-loader)、[`@ikijs/engine`](https://www.npmjs.com/package/@ikijs/engine)（可选导入）、[MediaPipe Hand Landmarker](https://developers.google.com/mediapipe)
- **离线语音与音频处理**：[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)、[Silero VAD](https://github.com/snakers4/silero-vad)、[GTCRN](https://github.com/Xiaobin-Rong/gtcrn)、[3D-Speaker](https://github.com/modelscope/3D-Speaker)、[Smart Turn](https://github.com/pipecat-ai/smart-turn)、[SenseVoice](https://github.com/FunAudioLLM/SenseVoice)、[MeloTTS](https://github.com/myshell-ai/MeloTTS)、[aec3](https://crates.io/crates/aec3)、[msedge-tts](https://github.com/andresaya/msedge-tts)
- **认知模型与代理生态**：**ACT-R** 认知架构（基底激活衰减与注意力竞争思路）、[Model Context Protocol (MCP)](https://modelcontextprotocol.io/)、[Agent Client Protocol (ACP)](https://github.com/agentclientprotocol/typescript-sdk)、[Playwright](https://playwright.dev/)、[`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh)，以及桌面视觉操控（MiniSkydive）的相关思路
- **场景互联生态**：[Home Assistant](https://www.home-assistant.io/)、[SMAPI](https://smapi.io/)、[Mineflayer](https://github.com/PrismarineJS/mineflayer)、[VRChat OSC](https://docs.vrchat.com/docs/osc-overview)

---

## 文档与协议

- 完整使用说明：[docs/USER_GUIDE.md](./docs/USER_GUIDE.md)
- 渠道接入协议：[docs/CHANNEL_PROTOCOL.md](./docs/CHANNEL_PROTOCOL.md)
- 设备接入协议：[docs/DEVICE_PROTOCOL.md](./docs/DEVICE_PROTOCOL.md)
- 外部智能体共享上下文技能：[skills/partita-context/SKILL.md](./skills/partita-context/SKILL.md)
- 开源协议：[MIT License](./LICENSE)
