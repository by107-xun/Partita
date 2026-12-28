import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { _resetWeatherForTest, mapTextWeather, mapWmoWeather, refreshWeatherSnapshot } from "./weather";

const T0 = Date.parse("2026-12-16T08:00:00+08:00");

test("mapWmoWeather 与 mapTextWeather 正确归并晴/多云/阴/雨/雪/雾/雷雨", () => {
  assert.deepEqual(mapWmoWeather(0), { code: "clear", label: "晴" });
  assert.deepEqual(mapWmoWeather(2), { code: "partly_cloudy", label: "多云" });
  assert.deepEqual(mapWmoWeather(61), { code: "rain", label: "小雨" });
  assert.deepEqual(mapWmoWeather(95), { code: "storm", label: "雷雨" });
  assert.deepEqual(mapTextWeather("Light snow"), { code: "snow", label: "雪" });
  assert.deepEqual(mapTextWeather("Partly cloudy"), { code: "partly_cloudy", label: "多云" });
});

test("refreshWeatherSnapshot 使用粗粒度坐标拉取并写入缓存，30 分钟内直接命中缓存", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-weather-"));
  _resetWeatherForTest(path.join(dir, "weather-cache.json"));
  try {
    let calls = 0;
    const mockFetch = (async (url: string | URL) => {
      calls++;
      assert.match(String(url), /latitude=32\.1&longitude=118\.8/);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          current: { temperature_2m: 13.6, weather_code: 2 },
          daily: { temperature_2m_max: [17.2], temperature_2m_min: [7.8] },
        }),
      } as unknown as Response;
    }) as typeof fetch;

    const r1 = await refreshWeatherSnapshot({
      now: T0,
      coords: { lat: 32.1, lon: 118.8 },
      fetcher: mockFetch,
    });
    assert.equal(r1?.tempC, 14);
    assert.equal(r1?.lowC, 8);
    assert.equal(r1?.highC, 17);
    assert.equal(r1?.code, "partly_cloudy");
    assert.equal(calls, 1);

    const r2 = await refreshWeatherSnapshot({
      now: T0 + 10 * 60_000,
      coords: { lat: 32.1, lon: 118.8 },
      fetcher: mockFetch,
    });
    assert.equal(r2?.tempC, 14);
    assert.equal(calls, 1);

    const r3 = await refreshWeatherSnapshot({
      now: T0 + 12 * 60_000,
      coords: { lat: 30.5, lon: 120.2, city: "海湾市" },
      fetcher: (async (url: string | URL) => {
        calls++;
        assert.match(String(url), /latitude=30\.5&longitude=120\.2/);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            current: { temperature_2m: 6.2, weather_code: 0 },
            daily: { temperature_2m_max: [10.4], temperature_2m_min: [2.1] },
          }),
        } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(r3?.tempC, 6);
    assert.equal(r3?.city, "海湾市");
    assert.equal(r3?.coarseKey, "30.5,120.2");
    assert.equal(calls, 2);
  } finally {
    _resetWeatherForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("旧版无 coarseKey 的疑似代理/IP 错城缓存自动失效，且无坐标无城市时绝不发裸 IP 请求", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-weather-vpn-"));
  const cachePath = path.join(dir, "weather-cache.json");
  fs.writeFileSync(
    cachePath,
    JSON.stringify({
      tempC: 28,
      lowC: 25,
      highC: 28,
      code: "rain",
      label: "雨",
      city: "Tropical Proxy Node",
      updatedAt: T0,
    }),
    "utf8",
  );
  _resetWeatherForTest(cachePath);
  try {
    const refreshed = await refreshWeatherSnapshot({
      now: T0 + 60_000,
      coords: { lat: 30.5, lon: 120.2, city: "海湾市" },
      fetcher: (async (url: string | URL) => {
        assert.match(String(url), /open-meteo\.com/);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            current: { temperature_2m: 4.8, weather_code: 0 },
            daily: { temperature_2m_max: [9.0], temperature_2m_min: [1.0] },
          }),
        } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(refreshed?.tempC, 5);
    assert.equal(refreshed?.city, "海湾市");
    assert.equal(refreshed?.coarseKey, "30.5,120.2");

    _resetWeatherForTest(path.join(dir, "weather-empty.json"));
    let called = false;
    const none = await refreshWeatherSnapshot({
      now: T0 + 120_000,
      coords: null,
      city: "",
      fetcher: (async () => {
        called = true;
        throw new Error("should not call bare IP geolocation");
      }) as typeof fetch,
    });
    assert.equal(called, false);
    assert.equal(none, null);
  } finally {
    _resetWeatherForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
