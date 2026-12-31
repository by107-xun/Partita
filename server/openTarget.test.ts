import assert from "node:assert/strict";
import { test } from "node:test";
import { listOpenSites, resolveOpenTarget } from "./openTarget";

const APPS = [
  { name: "微信", path: "C:\\Menu\\微信.lnk" },
  { name: "微信开发者工具", path: "C:\\Menu\\微信开发者工具.lnk" },
  { name: "Steam", path: "C:\\Menu\\Steam.lnk" },
  { name: "Visual Studio Code", path: "C:\\Menu\\Visual Studio Code.lnk" },
  { name: "网易云音乐", path: "C:\\Menu\\网易云音乐.lnk" },
];

test("名字对上了就开应用，同档取最贴的那个", () => {
  assert.deepEqual(resolveOpenTarget("微信", APPS), { kind: "app", name: "微信", target: "C:\\Menu\\微信.lnk" });
  assert.equal(resolveOpenTarget("微信开发者工具", APPS)?.name, "微信开发者工具");
  assert.equal(resolveOpenTarget("vscode", APPS)?.name, undefined, "缩写不硬猜");
  assert.equal(resolveOpenTarget("Visual Studio", APPS)?.name, "Visual Studio Code");
  assert.equal(resolveOpenTarget("steam", APPS)?.name, "Steam", "大小写不该拦路");
});

test("装了客户端就开客户端，没装才退回网页", () => {
  assert.equal(resolveOpenTarget("网易云", APPS)?.kind, "app");
  const b = resolveOpenTarget("b站", APPS);
  assert.equal(b?.kind, "site");
  assert.equal(b?.name, "哔哩哔哩");
  assert.equal(b?.target, "https://www.bilibili.com");
});

test("主人自己给的网址最优先，裸域名也认", () => {
  assert.deepEqual(resolveOpenTarget("https://example.com/a?b=1", APPS), {
    kind: "site", name: "example.com", target: "https://example.com/a?b=1",
  });
  assert.equal(resolveOpenTarget("bilibili.com", APPS)?.target, "https://bilibili.com/");
  assert.equal(resolveOpenTarget("music.163.com/discover", APPS)?.kind, "site");
});

test("闭集之外一律不认——判断器嘴松也伤不到这台机器", () => {
  assert.equal(resolveOpenTarget("file:///C:/Windows/System32/cmd.exe", APPS), null);
  assert.equal(resolveOpenTarget("javascript:alert(1)", APPS), null);
  assert.equal(resolveOpenTarget("cmd.exe /c del /s /q C:\\", APPS), null);
  assert.equal(resolveOpenTarget("C:\\Windows\\System32\\cmd.exe", APPS), null, "自由路径归登记清单管，这里不碰");
  assert.equal(resolveOpenTarget("", APPS), null);
  assert.equal(resolveOpenTarget("   ", APPS), null);
  assert.equal(resolveOpenTarget("x".repeat(300), APPS), null);
  assert.equal(resolveOpenTarget("压根没装过的东西", APPS), null);
});

test("一台什么都没装的机器上，站点表照样能用", () => {
  assert.equal(resolveOpenTarget("知乎", [])?.target, "https://www.zhihu.com");
  assert.equal(resolveOpenTarget("Stack Overflow", [])?.name, "Stack Overflow");
  assert.equal(resolveOpenTarget("stackoverflow", [])?.name, "Stack Overflow", "写法差异不该拦路");
});

test("站点表本身是干净的：网址都是 https，别名不打架", () => {
  const seen = new Map<string, string>();
  for (const s of listOpenSites()) {
    assert.match(s.url, /^https:\/\//, `${s.name} 得是 https`);
    for (const a of s.alias) {
      const k = a.toLowerCase();
      assert.equal(seen.get(k), undefined, `别名「${a}」被 ${s.name} 和 ${seen.get(k)} 抢`);
      seen.set(k, s.name);
    }
  }
});

test("🎯 2026-12-31 回归：B站/客户端别名优先命中正主哔哩哔哩，绝不误开投稿快捷方式或直播姬", () => {
  const appsWithBili = [
    ...APPS,
    { name: "哔哩哔哩", path: "C:\\Menu\\哔哩哔哩.lnk" },
    { name: "哔哩哔哩直播姬", path: "C:\\Menu\\哔哩哔哩直播姬.lnk" },
    { name: "bilibili投稿快捷方式", path: "C:\\Menu\\bilibili投稿快捷方式.lnk" },
  ];
  assert.deepEqual(resolveOpenTarget("B站", appsWithBili), {
    kind: "app", name: "哔哩哔哩", target: "C:\\Menu\\哔哩哔哩.lnk",
  });
  assert.deepEqual(resolveOpenTarget("B站的客户端", appsWithBili), {
    kind: "app", name: "哔哩哔哩", target: "C:\\Menu\\哔哩哔哩.lnk",
  });
  assert.deepEqual(resolveOpenTarget("bilibili", appsWithBili), {
    kind: "app", name: "哔哩哔哩", target: "C:\\Menu\\哔哩哔哩.lnk",
  });
  assert.equal(resolveOpenTarget("B站网页版", appsWithBili)?.kind, "site");
  assert.equal(resolveOpenTarget("哔哩哔哩直播姬", appsWithBili)?.name, "哔哩哔哩直播姬");
  assert.equal(resolveOpenTarget("bilibili投稿快捷方式", appsWithBili)?.name, "bilibili投稿快捷方式");

  const appsOnlyAux = [
    ...APPS,
    { name: "bilibili投稿快捷方式", path: "C:\\Menu\\bilibili投稿快捷方式.lnk" },
  ];
  assert.equal(resolveOpenTarget("bilibili", appsOnlyAux)?.kind, "site", "未装主客户端时绝不能误拉投稿快捷方式");
  assert.equal(resolveOpenTarget("B站客户端", appsOnlyAux)?.kind, "site");
});
