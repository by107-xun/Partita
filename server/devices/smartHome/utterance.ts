import { BRAIN_PORT } from "../../../shared/protocol";
import { applyDeskControl, clearDeskQrOverlay, DESK_MODE_LABELS, getDeskControlState, isDeskScreenLiveNow, parseDeskDirectUtterance, showDeskQrOverlay } from "../deskControl";
import { extractDeviceHandoffTarget, registerDeviceHandoffTodo } from "../deviceHandoff";
import { mightNeedDeviceToolCall, planDeviceToolCall } from "../deviceToolCall";
import { formatEnvStateLine, getEnvironmentState } from "../envState";
import { abortUniversalIntegrationFlow, getActiveUniversalFlow, getCachedFlowHandler, getCachedFlowInput, type HaHttpAdapter, listHaAvailableHandlers, listHaConfiguredEntries, matchIntegrationFromText, startUniversalIntegrationFlow, submitUniversalIntegrationStep, type UniversalFlowStepView } from "../haIntegrationFlow";
import { closePrimaryScreenQrWindow, detectExtendedDisplayEnv, openPrimaryScreenQrWindow } from "../pcDeck";
import { buildHabitSummaryLines } from "../smartHabits";
import { mightBeFuzzySmartHomeCue, normalizeCommandTypos, planFuzzySmartHomeActions, type SmartHomeLiveDevice } from "../smartHomeFuzzy";
import { compileNaturalScenes, deleteSmartScene, describeSceneAction, diagnoseSceneConditions, findSceneByPhrase, listSmartScenes, looksLikeCreateSceneIntent, markSceneTriggered, matchScenesForManagement, parseSceneManageIntent, resolveSceneActions, setSmartSceneEnabled, type SmartSceneRule, upsertSmartSceneSmart } from "../smartScenes";
import { activeClient, adoptSmartDevice, discoverSmartDevices, getPendingSmartHomeOffer, getSmartHomeHubConfig, ignoreSmartDevice, loadStore, readSmartDeviceState } from "./haClient";
import { buildLiveDeviceSnapshots, findAdoptedDevice, pickPrimaryEntity, runBatchControls, runConfirmedControl } from "./runtimeWatcher";
import { COLOR_NAME_MAP, PENDING_TTL_MS, sh } from "./state";
import type { PendingControlConfirm, SmartDomain, SmartHomeUtteranceOptions } from "./types";
import { bootstrapLocalHomeAssistant, haJsonReq } from "./xiaomiOAuth";

export async function commitAndApplyCompiledScenes(
  compiledList: readonly SmartSceneRule[],
  snapshots: readonly SmartHomeLiveDevice[],
  env: ReturnType<typeof getEnvironmentState>,
  now: number,
): Promise<{ saved: SmartSceneRule[]; executedNotes: string[]; summaryLines: string[] }> {
  const entityLabelById = new Map<string, string>();
  const entityStateById = new Map<string, string>();
  for (const d of snapshots) {
    for (const e of d.entities) {
      entityLabelById.set(e.entityId, e.friendlyName.replace(/^[^\s]+\s+/, "").trim() || e.friendlyName);
      entityStateById.set(e.entityId, e.state);
    }
  }
  const saved: SmartSceneRule[] = [];
  const executedNotes: string[] = [];
  const summaryLines: string[] = [];
  for (const rule of compiledList) {
    const { scene, replaced } = upsertSmartSceneSmart(rule);
    saved.push(scene);
    const actDesc = scene.actions
      .map((a) => describeSceneAction(a, a.entityId ? entityLabelById.get(a.entityId) : undefined))
      .join("、");
    summaryLines.push(`${replaced ? "已更新" : "已新建"}「${scene.name}」（${actDesc}）`);

    if (scene.enabled && scene.triggerMode !== "phrase" && !scene.requireConfirm && scene.conditions.length > 0) {
      const diag = diagnoseSceneConditions(scene, env);
      if (diag.every((c) => c.met)) {
        const resolved = resolveSceneActions(scene, snapshots, env, { ignoreManualOverride: true });
        const needed = resolved.actions.filter((act) => {
          const cur = entityStateById.get(act.entityId);
          if (act.service === "turn_off") return cur !== "off";
          if (act.service === "select_option") {
            const want = String(act.serviceData.option ?? "");
            return want !== "" && cur !== want;
          }
          if (act.service === "set_value") {
            const want = Number(act.serviceData.value);
            return Number.isFinite(want) && Math.abs(Number(cur) - want) > 0.01;
          }
          return cur !== "on";
        });
        if (needed.length) {
          markSceneTriggered(scene.id, now);
          await runBatchControls(needed, now, { recordHabit: false });
          executedNotes.push(...needed.map((a) => `${a.alias}${a.actionLabel}`));
        }
      }
    }
  }
  return { saved, executedNotes, summaryLines };
}

let pendingBrandAskAt = 0;
const BRAND_ASK_TTL_MS = 6 * 60_000;

export function makeLocalHaFlowAdapter(): HaHttpAdapter | null {
  const cfg = getSmartHomeHubConfig();
  if (!cfg.url || !cfg.token) return null;
  return {
    request: (method, apiPath, body) => haJsonReq(cfg.url, method, apiPath, body, cfg.token),
  };
}

