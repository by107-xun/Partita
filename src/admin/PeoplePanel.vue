<script setup lang="ts">
import { computed, defineAsyncComponent, reactive, ref } from "vue";
import {
  AVATAR_PORT,
  BRAIN_PORT,
  REL_KINDS,
  type ChatCardView,
  type LiveStateView,
  type MomentPersonLabel,
  type MomentPreviewStatus,
  type MomentSourcesStatus,
  type NameCandidatesMsg,
  type OwnerProfileCardView,
  type PeopleGraphMsg,
  type PeopleListMsg,
  type PersonCardView,
  type PersonDetailView,
  type ProfileCardImportResultView,
  type ProfileCardPreviewView,
  type ProfileCardShareView,
  type ServerToClient,
  type SharedMemoryView,
} from "../../shared/protocol";
import { appDate, appDateTime, appDayDiff } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";

const MomentPeoplePicker = defineAsyncComponent(() => import("./MomentPeoplePicker.vue"));
const ProfileCardModal = defineAsyncComponent(() => import("./ProfileCardModal.vue"));
const PeopleGraph = defineAsyncComponent(() => import("./PeopleGraph.vue"));

const props = defineProps<{
  connected: boolean;
  active: boolean;
  peopleData: PeopleListMsg["payload"] | null;
  nameCands: NameCandidatesMsg["payload"];
  live: LiveStateView | null;
}>();
const emit = defineEmits<{
  send: [msg: unknown];
  navigate: [viewId: string];
}>();
function wsSend(msg: unknown) { emit("send", msg); }

const myAliases = ref<{ alias: string; strict: boolean; auto: boolean }[]>([]);
const myAliasNew = ref("");
const petCallName = ref("");
const petCallNameDraft = ref("");
const petCallNameSaved = ref(false);
function myAliasSave(list: { alias: string; strict: boolean; auto: boolean }[]) {
  wsSend({ type: "set_owner_aliases", payload: { aliases: list.map((a) => (a.auto ? { alias: a.alias } : { alias: a.alias, strict: a.strict })) } });
}
function myAliasAdd() {
  const a = myAliasNew.value.trim();
  myAliasNew.value = "";
  if (!a || myAliases.value.some((x) => x.alias === a)) return;
  myAliasSave([...myAliases.value, { alias: a, strict: false, auto: true }]);
}
function savePetCallName(value?: string) {
  const next = (value !== undefined ? value : petCallNameDraft.value).trim().slice(0, 16);
  petCallNameDraft.value = next;
  wsSend({ type: "set_owner_aliases", payload: { petCallName: next } });
  petCallNameSaved.value = true;
  setTimeout(() => { petCallNameSaved.value = false; }, 1800);
}
const nameCands = ref<NameCandidatesMsg["payload"] | null>(null);
const nameCandPick = reactive<Record<number, string>>({});
const nameMaybeOpen = ref(false);
const nameAmbiguousOpen = ref(false);
function nameMerge(i: number) {
  const g = props.nameCands?.groups[i];
  if (!g) return;
  const label = (nameCandPick[i] ?? g[0].name).trim();
  if (label) wsSend({ type: "merge_names", payload: { names: g.map((m) => m.name), label } });
}
function nameIgnore(names: string[]) { wsSend({ type: "ignore_names", payload: { names } }); }
function nameMarkAmbiguous(names: string[], mode: "multi" | "deferred") {
  wsSend({ type: "mark_ambiguous_name", payload: { names, mode } });
}
function nameUnmarkAmbiguous(name: string) {
  wsSend({ type: "unmark_ambiguous_name", payload: { name } });
}
function nameAttach(names: string[], id: number, label: string) {
  const nick = names.every((n) => /^[老小阿].$|^.(总|哥|姐|老师)$/.test(n));
  if (!confirm(nick
    ? `「${names.join(" / ")}」就是微信里的「${label}」？\n\n以后说到「${names[0]}」它就知道是「${label}」（转写里还是原样）。`
    : `「${names.join(" / ")}」就是微信里的「${label}」？\n\n以后会议转写里这几种写法都会统一成「${label}」。`)) return;
  wsSend({ type: "attach_names", payload: { names, id } });
}
function nameReject(names: string[], id: number) {
  for (const n of names) wsSend({ type: "reject_same", payload: { a: `name:${n}`, b: `p:${id}` } });
}
function pairMerge(a: number, b: number, la: string, lb: string) {
  if (!confirm(`「${la}」和微信里的「${lb}」是同一个人？\n\n会并到「${lb}」名下（声音、别的写法、标签都过去）。`)) return;
  wsSend({ type: "merge_persons", payload: { keep: b, drop: a } });
  wsSend({ type: "get_name_candidates" });
}
function pairReject(a: number, b: number) { wsSend({ type: "reject_same", payload: { a: `p:${a}`, b: `p:${b}` } }); }

