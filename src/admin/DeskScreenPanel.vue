<script setup lang="ts">

import { onMounted, ref, watch } from "vue";
import { BRAIN_PORT } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ active: boolean }>();

interface WindowsDisplayInfo {
  index: number;
  deviceName: string;
  primary: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DeskInfo {
  localUrl: string;
  lanUrls: string[];
  primaryUrl: string;
  qrSvg: string;
  token: string;
  port: number;
  displayEnv?: {
    displays: WindowsDisplayInfo[];
    hasSecondary: boolean;
    spacedeskInstalled: boolean;
    superDisplayInstalled: boolean;
  };
  preferredDisplay?: { deviceName?: string; width?: number; height?: number } | null;
}

const info = ref<DeskInfo | null>(null);
const loading = ref(false);
const launchingDisplay2 = ref(false);
const notice = ref("");
const resetting = ref(false);

async function loadInfo() {
  loading.value = true;
  notice.value = "";
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/desk/info`, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    if (j?.ok) info.value = j;
  } catch (e) {
    notice.value = `无法读取副屏配对信息：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    loading.value = false;
  }
}

async function copyUrl(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    notice.value = "已复制局域网配对链接";
  } catch {
    notice.value = "复制失败，请手动选中链接复制";
  }
}

async function launchDisplay2() {
  if (launchingDisplay2.value) return;
  launchingDisplay2.value = true;
  notice.value = "";
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/desk/launch-display2`, { method: "POST" });
    const j = await r.json();
    notice.value = j?.message || (r.ok ? "已在扩展副屏全屏打开" : "打开失败");
  } catch (e) {
    notice.value = `拉起失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    launchingDisplay2.value = false;
  }
}

async function setPreferredDisplay(d: WindowsDisplayInfo | null) {
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/desk/preferred-display`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(d ? { deviceName: d.deviceName, width: d.width, height: d.height } : { clear: true }),
    });
    const j = await r.json();
    if (j?.ok) {
      if (info.value) info.value.preferredDisplay = j.preferredDisplay ?? null;
      notice.value = j.message || "已更新专属副屏设置";
    }
  } catch (e) {
    notice.value = `设置失败：${e instanceof Error ? e.message : String(e)}`;
  }
}

function isPreferredDisplay(d: WindowsDisplayInfo): boolean {
  const pref = info.value?.preferredDisplay;
  if (!pref || d.primary) return false;
  if (pref.deviceName && d.deviceName === pref.deviceName) return true;
  if (pref.width && pref.height && d.width === pref.width && d.height === pref.height) return true;
  return false;
}

async function rotateToken() {
  if (resetting.value) return;
  resetting.value = true;
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/desk/reset-token`, { method: "POST" });
    if (r.ok) {
      await loadInfo();
      notice.value = "已重置副屏口令，旧平板需重新扫码配对";
    }
  } finally {
    resetting.value = false;
  }
}

onMounted(() => { if (props.active) void loadInfo(); });
watch(() => props.active, (on) => { if (on) void loadInfo(); });
</script>

