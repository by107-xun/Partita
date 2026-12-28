import { pinyin } from "pinyin-pro";
import { isHypotheticalOrNarrativeCommand } from "../systemHotwords";

export type PhoneticEntityKind = "avatar" | "persona" | "app" | "skill" | "tool" | "window" | "feature";

export interface PhoneticEntity {
  canonical: string;
  kind: PhoneticEntityKind;
  aliases?: readonly string[];
  verbPattern?: RegExp;
  antiContext?: RegExp;
}

export interface PhoneticAlignHit {
  from: string;
  to: string;
  kind: PhoneticEntityKind;
  cost: number;
}

export interface PhoneticAlignResult {
  text: string;
  changed: boolean;
  hits: PhoneticAlignHit[];
}

const DIGIT_ZH = "零一二三四五六七八九";
const PINYIN_INITIAL_RE = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])(.*)$/;
const FUZZY_INITIAL_PAIRS: ReadonlySet<string> = new Set([
  "l|n", "n|l",
  "z|zh", "zh|z",
  "c|ch", "ch|c",
  "s|sh", "sh|s",
]);
const stripNasalTail = (fin: string): string => (fin.endsWith("ng") ? fin.slice(0, -1) : fin);

function splitPinyin(syl: string): [string, string] {
  const m = PINYIN_INITIAL_RE.exec(syl);
  return m ? [m[1], m[2]] : ["", syl];
}

export function charSyllable(ch: string): string {
  if (!ch) return "";
  const replaced = /[0-9]/.test(ch) ? DIGIT_ZH[Number(ch)] : ch;
  if (!/[\u4e00-\u9fa5]/.test(replaced)) return "";
  const arr = pinyin(replaced, { toneType: "none", type: "array", nonZh: "removed" });
  const syl = (arr[0] || "").toLowerCase().replace(/[^a-z]/g, "");
  return syl === "yao" ? "yi" : syl;
}

export function phoneticSyllableCost(a: string, b: string): 0 | 1 | 2 {
  if (!a || !b) return 2;
  if (a === b) return 0;
  const [ia, fa] = splitPinyin(a);
  const [ib, fb] = splitPinyin(b);
  if (ia === ib) {
    return fa !== fb && stripNasalTail(fa) === stripNasalTail(fb) ? 1 : 2;
  }
  if (fa === fb) {
    if (FUZZY_INITIAL_PAIRS.has(`${ia}|${ib}`)) return 1;
    if (((ia === "f" && ib === "h") || (ia === "h" && ib === "f")) && fa === "u") return 1;
  }
  return 2;
}

function zhSyllables(s: string): { chars: string[]; syls: string[] } {
  const chars: string[] = [];
  const syls: string[] = [];
  for (const ch of s) {
    const syl = charSyllable(ch);
    if (syl) {
      chars.push(ch);
      syls.push(syl);
    }
  }
  return { chars, syls };
}

export function phoneticPhraseCost(aSyls: readonly string[], bSyls: readonly string[]): number {
  if (aSyls.length !== bSyls.length || aSyls.length < 2) return Infinity;
  const maxAllowed = aSyls.length <= 2 ? 1 : Math.min(2, Math.floor(aSyls.length / 2));
  let total = 0;
  for (let i = 0; i < aSyls.length; i++) {
    const c = phoneticSyllableCost(aSyls[i], bSyls[i]);
    if (c >= 2) return Infinity;
    total += c;
    if (total > maxAllowed) return Infinity;
  }
  return total;
}

