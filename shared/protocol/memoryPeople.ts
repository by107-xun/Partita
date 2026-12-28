import type { RuntimeStatus } from "./coreMessages";
import type { PhoneHealthActivityState, PhoneHealthLightEnv, PhoneHealthMotionHint, PhoneHealthSleep, PhoneHealthStressLevel, ScreenrecStatus } from "./lifeDevices";

export type PhoneJournalKind = "where" | "health" | "steps" | "bluetooth";
export interface PhoneJournalEntry {
  id: string;
  kind: PhoneJournalKind;
  at: number;
  deviceKind?: "phone" | "watch";
  lat?: number;
  lon?: number;
  accuracyM?: number;
  datum?: "wgs84" | "gcj02";
  place?: string;
  speedMps?: number;
  bpm?: number;
  rmssdMs?: number;
  stressScore?: number;
  stressLevel?: PhoneHealthStressLevel;
  wristTempC?: number;
  onWrist?: boolean;
  charging?: boolean;
  activityState?: PhoneHealthActivityState;
  motionHint?: PhoneHealthMotionHint;
  cadenceSpm?: number;
  altitudeDeltaM?: number;
  ambientLux?: number;
  lightEnv?: PhoneHealthLightEnv;
  sleep?: PhoneHealthSleep[];
  stepsDelta?: number;
  stepsSinceMs?: number;
  btNames?: string[];
  btCategories?: string[];
  audioPrivate?: boolean;
}
export type ActivitySegmentKind = "stay" | "motion" | "sleep" | "hr_peak" | "bluetooth" | "wrist" | "note";
export interface ActivityTimelineSegment {
  id: string;
  day: string;
  fromMs: number;
  toMs: number;
  kind: ActivitySegmentKind;
  title: string;
  detail: string;
  source: "phone" | "watch" | "both";
  backfilled?: boolean;
  metrics?: {
    avgBpm?: number;
    maxBpm?: number;
    minBpm?: number;
    steps?: number;
    altitudeDeltaM?: number;
    speedKmh?: number;
    place?: string;
    motionHint?: PhoneHealthMotionHint;
    lightEnv?: PhoneHealthLightEnv;
  };
}
export interface ActivityTimelineView {
  day: string;
  days: string[];
  segments: ActivityTimelineSegment[];
  rawCount: number;
  backfilledCount: number;
  lastSyncAt: number;
  privacyOn: boolean;
}
export interface GetActivityTimelineMsg { type: "get_activity_timeline"; payload?: { day?: string }; }
export interface ClearActivityTimelineMsg { type: "clear_activity_timeline"; payload?: { day?: string }; }
export interface ActivityTimelineMsg { type: "activity_timeline"; payload: ActivityTimelineView; }
export type OwnerMoodTone = "bright" | "steady" | "tired" | "frustrated" | "stressed" | "mixed" | "unknown";
export interface OwnerDayNote { at: number; text: string; }
export interface OwnerDayStateView {
  day: string;
  updatedAt: number;
  summary: string;
  moodRead: string;
  moodTone: OwnerMoodTone;
  personalThreads: string[];
  sceneGuard: string;
  ownerNotes: OwnerDayNote[];
  via: "local" | "cloud" | "fallback";
  privacyOn: boolean;
  refreshing: boolean;
}
export interface GetOwnerDayStateMsg { type: "get_owner_day_state"; }
export interface RefreshOwnerDayStateMsg { type: "refresh_owner_day_state"; }
export interface AddOwnerDayNoteMsg { type: "add_owner_day_note"; payload: { text: string }; }
export interface ClearOwnerDayNotesMsg { type: "clear_owner_day_notes"; }
export interface OwnerDayStateMsg { type: "owner_day_state"; payload: OwnerDayStateView; }
export interface GetRuntimeStatus { type: "get_runtime_status"; }
export interface RuntimeStatusMsg { type: "runtime_status"; payload: RuntimeStatus; }

export interface MemoryFact {
  id: number;
  category: string;
  content: string;
  created_at: string;
  updated_at: string;
}

