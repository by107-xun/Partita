<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type { PersonaCard, ServerToClient, StyleSampleView } from "../../shared/protocol";
import { getAvatarOptions } from "../avatars";
import { appMdHm } from "../utils/time";
import UiIcon from "../components/UiIcon.vue";
import PetSoulRelationshipCard from "./PetSoulRelationshipCard.vue";
import { parseTavernCard } from "./tavernCard";

const props = defineProps<{
  connected: boolean;
  active: boolean;
  personaCards: PersonaCard[];
  personaActiveId: string;
  activeCardName: string;
}>();
const emit = defineEmits<{
  send: [msg: unknown];
}>();
function wsSend(msg: unknown) { emit("send", msg); }

const avatarOpts = computed(() => getAvatarOptions());
const personaSubTab = ref<"cards" | "mirror" | "soul">("cards");

const styleSamples = ref<StyleSampleView[]>([]);
const styleAnchors = ref(0);
const styleLine = ref("");
function pinStyle(id: number, on: boolean) { wsSend({ type: "set_style_anchor", payload: { id, on } }); }
function dropStyle(id: number) { wsSend({ type: "delete_style_sample", payload: { id } }); }
function shortWhen(iso: string): string {
  return appMdHm(iso);
}

const cardSel = ref("default");
const cardDraft = reactive({ name: "", personality: "", speakingStyle: "", background: "", examples: "", greeting: "", avatarUrl: "", memoryScope: "shared" as "shared" | "isolated" });
const cardReadonly = computed(() => cardSel.value === "default");
const pcardImportMsg = ref("");
function loadCardDraft() {
  const c = props.personaCards.find((x) => x.id === cardSel.value);
  cardDraft.name = c?.name ?? ""; cardDraft.personality = c?.personality ?? "";
  cardDraft.speakingStyle = c?.speakingStyle ?? ""; cardDraft.background = c?.background ?? ""; cardDraft.examples = c?.examples ?? "";
  cardDraft.greeting = c?.greeting ?? ""; cardDraft.avatarUrl = c?.avatarUrl ?? "";
  cardDraft.memoryScope = c?.memoryScope === "isolated" ? "isolated" : "shared";
}
watch(cardSel, (v) => { if (v !== "") loadCardDraft(); });
function personaNew(basePersonality = "") {
  cardSel.value = "";
  cardDraft.name = ""; cardDraft.personality = basePersonality;
  cardDraft.speakingStyle = ""; cardDraft.background = ""; cardDraft.examples = "";
  cardDraft.greeting = ""; cardDraft.avatarUrl = ""; cardDraft.memoryScope = "shared";
  pcardImportMsg.value = "";
}
async function importTavern(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseTavernCard(file.name, bytes);
    if (!parsed) { pcardImportMsg.value = `「${file.name}」里没找到角色卡数据（要 SillyTavern 的 PNG 卡或 .json 卡）`; return; }
    personaNew(parsed.personality);
    cardDraft.name = parsed.name;
    cardDraft.background = parsed.background;
    cardDraft.greeting = parsed.greeting;
    cardDraft.examples = parsed.examples;
    pcardImportMsg.value = `已读入「${parsed.name}」——检查/改一改，点「保存新卡」才算数`;
  } catch {
    pcardImportMsg.value = "读文件失败，换个文件试试";
  }
}
function personaNewFromDefault() {
  const def = props.personaCards.find((c) => c.id === "default");
  personaNew(def?.personality ?? "");
  cardDraft.name = "我的人格卡";
}
function personaSave() {
  if (cardReadonly.value) return;
  wsSend({ type: "save_persona_card", payload: { card: {
    id: cardSel.value, name: cardDraft.name, personality: cardDraft.personality,
    speakingStyle: cardDraft.speakingStyle, background: cardDraft.background, examples: cardDraft.examples,
    greeting: cardDraft.greeting, avatarUrl: cardDraft.avatarUrl, memoryScope: cardDraft.memoryScope, updatedAt: "",
  } } });
}
function personaDelete() {
  if (cardReadonly.value || !cardSel.value) return;
  if (!window.confirm(`删掉人格卡「${cardDraft.name || "未命名"}」？删了就找不回来了。`)) return;
  wsSend({ type: "delete_persona_card", payload: { id: cardSel.value } });
  cardSel.value = "default";
}
function personaActivate(id: string) { wsSend({ type: "set_active_persona_card", payload: { id } }); }

