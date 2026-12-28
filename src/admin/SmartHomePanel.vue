<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true });

const shTab = ref<"devices" | "scenes" | "connect">("devices");

interface LocalHubEnvView {
  supported: boolean;
  wslAvailable: boolean;
  wslDistro: string;
  haInstalled: boolean;
  haRunning: boolean;
  xiaomiComponentInstalled: boolean;
}

interface HubInstallStateView {
  running: boolean;
  stage: string;
  percent: number;
  message: string;
  logs: string[];
  needsReboot?: boolean;
  error?: string;
}

interface DecodedTelemetryItemView {
  key: string;
  label: string;
  summary: string;
  active: boolean;
  voltageV?: number;
  currentA?: number;
  powerW?: number;
  protocol?: string;
}

interface DeviceControlItemView {
  entityId: string;
  domain: string;
  label: string;
  state: string;
  options?: string[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  powerCutRisk?: boolean;
}

interface AdoptedDeviceLiveView {
  online: boolean;
  powerState?: string;
  brightnessPct?: number;
  colorTempKelvin?: number;
  minKelvin?: number;
  maxKelvin?: number;
  supportsBrightness?: boolean;
  supportsColorTemp?: boolean;
  supportsRgb?: boolean;
  summary: string;
  decoderName?: string;
  decodedReadings?: DecodedTelemetryItemView[];
  controls?: DeviceControlItemView[];
  opaqueCount?: number;
  opaqueLabels?: string[];
}

interface CameraProbeDiagView {
  at: number;
  area: string;
  verdict: string;
  faceCount: number;
  matchedPersonName?: string;
  reason: string;
  trigger: "event" | "manual";
}

interface AdoptedDeviceView {
  deviceKey: string;
  alias: string;
  domains: string[];
  entityIds: string[];
  capabilitiesSummary: string;
  riskTier: "normal" | "power_switch";
  purpose?: string;
  area?: string;
  faceRecognitionEnabled?: boolean;
  cameraProbeDiag?: CameraProbeDiagView | null;
  adoptedAt: number;
  live?: AdoptedDeviceLiveView;
}

interface DiscoveredGroupView {
  deviceKey: string;
  suggestedName: string;
  domains: string[];
  capabilitiesSummary: string;
  entities: Array<{ entityId: string; friendlyName: string; state: string; unit?: string }>;
}

const RGB_PRESETS: ReadonlyArray<{ label: string; hex: string; rgb: [number, number, number] }> = [
  { label: "暖红", hex: "#ff5a5f", rgb: [255, 72, 72] },
  { label: "夕阳橙", hex: "#ff9b42", rgb: [255, 145, 48] },
  { label: "柔黄", hex: "#ffe066", rgb: [255, 220, 75] },
  { label: "薄荷绿", hex: "#5ee29a", rgb: [72, 220, 125] },
  { label: "青色", hex: "#50e3dc", rgb: [64, 224, 208] },
  { label: "海蓝", hex: "#5b9bff", rgb: [68, 136, 255] },
  { label: "薰衣草紫", hex: "#b87cff", rgb: [176, 96, 255] },
  { label: "樱花粉", hex: "#ff85bd", rgb: [255, 120, 185] },
];

const API = `http://127.0.0.1:${BRAIN_PORT}/api/smarthome`;
const BRIDGE_API = `http://127.0.0.1:${BRAIN_PORT}/api/devices/bridges`;

interface DeviceProfileView {
  deviceKey: string;
  alias: string;
  source: "deterministic" | "ai_profiled" | "user_verified";
  summary: string;
  voiceSummary?: string;
  primitivesPresent: string[];
}
const deviceProfiles = ref<Record<string, DeviceProfileView>>({});
const profileBusyKey = ref<string | null>(null);

async function refreshDeviceProfiles(): Promise<void> {
  try {
    const res = await fetch(`${API}/profiles`);
    const data = (await res.json()) as { ok?: boolean; profiles?: DeviceProfileView[] };
    if (!data.ok || !Array.isArray(data.profiles)) return;
    const map: Record<string, DeviceProfileView> = {};
    for (const p of data.profiles) map[p.deviceKey] = p;
    deviceProfiles.value = map;
  } catch {  }
}

async function rebuildDeviceProfile(deviceKey: string): Promise<void> {
  profileBusyKey.value = deviceKey;
  errorText.value = "";
  notice.value = "";
  try {
    const res = await fetch(`${API}/profiles/rebuild`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceKey }),
    });
    const data = (await res.json()) as { ok?: boolean; profiles?: DeviceProfileView[]; error?: string };
    if (!data.ok) {
      errorText.value = data.error || "能力建档失败";
      return;
    }
    for (const p of data.profiles ?? []) {
      deviceProfiles.value = { ...deviceProfiles.value, [p.deviceKey]: p };
      notice.value = p.voiceSummary || `已更新「${p.alias}」能力档案`;
    }
  } catch {
    errorText.value = "能力建档请求失败";
  } finally {
    profileBusyKey.value = null;
  }
}

interface ProtocolPresetView {
  id: string;
  name: string;
  subtitle: string;
  mode: "webhook_push" | "http_poll";
  defaultPollPath?: string;
}
interface ProtocolBridgeView {
  id: string;
  name: string;
  preset: string;
  location?: string;
  mode: "webhook_push" | "http_poll";
  enabled: boolean;
  pollUrl?: string;
  actions: Array<{ id: string; name: string }>;
  telemetry?: { summary: string; at: number; readings: Record<string, string | number | boolean> } | null;
}
interface ResilienceEntryView {
  deviceKey: string;
  state: "unknown" | "online" | "degraded" | "offline";
  consecutiveFails: number;
  lastError: string;
  suppressedCount: number;
  inBackoff: boolean;
}
const bridgePresets = ref<ProtocolPresetView[]>([]);
const protocolBridges = ref<ProtocolBridgeView[]>([]);
const deviceResilience = ref<ResilienceEntryView[]>([]);
const bridgeForm = ref({ preset: "shelly_gen2", name: "", baseUrl: "", location: "" });
const bridgeBusy = ref(false);

async function refreshBridges(): Promise<void> {
  try {
    const res = await fetch(BRIDGE_API);
    const data = (await res.json()) as {
      ok?: boolean;
      presets?: ProtocolPresetView[];
      bridges?: ProtocolBridgeView[];
      resilience?: ResilienceEntryView[];
    };
    if (!data.ok) return;
    bridgePresets.value = data.presets ?? [];
    protocolBridges.value = data.bridges ?? [];
    deviceResilience.value = data.resilience ?? [];
  } catch {  }
}

async function createProtocolBridge(): Promise<void> {
  if (!bridgeForm.value.name.trim()) {
    errorText.value = "请先填写设备名称";
    return;
  }
  bridgeBusy.value = true;
  errorText.value = "";
  notice.value = "";
  try {
    const preset = bridgePresets.value.find((p) => p.id === bridgeForm.value.preset);
    const res = await fetch(BRIDGE_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: bridgeForm.value.name.trim(),
        preset: bridgeForm.value.preset,
        mode: preset?.mode ?? "webhook_push",
        baseUrl: bridgeForm.value.baseUrl.trim(),
        location: bridgeForm.value.location.trim(),
      }),
    });
    const data = (await res.json()) as { ok?: boolean; error?: string; bridge?: ProtocolBridgeView };
    if (!data.ok) {
      errorText.value = data.error || "添加协议桥接失败";
      return;
    }
    notice.value = `已接入通用协议设备「${data.bridge?.name}」，现在可直接用于自然语言规则与状态读取`;
    bridgeForm.value = { preset: bridgeForm.value.preset, name: "", baseUrl: "", location: "" };
    await refreshBridges();
  } finally {
    bridgeBusy.value = false;
  }
}

async function testBridge(id: string): Promise<void> {
  bridgeBusy.value = true;
  errorText.value = "";
  notice.value = "";
  try {
    const res = await fetch(`${BRIDGE_API}/${encodeURIComponent(id)}/test`, { method: "POST" });
    const data = (await res.json()) as { ok?: boolean; error?: string; readings?: Record<string, unknown>; pushEndpoint?: string };
    if (data.ok) {
      notice.value = data.pushEndpoint
        ? `Webhook 推送地址就绪：http://127.0.0.1:${BRAIN_PORT}${data.pushEndpoint}`
        : `连通成功，已读回：${Object.entries(data.readings ?? {}).map(([k, v]) => `${k}=${v}`).join(" · ") || "在线"}`;
    } else {
      errorText.value = `测试未通过：${data.error || "设备离线或地址不可达"}`;
    }
    await refreshBridges();
  } finally {
    bridgeBusy.value = false;
  }
}

async function removeBridge(id: string): Promise<void> {
  bridgeBusy.value = true;
  try {
    await fetch(`${BRIDGE_API}/${encodeURIComponent(id)}`, { method: "DELETE" });
    await refreshBridges();
  } finally {
    bridgeBusy.value = false;
  }
}

const loading = ref(false);
const busy = ref(false);
const notice = ref("");
const errorText = ref("");

const hubReady = ref(false);
const hubUrl = ref("http://127.0.0.1:8123");
const hubManaged = ref(false);
const hubRuntimeState = ref("idle");
const xiaomiConfigured = ref(false);
const env = ref<LocalHubEnvView | null>(null);
const install = ref<HubInstallStateView>({ running: false, stage: "idle", percent: 0, message: "", logs: [] });
let installPollTimer: ReturnType<typeof setInterval> | null = null;
let sceneLiveTimer: ReturnType<typeof setInterval> | null = null;
let lastSeenTriggerAt = 0;
const adopted = ref<AdoptedDeviceView[]>([]);

const needsHubSetup = computed(() => {
  if (install.value.running || install.value.stage === "needs_reboot" || install.value.stage === "error") return true;
  if (!env.value || !env.value.supported) return false;
  return !env.value.wslAvailable || !env.value.wslDistro || !env.value.haInstalled || !env.value.xiaomiComponentInstalled;
});

const needsHubStart = computed(() => {
  if (needsHubSetup.value || !env.value) return false;
  return env.value.haInstalled && !env.value.haRunning;
});

function stopInstallPoll(): void {
  if (installPollTimer) {
    clearInterval(installPollTimer);
    installPollTimer = null;
  }
}

function ensureInstallPoll(): void {
  if (installPollTimer) return;
  installPollTimer = setInterval(() => {
    void refresh(true);
  }, 2000);
}
const newDevices = ref<DiscoveredGroupView[]>([]);
const aliasDrafts = ref<Record<string, string>>({});
const brightnessDrafts = ref<Record<string, number>>({});
const kelvinDrafts = ref<Record<string, number>>({});
const purposeDrafts = ref<Record<string, string>>({});
const editingKey = ref<string | null>(null);
const renameDraft = ref("");

const authFlowId = ref("");
const authUrl = ref("");
const callbackUrl = ref("");
const lastReply = ref("");

interface ConfiguredEntryView {
  entryId: string;
  domain: string;
  title: string;
  state: string;
  featuredName?: string;
}
interface FeaturedIntegrationView {
  handler: string;
  name: string;
  aliases: string[];
  mode: "qr_scan" | "oauth_link" | "form" | "auto";
  modeLabel: string;
  summary: string;
  examples: string;
}
interface UniversalFlowFieldView {
  name: string;
  label: string;
  hint?: string;
  inputType: "text" | "password" | "number" | "boolean" | "select" | "multi_select";
  required: boolean;
  defaultValue?: unknown;
  options?: Array<{ value: string; label: string }>;
}
interface UniversalFlowStepView {
  flowId: string;
  handler: string;
  integrationName: string;
  stepId: string;
  stepKind: "form" | "qr_scan" | "oauth_link" | "menu" | "progress" | "done" | "aborted";
  title: string;
  helpTip: string;
  fields: UniversalFlowFieldView[];
  qrDataUrl?: string;
  qrImagePath?: string;
  authUrl?: string;
  needsCallbackUrl?: boolean;
  menuOptions?: Array<{ id: string; label: string }>;
  errorText?: string;
  abortReason?: string;
  entryTitle?: string;
}

const configuredEntries = ref<ConfiguredEntryView[]>([]);
const featuredIntegrations = ref<FeaturedIntegrationView[]>([]);
const allHaHandlers = ref<string[]>([]);
const totalHaHandlers = ref(0);
const ecoSearch = ref("");
const showAllEco = ref(false);
const activeFlow = ref<UniversalFlowStepView | null>(null);
const flowDrafts = ref<Record<string, unknown>>({});
const flowCallbackDraft = ref("");

const filteredFeatured = computed(() => {
  const q = ecoSearch.value.trim().toLowerCase();
  if (!q) return showAllEco.value ? featuredIntegrations.value : featuredIntegrations.value.slice(0, 8);
  return featuredIntegrations.value.filter(
    (item) =>
      item.name.toLowerCase().includes(q)
      || item.handler.toLowerCase().includes(q)
      || item.examples.toLowerCase().includes(q)
      || item.aliases.some((a) => a.toLowerCase().includes(q)),
  );
});

