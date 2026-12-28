using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;
using StardewValley.Monsters;
using StardewValley.TerrainFeatures;
using StardewValley.Tools;
using SObject = StardewValley.Object;

namespace PartitaBridge
{
    internal sealed class PendingCommand
    {
        public string Kind { get; init; } = "idle";
        public int TargetX { get; init; }
        public int TargetY { get; init; }
        public bool Sprint { get; init; }
        public string DebrisKind { get; init; } = "";
        public string Speech { get; init; } = "";
        public string OrderLabel { get; init; } = "";
    }

    public sealed class ModEntry : Mod
    {
        private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMilliseconds(900) };
        private const string BridgeUrl = "http://127.0.0.1:18765/api/game-teammate/stardew/tick";

        private int _httpTickCounter;
        private bool _inFlight;
        private readonly object _cmdLock = new();
        private PendingCommand? _latestCommand;

        // 独立伴侣实体（100% 运行态渲染，不写入存档 characters 列表，绝不污染存档）
        private bool _active;
        private bool _spawned;
        private Vector2 _worldPos;
        private Vector2? _moveTarget;
        private bool _sprint;
        private int _facing = 2; // 0=上 1=右 2=下 3=左
        private bool _moving;
        private int _walkAnimTimer;
        private int _walkAnimStep; // 0..3
        private Texture2D? _charTex;
        private string _orderLabel = "";
        private string _bubbleText = "";
        private int _bubbleTicksLeft;
        private int _actionCooldownTicks;
        private int _actionSwingTicks;
        private string _lastHudSpeech = "";

        public override void Entry(IModHelper helper)
        {
            helper.Events.GameLoop.UpdateTicked += OnUpdateTicked;
            helper.Events.GameLoop.SaveLoaded += OnSaveLoaded;
            helper.Events.GameLoop.ReturnedToTitle += OnReturnedToTitle;
            helper.Events.Player.Warped += OnPlayerWarped;
            helper.Events.Display.RenderedWorld += OnRenderedWorld;
            Monitor.Log("Partita Bridge v0.3.0 (Real Character + Farm Clearing) ready -> " + BridgeUrl, LogLevel.Info);
        }

        private void OnSaveLoaded(object? sender, SaveLoadedEventArgs e)
        {
            _spawned = false;
            _charTex = null;
            PlaceBesidePlayer();
        }

        private void OnReturnedToTitle(object? sender, ReturnedToTitleEventArgs e)
        {
            _active = false;
            _spawned = false;
            _moveTarget = null;
            _bubbleText = "";
            _bubbleTicksLeft = 0;
        }

        private void OnPlayerWarped(object? sender, WarpedEventArgs e)
        {
            if (e.IsLocalPlayer)
            {
                PlaceBesidePlayer();
                _moveTarget = null;
            }
        }

        private void EnsureCharacterTexture()
        {
            if (_charTex != null && !_charTex.IsDisposed) return;
            string[] candidates = { "Characters\\Abigail", "Characters\\Penny", "Characters\\Maru", "Characters\\Haley" };
            foreach (var asset in candidates)
            {
                try
                {
                    var tex = Game1.content.Load<Texture2D>(asset);
                    if (tex != null && !tex.IsDisposed && tex.Width >= 64 && tex.Height >= 128)
                    {
                        _charTex = tex;
                        return;
                    }
                }
                catch
                {
                    // 尝试下一个内置角色贴图
                }
            }
        }

        private void PlaceBesidePlayer()
        {
            if (!Context.IsWorldReady || Game1.player == null) return;
            var tile = Game1.player.Tile;
            _worldPos = new Vector2((tile.X + 1.5f) * 64f, tile.Y * 64f);
            _facing = 2;
            _walkAnimStep = 0;
            _spawned = true;
        }

        private void ShowBubble(string text, int ticks = 240)
        {
            if (string.IsNullOrWhiteSpace(text)) return;
            _bubbleText = text.Trim();
            _bubbleTicksLeft = ticks;
        }

