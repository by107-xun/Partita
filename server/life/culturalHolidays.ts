import { appParts, getAppTimeZone } from "../timezone";

export type CulturalFestivalCategory = "lunar" | "solar_term" | "cultural";

export interface CulturalFestivalTip {
  id: string;
  name: string;
  category: CulturalFestivalCategory;
  daysUntil: number;
  foodSuggestions: string[];
  ritualTip: string;
  headline: string;
  advanceNoticeDays: number;
}

interface FestivalSpec {
  id: string;
  name: string;
  category: CulturalFestivalCategory;
  foodSuggestions: string[];
  ritualTip: string;
  advanceNoticeDays: number;
}

interface LunarParts {
  month: number;
  day: number;
  isLeap: boolean;
}

export function getLunarDate(ms: number, tz = getAppTimeZone()): LunarParts | null {
  try {
    const fmt = new Intl.DateTimeFormat("en-u-ca-chinese", {
      timeZone: tz,
      month: "numeric",
      day: "numeric",
    });
    const parts = fmt.formatToParts(new Date(ms));
    const mRaw = parts.find((p) => p.type === "month")?.value ?? "";
    const dRaw = parts.find((p) => p.type === "day")?.value ?? "";
    const isLeap = /bis/i.test(mRaw);
    const month = parseInt(mRaw.replace(/[^0-9]/g, ""), 10);
    const day = parseInt(dRaw.replace(/[^0-9]/g, ""), 10);
    if (!Number.isFinite(month) || !Number.isFinite(day)) return null;
    return { month, day, isLeap };
  } catch {
    return null;
  }
}

function nthWeekdayOfMonth(year: number, month1To12: number, weekday: number, nth: number): number {
  const firstDay = new Date(Date.UTC(year, month1To12 - 1, 1)).getUTCDay();
  const offset = (weekday - firstDay + 7) % 7;
  return 1 + offset + (nth - 1) * 7;
}

function solarTermDay21st(year: number, c: number, leapAdjust = false): number {
  const y = year % 100;
  const leap = Math.floor((y - (leapAdjust ? 1 : 0)) / 4);
  return Math.floor(y * 0.2422 + c) - leap;
}

