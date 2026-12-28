import type { WebSocket } from "ws";
import { syncGmail } from "../google/inbox";
import { readPhoneCalendar } from "../phone/calendar";
import { privacyOn } from "../privacy";
import { localSocket, send, type ClientMsg } from "./hub";

export async function onReadPersonalSource(socket: WebSocket, msg: ClientMsg<"read_personal_source">): Promise<void> {
  const source = msg.payload?.source;
  if (source !== "phone_calendar" && source !== "gmail") return;
  const fail = (error: string) => send(socket, { type: "personal_source_result", payload: { source, error } });
  if (!localSocket(socket)) return fail("请在 Partita 所在电脑打开控制台。");
  if (privacyOn()) return fail("隐私模式已开启。");
  try {
    const result = source === "gmail" ? await syncGmail() : { source, items: await readPhoneCalendar() };
    if (privacyOn()) return fail("隐私模式已开启。");
    if (!result) return fail("Gmail 尚未授权。");
    send(socket, { type: "personal_source_result", payload: result });
  } catch (error) {
    fail(error instanceof SyntaxError ? "返回了无法读取的结果。" : error instanceof Error ? error.message : "读取失败。");
  }
}
