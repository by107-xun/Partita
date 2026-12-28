import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalMomentId, parsePost, interactionTallies, momentsRevision, type MomentPost } from "./momentsModel";

const fixture = (content = "<![CDATA[合成 <正文> & 原样]]>", extra = "", media = "") => `<SnsDataItem><TimelineObject><id>9223372036854775809</id><username>synthetic_a</username><createTime>1790000000</createTime><contentDesc>${content}</contentDesc><location poiName='合成&amp;地点'/><ContentObject><type>1</type><mediaList>${media}</mediaList></ContentObject></TimelineObject><LocalExtraInfo>${extra}</LocalExtraInfo></SnsDataItem>`;
const parse = (xml: string) => parsePost("-9223372036854775807", "synthetic_a", xml);
const base = (): MomentPost => ({ tid: "1", user: "a", at: 1, text: "", place: "", media: 0, likes: [], comments: [] });

test("朋友圈 ID：带符号64位转无符号字符串，不经 Number", () => {
  assert.equal(canonicalMomentId("-9223372036854775807"), "9223372036854775809");
  assert.equal(canonicalMomentId("18446744073709551615"), "18446744073709551615");
  for (const bad of ["18446744073709551616", "-9223372036854775809", "1.2", "abc"]) assert.equal(canonicalMomentId(bad), null);
});
test("朋友圈 XML：CDATA原样、实体一次解码、单引号属性", () => {
  const p = parse(fixture())!;
  assert.equal(p.text, "合成 <正文> & 原样"); assert.equal(p.place, "合成&地点");
  assert.equal(parse(fixture("&amp;lt;"))?.text, "&lt;");
});
test("朋友圈 XML：不把错ID、错作者、坏XML当正常帖", () => {
  assert.equal(parsePost("2", "synthetic_a", fixture()), null);
  assert.equal(parsePost("-9223372036854775807", "wrong", fixture()), null);
  assert.equal(parse(fixture().replace("</TimelineObject>", "</wrong>")), null);
  assert.equal(parse('<!DOCTYPE x [<!ENTITY a SYSTEM "file:///x">]>'+fixture()), null);
});
test("朋友圈 XML：删除互动过滤；明确回复对象保留", () => {
  const active = '<user_comment><comment_id>7</comment_id><username>owner</username><content><![CDATA[合成评论]]></content><reply_username>other</reply_username><create_time>1790000010</create_time></user_comment>';
  const gone = '<user_comment><username>gone</username><b_deleted>1</b_deleted></user_comment>';
  const p = parse(fixture("", `<like_user_list>${gone}</like_user_list><comment_user_list>${active}${gone}</comment_user_list>`))!;
  assert.equal(p.likes.length, 0); assert.equal(p.comments.length, 1); assert.equal(p.comments[0].replyTo, "other");
  assert.equal(p.comments[0].id, "7");
});
test("朋友圈媒体：顺序、ID、原图/缩略图参数各自保留", () => {
  const p = parse(fixture("", "", '<media><id>111</id><type>2</type><url key="11" token="a" enc_idx="3">https://mmsns.qpic.cn/a</url><thumb key="22" token="b">https://mmsns.qpic.cn/b</thumb></media><media><id>222</id><type>6</type></media>'))!;
  assert.equal(p.media, 2); assert.equal(p.mediaItems?.[1].slot, 2); assert.equal(p.mediaItems?.[1].id, "222");
  assert.equal(p.mediaItems?.[0].original?.key, "11"); assert.equal(p.mediaItems?.[0].thumbnail?.key, "22");
});

test("朋友圈评论：64位ID与明确引用不丢失；重复同一评论ID不重复计数", () => {
  const a = '<user_comment><comment_id>1</comment_id><comment_64id>18446744073709551614</comment_64id><username>synthetic_b</username><content>第一句</content></user_comment>';
  const b = '<user_comment><comment_64id>18446744073709551613</comment_64id><ref_comment_64id>18446744073709551614</ref_comment_64id><username>synthetic_c</username><content>第二句</content></user_comment>';
  const p = parse(fixture("", `<comment_user_list>${a}${a}${b}</comment_user_list>`))!;
  assert.equal(p.comments.length, 2); assert.equal(p.comments[0].id, "18446744073709551614");
  assert.equal(p.comments[1].replyTo, "synthetic_b"); assert.equal(p.comments[1].replyCommentId, "18446744073709551614");
});
test("朋友圈互动：双方评论都按条计，不按帖子计一次", () => {
  const a = { ...base(), likes: [{ user: "owner", at: 10 }, { user: "owner", at: 10 }], comments: [{ user: "owner", at: 20, text: "1" }, { user: "owner", at: 30, text: "2" }] };
  const b = { ...base(), tid: "2", user: "owner", comments: [{ user: "a", at: 40, text: "3" }, { user: "a", at: 50, text: "4" }] };
  const tally = interactionTallies([a, a, b], new Map([["a", 3]]), new Set(["owner"]));
  assert.equal(tally.find((r) => r.kind === "sns_commented_by_owner")?.count, 2);
  assert.equal(tally.find((r) => r.kind === "sns_commented_owner")?.count, 2);
  assert.equal(tally.find((r) => r.kind === "sns_liked_by_owner")?.count, 1);
  assert.equal(tally.find((r) => r.kind === "sns_commented_owner")?.lastAt, 50);
});
test("朋友圈互动：没时间就未知；陌生人不创建人物", () => {
  assert.deepEqual(interactionTallies([{ ...base(), likes: [{ user: "stranger", at: 0 }] }], new Map(), new Set(["owner"])), []);
  assert.equal(interactionTallies([{ ...base(), likes: [{ user: "owner", at: 0 }] }], new Map([["a", 3]]), new Set(["owner"]))[0].lastAt, 0);
});
test("朋友圈修订：只改评论或正文也失效；批次顺序不影响", () => {
  const a = base(), b = { ...base(), tid: "2" };
  assert.equal(momentsRevision([a, b]), momentsRevision([b, a]));
  assert.notEqual(momentsRevision([a]), momentsRevision([{ ...a, comments: [{ user: "x", at: 1, text: "new" }] }]));
  assert.notEqual(momentsRevision([a]), momentsRevision([{ ...a, text: "edited" }]));
});
test("朋友圈修订：资源idx保留，临时token不触发重复分析", () => {
  const withUrl = (url: string): MomentPost => ({ ...base(), media: 1, mediaItems: [{ id: "7", slot: 1, type: "2", thumbnail: null, original: { url, md5: "", key: "secret", token: "", encIdx: "" } }] });
  assert.equal(momentsRevision([withUrl("https://mmsns.qpic.cn/a?idx=1&token=a")]), momentsRevision([withUrl("https://mmsns.qpic.cn/a?idx=1&token=b")]));
  assert.notEqual(momentsRevision([withUrl("https://mmsns.qpic.cn/a?idx=1")]), momentsRevision([withUrl("https://mmsns.qpic.cn/a?idx=2")]));
});
