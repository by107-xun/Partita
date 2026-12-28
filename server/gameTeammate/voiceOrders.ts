import type { TacticalOrder, TacticalOrderKind, TeammateAdapterId } from "./types";

export interface ResolvedCoopGame {
  gameId: string;
  gameName: string;
  adapterId: TeammateAdapterId | null;
}

export type GameTeammateSessionIntent =
  | {
      kind: "start";
      gameId: string;
      gameName: string;
      adapterId: TeammateAdapterId | null;
      label: string;
      initialOrder?: TacticalOrder;
    }
  | { kind: "stop"; label: string }
  | { kind: "pause"; label: string }
  | { kind: "resume"; label: string };

const ANTICHEAT_BLOCKED_RE = /(?:无畏契约|瓦罗兰特|valorant|cs2|csgo|反恐精英|dota\s*2?|英雄联盟|lol|永劫无间|apex|绝地求生|pubg|守望先锋|overwatch|三角洲|战地|cod|使命召唤)/i;

const GAME_MATCHERS: Array<{ re: RegExp; gameId: string; gameName: string; adapterId: TeammateAdapterId }> = [
  { re: /星露谷|stardew/i, gameId: "stardew_valley", gameName: "星露谷物语", adapterId: "stardew_smapi" },
  { re: /我的世界|minecraft|\bmc\b|麦块/i, gameId: "minecraft", gameName: "我的世界", adapterId: "minecraft_mineflayer" },
];

const STARDEW_SLANG_RE = /(?:去?种地|种地去|回农场|开农场|去农场|浇水收菜|种菜浇水)/;

const NON_INVITE_GUARD_RE = /(?:昨天|前天|昨晚|上次玩|之前玩过|刚才玩了|玩了一(?:下午|晚上|整天|会)|玩到(?:几点|凌晨|半夜)|攻略|怎么(?:玩|钓|种|过|买|装|下|用)|好不好玩|怎么样|多少钱|史低|配置要求|视频|直播|解说|实况|更新了什么|别玩|不玩了?|不想玩|没空玩|改天|下次再|明天再|以后再|晚点再|报错|日志|改代码|卸载|重装)/i;

const NATURAL_PLAY_INVITE_RE = /(?:来玩|来一把|来一局|来盘|玩一把|玩一局|玩会儿|玩会|玩一下|玩(?:这个|那个)?|开一把|开一局|开一下|开起来|(?:^|[，,、\s去来帮咱我你把])开(?:个)?|打开|启动|上号|走起|打一把|打一局|进(?:去)?玩|试试|一起|陪我|咱俩|咱们|帮我|跟(?:着)?我|当.*队友|联机)/i;

export function isAntiCheatGameMention(raw: string): boolean {
  return ANTICHEAT_BLOCKED_RE.test(String(raw || ""));
}

function extractCustomGameName(raw: string): string {
  const m = /(?:一起来玩|一起玩|陪我玩|咱俩玩|来玩|玩一把|玩一局|开一把|接入)\s*([A-Za-z0-9\u4e00-\u9fff·:：\- ]{2,18}?)(?:吧|呀|啊|嘛|呢|好不好|行不行|[，,。！!？?]|$)/.exec(raw.trim());
  if (!m) return "";
  const cand = m[1].trim();
  if (!cand || /^(?:这个|那个|游戏|一把|一局|一会|一下|会儿|点啥|什么|啥|桌游|牌|麻将|象棋|围棋|剧本杀)$/.test(cand)) {
    return "";
  }
  return cand;
}