function matchFestivalsOnDate(ms: number, tz = getAppTimeZone()): FestivalSpec[] {
  const p = appParts(ms, tz);
  const year = p.year;
  const month = p.month;
  const day = p.day;
  const hits: FestivalSpec[] = [];

  const lunar = getLunarDate(ms, tz);
  const nextLunar = getLunarDate(ms + 86_400_000, tz);
  if (lunar && !lunar.isLeap) {
    if (nextLunar && !nextLunar.isLeap && nextLunar.month === 1 && nextLunar.day === 1) {
      hits.push({
        id: "chuxi",
        name: "除夕",
        category: "lunar",
        foodSuggestions: ["年夜饭", "饺子 / 年糕", "热汤圆"],
        ritualTip: "今晚守岁团圆，记得给在意的人发条拜年消息，手机留够电",
        advanceNoticeDays: 2,
      });
    } else if (lunar.month === 1 && lunar.day === 1) {
      hits.push({
        id: "spring_festival",
        name: "春节",
        category: "lunar",
        foodSuggestions: ["新年第一顿饺子", "年糕（步步高升）", "八宝饭"],
        ritualTip: "新年快乐，今天少看严肃待办，安心吃顿好的、给亲友拜个年",
        advanceNoticeDays: 0,
      });
    } else if (lunar.month === 1 && lunar.day === 15) {
      hits.push({
        id: "lantern_festival",
        name: "元宵节",
        category: "lunar",
        foodSuggestions: ["黑芝麻/花生汤圆", "北方滚元宵", "桂花酒酿小圆子"],
        ritualTip: "正月十五吃碗热汤圆，晚上有空可以出门散步看看灯",
        advanceNoticeDays: 1,
      });
    } else if (lunar.month === 2 && lunar.day === 2) {
      hits.push({
        id: "dragon_head",
        name: "龙抬头（二月二）",
        category: "lunar",
        foodSuggestions: ["春饼（吃龙鳞）", "拉面（扶龙须）", "爆米花 / 炒豆"],
        ritualTip: "传统习俗“二月二剃龙头”，顺便看看最近要不要理个发",
        advanceNoticeDays: 1,
      });
    } else if (lunar.month === 5 && lunar.day === 5) {
      hits.push({
        id: "dragon_boat",
        name: "端午节",
        category: "lunar",
        foodSuggestions: ["蛋黄鲜肉粽 / 蜜枣甜粽", "咸鸭蛋", "冰绿豆汤"],
        ritualTip: "端午安康，挑个喜欢的甜咸粽子尝尝，天气渐热记得解暑",
        advanceNoticeDays: 2,
      });
    } else if (lunar.month === 7 && lunar.day === 7) {
      hits.push({
        id: "qixi",
        name: "七夕节",
        category: "lunar",
        foodSuggestions: ["巧果 / 小甜点", "精致双人餐或犒劳自己的好菜"],
        ritualTip: "有在意的人可以提前留份小小心意；独处也值得给自己点份喜欢的甜点",
        advanceNoticeDays: 2,
      });
    } else if (lunar.month === 8 && lunar.day === 15) {
      hits.push({
        id: "mid_autumn",
        name: "中秋节",
        category: "lunar",
        foodSuggestions: ["月饼（莲蓉/五仁/冰皮/鲜肉）", "桂花茶", "大闸蟹 / 柚子"],
        ritualTip: "今晚月亮最圆，记得给家里打个电话或发条消息，配茶吃块月饼别太甜腻",
        advanceNoticeDays: 3,
      });
    } else if (lunar.month === 9 && lunar.day === 9) {
      hits.push({
        id: "double_ninth",
        name: "重阳节",
        category: "lunar",
        foodSuggestions: ["重阳糕 / 栗子糕", "菊花茶", "秋梨膏"],
        ritualTip: "秋高气爽适合出门走走，也顺手给家里长辈发句问候",
        advanceNoticeDays: 1,
      });
    } else if (lunar.month === 12 && lunar.day === 8) {
      hits.push({
        id: "laba",
        name: "腊八节",
        category: "lunar",
        foodSuggestions: ["热乎乎的腊八粥", "腊八蒜配饺子"],
        ritualTip: "过了腊八就是年，天冷喝碗热粥暖胃，顺手盘点一下年终收尾",
        advanceNoticeDays: 1,
      });
    } else if (lunar.month === 12 && (lunar.day === 23 || lunar.day === 24)) {
      hits.push({
        id: "little_new_year",
        name: lunar.day === 23 ? "北方小年" : "南方小年",
        category: "lunar",
        foodSuggestions: ["饺子", "灶糖 / 麻糖", "年糕"],
        ritualTip: "小年迎新，适合顺手收拾桌面、清理囤积琐事、置办年货",
        advanceNoticeDays: 0,
      });
    }
  }

  if (year >= 2000 && year <= 2099) {
    if (month === 1 && day === solarTermDay21st(year, 20.12, true)) {
      hits.push({
        id: "major_cold",
        name: "大寒",
        category: "solar_term",
        foodSuggestions: ["老母鸡汤 / 羊肉汤", "八宝饭", "热红糖姜茶"],
        ritualTip: "一年最冷的节气，出门护好脖子和脚踝，晚上吃点温补热汤",
        advanceNoticeDays: 0,
      });
    }
    if (month === 2 && day === solarTermDay21st(year, 3.87, true)) {
      hits.push({
        id: "lichun",
        name: "立春",
        category: "solar_term",
        foodSuggestions: ["春饼卷合菜（咬春）", "炸春卷", "脆萝卜"],
        ritualTip: "立春“咬春”，中午可以换换口味吃顿春饼或清爽时蔬",
        advanceNoticeDays: 0,
      });
    }
    if (month === 4 && day === solarTermDay21st(year, 4.81)) {
      hits.push({
        id: "qingming",
        name: "清明",
        category: "solar_term",
        foodSuggestions: ["艾草青团（蛋黄肉松 / 豆沙）", "明前龙井 / 春茶"],
        ritualTip: "春意正浓，尝颗应季青团，有空出门晒晒太阳踏踏青",
        advanceNoticeDays: 1,
      });
    }
    if (month === 5 && day === solarTermDay21st(year, 5.52)) {
      hits.push({
        id: "lixia",
        name: "立夏",
        category: "solar_term",
        foodSuggestions: ["茶叶蛋（立夏蛋）", "乌米饭 / 豌豆焖饭", "樱桃枇杷"],
        ritualTip: "入夏气温升高，饮食可以开始偏清爽，注意午间小憩",
        advanceNoticeDays: 0,
      });
    }
    if (month === 6 && day === solarTermDay21st(year, 21.37)) {
      hits.push({
        id: "summer_solstice",
        name: "夏至",
        category: "solar_term",
        foodSuggestions: ["凉面 / 炸酱面（冬至饺子夏至面）", "冰镇酸梅汤", "绿豆沙"],
        ritualTip: "“冬至饺子夏至面”，白昼最长的一天，吃碗清爽凉面很应景",
        advanceNoticeDays: 0,
      });
    }
    if (month === 8 && day === solarTermDay21st(year, 7.5)) {
      hits.push({
        id: "liqiu",
        name: "立秋",
        category: "solar_term",
        foodSuggestions: ["红烧肉 / 炖肉（贴秋膘）", "秋天的第一杯热饮/奶茶", "烤鸭 / 酱肉"],
        ritualTip: "立秋“贴秋膘”，给自己安排一顿硬菜或一杯顺口的热饮吧",
        advanceNoticeDays: 0,
      });
    }
    if (month === 12 && day === solarTermDay21st(year, 21.94)) {
      hits.push({
        id: "winter_solstice",
        name: "冬至",
        category: "solar_term",
        foodSuggestions: ["北方水饺", "南方热汤圆", "当归羊肉汤 / 暖身火锅"],
        ritualTip: "“冬至大如年”，今晚记得吃顿热腾腾的饺子或汤圆暖暖身子",
        advanceNoticeDays: 1,
      });
    }
  }

  if (month === 1 && day === 1) {
    hits.push({
      id: "new_year_day",
      name: "元旦",
      category: "cultural",
      foodSuggestions: ["新年第一顿仪式感早午餐", "热拿铁 / 精致小甜品"],
      ritualTip: "新的一年第一天，节奏放慢一点，好好吃顿饭开启今年",
      advanceNoticeDays: 1,
    });
  } else if (month === 2 && day === 14) {
    hits.push({
      id: "valentine",
      name: "情人节",
      category: "cultural",
      foodSuggestions: ["巧克力 / 草莓甜点", "仪式感晚餐"],
      ritualTip: "有约的话提前确认餐厅与礼物；没有的话也别亏待自己，买份喜欢的小吃",
      advanceNoticeDays: 2,
    });
  } else if (month === 5 && day === nthWeekdayOfMonth(year, 5, 0, 2)) {
    hits.push({
      id: "mothers_day",
      name: "母亲节",
      category: "cultural",
      foodSuggestions: ["和妈妈一起吃顿家常好菜", "康乃馨 / 贴心小礼物"],
      ritualTip: "记得给妈妈打个电话或发条暖心消息，顺手挑份实用小礼物",
      advanceNoticeDays: 2,
    });
  } else if (month === 6 && day === nthWeekdayOfMonth(year, 6, 0, 3)) {
    hits.push({
      id: "fathers_day",
      name: "父亲节",
      category: "cultural",
      foodSuggestions: ["陪爸爸喝杯好茶或吃顿小炒", "实用小礼物"],
      ritualTip: "记得问候一下爸爸，简单一句关心他也会很开心",
      advanceNoticeDays: 2,
    });
  } else if (month === 10 && day === 24) {
    hits.push({
      id: "programmer_day",
      name: "1024 程序员节",
      category: "cultural",
      foodSuggestions: ["精品手冲咖啡", "少熬夜的暖胃晚餐"],
      ritualTip: "1024 节日快乐，今晚尽量早点合上电脑，别跟 bug 死磕到凌晨",
      advanceNoticeDays: 0,
    });
  } else if (month === 10 && day === 31) {
    hits.push({
      id: "halloween",
      name: "万圣夜",
      category: "cultural",
      foodSuggestions: ["南瓜拿铁 / 南瓜汤", "焦糖爆米花配一部轻松电影"],
      ritualTip: "今晚适合换换轻松氛围，看部奇幻或悬疑片放松一下",
      advanceNoticeDays: 0,
    });
  } else if (month === 12 && day === 24) {
    hits.push({
      id: "christmas_eve",
      name: "平安夜",
      category: "cultural",
      foodSuggestions: ["平安果（脆甜红苹果）", "热红酒 / 肉桂热可可", "烤鸡 / 暖锅"],
      ritualTip: "平安夜顺手吃个苹果图个平安，晚上灯光调暖一点更有冬日氛围",
      advanceNoticeDays: 1,
    });
  } else if (month === 12 && day === 25) {
    hits.push({
      id: "christmas",
      name: "圣诞节",
      category: "cultural",
      foodSuggestions: ["姜饼 / 草莓奶油蛋糕", "冬日暖饮或聚餐"],
      ritualTip: "冬日里的小仪式感，吃点暖甜的，和朋友互道一声节日快乐",
      advanceNoticeDays: 0,
    });
  } else if (month === 12 && day === 31) {
    hits.push({
      id: "new_years_eve",
      name: "跨年夜",
      category: "cultural",
      foodSuggestions: ["热气腾腾的跨年火锅 / 烤肉", "气泡饮或热奶茶"],
      ritualTip: "今年最后一天，晚上留点时间给自己和朋友，也可以翻一眼回忆星空",
      advanceNoticeDays: 1,
    });
  }

  return hits;
}

