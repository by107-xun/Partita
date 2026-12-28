import type { JudgeChat } from "../judge/JudgeChat";
import type { AdoptedSmartDevice, SmartDomain } from "./smartHome";
import { formatCapabilityProfileForPrompt, getDeviceCapabilityProfile } from "./capabilityProfiler";

export interface SmartHomeLiveEntity {
  entityId: string;
  domain: SmartDomain;
  friendlyName: string;
  state: string;
  options?: string[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  brightnessPct?: number;
  colorTempKelvin?: number;
  minKelvin?: number;
  maxKelvin?: number;
  supportsColorTemp?: boolean;
  supportsRgb?: boolean;
}

export interface SmartHomeLiveDevice {
  deviceKey: string;
  alias: string;
  purpose?: string;
  riskTier: "normal" | "power_switch";
  decodedSummary?: string;
  entities: SmartHomeLiveEntity[];
}

export interface FuzzyPlannedAction {
  deviceKey: string;
  alias: string;
  entityId: string;
  domain: SmartDomain;
  service: string;
  serviceData: Record<string, unknown>;
  actionLabel: string;
  expectedDesc: string;
}

export interface FuzzySmartHomePlan {
  match: boolean;
  confirm: boolean;
  reason: string;
  actions: FuzzyPlannedAction[];
}

const EXTERNAL_OR_PAST_EXCLUSION = /(?:在外面|在路上|地铁上|公交上|车上|教室里|公司里|图书馆|食堂|室外|昨晚|昨天|前天|上周|已经睡着|睡着了|没睡好|失眠了|(?:室友|舍友|同学|朋友|同事|他|她)(?:准备|在|去|要|快)?睡|别人)/;

const EXPLICIT_DONT_TOUCH_RE = /(?:不用|不要|别|先别|不必|不需要)(?:开灯|关灯|打开|关闭|调|动|充电|息屏|熄屏|灭屏|切)/;
const HYPOTHETICAL_OR_VENT_RE = /(?:^(?:如果|要是|假如|听说|听说过|我在想|感觉以后|为什么|怎么会).{2,}|(?:说是|罢了|算了吧|哈哈哈|笑死我了|呜呜呜)[。！!~～]*$)/;
const PURE_STATUS_QUERY_RE = /(?:开着吗|关着吗|亮着吗|灭着吗|是多少|几度|几瓦|啥状态|什么状态)[？?]*$/;

const COMMAND_TYPO_RULES: ReadonlyArray<[RegExp, string]> = [
  [/副平|付屏|附屏|福屏/g, "副屏"],
  [/二位码|二维马|儿维码|耳维码/g, "二维码"],
  [/充电战|冲电站|充电站儿/g, "充电站"],
  [/床头等/g, "床头灯"],
  [/开等/g, "开灯"],
  [/关等/g, "关灯"],
  [/息平|熄平/g, "息屏"],
  [/常良/g, "常亮"],
  [/亮渡/g, "亮度"],
  [/色文/g, "色温"],
  [/连结(?=副屏|平板|设备|米家|涂鸦|家居)/g, "连接"],
  [/链接(?=副屏|平板|设备|米家|涂鸦|家居|我的)/g, "连接"],
];

export function normalizeCommandTypos(text: string): string {
  let out = String(text || "").trim();
  for (const [re, rep] of COMMAND_TYPO_RULES) out = out.replace(re, rep);
  return out;
}

export function isCasualNonCommandUtterance(text: string): boolean {
  const t = normalizeCommandTypos(text);
  if (!t) return true;
  if (EXTERNAL_OR_PAST_EXCLUSION.test(t)) return true;
  if (EXPLICIT_DONT_TOUCH_RE.test(t)) return true;
  if (HYPOTHETICAL_OR_VENT_RE.test(t)) return true;
  if (PURE_STATUS_QUERY_RE.test(t)) return true;
  return false;
}

const FUZZY_SCENE_CUE = /(?:太暗|好暗|有点暗|挺暗|偏暗|看不清|太黑|好黑|黑漆漆|太亮|好亮|有点亮|刺眼|晃眼|护眼|眼睛(?:累|酸|疼|花)|柔和一点|柔和些|亮堂一点|氛围感|氛围|温馨点|浪漫点|舒服一点|舒服点|阅读模式|观影|准备睡|要睡了|去睡了|睡觉了|晚安|起夜|到家了|回家了|刚到家|要出门|出门了|离家了|朋友要来|客人在|没电|快没电|电量低|快关机|充电|充一下电|充个电|快充|慢充|满功率|省电模式|屏幕|常亮|息屏|熄屏|灭屏|屏保|背光|蜂鸣器|提示音|别响|好热|有点热|好闷|有点闷|太冷|有点冷|太干|加湿|通风|换气)/;

const RECENT_ENV_CTX_RE = /(?:灯|亮度|色温|空调|温度|房间|屋里|桌面|充电|功率|到家|回家|朋友来|看电影|睡觉|氛围|太暗|太亮|好热|有点冷)/;
const FOLLOWUP_ACT_CUE = /(?:弄|搞|调|安排|开|关|换|来点|舒服|合适|亮堂|暗点|暖点|冷点|一下|吧)/;

const PURPOSE_ACT_CUE = /(?:没电|充电|充一下|充个电|快充|慢充|供电|通电|断电|拉满|功率|太暗|太亮|看书|学习|睡觉|开了|打开|关了|调)/;

const PURPOSE_STOPWORDS = new Set([
  "设备", "功能", "支持", "用来", "用于", "主要", "平时", "可以", "一般", "默认", "模式", "开关", "控制", "智能",
]);

function extractPurposeKeywords(purpose?: string): string[] {
  if (!purpose) return [];
  const out = new Set<string>();
  for (const m of purpose.matchAll(/[A-Za-z][A-Za-z0-9_-]{1,10}|[\u4e00-\u9fff]{2,6}/g)) {
    const w = m[0].trim();
    if (w.length < 2 || PURPOSE_STOPWORDS.has(w)) continue;
    out.add(w.toLowerCase());
    if (/^[\u4e00-\u9fff]{4,6}$/.test(w)) {
      out.add(w.slice(0, 2));
      out.add(w.slice(-2));
    }
  }
  return [...out];
}

export function mightBeFuzzySmartHomeCue(
  text: string,
  adopted: readonly Pick<AdoptedSmartDevice, "alias" | "purpose" | "domains">[],
  opts?: { recentContext?: string },
): boolean {
  if (!adopted.length) return false;
  const t = normalizeCommandTypos(text);
  if (t.length < 2 || t.length > 80) return false;
  if (isCasualNonCommandUtterance(t)) return false;
  if (FUZZY_SCENE_CUE.test(t)) return true;

  if (opts?.recentContext && t.length <= 28 && RECENT_ENV_CTX_RE.test(opts.recentContext) && FOLLOWUP_ACT_CUE.test(t)) {
    return true;
  }

  const low = t.toLowerCase();
  if (PURPOSE_ACT_CUE.test(t)) {
    for (const d of adopted) {
      for (const kw of extractPurposeKeywords(d.purpose)) {
        if (low.includes(kw)) return true;
      }
    }
  }
  return false;
}

export const FUZZY_SMART_HOME_SYSTEM = `你是主人的智能家居情景规划器。主人说了一句偏口语或情景化的需求（例如「手机没电了」「屋里太暗了」「眼睛有点累」「准备睡觉了」），请结合【已接管设备的实时状态与真实能力清单】，判断当前已接管设备里是否有合适、确切能帮上忙的控制动作。

严格规则（必须全部遵守）：
1. 只使用清单里【真实存在】的 deviceKey、entityId、domain、service、以及 select 的真实 options / number 的真实 [min, max] 范围。绝不编造不存在的设备、实体或选项。
2. 没有任何已接管设备能帮上忙时（例如主人说「手机没电了」但当前只接管了灯、没有充电站/插座，或主人只是闲聊不是要控设备），必须输出 {"match":false,"confirm":false,"reason":"","actions":[]}。
3. 精准匹配用途备注（purpose）与实体名称：如果设备备注了「C2给手机快充」「C1给笔记本」，「手机没电了」只操作手机对应端口或切到对应快充模式，不要动别的口。
4. 情景与习惯优先参考（仅在对应设备存在且能力匹配时采用）：
   · 若下方提供了【主人平时习惯参数】，且主人没报具体数值，优先采用主人平时习惯参数，不要瞎猜；
   · 结合【近几轮对话上下文】与【当前实时环境】理解指代和意图（如前文提到朋友来、或当前屋里偏暗）；
   · 太暗了 / 看不清 / 要看书学习 → 灯光 turn_on，较亮（brightness_pct 75~90）且中性/偏白光（若支持色温，取 4000~5000K 且在设备 min~max 内）；
   · 太亮了 / 刺眼 / 护眼 / 眼睛累 / 看电影 / 放松 → 仅当该灯当前为 on（已开启）时，才发 light.turn_on 调柔和（brightness_pct 25~40、2700~3200K）；若灯当前是 off（关着），绝不要反手把它打开！
   · 到家了 / 回来了 → 按主人平时习惯打开照明/空调等可用设备；
   · 准备睡觉了 / 晚安 → 仅对当前 on 的灯发关灯（light.turn_off），绝不要把关着的灯打开；若同时还想关充电站/插座，必须 confirm=true；
   · 手机没电了 / 给手机充电 / 快充 → 打开对应充电端口（switch.turn_on），和/或把功率/模式 select 切到匹配选项，或把功率 number 调至合适值；
   · 屏幕常亮 / 别息屏 → 找到对应的屏幕休眠 select（如 screenoff_while_idle / 无操作休眠）切到 "OFF"（关闭休眠即常亮），若有屏保时间 select（screen_save_time）也可切到 "OFF"；绝不要动供电口开关；
   · 熄灭屏幕 / 自动息屏 / 屏幕暗一点 → 调低背光 number（如 backlight 到 min）或把 screenoff_while_idle 设为最短休眠时长（如 "1"）；绝不要误关供电端口。
5. 安全规则：
   · 只要包含 switch.turn_off（断电）或同时关闭多台设备，confirm 必须为 true；
   · 拿不准主人是不是真想此刻就动设备时，confirm 设为 true（先问一句再动手）。
6. 最多输出 3 个动作。只输出 JSON，不要任何多余文字：
{"match":true|false,"confirm":true|false,"reason":"<一句话说明意图与方案>","actions":[{"deviceKey":"...","entityId":"...","domain":"light|switch|select|number|fan|climate","service":"turn_on|turn_off|select_option|set_value","params":{},"label":"<简短动作描述，如：调到柔和暖光（亮度30%、2900K）>"}]}`;

export interface FuzzySmartHomeExtraContext {
  phoneBatteryPct?: number | null;
  timeLabel?: string;
  recentContext?: string;
  envStateLine?: string;
  habitLines?: readonly string[];
}

export function buildFuzzySmartHomePrompt(
  userText: string,
  devices: readonly SmartHomeLiveDevice[],
  extraCtx?: FuzzySmartHomeExtraContext,
): string {
  const lines: string[] = [
    `主人刚说：${userText}`,
    ...(extraCtx?.timeLabel ? [`当前时间：${extraCtx.timeLabel}`] : []),
    ...(extraCtx?.envStateLine ? [extraCtx.envStateLine] : []),
    ...(typeof extraCtx?.phoneBatteryPct === "number" ? [`主人手机当前电量：${extraCtx.phoneBatteryPct}%`] : []),
    ...(extraCtx?.recentContext ? ["", "近几轮对话上下文：", extraCtx.recentContext.slice(0, 320)] : []),
    ...(extraCtx?.habitLines?.length ? ["", "主人平时习惯参数（未指定具体数值时优先参考）：", ...extraCtx.habitLines] : []),
    "",
    "已接管设备的实时状态与真实可控能力：",
  ];

  for (const dev of devices) {
    lines.push(`- 设备「${dev.alias}」 (deviceKey=${dev.deviceKey}, 风险=${dev.riskTier}${dev.purpose ? `, 用途备注=${dev.purpose}` : ""})`);
    if (dev.decodedSummary) {
      lines.push(`  · [实时解码读数] ${dev.decodedSummary}`);
    }
    const prof = getDeviceCapabilityProfile(dev.deviceKey);
    if (prof) {
      lines.push(`  · ${formatCapabilityProfileForPrompt(prof)}`);
    }
    for (const e of dev.entities) {
      const details: string[] = [`当前=${e.state}`];
      if (e.domain === "light") {
        if (typeof e.brightnessPct === "number") details.push(`亮度=${e.brightnessPct}%`);
        if (typeof e.colorTempKelvin === "number") details.push(`色温=${e.colorTempKelvin}K`);
        if (e.supportsColorTemp && e.minKelvin && e.maxKelvin) details.push(`色温范围=${e.minKelvin}~${e.maxKelvin}K`);
        if (e.supportsRgb) details.push("支持rgb_color");
      } else if (e.domain === "select" && e.options?.length) {
        details.push(`真实可选options=[${e.options.map((o) => JSON.stringify(o)).join(", ")}]`);
      } else if (e.domain === "number" && typeof e.min === "number" && typeof e.max === "number") {
        details.push(`范围=${e.min}~${e.max}${e.unit ? e.unit : ""}`);
      } else if (e.domain === "sensor" && e.unit) {
        details.push(`单位=${e.unit}`);
      }
      lines.push(`  · [${e.domain}] ${e.entityId} (${e.friendlyName}): ${details.join("，")}`);
    }
  }
  return lines.join("\n");
}

const VALID_SERVICES: Partial<Record<SmartDomain, readonly string[]>> = {
  light: ["turn_on", "turn_off"],
  switch: ["turn_on", "turn_off"],
  fan: ["turn_on", "turn_off"],
  climate: ["turn_on", "turn_off", "set_temperature"],
  select: ["select_option"],
  number: ["set_value"],
};

const DIM_OR_SLEEP_INTENT_RE = /(?:太亮|好亮|刺眼|晃眼|柔和|暗一点|暗点|调暗|护眼|眼睛(?:累|酸|疼|花)|准备睡|要睡|去睡|睡觉|晚安|困|休息)/;
const EXPLICIT_TURN_ON_LIGHT_RE = /(?:开灯|打开|亮一点|亮堂|太暗|好暗|有点暗|偏暗|看不清|太黑|黑漆漆|起夜)/;
const EXPLICIT_TURN_OFF_RE = /(?:关灯|关掉|关闭|熄灯|断电|停一下|停掉|关了)/;
const SCREEN_ONLY_OFF_RE = /(?:熄屏|息屏|灭屏|屏保|屏幕暗|关屏幕|别亮屏)/;
const EXPLICIT_POWER_CUT_RE = /(?:断电|关电源|关插座|关供电|拔电|关闭.{0,4}口)/;

export function violatesDirectionalGuard(
  entity: SmartHomeLiveEntity,
  service: string,
  userText: string,
): boolean {
  const t = normalizeCommandTypos(userText);
  if (t && isCasualNonCommandUtterance(t)) return true;
  if (t && service === "turn_off" && entity.state === "off" && DIM_OR_SLEEP_INTENT_RE.test(t) && !EXPLICIT_TURN_OFF_RE.test(t)) return true;
  if (
    (entity.domain === "light" || entity.domain === "fan" || entity.domain === "climate") &&
    service === "turn_on" &&
    entity.state === "off" &&
    t &&
    DIM_OR_SLEEP_INTENT_RE.test(t) &&
    !EXPLICIT_TURN_ON_LIGHT_RE.test(t)
  ) {
    return true;
  }
  if (
    entity.domain === "light" &&
    service === "turn_off" &&
    t &&
    EXPLICIT_TURN_ON_LIGHT_RE.test(t) &&
    !EXPLICIT_TURN_OFF_RE.test(t)
  ) {
    return true;
  }
  if (
    entity.domain === "switch" &&
    service === "turn_off" &&
    t &&
    SCREEN_ONLY_OFF_RE.test(t) &&
    !EXPLICIT_POWER_CUT_RE.test(t)
  ) {
    return true;
  }
  return false;
}

export function parseFuzzySmartHomePlan(
  raw: string,
  devices: readonly SmartHomeLiveDevice[],
  userText = "",
): FuzzySmartHomePlan {
  const empty: FuzzySmartHomePlan = { match: false, confirm: false, reason: "", actions: [] };
  if (userText && isCasualNonCommandUtterance(userText)) return empty;
  let parsed: {
    match?: unknown;
    confirm?: unknown;
    reason?: unknown;
    actions?: unknown;
  };
  try {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return empty;
    parsed = JSON.parse(raw.slice(start, end + 1)) as typeof parsed;
  } catch {
    return empty;
  }

  if (parsed.match !== true || !Array.isArray(parsed.actions) || parsed.actions.length === 0) {
    return empty;
  }

  const devMap = new Map(devices.map((d) => [d.deviceKey, d]));
  const actions: FuzzyPlannedAction[] = [];
  const seenEntity = new Set<string>();

  for (const item of parsed.actions.slice(0, 8)) {
    if (actions.length >= 3) break;
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const deviceKey = String(obj.deviceKey ?? "").trim();
    const entityId = String(obj.entityId ?? "").trim();
    const service = String(obj.service ?? "").trim();
    const dev = devMap.get(deviceKey);
    if (!dev || !entityId || seenEntity.has(entityId)) continue;
    const entity = dev.entities.find((e) => e.entityId === entityId);
    if (!entity) continue;
    const allowedServices = VALID_SERVICES[entity.domain];
    if (!allowedServices || !allowedServices.includes(service)) continue;

    if (violatesDirectionalGuard(entity, service, userText)) {
      continue;
    }

    const rawParams = obj.params && typeof obj.params === "object" ? (obj.params as Record<string, unknown>) : {};
    const serviceData: Record<string, unknown> = {};
    let expectedDesc = service === "turn_off" ? "关闭" : "开启";

    if (entity.domain === "light" && service === "turn_on") {
      const descParts = ["开启"];
      if (typeof rawParams.brightness_pct === "number" && Number.isFinite(rawParams.brightness_pct)) {
        const pct = Math.max(1, Math.min(100, Math.round(rawParams.brightness_pct)));
        serviceData.brightness_pct = pct;
        descParts.push(`亮度 ${pct}%`);
      }
      if (typeof rawParams.color_temp_kelvin === "number" && Number.isFinite(rawParams.color_temp_kelvin) && entity.supportsColorTemp !== false) {
        const minK = entity.minKelvin ?? 1700;
        const maxK = entity.maxKelvin ?? 6500;
        const k = Math.max(minK, Math.min(maxK, Math.round(rawParams.color_temp_kelvin)));
        serviceData.color_temp_kelvin = k;
        descParts.push(`色温 ${k}K`);
      } else if (Array.isArray(rawParams.rgb_color) && rawParams.rgb_color.length === 3 && entity.supportsRgb !== false) {
        const rgb = rawParams.rgb_color.map((n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))));
        serviceData.rgb_color = rgb;
        descParts.push("彩光");
      }
      expectedDesc = descParts.join("，");
    } else if (entity.domain === "select" && service === "select_option") {
      const opt = String(rawParams.option ?? "").trim();
      if (!opt || !entity.options || !entity.options.includes(opt)) continue;
      serviceData.option = opt;
      expectedDesc = `模式「${opt}」`;
    } else if (entity.domain === "number" && service === "set_value") {
      const val = Number(rawParams.value);
      if (!Number.isFinite(val)) continue;
      const min = typeof entity.min === "number" ? entity.min : val;
      const max = typeof entity.max === "number" ? entity.max : val;
      const clamped = Math.max(min, Math.min(max, val));
      serviceData.value = clamped;
      expectedDesc = `${clamped}${entity.unit ? entity.unit : ""}`;
    } else if (entity.domain === "climate" && service === "set_temperature") {
      const temp = Number(rawParams.temperature);
      if (!Number.isFinite(temp)) continue;
      const clamped = Math.max(16, Math.min(30, Math.round(temp)));
      serviceData.temperature = clamped;
      expectedDesc = `${clamped}°C`;
    }

