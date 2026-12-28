#!/usr/bin/env node
import readline from "node:readline";

const PORT = Number(process.env.PARTITA_BRAIN_PORT) || 18765;
const BASE_URL = `http://127.0.0.1:${PORT}/api/context-mcp`;

const TOOLS = [
  {
    name: "partita_now_context",
    description: "获取用户此刻实时处境快照（时间/时区、当前活动/专注状态、天气、近 48h 日历、活跃待办概览、快递与在盯事项）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "partita_get_todos",
    description: "查询 Partita 活跃待办清单（含截止时间、来源线索、我的分工与队友分工）；可按关键词筛选或包含近期已办。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "可选筛选关键词（项目/课程/人名/关键词）" },
        includeDone: { type: "boolean", description: "是否附带近期已完成待办（默认 false）" },
        limit: { type: "integer", minimum: 1, maximum: 80, description: "最多返回条数（默认 30）" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "partita_get_event_bundle",
    description: "【核心推荐】按事件/课题/项目关键词或 todoId，一键聚合 Partita 里的全部关联上下文材料包：待办与分工、微信群/私聊见闻要点、课堂/会议录音转写、相关本机文件路径、Rana 收藏知识与在盯进度。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "事件、课程、项目或任务关键词" },
        todoId: { type: "integer", description: "可选：按具体待办 ID 聚合其全部关联材料" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "partita_search_memory",
    description: "检索 Partita 长期记忆库（用户画像事实、历史经历、个人习惯规则、实体关系图谱）。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索关键词（留空返回近期高价值记忆）" },
        limit: { type: "integer", minimum: 1, maximum: 30, description: "每类最多返回条数（默认 12）" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "partita_get_person_brief",
    description: "获取指定熟人/老师/同事的 30 秒见面前小抄（身份关系、共同群、偏好与雷区、上次聊到哪、共同记忆、还欠什么待办）。",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "联系人姓名、昵称或常用称呼" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "partita_list_watches",
    description: "查看 Partita 当前在盯的所有事项（股票涨跌阈值、12306/演出售票倒计时、商品降价好价、放假自动预推车票、已购票确认行程与事件跟进）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "partita_list_goal_plans",
    description: "查看 Partita 里的多步生活目标编排计划（如旅行/健身/备考/项目筹备的各阶段步骤、已完成项与下一步）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "partita_get_daily_report",
    description: "读取 Partita 的每日日报（含当日情绪基调、记忆条数、待办完成情况、电脑/手机屏幕时长、睡眠参考、高光瞬间、阶段综述、桌宠寄语、主人批注与 Markdown 全文）。默认返回最近一期已生成日报；传 date=\"today\" 可实时只读预览今日截至当前的动态日报，传 \"yesterday\" 或 \"YYYY-MM-DD\" 可查指定日期。",
    inputSchema: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "可选日期：\"latest\"（默认，最近一期日报）、\"today\"（今日实时预览）、\"yesterday\"（昨日）或 \"YYYY-MM-DD\"",
        },
        includeMarkdown: {
          type: "boolean",
          description: "是否附带可直接阅读的 Markdown 完整日报（默认 true）",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "partita_list_reports",
    description: "浏览或按周期键查询 Partita 的周期复盘报告列表（支持 daily 日报 / weekly 周报 / monthly 月报 / quarterly 季报 / yearly 年报 / all，周/月/季报含财务与物流收口摘要）。",
    inputSchema: {
      type: "object",
      properties: {
        granularity: {
          type: "string",
          enum: ["daily", "weekly", "monthly", "quarterly", "yearly", "all"],
          description: "报告粒度（默认 daily）",
        },
        periodKey: {
          type: "string",
          description: "可选精确周期键（如 2026-12-26、2026-W52、2026-12、2026-Q4、2026）",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 30,
          description: "最多返回条数（默认 7）",
        },
        includeMarkdown: {
          type: "boolean",
          description: "是否在每条报告中附带 Markdown 全文（按 periodKey 精确查询时默认 true，列表默认 false）",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "partita_search_rana",
    description: "只读检索用户个人收藏库 Rana（B站/抖音/公众号收藏与 AI 笔记/专题日报）。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索主题或关键词（留空返回近期收藏）" },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "最多返回条数（默认 8）" },
      },
      additionalProperties: false,
    },
  },
];

const RESOURCES = [
  {
    uri: "partita://context/now",
    name: "Partita 此刻实时处境快照",
    description: "当前时间、状态、天气、近 48h 日历、活跃待办与在盯事项",
    mimeType: "application/json",
  },
  {
    uri: "partita://context/todos",
    name: "Partita 活跃待办与分工清单",
    description: "所有未完成待办及其截止时间、分工与来源线索",
    mimeType: "application/json",
  },
  {
    uri: "partita://context/daily-report/latest",
    name: "Partita 最新每日日报（Markdown）",
    description: "最近一期每日复盘日报全文（情绪、待办、屏幕用时、睡眠、高光瞬间、综述与寄语）",
    mimeType: "text/markdown",
  },
  {
    uri: "partita://context/reports/daily",
    name: "Partita 近期每日日报列表",
    description: "最近 7 天已生成的每日复盘报告索引与摘要",
    mimeType: "application/json",
  },
];

async function fetchBrain(endpoint, queryObj = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(queryObj)) {
    if (v !== undefined && v !== null && String(v) !== "") qs.set(k, String(v));
  }
  const url = `${BASE_URL}${endpoint}${qs.size ? `?${qs}` : ""}`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    const text = await r.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch {  }
    if (!r.ok) {
      return {
        ok: false,
        error: parsed?.error || `Partita 返回 HTTP ${r.status}`,
      };
    }
    return parsed ?? { ok: true, data: text };
  } catch {
    return {
      ok: false,
      error: `无法连接本机 Partita 大脑（127.0.0.1:${PORT}）。请确认 Partita 桌宠程序已启动。`,
    };
  }
}

