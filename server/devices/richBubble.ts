import type { RichBubbleCard, RichBubbleTodoItem, RichBubbleWeather } from "../../shared/protocol";
import type { DailyBriefing } from "../context/dailyBriefing";
import type { ActionablePrepCard } from "../goals/prepCards";
import type { WeatherSnapshot } from "../weather";
import type { TodoRow } from "../todos";
import { appDayKey, appHm, appMdHm } from "../timezone";

function weatherToBubble(w: WeatherSnapshot | null | undefined): RichBubbleWeather | undefined {
  if (!w) return undefined;
  const range = typeof w.lowC === "number" && typeof w.highC === "number" ? `${w.lowC}° / ${w.highC}°` : undefined;
  const tips: string[] = [];
  if (w.code === "rain" || w.code === "storm") tips.push("记得带伞");
  else if (w.code === "snow") tips.push("路滑注意保暖");
  if (w.tempC <= 8) tips.push("偏冷多穿点");
  else if (w.tempC >= 30) tips.push("偏热注意防晒补水");
  return {
    temp: `${Math.round(w.tempC)}°`,
    condition: w.label || "多云",
    code: w.code,
    ...(w.city ? { city: w.city } : {}),
    ...(range ? { range } : {}),
    ...(tips.length ? { tip: tips.join(" · ") } : {}),
  };
}

function todoDueLabel(dueAt: string): string | undefined {
  if (!dueAt) return undefined;
  const ms = Date.parse(dueAt);
  if (!Number.isFinite(ms)) return undefined;
  return appMdHm(ms);
}

export function buildTodoReminderRichBubble(
  todo: { id: number; what: string; dueAt?: string | number },
  reminderText: string,
): RichBubbleCard {
  const dueIso = typeof todo.dueAt === "number" && Number.isFinite(todo.dueAt)
    ? new Date(todo.dueAt).toISOString()
    : typeof todo.dueAt === "string"
      ? todo.dueAt
      : "";
  const dueLabel = todoDueLabel(dueIso);
  return {
    id: `todo-due:${todo.id}`,
    kind: "todo_checklist",
    badge: "待办快到了",
    title: todo.what.slice(0, 42),
    body: reminderText.slice(0, 120),
    stayMs: 14_000,
    todos: [{ id: todo.id, what: todo.what.slice(0, 44), ...(dueLabel ? { dueLabel } : {}) }],
    actions: [
      { id: "done", label: "办完了", tone: "primary", kind: "close_todo", todoId: todo.id },
      { id: "ok", label: "稍后提醒", tone: "ghost", kind: "dismiss" },
    ],
  };
}

function nextCalendarDayKey(dayKey: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey.trim());
  if (!m) return "";
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  const y = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

export function filterTodosForBriefingBubble(
  briefing: Pick<DailyBriefing, "kind" | "dayKey" | "generatedAt">,
  todos: readonly TodoRow[] | undefined,
): { todo: TodoRow; dueDay: string; dueMs: number }[] {
  if (!todos?.length) return [];
  const todayKey = briefing.dayKey || appDayKey(briefing.generatedAt || Date.now());
  const tomorrowKey = nextCalendarDayKey(todayKey);
  const out: { todo: TodoRow; dueDay: string; dueMs: number }[] = [];
  for (const t of todos) {
    if (t.state && t.state !== "open") continue;
    if (!t.dueAt) continue;
    const dueMs = Date.parse(t.dueAt);
    if (!Number.isFinite(dueMs)) continue;
    const dueDay = appDayKey(dueMs);
    if (briefing.kind === "evening") {
      if (dueDay === todayKey || (tomorrowKey && dueDay === tomorrowKey)) {
        out.push({ todo: t, dueDay, dueMs });
      }
    } else if (dueDay === todayKey) {
      out.push({ todo: t, dueDay, dueMs });
    }
  }
  out.sort((a, b) => a.dueMs - b.dueMs);
  return out;
}

