import type { DesktopAnchor, DesktopCommandPayload } from "../shared/protocol";
import { checkMetaRefusal } from "./goals/metaAutonomy";
import { isHypotheticalOrNarrativeCommand } from "./systemHotwords";
import type { AmbientModeOverride } from "./voice/ambientPolicy";
import type { InterruptFeedbackStyle } from "./voice/interruptPolicy";
import { SCREEN_UI_ELEMENT_GUARD_RE, WINDOWS_SYSTEM_TOOL_GUARD_RE } from "./voice/intentArbitrator";
import { parsePlaceCorrectionIntent, PLACE_CATEGORY_LABEL, type PlaceCategory } from "./whereSemantic";

export type AdminTabKey =
  | "todo" | "inbox" | "reports" | "sessions" | "desk" | "life_xr" | "screen"
  | "events" | "smarthome" | "memory" | "people" | "shape"
  | "voice" | "vision" | "files" | "phone" | "watch" | "wechat" | "integrations"
  | "work" | "settings" | "status" | "chat" | "observed" | "recordings";

export type VoiceControlIntent =
  | { kind: "privacy"; on: boolean; safety: boolean; label: string }
  | { kind: "open_admin"; tab?: AdminTabKey; safety: true; label: string }
  | { kind: "mute"; on: boolean; safety: boolean; label: string }
  | { kind: "listen"; on: boolean; safety: boolean; label: string }
  | { kind: "owner_only"; on: boolean; safety: boolean; label: string }
  | { kind: "banter"; mode: "off" | "quiet" | "normal" | "chatty"; safety: boolean; label: string }
  | { kind: "camera_auto"; on: boolean; safety: boolean; label: string }
  | { kind: "ambient_camera"; on: boolean; safety: boolean; label: string }
  | { kind: "air_gesture"; on: boolean; mode?: "full" | "hud"; safety: boolean; label: string }
  | { kind: "desktop_guide"; action: "start" | "assist" | "resume" | "pause" | "stop" | "execute_step"; goal?: string; safety: boolean; label: string }
  | { kind: "caption"; on: boolean; safety: false; label: string }
  | { kind: "docked"; on: boolean; side?: "left" | "right"; safety: boolean; label: string }
  | { kind: "always_on_top"; on: boolean; safety: false; label: string }
  | { kind: "move_anchor"; anchor: DesktopAnchor; safety: false; label: string }
  | { kind: "move_delta"; dx: number; dy: number; safety: false; label: string }
  | { kind: "restore_position"; safety: true; label: string }
  | { kind: "resize"; mode: "bigger" | "smaller" | "sm" | "md" | "lg" | "reset"; safety: false; label: string }
  | { kind: "crop"; level: "full" | "half" | "head"; safety: false; label: string }
  | { kind: "meta_toggle"; on: boolean; safety: boolean; label: string }
  | { kind: "meta_calm_restore"; restoreLight: boolean; restorePosition: boolean; safety: true; label: string }
  | { kind: "place_label"; placeLabel: string; category: PlaceCategory; safety: true; label: string }
  | { kind: "ambient_mode"; mode: AmbientModeOverride; safety: true; label: string }
  | { kind: "interrupt_style"; style: InterruptFeedbackStyle; safety: true; label: string };

const ABOUT_OTHER_RE = /(?:微信|手机|电脑系统|浏览器|游戏|视频|别人|他|她|室友|同学).{0,6}(?:隐私模式|静音|控制台|窗口)/;

