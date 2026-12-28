import crypto from "node:crypto";
import type { CameraAmbientScene, GoogleInboxItem } from "../../shared/protocol";
import { readGrant } from "../google/oauth";
import { readGoogleSource } from "../google/read";
import { filterSecrets, looksLikeOtpNotice } from "../secretFilter";
import { isOffPeakMaintenanceWindow, type CloudCoreConfig } from "./config";
import type { CloudStore } from "./store";

const ACTIONABLE_MAIL_RE = /(?:截止|提交|确认|请于|回复|缴费|报名|面试|笔试|答辩|报销|审核|签署|通知.*完成|deadline|action required|please submit|rsvp)/i;

export interface CloudSourcesHooks {
  isPrivacyOn: () => boolean;
  isCloudImageEnabled: () => boolean;
  onNotifyPhone: (title: string, text: string, id: string) => void;
  onAsksChanged: () => void;
  fetchGmail?: () => Promise<GoogleInboxItem[]>;
  fetchHtml?: (url: string) => Promise<string>;
  visionAnalyze?: (img: { mime: string; data: Buffer }) => Promise<{ summary: string; todoCandidate?: string }>;
}

export function extractHtmlNoticeTitles(html: string, keywords: readonly string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const text = m[1].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (text.length < 8 || text.length > 90) continue;
    if (seen.has(text)) continue;
    if (keywords.length && !keywords.some((k) => text.includes(k))) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= 25) break;
  }
  return out;
}

export function detectGmailActionable(item: GoogleInboxItem): { title: string; detail: string } | null {
  const combined = `${item.subject} ${item.preview}`;
  if (looksLikeOtpNotice(combined)) return null;
  if (!ACTIONABLE_MAIL_RE.test(combined)) return null;
  const title = filterSecrets(item.subject || "邮件待确认").replace(/\s+/g, " ").trim().slice(0, 80);
  const preview = filterSecrets(item.preview || "").replace(/\s+/g, " ").trim().slice(0, 160);
  return { title, detail: `${item.from ? `发件人：${item.from}｜` : ""}${preview}` };
}

