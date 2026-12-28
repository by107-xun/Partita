import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import tls from "node:tls";
import type { MailConfigView, MailInboxItemView, WritePreviewView } from "../../shared/protocol";
import { emailRequest } from "../google/inbox";
import { mailProgress } from "../google/progress";
import { observedDb, recordObserved } from "../observed/store";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { addChatTodoOffer, isMailSource, pendingOffers } from "../screenrec/offers";
import { dueFromQuote } from "../judge/todoJudge";
import { reconcilePendingMailOffers } from "../todoMerge";
import { filterSecrets } from "../secretFilter";
import {
  cancelWritePreview, executeConfirmedWriteAction, listPendingWritePreviews,
  stageWritePreview, type PendingWritePreview, type WriteExecutionResult,
} from "../writeActions";

export type MailPresetId = "qq" | "163" | "custom";

export interface MailConfig {
  enabled: boolean;
  preset: MailPresetId;
  email: string;
  authCode: string;
  displayName?: string;
  smtpHost: string;
  smtpPort: number;
  imapHost: string;
  imapPort: number;
  draftsFolder: string;
  inboxSyncEnabled: boolean;
  secure: boolean;
}

export interface MailInboxItem {
  id: string;
  from: string;
  subject: string;
  preview: string;
  at: number;
  unread: boolean;
}

export interface MailWritePayload {
  mode: "draft" | "send";
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  localOnly?: boolean;
}

interface InboxSnapshot {
  at: number;
  items: MailInboxItem[];
}

export const MAIL_PRESETS: Record<Exclude<MailPresetId, "custom">, Pick<MailConfig, "smtpHost" | "smtpPort" | "imapHost" | "imapPort" | "draftsFolder" | "secure">> = {
  qq: {
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    imapHost: "imap.qq.com",
    imapPort: 993,
    draftsFolder: "Drafts",
    secure: true,
  },
  "163": {
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    imapHost: "imap.163.com",
    imapPort: 993,
    draftsFolder: "Drafts",
    secure: true,
  },
};

const DAY = 86_400_000;
const MAX_AGE = 14 * DAY;
const OFFER_AGE = 3 * DAY;

let configFileOverride: string | null = null;
let inboxFileOverride: string | null = null;
export function _setMailFilesForTest(cfgFile: string | null, inboxFile: string | null = null): void {
  configFileOverride = cfgFile;
  inboxFileOverride = inboxFile;
}
const configPath = () => configFileOverride ?? dataPath("mail-settings.json");
const inboxPath = () => inboxFileOverride ?? dataPath("mail-inbox.json");

export function defaultMailConfig(): MailConfig {
  return {
    enabled: false,
    preset: "qq",
    email: "",
    authCode: "",
    displayName: "",
    ...MAIL_PRESETS.qq,
    inboxSyncEnabled: true,
  };
}

export function readMailConfig(): MailConfig {
  const def = defaultMailConfig();
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), "utf8")) as Partial<MailConfig>;
    const preset: MailPresetId = raw.preset === "163" || raw.preset === "custom" ? raw.preset : "qq";
    const base = preset === "custom" ? MAIL_PRESETS.qq : MAIL_PRESETS[preset];
    return {
      enabled: raw.enabled === true,
      preset,
      email: typeof raw.email === "string" ? raw.email.trim() : "",
      authCode: typeof raw.authCode === "string" ? raw.authCode.trim() : "",
      displayName: typeof raw.displayName === "string" ? raw.displayName.trim().slice(0, 60) : "",
      smtpHost: typeof raw.smtpHost === "string" && raw.smtpHost.trim() ? raw.smtpHost.trim() : base.smtpHost,
      smtpPort: Number.isFinite(raw.smtpPort) && Number(raw.smtpPort) > 0 ? Math.round(Number(raw.smtpPort)) : base.smtpPort,
      imapHost: typeof raw.imapHost === "string" && raw.imapHost.trim() ? raw.imapHost.trim() : base.imapHost,
      imapPort: Number.isFinite(raw.imapPort) && Number(raw.imapPort) > 0 ? Math.round(Number(raw.imapPort)) : base.imapPort,
      draftsFolder: typeof raw.draftsFolder === "string" && raw.draftsFolder.trim() ? raw.draftsFolder.trim() : "Drafts",
      inboxSyncEnabled: raw.inboxSyncEnabled !== false,
      secure: raw.secure !== false,
    };
  } catch {
    return def;
  }
}

export function saveMailConfig(patch: Partial<MailConfig> & { clearAuthCode?: boolean }): MailConfig {
  const prev = readMailConfig();
  const preset: MailPresetId = patch.preset === "qq" || patch.preset === "163" || patch.preset === "custom"
    ? patch.preset
    : prev.preset;
  const presetChanged = patch.preset !== undefined && patch.preset !== prev.preset && preset !== "custom";
  const base = preset === "custom" ? prev : MAIL_PRESETS[preset];

  const next: MailConfig = {
    enabled: patch.enabled !== undefined ? !!patch.enabled : prev.enabled,
    preset,
    email: patch.email !== undefined ? String(patch.email).trim() : prev.email,
    authCode: patch.clearAuthCode
      ? ""
      : (typeof patch.authCode === "string" && patch.authCode.trim() ? patch.authCode.trim() : prev.authCode),
    displayName: patch.displayName !== undefined ? String(patch.displayName).trim().slice(0, 60) : prev.displayName,
    smtpHost: patch.smtpHost !== undefined && patch.smtpHost.trim() ? patch.smtpHost.trim() : (presetChanged ? base.smtpHost : prev.smtpHost),
    smtpPort: Number.isFinite(patch.smtpPort) && Number(patch.smtpPort) > 0 ? Math.round(Number(patch.smtpPort)) : (presetChanged ? base.smtpPort : prev.smtpPort),
    imapHost: patch.imapHost !== undefined && patch.imapHost.trim() ? patch.imapHost.trim() : (presetChanged ? base.imapHost : prev.imapHost),
    imapPort: Number.isFinite(patch.imapPort) && Number(patch.imapPort) > 0 ? Math.round(Number(patch.imapPort)) : (presetChanged ? base.imapPort : prev.imapPort),
    draftsFolder: patch.draftsFolder !== undefined && patch.draftsFolder.trim() ? patch.draftsFolder.trim() : prev.draftsFolder,
    inboxSyncEnabled: patch.inboxSyncEnabled !== undefined ? !!patch.inboxSyncEnabled : prev.inboxSyncEnabled,
    secure: patch.secure !== undefined ? !!patch.secure : prev.secure,
  };

  if (!next.secure && !isLoopbackHost(next.smtpHost) && !isLoopbackHost(next.imapHost)) {
    next.secure = true;
  }

  const file = configPath();
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return next;
}

