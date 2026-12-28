import { appHm } from "../timezone";
import { resolveTime, splitWhen, timeSpanAt } from "../judge/todoJudge";
import { currentReply, explicitlyJoking, forwardedChat, ownLineClaims, sameSpeakerBurst, unclaimedInvitation } from "./ownLine";
import { sharesWords } from "../judge/listenJudge";

const flat = (s: string) => s.replace(/\s+/g, "");
const self = /^我（主人自己）/;
const singleRole = /(?:每(?:个|一)?|各)(?:小?组|队|班|部门|单位).{0,10}(?:(?:选|推|指|委)?派|选出|推选|推荐|安排|出).{0,3}(?:[一二两三1-3](?:名|位|人|个(?:人|代表|同学))|代表|专人)/;

function parts(line: string) {
  const speaker = /^([^：:\n]{1,60})[：:]/.exec(line)?.[1] ?? "";
  const fresh = currentReply(line);
  return { speaker, body: flat(fresh !== line ? fresh : line.slice(speaker ? speaker.length + 1 : 0)) };
}

export function claimedInThread(lines: readonly string[], index: number, what: string): boolean {
  if (index < 0) return false;
  const short = /^(?:要不)?我(?:来|去|参加|报名|负责|愿意参加)(?:了|吧|一下|这个|这项|这个吧|就行)?[啦吧。！!~～]*$/;
  return lines.slice(index + 1).some((line, i) => {
    if (!ownLineClaims(line)) return false;
    const body = parts(line).body;
    if (sharesWords(body, what)) return true;
    const adjacent = i === 0 || (i === 1 && short.test(parts(lines[index + 1]).body));
    return adjacent && short.test(body);
  });
}

const shared = /我们|咱们|一起|一块|大家|各位|全员|全班|全体|所有人|每人|每位|每个同学|你们|通知|请|务必|记得|麻烦|相约|有约|咱俩/;
const involvement = /我(?:也|能|可以|来|去|在|负责|参加|算|这边|这儿)|算上我|加我|带我|咱们|一起|我们|我[和跟]/;
const conflict = /赶不上|来不了|有事|走不开|没空|不行|去不了|抽不开|不在|(?:才|才能)(?:来|去|到|结束|下班)|(?:结束|下班|下课|有空|才行|才可以)[了啊。！!]*$/;
const clock = /[\d零一二两三四五六七八九十]+(?:[：:]\d{2}|点(?:半|\d+)?)/g;

export function groupContext(lines: readonly string[], index: number, what: string, aliases: readonly string[], actor: unknown, quote: string) {
  if (index < 0) return { exclude: false, joined: false };
  const forwarded = forwardedChat(lines[index]);
  const { speaker, body } = forwarded ? { speaker: "", body: flat(quote) } : parts(lines[index]);
  const burstFlat = forwarded ? body : flat(sameSpeakerBurst(lines, index).joined);
  const named = aliases.some(a => a && burstFlat.includes(a));
  const directed = named || /你(?:来|去|负责|帮|把|能|要|记得)|交给你/.test(burstFlat);
  if ((singleRole.test(body) || actor === "subset") && !directed) return { exclude: true, joined: false };
  const neighbor = [lines[index - 1], lines[index + 1]].filter(Boolean).map(parts)
    .filter(p => speaker && p.speaker === speaker).map(p => p.body);
  const personal = /^(?:那|但|可是|因为|其实)?我(?!们|这边通知|说一下)/.test(body)
    && !/你|您|帮我|给我|发我|等我|找我|到我|和我|跟我|我俩/.test(body);
  const availability = (conflict.test(body) || (body.length < 14 && neighbor.some(s => conflict.test(s))))
    && !/截止|报名|提交|上交|交齐|记住|别忘|限时/.test(body);
  const multiple = (body.match(clock)?.length ?? 0) > 1 && /和|还有|、|以及/.test(body);
  const attributed = speaker && (what.startsWith(speaker + "：") || what.startsWith(speaker + "要"));
  if (!directed && !shared.test(burstFlat) && (actor === "peer" || personal || availability || (multiple && attributed))) {
    return { exclude: true, joined: false };
  }
  const related = lines.slice(Math.max(0, index - 8), index).some(l => {
    if (!self.test(l) || forwardedChat(l)) return false;
    const previous = parts(l).body;
    return sharesWords(previous, what) || (involvement.test(previous) && /一起|一块|共同|协作|咱们|我们/.test(what));
  });
  return { exclude: false, joined: !!related && !singleRole.test(body) };
}

