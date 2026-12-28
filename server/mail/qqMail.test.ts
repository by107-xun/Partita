import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { _setWorkGrantsFileForTest } from "../workGrants";
import {
  _setMailFilesForTest, buildRawMimeMessage, cancelMailWrite, confirmMailWrite,
  decodeBodySnippet, decodeMimeHeader, encodeMimeHeader, mailConfigView, readMailConfig, saveMailConfig,
  stageMailWritePreview, syncMailInbox, testMailConnection, validateEmailAddress,
} from "./qqMail";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "soul-qqmail-"));
_setMailFilesForTest(path.join(tmpDir, "mail-settings.json"), path.join(tmpDir, "mail-inbox.json"));
_setWorkGrantsFileForTest(path.join(tmpDir, "work-grants.json"));

const closeServers: Array<() => Promise<void>> = [];
after(async () => {
  for (const fn of closeServers) await fn();
  _setMailFilesForTest(null, null);
  _setWorkGrantsFileForTest(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function startMockSmtp(expectedUser: string, expectedCode: string): Promise<{
  port: number;
  received: Array<{ from: string; to: string[]; data: string }>;
  close: () => Promise<void>;
}> {
  const received: Array<{ from: string; to: string[]; data: string }> = [];
  const srv = net.createServer((sock) => {
    sock.on("error", () => {});
    let state: "cmd" | "auth_user" | "auth_pass" | "data" = "cmd";
    let user = "";
    let curFrom = "";
    let curTo: string[] = [];
    let dataLines: string[] = [];
    let buf = "";

    sock.write("220 mock.smtp.qq.com ESMTP ready\r\n");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      while (true) {
        const idx = buf.indexOf("\r\n");
        if (idx < 0) break;
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);

        if (state === "data") {
          if (line === ".") {
            received.push({ from: curFrom, to: [...curTo], data: dataLines.join("\r\n") });
            dataLines = [];
            state = "cmd";
            sock.write("250 2.0.0 Ok: queued as MOCK-Q-001\r\n");
          } else {
            dataLines.push(line.startsWith("..") ? line.slice(1) : line);
          }
          continue;
        }
        if (state === "auth_user") {
          user = Buffer.from(line, "base64").toString("utf8");
          state = "auth_pass";
          sock.write("334 UGFzc3dvcmQ6\r\n");
          continue;
        }
        if (state === "auth_pass") {
          const pass = Buffer.from(line, "base64").toString("utf8");
          state = "cmd";
          if (user === expectedUser && pass === expectedCode) sock.write("235 2.7.0 Authentication successful\r\n");
          else sock.write("535 5.7.8 Error: authentication failed\r\n");
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO")) sock.write("250-mock.smtp.qq.com\r\n250 AUTH LOGIN\r\n");
        else if (upper === "AUTH LOGIN") { state = "auth_user"; sock.write("334 VXNlcm5hbWU6\r\n"); }
        else if (upper.startsWith("MAIL FROM:")) { curFrom = line.slice(10).trim(); curTo = []; sock.write("250 Ok\r\n"); }
        else if (upper.startsWith("RCPT TO:")) { curTo.push(line.slice(8).trim()); sock.write("250 Ok\r\n"); }
        else if (upper === "DATA") { state = "data"; dataLines = []; sock.write("354 End data with <CR><LF>.<CR><LF>\r\n"); }
        else if (upper === "QUIT") { sock.write("221 Bye\r\n"); sock.end(); }
        else sock.write("250 Ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return { port, received, close: () => new Promise<void>((resolve) => srv.close(() => resolve())) };
}

async function startMockImap(expectedUser: string, expectedCode: string): Promise<{
  port: number;
  drafts: string[];
  close: () => Promise<void>;
}> {
  const drafts: string[] = [];
  const inboxMsgHeader = [
    "Message-ID: <inbox-001@qq.com>",
    `Subject: ${encodeMimeHeader("请确认下周二项目评审时间")}`,
    `From: ${encodeMimeHeader("示例协作方")} <partner@example.com>`,
    "Date: Mon, 07 Dec 2026 09:30:00 +0800",
    "",
  ].join("\r\n");
  const inboxMsgBody = Buffer.from("麻烦您在今天下班前确认下周二下午三点的评审会议是否方便出席。", "utf8").toString("base64");

  const srv = net.createServer((sock) => {
    sock.on("error", () => {});
    let rawBuf = Buffer.alloc(0);
    let appendPending: { tag: string; bytesLeft: number; chunks: Buffer[] } | null = null;
    let authed = false;

    sock.write("* OK Mock IMAP4rev1 ready\r\n");
    sock.on("data", (chunk: Buffer) => {
      rawBuf = Buffer.concat([rawBuf, chunk]);
      while (true) {
        if (appendPending) {
          if (rawBuf.length < appendPending.bytesLeft + 2) break;
          const body = rawBuf.subarray(0, appendPending.bytesLeft).toString("utf8");
          rawBuf = rawBuf.subarray(appendPending.bytesLeft + 2);
          drafts.push(body);
          sock.write(`${appendPending.tag} OK APPEND completed\r\n`);
          appendPending = null;
          continue;
        }
        const idx = rawBuf.indexOf("\r\n");
        if (idx < 0) break;
        const line = rawBuf.subarray(0, idx).toString("utf8");
        rawBuf = rawBuf.subarray(idx + 2);

        const sp = line.indexOf(" ");
        if (sp < 0) continue;
        const tag = line.slice(0, sp);
        const rest = line.slice(sp + 1).trim();
        const upper = rest.toUpperCase();

        if (upper.startsWith("LOGIN ")) {
          const m = /^LOGIN\s+"([^"]+)"\s+"([^"]+)"$/i.exec(rest);
          if (m && m[1] === expectedUser && m[2] === expectedCode) {
            authed = true;
            sock.write(`${tag} OK LOGIN completed\r\n`);
          } else {
            sock.write(`${tag} NO Authentication failed\r\n`);
          }
        } else if (!authed) {
          sock.write(`${tag} NO Not authenticated\r\n`);
        } else if (upper === "NOOP") {
          sock.write(`${tag} OK NOOP completed\r\n`);
        } else if (upper.startsWith("SELECT ")) {
          sock.write("* 1 EXISTS\r\n");
          sock.write(`${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (upper === "UID SEARCH ALL") {
          sock.write("* SEARCH 101\r\n");
          sock.write(`${tag} OK UID SEARCH completed\r\n`);
        } else if (upper.startsWith("UID FETCH 101")) {
          const hBytes = Buffer.from(inboxMsgHeader, "utf8");
          const bBytes = Buffer.from(inboxMsgBody, "utf8");
          sock.write(`* 1 FETCH (UID 101 FLAGS () BODY[HEADER.FIELDS (MESSAGE-ID SUBJECT FROM DATE)] {${hBytes.length}}\r\n`);
          sock.write(hBytes);
          sock.write(` BODY[TEXT]<0> {${bBytes.length}}\r\n`);
          sock.write(bBytes);
          sock.write(")\r\n");
          sock.write(`${tag} OK UID FETCH completed\r\n`);
        } else if (upper.startsWith("APPEND ")) {
          const lit = /\{(\d+)\}$/.exec(rest);
          if (lit) {
            appendPending = { tag, bytesLeft: Number(lit[1]), chunks: [] };
            sock.write("+ Ready for literal data\r\n");
          } else {
            sock.write(`${tag} BAD Missing literal\r\n`);
          }
        } else if (upper.startsWith("SEARCH HEADER MESSAGE-ID ")) {
          const id = rest.slice("SEARCH HEADER MESSAGE-ID ".length).replace(/^"|"$/g, "");
          const hitIdx = drafts.findIndex((d) => d.includes(id));
          sock.write(hitIdx >= 0 ? `* SEARCH ${hitIdx + 1}\r\n` : "* SEARCH\r\n");
          sock.write(`${tag} OK SEARCH completed\r\n`);
        } else if (upper === "LOGOUT") {
          sock.write("* BYE Logging out\r\n");
          sock.write(`${tag} OK LOGOUT completed\r\n`);
          sock.end();
        } else {
          sock.write(`${tag} OK\r\n`);
        }
      }
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return { port, drafts, close: () => new Promise<void>((resolve) => srv.close(() => resolve())) };
}

test("RFC 2047 中文编码/解码、邮箱格式防注入与配置脱敏（绝不泄露授权码）", () => {
  assert.equal(validateEmailAddress("demo@qq.com"), true);
  assert.equal(validateEmailAddress("bad\r\nBcc:evil@x.com"), false);
  assert.equal(validateEmailAddress("not-an-email"), false);

  const enc = encodeMimeHeader("关于下周课程实验报告的说明");
  assert.match(enc, /^=\?UTF-8\?B\?/);
  assert.equal(decodeMimeHeader(enc), "关于下周课程实验报告的说明");

  const mime = buildRawMimeMessage({
    fromEmail: "owner@qq.com",
    fromName: "测试主人",
    to: ["friend@example.com"],
    subject: "周报草稿",
    text: "本周完成了第 6 步架构验证。",
  });
  assert.match(mime.raw, /Message-ID: <sl\./);
  assert.match(mime.raw, /Content-Transfer-Encoding: base64/);

  saveMailConfig({
    enabled: true,
    preset: "qq",
    email: "owner@qq.com",
    authCode: "qq-auth-secret-16",
  });
  const cfg = readMailConfig();
  assert.equal(cfg.smtpHost, "smtp.qq.com");
  assert.equal(cfg.imapHost, "imap.qq.com");
  assert.equal(cfg.authCode, "qq-auth-secret-16");

  const view = mailConfigView();
  assert.equal(view.config.hasAuthCode, true);
  assert.ok(!JSON.stringify(view).includes("qq-auth-secret-16"), "🔒 授权码绝不能回传给前端");
});

test("QQ 邮箱完整闭环：连接测试 + 收件箱只读抓取 + 存草稿与 IMAP 回读 + 确认发信与 SMTP 回执", async () => {
  const smtp = await startMockSmtp("owner@qq.com", "auth-code-ok");
  const imap = await startMockImap("owner@qq.com", "auth-code-ok");
  closeServers.push(smtp.close, imap.close);

  const cfg = saveMailConfig({
    enabled: true,
    preset: "custom",
    email: "owner@qq.com",
    authCode: "auth-code-ok",
    smtpHost: "127.0.0.1",
    smtpPort: smtp.port,
    imapHost: "127.0.0.1",
    imapPort: imap.port,
    draftsFolder: "Drafts",
    inboxSyncEnabled: true,
    secure: false,
  });

  const probe = await testMailConnection(cfg);
  assert.equal(probe.ok, true, probe.note);

  const sync = await syncMailInbox({ cfg, ingest: false });
  assert.equal(sync.ok, true, sync.note);
  assert.equal(sync.items.length, 1);
  assert.equal(sync.items[0].subject, "请确认下周二项目评审时间");
  assert.match(sync.items[0].from, /示例协作方/);
  assert.match(sync.items[0].preview, /评审会议/);
  assert.equal(sync.items[0].unread, true);

  const draftPrev = stageMailWritePreview({
    mode: "draft",
    to: ["partner@example.com"],
    subject: "回复：项目评审时间确认",
    text: "周二下午三点可以参加，感谢安排。",
  }, cfg);
  assert.equal(draftPrev.ok, true);
  if (!draftPrev.ok) return;
  assert.equal(draftPrev.preview.hardFloor, false);

  const draftRes = await confirmMailWrite(draftPrev.preview.id, { cfg, privacy: false });
  assert.equal(draftRes.ok, true, draftRes.detail);
  assert.equal(draftRes.verified, true);
  assert.equal(imap.drafts.length, 1);
  assert.match(draftRes.detail, /草稿箱回读确认/);

  const sendPrev = stageMailWritePreview({
    mode: "send",
    to: ["partner@example.com"],
    subject: "正式回执：已确认参会",
    text: "您好，我这边确认周二下午三点准时参会。",
  }, cfg);
  assert.equal(sendPrev.ok, true);
  if (!sendPrev.ok) return;
  assert.equal(sendPrev.preview.hardFloor, true, "🔒 正式发信必须是硬地板");

  const sendRes = await confirmMailWrite(sendPrev.preview.id, { cfg, privacy: false });
  assert.equal(sendRes.ok, true, sendRes.detail);
  assert.equal(sendRes.verified, true);
  assert.equal(smtp.received.length, 1);
  assert.deepEqual(smtp.received[0].to, ["<partner@example.com>"]);

  const blockedLocal = stageMailWritePreview({
    mode: "draft",
    to: ["partner@example.com"],
    subject: "私密备忘",
    text: "仅本机保留内容",
    localOnly: true,
  }, cfg);
  assert.equal(blockedLocal.ok, false);
  const pCancel = stageMailWritePreview({ mode: "send", to: ["partner@example.com"], subject: "取消测试", text: "测试" }, cfg);
  if (pCancel.ok) assert.equal(cancelMailWrite(pCancel.preview.id), true);
});

test("✉️ QQ 邮箱统一口径：isMailSource 识别 + MailProgressStore 支持 RFC 5322 Message-ID（2026-12-08）", async () => {
  const { isMailSource } = await import("../screenrec/offers");
  const { MailProgressStore } = await import("../google/progress");
  const Database = (await import("better-sqlite3")).default;
  assert.equal(isMailSource("QQ邮箱 · partner@example.com"), true);
  assert.equal(isMailSource("Gmail · partner@example.com"), true);
  assert.equal(isMailSource("微信·小陈"), false);

  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE todos(id INTEGER PRIMARY KEY, what TEXT, state TEXT, due_at TEXT); INSERT INTO todos VALUES(1,'回复评审邮件','open','')");
    const store = new MailProgressStore(db);
    const now = Date.now();
    assert.equal(store.link(1, { messageId: "<msg-001@qq.com>", threadId: "qqth:abcdef0123456789", at: now - 10_000 }), true);
    const added = store.observe([{
      id: "<msg-002@qq.com>",
      threadId: "qqth:abcdef0123456789",
      at: now - 1000,
      subject: "Re: 项目评审时间确认",
      from: "partner@example.com",
      preview: "时间改到周三下午两点",
      unread: true,
    }], now);
    assert.equal(added, 1, "同主题 QQ 邮箱后续回复必须进入 MailProgressStore");
    const ups = store.updates(1);
    assert.equal(ups.length, 1);
    assert.equal(ups[0].url, "", "非 Gmail 十六进制 ID 不拼无效 Gmail 链接");
  } finally { db.close(); }
});

test("✉️ MIME multipart / quoted-printable / HTML <style> 正文摘要解码（防乱码与 CSS 泄漏）", () => {
  const mpRaw = [
    "This is a multi-part message in MIME format.",
    "",
    "--PartBoundary_001",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "=E6=82=A8=E7=9A=84=E9=A1=B9=E7=9B=AE=E5=AE=A1=E6=A0=B8=E5=B7=B2=E9=80=9A=",
    "=E8=BF=87=EF=BC=8C=E8=AF=B7=E5=9C=A8=E5=91=A8=E4=BA=94=E5=89=8D=E7=A1=AE=E8=AE=A4=E3=80=82",
    "--PartBoundary_001",
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from("<html><head><style>body{color:red}</style></head><body><p>HTML版</p></body></html>", "utf8").toString("base64"),
    "--PartBoundary_001--",
  ].join("\r\n");
  const mpOut = decodeBodySnippet(mpRaw, { contentType: 'multipart/alternative; boundary="PartBoundary_001"' });
  assert.equal(mpOut, "您的项目审核已通过，请在周五前确认。");
  assert.doesNotMatch(mpOut, /multi-part|PartBoundary|quoted-printable/i);

  const htmlRaw = `<!DOCTYPE html><html><head><title>通知</title><style>body{font-family:sans-serif;margin:0;}</style></head><!-- hidden --><body><div>您好&nbsp;示例用户：<br/>本月补贴清单已更新&mdash;请核对。<span class="trun`;
  const htmlOut = decodeBodySnippet(htmlRaw, { contentType: "text/html; charset=utf-8" });
  assert.equal(htmlOut, "您好 示例用户： 本月补贴清单已更新—请核对。");
  assert.doesNotMatch(htmlOut, /font-family|hidden|<span/i);

  const fullB64 = Buffer.from("这是一封测试通知，请于明早九点前提交材料。", "utf8").toString("base64");
  const truncatedB64 = fullB64.slice(0, fullB64.length - 2);
  const b64Out = decodeBodySnippet(truncatedB64, { contentType: "text/plain; charset=utf-8", transferEncoding: "base64" });
  assert.match(b64Out, /^这是一封测试通知，请于明早九点前提交/);
});