        private void OnUpdateTicked(object? sender, UpdateTickedEventArgs e)
        {
            if (!Context.IsWorldReady || Game1.player == null || Game1.currentLocation == null)
                return;

            if (!_spawned)
                PlaceBesidePlayer();

            // 1) 主线程消费最新指令
            PendingCommand? cmd = null;
            lock (_cmdLock)
            {
                if (_latestCommand != null)
                {
                    cmd = _latestCommand;
                    _latestCommand = null;
                }
            }
            if (cmd != null)
            {
                ApplyCommandOnMainThread(cmd);
            }

            if (_active)
            {
                EnsureCharacterTexture();
                UpdateCompanionMotionAndAnimation();
            }

            if (_bubbleTicksLeft > 0) _bubbleTicksLeft--;
            if (_actionCooldownTicks > 0) _actionCooldownTicks--;
            if (_actionSwingTicks > 0) _actionSwingTicks--;

            // 2) 约 4Hz 异步上报状态到 Partita 大脑（不卡帧）
            if (++_httpTickCounter < 15 || _inFlight)
                return;
            _httpTickCounter = 0;

            var payload = CaptureSnapshot();
            _inFlight = true;
            _ = Task.Run(async () =>
            {
                try
                {
                    var json = JsonSerializer.Serialize(payload);
                    using var content = new StringContent(json, Encoding.UTF8, "application/json");
                    using var resp = await Http.PostAsync(BridgeUrl, content);
                    if (!resp.IsSuccessStatusCode) return;
                    var body = await resp.Content.ReadAsStringAsync();
                    using var doc = JsonDocument.Parse(body);
                    var root = doc.RootElement;
                    bool isActive = root.TryGetProperty("active", out var act) && act.GetBoolean();
                    if (!isActive)
                    {
                        _active = false;
                        _moveTarget = null;
                        return;
                    }
                    _active = true;

                    string kind = "idle";
                    int tx = 0, ty = 0;
                    bool sprint = false;
                    string debrisKind = "";
                    if (root.TryGetProperty("command", out var cmdEl) && cmdEl.ValueKind == JsonValueKind.Object)
                    {
                        if (cmdEl.TryGetProperty("kind", out var kEl))
                            kind = kEl.GetString() ?? "idle";
                        if (cmdEl.TryGetProperty("sprint", out var spEl) && spEl.ValueKind == JsonValueKind.True)
                            sprint = true;
                        if (cmdEl.TryGetProperty("debrisKind", out var dkEl))
                            debrisKind = dkEl.GetString() ?? "";
                        if (cmdEl.TryGetProperty("target", out var tEl) && tEl.ValueKind == JsonValueKind.Object)
                        {
                            tx = tEl.TryGetProperty("x", out var xEl) ? xEl.GetInt32() : 0;
                            ty = tEl.TryGetProperty("y", out var yEl) ? yEl.GetInt32() : 0;
                        }
                        else if (cmdEl.TryGetProperty("tile", out var tileEl) && tileEl.ValueKind == JsonValueKind.Object)
                        {
                            tx = tileEl.TryGetProperty("x", out var xEl) ? xEl.GetInt32() : 0;
                            ty = tileEl.TryGetProperty("y", out var yEl) ? yEl.GetInt32() : 0;
                        }
                    }

                    string speech = root.TryGetProperty("speech", out var speechEl) ? (speechEl.GetString() ?? "") : "";
                    string orderLabel = root.TryGetProperty("orderLabel", out var ordEl) ? (ordEl.GetString() ?? "") : "";

                    lock (_cmdLock)
                    {
                        _latestCommand = new PendingCommand
                        {
                            Kind = kind,
                            TargetX = tx,
                            TargetY = ty,
                            Sprint = sprint,
                            DebrisKind = debrisKind,
                            Speech = speech,
                            OrderLabel = orderLabel,
                        };
                    }
                }
                catch
                {
                    // Partita 未启动时静默忽略
                }
                finally
                {
                    _inFlight = false;
                }
            });
        }