const extraMatchedHandlers = computed(() => {
  const q = ecoSearch.value.trim().toLowerCase();
  if (!q || q.length < 2) return [];
  const featSet = new Set(featuredIntegrations.value.map((f) => f.handler));
  return allHaHandlers.value
    .filter((h) => !featSet.has(h) && h.toLowerCase().includes(q))
    .slice(0, 12);
});

function syncFlowDrafts(flow: UniversalFlowStepView | null): void {
  activeFlow.value = flow;
  if (!flow) {
    flowDrafts.value = {};
    flowCallbackDraft.value = "";
    return;
  }
  const next: Record<string, unknown> = {};
  for (const f of flow.fields) {
    if (f.defaultValue !== undefined) next[f.name] = f.defaultValue;
    else if (f.inputType === "boolean") next[f.name] = false;
    else if (f.inputType === "multi_select") next[f.name] = [];
    else if (f.inputType === "select") next[f.name] = f.options?.[0]?.value ?? "";
    else next[f.name] = "";
  }
  flowDrafts.value = next;
}

async function refreshIntegrations(preserveLocalDraft = false): Promise<void> {
  try {
    const res = await fetch(`${API}/integrations`);
    const data = (await res.json()) as {
      ok: boolean;
      configuredEntries?: ConfiguredEntryView[];
      featured?: FeaturedIntegrationView[];
      totalHandlers?: number;
      allHandlers?: string[];
      activeFlow?: UniversalFlowStepView | null;
    };
    if (!data.ok) return;
    configuredEntries.value = data.configuredEntries ?? [];
    featuredIntegrations.value = data.featured ?? [];
    allHaHandlers.value = data.allHandlers ?? [];
    totalHaHandlers.value = data.totalHandlers ?? allHaHandlers.value.length;
    const incoming = data.activeFlow ?? null;
    if (!preserveLocalDraft || incoming?.flowId !== activeFlow.value?.flowId || incoming?.stepId !== activeFlow.value?.stepId) {
      syncFlowDrafts(incoming);
    }
  } catch {  }
}

async function startEcosystemFlow(handler: string): Promise<void> {
  busy.value = true;
  errorText.value = "";
  notice.value = `正在本机 Home Assistant 启动「${handler}」接入流程…`;
  try {
    const r = await apiPost<{
      ok: boolean;
      flow?: UniversalFlowStepView;
      discovered?: { newDevices?: DiscoveredGroupView[] };
      message?: string;
    }>("/integrations/start", { handler });
    if (r.flow) {
      if (r.flow.stepKind === "done") {
        syncFlowDrafts(null);
        notice.value = `${r.flow.integrationName} 已接入成功！`;
        await refresh();
        return;
      }
      if (r.flow.stepKind === "aborted") {
        syncFlowDrafts(null);
        notice.value = r.flow.helpTip || r.message || "该生态已配置或已中止";
        await refresh();
        return;
      }
      syncFlowDrafts(r.flow);
      notice.value = r.flow.helpTip || r.message || "";
    } else if (!r.ok) {
      errorText.value = r.message || `启动「${handler}」失败`;
      notice.value = "";
    }
  } catch (e) {
    errorText.value = `发起接入失败：${e instanceof Error ? e.message : String(e)}`;
    notice.value = "";
  } finally {
    busy.value = false;
  }
}

async function submitUniversalStep(payload: {
  input?: Record<string, unknown>;
  nextStepId?: string;
  callbackUrl?: string;
  pollOnly?: boolean;
}): Promise<void> {
  if (!activeFlow.value) return;
  busy.value = true;
  errorText.value = "";
  try {
    const r = await apiPost<{
      ok: boolean;
      flow?: UniversalFlowStepView;
      discovered?: { newDevices?: DiscoveredGroupView[] };
      message?: string;
    }>("/integrations/step", {
      flowId: activeFlow.value.flowId,
      ...payload,
    });
    if (r.flow?.stepKind === "done") {
      const doneName = r.flow.integrationName;
      const foundCount = r.discovered?.newDevices?.length ?? 0;
      syncFlowDrafts(null);
      notice.value = foundCount > 0
        ? `${doneName} 已接入成功，扫到 ${foundCount} 台新设备，可在下方接管。`
        : `${doneName} 已接入成功，已自动刷新设备列表。`;
      await refresh();
      return;
    }
    if (r.flow?.stepKind === "aborted") {
      syncFlowDrafts(null);
      notice.value = r.flow.helpTip || r.message || "接入流程已结束";
      await refresh();
      return;
    }
    if (r.flow) {
      syncFlowDrafts(r.flow);
      if (r.flow.errorText) errorText.value = r.flow.errorText;
      else notice.value = r.flow.helpTip;
    } else if (!r.ok) {
      errorText.value = r.message || "提交步骤失败";
    }
  } catch (e) {
    errorText.value = `提交失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    busy.value = false;
  }
}

function submitFlowForm(): void {
  if (!activeFlow.value) return;
  const input: Record<string, unknown> = {};
  for (const f of activeFlow.value.fields) {
    const v = flowDrafts.value[f.name];
    if (f.inputType === "number") {
      const n = Number(v);
      if (Number.isFinite(n)) input[f.name] = n;
    } else if (f.inputType === "boolean") {
      input[f.name] = Boolean(v);
    } else {
      input[f.name] = typeof v === "string" ? v.trim() : v;
    }
  }
  void submitUniversalStep({ input });
}

async function cancelActiveFlow(): Promise<void> {
  if (!activeFlow.value) return;
  const id = activeFlow.value.flowId;
  syncFlowDrafts(null);
  notice.value = "已取消当前接入流程";
  await apiPost("/integrations/abort", { flowId: id }).catch(() => null);
}

interface SmartSceneConditionView {
  type: "ambient_light" | "seat_presence" | "home_presence" | "ha_sensor" | "time_window" | "activity_mode";
  op?: string;
  value?: number | string | boolean;
  forMinutes?: number;
  entityId?: string;
  fromHHMM?: string;
  toHHMM?: string;
}
interface SmartSceneActionView {
  deviceKey: string;
  alias: string;
  entityId?: string;
  domain: string;
  service: string;
  paramMode: "custom" | "habit";
  customParams?: Record<string, unknown>;
  habitContext?: string;
  pending?: boolean;
  actionSummary?: string;
}
interface SmartSceneView {
  id: string;
  name: string;
  description: string;
  source: "voice" | "console" | "habit_promoted";
  enabled: boolean;
  triggerMode: "auto" | "phrase" | "both";
  phrases: string[];
  conditions?: SmartSceneConditionView[];
  actions: SmartSceneActionView[];
  condDiag?: Array<{ met: boolean; label: string }>;
  holdReason?: string;
  requireConfirm: boolean;
  lastTriggeredAt?: number;
}
interface HabitProposalView {
  id: string;
  alias: string;
  daysCount: number;
  sampleCount: number;
  summary: string;
  suggestedSceneName: string;
}
const scenes = ref<SmartSceneView[]>([]);
const habitProposals = ref<HabitProposalView[]>([]);
const envSummary = ref("");
const sceneDraftText = ref("");
const editingScene = ref<SmartSceneView | null>(null);
const editingIsNew = ref(false);

const COND_PRESETS = [
  { key: "seat_owner", label: "回到桌前 / 本人在座（需人脸核验）", type: "seat_presence", value: "owner_seated" },
  { key: "seat_empty", label: "离开座位 N 分钟（无人）", type: "seat_presence", value: "empty" },
  { key: "light_dim", label: "环境偏暗 / 很暗", type: "ambient_light", value: "dim_or_dark" },
  { key: "home_arrived", label: "刚到家（手机定位 10 分钟内）", type: "home_presence", value: "arrived_home" },
  { key: "home_away", label: "离家状态（手机定位）", type: "home_presence", value: "away" },
  { key: "act_sleep", label: "入睡状态（手表/健康检测）", type: "activity_mode", value: "sleep" },
  { key: "time_win", label: "指定时间段（HH:MM ~ HH:MM）", type: "time_window", value: "" },
] as const;

function condPresetKeyOf(c: SmartSceneConditionView): string {
  if (c.type === "seat_presence") return c.value === "empty" ? "seat_empty" : "seat_owner";
  if (c.type === "ambient_light") return "light_dim";
  if (c.type === "home_presence") return c.value === "away" ? "home_away" : "home_arrived";
  if (c.type === "activity_mode") return "act_sleep";
  if (c.type === "time_window") return "time_win";
  return "seat_owner";
}

function onCondPresetChange(c: SmartSceneConditionView, key: string): void {
  const p = COND_PRESETS.find((x) => x.key === key);
  if (!p) return;
  c.type = p.type;
  c.value = p.value || undefined;
  if (p.key === "seat_empty") c.forMinutes = c.forMinutes && c.forMinutes > 0 ? c.forMinutes : 5;
  else if (p.key === "seat_owner") c.forMinutes = 0;
  if (p.key === "time_win") {
    c.fromHHMM = c.fromHHMM || "19:00";
    c.toHHMM = c.toHHMM || "23:30";
  }
}

function addDraftCondition(): void {
  if (!editingScene.value) return;
  if (!editingScene.value.conditions) editingScene.value.conditions = [];
  editingScene.value.conditions.push({ type: "seat_presence", value: "owner_seated", forMinutes: 0 });
}

function removeDraftCondition(idx: number): void {
  editingScene.value?.conditions?.splice(idx, 1);
}

interface EditableEntityOpt {
  entityId: string;
  domain: string;
  label: string;
  options?: string[];
  min?: number;
  max?: number;
}

function entityOptionsForDevice(deviceKey: string): EditableEntityOpt[] {
  const dev = adopted.value.find((d) => d.deviceKey === deviceKey);
  if (!dev) return [];
  const out: EditableEntityOpt[] = [];
  const seen = new Set<string>();
  const lightId = dev.entityIds.find((id) => id.startsWith("light."));
  if (lightId) {
    seen.add(lightId);
    out.push({ entityId: lightId, domain: "light", label: "主灯光（开关/按习惯）" });
  }
  for (const ctrl of dev.live?.controls ?? []) {
    if (seen.has(ctrl.entityId)) continue;
    seen.add(ctrl.entityId);
    out.push({
      entityId: ctrl.entityId,
      domain: ctrl.domain,
      label: ctrl.label,
      options: ctrl.options,
      min: ctrl.min,
      max: ctrl.max,
    });
  }
  return out;
}

function currentEntityOpt(a: SmartSceneActionView): EditableEntityOpt | undefined {
  return entityOptionsForDevice(a.deviceKey).find((e) => e.entityId === a.entityId);
}

function onActionDeviceChange(a: SmartSceneActionView, nextKey: string): void {
  const dev = adopted.value.find((d) => d.deviceKey === nextKey);
  if (!dev) return;
  a.deviceKey = dev.deviceKey;
  a.alias = dev.alias;
  a.pending = false;
  const first = entityOptionsForDevice(dev.deviceKey)[0];
  if (first) onActionEntityChange(a, first.entityId);
}

function onActionEntityChange(a: SmartSceneActionView, nextEntityId: string): void {
  const opt = entityOptionsForDevice(a.deviceKey).find((e) => e.entityId === nextEntityId);
  if (!opt) return;
  a.entityId = opt.entityId;
  a.domain = opt.domain;
  if (opt.domain === "select") {
    a.service = "select_option";
    a.paramMode = "custom";
    a.customParams = { option: opt.options?.[0] ?? "" };
  } else if (opt.domain === "number") {
    a.service = "set_value";
    a.paramMode = "custom";
    a.customParams = { value: opt.min ?? 10 };
  } else {
    a.service = "turn_on";
    a.paramMode = opt.domain === "light" ? "habit" : "custom";
    a.customParams = {};
  }
}

function addDraftAction(): void {
  if (!editingScene.value || !adopted.value.length) return;
  const dev = adopted.value[0];
  const first = entityOptionsForDevice(dev.deviceKey)[0];
  const act: SmartSceneActionView = {
    deviceKey: dev.deviceKey,
    alias: dev.alias,
    entityId: first?.entityId,
    domain: first?.domain ?? "light",
    service: first?.domain === "select" ? "select_option" : first?.domain === "number" ? "set_value" : "turn_on",
    paramMode: first?.domain === "light" ? "habit" : "custom",
    customParams: first?.domain === "select" ? { option: first.options?.[0] ?? "" } : first?.domain === "number" ? { value: first.min ?? 10 } : {},
    pending: false,
  };
  editingScene.value.actions.push(act);
}

function removeDraftAction(idx: number): void {
  if (!editingScene.value || editingScene.value.actions.length <= 1) return;
  editingScene.value.actions.splice(idx, 1);
}

function openEditScene(s: SmartSceneView): void {
  editingScene.value = JSON.parse(JSON.stringify({
    ...s,
    conditions: s.conditions ?? [],
    actions: s.actions.map((a) => ({ ...a, customParams: a.customParams ? { ...a.customParams } : {} })),
  })) as SmartSceneView;
  editingIsNew.value = false;
  errorText.value = "";
}

function cancelEditScene(): void {
  editingScene.value = null;
  editingIsNew.value = false;
}

async function saveEditingScene(): Promise<void> {
  if (!editingScene.value) return;
  busy.value = true;
  errorText.value = "";
  try {
    const data = await apiPost<{ ok: boolean; scene?: SmartSceneView; message?: string }>("/scenes/save", {
      scene: editingScene.value,
    });
    if (!data.ok) {
      errorText.value = data.message || "保存规则失败";
    } else {
      notice.value = `已保存场景「${data.scene?.name ?? editingScene.value.name}」`;
      editingScene.value = null;
      editingIsNew.value = false;
      sceneDraftText.value = "";
      await refreshScenes();
    }
  } catch (e) {
    errorText.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function refreshScenes(): Promise<void> {
  try {
    const res = await fetch(`${API}/scenes`);
    const data = (await res.json()) as {
      ok: boolean;
      scenes?: SmartSceneView[];
      proposals?: HabitProposalView[];
      envSummary?: string;
    };
    if (!data.ok) return;
    const nextScenes = data.scenes ?? [];
    scenes.value = nextScenes;
    habitProposals.value = data.proposals ?? [];
    envSummary.value = data.envSummary ?? "";
    const maxTrig = nextScenes.reduce((mx, s) => Math.max(mx, s.lastTriggeredAt ?? 0), 0);
    if (lastSeenTriggerAt > 0 && maxTrig > lastSeenTriggerAt && !busy.value) {
      lastSeenTriggerAt = maxTrig;
      void refresh(true);
    } else if (maxTrig > lastSeenTriggerAt) {
      lastSeenTriggerAt = maxTrig;
    }
  } catch {  }
}

async function createSceneFromText(): Promise<void> {
  const text = sceneDraftText.value.trim();
  if (!text) return;
  busy.value = true;
  errorText.value = "";
  try {
    const data = await apiPost<{
      ok: boolean;
      scene?: SmartSceneView;
      scenes?: SmartSceneView[];
      executedNotes?: string[];
      summary?: string;
      message?: string;
    }>("/scenes/create-nl", { text });
    if (!data.ok) {
      errorText.value = data.message || "未能解析出有效规则，请换句话描述条件和想控制的设备";
    } else {
      sceneDraftText.value = "";
      const list = data.scenes?.length ? data.scenes : (data.scene ? [data.scene] : []);
      const execHint = data.executedNotes?.length ? `（已立即执行：${data.executedNotes.join("、")}）` : "";
      notice.value = `已直接生效 ${list.length} 条规则：${data.summary || list.map((x) => x.name).join("、")}${execHint}（可随时点右侧「编辑」微调）`;
      await refreshScenes();
      if (data.executedNotes?.length) await refresh(true);
    }
  } catch (e) {
    errorText.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function runSceneNow(s: SmartSceneView): Promise<void> {
  busy.value = true;
  errorText.value = "";
  try {
    const res = await apiPost<{ ok: boolean; triggered?: boolean; message?: string }>("/scenes/run", { id: s.id });
    if (!res.ok) {
      errorText.value = res.message || "试跑场景失败";
    } else if (res.triggered === false) {
      notice.value = res.message || `场景「${s.name}」当前条件未满足，未执行`;
      lastReply.value = res.message || "";
      await refreshScenes();
    } else {
      notice.value = `条件全部满足，已试跑场景「${s.name}」`;
      lastReply.value = res.message || "";
      await refresh(true);
      await refreshScenes();
    }
  } catch (e) {
    errorText.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function toggleScene(s: SmartSceneView): Promise<void> {
  busy.value = true;
  try {
    await apiPost("/scenes/toggle", { id: s.id, enabled: !s.enabled });
    await refreshScenes();
  } finally {
    busy.value = false;
  }
}

async function removeScene(s: SmartSceneView): Promise<void> {
  busy.value = true;
  try {
    await apiPost("/scenes/delete", { id: s.id });
    await refreshScenes();
  } finally {
    busy.value = false;
  }
}

async function promoteHabit(p: HabitProposalView): Promise<void> {
  busy.value = true;
  try {
    const res = await apiPost<{ ok: boolean; scene?: SmartSceneView }>("/habits/promote", { id: p.id });
    if (res.ok) notice.value = `已将习惯升级为自动场景「${res.scene?.name ?? p.suggestedSceneName}」`;
    await refreshScenes();
  } finally {
    busy.value = false;
  }
}

async function dismissHabit(p: HabitProposalView): Promise<void> {
  busy.value = true;
  try {
    await apiPost("/habits/dismiss", { id: p.id });
    await refreshScenes();
  } finally {
    busy.value = false;
  }
}

async function apiPost<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return (await res.json()) as T;
}

function syncSliders(): void {
  for (const d of adopted.value) {
    if (typeof d.live?.brightnessPct === "number") {
      brightnessDrafts.value[d.deviceKey] = d.live.brightnessPct;
    } else if (brightnessDrafts.value[d.deviceKey] === undefined) {
      brightnessDrafts.value[d.deviceKey] = 50;
    }
    if (typeof d.live?.colorTempKelvin === "number") {
      kelvinDrafts.value[d.deviceKey] = d.live.colorTempKelvin;
    } else if (kelvinDrafts.value[d.deviceKey] === undefined) {
      kelvinDrafts.value[d.deviceKey] = 3500;
    }
    if (purposeDrafts.value[d.deviceKey] === undefined) {
      purposeDrafts.value[d.deviceKey] = d.purpose ?? "";
    }
  }
}

async function refresh(silent = false): Promise<void> {
  if (!silent) {
    loading.value = true;
    errorText.value = "";
  }
  try {
    const res = await fetch(`${API}/status`);
    const data = (await res.json()) as {
      ok: boolean;
      hub?: { url: string; tokenSet: boolean; xiaomiConfigured?: boolean; managed?: boolean; runtimeState?: string };
      env?: LocalHubEnvView;
      install?: HubInstallStateView;
      adopted?: AdoptedDeviceView[];
      activeXiaomiFlow?: { flowId: string; authUrl: string } | null;
      error?: string;
    };
    if (!data.ok) {
      if (!silent) errorText.value = data.error || "获取智能家居状态失败";
      return;
    }
    hubUrl.value = data.hub?.url || "http://127.0.0.1:8123";
    hubReady.value = Boolean(data.hub?.tokenSet);
    hubManaged.value = Boolean(data.hub?.managed);
    hubRuntimeState.value = data.hub?.runtimeState || "idle";
    xiaomiConfigured.value = Boolean(data.hub?.xiaomiConfigured);
    env.value = data.env ?? null;
    if (data.install) {
      const wasRunning = install.value.running;
      install.value = data.install;
      if (data.install.running) {
        ensureInstallPoll();
      } else {
        stopInstallPoll();
        if (wasRunning && data.install.stage === "done") {
          notice.value = data.install.message || "本地智能家居中枢已安装并初始化完成";
        }
      }
    }
    adopted.value = data.adopted ?? [];
    syncSliders();
    if (!silent) {
      void refreshScenes();
      void refreshIntegrations(true);
    }
    if (data.activeXiaomiFlow) {
      authFlowId.value = data.activeXiaomiFlow.flowId;
      authUrl.value = data.activeXiaomiFlow.authUrl;
    }
    if (!silent && hubReady.value && (env.value?.haRunning ?? true)) {
      await scanDevices(true);
    }
  } catch (e) {
    if (!silent) errorText.value = `连不上大脑服务：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    if (!silent) loading.value = false;
  }
}