export interface GetMemory { type: "get_memory"; }
export interface DeleteMemory { type: "delete_memory"; payload: { id: number }; }
export interface AddMemory { type: "add_memory"; payload: { category: string; content: string }; }
export interface EditMemory { type: "edit_memory"; payload: { id: number; category: string; content: string }; }
export interface MemoryList { type: "memory_list"; payload: { facts: MemoryFact[] }; }

export interface PersonView {
  id: number; label: string; namedByOwner: boolean;
  firstHeardAt: string; lastHeardAt: string; encounterCount: number; utterances: number;
  aliases: string[];
}
export interface NameCandidateView { name: string; count: number }
export interface GetNameCandidates { type: "get_name_candidates" }
export interface MeetingOfferItemView {
  at: string;
  why: string;
  mine: boolean;
  unsure: boolean;
  quote: string;
  title: string;
}
export interface MeetingOfferView { id: number; from: string; to: string; source: string; items: MeetingOfferItemView[]; quiet?: boolean;  immediate?: boolean }
export interface GetMeetingOffers { type: "get_meeting_offers" }
export interface MeetingOffersMsg { type: "meeting_offers"; payload: { offers: MeetingOfferView[] } }
export interface EventOfferView { id: string; from: string; ask: string; task: string; why: string; at: string }
export interface GetEventOffers { type: "get_event_offers" }
export interface EventOffersMsg { type: "event_offers"; payload: { items: EventOfferView[] } }
export interface AnswerEventOfferMsg { type: "answer_event_offer"; payload: { id: string; ok: boolean;  alreadyDone?: boolean;  guide?: string } }
export interface AnswerMeetingOfferMsg { type: "answer_meeting_offer"; payload: { id: number; picks: { i: number; title?: string }[] } }
export interface PersonLinkView { id: number; label: string; where: string }
export type PersonStatus = "active" | "uncertain";
export type PersonVisibility = "main" | "background";
export interface LiveVoiceClipView { id: number; text: string; durationMs: number; capturedAt: string }
export interface PersonUtteranceSample { text: string; heardAt: string }
export interface PersonCallingView { calling: string; sceneHint: string; sharedWith: string[] }
export interface AmbiguousNameView { name: string; mode: "multi" | "deferred"; note: string; updatedAt: string }

export interface NameCandidatesMsg { type: "name_candidates"; payload: { groups: NameCandidateView[][]; maybe: NameCandidateView[]; links: PersonLinkView[][]; pairs: { a: PersonLinkView; b: PersonLinkView }[]; ambiguous?: AmbiguousNameView[] } }
export interface AttachNamesMsg { type: "attach_names"; payload: { names: string[]; id: number } }
export interface RejectSameMsg { type: "reject_same"; payload: { a: string; b: string } }
export interface MergeNamesMsg { type: "merge_names"; payload: { names: string[]; label: string } }
export interface IgnoreNamesMsg { type: "ignore_names"; payload: { names: string[] } }
export interface MarkAmbiguousNameMsg { type: "mark_ambiguous_name"; payload: { names: string[]; mode: "multi" | "deferred"; note?: string } }
export interface UnmarkAmbiguousNameMsg { type: "unmark_ambiguous_name"; payload: { name: string } }
export interface CreateOfflinePersonMsg { type: "create_offline_person"; payload: { label: string; calling?: string; sceneHint?: string } }
export interface SetPersonStatusMsg { type: "set_person_status"; payload: { id: number; status: PersonStatus } }
export interface SetPersonVisibilityMsg { type: "set_person_visibility"; payload: { id: number; visibility: PersonVisibility } }
export interface SyncPeopleVisibilityMsg { type: "sync_people_visibility" }
export interface GetPeople { type: "get_people"; }
export interface PeopleListMsg {
  type: "people_list";
  payload: {
    people: PersonView[];
    utterances: number;
    blocked: number;
    privacyOn: boolean;
    cards: PersonCardView[];
    hiddenCards?: PersonCardView[];
    hiddenCount?: number;
    uncertainCount?: number;
    guessMode: "off" | "local" | "cloud";
  };
}
export interface RenamePersonMsg { type: "rename_person"; payload: { id: number; label: string }; }
export interface WipePeopleMsg { type: "wipe_people"; }

