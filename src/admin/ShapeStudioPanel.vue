<script setup lang="ts">

import { defineAsyncComponent, onMounted, ref, watch } from "vue";
import type { ServerToClient } from "../../shared/protocol";
import { SPRITE_PACK_TIERS } from "../../shared/embodiment/SpritePrompts";
import { avatarSettings, pushCurrent } from "../avatarSettings";
import { avatarKindOf } from "../avatarKind";
import { POSTURE_PARAMS, SWAY_SOURCE_PROCEDURAL } from "../avatarTuning";
import UiIcon from "../components/UiIcon.vue";
import { useSpriteMaker } from "./useSpriteMaker";
import { useShapeStudio } from "./useShapeStudio";
import { useShapeMotionWorkshop } from "./useShapeMotionWorkshop";

const Live2DStage = defineAsyncComponent(() => import("../Live2DStage.vue"));
const J4Stage = defineAsyncComponent(() => import("../J4Stage.vue"));
const IkiStage = defineAsyncComponent(() => import("../IkiStage.vue"));
const ThreeStage = defineAsyncComponent(() => import("../ThreeStage.vue"));
const MmdStage = defineAsyncComponent(() => import("../MmdStage.vue"));
const SpriteStage = defineAsyncComponent(() => import("../SpriteStage.vue"));

const props = defineProps<{ connected: boolean; active: boolean }>();
const emit = defineEmits<{ send: [msg: unknown] }>();
function wsSend(msg: unknown) { emit("send", msg); }

const {
  spriteSlotGroups,
  spriteName,
  spriteFiles,
  spritePreviews,
  spritePreviewIsVideo,
  spriteExtraVariants,
  spriteCustomActions,
  customActionDraftLabel,
  spriteFilledCount,
  spriteCanImportExisting,
  spriteCharacter,
  promptOpen,
  promptCapability,
  promptAnimatedSubmode,
  promptPackTier,
  copiedKey,
  masterPromptSlotCount,
  masterSpritePromptText,
  spritePrompts,
  copyPrompt,
  addCustomSpriteActionSlot,
  removeCustomSpriteActionSlot,
  onCustomSpriteActionFile,
  dropHint,
  spriteBatchInput,
  chooseSpriteBatch,
  onSpriteBatchPicked,
  onSpriteDrop,
  spriteBusy,
  spriteStatus,
  keyedCount,
  onSpriteFile,
  importSprite,
  videoGenOpen,
  videoGenProvider,
  videoGenBaseUrl,
  videoGenStatusUrl,
  videoGenModel,
  videoGenChromaMode,
  videoGenApiKey,
  videoGenHasKey,
  videoGenKeyPreview,
  videoGenTargetRel,
  videoGenSlotKey,
  videoGenAsVariant,
  videoGenPrompt,
  videoGenBusy,
  videoGenStatus,
  importedSpriteAvatars,
  loadVideoGenConfigUi,
  saveVideoGenConfigUi,
  runVideoGenAutoSlot,
} = useSpriteMaker();

const {
  tunableAvatarOpts,
  previewUrl,
  isPreviewLive2D,
  isPreviewIki,
  isPreviewJ4,
  isPreviewThree,
  isPreviewPmx,
  isPreviewSprite,
  previewHasBody,
  previewIkiBust,
  previewIkiSpeaking,
  previewIkiPoke,
  previewIkiIdleAct,
  triggerPreviewIkiAction,
  previewSpriteBust,
  previewSpriteSpeaking,
  previewSpriteTap,
  previewSpritePoke,
  previewSpriteCursor,
  previewSpriteManualState,
  previewSpriteSlotTab,
  previewSpriteSyncPet,
  previewSpriteHoldPet,
  previewSpriteSlotList,
  filteredPreviewSpriteSlots,
  onPreviewSpriteCapabilities,
  triggerPreviewSpriteSlot,
  clearPreviewSpriteSlot,
  onPreviewStageMove,
  onPreviewStageLeave,
  triggerPreviewSpriteTap,
  previewBox,
  importInput,
  ikiInput,
  importBusy,
  importStatus,
  chooseImportFolder,
  chooseIkiFile,
  onIkiFile,
  onImportFolder,
  threeInput,
  threeName,
  threeFile,
  threeBusy,
  threeStatus,
  chooseThreeFile,
  onThreeFile,
  pmxFile,
  pmxName,
  pmxBusy,
  pmxStatus,
  pmxInput,
  choosePmx,
  onPmxPicked,
  importPmx,
  importThree,
  shapeMode,
  shapeLibOpen,
  shapeLibTab,
  openSpriteMaker,
  swayCfg,
  saveSwayCfg,
  resetSwayCfg,
  frameCfg,
  saveFrameCfg,
  resetFrameCfg,
  cardCfg,
  cardBoxStyle,
  previewFullH,
  topReservePx,
  botReservePx,
  onCardWInput,
  onCardHInput,
  cardRzDown,
  cardRzMove,
  cardRzUp,
  saveCardCfg,
  resetCardCfg,
  threeCfg,
  resetThreeCfg,
  saveThreePanel,
  POSTURE_EMOS,
  POSTURE_LABELS,
  postureCfg,
  postureEmotion,
  FACE_TEST_EMOS,
  faceMouth,
  faceEnergy,
  faceMood,
  faceIntensity,
  faceState,
  bodyFitHint,
  faceMorphs,
  faceScanStatus,
  scanFaceMorphs,
  faceEmotionMorphs,
  addFaceEmotionMorph,
  removeFaceEmotionMorph,
  faceMorphLabel,
  previewFaceEmotion,
  setTestEmotion,
  previewFaceMap,
  faceEmotionSupported,
  faceEmotionTitle,
  postureVal,
  setPostureVal,
  resetPostureEmotion,
  savePostureCfg,
  resetPostureCfg,
  stageRef,
  listsReady,
  hideParts,
  partList,
  partSearch,
  flashPartId,
  filteredParts,
  togglePartHidden,
  saveHide,
  resetHide,
  motionList,
  swaySourceOptions,
  excludeM,
  toggleExcludeM,
  previewMotion,
  previewSwaySource,
  saveMotions,
  resetMotions,
  exprList,
  emoMap,
  emotionTagRows,
  newEmotionTag,
  emotionCopyTarget,
  selectedEmotion,
  quickBindName,
  emotionTestStatus,
  otherAvatarOpts,
  emotionDisplay,
  commitEmotionRows,
  addEmotionTag,
  removeEmotionTag,
  applyEmotionTagsToTarget,
  emotionOptions,
  selectEmotionRow,
  onEmoSelect,
  previewExpr,
  saveEmoMap,
  resetEmoMap,
  ASSET_KINDS,
  INTENSITY_LAYERS,
  assetRows,
  resourceHealth,
  previewAvatarMap,
  emotionBinding,
  filteredAssetRows,
  quickBindOptions,
  onAssetKindSelect,
  setAssetPair,
  setAssetEmotion,
  setAssetIntensity,
  setAssetTriggers,
  quickBindEmotionAsset,
  previewAsset,
  testSelectedEmotion,
  saveAssetMapCfg,
  resetAssetMapCfg,
  capabilityView,
  SEMANTIC_LABELS,
  boundBySemantic,
  bindingStatusBySemantic,
  bindableClips,
  accentMorphs,
  effectiveResource,
  facesFor,
  addFaceToAction,
  removeFaceFromAction,
  previewTakeoverRenderer,
  previewGestureMode,
  takeoverOn,
  strandedBindingCount,
  takeoverBlockedBy,
  setTakeover,
  clipLabel,
  bindSemantic,
  autoBindablePreview,
  showAutoBindPlan,
  semanticLabel,
  autoBindByName,
  previewSemantic,
  bindingStatus,
  reportPreviewCapabilities,
  transformEnabled,
  motionNames,
  tfDraftEnter,
  tfDraftExit,
  tfDraftTriggers,
  applyTransform,
  removeTransform,
  previewTransformEnter,
  previewTransformExit,
  requestCapabilityView,
  loadModelLists,
  sendPreviewAvatarAssets,
  handleStudioMessage,
} = useShapeStudio({
  isConnected: () => props.connected,
  isActive: () => props.active,
  wsSend,
});

const {
  motionCatalog,
  motionFiles,
  motionScope,
  motionBusy,
  motionStatus,
  motionInput,
  chooseMotionFiles,
  onMotionFilesPicked,
  live2dMotions,
  videoMotionInput,
  videoMotionFile,
  videoMotionName,
  videoMotionStart,
  videoMotionDuration,
  videoMotionSemantic,
  videoMotionBackend,
  videoMotionWantVrma,
  videoMotionWantVmd,
  videoMotionWantLive2d,
  videoMotionBusy,
  videoMotionStatus,
  motionHwPreflight,
  motionHwBusy,
  refreshMotionHwPreflight,
  clearOllamaVramForMotion,
  chooseVideoMotionFile,
  onVideoMotionPicked,
  refreshLive2dMotions,
  extractMotionFromVideo,
  previewLive2dExternalMotion,
  deleteLive2dMotionItem,
  motionLearnState,
  motionLearnBusy,
  motionLearnMsg,
  updateMotionLearnPref,
  scanRanaMotionIdeas,
  actOnMotionIdea,
  genPrompt,
  genCount,
  genBusy,
  genStatus,
  genPending,
  generateMotions,
  refreshMotionCatalog,
  importMotions,
  clipDisplayName,
  motionFitOf,
  motionScopeLabel,
  scopeBusy,
  setMotionScope,
  makeAllMotionsGlobal,
  modelScopedCount,
  importedList,
  deleteMotion,
  avatarBusy,
  renamingRel,
  renamingName,
  startRename,
  commitRename,
  deleteAvatar,
  fbxMotionInput,
  fbxMotionFile,
  fbxMotionBusy,
  fbxMotionStatus,
  chooseFbxMotion,
  onFbxMotionFile,
  importFbxMotion,
  onMotionSpec,
} = useShapeMotionWorkshop({
  previewUrl,
  isPreviewPmx,
  stageRef,
  bindableClips,
  requestCapabilityView,
  spriteCharacter,
  isConnected: () => props.connected,
  wsSend,
});

function onActivated() {
  loadModelLists();
  requestCapabilityView();
  void refreshMotionCatalog();
  sendPreviewAvatarAssets();
}

function handleMessage(msg: ServerToClient) {
  handleStudioMessage(msg);
  if (msg.type === "motion_spec") {
    void onMotionSpec(msg.payload);
  } else if (msg.type === "motion_library_changed") {
    void refreshMotionCatalog();
    void stageRef.value?.reloadMotions?.();
    requestCapabilityView();
  }
}

onMounted(() => {
  if (props.active) onActivated();
});

watch(() => props.connected, (ok) => {
  if (ok && props.active) onActivated();
});

defineExpose({ handleMessage, onActivated });
const j4States = ["待机", "倾听", "思考", "回答"] as const;
const j4State = ref<typeof j4States[number]>("待机");
const j4Bust = ref(false);
const j4Poke = ref(0);
watch(previewUrl, () => { j4State.value = "待机"; j4Bust.value = false; });
</script>