export function resolveCoopGameTarget(
  primaryText: string,
  opts?: { contextText?: string; activeWindowHint?: string },
): ResolvedCoopGame {
  const primary = String(primaryText || "").trim();
  const activeWin = String(opts?.activeWindowHint || "").trim();
  const ctx = String(opts?.contextText || "").trim();

  for (const text of [primary, activeWin, ctx]) {
    if (!text) continue;
    for (const g of GAME_MATCHERS) {
      if (g.re.test(text)) {
        return {
          gameId: g.gameId,
          gameName: g.gameName,
          adapterId: g.adapterId,
        };
      }
    }
  }

  if (STARDEW_SLANG_RE.test(primary)) {
    return {
      gameId: "stardew_valley",
      gameName: "星露谷物语",
      adapterId: "stardew_smapi",
    };
  }

  const customName = extractCustomGameName(primary) || (primary.length >= 2 && primary.length <= 20 && !/[，。！？\s]/.test(primary) ? primary : "");
  if (customName) {
    return {
      gameId: `custom_${customName.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_")}`,
      gameName: customName,
      adapterId: null,
    };
  }

  return {
    gameId: "stardew_valley",
    gameName: "星露谷物语",
    adapterId: "stardew_smapi",
  };
}

const OTHER_COMPANION_TARGET_RE = /(?:(?:叫上?|拉上?|喊上?|约上?|带上?|和|跟|同|找)(?:我)?(?:朋友|室友|舍友|同学|哥们|兄弟|对象|女朋友|男朋友|老[一-龥]|小[一-龥]|阿[一-龥]|他们|她们|大家|群友|网友|发小|师兄|师姐|师弟|师妹)|(?:^|[，,。！!？?\s])(?:喂|哎|诶|嘿)?\s*(?:老[一-龥]|小[一-龥]|阿[一-龥]|兄弟|哥们|室友|舍友)[，,\s]+.*(?:一起|来玩|玩|开一把|开一局|上号)|(?:朋友|室友|舍友|同学|哥们|兄弟|他们)(?:叫|拉|喊|约)我)/;
const EXPLICIT_PET_CALL_RE = /(?:桌宠|帕蒂塔|partita|小帕|当(?:我的|一下)?(?:联机|游戏)?队友|开启(?:游戏|联机)?队友)/i;

export function isInvitingOtherPersonNotPet(raw: string): boolean {
  const t = String(raw || "").trim();
  if (!t) return false;
  if (EXPLICIT_PET_CALL_RE.test(t)) return false;
  return OTHER_COMPANION_TARGET_RE.test(t);
}

export function isExplicitlyAddressingPetForGame(raw: string): boolean {
  const t = String(raw || "").trim();
  return EXPLICIT_PET_CALL_RE.test(t);
}

export function parseExplicitGameSessionControl(raw: string): GameTeammateSessionIntent | null {
  const t = String(raw || "").trim();
  if (!t || t.length > 48) return null;
  if (/(?:退出|关闭|关掉|结束|停止)(?:一下)?(?:游戏队友|联机队友|星露谷队友|mc队友|我的世界队友|队友模式)|不玩了(?:，|。|\s)*退(?:出)?队友/.test(t.toLowerCase())) {
    return { kind: "stop", label: "退出游戏队友模式" };
  }
  if (/(?:暂停|先停一下)(?:游戏队友|联机队友|队友操作)/.test(t.toLowerCase())) {
    return { kind: "pause", label: "暂停游戏队友操作" };
  }
  if (/(?:继续|恢复)(?:游戏队友|联机队友|队友操作)/.test(t.toLowerCase())) {
    return { kind: "resume", label: "恢复游戏队友操作" };
  }
  if (/^(?:请)?(?:开启|打开|启动)(?:一下)?(?:游戏|联机)?队友(?:模式)?$/.test(t)) {
    return {
      kind: "start",
      gameId: "stardew_valley",
      gameName: "星露谷物语",
      adapterId: "stardew_smapi",
      label: "开启联机游戏队友模式",
    };
  }
  return null;
}

