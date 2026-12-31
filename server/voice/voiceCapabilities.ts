import { isHypotheticalOrNarrativeCommand } from "../systemHotwords";
import { appParts, getAppTimeZone } from "../timezone";
import { closeTodo, editTodo, openTodos, type TodoRow } from "../todos";
import { broadcastTodos } from "../ws/todoHandlers";
import { formatCadenceText, spawnDueRecurringTodos, upsertRecurringRule } from "../goals/recurringTodos";
import { generatePeriodicReport, type ReportGranularity } from "../reports/periodicReports";
import { mailBriefTitles, readMailConfig, syncMailInbox } from "../mail/qqMail";
import { getGmailConnectorHealth, gmailBriefTitles, syncGmail } from "../google/inbox";
import { stageCalendarWritePreview } from "../phone/calendarWrite";
import { healthSummaryView } from "../devices/health";
import { phoneStepsView } from "../phone/steps";
import { upsertNoteFromBrain, listPhoneNotes, phoneNotesReady } from "../phone/notes";
import { sendPhoneCameraRequest } from "../phone/cameraLook";
import { privacyOn } from "../privacy";
import { importScheduleFromBrowser } from "../schedule/browserImport";
import { lookupSchoolCalendar } from "../schedule/schoolCalendar";
import { buildActionablePrepCards } from "../goals/prepCards";
import { applyDeskControl, buildDeskDeviceSummary, parseDeskDirectUtterance, type ParsedDeskDirectCmd } from "../devices/deskControl";
import {
  adjustWindowsBrightness,
  adjustWindowsMasterVolume,
  controlWindowsWindow,
  launchOpenTargetFast,
  runPcDeckAction,
  type PcDeckAction,
  type PcWindowAction,
} from "../devices/pcDeck";
import {
  buildMiniSkydiveVoiceAck,
  dispatchMiniSkydiveFastGui,
  isMiniSkydiveDshEnabled,
  parseMiniSkydiveFastGuiIntent,
  recentMiniSkydiveJob,
  type MiniSkydiveFastGuiDoneInfo,
  type MiniSkydiveStreamStepEvent,
} from "../devices/miniSkydiveBridge";
import { resolveOpenTarget, type OpenTarget } from "../openTarget";
import { looksLikeCoopGameLaunchForPlay } from "../gameTeammate/voiceOrders";
import { screenTimeOverview } from "../screentime";
import { buildAutonomyMatrixView } from "../goals/autonomyMatrix";
import { setQuestBudget } from "../appTasks/quests";
import { setLiveByOwner } from "../live/run";
import { redoSession, sessionsView, setSessionCourse } from "../sessions/run";
import { listPersonaCards, setActivePersonaCard } from "../persona";
import { setTtsEngine, ttsConfigPayload } from "../tts";
import { extractAndPoll, wechatConfig } from "../wechat/source";
import { markParcelPickedUp, readyParcels } from "../parcels/store";
import { addOrUpdateRule, listRules, removeRule, type RuleScope } from "../memory";
import { broadcast, broadcastRules } from "../ws/hub";
import type { TtsEngine } from "../../shared/protocol";

export type VoiceCapabilityIntent =
  | { kind: "todo_done"; query: string; mutating: true; label: string }
  | { kind: "todo_drop"; query: string; mutating: true; label: string }
  | { kind: "todo_reschedule"; query: string; timeExpr: string; mutating: true; label: string }
  | { kind: "todo_recurring"; title: string; weekdays: number[]; time: string; mutating: true; label: string }
  | { kind: "periodic_report"; granularity: ReportGranularity; force: boolean; mutating: false; label: string }
  | { kind: "mail_check"; mutating: false; label: string }
  | { kind: "phone_calendar_add"; title: string; timeExpr: string; mutating: true; label: string }
  | { kind: "health_status"; focus: "sleep" | "steps" | "heart" | "all"; mutating: false; label: string }
  | { kind: "quick_note"; body: string; mutating: true; label: string }
  | { kind: "quick_notes_read"; mutating: false; label: string }
  | { kind: "phone_snap"; prompt: string; mutating: true; label: string }
  | { kind: "timetable_browser_import"; mutating: true; label: string }
  | { kind: "school_calendar_lookup"; mutating: true; label: string }
  | { kind: "prep_cards_query"; mutating: false; label: string }
  | { kind: "desk_screen_control"; parsed: ParsedDeskDirectCmd; mutating: boolean; label: string }
  | { kind: "screen_time_query"; target: "pc" | "phone" | "all"; mutating: false; label: string }
  | { kind: "budget_query"; mutating: false; label: string }
  | { kind: "budget_set"; yuan: number; mutating: true; label: string }
  | { kind: "live_answer_toggle"; on: boolean; mutating: true; label: string }
  | { kind: "session_redo"; mutating: true; label: string }
  | { kind: "session_rename"; course: string; mutating: true; label: string }
  | { kind: "persona_switch"; query: string; mutating: true; label: string }
  | { kind: "tts_engine_switch"; engine: TtsEngine; mutating: true; label: string }
  | { kind: "wechat_read_now"; mutating: true; label: string }
  | { kind: "parcel_mark_picked"; query: string; mutating: true; label: string }
  | { kind: "rule_list"; mutating: false; label: string }
  | { kind: "rule_add"; scope: RuleScope; content: string; mutating: true; label: string }
  | { kind: "rule_delete"; query: string; mutating: true; label: string }
  | { kind: "pc_volume"; op: "get" | "set" | "delta" | "mute" | "unmute"; value?: number; mutating: boolean; label: string }
  | { kind: "pc_brightness"; op: "get" | "set" | "delta"; value?: number; mutating: boolean; label: string }
  | { kind: "pc_media"; action: PcDeckAction; mutating: true; label: string }
  | { kind: "pc_window"; action: PcWindowAction; target?: string; fallbackForeground?: boolean; mutating: true; label: string }
  | { kind: "pc_open"; target: OpenTarget; mutating: true; label: string }
  | { kind: "skydive_fast_gui"; goal: string; mode?: "do" | "show"; target?: "desktop" | "phone"; mutating: true; label: string };

const WEEKDAY_MAP: Record<string, number> = {
  "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7, "天": 7,
  "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7,
};

function cnNumToInt(raw: string): number | null {
  const s = raw.trim();
  if (/^\d+$/.test(s)) return Number(s);
  const map: Record<string, number> = {
    "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
  };
  if (s in map) return map[s];
  if (s.startsWith("十")) {
    const ones = map[s.slice(1)];
    return ones !== undefined ? 10 + ones : null;
  }
  const idx = s.indexOf("十");
  if (idx > 0) {
    const tens = map[s.slice(0, idx)];
    const rest = s.slice(idx + 1);
    const ones = rest ? map[rest] : 0;
    if (tens !== undefined && ones !== undefined) return tens * 10 + ones;
  }
  return null;
}

export function parseClockHm(expr: string): { hour: number; minute: number } | null {
  const s = expr.trim();
  const colon = /(上午|早上|早晨|凌晨|中午|下午|傍晚|晚上|今晚)?\s*(\d{1,2})\s*[:：]\s*(\d{2})/.exec(s);
  if (colon) {
    let h = Number(colon[2]);
    const m = Number(colon[3]);
    const period = colon[1] || "";
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      if ((period === "下午" || period === "傍晚" || period === "晚上" || period === "今晚") && h >= 1 && h <= 11) h += 12;
      if (period === "中午" && h >= 1 && h <= 5) h += 12;
      return { hour: h, minute: m };
    }
  }
  const cn = /(上午|早上|早晨|凌晨|中午|下午|傍晚|晚上|今晚)?\s*([零〇一二两三四五六七八九十\d]{1,3})\s*点(?:\s*(半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3}\s*分?))?/.exec(s);
  if (!cn) return null;
  let h = cnNumToInt(cn[2]);
  if (h === null || h < 0 || h > 24) return null;
  const period = cn[1] || "";
  if ((period === "下午" || period === "傍晚" || period === "晚上" || period === "今晚") && h >= 1 && h <= 11) h += 12;
  if (period === "中午" && h >= 1 && h <= 5) h += 12;
  if (h === 24) h = 0;
  let m = 0;
  const tail = (cn[3] || "").replace(/分$/, "").trim();
  if (tail === "半") m = 30;
  else if (tail === "一刻") m = 15;
  else if (tail === "三刻") m = 45;
  else if (tail) {
    const parsedM = cnNumToInt(tail);
    if (parsedM !== null && parsedM >= 0 && parsedM <= 59) m = parsedM;
  }
  return { hour: h, minute: m };
}

