import type { JudgeChat } from "../judge/JudgeChat";
import { listDeviceCapabilityProfiles, type DeviceCapabilityProfile } from "../devices/capabilityProfiler";
import { buildDeviceFunctionTools, validateDeviceToolCall, type DeviceToolCallInput } from "../devices/deviceToolSchema";
import { approveSupervisedRun, listSupervisedRuns, rejectSupervisedRun, startSupervisedRun } from "./supervisedExecutor";
import { buildDailyBriefing } from "../context/dailyBriefing";
import { applyTurnRollover, computeNextTurnDueAt, listTurnTrackedTodos } from "../goals/turnRollover";
import { timetable } from "../schedule/store";
import type { TimetableEntry } from "../schedule/logic";
import { editTodo, openTodos, type TodoRow } from "../todos";
import { getCachedWeather, refreshWeatherSnapshot, type WeatherSnapshot } from "../weather";
import { runSystemHealthCheck } from "../system/selfHeal";
import { appMdHm, appParts } from "../timezone";

export const MAX_REACT_STEPS = 4;

const BRAIN_TOOL_CUE_RE = /(?:氛围|调成|调暗|调亮|色温|功率|几瓦|电量|传感器|有人吗|人体感应|亮度|充电站|床头灯|台灯|风扇|空调|插座|开关|预案|受控|代办执行|准备提交|准备填表|顺延到下周|顺延下节|推到下周|体检一下|系统健康|内存占用|卡顿诊断|批复放行|放行预案|批准执行|驳回预案|拒绝放行|早间简报|晚间简报|今日简报|(?:看下|查下|看看|查查).{0,10}(?:课表|天气|待办|日程)|(?:如果|要是).{0,12}(?:下雨|有雨|降温|有课|提前)|(?:提前|推迟)\s*\d+\s*分钟)/;

const QUICK_APPROVE_RE = /^(?:好[的呀]?[，,\s]*)?(?:批复放行|批准放行|放行预案|同意放行|批准执行单?|放行执行单?)(?:吧|一下)?[。！!]?$/;
const QUICK_REJECT_RE = /^(?:驳回预案|驳回执行单?|拒绝放行|先不放行|取消预案)(?:吧|一下)?[。！!]?$/;
const QUICK_BRIEFING_RE = /(?:来一份|发一下|看下|播报)?(?:今[天日]|早间|晨间|晚间|睡前)简报/;

export function mightNeedBrainTool(text: string): boolean {
  const s = text.trim();
  if (s.length < 3 || s.length > 260) return false;
  return BRAIN_TOOL_CUE_RE.test(s);
}

export type BrainToolName =
  | "control_smart_device"
  | "query_smart_sensor"
  | "query_timetable_and_todos"
  | "query_weather_snapshot"
  | "update_todo_lead"
  | "start_supervised_run"
  | "rollover_turn_todo"
  | "system_health_check"
  | "none";

export interface BrainToolCall {
  name: BrainToolName;
  arguments?: Record<string, unknown>;
}

export interface BrainToolDeps {
  judge: JudgeChat;
  recentContext?: string;
  profiles?: readonly DeviceCapabilityProfile[];
  executeDeviceService?: (domain: string, service: string, data: Record<string, unknown>) => Promise<boolean>;
  queryEntityState?: (entityId: string) => Promise<string | null>;
  getTimetable?: () => readonly TimetableEntry[];
  getOpenTodos?: () => readonly TodoRow[];
  getWeather?: () => Promise<WeatherSnapshot | null>;
  updateTodoLead?: (todoId: number, leadMin: number, reason: string) => boolean;
  now?: number;
  dryRun?: boolean;
}

const READ_TOOLS = new Set<BrainToolName>([
  "query_smart_sensor",
  "query_timetable_and_todos",
  "query_weather_snapshot",
]);