async function triggerHubInstall(): Promise<void> {
  busy.value = true;
  errorText.value = "";
  notice.value = "已启动一键安装配置流程，请留意进度提示…";
  try {
    const r = await apiPost<{ ok: boolean; install?: HubInstallStateView; error?: string }>("/install");
    if (!r.ok) {
      errorText.value = r.error || "启动安装失败";
      return;
    }
    if (r.install) install.value = r.install;
    ensureInstallPoll();
  } catch (e) {
    errorText.value = `启动安装失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    busy.value = false;
  }
}

async function startLocalHubNow(): Promise<void> {
  busy.value = true;
  errorText.value = "";
  notice.value = "正在拉起本机 Home Assistant 中枢（约需 5~15 秒）…";
  try {
    const r = await apiPost<{ ok: boolean; message?: string }>("/start-hub");
    if (!r.ok) {
      errorText.value = r.message || "启动中枢失败";
      notice.value = "";
      return;
    }
    notice.value = r.message || "本机中枢已就绪";
    await refresh();
  } catch (e) {
    errorText.value = `启动中枢失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    busy.value = false;
  }
}

async function scanDevices(silent = false): Promise<void> {
  if (!silent) { busy.value = true; notice.value = "正在扫描本地中枢里的设备…"; errorText.value = ""; }
  try {
    const r = await apiPost<{ ok: boolean; newDevices?: DiscoveredGroupView[]; error?: string }>("/discover");
    if (!r.ok) {
      if (!silent) errorText.value = r.error || "扫描失败";
      return;
    }
    newDevices.value = r.newDevices ?? [];
    for (const d of newDevices.value) {
      if (!aliasDrafts.value[d.deviceKey]) aliasDrafts.value[d.deviceKey] = d.suggestedName;
    }
    if (!silent) {
      notice.value = newDevices.value.length
        ? `发现了 ${newDevices.value.length} 台新设备，起个名字点「接管」即可开始语音/文字控制。`
        : "扫描完成，当前没有未接管的新设备。";
    }
  } catch (e) {
    if (!silent) errorText.value = `扫描失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    if (!silent) busy.value = false;
  }
}

async function submitXiaomiCallback(): Promise<void> {
  busy.value = true;
  errorText.value = "";
  notice.value = "正在完成小米授权、自动导入家庭并扫描新设备…";
  try {
    const r = await apiPost<{ ok: boolean; finished?: boolean; discoveredCount?: number; message?: string }>("/xiaomi/callback", {
      flowId: authFlowId.value,
      callbackUrl: callbackUrl.value.trim(),
    });
    if (!r.ok) {
      errorText.value = r.message || "完成授权失败";
      notice.value = "";
      return;
    }
    notice.value = r.message || "米家接入成功！";
    callbackUrl.value = "";
    authUrl.value = "";
    authFlowId.value = "";
    xiaomiConfigured.value = true;
    await refresh();
  } catch (e) {
    errorText.value = `提交回调失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    busy.value = false;
  }
}

async function adopt(dev: DiscoveredGroupView): Promise<void> {
  busy.value = true;
  errorText.value = "";
  const alias = (aliasDrafts.value[dev.deviceKey] || dev.suggestedName).trim();
  try {
    const r = await apiPost<{ ok: boolean; message?: string; error?: string }>("/adopt", {
      deviceKey: dev.deviceKey,
      alias,
    });
    if (!r.ok) {
      errorText.value = r.message || r.error || "接管失败";
      return;
    }
    notice.value = r.message || `已接管「${alias}」`;
    await refresh();
  } finally {
    busy.value = false;
  }
}

async function ignore(dev: DiscoveredGroupView): Promise<void> {
  busy.value = true;
  try {
    await apiPost("/ignore", { deviceKey: dev.deviceKey });
    notice.value = `已忽略「${dev.suggestedName}」`;
    await scanDevices(true);
  } finally {
    busy.value = false;
  }
}

async function savePurpose(dev: AdoptedDeviceView): Promise<void> {
  busy.value = true;
  errorText.value = "";
  try {
    const r = await apiPost<{ ok: boolean; message?: string }>("/purpose", {
      deviceKey: dev.deviceKey,
      purpose: (purposeDrafts.value[dev.deviceKey] ?? "").trim(),
    });
    if (!r.ok) {
      errorText.value = r.message || "保存用途备注失败";
      return;
    }
    notice.value = r.message || "已保存用途备注";
    await refresh(true);
  } finally {
    busy.value = false;
  }
}

const PRESET_AREAS = ["书桌", "卧室", "卫生间", "客厅", "玄关", "走廊", "厨房", "阳台"];
const areaDrafts = ref<Record<string, string>>({});

async function setDeviceArea(dev: AdoptedDeviceView, area: string): Promise<void> {
  const clean = area.trim();
  if (!clean) return;
  busy.value = true;
  errorText.value = "";
  try {
    const r = await apiPost<{ ok: boolean; message?: string }>("/area", { deviceKey: dev.deviceKey, area: clean });
    if (!r.ok) { errorText.value = r.message || "更新所属区域失败"; return; }
    notice.value = r.message || `已归属「${clean}」`;
    await refresh(true);
  } finally {
    busy.value = false;
  }
}

