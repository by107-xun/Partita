import { pinyin } from "pinyin-pro";

const TITLE = "师[兄姐弟妹美哥]|老师|同学|学长|学姐|学弟|学妹|同志|经理|主任";
const ACT = "负责|这边|那边|这块|你们|他们|一起|去做|来做";
const BEFORE = "和|跟|与|让|叫|请|找|问|由|、";

const SURNAMES = new Set([..."王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤常温康施文牛樊葛邢安齐易乔伍庞颜倪庄聂章鲁岳翟殷詹申欧耿关兰焦俞左柳甘祝包宁尚符舒阮柯纪梅童凌毕单季裴霍涂成苗谷盛曲翁冉骆蓝路游辛靳管柴蒙鲍华喻祁蒲房滕屈饶解牟艾尤阳时穆农司卓古吉缪简车项连芦麦褚娄窦戚岑景党宫费卜冷晏席卫米柏宗瞿桂全佟应臧闵苟邬边卞姬师和仇栾隋商刁沙荣巫寇桑郎甄丛仲虞敖巩明佘池查麻苑迟邝"]);
const NOT_NAME = /[你我他她它们的了是和跟就这那个些都也在有要会说做去来把被让给对从到很还又再吧呢啊呃嗯哦吗么啥什怎一二三四五六七八九十师]/;
const STOP = new Set(["大家", "所有", "每个", "其他", "别的", "然后", "回头", "我们", "你们", "他们", "咱们"]);

export interface NameCandidate {
  name: string; count: number;
  strong: boolean;
}

export function looksLikeName(s: string): boolean {
  if (!/^[一-龥]{2,3}$/.test(s) || NOT_NAME.test(s) || STOP.has(s)) return false;
  return s.length === 2 || SURNAMES.has(s[0]);
}

export function looksLikeFullName(s: string): boolean {
  return looksLikeName(s) && SURNAMES.has(s[0]);
}

function cut(t: string, from: number, dir: 1 | -1): string[] {
  const out: string[] = [];
  for (const L of [3, 2]) {
    const s = dir === 1 ? t.slice(from, from + L) : t.slice(from - L, from);
    if (s.length === L && looksLikeName(s)) out.push(s);
  }
  return out;
}

export function findNameCandidates(text: string): NameCandidate[] {
  const t = text.replace(/\s/g, "");
  const strong = new Map<string, number>(), medium = new Map<string, number>();
  const inc = (m: Map<string, number>, s: string) => m.set(s, (m.get(s) ?? 0) + 1);
  for (const m of t.matchAll(new RegExp(`(?=(${TITLE}))`, "g"))) for (const s of cut(t, m.index ?? 0, -1)) inc(strong, s);
  const after = new RegExp(`^(${TITLE}|${ACT})`);
  for (const m of t.matchAll(/(?=(和|跟|与|、))/g)) {
    const k = m.index ?? 0;
    const left = cut(t, k, -1), right = cut(t, k + 1, 1);
    if (!left.length || !right.length) continue;
    const pointed = right.some((s) => after.test(t.slice(k + 1 + s.length)))
      || left.some((s) => /(由|让|叫|请)$/.test(t.slice(Math.max(0, k - s.length - 1), k - s.length)));
    if (pointed) { for (const s of left) inc(strong, s); for (const s of right) inc(strong, s); }
  }
  for (const m of t.matchAll(new RegExp(`(?=(${ACT}))`, "g"))) for (const s of cut(t, m.index ?? 0, -1)) inc(medium, s);
  for (const m of t.matchAll(new RegExp(`(${BEFORE})`, "g"))) for (const s of cut(t, (m.index ?? 0) + m[0].length, 1)) inc(medium, s);
  const all = new Map<string, number>();
  for (const [s, n] of strong) all.set(s, n);
  for (const [s, n] of medium) if (strong.has(s) || n >= 2) all.set(s, (all.get(s) ?? 0) + n);
  return [...all].map(([name, count]) => ({ name, count, strong: strong.has(name) })).sort((a, b) => Number(b.strong) - Number(a.strong) || b.count - a.count || a.name.localeCompare(b.name));
}

const NICK_STOP = new Set(["小时", "小米", "小于", "小程", "小龙", "小金", "小白", "小明", "老司", "老毛", "老成", "小康", "老实", "小时候"]);

export function nickSurname(name: string): string {
  const a = /^[老小阿](.)$/.exec(name), b = /^(.)(总|哥|姐|老师)$/.exec(name);
  const s = (a ?? b)?.[1] ?? "";
  return s && SURNAMES.has(s) && !NOT_NAME.test(s) ? s : "";
}

