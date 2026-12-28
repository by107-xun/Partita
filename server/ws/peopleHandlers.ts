import { WebSocket } from "ws";
import { countBlocked, countUtterances, deletePersonVoiceprint, ignoreNames, initPeople, knownAndIgnoredNames, listAmbiguousNames, listPeopleView, markAmbiguousName, mergeNames, peopleDb, recentUtteranceTexts, renamePerson, setPersonStatus, setPersonVisibility, unmarkAmbiguousName, wipePeople } from "../people";
import { invalidateStrangerCache } from "../phone/voiceBind";
import { resetVoiceNamesMemo } from "../phone/voiceNames";
import { recentOwnerMessages } from "../memory";
import { findNameCandidates, findNicknames, groupBySound, type NameCandidate, nickSurname, sameSounding } from "../nameCandidates";
import { frequentMentions } from "../mentions";
import { clearPersonAvatar, clearPersonFace, dropFaces } from "../personFace";
import {
  clearOwnerCardImage,
  clearOwnerCardVoiceprint,
  commitImportedProfileCard,
  loadOwnerProfileCard,
  previewImportedProfileCard,
  publishOwnerProfileCardShare,
  resolveProfileCardInput,
  saveOwnerProfileCard,
} from "../social/profileCard";
import { scheduleFaceSync } from "../faceSync";
import { momentsOf } from "../wechat/moments";
import { momentLabels } from "../wechat/momentPeople";
import { isMeetingPiece } from "../screenrec/logic";
import { screenrecPieces } from "../screenrec/recorder";
import { privacyOn } from "../privacy";
import { needsContext } from "../nameUnify";
import { ownerAliases, saveOwnerAliases } from "../ownerAliases";
import { getPetCallName, setPetCallName } from "../userAddressing";
import { broadcast, type ClientMsg, send } from "./hub";
import { addOwnerTag, attachNames, createOfflinePerson, deletePerson, linksForNames, listPeopleCards, mergePersons, peopleGraphView, personDetail, rejectSame, removeTag, samePersonPairs, setCalledAs } from "../peopleGraph";
import { syncAddressBook, wechatOn } from "../wechat/source";
import { syncWechatInteractionVisibility } from "../wechat/ownerInteract";
import { digSharedMemories, liveCardDeps, makeChatCard, relationOf, savedCard, setRelation } from "../chatCardRun";
import { deleteShared, listShared, SHARED_LABEL, type SharedMemory } from "../sharedMemories";
import type { SharedMemoryView } from "../../shared/protocol";
import { answerLink, linksOf } from "../personLinks";
import { peopleGuessMode, setPeopleGuessMode } from "../peopleGuess";
import { appDayKey } from "../timezone";

function view() {
  scheduleFaceSync();
  const allCards = listPeopleCards({ includeBackground: true });
  const cards = allCards.filter((c) => c.visibility !== "background");
  const hiddenCards = allCards.filter((c) => c.visibility === "background");
  const uncertainCount = cards.filter((c) => c.status === "uncertain").length;
  return {
    type: "people_list" as const,
    payload: {
      people: listPeopleView(),
      utterances: countUtterances(),
      blocked: countBlocked(),
      privacyOn: privacyOn(),
      cards,
      hiddenCards,
      hiddenCount: hiddenCards.length,
      uncertainCount,
      guessMode: peopleGuessMode(),
    },
  };
}

export function broadcastPeople(): void { broadcast(view()); }

export async function onGetPeople(socket: WebSocket, msg: ClientMsg<"get_people">) {
  send(socket, view());
  return;
}

export async function onRenamePerson(socket: WebSocket, msg: ClientMsg<"rename_person">) {
  renamePerson(msg.payload.id, msg.payload.label);
  dropCandidatesCache();
  broadcast(view());
  return;
}

export async function onWipePeople(socket: WebSocket, msg: ClientMsg<"wipe_people">) {
  wipePeople();
  dropFaces();
  initPeople();
  dropCandidatesCache();
  broadcast(view());
  return;
}

export async function onClearPersonFace(socket: WebSocket, msg: ClientMsg<"clear_person_face">) {
  const id = Number(msg.payload?.id) || 0;
  if (clearPersonFace(id)) console.log(`[人物形象] 撤掉了 #${id} 的识别人脸照`);
  broadcast(view());
  send(socket, detailMsg(id));
}

export async function onClearPersonAvatar(socket: WebSocket, msg: ClientMsg<"clear_person_avatar">) {
  const id = Number(msg.payload?.id) || 0;
  if (clearPersonAvatar(id)) console.log(`[人物头像] 撤掉了 #${id} 的展示头像`);
  broadcast(view());
  send(socket, detailMsg(id));
}

