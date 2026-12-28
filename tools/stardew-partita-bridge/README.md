# Partita Bridge for Stardew Valley (SMAPI 4.x / Stardew 1.6)

本目录为 Partita 的星露谷轻量 SMAPI 桥接 Mod 源码，用于把农场实时状态（未浇水作物、成熟作物、树、矿洞怪物、体力/血量、村民生日）异步发给本机 `http://127.0.0.1:18765/api/game-teammate/stardew/tick`。

## 编译与安装（可选，若不想装 .NET SDK 可直接用 Partita「2P 虚拟手柄」玩星露谷原生分屏）

1. 安装 [.NET 6 SDK](https://dotnet.microsoft.com/download/dotnet/6.0)；
2. 在本目录执行（如游戏路径不同可加 `-p:GamePath="你的路径"`）：
   ```powershell
   dotnet build -c Release
   ```
   `ModBuildConfig` 会自动把编译好的 `PartitaBridge` 文件夹复制到 `Stardew Valley\Mods\PartitaBridge\`。
3. 通过 SMAPI 启动星露谷，然后在 Partita 控制台「生活与玩法 → 游戏队友」一键开启 **星露谷 SMAPI 队友**（或语音说「陪我玩星露谷」）。
