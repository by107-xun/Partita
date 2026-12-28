<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

type ParcelStatus = "waiting_arrival" | "ready_for_pickup" | "picked_up";
type TrackingProviderId = "none" | "kuaidi100" | "kdniao" | "alicloud" | "alapi";

interface ParcelItem {
  id: string;
  trackingNo?: string;
  carrier?: string;
  itemSummary?: string;
  pickupCode?: string;
  station?: string;
  status: ParcelStatus;
  origins: string[];
  lastNote: string;
  lastTrace?: string;
  lastTraceTime?: string;
  updatedAt: number;
}

interface TrackingStatusView {
  provider: TrackingProviderId;
  configured: boolean;
  hasCustomerId: boolean;
  phoneLast4Set: boolean;
}

const props = defineProps<{ active: boolean }>();

const API_BASE = `http://127.0.0.1:${BRAIN_PORT}/api/parcels`;
const parcels = ref<ParcelItem[]>([]);
const tracking = ref<TrackingStatusView>({ provider: "none", configured: false, hasCustomerId: false, phoneLast4Set: false });
const loading = ref(false);
const polling = ref(false);
const notice = ref("");
const showPicked = ref(false);
const showTrackCfg = ref(false);

const cfgProvider = ref<TrackingProviderId>("kuaidi100");
const cfgApiKey = ref("");
const cfgCustomerId = ref("");
const cfgPhoneLast4 = ref("");

const inTracking = ref("");
const inPickupCode = ref("");
const inStation = ref("");
const inItem = ref("");

const readyList = computed(() => parcels.value.filter((p) => p.status === "ready_for_pickup"));
const waitingList = computed(() => parcels.value.filter((p) => p.status === "waiting_arrival"));
const pickedList = computed(() => parcels.value.filter((p) => p.status === "picked_up"));

function providerLabel(p: TrackingProviderId): string {
  const map: Record<TrackingProviderId, string> = {
    none: "未配置",
    kuaidi100: "快递100",
    kdniao: "快递鸟",
    alicloud: "阿里云AppCode",
    alapi: "ALAPI",
  };
  return map[p] || p;
}

async function fetchParcels(): Promise<void> {
  loading.value = true;
  try {
    const res = await fetch(API_BASE);
    const data = await res.json();
    if (data?.ok && Array.isArray(data.parcels)) parcels.value = data.parcels;
    if (data?.tracking) {
      tracking.value = data.tracking;
      if (data.tracking.provider && data.tracking.provider !== "none") cfgProvider.value = data.tracking.provider;
    }
  } catch {
    notice.value = "读取快递台账失败，请确认大脑正在运行。";
  } finally {
    loading.value = false;
  }
}

async function saveTrackConfig(): Promise<void> {
  loading.value = true;
  try {
    const res = await fetch(`${API_BASE}/tracking-config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: cfgProvider.value,
        ...(cfgApiKey.value.trim() ? { apiKey: cfgApiKey.value.trim() } : {}),
        ...(cfgCustomerId.value.trim() ? { customerId: cfgCustomerId.value.trim() } : {}),
        phoneLast4: cfgPhoneLast4.value.trim(),
      }),
    });
    const data = await res.json();
    if (data?.ok) {
      if (data.tracking) tracking.value = data.tracking;
      cfgApiKey.value = "";
      notice.value = tracking.value.configured
        ? `已启用「${providerLabel(tracking.value.provider)}」自动查物流（在途每 2 小时自动查，到站立刻提醒）。`
        : "已保存配置。";
      showTrackCfg.value = false;
    } else {
      notice.value = data?.message || "保存失败。";
    }
  } catch {
    notice.value = "保存物流查询配置失败。";
  } finally {
    loading.value = false;
  }
}

async function pollNow(id?: string): Promise<void> {
  polling.value = true;
  try {
    const res = await fetch(`${API_BASE}/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...(id ? { id } : {}), force: true }),
    });
    const data = await res.json();
    if (data?.ok) {
      if (Array.isArray(data.parcels)) parcels.value = data.parcels;
      const s = data.summary;
      if (s?.errors?.length && !s.checked) {
        notice.value = `查物流提示：${s.errors[0]}`;
      } else if (s) {
        notice.value = `已查 ${s.checked} 件单号（新到站 ${s.arrived}、新签收 ${s.pickedUp}${s.errors?.length ? `，异常：${s.errors[0]}` : ""}）。`;
      }
    }
  } catch {
    notice.value = "查物流请求失败。";
  } finally {
    polling.value = false;
  }
}