const TOOL_ROUTER_SYSTEM = `你是 Partita 主脑的多步 ReAct 工具编排路由器（最多 4 步：查 → 判 → 做）。
根据主人本轮话语、可用工具列表、以及此前已经执行的工具观察结果，决定下一步调用哪些安全工具。
规则：
1. 仅在主人确实要求控设备/查传感/查课表天气并做联动/调节待办提前量/生成受控代办预案/顺延轮转汇报/查系统健康时调用工具；闲聊、感叹、回忆一律返回 {"done":true,"calls":[]}。
2. 遇到条件联动任务（例如「看下明早课表和天气，下雨就把早八提前15分钟并准备预案」）：
   - 第一步先调用 query_timetable_and_todos 与 query_weather_snapshot 获取真实事实；
   - 收到观察结果后，再根据真实天气和待办 ID 决定是否调用 update_todo_lead / start_supervised_run；
   - 全部目标完成后返回 {"done":true,"calls":[]}，不要重复调用同一工具。
3. 控设备只能使用给定 enum 里真实存在的 entityId，严禁编造实体或操作私有码。
4. 只输出严格 JSON：{"done":false,"continue":false,"calls":[{"name":"工具名","arguments":{...}}]}，不要任何多余解释。`;

export interface ParsedRouterOutput {
  done: boolean;
  continueLoop: boolean;
  calls: BrainToolCall[];
}

export function parseBrainRouterOutput(raw: string): ParsedRouterOutput {
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) return { done: true, continueLoop: false, calls: [] };
  try {
    const parsed = JSON.parse(raw.slice(a, b + 1)) as { done?: unknown; continue?: unknown; calls?: unknown };
    const calls: BrainToolCall[] = [];
    if (Array.isArray(parsed.calls)) {
      for (const item of parsed.calls) {
        if (!item || typeof item !== "object") continue;
        const o = item as Record<string, unknown>;
        const name = String(o.name ?? "").trim() as BrainToolName;
        if (!name || name === "none") continue;
        const args = o.arguments && typeof o.arguments === "object" ? (o.arguments as Record<string, unknown>) : {};
        calls.push({ name, arguments: args });
      }
    }
    return {
      done: parsed.done === true,
      continueLoop: parsed.continue === true,
      calls: calls.slice(0, 4),
    };
  } catch {
    return { done: true, continueLoop: false, calls: [] };
  }
}

export function parseBrainToolCalls(raw: string): BrainToolCall[] {
  return parseBrainRouterOutput(raw).calls;
}

