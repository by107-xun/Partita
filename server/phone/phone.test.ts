import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { BrainToPhone, PhoneToBrain } from "../../shared/protocol";
import { checkAccess } from "../access";
import { privacyOn, setPrivacy } from "../privacy";
import { open, seal, splitPhoneId, withPhoneId } from "./envelope";
import { _setInboxDir, handlePhoneMessage, setPhoneSinks, type PhoneItem } from "./inbox";
import { _setPhoneFile, pairedPhones, pairingPayload, pairNewPhone, phoneById, relayConf, revokePhone, setRelayConf, sha256Hex, type PairedPhone } from "./pairing";
import { PhoneSession } from "./session";
import { handlePhoneShot, phoneShotsLine, setPhoneOnHelp, shotStatement, todoPoints } from "./shots";

const KEY = crypto.randomBytes(32);

test("📱 信封：封了能拆，正文原样", () => {
  const body = crypto.randomBytes(1000);
  const f = seal(KEY, "p1", "u", { type: "x", n: 1 }, body);
  const o = open(KEY, "p1", "u", f);
  assert.deepEqual(o?.head, { type: "x", n: 1 });
  assert.ok(o?.body.equals(body));
});

test("📱 信封：钥匙不对 / 改一个字节 / 方向反了 / 换个编号 → 都拆不开", () => {
  const f = seal(KEY, "p1", "u", { type: "x" });
  assert.equal(open(crypto.randomBytes(32), "p1", "u", f), null);
  const bad = Buffer.from(f); bad[20] ^= 1;
  assert.equal(open(KEY, "p1", "u", bad), null);
  assert.equal(open(KEY, "p1", "d", f), null, "大脑发给手机的帧反弹回来要拆不开");
  assert.equal(open(KEY, "p2", "u", f), null, "A 手机的帧换个编号塞进来要拆不开");
  assert.equal(open(KEY, "p1", "u", Buffer.from("garbage")), null);
});

test("📱 信封：同样的内容封两次，密文不一样（不会被看出「又发了一遍同一张图」）", () => {
  assert.notDeepEqual(seal(KEY, "p1", "u", { a: 1 }), seal(KEY, "p1", "u", { a: 1 }));
});

test("📱 中转帧前缀：跟 relay.py 的格式一致", () => {
  const f = withPhoneId("abc", Buffer.from("xyz"));
  assert.deepEqual([...f.subarray(0, 4)], [3, 0x61, 0x62, 0x63]);
  assert.deepEqual(splitPhoneId(f), { phoneId: "abc", payload: Buffer.from("xyz") });
  assert.equal(splitPhoneId(Buffer.from([5, 0x61])), null);
  assert.equal(splitPhoneId(withPhoneId("a/b", Buffer.alloc(0))), null);
});

function tmpDir(): string { return fs.mkdtempSync(path.join(os.tmpdir(), "sl-phone-")); }

test("📱 配对：口令只给一次，存下来的只有指纹；作废了就查不到", () => {
  const d = tmpDir();
  _setPhoneFile(path.join(d, "phone.json"));
  try {
    const { phone, token } = pairNewPhone("测试机");
    assert.equal(phone.tokenSha256, sha256Hex(token));
    const saved = fs.readFileSync(path.join(d, "phone.json"), "utf8");
    assert.ok(!saved.includes(token), "手机口令本身不许落盘");
    assert.equal(Buffer.from(phone.key, "base64").length, 32);
    assert.ok(phoneById(phone.id));
    assert.equal(phone.kind, "phone");
    assert.ok(phone.id.startsWith("p"));
    const w = pairNewPhone("Demo Watch", Date.now(), "watch");
    assert.equal(w.phone.kind, "watch");
    assert.ok(w.phone.id.startsWith("w"));
    assert.equal(pairedPhones().length, 2);
    assert.ok(revokePhone(w.phone.id));
    assert.ok(revokePhone(phone.id));
    assert.equal(phoneById(phone.id), undefined);
    assert.equal(pairedPhones().length, 0);
  } finally { _setPhoneFile(null); fs.rmSync(d, { recursive: true, force: true }); }
});

