import type { ParcelOrigin, ParcelStatus, ParsedParcelSignal } from "./types";

const PARCEL_CONTEXT_RE =
  /快递单号|运单号|物流单号|快递号|菜鸟驿站|丰巢|近邻宝|兔喜|妈妈驿站|快递柜|驿站|取件码|取货码|取件号|提货码|顺丰速运|顺丰|京东物流|中通快递|中通|圆通速递|圆通|申通快递|申通|韵达快递|韵达|极兔速递|极兔|德邦快递|邮政|EMS|物流详情|查看物流|已揽收|派送中|正在派送|待取件|取件成功|已签收|签收通知|包裹已取出/i;

const TIMETABLE_GUARD_RE = /星期一.*星期二|周一.*周二|第1节.*第2节|课程表|学期课表/;
const VERIFY_CODE_GUARD_RE = /验证码|动态码|校验码|安全码|登录码|支付密码/;

const PARCEL_AD_NOISE_RE =
  /(?:裹酱(?:积分)?|菜鸟果园|菜鸟回收|万人团|欢乐赢红包|赢现金|领现金|天天领|种树|浇水|领水果|领鸡蛋|免费领|0元领|1分购|盲盒|省钱卡|寄件立减|寄件券|寄件优惠|首单立减|满\d+减\d+|优惠券|神券|限时(?:秒杀|特惠|抢购|福利)|超值团购|拼团|砍价|瓜分|红包雨|抽奖|中奖|开会员|会员专享|白条|花呗|借钱|分期免息|低价好物|猜你喜欢|为你推荐|好物推荐|热销榜|百亿补贴|逛一逛|立即下载|点击下载|去看看|马上抢|立即领取|点击领取|拆红包|红包包裹|福利包裹|惊喜包裹|邀好友|积分(?:兑换|即将过期|清零|当钱花)|支付时可抵扣|超时享权益|立即激活|兑好礼|跳过广告|摇一摇(?:跳转|打开)?|广告\b|推广\b|赞助\b|券后\s*[¥￥]|到手价\s*[¥￥]|[¥￥]\s*\d+(?:\.\d+)?|已售\s*\d+|月销\s*\d+|\d+人付款|2个碗)/i;

const CAINIAO_CHROME_LINE_RE =
  /^(?:查全网电商包裹|不漏取|查全网电商包裹\s*不漏取|搜索|取包裹|寄包裹|同城闪送.*|出库码|裹酱积分|万人团|欢乐赢红包|菜鸟回收|菜鸟果园|清旧物|旧物回收|包裹星球|搬家拉货|WVUCWebView|回到地图模式|服务已失效>?|更多|查收\s*\d+(?:.*寄退\s*\d+)?|寄退\s*\d+|设置|到站包裹(?:\s*\d+\s*件)?|在途包裹(?:\s*\d+\s*件)?|待取包裹(?:\s*\d+\s*件)?|运输中(?:\s*\d+\s*件)?|待取件(?:\s*\d+\s*件)?|\d{1,3}\s*[件个包]|拼多多\s*快速添加|快速添加|拼多多、抖音包裹不漏取.*|点击添加.*|全部包裹|待取件|待收货|近期签收|已签收|去取件|去寄件|身份码(?:取件)?|左滑查看更多|备注|隐藏|删除|运单号查过的包裹|.*，按钮|相册|扫一扫|发现|new|99\+|\d+\s*小时后|\d{1,3}%概率.*送达|预计(?:今|明|后)天.*送达|周一至周[日天].*|号\s*号|5G\s+5G.*|\d{1,3}\s+\d{1,3}|\d{2,3}\.\d{2,3}|淘|已接单|管家|首页|消息|我的|包裹|寄件)$/i;

const CARD_CARRIER_STATUS_RE =
  /^(?:顺丰|京东|圆通|中通|申通|韵达|极兔|德邦|邮政|EMS|丹鸟|菜鸟)(?:速运|快递|物流|速递|直送)?\s*[|｜]\s*(.+)$/i;

const AD_FEED_DIVIDER_RE = /^(?:猜你喜欢|为你推荐|好物推荐|精选好物|更多推荐|超值好物|近日签收|近期签收|历史包裹|全部包裹[，,\s]*\d{1,4}\s*件)$/;