function peopleRename(id: number, label: string) {
  const name = label.trim();
  if (!name) return;
  wsSend({ type: "rename_person", payload: { id, label: name } });
}
const personFaceBust = ref(0);
function personFaceUrl(id: number) { return `http://localhost:${AVATAR_PORT}/__person_face?id=${id}&v=${personFaceBust.value}`; }
function personAvatarUrl(id: number) { return `http://localhost:${AVATAR_PORT}/__person_avatar?id=${id}&v=${personFaceBust.value}`; }
function pickPersonAvatar(id: number) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const r = await fetch(`http://localhost:${AVATAR_PORT}/__person_avatar?id=${id}`, { method: "POST", body: file });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { alert(j.error || "头像没存上，换一张试试"); return; }
      personFaceBust.value++;
      wsSend({ type: "get_people" });
      wsSend({ type: "get_person_detail", payload: { id } });
    } catch { alert("没传上去，看看大脑开着没"); }
  };
  input.click();
}
const profileCardModalOpen = ref(false);
const profileCardModalTab = ref<"edit" | "qr" | "import">("edit");
const myProfileCard = ref<OwnerProfileCardView | null>(null);
const myProfileCardNote = ref("");
const myProfileCardShare = ref<ProfileCardShareView | null>(null);
const profileCardPreview = ref<ProfileCardPreviewView | null>(null);
const profileCardImportResult = ref<ProfileCardImportResultView | null>(null);
function openProfileCardModal(initialTab: "edit" | "qr" | "import" = "edit") {
  profileCardModalTab.value = initialTab;
  profileCardModalOpen.value = true;
  myProfileCardNote.value = "";
  profileCardPreview.value = null;
  profileCardImportResult.value = null;
  wsSend({ type: "get_my_profile_card" });
  if (initialTab === "qr") wsSend({ type: "publish_my_profile_card" });
}
function liveVoiceClipUrl(clipId: number) { return `http://localhost:${AVATAR_PORT}/__live_voice_clip?id=${clipId}`; }
function momentImageUrl(key: string) { return `http://localhost:${AVATAR_PORT}/__moment_image?key=${encodeURIComponent(key)}`; }
const momentPickKey = ref("");
const momentSourceStatus = ref<MomentSourcesStatus | null>(null);
const momentPreviews = ref<Record<string,MomentPreviewStatus>>({});
function momentPreviewState(personId:number,sourceKey:string){return momentPreviews.value[JSON.stringify([personId,sourceKey])];}
function loadMomentPictures(personId:number,sourceKey:string){
  if(!props.connected || momentPreviewState(personId,sourceKey)?.phase==="loading")return;
  momentPreviews.value[JSON.stringify([personId,sourceKey])]={personId,sourceKey,phase:"loading",attempted:0,cached:0,failed:0,skipped:0,note:"正在加载本条图片预览；不调用AI"};
  wsSend({type:"load_moment_previews",payload:{personId,sourceKey}});
}
function syncMomentSourceIndex() {
  if (!props.connected || momentSourceStatus.value?.running) return;
  momentSourceStatus.value = {phase:"syncing",running:true,lastSyncedAt:momentSourceStatus.value?.lastSyncedAt ?? null,
    posts:momentSourceStatus.value?.posts ?? 0,people:momentSourceStatus.value?.people ?? 0,note:"正在同步本机朋友圈来源；不调用模型"};
  wsSend({type:"sync_moment_sources"});
}
function momentPhotoUrl(id: string) { return `http://localhost:${AVATAR_PORT}/__moment_people_photo?id=${encodeURIComponent(id)}`; }
function refreshMomentPeople() {
  wsSend({ type: "get_people" });
  if (peopleOpen.value) wsSend({ type: "get_person_detail", payload: { id: peopleOpen.value } });
}
async function setMomentPortrait(label: MomentPersonLabel) {
  const target = props.peopleData?.cards.find(p => p.id === label.personId);
  if (!target) return;
  if (target.hasFace && !confirm(`替换「${target.label}」现有的人物照片？`)) return;
  try {
    const crop = await fetch(momentPhotoUrl(label.id));
    if (!crop.ok) { alert("标注照片已不存在，请重新选择"); return; }
    const saved = await fetch(`http://localhost:${AVATAR_PORT}/__person_face?id=${label.personId}`, { method: "POST", body: await crop.blob() });
    if (!saved.ok) { alert("人物照片没存上，请重试"); return; }
    personFaceBust.value++; refreshMomentPeople();
  } catch { alert("人物照片没存上，请检查本机连接"); }
}
async function removeMomentPhotoLabel(id: string) {
  try {
    const r = await fetch(`http://localhost:${AVATAR_PORT}/__moment_people`, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({action:"remove",id}) });
    if (!r.ok) { alert("标注没撤回，请重试"); return; }
    refreshMomentPeople();
  } catch { alert("连接失败，请重试"); }
}
function momentImageError(code?: string) {
  if (code?.startsWith("media_http_")) return "图片服务暂不提供此资源";
  return ({media_decode:"图片未能解码",media_network:"图片暂时取不到",media_too_large:"图片超过处理上限",media_empty_analysis:"看图结果为空",media_analysis:"看图暂未完成"} as Record<string,string>)[code || ""] || "尚未分析";
}
function pickPersonFace(id: number) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const r = await fetch(`http://localhost:${AVATAR_PORT}/__person_face?id=${id}`, { method: "POST", body: file });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { alert(j.error || "没存上，换一张照片试试"); return; }
      personFaceBust.value++;
      wsSend({ type: "get_people" });
      wsSend({ type: "get_person_detail", payload: { id } });
    } catch { alert("没传上去，看看大脑开着没"); }
  };
  input.click();
}
function peopleWipe() {
  if (!confirm("把它记住的所有人、所有声纹、所有听过的话【整个删掉】？\n\n这会直接删除 people.db 文件，删了就找不回来了。")) return;
  wsSend({ type: "wipe_people" });
}
const peopleQuery = ref("");
const peopleViewTab = ref<"main" | "unclaimed" | "uncertain" | "hidden">("main");
const peopleOpen = ref<number | null>(null);
const peopleDetail = ref<PersonDetailView | null>(null);
const peopleNewTag = ref("");
const peopleMergeFrom = ref<number | null>(null);
const offlineAddOpen = ref(false);
const offlineNewLabel = ref("");
const offlineNewCalling = ref("");
const offlineNewScene = ref("");
function peopleStartMerge(id: number) {
  peopleMergeFrom.value = id;
  if (peopleViewTab.value !== "main") peopleViewTab.value = "main";
}
function peopleSetStatus(id: number, status: "active" | "uncertain") {
  wsSend({ type: "set_person_status", payload: { id, status } });
}
function peopleSetVisibility(id: number, visibility: "main" | "background") {
  wsSend({ type: "set_person_visibility", payload: { id, visibility } });
}
function peopleSyncVisibility() {
  peopleSyncNote.value = "正在按发消息/回复记录整理…";
  wsSend({ type: "sync_people_visibility" });
}
function openOfflineCreate(calling = "") {
  offlineAddOpen.value = true;
  offlineNewCalling.value = calling;
  offlineNewLabel.value = calling ? `${calling}（` : "";
  offlineNewScene.value = "";
}
function submitOfflinePerson() {
  const label = offlineNewLabel.value.trim();
  if (!label) return;
  wsSend({
    type: "create_offline_person",
    payload: { label, calling: offlineNewCalling.value.trim() || undefined, sceneHint: offlineNewScene.value.trim() || undefined },
  });
  offlineNewLabel.value = "";
  offlineNewCalling.value = "";
  offlineNewScene.value = "";
  offlineAddOpen.value = false;
}
const peopleGraphOn = ref(false);
const peopleGraph = ref<PeopleGraphMsg["payload"] | null>(null);
function peopleToggleGraph() {
  peopleGraphOn.value = !peopleGraphOn.value;
  if (peopleGraphOn.value) wsSend({ type: "get_people_graph" });
}
function peopleGraphOpen(id: number) {
  peopleGraphOn.value = false;
  peopleQuery.value = "";
  peopleViewTab.value = "main";
  peopleSelectCard(id);
}
const peopleDossierTab = ref<"overview" | "moments" | "memory" | "voice">("overview");
const peopleToolsOpen = ref(false);
const peopleCandsOpen = ref(false);
const peopleSyncNote = ref("");
const unclaimedLiveCount = computed(() => (props.peopleData?.cards ?? []).filter((c) => c.unclaimedLiveVoice).length);
const uncertainCount = computed(() => props.peopleData?.uncertainCount ?? (props.peopleData?.cards ?? []).filter((c) => c.status === "uncertain").length);
const hiddenPeopleCount = computed(() => props.peopleData?.hiddenCount ?? (props.peopleData?.hiddenCards?.length ?? 0));
const peopleCandsCount = computed(() => (props.nameCands?.groups.length ?? 0) + (props.nameCands?.pairs?.length ?? 0));
const peopleCards = computed(() => {
  const q = peopleQuery.value.trim().toLowerCase();
  const mainBase = props.peopleData?.cards ?? [];
  const hiddenBase = props.peopleData?.hiddenCards ?? [];
  let all: PersonCardView[];
  if (peopleViewTab.value === "unclaimed") all = mainBase.filter((c) => c.unclaimedLiveVoice);
  else if (peopleViewTab.value === "uncertain") all = mainBase.filter((c) => c.status === "uncertain");
  else if (peopleViewTab.value === "hidden") all = hiddenBase;
  else all = mainBase.filter((c) => c.status !== "uncertain");
  return q ? all.filter((c) => c.label.toLowerCase().includes(q) || c.tags.some((t) => t.tag.toLowerCase().includes(q))) : all;
});
const selectedPerson = computed<PersonCardView | null>(() => {
  if (peopleOpen.value == null) return null;
  const all = [...(props.peopleData?.cards ?? []), ...(props.peopleData?.hiddenCards ?? [])];
  return all.find((c) => c.id === peopleOpen.value) ?? null;
});
function peopleInitial(label: string): string {
  const s = (label || "").trim().replace(/^[^a-zA-Z0-9\u4e00-\u9fff]+/, "");
  return (s[0] || label?.[0] || "?").toUpperCase();
}
const PEOPLE_LABEL_SRC: Record<string, string> = { auto: "", wechat_remark: "微信备注", owner: "你起的" };
const PEOPLE_TAG_SRC: Record<string, string> = { wechat_label: "微信标签", owner: "你加的", guess: "猜的" };
function peopleSelectCard(id: number) {
  if (peopleOpen.value === id && peopleDetail.value) return;
  peopleOpen.value = id;
  peopleDetail.value = null;
  preMeetBrief.value = null;
  preMeetError.value = "";
  peopleChatCard.value = null; peopleCardState.value = ""; peopleCardNote.value = "";
  peopleShared.value = []; peopleSharedState.value = ""; peopleSharedNote.value = "";
  wsSend({ type: "get_person_detail", payload: { id } });
  wsSend({ type: "get_chat_card", payload: { id } });
  wsSend({ type: "get_shared_memories", payload: { id } });
}
const preMeetBrief = ref<{ headline: string; bullets: string[]; sharedMemories: string[] } | null>(null);
const preMeetLoading = ref(false);
const preMeetError = ref("");
async function loadPreMeetBrief(personId: number) {
  preMeetLoading.value = true;
  preMeetError.value = "";
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/social/pre-meet?id=${personId}`);
    const d = (await r.json()) as { ok?: boolean; brief?: { headline: string; bullets: string[]; sharedMemories: string[] }; error?: string };
    if (d.ok && d.brief) {
      preMeetBrief.value = d.brief;
      peopleDossierTab.value = "overview";
    } else {
      preMeetError.value = d.error || "暂无法生成小抄";
    }
  } catch {
    preMeetError.value = "未能连接本机大脑";
  } finally {
    preMeetLoading.value = false;
  }
}
const peopleShared = ref<SharedMemoryView[]>([]);
const peopleSharedState = ref("");
const peopleSharedNote = ref("");
function peopleDigShared(id: number) {
  peopleSharedState.value = "digging"; peopleSharedNote.value = "";
  wsSend({ type: "dig_shared_memories", payload: { id } });
}
function peopleDeleteShared(id: number, memId: number) {
  wsSend({ type: "delete_shared_memory", payload: { id, memId } });
}
const peopleChatCard = ref<ChatCardView | null>(null);
const peopleCardState = ref("");
const peopleCardNote = ref("");
const peopleCardEmpty = computed(() => !!peopleChatCard.value && peopleChatCard.value.sections.every((s) => !s.items.length));
function peopleSetRelation(id: number, kind: string | null) {
  wsSend({ type: "set_person_relation", payload: { id, kind: kind || null } });
}
function peopleMakeCard(id: number) {
  peopleCardState.value = "making"; peopleCardNote.value = "";
  wsSend({ type: "get_chat_card", payload: { id, refresh: true } });
}
function peopleRelationSet(d: PersonDetailView): string {
  const r = d.relation;
  return r && (r.source === "owner" || r.confirmed) ? r.kind : "";
}
function peopleDeleteVoiceprint(personId: number, kind: "phone" | "nearfield" | "wechat" | "live", id: number, label: string) {
  if (!confirm(`删掉这条「${label}」声纹？删掉后不会影响此人的其他声纹。`)) return;
  wsSend({ type: "delete_person_voiceprint", payload: { personId, kind, id } });
}
function peopleTag(id: number, tag: string, add: boolean) {
  const t = tag.trim();
  if (!t) return;
  wsSend({ type: "person_tag", payload: { id, tag: t, add } });
  if (add) peopleNewTag.value = "";
}
const peopleNewCalled = ref("");
const peopleNewCalledScene = ref("");
const peopleCalledNote = ref("");
function peopleCalled(id: number, name: string, add: boolean, sceneHint = "") {
  const n = name.trim();
  if (n.length < 2) return;
  peopleCalledNote.value = "";
  wsSend({ type: "person_called", payload: { id, name: n, add, ...(add && sceneHint.trim() ? { sceneHint: sceneHint.trim() } : {}) } });
  if (add) { peopleNewCalled.value = ""; peopleNewCalledScene.value = ""; }
}
function peopleMergeInto(keep: number) {
  const drop = peopleMergeFrom.value;
  if (!drop || drop === keep) return;
  const pool = [...(props.peopleData?.cards ?? []), ...(props.peopleData?.hiddenCards ?? [])];
  const a = pool.find((c) => c.id === keep)?.label, b = pool.find((c) => c.id === drop)?.label;
  if (!confirm(`把「${b}」并进「${a}」？\n\n两个人的微信号、群昵称、声音、标签、来往次数都会合到「${a}」名下。`)) return;
  wsSend({ type: "merge_persons", payload: { keep, drop } });
  peopleMergeFrom.value = null;
}
function peopleDelete(id: number, label: string) {
  if (!confirm(`删掉「${label}」？\n\n他的微信号也会记进「别再记」，以后读到他的消息不会再把他记成一个人。`)) return;
  wsSend({ type: "delete_person", payload: { id, forget: true } });
  if (peopleOpen.value === id) { peopleOpen.value = null; peopleDetail.value = null; }
}
function peopleDeleteAsSelf(id: number, label: string) {
  if (!confirm(`「${label}」其实是你自己？\n\n会删掉这个误建的人，连同它的声纹和试听原声；你自己的声纹不受影响。`)) return;
  wsSend({ type: "delete_person", payload: { id, forget: false } });
  if (peopleOpen.value === id) { peopleOpen.value = null; peopleDetail.value = null; }
}
function peopleSync() { peopleSyncNote.value = "同步中…"; wsSend({ type: "sync_address_book" }); }
function peopleSetGuess(ev: Event) {
  const sel = ev.target as HTMLSelectElement;
  const v = sel.value;
  const mode = v === "local" || v === "cloud" ? v : "off";
  if (mode === "cloud" && !confirm("选「云端」后，你勾了读的群里每批聊天会发到云端模型（DeepSeek），让它找出明说了的身份。\n\n找出来的只记成「猜的」标签，你确认了才算。确定用云端吗？")) {
    sel.value = props.peopleData?.guessMode ?? "off";
    return;
  }
  wsSend({ type: "set_people_guess", payload: { mode } });
}
function peopleWhen(iso: string | null | undefined): string {
  if (!iso) return "";
  const days = appDayDiff(iso);
  return days <= 0 ? "今天" : days === 1 ? "昨天" : days < 30 ? `${days} 天前` : appDate(iso);
}

function refresh() {
  wsSend({ type: "get_people" });
  wsSend({ type: "get_moment_sources" });
  wsSend({ type: "get_owner_aliases" });
  wsSend({ type: "get_name_candidates" });
}

function handleDisconnect() {
  if (momentSourceStatus.value?.running) {
    momentSourceStatus.value = { ...momentSourceStatus.value, running: false, phase: "error", note: "连接中断，重连后可重新同步来源" };
  }
  for (const [key, r] of Object.entries(momentPreviews.value)) {
    if (r.phase === "loading") {
      momentPreviews.value[key] = { ...r, phase: "error", note: "连接中断，重连后可再加载；已有预览保留" };
    }
  }
}

function handleMessage(msg: ServerToClient) {
  if (msg.type === "people_graph") {
    peopleGraph.value = msg.payload;
  } else if (msg.type === "people_list") {
    if (!momentSourceStatus.value) wsSend({ type: "get_moment_sources" });
    if (peopleGraphOn.value) wsSend({ type: "get_people_graph" });
    const allLoaded = [...msg.payload.cards, ...(msg.payload.hiddenCards ?? [])];
    if (peopleOpen.value && !allLoaded.some((c) => c.id === peopleOpen.value)) {
      peopleOpen.value = null;
      peopleDetail.value = null;
    } else if (peopleOpen.value) {
      wsSend({ type: "get_person_detail", payload: { id: peopleOpen.value } });
    } else if (props.active && msg.payload.cards.length) {
      peopleSelectCard(msg.payload.cards[0].id);
    }
  } else if (msg.type === "moment_sources_status") {
    const changed = momentSourceStatus.value?.lastSyncedAt !== msg.payload.lastSyncedAt;
    momentSourceStatus.value = msg.payload;
    if (!msg.payload.running && changed && msg.payload.lastSyncedAt) refreshMomentPeople();
  } else if (msg.type === "moment_preview_status") {
    const r = msg.payload;
    momentPreviews.value[JSON.stringify([r.personId, r.sourceKey])] = r;
    if (r.phase !== "loading" && peopleOpen.value === r.personId) {
      wsSend({ type: "get_person_detail", payload: { id: r.personId } });
    }
  } else if (msg.type === "person_detail") {
    if (msg.payload.id === peopleOpen.value) {
      peopleDetail.value = msg.payload.detail;
      peopleCalledNote.value = msg.payload.note ?? "";
    }
  } else if (msg.type === "my_profile_card_state") {
    myProfileCard.value = msg.payload.card;
    myProfileCardNote.value = msg.payload.note ?? "";
  } else if (msg.type === "my_profile_card_published") {
    myProfileCardShare.value = msg.payload;
  } else if (msg.type === "profile_card_preview") {
    profileCardPreview.value = msg.payload;
    profileCardImportResult.value = null;
  } else if (msg.type === "profile_card_import_result") {
    profileCardImportResult.value = msg.payload;
    if (msg.payload.ok) personFaceBust.value++;
  } else if (msg.type === "chat_card") {
    if (msg.payload.id !== peopleOpen.value) return;
    const st = msg.payload.status;
    peopleCardState.value = st === "making" ? "making" : "";
    if (st === "ready") {
      peopleChatCard.value = msg.payload.card ?? null;
      peopleCardNote.value = "";
    } else if (st === "none") {
      peopleChatCard.value = null;
    } else if (st !== "making") {
      peopleCardNote.value = msg.payload.note ?? "这次没出成";
    }
  } else if (msg.type === "shared_memories") {
    if (msg.payload.id !== peopleOpen.value) return;
    const r = msg.payload;
    peopleShared.value = r.items;
    peopleSharedState.value = r.status === "digging" ? "digging" : "";
    peopleSharedNote.value = r.status === "digging"
      ? (r.progress ? `读到第 ${r.progress.done} / ${r.progress.total} 段…` : "正在取私聊…")
      : r.status === "ready" && r.added !== undefined ? `挖完了：新记下 ${r.added} 件，并进已有的 ${r.merged ?? 0} 件`
      : r.status === "ready" ? "" : (r.note ?? "这次没挖成");
  } else if (msg.type === "address_book_synced") {
    peopleSyncNote.value = msg.payload.note;
  } else if (msg.type === "name_candidates") {
    for (const k of Object.keys(nameCandPick)) delete nameCandPick[Number(k)];
  } else if (msg.type === "owner_aliases") {
    myAliases.value = msg.payload.aliases.map((a) => ({ ...a }));
    if (typeof msg.payload.petCallName === "string") {
      petCallName.value = msg.payload.petCallName;
      petCallNameDraft.value = msg.payload.petCallName;
    }
  }
}

function setGraphOn(on: boolean) {
  peopleGraphOn.value = on;
  if (on) wsSend({ type: "get_people_graph" });
}

defineExpose({ handleMessage, handleDisconnect, refresh, setGraphOn });
</script>

<template>
      <div class="at-page ppl-page" v-show="props.active">
        <header class="at-page-head">
          <div class="at-page-title-group">
            
            <h2 class="at-page-title">
              <span class="at-ic-badge accent"><UiIcon name="users" :size="16" /></span>
              人物档案
            </h2>
            <p class="at-page-sub">
              已记住 <b>{{ peopleData?.cards.length ?? 0 }}</b> 位熟人 · 听过 {{ peopleData?.utterances ?? 0 }} 句 · 数据仅保存在本机，记住联系人不代表授予操作权限
            </p>
          </div>
          <div class="at-page-actions">
            <button class="wx-btn sm" :class="{ active: peopleGraphOn }" @click="peopleToggleGraph">
              <UiIcon :name="peopleGraphOn ? 'list-checks' : 'grid'" :size="13" />
              {{ peopleGraphOn ? "档案视图" : "关系图" }}
            </button>
            <button class="wx-btn sm" title="听手机随身听录到的未知人声并绑定成熟人声纹" @click="emit('navigate', 'phone:hear:voices')">
              <UiIcon name="mic" :size="13" /> 认领随身听声纹
            </button>
            <button class="wx-btn sm" @click="openOfflineCreate('')">
              <UiIcon name="plus" :size="13" /> 线下人物
            </button>
            <button class="wx-btn sm" :class="{ active: peopleCandsOpen }" @click="peopleCandsOpen = !peopleCandsOpen">
              <UiIcon name="sparkles" :size="13" /> 提到过的人
              <span v-if="peopleCandsCount" class="at-seg-count">{{ peopleCandsCount }}</span>
            </button>
            <button class="wx-btn sm" @click="openProfileCardModal('edit')">
              <UiIcon name="edit" :size="13" /> 填写资料卡
            </button>
            <button class="wx-btn sm primary" @click="openProfileCardModal('qr')">
              <UiIcon name="qr-code" :size="13" /> 我的二维码
            </button>
            <button class="wx-btn sm" @click="openProfileCardModal('import')">
              <UiIcon name="scan" :size="13" /> 导入好友
            </button>
            <button class="wx-btn sm" :class="{ active: peopleToolsOpen }" @click="peopleToolsOpen = !peopleToolsOpen">
              <UiIcon name="sliders" :size="13" /> 同步与维护
            </button>
          </div>
        </header>

        <div v-if="peopleData?.privacyOn" class="at-notice warn">
          <UiIcon name="lock" :size="15" />
          <span>隐私模式开启中，暂停自动记录；你手动同步的本机来源仍可更新。</span>
        </div>
        <div v-if="(peopleData?.blocked ?? 0) > 0" class="at-notice">
          <UiIcon name="shield" :size="15" />
          <span>隐私闸拦下过 <b>{{ peopleData?.blocked }}</b> 句：内容留在本机，未发往云端。</span>
        </div>
        <div v-if="peopleMergeFrom" class="at-notice warn">
          <UiIcon name="users" :size="15" />
          <span style="flex:1">
            正在合并「<b>{{ [...(peopleData?.cards ?? []), ...(peopleData?.hiddenCards ?? [])].find((c) => c.id === peopleMergeFrom)?.label }}</b>」：点击左侧目标联系人旁的「并到这里」完成合并。
          </span>
          <button class="wx-btn sm" @click="peopleMergeFrom = null">取消合并</button>
        </div>

        <section v-if="offlineAddOpen" class="at-card ppl-inline-drawer">
          <div class="at-card-head" style="margin-bottom:10px">
            <h3 class="at-card-title"><UiIcon name="user" :size="15" /> 记一位线下人物（无需微信）</h3>
            <button class="wx-btn sm" @click="offlineAddOpen = false">取消</button>
          </div>
          <div class="wx-tool-row">
            <input v-model="offlineNewLabel" class="wx-text-in" placeholder="区分名（如 周老师-课程A）" maxlength="24" />
            <input v-model="offlineNewCalling" class="wx-text-in" placeholder="平时称呼（如 周老师，可共用）" maxlength="20" />
            <input v-model="offlineNewScene" class="wx-text-in" placeholder="场景/课程备注（区分同名用）" maxlength="40" @keyup.enter="submitOfflinePerson" />
            <button class="wx-btn sm primary" @click="submitOfflinePerson">保存人物</button>
          </div>
        </section>

        <section v-if="peopleToolsOpen" class="at-card ppl-tools-drawer">
          <div class="at-grid-2">
            <div>
              <div class="at-card-head" style="margin-bottom:10px">
                <h3 class="at-card-title"><UiIcon name="refresh" :size="14" /> 数据同步与识别策略</h3>
              </div>
              <div class="wx-tool-row" style="margin-bottom:10px">
                <button class="wx-btn sm" @click="peopleSync"><UiIcon name="users" :size="12" /> 同步微信通讯录</button>
                <button class="wx-btn sm" :disabled="!connected || momentSourceStatus?.running" @click="syncMomentSourceIndex">
                  <UiIcon name="image" :size="12" /> {{ momentSourceStatus?.running ? "同步朋友圈中…" : "同步朋友圈来源" }}
                </button>
                <button class="wx-btn sm" @click="peopleSyncVisibility"><UiIcon name="sliders" :size="12" /> 过滤零互动</button>
              </div>
              <div class="wx-tool-row" style="margin-bottom:8px">
                <span class="wx-tool-lbl">群聊认角色</span>
                <select class="wx-text-in" style="max-width:160px" :value="peopleData?.guessMode ?? 'off'" @change="peopleSetGuess($event)">
                  <option value="off">关</option>
                  <option value="local">本机模型</option>
                  <option value="cloud">云端模型</option>
                </select>
                <button class="wx-btn sm danger" style="margin-left:auto" @click="peopleWipe"><UiIcon name="trash" :size="12" /> 全清人物库</button>
              </div>
              <p v-if="peopleSyncNote" class="hint" style="margin:4px 0">{{ peopleSyncNote }}</p>
              <p class="hint" style="margin:4px 0 0" role="status">
                {{ momentSourceStatus?.note || "尚未同步朋友圈来源" }}<template v-if="momentSourceStatus?.lastSyncedAt"> · 共 {{ momentSourceStatus.posts }} 条、{{ momentSourceStatus.people }} 人 · {{ appDateTime(momentSourceStatus.lastSyncedAt) }}</template>
              </p>
            </div>

            <div class="ppl-alias-pane">
              <div class="at-card-head" style="margin-bottom:6px">
                <h3 class="at-card-title"><UiIcon name="sparkles" :size="14" /> 桌宠怎么称呼你</h3>
                <span v-if="petCallNameSaved" class="hint" style="margin:0;color:var(--ok)">已生效</span>
              </div>
              <p class="hint" style="margin:0 0 8px">
                留空则默认称「你」/「用户」，按熟稔阶段自然拿捏分寸（不再默认叫「主人」）；填了则按你指定的称呼。
              </p>
              <div class="wx-tool-row" style="margin-bottom:14px">
                <input
                  v-model="petCallNameDraft"
                  class="wx-text-in"
                  placeholder="例如：阿宇 / 同学 / 留空则默认用「你」"
                  maxlength="16"
                  @keyup.enter="savePetCallName()"
                />
                <button class="wx-btn sm primary" @click="savePetCallName()" :disabled="petCallNameDraft.trim() === petCallName">保存</button>
                <button v-if="petCallName" class="wx-btn sm" @click="savePetCallName('')">恢复默认</button>
              </div>

              <div class="at-card-head" style="margin-bottom:8px">
                <h3 class="at-card-title"><UiIcon name="tag" :size="14" /> 别人怎么叫你（{{ myAliases.length }} 个称呼）</h3>
              </div>
              <p class="hint" style="margin:0 0 8px">既帮会议转写与随身听认出叫你的话，也会同步喂给桌宠参考（熟络后可自然借鉴，不会冒昧越界）；「严」勾选后仅在像叫人时触发。</p>
              <div class="ppl-alias-chips" v-if="myAliases.length">
                <span v-for="(a, i) in myAliases" :key="a.alias" class="ppl-chip">
                  <b>{{ a.alias }}</b>
                  <label title="看前后文（严格模式）">
                    <input type="checkbox" :checked="a.strict" @change="myAliasSave(myAliases.map((x, j) => (j === i ? { ...x, strict: !x.strict, auto: false } : x)))" /> 严
                  </label>
                  <a href="#" title="删掉" @click.prevent="myAliasSave(myAliases.filter((_, j) => j !== i))">×</a>
                </span>
              </div>
              <div class="wx-tool-row" style="margin-top:8px">
                <input v-model="myAliasNew" class="wx-text-in" placeholder="加一个称呼（名字/绰号/英文名）" maxlength="12" @keyup.enter="myAliasAdd" />
                <button class="wx-btn sm primary" @click="myAliasAdd" :disabled="!myAliasNew.trim()">添加</button>
              </div>
            </div>
          </div>
        </section>

        <!-- 提到过的人（按需展开抽屉，不挤占人物主工作区） -->
        <section v-if="peopleCandsOpen" class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 提到过的人（待认领人名与同名消歧）</h3>
            <div class="wx-head-actions">
              <button class="wx-btn sm" @click="wsSend({ type: 'get_name_candidates' })"><UiIcon name="refresh" :size="12" /> 刷新</button>
              <button class="wx-btn sm" @click="peopleCandsOpen = false">收起</button>
            </div>
          </div>
          <p class="hint" style="margin-top:0">
            从会议转写、随身听与聊天中发现的疑似人名；同音写法已归组。涉及多位同姓老师或未加微信的人可点「多人共用（按场景）」。
          </p>
          <template v-if="nameCands">
            <ul v-if="nameCands.groups.length" class="name-groups">
              <li v-for="(g, i) in nameCands.groups" :key="g.map((m) => m.name).join('/')">
                <label v-for="m in g" :key="m.name" class="name-opt">
                  <input type="radio" :name="'ng' + i" :value="m.name" :checked="(nameCandPick[i] ?? g[0].name) === m.name" @change="nameCandPick[i] = m.name" />
                  {{ m.name }} <small>×{{ m.count }}</small>
                </label>
                <button class="primary" @click="nameMerge(i)">{{ g.length > 1 ? "是同一个人" : "记住这个人" }}</button>
                <button @click="nameMarkAmbiguous(g.map((m) => m.name), 'multi')">多人共用（按场景）</button>
                <button @click="nameMarkAmbiguous(g.map((m) => m.name), 'deferred')">无法判断</button>
                <button @click="nameIgnore(g.map((m) => m.name))">不是人名</button>
                <div v-if="nameCands.links?.[i]?.length" class="name-links">
                  可能是微信里的：
                  <span v-for="l in nameCands.links[i]" :key="l.id" class="name-link">
                    <button class="primary" @click="nameAttach(g.map((m) => m.name), l.id, l.label)">{{ l.label }}<small v-if="l.where">（{{ l.where }}）</small></button>
                    <a href="#" title="不是这个人" @click.prevent="nameReject(g.map((m) => m.name), l.id)">不是</a>
                  </span>
                </div>
              </li>
            </ul>
            <p v-else class="at-empty" style="padding:14px 0">最近转写里没有待认领的新名字。</p>
            <div v-if="nameCands.ambiguous?.length" class="name-maybe" style="margin-top:10px">
              <button class="wx-btn sm" @click="nameAmbiguousOpen = !nameAmbiguousOpen">
                {{ nameAmbiguousOpen ? "收起" : `多人共用称呼 & 暂存（${nameCands.ambiguous.length} 个）` }}
              </button>
              <ul v-if="nameAmbiguousOpen" class="name-groups">
                <li v-for="a in nameCands.ambiguous" :key="a.name">
                  <span class="name-opt"><b>{{ a.name }}</b></span>
                  <small class="people-tag" :class="{ guess: a.mode === 'deferred' }">{{ a.mode === "multi" ? "多人共用·按场景区分" : "无法判断·暂存" }}</small>
                  <button v-if="a.mode === 'multi'" @click="openOfflineCreate(a.name)">+ 记线下人物</button>
                  <button @click="nameUnmarkAmbiguous(a.name)">移回候选</button>
                </li>
              </ul>
            </div>
            <template v-if="nameCands.pairs?.length">
              <h4 style="margin:14px 0 6px;font-size:0.86rem">可能是同一个人</h4>
              <ul class="name-groups">
                <li v-for="p in nameCands.pairs" :key="p.a.id + '-' + p.b.id">
                  {{ p.a.label }} <small>（{{ p.a.where || "会议 / 声音" }}）</small> ↔ {{ p.b.label }} <small>（{{ p.b.where }}）</small>
                  <button class="primary" @click="pairMerge(p.a.id, p.b.id, p.a.label, p.b.label)">是同一个人</button>
                  <button @click="pairReject(p.a.id, p.b.id)">不是</button>
                </li>
              </ul>
            </template>
            <div v-if="nameCands.maybe.length" class="name-maybe" style="margin-top:8px">
              <button class="wx-btn sm" @click="nameMaybeOpen = !nameMaybeOpen">{{ nameMaybeOpen ? "收起" : `也许也是人名（${nameCands.maybe.length} 个）` }}</button>
              <ul v-if="nameMaybeOpen" class="name-groups">
                <li v-for="m in nameCands.maybe" :key="m.name">
                  <span class="name-opt">{{ m.name }} <small>×{{ m.count }}</small></span>
                  <button @click="wsSend({ type: 'merge_names', payload: { names: [m.name], label: m.name } })">记住这个人</button>
                  <button @click="nameIgnore([m.name])">不是人名</button>
                </li>
              </ul>
            </div>
          </template>
        </section>

        <!-- 关系图模式（全幅社交星图工作台，去掉冗余外框嵌套） -->
        <ProfileCardModal
          :open="profileCardModalOpen"
          :initial-tab="profileCardModalTab"
          :card="myProfileCard"
          :note="myProfileCardNote"
          :share="myProfileCardShare"
          :preview="profileCardPreview"
          :import-result="profileCardImportResult"
          :people="peopleData?.cards ?? []"
          @close="profileCardModalOpen = false"
          @refresh="wsSend({ type: 'get_my_profile_card' })"
          @save="(p) => wsSend({ type: 'save_my_profile_card', payload: p })"
          @clear-media="(k) => wsSend({ type: 'clear_my_profile_card_media', payload: { kind: k } })"
          @publish="wsSend({ type: 'publish_my_profile_card' })"
          @preview-import="(raw) => wsSend({ type: 'preview_profile_card', payload: { raw } })"
          @commit-import="(p) => wsSend({ type: 'import_profile_card', payload: p })"
          @open-person="(pid) => { peopleGraphOn = false; peopleSelectCard(pid); }"
        />
        <div v-if="peopleGraphOn">
          <PeopleGraph v-if="peopleGraph" :nodes="peopleGraph.nodes" :edges="peopleGraph.edges" @open="peopleGraphOpen" />
          <section v-else class="at-card">
            <p class="at-empty">正在加载关系图…</p>
          </section>
        </div>

        <!-- Master-Detail 主从双栏档案工作台 -->
        <div v-else class="ppl-studio">
          <!-- 左栏：联系人目录 -->
          <aside class="at-card ppl-rail">
            <div class="wx-search-wrap" style="margin-bottom:10px">
              <UiIcon name="search" :size="14" />
              <input v-model="peopleQuery" class="wx-search-input" placeholder="搜名字或标签…" />
              <button v-if="peopleQuery" type="button" class="wx-search-clear" @click="peopleQuery = ''"><UiIcon name="x" :size="12" /></button>
            </div>
            <div class="ppl-filter-row">
              <button class="ppl-filter-btn" :class="{ on: peopleViewTab === 'main' }" @click="peopleViewTab = 'main'">
                熟人 <em>{{ (peopleData?.cards.length ?? 0) - uncertainCount }}</em>
              </button>
              <button class="ppl-filter-btn" :class="{ on: peopleViewTab === 'unclaimed' }" @click="peopleViewTab = peopleViewTab === 'unclaimed' ? 'main' : 'unclaimed'">
                待认领麦 <em>{{ unclaimedLiveCount }}</em>
              </button>
              <button v-if="hiddenPeopleCount > 0 || peopleViewTab === 'hidden'" class="ppl-filter-btn" :class="{ on: peopleViewTab === 'hidden' }" @click="peopleViewTab = peopleViewTab === 'hidden' ? 'main' : 'hidden'">
                未互动 <em>{{ hiddenPeopleCount }}</em>
              </button>
              <button v-if="uncertainCount > 0 || peopleViewTab === 'uncertain'" class="ppl-filter-btn" :class="{ on: peopleViewTab === 'uncertain' }" @click="peopleViewTab = peopleViewTab === 'uncertain' ? 'main' : 'uncertain'">
                无法判断 <em>{{ uncertainCount }}</em>
              </button>
            </div>

            <div v-if="peopleCards.length" class="ppl-list">
              <div
                v-for="p in peopleCards"
                :key="p.id"
                class="ppl-item"
                :class="{ active: peopleOpen === p.id }"
                @click="peopleSelectCard(p.id)"
              >
                <img v-if="p.hasFace" class="ppl-avatar" :src="personFaceUrl(p.id)" alt="" />
                <span v-else class="ppl-avatar fallback">{{ peopleInitial(p.label) }}</span>
                <div class="ppl-item-body">
                  <div class="ppl-item-top">
                    <b class="ppl-item-name" :title="p.label">{{ p.label }}</b>
                    <span v-if="p.relKind" class="ppl-rel-tag" :class="{ guess: p.relGuess }">{{ p.relKind }}{{ p.relGuess ? "?" : "" }}</span>
                    <span class="ppl-item-time">{{ peopleWhen(p.lastAt) }}</span>
                  </div>
                  <div class="ppl-item-sub">
                    <span v-if="p.privateCount">私聊 {{ p.privateCount }}</span>
                    <span v-if="p.groupCount">{{ p.groupCount }} 群</span>
                    <span v-if="p.hasCard" class="ppl-dot-tag"><UiIcon name="file-text" :size="10" /> 要点卡</span>
                    <span v-if="p.voice || p.voiceSources?.wechat || p.voiceSources?.phone || p.voiceSources?.live || p.voiceSources?.nearfield" class="ppl-dot-tag"><UiIcon name="mic" :size="10" /> 声纹</span>
                    <span v-if="p.unclaimedLiveVoice" class="ppl-dot-tag warn">待认领</span>
                  </div>
                </div>
                <button
                  v-if="peopleMergeFrom && peopleMergeFrom !== p.id"
                  class="wx-btn sm primary"
                  @click.stop="peopleMergeInto(p.id)"
                >并到这里</button>
              </div>
            </div>
            <p v-else-if="peopleQuery" class="at-empty" style="padding:24px 8px">没搜到匹配「{{ peopleQuery }}」的联系人。</p>
            <p v-else class="at-empty" style="padding:24px 8px">当前分组还没有联系人。</p>
          </aside>

          <!-- 右栏：人物全景档案（4 个清爽标签页） -->
          <section class="at-card ppl-dossier">
            <template v-if="selectedPerson">

              <div class="ppl-hero">
                <div class="ppl-hero-avatar-wrap">
                  <img v-if="selectedPerson.hasAvatar" class="ppl-hero-avatar" :src="personAvatarUrl(selectedPerson.id)" alt="" @click="pickPersonAvatar(selectedPerson.id)" title="展示头像（点击更换）" />
                  <img v-else-if="selectedPerson.hasFace" class="ppl-hero-avatar" :src="personFaceUrl(selectedPerson.id)" alt="" @click="pickPersonAvatar(selectedPerson.id)" title="当前复用识别人脸照（点击设置独立展示头像）" />
                  <button v-else type="button" class="ppl-hero-avatar fallback" @click="pickPersonAvatar(selectedPerson.id)" title="点击设置展示头像">
                    {{ peopleInitial(selectedPerson.label) }}
                  </button>
                </div>
                <div class="ppl-hero-main">
                  <div class="ppl-hero-name-row">
                    <input
                      class="ppl-hero-name-in"
                      :value="selectedPerson.label"
                      @change="peopleRename(selectedPerson.id, ($event.target as HTMLInputElement).value)"
                      title="直接编辑改名，回车或失焦保存"
                    />
                    <span v-if="PEOPLE_LABEL_SRC[selectedPerson.labelSource]" class="at-pill">{{ PEOPLE_LABEL_SRC[selectedPerson.labelSource] }}</span>
                    <span v-if="selectedPerson.sameName" class="at-pill warn" title="还有别人也叫这个名字">同名 · {{ selectedPerson.where || "不同微信号" }}</span>
                  </div>
                  <div class="ppl-hero-meta">
                    <span>{{ selectedPerson.from.join("、") || "已收录" }}</span>
                    <span v-if="selectedPerson.privateCount">私聊 {{ selectedPerson.privateCount }} 条</span>
                    <span v-if="selectedPerson.groupCount">共同群 {{ selectedPerson.groupCount }} 个</span>
                    <span v-if="selectedPerson.lastAt">最近互动 {{ peopleWhen(selectedPerson.lastAt) }}</span>
                  </div>
                </div>
                <div class="ppl-hero-actions">
                  <button class="wx-btn sm primary" :disabled="preMeetLoading" @click="loadPreMeetBrief(selectedPerson.id)" title="结合私聊、共同记忆与待办生成见面前参考">
                    <UiIcon name="sparkles" :size="12" /> {{ preMeetLoading ? "生成中…" : "见面前小抄" }}
                  </button>
                  <button class="wx-btn sm" @click="pickPersonAvatar(selectedPerson.id)"><UiIcon name="image" :size="12" /> {{ selectedPerson.hasAvatar ? "换头像" : "设头像" }}</button>
                  <button v-if="selectedPerson.hasAvatar" class="wx-btn sm" @click="wsSend({ type: 'clear_person_avatar', payload: { id: selectedPerson.id } })">撤头像</button>
                  <button class="wx-btn sm" @click="pickPersonFace(selectedPerson.id)"><UiIcon name="user" :size="12" /> {{ selectedPerson.hasFace ? "换人脸" : "设人脸" }}</button>
                  <button v-if="selectedPerson.hasFace" class="wx-btn sm" @click="wsSend({ type: 'clear_person_face', payload: { id: selectedPerson.id } })">撤人脸</button>
                  <button v-if="selectedPerson.visibility === 'background'" class="wx-btn sm primary" @click="peopleSetVisibility(selectedPerson.id, 'main')">移回主列表</button>
                  <button v-else-if="selectedPerson.status === 'uncertain'" class="wx-btn sm primary" @click="peopleSetStatus(selectedPerson.id, 'active')">恢复待认领</button>
                  <button v-if="!peopleMergeFrom" class="wx-btn sm" @click="peopleStartMerge(selectedPerson.id)">合并…</button>
                  <button class="wx-btn sm danger" @click="peopleDelete(selectedPerson.id, selectedPerson.label)"><UiIcon name="trash" :size="12" /></button>
                </div>
              </div>

              <nav class="at-seg ppl-dossier-seg" role="tablist">
                <button type="button" class="at-seg-btn" :class="{ on: peopleDossierTab === 'overview' }" @click="peopleDossierTab = 'overview'">
                  <UiIcon name="user" :size="13" /> 概览与关系
                </button>
                <button type="button" class="at-seg-btn" :class="{ on: peopleDossierTab === 'moments' }" @click="peopleDossierTab = 'moments'">
                  <UiIcon name="image" :size="13" /> 朋友圈与照片
                  <span v-if="peopleDetail?.moments?.posts" class="at-seg-count">{{ peopleDetail.moments.posts }}</span>
                </button>
                <button type="button" class="at-seg-btn" :class="{ on: peopleDossierTab === 'memory' }" @click="peopleDossierTab = 'memory'">
                  <UiIcon name="file-text" :size="13" /> 要点卡与记忆
                  <span v-if="peopleShared.length" class="at-seg-count">{{ peopleShared.length }}</span>
                </button>
                <button type="button" class="at-seg-btn" :class="{ on: peopleDossierTab === 'voice' }" @click="peopleDossierTab = 'voice'">
                  <UiIcon name="mic" :size="13" /> 声音与声纹
                </button>
              </nav>

              <p v-if="!peopleDetail" class="at-empty">正在读取人物档案…</p>

              <div v-else-if="peopleDossierTab === 'overview'" class="ppl-tab-body">
                <div v-if="preMeetBrief || preMeetError" class="at-notice ppl-premeet-box" :class="{ warn: Boolean(preMeetError) }">
                  <div class="ppl-premeet-head">
                    <span class="ppl-premeet-title">
                      <UiIcon :name="preMeetError ? 'alert-triangle' : 'sparkles'" :size="14" />
                      <strong>{{ preMeetBrief?.headline || "见面前小抄" }}</strong>
                    </span>
                    <button class="wx-btn sm" @click="preMeetBrief = null; preMeetError = ''">收起</button>
                  </div>
                  <p v-if="preMeetError" class="ppl-premeet-err">{{ preMeetError }}</p>
                  <ul v-else-if="preMeetBrief" class="ppl-premeet-list">
                    <li v-for="(b, bi) in preMeetBrief.bullets" :key="bi">{{ b }}</li>
                  </ul>
                </div>
                <div v-if="peopleDetail.profileCard" class="at-notice" style="flex-direction:column;align-items:flex-start;gap:6px;margin-bottom:12px">
                  <div style="display:flex;align-items:center;gap:8px;width:100%">
                    <UiIcon name="user" :size="14" />
                    <b>对方自填资料卡</b>
                    <span class="at-pill">已用于回复推荐与多人语境</span>
                    <span v-if="selectedPerson.hasFace" class="at-pill">已录自拍</span>
                  </div>
                  <div v-if="peopleDetail.profileCard.preferredCalling || peopleDetail.profileCard.nickname" class="hint" style="margin:0">
                    称呼：{{ peopleDetail.profileCard.preferredCalling || peopleDetail.profileCard.nickname }}
                  </div>
                  <div v-if="peopleDetail.profileCard.bio" class="hint" style="margin:0">简介：{{ peopleDetail.profileCard.bio }}</div>
                  <div v-if="peopleDetail.profileCard.likes?.length" class="hint" style="margin:0">喜好：{{ peopleDetail.profileCard.likes.join("、") }}</div>
                  <div v-if="peopleDetail.profileCard.dislikes?.length" class="hint" style="margin:0">不太聊：{{ peopleDetail.profileCard.dislikes.join("、") }}</div>
                  <div v-if="peopleDetail.profileCard.basicInfo && Object.values(peopleDetail.profileCard.basicInfo).some(Boolean)" class="hint" style="margin:0">
                    基本信息：{{ [peopleDetail.profileCard.basicInfo.city, peopleDetail.profileCard.basicInfo.role, peopleDetail.profileCard.basicInfo.mbti, peopleDetail.profileCard.basicInfo.birthday, peopleDetail.profileCard.basicInfo.note].filter(Boolean).join(" · ") }}
                  </div>
                </div>
                <div class="ppl-kv-block">
                  <span class="ppl-kv-lbl">跟你的关系</span>
                  <div class="ppl-kv-val">
                    <select class="wx-text-in" style="max-width:160px" :value="peopleRelationSet(peopleDetail)" @change="peopleSetRelation(selectedPerson.id, ($event.target as HTMLSelectElement).value)">
                      <option value="">（未设定）</option>
                      <option v-for="k in REL_KINDS" :key="k" :value="k">{{ k }}</option>
                    </select>
                    <span v-if="peopleDetail.relation && peopleDetail.relation.source === 'guess' && !peopleDetail.relation.confirmed" class="people-tag guess">
                      猜的：{{ peopleDetail.relation.kind }}<small v-if="peopleDetail.relation.quote">（凭「{{ peopleDetail.relation.quote }}」）</small>
                      <a href="#" title="猜对了" @click.prevent="peopleSetRelation(selectedPerson.id, peopleDetail.relation.kind)">✓</a>
                      <a href="#" title="猜错了" @click.prevent="peopleSetRelation(selectedPerson.id, null)">×</a>
                    </span>
                  </div>
                </div>

                <div v-if="peopleDetail.links && peopleDetail.links.length" class="ppl-kv-block">
                  <span class="ppl-kv-lbl">跟别人的关系</span>
                  <div class="ppl-kv-val">
                    <span v-for="l in peopleDetail.links" :key="`${l.a}-${l.b}`" class="people-tag" :class="{ guess: !l.confirmed }">
                      {{ l.text }}<small v-if="!l.confirmed">（猜的{{ l.quote ? `，凭「${l.quote}」` : "" }}）</small>
                      <a v-if="!l.confirmed" href="#" title="猜对了" @click.prevent="wsSend({ type: 'person_link', payload: { id: selectedPerson.id, a: l.a, b: l.b, ok: true } })">✓</a>
                      <a href="#" :title="l.confirmed ? '删掉这条' : '猜错了'" @click.prevent="wsSend({ type: 'person_link', payload: { id: selectedPerson.id, a: l.a, b: l.b, ok: false } })">×</a>
                    </span>
                  </div>
                </div>

                <div class="ppl-kv-block">
                  <span class="ppl-kv-lbl">标签</span>
                  <div class="ppl-kv-val">
                    <span v-for="t in peopleDetail.tags" :key="t.tag" class="people-tag" :class="{ guess: t.source === 'guess' }">
                      {{ t.tag }} <small>{{ t.source === 'guess' && t.confirmed ? "已确认" : (PEOPLE_TAG_SRC[t.source] ?? t.source) }}</small>
                      <a v-if="t.source === 'guess' && !t.confirmed" href="#" title="猜对了" @click.prevent="peopleTag(selectedPerson.id, t.tag, true)">✓</a>
                      <a v-if="t.source !== 'wechat_label'" href="#" :title="t.source === 'guess' && !t.confirmed ? '猜错了' : '删掉'" @click.prevent="peopleTag(selectedPerson.id, t.tag, false)">×</a>
                    </span>
                    <input v-model="peopleNewTag" class="wx-text-in" style="max-width:150px" placeholder="+ 加标签，回车" maxlength="20" @keyup.enter="peopleTag(selectedPerson.id, peopleNewTag, true)" />
                  </div>
                </div>

                <div class="ppl-kv-block">
                  <span class="ppl-kv-lbl">平时也叫</span>
                  <div class="ppl-kv-val" style="flex-direction:column;align-items:stretch;gap:8px">
                    <div style="display:flex;flex-wrap:wrap;gap:6px">
                      <template v-if="peopleDetail.callings?.length">
                        <span v-for="c in peopleDetail.callings" :key="c.calling" class="people-tag" :title="c.sharedWith.length ? `与「${c.sharedWith.join('、')}」共用此称呼` : '话里这么叫就认得是他'">
                          {{ c.calling }}<small v-if="c.sceneHint">（{{ c.sceneHint }}）</small><small v-if="c.sharedWith.length"> · 共用</small>
                          <a href="#" title="删掉" @click.prevent="peopleCalled(selectedPerson.id, c.calling, false)">×</a>
                        </span>
                      </template>
                      <template v-else>
                        <span v-for="n in peopleDetail.calledAs" :key="n" class="people-tag">
                          {{ n }} <a href="#" title="删掉" @click.prevent="peopleCalled(selectedPerson.id, n, false)">×</a>
                        </span>
                      </template>
                    </div>
                    <div class="wx-tool-row">
                      <input v-model="peopleNewCalled" class="wx-text-in" style="max-width:170px" placeholder="叫法（如 老王 / 某老师）" maxlength="20" @keyup.enter="peopleCalled(selectedPerson.id, peopleNewCalled, true, peopleNewCalledScene)" />
                      <input v-model="peopleNewCalledScene" class="wx-text-in" style="max-width:180px" placeholder="场景备注（可选，如 某课程）" maxlength="30" @keyup.enter="peopleCalled(selectedPerson.id, peopleNewCalled, true, peopleNewCalledScene)" />
                      <button class="wx-btn sm" @click="peopleCalled(selectedPerson.id, peopleNewCalled, true, peopleNewCalledScene)">添加</button>
                    </div>
                    <small v-if="peopleCalledNote" class="hint" style="margin:0;color:var(--status-warn)">{{ peopleCalledNote }}</small>
                  </div>
                </div>

                <div class="ppl-social-grid">
                  <div v-if="peopleDetail.nicks.length" class="ppl-social-box">
                    <small>群内昵称</small>
                    <div><span v-for="n in peopleDetail.nicks" :key="n.group + n.nick">{{ n.nick }}（{{ n.group }}） </span></div>
                  </div>
                  <div v-if="peopleDetail.circles?.length" class="ppl-social-box">
                    <small>共同群聊</small>
                    <div>{{ peopleDetail.circles.map((c) => `${c.name}（${c.size}人）`).join(" · ") }}</div>
                  </div>
                  <div v-if="peopleDetail.groups.length" class="ppl-social-box">
                    <small>活跃发言群</small>
                    <div>{{ peopleDetail.groups.map((g) => `${g.name} ${g.count}条`).join(" · ") }}</div>
                  </div>
                  <div v-if="peopleDetail.close.length" class="ppl-social-box">
                    <small>互动较密的人</small>
                    <div><span v-for="c in peopleDetail.close" :key="c.id">{{ c.label }}（{{ c.count }}次） </span></div>
                  </div>
                </div>
              </div>

              <!-- Tab 2：朋友圈与照片 -->
              <div v-else-if="peopleDossierTab === 'moments'" class="ppl-tab-body">
                <div class="ppl-sub-bar">
                  <div class="hint" style="margin:0">
                    <template v-if="peopleDetail.moments">
                      近一年 <b>{{ peopleDetail.moments.posts }}</b> 条动态<template v-if="peopleDetail.moments.lastPostAt">（最近 {{ appDate(peopleDetail.moments.lastPostAt) }}）</template>
                      · 互动：你赞 {{ peopleDetail.moments.likesFromYou }} / 评 {{ peopleDetail.moments.commentsFromYou }}，TA赞 {{ peopleDetail.moments.likesToYou }} / 评 {{ peopleDetail.moments.commentsToYou }}
                    </template>
                    <template v-else>暂未索引到 TA 的朋友圈记录。</template>
                  </div>
                  <button class="wx-btn sm" :disabled="!connected || momentSourceStatus?.running" @click="syncMomentSourceIndex">
                    <UiIcon name="refresh" :size="12" /> {{ momentSourceStatus?.running ? "同步中…" : "同步朋友圈" }}
                  </button>
                </div>

                <div v-if="peopleDetail.moments?.card" class="ppl-moment-summary">
                  <div v-if="peopleDetail.moments.card.interests.length"><b>常发主题：</b>{{ peopleDetail.moments.card.interests.map((i) => i.what).join("、") }}</div>
                  <div v-if="peopleDetail.moments.card.places.length"><b>去过的地方：</b>{{ peopleDetail.moments.card.places.join("、") }}</div>
                  <ul v-if="peopleDetail.moments.card.recent.length" class="people-moments" style="margin:6px 0 0">
                    <li v-for="r in peopleDetail.moments.card.recent" :key="(r.postId || r.date) + r.what">
                      <small>{{ r.date }}</small> {{ r.what }}<small v-if="r.quote"> · 原文：{{ r.quote }}</small>
                    </li>
                  </ul>
                </div>

                <!-- 已确认照片墙 -->
                <div v-if="peopleDetail.photoNotes?.length" class="ppl-section-block">
                  <h4 class="ppl-sec-title"><UiIcon name="image" :size="14" /> 已确认标注的照片（{{ peopleDetail.photoNotes.length }}）</h4>
                  <div class="ppl-photo-grid">
                    <article v-for="photo in peopleDetail.photoNotes" :key="photo.id" class="ppl-photo-card">
                      <img :src="momentPhotoUrl(photo.id)" alt="人工确认区域" loading="lazy" />
                      <small>{{ appDateTime(photo.postAt) }} · 第 {{ photo.slot }} 张</small>
                      <div class="ppl-photo-note">{{ photo.note || "无备注" }}</div>
                      <div class="ppl-photo-btns">
                        <button class="wx-btn sm" @click="setMomentPortrait(photo)">设为头像</button>
                        <button class="wx-btn sm danger" @click="removeMomentPhotoLabel(photo.id)">撤回</button>
                      </div>
                    </article>
                  </div>
                </div>

                <!-- 原始动态时间轴 -->
                <div class="ppl-section-block">
                  <h4 class="ppl-sec-title">
                    <UiIcon name="clock" :size="14" />
                    动态时间轴（{{ peopleDetail.moments?.sources ? `最近 ${peopleDetail.moments.sources.timeline.length} 条` : "暂无索引" }}）
                  </h4>
                  <template v-if="peopleDetail.moments?.sources">
                    <p class="hint" style="margin:0 0 10px">
                      已索引 {{ peopleDetail.moments.sources.coverage.sourcePosts }} 条 · 预览 {{ peopleDetail.moments.sources.coverage.cachedImages || 0 }} 张 · AI理解 {{ peopleDetail.moments.sources.coverage.analyzedImages }}/{{ peopleDetail.moments.sources.coverage.imageSlots }} 张。
                    </p>
                    <div class="ppl-timeline">
                      <article v-for="post in peopleDetail.moments.sources.timeline" :key="post.sourceKey" class="ppl-post">
                        <div class="ppl-post-head">
                          <span class="at-mono">{{ appDateTime(post.at) }}</span>
                          <span v-if="post.place">{{ post.place }}</span>
                          <span style="margin-left:auto">{{ post.likes }} 赞</span>
                        </div>
                        <div class="ppl-post-text">{{ post.excerpt || "（无文字）" }}</div>
                        <div v-if="post.media.some(m => m.type === '2')" class="ppl-post-act">
                          <button class="wx-btn sm" :disabled="!connected || momentPreviewState(selectedPerson.id,post.sourceKey)?.phase === 'loading'" @click="loadMomentPictures(selectedPerson.id,post.sourceKey)">
                            <UiIcon name="image" :size="12" /> {{ momentPreviewState(selectedPerson.id,post.sourceKey)?.phase === "loading" ? "加载预览中…" : "加载图片预览" }}
                          </button>
                          <span v-if="momentPreviewState(selectedPerson.id,post.sourceKey)" class="hint" style="margin:0">{{ momentPreviewState(selectedPerson.id,post.sourceKey)?.note }}</span>
                        </div>
                        <div v-if="post.media.length" class="ppl-media-list">
                          <div v-for="media in post.media" :key="media.slot" class="ppl-media-item">
                            <img v-if="media.imageKey" :src="momentImageUrl(media.imageKey)" loading="lazy" alt="朋友圈图片预览" />
                            <div class="ppl-media-meta">
                              <small>第 {{ media.slot }} 项 · <template v-if="media.type !== '2'">非图片</template><template v-else-if="media.state === 'previewed'">预览就绪</template><template v-else-if="media.state !== 'analyzed'">{{ momentImageError(media.error) }}</template><template v-else>画面理解（{{ media.via === "cloud" ? "云端" : "本机" }}）</template></small>
                              <div v-if="media.summary" style="font-size:0.78rem">{{ media.summary }}</div>
                              <details v-if="media.text"><summary style="font-size:0.74rem;cursor:pointer">图上文字</summary><div style="white-space:pre-wrap;font-size:0.74rem">{{ media.text }}</div></details>
                              <button v-if="media.imageKey" class="wx-btn sm" @click="momentPickKey = momentPickKey === media.imageKey ? '' : media.imageKey">标注图里的人</button>
                              <MomentPeoplePicker v-if="media.imageKey && momentPickKey === media.imageKey" :image-key="media.imageKey" :people="peopleData?.cards || []" @changed="refreshMomentPeople" @portrait="setMomentPortrait" />
                            </div>
                          </div>
                        </div>
                        <ul v-if="post.comments.length" class="ppl-post-comments">
                          <li v-for="(c, index) in post.comments" :key="index"><b>{{ c.by }}</b><template v-if="c.replyTo"> 回复 <b>{{ c.replyTo }}</b></template>：{{ c.text }}</li>
                        </ul>
                      </article>
                    </div>
                  </template>
                  <p v-else class="at-empty">暂无朋友圈动态索引，可点击上方「同步朋友圈」。</p>
                </div>
              </div>

              <!-- Tab 3：要点卡与共同记忆 -->
              <div v-else-if="peopleDossierTab === 'memory'" class="ppl-tab-body">
                <div class="ppl-section-block">
                  <div class="ppl-sub-bar">
                    <h4 class="ppl-sec-title"><UiIcon name="file-text" :size="14" /> 聊天要点卡</h4>
                    <button class="wx-btn sm primary" :disabled="peopleCardState === 'making'" @click="peopleMakeCard(selectedPerson.id)">
                      {{ peopleCardState === "making" ? "正在读私聊、出卡…" : peopleChatCard ? "重新出一张" : "生成要点卡" }}
                    </button>
                  </div>
                  <p class="hint" style="margin:4px 0 8px">按你们的关系自动定制栏目（朋友/客户/同学/恋人），只给建议不替你发。</p>
                  <div v-if="peopleCardNote" class="hint" style="color:var(--status-warn)">{{ peopleCardNote }}</div>
                  <div v-if="peopleChatCard" class="chat-card-body">
                    <div class="hint" style="margin:0 0 8px">按「{{ peopleChatCard.kind }}」生成{{ peopleChatCard.byGuess ? "（关系为猜测，可在概览页定准）" : "" }} · {{ peopleWhen(peopleChatCard.madeAt) }}</div>
                    <div v-if="peopleChatCard.rhythm.length"><b>你们俩</b>
                      <ul><li v-for="l in peopleChatCard.rhythm" :key="l">{{ l }}</li></ul>
                    </div>
                    <div v-if="peopleChatCard.topics?.length"><b>常聊关键词</b>
                      <p class="hint" style="margin:4px 0 8px">{{ peopleChatCard.topics.join(" · ") }}</p>
                    </div>
                    <template v-for="s in peopleChatCard.sections" :key="s.key">
                      <div v-if="s.items.length"><b>{{ s.title }}</b>
                        <ul><li v-for="it in s.items" :key="it.text">{{ it.text }} <small v-if="it.quote" class="people-hint">「{{ it.quote }}」</small></li></ul>
                      </div>
                    </template>
                    <div v-if="peopleCardEmpty" class="at-empty">聊天里暂未看出重点。</div>
                  </div>
                  <p v-else-if="peopleCardState !== 'making'" class="at-empty" style="padding:14px 0">还没有要点卡，点击右上角按需生成。</p>
                </div>

                <div class="ppl-section-block">
                  <div class="ppl-sub-bar">
                    <h4 class="ppl-sec-title"><UiIcon name="heart" :size="14" /> 长期共同记忆</h4>
                    <button class="wx-btn sm" :disabled="peopleSharedState === 'digging'" @click="peopleDigShared(selectedPerson.id)">
                      {{ peopleSharedState === "digging" ? "正在深挖…" : "深挖全部私聊" }}
                    </button>
                  </div>
                  <div v-if="peopleSharedNote" class="hint">{{ peopleSharedNote }}</div>
                  <div v-if="peopleShared.length" class="at-list">
                    <div v-for="s in peopleShared" :key="s.id" class="at-row">
                      <div style="flex:1;min-width:0">
                        <span class="people-tag">{{ s.categoryLabel }}</span>
                        <span> {{ s.summary }}</span>
                        <small class="hint" style="margin-left:6px">（{{ s.since }} 起 · {{ s.anchors.join(" / ") }}）</small>
                      </div>
                      <button class="wx-btn sm danger" title="删掉这条" @click="peopleDeleteShared(selectedPerson.id, s.id)">×</button>
                    </div>
                  </div>
                  <p v-else-if="peopleSharedState !== 'digging'" class="at-empty" style="padding:14px 0">还没有记下的长期共同经历。</p>
                </div>
              </div>

              <!-- Tab 4：声音与声纹 -->
              <div v-else class="ppl-tab-body">
                <div v-if="selectedPerson.unclaimedLiveVoice || selectedPerson.status === 'uncertain' || (peopleDetail.liveClips?.length) || (peopleDetail.recentUtterances?.length)" class="people-unclaimed-tip" style="margin:0 0 12px">
                  <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between">
                    <span>
                      <UiIcon name="mic" :size="13" />
                      <template v-if="selectedPerson.unclaimedLiveVoice">电脑实时麦未命名访客：试听原声后可直接改名或「合并…」进熟人。</template>
                      <template v-else-if="selectedPerson.status === 'uncertain'">已暂存为「无法判断」，声纹与原话仍保留。</template>
                      <template v-else>电脑实时麦留存的试听语音与原话：</template>
                    </span>
                    <span style="display:flex;gap:6px">
                      <button v-if="selectedPerson.unclaimedLiveVoice" class="wx-btn sm" @click="peopleSetStatus(selectedPerson.id, 'uncertain')">无法判断</button>
                      <button v-if="selectedPerson.unclaimedLiveVoice" class="wx-btn sm danger" @click="peopleDeleteAsSelf(selectedPerson.id, selectedPerson.label)">这是我本人（删）</button>
                      <button v-if="selectedPerson.status === 'uncertain'" class="wx-btn sm primary" @click="peopleSetStatus(selectedPerson.id, 'active')">恢复待认领</button>
                    </span>
                  </div>
                  <div v-if="peopleDetail.liveClips?.length" style="margin-top:8px;display:flex;flex-direction:column;gap:6px">
                    <div v-for="clip in peopleDetail.liveClips" :key="clip.id" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
                      <audio controls preload="none" :src="liveVoiceClipUrl(clip.id)" style="height:28px;max-width:240px"></audio>
                      <span>「{{ clip.text || "（无转写文本）" }}」</span>
                      <small class="people-hint">{{ (clip.durationMs / 1000).toFixed(1) }}s · {{ appDateTime(clip.capturedAt) }}</small>
                    </div>
                  </div>
                  <div v-if="peopleDetail.recentUtterances?.length" style="margin-top:8px">
                    <small class="people-hint"><b>电脑麦最近听见 TA 说过：</b></small>
                    <ul style="margin:4px 0 0 18px;padding:0">
                      <li v-for="(u, ui) in peopleDetail.recentUtterances" :key="ui" style="font-size:12px">
                        「{{ u.text }}」<small class="people-hint"> · {{ appDateTime(u.heardAt) }}</small>
                      </li>
                    </ul>
                  </div>
                </div>

                <div class="ppl-section-block">
                  <h4 class="ppl-sec-title"><UiIcon name="mic" :size="14" /> 已录入声纹渠道</h4>
                  <p class="hint" style="margin:4px 0 10px">
                    {{ selectedPerson.voice || "还没有录入声纹（发过微信语音，或在「手机 → 声纹点名」中绑定后会自动出现）。" }}
                    <template v-if="selectedPerson.encounterCount"> · 电脑麦听见过 {{ selectedPerson.encounterCount }} 次</template>
                  </p>
                  <div v-if="peopleDetail.voiceprints && (peopleDetail.voiceprints.wechat || peopleDetail.voiceprints.nearfield.length || peopleDetail.voiceprints.phone.length || peopleDetail.voiceprints.live.length)" style="display:flex;flex-wrap:wrap;gap:6px">
                    <span v-if="peopleDetail.voiceprints.wechat" class="people-tag" :title="`建于 ${peopleDetail.voiceprints.wechat.madeAt}`">
                      <UiIcon name="message-circle" :size="11" /> 微信 {{ peopleDetail.voiceprints.wechat.n }} 段
                      <a href="#" title="删掉微信声纹" @click.prevent="peopleDeleteVoiceprint(selectedPerson.id, 'wechat', selectedPerson.id, '微信语音')">×</a>
                    </span>
                    <span v-for="nf in peopleDetail.voiceprints.nearfield" :key="`nf-${nf.id}`" class="people-tag" :title="`${nf.note || nf.source} · ${nf.madeAt}`">
                      <UiIcon name="monitor" :size="11" /> 会议 {{ nf.n }} 段{{ nf.note ? ` · ${nf.note}` : "" }}
                      <a href="#" title="删掉会议声纹" @click.prevent="peopleDeleteVoiceprint(selectedPerson.id, 'nearfield', nf.id, `会议近场(${nf.n}段)`)">×</a>
                    </span>
                    <span v-for="ph in peopleDetail.voiceprints.phone" :key="`ph-${ph.id}`" class="people-tag" :class="{ guess: !ph.centered }" :title="`${ph.note || '手机点名'} · ${ph.madeAt}`">
                      <UiIcon name="smartphone" :size="11" /> 手机 {{ ph.n }} 句{{ ph.note ? ` · ${ph.note}` : "" }}{{ ph.centered ? "" : "（旧版）" }}
                      <a href="#" title="删掉手机声纹" @click.prevent="peopleDeleteVoiceprint(selectedPerson.id, 'phone', ph.id, `手机点名(${ph.n}句)`)">×</a>
                    </span>
                    <span v-for="lv in peopleDetail.voiceprints.live" :key="`lv-${lv.id}`" class="people-tag" :title="`电脑实时麦 · ${lv.capturedAt}`">
                      <UiIcon name="mic" :size="11" /> 电脑麦 #{{ lv.id }}
                      <a href="#" title="删掉电脑麦声纹" @click.prevent="peopleDeleteVoiceprint(selectedPerson.id, 'live', lv.id, `电脑麦#${lv.id}`)">×</a>
                    </span>
                  </div>
                </div>
              </div>
            </template>

            <div v-else class="at-empty" style="padding:56px 20px">
              <UiIcon name="users" :size="24" style="opacity:0.45;margin-bottom:8px" />
              <div>点击左侧任意联系人，在此查看完整人物档案、朋友圈、要点卡与声纹。</div>
            </div>
          </section>
        </div>
      </div>
</template>

<style scoped>
.ppl-premeet-box {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  margin-bottom: 12px;
}

.ppl-premeet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
}

.ppl-premeet-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 0.85rem;
  color: var(--text-primary);
}

.ppl-premeet-err {
  margin: 0;
  font-size: 0.8rem;
  color: var(--status-warn);
}

.ppl-premeet-list {
  margin: 0;
  padding-left: 18px;
  font-size: 0.81rem;
  line-height: 1.55;
  color: var(--text-secondary);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>