const cameraProbeBusyKey = ref<string | null>(null);

async function toggleCameraFaceRecognition(dev: AdoptedDeviceView, enabled: boolean): Promise<void> {
  busy.value = true;
  errorText.value = "";
  notice.value = "";
  try {
    const r = await apiPost<{ ok: boolean; message?: string }>("/camera/face-recognition", {
      deviceKey: dev.deviceKey,
      enabled,
    });
    if (!r.ok) {
      errorText.value = r.message || "切换摄像头人脸核验失败";
      return;
    }
    notice.value = r.message || (enabled ? "已开启事件人脸核验" : "已关闭人脸核验");
    await refresh(true);
  } finally {
    busy.value = false;
  }
}

async function testCameraFaceProbe(dev: AdoptedDeviceView): Promise<void> {
  cameraProbeBusyKey.value = dev.deviceKey;
  errorText.value = "";
  notice.value = "";
  try {
    const r = await apiPost<{ ok: boolean; message?: string }>("/camera/probe", {
      deviceKey: dev.deviceKey,
    });
    if (!r.ok) {
      errorText.value = r.message || "抓拍核验失败";
      return;
    }
    notice.value = r.message || "已完成本机离线人脸核验";
    await refresh(true);
  } finally {
    cameraProbeBusyKey.value = null;
  }
}

