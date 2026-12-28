import assert from "node:assert/strict";
import { test } from "node:test";
import type { Offer, OfferItem } from "./offers";
import { reviewList, type ReviewContext } from "./courseOffers";
import { appAtDayKey, appParts } from "../timezone";

const at = (hm: string) => appAtDayKey("2031-03-10", hm);
const weekday = appParts(at("09:00")).weekday || 7;
const entry = { id: "a", course: "城市规划2班", weekday, start: "10:00", end: "11:40", source: "手打" as const, createdAt: 1 };
const earlier = { ...entry, id: "b", start: "08:00", end: "09:45", course: "包装设计" };
function item(hm: string, title: string, text: string): OfferItem {
  return { title, text, atMs: at(hm), unsure: false, why: "everyone" };
}
function card(id: number, source: string, ...items: OfferItem[]): Offer {
  return { id, source, items, state: "pending", fromMs: items[0].atMs, toMs: items.at(-1)!.atMs };
}
function setup() {
  const notice = card(10, "微信群「同学群」", item("09:15", "课堂作品算期末考核", "上课，今天这节课的东西当期末考核"));
  const audio = card(20, "手机随身听", item("10:03", "完成期末作业，标出公园和车站位置", "再说下最后的作业"));
  const check = { ...item("11:17", "大作业带实物展示", "下次展示你们的作品"), when: "下两次课" };
  const option = item("11:10", "练习调色", "可以练习一下调色");
  const lecture = card(30, "课堂纪要·城市规划2班", option, check);
  const photo = { channel: "phone" as const, doing: "拍照", fromMs: at("10:20"), status: "active",
    statement: "照片：图上的字：「公园布局 / 车站分布」｜拍摄前后语音：无关语音" };
  const ctx: ReviewContext = { entries: [earlier, entry], photos: () => [photo], chat: () => ["我（主人自己）：等一下去上课"] };
  const raw = [notice, audio, lecture];
  return { raw, ctx, notice, audio, lecture, photo, check, option };
}

test("同一交付只审批一次，授课安排、可选练习、图上步骤分开标明", () => {
  const { raw, ctx } = setup();
  const saved = JSON.stringify(raw);
  const rows = reviewList(raw, ctx);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.items.length, 1);
  assert.equal(row.memberIds?.length, 3);
  assert.ok(Number.isSafeInteger(row.id) && row.id > 0);
  const [i] = row.items;
  assert.match(i.title, /城市规划.*大作业/);
  assert.doesNotMatch(i.title, /调色/);
  assert.match(i.details!, /可选练习.*调色/);
  assert.match(i.details!, /课件参考.*公园布局/);
  assert.match(i.details!, /群聊提醒.*期末考核/);
  assert.ok(!i.details!.includes("无关语音"));
  assert.equal(i.when, "下两次课");
  assert.equal(i.dueAt, undefined);
  assert.equal(JSON.stringify(raw), saved);
  assert.equal(reviewList([...raw].reverse(), ctx)[0].id, row.id);
});

test("预告跨上一堂课必须有本人未来上课的佐证，冲突课程和独立要求不合并", () => {
  const { raw, ctx, notice } = setup();
  for (const line of ["别人：一会去上课", "我（主人自己）：不去上课", ""]) {
    assert.equal(reviewList(raw, { ...ctx, chat: () => [line] }).length, 2);
  }
  notice.items[0].text += "包装设计";
  assert.equal(reviewList(raw, ctx).length, 2);
  notice.items[0].text = "上课这节课算最后考核，还要单独发给我";
  assert.equal(reviewList(raw, ctx).length, 2);
});

