# Partita 通用消息渠道接入协议（Message Channel Bus）

> 目标：把「怎么把消息弄进来（驱动层）」和「桌宠怎么理解消息（待办 / 消账 / 帮办 / 人物 / 情境锚点）」彻底解耦。任何新聊天软件（QQ / 企业微信 / 飞书 / 钉钉 / Telegram / Discord / Slack / 自定义本地 DB 导出器），只要按本协议输出标准 `MessageEnvelope`，即可零改造成本接入全套大脑能力。

## 1. 标准消息信封（`MessageEnvelope`）

```json
{
  "id": "可选稳定消息ID（用于跨重启幂等去重；缺省按内容与时间算指纹）",
  "platform": "qq | wecom | feishu | dingtalk | telegram | discord | slack | wechat | 自定义英文键",
  "platformLabel": "可选展示名（自定义平台时填写，如 Teams）",
  "conversationId": "平台内会话唯一ID",
  "conversationName": "对方备注名或群名",
  "conversationType": "dm | group | channel | self_transfer",
  "sender": {
    "id": "可选发送者ID",
    "name": "发送者显示名",
    "isSelf": false
  },
  "sentAt": 1796800000000,
  "kind": "text | file | image | audio | quote | notice | system",
  "text": "消息正文",
  "quoteText": "可选：引用的原消息片段",
  "attachment": {
    "name": "可选：文件名（如 汇报模板.pptx）",
    "kind": "file | image | audio",
    "textPreview": "可选：已提取的正文摘要",
    "localPath": "可选：本机可读路径"
  },
  "localOnly": false
}
```

- `sentAt` 同时兼容秒级与毫秒级 Unix 时间戳（自动归一化为毫秒）。
- `wecom`（企业微信）默认 `defaultLocalOnly = true`：消息只进本地见闻库（`local_only=1`），**绝不外发云端模型**；如需放行，可在登记渠道或单条信封中显式设置 `localOnly: false`。
- 所有外部渠道的 `capabilities.canSend` 由服务端**硬锁为 `false`**（纯只读感知，绝不替主人外发消息）。

## 2. 两种零侵入接入方式

### 方式 A：离线 JSONL 投递箱（适合本地 DB 解密脚本 / 定时导出器）

直接往数据目录下的 `channel-inbox/<platform>.jsonl` 追加 `MessageEnvelope` JSON 行（每行一条；缺省 `platform` 自动取文件名）：

- 开发版路径：`server/channel-inbox/qq.jsonl`
- 打包版路径：`<AppData>/channel-inbox/qq.jsonl`

大脑每 30 秒按字节偏移增量尾读（偏移量与消息指纹持久化在 `channel-cursors.json`），文件重建/截断会自动归零且幂等去重。

### 方式 B：本机回环 HTTP 推送（适合官方 Bot / Webhook 桥接器 / 实时守护进程）

复用大脑现有端口（默认 `18765`），**强制仅本机 `127.0.0.1` / `::1` 回环且校验 Origin**，拒绝任何局域网/公网请求：

- `GET  http://127.0.0.1:18765/api/channels/status` — 查看已登记渠道与投递箱目录
- `POST http://127.0.0.1:18765/api/channels/register` — 登记渠道元信息、采集模式与隐私默认档
- `POST http://127.0.0.1:18765/api/channels/ingest` — 推送 `{ "messages": [ ... ] }` 或单条 `MessageEnvelope`

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:18765/api/channels/ingest" `
  -ContentType "application/json; charset=utf-8" `
  -Body '{"messages":[{"platform":"qq","conversationId":"u_101","conversationName":"小林","conversationType":"dm","sender":{"name":"小林","isSelf":false},"sentAt":1796800000000,"text":"周五前把表格发我一下"}]}'
```

## 3. 核心源码
- 协议与跨平台解析（单一真相源）：`server/channels/protocol.ts`
- 接入总线、注册表、JSONL 投递箱与回环 HTTP：`server/channels/ingest.ts`
- 单测回归：`server/channels/channels.test.ts`