function formatCameraProbeDiag(diag?: CameraProbeDiagView | null): string {
  if (!diag) return "";
  const hhmm = new Date(diag.at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const trig = diag.trigger === "manual" ? "手动测试" : "事件触发";
  if (diag.verdict === "owner") return `${hhmm}（${trig}）：识别到本人`;
  if (diag.verdict === "known") return `${hhmm}（${trig}）：识别到好友「${diag.matchedPersonName || "已知"}」`;
  if (diag.verdict === "other") return `${hhmm}（${trig}）：画面有人（访客）`;
  if (diag.verdict === "error") return `${hhmm}（${trig}）：快照拉取失败`;
  return `${hhmm}（${trig}）：未检测到清晰正脸`;
}

function startRename(dev: AdoptedDeviceView): void {
  editingKey.value = dev.deviceKey;
  renameDraft.value = dev.alias;
}

async function commitRename(deviceKey: string): Promise<void> {
  busy.value = true;
  errorText.value = "";
  try {
    const r = await apiPost<{ ok: boolean; message?: string }>("/rename", { deviceKey, alias: renameDraft.value });
    if (!r.ok) { errorText.value = r.message || "改名失败"; return; }
    editingKey.value = null;
    notice.value = r.message || "改名成功";
    await refresh();
  } finally {
    busy.value = false;
  }
}

async function removeDevice(dev: AdoptedDeviceView): Promise<void> {
  busy.value = true;
  errorText.value = "";
  try {
    const r = await apiPost<{ ok: boolean; message?: string }>("/remove", { deviceKey: dev.deviceKey });
    if (!r.ok) { errorText.value = r.message || "移除失败"; return; }
    notice.value = r.message || `已移除「${dev.alias}」`;
    await refresh();
  } finally {
    busy.value = false;
  }
}

async function quickControl(text: string): Promise<void> {
  busy.value = true;
  errorText.value = "";
  try {
    const r = await apiPost<{ ok: boolean; reply?: string; message?: string }>("/control", { text });
    lastReply.value = (r.reply || r.message || "").replace(/^【[^】]+】/, "").replace(/[。！]?\s*请[^。！]*告诉(?:主人|用户)[^。！]*[。！]?/g, "").trim();
    if (!r.ok) errorText.value = lastReply.value;
    await refresh();
  } catch (e) {
    errorText.value = `控制失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    busy.value = false;
  }
}

async function actStructured(body: {
  deviceKey: string;
  action: "turn_on" | "turn_off" | "set_brightness" | "set_color_temp" | "set_rgb" | "set_number" | "select_option" | "toggle_switch";
  entityId?: string;
  brightnessPct?: number;
  colorTempKelvin?: number;
  rgbColor?: [number, number, number];
  value?: number;
  option?: string;
  on?: boolean;
}): Promise<void> {
  busy.value = true;
  errorText.value = "";
  try {
    const r = await apiPost<{ ok: boolean; reply?: string }>("/act", body);
    lastReply.value = (r.reply || "").replace(/^【[^】]+】/, "").replace(/[。！]?\s*请[^。！]*告诉(?:主人|用户)[^。！]*[。！]?/g, "").trim();
    if (!r.ok) errorText.value = lastReply.value || "执行失败";
    await refresh();
  } catch (e) {
    errorText.value = `控制失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    busy.value = false;
  }
}

const expandedDevs = ref<Record<string, boolean>>({});
const devSearch = ref("");
const filteredAdopted = computed(() => {
  const q = devSearch.value.trim().toLowerCase();
  if (!q) return adopted.value;
  return adopted.value.filter((d) =>
    d.alias.toLowerCase().includes(q)
    || d.capabilitiesSummary.toLowerCase().includes(q)
    || (d.purpose || "").toLowerCase().includes(q)
    || (d.live?.summary || "").toLowerCase().includes(q)
  );
});
const allDevsExpanded = computed(() =>
  adopted.value.length > 0 && adopted.value.every((d) => !!expandedDevs.value[d.deviceKey])
);
function toggleDevExpand(key: string): void {
  expandedDevs.value = { ...expandedDevs.value, [key]: !expandedDevs.value[key] };
}
function toggleAllDevsExpand(): void {
  const next = !allDevsExpanded.value;
  const map: Record<string, boolean> = {};
  for (const d of adopted.value) map[d.deviceKey] = next;
  expandedDevs.value = map;
}
function shortStatusBadge(dev: AdoptedDeviceView): string {
  const live = dev.live;
  if (!live) return "待刷新";
  if (!live.online) return "离线";
  const summary = (live.summary || "").trim();
  const totalPower = summary.match(/总功率[:：]\s*([\d.]+\s*W)/i)?.[1];
  if (totalPower) return `在线 · ${totalPower.replace(/\s+/g, "")}`;
  if (dev.domains.includes("light")) {
    if (live.powerState === "off") return "已关闭";
    const pct = live.brightnessPct != null ? ` · ${live.brightnessPct}%` : "";
    return `已开启${pct}`;
  }
  if (live.decodedReadings?.length) {
    const active = live.decodedReadings.filter((x) => x.active);
    return active.length ? `${active.length} 口供电中` : "待机中";
  }
  const firstSeg = summary.split(/[;；]/)[0]?.replace(/^[^:：]{12,}[:：]\s*/, "").trim() || "";
  if (firstSeg && firstSeg.length <= 16) return firstSeg;
  if (live.powerState === "on") return "已开启";
  if (live.powerState === "off") return "已关闭";
  return firstSeg ? `${firstSeg.slice(0, 14)}…` : "在线";
}
function compactLiveLine(dev: AdoptedDeviceView): string {
  const live = dev.live;
  if (!live) return "尚未获取状态";
  if (!live.online) return "设备当前离线";
  if (live.decodedReadings?.length) {
    const active = live.decodedReadings.filter((x) => x.active).map((x) => `${x.label} ${x.summary}`);
    const totalPower = (live.summary || "").match(/总功率[:：]\s*([\d.]+\s*W)/i)?.[1];
    const parts: string[] = [];
    if (totalPower) parts.push(`总功率 ${totalPower.replace(/\s+/g, "")}`);
    if (active.length) parts.push(active.join(" · "));
    else parts.push(`${live.decodedReadings.length} 口空闲/待机`);
    return parts.join(" · ");
  }
  const clean = (live.summary || "").replace(/\s+/g, " ").trim();
  return clean || (live.powerState === "on" ? "运行中" : live.powerState === "off" ? "已关闭" : "在线");
}

onMounted(() => {
  void refresh();
  void refreshBridges();
  void refreshDeviceProfiles();
  sceneLiveTimer = setInterval(() => {
    if (!props.active) return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (shTab.value === "scenes" || shTab.value === "devices") {
      void refreshScenes();
    }
    if (shTab.value === "connect" || activeFlow.value !== null) {
      void refreshIntegrations(true);
    }
  }, 5000);
});
onUnmounted(() => {
  stopInstallPoll();
  if (sceneLiveTimer) {
    clearInterval(sceneLiveTimer);
    sceneLiveTimer = null;
  }
});
defineExpose({ refresh });
</script>

<template>
  <div class="at-page sh-page">

    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="home" :size="16" /></span>
          智能家居
        </h2>
        <p class="at-page-sub">
          通过本机 Home Assistant 接入智能家居，支持语音控制与自然语言自动化
        </p>
      </div>
      <div class="at-page-actions">
        <span class="at-pill" :class="{ ok: hubReady && (env?.haRunning ?? true) }">
          <span class="at-dot"></span>
          {{ (env?.haRunning ?? hubReady) ? (hubManaged ? "中枢运行中 · 托管" : "中枢在线") : (env?.haInstalled ? "中枢未启动" : "中枢未安装") }}
        </span>
        <span class="at-pill" :class="{ ok: configuredEntries.length > 0 || xiaomiConfigured }">
          {{ configuredEntries.length > 0 ? `${configuredEntries.length} 个生态` : (xiaomiConfigured ? "米家已接入" : "待接入生态") }}
        </span>
        <button class="sh-btn" :disabled="loading || busy" @click="refresh(false)">
          <UiIcon name="refresh" :size="14" /> 刷新
        </button>
        <button class="sh-btn primary" :disabled="loading || busy || !hubReady || !(env?.haRunning ?? true)" @click="scanDevices(false)">
          <UiIcon name="search" :size="14" /> 扫描设备
        </button>
      </div>
    </header>

    <div v-if="notice" class="at-notice ok">
      <UiIcon name="check-circle" :size="15" />
      <span>{{ notice }}</span>
    </div>
    <div v-if="errorText" class="at-notice err">
      <UiIcon name="alert-triangle" :size="15" />
      <span>{{ errorText }}</span>
    </div>

    <section v-if="needsHubSetup" class="at-card sh-setup-card">
      <div class="at-card-head">
        <h3 class="at-card-title"><UiIcon name="plug" :size="15" /> 本机智能家居中枢一键安装（WSL2 + Home Assistant）</h3>
        <button class="sh-btn primary" :disabled="busy || install.running" @click="triggerHubInstall">
          <UiIcon name="zap" :size="14" />
          {{ install.running ? `安装配置中 (${install.percent}%)…` : (install.stage === "needs_reboot" ? "重启后继续安装" : "一键安装并配置") }}
        </button>
      </div>
      <div v-if="env" class="sh-env-row">
        <span class="at-pill" :class="{ ok: env.wslAvailable && !!env.wslDistro }">
          WSL2 · {{ env.wslDistro ? env.wslDistro : (env.wslAvailable ? "缺少 Ubuntu" : "未安装") }}
        </span>
        <span class="at-pill" :class="{ ok: env.haInstalled }">
          Home Assistant · {{ env.haInstalled ? "已安装" : "未安装" }}
        </span>
        <span class="at-pill" :class="{ ok: env.xiaomiComponentInstalled }">
          米家组件 · {{ env.xiaomiComponentInstalled ? "已安装" : "未安装" }}
        </span>
      </div>
      <p class="sh-sub">
        {{ install.message || "首次使用本地智能家居需要本机 WSL2 与 Home Assistant Core。点击上方按钮会自动安装缺失组件、随桌宠托管拉起并完成初始化。" }}
      </p>
      <div v-if="install.running || install.percent > 0" class="sh-progress-wrap">
        <div class="sh-progress-bar" :style="{ width: `${Math.min(100, Math.max(4, install.percent))}%` }"></div>
      </div>
      <div v-if="install.needsReboot" class="at-notice warn">
        <UiIcon name="alert-triangle" :size="15" />
        <span>WSL2 系统组件已就绪，请先重启一次电脑；重启打开 Partita 后再点「继续安装」即可全自动完成。</span>
      </div>
      <div v-if="install.stage === 'error' && install.error" class="at-notice err">
        <UiIcon name="alert-triangle" :size="15" />
        <span>安装出错：{{ install.error }}</span>
      </div>
      <details v-if="install.logs.length" :open="install.running" class="sh-install-logs">
        <summary>查看安装日志（最近 {{ install.logs.length }} 行）</summary>
        <pre>{{ install.logs.join("\n") }}</pre>
      </details>
    </section>

    <section v-else-if="needsHubStart" class="at-card">
      <div class="at-card-head">
        <h3 class="at-card-title"><UiIcon name="power" :size="15" /> 本机智能家居中枢当前未运行</h3>
        <button class="sh-btn primary" :disabled="busy" @click="startLocalHubNow">
          <UiIcon name="play" :size="14" /> 启动中枢
        </button>
      </div>
      <p class="sh-sub">平时随桌宠大脑自动拉起并在后台保活；如被手动停掉或休眠中断，点一下即可恢复。</p>
    </section>

    <nav class="at-seg" role="tablist">
      <button class="at-seg-btn" :class="{ on: shTab === 'devices' }" @click="shTab = 'devices'">
        <UiIcon name="bulb" :size="14" />
        <span>已接管设备</span>
        <span class="at-seg-count">{{ adopted.length }}</span>
        <span v-if="newDevices.length" class="at-seg-count new">+{{ newDevices.length }}</span>
      </button>
      <button class="at-seg-btn" :class="{ on: shTab === 'scenes' }" @click="shTab = 'scenes'">
        <UiIcon name="zap" :size="14" />
        <span>场景与自动化</span>
        <span class="at-seg-count">{{ scenes.length }}</span>
      </button>
      <button class="at-seg-btn" :class="{ on: shTab === 'connect' }" @click="shTab = 'connect'">
        <UiIcon name="globe" :size="14" />
        <span>接入生态</span>
        <span v-if="configuredEntries.length" class="at-seg-count">{{ configuredEntries.length }}</span>
      </button>
    </nav>

    <div v-show="shTab === 'devices'" class="at-stack">
      <section v-if="newDevices.length" class="at-card sh-new-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 发现 {{ newDevices.length }} 台新设备</h3>
          <span class="at-pill accent">等待确认接管</span>
        </div>
        <div class="at-list">
          <div v-for="d in newDevices" :key="d.deviceKey" class="at-row">
            <div class="sh-item-main">
              <b>{{ d.suggestedName }}</b>
              <small>{{ d.capabilitiesSummary }} · {{ d.entities.length }} 个控制项</small>
            </div>
            <div class="sh-item-actions">
              <input v-model="aliasDrafts[d.deviceKey]" type="text" class="sh-input small" placeholder="设备称呼" />
              <button class="sh-btn primary sm" :disabled="busy" @click="adopt(d)">
                <UiIcon name="check" :size="13" /> 接管
              </button>
              <button class="sh-btn sm" :disabled="busy" @click="ignore(d)">忽略</button>
            </div>
          </div>
        </div>
      </section>

      <div v-if="lastReply" class="at-notice">
        <UiIcon name="activity" :size="15" />
        <span>{{ lastReply }}</span>
      </div>

      <section v-if="!adopted.length" class="at-card at-empty">
        还没有已接管的设备。切换到「接入生态」完成品牌授权并扫描后，设备会自动出现在这里，之后也可直接用语音控制。
      </section>

      <template v-else>
        <div class="sh-grid-toolbar">
          <div class="sh-search-wrap">
            <UiIcon name="search" :size="14" />
            <input
              v-model="devSearch"
              type="text"
              class="sh-search-input"
              placeholder="筛选设备名、能力或用途备注…"
            />
            <button v-if="devSearch" class="sh-search-clear" type="button" @click="devSearch = ''"><UiIcon name="x" :size="12" /></button>
          </div>
          <span class="sh-grid-count">{{ filteredAdopted.length }} / {{ adopted.length }} 台设备</span>
          <button class="sh-btn sm" type="button" @click="toggleAllDevsExpand">
            <UiIcon :name="allDevsExpanded ? 'chevron-down' : 'chevron-right'" :size="13" />
            {{ allDevsExpanded ? "全部收起" : "全部展开" }}
          </button>
        </div>

        <p v-if="!filteredAdopted.length" class="at-card at-empty">没有匹配「{{ devSearch }}」的设备。</p>

        <div v-else class="sh-device-grid">
          <article
            v-for="dev in filteredAdopted"
            :key="dev.deviceKey"
            class="at-card sh-dev-card"
            :class="{ expanded: !!expandedDevs[dev.deviceKey] }"
          >
            <div class="sh-dev-head">
              <div class="sh-item-main">
                <div class="sh-title-row">
                  <template v-if="editingKey === dev.deviceKey">
                    <input v-model="renameDraft" type="text" class="sh-input small" @keydown.enter="commitRename(dev.deviceKey)" />
                    <button class="sh-btn primary sm" :disabled="busy" @click="commitRename(dev.deviceKey)">保存</button>
                    <button class="sh-btn sm" @click="editingKey = null">取消</button>
                  </template>
                  <template v-else>
                    <span class="at-ic-badge" :class="{ ok: dev.live?.online && dev.live?.powerState !== 'off' }">
                      <UiIcon :name="dev.domains.includes('light') ? 'bulb' : dev.domains.includes('camera') ? 'camera' : dev.domains.includes('switch') ? 'power' : 'zap'" :size="15" />
                    </span>
                    <div class="sh-dev-name-wrap">
                      <b :title="dev.alias">{{ dev.alias }}</b>
                      <small :title="`${dev.capabilitiesSummary} · ${dev.entityIds.length} 实体`">
                        {{ dev.capabilitiesSummary }} · {{ dev.entityIds.length }} 实体
                      </small>
                    </div>
                  </template>
                </div>
              </div>
              <span
                class="at-pill sh-status-pill"
                :class="{ ok: dev.live?.online && dev.live?.powerState !== 'off' }"
                :title="dev.live ? (dev.live.online ? dev.live.summary : '离线') : '待刷新'"
              >
                <span class="at-dot"></span>
                <span class="sh-status-pill-text">{{ shortStatusBadge(dev) }}</span>
              </span>
            </div>

            <div class="sh-compact-strip" :title="dev.live?.summary || ''">
              <span class="sh-compact-text">{{ compactLiveLine(dev) }}</span>
              <span class="sh-area-chip" :class="{ warn: dev.area === '未分配' }" :title="`所属区域：${dev.area || '书桌'}（同区域传感器独立联动，跨房间不串台）`">
                <UiIcon name="home" :size="11" /> {{ dev.area || "书桌" }}
              </span>
              <span
                v-if="dev.domains.includes('camera')"
                class="sh-face-chip"
                :class="{ on: dev.faceRecognitionEnabled }"
                :title="dev.faceRecognitionEnabled ? '已开启事件触发本机离线人脸核验（不常驻拉流）' : '默认关闭人脸核验，仅作普通设备纳管'"
              >
                <UiIcon name="shield" :size="11" /> {{ dev.faceRecognitionEnabled ? "人脸核验已开" : "人脸核验关" }}
              </span>
              <span v-if="dev.purpose" class="sh-purpose-chip" :title="`用途：${dev.purpose}`">{{ dev.purpose }}</span>
            </div>

            <div class="sh-dev-actions">
              <template v-if="dev.domains.includes('light')">
                <button class="sh-btn primary sm" :disabled="busy" @click="actStructured({ deviceKey: dev.deviceKey, action: 'turn_on' })">
                  <UiIcon name="power" :size="13" /> 开灯
                </button>
                <button class="sh-btn sm" :disabled="busy" @click="actStructured({ deviceKey: dev.deviceKey, action: 'turn_off' })">关灯</button>
              </template>
              <template v-else-if="dev.domains.includes('switch')">
                <button class="sh-btn primary sm" :disabled="busy" @click="quickControl(`把${dev.alias}开启`)">
                  <UiIcon name="power" :size="13" /> 开启
                </button>
                <button class="sh-btn sm" :disabled="busy" @click="quickControl(`把${dev.alias}断电`)">断电</button>
              </template>
              <button class="sh-btn sm" :disabled="busy" @click="quickControl(`${dev.alias}现在状态`)">
                <UiIcon name="refresh" :size="13" /> 读回
              </button>
              <div class="sh-dev-spacer"></div>
              <button class="sh-btn ghost sm" type="button" @click="toggleDevExpand(dev.deviceKey)">
                <UiIcon :name="expandedDevs[dev.deviceKey] ? 'chevron-down' : 'chevron-right'" :size="13" />
                {{ expandedDevs[dev.deviceKey] ? "收起" : "详情与控制" }}
              </button>
            </div>

            <template v-if="expandedDevs[dev.deviceKey]">
              <div v-if="dev.live?.online && dev.live.summary && dev.live.summary.length > 26" class="sh-dev-section sh-full-summary">
                {{ dev.live.summary }}
              </div>

              <div v-if="dev.domains.includes('light')" class="sh-dev-section">
                <div class="sh-slider-row">
                  <span class="sh-slider-label">亮度 <b class="at-num">{{ brightnessDrafts[dev.deviceKey] ?? 50 }}%</b></span>
                  <button class="sh-btn sm" :disabled="busy" @click="quickControl(`${dev.alias}暗一点`)">暗</button>
                  <input
                    v-model.number="brightnessDrafts[dev.deviceKey]"
                    type="range"
                    min="1"
                    max="100"
                    class="sh-range"
                    :disabled="busy"
                    @change="actStructured({ deviceKey: dev.deviceKey, action: 'set_brightness', brightnessPct: brightnessDrafts[dev.deviceKey] })"
                  />
                  <button class="sh-btn sm" :disabled="busy" @click="quickControl(`${dev.alias}亮一点`)">亮</button>
                </div>

                <div v-if="dev.live?.supportsColorTemp !== false" class="sh-slider-row">
                  <span class="sh-slider-label">色温 <b class="at-num">{{ kelvinDrafts[dev.deviceKey] ?? 3500 }}K</b></span>
                  <button class="sh-btn sm" :disabled="busy" @click="quickControl(`${dev.alias}暖一点`)">暖</button>
                  <input
                    v-model.number="kelvinDrafts[dev.deviceKey]"
                    type="range"
                    :min="dev.live?.minKelvin ?? 1700"
                    :max="dev.live?.maxKelvin ?? 6500"
                    step="100"
                    class="sh-range ct"
                    :disabled="busy"
                    @change="actStructured({ deviceKey: dev.deviceKey, action: 'set_color_temp', colorTempKelvin: kelvinDrafts[dev.deviceKey] })"
                  />
                  <button class="sh-btn sm" :disabled="busy" @click="quickControl(`${dev.alias}冷一点`)">冷</button>
                </div>

                <div v-if="dev.live?.supportsRgb !== false" class="sh-rgb-row">
                  <span class="sh-slider-label">彩光</span>
                  <button
                    v-for="c in RGB_PRESETS"
                    :key="c.label"
                    class="sh-swatch"
                    :style="{ background: c.hex }"
                    :title="c.label"
                    :disabled="busy"
                    @click="actStructured({ deviceKey: dev.deviceKey, action: 'set_rgb', rgbColor: c.rgb })"
                  ></button>
                </div>
              </div>

              <div v-if="dev.live?.decodedReadings?.length" class="sh-dev-section sh-decoded-row">
                <span v-for="item in dev.live.decodedReadings" :key="item.key" class="at-pill" :class="{ ok: item.active }">
                  <UiIcon v-if="item.active" name="zap" :size="12" />
                  {{ item.label }} · {{ item.summary }}
                </span>
              </div>

              <details v-if="dev.live?.controls?.length || dev.live?.opaqueCount" class="sh-dev-section sh-caps-details">
                <summary>
                  <UiIcon name="sliders" :size="13" />
                  全部能力与精细控制（{{ dev.live?.controls?.length ?? 0 }} 项可控{{ dev.live?.opaqueCount ? ` · ${dev.live.opaqueCount} 项未识别参数` : "" }}）
                </summary>
                <div class="sh-caps-body">
                  <div v-if="dev.live?.decoderName" class="sh-caps-note">
                    <UiIcon name="check" :size="12" /> 解码器：{{ dev.live.decoderName }}
                  </div>
                  <div v-for="c in dev.live?.controls ?? []" :key="c.entityId" class="sh-ctrl-row">
                    <span class="sh-ctrl-label">{{ c.label }}</span>
                    <template v-if="c.domain === 'switch'">
                      <button
                        class="sh-btn sm"
                        :class="{ primary: c.state === 'on' }"
                        :disabled="busy || c.state === '离线'"
                        @click="actStructured({ deviceKey: dev.deviceKey, action: 'toggle_switch', entityId: c.entityId, on: c.state !== 'on' })"
                      >
                        {{ c.state === "on" ? "已开启" : "已关闭" }}
                      </button>
                    </template>
                    <template v-else-if="c.domain === 'select' && c.options?.length">
                      <select
                        class="sh-select"
                        :value="c.state"
                        :disabled="busy || c.state === '离线'"
                        @change="actStructured({ deviceKey: dev.deviceKey, action: 'select_option', entityId: c.entityId, option: ($event.target as HTMLSelectElement).value })"
                      >
                        <option v-for="opt in c.options" :key="opt" :value="opt">{{ opt }}</option>
                      </select>
                    </template>
                    <template v-else-if="c.domain === 'number'">
                      <input
                        type="range"
                        class="sh-range"
                        :min="c.min ?? 0"
                        :max="c.max ?? 100"
                        :step="c.step ?? 1"
                        :value="Number(c.state) || (c.min ?? 0)"
                        :disabled="busy || c.state === '离线'"
                        @change="actStructured({ deviceKey: dev.deviceKey, action: 'set_number', entityId: c.entityId, value: Number(($event.target as HTMLInputElement).value) })"
                      />
                      <span class="at-pill">{{ c.state }}{{ c.unit || "" }}</span>
                    </template>
                  </div>
                  <div v-if="dev.live?.opaqueCount" class="sh-caps-warn">
                    <UiIcon name="alert-triangle" :size="12" />
                    已自动过滤 {{ dev.live.opaqueCount }} 项未识别的厂商参数（{{ (dev.live.opaqueLabels ?? []).slice(0, 4).join("、") }}）
                  </div>
                </div>
              </details>

              <div v-if="dev.domains.includes('camera')" class="sh-dev-section sh-camera-section">
                <div class="sh-area-head">
                  <span class="sh-slider-label">事件触发人脸核验</span>
                  <span class="sh-area-tip">默认关闭；开启后仅在检测到移动时本机识别一次，不持续录像、不保存画面</span>
                </div>
                <div class="sh-camera-controls">
                  <button
                    type="button"
                    class="sh-btn sm"
                    :class="{ primary: dev.faceRecognitionEnabled }"
                    :disabled="busy || dev.area === '未分配'"
                    :title="dev.area === '未分配' ? '请先在下方选择所属房间区域' : ''"
                    @click="toggleCameraFaceRecognition(dev, !dev.faceRecognitionEnabled)"
                  >
                    <UiIcon name="shield" :size="13" />
                    {{ dev.faceRecognitionEnabled ? "已开启（点此关闭）" : "已关闭（点此开启）" }}
                  </button>
                  <button
                    type="button"
                    class="sh-btn sm"
                    :disabled="busy || cameraProbeBusyKey === dev.deviceKey || dev.area === '未分配'"
                    @click="testCameraFaceProbe(dev)"
                  >
                    <UiIcon name="camera" :size="13" />
                    {{ cameraProbeBusyKey === dev.deviceKey ? "抓拍识别中…" : "测试抓拍核验" }}
                  </button>
                </div>
                <div v-if="dev.area === '未分配'" class="sh-caps-warn">
                  <UiIcon name="alert-triangle" :size="12" />
                  该摄像头尚未指定房间区域，暂不联动书桌或人脸核验；请先在下方选择所属区域（如客厅/玄关）。
                </div>
                <div v-else-if="dev.cameraProbeDiag" class="sh-area-tip">
                  最近核验：{{ formatCameraProbeDiag(dev.cameraProbeDiag) }}
                </div>
              </div>

              <div class="sh-dev-section sh-area-section">
                <div class="sh-area-head">
                  <span class="sh-slider-label">所属区域</span>
                  <span class="sh-area-tip">同区域传感器只联动本区域灯光与摄像头，跨房间完全隔离</span>
                </div>
                <div class="sh-area-pills">
                  <button
                    v-for="a in PRESET_AREAS"
                    :key="a"
                    type="button"
                    class="sh-btn sm"
                    :class="{ primary: (dev.area || '书桌') === a }"
                    :disabled="busy"
                    @click="setDeviceArea(dev, a)"
                  >
                    {{ a }}
                  </button>
                  <input
                    v-model="areaDrafts[dev.deviceKey]"
                    type="text"
                    class="sh-input small sh-area-custom"
                    placeholder="自定义区域"
                    :disabled="busy"
                    @keydown.enter="setDeviceArea(dev, areaDrafts[dev.deviceKey] || ''); areaDrafts[dev.deviceKey] = ''"
                  />
                  <button
                    v-if="(areaDrafts[dev.deviceKey] || '').trim()"
                    type="button"
                    class="sh-btn sm primary"
                    :disabled="busy"
                    @click="setDeviceArea(dev, areaDrafts[dev.deviceKey] || ''); areaDrafts[dev.deviceKey] = ''"
                  >
                    设定
                  </button>
                </div>
              </div>

              <div class="sh-dev-section sh-purpose-row">
                <span class="sh-slider-label">用途备注</span>
                <input
                  v-model="purposeDrafts[dev.deviceKey]"
                  type="text"
                  class="sh-input"
                  placeholder="如：C1给电脑、C2给手机快充 / 书桌护眼照明"
                  :disabled="busy"
                  @keydown.enter="savePurpose(dev)"
                />
                <button class="sh-btn sm" :disabled="busy" @click="savePurpose(dev)">保存</button>
              </div>

              <div class="sh-dev-section sh-manage-row">
                <span v-if="deviceProfiles[dev.deviceKey]" class="sh-muted-inline" style="flex:1;min-width:0;font-size:0.74rem;color:var(--text-muted)">
                  {{ deviceProfiles[dev.deviceKey].source === 'ai_profiled' ? 'AI 档案' : '基础档案' }} · {{ deviceProfiles[dev.deviceKey].summary }}
                </span>
                <button
                  class="sh-btn ghost sm"
                  :disabled="busy || profileBusyKey === dev.deviceKey"
                  title="用 AI 一次性重新梳理该设备全部实体与正反语义"
                  @click="rebuildDeviceProfile(dev.deviceKey)"
                >
                  <UiIcon name="sparkles" :size="13" /> {{ profileBusyKey === dev.deviceKey ? "建档中…" : "AI能力建档" }}
                </button>
                <button class="sh-btn ghost sm" :disabled="busy" @click="startRename(dev)">
                  <UiIcon name="edit" :size="13" /> 重命名设备
                </button>
                <button class="sh-btn ghost danger sm" :disabled="busy" @click="removeDevice(dev)">
                  <UiIcon name="trash" :size="13" /> 移除接管
                </button>
              </div>
            </template>
          </article>
        </div>
      </template>
    </div>

    <!-- Tab 2：场景与自动化 -->
    <div v-show="shTab === 'scenes'" class="at-stack">
      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="wand" :size="15" /> 一句话创建自动场景</h3>
          <span v-if="envSummary" class="at-pill ok">{{ envSummary }}</span>
        </div>
        <p class="at-card-desc">
          描述触发条件与设备动作即可直接生效，也支持在对话里语音下达。手动调灯后 15 分钟内自动让路防冲突。
        </p>
        <div class="sh-cb-row">
          <input
            v-model="sceneDraftText"
            type="text"
            class="sh-input"
            placeholder="例如：以后我坐电脑前且屋里比较暗，就按我的习惯把床头灯打开"
            :disabled="busy"
            @keydown.enter="createSceneFromText"
          />
          <button class="sh-btn primary" :disabled="busy || !sceneDraftText.trim()" @click="createSceneFromText">
            <UiIcon name="sparkles" :size="14" /> 生成并生效
          </button>
        </div>

        <div v-if="editingScene" class="sh-editor-drawer">
          <div class="sh-editor-head">
            <b><UiIcon name="edit" :size="14" /> {{ editingIsNew ? "规则预览与微调" : "编辑规则" }}</b>
            <div class="sh-item-actions">
              <button class="sh-btn primary sm" :disabled="busy" @click="saveEditingScene">
                <UiIcon name="check" :size="13" /> 保存规则
              </button>
              <button class="sh-btn sm" :disabled="busy" @click="cancelEditScene">取消</button>
            </div>
          </div>
          <div class="sh-ed-row">
            <label class="sh-ed-lbl">名称</label>
            <input v-model="editingScene.name" type="text" class="sh-input" placeholder="简短规则名" />
            <select v-model="editingScene.triggerMode" class="sh-select">
              <option value="auto">自动感知</option>
              <option value="both">自动 + 口令</option>
              <option value="phrase">仅口令触发</option>
            </select>
          </div>

          <div class="sh-ed-sec">
            <div class="sh-ed-sec-head">
              <small>触发条件（全部满足时触发）</small>
              <button class="sh-btn sm" type="button" @click="addDraftCondition">
                <UiIcon name="plus" :size="12" /> 加条件
              </button>
            </div>
            <div v-for="(c, idx) in (editingScene.conditions || [])" :key="idx" class="sh-ed-row">
              <select class="sh-select" :value="condPresetKeyOf(c)" @change="onCondPresetChange(c, ($event.target as HTMLSelectElement).value)">
                <option v-for="p in COND_PRESETS" :key="p.key" :value="p.key">{{ p.label }}</option>
              </select>
              <template v-if="c.type === 'seat_presence' && c.value === 'empty'">
                <input v-model.number="c.forMinutes" type="number" min="0" max="180" class="sh-input sh-num-sm" />
                <small>分钟</small>
              </template>
              <template v-else-if="c.type === 'time_window'">
                <input v-model="c.fromHHMM" type="text" class="sh-input sh-num-sm" placeholder="19:00" />
                <small>~</small>
                <input v-model="c.toHHMM" type="text" class="sh-input sh-num-sm" placeholder="23:30" />
              </template>
              <button class="sh-btn ghost danger sm" type="button" @click="removeDraftCondition(idx)">
                <UiIcon name="x" :size="13" />
              </button>
            </div>
          </div>

          <div class="sh-ed-sec">
            <div class="sh-ed-sec-head">
              <small>执行动作</small>
              <button class="sh-btn sm" type="button" @click="addDraftAction">
                <UiIcon name="plus" :size="12" /> 加动作
              </button>
            </div>
            <div v-for="(a, idx) in editingScene.actions" :key="idx" class="sh-ed-row">
              <select class="sh-select" :value="a.deviceKey" @change="onActionDeviceChange(a, ($event.target as HTMLSelectElement).value)">
                <option v-for="d in adopted" :key="d.deviceKey" :value="d.deviceKey">{{ d.alias }}</option>
              </select>
              <select class="sh-select" :value="a.entityId || ''" @change="onActionEntityChange(a, ($event.target as HTMLSelectElement).value)">
                <option v-for="e in entityOptionsForDevice(a.deviceKey)" :key="e.entityId" :value="e.entityId">{{ e.label }}</option>
              </select>
              <template v-if="a.domain === 'select'">
                <select class="sh-select" :value="String(a.customParams?.option ?? '')" @change="a.customParams = { option: ($event.target as HTMLSelectElement).value }">
                  <option v-for="opt in (currentEntityOpt(a)?.options ?? [])" :key="opt" :value="opt">{{ opt }}</option>
                </select>
              </template>
              <template v-else-if="a.domain === 'number'">
                <input
                  type="number"
                  class="sh-input sh-num-sm"
                  :min="currentEntityOpt(a)?.min"
                  :max="currentEntityOpt(a)?.max"
                  :value="Number(a.customParams?.value ?? currentEntityOpt(a)?.min ?? 10)"
                  @input="a.customParams = { value: Number(($event.target as HTMLInputElement).value) }"
                />
              </template>
              <template v-else>
                <select
                  class="sh-select"
                  :value="a.service === 'turn_off' ? 'off' : (a.paramMode === 'habit' ? 'on_habit' : 'on')"
                  @change="(() => {
                    const v = ($event.target as HTMLSelectElement).value;
                    if (v === 'off') { a.service = 'turn_off'; a.paramMode = 'custom'; }
                    else if (v === 'on_habit') { a.service = 'turn_on'; a.paramMode = 'habit'; }
                    else { a.service = 'turn_on'; a.paramMode = 'custom'; }
                  })()"
                >
                  <option value="on_habit">打开（按习惯）</option>
                  <option value="on">打开</option>
                  <option value="off">关闭</option>
                </select>
              </template>
              <button v-if="editingScene.actions.length > 1" class="sh-btn ghost danger sm" type="button" @click="removeDraftAction(idx)">
                <UiIcon name="x" :size="13" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <section v-if="habitProposals.length" class="at-card sh-new-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 观察到的稳定习惯</h3>
          <span class="at-pill accent">连续 3 天以上</span>
        </div>
        <div class="at-list">
          <div v-for="p in habitProposals" :key="p.id" class="at-row">
            <div class="sh-item-main">
              <b>{{ p.suggestedSceneName }}</b>
              <small>{{ p.summary }}</small>
            </div>
            <div class="sh-item-actions">
              <button class="sh-btn primary sm" :disabled="busy" @click="promoteHabit(p)">
                <UiIcon name="check" :size="13" /> 升为自动
              </button>
              <button class="sh-btn sm" :disabled="busy" @click="dismissHabit(p)">忽略</button>
            </div>
          </div>
        </div>
      </section>

      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="zap" :size="15" /> 已生效规则</h3>
          <span class="at-pill">{{ scenes.length }} 条</span>
        </div>
        <p v-if="!scenes.length" class="at-empty">还没有已保存的场景规则，可在上方用自然语言创建。</p>
        <div v-else class="at-list">
          <div v-for="s in scenes" :key="s.id" class="at-row sh-scene-row">
            <div class="sh-item-main">
              <div class="sh-title-row">
                <b>{{ s.name }}</b>
                <span class="at-pill" :class="{ ok: s.enabled }">{{ s.enabled ? "启用中" : "已暂停" }}</span>
                <span class="at-pill">{{ s.triggerMode === "auto" ? "自动感知" : s.triggerMode === "phrase" ? "口令触发" : "自动+口令" }}</span>
              </div>
              <small>
                {{ s.description }} · 动作：{{ s.actions.map((a) => a.actionSummary || `${a.alias}(${a.pending ? "待接入" : a.paramMode === "habit" ? "按习惯" : "自定义"})`).join("、") }}
              </small>
              <div v-if="s.condDiag?.length || s.holdReason" class="sh-diag-row">
                <span v-for="(c, idx) in s.condDiag" :key="idx" class="at-pill" :class="c.met ? 'ok' : ''">
                  <UiIcon :name="c.met ? 'check' : 'x'" :size="11" />
                  {{ c.label }}
                </span>
                <span v-if="s.holdReason" class="at-pill warn">
                  <UiIcon name="pause" :size="11" />
                  {{ s.holdReason }}
                </span>
              </div>
            </div>
            <div class="sh-item-actions">
              <button class="sh-btn primary sm" :disabled="busy" @click="runSceneNow(s)">
                <UiIcon name="play" :size="12" /> 试跑
              </button>
              <button class="sh-btn sm" :disabled="busy" @click="openEditScene(s)">
                <UiIcon name="edit" :size="12" /> 编辑
              </button>
              <button class="sh-btn sm" :disabled="busy" @click="toggleScene(s)">{{ s.enabled ? "暂停" : "启用" }}</button>
              <button class="sh-btn ghost danger sm" :disabled="busy" @click="removeScene(s)">
                <UiIcon name="trash" :size="13" />
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>

    <!-- Tab 3：接入生态 -->
    <div v-show="shTab === 'connect'" class="at-stack">
      <section v-if="activeFlow" class="at-card sh-flow-card">
        <div class="at-card-head">
          <div>
            <h3 class="at-card-title"><UiIcon name="zap" :size="15" /> {{ activeFlow.title }}</h3>
            <p class="sh-sub" style="margin-top:4px">{{ activeFlow.helpTip }}</p>
          </div>
          <button class="sh-btn ghost sm" :disabled="busy" @click="cancelActiveFlow">取消</button>
        </div>
        <div v-if="activeFlow.errorText" class="at-notice err">
          <UiIcon name="alert-triangle" :size="15" />
          <span>{{ activeFlow.errorText }}</span>
        </div>

        <div v-if="activeFlow.stepKind === 'qr_scan'" class="sh-qr-wrap">
          <div v-if="activeFlow.qrDataUrl" class="sh-qr-frame">
            <img :src="activeFlow.qrDataUrl" alt="授权二维码" class="sh-qr-img" />
          </div>
          <div class="sh-qr-actions">
            <button class="sh-btn primary" :disabled="busy" @click="submitUniversalStep({ input: {} })">
              <UiIcon name="check" :size="14" /> 我已用手机 App 扫完并确认
            </button>
            <button class="sh-btn" :disabled="busy" @click="startEcosystemFlow(activeFlow.handler)">
              <UiIcon name="refresh" :size="14" /> 重新生成二维码
            </button>
          </div>
        </div>

        <div v-else-if="activeFlow.stepKind === 'oauth_link'" class="sh-oauth-box">
          <div class="sh-step-row">
            <span class="sh-step-num">1</span>
            <span>点击打开官方授权页登录并同意授权：</span>
            <a class="sh-btn primary sm" :href="activeFlow.authUrl" target="_blank" rel="noopener noreferrer">
              <UiIcon name="external-link" :size="13" /> 打开官方授权页
            </a>
          </div>
          <template v-if="activeFlow.needsCallbackUrl">
            <div class="sh-step-row">
              <span class="sh-step-num">2</span>
              <span>授权后页面会跳到 <code>homeassistant.local:8123/api/webhook/...</code>，复制完整网址粘贴到下方：</span>
            </div>
            <div class="sh-cb-row">
              <input
                v-model="flowCallbackDraft"
                type="text"
                class="sh-input"
                placeholder="粘贴跳转后的完整回调网址"
                @keydown.enter="submitUniversalStep({ callbackUrl: flowCallbackDraft.trim() })"
              />
              <button class="sh-btn primary" :disabled="busy || !flowCallbackDraft.trim()" @click="submitUniversalStep({ callbackUrl: flowCallbackDraft.trim() })">
                <UiIcon name="check" :size="14" /> 完成接入并扫描
              </button>
            </div>
          </template>
          <div v-else class="sh-step-row">
            <button class="sh-btn primary" :disabled="busy" @click="submitUniversalStep({ pollOnly: true })">
              <UiIcon name="refresh" :size="14" /> 我已登录，检查授权状态
            </button>
          </div>
        </div>

        <div v-else-if="activeFlow.stepKind === 'menu'" class="sh-eco-pills">
          <button v-for="opt in activeFlow.menuOptions || []" :key="opt.id" class="sh-btn primary" :disabled="busy" @click="submitUniversalStep({ nextStepId: opt.id })">
            {{ opt.label }}
          </button>
        </div>

        <div v-else-if="activeFlow.stepKind === 'progress'" class="sh-step-row">
          <button class="sh-btn primary" :disabled="busy" @click="submitUniversalStep({ pollOnly: true })">
            <UiIcon name="refresh" :size="14" /> 刷新同步进度
          </button>
        </div>

        <div v-else-if="activeFlow.stepKind === 'form'" class="sh-flow-form">
          <div v-for="field in activeFlow.fields" :key="field.name" class="sh-field-row">
            <label class="sh-field-label">
              <span>{{ field.label }}<em v-if="field.required">*</em></span>
              <small v-if="field.hint">{{ field.hint }}</small>
            </label>
            <input
              v-if="field.inputType === 'boolean'"
              type="checkbox"
              :checked="Boolean(flowDrafts[field.name])"
              @change="flowDrafts[field.name] = ($event.target as HTMLInputElement).checked"
            />
            <select v-else-if="field.inputType === 'select'" v-model="flowDrafts[field.name]" class="sh-select">
              <option v-for="o in field.options || []" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
            <input
              v-else
              v-model="flowDrafts[field.name]"
              :type="field.inputType === 'password' ? 'password' : (field.inputType === 'number' ? 'number' : 'text')"
              class="sh-input"
              :placeholder="field.hint || field.label"
              @keydown.enter="submitFlowForm"
            />
          </div>
          <div class="sh-cb-row">
            <button class="sh-btn primary" :disabled="busy" @click="submitFlowForm">
              {{ activeFlow.fields.length ? "下一步" : "我已按好配对键，继续" }}
            </button>
          </div>
        </div>
      </section>

      <section class="at-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="globe" :size="15" /> 选择品牌或协议（{{ totalHaHandlers || 800 }}+ 内置集成）</h3>
          <div class="sh-head-actions">
            <span v-for="e in configuredEntries" :key="e.entryId" class="at-pill ok">
              <UiIcon name="check" :size="11" /> {{ e.featuredName || e.domain }}
            </span>
            <button v-if="featuredIntegrations.length > 8 && !ecoSearch" class="sh-btn sm" @click="showAllEco = !showAllEco">
              {{ showAllEco ? "收起" : "展开全部" }}
            </button>
          </div>
        </div>

        <div class="sh-cb-row" style="margin-bottom:14px">
          <input
            v-model="ecoSearch"
            type="text"
            class="sh-input"
            placeholder="搜索品牌或协议：涂鸦 / 米家 / HomeKit / Matter / 易来 / Hue / SwitchBot / ESPHome…"
          />
        </div>

        <div class="sh-eco-grid">
          <button
            v-for="item in filteredFeatured"
            :key="item.handler"
            class="sh-eco-tile"
            :class="{ active: activeFlow?.handler === item.handler }"
            :disabled="busy || !hubReady"
            @click="startEcosystemFlow(item.handler)"
          >
            <div class="sh-eco-top">
              <b>{{ item.name }}</b>
              <span class="sh-eco-mode">{{ item.modeLabel }}</span>
            </div>
            <small>{{ item.examples }}</small>
          </button>
        </div>

        <div v-if="extraMatchedHandlers.length" class="sh-extra-handlers">
          <small>在 HA 全部 {{ totalHaHandlers }} 个内置集成中还匹配到：</small>
          <div class="sh-eco-pills">
            <button v-for="h in extraMatchedHandlers" :key="h" class="sh-btn sm" :disabled="busy || !hubReady" @click="startEcosystemFlow(h)">
              <UiIcon name="plus" :size="12" /> {{ h }}
            </button>
          </div>
        </div>

        <div v-if="authUrl && !activeFlow" class="sh-oauth-box" style="margin-top:14px">
          <div class="sh-step-row">
            <span class="sh-step-num">1</span>
            <span>打开小米官方授权页登录同意后，粘贴回调网址：</span>
            <a class="sh-btn primary sm" :href="authUrl" target="_blank" rel="noopener noreferrer">
              <UiIcon name="external-link" :size="13" /> 打开授权页
            </a>
          </div>
          <div class="sh-cb-row">
            <input
              v-model="callbackUrl"
              type="text"
              class="sh-input"
              placeholder="粘贴 http://homeassistant.local:8123/api/webhook/... 完整地址"
              @keydown.enter="submitXiaomiCallback"
            />
            <button class="sh-btn primary" :disabled="busy" @click="submitXiaomiCallback">
              <UiIcon name="check" :size="14" /> 完成接入并扫描
            </button>
          </div>
        </div>
      </section>

      <!-- 🌐 通用非 HA 协议直连（局域网 HTTP 轮询 / Webhook 推送）+ 通用设备健康守卫 -->
      <section class="at-card">
        <div class="at-card-head">
          <div>
            <h3 class="at-card-title"><UiIcon name="cpu" :size="15" /> 局域网自定义设备接入（HTTP / Webhook）</h3>
            <p class="sh-sub">不依赖米家/涂鸦/HA，Shelly、Tasmota、ESPHome、WLED 或任意局域网脚本接入后即可参与自然语言联动规则，支持自动断线重连保护。</p>
          </div>
          <button class="sh-btn sm" :disabled="bridgeBusy" @click="refreshBridges">
            <UiIcon name="refresh" :size="13" /> 刷新
          </button>
        </div>

        <div class="sh-bridge-form">
          <select v-model="bridgeForm.preset" class="sh-input">
            <option v-for="p in bridgePresets" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
          <input v-model="bridgeForm.name" type="text" class="sh-input" placeholder="设备名称（如：书桌计量插座）" />
          <input
            v-if="bridgePresets.find((p) => p.id === bridgeForm.preset)?.mode === 'http_poll'"
            v-model="bridgeForm.baseUrl"
            type="text"
            class="sh-input"
            placeholder="局域网 IP（如 192.168.1.88，仅允许内网地址）"
          />
          <input v-model="bridgeForm.location" type="text" class="sh-input" placeholder="位置（可选，如：书房）" />
          <button class="sh-btn primary" :disabled="bridgeBusy" @click="createProtocolBridge">
            <UiIcon name="plus" :size="14" /> 添加并接入
          </button>
        </div>

        <div v-if="protocolBridges.length" class="sh-bridge-list">
          <div v-for="b in protocolBridges" :key="b.id" class="sh-bridge-item">
            <div class="sh-bridge-info">
              <div class="sh-bridge-title">
                <b>{{ b.name }}</b>
                <span class="at-pill" :class="{ ok: !!b.telemetry }">{{ b.telemetry ? b.telemetry.summary : (b.mode === "webhook_push" ? "待推送" : "待轮询") }}</span>
                <span class="at-pill">{{ b.mode === "http_poll" ? "局域网轮询" : "Webhook 推送" }}</span>
              </div>
              <small class="sh-sub">
                <template v-if="b.mode === 'webhook_push'">
                  推送地址：<code>http://127.0.0.1:{{ BRAIN_PORT }}/api/devices/bridges/{{ b.id }}/push</code>
                </template>
                <template v-else>{{ b.pollUrl }}</template>
              </small>
            </div>
            <div class="sh-bridge-acts">
              <button class="sh-btn sm" :disabled="bridgeBusy" @click="testBridge(b.id)">测试连通</button>
              <button class="sh-btn sm" :disabled="bridgeBusy" @click="removeBridge(b.id)">移除</button>
            </div>
          </div>
        </div>
        <p v-else class="sh-sub" style="margin-top:8px">暂未添加非 HA 协议设备。选好协议模板填写局域网 IP 或直接创建 Webhook 即可使用。</p>

        <div v-if="deviceResilience.some((r) => r.inBackoff || r.state !== 'online')" class="sh-resilience-box">
          <div class="sh-resilience-head">
            <UiIcon name="shield" :size="13" /> 设备连接状态
          </div>
          <div v-for="r in deviceResilience.filter((x) => x.inBackoff || x.state !== 'online').slice(0, 6)" :key="r.deviceKey" class="sh-resilience-row">
            <span>{{ r.deviceKey }}</span>
            <span class="at-pill" :class="{ warn: r.state === 'degraded', err: r.state === 'offline' }">{{ r.state === "offline" ? "离线暂停重试" : r.state === "degraded" ? "不稳定" : "正常" }}</span>
            <small>{{ r.lastError }}<template v-if="r.suppressedCount"> · 已静默拦截 {{ r.suppressedCount }} 次无效重试</template></small>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.sh-head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.at-seg-count.new { background: color-mix(in srgb, var(--status-ok) 18%, transparent); color: var(--status-ok); }