export function buildDailyBriefingRichBubble(
  briefing: DailyBriefing,
  opts: { weather?: WeatherSnapshot | null; todos?: readonly TodoRow[] } = {},
): RichBubbleCard {
  const weather = weatherToBubble(opts.weather);
  const todayKey = briefing.dayKey || appDayKey(briefing.generatedAt || Date.now());
  const tomorrowKey = nextCalendarDayKey(todayKey);
  const items: RichBubbleTodoItem[] = filterTodosForBriefingBubble(briefing, opts.todos)
    .slice(0, 3)
    .map(({ todo: t, dueDay, dueMs }) => {
      const hm = appHm(dueMs);
      const dueLabel = dueDay === todayKey
        ? `今日 ${hm}`
        : dueDay === tomorrowKey
          ? `明日 ${hm}`
          : todoDueLabel(t.dueAt);
      return { id: t.id, what: t.what.slice(0, 38), ...(dueLabel ? { dueLabel } : {}) };
    });
  return {
    id: `brief:${briefing.kind}:${briefing.dayKey}`,
    kind: "brief",
    badge: briefing.kind === "morning" ? "早间简报" : "晚间收尾",
    title: briefing.headline.slice(0, 36),
    body: briefing.summary.slice(0, 140),
    stayMs: 18_000,
    ...(weather ? { weather } : {}),
    ...(items.length ? { todos: items } : {}),
    actions: [
      { id: "open", label: "今日总览", tone: "primary", kind: "open_admin", tab: "today" },
      { id: "dismiss", label: "知道了", tone: "ghost", kind: "dismiss" },
    ],
  };
}

export function buildLifeNudgeRichBubble(
  card: { id: string; domain: string; title: string; detail?: string; confirmPrompt?: string },
  spokenText: string,
  weather?: WeatherSnapshot | null,
): RichBubbleCard {
  const isWeather = card.domain === "weather" || card.domain === "commute";
  const wCard = isWeather ? weatherToBubble(weather) : undefined;
  const domainLabel: Record<string, string> = {
    weather: "天气提醒",
    holiday: "节气与节日",
    smarthome_off: "离家巡检",
    body: "状态关怀",
    wishlist: "心愿线索",
    meal: "饮食关怀",
    commute: "出行提醒",
  };
  const hasConfirm = Boolean(card.confirmPrompt);
  return {
    id: `life:${card.id}`,
    kind: wCard ? "weather" : (hasConfirm ? "confirm" : "brief"),
    badge: domainLabel[card.domain] ?? "贴心提示",
    title: card.title.slice(0, 38),
    body: (spokenText || card.detail || "").slice(0, 140),
    stayMs: hasConfirm ? 16_000 : 12_000,
    ...(wCard ? { weather: wCard } : {}),
    actions: hasConfirm
      ? [
          { id: "yes", label: "好，帮我办", tone: "primary", kind: "send_text", text: card.confirmPrompt! },
          { id: "no", label: "先不用", tone: "ghost", kind: "dismiss" },
        ]
      : [{ id: "ok", label: "收到", tone: "ghost", kind: "dismiss" }],
  };
}

export function buildWeatherRichBubble(
  weather: WeatherSnapshot,
  spokenText: string,
): RichBubbleCard {
  const wCard = weatherToBubble(weather)!;
  return {
    id: `weather:${Date.now()}`,
    kind: "weather",
    badge: wCard.city ? `${wCard.city} · 实时天气` : "实时天气",
    title: `${wCard.condition} ${wCard.temp}`,
    body: spokenText.slice(0, 120),
    stayMs: 13_000,
    weather: wCard,
    actions: [{ id: "ok", label: "收到", tone: "ghost", kind: "dismiss" }],
  };
}

export function buildLeaveHomeRichBubble(
  checklist: { headline: string; items: Array<{ badge: string; text: string }> },
  weather?: WeatherSnapshot | null,
): RichBubbleCard {
  const wCard = weatherToBubble(weather);
  const body = checklist.items.length
    ? checklist.items.slice(0, 4).map((it) => `· [${it.badge}] ${it.text}`).join("\n")
    : checklist.headline;
  return {
    id: `leave-home:${Date.now()}`,
    kind: wCard ? "weather" : "brief",
    badge: "出门 10 秒检查",
    title: checklist.items.length ? `出门前看一眼（${checklist.items.length} 项）` : "轻松出发",
    body: body.slice(0, 220),
    stayMs: 16_000,
    ...(wCard ? { weather: wCard } : {}),
    actions: [
      { id: "open", label: "打开节律与检查", tone: "primary", kind: "open_admin", tab: "companion_depth" },
      { id: "dismiss", label: "记下了", tone: "ghost", kind: "dismiss" },
    ],
  };
}

export function buildContinuityRevisionRichBubble(
  card: { id: string; title: string; stageLabel: string },
  instruction: string,
  fromDevice: "phone" | "watch" | "pc" = "phone",
): RichBubbleCard {
  const devLabel = fromDevice === "watch" ? "手表" : fromDevice === "phone" ? "手机" : "本机";
  return {
    id: `continuity:${card.id}:${Date.now()}`,
    kind: "brief",
    badge: `${devLabel}跨端改稿接力`,
    title: card.title.slice(0, 36),
    body: `新批注：${instruction.slice(0, 120)}`,
    stayMs: 15_000,
    actions: [
      { id: "open", label: "打开战役视图", tone: "primary", kind: "open_admin", tab: "campaigns" },
      { id: "dismiss", label: "知道了", tone: "ghost", kind: "dismiss" },
    ],
  };
}