        private void ApplyCommandOnMainThread(PendingCommand cmd)
        {
            if (!string.IsNullOrWhiteSpace(cmd.OrderLabel))
                _orderLabel = cmd.OrderLabel;

            if (!string.IsNullOrWhiteSpace(cmd.Speech) && cmd.Speech != _lastHudSpeech)
            {
                _lastHudSpeech = cmd.Speech;
                ShowBubble(cmd.Speech, 260);
                Game1.addHUDMessage(new HUDMessage($"Partita: {cmd.Speech}", HUDMessage.newQuest_type));
            }

            switch (cmd.Kind)
            {
                case "stardew_move":
                    _moveTarget = new Vector2(cmd.TargetX * 64f, cmd.TargetY * 64f);
                    _sprint = cmd.Sprint;
                    break;

                case "stardew_water":
                    _moveTarget = null;
                    FaceTile(cmd.TargetX, cmd.TargetY);
                    ExecuteWaterTile(cmd.TargetX, cmd.TargetY);
                    break;

                case "stardew_harvest":
                    _moveTarget = null;
                    FaceTile(cmd.TargetX, cmd.TargetY);
                    ExecuteHarvestTile(cmd.TargetX, cmd.TargetY);
                    break;

                case "stardew_clear":
                    _moveTarget = null;
                    FaceTile(cmd.TargetX, cmd.TargetY);
                    ExecuteClearDebris(cmd.TargetX, cmd.TargetY, cmd.DebrisKind);
                    break;

                case "stardew_chop":
                    _moveTarget = null;
                    FaceTile(cmd.TargetX, cmd.TargetY);
                    ExecuteChopTree(cmd.TargetX, cmd.TargetY);
                    break;

                case "stardew_attack":
                    _moveTarget = null;
                    FaceTile(cmd.TargetX, cmd.TargetY);
                    ExecuteAttackMonster(cmd.TargetX, cmd.TargetY);
                    break;

                case "idle":
                default:
                    _moveTarget = null;
                    break;
            }
        }

        private void FaceTile(int tileX, int tileY)
        {
            Vector2 targetPx = new(tileX * 64f, tileY * 64f);
            Vector2 diff = targetPx - _worldPos;
            if (Math.Abs(diff.X) > Math.Abs(diff.Y))
                _facing = diff.X >= 0 ? 1 : 3;
            else
                _facing = diff.Y >= 0 ? 2 : 0;
        }

        private void UpdateCompanionMotionAndAnimation()
        {
            Vector2 playerPx = Game1.player.Tile * 64f;
            if (Vector2.Distance(_worldPos, playerPx) > 24f * 64f)
            {
                PlaceBesidePlayer();
                _moveTarget = null;
            }

            if (_moveTarget.HasValue)
            {
                Vector2 diff = _moveTarget.Value - _worldPos;
                float dist = diff.Length();
                float speed = _sprint ? 5.6f : 3.8f;

                if (dist <= speed + 2f)
                {
                    _worldPos = _moveTarget.Value;
                    _moveTarget = null;
                    _moving = false;
                }
                else
                {
                    diff.Normalize();
                    _worldPos += diff * speed;
                    _moving = true;
                    if (Math.Abs(diff.X) > Math.Abs(diff.Y))
                        _facing = diff.X >= 0 ? 1 : 3;
                    else
                        _facing = diff.Y >= 0 ? 2 : 0;
                }
            }
            else
            {
                _moving = false;
            }

            if (_moving)
            {
                int frameHold = _sprint ? 6 : 9;
                if (++_walkAnimTimer >= frameHold)
                {
                    _walkAnimTimer = 0;
                    _walkAnimStep = (_walkAnimStep + 1) % 4;
                }
            }
            else
            {
                _walkAnimTimer = 0;
                _walkAnimStep = 0;
            }
        }

        private void ExecuteWaterTile(int x, int y)
        {
            if (_actionCooldownTicks > 0) return;
            var loc = Game1.currentLocation;
            var tile = new Vector2(x, y);
            if (loc.terrainFeatures.TryGetValue(tile, out var tf) && tf is HoeDirt dirt && dirt.state.Value == HoeDirt.dry)
            {
                dirt.state.Value = HoeDirt.watered;
                loc.localSound("wateringCan", tile);
                loc.temporarySprites.Add(new TemporaryAnimatedSprite(
                    13,
                    new Vector2(x * 64f, y * 64f),
                    Color.LightSkyBlue,
                    10,
                    false,
                    70f,
                    0,
                    64,
                    (y * 64f + 32f) / 10000f
                ));
                _actionCooldownTicks = 22;
                _actionSwingTicks = 14;
            }
        }