export function renderPrimaryQrPopupHtml(flow: UniversalFlowStepView): string {
  const escHtml = (s: string) => s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const safeFlowId = JSON.stringify(flow.flowId);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escHtml(flow.title)} · Partita</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #0b0d14; color: #f2f1f8; font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    padding: 18px;
  }
  .card {
    width: 100%; max-width: 400px; background: #141724; border: 1px solid rgba(255,255,255,0.12);
    border-radius: 20px; padding: 22px 24px; display: flex; flex-direction: column;
    align-items: center; text-align: center; gap: 14px; box-shadow: 0 20px 50px rgba(0,0,0,0.45);
  }
  .badge { font-size: 11px; letter-spacing: 0.1em; color: #80e0c1; font-weight: 700; }
  h1 { margin: 0; font-size: 18px; }
  p { margin: 0; font-size: 13px; color: #a8adbf; line-height: 1.5; }
  .frame { padding: 14px; border-radius: 16px; background: #ffffff; }
  img { width: 250px; height: 250px; display: block; }
  .row { display: flex; gap: 10px; justify-content: center; width: 100%; margin-top: 4px; }
  button {
    border: 1px solid rgba(255,255,255,0.16); border-radius: 999px; padding: 8px 16px;
    background: rgba(255,255,255,0.08); color: #f2f1f8; font-size: 13px; cursor: pointer;
  }
  button.primary { background: #80e0c1; color: #0c1715; border-color: transparent; font-weight: 700; }
  button:disabled { opacity: 0.5; cursor: default; }
  #msg { font-size: 12px; color: #f6df9e; min-height: 16px; }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">PARTITA · 设备扫码接入</div>
    <h1>${escHtml(flow.title)}</h1>
    <p>${escHtml(flow.helpTip)}</p>
    <div class="frame"><img src="${escHtml(flow.qrDataUrl || "")}" alt="授权二维码" /></div>
    <div id="msg"></div>
    <div class="row">
      <button id="btnDone" class="primary">✅ 我已扫完并确认</button>
      <button id="btnClose">取消</button>
    </div>
  </div>
<script>
(function(){
  const flowId = ${safeFlowId};
  const msg = document.getElementById("msg");
  const btnDone = document.getElementById("btnDone");
  const btnClose = document.getElementById("btnClose");
  btnDone.addEventListener("click", async () => {
    btnDone.disabled = true;
    msg.textContent = "正在确认授权并扫描新设备…";
    try {
      const r = await fetch("/api/smarthome/integrations/step", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ flowId, input: {} })
      });
      const d = await r.json();
      if (d.flow && d.flow.stepKind === "done") {
        msg.textContent = "接入成功！正在关闭窗口…";
        setTimeout(() => window.close(), 500);
      } else {
        msg.textContent = d.message || "请在手机 App 确认授权后再试";
        btnDone.disabled = false;
      }
    } catch {
      msg.textContent = "连接中枢失败，请重试";
      btnDone.disabled = false;
    }
  });
  btnClose.addEventListener("click", async () => {
    await fetch("/api/smarthome/integrations/abort", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flowId })
    }).catch(() => {});
    window.close();
  });
  setInterval(async () => {
    try {
      const r = await fetch("/api/smarthome/integrations");
      const d = await r.json();
      if (!d.activeFlow || d.activeFlow.flowId !== flowId || d.activeFlow.stepKind !== "qr_scan") {
        window.close();
      }
    } catch {}
  }, 2000);
})();
</script>
</body>
</html>`;
}

export function syncFlowQrToDesk(flow: UniversalFlowStepView | undefined, flowIdForClear?: string, now = Date.now()): "desk" | "primary" | "none" {
  if (flow?.stepKind === "qr_scan" && flow.qrDataUrl) {
    if (isDeskScreenLiveNow(now)) {
      void closePrimaryScreenQrWindow();
      showDeskQrOverlay(
        {
          flowId: flow.flowId,
          title: flow.title,
          subtitle: flow.helpTip,
          qrDataUrl: flow.qrDataUrl,
        },
        now,
      );
      return "desk";
    }
    const port = Number(process.env.PARTITA_BRAIN_PORT) || BRAIN_PORT;
    clearDeskQrOverlay(flow.flowId, now);
    void openPrimaryScreenQrWindow(`http://127.0.0.1:${port}/api/smarthome/integrations/qr-view/${encodeURIComponent(flow.flowId)}`);
    return "primary";
  }
  clearDeskQrOverlay(flowIdForClear || flow?.flowId, now);
  void closePrimaryScreenQrWindow();
  return "none";
}

export async function completeIntegrationQrFromDesk(
  flowId: string,
  now = Date.now(),
): Promise<{ ok: boolean; message: string }> {
  const adapter = makeLocalHaFlowAdapter();
  if (!adapter) return { ok: false, message: "本地家居中枢未就绪" };
  const r = await submitUniversalIntegrationStep(adapter, flowId, { input: {} }, now);
  syncFlowQrToDesk(r.flow, flowId, now);
  if (r.flow?.stepKind === "done") {
    const disc = await discoverSmartDevices(now);
    const count = disc.ok ? disc.newDevices.length : 0;
    return {
      ok: true,
      message: count > 0
        ? `${r.flow.integrationName} 已接通，发现了 ${count} 台新设备！`
        : `${r.flow.integrationName} 已接通！`,
    };
  }
  return { ok: r.ok, message: r.message || "请在手机 App 确认授权后再试" };
}

function formatFlowStepForChat(flow: UniversalFlowStepView, now = Date.now()): string {
  const target = syncFlowQrToDesk(flow, flow.flowId, now);
  const port = Number(process.env.PARTITA_BRAIN_PORT) || BRAIN_PORT;
  if (flow.stepKind === "qr_scan") {
    const qrUrl = flow.qrImagePath ? `http://127.0.0.1:${port}${flow.qrImagePath}` : "";
    const whereHint = target === "desk"
      ? `二维码已经直接弹在你的桌面副屏上了（控制台「智能家居」页也有）`
      : `当前没开副屏，我已经在电脑主屏直接弹出了扫码小窗（控制台「智能家居」页也有${qrUrl ? `，直达图：${qrUrl}` : ""}）`;
    return `【智能家居·已生成扫码二维码】${flow.integrationName} 扫码授权已就绪！${whereHint}。${flow.helpTip} 请自然简短地告诉用户直接扫码，扫完跟你说一句「扫好了」你就会自动把扫码窗口关掉并扫描新设备。`;
  }
  if (flow.stepKind === "oauth_link" && flow.authUrl) {
    return `【智能家居·网页登录授权】${flow.integrationName} 授权链接已生成：${flow.authUrl}。${flow.helpTip} 请把链接和简单步骤告诉用户（如果控制台开着也可以直接在「智能家居」页操作）。`;
  }
  if (flow.stepKind === "form") {
    if (flow.fields.length === 1) {
      const f = flow.fields[0];
      return `【智能家居·收集接入信息】已在本机 Home Assistant 启动「${flow.integrationName}」接入流程，这一步只需要一项：「${f.label}」${f.hint ? `（${f.hint}）` : ""}。请用简洁自然的一两句话让用户直接发给你（或者去控制台「智能家居」页填），收到后你会自动推进下一步（如果是涂鸦，下一步就会直接出二维码给用户扫）。`;
    }
    const labels = flow.fields.map((f) => f.label).join("、");
    return `【智能家居·表单接入】已在本机 Home Assistant 启动「${flow.integrationName}」接入流程，需要填写：${labels || "确认配对"}。${flow.helpTip} 提示用户可以在控制台「智能家居 → 添加任意品牌设备」直接填完，也可以把信息发给你。`;
  }
  if (flow.stepKind === "menu") {
    const opts = (flow.menuOptions ?? []).map((o) => o.label).join(" / ");
    return `【智能家居·选择接入方式】已启动「${flow.integrationName}」接入，需要选择方式：${opts}。请让用户去控制台「智能家居」页点选或告诉你选哪一个。`;
  }
  return `【智能家居·接入状态】${flow.title}：${flow.helpTip}`;
}

async function finishFlowAndReportDevices(flow: UniversalFlowStepView, now: number): Promise<string> {
  const disc = await discoverSmartDevices(now);
  if (!disc.ok) {
    return `【智能家居·生态接入成功】${flow.integrationName} 已成功接入本机 HA，但立刻扫描设备时暂未连上：${disc.error}，稍等几秒再扫即可。`;
  }
  if (disc.newDevices.length === 0) {
    return `【智能家居·生态接入成功】${flow.integrationName} 已接入本机 HA，目前暂未发现新设备（如果设备刚配网可稍等几秒再说「扫描新设备」）。`;
  }
  const names = disc.newDevices.slice(0, 5).map((d) => `「${d.suggestedName}」(${d.capabilitiesSummary})`).join("、");
  const first = disc.newDevices[0];
  return `【智能家居·生态接入成功并发现新设备】${flow.integrationName} 已接入完成！刚扫到 ${disc.newDevices.length} 台新设备：${names}。已把第一台「${first.suggestedName}」放进待接管，请直接开心告诉用户并问他：「要接进来归我管吗？平时叫它什么名字？」`;
}

