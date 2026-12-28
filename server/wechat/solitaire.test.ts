import assert from "node:assert/strict";
import { test } from "node:test";
import { mapDashMsg } from "./dashClient";
import { WX_TYPE, type WxMessage } from "./pullClient";
import { collapseSolitaire, solitairePoint, solitaireTitle, splitSolitaire } from "./solitaire";
import { keepMessage, ownerSpoke, pointOf } from "./source";

const HEAD = "#接龙\n统计周三下午能来实验室的人，到 305 集合\n例 姓名 几点后有空";
const list = (...names: string[]) => `${HEAD}\n\n${names.map((n, i) => `${i + 1}. ${n} 都有空`).join("\n")}`;
const dash = (title: string, o: Record<string, unknown> = {}) => ({
  create_time: 100, msg_type: 49, sender_name: "甲",
  content_raw: `<msg><appmsg><title>${title}</title><type>53</type></appmsg></msg>`,
  xml_parsed: { app_type: 53, title, text: `[链接] ${title}` }, ...o,
});
const wx = (content: string, o: Partial<WxMessage> = {}): WxMessage =>
  ({ id: String(Math.random()), sender: "s", name: "甲", ts: 1, type: WX_TYPE.SOLITAIRE, content, self: false, ...o });

test("📋 接龙：appmsg 53 认成接龙，不再落成链接（链接不存，以前整条丢了）", () => {
  const w = mapDashMsg(dash(list("甲")))!;
  assert.equal(w.type, WX_TYPE.SOLITAIRE);
  assert.match(w.content, /^\[接龙\] #接龙/);
  assert.ok(w.content.includes("305 集合"));
  assert.equal(keepMessage(w), true);
  const raw = mapDashMsg(dash(list("甲"), { xml_parsed: { app_type: 53 } }))!;
  assert.equal(raw.type, WX_TYPE.SOLITAIRE);
  assert.equal(solitaireTitle({}, "<msg><appmsg><title>a &amp; b</title></appmsg></msg>"), "a & b");
  assert.notEqual(mapDashMsg(dash("", { xml_parsed: { app_type: 53 }, content_raw: "<msg/>" }))!.type, WX_TYPE.SOLITAIRE);
});

test("📋 接龙：拆成说明 + 名单", () => {
  const { head, entries } = splitSolitaire(`[接龙] ${list("甲", "乙")}`);
  assert.equal(head, "统计周三下午能来实验室的人，到 305 集合 例 姓名 几点后有空");
  assert.deepEqual(entries, ["1. 甲 都有空", "2. 乙 都有空"]);
  assert.deepEqual(splitSolitaire("[接龙] #接龙\n只有说明").entries, []);
});

test("📋 接龙要点：别人发的带说明和整张名单；他自己发的写他接的那一行", () => {
  const other = pointOf(wx(`[接龙] ${list("甲", "乙")}`, { name: "乙" }));
  assert.ok(other.startsWith("接龙「统计周三下午能来实验室的人，到 305 集合"), other);
  assert.ok(other.includes("最新一条是 乙 发的"));
  assert.ok(other.includes("已接 2 人：1. 甲 都有空；2. 乙 都有空"));
  const mine = wx(`[接龙] ${list("甲", "乙", "丙")}`, { self: true, name: "我" });
  assert.ok(pointOf(mine).startsWith("我（主人自己） 接龙了：3. 丙 都有空（接龙「统计周三"), pointOf(mine));
  assert.equal(ownerSpoke(mine), true, "他接了龙 = 他在这个群说了话");
  assert.ok(solitairePoint(wx("[接龙] " + list("甲")), "", "我").length <= 600);
});

test("📋 同一批里同一个接龙：别人发的只留最新那条，他自己的留着，别的消息不动", () => {
  const a = wx(`[接龙] ${list("甲")}`, { id: "a" });
  const t = wx("快接龙", { id: "t", type: WX_TYPE.TEXT });
  const b = wx(`[接龙] ${list("甲", "乙")}`, { id: "b" });
  const me = wx(`[接龙] ${list("甲", "乙", "丙")}`, { id: "me", self: true });
  const c = wx(`[接龙] ${list("甲", "乙", "丙", "丁")}`, { id: "c" });
  const other = wx("[接龙] #接龙\n另一件事\n1. 甲", { id: "o" });
  assert.deepEqual(collapseSolitaire([a, t, b, me, c, other]).map((m) => m.id), ["t", "me", "c", "o"]);
});