<template>

      <div class="at-page shape-page" v-if="props.active">
        <header class="at-page-head">
          <div class="at-page-title-group">
            
            <h2 class="at-page-title">
              <span class="at-ic-badge accent"><UiIcon name="sliders" :size="16" /></span>
              形象调参
            </h2>
            <p class="at-page-sub">
              左侧调参、右侧真预览实时变；点「存入本模型」后桌面桌宠立即同步套用。
            </p>
          </div>
          <div class="at-page-actions">
            <select class="avatar-sel" v-model="previewUrl" aria-label="选择要调参的形象">
              <option v-for="o in tunableAvatarOpts" :key="o.url" :value="o.url">{{ o.label }}</option>
            </select>
            <button type="button" class="wx-btn sm primary" :disabled="!connected || avatarSettings.current === previewUrl" @click="pushCurrent(previewUrl)">
              {{ avatarSettings.current === previewUrl ? '当前桌宠' : '设为桌宠' }}
            </button>
            <input ref="importInput" class="import-file" type="file" webkitdirectory multiple @change="onImportFolder" />
            <input ref="ikiInput" class="import-file" type="file" accept=".iki,.iki.json,application/json" @change="onIkiFile" />
            <button class="wx-btn sm" :disabled="importBusy" @click="chooseImportFolder">
              <UiIcon name="upload" :size="13" /> {{ importBusy ? '导入中…' : '导入 Live2D' }}
            </button>
            <button class="wx-btn sm" :disabled="importBusy" @click="chooseIkiFile" title="选择单文件 .iki 开源 2D 骨骼形象，一键导入并切换">
              <UiIcon name="upload" :size="13" /> 导入 .iki
            </button>
            <button class="wx-btn sm" :class="{ active: shapeLibOpen }" @click="shapeLibOpen = !shapeLibOpen">
              <UiIcon name="folder" :size="13" /> 形象库与导入
              <span class="at-seg-count">{{ importedList.length }}</span>
            </button>
          </div>
        </header>

        <p v-if="importStatus" class="import-status">{{ importStatus }}</p>

        <section v-if="shapeLibOpen" class="at-card shape-lib-card">
          <div class="at-card-head" style="margin-bottom:12px">
            <nav class="at-seg" role="tablist">
              <button type="button" class="at-seg-btn" :class="{ on: shapeLibTab === 'manage' }" @click="shapeLibTab = 'manage'">
                已导入管理 <span class="at-seg-count">{{ importedList.length }}</span>
              </button>
              <button type="button" class="at-seg-btn" :class="{ on: shapeLibTab === 'three' }" @click="shapeLibTab = 'three'">
                导入 3D · MMD
              </button>
              <button type="button" class="at-seg-btn" :class="{ on: shapeLibTab === 'sprite' }" @click="shapeLibTab = 'sprite'">
                制作 2D 差分立绘
              </button>
            </nav>
            <button class="wx-btn sm" @click="shapeLibOpen = false">收起</button>
          </div>

          <div v-if="shapeLibTab === 'manage'">
            <p class="knob-hint" style="margin-top:0;margin-bottom:10px">
              点名字可直接改显示名（回车或失焦保存），磁盘文件不动；删除会从磁盘移除模型文件，动作素材库不受影响。内置形象随程序走、不可删除。
            </p>
            <p v-if="!importedList.length" class="at-empty" style="padding:14px 0">还没有导入过外部形象。</p>
            <table v-else class="motion-table">
              <tbody>
                <tr v-for="it in importedList" :key="it.rel">
                  <td>
                    <input class="avatar-rename" title="点这里改名"
                           :value="renamingRel === it.rel ? renamingName : it.label"
                           @focus="startRename(it)"
                           @input="renamingName = ($event.target as HTMLInputElement).value"
                           @blur="commitRename(it)"
                           @keyup.enter="($event.target as HTMLInputElement).blur()" />
                    <div class="avatar-rel" :title="it.rel">{{ it.rel }}</div>
                  </td>
                  <td class="motion-fmt">{{ avatarKindOf(it.rel) }}</td>
                  <td><button class="wx-btn sm danger" :disabled="avatarBusy === it.rel" @click="deleteAvatar(it)">删除</button></td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-else-if="shapeLibTab === 'three'" class="shape-lib-stack">
            <div class="shape-import-box">
              <div class="shape-import-title">VRM / GLB 单文件模型</div>
              <p class="knob-hint" style="margin:2px 0 8px">VRM 自动接入标准表情、眨眼、口型和基础待机；普通 GLB 自动取景并支持程序悠摆。</p>
              <div class="three-import-row">
                <input class="sprite-name" v-model="threeName" placeholder="形象名称（可留空）" />
                <input ref="threeInput" class="import-file" type="file" accept=".vrm,.glb,model/gltf-binary" @change="onThreeFile" />
                <button class="kb ghost three-file-button" :title="threeFile?.name || '选择 VRM / GLB'" @click="chooseThreeFile">{{ threeFile ? threeFile.name : '选择 VRM / GLB' }}</button>
                <button class="kb primary" :disabled="threeBusy || !threeFile" @click="importThree">{{ threeBusy ? '导入中…' : '导入并切换' }}</button>
              </div>
              <p v-if="threeStatus" class="import-status three-status">{{ threeStatus }}</p>
            </div>

            <div class="shape-import-box">
              <div class="shape-import-title">MMD（.pmx 压缩包）</div>
              <p class="knob-hint" style="margin:2px 0 8px">直接上传 zip / rar / 7z，无需手动解压；贴图目录、中日文件名和裙摆头发刚体物理均由后端自动处理。</p>
              <div class="three-import-row">
                <input class="sprite-name" v-model="pmxName" placeholder="形象名称（可留空）" />
                <input ref="pmxInput" class="import-file" type="file" accept=".zip,.rar,.7z" @change="onPmxPicked" />
                <button class="kb ghost three-file-button" :title="pmxFile?.name || '选择 MMD 压缩包'" @click="choosePmx">{{ pmxFile ? pmxFile.name : '选择 MMD 压缩包' }}</button>
                <button class="kb primary" :disabled="pmxBusy || !pmxFile" @click="importPmx">{{ pmxBusy ? '解压中…' : '导入并切换' }}</button>
              </div>
              <p v-if="pmxStatus" class="import-status three-status">{{ pmxStatus }}</p>
            </div>

            <div class="shape-import-box">
              <div class="shape-import-title">Mixamo FBX 动作扫描（可选）</div>
              <div class="three-import-row motion-import-row">
                <input ref="fbxMotionInput" class="import-file" type="file" accept=".fbx,application/octet-stream" @change="onFbxMotionFile" />
                <button class="kb ghost three-file-button" :title="fbxMotionFile?.name || '选择 Mixamo FBX'" @click="chooseFbxMotion">{{ fbxMotionFile ? fbxMotionFile.name : '选择 FBX 动作' }}</button>
                <button class="kb primary" :disabled="fbxMotionBusy || !fbxMotionFile" @click="importFbxMotion">{{ fbxMotionBusy ? '扫描中…' : '导入并扫描' }}</button>
              </div>
              <p v-if="fbxMotionStatus" class="import-status three-status">{{ fbxMotionStatus }}</p>
            </div>
          </div>

          <div v-else>
            <p class="knob-hint" style="margin-top:0">
              支持静态图、透明动图（GIF / WebP）、短视频（MP4 / WebM）或 AI 打包好的 <b>.zip</b>，导入时自动去背并转动态；同名再次上传可增量补动作。
            </p>
            <div class="pk">
              <button type="button" class="pk-toggle" @click="promptOpen = !promptOpen">
                {{ promptOpen ? '▾' : '▸' }} 没有素材？用 AI 一键生成整套（静态图 / 动态图）
              </button>
              <div v-if="promptOpen" class="pk-body">
                <div class="pk-row-ctrl">
                  <span class="pk-ctrl-label">生成类型</span>
                  <div class="at-seg">
                    <button type="button" class="at-seg-btn" :class="{ on: promptCapability === 'static' }" @click="promptCapability = 'static'">静态图</button>
                    <button type="button" class="at-seg-btn" :class="{ on: promptCapability === 'animated' }" @click="promptCapability = 'animated'">动态图</button>
                  </div>
                </div>

                <div v-if="promptCapability === 'animated'" class="pk-row-ctrl">
                  <span class="pk-ctrl-label">动态方式</span>
                  <div class="at-seg">
                    <button type="button" class="at-seg-btn" :class="{ on: promptAnimatedSubmode === 'direct_gif' }" @click="promptAnimatedSubmode = 'direct_gif'">AI 直接出动态图（适合 GPT 等）</button>
                    <button type="button" class="at-seg-btn" :class="{ on: promptAnimatedSubmode === 'video_i2v' }" @click="promptAnimatedSubmode = 'video_i2v'">先出视频再转透明动图（适合可灵 / 即梦等）</button>
                  </div>
                </div>

                <div class="pk-row-ctrl">
                  <span class="pk-ctrl-label">打包套数</span>
                  <div class="at-seg">
                    <button
                      v-for="t in SPRITE_PACK_TIERS"
                      :key="t.id"
                      type="button"
                      class="at-seg-btn"
                      :class="{ on: promptPackTier === t.id }"
                      @click="promptPackTier = t.id"
                    >
                      {{ t.label }}<small v-if="t.id === 'standard'" style="opacity:.75;margin-left:3px">推荐</small>
                    </button>
                  </div>
                </div>

                <label class="pk-char">
                  <span>角色描述</span>
                  <input class="tf-input" v-model="spriteCharacter"
                         placeholder="银色长发、蓝眼、白色连帽衫的少女，二次元厚涂" />
                </label>

                <div class="pk-master-bar">
                  <button type="button" class="kb primary" @click="copyPrompt('master', masterSpritePromptText)">
                    {{ copiedKey === 'master' ? '已复制！直接发给 AI 即可' : `一键复制整套提示词（共 ${masterPromptSlotCount} 槽 · 只复制一次）` }}
                  </button>
                  <span class="knob-hint" style="margin:0">
                    {{ promptCapability === 'animated' && promptAnimatedSubmode === 'video_i2v'
                      ? '导出对应命名的 MP4/WebM（或打成 .zip）拖到下方即可自动去背转透明动图。'
                      : '整条发给 AI，拿到打包好的 .zip 直接拖到下方即可自动填满全部槽位。' }}
                  </span>
                </div>

                <pre class="pk-master-preview">{{ masterSpritePromptText }}</pre>

                <details class="pk-more">
                  <summary>只想单独重画某一个槽？展开逐槽复制</summary>
                  <div class="pk-list">
                    <div v-for="p in spritePrompts" :key="`${promptCapability}-${promptAnimatedSubmode}-${p.key}`" class="pk-row">
                      <span class="pk-label">{{ p.label }}</span>
                      <code class="pk-text" :title="p.text">{{ p.text }}</code>
                      <button type="button" class="kb mini" @click="copyPrompt(p.key, p.text)">
                        {{ copiedKey === p.key ? '已复制' : '复制' }}
                      </button>
                    </div>
                  </div>
                </details>
              </div>
            </div>

            <div class="pk-drop pk-drop-row" @dragover.prevent @drop.prevent="onSpriteDrop">
              <span>把 AI 打包的 <b>.zip</b>、<b>Shimeji 贴图包</b>、图片、动图或短视频直接拖到这儿，自动识别并按槽位对号入座</span>
              <input ref="spriteBatchInput" type="file" multiple accept=".zip,image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,video/quicktime" hidden @change="onSpriteBatchPicked" />
              <button type="button" class="kb ghost mini" @click="chooseSpriteBatch">选择 .zip / Shimeji / 批量文件</button>
            </div>
            <p class="knob-hint" v-if="dropHint">{{ dropHint }}</p>
            <p class="knob-hint" v-if="spriteFilledCount">
              这次选了 {{ spriteFilledCount }} 份素材<span v-if="keyedCount">，其中 {{ keyedCount }} 张静图已自动去背</span>。
            </p>
            <input class="sprite-name" v-model="spriteName" placeholder="给这套形象起个名字（填已有同名可直接增量补动作），比如：小雪" />
            <div v-for="g in spriteSlotGroups" :key="g.name" class="sprite-group">
              <div class="sprite-group-title">{{ g.name }}</div>
              <div class="sprite-slots">
                <label v-for="s in g.slots" :key="s.key" class="sprite-slot" :class="{ has: !!spritePreviews[s.key] }" :title="s.hint || s.label">
                  <video v-if="spritePreviews[s.key] && spritePreviewIsVideo[s.key]" :src="spritePreviews[s.key]" autoplay loop muted playsinline style="width:100%;height:100%;object-fit:contain" />
                  <img v-else-if="spritePreviews[s.key]" :src="spritePreviews[s.key]" alt="" />
                  <span v-else class="sprite-plus">＋</span>
                  <i>{{ s.label }}<template v-if="spriteExtraVariants[s.key]?.length"> (+{{ spriteExtraVariants[s.key].length }})</template></i>
                  <input type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,video/quicktime" hidden @change="onSpriteFile(s.key, $event)" />
                </label>
              </div>
            </div>

            <!-- 自定义扩展动作槽（无限扩展日常动图） -->
            <div class="sprite-group">
              <div class="sprite-group-title">自定义扩展动作槽（可选 · 挂机随机轮播）</div>
              <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px">
                <input class="tf-input" v-model="customActionDraftLabel" placeholder="输入自定义动作名，如：喝咖啡 / 弹吉他 / 撸猫" @keyup.enter="addCustomSpriteActionSlot" />
                <button type="button" class="kb mini" @click="addCustomSpriteActionSlot">＋ 加一个槽</button>
              </div>
              <div v-if="spriteCustomActions.length" class="sprite-slots">
                <div v-for="(ca, idx) in spriteCustomActions" :key="`${ca.slug}-${idx}`" style="position:relative">
                  <label class="sprite-slot" :class="{ has: !!ca.preview }">
                    <video v-if="ca.preview && ca.isVideo" :src="ca.preview" autoplay loop muted playsinline style="width:100%;height:100%;object-fit:contain" />
                    <img v-else-if="ca.preview" :src="ca.preview" alt="" />
                    <span v-else class="sprite-plus">＋</span>
                    <i>{{ ca.label }}</i>
                    <input type="file" accept="image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,video/quicktime" hidden @change="onCustomSpriteActionFile(idx, $event)" />
                  </label>
                  <button type="button" class="kb mini" style="position:absolute;top:2px;right:2px;padding:1px 5px" @click="removeCustomSpriteActionSlot(idx)">×</button>
                </div>
              </div>
            </div>

            <div class="pcard-actions">
              <button class="pcard-save" :disabled="spriteBusy || !spriteName.trim() || (!spriteFiles.default && !spriteCanImportExisting)" @click="importSprite">{{ spriteBusy ? '导入与转码中…' : (spriteCanImportExisting && !spriteFiles.default ? '增量补充到该形象' : '导入这套形象') }}</button>
              <button type="button" class="kb ghost mini" @click="videoGenOpen = !videoGenOpen; if (videoGenOpen) void loadVideoGenConfigUi()">{{ videoGenOpen ? '收起生视频自动入槽' : '用视频生成 API 制作动作' }}</button>
            </div>
            <p v-if="spriteStatus" class="import-status">{{ spriteStatus }}</p>

            <!-- 🎬 S3-3 生视频 API 自动生成并抠图入槽 -->
            <div v-if="videoGenOpen" class="sprite-group" style="margin-top:12px;padding:10px 12px;border:1px solid rgba(255,255,255,.12);border-radius:10px">
              <div class="sprite-group-title">视频生成 API 自动抠图</div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
                <select class="tf-input" v-model="videoGenProvider">
                  <option value="siliconflow">SiliconFlow（可复用硅基 Key）</option>
                  <option value="openai_compatible">OpenAI 兼容生视频端点</option>
                  <option value="custom">自定义端点</option>
                </select>
                <input class="tf-input" v-model="videoGenModel" placeholder="模型名，如 Wan-AI/Wan2.1-I2V-14B-720P" />
                <input class="tf-input" v-model="videoGenBaseUrl" placeholder="提交接口 URL" />
                <input class="tf-input" v-model="videoGenStatusUrl" placeholder="状态查询 URL（可选）" />
                <input class="tf-input" type="password" v-model="videoGenApiKey" :placeholder="videoGenHasKey ? `已配置（${videoGenKeyPreview}），留空保留` : '输入生视频 API Key'" />
                <div style="display:flex;gap:6px;align-items:center">
                  <select class="tf-input" v-model="videoGenChromaMode" style="flex:1">
                    <option value="auto">色键：自动探测</option>
                    <option value="magenta">强制品红去背</option>
                    <option value="green">强制绿幕去背</option>
                    <option value="none">不去背</option>
                  </select>
                  <button type="button" class="kb mini" @click="saveVideoGenConfigUi">保存配置</button>
                </div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
                <select class="tf-input" v-model="videoGenTargetRel" style="flex:1;min-width:140px">
                  <option value="" disabled>选择已有 2D 形象</option>
                  <option v-for="av in importedSpriteAvatars" :key="av.rel" :value="av.rel">{{ av.label }}</option>
                </select>
                <select class="tf-input" v-model="videoGenSlotKey" style="width:150px">
                  <option v-for="s in spriteSlotGroups.flatMap((g) => g.slots)" :key="s.key" :value="s.key">{{ s.label }} ({{ s.key }})</option>
                </select>
                <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px">
                  <input type="checkbox" v-model="videoGenAsVariant" /> 追加为多变体
                </label>
              </div>
              <div style="display:flex;gap:8px;align-items:center">
                <input class="tf-input" v-model="videoGenPrompt" style="flex:1" placeholder="留空自动使用对应槽位去背提示词，也可手动覆盖…" />
                <button type="button" class="pcard-save" :disabled="videoGenBusy || !videoGenTargetRel" @click="runVideoGenAutoSlot">
                  {{ videoGenBusy ? '生成抠图中…' : '生成并自动入槽' }}
                </button>
              </div>
              <p v-if="videoGenStatus" class="knob-hint" style="margin-top:6px">{{ videoGenStatus }}</p>
            </div>
          </div>
        </section>

        <!-- 主体双栏：左分层调参 / 右实时真预览 -->
        <div class="shape-wrap">
          <div v-if="previewHasBody" class="at-card shape-knobs" :class="{ 'three-knobs': isPreviewThree || isPreviewPmx }">
            <!-- 顶部分层切换栏（2D 差分立绘仅需基础调参，直接隐藏高级栏） -->
            <div class="shape-mode-bar">
              <nav v-if="!isPreviewSprite && !isPreviewIki && !isPreviewJ4" class="at-seg" role="tablist">
                <button type="button" class="at-seg-btn" :class="{ on: shapeMode === 'basic' }" @click="shapeMode = 'basic'">
                  <UiIcon name="sliders" :size="13" /> 基础调参
                </button>
                <button type="button" class="at-seg-btn" :class="{ on: shapeMode === 'advanced' }" @click="shapeMode = 'advanced'">
                  <UiIcon name="wrench" :size="13" /> 高级映射与排障
                </button>
              </nav>
              <span v-else class="shape-kind-title">{{ isPreviewJ4 ? '冬装 J4 · 取景与动作' : isPreviewIki ? 'Iki 单文件 2D 骨骼调参' : '2D 差分立绘调参' }}</span>
              <span class="at-pill">
                {{ isPreviewJ4 ? 'J4 · 冬装' : isPreviewLive2D ? 'Live2D' : isPreviewIki ? 'Iki · 2D 骨骼' : isPreviewPmx ? 'MMD · PMX' : isPreviewThree ? '3D · VRM/GLB' : '2D 差分' }}
              </span>
            </div>

            <!-- ============ 1. Live2D ============ -->
            <template v-if="isPreviewLive2D">

              <template v-if="shapeMode === 'basic'">
                <div class="shape-sec">
                  <div class="shape-sec-head">
                    <h3 class="knob-grp">取景（大小 / 位置）</h3>
                    <div class="shape-sec-btns">
                      <button class="wx-btn sm" @click="resetFrameCfg">默认</button>
                      <button class="wx-btn sm primary" @click="saveFrameCfg">存入本模型</button>
                    </div>
                  </div>
                  <label class="knob-row">大小<input type="range" min="0.5" max="2.5" step="0.05" v-model.number="frameCfg.zoom"><span class="knob-val">{{ frameCfg.zoom.toFixed(2) }}</span></label>
                  <label class="knob-row">左右<input type="range" min="-0.5" max="0.5" step="0.02" v-model.number="frameCfg.offsetX"><span class="knob-val">{{ frameCfg.offsetX.toFixed(2) }}</span></label>
                  <label class="knob-row">上下<input type="range" min="-0.5" max="0.5" step="0.02" v-model.number="frameCfg.offsetY"><span class="knob-val">{{ frameCfg.offsetY.toFixed(2) }}</span></label>
                </div>

                <div class="shape-sec">
                  <div class="shape-sec-head">
                    <h3 class="knob-grp">卡片大小（宽 × 高）</h3>
                    <div class="shape-sec-btns">
                      <button class="wx-btn sm" @click="resetCardCfg">默认</button>
                      <button class="wx-btn sm primary" @click="saveCardCfg">存入本模型</button>
                    </div>
                  </div>
                  <div class="shape-dim-grid">
                    <label class="knob-row">宽<input type="number" class="num-in" :value="cardCfg.w" @change="onCardWInput(+($event.target as HTMLInputElement).value)"><span>px</span></label>
                    <label class="knob-row">高<input type="number" class="num-in" :value="cardCfg.h" @change="onCardHInput(+($event.target as HTMLInputElement).value)"><span>px</span></label>
                  </div>
                  <p class="knob-hint">也可直接拖动右侧卡片右下角蓝色手柄改尺寸；虚线框为气泡与输入栏预留区。</p>
                </div>

                <div class="shape-sec">
                  <div class="shape-sec-head">
                    <h3 class="knob-grp">待机悠摆</h3>
                    <div class="shape-sec-btns">
                      <button class="wx-btn sm" @click="resetSwayCfg">默认</button>
                      <button class="wx-btn sm primary" @click="saveSwayCfg">存入本模型</button>
                    </div>
                  </div>
                  <label class="knob-row">幅度<input type="range" min="0.2" max="2" step="0.05" v-model.number="swayCfg.gain"><span class="knob-val">{{ swayCfg.gain.toFixed(2) }}</span></label>
                  <label class="knob-row">速度<input type="range" min="0.1" max="1.2" step="0.05" v-model.number="swayCfg.speed"><span class="knob-val">{{ swayCfg.speed.toFixed(2) }}</span></label>
                  <div class="knob-row sway-source-row">
                    悠摆源
                    <select class="source-sel" v-model="swayCfg.source">
                      <option value="">自动选择</option>
                      <option :value="SWAY_SOURCE_PROCEDURAL">程序悠摆（不取动作）</option>
                      <option v-for="m in swaySourceOptions" :key="m.name" :value="m.name">{{ m.label }}</option>
                    </select>
                    <button class="kb ghost mini" :disabled="!swayCfg.source || swayCfg.source === SWAY_SOURCE_PROCEDURAL" @click="previewSwaySource" title="在右侧试播这个动作">▶︎</button>
                  </div>
                  <p class="knob-hint">抬头与浮动细调、隐藏水印、变身动作与表情映射均收纳在「高级映射与排障」。</p>
                </div>

                <div class="shape-sec">
                  <div class="shape-sec-head">
                    <h3 class="knob-grp">快速试演情绪</h3>
                    <span class="hint" style="margin:0;font-size:0.74rem">仅切右侧预览</span>
                  </div>
                  <div class="emo-tabs">
                    <button v-for="o in POSTURE_EMOS" :key="o.v" class="emo-tab" :class="{ on: postureEmotion === o.v }" @click="postureEmotion = o.v">{{ o.label }}</button>
                  </div>
                </div>
              </template>

              <!-- Live2D 高级映射与排障（按功能折叠，互不干扰） -->
              <template v-else>
                <details class="shape-adv-box">
                  <summary><span>悠摆抬头 / 浮动细调</span><small>抬头 {{ swayCfg.headPitch.toFixed(2) }} · 浮动 {{ swayCfg.bodyPitch.toFixed(2) }}</small></summary>
                  <div class="shape-adv-body">
                    <label class="knob-row">抬头<input type="range" min="0" max="1" step="0.05" v-model.number="swayCfg.headPitch"><span class="knob-val">{{ swayCfg.headPitch.toFixed(2) }}</span></label>
                    <label class="knob-row">浮动<input type="range" min="0" max="1" step="0.05" v-model.number="swayCfg.bodyPitch"><span class="knob-val">{{ swayCfg.bodyPitch.toFixed(2) }}</span></label>
                    <div class="knob-btns">
                      <button class="kb ghost" @click="resetSwayCfg">恢复默认</button>
                      <button class="kb primary" @click="saveSwayCfg">存入本模型</button>
                    </div>
                  </div>
                </details>

                <details class="shape-adv-box">
                  <summary><span>隐藏部件（水印 / 配饰）</span><small>已藏 {{ hideParts.length }} 项</small></summary>
                  <div class="shape-adv-body">
                    <input class="hide-find" v-model="partSearch" placeholder="搜部件 Id / 名字…" />
                    <div class="hide-list" @mouseleave="flashPartId = null">
                      <div v-if="!listsReady" class="hide-empty">读取部件中…</div>
                      <div v-else-if="!partList.length" class="hide-empty">（此形象没有可读取的部件）</div>
                      <div v-for="p in filteredParts" :key="p.id" class="hide-row" :class="{ on: hideParts.includes(p.id) }"
                           @mouseenter="flashPartId = p.id">
                        <input type="checkbox" :checked="hideParts.includes(p.id)" @change="togglePartHidden(p.id)" title="勾上=永久隐藏" />
                        <span class="hide-pid">{{ p.id }}</span><span class="hide-pname">{{ p.name }}</span>
                      </div>
                    </div>
                    <p class="knob-hint">悬停某行→右侧临时消失（用来认出水印）；勾复选框=永久隐藏。</p>
                    <div class="knob-btns">
                      <button class="kb ghost" @click="resetHide">恢复默认</button>
                      <button class="kb primary" @click="saveHide">存入本模型</button>
                    </div>
                  </div>
                </details>

                <details class="shape-adv-box">
                  <summary><span>形态切换（变身）</span><small>{{ transformEnabled ? '已启用' : '未启用' }}</small></summary>
                  <div class="shape-adv-body">
                    <div class="toggle-panel">
                      <div class="toggle-row">
                        <label class="toggle-switch">
                          <input type="checkbox" :checked="transformEnabled" @change="transformEnabled ? removeTransform() : (tfDraftEnter && applyTransform())" />
                          <span class="toggle-slider"></span>
                        </label>
                        <span class="toggle-label">{{ transformEnabled ? '已启用' : '未启用' }}</span>
                        <span v-if="transformEnabled" class="toggle-hint">摸头=变身 ↔ 再摸=变回</span>
                      </div>
                      <div v-if="listsReady" class="toggle-config">
                        <label class="tf-field"><span class="tf-label">进入动作</span>
                          <select class="tf-sel" v-model="tfDraftEnter">
                            <option value="">选一个动作…</option>
                            <option v-for="n in motionNames" :key="n" :value="n">{{ n }}</option>
                          </select>
                          <button class="kb ghost mini" :disabled="!tfDraftEnter" @click="previewTransformEnter" title="试播进入动作">▶︎</button>
                        </label>
                        <label class="tf-field"><span class="tf-label">退出动作</span>
                          <select class="tf-sel" v-model="tfDraftExit">
                            <option value="">（无，直接还原）</option>
                            <option v-for="n in motionNames" :key="n" :value="n">{{ n }}</option>
                          </select>
                          <button class="kb ghost mini" :disabled="!tfDraftExit" @click="previewTransformExit" title="试播退出动作">▶︎</button>
                        </label>
                        <label class="tf-field"><span class="tf-label">触发语义</span>
                          <input class="tf-input" v-model="tfDraftTriggers" placeholder="变身、切换形态、转换形态" />
                        </label>
                        <div class="tf-btns">
                          <button class="kb primary" :disabled="!tfDraftEnter" @click="applyTransform">应用</button>
                          <button v-if="transformEnabled" class="kb ghost" @click="removeTransform">关闭变身</button>
                        </div>
                      </div>
                    </div>
                  </div>
                </details>

                <details class="shape-adv-box">
                  <summary><span>情绪身姿（头 / 身微调）</span><small>当前：{{ emotionDisplay(postureEmotion) }}</small></summary>
                  <div class="shape-adv-body">
                    <div class="emo-tabs">
                      <button v-for="o in POSTURE_EMOS" :key="o.v" class="emo-tab" :class="{ on: postureEmotion === o.v }" @click="postureEmotion = o.v">{{ o.label }}</button>
                    </div>
                    <label v-for="id in POSTURE_PARAMS" :key="id" class="knob-row">
                      {{ POSTURE_LABELS[id] }}
                      <input type="range" min="-30" max="30" step="1" :value="postureVal(id)" @input="setPostureVal(id, +($event.target as HTMLInputElement).value)">
                      <span class="knob-val">{{ postureVal(id).toFixed(0) }}</span>
                    </label>
                    <p class="knob-hint">0 表示沿用通用打底；调过的轴会覆盖此模型在该情绪下的头/身姿态。</p>
                    <div class="knob-btns">
                      <button class="kb ghost" @click="resetPostureEmotion">重置当前情绪</button>
                      <button class="kb ghost" @click="resetPostureCfg">恢复默认</button>
                      <button class="kb primary" @click="savePostureCfg">存入本模型</button>
                    </div>
                  </div>
                </details>

                <details class="shape-adv-box">
                  <summary><span>动作 / 表情总映射表</span><small>{{ assetRows.length }} 项资源</small></summary>
                  <div class="shape-adv-body">
                    <div v-if="selectedEmotion" class="bind-panel">
                      <span class="bind-title">正在绑定：{{ emotionDisplay(selectedEmotion) }}</span>
                      <select class="copy-sel" v-model="quickBindName">
                        <option value="">选择一个资源…</option>
                        <option v-for="o in quickBindOptions" :key="o.name" :value="o.name">{{ o.label }}</option>
                      </select>
                      <button class="kb primary bind-btn" :disabled="!quickBindName" @click="quickBindEmotionAsset">绑定</button>
                      <button class="kb ghost bind-btn" @click="testSelectedEmotion">测试</button>
                      <button class="kb ghost bind-btn" @click="selectedEmotion = ''; quickBindName = ''">全部</button>
                    </div>
                    <p v-if="emotionTestStatus" class="bind-status">{{ emotionTestStatus }}</p>
                    <div class="asset-map-list">
                      <div v-if="!listsReady" class="hide-empty">读取资源中…</div>
                      <div v-else-if="!assetRows.length" class="hide-empty">（此形象没有可读取的表情或动作）</div>
                      <div v-else-if="selectedEmotion && !filteredAssetRows.length" class="hide-empty">这个情绪还没有绑定资源，可以在上面快速绑定一个。</div>
                      <div v-for="r in filteredAssetRows" :key="r.source + ':' + r.name" class="asset-row">
                        <button class="kb ghost mini" @click="previewAsset(r.name)" title="在右侧试播">▶︎</button>
                        <span class="asset-src">{{ r.source }}</span>
                        <span class="asset-name" :title="r.name">{{ r.name }}</span>
                        <span class="asset-auto" :title="'AI猜：' + (r.autoKind || '未归类') + (r.autoEmotion ? ':' + r.autoEmotion : '') + (r.autoIntensity ? '｜强度：' + r.autoIntensity : '') + (r.autoTriggers?.length ? '｜触发：' + r.autoTriggers.join('、') : '')">
                          {{ r.autoKind || 'AI?' }}{{ r.autoEmotion ? ':' + r.autoEmotion : '' }}{{ r.autoIntensity ? '/' + r.autoIntensity : '' }}
                        </span>
                        <select class="kind-sel" :value="r.kind" @change="onAssetKindSelect(r.name, ($event.target as HTMLSelectElement).value)">
                          <option v-for="o in ASSET_KINDS" :key="o.v" :value="o.v">{{ o.label }}</option>
                        </select>
                        <select v-if="r.kind === 'emotion'" class="emo-sel" :value="r.emotion || 'neutral'" @change="setAssetEmotion(r.name, ($event.target as HTMLSelectElement).value)">
                          <option v-for="o in emotionOptions" :key="o.v" :value="o.v">{{ o.label }}</option>
                        </select>
                        <span v-else class="emo-placeholder">—</span>
                        <select v-if="r.kind === 'emotion'" class="intensity-sel" :value="r.intensity || ''" @change="setAssetIntensity(r.name, ($event.target as HTMLSelectElement).value)">
                          <option v-for="o in INTENSITY_LAYERS" :key="o.v || 'auto'" :value="o.v">{{ o.label }}</option>
                        </select>
                        <span v-else class="emo-placeholder">—</span>
                        <input class="trigger-input" :value="r.triggers.join('、')" @change="setAssetTriggers(r.name, ($event.target as HTMLInputElement).value)" placeholder="触发语义" :title="'AI触发：' + (r.autoTriggers?.join('、') || '无')" />
                        <input v-if="r.kind === 'toggle'" class="trigger-input" :value="r.pair" @change="setAssetPair(r.name, ($event.target as HTMLInputElement).value)" placeholder="退出动作名(可空)" title="形态切换的退出动作；留空=平滑还原" />
                      </div>
                    </div>
                    <p class="knob-hint">保存后会覆盖 AI 自动归类；杂项不会在平时自动乱播。</p>
                    <div class="knob-btns">
                      <button class="kb ghost" @click="resetAssetMapCfg">恢复 AI 自动归类</button>
                      <button class="kb primary" @click="saveAssetMapCfg">存入本模型</button>
                    </div>
                  </div>
                </details>

                <details class="shape-adv-box">
                  <summary><span>情绪 → 表情单独覆盖</span><small>{{ exprList.length }} 个表情</small></summary>
                  <div class="shape-adv-body">
                    <div class="hide-list">
                      <div v-if="!listsReady" class="hide-empty">读取表情中…</div>
                      <div v-else-if="!exprList.length" class="hide-empty">（此形象没有自带表情）</div>
                      <div v-for="name in exprList" :key="name" class="hide-row">
                        <button class="kb ghost mini" @click="previewExpr(name)" title="在右侧试播这个表情">▶︎</button>
                        <span class="hide-pname" :title="name">{{ name }}</span>
                        <select class="emo-sel" :value="emoMap[name] || ''" @change="onEmoSelect(name, ($event.target as HTMLSelectElement).value)">
                          <option value="">—未指定</option>
                          <option v-for="o in emotionOptions" :key="o.v" :value="o.v">{{ o.label }}</option>
                          <option value="__custom__">+ 自定义…</option>
                        </select>
                      </div>
                    </div>
                    <div class="knob-btns">
                      <button class="kb ghost" @click="resetEmoMap">恢复默认</button>
                      <button class="kb primary" @click="saveEmoMap">存入本模型</button>
                    </div>
                  </div>
                </details>

                <details class="shape-adv-box">
                  <summary><span>挂机动作排除</span><small>已排 {{ excludeM.length }} / {{ motionList.length }}</small></summary>
                  <div class="shape-adv-body">
                    <div class="hide-list">
                      <div v-if="!listsReady" class="hide-empty">读取动作中…</div>
                      <div v-else-if="!motionList.length" class="hide-empty">（此形象没有自带动作）</div>
                      <div v-for="m in motionList" :key="m.name" class="hide-row" :class="{ on: excludeM.includes(m.name) }">
                        <input type="checkbox" :checked="excludeM.includes(m.name)" @change="toggleExcludeM(m.name)" title="勾上=不进挂机动作池" />
                        <span class="hide-pid">{{ m.name }}</span><span class="hide-pname">{{ m.group }}</span>
                        <button class="kb ghost mini" @click="previewMotion(m.name)" title="在右侧试播这个动作">▶︎</button>
                      </div>
                    </div>
                    <div class="knob-btns">
                      <button class="kb ghost" @click="resetMotions">恢复默认</button>
                      <button class="kb primary" @click="saveMotions">存入本模型</button>
                    </div>
                  </div>
                </details>

                <details class="shape-adv-box">
                  <summary><span>情绪标签与资源健康检查</span><small>{{ resourceHealth.expressionCount }} 表情 · {{ resourceHealth.motionCount }} 动作</small></summary>
                  <div class="shape-adv-body">
                    <div class="health-panel">
                      <div class="health-grid">
                        <span><b>{{ resourceHealth.expressionCount }}</b> 表情</span>
                        <span><b>{{ resourceHealth.motionCount }}</b> 动作</span>
                        <span><b>{{ resourceHealth.aiMappedCount }}</b> AI归类</span>
                        <span><b>{{ resourceHealth.emotionCount }}</b> 情绪</span>
                        <span><b>{{ resourceHealth.usableActionCount }}</b> 可触发动作</span>
                        <span><b>{{ resourceHealth.manualCount }}</b> 手动覆盖</span>
                      </div>
                      <div class="health-issues">
                        <div v-for="it in resourceHealth.issues" :key="it.title" class="health-issue" :class="it.level">
                          <span>{{ it.title }}</span>
                          <small>{{ it.detail }}</small>
                        </div>
                      </div>
                    </div>
                    <div class="tag-editor" style="margin-top:12px">
                      <input class="tag-input" v-model="newEmotionTag" @keyup.enter="addEmotionTag" placeholder="新增情绪：生气 / 害羞 / 困…" />
                      <button class="kb primary tag-add" @click="addEmotionTag">添加</button>
                    </div>
                    <div class="emotion-table">
                      <div class="emotion-row emotion-head">
                        <span>标签</span><span>来源</span><span>绑定</span><span>状态</span><span></span>
                      </div>
                      <div v-if="!emotionTagRows.length" class="tag-empty">当前模型没有启用情绪标签</div>
                      <div v-for="row in emotionTagRows" :key="row.id" class="emotion-row" :class="{ on: selectedEmotion === row.original }" @click="selectEmotionRow(row)">
                        <input class="tag-input" v-model="row.label" @click.stop @change="commitEmotionRows" @keyup.enter="commitEmotionRows" placeholder="情绪名" />
                        <span class="tag-origin">{{ row.builtin ? '内置' : '自定义' }}</span>
                        <span class="tag-bind">表情 {{ emotionBinding(row.original).expr }} / 动作 {{ emotionBinding(row.original).motion }}</span>
                        <span class="tag-state" :class="{ warn: emotionBinding(row.original).total === 0 }">{{ emotionBinding(row.original).total ? '可表现' : '未绑定' }}</span>
                        <button class="kb ghost mini" @click.stop="removeEmotionTag(row)" title="删除这个情绪标签">删除</button>
                      </div>
                    </div>
                    <div class="tag-copy">
                      <select class="copy-sel" v-model="emotionCopyTarget">
                        <option value="">应用到其他模型…</option>
                        <option v-for="o in otherAvatarOpts" :key="o.url" :value="o.url">{{ o.label }}</option>
                      </select>
                      <button class="kb ghost tag-copy-btn" :disabled="!emotionCopyTarget" @click="applyEmotionTagsToTarget">应用</button>
                    </div>
                  </div>
                </details>

                <details v-if="isPreviewLive2D" class="shape-adv-box">
                  <summary><span>从视频学习动作（Live2D）</span><small>{{ live2dMotions.length }} 条</small></summary>
                  <div class="shape-adv-body motion-lib">
                    <p class="knob-hint" style="margin-top:0">
                      上传一段 2~10 秒单人视频，本机 MediaPipe 提取头部摇摆、身姿与表情节奏，自动生成通用 <code>.motion3.json</code>（所有 Live2D 共享，挂机也会自然穿插演出来）。
                    </p>
                    <div class="motion-import" style="flex-wrap:wrap;gap:6px">
                      <label class="kb ghost" style="cursor:pointer">{{ videoMotionFile ? `已选：${videoMotionFile.name}` : '选择短视频（MP4/WebM/GIF）' }}<input type="file" hidden accept="video/mp4,video/webm,video/quicktime,image/gif" @change="onVideoMotionPicked" /></label>
                      <input class="sprite-name" style="width:130px" v-model="videoMotionName" placeholder="动作名，如：歪头wink" />
                      <button class="kb primary" :disabled="videoMotionBusy || !videoMotionFile" @click="extractMotionFromVideo">
                        {{ videoMotionBusy ? '提取中…' : '提取并学会' }}
                      </button>
                      <button class="kb ghost" @click="refreshLive2dMotions">↻ 刷新</button>
                    </div>
                    <p v-if="videoMotionStatus" class="import-status">{{ videoMotionStatus }}</p>
                    <p v-if="!live2dMotions.length" class="placeholder">还没有通过视频学成的 Live2D 动作。</p>
                    <table v-else class="motion-table">
                      <thead><tr><th>动作名</th><th>时长</th><th>操作</th></tr></thead>
                      <tbody>
                        <tr v-for="lm in live2dMotions" :key="lm.id">
                          <td>{{ lm.label }}</td>
                          <td>{{ lm.duration.toFixed(1) }}s</td>
                          <td style="display:flex;gap:6px">
                            <button class="kb ghost mini" @click="previewLive2dExternalMotion(lm)">试演</button>
                            <button class="kb ghost mini danger" @click="deleteLive2dMotionItem(lm)">删除</button>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </details>
              </template>
            </template>

            <!-- ============ 1.5 Iki 单文件 2D 骨骼形象 ============ -->
            <template v-if="isPreviewIki || isPreviewJ4">
              <div class="shape-sec">
                <div class="shape-sec-head">
                  <h3 class="knob-grp">取景（大小 / 位置）</h3>
                  <div class="shape-sec-btns">
                    <button class="wx-btn sm" @click="resetFrameCfg">默认</button>
                    <button class="wx-btn sm primary" @click="saveFrameCfg">存入本形象</button>
                  </div>
                </div>
                <label class="knob-row">大小<input type="range" min="0.5" max="2.5" step="0.05" v-model.number="frameCfg.zoom"><span class="knob-val">{{ frameCfg.zoom.toFixed(2) }}</span></label>
                <label class="knob-row">左右<input type="range" min="-0.5" max="0.5" step="0.02" v-model.number="frameCfg.offsetX"><span class="knob-val">{{ frameCfg.offsetX.toFixed(2) }}</span></label>
                <label class="knob-row">上下<input type="range" min="-0.5" max="0.5" step="0.02" v-model.number="frameCfg.offsetY"><span class="knob-val">{{ frameCfg.offsetY.toFixed(2) }}</span></label>
              </div>

              <div class="shape-sec">
                <div class="shape-sec-head">
                  <h3 class="knob-grp">卡片大小（宽 × 高）</h3>
                  <div class="shape-sec-btns">
                    <button class="wx-btn sm" @click="resetCardCfg">默认</button>
                    <button class="wx-btn sm primary" @click="saveCardCfg">存入本形象</button>
                  </div>
                </div>
                <label class="knob-row">宽<input type="range" min="180" max="900" step="10" :value="cardCfg.w" @input="onCardWInput(+($event.target as HTMLInputElement).value)"><span class="knob-val">{{ cardCfg.w }}</span></label>
                <label class="knob-row">高<input type="range" min="240" max="1100" step="10" :value="cardCfg.h" @input="onCardHInput(+($event.target as HTMLInputElement).value)"><span class="knob-val">{{ cardCfg.h }}</span></label>
                <p v-if="isPreviewIki" class="knob-hint">Iki 模型为单文件开源 2D 骨骼，自带头发/饰品物理链、眨眼、视线跟随与口型同步；未启用时不占用额外内存或显存。</p>
              </div>
            </template>
            <template v-if="isPreviewJ4">
              <div class="shape-sec">
                <h3 class="knob-grp">试演对话</h3>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                  <button v-for="item in j4States" :key="item" type="button" class="wx-btn sm" :class="{ primary: j4State === item }" @click="j4State = item">{{ item }}</button>
                  <button type="button" class="wx-btn sm" @click="j4State = '待机'; j4Poke++">试摸头</button>
                  <button type="button" class="wx-btn sm" @click="j4Bust = !j4Bust">{{ j4Bust ? '退出小头像' : '预览小头像' }}</button>
                </div>
                <p class="knob-hint">回答时点倾听可试打断。这里用无声口型预览，设为桌宠后口型跟随实际播音。</p>
              </div>
            </template>
            <template v-if="isPreviewIki">
              <div class="shape-sec">
                <div class="shape-sec-head">
                  <h3 class="knob-grp">待机悠摆（幅度 / 节奏）</h3>
                  <div class="shape-sec-btns">
                    <button class="wx-btn sm" @click="resetSwayCfg">默认</button>
                    <button class="wx-btn sm primary" @click="saveSwayCfg">存入本形象</button>
                  </div>
                </div>
                <label class="knob-row">幅度<input type="range" min="0" max="2" step="0.05" v-model.number="swayCfg.gain"><span class="knob-val">{{ (swayCfg.gain ?? 1).toFixed(2) }}</span></label>
                <label class="knob-row">节奏<input type="range" min="0.15" max="1.2" step="0.05" v-model.number="swayCfg.speed"><span class="knob-val">{{ (swayCfg.speed ?? 0.42).toFixed(2) }}</span></label>
              </div>

              <div class="shape-sec">
                <div class="shape-sec-head">
                  <h3 class="knob-grp">表情差分与动作试演</h3>
                </div>
                <div class="emo-tabs" style="margin-bottom:8px">
                  <button class="emo-tab" :class="{ on: postureEmotion === 'neutral' }" @click="postureEmotion = 'neutral'">平静</button>
                  <button class="emo-tab" :class="{ on: postureEmotion === 'lianhong' }" @click="postureEmotion = 'lianhong'">脸红</button>
                  <button class="emo-tab" :class="{ on: postureEmotion === 'axy' }" @click="postureEmotion = 'axy'">爱心眼</button>
                  <button class="emo-tab" :class="{ on: postureEmotion === 'excited' }" @click="postureEmotion = 'excited'">星星眼</button>
                  <button class="emo-tab" :class="{ on: postureEmotion === 'heilian' }" @click="postureEmotion = 'heilian'">黑脸</button>
                  <button class="emo-tab" :class="{ on: postureEmotion === 'kuku' }" @click="postureEmotion = 'kuku'">哭哭</button>
                  <button class="emo-tab" :class="{ on: postureEmotion === 'shengqi' }" @click="postureEmotion = 'shengqi'">生气</button>
                  <button class="emo-tab" :class="{ on: postureEmotion === 'sleepy' }" @click="postureEmotion = 'sleepy'">犯困</button>
                </div>
                <div class="shape-sec-btns" style="flex-wrap:wrap;gap:6px">
                  <button class="wx-btn sm" @click="triggerPreviewIkiAction('Wave')">挥手打招呼</button>
                  <button class="wx-btn sm" @click="triggerPreviewIkiAction('Kaixin')">开心摇摆</button>
                  <button class="wx-btn sm" @click="triggerPreviewIkiAction('Wink')">俏皮 Wink</button>
                  <button class="wx-btn sm" @click="triggerPreviewIkiAction('CatPat')">摸头享受</button>
                  <button class="wx-btn sm" @click="triggerPreviewIkiAction('Jingya')">惊讶后仰</button>
                  <button class="wx-btn sm" @click="triggerPreviewIkiAction('Shengqi')">生气撇头</button>
                  <button class="wx-btn sm" @click="triggerPreviewIkiAction('Shuijiao')">打瞌睡</button>
                  <button class="wx-btn sm" @click="triggerPreviewIkiAction('Yaotou')">摇头甩发</button>
                </div>
                <div class="shape-sec-btns" style="flex-wrap:wrap;margin-top:10px">
                  <button class="wx-btn sm" @click="previewIkiPoke++"><UiIcon name="heart" :size="12" /> 试摸头</button>
                  <button class="wx-btn sm" :class="{ primary: previewIkiSpeaking }" @click="previewIkiSpeaking = !previewIkiSpeaking">
                    <UiIcon name="volume" :size="12" /> {{ previewIkiSpeaking ? '停说话口型' : '试说话口型' }}
                  </button>
                  <button class="wx-btn sm" :class="{ primary: previewIkiBust }" @click="previewIkiBust = !previewIkiBust">
                    <UiIcon name="user" :size="12" /> {{ previewIkiBust ? '退出边栏小头像' : '预览边栏小头像' }}
                  </button>
                </div>
              </div>
            </template>

            <!-- ============ 2. 2D 差分立绘 ============ -->
            <template v-if="isPreviewSprite">
              <div class="shape-sec">
                <div class="shape-sec-head">
                  <h3 class="knob-grp">取景（大小 / 位置）</h3>
                  <div class="shape-sec-btns">
                    <button class="wx-btn sm" @click="resetFrameCfg">默认</button>
                    <button class="wx-btn sm primary" @click="saveFrameCfg">存入本形象</button>
                  </div>
                </div>
                <label class="knob-row">大小<input type="range" min="0.5" max="2.5" step="0.05" v-model.number="frameCfg.zoom"><span class="knob-val">{{ frameCfg.zoom.toFixed(2) }}</span></label>
                <label class="knob-row">左右<input type="range" min="-0.5" max="0.5" step="0.02" v-model.number="frameCfg.offsetX"><span class="knob-val">{{ frameCfg.offsetX.toFixed(2) }}</span></label>
                <label class="knob-row">上下<input type="range" min="-0.5" max="0.5" step="0.02" v-model.number="frameCfg.offsetY"><span class="knob-val">{{ frameCfg.offsetY.toFixed(2) }}</span></label>
              </div>

              <div class="shape-sec">
                <div class="shape-sec-head">
                  <h3 class="knob-grp">卡片大小（宽 × 高）</h3>
                  <div class="shape-sec-btns">
                    <button class="wx-btn sm" @click="resetCardCfg">默认</button>
                    <button class="wx-btn sm primary" @click="saveCardCfg">存入本形象</button>
                  </div>
                </div>
                <label class="knob-row">宽<input type="range" min="180" max="900" step="10" :value="cardCfg.w" @input="onCardWInput(+($event.target as HTMLInputElement).value)"><span class="knob-val">{{ cardCfg.w }}</span></label>
                <label class="knob-row">高<input type="range" min="240" max="1100" step="10" :value="cardCfg.h" @input="onCardHInput(+($event.target as HTMLInputElement).value)"><span class="knob-val">{{ cardCfg.h }}</span></label>
                <p class="knob-hint">竖长立绘可把高调大、宽调小，减少两侧留白。</p>
              </div>

              <div class="shape-sec">
                <div class="shape-sec-head">
                  <h3 class="knob-grp">2D 全槽位手动点播 <span class="at-seg-count">{{ previewSpriteSlotList.length }}</span></h3>
                  <button v-if="previewSpriteManualState" class="wx-btn sm" @click="clearPreviewSpriteSlot">恢复自动</button>
                </div>
                <div class="shape-sec-btns" style="flex-wrap:wrap;margin-bottom:8px;align-items:center">
                  <label style="display:inline-flex;align-items:center;gap:5px;font-size:0.75rem;color:var(--sub);cursor:pointer">
                    <input type="checkbox" v-model="previewSpriteSyncPet" /> 同步让桌面桌宠演
                  </label>
                  <label v-if="previewSpriteSyncPet" style="display:inline-flex;align-items:center;gap:5px;font-size:0.75rem;color:var(--sub);cursor:pointer">
                    <input type="checkbox" v-model="previewSpriteHoldPet" /> 桌宠常驻保持（不自动退回）
                  </label>
                </div>
                <div class="emo-tabs" style="margin-bottom:8px">
                  <button class="emo-tab" :class="{ on: previewSpriteSlotTab === 'daily' }" @click="previewSpriteSlotTab = 'daily'">日常动作</button>
                  <button class="emo-tab" :class="{ on: previewSpriteSlotTab === 'interact' }" @click="previewSpriteSlotTab = 'interact'">互动</button>
                  <button class="emo-tab" :class="{ on: previewSpriteSlotTab === 'emotion' }" @click="previewSpriteSlotTab = 'emotion'">情绪</button>
                  <button class="emo-tab" :class="{ on: previewSpriteSlotTab === 'work' }" @click="previewSpriteSlotTab = 'work'">干活/表达</button>
                  <button class="emo-tab" :class="{ on: previewSpriteSlotTab === 'all' }" @click="previewSpriteSlotTab = 'all'">全部</button>
                </div>
                <div class="emo-tabs" style="max-height:190px;overflow-y:auto;padding-right:2px">
                  <button
                    v-for="s in filteredPreviewSpriteSlots"
                    :key="s.key"
                    class="emo-tab"
                    :class="{ on: previewSpriteManualState === s.key }"
                    :title="s.key"
                    @click="triggerPreviewSpriteSlot(s.key)"
                  >{{ s.label }}</button>
                </div>
                <div class="shape-sec-btns" style="flex-wrap:wrap;margin-top:10px">
                  <button class="wx-btn sm" @click="previewSpritePoke++"><UiIcon name="heart" :size="12" /> 摸头反馈</button>
                  <button class="wx-btn sm" @click="triggerPreviewSpriteTap"><UiIcon name="activity" :size="12" /> 试敲键 Bongo</button>
                  <button class="wx-btn sm" :class="{ primary: previewSpriteSpeaking }" @click="previewSpriteSpeaking = !previewSpriteSpeaking">
                    <UiIcon name="volume" :size="12" /> {{ previewSpriteSpeaking ? '停说话口型' : '试说话口型' }}
                  </button>
                  <button class="wx-btn sm" :class="{ primary: previewSpriteBust }" @click="previewSpriteBust = !previewSpriteBust">
                    <UiIcon name="user" :size="12" /> {{ previewSpriteBust ? '退出边栏小头像' : '预览边栏小头像' }}
                  </button>
                </div>
                <div style="margin-top:8px">
                  <input
                    class="wx-input"
                    style="width:100%;font-size:0.78rem;padding:6px 10px"
                    placeholder="在此敲击键盘，预览打字同步动作…"
                    @keydown="previewSpriteTap++"
                  />
                </div>
              </div>

              <div class="shape-sec">
                <div class="shape-sec-head">
                  <h3 class="knob-grp">差分立绘素材</h3>
                  <button class="wx-btn sm" @click="openSpriteMaker">
                    <UiIcon name="image" :size="12" /> 补充 / 制作差分图
                  </button>
                </div>
                <p class="knob-hint" style="margin-top:0">2D 差分形象按状态自动换图，支持静态图/GIF/WebP/精灵表及自定义敲键左右爪。</p>
              </div>
            </template>

            <!-- ============ 3. 3D (VRM/GLB) 与 MMD (PMX) ============ -->
            <template v-if="isPreviewThree || isPreviewPmx">

              <template v-if="shapeMode === 'basic'">
                <div class="shape-sec">
                  <div class="shape-sec-head">
                    <h3 class="knob-grp">3D 取景</h3>
                    <div class="shape-sec-btns">
                      <button class="wx-btn sm" @click="resetThreeCfg">默认</button>
                      <button class="wx-btn sm primary" @click="saveThreePanel">存入本模型</button>
                    </div>
                  </div>
                  <label class="knob-row">大小<input type="range" min="0.5" max="2.5" step="0.05" v-model.number="threeCfg.zoom"><span class="knob-val">{{ threeCfg.zoom.toFixed(2) }}</span></label>
                  <label class="knob-row">左右<input type="range" min="-0.5" max="0.5" step="0.02" v-model.number="threeCfg.offsetX"><span class="knob-val">{{ threeCfg.offsetX.toFixed(2) }}</span></label>
                  <label class="knob-row">上下<input type="range" min="-0.5" max="0.5" step="0.02" v-model.number="threeCfg.offsetY"><span class="knob-val">{{ threeCfg.offsetY.toFixed(2) }}</span></label>
                  <label class="knob-row">朝向<input type="range" min="-180" max="180" step="1" v-model.number="threeCfg.rotationY"><span class="knob-val">{{ threeCfg.rotationY.toFixed(0) }}°</span></label>
                  <label class="knob-row">仰角<input type="range" min="-30" max="40" step="1" v-model.number="threeCfg.pitchDeg"><span class="knob-val">{{ (threeCfg.pitchDeg ?? 0).toFixed(0) }}°</span></label>
                </div>

                <div class="shape-sec">
                  <h3 class="knob-grp">{{ isPreviewThree ? '光照与程序悠摆' : '光照与曝光' }}</h3>
                  <label class="knob-row">灯光<input type="range" min="0.3" max="2.5" step="0.05" v-model.number="threeCfg.light"><span class="knob-val">{{ threeCfg.light.toFixed(2) }}</span></label>
                  <label class="knob-row">曝光<input type="range" min="0.5" max="1.8" step="0.05" v-model.number="threeCfg.exposure"><span class="knob-val">{{ threeCfg.exposure.toFixed(2) }}</span></label>
                  <template v-if="isPreviewThree">
                    <label class="knob-row">悠摆幅度<input type="range" min="0" max="3" step="0.05" v-model.number="threeCfg.swayGain"><span class="knob-val">{{ threeCfg.swayGain.toFixed(2) }}</span></label>
                    <label class="knob-row">悠摆速度<input type="range" min="0.2" max="2" step="0.05" v-model.number="threeCfg.swaySpeed"><span class="knob-val">{{ threeCfg.swaySpeed.toFixed(2) }}</span></label>
                  </template>
                  <p v-else class="knob-hint">MMD 模型的发丝与裙摆由自带刚体物理驱动，无需程序悠摆参数。</p>
                </div>

                <div class="shape-sec">
                  <div class="shape-sec-head">
                    <h3 class="knob-grp">卡片大小（宽 × 高）</h3>
                    <div class="shape-sec-btns">
                      <button class="wx-btn sm" @click="resetCardCfg">默认</button>
                      <button class="wx-btn sm primary" @click="saveCardCfg">存入本模型</button>
                    </div>
                  </div>
                  <div class="shape-dim-grid">
                    <label class="knob-row">宽<input type="number" class="num-in" :value="cardCfg.w" @change="onCardWInput(+($event.target as HTMLInputElement).value)"><span>px</span></label>
                    <label class="knob-row">高<input type="number" class="num-in" :value="cardCfg.h" @change="onCardHInput(+($event.target as HTMLInputElement).value)"><span>px</span></label>
                  </div>
                </div>

                <!-- 动作总开关前置到基础页，避免新导入 3D/MMD 一直卡在「只算不演」 -->
                <div v-if="previewTakeoverRenderer" class="shape-sec">
                  <div class="takeover-row" :class="{ on: takeoverOn }" style="margin-bottom:0">
                    <label class="takeover-main">
                      <input type="checkbox" :checked="takeoverOn" :disabled="!!takeoverBlockedBy"
                             @change="setTakeover(($event.target as HTMLInputElement).checked)" />
                      <span>让这只模型真的演动作</span>
                    </label>
                    <small v-if="takeoverBlockedBy" class="takeover-note warn">{{ takeoverBlockedBy }}</small>
                    <small v-else-if="takeoverOn" class="takeover-note ok">摸头、待机等语义动作会按绑定真正驱动身体。</small>
                    <small v-else class="takeover-note">
                      当前为「{{ previewGestureMode === 'shadow' ? '只算不演' : '老链驱动' }}」，新导入模型默认关闭；勾上后立即生效。
                      <strong v-if="strandedBindingCount">已绑定 {{ strandedBindingCount }} 个动作尚未放行。</strong>
                    </small>
                  </div>
                </div>
              </template>

              <!-- 3D / MMD 高级映射与排障 -->
              <template v-else>
                <details v-if="isPreviewPmx" class="shape-adv-box">
                  <summary><span>MMD 表情自测</span><small>{{ faceState ? `支持 ${faceState.emotions.length}/${FACE_TEST_EMOS.length}` : '实时试演' }}</small></summary>
                  <div class="shape-adv-body">
                    <div class="emo-tabs">
                      <button v-for="o in FACE_TEST_EMOS" :key="o.v" class="emo-tab"
                              :class="{ on: postureEmotion === o.v, dim: faceState && !faceEmotionSupported.has(o.v) }"
                              :title="faceEmotionTitle(o.v)" @click="setTestEmotion(o.v)">{{ o.label }}</button>
                    </div>
                    <label class="knob-row">张嘴<input type="range" min="0" max="1" step="0.05" v-model.number="faceMouth"><span class="knob-val">{{ faceMouth.toFixed(2) }}</span></label>
                    <label class="knob-row">精力<input type="range" min="0" max="1" step="0.05" v-model.number="faceEnergy"><span class="knob-val">{{ faceEnergy.toFixed(2) }}</span></label>
                    <label class="knob-row">心情<input type="range" min="-1" max="1" step="0.05" v-model.number="faceMood"><span class="knob-val">{{ faceMood.toFixed(2) }}</span></label>
                    <label class="knob-row">强度<input type="range" min="0" max="1" step="0.05" v-model.number="faceIntensity"><span class="knob-val">{{ faceIntensity.toFixed(2) }}</span></label>
                    <div v-if="faceState" class="face-report">
                      <div>能演 {{ faceState.emotions.length }} / {{ FACE_TEST_EMOS.length }} 种｜眨眼 {{ faceState.blink ? '有' : '无' }}｜口型 {{ faceState.vowels }}/5</div>
                      <div v-if="faceState.active.length">此刻脸上：{{ faceState.active.map((m) => m.name + ' ' + m.value.toFixed(2)).join('、') }}</div>
                      <div v-else class="face-idle">此刻脸上：默认表情。</div>
                      <div v-if="faceState.moodTint" class="face-idle">心情底色：{{ faceState.moodTint > 0 ? '心情好' : '心情低' }} {{ Math.abs(faceState.moodTint).toFixed(2) }}</div>
                      <div v-if="faceState.deadMorphs.length" class="face-idle">实测无效已跳过：{{ faceState.deadMorphs.join('、') }}</div>
                    </div>
                  </div>
                </details>

                <details v-if="isPreviewPmx" class="shape-adv-box">
                  <summary><span>MMD 情绪 → 表情映射</span><small>{{ faceMorphs.length }} 个可用表情</small></summary>
                  <div class="shape-adv-body">
                    <div class="motion-import">
                      <button class="kb ghost" @click="scanFaceMorphs">↻ 重新实测</button>
                      <span v-if="faceScanStatus" class="import-status" style="margin:0">{{ faceScanStatus }}</span>
                    </div>
                    <table v-if="faceMorphs.length" class="sem-table">
                      <thead><tr><th>情绪</th><th>由哪个表情演</th><th></th></tr></thead>
                      <tbody>
                        <tr v-for="o in FACE_TEST_EMOS" :key="o.v" v-show="o.v !== 'neutral'"
                            :class="{ on: postureEmotion === o.v }">
                          <td><b>{{ o.label }}</b></td>
                          <td>
                            <div class="face-bound">
                              <span v-for="n in (faceEmotionMorphs[o.v] || [])" :key="n" class="face-chip">
                                {{ n }}<button class="face-chip-x" title="摘掉" @click="removeFaceEmotionMorph(n)">×</button>
                              </span>
                              <span v-if="!(faceEmotionMorphs[o.v] || []).length" class="face-chip-none">用通用底座</span>
                            </div>
                            <select class="copy-sel" value=""
                                    @change="addFaceEmotionMorph(o.v, ($event.target as HTMLSelectElement).value); ($event.target as HTMLSelectElement).value = ''">
                              <option value="">＋ 加一个…</option>
                              <option v-for="m in faceMorphs" :key="m.name" :value="m.name">{{ faceMorphLabel(m) }}</option>
                            </select>
                          </td>
                          <td><button class="kb ghost bind-btn" @click="previewFaceEmotion(o.v)">试演</button></td>
                        </tr>
                      </tbody>
                    </table>
                    <p class="knob-hint">【整脸】优先于通用底座；一种情绪可组合多个表情零件。</p>
                  </div>
                </details>

                <details v-if="previewTakeoverRenderer" class="shape-adv-box">
                  <summary><span>动作素材库与 AI 生成</span><small>{{ motionCatalog.length }} 条动作</small></summary>
                  <div class="shape-adv-body motion-lib">
                    <p class="knob-hint" style="margin-top:0">
                      <b>VRMA</b> 配 VRM、<b>VMD</b> 配 MMD/PMX（原生不形变）；导入后可在下方「语义动作绑定」中选用。
                    </p>
                    <div class="motion-import">
                      <input ref="motionInput" class="import-file" type="file" accept=".vrma,.vmd" multiple @change="onMotionFilesPicked" />
                      <button class="kb ghost" @click="chooseMotionFiles">{{ motionFiles.length ? `已选 ${motionFiles.length} 个` : '选择动作文件（.vrma / .vmd）' }}</button>
                      <select class="copy-sel motion-scope" v-model="motionScope">
                        <option value="model">只给当前预览的模型</option>
                        <option value="global">给所有模型</option>
                      </select>
                      <button class="kb primary" :disabled="motionBusy || !motionFiles.length" @click="importMotions">{{ motionBusy ? '导入中…' : '导入' }}</button>
                      <button class="kb ghost" @click="refreshMotionCatalog">↻ 刷新</button>
                    </div>
                    <p v-if="motionStatus" class="import-status">{{ motionStatus }}</p>
                    <div class="motion-gen">
                      <div class="motion-import">
                        <input class="sprite-name motion-gen-prompt" v-model="genPrompt" placeholder="描述你想要的动作，比如：开心地点点头" />
                        <select class="copy-sel motion-gen-count" v-model.number="genCount">
                          <option :value="1">生成 1 条</option>
                          <option :value="4">生成 4 条变体</option>
                          <option :value="8">生成 8 条变体</option>
                        </select>
                        <button class="kb primary" :disabled="genBusy || !genPrompt.trim()" @click="generateMotions"><UiIcon name="sparkles" :size="13" /> {{ genBusy ? `生成中…剩 ${genPending}` : '让 AI 生成' }}</button>
                      </div>
                      <p v-if="genStatus" class="import-status">{{ genStatus }}</p>
                    </div>
                    <div class="motion-gen" style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--line)">
                      <p class="knob-hint" style="margin:0 0 6px">
                        <b>从短视频学习动作</b>：上传 2~10 秒单人视频，自动生成 3D（VRMA/VMD）或 Live2D 动作（支持 CPU 轻量模式与 GPU 高精度模式）。
                      </p>
                      <div style="margin:0 0 8px;padding:7px 10px;border-radius:8px;font-size:12px;line-height:1.5;background:rgba(128,128,128,0.08);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px">
                        <span v-if="motionHwPreflight" :style="{ color: motionHwPreflight.severity === 'warn' ? '#d97706' : motionHwPreflight.severity === 'ok' ? '#15803d' : 'inherit' }">
                          {{ motionHwPreflight.clearanceHint }}
                        </span>
                        <span v-else class="knob-hint" style="margin:0">
                          可先检测本机显存，再决定使用 GPU 高精度模式（约需 5~6 GB 显存）或 CPU 模式。
                        </span>
                        <span style="display:flex;gap:6px;flex-shrink:0">
                          <button class="kb ghost mini" :disabled="motionHwBusy" @click="refreshMotionHwPreflight">{{ motionHwBusy ? '检测中…' : '检测配置/显存' }}</button>
                          <button v-if="motionHwPreflight?.ollamaLoadedModels?.length" class="kb ghost mini" :disabled="motionHwBusy" @click="clearOllamaVramForMotion">暂卸 Ollama 腾显存</button>
                        </span>
                      </div>
                      <div class="motion-import" style="flex-wrap:wrap;gap:6px">
                        <input ref="videoMotionInput" class="import-file" type="file" accept="video/mp4,video/webm,video/quicktime,image/gif" @change="onVideoMotionPicked" />
                        <button class="kb ghost" @click="chooseVideoMotionFile">{{ videoMotionFile ? `已选：${videoMotionFile.name}` : '选择短视频（MP4/WebM/GIF）' }}</button>
                        <input class="sprite-name" style="width:130px" v-model="videoMotionName" placeholder="动作名，如：元气招手" />
                        <input class="sprite-name" style="width:68px" type="number" min="0" step="0.5" v-model.number="videoMotionStart" title="起始秒数" placeholder="起(秒)" />
                        <input class="sprite-name" style="width:68px" type="number" min="1" max="12" step="1" v-model.number="videoMotionDuration" title="截取时长(1~12秒)" placeholder="长(秒)" />
                        <select class="copy-sel" v-model="videoMotionBackend" title="提姿引擎选择">
                          <option value="auto">自动引擎（优先 GVHMR）</option>
                          <option value="mediapipe">CPU 模式（不占显存）</option>
                          <option value="gvhmr">GPU 高精度模式（约需 5GB 显存）</option>
                        </select>
                        <select class="copy-sel" v-model="videoMotionSemantic" title="可选语义触发绑定">
                          <option value="">不限语义（加入自由池）</option>
                          <option value="wave">打招呼 / 挥手 (wave)</option>
                          <option value="idle">挂机待机 (idle)</option>
                          <option value="happy">开心庆祝 (happy)</option>
                          <option value="nod">点头回应 (nod)</option>
                          <option value="think">思考托腮 (think)</option>
                          <option value="shy">害羞反应 (shy)</option>
                        </select>
                      </div>
                      <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:6px">
                        <label style="font-size:12px;display:flex;align-items:center;gap:4px"><input type="checkbox" v-model="videoMotionWantVrma" /> 3D VRMA</label>
                        <label style="font-size:12px;display:flex;align-items:center;gap:4px"><input type="checkbox" v-model="videoMotionWantVmd" /> MMD VMD</label>
                        <label style="font-size:12px;display:flex;align-items:center;gap:4px"><input type="checkbox" v-model="videoMotionWantLive2d" /> Live2D motion3</label>
                        <button class="kb primary" :disabled="videoMotionBusy || !videoMotionFile" @click="extractMotionFromVideo">
                          {{ videoMotionBusy ? '提取编译中…' : '提取并保存动作' }}
                        </button>
                      </div>
                      <p v-if="videoMotionStatus" class="import-status">{{ videoMotionStatus }}</p>
                    </div>
                    <p v-if="!motionCatalog.length" class="placeholder">动作库还是空的。</p>
                    <template v-else>
                      <div class="scope-bulk">
                        <button class="kb ghost mini" :disabled="!!scopeBusy || !modelScopedCount" @click="makeAllMotionsGlobal">
                          全部设为所有模型可用
                        </button>
                        <small v-if="modelScopedCount">还有 {{ modelScopedCount }} 条只绑在特定模型上。</small>
                        <small v-else>整个动作库对所有模型均可用。</small>
                      </div>
                      <table class="motion-table">
                        <thead><tr><th>动作</th><th>格式</th><th>配哪种身体</th><th>适用范围</th><th></th></tr></thead>
                        <tbody>
                          <tr v-for="item in motionCatalog" :key="item.source.assetId">
                            <td>{{ item.source.originalFileName }}</td>
                            <td class="motion-fmt">{{ item.source.format }}</td>
                            <td>
                              {{ motionFitOf(item.source.format).body }}
                              <span class="sem-tag" :class="motionFitOf(item.source.format).native ? 'prov-user_mapped' : 'prov-fallback'">
                                {{ motionFitOf(item.source.format).native ? '原生' : '需重定向' }}
                              </span>
                            </td>
                            <td class="motion-scope-cell">
                              <span>{{ motionScopeLabel(item) }}</span>
                              <button
                                class="kb ghost mini"
                                :disabled="scopeBusy === item.source.assetId"
                                @click="setMotionScope(item, item.binding.globallyAvailable ? 'model' : 'global')"
                              >{{ item.binding.globallyAvailable ? '收回到本模型' : '对所有模型开放' }}</button>
                            </td>
                            <td>
                              <button
                                class="kb ghost mini danger"
                                :disabled="scopeBusy === item.source.assetId"
                                @click="deleteMotion(item)"
                              >删除</button>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </template>
                  </div>
                </details>
              </template>
            </template>

            <!-- ✨ P3：自主学动作（联动 rana 收藏发现动作灵感 + 2D AI 额度总开关，全形态共用） -->
            <details v-if="motionLearnState" class="shape-adv-box">
              <summary>
                <span>自动发现动作灵感</span>
                <small>{{ motionLearnState.prefs.enabled ? `今日余 ${motionLearnState.quotaRemaining} 次` : '默认关闭' }}</small>
              </summary>
              <div class="shape-adv-body motion-lib">
                <p class="knob-hint" style="margin-top:0">
                  全部开关默认关闭，严禁静默消耗额度；开启后可定期或手动从你的 <b>rana 收藏库</b>（B站/抖音）筛选可爱手势舞/动作灵感，由你点头后再学习并记入回忆星空。
                </p>
                <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-bottom:8px">
                  <label style="font-size:12px;display:flex;align-items:center;gap:4px">
                    <input type="checkbox" :checked="motionLearnState.prefs.enabled" @change="updateMotionLearnPref({ enabled: ($event.target as HTMLInputElement).checked })" />
                    开启自主学动作总开关
                  </label>
                  <label style="font-size:12px;display:flex;align-items:center;gap:4px">
                    <input type="checkbox" :checked="motionLearnState.prefs.fromRana" @change="updateMotionLearnPref({ fromRana: ($event.target as HTMLInputElement).checked })" />
                    从 rana 收藏发现灵感
                  </label>
                  <label style="font-size:12px;display:flex;align-items:center;gap:4px">
                    <input type="checkbox" :checked="motionLearnState.prefs.allow2dAiGen" @change="updateMotionLearnPref({ allow2dAiGen: ($event.target as HTMLInputElement).checked })" />
                    允许 2D 额度学习
                  </label>
                  <label style="font-size:12px;display:flex;align-items:center;gap:4px">
                    每日上限
                    <input type="number" min="1" max="5" style="width:46px" class="sprite-name" :value="motionLearnState.prefs.dailyQuotaMax" @change="updateMotionLearnPref({ dailyQuotaMax: Number(($event.target as HTMLInputElement).value) || 1 })" />
                    次
                  </label>
                </div>
                <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
                  <button class="kb primary" :disabled="motionLearnBusy || !motionLearnState.ranaReady" @click="scanRanaMotionIdeas">
                    {{ motionLearnBusy ? '扫描收藏中…' : '从收藏中查找动作灵感' }}
                  </button>
                  <small class="knob-hint" style="margin:0">{{ motionLearnState.ranaReady ? 'rana 已连接' : 'rana 未连接或隐私模式开启中' }}</small>
                </div>
                <p v-if="motionLearnMsg" class="import-status">{{ motionLearnMsg }}</p>
                <div v-if="motionLearnState.ideas.filter((i) => i.status !== 'dismissed').length" class="pk-list">
                  <div v-for="idea in motionLearnState.ideas.filter((i) => i.status !== 'dismissed')" :key="idea.id" class="pk-row" style="flex-direction:column;align-items:stretch;gap:4px">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                      <span class="pk-label" style="width:auto">[{{ idea.platform }}] {{ idea.title }}</span>
                      <span class="at-pill">{{ idea.suggestedLabel }} ({{ idea.suggestedSlot }})</span>
                    </div>
                    <small class="knob-hint" style="margin:0">{{ idea.why }} <a v-if="idea.url" :href="idea.url" target="_blank" rel="noreferrer">查看原链接 ↗</a></small>
                    <div style="display:flex;gap:6px;align-items:center">
                      <template v-if="idea.status === 'pending'">
                        <button class="kb primary mini" @click="actOnMotionIdea(idea.id, 'learn')">批准学习</button>
                        <button class="kb ghost mini" @click="actOnMotionIdea(idea.id, 'dismiss')">先跳过</button>
                      </template>
                      <template v-else>
                        <span class="at-pill">已批准</span>
                        <button v-if="idea.learnedPrompt" class="kb ghost mini" @click="copyPrompt(idea.id, idea.learnedPrompt)">
                          {{ copiedKey === idea.id ? '已复制动作提示词' : '复制 2D 图生视频提示词' }}
                        </button>
                      </template>
                    </div>
                  </div>
                </div>
                <p v-else class="placeholder">还没有待看的动作灵感，点上面按钮从收藏里逛一逛吧。</p>
              </div>
            </details>

            <!-- 通用高级项：语义动作绑定（Live2D / 3D / MMD 在高级页按需展开） -->
            <details v-if="!isPreviewSprite && !isPreviewIki && !isPreviewJ4 && shapeMode === 'advanced'" class="shape-adv-box">
              <summary><span>语义动作绑定</span><small>{{ bindableClips.length }} 个可绑片段</small></summary>
              <div class="shape-adv-body sem-bind">
                <p class="knob-hint" style="margin-top:0">
                  指定某个语义动作由哪个片段来演，选定即生效，压过 AI 名字推测。
                </p>
                <div v-if="previewTakeoverRenderer" class="takeover-row" :class="{ on: takeoverOn }">
                  <label class="takeover-main">
                    <input type="checkbox" :checked="takeoverOn" :disabled="!!takeoverBlockedBy"
                           @change="setTakeover(($event.target as HTMLInputElement).checked)" />
                    <span>让这只模型真的演动作</span>
                  </label>
                  <small v-if="takeoverBlockedBy" class="takeover-note warn">{{ takeoverBlockedBy }}</small>
                  <small v-else-if="takeoverOn" class="takeover-note ok">摸头、待机等会按下面绑定真正演出来。</small>
                  <small v-else class="takeover-note">
                    当前「{{ previewGestureMode === 'shadow' ? '只算不演' : '老链驱动' }}」，勾上后生效。
                  </small>
                </div>
                <p v-if="!capabilityView" class="placeholder">正在读取这个模型的动作清单。</p>
                <p v-else-if="!bindableClips.length" class="placeholder">
                  这个模型还没有可绑定的动作片段。<span v-if="!capabilityView.reported">桌宠加载过这只形象后，清单才会出现。</span>
                </p>
                <div v-else-if="autoBindablePreview.length" class="auto-bind">
                  <div class="auto-bind-head">
                    <span>可按片段名补 {{ autoBindablePreview.length }} 条绑定。</span>
                    <button class="kb ghost" @click="showAutoBindPlan = !showAutoBindPlan">
                      {{ showAutoBindPlan ? '收起' : '先看方案' }}
                    </button>
                    <button class="kb ghost" @click="autoBindByName"><UiIcon name="wand" :size="13" /> 按名字批量绑定</button>
                  </div>
                  <ul v-if="showAutoBindPlan" class="auto-bind-plan">
                    <li v-for="item in autoBindablePreview" :key="item.semantic">
                      <b>{{ semanticLabel(item.semantic) }}</b>
                      <span class="arrow">←</span>
                      <span>{{ clipDisplayName(item.resource) }}</span>
                      <small>命中「{{ item.matched }}」</small>
                      <span v-if="item.shared" class="sem-tag prov-fallback">共用</span>
                    </li>
                  </ul>
                </div>
                <p v-if="bodyFitHint" class="body-fit-warn"><UiIcon name="alert-triangle" :size="13" /> 这只模型和人形动作不太合得来：{{ bodyFitHint }}</p>
                <table v-if="bindableClips.length || accentMorphs.length" class="sem-table">
                  <thead><tr><th>动作</th><th>由谁来演</th><th>配的表情</th><th>当前生效</th><th></th></tr></thead>
                  <tbody>
                    <tr v-for="s in SEMANTIC_LABELS" :key="s.v">
                      <td>
                        <b>{{ s.label }}</b>
                        <small v-if="s.hint">{{ s.hint }}</small>
                      </td>
                      <td>
                        <select class="copy-sel" :value="boundBySemantic.get(s.v) || ''" @change="bindSemantic(s.v, ($event.target as HTMLSelectElement).value)">
                          <option value="">— 交给自动推测 —</option>
                          <optgroup label="肢体动作">
                            <option v-for="clip in bindableClips" :key="clip.name" :value="clip.name">{{ clipLabel(clip) }}</option>
                          </optgroup>
                          <optgroup v-if="accentMorphs.length" label="表情点睛（演一下就收）">
                            <option v-for="m in accentMorphs" :key="m.name" :value="m.name">{{ faceMorphLabel(m) }}</option>
                          </optgroup>
                        </select>
                      </td>
                      <td>
                        <div v-if="facesFor(s.v).length" class="face-bound">
                          <span v-for="f in facesFor(s.v)" :key="f" class="face-chip">
                            {{ f }}<button class="face-chip-x" title="摘掉" @click="removeFaceFromAction(s.v, f)">×</button>
                          </span>
                        </div>
                        <select v-if="accentMorphs.length && effectiveResource(s.v)" class="copy-sel" value=""
                                @change="addFaceToAction(s.v, ($event.target as HTMLSelectElement).value); ($event.target as HTMLSelectElement).value = ''">
                          <option value="">＋ 配一张脸…</option>
                          <option v-for="m in accentMorphs" :key="m.name" :value="m.name">{{ faceMorphLabel(m) }}</option>
                        </select>
                        <span v-else-if="accentMorphs.length" class="face-chip-none">先选动作</span>
                      </td>
                      <td class="sem-eff">
                        <template v-if="bindingStatusBySemantic.get(s.v)?.resource">
                          <span class="sem-res">{{ clipDisplayName(bindingStatusBySemantic.get(s.v)!.resource) }}</span>
                          <span class="sem-tag" :class="'prov-' + bindingStatusBySemantic.get(s.v)!.provenance">
                            {{ bindingStatusBySemantic.get(s.v)!.provenance === 'user_mapped' ? '你指定的'
                              : bindingStatusBySemantic.get(s.v)!.provenance === 'ai_classified' ? 'AI 猜的' : '自动' }}
                          </span>
                          <span v-if="bindingStatusBySemantic.get(s.v)!.status === 'fallback'" class="sem-tag prov-fallback">
                            借用「{{ bindingStatusBySemantic.get(s.v)!.fallbackFrom }}」
                          </span>
                        </template>
                        <span v-else class="sem-none">没有实现</span>
                      </td>
                      <td><button class="kb ghost bind-btn" @click="previewSemantic(s.v)">试播</button></td>
                    </tr>
                  </tbody>
                </table>
                <p v-if="bindingStatus" class="knob-hint">{{ bindingStatus }}</p>
              </div>
            </details>
          </div>

          <!-- 右：当前形态的真预览。画布固定覆盖全窗口，只在 target 框内渲染，不挡控制台操作。 -->
          <div class="shape-stage-area">
            <div class="shape-stage" ref="previewBox" :style="cardBoxStyle" @mousemove="onPreviewStageMove" @mouseleave="onPreviewStageLeave">
              <div class="rsv rsv-top" :style="{ height: topReservePx + 'px' }"><span>气泡预留</span></div>
              <div class="rsv rsv-bot" :style="{ height: botReservePx + 'px' }"><span>字幕 / 输入栏预留</span></div>
              <div class="card-rz" @pointerdown="cardRzDown" @pointermove="cardRzMove" @pointerup="cardRzUp" title="拖动改卡片大小"></div>
              <Live2DStage v-if="isPreviewLive2D" ref="stageRef" class="admin-stage" :model-url="previewUrl" :target="previewBox" :mouth="0" :emotion="postureEmotion"
                           :mood="0" :crop-h="cardCfg.h" :full-h="previewFullH" :avatar-map="previewAvatarMap" :sway-cfg="swayCfg" :frame-cfg="frameCfg" :posture-cfg="postureCfg" :hide-parts="hideParts" :flash-part-id="flashPartId" :exclude-motions="excludeM" />
              <J4Stage v-else-if="isPreviewJ4" ref="stageRef" preview :target="previewBox" :bust="j4Bust"
                       :frame-cfg="frameCfg" :full-h="previewFullH" :crop-h="cardCfg.h" :poke-nonce="j4Poke"
                       :recording="j4State === '倾听'" :thinking="j4State === '思考'" :speaking="j4State === '回答'" />
              <IkiStage v-else-if="isPreviewIki" ref="stageRef" class="admin-stage" :model-url="previewUrl" :target="previewBox" :bust="previewIkiBust"
                        :mouth="previewIkiSpeaking ? 0.72 : 0" :emotion="postureEmotion" :mood="0" :crop-h="cardCfg.h" :full-h="previewFullH"
                        :poke-nonce="previewIkiPoke" :idle-act="previewIkiIdleAct" :cursor="previewSpriteCursor" :frame-cfg="frameCfg" :sway-cfg="swayCfg" />
              <MmdStage v-else-if="isPreviewPmx" ref="stageRef" class="admin-three-stage" :model-url="previewUrl" :target="previewBox" :bust="false" :full-h="previewFullH" :mouth="faceMouth" :emotion="postureEmotion" :intensity="faceIntensity" :energy="faceEnergy" :mood="faceMood" :avatar-map="previewFaceMap" :tuning="threeCfg" @capabilities="reportPreviewCapabilities" />
              <SpriteStage v-else-if="isPreviewSprite" ref="stageRef" :model-url="previewUrl" :target="previewBox" :bust="previewSpriteBust"
                           :emotion="postureEmotion" :thinking="false" :speaking="previewSpriteSpeaking" :mouth="previewSpriteSpeaking ? 0.65 : 0"
                           :listening="false" :working="false" :poke-nonce="previewSpritePoke" :typing-beat="previewSpriteTap"
                           :manual-state="previewSpriteManualState"
                           :cursor="previewSpriteCursor" :frame-cfg="frameCfg" @capabilities="onPreviewSpriteCapabilities" />
              <ThreeStage v-else-if="isPreviewThree" ref="stageRef" class="admin-three-stage" :model-url="previewUrl" :target="previewBox" :full-h="previewFullH" :emotion="postureEmotion" :mouth="0" :energy="faceEnergy" :mood="faceMood" :intensity="faceIntensity" :tuning="threeCfg" @capabilities="reportPreviewCapabilities" />
            </div>
            <div v-if="isPreviewSprite" style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-top:10px">
              <button type="button" class="wx-btn sm" @click="triggerPreviewSpriteTap"><UiIcon name="activity" :size="12" /> 试敲键</button>
              <button type="button" class="wx-btn sm" :class="{ primary: previewSpriteSpeaking }" @click="previewSpriteSpeaking = !previewSpriteSpeaking">
                <UiIcon name="volume" :size="12" /> {{ previewSpriteSpeaking ? '停说话' : '试说话' }}
              </button>
              <button type="button" class="wx-btn sm" @click="previewSpritePoke++"><UiIcon name="heart" :size="12" /> 试摸头</button>
            </div>
          </div>
        </div>
      </div>
</template>
