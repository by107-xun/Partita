import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { isLoopback } from "../access";
import { assertRelation, entityGraphReady } from "../memory/entityGraph";
import { dataPath } from "../paths";
import { writeFileAtomic } from "../system/atomicWrite";
import { privacyOn } from "../privacy";
import { appMdHm } from "../timezone";

export type ItemSightingSource = "camera_pc" | "camera_phone" | "user_photo" | "user_text";

export interface ItemLocationHistoryEntry {
  location: string;
  atMs: number;
  source: ItemSightingSource;
}

export interface ItemLocationRecord {
  id: string;
  item: string;
  aliases: string[];
  location: string;
  note: string;
  source: ItemSightingSource;
  seenAt: number;
  thumbFile?: string;
  history: ItemLocationHistoryEntry[];
}

interface ItemLocationStoreFile {
  version: 1;
  items: ItemLocationRecord[];
}

const MAX_ITEMS = 120;
const MAX_THUMB_BYTES = 4 * 1024 * 1024;
const SAFE_THUMB_ID_RE = /^[a-zA-Z0-9_-]{4,48}$/;

interface ItemSpec {
  canonical: string;
  aliases: string[];
}

const KNOWN_ITEMS: readonly ItemSpec[] = [
  { canonical: "钥匙", aliases: ["家门钥匙", "宿舍钥匙", "车钥匙", "钥匙串"] },
  { canonical: "门禁卡", aliases: ["门卡", "房卡", "电梯卡"] },
  { canonical: "校园卡", aliases: ["饭卡", "一卡通", "学生卡"] },
  { canonical: "身份证", aliases: ["证件", "居民身份证"] },
  { canonical: "护照", aliases: ["通行证", "港澳通行证"] },
  { canonical: "学生证", aliases: ["准考证", "工作证", "工牌"] },
  { canonical: "银行卡", aliases: ["信用卡", "储蓄卡", "医保卡", "社保卡"] },
  { canonical: "耳机", aliases: ["蓝牙耳机", "无线耳机", "有线耳机", "耳塞", "耳机盒", "airpods", "buds", "头戴式耳机"] },
  { canonical: "充电器", aliases: ["充电头", "电源适配器", "快充头", "插头"] },
  { canonical: "充电宝", aliases: ["移动电源"] },
  { canonical: "数据线", aliases: ["充电线", "type-c线", "usb线", "电源线"] },
  { canonical: "眼镜", aliases: ["近视镜", "墨镜", "眼镜盒", "防蓝光眼镜"] },
  { canonical: "手表", aliases: ["手环", "表带", "手表充电器"] },
  { canonical: "U盘", aliases: ["u盘", "优盘", "闪存盘", "移动硬盘", "硬盘", "读卡器", "sd卡"] },
  { canonical: "钱包", aliases: ["卡包", "零钱包", "票夹"] },
  { canonical: "雨伞", aliases: ["遮阳伞", "折叠伞", "晴雨伞"] },
  { canonical: "水杯", aliases: ["保温杯", "杯子", "水壶", "咖啡杯"] },
  { canonical: "遥控器", aliases: ["空调遥控器", "电视遥控器", "灯遥控器"] },
  { canonical: "鼠标", aliases: ["无线鼠标", "鼠标接收器"] },
  { canonical: "手写笔", aliases: ["电容笔", "apple pencil", "触控笔"] },
  { canonical: "笔记本", aliases: ["本子", "记事本", "手账本"] },
  { canonical: "文件夹", aliases: ["资料袋", "文件袋", "档案袋", "纸质材料", "打印稿", "汇报材料"] },
  { canonical: "发票", aliases: ["收据", "报销单", "合同", "盖章材料"] },
  { canonical: "药盒", aliases: ["药", "药品", "眼药水", "创可贴", "维生素"] },
  { canonical: "背包", aliases: ["双肩包", "书包", "电脑包", "挎包", "帆布包"] },
  { canonical: "平板", aliases: ["ipad", "kindle", "电纸书"] },
  { canonical: "手柄", aliases: ["switch", "游戏手柄", "掌机"] },
  { canonical: "唇膏", aliases: ["润唇膏", "护手霜", "口红", "梳子", "发圈"] },
];