const TAB_RULES: Array<[RegExp, AdminTabKey, string]> = [
  [/(?:复盘|周报|月报|年报|日报|报告页)/, "reports", "复盘报告页"],
  [/(?:课表|课程表|课和会|课堂记录)/, "sessions", "课表与课和会页"],
  [/(?:副屏|桌搭屏|扩展屏)/, "desk", "桌面副屏页"],
  [/(?:游戏队友|虚拟生活|星露谷|陪玩|具身)/, "life_xr", "虚拟生活与游戏队友页"],
  [/(?:收件箱|待你处理)/, "inbox", "待你处理收件箱"],
  [/(?:屏幕时间|用时统计)/, "screen", "屏幕时间页"],
  [/(?:智能家居|家居|设备页|灯控)/, "smarthome", "智能家居页"],
  [/(?:待办|任务清单|清单)/, "todo", "待办页"],
  [/(?:事件|事件卡|事件线)/, "events", "事件页"],
  [/(?:记忆|画像|日记|回忆星空|星空)/, "memory", "记忆与星空页"],
  [/(?:人物|联系人|朋友|关系图|星图|资料卡)/, "people", "人物与星图页"],
  [/(?:形象|外观|模型|皮肤)/, "shape", "形象页"],
  [/(?:语音|声纹|音色)/, "voice", "语音页"],
  [/(?:视觉|摄像头|拍照|眼镜|隔空手势|手势操控)/, "vision", "视觉与手势页"],
  [/(?:文件|磁盘|文档)/, "files", "文件页"],
  [/(?:手机|便签|手机通知|办公通知|企微通知|QQ通知|通知设置)/i, "phone", "手机与通知页"],
  [/(?:手表)/, "watch", "手表页"],
  [/(?:微信)/, "wechat", "微信页"],
  [/(?:邮箱|qq邮箱|gmail|邮件设置|日历同步|rana|收藏库|扩展|插件|mcp)/i, "integrations", "邮箱与外部扩展页"],
  [/(?:干活|帮办|技能)/, "work", "干活页"],
  [/(?:状态|运行|日志)/, "status", "状态页"],
  [/(?:设置|模型路由|路由|开机动画|开机演出|模块中心)/i, "settings", "模型与设置页"],
];