const DEFAULT_VERB_BY_KIND: Record<PhoneticEntityKind, RegExp> = {
  avatar: /(?:换成|换为|换上|换回|切换成|切换到|切到|切回|改成|改为|变回|变成|换个|换一下|切个)/,
  persona: /(?:换成|切换成|切到|切换到|换回|切回|变回|用|切)(?:一下)?(?:人格|人设)?/,
  app: /(?:打开|开一下|开个|启动|切到|切换到|关掉|关闭|最小化|最大化|点开)/,
  skill: /(?:执行|运行|跑一下|帮我|给我|打开|启动|用)/,
  tool: /(?:打开|开一下|启动|找一下|帮我开|进一下)/,
  window: /(?:点开|点击|点一下|切到|切换到|打开|关掉|关闭|搜索|搜一下|查一下|看看)/,
  feature: /(?:开启|打开|启动|进入|切到|切换到|关闭|关掉|退出|取消|恢复|暂停|停止|调|设)/,
};

export const DEFAULT_FEATURE_ENTITIES: readonly PhoneticEntity[] = [
  { canonical: "隐私模式", kind: "feature", antiContext: /减肥|健康|营养|食谱|吃饭|热量|游戏|刺客/ },
  { canonical: "隔空手势", kind: "feature", antiContext: /项链|耳环|戒指|珠宝|收视率/ },
  { canonical: "隔空遥控", kind: "feature", antiContext: /电视|空调|投影|电池/ },
  { canonical: "随身吐槽", kind: "feature" },
  { canonical: "常驻视觉", kind: "feature", antiContext: /旅游|移民|小说|异世界/ },
  { canonical: "自主拍照", kind: "feature", antiContext: /车牌|驾照|交警|汽车/ },
  { canonical: "桌面标注", kind: "feature", antiContext: /尺寸|规范|分辨率|壁纸/ },
  { canonical: "伴随操作", kind: "feature" },
  { canonical: "控制台", kind: "feature", antiContext: /开发者|F12|终端|命令行/ },
  { canonical: "副屏", kind: "feature", antiContext: /报告|成绩|论文|评审|考试|复盘/ },
  { canonical: "实时答题", kind: "feature" },
  { canonical: "开机动画", kind: "feature" },
  { canonical: "星露谷", kind: "app" },
  { canonical: "我的世界", kind: "app" },
  { canonical: "微信", kind: "app" },
  { canonical: "网易云音乐", kind: "app" },
  { canonical: "谷歌浏览器", kind: "app" },
  { canonical: "浏览器", kind: "app" },
  { canonical: "计算器", kind: "app" },
  { canonical: "任务管理器", kind: "tool" },
  { canonical: "控制面板", kind: "tool" },
  { canonical: "设备管理器", kind: "tool" },
];

const WINDOW_TOKEN_STOP = new Set([
  "谷歌", "微软", "浏览器", "窗口", "页面", "当前", "桌面", "系统", "文件", "新建",
  "标签", "标签页", "主页", "首页", "设置", "搜索", "结果", "正在", "打开", "点击",
  "登录", "用户", "消息", "聊天", "全部", "更多", "我的", "这个", "那个", "一下",
]);

const WINDOW_SUFFIX_STRIP_RE = /(?:网页版|客户端|桌面版|官方版|首页|主页|官网|登录|管理后台|工作台|文档)$/;

export function extractDynamicWindowEntities(sources: readonly string[]): PhoneticEntity[] {
  const seen = new Set<string>();
  const out: PhoneticEntity[] = [];
  const push = (tok: string) => {
    if (tok.length < 2 || tok.length > 6 || WINDOW_TOKEN_STOP.has(tok) || seen.has(tok)) return;
    seen.add(tok);
    out.push({ canonical: tok, kind: "window" });
  };
  for (const src of sources) {
    const clean = String(src || "").trim();
    if (!clean) continue;
    const chunks = clean.match(/[\u4e00-\u9fa5]{2,10}/g) ?? [];
    for (const rawTok of chunks) {
      const stripped = rawTok.replace(WINDOW_SUFFIX_STRIP_RE, "");
      if (stripped && stripped !== rawTok) push(stripped);
      if (rawTok.length <= 6) push(rawTok);
      if (out.length >= 40) return out;
    }
  }
  return out;
}

