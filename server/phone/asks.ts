import type { ClientToServer, PhoneAsks, PhoneToBrain, ServerToClient } from "../../shared/protocol";
import { openEventOffers } from "../goals/eventOffers";
import { dismissPrepared, preparedAnswers } from "../goals/prepared";
import { dismissReply, replySuggestions } from "../wechat/replySuggest";
import { offersView } from "../screenrec/offers";
import { approveSupervisedRun, listSupervisedRuns, rejectSupervisedRun } from "../work/supervisedExecutor";
import { desktopGuide } from "../desktopGuide/guideService";
import { clients } from "../state/clients";
import { onAnswerMeetingOffer } from "../ws/todoHandlers";
import { tapBroadcast } from "../ws/hub";
import { livePhoneSessions, type PhoneSession } from "./session";

let pending: PhoneAsks["pending"] = null;

export function dedupePendingOffer(
  cur: PhoneAsks["pending"],
  rawOffers: readonly { ask: string; task?: string }[],
): PhoneAsks["pending"] {
  if (!cur) return null;
  const dup = rawOffers.some((o) =>
    o.ask === cur.what ||
    (!!o.task && ((!!cur.detail && o.task === cur.detail) || cur.what === `帮你：${o.task}`)),
  );
  return dup ? null : cur;
}

export function asksNow(): PhoneAsks {
  let meetings: PhoneAsks["meetings"] = [];
  let rawOffers: ReturnType<typeof openEventOffers> = [];
  try {
    meetings = offersView().map((o) => ({
      id: o.id, from: o.from, source: o.source,
      items: o.items.map((it, i) => ({ i, title: it.title, quote: it.quote.slice(0, 120), why: it.why })),
    }));
  } catch {  }
  try { rawOffers = openEventOffers(); } catch {  }
  const offers: PhoneAsks["offers"] = rawOffers.map((o) => ({ id: o.id, ask: o.ask, from: o.from, why: o.why }));
  let replies: PhoneAsks["replies"] = [];
  try { replies = replySuggestions(); } catch {  }
  let answers: PhoneAsks["answers"] = [];
  try { answers = preparedAnswers(); } catch {  }
  let execApprovals: NonNullable<PhoneAsks["execApprovals"]> = [];
  try {
    execApprovals = listSupervisedRuns(15)
      .filter((r) => r.status === "awaiting_approval")
      .map((r) => {
        const waiting = r.steps.find((st) => st.status === "awaiting_approval");
        return {
          id: r.id,
          goal: r.goal,
          stepTitle: waiting?.title ?? "等待批复放行",
          preview: waiting?.preview ?? r.pageTitle ?? "",
          hasFiles: r.matchedFiles.length > 0,
        };
      });
  } catch {  }
  try {
    const dg = desktopGuide.getOverlayState();
    const dgActive = dg.state === "guiding" || dg.state === "paused_by_user" || dg.state === "dormant";
    if (dgActive) {
      if (dg.pendingConfirm) {
        execApprovals.unshift({
          id: `desktop_guide:confirm:${dg.pendingConfirm.id}`,
          goal: `桌面操作确认：${dg.pendingConfirm.label}`,
          stepTitle: `${dg.pendingConfirm.tier === "floor" ? "🛡 高危必确认" : "⚡ 确认点击"}（${dg.pendingConfirm.reason.slice(0, 32)}）`,
          preview: `目标：${dg.goal}｜点「批准」执行并读回，点「拒绝」取消本次点击`,
          hasFiles: false,
        });
      }
      execApprovals.push({
        id: `desktop_guide:stop:${dg.sessionId}`,
        goal: `电脑桌面${dg.mode === "assist" ? "伴随操作" : "视觉引导"}进行中（第 ${dg.stepIndex} 步）`,
        stepTitle: `📱 远程一键叫停（${dg.annotation?.label || dg.goal.slice(0, 20)}）`,
        preview: "点「拒绝」立刻远程急停并清空标注；点「批准」暂停让权",
        hasFiles: false,
      });
    }
  } catch {  }
  return { pending: dedupePendingOffer(pending, rawOffers), offers, meetings, replies, answers, execApprovals };
}

export function sendAsks(s?: PhoneSession): void {
  if (!s && timer) { clearTimeout(timer); timer = null; }
  const a = asksNow();
  for (const x of s ? [s] : livePhoneSessions()) x.send({ type: "asks", ...a });
}

let timer: NodeJS.Timeout | null = null;
function soon(): void {
  if (timer) return;
  timer = setTimeout(() => { timer = null; if (livePhoneSessions().length) sendAsks(); }, 500);
}

let tapped = false;
export function startPhoneAsks(): void {
  if (tapped) return;
  tapped = true;
  tapBroadcast((msg: ServerToClient) => {
    if (msg.type === "pending_ask") {
      pending = msg.payload.waiting ? { what: msg.payload.what, detail: msg.payload.detail ?? "" } : null;
      soon();
    } else if (msg.type === "meeting_offers" || msg.type === "event_offers" || msg.type === "reply_suggestions" || msg.type === "prepared_answers" || msg.type === "desktop_guide_state") soon();
  });
}

