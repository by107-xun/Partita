import { recognizeCloud } from "../asrCloud";
import { dueFromQuote } from "../judge/todoJudge";
import { searchEnabled, webSearch, type SearchHit } from "../search";
import { cloudSynth } from "../ttsCloud";
import type { CloudTtsProvider } from "../../shared/protocol";
import type { CloudTodoRecord, CloudWorkJobRecord } from "../../shared/cloudProtocol";
import type { CloudPhoneClient } from "./gateway";
import type { CloudStore } from "./store";
import { appDayKey, appHm, appMdHm, getAppTimeZone } from "../timezone";

export interface CloudLlmDeps {
  chat?: (messages: { role: "system" | "user" | "assistant"; content: string }[]) => Promise<string>;
  search?: (query: string, oriQuestion: string) => Promise<SearchHit[]>;
  asr?: (pcm: Int16Array) => Promise<string>;
  tts?: (text: string) => Promise<{ format: string; data: Buffer } | null>;
  perceptionLine?: (now: number) => string;
  agendaLine?: (now: number) => string;
  wherePlace?: (now: number) => string;
  parcelLine?: (userText: string, now: number) => string;
  onTodoChanged?: () => void;
  onWorkQueued?: (job: CloudWorkJobRecord) => void;
  checkCameraNeed?: (input: {
    text: string;
    recentCtx: string;
    privacyOn: boolean;
    now: number;
  }) => { handled: boolean; reply: string } | null;
}

const DEFAULT_PERSONA = "你是用户的个人虚拟伙伴（桌宠），像认识很久的熟人：说话简短直接、松弛接地气，绝不编造没做过或不知道的事，不用括号写动作描写，也不装客服或念赛博套话。";
const DS_CHAT_URL = "https://api.deepseek.com/chat/completions";
const MAX_VOICE_BYTES = 16_000 * 2 * 45;

function fmtDueBj(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return appMdHm(ms);
}

export function classifyCloudFastIntent(
  text: string,
  pcOnline: boolean,
):
  | { kind: "list_todos" }
  | { kind: "list_notifications" }
  | { kind: "add_todo"; raw: string; what: string }
  | { kind: "close_todo"; state: "done" | "dropped"; query: string }
  | { kind: "queue_pc_work"; title: string; instruction: string }
  | null {
  const s = text.trim();
  if (!s) return null;

  if (/(?:(?:有什么|有哪些|啥)待办|待办(?:清单|列表)|今天还有啥事|看看待办)/.test(s)) {
    return { kind: "list_todos" };
  }
  if (/(?:手机(?:上)?(?:刚|最近)?有(?:什么|哪些|啥)通知|看看手机通知|查一下手机通知)/.test(s)) {
    return { kind: "list_notifications" };
  }
  const sNoTail = s.replace(/[。！!？?~～\s哈呀啊吧啦呢哦]+$/u, "").trim();
  const closeMatch = sNoTail.match(/(?:把|将)?(.{1,40}?)(?:标成做完了|标记完成|标为完成|做完了|完成了|划掉|取消(?:这个|这条)?待办)$/);
  if (closeMatch && /(?:待办|提醒|交|写|开会|表|报告|作业|任务|做完了|完成了|划掉|取消)/.test(sNoTail)) {
    const state = /取消|划掉/.test(sNoTail) ? "dropped" : "done";
    const query = (closeMatch[1] || sNoTail).replace(/^(?:那个|那条|刚才的|待办)/, "").trim();
    if (query.length >= 2) return { kind: "close_todo", state, query };
  }
  const addPrefixMatch = s.match(/^(?:请)?(?:帮我)?(?:提醒我|记一下|记着|记个待办|加个待办|记一条待办|记进待办|别忘了|叫我)\s*[：:，,]?\s*(.+)$/);
  if (addPrefixMatch?.[1]) {
    const what = addPrefixMatch[1].trim().replace(/[。！!]+$/, "");
    if (what.length >= 2) return { kind: "add_todo", raw: s, what };
  }
  const addSuffixMatch = sNoTail.match(/^(.{2,80}?)[，,\s]*(?:请)?(?:帮我)?(?:记一下|记着|记个待办|加个待办|记进待办|提醒我(?:一下)?|叫我(?:一下)?|别忘了)$/);
  if (addSuffixMatch?.[1]) {
    const what = addSuffixMatch[1].trim().replace(/^[，,：:\s]+|[。！!，,]+$/g, "");
    if (what.length >= 2) return { kind: "add_todo", raw: s, what };
  }
  const addMidMatch = sNoTail.match(/^(.{2,24}?)(?:请)?(?:帮我)?(?:提醒我|叫我)\s*(.{2,60})$/);
  if (addMidMatch?.[1] && addMidMatch?.[2] && /(?:今|明|后|周|星期|礼拜|\d|点|分钟|小时|半|上午|下午|晚上|中午|下课|下班)/.test(addMidMatch[1])) {
    const what = `${addMidMatch[1].trim()} ${addMidMatch[2].trim()}`.replace(/[。！!]+$/, "");
    if (what.length >= 4) return { kind: "add_todo", raw: s, what };
  }
  if (
    !pcOnline &&
    /(?:帮我|替我|让电脑|把电脑)/.test(s) &&
    /(?:桌面|电脑里|本机|文件夹|表格|excel|xlsx|csv|ppt|word|docx|脚本|代码|微信.*导出|整理.*资料)/i.test(s)
  ) {
    return { kind: "queue_pc_work", title: s.slice(0, 42), instruction: s };
  }
  return null;
}

