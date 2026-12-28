import assert from "node:assert/strict";
import { test } from "node:test";
import { setPhoneSwitch } from "../access";
import { isPublicHttpAllowed } from "./hub";

test("🔐 公共 Wi-Fi 局域网暴露防护：未开手机/远程开关时拒绝非本机探测，且按路由与方法精细放行", () => {
  setPhoneSwitch(false);
  try {
    assert.equal(isPublicHttpAllowed("/ar", "127.0.0.1", {}), true);
    assert.equal(isPublicHttpAllowed("/desk", "::1", {}), true);
    assert.equal(isPublicHttpAllowed("/api/schedule/freebusy.ics", "127.0.0.1", {}), true);

    assert.equal(isPublicHttpAllowed("/ar", "192.168.1.99", {}), false);
    assert.equal(isPublicHttpAllowed("/desk", "192.168.1.99", {}), false);
    assert.equal(isPublicHttpAllowed("/__card_share/demo", "10.0.0.8", {}), false);
    assert.equal(isPublicHttpAllowed("/api/schedule/freebusy.ics", "10.0.0.8", {}), false);
    assert.equal(isPublicHttpAllowed("/api/schedule/freebusy.ics", "10.0.0.8", { PARTITA_PHONE: "1" }), false);
    assert.equal(isPublicHttpAllowed("/api/schedule/freebusy.ics?token=abc", "10.0.0.8", { PARTITA_PHONE: "1" }), true);

    assert.equal(isPublicHttpAllowed("/ar", "192.168.1.99", { PARTITA_PHONE: "1" }), true);
    assert.equal(isPublicHttpAllowed("/api/embodiment/avatar-portrait?state=idle", "192.168.1.99", { PARTITA_PHONE: "1" }, "GET"), true);
    assert.equal(isPublicHttpAllowed("/api/embodiment/avatar-portrait", "192.168.1.99", { PARTITA_PHONE: "1" }, "POST"), false);
    assert.equal(isPublicHttpAllowed("/desk", "192.168.1.99", { PARTITA_LAN_PUBLIC: "1" }), true);
    assert.equal(isPublicHttpAllowed("/api/desk/snapshot", "192.168.1.99", { PARTITA_LAN_PUBLIC: "1" }), true);
    assert.equal(isPublicHttpAllowed("/__card_share/tok123", "192.168.1.99", { PARTITA_PHONE: "1" }), true);
    assert.equal(isPublicHttpAllowed("/api/memory/soul-snapshot", "192.168.1.99", { PARTITA_LAN_PUBLIC: "1" }), false);
  } finally {
    setPhoneSwitch(false);
  }
});