test("📱 二维码里没有大脑连中转的口令", () => {
  const d = tmpDir();
  _setPhoneFile(path.join(d, "phone.json"));
  try {
    setRelayConf({ url: "wss://1.2.3.4:5678/", pin: "AB".repeat(32), token: "c".repeat(64) });
    const r = relayConf();
    assert.equal(r?.url, "wss://1.2.3.4:5678");
    assert.equal(r?.pin, "ab".repeat(32));
    const { phone, token } = pairNewPhone("x");
    const qr = JSON.stringify(pairingPayload(phone, token, r, ["192.168.1.5:18765"]));
    assert.ok(!qr.includes("c".repeat(64)));
    assert.ok(qr.includes(token) && qr.includes(r!.pin));
  } finally { _setPhoneFile(null); fs.rmSync(d, { recursive: true, force: true }); }
});

function fakePhone(): PairedPhone {
  return { id: "ptest", name: "测试机", key: KEY.toString("base64"), tokenSha256: "0".repeat(64), pairedAt: 0 };
}
function harness(privacy = false) {
  const out: BrainToPhone[] = [];
  const got: PhoneToBrain[] = [];
  let closed = "";
  const s = new PhoneSession(fakePhone(), {
    via: "lan",
    send: (f) => { const o = open(KEY, "ptest", "d", f); assert.ok(o); out.push(o.head as unknown as BrainToPhone); },
    close: (why) => { closed = why; },
  }, { onMessage: (_s, m) => got.push(m) }, () => privacy);
  let seq = 0;
  const up = (m: object, opts: { seq?: number; sid?: string; body?: Buffer } = {}) =>
    s.onFrame(seal(KEY, "ptest", "u", { ...m, seq: opts.seq ?? ++seq, ...(opts.sid !== undefined ? { sid: opts.sid } : {}) }, opts.body));
  return { s, out, got, up, closed: () => closed };
}

test("📱 会话：先 hello 才认，回 welcome 带 sid 和隐私状态", () => {
  const h = harness(true);
  h.up({ type: "hello", at: Date.now(), app: "t" });
  assert.equal(h.out[0].type, "welcome");
  assert.equal((h.out[0] as Extract<BrainToPhone, { type: "welcome" }>).privacy, true);
  assert.equal(h.got[0].type, "hello");
  h.s.close("x");
});

test("📱 会话：第一句不是 hello / 第一帧解不开 → 断", () => {
  const a = harness();
  a.up({ type: "ping", at: 0 });
  assert.ok(a.closed());
  const b = harness();
  b.s.onFrame(seal(crypto.randomBytes(32), "ptest", "u", { type: "hello", seq: 1 }));
  assert.ok(b.closed());
});

test("📱 会话：sid 不对 / seq 不涨的帧丢掉（录下来再放一遍没用）", () => {
  const h = harness();
  h.up({ type: "hello", at: Date.now(), app: "t" });
  const sid = (h.out[0] as Extract<BrainToPhone, { type: "welcome" }>).sid;
  h.up({ type: "usage", screenOn: true, at: 1 }, { sid });
  h.up({ type: "usage", screenOn: true, at: 2 }, { sid: "nope" });
  h.up({ type: "usage", screenOn: true, at: 3 }, { sid, seq: 1 });
  assert.deepEqual(h.got.map((m) => m.type), ["hello", "usage"]);
  h.up({ type: "ping", at: 0 }, { sid });
  assert.equal(h.out.at(-1)?.type, "pong");
  h.s.close("x");
});

test("📱 会话：手机钟差两分钟以上，时间按差值拨回来", () => {
  const h = harness();
  h.up({ type: "hello", at: Date.now() + 10 * 60_000, app: "t" });
  assert.ok(Math.abs(h.s.clockSkewMs - 10 * 60_000) < 5000);
  assert.ok(Math.abs(h.s.toLocalTime(Date.now() + 10 * 60_000) - Date.now()) < 5000);
  const ok = harness();
  ok.up({ type: "hello", at: Date.now() + 30_000, app: "t" });
  assert.equal(ok.s.clockSkewMs, 0);
  h.s.close("x"); ok.s.close("x");
});