const PLACE_ANCHOR_RE =
  /(?:书桌|桌面|桌上|桌角|桌边|桌子|床头柜|床头|床上|床边|枕头边|显示器|屏幕|键盘|鼠标垫|电脑|主机|茶几|沙发|玄关|鞋柜|门边|门口|衣柜|柜子|抽屉|架子|书架|置物架|窗台|阳台|洗手台|卫生间|厨房|餐桌|包里|背包里|书包里|抽屉里|盒子里|袋子里|口袋里|左边|右边|左侧|右侧|旁边|上面|下面|里面|角落|夹层|隔层)/;

const EXPLICIT_STORE_RE =
  /(?:我把|刚刚把|刚把|顺便记一下|帮我记[一下住]?|记住[：:]?\s*)([^，,。！？!?\s]{1,18}?)(?:放|摆|塞|收|留|搁|扔|压)(?:在|到|进|于)?([^，,。！？!?]{2,34}?)(?:了|啦|哦|呀|吧)?(?:$|[，,。！？!?])/;

const SIMPLE_PUT_RE =
  /^([^，,。！？!?]{2,14}?)(?:我)?(?:放|摆|塞|收|搁)(?:在|到|进)([^，,。！？!?]{2,32}?)(?:了|啦|哦|呀)?(?:$|[，,。！？!?])/;

const ITEM_QUERY_RE =
  /(?:放哪|在哪[里儿]?|去哪[里儿]?|找不到|不见了|弄丢|看见(?:我的)?|见过(?:我的)?|记得.{0,12}(?:放|位置|在哪)|最后一次.{0,8}(?:见|看到)|帮我找(?:一下|找)?|物品(?:位置|记忆|台账))/;

let fileOverride: string | null = null;
let thumbDirOverride: string | null = null;
let cache: ItemLocationStoreFile | null = null;

export function _setItemLocationFilesForTest(jsonPath: string | null, thumbDir: string | null = null): void {
  fileOverride = jsonPath;
  thumbDirOverride = thumbDir;
  cache = null;
}

function storePath(): string {
  return fileOverride ?? dataPath("item-locations.json");
}

function thumbsDir(): string {
  return thumbDirOverride ?? dataPath("item-thumbs");
}

function loadStore(): ItemLocationStoreFile {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<ItemLocationStoreFile>;
    cache = {
      version: 1,
      items: Array.isArray(raw.items) ? raw.items.filter((x) => x && typeof x.item === "string" && typeof x.location === "string") : [],
    };
    return cache;
  } catch {
    cache = { version: 1, items: [] };
    return cache;
  }
}

function saveStore(st: ItemLocationStoreFile): void {
  cache = st;
  try {
    writeFileAtomic(storePath(), JSON.stringify(st, null, 2));
  } catch {  }
}

export function normalizeItemName(raw: string): { canonical: string; aliases: string[] } | null {
  const s = String(raw || "")
    .replace(/^(?:我的|那个|这个|那把|那张|那副|那支|那只|那盒|那袋|那个小|一对|一副|一把|一张)/, "")
    .replace(/[的地得呀啊哦吧呢了]$/, "")
    .trim();
  if (s.length < 1 || s.length > 22) return null;
  const low = s.toLowerCase();
  for (const spec of KNOWN_ITEMS) {
    if (spec.canonical.toLowerCase() === low || spec.aliases.some((a) => a.toLowerCase() === low)) {
      return { canonical: spec.canonical, aliases: [spec.canonical, ...spec.aliases, s].filter((v, i, a) => a.indexOf(v) === i) };
    }
  }
  for (const spec of KNOWN_ITEMS) {
    if (low.includes(spec.canonical.toLowerCase()) || spec.aliases.some((a) => a.length >= 2 && low.includes(a.toLowerCase()))) {
      return { canonical: spec.canonical, aliases: [spec.canonical, ...spec.aliases, s].filter((v, i, a) => a.indexOf(v) === i) };
    }
  }
  return s.length >= 2 ? { canonical: s, aliases: [s] } : null;
}