const LIGHT_BRIGHTER_RE = /(?:亮一点|亮一些|调亮|再亮|亮点|更亮|提亮)/;
const LIGHT_BRIGHTER_NEG_RE = /(?:不是亮一些|不是亮一点|别太亮|不要亮|亮度调回|恢复(?:原来)?亮度)/;
const LIGHT_DIMMER_RE = /(?:暗一点|暗一些|调暗|再暗|暗点|更暗|柔和一点|柔和一些|调低亮度)/;
const LIGHT_RESTORE_BRIGHT_RE = /(?:亮度调回|亮度恢复|恢复(?:原来)?亮度|调回(?:原来)?亮度|亮度还原)/;
const LIGHT_WARMER_RE = /(?:暖一点|暖一些|调暖|偏暖|暖光|黄一点|黄一些|护眼)/;
const LIGHT_COOLER_RE = /(?:冷一点|冷一些|调冷|白一点|白一些|调白|偏白|冷白|冷光|日光)/;
const LIGHT_POWER_QUERY_RE = /(?:多少瓦|几瓦|功率|电量(?:多少|还有|剩多少|几)|温度|湿度|状态|开着吗|关着吗|亮度多少|在线吗|连着吗)/;
const NON_SMART_HOME_OBJECT_RE = /(?:直播间|直播|视频|弹幕|评论|网页|页面|窗口|界面|客户端|软件|应用|任务栏|标签页|按钮|链接|弹窗|投稿|微信|QQ|网易云|B站|哔哩哔哩|抖音|小红书|知乎|浏览器|Chrome|Edge|文件|文件夹|文档|歌曲|音乐|电影|番剧)/i;

function canUseMultiTurnSmartHomeTarget(
  text: string,
  ops: { hasAttrAdjust: boolean; isPowerOrStateQuery: boolean; isTurnOn: boolean; isTurnOff: boolean },
): boolean {
  if (text.length > 32) return false;
  if (NON_SMART_HOME_OBJECT_RE.test(text)) return false;
  if (ops.hasAttrAdjust || ops.isPowerOrStateQuery) return true;
  if (!ops.isTurnOn && !ops.isTurnOff) return false;
  const leftover = text
    .replace(/(?:请你?|麻烦|帮我|给我|替我|现在|再|先|把|将|重新|顺便|顺手|一下|一点|那个|这个|刚才那个|刚才的|它|他|她|呢|吧|啊|呀|啦|咯|哦|了)/g, "")
    .replace(/(?:打开|开一下|帮我开|开灯|开启|通电|关掉|关闭|关一下|帮我关|关灯|熄灯|断电|开|关)/g, "")
    .replace(/[\s，,。！!？?、~～]+/g, "")
    .trim();
  return leftover.length === 0;
}

export function isDeterministicSmartHomeFastCommand(raw: string, now = Date.now()): boolean {
  const text = normalizeCommandTypos(String(raw || "").trim());
  if (!text || text.length > 40) return false;
  if (/(?:规则|自动化|联动场景|场景规则|那条场景|这条场景|如果|要是|假如|每当|以后|只要|发现|扫描|接入|连接|链接|绑定|配对|二维码|扫码|副屏)/.test(text)) {
    return false;
  }
  const isTurnOn = /(?:打开|开一下|帮我开|开灯|开启|通电)/.test(text) && !/关/.test(text);
  const isTurnOff = /(?:关掉|关闭|关一下|帮我关|关灯|熄灯|断电)/.test(text);
  const isBrighter = LIGHT_BRIGHTER_RE.test(text) && !LIGHT_BRIGHTER_NEG_RE.test(text);
  const isDimmer = LIGHT_DIMMER_RE.test(text);
  const isRestoreBrightness = LIGHT_RESTORE_BRIGHT_RE.test(text);
  const isWarmer = LIGHT_WARMER_RE.test(text);
  const isCooler = LIGHT_COOLER_RE.test(text);
  const pctMatch = /(?:亮度|调到|设为|设成|调成)\s*(\d{1,3})\s*%?/.test(text);
  const colorMatch = COLOR_NAME_MAP.some(([re]) => re.test(text) && /(?:调成|换成|变成|改成|色|光)/.test(text));
  const isPowerOrStateQuery = LIGHT_POWER_QUERY_RE.test(text);
  const hasAttrAdjust = Boolean(isBrighter || isDimmer || isRestoreBrightness || isWarmer || isCooler || pctMatch || colorMatch);
  if (!isTurnOn && !isTurnOff && !hasAttrAdjust && !isPowerOrStateQuery) {
    return false;
  }
  const target = findAdoptedDevice(text, now);
  if (!target) return false;
  if (target.fromMultiTurn && !canUseMultiTurnSmartHomeTarget(text, { hasAttrAdjust, isPowerOrStateQuery, isTurnOn, isTurnOff })) {
    return false;
  }
  return true;
}