function shouldSearchWeb(text: string): boolean {
  return /(?:天气|附近|最新|查一下|搜一下|帮我查|帮我搜|多少钱|汇率|赛程|比分|怎么去|什么时候发布|新闻|热搜)/.test(text);
}

async function defaultDeepSeekChat(messages: { role: "system" | "user" | "assistant"; content: string }[]): Promise<string> {
  const key = process.env.DEEPSEEK_API_KEY || "";
  if (!key) return "云端还没配置 DeepSeek API Key，暂时只能帮你查/记待办。";
  const resp = await fetch(DS_CHAT_URL, {
    method: "POST",
    headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: process.env.DEEPSEEK_MODEL || "deepseek-chat",
      messages,
      temperature: 0.7,
      max_tokens: 700,
    }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!resp.ok) throw new Error(`DeepSeek HTTP ${resp.status}`);
  const j = await resp.json() as { choices?: { message?: { content?: string } }[] };
  return String(j?.choices?.[0]?.message?.content ?? "").trim() || "我这边刚才走神了，没组织好回话，再发一次试试。";
}

function pcmToFloat32(pcm: Int16Array): Float32Array {
  const f = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
  return f;
}

export class CloudChatEngine {
  private readonly voiceBuffers = new Map<string, { chunks: Buffer[]; bytes: number; startedAt: number; silent: boolean }>();

  constructor(
    private readonly store: CloudStore,
    private readonly deps: CloudLlmDeps = {},
  ) {}

