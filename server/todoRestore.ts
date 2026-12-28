import type { TodoRow } from "./todos";

export interface RestoreTodoIntent {
  query: string;
  label: string;
}

export type RestoreTodoPick =
  | { status: "picked"; todo: TodoRow }
  | { status: "no_match"; query: string; candidates: TodoRow[] }
  | { status: "empty" };

const NON_TODO_RESTORE_RE = /(?:灯光|亮度|色温|原位|原来的位置|默认大小|默认尺寸|出声|声音|语音播报|一直听|随身吐槽|自主拍照|常驻视觉|置顶|标注|引导|出厂设置|系统|网络|电脑|文件|状态|精力|体力|身体|健康|精神|记忆|联系|关系|营业|更新|正常)/;

const RESTORE_VERB_RE = /(?:恢复|还原|撤销|撤回|加回|放回|拉回|改回|找回|重新打开|别划掉|不要划掉|别消掉|不要消掉)/;
const TODO_OBJECT_RE = /(?:待办|划掉|消掉|消除|误消|误划|划错|消错|删掉的待办|取消的待办|那条待办|那个待办|这条待办)/;
const CLARIFY_TODO_RE = /(?:不是|不对|我说的是|我要恢复的是|我指的是).{0,10}(?:那个|那条|这条|刚才).{0,18}(?:待办|划掉|消掉|取消)/;

export function extractRestoreQuery(raw: string): string {
  let s = String(raw || "").trim();
  s = s.replace(/^(?:不是|不对|哎|诶|嗯|那个|请|麻烦|帮我|给我|你帮我|请你|赶紧|快|立刻|马上|顺便|把|将)+[，,、\s]*/g, "");
  s = s.replace(/(?:我说的是|我要恢复的是|我指的是|我想恢复的是|帮我|给我|麻烦|请|你|把|将)/g, " ");
  s = s.replace(/(?:恢复|还原|撤销|撤回|加回|放回|拉回|改回|找回|重新打开|别划掉|不要划掉|别消掉|不要消掉|划掉|消掉|消除|误消|误划|划错|消错|取消|删掉|回到列表|回去|回来|一下|一下子|吧|啊|呀|呢|哦|哈|嘛)/g, " ");
  s = s.replace(/(?:刚才|刚刚|刚|方才|前面|之前|上次|最近|那条|那个|这条|这个|那件|这件|关于|有关|相关|叫做|叫|待办事项|待办清单|待办|事项|任务|提醒|记录|的|了|是|在)/g, " ");
  s = s.replace(/[，,。！!？?；;：:、"'「」『』（）()【】\[\]\s]+/g, " ").trim();
  if (s.length < 2) return "";
  return s.slice(0, 24);
}

export function parseRestoreTodoIntent(raw: string, recentAssistantText = ""): RestoreTodoIntent | null {
  const t = String(raw || "").trim();
  if (!t || t.length > 52) return null;
  if (NON_TODO_RESTORE_RE.test(t) && !/待办/.test(t)) return null;

  if (/(?:怎么|如何|在哪|哪里|能不能|可以吗|吗[？?]*$)/.test(t) && !/(?:帮我|给我|把|恢复一下|恢复刚才)/.test(t)) {
    return null;
  }

  const hasVerbAndTodo = RESTORE_VERB_RE.test(t) && TODO_OBJECT_RE.test(t);
  const hasUndoWrongClose = /(?:刚才|刚刚|刚)?(?:划错|消错|误消|误划|划掉错|消掉错).{0,8}(?:恢复|还原|撤销|撤回|加回|放回|改回)?|(?:撤销|撤回)(?:刚才|刚刚|刚)?(?:的)?(?:消除|划掉|销账)/.test(t);
  const assistantWasAskingRestore = /(?:恢复|重新记|划掉|待办)/.test(recentAssistantText);
  const isClarifyFollowup = assistantWasAskingRestore && (
    CLARIFY_TODO_RE.test(t)
    || (/(?:不是|不对|我说的是|是那个|是关于)/.test(t) && /待办/.test(t))
  );

  if (!hasVerbAndTodo && !hasUndoWrongClose && !isClarifyFollowup) return null;

  const query = extractRestoreQuery(t);
  return {
    query,
    label: query ? `恢复「${query}」相关待办` : "恢复刚才划掉的待办",
  };
}

const MANUAL_CLOSE_RE = /(?:主人在桌面|主人在副屏|主人在控制台|主人手动|主人点|已交由开发助手|手动标为|用户手动)/;

function normForMatch(s: string): string {
  return String(s || "").toLowerCase().replace(/[\s，,。！!？?；;：:、"'「」『』（）()【】\[\]·\-—_]+/g, "");
}

function scoreCandidate(todo: TodoRow, query: string): number {
  const q = normForMatch(query);
  if (!q) return 0;
  const what = normForMatch(todo.what);
  const why = normForMatch(todo.closedWhy);
  const note = normForMatch(todo.originNote);
  let score = 0;
  if (what.includes(q)) score += 10;
  else if (why.includes(q)) score += 6;
  else if (note.includes(q)) score += 4;

  if (q.length >= 2) {
    const seen = new Set<string>();
    for (let i = 0; i + 2 <= q.length; i++) {
      const bi = q.slice(i, i + 2);
      if (seen.has(bi)) continue;
      seen.add(bi);
      if (what.includes(bi)) score += 2;
      else if (why.includes(bi)) score += 1;
    }
  }
  return score;
}

export function pickTodoToRestore(
  candidates: readonly TodoRow[],
  query: string,
  now = Date.now(),
): RestoreTodoPick {
  const pool = candidates.filter((t) => t.state !== "open" && t.origin !== "residue");
  if (!pool.length) return { status: "empty" };

  const q = query.trim();
  if (q) {
    const scored = pool
      .map((todo) => ({ todo, score: scoreCandidate(todo, q), closedMs: Date.parse(todo.closedAt) || 0 }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.closedMs - a.closedMs);
    if (!scored.length) {
      return { status: "no_match", query: q, candidates: pool.slice(0, 3) };
    }
    return { status: "picked", todo: scored[0].todo };
  }

  const ordered = [...pool].sort((a, b) => (Date.parse(b.closedAt) || 0) - (Date.parse(a.closedAt) || 0));
  const recentAuto = ordered.find((t) => {
    const ms = Date.parse(t.closedAt) || 0;
    return now - ms <= 2 * 3600_000 && !MANUAL_CLOSE_RE.test(t.closedWhy || "");
  });
  return { status: "picked", todo: recentAuto ?? ordered[0] };
}