test("无课表、同一时段两门课、两份交付、多个项目或独立期限均保留原卡", () => {
  const { raw, ctx, check, option, audio, lecture } = setup();
  assert.equal(reviewList(raw, { ...ctx, entries: [] }).length, 3);
  assert.equal(reviewList(raw, { ...ctx, entries: [...ctx.entries, { ...entry, course: "物理" }] }).length, 3);
  assert.equal(reviewList([...raw, { ...audio, id: 70 }], ctx).length, 4);
  for (const change of [
    { ...audio, immediate: true }, { ...audio, quiet: true },
    { ...audio, items: [{ ...audio.items[0], title: "包装设计期末作业" }] },
    { ...audio, items: [{ ...audio.items[0], when: "下月" }] },
    { ...audio, items: [{ ...audio.items[0], title: "独立交期末报告" }] },
  ]) assert.equal(reviewList([raw[0], change, lecture], ctx).length, 3);
  lecture.items = [check, { ...option, text: "可以练习，但必须提交成果" }];
  assert.equal(reviewList(raw, ctx).length, 3);
});

test("迟到照片不变更审批对象，本地记录、近邻无关照片、附加语音都不能冒充课件", () => {
  const { raw, ctx, photo } = setup();
  const [before] = reviewList(raw, { ...ctx, photos: () => [
    { ...photo, localOnly: true }, { ...photo, status: "deleted" }, { ...photo, doing: "截图" },
    { ...photo, fromMs: at("11:45") }, { ...photo, statement: "图上的字：「公交站台」｜拍摄前后语音：公园和车站" },
    { ...photo, statement: "图上的字：「课程作业要求 / 完成期末项目」" },
  ] });
  assert.doesNotMatch(before.items[0].details!, /课件参考/);
  assert.equal(before.id, reviewList(raw, ctx)[0].id);
  raw[1].items[0].title += "和广场";
  assert.notEqual(reviewList(raw, ctx)[0].id, before.id);
});

test("已挂的短答按同会话重核，保留原定时刻，原始卡不改写", () => {
  const { ctx } = setup();
  const text = "小甲：6：10";
  const item1 = { ...item("17:30", "去看展", text), dueAt: new Date(at("18:10")).toISOString() };
  const raw = card(99, "微信群「周末」", item1);
  const [result] = reviewList([raw], { ...ctx, chat: () =>
    ["小甲：开黑吗", "我（主人自己）：几点", "小乙 发了图片：[图片] 展厅", text, "小甲：最晚"] });
  assert.match(result.items[0].title, /开黑.*最晚18:10/);
  assert.equal(result.items[0].dueAt, item1.dueAt);
  assert.equal(item1.title, "去看展");
});

test("同主题多项要求可合并，新的交付与有时限的动作各自保留", () => {
  const { ctx, raw, lecture } = setup();
  const detail = item("10:22", "公园和车站至少标两个出口", "图上公园和车站的位置至少要标两个出口");
  const extra = card(80, "手机拍的照片", detail);
  const second = card(81, "手机随身听", item("10:45", "上传公园和车站照片", "要求先上传公园和车站照片"));
  lecture.items.push(item("11:12", "公园、车站标上比例尺", "公园和车站图里要求有比例尺"));
  const list = reviewList([...raw, extra, second], ctx);
  assert.equal(list.length, 2);
  assert.equal(list[0].memberIds?.length, 4);
  assert.match(list[0].items[0].details!, /要求补充.*两个出口/);
  assert.match(list[0].items[0].details!, /要求补充.*比例尺/);
  assert.equal(list[1].id, second.id);
  detail.when = "周四前";
  assert.equal(reviewList([...raw, extra], ctx).length, 2);
});

test("同名成员的邀约按会话取证，不能把另一群的报时接上来", () => {
  const { ctx } = setup();
  const text = "小丁：15:20";
  const invite = ["小丁：排练吗", "我（主人自己）：几点"];
  const first = { ...card(81, "微信群「活动」", item("14:30", "待核对", text)), wxGroup: "first" };
  const second = { ...first, id: 82, wxGroup: "second" };
  const rows = reviewList([first, second], { ...ctx, chat: o => o.wxGroup === "first" ? [...invite, text] : [text] });
  assert.match(rows[0].items[0].title, /排练/);
  assert.equal(rows[1].items[0].title, "待核对");
});