export function buildAllBrainToolSchemas(profiles: readonly DeviceCapabilityProfile[]) {
  const deviceTools = buildDeviceFunctionTools(profiles);
  const turnTodos = listTurnTrackedTodos();
  return [
    ...deviceTools,
    {
      type: "function",
      function: {
        name: "query_timetable_and_todos",
        description: "查询今天或明天的课表排课以及当前未完成待办清单（含 todoId、时间与提前提醒分钟数）。",
        parameters: {
          type: "object",
          properties: {
            dayOffset: { type: "integer", description: "0=今天，1=明天（默认 0）" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "query_weather_snapshot",
        description: "查询本机当前实时天气与温度快照（是否下雨/降温/晴阴）。",
        parameters: { type: "object", properties: {} },
      },
    },
    {
      type: "function",
      function: {
        name: "update_todo_lead",
        description: "调整某条待办的提前提醒分钟数（可传绝对值 leadMin 或增量 deltaMin，例如下雨多留 15 分钟传 deltaMin=15）。",
        parameters: {
          type: "object",
          properties: {
            todoId: { type: "integer", description: "目标待办 ID" },
            leadMin: { type: "integer", description: "新的提前分钟数（5~180）" },
            deltaMin: { type: "integer", description: "在原提前分钟数上增减的分钟数（如 +15）" },
            reason: { type: "string", description: "调整原因" },
          },
          required: ["todoId"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "start_supervised_run",
        description: "为一件事发起受控代办执行预案（自动查本机附件并拟好草稿；涉及网页提交或外发会在最后一步硬暂停等主人批复）。",
        parameters: {
          type: "object",
          properties: {
            goal: { type: "string", description: "要代办准备的具体目标" },
            todoId: { type: "integer", description: "可选，关联的待办 ID" },
            targetUrl: { type: "string", description: "可选，目标网页 https:// 链接" },
            recipient: { type: "string", description: "可选，收件人或群名" },
          },
          required: ["goal"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "rollover_turn_todo",
        description:
          "把一条未轮到的轮转汇报待办顺延到课表下一节。"
          + (turnTodos.length ? ` 当前轮转待办：${turnTodos.map((t) => `#${t.todoId} ${t.what.slice(0, 24)}`).join("；")}` : ""),
        parameters: {
          type: "object",
          properties: {
            todoId: { type: "integer", description: "目标待办 ID" },
            reason: { type: "string", description: "顺延原因" },
          },
          required: ["todoId"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "system_health_check",
        description: "执行主脑实时健康体检（内存、事件循环阻塞、数据库、硬件画像、待批复执行单）。",
        parameters: { type: "object", properties: {} },
      },
    },
  ];
}

function callSignature(c: BrainToolCall): string {
  const keys = Object.keys(c.arguments ?? {}).sort();
  const norm: Record<string, unknown> = {};
  for (const k of keys) norm[k] = (c.arguments ?? {})[k];
  return `${c.name}:${JSON.stringify(norm)}`;
}

async function executeOneToolCall(
  call: BrainToolCall,
  profiles: readonly DeviceCapabilityProfile[],
  deps: BrainToolDeps,
): Promise<string | null> {
  const args = call.arguments ?? {};
  const now = deps.now ?? Date.now();

  if (call.name === "control_smart_device") {
    const check = validateDeviceToolCall(
      {
        name: "control_smart_device",
        arguments: {
          entityId: String(args.entityId ?? ""),
          action: args.action as DeviceToolCallInput["arguments"]["action"],
          value: args.value as number | string | undefined,
          reason: typeof args.reason === "string" ? args.reason : undefined,
        },
      },
      profiles,
    );
    if (!check.ok || !check.serviceDomain || !check.serviceName || !check.serviceData) {
      return `【工具校验拦截】${check.error ?? "参数不合法"}`;
    }
    const ok = deps.executeDeviceService
      ? await deps.executeDeviceService(check.serviceDomain, check.serviceName, check.serviceData).catch(() => false)
      : false;
    return ok
      ? `【智能硬件工具已执行】${check.alias}·${check.entity?.label ?? check.entity?.entityId} → ${check.serviceName}(${JSON.stringify(check.serviceData)})`
      : `【智能硬件工具执行未确认】${check.alias}·${check.entity?.label ?? ""}（请确认中枢在线）`;
  }

  if (call.name === "query_smart_sensor") {
    const check = validateDeviceToolCall(
      { name: "query_smart_sensor", arguments: { entityId: String(args.entityId ?? "") } },
      profiles,
    );
    if (!check.ok || !check.entity) return null;
    const val = deps.queryEntityState ? await deps.queryEntityState(check.entity.entityId).catch(() => null) : null;
    return `【传感查询】${check.alias}·${check.entity.label} = ${val ?? "暂无实时读数"}${check.entity.unit ?? ""}`;
  }

  if (call.name === "query_timetable_and_todos") {
    const dayOffset = Math.max(0, Math.min(7, Math.floor(Number(args.dayOffset) || 0)));
    const targetMs = now + dayOffset * 86_400_000;
    const rawWd = appParts(targetMs).weekday;
    const wd = rawWd === 0 ? 7 : rawWd;
    const entries = (deps.getTimetable ? deps.getTimetable() : timetable()).filter((e) => e.weekday === wd);
    const todos = deps.getOpenTodos ? deps.getOpenTodos() : openTodos(30);
    const dayTag = dayOffset === 0 ? "今天" : dayOffset === 1 ? "明天" : `${dayOffset}天后`;
    const clsText = entries.length
      ? entries.map((e) => `${e.start ?? "待定"} ${e.course}${e.place ? `@${e.place}` : ""}`).join("；")
      : "无排课";
    const todoText = todos.length
      ? todos.slice(0, 8).map((t) => `#${t.id}「${t.what}」due=${t.dueAt || "未定"} leadMin=${t.leadMin}`).join("；")
      : "无未完成待办";
    return `【课表与待办查询（${dayTag}·周${wd}）】课表：${clsText}｜待办：${todoText}`;
  }

  if (call.name === "query_weather_snapshot") {
    let w: WeatherSnapshot | null = null;
    if (deps.getWeather) {
      w = await deps.getWeather().catch(() => null);
    } else {
      w = getCachedWeather(now) ?? (await refreshWeatherSnapshot().catch(() => null));
    }
    if (!w) return "【天气查询】暂未获取到实时天气快照";
    const range = w.lowC !== undefined && w.highC !== undefined ? `（${w.lowC}~${w.highC}°C）` : "";
    return `【天气查询】${w.city ? `${w.city} ` : ""}${w.label}（code=${w.code}）${w.tempC}°C${range}`;
  }

  if (call.name === "update_todo_lead") {
    const todoId = Number(args.todoId);
    if (!Number.isFinite(todoId) || todoId <= 0) return "【工具校验拦截】缺少有效 todoId";
    const todos = deps.getOpenTodos ? deps.getOpenTodos() : openTodos(100);
    const cur = todos.find((t) => t.id === todoId);
    const baseLead = cur?.leadMin ?? 15;
    const rawLead = args.leadMin !== undefined
      ? Number(args.leadMin)
      : args.deltaMin !== undefined
        ? baseLead + Number(args.deltaMin)
        : baseLead;
    if (!Number.isFinite(rawLead)) return "【工具校验拦截】提前分钟数不合法";
    const nextLead = Math.max(5, Math.min(180, Math.round(rawLead)));
    const reason = String(args.reason ?? "多步联动调整").slice(0, 60);
    const ok = deps.updateTodoLead
      ? deps.updateTodoLead(todoId, nextLead, reason)
      : editTodo(todoId, { leadMin: nextLead }, `多步工具调节(${reason})`);
    return ok
      ? `【待办提前量已调节】#${todoId}${cur ? `「${cur.what.slice(0, 24)}」` : ""} 提前提醒 ${baseLead}→${nextLead} 分钟（${reason}）`
      : `【待办提前量未生效】#${todoId} 不存在或无需修改`;
  }

  if (call.name === "start_supervised_run") {
    const goal = String(args.goal ?? "").trim();
    if (goal.length < 2) return null;
    const run = await startSupervisedRun(
      {
        todoId: args.todoId !== undefined ? Number(args.todoId) : undefined,
        goal,
        targetUrl: typeof args.targetUrl === "string" ? args.targetUrl : undefined,
        recipient: typeof args.recipient === "string" ? args.recipient : undefined,
      },
      { dryRun: deps.dryRun },
    );
    if (!run) return null;
    const waiting = run.steps.find((s) => s.status === "awaiting_approval");
    return `【受控代办预案已生成】「${run.goal}」已自动检索 ${run.matchedFiles.length} 份本机文件并写好草稿，当前停在「${waiting?.title ?? "等待批复"}」，请去控制台一键批复放行。`;
  }

  if (call.name === "rollover_turn_todo") {
    const todoId = Number(args.todoId);
    const tracked = listTurnTrackedTodos().find((t) => t.todoId === todoId);
    if (!tracked) return null;
    const next = computeNextTurnDueAt(tracked.what, "", tracked.dueAt, deps.getTimetable ? deps.getTimetable() : timetable(), now);
    const rec = applyTurnRollover(todoId, next.dueAt, next.via, String(args.reason ?? "主人要求顺延至下一节"));
    if (!rec) return null;
    return `【轮转待办已顺延】「${rec.what.slice(0, 24)}」已顺延至 ${appMdHm(Date.parse(rec.nextDueAt))}（${rec.via}）`;
  }

  if (call.name === "system_health_check") {
    const hc = runSystemHealthCheck();
    const summary = hc.items.map((x) => `${x.label}:${x.status}(${x.detail})`).join("；");
    return `【主脑实时体检】整体 ${hc.overall}｜${summary}`;
  }

  return null;
}

export async function tryBrainToolOrchestrator(
  userText: string,
  deps: BrainToolDeps,
): Promise<string | null> {
  if (!mightNeedBrainTool(userText)) return null;
  const trimmed = userText.trim();

  if (QUICK_APPROVE_RE.test(trimmed)) {
    const waiting = listSupervisedRuns(10).find((r) => r.status === "awaiting_approval");
    if (waiting) {
      const next = await approveSupervisedRun(waiting.id, { dryRun: deps.dryRun });
      if (next) {
        const nextWait = next.steps.find((s) => s.status === "awaiting_approval");
        return next.status === "completed"
          ? `【跨端远程批复已完成】「${next.goal}」已全部放行落地${next.todoAutoClosed ? "并自动销账待办" : ""}。`
          : `【跨端远程批复已推进】「${next.goal}」已放行当前步，下一步停在「${nextWait?.title ?? "最终确认"}」（可再说一次「批复放行」完成提交）。`;
      }
    }
  }
  if (QUICK_REJECT_RE.test(trimmed)) {
    const waiting = listSupervisedRuns(10).find((r) => r.status === "awaiting_approval");
    if (waiting) {
      const rej = rejectSupervisedRun(waiting.id, "主人远程口令驳回");
      if (rej) return `【跨端远程已驳回】「${rej.goal}」已安全中止，未执行任何提交或外发动作。`;
    }
  }

  if (QUICK_BRIEFING_RE.test(trimmed)) {
    const now = deps.now ?? Date.now();
    const kind = /晚间|睡前/.test(trimmed) ? "evening" : /早间|晨间/.test(trimmed) ? "morning" : (appParts(now).hour >= 18 ? "evening" : "morning");
    const b = buildDailyBriefing(kind, now, {
      timetable: deps.getTimetable ? deps.getTimetable() : undefined,
      openTodos: deps.getOpenTodos ? deps.getOpenTodos() : undefined,
      weather: deps.getWeather ? await deps.getWeather().catch(() => null) : undefined,
    });
    return `【${b.headline}】${b.summary}`;
  }

  const profiles = deps.profiles ?? listDeviceCapabilityProfiles();
  const schemas = buildAllBrainToolSchemas(profiles);
  const schemasJson = JSON.stringify(schemas);

  const notes: string[] = [];
  const executedSignatures = new Set<string>();

  for (let step = 0; step < MAX_REACT_STEPS; step++) {
    const userPrompt = [
      deps.recentContext ? `近期对话：\n${deps.recentContext.slice(-600)}` : "",
      `主人刚说：${userText}`,
      notes.length ? `已执行的工具观察结果（第 ${step} 步前）：\n${notes.join("\n")}` : "",
      `可用工具：\n${schemasJson}`,
    ].filter(Boolean).join("\n\n");

    let raw = "";
    try {
      raw = await deps.judge({
        system: TOOL_ROUTER_SYSTEM,
        user: userPrompt,
        maxTokens: 480,
        temperature: 0,
        json: true,
      });
    } catch {
      break;
    }

    const parsed = parseBrainRouterOutput(raw);
    const freshCalls = parsed.calls.filter((c) => {
      const sig = callSignature(c);
      if (executedSignatures.has(sig)) return false;
      executedSignatures.add(sig);
      return true;
    });

    if (!freshCalls.length) break;

    let ranReadTool = false;
    for (const call of freshCalls) {
      if (READ_TOOLS.has(call.name)) ranReadTool = true;
      const obs = await executeOneToolCall(call, profiles, deps);
      if (obs) notes.push(obs);
    }

    if (parsed.done || (!ranReadTool && !parsed.continueLoop)) break;
  }

  return notes.length ? notes.join("\n") : null;
}