export interface PersonTagView { tag: string; source: string; confirmed: boolean }
export interface PersonCardView {
  id: number; label: string;
  labelSource: string;
  tags: PersonTagView[];
  from: string[];
  lastAt: string;
  privateCount: number;
  groupCount: number;
  sameName: boolean;
  where: string;
  relKind: string;
  relGuess: boolean;
  hasCard: boolean;
  voice: string;
  voiceSources?: { live: number; phone: number; wechat: number; nearfield?: number };
  unclaimedLiveVoice?: boolean;
  status?: PersonStatus;
  visibility?: PersonVisibility;
  clipCount?: number;
  encounterCount?: number;
  hasFace: boolean;
  hasAvatar?: boolean;
}
export interface PersonProfileCardView {
  nickname?: string;
  preferredCalling?: string;
  bio?: string;
  likes?: string[];
  dislikes?: string[];
  basicInfo?: {
    city?: string;
    role?: string;
    mbti?: string;
    birthday?: string;
    note?: string;
  };
  modules: string[];
  source: "self_card";
  importedAt: string;
}
export const PROFILE_CARD_VOICE_PROMPTS = [
  "东南西北，春夏秋冬，甲乙丙丁，一二三四五六。",
  "零一二三四，五六七八九，九八七六五，四三二一零。",
  "三七零五，八二九六，四一零八，九五二七。",
] as const;