export function looksLikeCoopGameLaunchForPlay(raw: string): boolean {
  const t = String(raw || "").trim();
  if (!t || t.length > 60) return false;
  if (ANTICHEAT_BLOCKED_RE.test(t) || NON_INVITE_GUARD_RE.test(t) || isInvitingOtherPersonNotPet(t)) return false;
  const mentionsSupportedGame = GAME_MATCHERS.some((g) => g.re.test(t));
  return mentionsSupportedGame && NATURAL_PLAY_INVITE_RE.test(t);
}

export function parseGameTeammateSessionIntent(
  raw: string,
  opts?: { contextText?: string; activeWindowHint?: string },
): GameTeammateSessionIntent | null {
  const t = String(raw || "").trim();
  if (!t || t.length > 56) return null;

  if (/(?:退出|关闭|关掉|结束|停止)(?:一下)?(?:游戏队友|联机队友|星露谷队友|mc队友|我的世界队友|队友模式)|不玩了(?:，|。|\s)*退(?:出)?队友/.test(t.toLowerCase())) {
    return { kind: "stop", label: "退出游戏队友模式" };
  }
  if (/(?:暂停|先停一下)(?:游戏队友|联机队友|队友操作)/.test(t.toLowerCase())) {
    return { kind: "pause", label: "暂停游戏队友操作" };
  }
  if (/(?:继续|恢复)(?:游戏队友|联机队友|队友操作)/.test(t.toLowerCase())) {
    return { kind: "resume", label: "恢复游戏队友操作" };
  }

  if (ANTICHEAT_BLOCKED_RE.test(t)) return null;
  if (NON_INVITE_GUARD_RE.test(t)) return null;
  if (isInvitingOtherPersonNotPet(t)) return null;

  const strictTeammateRole = /(?:来当(?:我的)?.{0,8}队友|当(?:我的|一下)?.{0,8}(?:联机|游戏)?队友|帮我(?:当|做).{0,6}队友|开启(?:游戏|联机)?队友(?:模式)?)/i.test(t);
  const softPlayInvite = /(?:陪我玩|一起玩|一起来玩|咱俩玩|咱们玩)/i.test(t);
  const namedGameInvite = GAME_MATCHERS.some((g) => g.re.test(t)) && NATURAL_PLAY_INVITE_RE.test(t);
  const customInviteName = softPlayInvite ? extractCustomGameName(t) : "";

  if (!strictTeammateRole && !namedGameInvite && !softPlayInvite) return null;

  const hasKnownContext = [opts?.activeWindowHint || "", opts?.contextText || ""].some((s) =>
    GAME_MATCHERS.some((g) => g.re.test(s)),
  );
  if (!strictTeammateRole && !namedGameInvite && !customInviteName && !hasKnownContext) {
    return null;
  }

  const resolved = resolveCoopGameTarget(t, {
    contextText: opts?.contextText,
    activeWindowHint: opts?.activeWindowHint,
  });
  const initialOrder = parseInGameTacticalOrder(t) ?? undefined;

  return {
    kind: "start",
    gameId: resolved.gameId,
    gameName: resolved.gameName,
    adapterId: resolved.adapterId,
    label: `开启「${resolved.gameName}」AI 队友`,
    ...(initialOrder ? { initialOrder } : {}),
  };
}

export function normalizeInGameVoiceText(raw: string): string {
  const t = String(raw || "").trim();
  if (!t || t.length > 10) return t;
  const bare = t.replace(/[。，！!？?~～\s]/g, "");
  if (/^(?:看书|砍书|看树)$/.test(bare)) return "砍树";
  if (/^(?:交税|胶水|浇税)$/.test(bare)) return "浇水";
  if (/^(?:收采|售菜)$/.test(bare)) return "收菜";
  if (/^(?:听话|挺吧|停叭)$/.test(bare)) return "停吧";
  return t;
}