export async function handleSmartHomeUtterance(
  userText: string,
  now = Date.now(),
  canAct?: () => Promise<boolean>,
  opts?: SmartHomeUtteranceOptions,
): Promise<string | null> {
  const text = normalizeCommandTypos(userText.trim());
  if (!text || text.length > 140) return null;
  const checkGate = async (): Promise<boolean> => (canAct ? await canAct() : true);

  if (!sh.customClient) {
    const activeFlow = getActiveUniversalFlow(now);
    if (activeFlow) {
      if (/^(?:取消|不接了|算了|先不接了|退出接入)[。！!]*$/.test(text)) {
        if (!(await checkGate())) return null;
        const adapter = makeLocalHaFlowAdapter();
        if (adapter) await abortUniversalIntegrationFlow(adapter, activeFlow.flowId);
        clearDeskQrOverlay(activeFlow.flowId, now);
        void closePrimaryScreenQrWindow();
        return `【智能家居·已取消】已取消「${activeFlow.integrationName}」接入流程，扫码窗口也收起了。`;
      }
      if (activeFlow.stepKind === "qr_scan" && /(?:扫好了?|扫完了?|授权好了?|点完了?|确认了?|登录好了?|完成了?|好了)[。！!~～]*$/.test(text)) {
        if (!(await checkGate())) return null;
        const adapter = makeLocalHaFlowAdapter();
        if (adapter) {
          const r = await submitUniversalIntegrationStep(adapter, activeFlow.flowId, { input: {} }, now);
          syncFlowQrToDesk(r.flow, activeFlow.flowId, now);
          if (r.flow?.stepKind === "done") return finishFlowAndReportDevices(r.flow, now);
          if (r.flow) return `【智能家居·等待确认】${r.message} 请如实告诉用户。`;
          return `【智能家居·接入提示】${r.message}`;
        }
      }
      if (activeFlow.stepKind === "oauth_link" && activeFlow.needsCallbackUrl && /https?:\/\/[^\s]+/i.test(text)) {
        if (!(await checkGate())) return null;
        const urlHit = /https?:\/\/[^\s"'<>]+/i.exec(text)?.[0] ?? "";
        const adapter = makeLocalHaFlowAdapter();
        if (adapter && urlHit) {
          const r = await submitUniversalIntegrationStep(adapter, activeFlow.flowId, { callbackUrl: urlHit }, now);
          if (r.flow?.stepKind === "done") return finishFlowAndReportDevices(r.flow, now);
          if (r.flow) return formatFlowStepForChat(r.flow);
          return `【智能家居·接入提示】${r.message}`;
        }
      }
      if (activeFlow.stepKind === "form" && activeFlow.fields.length === 1) {
        const onlyField = activeFlow.fields[0];
        const explicitMatch =
          /(?:用户代码|user[_\s]?code|代码|code|配对码|ip|地址|账号|密码|token|密钥)\s*(?:是|为|[:：])?\s*([A-Za-z0-9._:@-]{4,64})/i.exec(text);
        const bareToken = /^[A-Za-z0-9._:@-]{4,48}$/.test(text) ? text : "";
        const extracted = explicitMatch?.[1] || bareToken;
        if (extracted) {
          if (!(await checkGate())) return null;
          const adapter = makeLocalHaFlowAdapter();
          if (adapter) {
            const val = onlyField.inputType === "number" ? Number(extracted) : extracted;
            const r = await submitUniversalIntegrationStep(adapter, activeFlow.flowId, { input: { [onlyField.name]: val } }, now);
            if (r.flow?.stepKind === "done") return finishFlowAndReportDevices(r.flow, now);
            if (r.flow) {
              if (r.flow.errorText) {
                return `【智能家居·校验未通过】提交「${onlyField.label}」失败：${r.flow.errorText}。请提醒用户核对后再发一次。`;
              }
              return formatFlowStepForChat(r.flow);
            }
            return `【智能家居·接入提示】${r.message}`;
          }
        }
      }
    }
  }

  const offer = getPendingSmartHomeOffer(now);
  if (offer && text.length <= 30) {
    if (/^(?:不用|不要|先不用|算了|忽略|别接|不接)/.test(text)) {
      if (!(await checkGate())) return null;
      const r = ignoreSmartDevice(offer.deviceKey);
      return `【智能家居·忽略新设备】${r.message}`;
    }
    const adoptMatch = /^(?:好|行|可以|接进来|接吧|同意|确认|要|嗯|接入)(?:吧|啊|呀|的|哦|呢|哒|啦)?(?:[，,、\s]+(?:那就叫|那叫它|那叫|就叫它|就叫|叫它|叫|命名为|改名叫|名字叫)?[「"“]?([^」"”，,。！!？?]{1,22}?)[」"”]?[。！!？?]?)?[。！!？?]?$/.exec(text)
      || /^(?:那就叫|那叫它|那叫|就叫它|就叫|叫它|叫|命名为|改名叫|名字叫)[「"“]?([^」"”，,。！!？?]{1,22}?)[」"”]?[。！!？?]?$/.exec(text);
    if (adoptMatch) {
      if (!(await checkGate())) return null;
      const cleaned = (adoptMatch[1] ?? "")
        .trim()
        .replace(/^[「"“]+|[」"”]+$/g, "")
        .replace(/(?:就可以了|就可以|就行了|就行|就好了|就好|好啦|好了|吧|呗|啊|呀|啦|咯|哦|呢|的)+$/g, "")
        .trim();
      const alias = cleaned || offer.suggestedName;
      const r = await adoptSmartDevice({ deviceKey: offer.deviceKey, alias, now });
      return `【智能家居·接管结果】${r.message} 请直接如实向用户汇报接管和自检结果。`;
    }
  }

  if (sh.pendingConfirm && now - sh.pendingConfirm.askedAt <= PENDING_TTL_MS && text.length <= 24) {
    if (/^(?:不用|不要|算了|取消|别断|别关)/.test(text)) {
      if (!(await checkGate())) return null;
      const name = sh.pendingConfirm.alias;
      sh.pendingConfirm = null;
      return `【智能家居·取消断电】用户取消了对「${name}」的断电操作，保持原状。`;
    }
    if (/^(?:好|行|确认|确定|关吧|断吧|可以|嗯)/.test(text)) {
      if (!(await checkGate())) return null;
      const cmd = sh.pendingConfirm;
      sh.pendingConfirm = null;
      return runConfirmedControl(cmd, now);
    }
  } else if (sh.pendingConfirm && now - sh.pendingConfirm.askedAt > PENDING_TTL_MS) {
    sh.pendingConfirm = null;
  }

  if (sh.pendingConfirmBatch && now - sh.pendingConfirmBatch.askedAt <= PENDING_TTL_MS && text.length <= 24) {
    if (/^(?:不用|不要|先不用|算了|取消|别动|别关|别开)/.test(text)) {
      if (!(await checkGate())) return null;
      sh.pendingConfirmBatch = null;
      return "【智能家居·取消情景操作】用户取消了刚才待确认的设备调整，所有设备保持原状。";
    }
    if (/^(?:好|行|确认|确定|弄吧|开吧|关吧|调吧|可以|嗯)/.test(text)) {
      if (!(await checkGate())) return null;
      const batch = sh.pendingConfirmBatch;
      sh.pendingConfirmBatch = null;
      return runBatchControls(batch.actions, now);
    }
  } else if (sh.pendingConfirmBatch && now - sh.pendingConfirmBatch.askedAt > PENDING_TTL_MS) {
    sh.pendingConfirmBatch = null;
  }

  const wantsQrOrAuthPush =
    /(?:给|发|出|推|弹|显示|生成|再来|重发|重新).{0,10}(?:ha|中枢|涂鸦|米家).{0,10}(?:码|二维码|扫码|链接|授权)/i.test(text)
    || /(?:ha|涂鸦|米家).{0,10}(?:扫码|二维码|的码|怎么授权|授权给你)/i.test(text);
  const looksLikeConnectDevice =
    wantsQrOrAuthPush
    || /(?:发现|扫描|同步|拉取|刷新|看看|搜一下|查一下).{0,10}(?:新设备|智能家居|智能设备|米家设备|涂鸦设备|米家|涂鸦|设备)/.test(text)
    || /(?:帮我|给我|请|来|把)?(?:接入|接进来|连接|链接|连一下|连上|绑定|添加|接管)(?:一下)?[^，,。！!？?]{0,18}(?:设备|充电站|充电桩|充电器|插排|插座|床头灯|台灯|灯|空调|风扇|加湿器|净化器|音箱|传感器|pir|红外|人体|门磁|开关|窗帘|网关|米家|涂鸦|tuya|homekit|aqara|绿米|matter|易来|yeelight|hue|switchbot|esphome|shelly|蓝牙)/i.test(text)
    || /(?:买了|到了|接了|配了).{0,10}(?:新设备|床头灯|台灯|充电站|充电桩|插座|空调|风扇|传感器|pir|灯).{0,12}(?:看看|发现|连上|连接|链接|接入|接进来|扫描)/i.test(text);
  const brandFollowUp = !sh.customClient && pendingBrandAskAt > 0 && now - pendingBrandAskAt <= BRAND_ASK_TTL_MS && text.length <= 24;

  if (looksLikeConnectDevice || brandFollowUp) {
    if (!/(?:桌面副屏|平板副屏|扩展副屏|扩展屏|便携屏|外接屏|副屏|小副屏)/.test(text)) {
      const adapter0 = !sh.customClient ? makeLocalHaFlowAdapter() : null;
      const availableHandlers = adapter0 ? await listHaAvailableHandlers(adapter0) : [];
      let matchedEco = matchIntegrationFromText(text, availableHandlers);
      if (!matchedEco && wantsQrOrAuthPush) {
        matchedEco = matchIntegrationFromText(opts?.recentContext || "", availableHandlers);
        if (!matchedEco) {
          const cachedH = getCachedFlowHandler();
          if (cachedH) matchedEco = matchIntegrationFromText(cachedH, availableHandlers) ?? { handler: cachedH, name: cachedH };
        }
      }

      if (!sh.customClient && matchedEco && (
        brandFollowUp
        || wantsQrOrAuthPush
        || /(?:接入|连接|链接|绑定|添加|配对|扫码|二维码|授权|连一下|连上|给我.*码|接进来)/i.test(text)
      )) {
        if (!(await checkGate())) return null;
        pendingBrandAskAt = 0;
        const boot = await bootstrapLocalHomeAssistant();
        if (!boot.ok || !boot.tokenSet) {
          return `【智能家居·中枢未就绪】${boot.message}`;
        }
        const adapter = makeLocalHaFlowAdapter();
        if (adapter) {
          const curFlow = getActiveUniversalFlow(now);
          if (curFlow && curFlow.handler === matchedEco.handler && curFlow.stepKind === "qr_scan") {
            return formatFlowStepForChat(curFlow, now);
          }
          let started = await startUniversalIntegrationFlow(adapter, matchedEco.handler, now);
          if (started.flow?.stepKind === "form" && started.flow.fields.length === 1) {
            const cachedInput = getCachedFlowInput(matchedEco.handler, now);
            const fName = started.flow.fields[0].name;
            if (cachedInput && cachedInput[fName] !== undefined) {
              started = await submitUniversalIntegrationStep(adapter, started.flow.flowId, { input: { [fName]: cachedInput[fName] } }, now);
            }
          }
          if (started.flow?.stepKind === "done") return finishFlowAndReportDevices(started.flow, now);
          if (started.flow) return formatFlowStepForChat(started.flow, now);
          return `【智能家居·启动生态失败】${started.message}`;
        }
      }

      if (looksLikeConnectDevice) {
        if (!(await checkGate())) return null;
        const activeNow = !sh.customClient ? getActiveUniversalFlow(now) : null;
        if (activeNow && /(?:码|二维码|扫码|授权)/i.test(text)) {
          return formatFlowStepForChat(activeNow);
        }
        const disc = await discoverSmartDevices(now);
        if (!disc.ok) {
          return `【智能家居·扫描失败】暂时没连上本地智能家居中枢：${disc.error}。请如实告诉用户原因。`;
        }
        if (disc.newDevices.length > 0) {
          pendingBrandAskAt = 0;
          const first = disc.newDevices[0];
          const extra = disc.newDevices.length > 1 ? `（另外还有 ${disc.newDevices.length - 1} 台新设备）` : "";
          return `【智能家居·发现新设备（人工闸门）】我刚在本地中枢里发现一台新设备「${first.suggestedName}」（支持：${first.capabilitiesSummary}）${extra}。这一轮还没擅自控制或接入，请直接问用户：「要接进来归我管吗？平时你想叫它什么名字？」`;
        }
        pendingBrandAskAt = now;
        const names = loadStore().adopted.map((d) => d.alias).join("、");
        return `【智能家居·询问新设备生态】本地 Home Assistant 中枢在线（已接管 ${disc.adoptedCount} 台${names ? `：${names}` : ""}），刚扫了一遍暂未发现未接管的新设备。你本机 HA 内置了 800+ 官方生态（含涂鸦/米家/HomeKit/Aqara/Matter/易来/Hue/SwitchBot/ESPHome/蓝牙等），可以直接在对话里帮用户出二维码或引导授权。请简短自然地问用户这台设备是什么品牌/生态（如涂鸦、米家、HomeKit、Matter、易来等），只要他说出品牌你就能立刻替他拉起对应接入流！`;
      }
    }
  }

  const tryFuzzyPlan = async (): Promise<string | null> => {
    const adopted = loadStore().adopted;
    const envSnap = getEnvironmentState(now);

    const phraseScene = findSceneByPhrase(text);
    if (phraseScene) {
      if (!(await checkGate())) return null;
      const snapshots = await buildLiveDeviceSnapshots(adopted);
      const resolved = resolveSceneActions(phraseScene, snapshots, envSnap, { ignoreManualOverride: true });
      const pendingNote = resolved.skippedPending.length
        ? `（注：场景里的「${resolved.skippedPending.join("、")}」目前尚未接入，已跳过）`
        : "";
      if (!resolved.actions.length) {
        return `【智能场景·暂无可执行设备】命中场景「${phraseScene.name}」，但对应设备尚未接入或离线${pendingNote}。`;
      }
      const desc = resolved.actions.map((a) => `把「${a.alias}」${a.actionLabel}`).join("、");
      if (phraseScene.requireConfirm) {
        sh.pendingConfirmBatch = { actions: resolved.actions, reason: `场景「${phraseScene.name}」`, askedAt: now };
        return `【智能场景·先确认】命中场景「${phraseScene.name}」，准备：${desc}${pendingNote}。问用户一句是否执行。`;
      }
      markSceneTriggered(phraseScene.id, now);
      const out = await runBatchControls(resolved.actions, now, { recordHabit: false });
      return `【智能场景·${phraseScene.name}】${pendingNote}\n${out}`;
    }

    if (opts?.fuzzyJudge && looksLikeCreateSceneIntent(text)) {
      if (!(await checkGate())) return null;
      const snapshots = await buildLiveDeviceSnapshots(adopted);
      const compiledList = await compileNaturalScenes(opts.fuzzyJudge, text, snapshots, now);
      if (compiledList.length) {
        const { saved, executedNotes, summaryLines } = await commitAndApplyCompiledScenes(compiledList, snapshots, envSnap, now);
        const execHint = executedNotes.length ? `；且当前条件已满足，已顺手立即执行：${executedNotes.join("、")}` : "";
        return `【智能场景·已直接生效】已为你${saved.length > 1 ? `建立并启用 ${saved.length} 条联动规则` : "建立并启用规则"}：${summaryLines.join("；")}${execHint}。请用自然简洁的一两句话告诉用户已经设好并生效（如需微调也可在控制台「智能家居」页改）。`;
      }
    }

    if (!sh.customClient && opts?.fuzzyJudge) {
      const activeFlow = getActiveUniversalFlow(now);
      const pendingOffer = getPendingSmartHomeOffer(now);
      if (mightNeedDeviceToolCall(text, { activeFlow, hasPendingDiscovery: Boolean(pendingOffer), recentContext: opts.recentContext })) {
        const adapter = makeLocalHaFlowAdapter();
        const [configuredEntries, availableHandlers] = adapter
          ? await Promise.all([listHaConfiguredEntries(adapter), listHaAvailableHandlers(adapter)])
          : [[], []];
        const cachedHandler = getCachedFlowHandler();
        const decision = await planDeviceToolCall(opts.fuzzyJudge, text, {
          activeFlow,
          cachedHandler,
          hasCachedInputForHandler: Boolean(cachedHandler && getCachedFlowInput(cachedHandler, now)),
          hasPendingDiscovery: Boolean(pendingOffer),
          pendingDiscoveryName: pendingOffer?.suggestedName,
          deskLive: isDeskScreenLiveNow(now),
          deskMode: getDeskControlState(now).mode,
          configuredDomains: configuredEntries.map((e) => e.domain),
          availableHandlers,
          recentContext: opts.recentContext,
        });
        if (decision.tool !== "none") {
          console.log(`[设备工具·ToolCall] 命中 ${decision.tool}${decision.reason ? `（${decision.reason}）` : ""}`);
          if (!(await checkGate())) return null;

          if (decision.tool === "start_ecosystem_onboarding") {
            pendingBrandAskAt = 0;
            const boot = await bootstrapLocalHomeAssistant();
            if (!boot.ok || !boot.tokenSet) return `【智能家居·中枢未就绪】${boot.message}`;
            const ad = makeLocalHaFlowAdapter();
            if (!ad) return "【智能家居·中枢未就绪】本地 Home Assistant 令牌暂未就绪。";
            let started = await startUniversalIntegrationFlow(ad, decision.handler, now);
            if (decision.reuseCachedInput !== false && started.flow?.stepKind === "form" && started.flow.fields.length === 1) {
              const cachedInput = getCachedFlowInput(decision.handler, now);
              const fName = started.flow.fields[0].name;
              if (cachedInput && cachedInput[fName] !== undefined) {
                started = await submitUniversalIntegrationStep(ad, started.flow.flowId, { input: { [fName]: cachedInput[fName] } }, now);
              }
            }
            if (started.flow?.stepKind === "done") return finishFlowAndReportDevices(started.flow, now);
            if (started.flow) return formatFlowStepForChat(started.flow, now);
            const handoffTarget = extractDeviceHandoffTarget(text, decision.handler);
            const handoffTodo = handoffTarget ? registerDeviceHandoffTodo(handoffTarget) : null;
            const todoNote = handoffTodo
              ? ` 我已顺手帮你挂了一条可随时取消的交接待办「${handoffTodo.what}」，你在 App 里加好设备后我扫到会自动销账并提醒你接管。`
              : "";
            return `【智能家居·启动生态失败】${started.message}${todoNote}`;
          }

          if (decision.tool === "submit_onboarding_step") {
            const cur = getActiveUniversalFlow(now);
            if (!cur) return "【智能家居·无活跃接入流】当前没有正在进行的设备接入流程，如需重新发起请告诉我品牌（如涂鸦、米家、HomeKit）。";
            const ad = makeLocalHaFlowAdapter();
            if (!ad) return "【智能家居·中枢未就绪】本地 Home Assistant 暂未就绪。";
            if (decision.cancel) {
              await abortUniversalIntegrationFlow(ad, cur.flowId);
              clearDeskQrOverlay(cur.flowId, now);
              void closePrimaryScreenQrWindow();
              return `【智能家居·已取消】已取消「${cur.integrationName}」接入流程，扫码窗口也收起了。`;
            }
            let r;
            if (decision.qrDone) {
              r = await submitUniversalIntegrationStep(ad, cur.flowId, { input: {} }, now);
            } else if (decision.callbackUrl) {
              r = await submitUniversalIntegrationStep(ad, cur.flowId, { callbackUrl: decision.callbackUrl }, now);
            } else if (decision.fieldValue && cur.fields.length >= 1) {
              const f = cur.fields[0];
              const val = f.inputType === "number" ? Number(decision.fieldValue) : decision.fieldValue;
              r = await submitUniversalIntegrationStep(ad, cur.flowId, { input: { [f.name]: val } }, now);
            } else {
              return formatFlowStepForChat(cur, now);
            }
            syncFlowQrToDesk(r.flow, cur.flowId, now);
            if (r.flow?.stepKind === "done") return finishFlowAndReportDevices(r.flow, now);
            if (r.flow) {
              if (r.flow.errorText) return `【智能家居·校验未通过】${r.flow.errorText}。请提醒用户核对后再试。`;
              return formatFlowStepForChat(r.flow, now);
            }
            return `【智能家居·接入提示】${r.message}`;
          }

          if (decision.tool === "scan_smart_devices" || decision.tool === "ask_ecosystem_brand") {
            const disc = await discoverSmartDevices(now);
            if (!disc.ok) return `【智能家居·扫描失败】暂时没连上本地智能家居中枢：${disc.error}。`;
            if (disc.newDevices.length > 0) {
              pendingBrandAskAt = 0;
              const first = disc.newDevices[0];
              const extra = disc.newDevices.length > 1 ? `（另外还有 ${disc.newDevices.length - 1} 台新设备）` : "";
              return `【智能家居·发现新设备（人工闸门）】我刚在本地中枢里发现一台新设备「${first.suggestedName}」（支持：${first.capabilitiesSummary}）${extra}。这一轮还没擅自控制或接入，请直接问用户：「要接进来归我管吗？平时你想叫它什么名字？」`;
            }
            pendingBrandAskAt = now;
            const handoffTarget = extractDeviceHandoffTarget(text);
            const handoffTodo = handoffTarget ? registerDeviceHandoffTodo(handoffTarget) : null;
            const handoffHint = handoffTodo
              ? `【已挂人机交接待办 #${handoffTodo.todoId}】已自动创建可取消待办「${handoffTodo.what}」，等用户在第三方 App 添加完后本地中枢一扫到就会自动核销并提示接管。请在回复里自然告诉用户先在 ${handoffTarget!.appName} 添加这台设备，并且已经帮他挂好交接待办（不想接随时可删）。`
              : "";
            return `【智能家居·询问新设备生态】本地 Home Assistant 中枢在线（内置 800+ 官方生态：涂鸦/米家/HomeKit/Aqara/Matter/易来/Hue/SwitchBot/ESPHome/蓝牙等），暂未扫到未接管的新设备。${handoffHint || "请简短自然地问用户这台设备是什么品牌/生态，只要他说出品牌你就能直接发起扫码或配对接入。"}`;
          }

          if (decision.tool === "adopt_pending_device") {
            const pendingNow = getPendingSmartHomeOffer(now);
            if (pendingNow) {
              if (!decision.adopt) {
                const r = ignoreSmartDevice(pendingNow.deviceKey);
                return `【智能家居·忽略新设备】${r.message}`;
              }
              const r = await adoptSmartDevice({
                deviceKey: pendingNow.deviceKey,
                alias: decision.alias || pendingNow.suggestedName,
                now,
              });
              return `【智能家居·接管结果】${r.message} 请直接如实向用户汇报接管和自检结果。`;
            }
          }

          if (decision.tool === "control_desk_screen") {
            if (decision.queryOnly) {
              const cur = getDeskControlState(now);
              const liveEnv = await detectExtendedDisplayEnv(true);
              const connTxt = liveEnv.hasSecondary ? "扩展副屏已连接" : "当前未检测到扩展副屏连接";
              return `【桌面副屏·实时状态】${connTxt}，状态记录为「${DESK_MODE_LABELS[cur.mode]}」。请直接如实回答用户。`;
            }
            const r = await applyDeskControl(
              {
                ...(decision.mode ? { mode: decision.mode } : {}),
                ...(decision.theme ? { theme: decision.theme } : {}),
                ...(decision.pairNew ? { pairNew: true } : {}),
                ...(decision.notice !== undefined ? { notice: decision.notice } : {}),
              },
              now,
            );
            if (!r.ok) {
              if (r.label === "需要授权" || r.label === "待接入副屏") {
                return `【桌面副屏·连接指引】${r.message}。请用自然简短、轻松好懂的口吻把这一步告诉用户（绝不要说已经连好）。`;
              }
              return `【桌面副屏·未执行】${r.message}。请如实、简短地告诉用户没能打开/切换及原因，绝不要说已经打开或办好。`;
            }
            return `【桌面副屏·已执行】${r.message}。请用自然简短的一句话告诉用户已经办好。`;
          }
        }
      }
    }

    if (!opts?.fuzzyJudge) return null;
    if (!mightBeFuzzySmartHomeCue(text, adopted, { recentContext: opts.recentContext })) return null;
    if (!(await checkGate())) return null;
    const snapshots = await buildLiveDeviceSnapshots(adopted);
    if (!snapshots.length) return null;
    const plan = await planFuzzySmartHomeActions(opts.fuzzyJudge, text, snapshots, {
      phoneBatteryPct: opts.phoneBatteryPct ?? envSnap.phoneBatteryPct,
      timeLabel: opts.timeLabel,
      recentContext: opts.recentContext,
      envStateLine: formatEnvStateLine(envSnap),
      habitLines: buildHabitSummaryLines(adopted, envSnap.hourBucket, now),
    });
    if (!plan.match || !plan.actions.length) return null;
    const desc = plan.actions.map((a) => `把「${a.alias}」${a.actionLabel}`).join("、");
    if (plan.confirm) {
      sh.pendingConfirmBatch = { actions: plan.actions, reason: plan.reason, askedAt: now };
      return `【智能家居·情景指令先确认】${plan.reason ? `${plan.reason}。` : ""}准备执行：${desc}。这一轮还没动手，请简短自然地问用户一句「要我帮你${desc}吗？」，等用户点头再执行。`;
    }
    return runBatchControls(plan.actions, now, { recordHabit: true });
  };

  const sceneManageOp = parseSceneManageIntent(text);
  if (sceneManageOp) {
    const allScenes = listSmartScenes();
    const mentionsKnownSceneDevice = allScenes.some((s) =>
      s.actions.some((a) => a.alias && text.includes(a.alias))
      || /(?:充电站|床头灯|台灯|灯|副屏|场景|自动化|联动|环境|明亮|偏暗|离座|在座|睡|控制台)/.test(text),
    );
    if (allScenes.length && mentionsKnownSceneDevice) {
      if (!(await checkGate())) return null;
      const targets = await matchScenesForManagement(text, allScenes, opts?.fuzzyJudge);
      if (!targets.length) {
        const names = allScenes.slice(0, 8).map((s) => `「${s.name}」`).join("、");
        return `【智能场景·未找到匹配规则】当前已保存的 ${allScenes.length} 条规则里没有找到与用户描述匹配的条目（现有规则：${names}）。这一轮没有删除或修改任何规则，也没有操作任何设备；请如实告诉用户没有找到对应规则并把最接近的规则名列给他确认，绝不要假装已经删掉。`;
      }
      const acted: string[] = [];
      for (const sc of targets) {
        if (sceneManageOp === "delete") {
          if (deleteSmartScene(sc.id)) acted.push(`「${sc.name}」`);
        } else if (sceneManageOp === "pause") {
          if (setSmartSceneEnabled(sc.id, false)) acted.push(`「${sc.name}」`);
        } else {
          if (setSmartSceneEnabled(sc.id, true)) acted.push(`「${sc.name}」`);
        }
      }
      if (!acted.length) {
        return "【智能场景·操作未生效】刚才尝试更新规则时未能落盘，请如实告诉用户并在控制台「智能家居 → 场景与自动化」里核对。";
      }
      const opWord = sceneManageOp === "delete" ? "删除" : sceneManageOp === "pause" ? "暂停" : "恢复启用";
      return `【智能场景·已${opWord}】已真实${opWord}规则：${acted.join("、")}（已落盘生效）。请用简短自然的一句话如实告诉用户。`;
    }
  }

  if (!sh.customClient) {
    const deskCmd = parseDeskDirectUtterance(text);
    if (deskCmd) {
      if (!(await checkGate())) return null;
      if (deskCmd.queryOnly) {
        const cur = getDeskControlState(now);
        const liveEnv = await detectExtendedDisplayEnv(true);
        const connTxt = liveEnv.hasSecondary ? "扩展副屏已连接" : "当前未检测到扩展副屏连接";
        const noticeHint = cur.pinnedNotice ? `，当前置顶提醒「${cur.pinnedNotice.text}」` : "";
        return `【桌面副屏·实时状态】${connTxt}，状态记录为「${DESK_MODE_LABELS[cur.mode]}」${noticeHint}。请直接如实回答用户。`;
      }
      const r = await applyDeskControl(
        {
          ...(deskCmd.mode ? { mode: deskCmd.mode } : {}),
          ...(deskCmd.theme ? { theme: deskCmd.theme } : {}),
          ...(deskCmd.heroWidget ? { heroWidget: deskCmd.heroWidget } : {}),
          ...(deskCmd.ambientWidget ? { ambientWidget: deskCmd.ambientWidget } : {}),
          ...(deskCmd.customQuote !== undefined ? { customQuote: deskCmd.customQuote } : {}),
          ...(deskCmd.notice !== undefined ? { notice: deskCmd.notice } : {}),
          ...(deskCmd.pairNew ? { pairNew: true } : {}),
        },
        now,
      );
      if (!r.ok) {
        if (r.label === "需要授权" || r.label === "待接入副屏") {
          return `【桌面副屏·连接指引】${r.message}。请用自然简短、轻松好懂的口吻把这一步告诉用户（绝不要说已经连好）。`;
        }
        return `【桌面副屏·未执行】${r.message}。请如实、简短地告诉用户没能打开/切换及原因，绝不要说已经打开或办好。`;
      }
      return `【桌面副屏·已执行】${r.message}。请用自然简短的一句话告诉用户已经办好（若消息提到可拔数据线或后续装 Spacedesk 升级，顺口提一句）。`;
    }
  }

  if (/(?:规则|自动化|联动场景|场景规则|那条场景|这条场景)/.test(text)) return tryFuzzyPlan();
  const isPowerOrStateQuery = LIGHT_POWER_QUERY_RE.test(text);
  const isTurnOn = /(?:打开|开一下|帮我开|开灯|开启|通电)/.test(text) && !/关/.test(text);
  const isTurnOff = /(?:关掉|关闭|关一下|帮我关|关灯|熄灯|断电)/.test(text);
  const isBrighter = LIGHT_BRIGHTER_RE.test(text) && !LIGHT_BRIGHTER_NEG_RE.test(text);
  const isDimmer = LIGHT_DIMMER_RE.test(text);
  const isRestoreBrightness = LIGHT_RESTORE_BRIGHT_RE.test(text);
  const isWarmer = LIGHT_WARMER_RE.test(text);
  const isCooler = LIGHT_COOLER_RE.test(text);
  const pctMatch = /(?:亮度|调到|设为|设成|调成)\s*(\d{1,3})\s*%?/.exec(text);
  const colorMatch = COLOR_NAME_MAP.find(([re]) => re.test(text) && /(?:调成|换成|变成|改成|色|光)/.test(text));

  const hasAttrAdjust = Boolean(isBrighter || isDimmer || isRestoreBrightness || isWarmer || isCooler || pctMatch || colorMatch);
  const hasControlIntent = Boolean(isTurnOn || isTurnOff || hasAttrAdjust);
  if (!isPowerOrStateQuery && !hasControlIntent) return tryFuzzyPlan();

  const target = findAdoptedDevice(text, now);
  if (!target) return tryFuzzyPlan();
  const { dev, fromMultiTurn } = target;

  if (fromMultiTurn && !canUseMultiTurnSmartHomeTarget(text, { hasAttrAdjust, isPowerOrStateQuery, isTurnOn, isTurnOff })) {
    return tryFuzzyPlan();
  }

  if (!(await checkGate())) return null;

  if (isPowerOrStateQuery && !hasControlIntent) {
    const r = await readSmartDeviceState(dev, now);
    sh.lastControlled = { deviceKey: dev.deviceKey, at: now };
    return `【智能家居·只读状态】${r.summary}。请直接用自然口语按真实读数回答用户，不要说「读回来/回读/读回状态」等系统词。`;
  }

  const isLightDev = dev.domains.includes("light");
  const isSwitchDev = dev.domains.includes("switch");
  const entityId = pickPrimaryEntity(dev, isLightDev ? "light" : isSwitchDev ? "switch" : undefined);
  const domain = entityId.split(".")[0] as SmartDomain;

  let service = "turn_on";
  const serviceData: Record<string, unknown> = {};
  let actionLabel = "打开";
  let expectedDesc = "开启";

  if (isTurnOff) {
    service = "turn_off";
    actionLabel = domain === "switch" ? "关闭/断电" : "关闭";
    expectedDesc = "关闭";
  } else if (domain === "light") {
    service = "turn_on";
    const needState = Boolean(isBrighter || isDimmer || isRestoreBrightness || isWarmer || isCooler || pctMatch || colorMatch);
    let curPct = 50;
    let hasCurPct = false;
    let curK = 4000;
    let hasCurK = false;
    let minK = 2000;
    let maxK = 6500;
    if (needState) {
      try {
        const st = await activeClient().getState(entityId);
        if (st) {
          if (typeof st.attributes.brightness === "number") {
            curPct = Math.round((st.attributes.brightness / 255) * 100);
            hasCurPct = true;
          }
          if (typeof st.attributes.color_temp_kelvin === "number") {
            curK = st.attributes.color_temp_kelvin;
            hasCurK = true;
          }
          if (typeof st.attributes.min_color_temp_kelvin === "number") minK = st.attributes.min_color_temp_kelvin;
          if (typeof st.attributes.max_color_temp_kelvin === "number") maxK = st.attributes.max_color_temp_kelvin;
        }
      } catch {  }
    }

    const prevSnap = sh.lastLightPrev[entityId];
    const hasFreshPrev = Boolean(prevSnap && now - prevSnap.at <= 30 * 60_000);
    const labelParts: string[] = [];
    const expectParts: string[] = [];

    if (pctMatch) {
      const pct = Math.max(1, Math.min(100, Number(pctMatch[1])));
      serviceData.brightness_pct = pct;
      labelParts.push(`把亮度调到 ${pct}%`);
      expectParts.push(`亮度 ${pct}%`);
    } else if (isRestoreBrightness) {
      const prevPct = hasFreshPrev && typeof prevSnap?.brightnessPct === "number"
        ? prevSnap.brightnessPct
        : Math.max(5, curPct - 20);
      serviceData.brightness_pct = prevPct;
      labelParts.push(`亮度调回 ${prevPct}%`);
      expectParts.push(`亮度 ${prevPct}%`);
    } else if (isBrighter || isDimmer) {
      const nextPct = isBrighter ? Math.min(100, curPct + 20) : Math.max(5, curPct - 20);
      serviceData.brightness_pct = nextPct;
      labelParts.push(isBrighter ? `调亮到 ${nextPct}%` : `调暗到 ${nextPct}%`);
      expectParts.push(`亮度 ${nextPct}%`);
    }

    if (isWarmer || isCooler) {
      const nextK = isWarmer ? Math.max(minK, Math.round(curK - 700)) : Math.min(maxK, Math.round(curK + 700));
      serviceData.color_temp_kelvin = nextK;
      labelParts.push(isWarmer ? `调暖到 ${nextK}K` : `调冷白到 ${nextK}K`);
      expectParts.push(`色温 ${nextK}K`);
    } else if (colorMatch) {
      serviceData.rgb_color = colorMatch[2];
      labelParts.push(`调成${colorMatch[1]}`);
      expectParts.push(colorMatch[1]);
    }

    if (hasCurPct || hasCurK) {
      sh.lastLightPrev[entityId] = {
        brightnessPct: (serviceData.brightness_pct !== undefined && hasCurPct)
          ? curPct
          : (hasFreshPrev ? prevSnap?.brightnessPct : (hasCurPct ? curPct : undefined)),
        colorTempK: (serviceData.color_temp_kelvin !== undefined && hasCurK)
          ? curK
          : (hasFreshPrev ? prevSnap?.colorTempK : (hasCurK ? curK : undefined)),
        at: now,
      };
    }

    if (labelParts.length) {
      actionLabel = labelParts.join("，");
      expectedDesc = expectParts.join("、");
    }
  } else if (isTurnOn) {
    service = "turn_on";
    actionLabel = "开启";
    expectedDesc = "开启";
  } else {
    return null;
  }

  const cmd: PendingControlConfirm = {
    deviceKey: dev.deviceKey,
    alias: dev.alias,
    entityId,
    domain,
    service,
    serviceData,
    actionLabel,
    expectedDesc,
    askedAt: now,
  };

  if (domain === "switch" && service === "turn_off") {
    sh.pendingConfirm = cmd;
    return `【智能家居·高危断电先确认】给「${dev.alias}」断电可能影响正在供电的设备。这一轮先没断电，请简短问用户一句「确认要给『${dev.alias}』断电吗？」等用户点头再执行。`;
  }

  return runConfirmedControl(cmd, now);
}