  async handleText(
    text: string,
    opts: { channel?: "phone_text" | "phone_voice"; pcOnline: boolean; privacyOn: boolean; now?: number },
  ): Promise<{ reply: string; createdTodo?: CloudTodoRecord; queuedJob?: CloudWorkJobRecord }> {
    const now = opts.now ?? Date.now();
    const channel = opts.channel ?? "phone_text";
    const clean = text.trim().slice(0, 1000);
    if (!clean) return { reply: "" };

    this.store.addTurn("user", clean, channel, now);

    const intent = classifyCloudFastIntent(clean, opts.pcOnline);
    if (intent) {
      let reply = "";
      let createdTodo: CloudTodoRecord | undefined;
      let queuedJob: CloudWorkJobRecord | undefined;

      if (intent.kind === "list_todos") {
        const list = this.store.openTodos(15);
        reply = list.length
          ? `眼下还挂着 ${list.length} 条待办：\n` + list.map((t, i) => `${i + 1}. ${t.what}${t.dueAt ? `（${fmtDueBj(t.dueAt)}）` : ""}`).join("\n")
          : "眼下没有挂着的未完成待办。";
      } else if (intent.kind === "list_notifications") {
        if (opts.privacyOn) {
          reply = "隐私模式开着，暂时不翻手机通知摘要。";
        } else {
          const notes = this.store.listMemoriesByKind("notification", 8);
          reply = notes.length
            ? "最近收到的手机通知：\n" + notes.map((n) => `· ${n.title ? `[${n.title}] ` : ""}${n.content}`).join("\n")
            : "最近还没有同步到手机通知。";
        }
      } else if (intent.kind === "add_todo") {
        const dueAt = dueFromQuote(intent.raw, now, now);
        createdTodo = this.store.upsertTodo({
          what: intent.what,
          dueAt,
          discharge: dueAt ? "at_time" : "anytime",
          leadMin: 15,
          source: channel === "phone_voice" ? "手机语音(云端)" : "手机文字(云端)",
          createdAt: now,
          updatedAt: now,
          origin: "cloud",
        });
        this.deps.onTodoChanged?.();
        reply = `记下了：${createdTodo.what}${createdTodo.dueAt ? `（${fmtDueBj(createdTodo.dueAt)}，到点前会提醒你）` : "（无固定时间）"}`;
      } else if (intent.kind === "close_todo") {
        const hit = this.store.findOpenTodoByQuery(intent.query);
        if (!hit) {
          reply = `未完成待办里没找到跟「${intent.query}」对得上的，你可以先问「我有哪些待办」确认一下。`;
        } else {
          this.store.markTodoState(hit.id, intent.state, now);
          this.deps.onTodoChanged?.();
          reply = intent.state === "done" ? `好，已把「${hit.what}」标成做完了。` : `好，已取消待办「${hit.what}」。`;
        }
      } else if (intent.kind === "queue_pc_work") {
        queuedJob = this.store.enqueueWorkJob(intent.title, intent.instruction, now);
        this.deps.onWorkQueued?.(queuedJob);
        reply = `电脑这会儿没开着，我已经帮你立单排进了本机任务队列（${queuedJob.title}）。家里电脑一开机就会自动认领开工，做完把结果推到手机上。`;
      }

      this.store.addTurn("assistant", reply, channel, now + 1);
      return { reply, ...(createdTodo ? { createdTodo } : {}), ...(queuedJob ? { queuedJob } : {}) };
    }

    if (this.deps.checkCameraNeed) {
      const recentCtx = this.store.recentTurns(6).slice(0, -1).map((t) => `${t.role === "user" ? "用户" : "你"}：${t.text}`).join("\n");
      const camRes = this.deps.checkCameraNeed({ text: clean, recentCtx, privacyOn: opts.privacyOn, now });
      if (camRes?.handled && camRes.reply) {
        this.store.addTurn("assistant", camRes.reply, channel, now + 1);
        return { reply: camRes.reply };
      }
    }

    let hits: SearchHit[] = [];
    if (!opts.privacyOn && shouldSearchWeb(clean)) {
      const place = this.deps.wherePlace?.(now) || "";
      const q = /附近/.test(clean) && place ? clean.replace(/附近/g, `${place}附近`) : clean;
      if (/附近/.test(clean) && !place) {
        const askWhere = "我这边暂时不知道你现在在哪，按哪儿找？";
        this.store.addTurn("assistant", askWhere, channel, now + 1);
        return { reply: askWhere };
      }
      try {
        if (this.deps.search) hits = await this.deps.search(q, clean);
        else if (searchEnabled()) hits = await webSearch(q, 5, clean);
      } catch { hits = []; }
    }

    const persona = this.store.getKv("persona") || DEFAULT_PERSONA;
    const profiles = this.store.listMemoriesByKind("profile", 30);
    const recalled = opts.privacyOn
      ? []
      : this.store.recallMemories(clean, { kinds: ["episode", "person_card"], limit: 5, now });
    const todos = this.store.openTodos(10);
    const agenda = this.deps.agendaLine?.(now) || "";
    const perception = opts.privacyOn ? "隐私模式已开启" : (this.deps.perceptionLine?.(now) || "");
    const parcelCtx = opts.privacyOn ? "" : (this.deps.parcelLine?.(clean, now) || "");
    const dedupedRecalled = parcelCtx ? recalled.filter((r) => r.id !== "parcel:ledger") : recalled;

    const sysBlocks: string[] = [
      persona,
      `当前模式：云端常在线核心（家里电脑${opts.pcOnline ? "在线" : "离线，暂不可操作电脑文件/微信新消息，绝不假装查过电脑文件"}）。`,
      `当前${getAppTimeZone() === "Asia/Shanghai" ? "北京时间" : `当地时间（${getAppTimeZone()}）`}：${appDayKey(now)} ${appHm(now)}`,
    ];
    if (profiles.length) sysBlocks.push("【用户画像】\n" + profiles.map((p) => `- ${p.content}`).join("\n"));
    if (todos.length) sysBlocks.push("【当前未完成待办】\n" + todos.map((t) => `- ${t.what}${t.dueAt ? `（${fmtDueBj(t.dueAt)}）` : ""}`).join("\n"));
    if (parcelCtx) sysBlocks.push(parcelCtx);
    if (agenda) sysBlocks.push(`【今日日程与课表】\n${agenda}`);
    if (perception) sysBlocks.push(`【此刻手机/设备状态】\n${perception}`);
    if (dedupedRecalled.length) sysBlocks.push("【相关记忆摘要（仅供参考）】\n" + dedupedRecalled.map((r) => `- ${r.title ? `${r.title}：` : ""}${r.content}`).join("\n"));
    if (hits.length) {
      sysBlocks.push(
        "【联网搜索结果（仅基于以下真实结果回答，附出处）】\n" +
        hits.slice(0, 5).map((h, i) => `${i + 1}. ${h.title}（${h.site || h.url}）：${h.snippet}`).join("\n"),
      );
    }

    const history = this.store.recentTurns(10).slice(0, -1).map((t) => ({ role: t.role, content: t.text }));
    const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
      { role: "system", content: sysBlocks.join("\n\n") },
      ...history,
      { role: "user", content: clean },
    ];

