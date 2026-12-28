# Partita 通用设备自描述接入协议（DeviceManifest）

> 目标：新设备（智能台灯、床头灯、充电桩、副机、传感器、Home Assistant / 米家 / Matter 桥接器）接入时，只提交一份三段式能力清单（`inputs` / `outputs` / `actions`），即可直接并入统一设备卡（`server/devices/deviceCards.ts`）、动作守卫（`server/devices/deviceActions.ts`）与动态输出路由。

## 1. 自描述清单格式（`DeviceManifest`）

```json
{
  "id": "iot.mijia.bedside_lamp2",
  "name": "示例智能台灯",
  "brand": "米家",
  "location": "卧室床头",
  "category": "iot",
  "reachability": "home_hub",
  "inputs": [
    { "id": "power", "kind": "state", "label": "开关" },
    { "id": "brightness", "kind": "ambient_light", "label": "亮度", "unit": "%" }
  ],
  "outputs": [
    { "channel": "ambient_light", "intrusiveness": "silent", "note": "暖光柔闪做免打扰提醒" }
  ],
  "actions": [
    { "id": "read_state", "name": "读取状态", "kind": "read" },
    {
      "id": "set_brightness",
      "name": "调节亮度",
      "kind": "write",
      "readbackAction": "device_control",
      "paramsSchema": { "level": { "type": "number", "min": 1, "max": 100, "required": true } }
    }
  ],
  "staleAfterMs": 900000
}
```

## 2. 本机回环 HTTP 接口（复用大脑端口 `18765`，仅限 `127.0.0.1`）

- `GET  /api/devices/status` — 查看全部设备卡、外部清单与实时遥测摘要
- `POST /api/devices/register` — 登记或更新 `DeviceManifest`（持久化至 `<dataDir>/device-manifests.json`，已 gitignore）
- `POST /api/devices/telemetry` — 上报实时心跳与读数 `{ "deviceId": "...", "readings": { "total_w": 65.2 }, "via": "局域网" }`
- `POST /api/devices/evaluate` — 预检动作权限档位 `{ "deviceId": "...", "actionId": "..." }` → `allow_auto | ask | floor | deny`

## 3. 安全与诚实原则
- **绝不假装在线**：重启恢复清单后默认 `offline`，直到收到真实心跳；超时（默认 15 分钟）自动回落 `offline`；
- **高危操作自动升级为需手动确认**：命中门锁 / 燃气 / 总闸 / 断路器 / 安防 / 摄像头 / 付款关键词的写动作，服务端自动强制 `hard_floor`（每次必问主人）；
- **隐私门禁**：全局隐私模式开启时，`reachability = "vendor_cloud"` 设备禁止控制与上报，本机/局域网 `home_hub` 设备不受影响。

## 4. 核心源码
- 清单注册、遥测、能力路由与 HTTP 接口：`server/devices/manifest.ts`
- 统一设备卡总表：`server/devices/deviceCards.ts`
- 动作守卫与读回校验：`server/devices/deviceActions.ts`
- 回归单测：`server/devices/devices.test.ts`