async function callTool(name, args = {}) {
  switch (name) {
    case "partita_now_context":
      return fetchBrain("/now");
    case "partita_get_todos":
      return fetchBrain("/todos", {
        q: args.query,
        includeDone: args.includeDone ? "1" : "0",
        limit: args.limit,
      });
    case "partita_get_event_bundle":
      return fetchBrain("/event-bundle", {
        q: args.query,
        todoId: args.todoId,
      });
    case "partita_search_memory":
      return fetchBrain("/memory", {
        q: args.query,
        limit: args.limit,
      });
    case "partita_get_person_brief":
      return fetchBrain("/person", { name: args.name });
    case "partita_list_watches":
      return fetchBrain("/watches");
    case "partita_list_goal_plans":
      return fetchBrain("/goal-plans");
    case "partita_get_daily_report":
      return fetchBrain("/daily-report", {
        date: args.date,
        includeMarkdown: args.includeMarkdown === false ? "0" : "1",
      });
    case "partita_list_reports":
      return fetchBrain("/reports", {
        granularity: args.granularity,
        periodKey: args.periodKey,
        limit: args.limit,
        includeMarkdown: args.includeMarkdown === undefined ? undefined : args.includeMarkdown ? "1" : "0",
      });
    case "partita_search_rana":
      return fetchBrain("/rana", { query: undefined, q: args.query, limit: args.limit });
    default:
      return { ok: false, error: `未知工具：${name}` };
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req) {
  const { id, method, params } = req;
  if (method === "notifications/initialized" || id === undefined) return;

  try {
    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "partita-context", version: "1.0.0" },
        },
      });
      return;
    }

    if (method === "ping") {
      send({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }

    if (method === "tools/call") {
      const toolName = String(params?.name || "");
      const toolArgs = (params?.arguments && typeof params.arguments === "object") ? params.arguments : {};
      const out = await callTool(toolName, toolArgs);
      const isEventBundle = toolName === "partita_get_event_bundle" && out?.ok && out?.data?.markdownBrief;
      const isDailyReport = toolName === "partita_get_daily_report" && out?.ok && out?.data?.report?.markdown;
      const singleListReportMd =
        toolName === "partita_list_reports" &&
        out?.ok &&
        Array.isArray(out?.data?.reports) &&
        out.data.reports.length === 1 &&
        out.data.reports[0]?.markdown
          ? out.data.reports[0].markdown
          : null;
      const content = isEventBundle
        ? [
            { type: "text", text: out.data.markdownBrief },
            { type: "text", text: `\n--- JSON ---\n${JSON.stringify(out.data, null, 2)}` },
          ]
        : isDailyReport
          ? [
              { type: "text", text: out.data.report.markdown },
              { type: "text", text: `\n--- JSON ---\n${JSON.stringify(out.data, null, 2)}` },
            ]
          : singleListReportMd
            ? [
                { type: "text", text: singleListReportMd },
                { type: "text", text: `\n--- JSON ---\n${JSON.stringify(out.data, null, 2)}` },
              ]
            : [{ type: "text", text: JSON.stringify(out, null, 2) }];
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content,
          isError: !out?.ok,
        },
      });
      return;
    }

    if (method === "resources/list") {
      send({ jsonrpc: "2.0", id, result: { resources: RESOURCES } });
      return;
    }

    if (method === "resources/read") {
      const uri = String(params?.uri || "");
      if (uri === "partita://context/daily-report/latest") {
        const out = await fetchBrain("/daily-report", { date: "latest", includeMarkdown: "1" });
        const md = out?.ok && out?.data?.report?.markdown;
        send({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              md
                ? { uri, mimeType: "text/markdown", text: md }
                : { uri, mimeType: "application/json", text: JSON.stringify(out, null, 2) },
            ],
          },
        });
        return;
      }
      const out = uri === "partita://context/now"
        ? await fetchBrain("/now")
        : uri === "partita://context/todos"
          ? await fetchBrain("/todos")
          : uri === "partita://context/reports/daily"
            ? await fetchBrain("/reports", { granularity: "daily", limit: "7" })
            : { ok: false, error: `未知资源：${uri}` };
      send({
        jsonrpc: "2.0",
        id,
        result: {
          contents: [{ uri, mimeType: "application/json", text: JSON.stringify(out, null, 2) }],
        },
      });
      return;
    }

    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    void handleRequest(parsed);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
});
