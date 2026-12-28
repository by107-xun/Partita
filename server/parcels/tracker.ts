import crypto from "node:crypto";
import { detectCarrier, extractPickupCode, extractStation } from "./parser";
import type {
  ParcelRecord,
  ParcelStatus,
  TrackingConfig,
  TrackingProviderId,
  TrackingQueryResult,
  TrackingTraceItem,
} from "./types";

const CARRIER_CODE_KUAIDI100: Record<string, string> = {
  顺丰: "shunfeng",
  京东物流: "jd",
  圆通: "yuantong",
  中通: "zhongtong",
  申通: "shentong",
  韵达: "yunda",
  极兔: "jtexpress",
  德邦: "debangkuaidi",
  邮政EMS: "ems",
  菜鸟速递: "danniao",
};

const CARRIER_CODE_KDNIAO: Record<string, string> = {
  顺丰: "SF",
  京东物流: "JD",
  圆通: "YTO",
  中通: "ZTO",
  申通: "STO",
  韵达: "YD",
  极兔: "JTSD",
  德邦: "DBL",
  邮政EMS: "EMS",
  菜鸟速递: "DNWL",
};

const STATION_ARRIVED_TRACE_RE =
  /(?:已被|已由|已暂存|已放入|已到达|已送达|已代收).{0,16}(?:驿站|菜鸟|丰巢|快递柜|代收点|近邻宝|兔喜|妈妈驿站|快递超市|物业|门卫|自提点|代办点)|(?:驿站|菜鸟|丰巢|快递柜|代收点|近邻宝|兔喜).{0,10}(?:已代收|代收成功|已入库|已入柜|待取件)|凭取件码|请及时取件|请尽快取件/;

const SIGNED_OFF_TRACE_RE =
  /(?:本人|已由本人|客户|收件人)签收|凭取件码签收|已取件|取件成功|已出库|包裹已取出|签收成功|已签收(?!.*(?:驿站|菜鸟|丰巢|快递柜|代收点|近邻宝|兔喜|妈妈驿站)代收)/;

export function classifyTrackingTraces(
  traces: readonly TrackingTraceItem[],
  providerStateHint?: "signed" | "arrived" | "transit",
): {
  state: ParcelStatus;
  latestText: string;
  latestTime: string;
  station: string;
  pickupCode: string;
} {
  if (!traces.length) {
    return {
      state: providerStateHint === "signed" ? "picked_up" : providerStateHint === "arrived" ? "ready_for_pickup" : "waiting_arrival",
      latestText: "",
      latestTime: "",
      station: "",
      pickupCode: "",
    };
  }
  const first = traces[0];
  const last = traces[traces.length - 1];
  const latest =
    first.time && last.time && first.time < last.time ? last : first;
  const recentWindow = latest === first ? traces.slice(0, 3) : traces.slice(-3).reverse();
  const latestText = latest.text.replace(/\s+/g, " ").trim();
  const joinedRecent = recentWindow.map((t) => t.text).join("\n");

  const station = extractStation(joinedRecent);
  const pickupCode = extractPickupCode(joinedRecent);

  if (SIGNED_OFF_TRACE_RE.test(latestText)) {
    return { state: "picked_up", latestText, latestTime: latest.time, station, pickupCode };
  }
  if (STATION_ARRIVED_TRACE_RE.test(latestText) || pickupCode) {
    return { state: "ready_for_pickup", latestText, latestTime: latest.time, station, pickupCode };
  }
  if (providerStateHint === "signed") {
    return { state: "picked_up", latestText, latestTime: latest.time, station, pickupCode };
  }
  return { state: "waiting_arrival", latestText, latestTime: latest.time, station, pickupCode };
}

export function resolveTrackingConfig(
  saved?: Partial<TrackingConfig> | null,
  env: Record<string, string | undefined> = process.env,
): TrackingConfig {
  const phoneLast4 = (saved?.phoneLast4 || env.PARCEL_PHONE_LAST4 || "").replace(/\D/g, "").slice(-4);
  if (saved?.provider && saved.provider !== "none" && saved.apiKey?.trim()) {
    return {
      provider: saved.provider,
      apiKey: saved.apiKey.trim(),
      customerId: saved.customerId?.trim() || undefined,
      ...(phoneLast4 ? { phoneLast4 } : {}),
    };
  }
  if (env.KUAIDI100_KEY && env.KUAIDI100_CUSTOMER) {
    return {
      provider: "kuaidi100",
      apiKey: env.KUAIDI100_KEY.trim(),
      customerId: env.KUAIDI100_CUSTOMER.trim(),
      ...(phoneLast4 ? { phoneLast4 } : {}),
    };
  }
  if (env.KDNIAO_ID && env.KDNIAO_KEY) {
    return {
      provider: "kdniao",
      apiKey: env.KDNIAO_KEY.trim(),
      customerId: env.KDNIAO_ID.trim(),
      ...(phoneLast4 ? { phoneLast4 } : {}),
    };
  }
  if (env.EXPRESS_APPCODE) {
    return {
      provider: "alicloud",
      apiKey: env.EXPRESS_APPCODE.trim(),
      ...(phoneLast4 ? { phoneLast4 } : {}),
    };
  }
  if (env.ALAPI_TOKEN) {
    return {
      provider: "alapi",
      apiKey: env.ALAPI_TOKEN.trim(),
      ...(phoneLast4 ? { phoneLast4 } : {}),
    };
  }
  return { provider: "none", ...(phoneLast4 ? { phoneLast4 } : {}) };
}