function inboxHarness() {
  const d = tmpDir();
  _setInboxDir(d);
  const items: (PhoneItem & { bytes: Buffer })[] = [];
  setPhoneSinks({ item: { shot: (it) => { items.push({ ...it, bytes: fs.readFileSync(it.file) }); } } });
  const out: BrainToPhone[] = [];
  const s = new PhoneSession(fakePhone(), {
    via: "relay",
    send: (f) => { const o = open(KEY, "ptest", "d", f); out.push(o!.head as unknown as BrainToPhone); },
    close: () => {},
  }, { onMessage: handlePhoneMessage }, () => false);
  let seq = 0;
  let sid = "";
  const up = (m: object, body?: Buffer) => s.onFrame(seal(KEY, "ptest", "u", { ...m, seq: ++seq, sid }, body));
  up({ type: "hello", at: Date.now(), app: "t" });
  sid = (out[0] as Extract<BrainToPhone, { type: "welcome" }>).sid;
  const send = (itemId: string, data: Buffer, sha = crypto.createHash("sha256").update(data).digest("hex")) => {
    up({ type: "item_begin", itemId, kind: "shot", name: "a.png", mime: "image/png", size: data.length, sha256: sha, at: Date.now() });
    for (let o = 0; o < data.length; o += 1000) up({ type: "item_chunk", itemId, offset: o }, data.subarray(o, o + 1000));
    up({ type: "item_end", itemId });
  };
  const acks = () => out.filter((m): m is Extract<BrainToPhone, { type: "ack" }> => m.type === "ack");
  const done = () => { s.close("x"); _setInboxDir(null); setPhoneSinks({ item: { shot: undefined } }); fs.rmSync(d, { recursive: true, force: true }); };
  return { items, acks, send, done, dir: d };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

test("📱 收件：分块拼齐、核对通过才交出去，临时文件处理完就删", async () => {
  const h = inboxHarness();
  try {
    const data = crypto.randomBytes(3500);
    h.send("item-0001", data);
    await settle();
    assert.equal(h.items.length, 1);
    assert.ok(h.items[0].bytes.equals(data));
    assert.equal(h.items[0].via, "relay");
    assert.deepEqual(h.acks().map((a) => a.ok), [true]);
    assert.ok(!fs.existsSync(h.items[0].file), "处理完临时文件要删");
  } finally { h.done(); }
});

test("📱 收件：★ 同一件再来一次（ack 丢了手机重发）→ 只回 ack，不再处理", async () => {
  const h = inboxHarness();
  try {
    const data = crypto.randomBytes(1200);
    h.send("item-0002", data);
    await settle();
    h.send("item-0002", data);
    await settle();
    assert.equal(h.items.length, 1);
    assert.deepEqual(h.acks().map((a) => a.ok), [true, true]);
  } finally { h.done(); }
});

test("📱 收件：校验对不上 → 不交出去，叫手机重发", async () => {
  const h = inboxHarness();
  try {
    h.send("item-0003", crypto.randomBytes(800), "0".repeat(64));
    await settle();
    assert.equal(h.items.length, 0);
    const a = h.acks()[0];
    assert.equal(a.ok, false);
    assert.equal(a.retry, true);
  } finally { h.done(); }
});

test("📱 收件：★ 隐私模式开着 → 照样回 ack 让手机删掉，但东西不交出去、不落盘", async () => {
  const h = inboxHarness();
  const was = privacyOn();
  setPrivacy(true);
  try {
    h.send("item-0004", crypto.randomBytes(2000));
    await settle();
    assert.equal(h.items.length, 0);
    assert.equal(h.acks()[0].ok, true);
    const tmp = path.join(h.dir, "tmp");
    assert.ok(!fs.existsSync(tmp) || fs.readdirSync(tmp).length === 0, "隐私模式下一个字节都不许落盘");
  } finally { setPrivacy(was); h.done(); }
});

test("📱 门禁：/phone 只在大脑 WebSocket 上、手机功能开着才放；HTTP 口不放", () => {
  const req = (door?: "ws" | "http") => ({ remoteAddress: "192.168.1.9", origin: undefined, url: "/phone", door });
  assert.equal(checkAccess(req("ws"), { PARTITA_PHONE: "1" }, () => "t").ok, true);
  assert.equal(checkAccess(req("ws"), {}, () => "t").ok, false);
  assert.equal(checkAccess(req("http"), { PARTITA_PHONE: "1" }, () => "t").ok, false);
  assert.equal(checkAccess(req(), { PARTITA_PHONE: "1" }, () => "t").ok, false);
  assert.equal(checkAccess({ ...req("ws"), url: "/" }, { PARTITA_PHONE: "1" }, () => "t").ok, false);
  assert.equal(checkAccess({ ...req("ws"), origin: "https://evil.example" }, { PARTITA_PHONE: "1" }, () => "t").ok, false);
});

test("📱 截图：看出来的字进见闻那一条；私密内容只留一句画面、字不存", () => {
  assert.equal(shotStatement({ text: "周三 19:00 改到 302", desc: "一张通知" }), "截图：一张通知。图上的字：「周三 19:00 改到 302」");
  const s = shotStatement({ text: "卡号 6222 0000 1111", desc: "银行卡页面", sensitive: true });
  assert.ok(!s.includes("6222"), "私密截图的字不许存");
  assert.ok(s.includes("银行卡页面"));
});

test("📱 截图：图上的字拆成行给待办判断，太短的 / 纯数字的不要", () => {
  assert.deepEqual(todoPoints("读书会通知\n周三 19:00 改到 302 教室\n12:30\n好"), ["读书会通知", "周三 19:00 改到 302 教室"]);
});

test("📱 截图：★ 只有问到截图时才进回话上下文；两小时前的不带", () => {
  const now = Date.UTC(2026, 9, 23, 10, 30);
  const items = [{ at: now - 10 * 60_000, statement: "截图：一张通知。图上的字：「读书会改到周四」" }];
  assert.equal(phoneShotsLine("今天天气怎么样", now, items), "", "没问到截图就不带");
  const line = phoneShotsLine("我刚截的图里写了什么", now, items);
  assert.ok(line.includes("读书会改到周四") && line.includes("出处：手机"));
  assert.ok(line.includes("18:20"), "时间按北京时间写");
  assert.equal(phoneShotsLine("我刚截的图里写了什么", now, [{ at: now - 3 * 3600_000, statement: "x" }]), "");
  assert.ok(line.includes("手机 · 截图 · 18:20"), "出处写成 手机 · 截图 · 几点几分");
  assert.equal(phoneShotsLine("电脑上那张截图在哪", now, items), "", "明说电脑上的交给文件索引");
  assert.ok(phoneShotsLine("这个怎么弄", now, [{ at: now - 60_000, statement: "截图：x" }]));
});

test("📱 截图：看完交给待办判断（无声那条路）；隐私模式开着不看", async () => {
  const segs: { from: string; points: string[] }[] = [];
  setPhoneOnHelp((s) => segs.push(s));
  let looked = 0;
  const deps = { see: async () => { looked++; return { text: "读书会通知\n周三 19:00 改到 302 教室", desc: "通知" }; }, read: async () => "" };
  const it: PhoneItem = { phoneId: "ptest", via: "lan", kind: "shot", name: "a.png", mime: "image/png", size: 1, at: Date.now(), file: "x" };
  const was = privacyOn();
  try {
    await handlePhoneShot(it, deps);
    assert.equal(segs.length, 1);
    assert.equal(segs[0].from, "手机截图");
    setPrivacy(true);
    await handlePhoneShot(it, deps);
    assert.equal(looked, 1, "隐私模式开着不许看图");
    assert.equal(segs.length, 1);
  } finally { setPrivacy(was); setPhoneOnHelp(null); }
});

test("📍 手机定位：坐标不像样就丢，时间不许是未来", async () => {
  const { acceptPhoneFix } = await import("../whereNow");
  assert.equal(acceptPhoneFix({ lat: 200, lon: 10 }), false);
  assert.equal(acceptPhoneFix({ lat: Number.NaN, lon: 10 }), false);
});

test("📍 搜「附近」：有带地名的位置就把「附近」换成「某某附近」；他话里点了地方 / 没地名就原样", async () => {
  const { localizeNearQuery } = await import("../whereNow");
  const fix = { source: "phone" as const, place: "某某区读书路", atMs: Date.now() };
  assert.equal(localizeNearQuery("附近好吃的餐厅推荐", "附近有什么好吃的？", fix), "某某区读书路附近好吃的餐厅推荐");
  assert.equal(localizeNearQuery("好吃的餐厅", "附近有什么好吃的？", fix), "某某区读书路附近 好吃的餐厅");
  assert.equal(localizeNearQuery("火车站附近好吃的", "火车站附近有什么好吃的", fix), "火车站附近好吃的", "他点了地方就按他说的");
  assert.equal(localizeNearQuery("附近好吃的", "附近有什么好吃的", { ...fix, place: undefined }), "附近好吃的", "没地名不瞎改");
  assert.equal(localizeNearQuery("今天天气", "今天天气怎么样", fix), "今天天气", "没说附近不动");
  assert.equal(localizeNearQuery("读书路附近 夜宵", "附近有什么吃的", fix), "读书路附近 夜宵", "搜索词里已经点了地方就别叠一遍");
});

test("📱 开关：环境变量说了算（=1 开 / =0 关），没设才看控制台开关；测试传自己的 env 时不看开关", async () => {
  const { phoneEnabled, setPhoneSwitch } = await import("../access");
  setPhoneSwitch(true);
  try {
    assert.equal(phoneEnabled({ PARTITA_PHONE: "1" }), true);
    assert.equal(phoneEnabled({ PARTITA_PHONE: "0" }), false);
    assert.equal(phoneEnabled({}), false, "传进来的 env 不看开关");
  } finally { setPhoneSwitch(false); }
});

test("📱 家里直连的地址：只要真网卡上的局域网 IP，虚拟网卡（代理 TUN / VMware / WSL / 组网）都不要", async () => {
  const { lanAddresses } = await import("./index");
  const nic = (address: string) => [{ address, family: "IPv4", internal: false, netmask: "", mac: "", cidr: null }] as never;
  const got = lanAddresses({
    WLAN: nic("192.168.1.101"), "VMware Network Adapter VMnet8": nic("192.168.40.1"), "vEthernet (WSL)": nic("172.20.0.1"),
    Meta: nic("198.18.0.1"), "Radmin VPN": nic("26.1.2.3"), 以太网: nic("10.0.0.5"),
  }, 18765);
  assert.deepEqual(got, ["192.168.1.101:18765", "10.0.0.5:18765"]);
});

test("📱🖼 照片收到了还没看完：问到时如实说「收到了、在看」，别说没看到", () => {
  const now = Date.parse("2026-10-25T15:39:07Z");
  const pending = [{ what: "照片" as const, at: now - 30_000 }];
  const line = phoneShotsLine("你看到我刚才拍的照片了嘛", now, [], pending);
  assert.match(line, /已经收到了、还在看/);
  assert.match(line, /别说没看到/);
  assert.equal(phoneShotsLine("今天天气怎么样", now, [], pending), "", "没问到就不带");
  const both = phoneShotsLine("我刚拍的照片是什么", now, [{ at: now - 120_000, statement: "照片：一张课表" }], pending);
  assert.match(both, /还在看/);
  assert.match(both, /拍的照片/);
});

test("📱🖼 画面那句末尾的句号不跟「。图上的字」叠，结尾的英文字母不被吃掉", () => {
  assert.equal(shotStatement({ desc: "一瓶水。", text: "" }, "照片"), "照片：一瓶水（图上没读出字）");
  assert.match(shotStatement({ desc: "a photo of bus", text: "" }, "照片"), /bus（/);
});
