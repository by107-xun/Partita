import fs from "node:fs";
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { GOOGLE_SCOPES, desktopClient, exchangeGoogleToken, readGrant, removeGrant, saveGrant, type DesktopClient, type GoogleSource } from "./oauth";

async function authorize(source: GoogleSource, fileOrReauth: string): Promise<void> {
  let client: DesktopClient | null = null;
  if (fileOrReauth === "--reauth") {
    const existing = readGrant(source);
    client = existing ? { client_id: existing.client_id, client_secret: existing.client_secret } : null;
    if (!client) throw new Error("本机尚无已保存的 Google 客户端凭据，请传入从 Google Cloud 下载的桌面应用 OAuth JSON 路径。");
  } else {
    const parsed = JSON.parse(fs.readFileSync(fileOrReauth, "utf8")) as { installed?: unknown };
    client = desktopClient(parsed.installed ?? parsed);
    if (!client) throw new Error("请选择从 Google Cloud 下载的「桌面应用」OAuth 客户端 JSON。");
  }

  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const server = http.createServer();

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("打不开本机授权回调。");
    const redirect = `http://127.0.0.1:${addr.port}/google-oauth`;
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: client.client_id, redirect_uri: redirect, response_type: "code", scope: GOOGLE_SCOPES[source],
      access_type: "offline", prompt: "consent", state, code_challenge: challenge, code_challenge_method: "S256",
    }).toString();

    const code = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("授权超时，请重新运行命令。")), 5 * 60_000);
      server.on("request", (req, res) => {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        let cb: URL | null = null;
        try { cb = new URL(req.url ?? "/", redirect); } catch {  }
        if (req.method !== "GET" || cb?.pathname !== "/google-oauth" || cb.searchParams.get("state") !== state) {
          res.writeHead(400).end("授权回调无效。");
          return;
        }
        clearTimeout(timeout);
        const code = cb.searchParams.get("code");
        if (!code) {
          res.end("本次未授权，请返回 Partita。");
          reject(new Error("此次未获得 Google 授权。"));
          return;
        }
        res.end("已收到 Google 回调。最终连接结果请看 Partita 命令行。");
        resolve(code);
      });
      console.log(`请在本机浏览器打开以下地址，完成 Google 只读授权：\n${url.href}`);
    });
    const tokens = await exchangeGoogleToken(source, client, {
      grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect,
    });
    if (!tokens.refresh_token) throw new Error("Google 没有发放供后台读取的令牌，请重新授权。");
    saveGrant(source, { ...client, refresh_token: tokens.refresh_token });
    console.log("授权已保存。打开 Partita 控制台「课和会」页，点对应的读取按钮。");
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function main(): Promise<void> {
  const [source, value] = process.argv.slice(2);
  if (source !== "gmail" || !value) {
    console.error('用法：npm run google:connect -- gmail "<桌面 OAuth 客户端 JSON 路径>"\n续期：npm run google:connect -- gmail --reauth\n断开：npm run google:connect -- gmail --disconnect');
    process.exitCode = 1;
    return;
  }
  if (value === "--disconnect") {
    removeGrant(source);
    console.log("已删除本机授权。也可以在 Google 账号的第三方应用访问页撤销授权。");
    return;
  }
  await authorize(source, value);
}

void main().catch((error: unknown) => {
  console.error(error instanceof SyntaxError ? "OAuth 客户端文件不是有效的 JSON。" : error instanceof Error ? error.message : "授权失败。");
  process.exitCode = 1;
});