        private void ExecuteHarvestTile(int x, int y)
        {
            if (_actionCooldownTicks > 0) return;
            var loc = Game1.currentLocation;
            var tile = new Vector2(x, y);
            if (loc.terrainFeatures.TryGetValue(tile, out var tf) && tf is HoeDirt dirt && dirt.crop != null && dirt.readyForHarvest())
            {
                if (dirt.performUseAction(tile))
                {
                    _actionCooldownTicks = 20;
                    _actionSwingTicks = 14;
                }
            }
        }

        private void ExecuteClearDebris(int x, int y, string hintKind)
        {
            if (_actionCooldownTicks > 0) return;
            var loc = Game1.currentLocation;
            var tile = new Vector2(x, y);
            if (!loc.Objects.TryGetValue(tile, out var obj) || obj == null) return;

            bool isStone = hintKind == "stone" || obj.IsBreakableStone() || string.Equals(obj.Name, "Stone", StringComparison.OrdinalIgnoreCase);
            bool isTwig = hintKind == "twig" || obj.IsTwig() || string.Equals(obj.Name, "Twig", StringComparison.OrdinalIgnoreCase);
            bool isWeed = hintKind == "weed" || obj.IsWeeds() || (obj.Name?.Contains("Weeds", StringComparison.OrdinalIgnoreCase) ?? false);

            if (isStone)
            {
                loc.localSound("hammer", tile);
                Game1.createRadialDebris(loc, 14, x, y, 4, false);
                var pick = new Pickaxe { UpgradeLevel = 2 };
                bool broke = obj.performToolAction(pick);
                if (broke || loc.Objects.ContainsKey(tile))
                {
                    loc.Objects.Remove(tile);
                    Game1.createObjectDebris("(O)390", x, y, Game1.player.UniqueMultiplayerID, loc);
                }
                _actionCooldownTicks = 20;
                _actionSwingTicks = 14;
            }
            else if (isTwig)
            {
                loc.localSound("axchop", tile);
                Game1.createRadialDebris(loc, 12, x, y, 4, false);
                var axe = new Axe { UpgradeLevel = 2 };
                bool broke = obj.performToolAction(axe);
                if (broke || loc.Objects.ContainsKey(tile))
                {
                    loc.Objects.Remove(tile);
                    Game1.createObjectDebris("(O)388", x, y, Game1.player.UniqueMultiplayerID, loc);
                }
                _actionCooldownTicks = 18;
                _actionSwingTicks = 14;
            }
            else if (isWeed)
            {
                loc.localSound("cut", tile);
                obj.cutWeed(Game1.player);
                loc.Objects.Remove(tile);
                _actionCooldownTicks = 14;
                _actionSwingTicks = 12;
            }
        }

        private void ExecuteChopTree(int x, int y)
        {
            if (_actionCooldownTicks > 0) return;
            var loc = Game1.currentLocation;
            var tile = new Vector2(x, y);
            if (loc.terrainFeatures.TryGetValue(tile, out var tf) && tf is Tree tree)
            {
                loc.localSound("axchop", tile);
                Game1.createRadialDebris(loc, 12, x, y, 3, false);
                var axe = new Axe { UpgradeLevel = 2 };
                tree.performToolAction(axe, 0, tile);
                _actionCooldownTicks = 26;
                _actionSwingTicks = 16;
            }
        }

        private void ExecuteAttackMonster(int x, int y)
        {
            if (_actionCooldownTicks > 0) return;
            var loc = Game1.currentLocation;
            var box = new Rectangle((x - 1) * 64, (y - 1) * 64, 192, 192);
            loc.localSound("swordswipe", new Vector2(x, y));
            loc.damageMonster(box, 18, 30, false, Game1.player);
            _actionCooldownTicks = 24;
            _actionSwingTicks = 14;
        }