    const label = String(obj.label ?? "").trim().slice(0, 40)
      || (service === "turn_off" ? "关闭" : service === "turn_on" ? `打开（${expectedDesc}）` : `设为 ${expectedDesc}`);

    seenEntity.add(entityId);
    actions.push({
      deviceKey: dev.deviceKey,
      alias: dev.alias,
      entityId: entity.entityId,
      domain: entity.domain,
      service,
      serviceData,
      actionLabel: label,
      expectedDesc,
    });
  }

  if (!actions.length) return empty;

  const hasPowerOff = actions.some((a) => a.domain === "switch" && a.service === "turn_off");
  const multiTurnOff = actions.length >= 2 && actions.some((a) => a.service === "turn_off");
  const confirm = parsed.confirm === true || hasPowerOff || multiTurnOff;
  const reason = String(parsed.reason ?? "").trim().slice(0, 80);

  return { match: true, confirm, reason, actions };
}

export async function planFuzzySmartHomeActions(
  judge: JudgeChat,
  userText: string,
  devices: readonly SmartHomeLiveDevice[],
  extraCtx?: FuzzySmartHomeExtraContext,
): Promise<FuzzySmartHomePlan> {
  if (!devices.length) return { match: false, confirm: false, reason: "", actions: [] };
  const raw = await judge({
    system: FUZZY_SMART_HOME_SYSTEM,
    user: buildFuzzySmartHomePrompt(userText, devices, extraCtx),
    maxTokens: 280,
    temperature: 0,
    json: true,
  }).catch(() => "");
  if (!raw) return { match: false, confirm: false, reason: "", actions: [] };
  return parseFuzzySmartHomePlan(raw, devices, userText);
}