export function alignCommandEntities(
  raw: string,
  entities: readonly PhoneticEntity[],
  opts?: { recentContext?: string },
): PhoneticAlignResult {
  const original = String(raw ?? "");
  const trimmed = original.trim();
  if (!trimmed || trimmed.length > 48 || !entities.length) {
    return { text: original, changed: false, hits: [] };
  }
  if (isHypotheticalOrNarrativeCommand(trimmed)) {
    return { text: original, changed: false, hits: [] };
  }
  const combinedCtx = `${opts?.recentContext ?? ""}\n${trimmed}`;

  interface CompiledTarget {
    canonical: string;
    surface: string;
    kind: PhoneticEntityKind;
    syls: string[];
    verb: RegExp;
    anti?: RegExp;
  }
  const targets: CompiledTarget[] = [];
  const seenCanonical = new Set<string>();
  for (const e of entities) {
    const forms = [e.canonical, ...(e.aliases ?? [])];
    for (const f of forms) {
      const clean = f.replace(/[（(][^）)]*[）)]/g, "").replace(/📁/g, "").trim();
      if (clean.length < 2 || clean.length > 8) continue;
      if (!/^[\u4e00-\u9fa5]{2,8}$/.test(clean)) continue;
      const key = `${e.kind}|${clean}`;
      if (seenCanonical.has(key)) continue;
      seenCanonical.add(key);
      const { syls } = zhSyllables(clean);
      if (syls.length !== clean.length) continue;
      targets.push({
        canonical: e.canonical.replace(/[（(][^）)]*[）)]/g, "").replace(/📁/g, "").trim() || clean,
        surface: clean,
        kind: e.kind,
        syls,
        verb: e.verbPattern ?? DEFAULT_VERB_BY_KIND[e.kind],
        anti: e.antiContext,
      });
    }
  }
  if (!targets.length) return { text: original, changed: false, hits: [] };

  let current = trimmed;
  const hits: PhoneticAlignHit[] = [];

  const lengths = [...new Set(targets.map((t) => t.syls.length))].sort((a, b) => b - a);
  const replacedRanges: Array<[number, number]> = [];
  const overlaps = (a: number, b: number) => replacedRanges.some(([s, e]) => a < e && b > s);

  for (const winLen of lengths) {
    const lenTargets = targets.filter((t) => t.syls.length === winLen);
    if (!lenTargets.length) continue;

    for (let pos = 0; pos + winLen <= current.length; pos++) {
      if (overlaps(pos, pos + winLen)) continue;
      const span = current.slice(pos, pos + winLen);
      if (!/^[\u4e00-\u9fa5]+$/.test(span)) continue;
      if (lenTargets.some((t) => t.surface === span || t.canonical === span)) continue;

      const { syls: spanSyls } = zhSyllables(span);
      if (spanSyls.length !== winLen) continue;

      const before = current.slice(Math.max(0, pos - 12), pos);
      const after = current.slice(pos + winLen, Math.min(current.length, pos + winLen + 8));

      let best: { target: CompiledTarget; cost: number } | null = null;
      let tied = false;

      for (const t of lenTargets) {
        if (t.anti && t.anti.test(combinedCtx)) continue;
        if (!t.verb.test(before) && !t.verb.test(after)) continue;
        if (current.includes(t.canonical)) continue;
        const cost = phoneticPhraseCost(spanSyls, t.syls);
        if (!Number.isFinite(cost)) continue;
        if (winLen === 2 && t.kind === "window" && cost > 0) continue;
        if (!best || cost < best.cost) {
          best = { target: t, cost };
          tied = false;
        } else if (cost === best.cost && t.canonical !== best.target.canonical) {
          tied = true;
        }
      }

      if (best && !tied) {
        const rep = best.target.canonical;
        current = current.slice(0, pos) + rep + current.slice(pos + winLen);
        replacedRanges.push([pos, pos + rep.length]);
        hits.push({ from: span, to: rep, kind: best.target.kind, cost: best.cost });
        pos += rep.length - 1;
      }
    }
  }

  return { text: current, changed: hits.length > 0 && current !== trimmed, hits };
}