export function findNicknames(text: string): (NameCandidate & { nick: true })[] {
  const t = text.replace(/\s/g, "");
  const strong = new Map<string, number>(), weak = new Map<string, number>();
  const inc = (m: Map<string, number>, s: string) => m.set(s, (m.get(s) ?? 0) + 1);
  for (const m of t.matchAll(/(.)(总|哥|姐|老师)/g)) {
    const name = m[1] + m[2];
    if (nickSurname(name) && !/[师大老小表堂帅]/.test(m[1])) inc(strong, name);
  }
  for (const m of t.matchAll(/[老小阿](.)/g)) {
    const name = m[0];
    if (nickSurname(name) && !NICK_STOP.has(name) && !NICK_STOP.has(t.slice(m.index ?? 0, (m.index ?? 0) + 3))) inc(weak, name);
  }
  const out: (NameCandidate & { nick: true })[] = [];
  for (const [name, count] of strong) out.push({ name, count, strong: true, nick: true });
  for (const [name, count] of weak) if (count >= 2 && !strong.has(name)) out.push({ name, count, strong: false, nick: true });
  return out.sort((a, b) => Number(b.strong) - Number(a.strong) || b.count - a.count);
}

const PY_CACHE_MAX = 4000;
const pyCache = new Map<string, readonly string[]>();
const py = (s: string): readonly string[] => {
  const hit = pyCache.get(s);
  if (hit) return hit;
  const out = [...s].map((c) => pinyin(c, { toneType: "none" }));
  if (pyCache.size >= PY_CACHE_MAX) pyCache.clear();
  pyCache.set(s, out);
  return out;
};

export function sameSounding(a: string, b: string): boolean {
  const pa = py(a), pb = py(b);
  const [s, l] = pa.length <= pb.length ? [pa, pb] : [pb, pa];
  if (s.length < 2) return false;
  if (s.length === l.length) return s.join(" ") === l.join(" ");
  return l.length - s.length === 1 && l.slice(1).join(" ") === s.join(" ");
}

export function pinyinKey(s: string): string {
  return py(s).join(" ");
}

export function extractCoreChineseName(raw: string): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const isCleanName = (seg: string): boolean => {
    if (!/^[\u4e00-\u9fff]{2,3}$/.test(seg)) return false;
    if (NOT_NAME.test(seg) || STOP.has(seg)) return false;
    return SURNAMES.has(seg[0]);
  };
  if (isCleanName(s)) return s;
  const parts = s
    .split(/[-—_（(\[【/|·\s]+/)
    .map((p) => p.replace(/[）)\]】]+$/g, "").trim())
    .filter(Boolean);
  if (parts.length > 0 && isCleanName(parts[0])) return parts[0];
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    if (isCleanName(last)) return last;
  }
  return "";
}

const NOT_HOMOPHONE_SPAN = /[你我他她它们的了是和跟就这那个些都也在有要会说做去来把被让给对从到很还又再吧呢啊呃嗯哦吗么啥什怎师]/;

export function isSafeHomophoneNameMatch(span: string, knownName: string): boolean {
  if (!span || !knownName || span === knownName) return false;
  if (span.length !== knownName.length || (span.length !== 2 && span.length !== 3)) return false;
  if (!/^[\u4e00-\u9fff]+$/.test(span) || !/^[\u4e00-\u9fff]+$/.test(knownName)) return false;
  if (NOT_HOMOPHONE_SPAN.test(span) || STOP.has(span)) return false;
  if (pinyinKey(span) !== pinyinKey(knownName)) return false;
  let shared = 0;
  for (let i = 0; i < span.length; i++) if (span[i] === knownName[i]) shared++;
  if (span.length === 2) return shared >= 1;
  return shared >= 1 || SURNAMES.has(knownName[0]);
}

export interface NameGroup { members: NameCandidate[]; total: number }

export function groupBySound(cands: readonly NameCandidate[]): NameGroup[] {
  const groups: NameCandidate[][] = [];
  for (const c of cands) {
    const g = groups.find((gr) => gr.some((m) => sameSounding(m.name, c.name)));
    if (g) g.push(c); else groups.push([c]);
  }
  return groups
    .map((members) => ({ members: [...members].sort((a, b) => b.count - a.count), total: members.reduce((n, m) => n + m.count, 0) }))
    .sort((a, b) => b.total - a.total);
}
