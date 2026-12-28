# Partita

本地优先（Local-First）的桌面伴侣与个人助手系统，基于 Tauri 2 + Vue 3 + Node.js 22 + SQLite 构建，支持按需模块化安装、手机/手表互联与本机数据存储。

- 完整使用说明：[docs/USER_GUIDE.md](./docs/USER_GUIDE.md)
- 渠道接入协议：[docs/CHANNEL_PROTOCOL.md](./docs/CHANNEL_PROTOCOL.md)
- 设备接入协议：[docs/DEVICE_PROTOCOL.md](./docs/DEVICE_PROTOCOL.md)
- 安装包下载：[GitHub Releases](https://github.com/by107-xun/soul-link/releases)
- 开源协议：[MIT License](./LICENSE)

---

## 快速上手

1. **下载安装**：前往 [Releases](https://github.com/by107-xun/soul-link/releases) 下载 Windows 64 位精简安装包（`Partita_*-setup.exe`），无需管理员权限。
2. **首启向导**：首次打开控制台会自动弹出配置向导——选择硬件档位、勾选需要的连接模块（未勾选的模块不运行后台同步），填写 1 个兼容 OpenAI / DeepSeek / 硅基流动 / 通义千问的 API Key 即可开始使用。
3. **视图切换**：控制台顶栏可在「精简视图（13 项常用页）」与「完整视图」之间随时切换。

---

## 主要功能

- **模块化按需安装**：核心安装包内置原创默认形象与云端模型配置；离线语音识别、声纹、本地语义检索与扩展能力拆分为独立模块包，可在「设置 → 模块与模型」按需安装或卸载。
- **日常待办与课程/课题整理**：整合待办提醒、行动准备卡、课程与课题汇总、本机文件检索、录音转写与跨端续改。
- **本机记忆与数据迁移**：
  - 支持记忆置顶保留、降低提及频率、关系图谱查看、Markdown / JSON 记忆备份与 Obsidian 笔记导出；
  - 支持核心数据打包备份与换机恢复（默认排除 `.env` 密钥与大体积模型），支持本机存储清理与空间压缩。
- **跨端互联（电脑 + 手机 + 手表 + 副屏）**：支持局域网直连或自建加密中转，同步提醒、日报、智能盯守、随身录音与快递物流；未开启互联时自动拒绝非本机访问。
- **外部扩展与桌面协作**：支持 MCP 协议、开放技能（`SKILL.md`）、Home Assistant 智能家居与可选 MiniSkydive 屏幕视觉操作。

---

## 安全与合规说明

- **Windows SmartScreen 提示**：社区版安装包未购买商业代码签名证书，首次运行可能提示“未知发布者”。所有发行包均由 [GitHub Actions](https://github.com/by107-xun/soul-link/actions) 公开构建，并提供 `SHA256SUMS.txt` 校验。
- **可选第三方连接**：微信本地只读、QQ OneBot 11、Home Assistant 与 MiniSkydive 均为用户自备的可选能力，本仓库与安装包不捆绑第三方闭源组件；请自行遵守相关平台条款。
- **纯开源组件与可选 Live2D 支持**：本仓库仅包含 MIT 协议代码与自有原创形象（`by107`、`云团子`），不包含 Live2D 专有 SDK 或第三方版权模型。如需本地启用 Live2D `.model3.json` 渲染，请自行遵守 Live2D 官方许可协议，将官方 `CubismWebFramework` 放至 `vendor/CubismWebFramework/`、将 `live2dcubismcore.min.js` 放至 `public/live2dcubismcore.min.js` 后执行本地开发构建。
- **零泄露门禁**：`.env`、API Key、个人数据库、声纹/人脸特征与聊天记录均在 `.gitignore` 中排除，并由 `npm run check:leaks` 拦截。

---

## 本地开发、测试与打包

环境要求：Node.js `>= 22.15`，Rust stable（仅编译 Tauri 桌面壳时需要）。

```bash
# 复制环境变量示例并填入 API Key
cp .env.example .env

# 安装依赖并启动本地开发（前端 + 后端）
npm install
npm run dev

# 类型检查、核心回归测试与泄露检查
npm run typecheck:server
npx vue-tsc --noEmit
npm run eval:smoke
npm run test:ci-extended
npm run check:leaks

# 构建精简发行版与冷启动冒烟测试
npm run build:packaged
npm run smoke:packaged

# 构建可选模块包（输出至 dist-modules/*.partita-mod.zip）
npm run build:modules
```