export interface OwnerProfileCardView {
  nickname: string;
  preferredCalling: string;
  bio: string;
  likes: string[];
  dislikes: string[];
  basicInfo: {
    city?: string;
    role?: string;
    mbti?: string;
    birthday?: string;
    note?: string;
  };
  shareFlags: {
    info: boolean;
    avatar: boolean;
    face: boolean;
    voiceprint: boolean;
  };
  hasAvatar: boolean;
  hasFace: boolean;
  hasVoiceprint: boolean;
  voiceprintSource: "card" | "owner" | "none";
  updatedAt: string;
}
export interface ProfileCardShareView {
  token: string;
  expiresAt: number;
  shareUrl: string;
  inlineCode?: string;
  isEmpty: boolean;
  modules: string[];
  moduleLabels: string[];
  displayModules: string[];
}
export interface ProfileCardPreviewView {
  ok: boolean;
  empty: boolean;
  message: string;
  modules: string[];
  moduleLabels: string[];
  preview?: {
    nickname: string;
    preferredCalling: string;
    bio: string;
    likes: string[];
    dislikes: string[];
    basicInfo: { city?: string; role?: string; mbti?: string; birthday?: string; note?: string };
    hasAvatar: boolean;
    hasFace: boolean;
    voiceprintCount: number;
    avatarDataUrl?: string;
    faceDataUrl?: string;
  };
  suggestedMatches?: { id: number; label: string; reason: string }[];
}
export interface ProfileCardImportResultView {
  ok: boolean;
  empty: boolean;
  message: string;
  personId?: number;
  personLabel?: string;
  created?: boolean;
  modules: string[];
  moduleLabels: string[];
}
export interface PersonVoiceprintsView {
  wechat: { n: number; madeAt: string } | null;
  nearfield: { id: number; n: number; source: string; note: string; madeAt: string }[];
  phone: { id: number; n: number; centered: boolean; note: string; madeAt: string }[];
  live: { id: number; quality: number; capturedAt: string }[];
}
export interface PersonDetailView extends PersonCardView {
  voiceprints?: PersonVoiceprintsView;
  liveClips?: LiveVoiceClipView[];
  recentUtterances?: PersonUtteranceSample[];
  profileCard?: PersonProfileCardView | null;
  photoNotes?: MomentPersonLabel[];
  wechatIds: string[];
  nicks: { group: string; nick: string }[];
  groups: { id: string; name: string; count: number; lastAt: string }[];
  circles?: { name: string; size: number }[];
  close: { id: number; label: string; count: number }[];
  toOwner: number;
  calledAs: string[];
  callings?: PersonCallingView[];
  relation?: { kind: string; source: "owner" | "guess"; confirmed: boolean; quote: string } | null;
  links?: { id: number; label: string; text: string; quote: string; confirmed: boolean; a: number; b: number }[];
  moments?: {
    posts: number; lastPostAt: string | null; madeAt: string | null;
    likesFromYou: number; commentsFromYou: number; likesToYou: number; commentsToYou: number;
    card: { recent: { date: string; what: string; postId?: string; quote?: string }[]; interests: { what: string; dates: string[]; evidence?: { postId: string; quote: string }[] }[]; places: string[] } | null;
    sources?: {
      coverage: { sourcePosts: number; imageSlots: number; analyzedImages: number; cachedImages?: number; lastSyncedAt: string | null };
      timeline: { sourceKey: string; postId: string; at: string; excerpt: string; place: string; media: { id: string; slot: number; type: string; state: "not_analyzed" | "previewed" | "analyzed" | "failed"; imageKey?: string; summary?: string; text?: string; via?: string; error?: string }[];
        likes: number; comments: { by: string; text: string; at: string | null; replyTo: string | null }[]; moreComments: number }[];
    };
  } | null;
}
export interface GetPersonDetailMsg { type: "get_person_detail"; payload: { id: number } }
export interface MomentSourcesStatus {
  phase: "idle" | "syncing" | "ready" | "error" | "blocked";
  running: boolean; lastSyncedAt: string | null; posts: number; people: number; note: string;
}
export interface GetMomentSourcesMsg { type: "get_moment_sources" }
export interface SyncMomentSourcesMsg { type: "sync_moment_sources" }
export interface MomentSourcesStatusMsg { type: "moment_sources_status"; payload: MomentSourcesStatus }
export interface LoadMomentPreviewsMsg {type:"load_moment_previews";payload:{personId:number;sourceKey:string}}
export interface MomentPreviewStatus {
  personId:number;sourceKey:string;phase:"loading"|"ready"|"partial"|"error";
  attempted:number;cached:number;failed:number;skipped:number;note:string;
}
export interface MomentPreviewStatusMsg {type:"moment_preview_status";payload:MomentPreviewStatus}
export interface MomentRegion { x: number; y: number; w: number; h: number }
export interface MomentPersonLabel {
  id: string; personId: number; label: string; imageKey: string; imageSha256: string; region: MomentRegion;
  postId: string; slot: number; postAt: string; note: string; confirmedAt: string;
}
export interface MomentPeopleView {
  imageKey: string; imageSha256: string; candidates: MomentRegion[]; detector: "ready" | "unavailable";
  labels: MomentPersonLabel[];
}
export type MomentPeopleEdit = { action: "save"; imageKey: string; imageSha256: string; personId: number; region: MomentRegion; note: string }
  | { action: "remove"; id: string };