    let reply: string;
    try {
      reply = await (this.deps.chat ? this.deps.chat(messages) : defaultDeepSeekChat(messages));
    } catch (e) {
      reply = `云端对话暂时出错了（${e instanceof Error ? e.message : "网络异常"}），待办功能照常可用，稍后再试。`;
    }
    this.store.addTurn("assistant", reply, channel, Date.now());
    return { reply };
  }

  async handleManualVoiceMessage(
    client: CloudPhoneClient,
    m: { type: "talk"; on: boolean; wake?: boolean } | { type: "talk_audio" },
    body: Buffer,
    opts: { voiceEnabled: boolean; privacyOn: boolean; pcOnline: boolean },
  ): Promise<void> {
    if (m.type === "talk") {
      if (m.on) {
        if (opts.privacyOn) {
          client.send({ type: "talk_state", state: "off", why: "隐私模式已开启，云端听写已暂停" });
          return;
        }
        if (!opts.voiceEnabled) {
          client.send({ type: "talk_state", state: "off", why: "云端语音开关未开，电脑离线时请直接打字聊" });
          return;
        }
        this.voiceBuffers.set(client.id, { chunks: [], bytes: 0, startedAt: Date.now(), silent: Boolean((m as { silent?: unknown }).silent) });
        client.send({ type: "talk_state", state: "listening" });
        return;
      }
      const buf = this.voiceBuffers.get(client.id);
      this.voiceBuffers.delete(client.id);
      client.send({ type: "talk_state", state: "off", why: "正在识别…" });
      if (!buf || buf.bytes < 6400) return;
      const raw = Buffer.concat(buf.chunks);
      const pcm = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
      let heard = "";
      try {
        heard = this.deps.asr
          ? (await this.deps.asr(pcm)).trim()
          : (await recognizeCloud(pcmToFloat32(pcm), 12_000))?.trim() || "";
      } catch {
        heard = "";
      }
      if (!heard) {
        client.send({ type: "talk_text", text: "（没听清或云端语音识别未配置，可以直接打字跟我说）", done: true });
        return;
      }
      client.send({ type: "talk_heard", text: heard, who: "你" });
      const res = await this.handleText(heard, { channel: "phone_voice", pcOnline: opts.pcOnline, privacyOn: opts.privacyOn });
      client.send({ type: "talk_text", text: res.reply, done: true });
      if (!buf.silent) {
        try {
          const audio = this.deps.tts ? await this.deps.tts(res.reply) : await defaultCloudTts(res.reply);
          if (audio && audio.data.length > 0) {
            client.send({ type: "talk_audio", format: audio.format }, audio.data);
          }
        } catch {  }
      }
      return;
    }

    const cur = this.voiceBuffers.get(client.id);
    if (!cur || opts.privacyOn || !body.length) return;
    if (cur.bytes + body.length > MAX_VOICE_BYTES) return;
    cur.chunks.push(Buffer.from(body));
    cur.bytes += body.length;
  }

  dropVoiceSession(phoneId: string): void {
    this.voiceBuffers.delete(phoneId);
  }
}

async function defaultCloudTts(text: string): Promise<{ format: string; data: Buffer } | null> {
  const provider = process.env.PARTITA_CLOUD_TTS_PROVIDER as CloudTtsProvider | undefined;
  const refPath = process.env.PARTITA_CLOUD_TTS_REF_PATH || "";
  if (!provider || !refPath) return null;
  const res = await cloudSynth(
    provider,
    text,
    { audioPath: refPath, promptText: process.env.PARTITA_CLOUD_TTS_REF_TEXT || "", promptLang: "zh" },
    { timeoutMs: 10_000 },
  );
  return res?.dataB64 ? { format: res.format, data: Buffer.from(res.dataB64, "base64") } : null;
}