export function parseVoiceControlIntent(raw: string): VoiceControlIntent | null {
  const t = String(raw || "").trim();
  if (!t || t.length > 48 || ABOUT_OTHER_RE.test(t) || isHypotheticalOrNarrativeCommand(t)) return null;

  if (/(?:开启|打开|进入|切到|启动|进一下)隐私模式|(?:别录了|先别录|进隐私|开隐私)/.test(t) && !/(?:关|退出|取消|解除)/.test(t)) {
    return { kind: "privacy", on: true, safety: true, label: "开启隐私模式" };
  }
  if (/(?:关闭|关掉|退出|解除|取消)隐私模式|(?:关隐私|退隐私)/.test(t)) {
    return { kind: "privacy", on: false, safety: true, label: "关闭隐私模式" };
  }

  if (/(?:进入|切到|切换到|开启|打开)(?:一下)?(?:办公|上课|图书馆|工位)?(?:安静|极静|办公静音|勿扰)(?:模式)?|(?:现在)?(?:在办公|在公司|在图书馆|在上课)(?:了)?(?:安静点|别乱插嘴|别插嘴)/.test(t)) {
    return { kind: "ambient_mode", mode: "quiet_office", safety: true, label: "切换到办公/上课极静档（仅直呼名字响应）" };
  }
  if (/(?:进入|切到|切换到|开启|打开)(?:一下)?(?:多人|朋友在场|聚会|社交克制)(?:模式)?|(?:有朋友来|身边有人)(?:了)?(?:别乱插嘴|克制点)?/.test(t)) {
    return { kind: "ambient_mode", mode: "social", safety: true, label: "切换到多人在场克制档" };
  }
  if (/(?:退出|取消|关闭)(?:办公|安静|极静|多人|社交)(?:静音)?模式|(?:恢复|切回)(?:自动|正常)(?:一直听|模式)/.test(t)) {
    return { kind: "ambient_mode", mode: "auto", safety: true, label: "恢复一直听三境自动感应模式" };
  }

  if (/(?:打断(?:你)?(?:的时候|时)?(?:安静|静默|别冒泡|别出气泡|直接让话|安静让话)|(?:切到|切换|改成|设为)?极简打断)/.test(t)) {
    return { kind: "interrupt_style", style: "minimal", safety: true, label: "打断反馈设为极简静默让话" };
  }
  if (/(?:打断(?:你)?(?:的时候|时)?(?:活泼|热闹|给个反应|活泼回应)|(?:切到|切换|改成|设为)?活泼打断)/.test(t)) {
    return { kind: "interrupt_style", style: "lively", safety: true, label: "打断反馈设为活泼即时回应" };
  }
  if (/(?:打断(?:你)?(?:的时候|时)?(?:温柔|柔和|轻声|正常|默认)|(?:切到|切换|改成|设为)?(?:温柔|默认)打断)/.test(t)) {
    return { kind: "interrupt_style", style: "gentle", safety: true, label: "打断反馈设为温柔点头确认" };
  }

  if (/(?:别闹了|老实点|别乱动|乖乖待着|消停会儿|消停一下)/.test(t) && !/(?:他|她|猫|狗|娃|孩子|你们|哥们|兄弟)/.test(t)) {
    return { kind: "meta_calm_restore", restoreLight: true, restorePosition: true, safety: true, label: "收敛 Meta 并恢复原状" };
  }
  if (/(?:恢复|还原|变回)(?:刚才的|原来的|之前的)?(?:灯|灯光|亮度|色温)|(?:灯|灯光)(?:恢复|变回去|还原)/.test(t)) {
    return { kind: "meta_calm_restore", restoreLight: true, restorePosition: false, safety: true, label: "恢复被 Meta 调过的灯光" };
  }
  if (/(?:回到原位|归位|回原位|回原来的位置|站回原处|滚回原位)/.test(t)) {
    return { kind: "restore_position", safety: true, label: "回到原来的位置" };
  }

  if (/(?:开启|打开|启动)(?:一下)?\s*(?:meta|梅塔|随心)(?:模式)?|你可以随心一点|随你自己心意/.test(t.toLowerCase()) && !/(?:关|停)/.test(t)) {
    return { kind: "meta_toggle", on: true, safety: false, label: "开启 Meta 随心模式" };
  }
  if (/(?:关闭|关掉|停止|退出)\s*(?:meta|梅塔|随心)(?:模式)?/.test(t.toLowerCase())) {
    return { kind: "meta_toggle", on: false, safety: true, label: "关闭 Meta 随心模式" };
  }

  const isConditionalConsoleRule =
    /(?:没有|没|未|不)(?:打开|开)(?:网页)?(?:控制台|管理台)|(?:如果|只要|每当|每次|以后|的时候|就(?:进入|切到|切换|自动|熄屏|息屏|暗屏|黑屏|亮屏|显示|关闭|关掉)|规则|场景|自动化)/.test(t);
  const isWindowsSystemTool = WINDOWS_SYSTEM_TOOL_GUARD_RE.test(t) && !/(?:控制台|管理台|桌宠|partita)/i.test(t);
  if (!isConditionalConsoleRule && !isWindowsSystemTool) {
    if (/(?:打开|开一下|进一下|跳到|给我开|看看)(?:一下)?(?:回忆星空|星空记忆|人物关系图|人物星图|复盘报告页|我的资料卡|资料卡二维码|课表页|桌面副屏页|收件箱页)/.test(t)) {
      const tab: AdminTabKey = /人物|关系图|星图|资料卡/.test(t)
        ? "people"
        : /复盘|报告/.test(t)
          ? "reports"
          : /课表/.test(t)
            ? "sessions"
            : /副屏/.test(t)
              ? "desk"
              : /收件箱/.test(t)
                ? "inbox"
                : "memory";
      const label = tab === "people"
        ? (/资料卡/.test(t) ? "打开人物与个人资料卡" : "打开人物关系图")
        : tab === "reports"
          ? "打开复盘报告页"
          : tab === "sessions"
            ? "打开课表与课和会页"
            : tab === "desk"
              ? "打开桌面副屏页"
              : tab === "inbox"
                ? "打开待你处理收件箱"
                : "打开回忆星空";
      return { kind: "open_admin", tab, safety: true, label };
    }
    if (/(?:打开|开一下|进一下|跳到|给我开)(?:一下)?(?:网页)?(?:控制台|管理台|后台|设置面板|设置页)/.test(t)) {
      let tab: AdminTabKey | undefined;
      let tabLabel = "";
      for (const [re, key, name] of TAB_RULES) {
        if (re.test(t)) { tab = key; tabLabel = name; break; }
      }
      return { kind: "open_admin", tab, safety: true, label: tabLabel ? `打开控制台·${tabLabel}` : "打开控制台" };
    }
  }

  if (/(?:静音|闭嘴只打字|别出声|先别说话了|别说话只出字|关掉声音|关声音|关语音播报)/.test(t) && !/(?:取消|解除|恢复|开)/.test(t)) {
    return { kind: "mute", on: true, safety: true, label: "开启静音（仅无声气泡）" };
  }
  if (/(?:取消静音|解除静音|恢复声音|恢复出声|可以出声了|打开声音|开语音播报)/.test(t)) {
    return { kind: "mute", on: false, safety: true, label: "取消静音恢复出声" };
  }

  if (/(?:关闭|关掉|暂停|停止)一直听|别一直听(?:我说话)?了/.test(t)) {
    return { kind: "listen", on: false, safety: true, label: "暂停一直听" };
  }
  if (/(?:开启|打开|恢复|启动)一直听/.test(t)) {
    return { kind: "listen", on: true, safety: true, label: "开启一直听" };
  }

  if (/(?:开启|打开)只听我/.test(t)) return { kind: "owner_only", on: true, safety: true, label: "开启只听我模式" };
  if (/(?:关闭|关掉|取消)只听我/.test(t)) return { kind: "owner_only", on: false, safety: true, label: "关闭只听我模式" };

  if (/(?:关闭|关掉|停掉|别再)随身吐槽|别随身吐槽了/.test(t)) {
    return { kind: "banter", mode: "off", safety: true, label: "关闭随身吐槽" };
  }
  if (/(?:随身)?吐槽.{0,4}(?:少一点|安静点|克制点|低一点)/.test(t)) {
    return { kind: "banter", mode: "quiet", safety: false, label: "随身吐槽调安静" };
  }
  if (/(?:随身)?吐槽.{0,4}(?:活跃点|多一点|话痨点|高一点)/.test(t)) {
    return { kind: "banter", mode: "chatty", safety: false, label: "随身吐槽调活跃" };
  }
  if (/(?:开启|打开|恢复)随身吐槽/.test(t)) {
    return { kind: "banter", mode: "normal", safety: false, label: "开启随身吐槽" };
  }

  if (/(?:关闭|关掉|暂停|停止)(?:常驻|桌前|后台|无感)?(?:视觉|摄像头预演|眼镜预演)/.test(t)) {
    return { kind: "ambient_camera", on: false, safety: true, label: "关闭常驻桌前视觉" };
  }
  if (/(?:开启|打开|恢复|启动)(?:常驻|桌前|后台|无感)(?:视觉|摄像头预演|眼镜预演)/.test(t)) {
    return { kind: "ambient_camera", on: true, safety: false, label: "开启常驻桌前视觉" };
  }
  if (/(?:关闭|关掉|暂停|别再?)(?:自动|自主)?拍照|别自动看摄像头了/.test(t)) {
    return { kind: "camera_auto", on: false, safety: true, label: "关闭自主拍照" };
  }
  if (/(?:开启|打开|恢复)(?:自动|自主)拍照/.test(t)) {
    return { kind: "camera_auto", on: true, safety: false, label: "开启自主拍照" };
  }

  if (/(?:关闭|关掉|暂停|停止|退出|取消)(?:一下)?(?:隔空手势|隔空遥控|隔空鼠标|隔空操控|隔空操作|手势遥控|手势操控|手势控制)(?:模式)?|别用(?:隔空)?(?:手势|遥控)(?:了|操控|控制)?/.test(t)) {
    return { kind: "air_gesture", on: false, safety: true, label: "关闭隔空手势操控" };
  }
  if (/(?:开启|打开|启动|切到|切换到|进入|只开)(?:一下)?(?:隔空)?手势(?:骨架)?预览(?:模式)?/.test(t)) {
    return { kind: "air_gesture", on: true, mode: "hud", safety: false, label: "开启隔空手势预览（不动鼠标）" };
  }
  if (/(?:开启|打开|启动|进入|切到|打开一下|开一下)(?:一下)?(?:隔空手势|隔空遥控|隔空鼠标|隔空操控|隔空操作|手势遥控|手势操控|手势控制)(?:模式)?|用(?:隔空)?手势(?:遥控|操控|控制)电脑/.test(t)) {
    return { kind: "air_gesture", on: true, mode: "full", safety: false, label: "开启隔空手势操控电脑" };
  }

  if (/(?:退出|结束|关闭|关掉|停止|取消)(?:一下)?(?:桌面)?(?:视觉)?(?:标注|引导|伴随操作|代点)|不用(?:再)?(?:标注|指|帮我点)了|别(?:标注|指)了/.test(t)) {
    return { kind: "desktop_guide", action: "stop", safety: true, label: "结束桌面标注引导并清空临时记录" };
  }
  if (/(?:继续|接着|恢复)(?:让桌宠|帮我|给我)?(?:桌面)?(?:视觉)?(?:标注|引导|指)|(?:重新|继续)接管(?:桌面)?(?:标注|引导)|你可以继续(?:标注|指|接管)了?/.test(t)) {
    return { kind: "desktop_guide", action: "resume", goal: t, safety: false, label: "恢复桌宠桌面标注接管" };
  }
  if (/(?:暂停|先停一下)(?:桌面)?(?:视觉)?(?:标注|引导)|(?:标注)?先我自己来/.test(t)) {
    return { kind: "desktop_guide", action: "pause", safety: true, label: "暂停桌面标注（由你接管）" };
  }
  if (/^(?:帮我|替我|代我)?点(?:一下)?(?:这步|这一步|这个标出来的|当前标注|刚才标出来的)$|^代点(?:这步|这一步)?$/.test(t)) {
    return { kind: "desktop_guide", action: "execute_step", goal: t, safety: false, label: "安全代点当前标注目标" };
  }
  if (/(?:开启|打开|启动)(?:一下)?(?:桌面)?(?:伴随操作|伴随点击|代点)(?:模式)?|(?:帮我|替我)(?:在屏幕上|屏幕上)(?:点|点击|操作)(?:一下)?.{1,24}/.test(t)) {
    return { kind: "desktop_guide", action: "assist", goal: t, safety: false, label: "开启桌面伴随标注并安全代点" };
  }
  if (/(?:开启|打开|启动)(?:一下)?(?:桌面)?(?:视觉)?(?:标注|引导)(?:模式)?|(?:帮我|给我)?(?:在屏幕上|屏幕上)?(?:标注|指给我看)(?:一下)?(?:怎么|哪|这个|这个按钮)?/.test(t)) {
    return { kind: "desktop_guide", action: "start", goal: t, safety: false, label: "开启桌面视觉标注引导" };
  }

  if (!SCREEN_UI_ELEMENT_GUARD_RE.test(t)) {
    const anchorPairs: Array<[RegExp, DesktopAnchor, string]> = [
      [/(?:移到|挪到|你去|站到|放到|靠到|飞到|呆在|待在)(?:屏幕)?左上角/, "top_left", "移到屏幕左上角"],
      [/(?:移到|挪到|你去|站到|放到|靠到|飞到|呆在|待在)(?:屏幕)?右上角/, "top_right", "移到屏幕右上角"],
      [/(?:移到|挪到|你去|站到|放到|靠到|飞到|呆在|待在)(?:屏幕)?左下角/, "bottom_left", "移到屏幕左下角"],
      [/(?:移到|挪到|你去|站到|放到|靠到|飞到|呆在|待在)(?:屏幕)?右下角/, "bottom_right", "移到屏幕右下角"],
      [/(?:移到|挪到|你去|靠到|站到|放到)(?:屏幕)?(?:最)?左边/, "left", "移到屏幕左边"],
      [/(?:移到|挪到|你去|靠到|站到|放到)(?:屏幕)?(?:最)?右边/, "right", "移到屏幕右边"],
      [/(?:移到|挪到|你去|靠到|站到|放到)(?:屏幕)?(?:最)?(?:上边|顶部|上面)/, "top", "移到屏幕顶部"],
      [/(?:移到|挪到|你去|靠到|站到|放到)(?:屏幕)?(?:最)?(?:下边|底部|下面)/, "bottom", "移到屏幕底部"],
      [/(?:移到|挪到|你去|站到|放到)(?:屏幕)?(?:正)?中间/, "center", "移到屏幕中间"],
    ];
    for (const [re, anchor, label] of anchorPairs) {
      if (re.test(t)) return { kind: "move_anchor", anchor, safety: false, label };
    }
  }
  const STEP = 140;
  if (/(?:往|向)左(?:边)?(?:移|挪|靠|走)/.test(t)) return { kind: "move_delta", dx: -STEP, dy: 0, safety: false, label: "往左挪一点" };
  if (/(?:往|向)右(?:边)?(?:移|挪|靠|走)/.test(t)) return { kind: "move_delta", dx: STEP, dy: 0, safety: false, label: "往右挪一点" };
  if (/(?:往|向)上(?:边)?(?:移|挪|靠|走)/.test(t)) return { kind: "move_delta", dx: 0, dy: -STEP, safety: false, label: "往上挪一点" };
  if (/(?:往|向)下(?:边)?(?:移|挪|靠|走)/.test(t)) return { kind: "move_delta", dx: 0, dy: STEP, safety: false, label: "往下挪一点" };

  if (/(?:变大|放大|调大)一?[点些]|(?:窗口|你)太小了/.test(t)) return { kind: "resize", mode: "bigger", safety: false, label: "窗口调大一点" };
  if (/(?:变小|缩小|调小)一?[点些]|(?:窗口|你)太大了|有点挡屏/.test(t)) return { kind: "resize", mode: "smaller", safety: false, label: "窗口调小一点" };
  if (/恢复默认(?:大小|尺寸)|窗口恢复默认/.test(t)) return { kind: "resize", mode: "reset", safety: false, label: "恢复默认窗口大小" };
  if (/切(?:成|到)?全身|露全身/.test(t)) return { kind: "crop", level: "full", safety: false, label: "切到全身显示" };
  if (/切(?:成|到)?半身|露半身/.test(t)) return { kind: "crop", level: "half", safety: false, label: "切到半身显示" };
  if (/切(?:成|到)?大头|只露头/.test(t)) return { kind: "crop", level: "head", safety: false, label: "切到头肩显示" };

  if (/(?:先)?(?:藏起来|躲起来|贴边收起|收起来|别挡着)/.test(t)) return { kind: "docked", on: true, safety: true, label: "贴边收起" };
  if (/(?:出来吧|别藏了|展开窗口|取消贴边)/.test(t)) return { kind: "docked", on: false, safety: false, label: "从屏幕边缘展开" };
  if (/(?:隐藏|关掉)名字栏/.test(t)) return { kind: "caption", on: false, safety: false, label: "隐藏名字与相识天数" };
  if (/(?:显示|打开)名字栏/.test(t)) return { kind: "caption", on: true, safety: false, label: "显示名字与相识天数" };
  if (/(?:取消|关掉)置顶/.test(t)) return { kind: "always_on_top", on: false, safety: false, label: "取消窗口置顶" };
  if (/(?:开启|打开|恢复)置顶/.test(t)) return { kind: "always_on_top", on: true, safety: false, label: "开启窗口置顶" };

  const placeFix = parsePlaceCorrectionIntent(t);
  if (placeFix) {
    return {
      kind: "place_label",
      placeLabel: placeFix.label,
      category: placeFix.category,
      safety: true,
      label: `把当前位置标为「${placeFix.label}」（${PLACE_CATEGORY_LABEL[placeFix.category]}）`,
    };
  }

  return null;
}

