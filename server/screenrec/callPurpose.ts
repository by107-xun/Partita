export type CallPurpose = "meeting" | "game" | "casual" | "unknown";

const GAME_CALLOUT_RE = /残血|丝血|开大|交大|大招|没闪现|交闪|闪现|封烟|丢雷|拉枪|架枪|补枪|拉我|救我|扶我|打药|舔包|搜物资|跑毒|进圈|打大龙|打龙|开团|团战|推塔|守塔|拆包|下包|安包|反清|包点|[AB]点|打野|抓人|gank|反野|清兵|回城|出装|买装备|起狙|团灭|灭队|吃鸡|掉分|上分|排位|开黑|双排|五排|重开|投降|点了吧|这把|下一把|打boss|刷副本|清怪|拉怪|奶我|加血|掉血|没蓝|没子弹|换弹|爆头|残局|保枪/gi;

const MEETING_COORD_RE = /同步一下|对齐一下|过一下|汇报一下|复盘一下|评审一下|开会|例会|周会|站会|组会|分工|排期|截止|上线|提测|需求评审|下周[一二三四五六日天]?之前|谁负责|我来负责|你负责|发群里|发我一下|交付|里程碑|阻塞/g;
const MEETING_WORK_RE = /项目|方案|进度|接口|文档|需求|测试|联调|原型|架构|模型|数据|表格|报告|综述|文献|实验|指标|预算|合同|客户|甲方|版本|任务|待办|计划|清单|流程|规范|PPT|Excel/gi;
const CASUAL_BANTER_RE = /哈哈|笑死|牛逼|卧槽|离谱|吃啥|吃什么|火锅|烧烤|奶茶|外卖|逛街|看电影|追剧|睡觉|熬夜|打游戏|开黑|周末去哪/g;

export function gameCallSpeech(text: string): boolean {
  const t = String(text || "");
  if (!t.trim()) return false;
  const controls = t.match(/[ABXY](?:键|键是|是)?(?:冲刺|互动|跳跃|取消|向上飞|向下飞|攻击|闪避)/gi) ?? [];
  if (new Set(controls.map(x => x[0].toUpperCase())).size >= 2) return true;
  if (/(?:放(?:个)?分身|开传送门|踩机关|跳平台|调钟|过关卡)/.test(t)
    && /(?:对面|贴着墙|跳上去|队友|踩砖|传过去)/.test(t)) return true;
  const callouts = new Set((t.match(GAME_CALLOUT_RE) ?? []).map(x => x.toLowerCase()));
  return callouts.size >= 2;
}

export function meetingCallSpeech(text: string): boolean {
  const t = String(text || "");
  if (t.trim().length < 24 || gameCallSpeech(t)) return false;
  const coord = new Set(t.match(MEETING_COORD_RE) ?? []).size;
  const work = new Set((t.match(MEETING_WORK_RE) ?? []).map(x => x.toLowerCase())).size;
  const casual = new Set(t.match(CASUAL_BANTER_RE) ?? []).size;
  if (casual >= 3 && coord === 0) return false;
  return coord >= 2 || (coord >= 1 && work >= 3) || (work >= 5 && casual === 0);
}

export function casualCallSpeech(text: string): boolean {
  const t = String(text || "");
  if (t.trim().length < 20 || gameCallSpeech(t)) return false;
  const coord = new Set(t.match(MEETING_COORD_RE) ?? []).size;
  const work = new Set((t.match(MEETING_WORK_RE) ?? []).map(x => x.toLowerCase())).size;
  const casual = new Set(t.match(CASUAL_BANTER_RE) ?? []).size;
  return coord === 0 && work < 2 && casual >= 3;
}

export function contentRulePurpose(text: string): CallPurpose | null {
  if (gameCallSpeech(text)) return "game";
  if (meetingCallSpeech(text)) return "meeting";
  if (casualCallSpeech(text)) return "casual";
  return null;
}

export function recordedCallPurpose(stored: CallPurpose | undefined, text: string, gaming: boolean): CallPurpose {
  if (stored === "meeting") return stored;
  if (meetingCallSpeech(text)) return "meeting";
  if (stored === "game" || gaming || gameCallSpeech(text)) return "game";
  if (stored === "casual" || casualCallSpeech(text)) return "casual";
  return stored ?? "unknown";
}