.sh-sub { margin: 0; color: var(--text-secondary); font-size: 0.81rem; line-height: 1.55; }

.sh-setup-card { border-color: var(--accent-border); }
.sh-new-card { border-left: 3px solid var(--accent); }
.sh-flow-card { border-color: var(--accent-border); }
.sh-env-row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.sh-progress-wrap { height: 6px; border-radius: 999px; background: var(--bg-hover); overflow: hidden; margin-top: 10px; }
.sh-progress-bar { height: 100%; background: linear-gradient(90deg, var(--accent), var(--status-ok)); transition: width 0.25s ease; }
.sh-install-logs { margin-top: 10px; }
.sh-bridge-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 8px;
  margin-top: 10px;
}
.sh-bridge-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.sh-bridge-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}
.sh-bridge-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}
.sh-bridge-acts {
  display: flex;
  align-items: center;
  gap: 6px;
}
.sh-resilience-box {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg-surface);
  border: 1px dashed var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sh-resilience-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--text-secondary);
}
.sh-resilience-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 0.75rem;
  color: var(--text-secondary);
}
.sh-install-logs summary { cursor: pointer; font-size: 0.76rem; color: var(--text-secondary); }
.sh-install-logs pre {
  margin: 6px 0 0; max-height: 160px; overflow: auto; padding: 10px; border-radius: 8px;
  background: var(--bg-input); border: 1px solid var(--border-subtle); color: var(--text-secondary);
  font-size: 0.72rem; line-height: 1.45; white-space: pre-wrap; word-break: break-all;
}

