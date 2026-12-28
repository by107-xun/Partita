import { createHash } from "node:crypto";

interface XmlNode { name: string; attrs: Record<string, string>; text: string; children: XmlNode[] }
export interface MomentAsset { url: string; key: string; token: string; encIdx: string; md5: string }
export interface MomentMedia { id: string; slot: number; type: string; original: MomentAsset | null; thumbnail: MomentAsset | null }
export interface MomentComment { id: string; user: string; at: number; text: string; replyTo: string; replyCommentId: string; deleted: boolean }
export interface MomentPost {
  tid: string; user: string; at: number; text: string; place: string; media: number;
  likes: { user: string; at: number }[];
  comments: { user: string; at: number; text: string; id?: string; replyTo?: string; replyCommentId?: string }[];
  mediaItems?: MomentMedia[];
  contentType?: string;
}

function entities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (all, key: string) => {
    if (key[0] !== "#") return ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" } as Record<string, string>)[key.toLowerCase()] ?? all;
    const n = key[1].toLowerCase() === "x" ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    if (n > 0x10ffff || n < 0 || n >= 0xd800 && n <= 0xdfff) throw new Error("bad_xml_character");
    return String.fromCodePoint(n);
  });
}

function xmlTree(xml: string): XmlNode {
  if (xml.length > 2_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("unsupported_xml");
  const root: XmlNode = { name: "", attrs: {}, text: "", children: [] }, stack = [root];
  const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+/g;
  let at = 0, count = 0;
  for (const m of xml.matchAll(tokens)) {
    if (m.index !== at || ++count > 30000) throw new Error("invalid_xml");
    at += m[0].length;
    const token = m[0], current = stack[stack.length - 1];
    if (token.startsWith("<!--") || token.startsWith("<?")) continue;
    if (token.startsWith("<![CDATA[")) { current.text += token.slice(9, -3); continue; }
    if (!token.startsWith("<")) { current.text += entities(token); continue; }
    if (token.startsWith("</")) {
      if (stack.length === 1 || token !== `</${current.name}>`) throw new Error("mismatched_xml");
      stack.pop(); continue;
    }
    const open = /^<([\w:.-]+)([\s\S]*?)(\/?)>$/.exec(token);
    if (!open || stack.length > 64) throw new Error("invalid_xml_node");
    const attrs: Record<string, string> = Object.create(null);
    let tail = open[2];
    while (tail.trim()) {
      const a = /^\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tail);
      if (!a || Object.hasOwn(attrs, a[1])) throw new Error("invalid_xml_attribute");
      attrs[a[1]] = entities(a[2] ?? a[3]); tail = tail.slice(a[0].length);
    }
    const child: XmlNode = { name: open[1], attrs, text: "", children: [] };
    current.children.push(child);
    if (!open[3]) stack.push(child);
  }
  if (at !== xml.length || stack.length !== 1 || root.children.length !== 1 || root.text.trim()) throw new Error("incomplete_xml");
  return root.children[0];
}
const child = (n: XmlNode | undefined, name: string) => n?.children.find((c) => c.name === name);
const text = (n: XmlNode | undefined, name: string) => child(n, name)?.text.trim() ?? "";
const millis = (s: string) => { const n = Number(s) * 1000; return Number.isFinite(n) && n > 0 ? n : 0; };

export function canonicalMomentId(value: string): string | null {
  if (!/^-?\d{1,20}$/.test(value)) return null;
  const n = BigInt(value);
  if (n < -(1n << 63n) || n > (1n << 64n) - 1n) return null;
  return BigInt.asUintN(64, n).toString();
}

function comments(n: XmlNode | undefined, uniqueIds = true): MomentComment[] {
  const nonzero = (...values: string[]) => values.find((v) => v && v !== "0") ?? "";
  const rows = (n?.children ?? []).filter((c) => c.name === "user_comment").map((c) => ({
    id: nonzero(text(c, "comment_64id"), text(c, "comment_id"), text(c, "id")), user: text(c, "username"), at: millis(text(c, "create_time")),
    text: text(c, "content"), replyTo: text(c, "reply_username") || text(c, "ref_username"),
    replyCommentId: nonzero(text(c, "ref_comment_64id"), text(c, "ref_comment_id")),
    deleted: !["", "0"].includes(text(c, "b_deleted")),
  })).filter((c) => c.user && !c.deleted);
  const byId = new Map(rows.filter((c) => c.id).map((c) => [c.id, c]));
  const seen = new Set<string>();
  return rows.filter((c) => { if (!uniqueIds || !c.id) return true; if (seen.has(c.id)) return false; seen.add(c.id); return true; })
    .map((c) => ({ ...c, replyTo: c.replyTo || byId.get(c.replyCommentId)?.user || "" }));
}
function asset(n: XmlNode | undefined): MomentAsset | null {
  if (!n?.text.trim()) return null;
  return { url: n.text.trim(), key: n.attrs.key ?? "", token: n.attrs.token ?? "", encIdx: n.attrs.enc_idx ?? "", md5: n.attrs.md5 ?? "" };
}