        private void OnRenderedWorld(object? sender, RenderedWorldEventArgs e)
        {
            if (!_active || !_spawned || !Context.IsWorldReady || Game1.currentLocation == null)
                return;

            EnsureCharacterTexture();
            var b = e.SpriteBatch;
            Vector2 screenPos = Game1.GlobalToLocal(Game1.viewport, _worldPos);
            float layerDepth = Math.Clamp((_worldPos.Y + 48f) / 10000f, 0.01f, 0.99f);

            // 1) 原生角色脚底阴影
            if (Game1.shadowTexture != null)
            {
                b.Draw(
                    Game1.shadowTexture,
                    screenPos + new Vector2(32f, 52f),
                    Game1.shadowTexture.Bounds,
                    Color.White * 0.72f,
                    0f,
                    new Vector2(Game1.shadowTexture.Bounds.Center.X, Game1.shadowTexture.Bounds.Center.Y),
                    4f,
                    SpriteEffects.None,
                    Math.Max(0.001f, layerDepth - 0.002f)
                );
            }

            // 2) 真实 4x 星露谷人物像素精灵（显式 sourceRect，绝不隐身/错帧）
            if (_charTex != null && !_charTex.IsDisposed)
            {
                // 星露谷人物贴图行序：0=下(0..3), 1=右(4..7), 2=上(8..11), 3=左(12..15)
                int row = _facing switch
                {
                    2 => 0,
                    1 => 1,
                    0 => 2,
                    3 => 3,
                    _ => 0,
                };
                int col = _moving ? _walkAnimStep : 0;
                var srcRect = new Rectangle(col * 16, row * 32, 16, 32);
                float swingHopY = _actionSwingTicks > 0 ? -(float)Math.Sin((_actionSwingTicks / 16.0) * Math.PI) * 10f : 0f;
                b.Draw(
                    _charTex,
                    screenPos + new Vector2(0f, -64f + swingHopY),
                    srcRect,
                    Color.White,
                    0f,
                    Vector2.Zero,
                    4f,
                    SpriteEffects.None,
                    layerDepth
                );
            }

            // 3) 轻量无黑底描边名字（融入游戏画风，不挡视线）
            if (Game1.smallFont != null)
            {
                string label = string.IsNullOrWhiteSpace(_orderLabel) || _orderLabel == "跟着你"
                    ? "Partita"
                    : $"Partita · {_orderLabel}";
                const float scale = 0.68f;
                Vector2 sz = Game1.smallFont.MeasureString(label) * scale;
                Vector2 pos = new(screenPos.X + 32f - sz.X / 2f, screenPos.Y + 60f);
                b.DrawString(Game1.smallFont, label, pos + new Vector2(1.5f, 1.5f), Color.Black * 0.7f, 0f, Vector2.Zero, scale, SpriteEffects.None, 0.98f);
                b.DrawString(Game1.smallFont, label, pos, new Color(255, 244, 210), 0f, Vector2.Zero, scale, SpriteEffects.None, 0.985f);
            }

            // 4) 头顶温暖对话气泡（仅在说话时浮现，自动淡出）
            if (_bubbleTicksLeft > 0 && !string.IsNullOrWhiteSpace(_bubbleText) && Game1.smallFont != null && Game1.staminaRect != null)
            {
                float alpha = _bubbleTicksLeft < 40 ? _bubbleTicksLeft / 40f : 1f;
                const float scale = 0.78f;
                Vector2 sz = Game1.smallFont.MeasureString(_bubbleText) * scale;
                const int padX = 10;
                const int padY = 5;
                var rect = new Rectangle(
                    (int)(screenPos.X + 32f - sz.X / 2f) - padX,
                    (int)(screenPos.Y - 82f - sz.Y / 2f) - padY,
                    (int)sz.X + padX * 2,
                    (int)sz.Y + padY * 2
                );
                b.Draw(Game1.staminaRect, rect, null, new Color(255, 250, 236) * (0.92f * alpha), 0f, Vector2.Zero, SpriteEffects.None, 0.988f);
                b.DrawString(Game1.smallFont, _bubbleText, new Vector2(rect.X + padX, rect.Y + padY), new Color(56, 38, 22) * alpha, 0f, Vector2.Zero, scale, SpriteEffects.None, 0.992f);
            }
        }