.sh-grid-toolbar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
}
.sh-search-wrap {
  flex: 1; min-width: 220px; max-width: 380px;
  display: flex; align-items: center; gap: 8px;
  padding: 6px 11px; border-radius: 10px;
  background: var(--bg-input); border: 1px solid var(--border-subtle);
  color: var(--text-muted); transition: border-color 0.15s;
}
.sh-search-wrap:focus-within { border-color: var(--accent-border); color: var(--text-primary); }
.sh-search-input {
  flex: 1; min-width: 0; border: none; background: transparent; color: var(--text-primary);
  font: inherit; font-size: 0.8rem; outline: none;
}
.sh-search-clear {
  border: none; background: transparent; color: var(--text-muted); cursor: pointer;
  display: inline-flex; align-items: center; padding: 2px; border-radius: 4px;
}
.sh-search-clear:hover { color: var(--text-primary); background: var(--bg-hover); }
.sh-grid-count { font-size: 0.76rem; color: var(--text-muted); margin-left: auto; font-variant-numeric: tabular-nums; }

.sh-device-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 380px), 1fr));
  gap: 14px;
  align-items: start;
}
.sh-dev-card { display: flex; flex-direction: column; gap: 0; min-width: 0; overflow: hidden; }
.sh-dev-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-bottom: 10px; min-width: 0; }
.sh-dev-name-wrap { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; overflow: hidden; }
.sh-dev-name-wrap b { font-size: 0.94rem; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sh-dev-name-wrap small { font-size: 0.74rem; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sh-status-pill { max-width: 155px; flex-shrink: 0; }
.sh-status-pill-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sh-compact-strip {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 8px 0 10px; border-top: 1px solid var(--border-subtle);
  font-size: 0.77rem; color: var(--text-secondary); min-width: 0;
}
.sh-compact-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sh-purpose-chip {
  flex-shrink: 0; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 2px 8px; border-radius: 999px; font-size: 0.7rem;
  background: var(--accent-soft); color: var(--accent); border: 1px solid var(--accent-border);
}
.sh-area-chip {
  flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
  padding: 2px 8px; border-radius: 999px; font-size: 0.7rem; font-weight: 500;
  background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border-subtle);
}
.sh-area-chip.warn {
  background: color-mix(in srgb, var(--status-warn) 12%, transparent);
  color: var(--status-warn);
  border-color: color-mix(in srgb, var(--status-warn) 34%, transparent);
}
.sh-face-chip {
  flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
  padding: 2px 8px; border-radius: 999px; font-size: 0.7rem; font-weight: 500;
  background: var(--bg-elevated); color: var(--text-muted); border: 1px solid var(--border-subtle);
}
.sh-face-chip.on {
  background: color-mix(in srgb, var(--status-ok) 12%, transparent);
  color: var(--status-ok);
  border-color: color-mix(in srgb, var(--status-ok) 32%, transparent);
}
.sh-camera-section { display: flex; flex-direction: column; gap: 7px; }
.sh-camera-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sh-area-section { display: flex; flex-direction: column; gap: 7px; }
.sh-area-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.sh-area-tip { font-size: 0.72rem; color: var(--text-muted); }
.sh-area-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sh-area-custom { width: 96px; min-width: 96px; }
.sh-full-summary { font-size: 0.76rem; color: var(--text-secondary); line-height: 1.55; word-break: break-word; }
.sh-manage-row { flex-direction: row; justify-content: flex-end; gap: 6px; padding-top: 10px; }

.sh-dev-actions {
  display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  padding: 10px 0 2px; border-top: 1px solid var(--border-subtle);
}
.sh-dev-spacer { flex: 1; }
.sh-dev-section {
  padding-top: 11px; margin-top: 10px; border-top: 1px solid var(--border-subtle);
  display: flex; flex-direction: column; gap: 8px; min-width: 0;
}

.sh-item-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; overflow: hidden; }
.sh-title-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.sh-item-main b { font-size: 0.9rem; color: var(--text-primary); }
.sh-item-main small { font-size: 0.76rem; color: var(--text-secondary); line-height: 1.48; }
.sh-item-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; flex-shrink: 0; }
.sh-diag-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 4px; }
.sh-scene-row { align-items: flex-start; padding: 13px 4px; }