export function parseInGameTacticalOrder(raw: string, now = Date.now()): TacticalOrder | null {
  const t = String(raw || "").trim();
  if (!t || t.length > 42) return null;

  const mk = (
    kind: TacticalOrderKind,
    label: string,
    extra: Partial<Pick<TacticalOrder, "direction" | "note">> = {},
  ): TacticalOrder => ({
    kind,
    label,
    issuedAt: now,
    issuedBy: "voice",
    ...extra,
  });

  if (/^(?:(?:嗯|哎|行|好|好了|先)?(?:停|停下|停一下|停一停|停吧|停下来|别动|别砍了?|别清了?|别浇了?|别挖了?|别干了?|别打了?|原地等我|待命|站着别动|等我一下|可以了))[!！。.~～吧呀啊啦]*$/.test(t)) {
    return mk("wait_here", "原地待命");
  }
  if (/(?:自由(?:发挥|处理|打理|行动|决定|安排|玩|生存)|自己(?:玩|看着办|安排|处理|打理|决定|干活|动)|自主(?:行动|决策|玩|打理|干活|执行)|自觉(?:干活|做事|打理|帮忙)|(?:帮我|帮忙)?打理(?:一下)?农场|自动(?:玩|干活|经营|打理)|随便干点活|(?:一直|持续|继续)(?:清理|砍树|清农场|挖矿|干活)|去(?:镇上|皮埃尔|商店|海边|矿洞|山上)(?:逛逛|买|找|看看|转转))/.test(t)) {
    return mk("auto_play", "自主连续行动", { note: t });
  }
  if (/(?:跟着我|跟我走|来我这边|过来|到我这来|跟紧我|别掉队)/.test(t)) {
    return mk("follow_player", "跟着你");
  }
  if (/(?:去?浇水|帮我浇(?:地|菜|水)|浇一下(?:地|菜))/.test(t)) {
    return mk("water_crops", "自动浇水");
  }
  if (/(?:去?收菜|帮我收(?:菜|作物)|收获(?:作物)?)/.test(t)) {
    return mk("harvest_crops", "自动收菜");
  }
  if (/(?:去?砍树|帮我砍(?:树|木头)|伐木|撸树|撸点?木头)/.test(t)) {
    return mk("chop_wood", "砍树集木");
  }
  if (/(?:清理农场|清农场|整理农场|开荒|清理(?:杂草|草|石头|石块|树枝|木头|杂物|垃圾)|清(?:杂草|石头|树枝|杂物)|敲石头|砸石头|拔(?:杂)?草|割(?:杂)?草|除草|捡树枝)/.test(t)) {
    const prefer =
      /石头|石块/.test(t) ? "stone"
        : /杂草|拔草|割草|除草/.test(t) ? "weed"
          : /树枝|木头/.test(t) ? "twig"
            : "";
    const label = prefer === "stone" ? "清理石头" : prefer === "weed" ? "清理杂草" : prefer === "twig" ? "清理树枝" : "清理农场";
    return mk("clear_farm", label, prefer ? { note: prefer } : {});
  }
  if (/(?:去?钓鱼|帮我钓(?:鱼|几条)|钓会儿鱼|甩杆)/.test(t)) {
    return mk("fish", "去钓鱼");
  }
  if (/(?:去?睡觉|回家睡觉|睡吧|回屋睡觉|早点睡|上床睡)/.test(t)) {
    return mk("sleep", "回屋睡觉");
  }
  if (/(?:下矿|挖矿|采矿|挖(?:点)?(?:石头|煤|铁|矿)|帮我打怪|拉怪|清怪|打史莱姆|打怪|打僵尸)/.test(t)) {
    return mk("mine_support", "下矿/打怪支援");
  }
  if (/(?:去?探索|四周逛逛|探探路|附近看看)/.test(t)) {
    return mk("explore", "周边探索");
  }
  if (/(?:往|向)(?:左|左边)(?:走|移|跑)/.test(t)) {
    return mk("move_direction", "向左移动", { direction: "left" });
  }
  if (/(?:往|向)(?:右|右边)(?:走|移|跑)/.test(t)) {
    return mk("move_direction", "向右移动", { direction: "right" });
  }
  if (/(?:往|向)(?:上|前|上面|前面)(?:走|移|跑)/.test(t)) {
    return mk("move_direction", "向上/前移动", { direction: "up" });
  }
  if (/(?:往|向)(?:下|后|下面|后面)(?:走|移|跑)/.test(t)) {
    return mk("move_direction", "向下/后移动", { direction: "down" });
  }

  return null;
}

