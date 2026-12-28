<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import { hiddenStarReason } from "../../shared/memorySelection";
import { BRAIN_PORT, type MemoryEpisode, type ServerToClient, type StarFieldStar } from "../../shared/protocol";
import MemorySkyView from "../admin/MemorySkyView.vue";
import { setAppTimeZone } from "../utils/time";

const stars = ref<StarFieldStar[]>([]);
const episodes = ref<MemoryEpisode[]>([]);
const selectedEpisode = ref<MemoryEpisode | null>(null);
const relatedIds = ref<{ id: number; shared: string }[]>([]);
const connected = ref(false);

const demoN = Math.max(0, Number(new URLSearchParams(location.search).get("demo") || 0));
const cache = new Map<number, MemoryEpisode>();
let ws: WebSocket | null = null;
let reconnectTimer = 0;

function wsSend(obj: unknown) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function connect() {
  ws = new WebSocket(`ws://localhost:${BRAIN_PORT}`);
  ws.onopen = () => {
    connected.value = true;
    wsSend({ type: "client_hello", payload: { role: "admin" } });
    wsSend({ type: "get_star_field" });
    wsSend({ type: "get_episodes" });
  };
  ws.onmessage = (ev) => {
    let msg: ServerToClient;
    try { msg = JSON.parse(ev.data) as ServerToClient; } catch { return; }
    if (msg.type === "star_field") {
      stars.value = msg.payload.stars;
    } else if (msg.type === "episode_list") {
      const list = msg.payload.episodes.filter((e) => !hiddenStarReason(e.content));
      episodes.value = list;
      for (const e of list) cache.set(e.id, e);
    } else if (msg.type === "episode_brief") {
      const ep = msg.payload.episode;
      if (ep) {
        cache.set(ep.id, ep);
        selectedEpisode.value = ep;
      }
    } else if (msg.type === "related_stars") {
      relatedIds.value = msg.payload.related;
    } else if (msg.type === "timezone_state") {
      setAppTimeZone(msg.payload.effectiveTz);
    }
  };
  ws.onclose = () => {
    connected.value = false;
    reconnectTimer = window.setTimeout(connect, 2000);
  };
  ws.onerror = () => ws?.close();
}

function startDemo() {
  connected.value = true;
  const samples: Array<[string, string, number, number, string[]]> = [
    ["顺利完成阶段实验数据分析，效率拉满", "happy", 0.78, 5, ["实验", "数据分析"]],
    ["和朋友聊了很久关于今年计划的想法", "curious", 0.34, 4, ["计划", "聊天"]],
    ["雨夜听完一张老唱片，屋里很安静", "calm", 0.16, 3, ["音乐", "雨夜"]],
    ["赶截止日期有点累，但最后稳稳收尾了", "tired", -0.35, 4, ["汇报", "截止"]],
    ["一起把桌面副屏调成了极暗时钟模式", "happy", 0.68, 4, ["副屏", "桌搭"]],
  ];
  const now = Date.now();
  const list: StarFieldStar[] = [];
  for (let i = 0; i < demoN; i++) {
    const [snippet, emotion, valence, importance, entities] = samples[i % samples.length];
    const t = new Date(now - Math.pow(Math.random(), 1.3) * 180 * 86_400_000).toISOString();
    const id = i + 1;
    list.push({ id, kind: "互动", type: "经历", importance, created_at: t, emotion, valence, entities, snippet });
    cache.set(id, {
      id, type: "经历", content: snippet, entities: entities.join(","), emotion,
      importance, created_at: t, happened_at: "", time_note: "", last_seen: t, kind: "互动", self_gist: "",
    });
  }
  stars.value = list;
}

function handleSelectStar(id: number) {
  selectedEpisode.value = cache.get(id) ?? null;
  relatedIds.value = [];
  if (!demoN) {
    wsSend({ type: "get_episode_brief", payload: { id } });
    wsSend({ type: "get_related_stars", payload: { id } });
  }
}

onMounted(() => {
  if (demoN > 0) startDemo();
  else connect();
});

onUnmounted(() => {
  window.clearTimeout(reconnectTimer);
  if (ws) { ws.onclose = null; try { ws.close(); } catch {  } ws = null; }
});
</script>

<template>
  <MemorySkyView
    :stars="stars"
    :episodes="episodes"
    :selected-episode="selectedEpisode"
    :related-ids="relatedIds"
    :connected="connected"
    fullscreen
    @select-star="handleSelectStar"
  />
</template>