export interface VoiceControlDeps {
  isOwnerConfirmed: boolean;
  privacyOn: boolean;
  othersPresent: boolean;
  inMeetingOrClass: boolean;
  setPrivacy: (on: boolean) => void;
  setBanterMode: (mode: "off" | "quiet" | "normal" | "chatty") => void;
  setCameraAuto: (on: boolean) => void;
  setAmbientCamera?: (on: boolean) => void;
  setAirGesture?: (on: boolean, mode?: "full" | "hud") => { ok: boolean; detail: string };
  desktopGuideAction?: (action: "start" | "assist" | "resume" | "pause" | "stop" | "execute_step", goal?: string) => Promise<{ ok: boolean; detail: string }>;
  labelCurrentPlace?: (label: string, category: PlaceCategory) => string;
  setAmbientMode?: (mode: AmbientModeOverride) => string;
  setInterruptStyle?: (style: InterruptFeedbackStyle) => string;
  setMetaEnabled: (on: boolean) => void;
  calmMetaAndRestore: (opts: { restoreLight: boolean; restorePosition: boolean }) => Promise<string>;
  clearMetaPosFlag: () => void;
  sendDesktopCommand: (cmd: DesktopCommandPayload) => void;
  now?: number;
  rng?: () => number;
}

export interface VoiceControlResult {
  handled: boolean;
  refused?: boolean;
  systemNote: string;
  fastAck?: string;
}