function isLoopbackHost(host: string): boolean {
  const h = String(host || "").trim().toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

function readInboxSnapshot(): InboxSnapshot {
  try {
    const j = JSON.parse(fs.readFileSync(inboxPath(), "utf8")) as Partial<InboxSnapshot>;
    return { at: Number(j?.at) || 0, items: Array.isArray(j?.items) ? j.items : [] };
  } catch {
    return { at: 0, items: [] };
  }
}

function writeInboxSnapshot(snap: InboxSnapshot): void {
  const file = inboxPath();
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(snap), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function validateEmailAddress(addr: string): boolean {
  const s = String(addr || "").trim();
  if (!s || /[\r\n<>]/.test(s) || s.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
}

export function encodeMimeHeader(value: string): string {
  const clean = String(value || "").replace(/[\r\n]+/g, " ").trim();
  if (!clean) return "";
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function decodeMimeHeader(raw: string): string {
  const unfolded = String(raw || "").replace(/\r?\n[ \t]+/g, " ");
  const joined = unfolded.replace(/\?=\s+=\?/g, "?==?");
  return joined.replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (_m, charset: string, enc: string, data: string) => {
    try {
      let bytes: Buffer;
      if (enc.toUpperCase() === "B") {
        bytes = Buffer.from(data, "base64");
      } else {
        const qp = data.replace(/_/g, " ");
        const out: number[] = [];
        for (let i = 0; i < qp.length; i++) {
          if (qp[i] === "=" && i + 2 < qp.length && /^[0-9a-fA-F]{2}$/.test(qp.slice(i + 1, i + 3))) {
            out.push(parseInt(qp.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            out.push(qp.charCodeAt(i));
          }
        }
        bytes = Buffer.from(out);
      }
      const cs = charset.trim().toLowerCase();
      const normalized = cs === "gb2312" || cs === "gbk" ? "gb18030" : cs;
      return new TextDecoder(normalized, { fatal: false }).decode(bytes);
    } catch {
      return data;
    }
  }).trim();
}

export function buildRawMimeMessage(input: {
  fromEmail: string;
  fromName?: string;
  to: readonly string[];
  cc?: readonly string[];
  subject: string;
  text: string;
  messageId?: string;
  date?: Date;
}): { raw: string; messageId: string } {
  const domain = input.fromEmail.split("@")[1] || "partita.local";
  const messageId = input.messageId || `<sl.${Date.now()}.${randomBytes(6).toString("hex")}@${domain}>`;
  const fromHeader = input.fromName?.trim()
    ? `${encodeMimeHeader(input.fromName.trim())} <${input.fromEmail}>`
    : `<${input.fromEmail}>`;
  const bodyB64 = Buffer.from(input.text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64");
  const wrappedB64 = bodyB64.replace(/.{1,76}/g, "$&\r\n").trimEnd();
  const headers = [
    `From: ${fromHeader}`,
    `To: ${input.to.join(", ")}`,
    ...(input.cc?.length ? [`Cc: ${input.cc.join(", ")}`] : []),
    `Subject: ${encodeMimeHeader(input.subject)}`,
    `Date: ${(input.date ?? new Date()).toUTCString()}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ];
  return { raw: `${headers.join("\r\n")}\r\n\r\n${wrappedB64}\r\n`, messageId };
}

function cleanSnippet(s: string, maxLen: number): string {
  return filterSecrets(s).replace(/[\s\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, maxLen);
}

class SocketReader {
  private buf = Buffer.alloc(0);
  private waiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  private ended: Error | null = null;

  constructor(private readonly sock: net.Socket, private readonly timeoutMs = 15_000) {
    sock.setTimeout(timeoutMs);
    sock.on("data", (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.flush();
    });
    sock.on("timeout", () => this.fail(new Error(`邮箱连接超时（${timeoutMs}ms）`)));
    sock.on("error", (e) => this.fail(e instanceof Error ? e : new Error(String(e))));
    sock.on("close", () => this.fail(new Error("邮箱连接已断开")));
  }

  private flush(): void {
    const list = this.waiters.splice(0);
    for (const w of list) w.resolve();
  }

  private fail(err: Error): void {
    if (this.ended) return;
    this.ended = err;
    const list = this.waiters.splice(0);
    for (const w of list) w.reject(err);
  }

  private waitMore(): Promise<void> {
    if (this.ended) return Promise.reject(this.ended);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`邮箱响应超时（${this.timeoutMs}ms）`)), this.timeoutMs);
      this.waiters.push({
        resolve: () => { clearTimeout(timer); resolve(); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
  }

  async readLine(): Promise<string> {
    while (true) {
      const idx = this.buf.indexOf("\r\n");
      if (idx >= 0) {
        const line = this.buf.subarray(0, idx).toString("utf8");
        this.buf = this.buf.subarray(idx + 2);
        return line;
      }
      const lf = this.buf.indexOf("\n");
      if (lf >= 0) {
        const line = this.buf.subarray(0, lf).toString("utf8");
        this.buf = this.buf.subarray(lf + 1);
        return line;
      }
      await this.waitMore();
    }
  }

  async readExactBytes(n: number): Promise<Buffer> {
    while (this.buf.length < n) await this.waitMore();
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  write(data: string | Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      this.sock.write(data, (err) => (err ? reject(err) : resolve()));
    });
  }

  close(): void {
    try {
      this.sock.end();
      const t = setTimeout(() => { try { this.sock.destroy(); } catch {  } }, 150);
      t.unref?.();
    } catch {  }
  }
}

function connectMailSocket(host: string, port: number, secure: boolean, timeoutMs = 12_000): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`连接邮箱服务器 ${host}:${port} 超时`));
    }, timeoutMs);
    const onOk = () => { clearTimeout(timer); resolve(sock); };
    const onErr = (e: Error) => { clearTimeout(timer); reject(new Error(`无法连接邮箱服务器 ${host}:${port}：${e.message}`)); };
    const sock: net.Socket = secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: true }, onOk)
      : net.connect({ host, port }, onOk);
    sock.once("error", onErr);
  });
}

async function readSmtpResponse(reader: SocketReader): Promise<{ code: number; text: string }> {
  const lines: string[] = [];
  let code = 0;
  while (true) {
    const line = await reader.readLine();
    lines.push(line);
    const m = /^(\d{3})([ -])(.*)$/.exec(line);
    if (!m) continue;
    code = Number(m[1]);
    if (m[2] === " ") break;
  }
  return { code, text: lines.join(" | ") };
}

export async function sendSmtpMail(
  cfg: MailConfig,
  msg: { to: readonly string[]; cc?: readonly string[]; subject: string; text: string },
  timeoutMs = 15_000,
): Promise<{ messageId: string; smtpReceipt: string }> {
  if (!cfg.email || !cfg.authCode) throw new Error("尚未配置邮箱地址或授权码");
  const sock = await connectMailSocket(cfg.smtpHost, cfg.smtpPort, cfg.secure, timeoutMs);
  const reader = new SocketReader(sock, timeoutMs);
  const cmd = async (line: string, expected: number[], label: string): Promise<{ code: number; text: string }> => {
    await reader.write(`${line}\r\n`);
    const r = await readSmtpResponse(reader);
    if (!expected.includes(r.code)) {
      throw new Error(`SMTP ${label} 失败（${r.code}）：${r.text.slice(0, 160)}`);
    }
    return r;
  };
  try {
    const greet = await readSmtpResponse(reader);
    if (greet.code !== 220) throw new Error(`SMTP 握手失败（${greet.code}）`);
    await cmd("EHLO partita.local", [250], "EHLO");
    await cmd("AUTH LOGIN", [334], "AUTH");
    await cmd(Buffer.from(cfg.email, "utf8").toString("base64"), [334], "账号认证");
    await reader.write(`${Buffer.from(cfg.authCode, "utf8").toString("base64")}\r\n`);
    const authRes = await readSmtpResponse(reader);
    if (authRes.code !== 235) {
      throw new Error(`SMTP 登录失败（${authRes.code}），请核对邮箱地址与授权码（QQ 邮箱需使用 16 位授权码而非登录密码）`);
    }
    await cmd(`MAIL FROM:<${cfg.email}>`, [250], "MAIL FROM");
    const rcpts = [...msg.to, ...(msg.cc ?? [])];
    for (const r of rcpts) {
      await cmd(`RCPT TO:<${r}>`, [250, 251], `RCPT TO ${r}`);
    }
    await cmd("DATA", [354], "DATA");
    const built = buildRawMimeMessage({
      fromEmail: cfg.email,
      fromName: cfg.displayName,
      to: msg.to,
      cc: msg.cc,
      subject: msg.subject,
      text: msg.text,
    });
    const stuffed = built.raw.replace(/^\./gm, "..");
    await reader.write(`${stuffed}\r\n.\r\n`);
    const dataRes = await readSmtpResponse(reader);
    if (dataRes.code !== 250) throw new Error(`SMTP 投递失败（${dataRes.code}）：${dataRes.text.slice(0, 160)}`);
    try { await cmd("QUIT", [221, 250], "QUIT"); } catch {  }
    return { messageId: built.messageId, smtpReceipt: dataRes.text.slice(0, 180) };
  } finally {
    reader.close();
  }
}

function imapQuote(s: string): string {
  return `"${String(s || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

class ImapClient {
  private tagSeq = 0;
  private constructor(private readonly reader: SocketReader) {}

  static async connect(cfg: MailConfig, timeoutMs = 15_000): Promise<ImapClient> {
    if (!cfg.email || !cfg.authCode) throw new Error("尚未配置邮箱地址或授权码");
    const sock = await connectMailSocket(cfg.imapHost, cfg.imapPort, cfg.secure, timeoutMs);
    const reader = new SocketReader(sock, timeoutMs);
    const greet = await reader.readLine();
    if (!greet.startsWith("* OK") && !greet.startsWith("* PREAUTH")) {
      reader.close();
      throw new Error(`IMAP 握手失败：${greet.slice(0, 120)}`);
    }
    const client = new ImapClient(reader);
    try {
      await client.login(cfg.email, cfg.authCode);
    } catch (e) {
      client.close();
      throw e;
    }
    return client;
  }

  private nextTag(): string {
    this.tagSeq += 1;
    return `A${String(this.tagSeq).padStart(4, "0")}`;
  }

  private async readUntilTag(tag: string): Promise<{ status: string; lines: string[]; literals: Buffer[] }> {
    const lines: string[] = [];
    const literals: Buffer[] = [];
    while (true) {
      const line = await this.reader.readLine();
      if (line.startsWith(`${tag} `)) {
        return { status: line.slice(tag.length + 1).trim(), lines, literals };
      }
      lines.push(line);
      const lit = /\{(\d+)\}\s*$/.exec(line);
      if (lit) {
        const len = Number(lit[1]);
        if (len > 0 && len <= 4 * 1024 * 1024) {
          const buf = await this.reader.readExactBytes(len);
          literals.push(buf);
        }
      }
    }
  }

  async command(cmd: string, errLabel = "IMAP 命令"): Promise<{ lines: string[]; literals: Buffer[] }> {
    const tag = this.nextTag();
    await this.reader.write(`${tag} ${cmd}\r\n`);
    const res = await this.readUntilTag(tag);
    if (!/^OK\b/i.test(res.status)) {
      throw new Error(`${errLabel}失败：${res.status.slice(0, 160)}`);
    }
    return { lines: res.lines, literals: res.literals };
  }

  private async login(email: string, authCode: string): Promise<void> {
    const tag = this.nextTag();
    await this.reader.write(`${tag} LOGIN ${imapQuote(email)} ${imapQuote(authCode)}\r\n`);
    const res = await this.readUntilTag(tag);
    if (!/^OK\b/i.test(res.status)) {
      throw new Error("IMAP 登录失败，请确认邮箱已开启 IMAP/SMTP 服务并填入了正确的授权码");
    }
  }

  async fetchRecentInbox(limit = 15): Promise<MailInboxItem[]> {
    await this.command("SELECT INBOX", "打开收件箱");
    const search = await this.command("UID SEARCH ALL", "检索收件箱");
    const uids: number[] = [];
    for (const l of search.lines) {
      if (l.startsWith("* SEARCH")) {
        for (const tok of l.slice("* SEARCH".length).trim().split(/\s+/)) {
          const n = Number(tok);
          if (Number.isInteger(n) && n > 0) uids.push(n);
        }
      }
    }
    if (!uids.length) return [];
    const target = uids.slice(-Math.max(1, Math.min(25, limit))).reverse();
    const out: MailInboxItem[] = [];
    for (const uid of target) {
      const f = await this.command(
        `UID FETCH ${uid} (FLAGS BODY.PEEK[HEADER.FIELDS (MESSAGE-ID SUBJECT FROM DATE CONTENT-TYPE CONTENT-TRANSFER-ENCODING)] BODY.PEEK[TEXT]<0.8192>)`,
        "读取邮件摘要",
      );
      const joined = f.lines.join("\n");
      const unread = !/\\Seen\b/i.test(joined);
      const headerText = f.literals[0]?.toString("utf8") ?? "";
      const bodyRaw = f.literals[1]?.toString("utf8") ?? "";
      const parsed = parseSimpleHeaders(headerText);
      const msgId = parsed["message-id"] || `imap-uid-${uid}`;
      const subject = cleanSnippet(decodeMimeHeader(parsed.subject || "（无主题）"), 200);
      const from = cleanSnippet(decodeMimeHeader(parsed.from || "未知发件人"), 160);
      const parsedDate = parsed.date ? Date.parse(parsed.date) : NaN;
      const at = Number.isFinite(parsedDate) ? parsedDate : Date.now();
      const preview = cleanSnippet(
        decodeBodySnippet(bodyRaw, {
          contentType: parsed["content-type"],
          transferEncoding: parsed["content-transfer-encoding"],
        }),
        200,
      );
      out.push({ id: msgId, from, subject, preview, at, unread });
    }
    return out;
  }

  async appendDraft(folder: string, rawMime: string): Promise<void> {
    const bytes = Buffer.from(rawMime, "utf8");
    const tag = this.nextTag();
    await this.reader.write(`${tag} APPEND ${imapQuote(folder)} (\\Draft \\Seen) {${bytes.length}}\r\n`);
    const cont = await this.reader.readLine();
    if (!cont.startsWith("+")) {
      throw new Error(`邮箱拒绝写入草稿箱「${folder}」：${cont.slice(0, 120)}`);
    }
    await this.reader.write(bytes);
    await this.reader.write("\r\n");
    const res = await this.readUntilTag(tag);
    if (!/^OK\b/i.test(res.status)) {
      throw new Error(`写入草稿箱失败：${res.status.slice(0, 160)}`);
    }
  }

  async verifyDraftByMessageId(folder: string, messageId: string): Promise<boolean> {
    await this.command(`SELECT ${imapQuote(folder)}`, `打开草稿箱 ${folder}`);
    const search = await this.command(`SEARCH HEADER Message-ID ${imapQuote(messageId)}`, "回读草稿箱");
    for (const l of search.lines) {
      if (l.startsWith("* SEARCH") && /\d+/.test(l.slice("* SEARCH".length))) return true;
    }
    return false;
  }

  async logout(): Promise<void> {
    try { await this.command("LOGOUT", "退出"); } catch {  }
    this.close();
  }

  close(): void { this.reader.close(); }
}

function parseSimpleHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let lastKey = "";
  for (const line of lines) {
    if (/^[ \t]+/.test(line) && lastKey) {
      out[lastKey] = `${out[lastKey]} ${line.trim()}`;
      continue;
    }
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim().toLowerCase();
    const v = line.slice(idx + 1).trim();
    out[k] = v;
    lastKey = k;
  }
  return out;
}

function normalizeCharset(raw?: string): string {
  const cs = String(raw || "").trim().toLowerCase().replace(/^["']|["']$/g, "");
  if (!cs || cs === "utf8" || cs === "utf-8" || cs === "us-ascii" || cs === "ascii") return "utf-8";
  if (cs === "gb2312" || cs === "gbk" || cs === "gb18030" || cs === "x-gbk") return "gb18030";
  if (cs === "big5") return "big5";
  if (cs === "latin1" || cs === "iso-8859-1") return "iso-8859-1";
  return cs;
}

function extractCharset(contentType?: string): string {
  const m = /charset\s*=\s*(?:"([^"]+)"|([^\s;]+))/i.exec(String(contentType || ""));
  return normalizeCharset(m?.[1] || m?.[2]);
}

function decodeBytes(bytes: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes).replace(/\uFFFD+$/g, "");
  } catch {
    return bytes.toString("utf8").replace(/\uFFFD+$/g, "");
  }
}

function decodeQuotedPrintable(input: string, charset: string): string {
  const unfolded = input.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i];
    if (ch === "=") {
      const hex = unfolded.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
      if (i + 2 >= unfolded.length) break;
    }
    const code = unfolded.charCodeAt(i);
    if (code < 128) {
      out.push(code);
    } else {
      for (const b of Buffer.from(ch, "utf8")) out.push(b);
    }
  }
  return decodeBytes(Buffer.from(out), charset);
}

function htmlToPlainSnippet(raw: string): string {
  const stripped = raw
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<style\b[^>]*>[\s\S]*?(?:<\/style>|$)/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?(?:<\/script>|$)/gi, " ")
    .replace(/<title\b[^>]*>[\s\S]*?(?:<\/title>|$)/gi, " ")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ")
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/<[^>]*$/g, " ");
  return stripped
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&(?:zwnj|zwj|shy|lrm|rlm);/gi, "")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&hellip;/gi, "…")
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : " ";
    })
    .replace(/&#(\d{1,7});/g, (_m, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : " ";
    })
    .replace(/[\u034f\u200b-\u200f\u00ad\ufeff\u2060]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeSinglePart(raw: string, contentType?: string, transferEncoding?: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  const ct = String(contentType || "").toLowerCase();
  const cte = String(transferEncoding || "").trim().toLowerCase();
  const charset = extractCharset(contentType);
  let decoded = s;

  if (cte === "base64") {
    const compact = s.replace(/\s+/g, "");
    const aligned = compact.slice(0, Math.floor(compact.length / 4) * 4);
    if (aligned.length >= 4 && /^[A-Za-z0-9+/=]+$/.test(aligned)) {
      try {
        decoded = decodeBytes(Buffer.from(aligned, "base64"), charset);
      } catch {  }
    }
  } else if (cte === "quoted-printable" || (!cte && /(?:=[0-9A-Fa-f]{2}){3,}/.test(s))) {
    decoded = decodeQuotedPrintable(s, charset);
  } else {
    const compact = s.replace(/\s+/g, "");
    if (compact.length >= 16 && /^[A-Za-z0-9+/=]+$/.test(compact)) {
      const aligned = compact.slice(0, Math.floor(compact.length / 4) * 4);
      try {
        const dec = decodeBytes(Buffer.from(aligned, "base64"), charset);
        if (dec && !dec.includes("\uFFFD")) decoded = dec;
      } catch {  }
    }
  }

  const looksHtml =
    ct.includes("text/html")
    || /<!doctype\s+html|<html\b|<head\b|<body\b|<style\b|<table\b|<div\b|<p\b/i.test(decoded);
  return looksHtml
    ? htmlToPlainSnippet(decoded)
    : decoded.replace(/<[^>]+>/g, " ").replace(/&(?:zwnj|zwj|shy);/gi, "").replace(/[\u034f\u200b-\u200f\u00ad\ufeff\u2060]+/g, "").replace(/\s+/g, " ").trim();
}

function extractBoundary(contentType?: string, raw?: string): string {
  const fromCt = /boundary\s*=\s*(?:"([^"]+)"|([^\s;]+))/i.exec(String(contentType || ""));
  if (fromCt) return (fromCt[1] || fromCt[2] || "").trim();
  if (raw) {
    const fromBody = /^--([A-Za-z0-9'()+_,\-.\/:=?]{4,90})[ \t]*\r?\n(?=(?:content-|mime-version:))/im.exec(raw);
    if (fromBody) return fromBody[1].trim();
  }
  return "";
}

export function decodeBodySnippet(
  raw: string,
  opts?: { contentType?: string; transferEncoding?: string },
  depth = 0,
): string {
  const s = String(raw || "");
  if (!s.trim()) return "";
  if (depth < 3) {
    const boundary = extractBoundary(opts?.contentType, s);
    if (boundary) {
      const marker = `--${boundary}`;
      const pieces = s.split(marker);
      let plainBest = "";
      let htmlBest = "";
      for (let i = 1; i < pieces.length; i++) {
        const chunk = pieces[i];
        if (!chunk || chunk.startsWith("--")) continue;
        const trimmedStart = chunk.replace(/^\r?\n/, "");
        const sep = /\r?\n\r?\n/.exec(trimmedStart);
        if (!sep) continue;
        const partHdrRaw = trimmedStart.slice(0, sep.index);
        const partBody = trimmedStart.slice(sep.index + sep[0].length);
        const partHdr = parseSimpleHeaders(partHdrRaw);
        const pct = (partHdr["content-type"] || "text/plain").toLowerCase();
        const pcte = partHdr["content-transfer-encoding"] || "";
        if (/^multipart\//i.test(pct)) {
          const nested = decodeBodySnippet(
            partBody,
            { contentType: partHdr["content-type"], transferEncoding: pcte },
            depth + 1,
          );
          if (nested && !plainBest) plainBest = nested;
          continue;
        }
        if (!/^text\/(?:plain|html)\b/i.test(pct)) continue;
        const text = decodeSinglePart(partBody, partHdr["content-type"], pcte);
        if (!text) continue;
        if (pct.startsWith("text/plain") && !plainBest) {
          plainBest = text;
        } else if (pct.startsWith("text/html") && !htmlBest) {
          htmlBest = text;
        }
      }
      if (plainBest) return plainBest;
      if (htmlBest) return htmlBest;
      if (/multi-part message in MIME format/i.test(s)) return "";
    }
  }
  return decodeSinglePart(s, opts?.contentType, opts?.transferEncoding);
}

function mailThreadId(subject: string, fallbackId: string): string {
  const norm = subject.replace(/^(?:(?:re|fw|fwd|回复|答复|转发)\s*[:：]\s*)+/i, "").replace(/\s+/g, " ").trim().toLowerCase();
  const base = norm || fallbackId;
  return `qqth:${createHash("sha256").update(base).digest("hex").slice(0, 16)}`;
}

export function ingestMailInboxItems(items: readonly MailInboxItem[], now = Date.now()): { ingested: number; offered: number } {
  if (privacyOn()) throw new Error("隐私模式已开启，已停止同步邮箱收件箱。");
  const db = observedDb();
  if (!db) return { ingested: 0, offered: 0 };
  db.exec("CREATE TABLE IF NOT EXISTS qq_mail_ingested (message_id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
  const seen = db.prepare("SELECT 1 FROM qq_mail_ingested WHERE message_id=?");
  const mark = db.prepare("INSERT INTO qq_mail_ingested(message_id, at) VALUES(?,?)");
  let ingested = 0;
  let offered = 0;
  const forProgress: { id: string; threadId: string; at: number; subject: string; from: string; preview: string; unread: boolean }[] = [];
  for (const raw of items) {
    if (!raw.id || !Number.isFinite(raw.at) || raw.at > now + 600_000 || now - raw.at > MAX_AGE) continue;
    const item = {
      ...raw,
      subject: cleanSnippet(raw.subject, 200),
      from: cleanSnippet(raw.from, 160),
      preview: cleanSnippet(raw.preview, 200),
    };
    const threadId = mailThreadId(item.subject, item.id);
    forProgress.push({
      id: item.id,
      threadId,
      at: Math.min(item.at, now),
      subject: item.subject,
      from: item.from,
      preview: item.preview,
      unread: item.unread,
    });
    if (seen.get(raw.id)) continue;
    const source = `QQ邮箱 · ${item.from}`;
    const quote = `主题：${item.subject}；摘要（可能截断）：${item.preview}`;
    db.transaction(() => {
      recordObserved({
        channel: "email",
        points: [quote],
        sourceLabel: source,
        doing: "收到邮件（仅主题和摘要）",
        fromMs: item.at,
        toMs: item.at,
        groupId: `qqmail:${item.id}`,
      });
      const req = item.unread && now - item.at < OFFER_AGE
        ? emailRequest({ id: item.id, from: item.from, subject: item.subject, preview: item.preview, at: item.at, unread: true })
        : null;
      if (req) {
        const dueAt = dueFromQuote(`${item.subject}。${item.preview}`, item.at, now);
        offered += addChatTodoOffer(
          source,
          [{ what: req, quote, mine: true, ...(dueAt ? { dueAt } : {}) }],
          item.at,
          false,
          { messageId: item.id, threadId, at: item.at },
        );
      }
      mark.run(item.id, item.at);
    })();
    ingested += 1;
  }
  if (forProgress.length) {
    try { mailProgress()?.observe(forProgress, now); } catch {  }
  }
  db.prepare("DELETE FROM qq_mail_ingested WHERE at < ?").run(now - 30 * DAY);
  return { ingested, offered };
}

export function mailBriefTitles(at = Date.now()): string[] {
  if (privacyOn()) return [];
  const cfg = readMailConfig();
  if (!cfg.enabled || !cfg.inboxSyncEnabled || !cfg.email || !cfg.authCode) return [];
  const snap = readInboxSnapshot();
  if (!snap.at || at - snap.at > DAY) return [];
  return pendingOffers()
    .filter((o) => isMailSource(o.source) && !o.source.startsWith("Gmail") && !o.quiet && o.fromMs <= at && at - o.fromMs < OFFER_AGE)
    .flatMap((o) => o.items.map((it) => it.title));
}

export function mailProgressTitles(at = Date.now()): string[] {
  if (privacyOn()) return [];
  const cfg = readMailConfig();
  if (!cfg.enabled || !cfg.inboxSyncEnabled || !cfg.email || !cfg.authCode) return [];
  const snap = readInboxSnapshot();
  if (!snap.at || at - snap.at > DAY) return [];
  return mailProgress()?.briefTitles(at) ?? [];
}

export function startMailSync(changed: () => void): () => void {
  let busy = false;
  const tick = async () => {
    if (busy || privacyOn()) return;
    const cfg = readMailConfig();
    if (!cfg.enabled || !cfg.inboxSyncEnabled || !cfg.email || !cfg.authCode) return;
    busy = true;
    try {
      const res = await syncMailInbox({ cfg });
      if (res.ok && (res.ingested > 0 || res.offered > 0)) changed();
    } catch {  }
    finally { busy = false; }
  };
  const first = setTimeout(() => { void tick(); }, 25_000);
  const timer = setInterval(() => { void tick(); }, 5 * 60_000);
  first.unref?.();
  timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}

export async function syncMailInbox(
  opts: { limit?: number; cfg?: MailConfig; ingest?: boolean } = {},
): Promise<{ ok: boolean; items: MailInboxItem[]; ingested: number; offered: number; note: string }> {
  if (privacyOn()) return { ok: false, items: [], ingested: 0, offered: 0, note: "隐私模式已开启，已阻止同步收件箱" };
  const cfg = opts.cfg ?? readMailConfig();
  if (!cfg.enabled || !cfg.email || !cfg.authCode) {
    return { ok: false, items: [], ingested: 0, offered: 0, note: "邮箱尚未启用或未填入地址与授权码" };
  }
  if (!cfg.inboxSyncEnabled) {
    return { ok: false, items: [], ingested: 0, offered: 0, note: "收件箱只读抓取开关当前已关闭" };
  }
  const client = await ImapClient.connect(cfg);
  try {
    const items = await client.fetchRecentInbox(opts.limit ?? 15);
    await client.logout();
    const counts = opts.ingest === false ? { ingested: 0, offered: 0 } : ingestMailInboxItems(items);
    if (counts.offered > 0) {
      try { await reconcilePendingMailOffers("QQ邮箱 · "); } catch {  }
    }
    writeInboxSnapshot({ at: Date.now(), items });
    return {
      ok: true,
      items,
      ingested: counts.ingested,
      offered: counts.offered,
      note: `已抓取 ${items.length} 封近期邮件（新入见闻 ${counts.ingested} 条，待办候选 ${counts.offered} 条）`,
    };
  } catch (e) {
    client.close();
    return { ok: false, items: [], ingested: 0, offered: 0, note: e instanceof Error ? e.message : String(e) };
  }
}

export async function testMailConnection(cfg = readMailConfig()): Promise<{ ok: boolean; note: string }> {
  if (privacyOn()) return { ok: false, note: "隐私模式已开启，暂不外连邮箱测试" };
  if (!cfg.email || !cfg.authCode) return { ok: false, note: "请先填好邮箱地址与授权码" };
  let imap: ImapClient | null = null;
  try {
    imap = await ImapClient.connect(cfg, 10_000);
    await imap.command("NOOP", "心跳探测");
    await imap.logout();
    imap = null;
    const sock = await connectMailSocket(cfg.smtpHost, cfg.smtpPort, cfg.secure, 10_000);
    const reader = new SocketReader(sock, 10_000);
    try {
      const g = await readSmtpResponse(reader);
      if (g.code !== 220) throw new Error(`SMTP 握手失败（${g.code}）`);
      await reader.write("EHLO partita.local\r\n");
      const ehlo = await readSmtpResponse(reader);
      if (ehlo.code !== 250) throw new Error(`SMTP EHLO 失败（${ehlo.code}）`);
      await reader.write("AUTH LOGIN\r\n");
      if ((await readSmtpResponse(reader)).code !== 334) throw new Error("SMTP 不支持 AUTH LOGIN");
      await reader.write(`${Buffer.from(cfg.email, "utf8").toString("base64")}\r\n`);
      if ((await readSmtpResponse(reader)).code !== 334) throw new Error("SMTP 账号未通过");
      await reader.write(`${Buffer.from(cfg.authCode, "utf8").toString("base64")}\r\n`);
      if ((await readSmtpResponse(reader)).code !== 235) throw new Error("SMTP 授权码认证失败");
      await reader.write("QUIT\r\n");
      await readSmtpResponse(reader).catch(() => {});
    } finally {
      reader.close();
    }
    return { ok: true, note: `IMAP（${cfg.imapHost}:${cfg.imapPort}）与 SMTP（${cfg.smtpHost}:${cfg.smtpPort}）均已连通` };
  } catch (e) {
    imap?.close();
    return { ok: false, note: e instanceof Error ? e.message : String(e) };
  }
}

export function validateMailWriteInput(input: MailWritePayload): { ok: true; clean: MailWritePayload } | { ok: false; reason: string } {
  const mode = input?.mode;
  if (mode !== "draft" && mode !== "send") return { ok: false, reason: "仅支持存草稿（draft）或确认发信（send）" };
  const to = (Array.isArray(input.to) ? input.to : []).map((x) => String(x || "").trim()).filter(Boolean);
  const cc = (Array.isArray(input.cc) ? input.cc : []).map((x) => String(x || "").trim()).filter(Boolean);
  if (!to.length) return { ok: false, reason: "请至少填写一个收件人邮箱" };
  for (const addr of [...to, ...cc]) {
    if (!validateEmailAddress(addr)) return { ok: false, reason: `邮箱格式不正确：${addr}` };
  }
  const subject = String(input.subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  if (!subject) return { ok: false, reason: "邮件主题不能为空" };
  const text = String(input.text || "").trim().slice(0, 20_000);
  if (!text) return { ok: false, reason: "邮件正文不能为空" };
  return { ok: true, clean: { mode, to, ...(cc.length ? { cc } : {}), subject, text, localOnly: input.localOnly === true } };
}

export function stageMailWritePreview(
  input: MailWritePayload,
  cfg = readMailConfig(),
): { ok: true; preview: PendingWritePreview<MailWritePayload> } | { ok: false; reason: string } {
  if (privacyOn()) return { ok: false, reason: "隐私模式已开启，已阻止创建邮件外发预览" };
  if (input.localOnly) return { ok: false, reason: "内容标记为仅本机保留（localOnly），禁止外发至邮箱" };
  const checked = validateMailWriteInput(input);
  if (!checked.ok) return checked;
  const c = checked.clean;
  const isSend = c.mode === "send";
  const warnings: string[] = [];
  if (!cfg.enabled || !cfg.email || !cfg.authCode) {
    warnings.push("邮箱尚未启用或未填入授权码，请在控制台完成 QQ 邮箱配置后再确认");
  }
  if (isSend) {
    warnings.push("硬地板：正式发信不可撤回，请务必核对收件人、主题与正文后再点确认发送");
  }
  const fields: Record<string, string> = {
    方式: isSend ? "确认后直接发送（SMTP）" : `存入草稿箱（${cfg.draftsFolder}）`,
    发件箱: cfg.email || "未配置",
    收件人: c.to.join(", "),
    ...(c.cc?.length ? { 抄送: c.cc.join(", ") } : {}),
    主题: c.subject,
    正文预览: c.text.slice(0, 400) + (c.text.length > 400 ? "…" : ""),
  };
  const preview = stageWritePreview<MailWritePayload>({
    toolId: isSend ? "qq_mail_send" : "qq_mail_draft",
    channel: "mail",
    actionName: isSend ? "邮箱·确认发送" : "邮箱·存入草稿箱",
    readbackAction: isSend ? "qq_mail_send" : "qq_mail_draft",
    summary: `${isSend ? "发信" : "存草稿"}给 ${c.to[0]}${c.to.length > 1 ? ` 等 ${c.to.length} 人` : ""}：「${c.subject}」`,
    fields,
    warnings,
    remote: true,
    blockedInPrivacy: true,
    hardFloor: isSend,
    localOnly: c.localOnly === true,
    payload: c,
  });
  return { ok: true, preview };
}

export async function confirmMailWrite(
  previewId: string,
  opts: { cfg?: MailConfig; privacy?: boolean; source?: string } = {},
): Promise<WriteExecutionResult<{ messageId?: string; receipt?: string }>> {
  const cfg = opts.cfg ?? readMailConfig();
  return executeConfirmedWriteAction<MailWritePayload, { messageId?: string; receipt?: string }>({
    previewId,
    source: opts.source ?? "manual",
    privacy: opts.privacy,
    execute: async (payload) => {
      if (!cfg.enabled || !cfg.email || !cfg.authCode) {
        return { ok: false, detail: "邮箱未启用或未填入授权码" };
      }
      if (payload.mode === "send") {
        const res = await sendSmtpMail(cfg, payload);
        return { ok: true, receipt: { messageId: res.messageId, receipt: res.smtpReceipt } };
      }
      const built = buildRawMimeMessage({
        fromEmail: cfg.email,
        fromName: cfg.displayName,
        to: payload.to,
        cc: payload.cc,
        subject: payload.subject,
        text: payload.text,
      });
      const imap = await ImapClient.connect(cfg);
      try {
        await imap.appendDraft(cfg.draftsFolder, built.raw);
        await imap.logout();
        return { ok: true, receipt: { messageId: built.messageId } };
      } catch (e) {
        imap.close();
        throw e;
      }
    },
    readback: async (payload, receipt) => {
      if (payload.mode === "send") {
        const ok = Boolean(receipt?.messageId && receipt?.receipt);
        return ok
          ? { matched: true, observed: `SMTP 投递回执已确认（${receipt?.messageId}）` }
          : { matched: false, observed: "未收到 SMTP 投递确认回执" };
      }
      if (!receipt?.messageId) return { matched: false, observed: "草稿缺少 Message-ID，无法回读核验" };
      const imap = await ImapClient.connect(cfg);
      try {
        const found = await imap.verifyDraftByMessageId(cfg.draftsFolder, receipt.messageId);
        await imap.logout();
        return found
          ? { matched: true, observed: `已在「${cfg.draftsFolder}」草稿箱回读确认（${receipt.messageId}）` }
          : { matched: false, observed: `在「${cfg.draftsFolder}」草稿箱未查到该草稿` };
      } catch (e) {
        imap.close();
        throw e;
      }
    },
  });
}

export function cancelMailWrite(previewId: string): boolean {
  return cancelWritePreview(previewId);
}

export function pendingMailPreviewViews(): WritePreviewView[] {
  return listPendingWritePreviews("mail").map(({
    id, toolId, channel, actionName, summary, fields, warnings, hardFloor, createdAt, expiresAt,
  }) => ({ id, toolId, channel, actionName, summary, fields, warnings, hardFloor, createdAt, expiresAt }));
}

export function mailConfigView(): { config: MailConfigView; inbox: MailInboxItemView[]; lastSyncAt: number; pendingPreviews: WritePreviewView[] } {
  const c = readMailConfig();
  const snap = readInboxSnapshot();
  return {
    config: {
      enabled: c.enabled,
      preset: c.preset,
      email: c.email,
      hasAuthCode: Boolean(c.authCode),
      displayName: c.displayName || "",
      smtpHost: c.smtpHost,
      smtpPort: c.smtpPort,
      imapHost: c.imapHost,
      imapPort: c.imapPort,
      draftsFolder: c.draftsFolder,
      inboxSyncEnabled: c.inboxSyncEnabled,
    },
    inbox: snap.items.slice(0, 20),
    lastSyncAt: snap.at,
    pendingPreviews: pendingMailPreviewViews(),
  };
}