function buildHeadline(spec: FestivalSpec, daysUntil: number, tempC?: number | null): string {
  const foods = spec.foodSuggestions.slice(0, 2).join("或");
  if (daysUntil === 0) {
    const coldBoost = typeof tempC === "number" && tempC <= 10 ? "，天冷正好暖暖身子" : "";
    return `今天是${spec.name}，应景可以吃点${foods}${coldBoost}`;
  }
  const when = daysUntil === 1 ? "明天" : daysUntil === 2 ? "后天" : `${daysUntil}天后`;
  return `${when}就是${spec.name}了，可以提前准备${foods}或安排好问候`;
}

export function resolveCulturalFestivals(
  now = Date.now(),
  opts: { tz?: string; tempC?: number | null } = {},
): { today: CulturalFestivalTip | null; upcoming: CulturalFestivalTip | null } {
  const tz = opts.tz || getAppTimeZone();
  const todaySpecs = matchFestivalsOnDate(now, tz);
  const today = todaySpecs.length
    ? {
        ...todaySpecs[0],
        daysUntil: 0,
        headline: buildHeadline(todaySpecs[0], 0, opts.tempC),
      }
    : null;

  let upcoming: CulturalFestivalTip | null = null;
  for (let d = 1; d <= 3; d++) {
    const specs = matchFestivalsOnDate(now + d * 86_400_000, tz);
    const eligible = specs.find((s) => s.advanceNoticeDays >= d && s.id !== today?.id);
    if (eligible) {
      upcoming = {
        ...eligible,
        daysUntil: d,
        headline: buildHeadline(eligible, d, opts.tempC),
      };
      break;
    }
  }

  return { today, upcoming };
}