const HARD_PARCEL_EVENT_RE =
  /签收通知|包裹签收|办理签收|已签收|(?:已由)?(?:本人|收件人|客户)签收|您签收了|取件成功|取见成功|已取件|已出库|包裹已取出|签收成功|已到达.{0,12}(?:驿站|快递柜|丰巢|菜鸟|近邻宝|兔喜)|已放入.{0,10}(?:快递柜|丰巢|驿站)|已入站|派送中|正在派送|已揽收|已离开.{1,16}发往|运输通知|滞留通知|包裹待取通知|您有新的快递|包裹到站啦/;

export function isParcelAdNoise(text: string): boolean {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (!s) return false;
  return PARCEL_AD_NOISE_RE.test(s);
}

function lineHasHardParcelId(line: string): boolean {
  if (extractTrackingNumbers(line).length > 0) return true;
  if (/(?<![0-9A-Za-z-])[A-Za-z]?\d{1,3}[-－]\d{1,3}[-－]\d{2,5}(?![0-9A-Za-z-])/.test(line)) return true;
  if (/(?:取件码|取货码|取件号|提货码)[为是：:\s]*[A-Za-z0-9-]{4,}/.test(line)) return true;
  return false;
}

export function stripParcelAdNoiseLines(raw: string): string {
  const lines = String(raw || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (!lines.length) return "";
  const kept: string[] = [];
  let inAdFeed = false;
  for (const line of lines) {
    const lineClean = line.replace(/[，,。、]+$/, "").trim();
    if (AD_FEED_DIVIDER_RE.test(lineClean)) {
      inAdFeed = true;
      continue;
    }
    const hardId = lineHasHardParcelId(line);
    if (inAdFeed && !hardId) continue;
    if (!hardId) {
      if (CAINIAO_CHROME_LINE_RE.test(lineClean)) continue;
      if (PARCEL_AD_NOISE_RE.test(line) && !HARD_PARCEL_EVENT_RE.test(line)) continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

export function looksLikeParcelAdPage(text: string): boolean {
  const raw = String(text || "").trim();
  if (!raw) return true;
  if (extractTrackingNumbers(raw).length > 0) return false;
  if (extractAllPickupCodes(raw).length > 0) return false;
  if (PICKED_UP_RE.test(raw)) return false;
  const cleaned = stripParcelAdNoiseLines(raw);
  if (!cleaned) return true;
  if (PARCEL_AD_NOISE_RE.test(raw) && !HARD_PARCEL_EVENT_RE.test(cleaned) && !/(?:待取件|已入库|已入柜|已揽收|运输中|派送中)/.test(cleaned)) {
    return true;
  }
  return false;
}

const PICKED_UP_RE = /签收通知|包裹签收|办理签收|已签收|(?:已由)?(?:本人|收件人|客户)签收|您签收了|取件成功|取见成功|已取件|已出库|已领取包裹|包裹已取出|柜门已开.{0,10}取件|签收成功|出库成功/;
const READY_PICKUP_RE = /取件码|取货码|提货码|待取件|待领取|请尽快取件|请及时取件|已到达.{0,12}(?:驿站|快递柜|丰巢|代收点|菜鸟|近邻宝|兔喜)|已放入.{0,10}(?:快递柜|丰巢|驿站)|已入库|已入柜|已入站|包裹到站啦|个包裹待取|包裹待取/;
const IN_TRANSIT_RE = /快递单号|运单号|物流单号|已发货|已揽收|运输中|已发往|已离开.{1,16}发往|到达.*转运中心|派送中|正在派送|即将派送|揽件成功|物流详情/;

const CARRIER_NAME_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/顺丰(?:速运|快递)?/i, "顺丰"],
  [/京东(?:物流|快递)/i, "京东物流"],
  [/圆通(?:速递|快递)?/i, "圆通"],
  [/中通(?:快递)?/i, "中通"],
  [/申通(?:快递)?/i, "申通"],
  [/韵达(?:快递|速递)?/i, "韵达"],
  [/极兔(?:速递|快递)?/i, "极兔"],
  [/德邦(?:快递|物流)?/i, "德邦"],
  [/EMS|中国邮政|邮政快递|邮政包裹/i, "邮政EMS"],
  [/丹鸟|菜鸟速递|菜鸟直送/i, "菜鸟速递"],
];

export function inferCarrierFromTrackingNo(no: string): string {
  const s = no.trim().toUpperCase();
  if (/^SF\d{10,15}$/.test(s)) return "顺丰";
  if (/^JD[A-Z0-9]{10,16}$/.test(s)) return "京东物流";
  if (/^YT\d{11,15}$/.test(s)) return "圆通";
  if (/^JT\d{11,15}$/.test(s)) return "极兔";
  if (/^(?:ZTO?\d{10,14}|(?:75|78|73)\d{12})$/.test(s)) return "中通";
  if (/^(?:STO?\d{10,14}|77\d{12,13})$/.test(s)) return "申通";
  if (/^(?:YD\d{11,14}|(?:43|46|31)\d{11,13})$/.test(s)) return "韵达";
  if (/^DPK\d{10,14}$/.test(s)) return "德邦";
  if (/^(?:(?:98|97|11)\d{11,13}|(?:EA|EB|EE|EM|EY|EZ)\d{9,11}[A-Z]{2})$/.test(s)) return "邮政EMS";
  return "";
}

export function detectCarrier(text: string, trackingNo?: string): string {
  if (trackingNo) {
    const byNo = inferCarrierFromTrackingNo(trackingNo);
    if (byNo) return byNo;
  }
  for (const [re, name] of CARRIER_NAME_PATTERNS) {
    if (re.test(text)) return name;
  }
  return "";
}

function isLikelyPhoneOrTimestamp(token: string): boolean {
  if (/^1[3-9]\d{9}$/.test(token)) return true;
  if (/^20[23]\d[01]\d[0-3]\d/.test(token)) return true;
  if (/^\d{17}[\dX]$/i.test(token)) return true;
  return false;
}

export function extractTrackingNumbers(text: string): string[] {
  const raw = String(text || "");
  if (!raw.trim()) return [];
  const found: string[] = [];
  const add = (cand: string) => {
    const c = cand.replace(/[\s-]/g, "").toUpperCase();
    if (c.length < 10 || c.length > 22) return;
    if (!/\d{8,}/.test(c)) return;
    if (isLikelyPhoneOrTimestamp(c)) return;
    if (!found.includes(c)) found.push(c);
  };

  for (const m of raw.matchAll(/(?:运单号|快递单号|物流单号|快递号|单号)[：:\s#]*([A-Za-z]{0,4}\d{10,18}[A-Za-z]{0,2})/gi)) {
    add(m[1]);
  }

  for (const m of raw.matchAll(/(?<![A-Za-z0-9])((?:SF|JD[A-Z]?|YT|JT|ZTO|STO|YD|DPK|EMS)\d{10,16})(?![A-Za-z0-9])/gi)) {
    add(m[1]);
  }

  if (PARCEL_CONTEXT_RE.test(raw)) {
    for (const m of raw.matchAll(/(?<![A-Za-z0-9])(\d{12,15})(?![A-Za-z0-9])/g)) {
      const no = m[1];
      if (inferCarrierFromTrackingNo(no) || /(?:运单|快递|物流|包裹|菜鸟|驿站|签收)/.test(raw)) {
        add(no);
      }
    }
  }

  return found.slice(0, 4);
}

export function extractPickupCode(text: string): string {
  const raw = String(text || "");
  if (!raw.trim() || VERIFY_CODE_GUARD_RE.test(raw)) return "";

  const mExplicit =
    /(?:取件码|取货码|取件号|提货码|提取码|凭取件码|凭码)[为是：:\s【\[]*([A-Za-z0-9]{1,4}(?:[-－—][A-Za-z0-9]{1,5}){1,3}|[A-Za-z]?\d{4,8})[\]】]?/.exec(raw);
  if (mExplicit) {
    const code = mExplicit[1].replace(/[－—]/g, "-").trim();
    if (!/^20[23]\d-\d{1,2}-\d{1,2}$/.test(code) && !/^1[3-9]\d{9}$/.test(code)) {
      return code;
    }
  }

  if (/(?:驿站|菜鸟|丰巢|快递|速递|速运|包裹|近邻宝|兔喜|代收点|取件|签收)/.test(raw)) {
    const mShelf = /(?<![0-9A-Za-z-])([A-Za-z]?\d{1,3}[-－]\d{1,3}[-－]\d{2,5})(?![0-9A-Za-z-])/.exec(raw);
    if (mShelf) {
      const code = mShelf[1].replace(/－/g, "-");
      if (!/^20[23]\d-/.test(code)) return code;
    }
  }
  return "";
}

const STATION_TAIL_RE =
  "(?:菜鸟驿站|采当驿站|采鸟驿站|莱鸟驿站|菜岛驿站|丰巢(?:快递柜|智能柜)?|近邻宝(?:快递柜)?|兔喜(?:生活|快递)?|妈妈驿站|快递驿站|快递柜|驿站|代收点)(?:[\\u4e00-\\u9fffA-Za-z0-9()（）]{0,10})?";
const STATION_AFTER_PREP_RE = new RegExp(
  `(?:已到达|到达|存放于|已放入|放入|暂存至|已被|已由|前往|请到|已在|在)\\s*([\\u4e00-\\u9fffA-Za-z0-9]{0,16}${STATION_TAIL_RE})`,
);
const STATION_BARE_RE = new RegExp(`([\\u4e00-\\u9fffA-Za-z0-9]{0,14}${STATION_TAIL_RE})`);

export function normalizeStationName(raw: string): string {
  return String(raw || "")
    .replace(/[采莱来][鸟当岛乌]/g, "菜鸟")
    .replace(/菜[当岛乌]/g, "菜鸟")
    .replace(/丰[果巣]/g, "丰巢")
    .replace(/\s+/g, "")
    .trim();
}

export function stationsCompatible(a?: string, b?: string): boolean {
  const na = normalizeStationName(a || "");
  const nb = normalizeStationName(b || "");
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  for (const brand of ["菜鸟驿站", "丰巢", "近邻宝", "兔喜", "妈妈驿站"]) {
    if (na.includes(brand) && nb.includes(brand)) return true;
  }
  return false;
}

export function extractStation(text: string): string {
  const raw = String(text || "").replace(/\s+/g, " ");
  const cleanHit = (h: string) =>
    normalizeStationName(
      h
        .replace(/^.*(?:已到达|已放入|已被|已由|已在|到达|放入|位于|前往|请到|在)\s*/, "")
        .replace(/^(?:您的?(?:快件|快递|包裹)|快件|快递|包裹)/, "")
        .replace(/(?:代收|代办|签收|办理签收|已入库|已入柜|入库|入柜|取件|领件).*$/, ""),
    ).slice(0, 24);
  const GENERIC = /^(?:菜鸟驿站|丰巢|丰巢快递柜|近邻宝|兔喜|妈妈驿站|快递驿站|快递柜|驿站|代收点)$/;
  const m1 = STATION_AFTER_PREP_RE.exec(raw);
  if (m1) {
    const s = cleanHit(m1[1]);
    if (s.length >= 2 && !GENERIC.test(s)) return s;
  }
  const candidates: string[] = [];
  if (m1) {
    const s = cleanHit(m1[1]);
    if (s.length >= 2) candidates.push(s);
  }
  const bareGlobal = new RegExp(STATION_BARE_RE.source, "g");
  for (const m of raw.matchAll(bareGlobal)) {
    const s = cleanHit(m[1]);
    if (s.length >= 2 && !candidates.includes(s)) candidates.push(s);
  }
  if (!candidates.length) return "";
  const specific = candidates.filter((c) => !GENERIC.test(c)).sort((a, b) => b.length - a.length);
  if (specific.length) return specific[0];
  return candidates.sort((a, b) => b.length - a.length)[0];
}

export function extractTail4(text: string): string {
  const m = /(?:单号|运单|快递|包裹)[^\d]{0,6}(?:尾号|后四位)[为是：:\s]*(\d{4})(?!\d)/.exec(String(text || ""));
  if (m) return m[1];
  const m2 = /尾号[为是：:\s]*(\d{4})(?!\d)/.exec(String(text || ""));
  return m2 && PARCEL_CONTEXT_RE.test(text) ? m2[1] : "";
}

const UI_NOISE_LINE_RE =
  /^(?:去取件|查物流|查看物流|物流详情|身份码(?:取件)?|取件码|取货码|取件号|提货码|复制|复制单号|联系驿站|联系快递员|待取件|已到站|已入库|已入柜|已发货|已揽收|运输中|派送中|已签收|菜鸟|菜鸟裹裹|包裹|全部|待收货|我的快递|滞留提醒|代收点|点击查看.*|立即查看.*|展开|收起|更多|分享|扫码取件|一键取件|小V建议|手机截图|手机照片|取件通知|签收通知|派送通知|物流更新|包裹待取通知|滞留通知|运输通知|发货通知|包裹签收|重要消息.*|您的包裹.*|您有新的快递.*|实景地图.*|淘宝|拼多多|京东|短信|信息|微信|营业时间.*|周一至周[日天].*|地址[:：].*|取包裹|寄包裹|同城闪送.*|清旧物|旧物回收|包裹星球|搬家拉货|WVUCWebView|回到地图模式|服务已失效>?|查收\s*\d+.*|寄退\s*\d+|设置|到站包裹.*|在途包裹.*|待取包裹.*|\d{1,3}\s*[件个包]|左滑查看更多|备注|隐藏|删除|运单号查过的包裹|.*，按钮|相册|扫一扫|发现|new|99\+|\d+\s*小时后|\d{1,3}%概率.*送达|预计(?:今|明|后)天.*送达|\d{1,2}:\d{2})$/i;

function cleanProductTitle(raw: string): string {
  return raw
    .replace(/^[·•\-—|｜\[\]【】()（）\s]+/, "")
    .replace(/^(?:百亿(?:补贴|小贴)|超值|官方|正品)?(?:品牌)+(?=[\u4e00-\u9fffA-Za-z])/, "")
    .replace(/[_…\s]+$/, "")
    .trim()
    .slice(0, 24);
}

const STATION_ADDRESS_LINE_RE = /^(?:北京|上海|天津|重庆|[\u4e00-\u9fff]{2,5}(?:省|自治区)).{4,48}(?:市|区|县|街道|路|大道|号|校区)/;

export function extractItemSummary(text: string): string {
  const raw = String(text || "");
  const m = /(?:商品名称|商品|物品|包裹内含|品名|宝贝)[：:\s]*([^\n，,。；;|]{2,26})/.exec(raw);
  if (m) return cleanProductTitle(m[1]);

  const lines = stripParcelAdNoiseLines(raw).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const clean = line.replace(/[，,。、]+$/, "").trim();
    if (clean.length < 2 || clean.length > 36) continue;
    if (UI_NOISE_LINE_RE.test(clean) || CAINIAO_CHROME_LINE_RE.test(clean) || PARCEL_AD_NOISE_RE.test(clean)) continue;
    if (CARD_CARRIER_STATUS_RE.test(clean) || STATION_ADDRESS_LINE_RE.test(clean)) continue;
    if (/^\d{1,3}\s*[件个包]$/.test(clean)) continue;
    if (/^[A-Za-z0-9\-\s:：./#_]+$/.test(clean)) continue;
    if (/^(?:顺丰|京东|圆通|中通|申通|韵达|极兔|德邦|邮政|EMS|丹鸟|菜鸟)(?:速运|快递|物流|速递|直送)?$/.test(clean)) continue;
    if (/(?:菜鸟驿站|丰巢|快递柜|驿站|代收点|取件码|取件号|运单号|快递单号|物流单号|尾号\s*\d{4}|转运中心|已到达|已发往|已离开|已放入|已入站|正在派送|签收通知)/.test(clean)) continue;
    if (!/[\u4e00-\u9fff]/.test(clean)) continue;
    const titled = cleanProductTitle(clean);
    if (titled.length >= 2 && !/^\d{1,3}\s*[件个包]$/.test(titled)) return titled;
  }
  return "";
}

export interface CainiaoHomeSnapshot {
  isHomeList: boolean;
  declaredReadyCount?: number;
  declaredTotalReceive?: number;
  declaredEmpty: boolean;
  readySectionClosed: boolean;
  hasExpandToggle: boolean;
  visiblePickupCodes: string[];
}

const SINGLE_DETAIL_PAGE_RE = /(?:物流详情|运单详情|包裹详情|回到地图模式|服务已失效|WVUCWebView|复制单号|联系快递员)/i;
const EXPAND_COLLAPSED_RE = /(?:展开(?:全部|更多)?|查看全部(?:\s*\d+\s*件)?|还有\s*\d+\s*[个件](?:包裹|待取)?|更多待取|全部待取)/;
const POST_READY_SECTION_LINE_RE = /^(?:近日签收|近期签收|历史包裹|全部包裹[，,\s]*\d{1,4}\s*件|运输中(?:\s*\d{1,2}\s*件)?|在途包裹(?:\s*\d{1,2}\s*件)?)$/;

export function parseCainiaoHomeSnapshot(rawText: string): CainiaoHomeSnapshot {
  const raw = String(rawText || "");
  if (!raw.trim()) {
    return {
      isHomeList: false,
      declaredEmpty: false,
      readySectionClosed: false,
      hasExpandToggle: false,
      visiblePickupCodes: [],
    };
  }
  const lines = raw.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const isSingleDetail = SINGLE_DETAIL_PAGE_RE.test(raw) || extractTrackingNumbers(raw).length > 0;
  const readyM = /(?:到站包裹|待取包裹|待取件)\s*(\d{1,2})\s*件/.exec(raw);
  let declaredReadyCount = readyM ? Number(readyM[1]) : undefined;
  if (declaredReadyCount === undefined) {
    for (let i = 0; i + 1 < lines.length; i++) {
      const mCnt = /^(\d{1,2})\s*件$/.exec(lines[i]);
      if (mCnt && /菜鸟驿站|丰巢|快递柜|驿站/.test(lines[i + 1])) {
        declaredReadyCount = Number(mCnt[1]);
        break;
      }
    }
  }
  const recvM = /查收\s*(\d{1,2})(?!\d)/.exec(raw);
  const declaredTotalReceive = recvM ? Number(recvM[1]) : undefined;
  const declaredEmpty = /(?:暂无待取(?:包裹|快递)|暂无(?:待收|可取)?包裹|当前无待取|全部(?:包裹)?已取完|没有待取(?:包裹|快递))/.test(raw);
  const hasExpandToggle = EXPAND_COLLAPSED_RE.test(raw);
  const hasHomeChrome =
    declaredReadyCount !== undefined
    || declaredTotalReceive !== undefined
    || declaredEmpty
    || (/取包裹/.test(raw) && /(?:寄包裹|寄退|同城闪送|运输中|到站包裹|查全网电商包裹)/.test(raw))
    || /(?:近日签收|近期签收)/.test(raw)
    || /全部包裹[，,\s]*\d{1,4}\s*件/.test(raw);

  const cleaned = stripParcelAdNoiseLines(raw);
  const visiblePickupCodes = extractAllPickupCodes(cleaned);

  // 双向锚定判定「待取区已完整枚举结束」，防止用户只滑到列表下半截时误销上方未取件：
  // 1) 有可见取件码时：上方必须看到待取区起点（驿站分组头/到站包裹/待取包裹/查收/取包裹），下方必须看到结束边界（近日签收/全部包裹/运输中/在途包裹）
  // 2) 无可见取件码时：上方必须看到首页顶栏锚点（查收/取包裹/寄包裹/到站包裹/暂无待取），下方看到结束边界或明确空态
  const TOP_READY_START_RE = /(?:^菜鸟驿站$|菜鸟驿站|丰巢|快递柜|驿站|到站包裹|待取包裹|待取件|查收\s*\d|取包裹|寄包裹)/;
  const TOP_HOME_ANCHOR_RE = /(?:到站包裹|待取包裹|待取件|查收\s*\d|取包裹|寄包裹|暂无待取|暂无(?:待收|可取)?包裹|当前无待取)/;

  let firstCodeLineIdx = -1;
  let lastCodeLineIdx = -1;
  if (visiblePickupCodes.length > 0) {
    for (let i = 0; i < lines.length; i++) {
      const upper = lines[i].toUpperCase();
      if (visiblePickupCodes.some((c) => upper.includes(c))) {
        if (firstCodeLineIdx < 0) firstCodeLineIdx = i;
        lastCodeLineIdx = i;
      }
    }
  }
  let hasTopAnchor = false;
  if (visiblePickupCodes.length > 0) {
    for (let i = 0; i < firstCodeLineIdx; i++) {
      if (TOP_READY_START_RE.test(lines[i])) {
        hasTopAnchor = true;
        break;
      }
    }
  } else {
    for (let i = 0; i < lines.length; i++) {
      if (TOP_HOME_ANCHOR_RE.test(lines[i])) {
        hasTopAnchor = true;
        break;
      }
    }
  }
  let hasPostReadyAfterCodes = false;
  for (let i = Math.max(0, lastCodeLineIdx + 1); i < lines.length; i++) {
    const cleanLine = lines[i].replace(/[，,。、]+$/, "").trim();
    if (POST_READY_SECTION_LINE_RE.test(cleanLine)) {
      hasPostReadyAfterCodes = true;
      break;
    }
  }
  const readySectionClosed =
    !isSingleDetail
    && !hasExpandToggle
    && hasHomeChrome
    && hasTopAnchor
    && (hasPostReadyAfterCodes || declaredEmpty);

  return {
    isHomeList: !isSingleDetail && (hasHomeChrome || readySectionClosed),
    ...(declaredReadyCount !== undefined ? { declaredReadyCount } : {}),
    ...(declaredTotalReceive !== undefined ? { declaredTotalReceive } : {}),
    declaredEmpty,
    readySectionClosed,
    hasExpandToggle,
    visiblePickupCodes,
  };
}

export function extractAllPickupCodes(text: string): string[] {
  const raw = String(text || "");
  if (!raw.trim() || VERIFY_CODE_GUARD_RE.test(raw)) return [];
  const codes: string[] = [];
  const add = (c: string) => {
    const clean = c.replace(/[－—]/g, "-").trim().toUpperCase();
    if (!clean || /^20[23]\d-\d{1,2}-\d{1,2}$/.test(clean) || /^1[3-9]\d{9}$/.test(clean)) return;
    if (!codes.includes(clean)) codes.push(clean);
  };
  for (const m of raw.matchAll(/(?:取件码|取货码|取件号|提货码|提取码|凭取件码|凭码)[为是：:\s【\[]*([A-Za-z0-9]{1,4}(?:[-－—][A-Za-z0-9]{1,5}){1,3}|[A-Za-z]?\d{4,8})[\]】]?/g)) {
    add(m[1]);
  }
  if (/(?:驿站|菜鸟|丰巢|快递|速递|速运|包裹|近邻宝|兔喜|代收点|取件|签收)/.test(raw)) {
    for (const m of raw.matchAll(/(?<![0-9A-Za-z-])([A-Za-z]?\d{1,3}[-－]\d{1,3}[-－]\d{2,5})(?![0-9A-Za-z-])/g)) {
      add(m[1]);
    }
  }
  return codes.slice(0, 12);
}

export function parseParcelSignals(input: {
  text: string;
  desc?: string;
  sourceLabel?: string;
  origin: ParcelOrigin;
}): ParsedParcelSignal[] {
  const isScreenLike = input.origin === "screenshot" || input.origin === "screen_sync";
  const cleanedText = isScreenLike ? stripParcelAdNoiseLines(input.text || "") : String(input.text || "");
  if (isScreenLike && looksLikeParcelAdPage(input.text || "")) return [];
  const combined = [input.sourceLabel ?? "", input.desc ?? "", cleanedText].filter(Boolean).join("\n").trim();
  if (!combined) return [];
  if (isScreenLike && !looksLikeParcelScreenshot(cleanedText, input.desc)) return [];

  const allCodes = extractAllPickupCodes(combined);
  const cleanedLines = cleanedText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (isScreenLike) {
    const cardEnds: number[] = [];
    for (let i = 0; i < cleanedLines.length; i++) {
      if (CARD_CARRIER_STATUS_RE.test(cleanedLines[i])) cardEnds.push(i);
    }
    if (cardEnds.length >= 2) {
      const out: ParsedParcelSignal[] = [];
      let prevEnd = -1;
      for (const endIdx of cardEnds) {
        const blockLines = cleanedLines.slice(prevEnd + 1, endIdx + 1);
        prevEnd = endIdx;
        const blockText = blockLines.join("\n").trim();
        if (!blockText) continue;
        const sig = parseParcelSignal({ ...input, text: blockText, desc: undefined });
        if (sig) out.push(sig);
      }
      if (out.length >= 2) return out;
    }
  }

  if (isScreenLike && allCodes.length >= 2) {
    const sharedStation = extractStation(combined);
    const lines = cleanedLines;
    const anchors: Array<{ lineIdx: number; code: string }> = [];
    for (let i = 0; i < lines.length; i++) {
      const hit = allCodes.find((c) => lines[i].toUpperCase().includes(c) && !anchors.some((a) => a.code === c));
      if (hit) anchors.push({ lineIdx: i, code: hit });
    }
    if (anchors.length >= 2) {
      const out: ParsedParcelSignal[] = [];
      for (let k = 0; k < anchors.length; k++) {
        const cur = anchors[k];
        const prevEnd = k > 0 ? anchors[k - 1].lineIdx + 1 : 0;
        const nextStart = k + 1 < anchors.length ? anchors[k + 1].lineIdx : lines.length;
        const start = k === 0 ? Math.max(0, cur.lineIdx - 1) : cur.lineIdx;
        const end = nextStart;
        const sliceLines = lines.slice(start, end);
        if (k > 0 && cur.lineIdx - 1 >= prevEnd && sliceLines.length <= 2) {
          const prevLine = lines[cur.lineIdx - 1];
          if (prevLine && !allCodes.some((c) => prevLine.toUpperCase().includes(c))) {
            sliceLines.unshift(prevLine);
          }
        }
        const blockText = sliceLines.join("\n");
        const trackingNos = extractTrackingNumbers(blockText);
        const tail4 = trackingNos[0] ? trackingNos[0].slice(-4) : extractTail4(blockText);
        const carrier = detectCarrier(blockText, trackingNos[0]);
        const station = extractStation(blockText) || sharedStation;
        const itemSummary = extractItemSummary(blockText);
        out.push({
          action: "ready_for_pickup",
          trackingNos,
          ...(tail4 ? { tail4 } : {}),
          ...(carrier ? { carrier } : {}),
          pickupCode: cur.code,
          ...(station ? { station } : {}),
          ...(itemSummary ? { itemSummary } : {}),
          note: blockText.replace(/\s+/g, " ").trim().slice(0, 120),
        });
      }
      return out;
    }
  }

  const single = parseParcelSignal(isScreenLike ? { ...input, text: cleanedText } : input);
  return single ? [single] : [];
}

export function looksLikeParcelScreenshot(text: string, desc = ""): boolean {
  const cleaned = stripParcelAdNoiseLines(text || "");
  if (looksLikeParcelAdPage(text || "")) return false;
  const full = `${desc}\n${cleaned}`;
  if (!full.trim() || TIMETABLE_GUARD_RE.test(full)) return false;
  if (VERIFY_CODE_GUARD_RE.test(full) && !extractTrackingNumbers(full).length) return false;
  const hasTracking = extractTrackingNumbers(full).length > 0;
  const hasPickup = Boolean(extractPickupCode(full));
  if (hasTracking || hasPickup) return true;
  return /(?:菜鸟驿站|丰巢|物流详情|运单号|快递单号|取件成功|待取件|已签收|(?:已由)?(?:本人|收件人|客户)签收|办理签收|运输中|已入站|已离开.{1,16}发往)/.test(cleaned)
    || CARD_CARRIER_STATUS_RE.test(cleaned.split(/\r?\n/).find((l) => CARD_CARRIER_STATUS_RE.test(l.trim()))?.trim() ?? "");
}

export function parseParcelSignal(input: {
  text: string;
  desc?: string;
  sourceLabel?: string;
  origin: ParcelOrigin;
}): ParsedParcelSignal | null {
  const isScreenLike = input.origin === "screenshot" || input.origin === "screen_sync";
  const bodyText = isScreenLike ? stripParcelAdNoiseLines(input.text || "") : String(input.text || "");
  const combined = [input.sourceLabel ?? "", input.desc ?? "", bodyText].filter(Boolean).join("\n").trim();
  if (!combined) return null;
  if (isScreenLike && !looksLikeParcelScreenshot(bodyText, input.desc)) return null;
  if (!isScreenLike && !PARCEL_CONTEXT_RE.test(combined)) return null;

  const trackingNos = extractTrackingNumbers(combined);
  let pickupCode = extractPickupCode(combined);
  if (
    input.origin === "notify"
    && isParcelAdNoise(bodyText)
    && trackingNos.length === 0
    && !pickupCode
    && !PICKED_UP_RE.test(bodyText)
  ) {
    return null;
  }

  const station = extractStation(combined);
  const tail4 = trackingNos[0] ? trackingNos[0].slice(-4) : extractTail4(combined);
  const carrier = detectCarrier(combined, trackingNos[0]);
  const itemSummary = extractItemSummary(bodyText);
  const cntMatch = /(?:签收了|已签收|已取|取件成功)\s*(\d{1,2})\s*[个件]|(\d{1,2})\s*[个件](?:包裹|快递)?(?:已签收|签收成功|已取)/.exec(combined);
  const pickedUpCount = cntMatch ? Number(cntMatch[1] || cntMatch[2]) : undefined;

  let action: ParcelStatus | null = null;
  if (PICKED_UP_RE.test(combined)) {
    if (pickupCode) {
      const codeIdx = combined.toUpperCase().indexOf(pickupCode.toUpperCase());
      const beforeCode = codeIdx >= 0 ? combined.slice(Math.max(0, codeIdx - 24), codeIdx) : "";
      if (/(?:还有|另有|尚有|剩余).{0,16}(?:待取|未取)/.test(beforeCode)) {
        pickupCode = "";
      }
    }
    action = "picked_up";
  } else if (pickupCode || READY_PICKUP_RE.test(combined)) {
    action = "ready_for_pickup";
  } else if (trackingNos.length > 0 || (isScreenLike && IN_TRANSIT_RE.test(combined))) {
    action = "waiting_arrival";
  }

  if (!action) return null;
  if (
    input.origin === "notify" &&
    action === "waiting_arrival" &&
    trackingNos.length === 0 &&
    !tail4
  ) {
    return null;
  }

  const note = String(bodyText || input.desc || "").replace(/\s+/g, " ").trim().slice(0, 120);
  return {
    action,
    trackingNos,
    ...(tail4 ? { tail4 } : {}),
    ...(carrier ? { carrier } : {}),
    ...(pickupCode ? { pickupCode } : {}),
    ...(station ? { station } : {}),
    ...(itemSummary ? { itemSummary } : {}),
    ...(pickedUpCount && pickedUpCount >= 1 ? { pickedUpCount } : {}),
    note,
  };
}
