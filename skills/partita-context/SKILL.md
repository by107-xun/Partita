---
name: partita-context
description: 当本机运行着 Partita 桌宠大脑时，一键拉取用户的活跃待办、分工账本、事件/课题全链路材料包（微信群要点、录音转写、本机相关文件、Rana 收藏）、长期记忆、人物小抄与在盯事项，让任何外部智能体瞬间对齐真实上下文。
---

# Partita Context Skill（外部智能体共享大脑上下文）

当用户让你处理某个课程作业、项目汇报、文档修改、联系某人、或基于个人日程/待办做规划，且本机运行着 **Partita**（默认 `127.0.0.1:18765`）时，优先用本技能获取真实上下文，**不要让用户重复粘贴聊天记录或待办清单**。

## 1. 首选方式：通过 `partita-context` MCP 工具调用

在任意支持 MCP 的智能体（Claude Code / Codex / Cursor / Antigravity / dsh）中注册：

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

### 10 个只读上下文工具速查

| 场景 | 调用工具 | 说明 |
|---|---|---|
| **接手一个具体任务/课程/项目** | `partita_get_event_bundle`（传 `query` 或 `todoId`） | **最常用**：一次聚合匹配待办、我的分工、微信见闻要点、课堂/会议录音转写、本机相关文件、Rana 收藏与在盯进度（直接返回 Markdown 简报 + JSON） |
| **先看用户今天忙啥** | `partita_now_context` | 此刻时间/状态、天气、近 48h 日历、活跃待办、智能盯守与最新日报摘要 |
| **读每天的复盘日报** | `partita_get_daily_report`（传 `date`：`latest`/`today`/`yesterday`/`YYYY-MM-DD`） | 读取每日日报全文（Markdown + 结构化指标：情绪、待办完成、电脑/手机用时、睡眠、高光瞬间、综述、桌宠寄语、主人批注）；传 `today` 支持当日实时只读预览 |
| **查周报/月报/季报/年报与历史日报** | `partita_list_reports`（传 `granularity` / `periodKey` / `limit`） | 浏览或按周期键查询各粒度周期报告（周/月/季报含财务与物流收口摘要） |
| **查所有待办与分工** | `partita_get_todos` | 支持 `query` 筛选与 `includeDone=true` |
| **查长期偏好/背景知识** | `partita_search_memory` | 检索画像事实、历史经历、习惯规则与实体关系图谱 |
| **要见或联系某个人** | `partita_get_person_brief`（传 `name`） | 30 秒人物小抄：身份关系、偏好雷区、上次聊到哪、欠对方什么待办 |
| **查股票/车票/降价/事件盯守** | `partita_list_watches` | 查看当前在盯的股票阈值、12306/演出售票倒计时、商品降价好价、已买票行程与通用盯守 |
| **查多步生活目标与阶段进度** | `partita_list_goal_plans` | 查看旅行/健身/备考等跨周多步目标计划的拆解步骤、已完成项与下一步 |
| **查个人收藏库** | `partita_search_rana` | 只读检索 B站/抖音/公众号收藏笔记与专题日报 |

> MCP Resources：`partita://context/now`、`partita://context/todos`、`partita://context/daily-report/latest`（Markdown）、`partita://context/reports/daily`

## 2. 免注册回落方式：直接调用本机回环只读 HTTP API

如果当前智能体尚未配置 MCP，但具备本机终端/HTTP 工具，可直接 `GET` 本机回环接口（无需 API Key，仅限 `127.0.0.1`）：

- 此刻处境：`GET http://127.0.0.1:18765/api/context-mcp/now`
- 每日日报：`GET http://127.0.0.1:18765/api/context-mcp/daily-report?date=latest`（支持 `today` / `yesterday` / `YYYY-MM-DD`）
- 周期报告列表：`GET http://127.0.0.1:18765/api/context-mcp/reports?granularity=daily&limit=7`（支持 `weekly`/`monthly`/`quarterly`/`yearly` 与 `periodKey`）
- 事件材料包：`GET http://127.0.0.1:18765/api/context-mcp/event-bundle?q=<URL编码关键词>`
- 活跃待办：`GET http://127.0.0.1:18765/api/context-mcp/todos?q=<关键词>`
- 长期记忆：`GET http://127.0.0.1:18765/api/context-mcp/memory?q=<关键词>`
- 人物小抄：`GET http://127.0.0.1:18765/api/context-mcp/person?name=<称呼>`
- 在盯事项：`GET http://127.0.0.1:18765/api/context-mcp/watches`
- 多步生活目标：`GET http://127.0.0.1:18765/api/context-mcp/goal-plans`
- MCP 配置 JSON：`GET http://127.0.0.1:18765/api/context-mcp/config-snippet`

## 3. 工作流与安全边界

1. **先抓包再干活**：收到「帮我写 XX 报告 / 改 XX PPT / 梳理 XX 进度」时，先调一次 `partita_get_event_bundle`，确认用户的**具体分工（mySlots）**、截止时间与已有本机文件，绝不把队友的分工误当成用户的任务。
2. **尊重隐私锁**：若返回 `HTTP 423 / privacyLocked: true`，说明用户开启了 Partita 隐私模式，立即停止继续读取个人上下文并如实告知用户。
3. **只读边界**：本 MCP 与 HTTP 接口均为严格只读，且输出已过 `filterSecrets()` 脱敏，绝不输出 API Key、登录 Cookie 或生物特征。