export interface AttendancePick { what: string; quote: string; mine: false; when: string; dueAt: string; atMs: number }

export function attendanceNotice(line: string, saidAt: number, now: number): AttendancePick | null {
  if (self.test(line) || forwardedChat(line) || !Number.isFinite(saidAt) || saidAt > now + 60_000) return null;
  const fresh = currentReply(line);
  const quote = (fresh === line ? line.replace(/^[^：:\n]{1,60}[：:](?!\d)/, "") : fresh).trim();
  if (!quote || quote.length > 200 || unclaimedInvitation(quote) || explicitlyJoking(quote) || singleRole.test(quote)) return null;
  const text = flat(quote);
  if (/取消|暂停|作废|待定|暂定|另行|自愿|有意|有空|方便的|可选|部分|仅限|代表|名单|如果|可能|无需|不用|不必|不需要|不参加|请假者|选手|报名|[?？]|或者|二选一/.test(text)) return null;
  const directive = /(?:请)?(?:大家|各位|全员|全班|全体(?:同学|成员|人员)?|所有人|每个人|每位同学|同学们)(?:都|必须|须|请|务必|要|需|按时|准时|提前|统一|准点){0,5}(?:出席|参加|到场|到达|集合|到齐|到会|到位|签到)/.exec(text);
  if (!directive || !/请|必须|须|务必|要|需|按时|准时|统一|准点/.test(directive[0])) return null;
  const { seg, at } = timeSpanAt(quote, saidAt);
  const { day, time } = splitWhen(seg);
  if (!day || !time || !/[:：点时]/.test(seg) || !(Date.parse(at) > now) || !quote.includes(seg)) return null;
  if (appHm(Date.parse(at)) !== resolveTime(time)) return null;
  const [left, right] = quote.split(seg);
  if ((text.match(clock)?.length ?? 0) !== 1 || timeSpanAt(left + " " + right, saidAt).seg) return null;
  const before = left.replace(/^.*(?:】|[!！。，,；;])\s*/u, "").replace(/^[@＠]所有人\s*/, "")
    .replace(/(?:时间)?(?:现已|现|已)?(?:定于|将于|改为|改到|改至|改在|调整至|调整为|调整到|推迟到|推迟至|顺延到|顺延至|于|在|[：:])?\s*$/, "").trim();
  const after = /^[，,、\s]*(?:召开|举行|进行|开展|举办|组织)\s*([^，,。；;！!\n]{2,26})/.exec(right)?.[1]?.trim();
  const subject = after || before;
  if (subject.length < 2 || subject.length > 26 || /大家|全体|各位|请|通知|同学们|所有人|^时间|[「」]/.test(subject)) return null;
  return { what: "参加" + subject, quote, mine: false, dueAt: at, when: seg, atMs: saidAt };
}

export function groupAttendance(points: readonly string[], pointTimes: readonly number[] | undefined, said: number, now: number) {
  const out: { pick: AttendancePick; withdrawn: boolean }[] = [];
  for (let i = 0; i < points.length; i++) {
    const pick = attendanceNotice(points[i], pointTimes?.length === points.length ? pointTimes[i] : said, now);
    if (!pick) continue;
    const topic = pick.what.slice(2);
    const withdrawn = points.slice(i + 1).some((s, j) => {
      const body = currentReply(s);
      if (forwardedChat(s) || /[?？]|是否|要不|可能|不取消|没取消/.test(body)) return false;
      if (self.test(s) && /我(?:不去|去不了|不参加|不出席|来不了|请假)/.test(body)) return j === 0 || s.includes(topic);
      if (!/取消|作废|暂停|另行|待定|推迟|延期|改[为到至在]|调整|更正|改期|不用去|不用来/.test(body)) return false;
      return s.includes(topic) || (j === 0 && parts(s).speaker === parts(points[i]).speaker);
    });
    out.push({ pick, withdrawn });
  }
  return out;
}
