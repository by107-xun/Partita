export type LiveGuideVoiceIntent =
  | { kind: "emergency_stop"; label: string }
  | { kind: "confirm"; approve: boolean; label: string }
  | { kind: "redirect"; instruction: string; preferVisual: boolean; label: string };

const EMERGENCY_STOP_RE = /^(?:停|停下|停一下|先停|别动|不要动|住手|别点了|不要点了|停止点击|停止操作|取消操作|退出标注|退出引导|停止引导)[!！。.~～]*$/i;

const CONFIRM_APPROVE_RE = /^(?:点吧|可以点|确认|确认执行|确认点击|执行|执行吧|同意|同意点|好的点吧|行点吧|好|嗯点吧|yes|ok)[!！。.~～]*$/i;
const CONFIRM_DENY_RE = /^(?:别点|不要点|先别点|取消|取消点击|不用点|no)[!！。.~～]*$/i;

const REDIRECT_PREFIX_RE = /(?:别点(?:那个|这个)|不要点(?:那个|这个)|不是(?:这个|那个)|不对|标错了|指错了|点错了|换一个|换成|改点|改标|改指|我要点的是|应该是|应该点|其实是)/;
const SPATIAL_TARGET_RE = /^(?:点|点击|标|指)(?:一下)?(?:旁边|左边|右边|上面|下面|上方|下方|左上角?|右上角?|左下角?|右下角?|最左|最右|最上|最下|红|蓝|绿|黄|白|黑|灰|紫|橙|粉).{1,26}$/;

const VISUAL_APPEARANCE_RE = /(?:红色?|蓝色?|绿色?|黄色?|白色?|黑色?|灰色?|紫色?|橙色?|粉色?|浅色|深色|亮色|旁边|左边|右边|上面|下面|上方|下方|左上|右上|左下|右下|角落|图标|齿轮|加号|减号|叉号|箭头|头像|圆点|放大镜|三道杠|三条杠|三个点)/;

export function parseDesktopGuideLiveVoice(
  raw: string,
  opts: { active: boolean; hasPendingConfirm: boolean },
): LiveGuideVoiceIntent | null {
  if (!opts.active) return null;
  const t = String(raw || "").trim();
  if (!t || t.length > 64) return null;

  if (opts.hasPendingConfirm) {
    if (CONFIRM_APPROVE_RE.test(t)) {
      return { kind: "confirm", approve: true, label: "确认执行当前桌面操作" };
    }
    if (CONFIRM_DENY_RE.test(t)) {
      return { kind: "confirm", approve: false, label: "取消本次桌面点击" };
    }
  }

  const looksRedirect =
    (REDIRECT_PREFIX_RE.test(t) && (/(?:点|点击|标|指|按|选|那个|这个|按钮|图标|旁边|左边|右边|上面|下面|角)/.test(t) || VISUAL_APPEARANCE_RE.test(t)))
    || SPATIAL_TARGET_RE.test(t);
  if (looksRedirect) {
    const preferVisual = VISUAL_APPEARANCE_RE.test(t);
    return {
      kind: "redirect",
      instruction: t,
      preferVisual,
      label: preferVisual ? "语音改道·视觉重定位" : "语音改道·热重规划",
    };
  }

  if (EMERGENCY_STOP_RE.test(t)) {
    return { kind: "emergency_stop", label: "紧急叫停桌面操作" };
  }

  return null;
}