<template>
  <div class="at-page desk-page">
    <header class="at-page-head">
      <div class="at-page-title-group">
        
        <h2 class="at-page-title">
          <span class="at-ic-badge accent"><UiIcon name="monitor" :size="16" /></span>
          桌面副屏
        </h2>
        <p class="at-page-sub">把闲置平板或扩展屏设为常驻状态面板与快捷控制台</p>
      </div>
      <div class="at-page-actions">
        <span v-if="info?.displayEnv" class="at-pill" :class="info.displayEnv.hasSecondary ? 'ok' : ''">
          <span class="at-dot"></span>
          {{ info.displayEnv.hasSecondary ? `已接入 ${info.displayEnv.displays.length} 块屏幕` : "当前仅主屏" }}
        </span>
        <button class="desk-btn" type="button" :disabled="loading" @click="loadInfo">
          <UiIcon name="refresh" :size="14" /> 刷新
        </button>
        <button
          v-if="info?.displayEnv?.hasSecondary"
          class="desk-btn primary"
          type="button"
          :disabled="launchingDisplay2"
          @click="launchDisplay2"
        >
          <UiIcon name="monitor" :size="14" />
          {{ launchingDisplay2 ? "正在铺满…" : "铺满扩展副屏" }}
        </button>
        <a
          v-if="info?.localUrl"
          class="desk-btn"
          :class="{ primary: !info?.displayEnv?.hasSecondary }"
          :href="info.localUrl"
          target="_blank"
          rel="noopener"
        >
          <UiIcon name="external-link" :size="14" /> 本机预览
        </a>
      </div>
    </header>

    <div v-if="notice" class="at-notice">
      <UiIcon name="info" :size="15" />
      <span>{{ notice }}</span>
    </div>

    <div v-if="info" class="at-grid-side-main">

      <section class="at-card desk-qr-card">
        <div class="at-card-head">
          <h3 class="at-card-title"><UiIcon name="qr-code" :size="15" /> 扫码直连</h3>
          <span class="at-pill">端口 {{ info.port }}</span>
        </div>
        <div class="qr-stage">
          <div class="qr-box" v-html="info.qrSvg"></div>
        </div>
        <p class="qr-caption">平板连入同一 Wi-Fi 后扫码即可打开，首次访问会自动保存口令。</p>
        <div class="desk-sec-foot">
          <p class="desk-sec-hint">
            <UiIcon name="shield" :size="13" />
            副屏仅开放状态展示与基础控制，无法读取记忆、聊天原文或录音。
          </p>
          <button type="button" class="desk-btn sm" :disabled="resetting" @click="rotateToken">
            <UiIcon name="rotate-ccw" :size="13" /> 重置口令
          </button>
        </div>
      </section>

      <div class="at-stack">
        <section v-if="info.displayEnv" class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="tablet" :size="15" /> Windows 扩展副屏环境</h3>
            <span class="at-pill" :class="info.displayEnv.hasSecondary ? 'ok' : ''">
              {{ info.displayEnv.hasSecondary ? "扩展就绪" : "单屏模式" }}
            </span>
          </div>
          <div class="at-list">
            <div v-for="d in info.displayEnv.displays" :key="d.index" class="at-row">
              <div class="disp-label">
                <UiIcon :name="d.primary ? 'monitor' : 'tablet'" :size="14" />
                <b>{{ d.primary ? "主显示器" : `扩展副屏 #${d.index}` }}</b>
                <span v-if="isPreferredDisplay(d)" class="at-pill ok">专属副屏</span>
              </div>
              <div class="disp-drivers">
                <span class="at-mono disp-res">{{ d.width }} × {{ d.height }}</span>
                <button
                  v-if="!d.primary"
                  type="button"
                  class="desk-btn sm"
                  :class="{ primary: isPreferredDisplay(d) }"
                  @click="setPreferredDisplay(isPreferredDisplay(d) ? null : d)"
                >
                  {{ isPreferredDisplay(d) ? "取消指定" : "设为桌宠副屏" }}
                </button>
              </div>
            </div>
            <div class="at-row">
              <span class="disp-label"><UiIcon name="plug" :size="14" /> 扩展驱动检测</span>
              <div class="disp-drivers">
                <span class="at-pill" :class="{ ok: info.displayEnv.spacedeskInstalled }">
                  Spacedesk · {{ info.displayEnv.spacedeskInstalled ? "已安装" : "未安装" }}
                </span>
                <span class="at-pill" :class="{ ok: info.displayEnv.superDisplayInstalled }">
                  SuperDisplay · {{ info.displayEnv.superDisplayInstalled ? "已安装" : "未安装" }}
                </span>
              </div>
            </div>
          </div>
          <p class="desk-foot-note">
            <template v-if="info.displayEnv.displays.filter((x) => !x.primary).length >= 2">
              副屏仅显示在指定屏幕上，关闭时只收起副屏面板，不影响其他显示器。
            </template>
            <template v-else>
              通过 Spacedesk 或 SuperDisplay 将平板接入为扩展副屏后，既可直接拖放窗口，也可点击右上角「铺满扩展副屏」常驻底层。
            </template>
          </p>
        </section>

        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="link" :size="15" /> 局域网访问地址</h3>
            <span class="at-pill">{{ info.lanUrls.length }} 条可用</span>
          </div>
          <div v-if="info.lanUrls.length" class="at-list">
            <div v-for="u in info.lanUrls" :key="u" class="at-row at-row-hover">
              <code class="url-code">{{ u }}</code>
              <button type="button" class="desk-btn sm" @click="copyUrl(u)">
                <UiIcon name="copy" :size="13" /> 复制
              </button>
            </div>
          </div>
          <p v-else class="at-empty">未检测到局域网 IPv4 地址，请检查电脑 Wi-Fi 或以太网连接。</p>
        </section>

        <section class="at-card">
          <div class="at-card-head">
            <h3 class="at-card-title"><UiIcon name="sparkles" :size="15" /> 平板全屏步骤与内置特性</h3>
          </div>
          <ol class="step-list">
            <li>确保平板与电脑处于同一局域网（必要时放行端口 <code>{{ info.port }}</code>）。</li>
            <li>用平板相机或浏览器扫码打开，会自动保存口令并清理地址栏参数。</li>
            <li>在浏览器菜单选择<strong>「添加到主屏幕」</strong>，从桌面图标启动即可无地址栏全屏常亮。</li>
          </ol>
          <div class="feature-tags">
            <span>深色低功耗界面</span>
            <span>防烧屏微位移</span>
            <span>离座自动极暗屏保</span>
            <span>智能家居与功率速控</span>
            <span>待办勾选与待确认</span>
            <span>媒体与音量速控</span>
            <span>桌宠气泡与表情同步</span>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.desk-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 13px;
  border-radius: 9px;
  font-size: 0.8rem;
  font-weight: 550;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-primary);
  text-decoration: none;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.desk-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}
