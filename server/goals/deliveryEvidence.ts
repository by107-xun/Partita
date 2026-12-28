import { peopleDb } from "../people";
import { parseChatGroupId } from "../channels/protocol";
import type { FollowItem, Followup } from "./chatFollowup";
import { ownSentFiles } from "./sentDone";

export function uniqueGroupId(label: string): string | undefined {
  const db = peopleDb();
  if (!db || !label) return;
  const matches = db.prepare("SELECT id FROM chat_groups WHERE name=? LIMIT 2").all(label) as { id: string }[];
  return matches.length === 1 ? matches[0].id : undefined;
}

export function recipientAliases(groupId: string): Map<string, string> {
  const peer = parseChatGroupId(groupId);
  const names = new Map<string, string>();
  if (peer?.platform !== "wechat" || peer.conversationId.endsWith("@chatroom")) return names;
  const db = peopleDb();
  if (!db) return names;
  const rows = db.prepare(
    "SELECT g.name, n.display FROM identities p JOIN identities n ON p.person_id=n.person_id " +
    "JOIN chat_groups g ON n.key=g.id||' '||p.key WHERE p.kind='wechat' AND p.key=? AND n.kind='wechat_nick' " +
    "AND NOT EXISTS (SELECT 1 FROM identities alt WHERE alt.kind='wechat_nick' AND alt.display=n.display " +
    "AND instr(alt.key,g.id||' ')=1 AND alt.person_id<>n.person_id) " +
    "AND NOT EXISTS (SELECT 1 FROM chat_groups other WHERE other.name=g.name AND other.id<>g.id)"
  ).all(peer.conversationId) as { name: string; display: string }[];
  for (const row of rows) if (row.display) names.set("微信群「" + row.name + "」", row.display);
  return names;
}

export function requestedByPeer(what: string, quote: string, nick: string): boolean {
  if (/(?:发给|交给|递给|私聊|私信|私发给?)(?!给?我)[\p{L}@]{2,}/u.test(quote)) return false;
  if (!nick || !(what.startsWith(nick) || quote.startsWith(nick))) return false;
  const tail = (what.startsWith(nick) ? what : quote).slice(nick.length);
  return /^(?:[：:，,（( ]|要求|让|请|要|通知|提醒)/.test(tail);
}

function lastIndex(lines: readonly string[], test: (s: string, i: number) => boolean): number {
  for (let i = lines.length - 1; i >= 0; i--) if (test(lines[i], i)) return i;
  return -1;
}

const mine = /^我（主人自己）/;
const photo = /^我（主人自己）\s*发了图片[：:]/;
const unfinished = /草稿|预览|未完成|没做完|没交|还差|还缺|不对|发错|不清楚|补交|重发|重拍|重新|没收|没看到|待改|再改一下|退回|先看看|暂时别/;
const acknowledgment = /^[^：:]{1,32}[：:]\s*(?:好[的滴哒啊呀嘞]*[，,！! ]*)?(?:收到(?:了)?|已收|收齐了|已登记|(?:非常|十分|太)?感谢|谢谢|辛苦了|已录入|可以了|没问题)[呀啊啦了吧哈哦呢~！!。，,.\s🙏👍]*$/u;
const privatePhoto = (t: FollowItem) => /照片|相片|截图|图片|合影|拍照/.test(t.what + t.quote)
  && /私发|私聊|私信|发给我|发我|单独发|单独交/.test(t.what + t.quote);

export function confirmedPhotoDelivery(
  items: readonly FollowItem[], points: readonly string[], history: readonly string[],
): Followup | null {
  const candidates = items.filter(t => t.kind === "todo" && t.recipient && privatePhoto(t));
  if (candidates.length !== 1) return null;
  const item = candidates[0];
  if (deliveryMilestone(item.what)) return null;
  if (/多张|各一张|每人一张|(?:[两二三四五六七八九十2-9]|\d{2,})张|另外|以及|还需|还要|再交|并提交|和.{1,8}(?:表|文档|文件|视频)/.test(item.what + item.quote)) return null;
  const lines = [...history, ...points];
  const receipt = lastIndex(lines, (line, i) => i >= history.length && !mine.test(line) && acknowledgment.test(line));
  if (receipt < 0) return null;
  const image = lastIndex(lines.slice(0, receipt), line => photo.test(line));
  if (image < 0 || receipt - image > 4 || lines.slice(image + 1, receipt).some(l => !mine.test(l))) return null;
  if (lines.slice(Math.max(0, image - 1)).some(l => unfinished.test(l))) return null;
  if (lines.slice(receipt + 1).some(l => /[?？]|还没|不行|不全|缺少|能否|再给|还要/.test(l))) return null;
  const caption = lines.slice(Math.max(0, image - 1), receipt).find(l => /^我（主人自己）[：:]/.test(l) && /拍|照|图|提交|交给|查收/.test(l));
  if (!caption && !/收到|已收|登记|录入/.test(lines[receipt])) return null;
  return { item, state: "done", dueAt: "", quote: lines[image] + " → " + lines[receipt], deliveryVerified: true };
}

export function reviewedReceipt(raw: string, items: readonly FollowItem[], points: readonly string[], history: readonly string[]): Followup | null {
  const candidates = items.filter(t => t.kind === "todo" && t.recipient);
  if (candidates.length !== 1) return null;
  const item = candidates[0];
  if (deliveryMilestone(item.what) || /各一|多张|分别|另需|还要|还需/.test(item.what + item.quote)) return null;
  let proof;
  try { proof = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1))?.receipt; }
  catch { return null; }
  if (!proof || proof.ref !== item.ref || proof.complete !== true || proof.recipientConfirmed !== true) return null;
  const at = points.indexOf(proof.ack);
  if (at < 0 || mine.test(proof.ack) || !/^[^：:]{1,32}[：:]/.test(proof.ack)) return null;
  const prior = [...history, ...points.slice(0, at)].slice(-5);
  const i = prior.lastIndexOf(proof.sent);
  if (i < 0 || !mine.test(proof.sent) || prior.slice(i + 1).some(l => !mine.test(l))) return null;
  if ([...prior.slice(i), ...points.slice(at)].some(l => unfinished.test(l) || /[?？]|还没|不行|不全|缺少|能否|再给|还要/.test(l))) return null;
  if (typeof proof.requirement !== "string" || proof.requirement.trim().length < 3 || !(item.what + " " + item.quote).includes(proof.requirement)) return null;
  if (/(?:不必|不需要|以后|回头|准备|打算|稍后|等会|待会|还没|再发|下次|明天)/.test(proof.sent)) return null;
  if ((photo.test(proof.sent) && !/收到|已收|登记|录入/.test(proof.ack)) || proof.sent.replace(/^我（主人自己）[：:]?/, "").trim().length < 4) return null;
  return { item, state: "done", dueAt: "", quote: proof.sent.slice(0, 75) + " → " + proof.ack.slice(0, 50), deliveryVerified: true };
}