export interface ClearPersonFaceMsg { type: "clear_person_face"; payload: { id: number } }
export interface ClearPersonAvatarMsg { type: "clear_person_avatar"; payload: { id: number } }
export interface GetMyProfileCardMsg { type: "get_my_profile_card" }
export interface SaveMyProfileCardMsg {
  type: "save_my_profile_card";
  payload: {
    nickname?: string;
    preferredCalling?: string;
    bio?: string;
    likes?: string[];
    dislikes?: string[];
    basicInfo?: { city?: string; role?: string; mbti?: string; birthday?: string; note?: string };
    shareFlags?: { info?: boolean; avatar?: boolean; face?: boolean; voiceprint?: boolean };
  };
}
export interface ClearMyProfileCardMediaMsg { type: "clear_my_profile_card_media"; payload: { kind: "avatar" | "face" | "voiceprint" } }
export interface PublishMyProfileCardMsg { type: "publish_my_profile_card" }
export interface PreviewProfileCardMsg { type: "preview_profile_card"; payload: { raw: string } }
export interface ImportProfileCardMsg { type: "import_profile_card"; payload: { raw: string; targetPersonId?: number; label?: string } }
export interface MyProfileCardStateMsg { type: "my_profile_card_state"; payload: { card: OwnerProfileCardView; note?: string } }
export interface MyProfileCardPublishedMsg { type: "my_profile_card_published"; payload: ProfileCardShareView }
export interface ProfileCardPreviewMsg { type: "profile_card_preview"; payload: ProfileCardPreviewView }
export interface ProfileCardImportResultMsg { type: "profile_card_import_result"; payload: ProfileCardImportResultView }
export const REL_KINDS = ["客户", "合作方", "上级/导师", "同事", "同学/同门", "朋友", "家人", "暧昧", "恋人", "其他"] as const;
export interface ChatCardView {
  kind: string;
  byGuess: boolean;
  madeAt: string;
  rhythm: string[];
  topics?: string[];
  sections: { key: string; title: string; items: { text: string; quote?: string }[] }[];
}
export interface GetChatCardMsg { type: "get_chat_card"; payload: { id: number; refresh?: boolean } }
export interface ChatCardMsg { type: "chat_card"; payload: { id: number; status: "ready" | "making" | "none" | "private" | "no_chat" | "too_few" | "error"; card?: ChatCardView; note?: string } }
export interface SharedMemoryView { id: number; category: string; categoryLabel: string; summary: string; anchors: string[];  since: string }
export interface GetSharedMemoriesMsg { type: "get_shared_memories"; payload: { id: number } }
export interface DigSharedMemoriesMsg { type: "dig_shared_memories"; payload: { id: number } }
export interface DeleteSharedMemoryMsg { type: "delete_shared_memory"; payload: { id: number; memId: number } }
export interface SharedMemoriesMsg { type: "shared_memories"; payload: { id: number; status: "ready" | "digging" | "busy" | "private" | "no_chat" | "too_few" | "error"; items: SharedMemoryView[]; progress?: { done: number; total: number }; added?: number; merged?: number; note?: string } }
export interface PersonLinkMsg { type: "person_link"; payload: { id: number; a: number; b: number; ok: boolean } }
export interface SetPersonRelationMsg { type: "set_person_relation"; payload: { id: number; kind: string | null } }
export interface PersonDetailMsg { type: "person_detail"; payload: { id: number; detail: PersonDetailView | null; note?: string } }
export interface PersonCalledMsg { type: "person_called"; payload: { id: number; name: string; add: boolean; sceneHint?: string } }
export interface WhereFixMsg { type: "where_fix"; payload: { lat: number; lon: number; accuracyM?: number; datum?: "wgs84" | "gcj02"; atMs?: number } }