        private object CaptureSnapshot()
        {
            var loc = Game1.currentLocation;
            var pTile = Game1.player.Tile;
            var meTile = _spawned
                ? new Vector2((float)Math.Round(_worldPos.X / 64f), (float)Math.Round(_worldPos.Y / 64f))
                : pTile;

            var unwatered = new List<object>();
            var harvestable = new List<object>();
            var trees = new List<object>();
            var debris = new List<object>();

            foreach (var pair in loc.terrainFeatures.Pairs)
            {
                if (Vector2.Distance(pair.Key, pTile) > 16f && Vector2.Distance(pair.Key, meTile) > 14f) continue;
                if (pair.Value is HoeDirt dirt && dirt.crop != null && !dirt.crop.dead.Value)
                {
                    if (dirt.readyForHarvest())
                        harvestable.Add(new { x = (int)pair.Key.X, y = (int)pair.Key.Y });
                    else if (dirt.state.Value == HoeDirt.dry)
                        unwatered.Add(new { x = (int)pair.Key.X, y = (int)pair.Key.Y });
                }
                else if (pair.Value is Tree t && t.growthStage.Value >= 5)
                {
                    trees.Add(new { x = (int)pair.Key.X, y = (int)pair.Key.Y });
                }
            }

            foreach (var pair in loc.Objects.Pairs)
            {
                if (Vector2.Distance(pair.Key, pTile) > 18f && Vector2.Distance(pair.Key, meTile) > 16f) continue;
                var obj = pair.Value;
                if (obj == null) continue;
                if (obj.IsBreakableStone() || string.Equals(obj.Name, "Stone", StringComparison.OrdinalIgnoreCase))
                {
                    debris.Add(new { x = (int)pair.Key.X, y = (int)pair.Key.Y, kind = "stone" });
                }
                else if (obj.IsTwig() || string.Equals(obj.Name, "Twig", StringComparison.OrdinalIgnoreCase))
                {
                    debris.Add(new { x = (int)pair.Key.X, y = (int)pair.Key.Y, kind = "twig" });
                }
                else if (obj.IsWeeds() || (obj.Name?.Contains("Weeds", StringComparison.OrdinalIgnoreCase) ?? false))
                {
                    debris.Add(new { x = (int)pair.Key.X, y = (int)pair.Key.Y, kind = "weed" });
                }
                if (debris.Count >= 50) break;
            }

            var monsters = loc.characters
                .OfType<Monster>()
                .Where(m => Vector2.Distance(m.Tile, pTile) <= 14f || Vector2.Distance(m.Tile, meTile) <= 12f)
                .Take(10)
                .Select(m => new { x = (int)m.Tile.X, y = (int)m.Tile.Y, name = m.Name, hp = m.Health })
                .ToList();

            var birthdays = new List<string>();
            Utility.ForEachCharacter(npc =>
            {
                if (npc.isBirthday())
                    birthdays.Add(npc.displayName);
                return birthdays.Count < 5;
            });

            return new
            {
                location = loc.NameOrUniqueName,
                season = Game1.currentSeason,
                day = Game1.dayOfMonth,
                timeOfDay = Game1.timeOfDay,
                weather = Game1.isRaining ? "雨" : "晴",
                playerPos = new { x = (int)pTile.X, y = (int)pTile.Y },
                teammatePos = new { x = (int)meTile.X, y = (int)meTile.Y },
                playerHp = Game1.player.health,
                playerMaxHp = Game1.player.maxHealth,
                playerEnergy = (int)Game1.player.Stamina,
                playerMaxEnergy = Game1.player.MaxStamina,
                unwateredCrops = unwatered.Take(40).ToList(),
                harvestableCrops = harvestable.Take(40).ToList(),
                nearbyTrees = trees.Take(20).ToList(),
                nearbyDebris = debris,
                nearbyMonsters = monsters,
                birthdaysToday = birthdays,
            };
        }
    }
}
