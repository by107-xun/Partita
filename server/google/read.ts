import type { GoogleInboxItem } from "../../shared/protocol";
import { filterSecrets } from "../secretFilter";
import { exchangeGoogleToken, readGrant, type GoogleSource } from "./oauth";

class GoogleReadError extends Error {
  constructor(readonly status: number) {
    super(status === 401 ? "Google 授权无效，请重新授权。"
      : status === 403 ? "Google 拒绝读取，请检查对应 API 是否启用、账号是否允许授权。"
      : status === 429 ? "Google 请求太频繁，请稍后再试。"
      : `Google 读取失败（HTTP ${status}）。`);
  }
}

async function getGoogle<T>(path: string, token: string, params: Record<string, string>): Promise<T> {
  const url = new URL(path);
  url.search = new URLSearchParams(params).toString();
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
  } catch { throw new Error("连不上 Google API，请检查这台电脑的网络。"); }
  if (!response.ok) throw new GoogleReadError(response.status);
  return await response.json() as T;
}

export async function readGoogleSource(source: GoogleSource, grant = readGrant(source)) {
  if (!grant) return null;
  const { refresh_token, ...client } = grant;
  const { access_token } = await exchangeGoogleToken(source, client, { grant_type: "refresh_token", refresh_token });
  return { source, items: await readInbox(access_token) };
}

function safeText(value: unknown, limit: number): string {
  return typeof value === "string" ? filterSecrets(value).replace(/[\s\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, limit) : "";
}

interface Message {
  id?: string;
  threadId?: string;
  internalDate?: string;
  labelIds?: string[];
  snippet?: string;
  payload?: { headers?: { name: string; value: string }[] };
}

async function readInbox(token: string): Promise<GoogleInboxItem[]> {
  const endpoint = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
  const { messages = [] } = await getGoogle<{ messages?: Pick<Message, "id">[] }>(endpoint, token, {
    labelIds: "INBOX", q: "newer_than:14d", maxResults: "20", fields: "messages(id)",
  });
  const out: GoogleInboxItem[] = [];
  for (let i = 0; i < messages.length; i += 5) {
    const results = await Promise.all(messages.slice(i, i + 5).map(async ({ id }) => {
      if (!id || !/^[a-z\d]+$/i.test(id)) return null;
      try {
        const m = await getGoogle<Message>(`${endpoint}/${id}`, token, {
          format: "full", fields: "threadId,internalDate,labelIds,snippet,payload(headers)",
        });
        const header = (name: string, limit: number) => safeText(m.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value, limit);
        return {
          id, at: Number(m.internalDate) || 0, unread: m.labelIds?.includes("UNREAD") ?? false,
          ...(typeof m.threadId === "string" && /^[a-z\d]+$/i.test(m.threadId) ? { threadId: m.threadId } : {}),
          subject: header("subject", 200) || "（无主题）", from: header("from", 160), preview: safeText(m.snippet, 200),
        };
      } catch (error) {
        if (error instanceof GoogleReadError && error.status === 404) return null;
        throw error;
      }
    }));
    for (const item of results) if (item) out.push(item);
  }
  return out.sort((a, b) => b.at - a.at);
}