function persistThumbnail(
  id: string,
  opts: { frameRef?: string; imageDataUrl?: string },
): string | undefined {
  const dir = thumbsDir();
  try {
    if (opts.imageDataUrl && opts.imageDataUrl.startsWith("data:image/")) {
      const m = /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i.exec(opts.imageDataUrl);
      if (!m) return undefined;
      const ext = m[1].toLowerCase() === "jpeg" ? "jpg" : m[1].toLowerCase();
      const buf = Buffer.from(m[2], "base64");
      if (!buf.length || buf.length > MAX_THUMB_BYTES) return undefined;
      fs.mkdirSync(dir, { recursive: true });
      const fname = `${id}.${ext}`;
      fs.writeFileSync(path.join(dir, fname), buf);
      return fname;
    }
    if (opts.frameRef && /^\d{4}-\d{2}-\d{2}\/[A-Za-z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/i.test(opts.frameRef)) {
      const root = path.resolve(dataPath("ambient-frames"));
      const src = path.resolve(root, opts.frameRef);
      if (src.startsWith(root + path.sep) && fs.existsSync(src)) {
        const st = fs.statSync(src);
        if (st.isFile() && st.size > 0 && st.size <= MAX_THUMB_BYTES) {
          fs.mkdirSync(dir, { recursive: true });
          const ext = path.extname(src).replace(/^\./, "").toLowerCase() || "jpg";
          const fname = `${id}.${ext}`;
          fs.copyFileSync(src, path.join(dir, fname));
          return fname;
        }
      }
    }
  } catch {  }
  return undefined;
}

function makeItemId(canonical: string): string {
  return `it_${crypto.createHash("sha1").update(canonical.toLowerCase()).digest("hex").slice(0, 12)}`;
}

export function upsertItemLocation(input: {
  item: string;
  location: string;
  note?: string;
  source: ItemSightingSource;
  nowMs?: number;
  frameRef?: string;
  imageDataUrl?: string;
}): ItemLocationRecord | null {
  if (privacyOn()) return null;
  const norm = normalizeItemName(input.item);
  const loc = String(input.location || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!norm || loc.length < 2) return null;
  const now = input.nowMs ?? Date.now();
  const st = loadStore();
  const id = makeItemId(norm.canonical);
  const thumbFile = persistThumbnail(id, { frameRef: input.frameRef, imageDataUrl: input.imageDataUrl });

  const idx = st.items.findIndex((x) => x.id === id || x.item.toLowerCase() === norm.canonical.toLowerCase());
  let rec: ItemLocationRecord;
  if (idx >= 0) {
    const prev = st.items[idx];
    const history = [...(prev.history ?? [])];
    if (prev.location && prev.location !== loc) {
      history.unshift({ location: prev.location, atMs: prev.seenAt, source: prev.source });
    }
    rec = {
      id: prev.id,
      item: prev.item,
      aliases: [...new Set([...prev.aliases, ...norm.aliases])].slice(0, 16),
      location: loc,
      note: (input.note || prev.note || "").trim().slice(0, 140),
      source: input.source,
      seenAt: now,
      thumbFile: thumbFile ?? prev.thumbFile,
      history: history.slice(0, 3),
    };
    st.items.splice(idx, 1);
  } else {
    rec = {
      id,
      item: norm.canonical,
      aliases: norm.aliases.slice(0, 16),
      location: loc,
      note: (input.note || "").trim().slice(0, 140),
      source: input.source,
      seenAt: now,
      ...(thumbFile ? { thumbFile } : {}),
      history: [],
    };
  }
  st.items.unshift(rec);
  if (st.items.length > MAX_ITEMS) st.items = st.items.slice(0, MAX_ITEMS);
  saveStore(st);

  if (entityGraphReady()) {
    try {
      assertRelation({
        subject: { kind: "item", name: rec.item, aliases: rec.aliases },
        predicate: "device_area",
        objectValue: rec.location,
        sourceChannel: `item_loc:${input.source}`,
        confidence: input.source.startsWith("user_") ? 0.96 : 0.84,
        evidenceRef: rec.note || rec.location,
        nowMs: now,
      });
    } catch {  }
  }
  return rec;
}

const WORN_OR_HELD_PREFIX_RE =
  /(?:佩?戴着?|正戴着?|戴一副|挂在(?:耳朵?|脖子)上|架在鼻梁上|手[里中]?拿着?|双手拿着?|手持|握着|穿着|背着|挎着|提着|拎着)/;
const WORN_OR_HELD_SUFFIX_RE =
  /^(?:戴在|挂在(?:耳|脖)|握在手|拿在手|穿在身|背在身)/;
const BACKGROUND_OR_ENUM_LOC_RE =
  /^(?:背景[为是]|画面背景|身后[为是]?|远处|室内环境|环境[为是]|整体背景|可见|可以看到|能看到|画面里?有)/;
const SPATIAL_PREPOSITION_RE =
  /(?:桌|台|柜|架|床|椅|沙发|茶几|玄关|门边|门口|窗台|阳台|包里|抽屉|盒子里|袋子里|口袋里|左边|右边|左侧|右侧|旁边|上面|下面|里面|角落|夹层|隔层|显示器|屏幕|键盘|鼠标垫|电脑)/;

function isWornOrHeldMention(clause: string, matchedTerm: string): boolean {
  const lowClause = clause.toLowerCase();
  const idx = lowClause.indexOf(matchedTerm.toLowerCase());
  if (idx < 0) return false;
  const before = clause.slice(Math.max(0, idx - 12), idx);
  const after = clause.slice(idx + matchedTerm.length, idx + matchedTerm.length + 10);
  if (WORN_OR_HELD_PREFIX_RE.test(before)) return true;
  if (WORN_OR_HELD_SUFFIX_RE.test(after)) return true;
  return false;
}

function cleanExtractedVisualLocation(raw: string): string {
  const loc = String(raw || "")
    .replace(/^(?:画面中?|可以看到|可见|桌前|镜头里|此时|旁边|还有|以及|另外|其中|一只|一个|一把|一张|一副|放着|摆着|有)+/, "")
    .replace(/[的地得着了]$/, "")
    .trim();
  if (loc.length < 2) return "";
  if (BACKGROUND_OR_ENUM_LOC_RE.test(loc)) return "";
  const enumParts = loc.split(/[、和与]/).filter((x) => x.trim().length >= 2);
  if (enumParts.length >= 3 && !/(?:上|旁|旁边|左侧|右侧|左边|右边|里|内|角|边|前|后)$/.test(loc)) {
    return "";
  }
  if (!SPATIAL_PREPOSITION_RE.test(loc)) return "";
  return loc.slice(0, 42);
}

export function extractVisualItemSightings(text: string): Array<{ item: string; location: string }> {
  const full = String(text || "").replace(/\s+/g, " ").trim();
  if (!full || !PLACE_ANCHOR_RE.test(full)) return [];
  const sentences = full.split(/[。！？!?\n；;]+/).map((s) => s.trim()).filter(Boolean);
  const out: Array<{ item: string; location: string }> = [];
  const seen = new Set<string>();

  for (const sent of sentences) {
    if (!PLACE_ANCHOR_RE.test(sent)) continue;
    const clauses = sent.split(/[，,]+/).map((c) => c.trim()).filter(Boolean);
    const sentLow = sent.toLowerCase();
    for (const spec of KNOWN_ITEMS) {
      if (seen.has(spec.canonical)) continue;
      const terms = [spec.canonical, ...spec.aliases];
      const matchedTerm = terms.find((t) => sentLow.includes(t.toLowerCase()));
      if (!matchedTerm) continue;

      const itemClause = clauses.find((c) => c.toLowerCase().includes(matchedTerm.toLowerCase())) ?? sent;
      if (isWornOrHeldMention(itemClause, matchedTerm)) continue;
      if (BACKGROUND_OR_ENUM_LOC_RE.test(itemClause) && !/(?:放|摆|位于|靠在|挂在|收在|塞在|压在|搁在|上[有放摆]|旁[边有放摆]|里[有放摆])/.test(itemClause)) {
        continue;
      }

      const esc = matchedTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const afterRe = new RegExp(`${esc}[^，,。]{0,8}?(?:放|摆|位于|在|压在|挂在|收在|靠在|搁在)(?:在|于|到)?([^，,。]{2,26})`, "i");
      const beforeRe = new RegExp(`([^，,。]{2,24}?(?:上|旁|旁边|左侧|右侧|左边|右边|里|内|角|边|前|后))[^，,。]{0,8}?(?:有|放着?|摆着?|搁着?|靠着?|挂着?|还?有一?[个只把副张件]?)?[^，,。]{0,4}?${esc}`, "i");
      let loc = "";
      const mBefore = beforeRe.exec(itemClause);
      if (mBefore && PLACE_ANCHOR_RE.test(mBefore[1])) {
        loc = cleanExtractedVisualLocation(mBefore[1]);
      }
      if (!loc) {
        const mAfter = afterRe.exec(itemClause);
        if (mAfter && PLACE_ANCHOR_RE.test(mAfter[1])) {
          loc = cleanExtractedVisualLocation(mAfter[1]);
        }
      }
      if (!loc && PLACE_ANCHOR_RE.test(itemClause) && /(?:放|摆|位于|在|挂|靠|压|搁|上|旁|里|角|边|左|右)/.test(itemClause)) {
        const withoutItem = itemClause.replace(new RegExp(esc, "gi"), "").trim();
        loc = cleanExtractedVisualLocation(withoutItem);
      }
      if (loc.length >= 2) {
        seen.add(spec.canonical);
        out.push({ item: spec.canonical, location: loc });
      }
    }
  }
  return out.slice(0, 4);
}

export function recordItemsFromVisualObservation(input: {
  title?: string;
  summary?: string;
  text?: string;
  via: "pc" | "phone";
  source?: ItemSightingSource;
  frameRef?: string;
  imageDataUrl?: string;
  nowMs?: number;
}): ItemLocationRecord[] {
  if (privacyOn()) return [];
  const combined = [input.title, input.summary, input.text].filter(Boolean).join("。");
  const hits = extractVisualItemSightings(combined);
  if (!hits.length) return [];
  const source: ItemSightingSource = input.source ?? (input.via === "phone" ? "camera_phone" : "camera_pc");
  const saved: ItemLocationRecord[] = [];
  for (const h of hits) {
    const rec = upsertItemLocation({
      item: h.item,
      location: h.location,
      note: (input.summary || input.title || "").slice(0, 120),
      source,
      nowMs: input.nowMs,
      frameRef: input.frameRef,
      imageDataUrl: input.imageDataUrl,
    });
    if (rec) saved.push(rec);
  }
  if (saved.length) {
    console.log(`[物品定位记忆] 从${input.via === "phone" ? "手机" : "桌前"}画面记住 ${saved.map((x) => `${x.item}→${x.location}`).join("；")}`);
  }
  return saved;
}

export function recordItemsFromUserPlacement(input: {
  said: string;
  visionSummary?: string;
  imageDataUrl?: string;
  nowMs?: number;
}): ItemLocationRecord[] {
  if (privacyOn()) return [];
  const said = String(input.said || "").trim();
  const saved: ItemLocationRecord[] = [];
  const source: ItemSightingSource = input.imageDataUrl ? "user_photo" : "user_text";

  const m = EXPLICIT_STORE_RE.exec(said) || SIMPLE_PUT_RE.exec(said);
  if (m) {
    const rawItem = m[1].trim();
    const rawLoc = m[2].trim();
    if (rawItem.length >= 1 && rawLoc.length >= 2 && !/^(?:这|那|这里|那里)$/.test(rawLoc)) {
      const rec = upsertItemLocation({
        item: rawItem,
        location: rawLoc,
        note: [said, input.visionSummary].filter(Boolean).join("｜").slice(0, 140),
        source,
        nowMs: input.nowMs,
        imageDataUrl: input.imageDataUrl,
      });
      if (rec) saved.push(rec);
    }
  }

  if (!saved.length && input.imageDataUrl && input.visionSummary) {
    const hints = extractVisualItemSightings(`${said}。${input.visionSummary}`);
    for (const h of hints) {
      const rec = upsertItemLocation({
        item: h.item,
        location: h.location,
        note: [said, input.visionSummary].filter(Boolean).join("｜").slice(0, 140),
        source: "user_photo",
        nowMs: input.nowMs,
        imageDataUrl: input.imageDataUrl,
      });
      if (rec) saved.push(rec);
    }
  }

  if (saved.length) {
    console.log(`[物品定位记忆] 按主人交代记下：${saved.map((x) => `${x.item}→${x.location}`).join("；")}`);
  }
  return saved;
}

export function listItemLocations(limit = 40): ItemLocationRecord[] {
  if (privacyOn()) return [];
  return loadStore().items.slice(0, limit);
}

export function deleteItemLocation(id: string): boolean {
  const st = loadStore();
  const idx = st.items.findIndex((x) => x.id === id);
  if (idx < 0) return false;
  const [removed] = st.items.splice(idx, 1);
  saveStore(st);
  if (removed.thumbFile) {
    try { fs.rmSync(path.join(thumbsDir(), removed.thumbFile), { force: true }); } catch {  }
  }
  return true;
}

export function isItemLocationQuery(text: string): boolean {
  return ITEM_QUERY_RE.test(String(text || ""));
}

export function queryItemLocationContext(
  queryText: string,
  _nowMs = Date.now(),
): { text: string; matches: ItemLocationRecord[]; thumbUrl?: string } {
  if (privacyOn()) return { text: "", matches: [] };
  const q = String(queryText || "").trim();
  if (!q || !isItemLocationQuery(q)) return { text: "", matches: [] };
  const all = loadStore().items;
  if (!all.length) return { text: "", matches: [] };

  const qLow = q.toLowerCase();
  const exact: ItemLocationRecord[] = [];
  for (const rec of all) {
    const keys = [rec.item, ...rec.aliases].filter((k) => k.length >= 1);
    if (keys.some((k) => qLow.includes(k.toLowerCase()))) {
      exact.push(rec);
    }
  }

  const matches = exact.length
    ? exact.slice(0, 3)
    : /哪些东西|物品(?:位置|记忆|台账)|都记得.*放哪/.test(q)
      ? all.slice(0, 5)
      : [];
  if (!matches.length) return { text: "", matches: [] };

  const srcLabel: Record<ItemSightingSource, string> = {
    camera_pc: "桌前镜头",
    camera_phone: "手机镜头",
    user_photo: "你的随手拍",
    user_text: "你亲口说过",
  };
  const lines = matches.map((m) => {
    const prev = m.history[0] ? `（此前在：${m.history[0].location}）` : "";
    return `· ${m.item}：最近一次在「${m.location}」（${appMdHm(m.seenAt)} · ${srcLabel[m.source]}）${prev}`;
  });
  const top = matches[0];
  const thumbUrl = top.thumbFile ? `/api/item-memory/thumb/${top.id}` : undefined;
  return {
    text: `【视觉物品定位记忆（本机台账，回答时直接说出位置与看到的时间，别编未记录的细节）】\n${lines.join("\n")}`,
    matches,
    ...(thumbUrl ? { thumbUrl } : {}),
  };
}

export async function handleItemLocationHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (!url.pathname.startsWith("/api/item-memory")) return false;
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors).end();
    return true;
  }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, cors).end("Forbidden");
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/item-memory") {
    res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ok: true, privacyMasked: privacyOn(), items: listItemLocations(60) }));
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/item-memory") {
    let raw = "";
    for await (const chunk of req) {
      raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (raw.length > 16_384) break;
    }
    let body: { item?: string; location?: string; note?: string } = {};
    try { body = JSON.parse(raw || "{}") as typeof body; } catch {  }
    if (privacyOn()) {
      res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "隐私模式开启中，已暂停写入物品台账" }));
      return true;
    }
    const rec = upsertItemLocation({
      item: String(body.item || "").trim(),
      location: String(body.location || "").trim(),
      note: String(body.note || "").trim(),
      source: "user_text",
    });
    res.writeHead(rec ? 200 : 400, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(rec ? { ok: true, record: rec, items: listItemLocations(60) } : { ok: false, error: "请填写有效的物品名称与摆放位置" }));
    return true;
  }

  const thumbMatch = /^\/api\/item-memory\/thumb\/([a-zA-Z0-9_-]{4,48})$/.exec(url.pathname);
  if (req.method === "GET" && thumbMatch) {
    if (privacyOn()) { res.writeHead(403, cors).end("Privacy mode"); return true; }
    const id = thumbMatch[1];
    if (!SAFE_THUMB_ID_RE.test(id)) { res.writeHead(400, cors).end("Bad id"); return true; }
    const rec = loadStore().items.find((x) => x.id === id);
    if (!rec?.thumbFile) { res.writeHead(404, cors).end("Not found"); return true; }
    const dir = path.resolve(thumbsDir());
    const full = path.resolve(dir, rec.thumbFile);
    if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) {
      res.writeHead(404, cors).end("Not found");
      return true;
    }
    const ext = path.extname(full).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    res.writeHead(200, { ...cors, "Content-Type": mime, "Cache-Control": "private, max-age=300" });
    res.end(fs.readFileSync(full));
    return true;
  }

  const delMatch = /^\/api\/item-memory\/([a-zA-Z0-9_-]{4,48})$/.exec(url.pathname);
  if (req.method === "DELETE" && delMatch) {
    const ok = deleteItemLocation(delMatch[1]);
    res.writeHead(ok ? 200 : 404, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok }));
    return true;
  }

  return false;
}