export function parsePost(tid: string, user: string, xml: string): MomentPost | null {
  try {
    const root = xmlTree(xml), tl = child(root, "TimelineObject"), extra = child(root, "LocalExtraInfo");
    const id = canonicalMomentId(tid), xmlId = canonicalMomentId(text(tl, "id"));
    if (!id || xmlId !== id || !tl || (text(tl, "username") && text(tl, "username") !== user)) return null;
    const at = millis(text(tl, "createTime"));
    if (!at) return null;
    const content = child(tl, "ContentObject");
    const mediaItems = (child(content, "mediaList")?.children ?? []).filter((n) => n.name === "media").map((m, i) => ({
      id: text(m, "id"), slot: i + 1, type: text(m, "type"), original: asset(child(m, "url")), thumbnail: asset(child(m, "thumb")),
    }));
    return { tid: id, user, at, text: text(tl, "contentDesc").slice(0, 20000),
      place: child(tl, "location")?.attrs.poiName ?? "", media: mediaItems.length, mediaItems, contentType: text(content, "type"),
      likes: comments(child(extra, "like_user_list"), false).map(({ user, at }) => ({ user, at })),
      comments: comments(child(extra, "comment_user_list")).map(({ id, user, at, text, replyTo, replyCommentId }) => ({ id, user, at, text, replyTo, replyCommentId })),
    };
  } catch { return null; }
}

export function momentsRevision(posts: readonly MomentPost[]): string {
  const resource = (value: string) => { try { const u = new URL(value); u.searchParams.delete("token"); return u.toString(); } catch { return value; } };
  return createHash("sha256").update(JSON.stringify([...posts].sort((a, b) => a.tid.localeCompare(b.tid)).map((p) => ({
    ...p, mediaItems: p.mediaItems?.map((m) => ({ id: m.id, slot: m.slot, type: m.type,
      original: m.original ? { url: resource(m.original.url), md5: m.original.md5 } : null,
      thumbnail: m.thumbnail ? { url: resource(m.thumbnail.url), md5: m.thumbnail.md5 } : null })),
  })))).digest("hex");
}

export interface MomentTally { personId: number; kind: string; count: number; lastAt: number }
export interface MomentNotice { type: number; feed: string; from: string; to: string; at: number }

export function noticeTallies(notices: readonly MomentNotice[], idOf: ReadonlyMap<string, number>, owners: ReadonlySet<string>, countedFeeds: ReadonlySet<string>): MomentTally[] {
  const rows = new Map<string, MomentTally>();
  const seenLike = new Set<string>(), seenComment = new Set<string>();
  for (const n of notices) {
    if (!owners.has(n.to) || owners.has(n.from) || countedFeeds.has(n.feed)) continue;
    const pid = idOf.get(n.from);
    if (!pid) continue;
    const kind = n.type === 1 ? "sns_liked_owner" : n.type === 2 ? "sns_commented_owner" : "";
    if (!kind) continue;
    const dedupe = n.type === 1 ? seenLike : seenComment;
    const k = n.type === 1 ? `${n.feed}:${n.from}` : `${n.feed}:${n.from}:${n.at}`;
    if (dedupe.has(k)) continue;
    dedupe.add(k);
    const key = `${pid}:${kind}`, r = rows.get(key) ?? { personId: pid, kind, count: 0, lastAt: 0 };
    r.count++; r.lastAt = Math.max(r.lastAt, n.at); rows.set(key, r);
  }
  return [...rows.values()];
}

export function mergeTallies(a: readonly MomentTally[], b: readonly MomentTally[]): MomentTally[] {
  const rows = new Map<string, MomentTally>();
  for (const t of [...a, ...b]) {
    const key = `${t.personId}:${t.kind}`, r = rows.get(key);
    rows.set(key, r ? { ...r, count: r.count + t.count, lastAt: Math.max(r.lastAt, t.lastAt) } : { ...t });
  }
  return [...rows.values()];
}

export function interactionTallies(posts: readonly MomentPost[], idOf: ReadonlyMap<string, number>, owners: ReadonlySet<string>): MomentTally[] {
  const rows = new Map<string, MomentTally>();
  const bump = (pid: number, kind: string, at: number) => {
    const key = `${pid}:${kind}`, r = rows.get(key) ?? { personId: pid, kind, count: 0, lastAt: 0 };
    r.count++; r.lastAt = Math.max(r.lastAt, at); rows.set(key, r);
  };
  const seen = new Set<string>();
  for (const p of posts) {
    if (seen.has(p.tid)) continue;
    seen.add(p.tid);
    const ownerPost = owners.has(p.user), pid = idOf.get(p.user);
    if (!ownerPost && !pid) continue;
    const likes = [...new Map(p.likes.map((l) => [l.user, l])).values()];
    for (const l of likes) {
      if (ownerPost) { const who = idOf.get(l.user); if (who) bump(who, "sns_liked_owner", l.at); }
      else if (pid && owners.has(l.user)) bump(pid, "sns_liked_by_owner", l.at);
    }
    for (const c of p.comments) {
      if (ownerPost) { const who = idOf.get(c.user); if (who) bump(who, "sns_commented_owner", c.at); }
      else if (pid && owners.has(c.user)) bump(pid, "sns_commented_by_owner", c.at);
    }
  }
  return [...rows.values()];
}
