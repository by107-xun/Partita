import { gameCallSpeech } from "./callPurpose";

export type GameVoiceMode = "none" | "solo_game" | "multiplayer_voice";

export interface GameVoiceModeInput {
  inGame: boolean;
  externalCallActive: boolean;
  gameApp?: string;
  recentGameAudioText?: string;
  recentOwnerUtterances?: number;
  recentOwnerText?: string;
  roomPartnerTalking?: boolean;
}

export interface GameVoiceModeVerdict {
  mode: GameVoiceMode;
  why: string;
}

const BUILTIN_VOICE_GAME_RE = /(?:^|[\\/])(?:valorant|cs2|csgo|r5apex|overwatch|tslgame|pubg|naraka|deltaforce|helldivers2|dota2|league of legends|rainbowsix|r6|cod|mw\d+|warzone|fortnite|deadlock|marvelrivals|dayz|rust|escapefromtarkov|tarkov|battlefield|bf2042|destiny2|siege|paladins|smite|squad|hellletloose|insurgency|huntgame|readyornot|lethal company|phasmophobia|among us)(?:[-_.\s]|$)/i;

const SOLO_STORY_GAME_RE = /(?:^|[\\/])(?:b1-win64-shipping|blackmyth|eldenring|sekiro|darksouls|bg3|bg3_dx11|cyberpunk2077|witcher3|rdr2|stardew valley|hollow_knight|silksong|yuanshen|genshinimpact|starrail|zenlesszonezero|hades|hades2|celeste|factorio|rimworld|slaythespire|balatro|persona|metaphor|expedition33|palworld|subnautica|outerwilds|discoelysium|ori|cuphead|deadcells|dave the diver|terraria|minecraft|civilization|civ\d|stellaris|eu4|hoi4|ck3|cities|skyrim|fallout|starfield|residentevil|re\d|godofwar|spiderman|horizon|ghostoftsushima|liesofp|armoredcore|monsterhunter|ffvii|ffxvi|wukong)(?:[-_.\s]|$)/i;

const MULTIPLAYER_COMMS_RE = /开麦|闭麦|麦炸|麦小|听得到吗|听得见吗|上号|拉我|进队|五排|双排|三排|四排|语音房|房号|掉线了|网卡了|报点|架枪|补枪|封烟|下包|拆包|保枪|回防|转点|打[ABab]|打中|拉枪线|帮我看|帮我架|救我一下|扶我一下|来救我|兄弟们|哥们快|队友呢/i;

const GAME_NPC_VOICE_RE = /陛下|殿下|勇者|旅人|冒险者|阁下|施主|大圣|妖孽|受死|休想|命运|宿命|契约|封印|圣光|帝国|领主|长老|先祖|使命|任务完成|任务失败|侦测到|能量不足|系统警告|目标已消灭|准备就绪|欢迎来到|召唤师|传说中的|王国|神明|凡人|尔等|吾辈|汝等/g;

export function hasBuiltinTeamVoice(app?: string): boolean {
  return Boolean(app && BUILTIN_VOICE_GAME_RE.test(app.trim()));
}

export function isSoloStoryGame(app?: string): boolean {
  return Boolean(app && SOLO_STORY_GAME_RE.test(app.trim()) && !BUILTIN_VOICE_GAME_RE.test(app.trim()));
}

export function looksLikeMultiplayerComms(text?: string): boolean {
  const t = String(text ?? "").trim();
  if (!t) return false;
  return MULTIPLAYER_COMMS_RE.test(t) || gameCallSpeech(t);
}

export function looksLikeGameNpcVoice(text?: string): boolean {
  const t = String(text ?? "").trim();
  if (!t || looksLikeMultiplayerComms(t)) return false;
  const hits = new Set(t.match(GAME_NPC_VOICE_RE) ?? []);
  return hits.size >= 2;
}

export function classifyGameVoiceMode(input: GameVoiceModeInput): GameVoiceModeVerdict {
  if (!input.inGame) return { mode: "none", why: "未在打游戏" };
  if (input.externalCallActive) {
    return { mode: "multiplayer_voice", why: "正在外部语音通话，按多人开黑静默" };
  }
  if (looksLikeMultiplayerComms(input.recentOwnerText) || looksLikeMultiplayerComms(input.recentGameAudioText)) {
    return { mode: "multiplayer_voice", why: "听到多人开黑报点或连麦交互" };
  }
  if (input.roomPartnerTalking) {
    return { mode: "multiplayer_voice", why: "身边有旁人一起对话" };
  }
  if (hasBuiltinTeamVoice(input.gameApp)) {
    return { mode: "multiplayer_voice", why: "内置队内语音联机游戏，保守静默不插话" };
  }
  if (looksLikeGameNpcVoice(input.recentGameAudioText)) {
    return { mode: "solo_game", why: "游戏内角色/NPC 语音，允许克制吐槽" };
  }
  if (isSoloStoryGame(input.gameApp)) {
    return { mode: "solo_game", why: "单人/剧情向游戏且未开外部语音，允许克制吐槽" };
  }
  if ((input.recentOwnerUtterances ?? 0) >= 4) {
    return { mode: "multiplayer_voice", why: "未知游戏内持续高频语音，保守按多人语音处理" };
  }
  return { mode: "solo_game", why: "未检测到外部语音或多人开黑信号，按单人游戏允许吐槽" };
}