const COMPOUND_DIRECTIVE_RE = /(?:然后|再去|顺便|接着|完了|之后|同时|并且|并(?:去|把|种|买|卖|清|浇|收|挖|砍)|还有|顺路|先.+再)/;

export function parseFastInGameTacticalOrder(raw: string, now = Date.now()): TacticalOrder | null {
  const t = String(raw || "").trim();
  if (!t) return null;
  const parsed = parseInGameTacticalOrder(t, now);
  if (!parsed) return null;
  if (parsed.kind === "wait_here") return parsed;
  if (t.length > 12 || COMPOUND_DIRECTIVE_RE.test(t)) return null;
  return parsed;
}

export type SemanticTeammateAction =
  | { kind: "stop_session"; label: string }
  | { kind: "start_only" }
  | { kind: "order"; order: TacticalOrder };

export function resolveSemanticGameTeammateAction(params: {
  active: boolean;
  adapterId: TeammateAdapterId | null;
  gameHint?: string;
  orderHint?: string;
  userText: string;
  now?: number;
}): SemanticTeammateAction {
  const now = params.now ?? Date.now();
  const gameHint = String(params.gameHint || "").trim();
  const orderHint = String(params.orderHint || "").trim();
  const userText = String(params.userText || "").trim();
  const combinedHint = `${gameHint} ${orderHint}`.trim();

  if (
    params.active
    && /(?:退出|关闭|关掉|结束|取消|解散)(?:联机|游戏)?队友|^退出$|^关闭$|^结束$|不玩了.*(?:退|关)/.test(orderHint || gameHint)
  ) {
    return { kind: "stop_session", label: "退出游戏队友模式" };
  }

  if (
    /(?:停下|停止|待命|歇会|歇一会|休息|先别|别干|别动|别忙|原地等|暂停)/.test(orderHint)
    || (params.active && !orderHint && /(?:歇会|歇一会|先别忙|先别干|停一下|原地等)/.test(userText))
  ) {
    return {
      kind: "order",
      order: { kind: "wait_here", label: "原地待命", issuedAt: now, issuedBy: "voice" },
    };
  }

  const bareLaunch = !params.active
    && !orderHint
    && /^(?:来玩|玩|开|打开|启动|陪我玩|一起玩|一起来玩|咱俩玩|咱们玩).{0,14}$/.test(userText);
  if (bareLaunch) {
    return { kind: "start_only" };
  }

  const isCompound = COMPOUND_DIRECTIVE_RE.test(orderHint) || COMPOUND_DIRECTIVE_RE.test(userText);
  if (!isCompound && orderHint) {
    const single = parseInGameTacticalOrder(orderHint, now);
    if (single && single.kind !== "auto_play" && single.kind !== "clear_farm") {
      return { kind: "order", order: single };
    }
  }

  const goalNote = orderHint && userText && !orderHint.includes(userText) && !userText.includes(orderHint)
    ? `${orderHint}（原话：${userText}）`.slice(0, 140)
    : (orderHint || userText || combinedHint).slice(0, 140);
  const shortLabel = (orderHint || userText || "自主行动").replace(/[，。！!？?、\s]+/g, " ").trim().slice(0, 14);

  return {
    kind: "order",
    order: {
      kind: "auto_play",
      label: shortLabel || "自主连续行动",
      note: goalNote || "自主配合玩家行动与探索",
      issuedAt: now,
      issuedBy: "voice",
    },
  };
}