export async function onGetMyProfileCard(socket: WebSocket) {
  send(socket, { type: "my_profile_card_state", payload: { card: loadOwnerProfileCard() } });
}

export async function onSaveMyProfileCard(socket: WebSocket, msg: ClientMsg<"save_my_profile_card">) {
  const card = saveOwnerProfileCard(msg.payload ?? {});
  broadcast({ type: "my_profile_card_state", payload: { card, note: "个人资料卡已保存" } });
}

export async function onClearMyProfileCardMedia(socket: WebSocket, msg: ClientMsg<"clear_my_profile_card_media">) {
  const kind = msg.payload?.kind;
  if (kind === "avatar" || kind === "face") clearOwnerCardImage(kind);
  else if (kind === "voiceprint") clearOwnerCardVoiceprint();
  const card = loadOwnerProfileCard();
  broadcast({ type: "my_profile_card_state", payload: { card, note: `已移除${kind === "avatar" ? "头像" : kind === "face" ? "自拍" : "自定义声纹"}` } });
}

export async function onPublishMyProfileCard(socket: WebSocket) {
  const port = Number(process.env.PARTITA_BRAIN_PORT) || 18765;
  const share = publishOwnerProfileCardShare({ port });
  send(socket, {
    type: "my_profile_card_published",
    payload: {
      token: share.token,
      expiresAt: share.expiresAt,
      shareUrl: share.shareUrl,
      ...(share.inlineCode ? { inlineCode: share.inlineCode } : {}),
      isEmpty: share.isEmpty,
      modules: share.modules,
      moduleLabels: share.moduleLabels,
      displayModules: share.displayModules,
    },
  });
}

export async function onPreviewProfileCard(socket: WebSocket, msg: ClientMsg<"preview_profile_card">) {
  const resolved = await resolveProfileCardInput(msg.payload?.raw ?? "");
  if (!resolved.ok) {
    send(socket, {
      type: "profile_card_preview",
      payload: { ok: false, empty: false, message: resolved.error, modules: [], moduleLabels: [] },
    });
    return;
  }
  send(socket, {
    type: "profile_card_preview",
    payload: previewImportedProfileCard(resolved.payload),
  });
}

export async function onImportProfileCard(socket: WebSocket, msg: ClientMsg<"import_profile_card">) {
  const resolved = await resolveProfileCardInput(msg.payload?.raw ?? "");
  if (!resolved.ok) {
    send(socket, {
      type: "profile_card_import_result",
      payload: { ok: false, empty: false, message: resolved.error, modules: [], moduleLabels: [] },
    });
    return;
  }
  const res = await commitImportedProfileCard(resolved.payload, {
    targetPersonId: msg.payload?.targetPersonId,
    label: msg.payload?.label,
  });
  send(socket, { type: "profile_card_import_result", payload: res });
  if (res.ok && res.personId) {
    broadcast(view());
    send(socket, detailMsg(res.personId));
  }
}

export async function onDeletePersonVoiceprint(socket: WebSocket, msg: ClientMsg<"delete_person_voiceprint">) {
  const personId = Number(msg.payload?.personId) || 0;
  const kind = msg.payload?.kind;
  const id = Number(msg.payload?.id) || 0;
  if (personId > 0 && (kind === "phone" || kind === "nearfield" || kind === "wechat" || kind === "live" || kind === "noise")) {
    if (deletePersonVoiceprint(kind, id, personId)) {
      resetVoiceNamesMemo();
      invalidateStrangerCache();
      console.log(`[声纹] 主人在人物页删了 #${personId} 的一条 ${kind} 声纹 (#${id})`);
    }
  }
  send(socket, detailMsg(personId));
  broadcast(view());
}

const aliasesMsg = () => ({
  type: "owner_aliases" as const,
  payload: {
    aliases: ownerAliases().map((a) => ({ alias: a.alias, strict: a.strict ?? needsContext(a.alias), auto: a.strict === undefined })),
    petCallName: getPetCallName(),
  },
});

export async function onGetOwnerAliases(socket: WebSocket, _msg: ClientMsg<"get_owner_aliases">) {
  send(socket, aliasesMsg());
}

export async function onSetOwnerAliases(_socket: WebSocket, msg: ClientMsg<"set_owner_aliases">) {
  if (msg.payload?.aliases !== undefined) saveOwnerAliases(msg.payload.aliases);
  if (msg.payload?.petCallName !== undefined) setPetCallName(msg.payload.petCallName);
  broadcast(aliasesMsg());
}

