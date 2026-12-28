import assert from "node:assert/strict";
import { test } from "node:test";
import { groundCard, momentsLine, parsePost } from "./moments";

const xml = (o: { t: number; text: string; place?: string; likes?: string[]; comments?: [string, string][] }) =>
  `<SnsDataItem><TimelineObject><id>1</id><username>wxid_a</username><createTime>${o.t}</createTime><contentDesc>${o.text}</contentDesc>`
  + `<location latitude="0" longitude="0"${o.place ? ` poiName="${o.place}"` : ""}/><ContentObject><mediaList><media><id>1</id></media><media><id>2</id></media></mediaList></ContentObject></TimelineObject>`
  + `<LocalExtraInfo><like_user_list>${(o.likes ?? []).map((u) => `<user_comment><username>${u}</username><create_time>${o.t + 60}</create_time></user_comment>`).join("")}</like_user_list>`
  + `<comment_user_list>${(o.comments ?? []).map(([u, c]) => `<user_comment><username>${u}</username><content>${c}</content><create_time>${o.t + 120}</create_time></user_comment>`).join("")}</comment_user_list></LocalExtraInfo></SnsDataItem>`;

test("📱💬 朋友圈：一条帖子拆出时间 / 字 / 地点 / 几张图 / 谁赞了 / 谁评论了", () => {
  const t = Date.parse("2026-10-20T04:00:00Z") / 1000;
  const p = parsePost("1", "wxid_a", xml({ t, text: "爬山&amp;看日出", place: "某某山", likes: ["wxid_me", "wxid_b"], comments: [["wxid_me", "好看"]] }));
  assert.equal(p?.at, t * 1000);
  assert.equal(p?.text, "爬山&看日出");
  assert.equal(p?.place, "某某山");
  assert.equal(p?.media, 2);
  assert.deepEqual(p?.likes.map((l) => l.user), ["wxid_me", "wxid_b"]);
  assert.deepEqual(p?.comments.map((c) => [c.user, c.text]), [["wxid_me", "好看"]]);
  assert.equal(parsePost("1", "x", ""), null);
});

test("📱💬 朋友圈要点：对不上帖子日期的近况、不到两条帖子撑着的爱好、帖子里没出现的地名都扔掉", () => {
  const day = (d: string) => Date.parse(`2026-${d}T04:00:00Z`);
  const posts = [
    { tid: "1", user: "a", at: day("10-20"), text: "爬山看日出", place: "某某山", media: 1, likes: [], comments: [] },
    { tid: "2", user: "a", at: day("10-12"), text: "又去爬山", place: "", media: 0, likes: [], comments: [] },
    { tid: "3", user: "a", at: day("10-05"), text: "考完试了", place: "", media: 0, likes: [], comments: [] },
  ];
  const raw = JSON.stringify({
    recent: [{ date: "10-20", what: "去某某山看日出", postId: "1", quote: "爬山看日出" }, { date: "09-01", what: "编出来的一条", postId: "99", quote: "不存在" }],
    interests: [{ what: "爬山", evidence: [{ postId: "1", quote: "爬山" }, { postId: "2", quote: "爬山" }] }, { what: "做饭", evidence: [{ postId: "3", quote: "考完试了" }] }],
    places: ["某某山", "没去过的地方"],
  });
  const c = groundCard(raw, posts);
  assert.deepEqual(c.recent, [{ date: "10-20", what: "去某某山看日出", postId: "1", quote: "爬山看日出" }]);
  assert.deepEqual(c.interests.map((i) => i.what), ["爬山"]);
  assert.deepEqual(c.places, ["某某山"]);
  assert.deepEqual(groundCard("不是 JSON", posts), { recent: [], interests: [], places: [] });
});

test("📱💬 给回话用的那一行：有要点才带、写明是朋友圈", () => {
  const v = { posts: 3, lastPostAt: null, madeAt: null, likesFromYou: 0, commentsFromYou: 0, likesToYou: 0, commentsToYou: 0 };
  assert.equal(momentsLine({ ...v, card: null }), "");
  assert.match(momentsLine({ ...v, card: { recent: [{ date: "10-20", what: "看日出" }], interests: [{ what: "爬山", dates: [] }], places: [] } }), /^朋友圈.*10-20 看日出.*爬山/);
});

test("朋友圈出处：只有正确日期、没有具体帖子原句的猜测不能通过", () => {
  const posts = [{ tid: "1", user: "a", at: Date.parse("2026-10-20T04:00:00Z"), text: "处理普通事务", place: "", media: 9, likes: [], comments: [] }];
  const c = groundCard(JSON.stringify({ recent: [{ date: "10-20", what: "获得奖项" }, { postId: "1", quote: "不存在的原话", what: "滑雪" }], interests: [{ what: "滑雪", dates: ["10-20", "10-21"] }] }), posts);
  assert.equal(c.recent.length, 0); assert.equal(c.interests.length, 0);
});

test("朋友圈兴趣：同一天两条独立帖子可以；同帖九图不能冒充两条", () => {
  const p = { tid: "1", user: "a", at: Date.parse("2026-10-20T04:00:00Z"), text: "又去爬山", place: "", media: 9, likes: [], comments: [] };
  const make = (ids: string[]) => JSON.stringify({ interests: [{ what: "爬山", evidence: ids.map((postId) => ({ postId, quote: "爬山" })) }] });
  assert.equal(groundCard(make(["1", "2"]), [p, { ...p, tid: "2" }]).interests.length, 1);
  assert.equal(groundCard(make(["1", "1"]), [p]).interests.length, 0);
});

import { mergeTallies, noticeTallies, type MomentNotice } from "./momentsModel";

test("📱💬 别人给他点赞 / 评论从通知表数：只数人物库里的人、发给他的；同一帖点赞只算一次、评论逐条；帖子里数过的跳过（数据编的）", () => {
  const idOf = new Map([["wx_a", 1], ["wx_b", 2]]);
  const owners = new Set(["wx_me"]);
  const n = (type: number, feed: string, from: string, at: number, to = "wx_me"): MomentNotice => ({ type, feed, from, to, at });
  const got = noticeTallies([
    n(1, "f1", "wx_a", 10), n(1, "f1", "wx_a", 11),
    n(1, "f2", "wx_a", 20),
    n(2, "f1", "wx_a", 30), n(2, "f1", "wx_a", 31),
    n(1, "f3", "wx_stranger", 40),
    n(1, "f4", "wx_b", 50, "wx_other"),
    n(1, "f9", "wx_b", 60),
  ], idOf, owners, new Set(["f9"]));
  assert.deepEqual(got.sort((x, y) => x.kind.localeCompare(y.kind)), [
    { personId: 1, kind: "sns_commented_owner", count: 2, lastAt: 31 },
    { personId: 1, kind: "sns_liked_owner", count: 2, lastAt: 20 },
  ]);
  assert.deepEqual(mergeTallies([{ personId: 1, kind: "sns_liked_owner", count: 3, lastAt: 5 }], got).find((t) => t.kind === "sns_liked_owner"), { personId: 1, kind: "sns_liked_owner", count: 5, lastAt: 20 });
});