export function resolveSpokenDateTimeMs(
  timeExpr: string,
  now = Date.now(),
  tz = getAppTimeZone(),
): { ms: number; iso: string; display: string } | null {
  const s = timeExpr.trim();
  const base = appParts(now, tz);
  const hm = parseClockHm(s);
  const hasExplicitDay = /(今天|今日|今晚|明天|明日|明早|后天|大后天|下周[一二三四五六日天]|周[一二三四五六日天]|星期[一二三四五六日天])/.test(s);
  if (!hm && !hasExplicitDay) return null;

  let dayOffset = 0;
  if (/大后天/.test(s)) dayOffset = 3;
  else if (/后天/.test(s)) dayOffset = 2;
  else if (/明天|明日|明早/.test(s)) dayOffset = 1;
  else if (/今天|今日|今晚/.test(s)) dayOffset = 0;
  else {
    const wk = /(下)?(?:周|星期)([一二三四五六日天])/.exec(s);
    if (wk) {
      const targetWd = WEEKDAY_MAP[wk[2]];
      const curWd = base.weekday === 0 ? 7 : base.weekday;
      let diff = targetWd - curWd;
      if (wk[1]) {
        diff += 7;
      } else if (diff < 0 || (diff === 0 && hm && (hm.hour < base.hour || (hm.hour === base.hour && hm.minute <= base.minute)))) {
        diff += 7;
      }
      dayOffset = diff;
    }
  }

  const targetHour = hm ? hm.hour : /明早|早上|上午/.test(s) ? 9 : /晚上|今晚/.test(s) ? 20 : /下午/.test(s) ? 15 : 10;
  const targetMin = hm ? hm.minute : 0;

  const localAsUtcNow = Date.UTC(base.year, base.month - 1, base.day, base.hour, base.minute, base.second);
  const tzOffsetMs = localAsUtcNow - now;
  const targetLocalAsUtc = Date.UTC(base.year, base.month - 1, base.day + dayOffset, targetHour, targetMin, 0);
  const ms = targetLocalAsUtc - tzOffsetMs;
  const p = appParts(ms, tz);
  const pad = (n: number) => String(n).padStart(2, "0");
  const display = `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
  return { ms, iso: new Date(ms).toISOString(), display };
}

export function matchOpenTodoByQuery(
  todos: readonly TodoRow[],
  query: string,
): { status: "matched"; todo: TodoRow } | { status: "ambiguous"; candidates: TodoRow[] } | { status: "none" } {
  const q = query.trim().replace(/(?:那条|这条|那个|这个|的)?(?:待办|任务|提醒|事儿?|事项)$/g, "").trim();
  if (!q || !todos.length) return { status: "none" };

  const norm = (s: string) => s.toLowerCase().replace(/[\s，。！？、：；“”"'（）()【】\[\]]+/g, "");
  const nq = norm(q);
  if (!nq) return { status: "none" };

  const bigrams = (s: string) => {
    const set = new Set<string>();
    for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const qBi = bigrams(nq);

  const scored = todos
    .map((t) => {
      const nw = norm(t.what);
      let score = 0;
      if (nw === nq) score = 100;
      else if (nw.includes(nq)) score = 80 + Math.min(15, nq.length * 2);
      else if (nq.includes(nw) && nw.length >= 2) score = 70;
      else if (qBi.size > 0) {
        let hit = 0;
        const wBi = bigrams(nw);
        for (const g of qBi) if (wBi.has(g)) hit++;
        score = Math.round((hit / qBi.size) * 60);
      }
      return { todo: t, score };
    })
    .filter((x) => x.score >= 30)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return { status: "none" };
  if (scored.length === 1 || scored[0].score >= scored[1].score + 15) {
    return { status: "matched", todo: scored[0].todo };
  }
  return { status: "ambiguous", candidates: scored.slice(0, 3).map((x) => x.todo) };
}

export function parseVoiceCapabilityIntent(
  raw: string,
  opts?: { miniSkydiveEnabled?: boolean; resolveOpen?: (q: string) => OpenTarget | null },
): VoiceCapabilityIntent | null {
  const t = String(raw || "").trim();
  if (!t || t.length > 120) return null;

  if (/(?:把)?(?:刚才|刚刚|最近|上一场|这场)(?:那节|那场)?(?:课|会议|讲座|组会)(?:重新)?总结一?下|(?:重新)?总结(?:一下)?(?:刚才|刚刚|上一场|这场)(?:那节|那场)?(?:课|会议|讲座)/.test(t)) {
    return { kind: "session_redo", mutating: true, label: "重新总结最近一场课/会" };
  }
  const renameSessM = /(?:把)?(?:刚才|刚刚|最近|上一场|这场)(?:那节|那场)?(?:课|会议|讲座|组会)(?:改名为|改名叫|重命名为|名字改成|叫成)\s*(.{2,24}?)[。！!吧呀]*$/.exec(t);
  if (renameSessM) {
    const course = renameSessM[1].trim();
    if (course.length >= 2) {
      return { kind: "session_rename", course, mutating: true, label: `场次改名为「${course}」` };
    }
  }

  if (isHypotheticalOrNarrativeCommand(t)) return null;

  const isPetVoiceOnly = /(?:你|桌宠|语音播报|播报|回复).{0,4}(?:静音|闭嘴|别说话|小声|大声)|^(?:静音|闭嘴|别说话)[。！!吧呀]*$/.test(t);
  const isSmartHomeDim = /(?:台灯|桌灯|吸顶灯|灯带|亮度|色温|空调|风扇|副屏|平板)/.test(t);
  if (!isPetVoiceOnly && !isSmartHomeDim) {
    if (/(?:电脑|系统|主|当前|现在).{0,4}音量(?:是多少|多少|几|多大了|多大)|(?:音量|声音)现在多少/.test(t) && t.length <= 28) {
      return { kind: "pc_volume", op: "get", mutating: false, label: "查看电脑系统音量" };
    }
    if (/(?:取消|解除|关闭)(?:电脑|系统|本机)?静音|(?:电脑|系统)(?:恢复声音|取消静音|开声音)/.test(t) && t.length <= 28) {
      return { kind: "pc_volume", op: "unmute", mutating: true, label: "取消电脑静音" };
    }
    if (/(?:把)?(?:电脑|系统|本机)(?:音量|声音)?(?:设成|设为|调成)?静音|(?:给)?(?:电脑|系统)静音/.test(t) && t.length <= 28) {
      return { kind: "pc_volume", op: "mute", mutating: true, label: "电脑系统静音" };
    }
    const setVolM = /(?:把|给)?(?:电脑|系统|本机)?(?:主)?(?:音量|声音)(?:调到|调至|调成|设成|设为|设置为|改成|开到|放到)\s*(?:百分之)?\s*(\d{1,3}|[零〇一二两三四五六七八九十]{1,3})\s*%?/.exec(t);
    if (setVolM) {
      const n = cnNumToInt(setVolM[1]);
      if (n !== null && n >= 0 && n <= 100) {
        return { kind: "pc_volume", op: "set", value: n, mutating: true, label: `系统音量调到 ${n}%` };
      }
    }
    const hasVolWord = /(?:电脑|系统|本机)?(?:主)?音量|(?:电脑|系统|媒体|视频|音乐)声音/.test(t);
    if (hasVolWord) {
      const isDown = /(?:调低|调小|降低|减小|降|低一点|小一点|小点|低点|往下调)/.test(t);
      const isUp = /(?:调高|调大|升高|增大|提高|高一点|大一点|大点|高点|往上调)/.test(t);
      if (isDown !== isUp) {
        const cleanedForStep = t.replace(/一(?:下|点儿?|会[儿]?|阵[子]?)/g, " ");
        const numM =
          /(?:百分之\s*(\d{1,3}|[一二两三四五六七八九十]{1,3})|(\d{1,3})\s*%)/.exec(cleanedForStep)
          ?? /(?:调低|调小|降低|减小|降|低|小|调高|调大|升高|增大|提高|高|大|加|减)(?:个|了)?\s*(\d{1,3}|[一二两三四五六七八九十]{1,3})\s*(?:%|个百分点|百分点|点|格)?/.exec(cleanedForStep);
        const rawStr = numM ? (numM[1] || numM[2] || "") : "";
        const rawN = rawStr ? cnNumToInt(rawStr) : null;
        const step = rawN !== null && rawN >= 1 && rawN <= 100 ? rawN : 6;
        const delta = isDown ? -step : step;
        return {
          kind: "pc_volume",
          op: "delta",
          value: delta,
          mutating: true,
          label: `系统音量${delta < 0 ? `调低 ${Math.abs(delta)}%` : `调高 ${delta}%`}`,
        };
      }
    }
    if (/^(?:请|麻烦|帮我)?(?:切到?|换到?|放)?下一首(?:歌|曲子)?[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_media", action: "media_next", mutating: true, label: "切到下一首" };
    }
    if (/^(?:请|麻烦|帮我)?(?:切到?|换到?|放)?上一首(?:歌|曲子)?[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_media", action: "media_prev", mutating: true, label: "切到上一首" };
    }
    if (/^(?:请|麻烦|帮我)?(?:暂停播放|继续播放|暂停(?:一下)?(?:音乐|歌|视频)|恢复播放)[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_media", action: "media_play_pause", mutating: true, label: "切换播放 / 暂停" };
    }
    if (/^(?:请|麻烦|帮我)?(?:锁定电脑|锁屏|把电脑锁屏)[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_media", action: "lock_pc", mutating: true, label: "锁定电脑" };
    }
    if (/^(?:请|麻烦|帮我)?(?:显示桌面|回到桌面|切回桌面)[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_media", action: "show_desktop", mutating: true, label: "显示桌面" };
    }
  }

  const isLampOrDeskScreen = /(?:台灯|桌灯|床头灯|吸顶灯|氛围灯|灯带|开关|空调|风扇|副屏|平板|色温)/.test(t);
  const hasScreenWord = /(?:电脑|笔记本|显示器|主屏)?屏幕|显示器|电脑亮度/.test(t);
  if (!isLampOrDeskScreen && hasScreenWord) {
    if (/亮度(?:是多少|多少|几|多高)|现在.*亮度/.test(t) && t.length <= 28) {
      return { kind: "pc_brightness", op: "get", mutating: false, label: "查看屏幕亮度" };
    }
    const setBriM = /(?:亮度|屏幕)(?:调到|调至|调成|设成|设为|设置为|改成|开到)\s*(?:百分之)?\s*(\d{1,3}|[零〇一二两三四五六七八九十]{1,3})\s*%?/.exec(t);
    if (setBriM) {
      const n = cnNumToInt(setBriM[1]);
      if (n !== null && n >= 0 && n <= 100) {
        return { kind: "pc_brightness", op: "set", value: n, mutating: true, label: `屏幕亮度调到 ${n}%` };
      }
    }
    const isBriDown = /(?:调暗|调低|降低|暗一点|暗点|低一点|低点|太亮|刺眼|晃眼|往下调)/.test(t);
    const isBriUp = /(?:调亮|调高|提高|亮一点|亮点|高一点|高点|太暗|看不清|往上调)/.test(t);
    if (isBriDown !== isBriUp) {
      const cleanedBri = t.replace(/一(?:下|点儿?|会[儿]?|阵[子]?)/g, " ");
      const numM =
        /(?:百分之\s*(\d{1,3}|[一二两三四五六七八九十]{1,3})|(\d{1,3})\s*%)/.exec(cleanedBri)
        ?? /(?:调暗|调低|降低|暗|低|调亮|调高|提高|亮|高|加|减)(?:个|了)?\s*(\d{1,3}|[一二两三四五六七八九十]{1,3})\s*(?:%|个百分点|百分点|点|格)?/.exec(cleanedBri);
      const rawStr = numM ? (numM[1] || numM[2] || "") : "";
      const rawN = rawStr ? cnNumToInt(rawStr) : null;
      const step = rawN !== null && rawN >= 1 && rawN <= 100 ? rawN : 15;
      const delta = isBriDown ? -step : step;
      return {
        kind: "pc_brightness",
        op: "delta",
        value: delta,
        mutating: true,
        label: `屏幕亮度${delta < 0 ? `调暗 ${Math.abs(delta)}%` : `调亮 ${delta}%`}`,
      };
    }
  }

  const isPetWindowSelf = /(?:你|桌宠|形象|立绘|模型|一直听|隐私|实时答题|随身|语音|播报)/.test(t);
  const isSmartHomeCloseTarget = /(?:台灯|桌灯|床头灯|吸顶灯|氛围灯|灯带|开关|插座|插排|充电站|空调|风扇|加湿器|净化器|副屏|平板|灯)/.test(t);
  const isInPageCloseTarget = /(?:弹窗|广告|提示框|标签页|标签|弹幕|评论|通知)/.test(t);
  if (!isPetWindowSelf && t.length <= 28) {
    if (/^(?:请|麻烦)?(?:帮我|给我)?(?:把)?(?:当前|这个)?窗口最小化[。！!吧呀]*$|^(?:请|麻烦)?(?:帮我)?最小化(?:当前|这个)?窗口[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_window", action: "minimize", mutating: true, label: "最小化当前窗口" };
    }
    if (/^(?:请|麻烦)?(?:帮我|给我)?(?:把)?(?:当前|这个)?窗口最大化[。！!吧呀]*$|^(?:请|麻烦)?(?:帮我)?最大化(?:当前|这个)?窗口[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_window", action: "maximize", mutating: true, label: "最大化当前窗口" };
    }
    if (/^(?:请|麻烦)?(?:帮我|给我)?(?:还原|恢复)(?:当前|这个)?窗口(?:大小)?[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_window", action: "restore", mutating: true, label: "还原当前窗口大小" };
    }
    if (/^(?:请|麻烦)?(?:帮我|给我)?(?:把)?(?:当前|这个)?(?:窗口)?(?:靠左分屏|左分屏|贴左边|分屏到左边)[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_window", action: "snap_left", mutating: true, label: "当前窗口靠左分屏" };
    }
    if (/^(?:请|麻烦)?(?:帮我|给我)?(?:把)?(?:当前|这个)?(?:窗口)?(?:靠右分屏|右分屏|贴右边|分屏到右边)[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_window", action: "snap_right", mutating: true, label: "当前窗口靠右分屏" };
    }
    if (/^(?:请|麻烦)?(?:帮我)?(?:切回|切换回|回到)(?:上一个|上个|刚才那个?|前一个)窗口[。！!吧呀]*$/.test(t)) {
      return { kind: "pc_window", action: "switch_prev", mutating: true, label: "切回上一个窗口" };
    }
    const focusWinM = /^(?:请|麻烦)?(?:帮我)?(?:切到|切换到|切回)(?:一下)?\s*([^\s，,。！!？?]{2,18}?)(?:窗口)?[。！!吧呀]*$/.exec(t);
    if (focusWinM) {
      const q = focusWinM[1].trim();
      const nonAppSwitch = /(?:隐私|模式|档|人格|人设|语音|音色|引擎|控制台|页面|页|下一首|上一首|桌面|副屏|平板|手机|形象|皮肤|模型|外观|默认|本地|云端|微软|克隆|静音|极静|社交|活泼|温柔|极简)/.test(q);
      if (!nonAppSwitch && /^(?:微信|QQ|浏览器|谷歌浏览器|Chrome|Edge|网易云(?:音乐)?|QQ音乐|音乐|飞书|钉钉|B站|哔哩哔哩|VS\s?Code|代码编辑器|终端|命令行|PowerShell|资源管理器|Word|Excel|PPT|WPS|记事本|Steam)$/i.test(q)) {
        return { kind: "pc_window", action: "focus", target: q, mutating: true, label: `切换到「${q}」窗口` };
      }
    }
  }
  if (!isPetWindowSelf && !isSmartHomeCloseTarget && !isInPageCloseTarget && t.length <= 44) {
    const CLOSE_APP_TOKEN = "(?:微信|QQ|浏览器|谷歌浏览器|Chrome|Edge|网易云(?:音乐)?|QQ音乐|飞书|钉钉|B站投稿|哔哩哔哩投稿|B站|哔哩哔哩|投稿(?:快捷方式)?|VS\\s?Code|代码编辑器|终端|命令行|PowerShell|资源管理器|Word|Excel|PPT|WPS|记事本|Steam)";
    const closeNamedRe1 = new RegExp(`^(?:请|麻烦|现在|先|呃[，,\\s]*)?(?:帮我|给我)?把+(?:那个|这个)?\\s*(${CLOSE_APP_TOKEN})(?:的)?(?:那个|这个)?(?:窗口|界面|客户端|页面|软件|应用|店面)?(?:给|把它)?(?:关掉|关闭|关了|关一下|叉掉|退掉)[吧呀啊呢。！!]*$`, "i");
    const closeNamedRe2 = new RegExp(`^(?:请|麻烦|现在|先|呃[，,\\s]*)?(?:帮我|给我)?(?:关掉|关闭|关一下|叉掉|退掉)(?:一下)?(?:那个|这个)?\\s*(${CLOSE_APP_TOKEN})(?:的)?(?:那个|这个)?(?:窗口|界面|客户端|页面|软件|应用|店面)?[吧呀啊呢。！!]*$`, "i");
    const closeNamedM = closeNamedRe1.exec(t) ?? closeNamedRe2.exec(t);
    if (closeNamedM) {
      const target = closeNamedM[1].trim();
      return { kind: "pc_window", action: "close", target, mutating: true, label: `关闭「${target}」窗口` };
    }
    const hasFrontCue = /(?:最前面|最上面|当前|前面这个|现在这个|这个最前面)/.test(t);
    const hasWinNoun = /(?:窗口|界面|页面|软件|应用|店面)/.test(t);
    const hasCloseAct = /(?:关掉|关闭|关了|关一下|叉掉|退掉)/.test(t);
    if (hasFrontCue && hasWinNoun && hasCloseAct) {
      const hintM = new RegExp(`(${CLOSE_APP_TOKEN})`, "i").exec(t);
      const target = hintM?.[1]?.trim();
      return {
        kind: "pc_window",
        action: "close",
        ...(target ? { target, fallbackForeground: true } : {}),
        mutating: true,
        label: target ? `关闭最前面的「${target}」窗口` : "关闭当前最前面的窗口",
      };
    }
  }

  const pureOpenM = /^(?:请|麻烦|现在|先|呃[，,\s]*)?(?:帮我|给我)?(?:直接)?(?:打开|启动|开一下)(?:一下)?\s*(?:(?:那个|这个)?(?:任务栏|桌面|托盘|底栏|下面|底下)(?:里面|里边|上面|上边|里|上)?(?:的)?\s*)?(?:那个|这个)?\s*([^\s，,。！!？?]{2,28})[。！!吧呀]*$/.exec(t);
  if (pureOpenM && !looksLikeCoopGameLaunchForPlay(t)) {
    const rawTarget = pureOpenM[1].trim();
    const internalOrSys = /(?:控制台|隐私|副屏|待办|记忆|人物|星图|星空|复盘|课表|设置|智能家居|摄像头|隔空手势|随身吐槽|实时答题|直播间|直播|控制面板|任务管理器|设备管理器|注册表|系统设置|电脑设置|蓝牙|网络|声音设置|显示设置|存储设置|截图工具|计算器|画图|资源管理器|台灯|桌灯|床头灯|灯|空调|风扇|插座|充电站)/.test(rawTarget);
    const hasGuiOrFollowup = /(?:页面|网页版|屏幕上|按钮|弹窗|链接|标签页|直播间|视频|第一|第二|左上角|右上角|左下角|右下角|然后|再去|并且|顺便|搜(?:一下)?|点开|点击|里面的|里的|上的)/.test(rawTarget);
    if (!internalOrSys && !hasGuiOrFollowup) {
      const resolver = opts?.resolveOpen ?? resolveOpenTarget;
      const resolved = resolver(rawTarget);
      if (resolved) {
        return { kind: "pc_open", target: resolved, mutating: true, label: `秒开「${resolved.name}」` };
      }
    }
  }

  const noteM = /^(?:请|麻烦)?(?:帮我|给我)?(?:记|写|存)(?:一?[条个份])?(?:手机)?(?:快记)?(?:便签|备忘录?)[：:，,\s]+(.{2,100})$/.exec(t);
  if (noteM) {
    const body = noteM[1].trim();
    if (body.length >= 2) {
      return { kind: "quick_note", body, mutating: true, label: `记下便签「${body.slice(0, 18)}」` };
    }
  }

  if (/(?:让|叫|用)手机(?:拍一?[张帧眼下]|看一?[眼下]|照一?[张下])|(?:手机)?遥控拍一?[张帧眼]/.test(t) && t.length <= 36) {
    return { kind: "phone_snap", prompt: t, mutating: true, label: "遥控手机拍一帧看画面" };
  }

  if (/(?:总结一?下今[天日]|生成(?:今[天日]|今天)复盘|看一?下今[天日](?:复盘|小结|日报)|今[天日]复盘报告|念一?下今[天日](?:复盘|日报))/.test(t)) {
    return { kind: "periodic_report", granularity: "daily", force: /重新|强制|刷新|生成/.test(t), mutating: false, label: "生成/播报今日复盘" };
  }
  if (/(?:总结一?下(?:这|本)周|生成(?:这|本)周周报|看一?下(?:这|本)周周报|念一?下(?:这|本)周周报|(?:这|本)周(?:复盘|周报))/.test(t)) {
    return { kind: "periodic_report", granularity: "weekly", force: /重新|强制|刷新|生成/.test(t), mutating: false, label: "生成/播报本周周报" };
  }
  if (/(?:总结一?下(?:这|本)月|生成(?:这|本)月月报|看一?下(?:这|本)月月报|念一?下(?:这|本)月月报|(?:这|本)月(?:复盘|月报))/.test(t)) {
    return { kind: "periodic_report", granularity: "monthly", force: /重新|强制|刷新|生成/.test(t), mutating: false, label: "生成/播报本月月报" };
  }

  if (/(?:查一?下|看一?下|翻一?下|同步一?下|刷新一?下|有没有|有什么)(?:最近|今天|新的?)?(?:邮件|邮箱|收件箱|qq邮箱|gmail)/i.test(t)
    && !/(?:发邮件|写邮件|回邮件|草稿)/.test(t)) {
    return { kind: "mail_check", mutating: false, label: "查收近期邮件" };
  }

  const calM = /(?:往|在|给|帮我在|帮我往)?手机(?:系统)?日历(?:里)?(?:加|建|添加|新建|记|写)(?:一?[个条项])?\s*(.{4,80})$/.exec(t);
  if (calM) {
    const rest = calM[1].trim();
    const dtM = /((?:今天|今日|今晚|明天|明日|明早|后天|大后天|下?周[一二三四五六日天]|下?星期[一二三四五六日天])?\s*(?:上午|早上|早晨|凌晨|中午|下午|傍晚|晚上|今晚)?\s*(?:[零〇一二两三四五六七八九十\d]{1,3}\s*点(?:\s*(?:半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3}\s*分?))?|\d{1,2}\s*[:：]\s*\d{2}))/.exec(rest);
    if (dtM) {
      const timeExpr = dtM[1].trim();
      const title = rest.replace(dtM[0], "").replace(/^[的，,\s]+|[的，,\s]+$/g, "").trim();
      if (title.length >= 2) {
        return { kind: "phone_calendar_add", title, timeExpr, mutating: true, label: `手机日历新建「${title}」` };
      }
    }
  }

  const recM = /^(?:请|麻烦)?(?:帮我|给我)?(?:设一个|建一个|加一个)?(?:每[周逢]|每个星期)([一二三四五六日天、和,，\s]{1,9})\s*((?:上午|早上|早晨|中午|下午|傍晚|晚上)?\s*(?:[零〇一二两三四五六七八九十\d]{1,3}\s*点(?:\s*(?:半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3}\s*分?))?|\d{1,2}\s*[:：]\s*\d{2}))?\s*(?:提醒我|记得|要|做|记个待办)(.{2,40})$/.exec(t);
  if (recM) {
    const weekdays: number[] = [];
    for (const ch of recM[1]) {
      const wd = WEEKDAY_MAP[ch];
      if (wd && !weekdays.includes(wd)) weekdays.push(wd);
    }
    const hm = recM[2] ? parseClockHm(recM[2]) : { hour: 9, minute: 30 };
    const title = recM[3].replace(/^[：:，,\s]+|[。！!]+$/g, "").trim();
    if (weekdays.length > 0 && hm && title.length >= 2) {
      const pad = (n: number) => String(n).padStart(2, "0");
      return {
        kind: "todo_recurring",
        title,
        weekdays: weekdays.sort((a, b) => a - b),
        time: `${pad(hm.hour)}:${pad(hm.minute)}`,
        mutating: true,
        label: `建立周期待办「${title}」`,
      };
    }
  }

  const reschedM = /^(?:请|麻烦)?(?:帮我|给我)?把(.{2,30}?)(?:那条|这条)?(?:待办|任务|提醒)?(?:改到|调到|挪到|改期到|推到|推迟到|换到)\s*(.{2,24})$/.exec(t);
  if (reschedM && !/(?:灯|亮度|色温|空调|风扇|音量|窗口|桌面)/.test(reschedM[1])) {
    const query = reschedM[1].trim();
    const timeExpr = reschedM[2].replace(/[吧呀啊。！!]+$/g, "").trim();
    if (parseClockHm(timeExpr) || /(?:今天|明天|后天|大后天|周[一二三四五六日天]|星期[一二三四五六日天])/.test(timeExpr)) {
      return { kind: "todo_reschedule", query, timeExpr, mutating: true, label: `待办改期「${query}」→${timeExpr}` };
    }
  }

  const doneM1 = /^(?:请|麻烦)?(?:帮我|给我)?(?:把)?(.{2,30}?)(?:那条|这条)?(?:待办|任务|提醒)(?:标成|标记成|标为|设为)?(?:做完了?|完成了?|搞定了?|销账|划掉|勾掉)[吧呀啊。！!]*$/.exec(t);
  const doneM2 = /^(?:请|麻烦)?(?:帮我|给我)?(?:划掉|勾掉|销掉|完成|标完)(?:那条|这条)?(?:待办|任务)?[：:\s]*(.{2,30}?)(?:那条|这条)?(?:待办|任务)?[吧呀啊。！!]*$/.exec(t);
  const doneQuery = (doneM1?.[1] ?? doneM2?.[1] ?? "").trim();
  if (doneQuery && doneQuery.length >= 2 && !/(?:别|不要|恢复|取消|删)/.test(t)) {
    return { kind: "todo_done", query: doneQuery, mutating: true, label: `待办销账「${doneQuery}」` };
  }

  const dropM1 = /^(?:请|麻烦)?(?:帮我|给我)?(?:把)?(.{2,30}?)(?:那条|这条)?(?:待办|任务|提醒)(?:取消|删掉|删除|作废|撤掉)了?[吧呀啊。！!]*$/.exec(t);
  const dropM2 = /^(?:请|麻烦)?(?:帮我|给我)?(?:取消|删掉|删除|作废)(?:那条|这条)?(.{2,30}?)(?:那条|这条)?(?:待办|任务|提醒)[吧呀啊。！!]*$/.exec(t);
  const dropQuery = (dropM1?.[1] ?? dropM2?.[1] ?? "").trim();
  if (dropQuery && dropQuery.length >= 2 && !/(?:恢复|隐私|静音|置顶|标注|引导|闹钟)/.test(t)) {
    return { kind: "todo_drop", query: dropQuery, mutating: true, label: `取消待办「${dropQuery}」` };
  }

  if (/(?:我?(?:昨晚|昨天|昨夜|今天|最近)?睡(?:了多久|得怎么样|眠怎么样|了几个小时|眠时长)|查一?下(?:我的)?睡眠)/.test(t)) {
    return { kind: "health_status", focus: "sleep", mutating: false, label: "查询昨晚睡眠记录" };
  }
  if (/(?:我?今天走了多少步|今天步数(?:是多少|多少)?|查一?下(?:我的)?步数)/.test(t)) {
    return { kind: "health_status", focus: "steps", mutating: false, label: "查询今日步数" };
  }
  if (/(?:我?(?:现在|最近)?(?:心率|心跳|压力|hrv|腕温)(?:是多少|多少|怎么样|高不高)|查一?下(?:我的)?(?:心率|健康|体征|身体状态))/i.test(t)) {
    return { kind: "health_status", focus: "heart", mutating: false, label: "查询手表体征与心率" };
  }

  if (/(?:课表|课程表).{0,16}(?:网页|浏览器|教务|页面|打开了|开着|页了).{0,12}(?:导|录|读|同步)|(?:从|把)(?:当前|那个)?(?:网页|浏览器|教务处?).{0,10}(?:课表|课程表).{0,8}(?:导|录|读|同步)|(?:导|录)入(?:一下)?(?:网页|浏览器)(?:里|中)?(?:的)?(?:课表|课程表)/.test(t)) {
    return { kind: "timetable_browser_import", mutating: true, label: "从浏览器网页直接导入课表" };
  }

  if (/(?:按|查一?下|同步一?下|更新一?下|核对一?下)(?:我的)?(?:学校)?校历|(?:查|同步)校历(?:确定|算一下)?(?:教学周|第几周)/.test(t)) {
    return { kind: "school_calendar_lookup", mutating: true, label: "按学校校历同步教学周" };
  }

  if (/(?:看看|查一?下)?行动准备卡|(?:下一?[件场节个]?(?:事|课|会|安排)|待会儿|一会儿|明天|出门前)(?:需要|要|得)?(?:准备|带)(?:什么|啥|哪些东西?)/.test(t)) {
    return { kind: "prep_cards_query", mutating: false, label: "查询临近日程行动准备卡" };
  }

  if (/副屏|桌搭屏|扩展屏/.test(t) && !/(?:打开|进一下|跳到).{0,6}控制台/.test(t)) {
    const desk = parseDeskDirectUtterance(t);
    if (desk) {
      return {
        kind: "desk_screen_control",
        parsed: desk,
        mutating: !desk.queryOnly,
        label: desk.queryOnly ? "查询桌面副屏状态" : "控制桌面副屏",
      };
    }
  }

  if (/(?:今天|今日)(?:看了|用了|玩了|刷了)多久(?:电脑|手机|屏幕)|(?:电脑|手机|屏幕)(?:今天|今日)(?:看了|用了|玩了|刷了)多久|(?:查一?下|看看)(?:今天的?)?(?:电脑|手机)?(?:屏幕时间|屏幕用时|应用时长)/.test(t)) {
    const target = /手机/.test(t) && !/电脑/.test(t) ? "phone" : /电脑/.test(t) && !/手机/.test(t) ? "pc" : "all";
    return { kind: "screen_time_query", target, mutating: false, label: "查询今日屏幕时间" };
  }

  const budgetSetM = /(?:把|将)?(?:今天|今日|每天|每日)?(?:的)?(?:自动任务|干活|AI|模型)?(?:日)?预算(?:调成|调到|改成|设为|设置为|定为)\s*(\d+(?:\.\d+)?)\s*(?:块|元|块钱|rmb)?/i.exec(t);
  if (budgetSetM) {
    const yuan = Number(budgetSetM[1]);
    if (Number.isFinite(yuan) && yuan >= 0 && yuan <= 200) {
      return { kind: "budget_set", yuan, mutating: true, label: `设置每日任务预算 ¥${yuan}` };
    }
  }
  if (/(?:今天|今日)(?:API|模型|干活|自动任务)?(?:花了多少钱|用了多少钱|花费多少|费用多少|预算还剩多少)|(?:查一?下|看看)(?:今天的?)?(?:API|模型|任务)?(?:花费|费用|用量|预算)/i.test(t)) {
    return { kind: "budget_query", mutating: false, label: "查询今日 API 花费与预算" };
  }

  if (/(?:打开|开启|启动)(?:一下)?(?:课堂|会议)?实时答题/.test(t) && !/(?:关|停|取消)/.test(t)) {
    return { kind: "live_answer_toggle", on: true, mutating: true, label: "开启实时答题" };
  }
  if (/(?:关闭|关掉|停掉|停止|暂停)(?:一下)?(?:课堂|会议)?实时答题/.test(t)) {
    return { kind: "live_answer_toggle", on: false, mutating: true, label: "关闭实时答题" };
  }

  if (/(?:切回|换回|恢复到?)默认(?:人格|人设)/.test(t)) {
    return { kind: "persona_switch", query: "default", mutating: true, label: "切回默认人格" };
  }
  const personaM = /(?:切换|切到|换成|换用|启用)(?:一下)?\s*(.{1,18}?)(?:的)?(?:人格|人设)(?:卡)?[。！!吧呀]*$/.exec(t);
  if (personaM && !/(?:默认|什么|哪个|怎么)/.test(personaM[1])) {
    const query = personaM[1].trim();
    if (query.length >= 1) {
      return { kind: "persona_switch", query, mutating: true, label: `切换人格「${query}」` };
    }
  }
  if (/(?:语音|声音|音色|tts)(?:引擎)?(?:切回|切到|换成|改用)(?:微软|在线|msedge|默认)|(?:切回|换回|用)微软在线(?:语音|音色)/i.test(t)) {
    return { kind: "tts_engine_switch", engine: "msedge", mutating: true, label: "语音切回微软在线" };
  }
  if (/(?:语音|声音|音色|tts)(?:引擎)?(?:切到|换成|改用)(?:本地克隆|sovits|gpt-?sovits)|(?:切到|用)本地克隆(?:语音|音色)/i.test(t)) {
    return { kind: "tts_engine_switch", engine: "gptsovits", mutating: true, label: "语音切到本地克隆" };
  }
  if (/(?:语音|声音|音色|tts)(?:引擎)?(?:切到|换成|改用)(?:本机|本地)?离线|(?:切到|用)(?:本机|本地)离线(?:语音|音色)/i.test(t)) {
    return { kind: "tts_engine_switch", engine: "local_onnx", mutating: true, label: "语音切到本机离线" };
  }
  if (/(?:语音|声音|音色|tts)(?:引擎)?(?:切到|换成|改用)云端克隆|(?:切到|用)云端克隆(?:语音|音色)/i.test(t)) {
    return { kind: "tts_engine_switch", engine: "cloud", mutating: true, label: "语音切到云端克隆" };
  }

  if (/(?:立刻|马上|立即|现在)(?:帮我)?(?:读取|同步|刷新|拉取)(?:一下)?微信(?:最新)?(?:消息|聊天)?/.test(t)) {
    return { kind: "wechat_read_now", mutating: true, label: "立即同步微信最新消息" };
  }

  if (/(?:念一?下|看一?下|读一?下|查一?下)(?:我的)?(?:手机)?(?:快记)?便签|(?:我的)?(?:手机)?便签(?:里|上)?(?:记了|写了)(?:什么|啥)/.test(t)) {
    return { kind: "quick_notes_read", mutating: false, label: "读取手机快记便签" };
  }
  const parcelDoneActionRe = /(?:已经?取了|已经?取走|取走了|取完了|拿走了|拿完了|拿到了|领了|领完了|签收了|标成已取|标为已取|销掉|核销)/;
  const shelfCodeInText = /(?<![0-9A-Za-z-])([A-Za-z]?\d{1,3}[-－]\d{1,3}(?:[-－]\d{2,5})?)(?![0-9A-Za-z-])/.exec(t)?.[1]?.replace(/－/g, "-") ?? "";
  if (
    (
      /(?:快递|包裹|取件码).{0,18}/.test(t) && parcelDoneActionRe.test(t)
      || (Boolean(shelfCodeInText) && parcelDoneActionRe.test(t))
      || /(?:把|帮我把).{0,20}(?:快递|包裹)(?:标成已取|标为已取|核销|销掉)/.test(t)
    )
    && !/(?:还没取|没取|没拿|有没有|几个|多少|忘取)/.test(t)
  ) {
    const qmBefore = /(?:把|帮我把)?(.{0,20}?)(?:的)?(?:快递|包裹)/.exec(t);
    const cleanedBefore = (qmBefore?.[1] ?? "").replace(/^(?:那个|这个|刚才|我的|今天|菜鸟|驿站|关于)+/g, "").trim();
    const query = shelfCodeInText || cleanedBefore;
    return { kind: "parcel_mark_picked", query, mutating: true, label: query ? `标记快递「${query}」已取` : "标记待取快递已取" };
  }

  if (/(?:看看|查一?下|列出|念一?下)(?:你)?(?:记了|现在有)?(?:哪些|什么)?规则|规则库里有什么/.test(t)) {
    return { kind: "rule_list", mutating: false, label: "查询规则库" };
  }
  const addRuleM = /^(?:请|麻烦)?(?:帮我|给我)?(?:加|记|写|添)(?:一?[条个])?(短期|临时|长期)?规则[：:，,\s]+(.{3,100})$/.exec(t);
  if (addRuleM) {
    const scope: RuleScope = addRuleM[1] === "短期" || addRuleM[1] === "临时" ? "short" : "long";
    const content = addRuleM[2].trim();
    return { kind: "rule_add", scope, content, mutating: true, label: `新增${scope === "short" ? "短期" : "长期"}规则` };
  }
  const delRuleM = /^(?:请|麻烦)?(?:帮我|给我)?(?:删掉|删除|取消|移除)(?:关于)?(.{2,30}?)(?:的那条|那条|这条)?规则[。！!吧呀]*$/.exec(t);
  if (delRuleM) {
    const query = delRuleM[1].replace(/^(?:关于|那条|这条)/, "").trim();
    if (query.length >= 2) {
      return { kind: "rule_delete", query, mutating: true, label: `删除规则「${query}」` };
    }
  }

  const skydiveOn = opts?.miniSkydiveEnabled ?? isMiniSkydiveDshEnabled();
  if (skydiveOn && !privacyOn()) {
    const recentGuiActive = Boolean(recentMiniSkydiveJob(Date.now(), 180_000));
    const fastGui = parseMiniSkydiveFastGuiIntent(t, { recentGuiActive });
    if (fastGui) {
      return {
        kind: "skydive_fast_gui",
        goal: fastGui.goal,
        mode: fastGui.mode,
        target: fastGui.target,
        mutating: true,
        label: fastGui.label,
      };
    }
  }

  return null;
}

export interface VoiceCapabilityExecOptions {
  activeWindowHint?: string;
  onFastGuiStep?: (ev: MiniSkydiveStreamStepEvent) => void;
  onFastGuiDone?: (res: MiniSkydiveFastGuiDoneInfo) => void;
}

export interface VoiceCapabilityExecResult {
  handled: boolean;
  systemNote: string;
  fastAck?: string;
}

export async function executeVoiceCapabilityIntent(
  intent: VoiceCapabilityIntent,
  now = Date.now(),
  execOpts?: VoiceCapabilityExecOptions,
): Promise<VoiceCapabilityExecResult> {
  switch (intent.kind) {
    case "todo_done":
    case "todo_drop": {
      const open = openTodos(40);
      const matched = matchOpenTodoByQuery(open, intent.query);
      if (matched.status === "none") {
        const listHint = open.slice(0, 5).map((x) => `「${x.what}」`).join("、");
        return {
          handled: true,
          systemNote: `（系统：查了进行中的待办，没有直接对上「${intent.query}」的${listHint ? `；当前挂着的是：${listHint}` : "（当前没有挂着的待办）"}。如实简短告知用户，别编造已销账。）`,
        };
      }
      if (matched.status === "ambiguous") {
        const cands = matched.candidates.map((x) => `「${x.what}」`).join("、");
        return {
          handled: true,
          systemNote: `（系统：匹配到多条相近待办：${cands}，为防误划暂未改动。请简短问用户要处理哪一条。）`,
        };
      }
      const nextState = intent.kind === "todo_done" ? "done" : "dropped";
      const why = nextState === "done" ? "用户语音直接标为做完了" : "用户语音直接取消了这条待办";
      closeTodo(matched.todo.id, nextState, why);
      broadcastTodos();
      return {
        handled: true,
        systemNote: `（系统：已真实将待办「${matched.todo.what}」标为${nextState === "done" ? "已完成（销账）" : "已取消"}，并已同步刷新电脑、手机和手表清单。简短自然应一声就行。）`,
      };
    }

    case "todo_reschedule": {
      const open = openTodos(40);
      const matched = matchOpenTodoByQuery(open, intent.query);
      if (matched.status === "none") {
        return {
          handled: true,
          systemNote: `（系统：当前挂着的待办里没找到「${intent.query}」，未能改期。如实简短告诉用户即可。）`,
        };
      }
      if (matched.status === "ambiguous") {
        const cands = matched.candidates.map((x) => `「${x.what}」`).join("、");
        return {
          handled: true,
          systemNote: `（系统：找到多条相近待办（${cands}），暂未改期，请简短问用户要把哪一条改到 ${intent.timeExpr}。）`,
        };
      }
      const dt = resolveSpokenDateTimeMs(intent.timeExpr, now);
      if (!dt) {
        return {
          handled: true,
          systemNote: `（系统：听清了要给「${matched.todo.what}」改期，但时间「${intent.timeExpr}」还不够明确，请简短问一句具体哪天几点。）`,
        };
      }
      editTodo(matched.todo.id, { dueAt: dt.iso });
      broadcastTodos();
      return {
        handled: true,
        systemNote: `（系统：已真实将待办「${matched.todo.what}」改期到 ${dt.display}，并已同步到各端。简短自然确认即可。）`,
      };
    }

    case "todo_recurring": {
      const rule = upsertRecurringRule({
        title: intent.title,
        cadence: "weekly",
        weekdays: intent.weekdays,
        time: intent.time,
        active: true,
      });
      if (!rule) {
        return { handled: true, systemNote: "（系统：周期规则未能保存，请用户确认重复的星期与事项名。）" };
      }
      spawnDueRecurringTodos(now, rule.id);
      broadcastTodos();
      const cadenceText = formatCadenceText(rule);
      return {
        handled: true,
        systemNote: `（系统：已真实建立重复待办规则「${rule.title}」（${cadenceText}），到期会自动生成待办并提醒。简短自然应一声就行。）`,
      };
    }

    case "periodic_report": {
      const rep = await generatePeriodicReport(intent.granularity, undefined, { now, force: intent.force });
      if (!rep) {
        return { handled: true, systemNote: "（系统：当前周期暂时还没有足够的数据生成复盘报告，如实简短告知用户即可。）" };
      }
      const hl = rep.highlights.slice(0, 3).map((h) => h.text).join("；");
      const label = intent.granularity === "daily" ? "今日复盘" : intent.granularity === "weekly" ? "本周周报" : "本月月报";
      return {
        handled: true,
        systemNote: `（系统：已获取真实${label}（${rep.periodKey}）：\n· 情绪定调：${rep.moodLabel}\n· 概要：${rep.summaryText}${hl ? `\n· 高光片段：${hl}` : ""}${rep.personaNote ? `\n· 备忘寄语：${rep.personaNote}` : ""}\n请用自然口语为用户简短播报要点，不要照念机器格式，也别编造数据之外的内容。）`,
      };
    }

    case "mail_check": {
      if (privacyOn()) {
        return { handled: true, systemNote: "（系统：隐私模式已开启，已按规则拦截联网查收邮件。简短告知用户即可。）" };
      }
      const parts: string[] = [];
      const cfg = readMailConfig();
      if (cfg.enabled && cfg.email && cfg.authCode) {
        const res = await syncMailInbox({ limit: 8, cfg, ingest: true }).catch(() => null);
        if (res?.ok && res.items.length > 0) {
          const lines = res.items.slice(0, 5).map((it) => `「${it.subject || "无主题"}」（发件人：${it.from || "未知"}）`);
          parts.push(`QQ/IMAP 邮箱最新 ${res.items.length} 封：${lines.join("；")}`);
        } else {
          const cached = mailBriefTitles(now);
          if (cached.length) parts.push(`邮箱待关注项：${cached.slice(0, 5).join("；")}`);
          else if (res && !res.ok) parts.push(`QQ/IMAP 邮箱同步未成功（${res.note}）`);
          else parts.push("QQ/IMAP 邮箱近期没有新邮件");
        }
      } else if (cfg.email && cfg.authCode && !cfg.enabled) {
        parts.push("QQ 邮箱已填好账号和授权码，但总开关当前是关闭的——直接说「开启 QQ 邮箱」就能立刻打开并开始同步");
      }
      const gmHealth = getGmailConnectorHealth();
      if (gmHealth.granted && now - gmHealth.lastSnapshotAt > 5 * 60_000) {
        await syncGmail().catch(() => null);
      }
      const gm = gmailBriefTitles(now);
      if (gm.length) parts.push(`Gmail 待关注项：${gm.slice(0, 5).join("；")}`);
      if (!parts.length) {
        return { handled: true, systemNote: "（系统：当前尚未配置可用的 QQ 邮箱或 Gmail 抓取，也没查到新邮件。提示用户可以说「打开控制台设置页」在扩展中心里接上邮箱。）" };
      }
      return {
        handled: true,
        systemNote: `（系统：已查完近期邮件——${parts.join("｜")}。用自然简短的话向用户汇报重点，不要编造未列出的邮件。）`,
      };
    }

    case "phone_calendar_add": {
      if (privacyOn()) {
        return { handled: true, systemNote: "（系统：隐私模式已开启，已阻止写入手机系统日历。简短告知用户即可。）" };
      }
      const dt = resolveSpokenDateTimeMs(intent.timeExpr, now);
      if (!dt) {
        return { handled: true, systemNote: `（系统：听清了要往手机日历加「${intent.title}」，但时间「${intent.timeExpr}」没解清楚，请问一句具体日期和几点。）` };
      }
      const staged = stageCalendarWritePreview({
        op: "create",
        title: intent.title,
        start: dt.ms,
        end: dt.ms + 60 * 60_000,
      });
      if (!staged.ok) {
        return { handled: true, systemNote: `（系统：未能生成手机日历写入预览（${staged.reason}）。如实告知用户即可。）` };
      }
      const warn = staged.preview.warnings.length ? `（提示：${staged.preview.warnings.join("；")}）` : "";
      return {
        handled: true,
        systemNote: `（系统：已生成手机系统日历新建预览卡：${staged.preview.summary}${warn}。按写动作安全规范已暂存待确认，请告知用户在控制台或卡片点确认后就会正式写进手机日历并回读核实。）`,
      };
    }

    case "health_status": {
      if (privacyOn()) {
        return { handled: true, systemNote: "（系统：隐私模式已开启，暂不读取健康与步数记录。简短告知用户即可。）" };
      }
      const h = healthSummaryView(now, false);
      const st = phoneStepsView(now);
      const lines: string[] = [];
      if (intent.focus === "sleep" || intent.focus === "all") {
        if (h.lastSleepMin > 0) {
          const hrs = (h.lastSleepMin / 60).toFixed(1);
          lines.push(`最近一次睡眠 ${hrs} 小时（${h.lastSleepRange || "时段未详"}）`);
        } else {
          lines.push("最近 48 小时暂未同步到完整睡眠记录");
        }
      }
      if (intent.focus === "steps" || intent.focus === "all") {
        lines.push(`今日手机已记步数 ${st.today} 步${st.motion ? `（状态：${st.motion}）` : ""}`);
      }
      if (intent.focus === "heart" || intent.focus === "all") {
        const sub: string[] = [];
        if (typeof h.heartRateBpm === "number") sub.push(`心率 ${h.heartRateBpm} bpm`);
        if (typeof h.restingBpm === "number") sub.push(`静息参考 ${h.restingBpm} bpm`);
        if (typeof h.stressScore === "number") sub.push(`压力 ${h.stressScore}（${h.stressLevel || "平稳"}）`);
        if (typeof h.wristTempC === "number") sub.push(`腕温 ${h.wristTempC.toFixed(1)}°C`);
        if (typeof h.watchBatteryPct === "number") sub.push(`手表电量 ${h.watchBatteryPct}%`);
        lines.push(sub.length ? sub.join("，") : "手表体征暂无最新读数（可抬腕点一下手表「身体页」点测）");
      }
      return {
        handled: true,
        systemNote: `（系统：真实健康与体征读数——${lines.join("；")}。请用自然关心的话简短回答用户，严禁编造数字。）`,
      };
    }

    case "quick_note": {
      const saved = upsertNoteFromBrain({ body: intent.body, title: intent.body.slice(0, 20) }, now);
      if (!saved) {
        return { handled: true, systemNote: "（系统：便签未能落库，请用户稍后再试。）" };
      }
      return {
        handled: true,
        systemNote: `（系统：已把「${intent.body.slice(0, 40)}」记进双端便签库，并自动同步给在线手机。简短自然应一声就行。）`,
      };
    }

    case "phone_snap": {
      if (privacyOn()) {
        return { handled: true, systemNote: "（系统：隐私模式已开启，已拦截遥控手机拍照。简短告知用户即可。）" };
      }
      const res = sendPhoneCameraRequest("语音遥控手机看一眼", intent.prompt, true);
      return {
        handled: true,
        systemNote: res.ok
          ? "（系统：已向在线手机发出拍一帧请求，拍好传回来后你会直接看到画面。简短告诉用户一声已经让手机去拍了。）"
          : "（系统：未能触发手机拍照（手机未在线）。如实简短告诉用户即可。）",
      };
    }

    case "timetable_browser_import": {
      const res = await importScheduleFromBrowser({ now });
      return {
        handled: true,
        systemNote: `（系统：浏览器网页课表导入结果——${res.summary}。请照实简短告诉用户导入了哪些课/有没有缺时间或出错，绝不要编造未导入的课程。）`,
      };
    }

    case "school_calendar_lookup": {
      const res = await lookupSchoolCalendar({ force: true, now });
      return {
        handled: true,
        systemNote: `（系统：学校校历查询结果——${res.summary}。请照实简短告诉用户即可。）`,
      };
    }

    case "prep_cards_query": {
      const cards = buildActionablePrepCards({ now });
      if (!cards.length) {
        return {
          handled: true,
          systemNote: "（系统：未来 36 小时内暂无即将到来的定时待办或课表课程，因此没有行动准备卡。简短自然告诉用户即可。）",
        };
      }
      const lines = cards.slice(0, 3).map((c) => {
        const items = c.checklist.slice(0, 3).map((x) => x.text).join("；");
        return `「${c.what}」${c.dueHm}（${c.departureHint}）${items ? `：${items}` : ""}`;
      });
      return {
        handled: true,
        systemNote: `（系统：已读取行动准备卡（共 ${cards.length} 张）——${lines.join(" ｜ ")}。请挑重点自然提醒用户，别编造未列出的细节。）`,
      };
    }

    case "desk_screen_control": {
      if (intent.parsed.queryOnly) {
        const sum = await buildDeskDeviceSummary(now);
        return {
          handled: true,
          systemNote: `（系统：桌面副屏当前状态——${sum?.summary || "暂未检测到副屏连接"}。简短告诉用户即可。）`,
        };
      }
      const res = await applyDeskControl(intent.parsed, now);
      return {
        handled: true,
        systemNote: `（系统：桌面副屏操作结果——${res.message}。简短自然应一声就行。）`,
      };
    }

    case "screen_time_query": {
      const ov = screenTimeOverview(1);
      const todayKey = ov.days[ov.days.length - 1]?.day ?? "";
      const pcDay = ov.days.find((d) => d.day === todayKey);
      const pcTotalMin = Math.round((pcDay?.items.reduce((s, x) => s + x.sec, 0) ?? 0) / 60);
      const pcTop = (pcDay?.items ?? []).slice(0, 3).map((x) => `${x.process} ${Math.max(1, Math.round(x.sec / 60))} 分钟`).join("、");
      const phoneDay = ov.phoneDays.find((d) => d.day === todayKey);
      const phoneTotalMin = Math.round((phoneDay?.apps.reduce((s, x) => s + x.sec, 0) ?? 0) / 60);
      const phoneTop = (phoneDay?.apps ?? []).slice(0, 3).map((x) => `${x.name} ${Math.max(1, Math.round(x.sec / 60))} 分钟`).join("、");
      const parts: string[] = [];
      if (intent.target === "pc" || intent.target === "all") {
        parts.push(pcTotalMin > 0 ? `电脑今日累计约 ${pcTotalMin} 分钟（主要：${pcTop}）` : "电脑今日暂未记到超过 1 分钟的前台用时");
      }
      if (intent.target === "phone" || intent.target === "all") {
        parts.push(phoneTotalMin > 0 ? `手机今日累计约 ${phoneTotalMin} 分钟（主要：${phoneTop}）` : "手机今日尚未上报用时数据");
      }
      return {
        handled: true,
        systemNote: `（系统：真实今日屏幕时间——${parts.join("；")}。请自然简短回复用户，严禁编造时长。）`,
      };
    }

    case "budget_query": {
      const mx = buildAutonomyMatrixView({ now });
      const c = mx.cost;
      const totalK = Math.round((c.promptTokensToday + c.completionTokensToday) / 1000);
      return {
        handled: true,
        systemNote: `（系统：今日真实花费与预算——API 调用 ${c.apiCallsToday} 次（约 ${totalK}k tokens），自动任务已花 ¥${c.questSpentYuan.toFixed(2)} / 每日预算 ¥${c.questBudgetYuan}，主动筹备已用 ${c.autoAdvanceUsed}/${c.autoAdvanceCap} 次。请照实简短告诉用户。）`,
      };
    }

    case "budget_set": {
      setQuestBudget(intent.yuan);
      return {
        handled: true,
        systemNote: `（系统：已把每日自动任务预算调整为 ¥${intent.yuan}。简短自然应一声就行。）`,
      };
    }

    case "live_answer_toggle": {
      setLiveByOwner(intent.on, "通过语音指令");
      return {
        handled: true,
        systemNote: `（系统：已${intent.on ? "开启" : "关闭"}课堂/会议实时答题模式，并同步通知控制台与手机。简短应一声就行。）`,
      };
    }

    case "session_redo": {
      const latest = sessionsView().items[0];
      if (!latest) {
        return { handled: true, systemNote: "（系统：当前还没有可重新总结的课堂或会议场次记录。如实简短告知用户。）" };
      }
      const ok = await redoSession(latest.id);
      return {
        handled: true,
        systemNote: ok
          ? `（系统：已触发重新总结最近一场「${latest.course || latest.id}」，完成后会自动刷新到课和会页。简短告诉用户已开始重新整理。）`
          : `（系统：最近一场「${latest.course || latest.id}」的原始转写全文已不在，没法重新总结。如实简短告诉用户。）`,
      };
    }

    case "session_rename": {
      const latest = sessionsView().items[0];
      if (!latest) {
        return { handled: true, systemNote: "（系统：当前没有可重命名的课堂或会议场次。如实简短告诉用户。）" };
      }
      setSessionCourse(latest.id, intent.course);
      return {
        handled: true,
        systemNote: `（系统：已把最近一场课/会重命名为「${intent.course}」，并已同步刷新列表。简短自然应一声就行。）`,
      };
    }

    case "persona_switch": {
      const { cards, activeId } = listPersonaCards();
      const target = intent.query === "default"
        ? cards.find((c) => c.id === "default")
        : cards.find((c) => c.name === intent.query || c.name.includes(intent.query) || intent.query.includes(c.name));
      if (!target) {
        const names = cards.map((c) => `「${c.name}」`).join("、");
        return {
          handled: true,
          systemNote: `（系统：没找到叫「${intent.query}」的人格卡；当前可选人格有：${names}。如实简短告诉用户。）`,
        };
      }
      if (target.id !== activeId) {
        const next = setActivePersonaCard(target.id);
        broadcast({ type: "persona_cards", payload: next });
      }
      return {
        handled: true,
        systemNote: `（系统：已切换到人格卡「${target.name}」并同步控制台。用新的人格自然应一声就行。）`,
      };
    }

    case "tts_engine_switch": {
      setTtsEngine(intent.engine);
      broadcast({ type: "tts_config", payload: ttsConfigPayload() });
      const label = intent.engine === "msedge" ? "微软在线" : intent.engine === "gptsovits" ? "本地克隆（GPT-SoVITS）" : intent.engine === "local_onnx" ? "本机离线神经语音（零网络）" : "云端克隆";
      return {
        handled: true,
        systemNote: `（系统：已将语音合成引擎切换为「${label}」并同步控制台。简短自然应一声就行。）`,
        fastAck: `好嘞，语音已经切到${label}啦~`,
      };
    }

    case "wechat_read_now": {
      if (privacyOn()) {
        return { handled: true, systemNote: "（系统：隐私模式开着，已拦截立即读取微信。简短告知用户。）" };
      }
      if (!wechatConfig().enabled) {
        return { handled: true, systemNote: "（系统：微信读取总开关当前未开启，可先在控制台「微信」页开启。如实告知用户。）" };
      }
      try {
        const r = await extractAndPoll(undefined, now, undefined, true);
        const sess = Object.keys(r.bySession).length;
        return {
          handled: true,
          systemNote: r.total > 0
            ? `（系统：已完成微信同步，新读入 ${r.total} 条消息（来自 ${sess} 个会话）。简短告诉用户即可。）`
            : "（系统：已同步检查微信，暂时没有新的未读消息。简短告诉用户即可。）",
        };
      } catch (e) {
        return {
          handled: true,
          systemNote: `（系统：微信同步失败（${e instanceof Error ? e.message : String(e)}），请确认微信解密工具已启动。如实简短告知用户。）`,
        };
      }
    }

    case "quick_notes_read": {
      if (privacyOn()) {
        return { handled: true, systemNote: "（系统：隐私模式开着，不播报手机便签内容。简短告知用户。）" };
      }
      const notes = phoneNotesReady() ? listPhoneNotes().slice(0, 6) : [];
      if (!notes.length) {
        return { handled: true, systemNote: "（系统：双端便签库里当前没有记录。简短告诉用户即可。）" };
      }
      const summary = notes.map((n, i) => `${i + 1}. ${(n.title || n.body).replace(/\s+/g, " ").slice(0, 48)}`).join("；");
      return {
        handled: true,
        systemNote: `（系统：读取到最近 ${notes.length} 条手机便签——${summary}。简短念给用户听，别编造内容。）`,
      };
    }

    case "parcel_mark_picked": {
      const ready = readyParcels(now);
      if (!ready.length) {
        return { handled: true, systemNote: "（系统：目前快递管家里没有待取的快递。简短告诉用户即可。）" };
      }
      let target = ready.length === 1 && !intent.query ? ready[0] : null;
      if (!target && intent.query) {
        const q = intent.query.toLowerCase();
        const hits = ready.filter((p) => `${p.itemSummary || ""} ${p.carrier || ""} ${p.station || ""} ${p.pickupCode || ""} ${p.trackingNo || ""}`.toLowerCase().includes(q));
        if (hits.length === 1) target = hits[0];
        else if (hits.length > 1) {
          const list = hits.slice(0, 3).map((p) => `${p.itemSummary || p.carrier || "包裹"}(取件码 ${p.pickupCode || "无"})`).join("、");
          return { handled: true, systemNote: `（系统：匹配到多个待取快递：${list}，暂未核销，请问用户是哪一个。）` };
        }
      }
      if (!target) {
        const list = ready.slice(0, 4).map((p) => `${p.itemSummary || p.carrier || "包裹"}(取件码 ${p.pickupCode || "无"})`).join("、");
        return { handled: true, systemNote: `（系统：当前有 ${ready.length} 个待取快递（${list}），没确定是哪一个，请简短问用户要核销哪一件。）` };
      }
      markParcelPickedUp(target.id, now);
      return {
        handled: true,
        systemNote: `（系统：已将快递「${target.itemSummary || target.carrier || target.pickupCode || target.id}」标为已取并同步快递管家。简短自然应一声就行。）`,
      };
    }

    case "rule_list": {
      const rules = listRules(20);
      if (!rules.length) {
        return { handled: true, systemNote: "（系统：规则库目前是空的，还没有记下任何长期或短期规则。简短告诉用户即可。）" };
      }
      const list = rules.slice(0, 8).map((r) => `[${r.scope === "short" ? "短期" : "长期"}] ${r.topic}：${r.content.slice(0, 36)}`).join("；");
      return {
        handled: true,
        systemNote: `（系统：当前规则库共有 ${rules.length} 条——${list}。简短总结给用户听即可。）`,
      };
    }

    case "rule_add": {
      const topic = intent.content.slice(0, 14);
      const saved = addOrUpdateRule(topic, intent.content, "voice", { scope: intent.scope });
      if (!saved) {
        return { handled: true, systemNote: "（系统：这条规则暂时未能保存进规则库。如实简短告知用户即可。）" };
      }
      broadcastRules();
      return {
        handled: true,
        systemNote: `（系统：已记入${saved.scope === "short" ? "短期规则（24h有效）" : "长期规则"}：「${saved.content}」，并已同步刷新规则库。简短自然应一声就行。）`,
      };
    }

    case "rule_delete": {
      const rules = listRules(50);
      const q = intent.query.toLowerCase();
      const hits = rules.filter((r) => `${r.topic} ${r.content}`.toLowerCase().includes(q));
      if (!hits.length) {
        return { handled: true, systemNote: `（系统：规则库里没有找到关于「${intent.query}」的规则。如实简短告知用户。）` };
      }
      if (hits.length > 1) {
        const list = hits.slice(0, 3).map((r) => `「${r.topic}：${r.content.slice(0, 24)}」`).join("、");
        return { handled: true, systemNote: `（系统：匹配到多条规则：${list}，为防误删暂未删除，请问用户要删哪一条。）` };
      }
      removeRule(hits[0].id);
      broadcastRules();
      return {
        handled: true,
        systemNote: `（系统：已删除规则「${hits[0].topic}：${hits[0].content.slice(0, 36)}」并同步控制台。简短应一声就行。）`,
      };
    }

    case "pc_volume": {
      const r = await adjustWindowsMasterVolume({ op: intent.op, value: intent.value });
      return {
        handled: true,
        systemNote: r.ok
          ? `（系统：已通过本机音频接口即时完成操作——${r.detail}。直接用一两句轻松自然的话告诉用户结果，绝不要说“调不了”或派任务。）`
          : `（系统：尝试本机调节系统音量失败（${r.detail}），请如实简短告知用户。）`,
        fastAck: r.ok ? `好嘞，${r.detail}。` : `刚刚没调成，${r.detail}。`,
      };
    }

    case "pc_brightness": {
      const r = await adjustWindowsBrightness({ op: intent.op, value: intent.value });
      return {
        handled: true,
        systemNote: r.ok
          ? `（系统：已通过本机显示接口即时完成操作——${r.detail}。用极简自然的一句话告诉用户结果，绝不要说“调不了”或派任务。）`
          : `（系统：尝试调节本机屏幕亮度未生效（${r.detail}），如实简短告知用户。）`,
        fastAck: r.ok ? `好嘞，${r.detail}。` : `${r.detail}。`,
      };
    }

    case "pc_media": {
      const r = await runPcDeckAction(intent.action);
      return {
        handled: true,
        systemNote: r.ok
          ? `（系统：已即时执行本机操作——${r.message}。简短自然应一声就行。）`
          : `（系统：执行本机操作失败（${r.message}），如实简短告知用户。）`,
        fastAck: r.ok ? `${r.message}~` : `${r.message}。`,
      };
    }

    case "pc_window": {
      const r = await controlWindowsWindow({
        action: intent.action,
        target: intent.target,
        fallbackForeground: intent.fallbackForeground,
      });
      return {
        handled: true,
        systemNote: r.ok
          ? `（系统：已通过本机窗口接口即时完成——${r.detail}。简短自然应一声就行。）`
          : `（系统：窗口操作未命中（${r.detail}），如实简短告诉用户。）`,
        fastAck: r.ok ? `好嘞，${r.detail}。` : `${r.detail}。`,
      };
    }

    case "pc_open": {
      if (intent.target.kind === "app" && process.platform === "win32") {
        const focused = await controlWindowsWindow({ action: "focus", target: intent.target.name }).catch(() => null);
        if (focused?.ok) {
          return {
            handled: true,
            systemNote: `（系统：应用「${intent.target.name}」已在运行，已通过本机窗口接口瞬间切到前台——${focused.detail}。简短自然应一声“切过来啦~”即可。）`,
            fastAck: `把「${intent.target.name}」切出来啦~`,
          };
        }
      }
      const r = launchOpenTargetFast(intent.target);
      return {
        handled: true,
        systemNote: r.ok
          ? `（系统：已通过本机白名单接口即时打开——${r.detail}。简短自然应一声“打开啦~”即可。）`
          : `（系统：打开「${intent.target.name}」失败（${r.detail}），如实简短告知用户。）`,
        fastAck: r.ok ? `打开「${intent.target.name}」啦~` : `${r.detail}。`,
      };
    }

    case "skydive_fast_gui": {
      const r = await dispatchMiniSkydiveFastGui({
        goal: intent.goal,
        contextHint: execOpts?.activeWindowHint,
        mode: intent.mode,
        targetOverride: intent.target,
        onStep: execOpts?.onFastGuiStep,
        onDone: execOpts?.onFastGuiDone,
      });
      const okAck = intent.mode === "show"
        ? "好，我给你标出来~"
        : intent.target === "phone"
          ? "好，我切手机帮你点~"
          : buildMiniSkydiveVoiceAck(now);
      return {
        handled: true,
        systemNote: r.ok
          ? `（系统：已通过 MiniSkydive 直连快车道开始${intent.mode === "show" ? "在屏幕上画框指引" : intent.target === "phone" ? "操控手机屏幕" : "操作电脑"}——${r.note}。只用 2-5 个字极简应一声（如「好~」「点啦」「行，我来」），绝不要重复背诵「喊停随时可以停」，也别编造已经点完的结果。）`
          : `（系统：MiniSkydive 直连快车道暂未就绪（${r.note}）。如实简短告诉用户原因，绝不假装正在操作。）`,
        fastAck: r.ok
          ? okAck
          : `视觉操控暂时没就绪：${r.note}。`,
      };
    }
  }
}