export async function executeVoiceControlIntent(
  intent: VoiceControlIntent,
  deps: VoiceControlDeps,
): Promise<VoiceControlResult> {
  if (!deps.isOwnerConfirmed) {
    return {
      handled: true,
      refused: true,
      systemNote: `（系统：检测到「${intent.label}」控制指令，但当前说话人未确认为本人，已安全拦截未执行。）`,
    };
  }

  const cmdKey = `${intent.kind}:${"anchor" in intent ? intent.anchor : "mode" in intent ? intent.mode : "on" in intent ? String(intent.on) : "default"}`;
  const refusal = checkMetaRefusal({
    cmdKey,
    cmdLabel: intent.label,
    isSafetyOrStop: intent.safety,
    privacyOn: deps.privacyOn,
    othersPresent: deps.othersPresent,
    inMeetingOrClass: deps.inMeetingOrClass,
    now: deps.now,
    rng: deps.rng,
  });

  if (refusal.decision === "refuse") {
    return { handled: true, refused: true, systemNote: refusal.systemNote };
  }

  let doneDetail = "";
  switch (intent.kind) {
    case "privacy":
      deps.setPrivacy(intent.on);
      doneDetail = intent.on
        ? "隐私模式已立刻开启，录屏、摄像头与上云链路已全部停住"
        : "隐私模式已关闭，正常感知与云端能力已恢复";
      break;
    case "open_admin":
      deps.sendDesktopCommand({ action: "open_admin", tab: intent.tab });
      doneDetail = `已为你打开${intent.label.replace(/^打开/, "")}`;
      break;
    case "mute":
      deps.sendDesktopCommand({ action: "set_mute", on: intent.on });
      doneDetail = intent.on ? "已切为静音模式（接下来只出气泡文字，不出声）" : "已取消静音，恢复语音播报";
      break;
    case "listen":
      deps.sendDesktopCommand({ action: "set_listen", on: intent.on });
      doneDetail = intent.on ? "已开启一直听" : "已暂停一直听";
      break;
    case "owner_only":
      deps.sendDesktopCommand({ action: "set_owner_only", on: intent.on });
      doneDetail = intent.on ? "已开启只听我模式" : "已关闭只听我模式";
      break;
    case "banter":
      deps.setBanterMode(intent.mode);
      doneDetail = `随身吐槽已调整为「${intent.label}」（蓝牙耳机防外放规则始终生效）`;
      break;
    case "camera_auto":
      deps.setCameraAuto(intent.on);
      doneDetail = intent.on ? "已开启自主拍照观察" : "已关闭自主拍照（仅手动拍时才动镜头）";
      break;
    case "ambient_camera":
      deps.setAmbientCamera?.(intent.on);
      doneDetail = intent.on
        ? "已开启常驻桌前视觉（关控制台与重启后都会自动保持）"
        : "已关闭常驻桌前视觉并释放摄像头";
      break;
    case "air_gesture": {
      if (deps.setAirGesture) {
        const res = deps.setAirGesture(intent.on, intent.mode);
        doneDetail = res.detail;
      } else {
        doneDetail = intent.on
          ? (intent.mode === "hud" ? "已开启隔空手势预览模式（不接管鼠标）" : "已开启隔空手势操控电脑模式")
          : "已关闭隔空手势并释放摄像头";
      }
      break;
    }
    case "desktop_guide": {
      if (deps.desktopGuideAction) {
        const res = await deps.desktopGuideAction(intent.action, intent.goal);
        doneDetail = res.detail;
      } else {
        doneDetail = intent.label;
      }
      break;
    }
    case "caption":
      deps.sendDesktopCommand({ action: "set_caption", on: intent.on });
      doneDetail = intent.label;
      break;
    case "docked":
      deps.sendDesktopCommand({ action: "set_docked", on: intent.on, side: intent.side });
      doneDetail = intent.on ? "已贴边收起，想叫我出来随时喊一声" : "已从屏幕边缘展开";
      break;
    case "always_on_top":
      deps.sendDesktopCommand({ action: "set_always_on_top", on: intent.on });
      doneDetail = intent.label;
      break;
    case "move_anchor":
      deps.sendDesktopCommand({ action: "move_anchor", anchor: intent.anchor });
      doneDetail = `已${intent.label}`;
      break;
    case "move_delta":
      deps.sendDesktopCommand({ action: "move_delta", dx: intent.dx, dy: intent.dy });
      doneDetail = `已${intent.label}`;
      break;
    case "restore_position":
      deps.clearMetaPosFlag();
      deps.sendDesktopCommand({ action: "restore_position" });
      doneDetail = "已回到原来的位置";
      break;
    case "resize":
      deps.sendDesktopCommand({ action: "resize", mode: intent.mode });
      doneDetail = `已${intent.label}`;
      break;
    case "crop":
      deps.sendDesktopCommand({ action: "crop", level: intent.level });
      doneDetail = `已${intent.label}`;
      break;
    case "meta_toggle":
      deps.setMetaEnabled(intent.on);
      doneDetail = intent.on
        ? "已开启 Meta 随心模式（中度：我会按心情在安全空闲时做点小举动，每次都会明确提醒你，绝不伤害、不闯祸、不让你社死）"
        : "已关闭 Meta 随心模式，回到乖乖听令状态";
      break;
    case "meta_calm_restore":
      doneDetail = await deps.calmMetaAndRestore({
        restoreLight: intent.restoreLight,
        restorePosition: intent.restorePosition,
      });
      break;
    case "place_label":
      doneDetail = deps.labelCurrentPlace
        ? deps.labelCurrentPlace(intent.placeLabel, intent.category)
        : `已记下当前位置为「${intent.placeLabel}」`;
      break;
    case "ambient_mode":
      doneDetail = deps.setAmbientMode
        ? deps.setAmbientMode(intent.mode)
        : intent.label;
      break;
    case "interrupt_style":
      doneDetail = deps.setInterruptStyle
        ? deps.setInterruptStyle(intent.style)
        : intent.label;
      break;
  }

  const reluctant = refusal.decision === "comply_reluctant" ? `\n${refusal.systemNote}` : "";
  const fastAck = refusal.decision === "comply_reluctant"
    ? undefined
    : `好呀，${doneDetail}。`;
  return {
    handled: true,
    systemNote: `（系统：已经办好了——${doneDetail}。这件事已真实执行完成，直接自然告诉用户一声就行，别说「这就去」。）${reluctant}`,
    ...(fastAck ? { fastAck } : {}),
  };
}