async function addParcel(): Promise<void> {
  if (!inTracking.value.trim() && !inPickupCode.value.trim() && !inItem.value.trim()) return;
  loading.value = true;
  try {
    const res = await fetch(`${API_BASE}/upsert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        trackingNo: inTracking.value.trim(),
        pickupCode: inPickupCode.value.trim(),
        station: inStation.value.trim(),
        itemSummary: inItem.value.trim(),
      }),
    });
    const data = await res.json();
    if (data?.ok && Array.isArray(data.parcels)) {
      parcels.value = data.parcels;
      inTracking.value = "";
      inPickupCode.value = "";
      inStation.value = "";
      inItem.value = "";
      notice.value = "已登记快递记录。";
    } else {
      notice.value = data?.message || "登记失败。";
    }
  } catch {
    notice.value = "登记快递失败。";
  } finally {
    loading.value = false;
  }
}

async function markPicked(id: string): Promise<void> {
  loading.value = true;
  try {
    const res = await fetch(`${API_BASE}/pickup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = await res.json();
    if (data?.ok && Array.isArray(data.parcels)) {
      parcels.value = data.parcels;
      notice.value = "已标记为签收/已取件。";
    }
  } catch {
    notice.value = "操作失败。";
  } finally {
    loading.value = false;
  }
}

async function removeParcel(id: string): Promise<void> {
  loading.value = true;
  try {
    const res = await fetch(`${API_BASE}/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = await res.json();
    if (data?.ok && Array.isArray(data.parcels)) {
      parcels.value = data.parcels;
    }
  } catch {
    notice.value = "删除失败。";
  } finally {
    loading.value = false;
  }
}

function originText(origins: string[]): string {
  const map: Record<string, string> = { screenshot: "截图自动识别", notify: "通知联动", audio: "现场播报", manual: "手动登记" };
  return origins.map((o) => map[o] || o).join(" + ");
}

watch(() => props.active, (on) => { if (on) void fetchParcels(); });
onMounted(() => { if (props.active) void fetchParcels(); });
</script>

<template>
  <section class="at-card pb-card">
    <div class="at-card-head">
      <div>
        <h3 class="at-card-title"><UiIcon name="inbox" :size="15" /> 快递取件管家</h3>
        <p class="pb-desc">
          手机截取订单或物流页自动记录单号，到站收到取件码后汇总提醒，签收后自动归档。
        </p>
      </div>
      <div class="pb-head-acts">
        <button v-if="tracking.configured" class="pb-btn primary" :disabled="polling" @click="pollNow()">
          <UiIcon name="refresh" :size="13" /> {{ polling ? "查件中…" : "查全部物流" }}
        </button>
        <button class="pb-btn" @click="showTrackCfg = !showTrackCfg">
          {{ tracking.configured ? `查单：${providerLabel(tracking.provider)}` : "配置自动查物流" }}
        </button>
        <button class="pb-btn" :disabled="loading" @click="fetchParcels">
          <UiIcon name="refresh" :size="13" /> 刷新
        </button>
      </div>
    </div>

    <div v-if="showTrackCfg" class="pb-cfg">
      <div class="pb-cfg-row">
        <select v-model="cfgProvider" class="pb-input sm">
          <option value="kuaidi100">快递100（需 Key + Customer）</option>
          <option value="kdniao">快递鸟（需 ID + ApiKey）</option>
          <option value="alicloud">阿里云市场（仅 AppCode）</option>
          <option value="alapi">ALAPI（仅 Token）</option>
          <option value="none">关闭自动查单（仅靠截图/通知）</option>
        </select>
        <input v-if="cfgProvider !== 'none'" v-model="cfgApiKey" class="pb-input" type="password" placeholder="API Key / AppCode / Token（留空保持已存）" />
        <input v-if="cfgProvider === 'kuaidi100' || cfgProvider === 'kdniao'" v-model="cfgCustomerId" class="pb-input sm" placeholder="Customer / EBusinessID" />
        <input v-if="cfgProvider !== 'none'" v-model="cfgPhoneLast4" class="pb-input xs" maxlength="4" placeholder="手机后4位(顺丰用)" />
        <button class="pb-btn primary" :disabled="loading" @click="saveTrackConfig">保存</button>
      </div>
      <small class="pb-meta">密钥仅保存在本机。自动查单可更新到站与签收状态，取件码仍通过截图或通知获取。</small>
    </div>

    <div class="pb-add-row">
      <input v-model="inTracking" class="pb-input" placeholder="快递单号（可选，如 SF1234…）" @keydown.enter="addParcel" />
      <input v-model="inPickupCode" class="pb-input sm" placeholder="取件码（如 3-2-1048）" @keydown.enter="addParcel" />
      <input v-model="inStation" class="pb-input sm" placeholder="驿站/柜名" @keydown.enter="addParcel" />
      <input v-model="inItem" class="pb-input sm" placeholder="物品名" @keydown.enter="addParcel" />
      <button class="pb-btn primary" :disabled="loading" @click="addParcel">记一件</button>
    </div>

    <div v-if="notice" class="at-notice ok pb-notice">
      <UiIcon name="check-circle" :size="14" />
      <span>{{ notice }}</span>
    </div>

    <div v-if="readyList.length" class="pb-group">
      <div class="pb-group-title">待取件（{{ readyList.length }}）</div>
      <div class="at-list">
        <div v-for="p in readyList" :key="p.id" class="at-row pb-row ready">
          <div class="pb-main">
            <div class="pb-top">
              <span v-if="p.pickupCode" class="pb-code">{{ p.pickupCode }}</span>
              <b>{{ p.carrier || "快递" }}{{ p.itemSummary ? ` · ${p.itemSummary}` : "" }}</b>
              <span v-if="p.station" class="at-pill ok">{{ p.station }}</span>
            </div>
            <small class="pb-meta">
              {{ p.trackingNo ? `单号 ${p.trackingNo} · ` : "" }}{{ originText(p.origins) }}
            </small>
          </div>
          <div class="pb-acts">
            <button class="pb-btn primary sm" :disabled="loading" @click="markPicked(p.id)">已取件</button>
            <button class="pb-btn danger sm" :disabled="loading" @click="removeParcel(p.id)">删</button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="waitingList.length" class="pb-group">
      <div class="pb-group-title">已记单号 · 等待到站取件码（{{ waitingList.length }}）</div>
      <div class="at-list">
        <div v-for="p in waitingList" :key="p.id" class="at-row pb-row">
          <div class="pb-main">
            <div class="pb-top">
              <span class="at-pill">在途</span>
              <b>{{ p.carrier || "快递" }}{{ p.itemSummary ? ` · ${p.itemSummary}` : "" }}</b>
              <code v-if="p.trackingNo" class="pb-track">{{ p.trackingNo }}</code>
            </div>
            <small class="pb-meta">
              {{ originText(p.origins) }} · {{ p.lastTrace ? `${p.lastTraceTime ? `[${p.lastTraceTime}] ` : ""}${p.lastTrace}` : p.lastNote.slice(0, 60) }}
            </small>
          </div>
          <div class="pb-acts">
            <button v-if="p.trackingNo && tracking.configured" class="pb-btn sm" :disabled="polling" @click="pollNow(p.id)">查物流</button>
            <a v-if="p.trackingNo" class="pb-btn sm pb-link" :href="`https://www.kuaidi100.com/?nu=${encodeURIComponent(p.trackingNo)}`" target="_blank" rel="noopener">官网查</a>
            <button class="pb-btn sm" :disabled="loading" @click="markPicked(p.id)">标已签收</button>
            <button class="pb-btn danger sm" :disabled="loading" @click="removeParcel(p.id)">删</button>
          </div>
        </div>
      </div>
    </div>

    <p v-if="!readyList.length && !waitingList.length" class="at-empty">
      当前没有待取或在途快递。在手机上截一张物流单号图或收到取件码通知后会自动出现在这里。
    </p>

    <div v-if="pickedList.length" class="pb-picked-wrap">
      <button class="pb-btn sm" @click="showPicked = !showPicked">
        {{ showPicked ? "收起已签收" : `查看最近已签收（${pickedList.length}）` }}
      </button>
      <div v-if="showPicked" class="at-list" style="margin-top:8px">
        <div v-for="p in pickedList.slice(0, 10)" :key="p.id" class="at-row pb-row done">
          <div class="pb-main">
            <div class="pb-top">
              <span class="at-pill">已签收</span>
              <span>{{ p.carrier || "快递" }}{{ p.itemSummary ? ` · ${p.itemSummary}` : "" }}</span>
              <code v-if="p.trackingNo" class="pb-track">{{ p.trackingNo }}</code>
            </div>
          </div>
          <button class="pb-btn danger sm" :disabled="loading" @click="removeParcel(p.id)">删</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.pb-desc { margin: 4px 0 0; font-size: 0.78rem; color: var(--text-secondary); line-height: 1.5; }
.pb-head-acts { display: flex; flex-wrap: wrap; gap: 6px; flex: none; }
.pb-cfg { padding: 10px 12px; margin: 8px 0; border-radius: 10px; border: 1px solid var(--border-subtle); background: var(--bg-elevated); }
.pb-cfg-row { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; }
.pb-add-row { display: flex; flex-wrap: wrap; gap: 7px; margin: 10px 0 8px; }
.pb-input { flex: 1.4; min-width: 150px; padding: 7px 10px; border-radius: 9px; border: 1px solid var(--border-subtle); background: var(--bg-input); color: var(--text-primary); font: inherit; font-size: 0.78rem; }
.pb-input.sm { flex: 1; min-width: 110px; }
.pb-input.xs { flex: 0.6; min-width: 105px; }
.pb-link { text-decoration: none; }
.pb-btn {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 6px 12px; border-radius: 9px; border: 1px solid var(--border-subtle);
  background: var(--bg-elevated); color: var(--text-primary); cursor: pointer; font: inherit; font-size: 0.77rem; font-weight: 550;
}
.pb-btn:hover:not(:disabled) { background: var(--bg-hover); }
.pb-btn.primary { background: var(--cta-bg); color: var(--cta-ink); border-color: transparent; font-weight: 600; }
.pb-btn.danger { color: var(--status-err); border-color: color-mix(in srgb, var(--status-err) 30%, transparent); }
.pb-btn.sm { padding: 4px 9px; font-size: 0.73rem; }
.pb-btn:disabled { opacity: 0.45; cursor: default; }
.pb-notice { margin: 6px 0 8px; }
.pb-group { margin-top: 10px; }
.pb-group-title { font-size: 0.76rem; font-weight: 650; color: var(--text-secondary); margin-bottom: 6px; }
.pb-row { align-items: center; gap: 10px; }
.pb-row.ready { border-left: 3px solid var(--status-ok); padding-left: 10px; }
.pb-row.done { opacity: 0.72; }
.pb-main { min-width: 0; flex: 1; }
.pb-top { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; font-size: 0.84rem; color: var(--text-primary); }
.pb-code { font-family: var(--font-mono); font-size: 0.92rem; font-weight: 700; padding: 2px 8px; border-radius: 7px; background: color-mix(in srgb, var(--status-ok) 16%, transparent); color: var(--status-ok); }
.pb-track { font-family: var(--font-mono); font-size: 0.74rem; padding: 1px 6px; border-radius: 6px; background: var(--bg-elevated); color: var(--text-secondary); }
.pb-meta { display: block; margin-top: 3px; font-size: 0.73rem; color: var(--text-muted); }
.pb-acts { display: flex; gap: 6px; flex: none; }
.pb-picked-wrap { margin-top: 10px; }
</style>