.sh-slider-row, .sh-rgb-row, .sh-purpose-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sh-purpose-row { flex-direction: row; }
.sh-decoded-row { flex-direction: row; flex-wrap: wrap; gap: 6px; }

.sh-caps-details summary {
  display: inline-flex; align-items: center; gap: 6px;
  cursor: pointer; font-size: 0.77rem; color: var(--accent); user-select: none; list-style: none;
}
.sh-caps-body { display: flex; flex-direction: column; gap: 0; margin-top: 6px; }
.sh-caps-note { display: inline-flex; align-items: center; gap: 5px; font-size: 0.73rem; color: var(--status-ok); padding: 4px 0 6px; }
.sh-caps-warn { display: inline-flex; align-items: center; gap: 5px; font-size: 0.73rem; color: var(--status-warn); padding-top: 8px; }
.sh-ctrl-row {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  padding: 7px 0; border-bottom: 1px solid var(--border-subtle);
}
.sh-ctrl-row:last-child { border-bottom: none; }
.sh-ctrl-label { min-width: 110px; font-size: 0.77rem; color: var(--text-secondary); }
.sh-slider-label { min-width: 78px; font-size: 0.76rem; color: var(--text-secondary); }
.sh-slider-label b { color: var(--text-primary); font-weight: 600; }
.sh-range { flex: 1; min-width: 110px; accent-color: var(--accent); cursor: pointer; }
.sh-range.ct { accent-color: var(--status-warn); }
.sh-swatch {
  width: 20px; height: 20px; border-radius: 50%; border: 2px solid var(--border-strong);
  cursor: pointer; padding: 0; transition: transform 0.12s ease;
}
.sh-swatch:hover:not(:disabled) { transform: scale(1.16); border-color: var(--text-primary); }
.sh-swatch:disabled { opacity: 0.4; cursor: default; }

.sh-input {
  flex: 1; min-width: 200px; border: 1px solid var(--border-subtle); border-radius: 9px;
  background: var(--bg-input); color: var(--text-primary); padding: 7px 11px; font: inherit; font-size: 0.8rem;
}
.sh-input.small { flex: 0 1 150px; min-width: 110px; padding: 5px 9px; }
.sh-select {
  padding: 6px 10px; border-radius: 8px; border: 1px solid var(--border-subtle);
  background: var(--bg-input); color: var(--text-primary); font: inherit; font-size: 0.79rem;
}
.sh-num-sm { width: 72px; flex: 0 0 auto !important; }
.sh-cb-row { display: flex; gap: 8px; flex-wrap: wrap; }

.sh-btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid var(--border-subtle); border-radius: 9px;
  background: var(--bg-elevated); color: var(--text-primary);
  padding: 7px 13px; font: inherit; font-size: 0.79rem; font-weight: 550;
  cursor: pointer; text-decoration: none; transition: background 0.15s, border-color 0.15s;
}
.sh-btn:hover:not(:disabled) { background: var(--bg-hover); border-color: var(--border-strong); }
.sh-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.sh-btn.primary:hover:not(:disabled) { opacity: 0.92; background: var(--cta-bg); }
.sh-btn.sm { padding: 5px 10px; font-size: 0.75rem; }
.sh-btn.ghost { background: transparent; border-color: transparent; color: var(--text-secondary); }
.sh-btn.ghost:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); border-color: var(--border-subtle); }
.sh-btn.ghost.danger:hover:not(:disabled) { color: var(--status-err); border-color: color-mix(in srgb, var(--status-err) 35%, transparent); }
.sh-btn:disabled { opacity: 0.45; cursor: default; }

.sh-editor-drawer {
  margin-top: 14px; padding-top: 14px; border-top: 1px dashed var(--accent-border);
  display: flex; flex-direction: column; gap: 10px;
}
.sh-editor-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.sh-editor-head b { display: inline-flex; align-items: center; gap: 6px; font-size: 0.86rem; }
.sh-ed-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sh-ed-lbl { font-size: 0.78rem; color: var(--text-secondary); white-space: nowrap; }
.sh-ed-sec { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px solid var(--border-subtle); }
.sh-ed-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.76rem; color: var(--text-muted); }

.sh-eco-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(205px, 1fr)); gap: 10px; }
.sh-eco-tile {
  display: flex; flex-direction: column; gap: 4px; text-align: left; padding: 12px 14px;
  border-radius: 11px; border: 1px solid var(--border-subtle); background: var(--bg-elevated);
  color: var(--text-primary); cursor: pointer; font: inherit; transition: border-color 0.15s, background 0.15s;
}
.sh-eco-tile:hover:not(:disabled) { border-color: var(--accent-border); background: var(--bg-hover); }
.sh-eco-tile.active { border-color: var(--accent); background: var(--accent-soft); }
.sh-eco-tile:disabled { opacity: 0.45; cursor: default; }
.sh-eco-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.sh-eco-top b { font-size: 0.84rem; color: var(--text-primary); }
.sh-eco-mode { font-size: 0.69rem; padding: 2px 7px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); white-space: nowrap; }
.sh-eco-tile small { font-size: 0.73rem; color: var(--text-muted); line-height: 1.4; }
.sh-eco-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.sh-extra-handlers { display: flex; flex-direction: column; gap: 6px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border-subtle); color: var(--text-muted); font-size: 0.74rem; }

.sh-oauth-box { display: flex; flex-direction: column; gap: 10px; font-size: 0.8rem; color: var(--text-secondary); }
.sh-step-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; line-height: 1.5; }
.sh-step-num { display: inline-flex; width: 20px; height: 20px; border-radius: 50%; align-items: center; justify-content: center; background: var(--accent-soft); color: var(--accent); font-size: 0.71rem; font-weight: 700; flex: none; }
.sh-flow-form { display: flex; flex-direction: column; gap: 10px; }
.sh-field-row { display: flex; flex-direction: column; gap: 4px; }
.sh-field-label { display: flex; flex-direction: column; gap: 2px; font-size: 0.8rem; color: var(--text-primary); }
.sh-field-label em { color: var(--status-err); font-style: normal; margin-left: 3px; }
.sh-field-label small { font-size: 0.73rem; color: var(--text-muted); }
.sh-qr-wrap { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
.sh-qr-frame { padding: 10px; border-radius: 12px; background: #ffffff; display: inline-flex; box-shadow: 0 4px 18px rgba(0,0,0,0.16); }
.sh-qr-img { width: 204px; height: 204px; display: block; }
.sh-qr-actions { display: flex; flex-direction: column; gap: 8px; }

@media (max-width: 720px) {
  .sh-device-grid { grid-template-columns: 1fr; }
}
</style>