function refresh() {
  wsSend({ type: "get_persona_cards" });
  wsSend({ type: "get_style_samples" });
}

function handleMessage(msg: ServerToClient) {
  if (msg.type === "style_samples") {
    styleSamples.value = msg.payload.samples;
    styleAnchors.value = msg.payload.anchors;
    styleLine.value = msg.payload.styleLine;
  }
}

defineExpose({ handleMessage, refresh });
</script>

<template>
      <div class="at-page" v-show="props.active">
        <header class="at-page-head">
          <div class="at-page-title-group">
            
            <h2 class="at-page-title">
              <span class="at-ic-badge accent"><UiIcon name="sparkles" :size="16" /></span>
              人格与关系
            </h2>
            <p class="at-page-sub">当前启用：<b>{{ activeCardName }}</b> · 自定义性格、说话语气、关系熟稔度与只读内心档案</p>
          </div>
          <nav class="at-seg" role="tablist">
            <button type="button" class="at-seg-btn" :class="{ on: personaSubTab === 'cards' }" @click="personaSubTab = 'cards'">
              <UiIcon name="book-heart" :size="13" /> 人格卡 <span class="at-seg-count">{{ personaCards.length }}</span>
            </button>
            <button type="button" class="at-seg-btn" :class="{ on: personaSubTab === 'mirror' }" @click="personaSubTab = 'mirror'">
              <UiIcon name="message-circle" :size="13" /> 语气镜子 <span class="at-seg-count">{{ styleSamples.length }}</span>
            </button>
            <button type="button" class="at-seg-btn" :class="{ on: personaSubTab === 'soul' }" @click="personaSubTab = 'soul'">
              <UiIcon name="heart" :size="13" /> 关系与内心
            </button>
          </nav>
        </header>

        <section v-if="personaSubTab === 'cards'" class="at-card">
          <p class="at-card-desc">自定义它的性格、说话方式与背景设定；基础安全规则始终生效，切换后下一句即生效。</p>
          <div class="pcard-layout">
            <div class="pcard-list">
              <div v-for="c in personaCards" :key="c.id" class="pcard-item" :class="{ sel: cardSel === c.id }" @click="cardSel = c.id">
                <b>{{ c.name }}</b>
                <span v-if="personaActiveId === c.id" class="pcard-on">启用中</span>
                <button v-else class="pcard-use" @click.stop="personaActivate(c.id)">启用</button>
              </div>
              <div v-if="cardSel === ''" class="pcard-item sel"><b>{{ cardDraft.name || "（新卡·未保存）" }}</b></div>
              <button class="pcard-new" @click="personaNew()">＋ 新建人格卡</button>
              <label class="pcard-new pcard-import"><UiIcon name="upload" :size="13" /> 导入酒馆卡（PNG/JSON）
                <input type="file" accept=".png,.json" hidden @change="importTavern" />
              </label>
              <p v-if="pcardImportMsg" class="pcard-import-msg">{{ pcardImportMsg }}</p>
            </div>
            <div class="pcard-form">
              <p v-if="cardReadonly" class="hint">内置默认人格只读；点下方「以它为底稿新建」即可自定义修改。</p>
              <label class="pcard-field"><span>卡片名 / 角色名</span>
                <input :disabled="cardReadonly" v-model="cardDraft.name" placeholder="比如：傲娇学姐 / 沉稳管家 / 元气妹妹…" />
              </label>
              <label class="pcard-field"><span>人设与性格</span>
                <textarea :disabled="cardReadonly" v-model="cardDraft.personality" rows="7" placeholder="性格、脾气、在意的事情…"></textarea>
              </label>
              <label class="pcard-field"><span>说话方式（可空）</span>
                <textarea :disabled="cardReadonly" v-model="cardDraft.speakingStyle" rows="3" placeholder="语气、口头禅、分寸…"></textarea>
              </label>
              <label class="pcard-field"><span>背景设定（可空）</span>
                <textarea :disabled="cardReadonly" v-model="cardDraft.background" rows="3" placeholder="角色背景…"></textarea>
              </label>
              <label class="pcard-field"><span>示例台词（可空，一行一句）</span>
                <textarea :disabled="cardReadonly" v-model="cardDraft.examples" rows="3" placeholder="它只学语气，不照抄台词"></textarea>
              </label>
              <label class="pcard-field"><span>开场白（可空）</span>
                <textarea :disabled="cardReadonly" v-model="cardDraft.greeting" rows="2" placeholder="启用这张卡时说的第一句"></textarea>
              </label>
              <label class="pcard-field"><span>绑定形象（可选）</span>
                <select :disabled="cardReadonly" v-model="cardDraft.avatarUrl">
                  <option value="">不绑定（保持当前形象）</option>
                  <option v-for="o in avatarOpts" :key="o.url" :value="o.url">{{ o.label }}</option>
                </select>
              </label>
              <label class="pcard-field"><span>记忆视野（防串戏）</span>
                <select :disabled="cardReadonly" v-model="cardDraft.memoryScope">
                  <option value="shared">共享全部人生记忆（默认：记得所有喜好、经历与人脉）</option>
                  <option value="isolated">独立角色视野（仅保留称呼与雷区，不翻私人经历）</option>
                </select>
              </label>
              <div class="pcard-actions">
                <template v-if="cardReadonly">
                  <button class="pcard-save" @click="personaNewFromDefault()">以它为底稿新建</button>
                </template>
                <template v-else>
                  <button class="pcard-save" :disabled="!cardDraft.name.trim() && !cardDraft.personality.trim()" @click="personaSave()">{{ cardSel ? "保存修改" : "保存新卡" }}</button>
                  <button v-if="cardSel" class="pcard-del" @click="personaDelete()">删除这张卡</button>
                </template>
              </div>
            </div>
          </div>
        </section>

        <section v-else-if="personaSubTab === 'mirror'" class="at-card mirror" style="margin-top:0">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="message-circle" :size="15" /> 语气镜子</h3>
            <span class="at-pill">已钉 {{ styleAnchors }} 句</span>
          </div>
          <p class="at-card-desc">
            它会拿最近说过的话当语气参照。点「这句像你」把满意的钉住，钉住的会长期保留并优先参照。
          </p>
          <p class="hint mirror-soul">
            <b>当前自我语气印象：</b>{{ styleLine || "（还没形成）" }}
            <span v-if="!styleAnchors" class="mirror-lock">—— 尚未钉住样本，暂不自动改写。</span>
          </p>
          <p v-if="!styleSamples.length" class="at-empty">还没攒到样本，聊一会儿就会出现。</p>
          <div v-for="s in styleSamples" :key="s.id" class="mirror-item" :class="{ pinned: s.anchored }">
            <div class="mirror-text">{{ s.content }}</div>
            <div class="mirror-side">
              <span class="mirror-when">{{ shortWhen(s.createdAt) }}</span>
              <button class="mirror-pin" :class="{ on: s.anchored }" @click="pinStyle(s.id, !s.anchored)">
                <UiIcon name="pin" :size="12" /> {{ s.anchored ? "已钉住" : "这句像你" }}
              </button>
              <button class="mirror-del" @click="dropStyle(s.id)">删掉</button>
            </div>
          </div>
        </section>

        <section v-else class="at-card">
          <PetSoulRelationshipCard :active="props.active && personaSubTab === 'soul'" />
        </section>
      </div>
</template>