export interface OwnerAliasView { alias: string; strict: boolean; auto: boolean }
export interface GetOwnerAliases { type: "get_owner_aliases" }
export interface SetOwnerAliasesMsg { type: "set_owner_aliases"; payload: { aliases?: { alias: string; strict?: boolean }[]; petCallName?: string } }
export interface OwnerAliasesMsg { type: "owner_aliases"; payload: { aliases: OwnerAliasView[]; petCallName?: string } }
export interface ObservedVersionView { version: number; operation: string; statement: string; status: string; confidence: number | null; reason: string; at: string }
export interface ObservedItemView {
  id: string;
  channel: string;
  channelLabel: string;
  statement: string;
  confidence: number;
  status: string;
  sourceLabel: string;
  doing: string;
  at: string;
  related: boolean;
  history: ObservedVersionView[];
}
export interface GetObserved { type: "get_observed" }
export interface ProactiveReactionView {
  at: string; said: string; activity: string; focus: number;
  topic?: string;
  outcome: "pending" | "replied" | "annoyed" | "ignored";
  reply?: string;
}
export interface GetProactiveReactions { type: "get_proactive_reactions" }
export interface ProactiveReactionsMsg { type: "proactive_reactions"; payload: { items: ProactiveReactionView[] } }
export interface OwnerGoalView {
  id: string; statement: string;
  source: "猜的" | "待办" | "连着几天在做";
  evidence: string; confidence: number;
  firstSeen: string; lastSeen: string; dueAt?: string;
}
export interface GetOwnerGoals { type: "get_owner_goals" }
export interface DismissOwnerGoalMsg { type: "dismiss_owner_goal"; payload: { id: string } }
export interface PetGoalView { id: string; statement: string; source: "答应他的" | "好奇的"; evidence: string; at: string }
export interface ClosePetGoalMsg { type: "close_pet_goal"; payload: { id: string; how: "done" | "dropped" } }
export interface OwnerGoalsMsg { type: "owner_goals"; payload: { items: OwnerGoalView[]; pet?: PetGoalView[] } }
export interface ObservedListMsg { type: "observed_list"; payload: { items: ObservedItemView[] } }
export interface ReviseObservedMsg { type: "revise_observed"; payload: { id: string; action: "wrong" | "delete" } }
export interface AsrFix { wrong: string; right: string }
export interface GetAsrFixes { type: "get_asr_fixes" }
export interface SetAsrFixesMsg { type: "set_asr_fixes"; payload: { fixes: AsrFix[] } }
export interface AsrFixesMsg { type: "asr_fixes"; payload: { fixes: AsrFix[] } }
export interface ScreenrecStatusMsg { type: "screenrec_status"; payload: ScreenrecStatus & { error?: string } }
export interface ScreenrecCaptureMsg { type: "screenrec_capture"; payload: { on: boolean } }
export interface DeleteRecordingMsg { type: "delete_recording"; payload: { id: string } }

export interface MemoryEpisode {
  id: number;
  type: string;
  content: string;
  entities: string;
  emotion: string;
  importance: number;
  created_at: string;
  happened_at: string;
  time_note: string;
  last_seen: string;
  kind: string;
  self_gist: string;
}

export interface GetEpisodes { type: "get_episodes"; }
export interface DeleteEpisode { type: "delete_episode"; payload: { id: number }; }
export interface ReflectNow { type: "reflect_now"; }
export interface PlayingState { type: "playing_state"; payload: { on: boolean }; }
export interface EpisodeList { type: "episode_list"; payload: { episodes: MemoryEpisode[] }; }

export interface GetStarField { type: "get_star_field"; }
export interface StarFieldStar {
  id: number;
  kind: string;
  importance: number;
  created_at: string;
  emotion?: string;
  valence?: number;
  type?: string;
  entities?: string[];
  snippet?: string;
}
export interface StarFieldMsg { type: "star_field"; payload: { total: number; stars: StarFieldStar[] }; }
export interface GetEpisodeBrief { type: "get_episode_brief"; payload: { id: number }; }
export interface EpisodeBriefMsg { type: "episode_brief"; payload: { episode: MemoryEpisode | null }; }
export interface GetRelatedStars { type: "get_related_stars"; payload: { id: number }; }
export interface RelatedStarsMsg { type: "related_stars"; payload: { id: number; related: { id: number; shared: string }[] }; }

export type MemoryRuleScope = "long" | "short";
export interface MemoryRule {
  id: number;
  topic: string;
  content: string;
  source: string;
  scope?: MemoryRuleScope;
  expires_at?: string;
  created_at: string;
  updated_at: string;
  last_used: string;
}
export interface GetRules { type: "get_rules"; }
export interface AddRule { type: "add_rule"; payload: { topic: string; content: string; source?: string; scope?: MemoryRuleScope }; }
export interface EditRule { type: "edit_rule"; payload: { id: number; topic: string; content: string; source?: string; scope?: MemoryRuleScope }; }
export interface DeleteRule { type: "delete_rule"; payload: { id: number }; }
export interface RuleList { type: "rule_list"; payload: { rules: MemoryRule[] }; }