const CANDS_TTL_MS = 60_000;
let candsCache: { at: number; msg: ReturnType<typeof computeCandidatesMsg> } | null = null;
function dropCandidatesCache(): void { candsCache = null; }

function computeCandidatesMsg() {
  const text = [
    ...screenrecPieces().filter(isMeetingPiece).map((p) => p.text),
    ...recentOwnerMessages(14),
    ...recentUtteranceTexts(14),
  ].join("\n");
  const { known, ignored } = knownAndIgnoredNames();
  const mine = ownerAliases().map((a) => a.alias).filter((a) => /[\u4e00-\u9fa5]/.test(a));
  const skip = (n: string) => ignored.has(n) || known.has(n)
    || [...known].some((k) => sameSounding(k, n)) || mine.some((m) => sameSounding(m, n));
  const merged = new Map<string, NameCandidate>();
  const stored = frequentMentions().map((m) => ({ name: m.name, count: m.count, strong: m.strong || m.count >= 3 }));
  for (const c of [...findNameCandidates(text), ...findNicknames(text), ...stored]) {
    const p = merged.get(c.name);
    merged.set(c.name, p ? { name: c.name, count: Math.max(p.count, c.count), strong: p.strong || c.strong } : { name: c.name, count: c.count, strong: c.strong });
  }
  const cands = [...merged.values()].filter((c) => !skip(c.name))
    .sort((a, b) => Number(b.strong) - Number(a.strong) || b.count - a.count || a.name.localeCompare(b.name));
  const groups = groupBySound(cands.filter((c) => c.strong)).map((g) => g.members.map((m) => ({ name: m.name, count: m.count })));
  const inGroups = new Set(groups.flat().map((m) => m.name));
  const maybe = cands.filter((c) => !c.strong && !inGroups.has(c.name) && ![...inGroups].some((g) => sameSounding(g, c.name)))
    .map((c) => ({ name: c.name, count: c.count }));
  const links = groups.map((g) => linksForNames(g.map((m) => m.name)));
  return { type: "name_candidates" as const, payload: { groups, maybe, links, pairs: samePersonPairs(), ambiguous: listAmbiguousNames() } };
}

function candidatesMsg(force = false) {
  const now = Date.now();
  if (!force && candsCache && now >= candsCache.at && now - candsCache.at < CANDS_TTL_MS) return candsCache.msg;
  const msg = computeCandidatesMsg();
  candsCache = { at: now, msg };
  return msg;
}

export async function onGetNameCandidates(socket: WebSocket, _msg: ClientMsg<"get_name_candidates">) {
  send(socket, candidatesMsg());
}

export async function onMergeNames(socket: WebSocket, msg: ClientMsg<"merge_names">) {
  const names = Array.isArray(msg.payload?.names) ? msg.payload.names.map(String) : [];
  if (names.length && mergeNames(names, String(msg.payload?.label ?? ""))) broadcastPeople();
  dropCandidatesCache();
  send(socket, candidatesMsg(true));
}

export async function onIgnoreNames(socket: WebSocket, msg: ClientMsg<"ignore_names">) {
  ignoreNames(Array.isArray(msg.payload?.names) ? msg.payload.names.map(String) : []);
  dropCandidatesCache();
  send(socket, candidatesMsg(true));
}

const detailMsg = (id: number) => {
  const d = personDetail(id);
  return { type: "person_detail" as const, payload: { id, detail: d ? { ...d, relation: relationOf(id), links: linksOf(id), moments: momentsOf(id, true), photoNotes: peopleDb() ? momentLabels(peopleDb()!, { personId: id }) : [] } : null } };
};

const cardMaking = new Set<number>();

export async function onGetChatCard(socket: WebSocket, msg: ClientMsg<"get_chat_card">) {
  const id = Number(msg.payload?.id) || 0;
  const saved = savedCard(id);
  if (saved && !msg.payload?.refresh) { send(socket, { type: "chat_card", payload: { id, status: "ready", card: saved } }); return; }
  if (!msg.payload?.refresh) { send(socket, { type: "chat_card", payload: { id, status: "none" } }); return; }
  if (cardMaking.has(id)) { send(socket, { type: "chat_card", payload: { id, status: "making" } }); return; }
  cardMaking.add(id);
  send(socket, { type: "chat_card", payload: { id, status: "making" } });
  try {
    const r = await makeChatCard(id, liveCardDeps());
    send(socket, { type: "chat_card", payload: { id, status: r.status, ...(r.card ? { card: r.card } : {}), ...(r.note ? { note: r.note } : {}) } });
    send(socket, detailMsg(id));
  } catch (e) {
    send(socket, { type: "chat_card", payload: { id, status: "error", note: e instanceof Error ? e.message : String(e) } });
  } finally { cardMaking.delete(id); }
}