export const WAITING_POLL_INTERVAL_MS = 2 * 3_600_000;
export const READY_POLL_INTERVAL_MS = 60 * 60_000;

export function dueParcelsForPoll(
  parcels: readonly ParcelRecord[],
  now = Date.now(),
  maxBatch = 3,
): ParcelRecord[] {
  return parcels
    .filter((p) => {
      if (!p.trackingNo || p.status === "picked_up") return false;
      const interval = p.status === "ready_for_pickup" ? READY_POLL_INTERVAL_MS : WAITING_POLL_INTERVAL_MS;
      return !p.lastCheckedAt || now - p.lastCheckedAt >= interval;
    })
    .sort((a, b) => (a.lastCheckedAt ?? 0) - (b.lastCheckedAt ?? 0))
    .slice(0, maxBatch);
}

export type TrackingFetch = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

function carrierCodeFor(provider: TrackingProviderId, carrier: string, trackingNo: string): string {
  const c = carrier || detectCarrier("", trackingNo);
  if (provider === "kuaidi100") return CARRIER_CODE_KUAIDI100[c] ?? "";
  if (provider === "kdniao") return CARRIER_CODE_KDNIAO[c] ?? "";
  return "";
}

export async function queryParcelTracking(
  input: { trackingNo: string; carrier?: string },
  cfg: TrackingConfig,
  fetchFn: TrackingFetch = fetch as unknown as TrackingFetch,
): Promise<TrackingQueryResult> {
  const no = String(input.trackingNo || "").replace(/[\s-]/g, "").toUpperCase();
  const carrier = input.carrier || detectCarrier("", no);
  if (!no) return { ok: false, provider: cfg.provider, state: "waiting_arrival", traces: [], error: "缺少快递单号" };
  if (cfg.provider === "none" || !cfg.apiKey) {
    return { ok: false, provider: "none", carrier, state: "waiting_arrival", traces: [], error: "未配置物流查询密钥" };
  }

  try {
    if (cfg.provider === "kuaidi100") {
      if (!cfg.customerId) {
        return { ok: false, provider: "kuaidi100", carrier, state: "waiting_arrival", traces: [], error: "缺少快递100 customer" };
      }
      const com = carrierCodeFor("kuaidi100", carrier, no);
      if (!com) {
        return { ok: false, provider: "kuaidi100", carrier, state: "waiting_arrival", traces: [], error: "无法识别该单号所属快递公司编码" };
      }
      const paramObj: Record<string, string> = { com, num: no };
      if (cfg.phoneLast4) paramObj.phone = cfg.phoneLast4;
      const param = JSON.stringify(paramObj);
      const sign = crypto.createHash("md5").update(param + cfg.apiKey + cfg.customerId).digest("hex").toUpperCase();
      const body = new URLSearchParams({ customer: cfg.customerId, sign, param });
      const res = await fetchFn("https://poll.kuaidi100.com/poll/query.do", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return { ok: false, provider: "kuaidi100", carrier, state: "waiting_arrival", traces: [], error: `HTTP ${res.status}` };
      const j = (await res.json()) as { status?: string; message?: string; state?: string; data?: Array<{ ftime?: string; time?: string; context?: string }> };
      if (j.status !== "200" && !Array.isArray(j.data)) {
        return { ok: false, provider: "kuaidi100", carrier, state: "waiting_arrival", traces: [], error: j.message || "快递100未返回轨迹" };
      }
      const traces: TrackingTraceItem[] = (j.data ?? []).map((d) => ({ time: String(d.ftime || d.time || ""), text: String(d.context || "") })).filter((t) => t.text);
      const hint = j.state === "3" ? "signed" : undefined;
      const cls = classifyTrackingTraces(traces, hint);
      return { ok: true, provider: "kuaidi100", carrier, traces, ...cls };
    }

    if (cfg.provider === "kdniao") {
      if (!cfg.customerId) {
        return { ok: false, provider: "kdniao", carrier, state: "waiting_arrival", traces: [], error: "缺少快递鸟 EBusinessID" };
      }
      const shipper = carrierCodeFor("kdniao", carrier, no);
      if (!shipper) {
        return { ok: false, provider: "kdniao", carrier, state: "waiting_arrival", traces: [], error: "无法识别该单号所属快递鸟公司码" };
      }
      const reqObj: Record<string, string> = { ShipperCode: shipper, LogisticCode: no };
      if (cfg.phoneLast4) reqObj.CustomerName = cfg.phoneLast4;
      const reqData = JSON.stringify(reqObj);
      const md5Hex = crypto.createHash("md5").update(reqData + cfg.apiKey).digest("hex");
      const dataSign = Buffer.from(md5Hex, "utf8").toString("base64");
      const body = new URLSearchParams({
        RequestData: reqData,
        EBusinessID: cfg.customerId,
        RequestType: "1002",
        DataSign: dataSign,
        DataType: "2",
      });
      const res = await fetchFn("https://api.kdniao.com/Ebusiness/EbusinessOrderHandle.aspx", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
        body: body.toString(),
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return { ok: false, provider: "kdniao", carrier, state: "waiting_arrival", traces: [], error: `HTTP ${res.status}` };
      const j = (await res.json()) as { Success?: boolean; Reason?: string; State?: string; Traces?: Array<{ AcceptTime?: string; AcceptStation?: string }> };
      if (!j.Success) {
        return { ok: false, provider: "kdniao", carrier, state: "waiting_arrival", traces: [], error: j.Reason || "快递鸟查询失败" };
      }
      const traces: TrackingTraceItem[] = (j.Traces ?? []).map((d) => ({ time: String(d.AcceptTime || ""), text: String(d.AcceptStation || "") })).filter((t) => t.text);
      const hint = j.State === "3" ? "signed" : undefined;
      const cls = classifyTrackingTraces(traces, hint);
      return { ok: true, provider: "kdniao", carrier, traces, ...cls };
    }

    if (cfg.provider === "alicloud") {
      const noParam = carrier === "顺丰" && cfg.phoneLast4 ? `${no}:${cfg.phoneLast4}` : no;
      const u = new URL("https://wuliu.market.alicloudapi.com/kdi");
      u.searchParams.set("no", noParam);
      const res = await fetchFn(u.toString(), {
        method: "GET",
        headers: { Authorization: `APPCODE ${cfg.apiKey}` },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return { ok: false, provider: "alicloud", carrier, state: "waiting_arrival", traces: [], error: `HTTP ${res.status}` };
      const j = (await res.json()) as { status?: string; msg?: string; result?: { expName?: string; deliverystatus?: string; list?: Array<{ time?: string; status?: string }> } };
      if (j.status !== "0" || !j.result) {
        return { ok: false, provider: "alicloud", carrier, state: "waiting_arrival", traces: [], error: j.msg || "阿里云查单失败" };
      }
      const traces: TrackingTraceItem[] = (j.result.list ?? []).map((d) => ({ time: String(d.time || ""), text: String(d.status || "") })).filter((t) => t.text);
      const hint = j.result.deliverystatus === "3" ? "signed" : undefined;
      const cls = classifyTrackingTraces(traces, hint);
      return { ok: true, provider: "alicloud", carrier: j.result.expName || carrier, traces, ...cls };
    }

    if (cfg.provider === "alapi") {
      const u = new URL("https://v2.alapi.cn/api/kd");
      u.searchParams.set("token", cfg.apiKey);
      u.searchParams.set("number", no);
      if (cfg.phoneLast4) u.searchParams.set("phone", cfg.phoneLast4);
      const res = await fetchFn(u.toString(), { method: "GET", signal: AbortSignal.timeout(12_000) });
      if (!res.ok) return { ok: false, provider: "alapi", carrier, state: "waiting_arrival", traces: [], error: `HTTP ${res.status}` };
      const j = (await res.json()) as { code?: number; msg?: string; data?: { state?: number; info?: Array<{ time?: string; content?: string }> } };
      if (j.code !== 200 || !j.data) {
        return { ok: false, provider: "alapi", carrier, state: "waiting_arrival", traces: [], error: j.msg || "ALAPI 查单失败" };
      }
      const traces: TrackingTraceItem[] = (j.data.info ?? []).map((d) => ({ time: String(d.time || ""), text: String(d.content || "") })).filter((t) => t.text);
      const hint = j.data.state === 3 ? "signed" : undefined;
      const cls = classifyTrackingTraces(traces, hint);
      return { ok: true, provider: "alapi", carrier, traces, ...cls };
    }
  } catch (e) {
    return {
      ok: false,
      provider: cfg.provider,
      carrier,
      state: "waiting_arrival",
      traces: [],
      error: e instanceof Error ? e.message : "网络请求失败",
    };
  }

  return { ok: false, provider: cfg.provider, carrier, state: "waiting_arrival", traces: [], error: "不支持的物流查询平台" };
}
