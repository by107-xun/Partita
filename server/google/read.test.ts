import assert from "node:assert/strict";
import { test } from "node:test";
import { GOOGLE_SCOPES } from "./oauth";
import { readGoogleSource } from "./read";

const grant = { client_id: "example.apps.googleusercontent.com", client_secret: "example", refresh_token: "example" };

test("Gmail 只读收件箱，邮件摘要发到控制台前先过滤验证码", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    calls.push(url.host + url.pathname);
    if (url.hostname === "oauth2.googleapis.com") {
      assert.equal((init?.body as URLSearchParams).get("grant_type"), "refresh_token");
      return Response.json({ access_token: "example", expires_in: 3600, scope: GOOGLE_SCOPES.gmail });
    }
    assert.notEqual(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer example");
    if (url.pathname.endsWith("/messages")) {
      assert.equal(url.searchParams.get("labelIds"), "INBOX");
      return Response.json({ messages: [{ id: "abc" }, { id: "def" }] });
    }
    if (url.pathname.endsWith("/def")) return new Response(null, { status: 404 });
    assert.equal(url.searchParams.get("fields"), "threadId,internalDate,labelIds,snippet,payload(headers)");
    return Response.json({
      threadId: "aaa", internalDate: "1783452000000", labelIds: ["UNREAD"], snippet: "登录验证码 123456",
      payload: { headers: [{ name: "Subject", value: "示例邮件" }, { name: "From", value: "test@example.com" }] },
    });
  });
  assert.deepEqual(await readGoogleSource("gmail", grant), {
    source: "gmail", items: [{ id: "abc", threadId: "aaa", at: 1783452000000, unread: true, subject: "示例邮件", from: "test@example.com", preview: "登录验证码 【已滤掉】" }],
  });
  assert.equal(calls.length, 4);
});