function sharedView(items: readonly SharedMemory[]): SharedMemoryView[] {
  return items.map((x) => ({ id: x.id ?? 0, category: x.category, categoryLabel: SHARED_LABEL[x.category], summary: x.summary, anchors: x.anchors, since: appDayKey(x.evidenceAt).slice(0, 7) }));
}

export async function onGetSharedMemories(socket: WebSocket, msg: ClientMsg<"get_shared_memories">) {
  const id = Number(msg.payload?.id) || 0;
  send(socket, { type: "shared_memories", payload: { id, status: "ready", items: sharedView(listShared(id)) } });
}

export async function onDigSharedMemories(socket: WebSocket, msg: ClientMsg<"dig_shared_memories">) {
  const id = Number(msg.payload?.id) || 0;
  send(socket, { type: "shared_memories", payload: { id, status: "digging", items: sharedView(listShared(id)) } });
  const r = await digSharedMemories(id, {
    ...liveCardDeps(),
    onProgress: (done, total) => send(socket, { type: "shared_memories", payload: { id, status: "digging", items: sharedView(listShared(id)), progress: { done, total } } }),
  });
  send(socket, { type: "shared_memories", payload: { id, status: r.status, items: sharedView(r.items), ...(r.added !== undefined ? { added: r.added, merged: r.merged } : {}), ...(r.note ? { note: r.note } : {}) } });
}

export async function onDeleteSharedMemory(socket: WebSocket, msg: ClientMsg<"delete_shared_memory">) {
  const id = Number(msg.payload?.id) || 0;
  deleteShared(id, Number(msg.payload?.memId) || 0);
  send(socket, { type: "shared_memories", payload: { id, status: "ready", items: sharedView(listShared(id)) } });
}

export async function onSetPersonRelation(socket: WebSocket, msg: ClientMsg<"set_person_relation">) {
  const id = Number(msg.payload?.id) || 0;
  setRelation(id, msg.payload?.kind ?? null);
  send(socket, detailMsg(id));
  const saved = savedCard(id);
  send(socket, { type: "chat_card", payload: saved ? { id, status: "ready", card: saved } : { id, status: "none" } });
}

export async function onGetPersonDetail(socket: WebSocket, msg: ClientMsg<"get_person_detail">) {
  send(socket, detailMsg(Number(msg.payload?.id) || 0));
}

export async function onPersonTag(socket: WebSocket, msg: ClientMsg<"person_tag">) {
  const id = Number(msg.payload?.id) || 0;
  const tag = String(msg.payload?.tag ?? "");
  if (msg.payload?.add) addOwnerTag(id, tag); else removeTag(id, tag);
  send(socket, detailMsg(id));
  broadcast(view());
}

export async function onPersonCalled(socket: WebSocket, msg: ClientMsg<"person_called">) {
  const id = Number(msg.payload?.id) || 0;
  const rawName = String(msg.payload?.name ?? "").trim();
  const r = setCalledAs(id, rawName, msg.payload?.add === true, { allowShared: true, sceneHint: msg.payload?.sceneHint });
  const note = r.takenBy
    ? `「${rawName}」已经是「${r.takenBy}」的叫法了`
    : r.sharedWith?.length
      ? `「${rawName}」同时也是「${r.sharedWith.join("、")}」的称呼，后续会按场景自动区分`
      : undefined;
  send(socket, { ...detailMsg(id), payload: { ...detailMsg(id).payload, ...(note ? { note } : {}) } });
  broadcast(view());
}

export async function onSetPersonStatus(socket: WebSocket, msg: ClientMsg<"set_person_status">) {
  const id = Number(msg.payload?.id) || 0;
  const status = msg.payload?.status === "uncertain" ? "uncertain" : "active";
  if (setPersonStatus(id, status)) {
    send(socket, detailMsg(id));
    broadcast(view());
  }
}

export async function onSetPersonVisibility(socket: WebSocket, msg: ClientMsg<"set_person_visibility">) {
  const id = Number(msg.payload?.id) || 0;
  const vis = msg.payload?.visibility === "background" ? "background" : "main";
  if (setPersonVisibility(id, vis)) {
    send(socket, detailMsg(id));
    broadcast(view());
  }
}