export class CloudExternalSources {
  private gmailTimer: NodeJS.Timeout | null = null;
  private noticeTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: CloudCoreConfig,
    private readonly store: CloudStore,
    private readonly hooks: CloudSourcesHooks,
  ) {}

  start(): void {
    if (this.config.cloudGmailEnabled && !this.gmailTimer) {
      this.gmailTimer = setInterval(() => {
        void this.pollGmailOnce(Date.now()).catch((e) => console.warn("[云端·Gmail] 轮询出错：", e instanceof Error ? e.message : e));
      }, 5 * 60_000);
      this.gmailTimer.unref?.();
    }
    if (this.config.cloudPublicWatchEnabled && !this.noticeTimer) {
      this.noticeTimer = setInterval(() => {
        void this.pollPublicNoticesOnce(Date.now()).catch((e) => console.warn("[云端·公开通知] 轮询出错：", e instanceof Error ? e.message : e));
      }, 30 * 60_000);
      this.noticeTimer.unref?.();
    }
  }

  stop(): void {
    if (this.gmailTimer) { clearInterval(this.gmailTimer); this.gmailTimer = null; }
    if (this.noticeTimer) { clearInterval(this.noticeTimer); this.noticeTimer = null; }
  }

  async pollGmailOnce(now = Date.now(), opts: { ignorePeak?: boolean } = {}): Promise<{ fetched: number; offered: number; skippedReason?: string }> {
    if (!this.config.cloudGmailEnabled) return { fetched: 0, offered: 0, skippedReason: "disabled" };
    if (this.hooks.isPrivacyOn()) return { fetched: 0, offered: 0, skippedReason: "privacy" };
    if (!opts.ignorePeak && isOffPeakMaintenanceWindow(now)) return { fetched: 0, offered: 0, skippedReason: "maintenance_window" };

    let items: GoogleInboxItem[] = [];
    if (this.hooks.fetchGmail) {
      items = await this.hooks.fetchGmail();
    } else {
      const grant = readGrant("gmail");
      if (!grant) return { fetched: 0, offered: 0, skippedReason: "no_grant" };
      const res = await readGoogleSource("gmail");
      items = res?.source === "gmail" ? res.items : [];
    }

    const seen = new Set<string>(this.store.getJsonKv<string[]>("gmail_seen_ids", []));
    const initialized = seen.size > 0 || this.store.getKv("gmail_bootstrapped") === "1";
    let offered = 0;

    for (const it of items) {
      if (!it?.id || seen.has(it.id)) continue;
      seen.add(it.id);
      const act = detectGmailActionable(it);
      if (act && initialized) {
        const askId = `gmail:${it.id}`;
        this.store.upsertAsk({
          id: askId,
          kind: "gmail",
          title: `邮件待办：${act.title}`,
          detail: act.detail,
          source: "Gmail 只读(云端)",
          createdAt: now,
        });
        offered++;
      }
    }
    this.store.setKv("gmail_bootstrapped", "1", now);
    this.store.setJsonKv("gmail_seen_ids", [...seen].slice(-300), now);
    this.store.setKv("gmail_last_sync_at", String(now), now);

    if (offered > 0) {
      this.hooks.onAsksChanged();
      this.hooks.onNotifyPhone("邮件待确认", `新收到 ${offered} 封像是要你办的邮件，打开 App 点一下确认。`, `gmail-batch:${now}`);
    }
    return { fetched: items.length, offered };
  }

  async pollPublicNoticesOnce(now = Date.now(), opts: { ignorePeak?: boolean } = {}): Promise<{ checked: number; fresh: number; skippedReason?: string }> {
    if (!this.config.cloudPublicWatchEnabled || !this.config.publicNoticeUrls.length) {
      return { checked: 0, fresh: 0, skippedReason: "disabled" };
    }
    if (this.hooks.isPrivacyOn()) return { checked: 0, fresh: 0, skippedReason: "privacy" };
    if (!opts.ignorePeak && isOffPeakMaintenanceWindow(now)) return { checked: 0, fresh: 0, skippedReason: "maintenance_window" };

    const seen = new Set<string>(this.store.getJsonKv<string[]>("notice_seen_hashes", []));
    const initialized = this.store.getKv("notice_bootstrapped") === "1";
    let checked = 0;
    let fresh = 0;
    const freshLines: string[] = [];

    for (const src of this.config.publicNoticeUrls) {
      let html = "";
      try {
        if (this.hooks.fetchHtml) {
          html = await this.hooks.fetchHtml(src.url);
        } else {
          const resp = await fetch(src.url, { signal: AbortSignal.timeout(10_000) });
          if (!resp.ok) continue;
          html = await resp.text();
        }
        checked++;
      } catch {
        continue;
      }
      const titles = extractHtmlNoticeTitles(html, src.keywords ?? []);
      for (const t of titles) {
        const hash = crypto.createHash("sha1").update(`${src.url}|${t}`).digest("hex").slice(0, 16);
        if (seen.has(hash)) continue;
        seen.add(hash);
        if (initialized) {
          fresh++;
          if (freshLines.length < 3) freshLines.push(`[${src.name}] ${t}`);
        }
      }
    }

    this.store.setKv("notice_bootstrapped", "1", now);
    this.store.setJsonKv("notice_seen_hashes", [...seen].slice(-500), now);
    if (freshLines.length) {
      this.hooks.onNotifyPhone("公开通知有更新", freshLines.join("\n"), `notice:${now}`);
    }
    return { checked, fresh };
  }

  async analyzeOfflineScreenshot(
    img: { itemId: string; kind: "shot" | "photo"; name: string; mime: string; at: number; data: Buffer },
    now = Date.now(),
  ): Promise<{ ok: boolean; summary?: string; offered?: boolean }> {
    if (!this.hooks.isCloudImageEnabled() || this.hooks.isPrivacyOn()) return { ok: false };
    let res: { summary: string; todoCandidate?: string } | null = null;
    try {
      if (this.hooks.visionAnalyze) {
        res = await this.hooks.visionAnalyze({ mime: img.mime, data: img.data });
      } else {
        res = await defaultCloudVision(img.mime, img.data);
      }
    } catch {
      return { ok: false };
    }
    if (!res?.summary?.trim()) return { ok: false };
    const safeSummary = filterSecrets(res.summary).trim().slice(0, 300);
    this.store.upsertMemory({
      id: `shot:${img.itemId}`,
      kind: "episode",
      title: img.kind === "photo" ? "手机照片(云端)" : "手机截图(云端)",
      content: safeSummary,
      importance: 0.65,
      atMs: img.at || now,
      source: "手机截图·云端看图",
    });
    let offered = false;
    if (res.todoCandidate?.trim()) {
      this.store.upsertAsk({
        id: `shot:${img.itemId}`,
        kind: "shot",
        title: filterSecrets(res.todoCandidate).trim().slice(0, 80),
        detail: safeSummary,
        source: "手机截图(云端)",
        createdAt: now,
      });
      this.hooks.onAsksChanged();
      offered = true;
    }
    return { ok: true, summary: safeSummary, offered };
  }

  async analyzeCameraLookOffline(
    img: { mime: string; data: Buffer; prompt?: string },
  ): Promise<{ ok: boolean; reply: string }> {
    if (this.hooks.isPrivacyOn()) {
      return { ok: false, reply: "隐私模式开着，摄像头画面已拦截。" };
    }
    if (!this.hooks.isCloudImageEnabled()) {
      return { ok: false, reply: "电脑现在离线且未开启云端看图；开启家里电脑（或在控制台开启手机图片走云端）后再用手机镜头给桌宠看。" };
    }
    try {
      const res = this.hooks.visionAnalyze
        ? await this.hooks.visionAnalyze({ mime: img.mime, data: img.data })
        : await defaultCloudVision(img.mime, img.data, img.prompt);
      if (!res?.summary?.trim()) {
        return { ok: false, reply: "云端视觉暂未配置或未返回结果，请稍后再试或等家里电脑上线。" };
      }
      return { ok: true, reply: filterSecrets(res.summary).trim().slice(0, 450) };
    } catch {
      return { ok: false, reply: "云端看图暂时出错，请稍后再试。" };
    }
  }

  async analyzeAmbientFrameOffline(
    img: { mime: string; data: Buffer; scene: CameraAmbientScene; cueText?: string; mandatory?: boolean },
  ): Promise<{ ok: boolean; title?: string; summary?: string; reply?: string }> {
    if (this.hooks.isPrivacyOn()) return { ok: false, reply: "隐私模式开着，已拦截。" };
    if (!this.hooks.isCloudImageEnabled()) {
      return { ok: false, reply: "电脑离线且未开启云端看图；开启家里电脑或开启云端看图后即可使用。" };
    }
    const scenePrompt: Record<CameraAmbientScene, string> = {
      desk: "这是固定机位的桌前/电脑视角：单凭画面不可擅自称为「主人」，一律客观表述为「座位前有人 / 空座无人」。简述当前有人/无人状态、举到镜头中央的物品与清晰文字，或明显的环境光线/佩戴耳机/喝水等状态线索；若只是普通静坐无实质变化只回复「无有效画面」。",
      classroom: "这是课堂/会议镜头画面：如有题目直接给简洁答案和关键步，如有 PPT/板书提炼 1~2 条要点；若糊图或无有效内容只回复「无有效画面」。",
      outing: "这是外出镜头画面：识别画面中心的花草植物/招牌/菜单/物品，给名称和一句实用信息；若普通地面或糊图只回复「无有效画面」。",
      social: "这是社交场景镜头画面：简洁描述画面中人物可见的穿搭风格配色或表情神态线索；若糊图或无主体只回复「无有效画面」。",
      auto: "请识别画面里最有用的信息（题目直接解题、PPT 提要点、花草物品给名称、人物穿搭神态给简洁参考）；若糊图或无有效信息只回复「无有效画面」。",
    };
    const prompt = `${scenePrompt[img.scene] ?? scenePrompt.auto}${img.cueText ? `（当前线索：${img.cueText.slice(0, 100)}）` : ""}`;
    try {
      const res = this.hooks.visionAnalyze
        ? await this.hooks.visionAnalyze({ mime: img.mime, data: img.data })
        : await defaultCloudVision(img.mime, img.data, prompt);
      const summary = filterSecrets(res?.summary || "").trim().slice(0, 320);
      if (!summary) return { ok: false, reply: "云端视觉未返回结果。" };
      if (!img.mandatory && /^无有效画面/.test(summary)) return { ok: true, summary: "" };
      const titleMap: Record<CameraAmbientScene, string> = {
        desk: "桌前陪伴（云端）",
        classroom: "课堂 / PPT（云端）",
        outing: "花草 / 物品（云端）",
        social: "穿搭 / 神态（云端）",
        auto: "眼镜预演（云端）",
      };
      return { ok: true, title: titleMap[img.scene] ?? "眼镜预演（云端）", summary };
    } catch {
      return { ok: false, reply: "云端看图暂时出错。" };
    }
  }
}