export interface ExplicitCharCorrectionResult {
  correctedGoal: string;
  fromChar: string;
  toChar: string;
  cost: number;
}

export function resolveExplicitCharCorrection(
  utterance: string,
  previousGoal: string,
): ExplicitCharCorrectionResult | null {
  const u = String(utterance || "").trim().replace(/[。！!？?~～\s]+$/g, "");
  const goal = String(previousGoal || "").trim();
  if (!u || !goal || u.length > 26) return null;

  const notSwap = /^(?:不对[，,、\s]*)?不是([\u4e00-\u9fa5])(?:字)?[，,、\s]*(?:是|改成|换成)([\u4e00-\u9fa5])(?:字)?$/.exec(u);
  if (notSwap) {
    const [, oldChar, newChar] = notSwap;
    if (oldChar && newChar && oldChar !== newChar && goal.includes(oldChar)) {
      return {
        correctedGoal: goal.split(oldChar).join(newChar),
        fromChar: oldChar,
        toChar: newChar,
        cost: 0,
      };
    }
  }
  const baSwap = /^(?:不对[，,、\s]*)?把(?:那个|这个)?([\u4e00-\u9fa5])(?:字)?(?:改成|换成|改为)([\u4e00-\u9fa5])(?:字)?$/.exec(u);
  if (baSwap) {
    const [, oldChar, newChar] = baSwap;
    if (oldChar && newChar && oldChar !== newChar && goal.includes(oldChar)) {
      return {
        correctedGoal: goal.split(oldChar).join(newChar),
        fromChar: oldChar,
        toChar: newChar,
        cost: 0,
      };
    }
  }

  const explainM = /^(?:(?:不对|错了|打错了|听错了|不是([\u4e00-\u9fa5])(?:字)?)[，,、\s]*)?(?:我说的)?(?:是|改成|换成|应该是|要搜|搜)?([\u4e00-\u9fa5]{2,4})的([\u4e00-\u9fa5])(?:字)?(?:吧|啊|呀|哦)?$/.exec(u);
  if (!explainM) return null;

  const explicitOld = explainM[1] || "";
  const disambigWord = explainM[2];
  const newChar = explainM[3];
  if (!disambigWord.includes(newChar)) return null;

  if (explicitOld && explicitOld !== newChar && goal.includes(explicitOld)) {
    return {
      correctedGoal: goal.split(explicitOld).join(newChar),
      fromChar: explicitOld,
      toChar: newChar,
      cost: 0,
    };
  }

  const newSyl = charSyllable(newChar);
  if (!newSyl) return null;

  const SHELL_STOP = new Set(["搜", "索", "点", "击", "打", "开", "在", "当", "前", "浏", "览", "器", "里", "中", "的", "一", "下", "帮", "我", "把", "去", "给"]);
  let bestPos = -1;
  let bestCost = Infinity;
  let bestChar = "";
  let tie = false;

  for (let i = 0; i < goal.length; i++) {
    const ch = goal[i];
    if (ch === newChar || SHELL_STOP.has(ch)) continue;
    const syl = charSyllable(ch);
    if (!syl) continue;
    const cost = phoneticSyllableCost(syl, newSyl);
    if (cost >= 2) continue;
    if (cost < bestCost) {
      bestCost = cost;
      bestPos = i;
      bestChar = ch;
      tie = false;
    } else if (cost === bestCost && ch !== bestChar) {
      tie = true;
    }
  }

  if (bestPos < 0 || tie) return null;
  const correctedGoal = goal.slice(0, bestPos) + newChar + goal.slice(bestPos + 1);
  return { correctedGoal, fromChar: bestChar, toChar: newChar, cost: bestCost };
}