export async function onMarkAmbiguousName(socket: WebSocket, msg: ClientMsg<"mark_ambiguous_name">) {
  const names = Array.isArray(msg.payload?.names) ? msg.payload.names.map(String) : [];
  const mode = msg.payload?.mode === "multi" ? "multi" : "deferred";
  if (names.length) markAmbiguousName(names, mode, String(msg.payload?.note ?? ""));
  dropCandidatesCache();
  send(socket, candidatesMsg(true));
}

export async function onUnmarkAmbiguousName(socket: WebSocket, msg: ClientMsg<"unmark_ambiguous_name">) {
  unmarkAmbiguousName(String(msg.payload?.name ?? ""));
  dropCandidatesCache();
  send(socket, candidatesMsg(true));
}

export async function onCreateOfflinePerson(socket: WebSocket, msg: ClientMsg<"create_offline_person">) {
  const id = createOfflinePerson(
    String(msg.payload?.label ?? ""),
    String(msg.payload?.calling ?? ""),
    String(msg.payload?.sceneHint ?? ""),
  );
  dropCandidatesCache();
  broadcast(view());
  send(socket, candidatesMsg(true));
  if (id) send(socket, detailMsg(id));
}

export async function onSyncPeopleVisibility(socket: WebSocket, _msg: ClientMsg<"sync_people_visibility">) {
  const r = syncWechatInteractionVisibility();
  send(socket, {
    type: "address_book_synced",
    payload: {
      ok: true,
      people: r.main,
      tags: 0,
      note: `已按发消息/回复记录整理：主列表 ${r.main} 位 · 折叠未互动 ${r.background} 位${r.usedDecryptedDb ? "" : "（未检测到微信解密库，仅按已有记录过滤）"}`,
    },
  });
  broadcast(view());
}

export async function onMergePersons(socket: WebSocket, msg: ClientMsg<"merge_persons">) {
  const keep = Number(msg.payload?.keep) || 0;
  mergePersons(keep, Number(msg.payload?.drop) || 0);
  dropCandidatesCache();
  send(socket, detailMsg(keep));
  broadcast(view());
}

export async function onDeletePerson(_socket: WebSocket, msg: ClientMsg<"delete_person">) {
  deletePerson(Number(msg.payload?.id) || 0, msg.payload?.forget === true);
  dropCandidatesCache();
  broadcast(view());
}

export async function onSyncAddressBook(socket: WebSocket, _msg: ClientMsg<"sync_address_book">) {
  const note = !wechatOn() ? "微信读取没开（💬 微信页里打开）" : privacyOn() ? "隐私模式开着，现在不记" : "";
  const r = note ? null : await syncAddressBook(Date.now(), true);
  if (r) syncWechatInteractionVisibility();
  dropCandidatesCache();
  send(socket, { type: "address_book_synced", payload: r
    ? { ok: true, people: r.people, tags: r.tags, note: `同步好了：${r.people} 个聊过的好友` }
    : { ok: false, people: 0, tags: 0, note: note || "没拉成：微信工具开着吗？" } });
  broadcast(view());
}

export async function onSetPeopleGuess(_socket: WebSocket, msg: ClientMsg<"set_people_guess">) {
  setPeopleGuessMode(msg.payload?.mode ?? "off");
  broadcast(view());
}

export async function onAttachNames(socket: WebSocket, msg: ClientMsg<"attach_names">) {
  const names = Array.isArray(msg.payload?.names) ? msg.payload.names.map(String) : [];
  const id = Number(msg.payload?.id) || 0;
  const nicks = names.filter((n) => nickSurname(n)), full = names.filter((n) => !nickSurname(n));
  for (const n of nicks) setCalledAs(id, n, true);
  if (full.length) attachNames(full, id);
  dropCandidatesCache();
  send(socket, candidatesMsg(true));
  broadcast(view());
}
export async function onRejectSame(socket: WebSocket, msg: ClientMsg<"reject_same">) {
  rejectSame(String(msg.payload?.a ?? ""), String(msg.payload?.b ?? ""));
  dropCandidatesCache();
  send(socket, candidatesMsg(true));
}

export async function onPersonLink(socket: WebSocket, msg: ClientMsg<"person_link">) {
  answerLink(Number(msg.payload?.a) || 0, Number(msg.payload?.b) || 0, msg.payload?.ok === true);
  send(socket, detailMsg(Number(msg.payload?.id) || 0));
}

export async function onGetPeopleGraph(socket: WebSocket, _msg: ClientMsg<"get_people_graph">) {
  send(socket, { type: "people_graph", payload: peopleGraphView() });
}
