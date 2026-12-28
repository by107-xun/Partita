import test from "node:test";
import assert from "node:assert/strict";
import { buildArCompanionHtml, getArCompanionUrls } from "./arPage";

test("📱✨ 实景 AR 空间陪伴页：绑定真实当前形象（无占位光球）+ 同灵魂 WS 直连", () => {
  const html = buildArCompanionHtml();
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /getUserMedia/);
  assert.match(html, /immersive-ar/);
  assert.match(html, /\/api\/embodiment\/avatar-portrait/);
  assert.match(html, /\/api\/embodiment\/active-avatar/);
  assert.doesNotMatch(html, /spirit-orb/);
  assert.match(html, /\/api\/pet-life/);
  assert.match(html, /ar_web/);

  const urls = getArCompanionUrls(18765);
  assert.equal(urls.localUrl, "http://127.0.0.1:18765/ar");
});