async function defaultCloudVision(mime: string, data: Buffer, prompt?: string): Promise<{ summary: string; todoCandidate?: string } | null> {
  const url = process.env.PARTITA_CLOUD_VISION_URL || "https://api.siliconflow.cn/v1/chat/completions";
  const key = process.env.PARTITA_CLOUD_VISION_KEY || process.env.SILICONFLOW_API_KEY || "";
  const model = process.env.PARTITA_CLOUD_VISION_MODEL || "Qwen/Qwen2.5-VL-7B-Instruct";
  if (!key) return null;
  const b64 = data.toString("base64");
  const askText = prompt?.trim()
    ? `请严格只根据这张手机镜头拍到的真实画面，用简洁中文直接回答用户的问题：「${prompt.trim().slice(0, 200)}」。看不清就直说看不清，绝不编造、绝不猜人物身份。`
    : "请用一句简洁中文概括这张截图的核心信息（不要编造）；如果里面明确有需要主人去办的事或截止时间，再加一行「待办：…」，没有则不要写这行。";
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: askText },
          { type: "image_url", image_url: { url: `data:${mime || "image/png"};base64,${b64}` } },
        ],
      }],
      max_tokens: 240,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) return null;
  const j = await resp.json() as { choices?: { message?: { content?: string } }[] };
  const raw = String(j?.choices?.[0]?.message?.content ?? "").trim();
  if (!raw) return null;
  const m = raw.match(/待办[：:]\s*(.+)/);
  return {
    summary: raw.replace(/待办[：:].+/, "").trim() || raw,
    ...(m?.[1] ? { todoCandidate: m[1].trim() } : {}),
  };
}