.desk-btn:disabled { opacity: 0.55; cursor: wait; }
.desk-btn.primary {
  background: var(--cta-bg);
  color: var(--cta-ink);
  border-color: transparent;
  font-weight: 600;
}
.desk-btn.sm {
  padding: 5px 10px;
  font-size: 0.75rem;
}

.desk-qr-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.qr-stage {
  display: flex;
  justify-content: center;
  padding: 16px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.qr-box {
  width: 204px;
  height: 204px;
  padding: 10px;
  border-radius: 10px;
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
}
.qr-box :deep(svg) { width: 100%; height: 100%; display: block; }
.qr-caption {
  margin: 0;
  font-size: 0.8rem;
  color: var(--text-secondary);
  line-height: 1.55;
}
.desk-sec-foot {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}
.desk-sec-hint {
  margin: 0;
  font-size: 0.76rem;
  color: var(--text-muted);
  line-height: 1.5;
}
.desk-sec-foot .desk-btn { align-self: flex-start; }

.disp-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 0.83rem;
  color: var(--text-primary);
}
.disp-res {
  font-size: 0.78rem;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.disp-drivers {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.desk-foot-note {
  margin: 12px 0 0;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  font-size: 0.78rem;
  color: var(--text-muted);
  line-height: 1.55;
}

.url-code {
  flex: 1;
  min-width: 0;
  font-size: 0.75rem;
  color: var(--accent);
  word-break: break-all;
  background: transparent;
}

.step-list {
  margin: 0 0 14px;
  padding-left: 18px;
  font-size: 0.82rem;
  color: var(--text-secondary);
  line-height: 1.7;
}
.feature-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}
.feature-tags span {
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 0.74rem;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}
</style>