export function deliveryMilestone(what: string) {
  const match = /^([^，,；;。：:]*?[：:])?([^，,；;。]+)[，,；;。]\s*(.+)$/.exec(what);
  if (!match || !/(?:发|交|传|递|提交|投递)/.test(match[2]) || match[3].length < 4) return null;
  return { clause: match[2], remaining: (match[1] || "") + match[3] };
}

export function fileMilestoneUpdates(items: readonly FollowItem[], points: readonly string[], history: readonly { text: string; atMs: number }[]): Followup[] {
  const sent = ownSentFiles(points);
  if (!sent.length || points.some(l => unfinished.test(l))) return [];
  const results: Followup[] = [];
  for (const item of items) {
    if (item.kind !== "todo" || !item.destination) continue;
    const relevant = history.filter(p => p.atMs >= (item.createdAt ?? 0)).map(p => p.text);
    const lastDraft = lastIndex(relevant, l => unfinished.test(l));
    if (lastDraft >= 0 && lastDraft === relevant.length - 1) continue;
    const files = [...new Set([...ownSentFiles(relevant.slice(lastDraft + 1)), ...sent])];
    const step = deliveryMilestone(item.what);
    if (!step || /(?:另需|另外|还要|打印|纸质|签字|盖章)/.test(step.clause)) continue;
    if (!/(?:发|交|传|递|提交|投递)(?:到|至|给)?(?:群里?|群内|大家|全组|小组)$/.test(step.clause)) continue;
    const requested = step.clause.replace(/^.*?(?:把|将)/, "").replace(/(?:发|交|传|递|提交|投递)(?:到|至|给)?(?:群里?|群内|大家|全组|小组)?$/, "");
    const parts = requested.split(/以及|和|与|及|、|[+＋&]/).map(s => s.trim());
    if (parts.length < 2 || parts.some(p => p.length < 2)) continue;
    const matched = new Set<string>();
    for (const part of parts) {
      const key = part.toLowerCase().replace(/\s/g, "");
      const hits = files.filter(f => {
        const normal = f.toLowerCase().replace(/[\s_()（）-]/g, "");
        const ext = normal.split(".").pop() ?? "";
        const stem = normal.replace(/\.[^.]+$/, "");
        const base = key.replace(/(?:pptx?|docx?|xlsx?|pdf)$/, "");
        return !unfinished.test(f) && (stem.includes(key) || (base.length >= 2 && stem.includes(base) && (ext === key.slice(base.length) || ext === key.slice(base.length) + "x")));
      });
      if (hits.length === 1) matched.add(hits[0]);
    }
    if (matched.size !== parts.length || !sent.some(f => matched.has(f))) continue;
    const quote = points.find(l => mine.test(l) && sent.some(f => matched.has(f) && l.includes(f)));
    if (quote) results.push({ item, state: "detail", what: step.remaining, quote, dueAt: "", deliveredFiles: [...matched], deliveryVerified: true });
  }
  return results.filter(r => !results.some(other => other !== r && other.deliveredFiles?.some(f => r.deliveredFiles?.includes(f))));
}