export function buildPreviewRichBubble(
  kind: "brief" | "todo" | "weather" | "confirm" = "brief",
  opts: { weather?: WeatherSnapshot | null; todos?: readonly TodoRow[] } = {},
): RichBubbleCard {
  const now = Date.now();
  if (kind === "weather") {
    const sampleWeather: WeatherSnapshot = opts.weather ?? {
      tempC: 19,
      lowC: 14,
      highC: 23,
      code: "partly_cloudy",
      label: "多云转晴",
      city: "当前位置",
      updatedAt: now,
    };
    return buildWeatherRichBubble(sampleWeather, "体感挺舒服，傍晚稍微起风，出门可以带件薄外套。");
  }
  if (kind === "todo") {
    const first = opts.todos?.[0];
    return buildTodoReminderRichBubble(
      first
        ? { id: first.id, what: first.what, dueAt: first.dueAt }
        : { id: 0, what: "体验桌宠富容器待办勾选卡片", dueAt: new Date(now + 30 * 60_000).toISOString() },
      first ? "直接在气泡里就能一键勾选完成哦～" : "这是待办富气泡预览，真实提醒到达时可直接一键勾选销账。",
    );
  }
  if (kind === "confirm") {
    return buildLifeNudgeRichBubble(
      {
        id: `preview-${now}`,
        domain: "smarthome_off",
        title: "富气泡快捷确认演示",
        confirmPrompt: "你好，收到富气泡确认测试啦",
      },
      "点击下方主按钮可直接把指令发给大脑执行，不用切回控制台。",
    );
  }
  const w = weatherToBubble(opts.weather ?? {
    tempC: 21,
    lowC: 15,
    highC: 25,
    code: "clear",
    label: "晴朗",
    updatedAt: now,
  });
  const items: RichBubbleTodoItem[] = (opts.todos ?? []).slice(0, 2).map((t) => {
    const dueLabel = todoDueLabel(t.dueAt);
    return { id: t.id, what: t.what.slice(0, 36), ...(dueLabel ? { dueLabel } : {}) };
  });
  return {
    id: `preview:brief:${now}`,
    kind: "brief",
    badge: "富气泡预览",
    title: "桌面多模态富容器已就绪",
    body: "支持直接勾选待办、实时天气卡、画面缩略图与一键确认按钮。",
    stayMs: 14_000,
    ...(w ? { weather: w } : {}),
    ...(items.length ? { todos: items } : {}),
    actions: [
      { id: "open", label: "打开今日总览", tone: "primary", kind: "open_admin", tab: "today" },
      { id: "dismiss", label: "收起", tone: "ghost", kind: "dismiss" },
    ],
  };
}

export function buildMediaRichBubble(
  src: string,
  title: string,
  caption?: string,
  actions?: RichBubbleCard["actions"],
): RichBubbleCard {
  return {
    id: `media:${Date.now()}`,
    kind: "media",
    badge: "画面速览",
    title: title.slice(0, 36),
    stayMs: 14_000,
    image: { src, ...(caption ? { caption: caption.slice(0, 60) } : {}) },
    actions: actions ?? [{ id: "ok", label: "收起", tone: "ghost", kind: "dismiss" }],
  };
}

export function buildPrepCardRichBubble(
  card: ActionablePrepCard,
  summaryLine: string,
  weather?: WeatherSnapshot | null,
): RichBubbleCard {
  const hasWeatherWarn = card.checklist.some((c) => c.kind === "weather" && c.status === "warn");
  const wCard = hasWeatherWarn ? weatherToBubble(weather) : undefined;
  const highlights = card.checklist
    .filter((c) => c.status === "warn" || c.kind === "clue" || c.kind === "division")
    .slice(0, 3)
    .map((c) => c.text);
  const body = (highlights.length ? highlights.join("；") : summaryLine).slice(0, 145);
  return {
    id: `prep:${card.cardKey}`,
    kind: card.todoId > 0 ? "todo_checklist" : "brief",
    badge: `临场准备 · ${card.dueHm}`,
    title: card.what.slice(0, 38),
    body,
    stayMs: 18_000,
    ...(wCard ? { weather: wCard } : {}),
    ...(card.todoId > 0 ? { todos: [{ id: card.todoId, what: card.what.slice(0, 38), dueLabel: card.dueHm }] } : {}),
    actions: [
      { id: "open", label: "查看准备卡", tone: "primary", kind: "open_admin", tab: "today" },
      { id: "dismiss", label: "知道了", tone: "ghost", kind: "dismiss" },
    ],
  };
}