const realLookup = {
  meeting: (id: number) => offersView().some((o) => o.id === id),
  event: (id: string) => openEventOffers().some((o) => o.id === id),
};
let lookup = realLookup;
export function _setAskLookupForTest(l: typeof realLookup | null): void { lookup = l ?? realLookup; }

export function handlePhoneAnswer(s: PhoneSession, m: Extract<PhoneToBrain, { type: "answer" }>): void {
  const reply = (ok: boolean, text: string) => s.send({ type: "answer_result", ok, text });
  if (m.kind === "reply") {
    const ok = dismissReply(String(m.id ?? ""));
    console.log("[手机] 在手机上点了：要回的消息 → 不用回");
    reply(ok, ok ? "好，收掉了" : "这条已经不在了");
    sendAsks(s);
    return;
  }
  if (m.kind === "exec") {
    const id = String(m.id ?? "").trim();
    if (!id) { reply(false, "执行单编号无效"); return; }
    if (id.startsWith("desktop_guide:confirm:")) {
      void desktopGuide.confirmPendingAction(m.ok === true).then((r) => {
        reply(r.ok, r.detail);
        sendAsks();
      }).catch(() => {
        reply(false, "远程确认桌面操作失败");
        sendAsks();
      });
      return;
    }
    if (id.startsWith("desktop_guide:stop:")) {
      if (m.ok === false) {
        const r = desktopGuide.stopGuide("explicit_phone");
        console.log("[手机] 🛑 已远程一键叫停电脑桌面操作");
        reply(r.ok, "已远程急停电脑桌面操作并清空临时记录");
        sendAsks();
      } else {
        void desktopGuide.pauseByUser("voice_pause").then((r) => {
          reply(r.ok, r.ok ? "已远程暂停电脑桌面操作并让出控制权" : r.detail);
          sendAsks();
        }).catch(() => {
          reply(false, "远程暂停失败");
          sendAsks();
        });
      }
      return;
    }
    if (m.ok === true) {
      void approveSupervisedRun(id).then((run) => {
        if (!run) {
          reply(false, "这条预案已处理或不在待批复态，清单已刷新");
        } else if (run.status === "completed") {
          reply(true, `已批复放行「${run.goal.slice(0, 20)}」${run.todoAutoClosed ? "并自动销账待办" : ""}`);
        } else {
          const nextStep = run.steps.find((st) => st.status === "awaiting_approval");
          reply(true, `已放行当前步，下一步停在「${nextStep?.title ?? "最终确认"}」`);
        }
        sendAsks();
      }).catch(() => {
        reply(false, "批复执行出错，请稍后重试");
        sendAsks();
      });
    } else {
      const rej = rejectSupervisedRun(id, "主人在手机/手表端驳回");
      reply(Boolean(rej), rej ? `已驳回并中止「${rej.goal.slice(0, 20)}」` : "这条预案已不在待批复态");
      sendAsks();
    }
    return;
  }
  if (m.kind === "prepared") {
    const ok = dismissPrepared(String(m.id ?? ""));
    reply(ok, ok ? "好，收起了" : "这条已经不在了");
    sendAsks(s);
    return;
  }
  let msg: ClientToServer;
  const stale = (): void => { reply(false, "这件已经不在了（可能在电脑上答过了），清单刷新了"); sendAsks(s); };
  if (m.kind === "meeting") {
    const id = Number(m.id);
    if (!lookup.meeting(id)) return stale();
    const picks = (Array.isArray(m.picks) ? m.picks : []).filter((p) => Number.isInteger(p?.i)).map((p) => ({ i: p.i }));
    msg = { type: "answer_meeting_offer", payload: { id, picks } };
  } else if (m.kind === "event") {
    if (!lookup.event(String(m.id ?? ""))) return stale();
    msg = { type: "answer_event_offer", payload: { id: String(m.id ?? ""), ok: m.ok === true } };
  } else if (m.kind === "pending") {
    if (!pending) return reply(false, "这件事已经不等了（可能在电脑上答过了）");
    msg = { type: "answer_pending", payload: { ok: m.ok === true } };
  } else return;
  console.log(`[手机] 在手机上点了：${m.kind === "meeting" ? `要不要记（记 ${(msg as { payload: { picks: unknown[] } }).payload.picks.length} 条）` : m.kind === "event" ? `它想帮你做的事 → ${m.ok ? "去办" : "不用"}` : `等你点头的卡 → ${m.ok ? "允许" : "不用"}`}`);
  const pet = clients.petSocket;
  if (pet && pet.readyState === pet.OPEN) {
    pet.emit("message", Buffer.from(JSON.stringify(msg)), false);
    reply(true, "好，交给桌宠了");
    if (livePhoneSessions().length) sendAsks();
    return;
  }
  if (m.kind === "meeting") {
    void onAnswerMeetingOffer(undefined as never, msg as Extract<ClientToServer, { type: "answer_meeting_offer" }>);
    return reply(true, "记好了");
  }
  reply(false, "桌宠没开着，这一下要它在才办得了 —— 打开桌宠再点");
}
