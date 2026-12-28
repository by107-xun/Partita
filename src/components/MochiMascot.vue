<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";

const props = withDefaults(
  defineProps<{
    state: string;
    mouth?: number;
    energy?: number;
    lookX?: number;
    lookY?: number;
    tapSide?: "" | "left" | "right";
    tapping?: boolean;
    walking?: boolean;
    dragging?: boolean;
    listening?: boolean;
    bust?: boolean;
    fxOn?: boolean;
  }>(),
  {
    mouth: 0,
    energy: 0.75,
    lookX: 0,
    lookY: 0,
    tapSide: "",
    tapping: false,
    walking: false,
    dragging: false,
    listening: false,
    bust: false,
    fxOn: true,
  },
);

const blinking = ref(false);
let blinkTimer: ReturnType<typeof setTimeout> | undefined;
let blinkRelease: ReturnType<typeof setTimeout> | undefined;

function scheduleBlink() {
  const sleepyFactor = props.energy < 0.35 ? 1.45 : 1;
  const wait = (2400 + Math.random() * 2800) * sleepyFactor;
  blinkTimer = setTimeout(() => {
    blinking.value = true;
    const dur = props.energy < 0.35 ? 210 : 135;
    blinkRelease = setTimeout(() => {
      blinking.value = false;
      if (Math.random() < 0.16) {
        blinkTimer = setTimeout(() => {
          blinking.value = true;
          blinkRelease = setTimeout(() => {
            blinking.value = false;
            scheduleBlink();
          }, 115);
        }, 140);
      } else {
        scheduleBlink();
      }
    }, dur);
  }, wait);
}

onMounted(scheduleBlink);
onUnmounted(() => {
  clearTimeout(blinkTimer);
  clearTimeout(blinkRelease);
});

const s = computed(() => props.state || "default");

const eyeMode = computed(() => {
  const st = s.value;
  if (st === "sleepy") return "sleep";
  if (blinking.value && !["surprised", "afraid", "excited", "delighted"].includes(st)) return "blink";
  if (["happy", "content", "petting", "coy", "tender"].includes(st)) return "arc";
  if (["excited", "delighted", "done"].includes(st)) return "star";
  if (st === "proud") return "smug";
  if (["angry"].includes(st)) return "angry";
  if (["sad", "aggrieved"].includes(st)) return "sad";
  if (["speechless", "wry"].includes(st)) return "flat";
  if (["surprised", "afraid", "dragging"].includes(st)) return "wide";
  if (st === "failed") return "dizzy";
  return "normal";
});

const blushOpacity = computed(() => {
  const st = s.value;
  if (["shy", "coy", "petting", "happy", "delighted", "excited"].includes(st)) return 0.72;
  if (["tender", "content", "proud", "done", "nervous"].includes(st)) return 0.5;
  if (["sad", "angry", "speechless", "afraid"].includes(st)) return 0.18;
  return 0.36;
});

const pupilDx = computed(() => Math.max(-5.5, Math.min(5.5, props.lookX * 5.2)));
const pupilDy = computed(() => Math.max(-3.8, Math.min(3.8, props.lookY * 3.5)));
const sleepyLid = computed(() => (props.energy < 0.35 && eyeMode.value === "normal" ? 5.5 : 0));

const mouthOpen = computed(() => {
  if (props.mouth > 0.06) return Math.min(1, props.mouth * 1.15);
  if (s.value === "speaking") return 0.45;
  return 0;
});

const mouthMode = computed(() => {
  if (mouthOpen.value > 0.08) return "speak";
  const st = s.value;
  if (["happy", "excited", "delighted", "done", "petting", "proud", "content", "tender"].includes(st)) return "smile";
  if (["coy", "shy"].includes(st)) return "cat";
  if (["surprised", "curious", "waiting"].includes(st)) return "oh";
  if (["sad", "aggrieved", "afraid", "failed"].includes(st)) return "frown";
  if (["angry", "nervous"].includes(st)) return "wavy";
  if (["speechless", "wry", "thinking", "working"].includes(st)) return "line";
  if (st === "sleepy") return "yawn";
  return "cat";
});

const leftPawDown = computed(() => props.tapSide === "left" || s.value === "tapleft");
const rightPawDown = computed(() => props.tapSide === "right" || s.value === "tapright");
const showDesk = computed(() => props.tapping || leftPawDown.value || rightPawDown.value);
const showSweat = computed(() => props.fxOn && ["nervous", "failed", "afraid", "wry"].includes(s.value));
const showSparkles = computed(() => props.fxOn && ["excited", "delighted", "done", "petting", "happy"].includes(s.value));
const showZzz = computed(() => props.fxOn && s.value === "sleepy");
const showThinking = computed(() => props.fxOn && (s.value === "thinking" || s.value === "curious"));
const showWorking = computed(() => props.fxOn && s.value === "working");
const showWaiting = computed(() => props.fxOn && s.value === "waiting");
</script>

<template>
  <svg
    class="mochi-svg"
    :class="{ bust, dragging, walking, tapping: showDesk }"
    :viewBox="bust ? '36 30 168 168' : '0 0 240 240'"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <defs>
      <radialGradient id="mochiBodyGrad" cx="44%" cy="30%" r="72%">
        <stop offset="0%" stop-color="#fffdf9" />
        <stop offset="58%" stop-color="#f7efe3" />
        <stop offset="100%" stop-color="#e7d6be" />
      </radialGradient>
      <linearGradient id="mochiSprout" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#f2cd8c" />
        <stop offset="100%" stop-color="#d99a54" />
      </linearGradient>
      <linearGradient id="mochiDesk" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#2c2930" stop-opacity="0.92" />
        <stop offset="100%" stop-color="#19171d" stop-opacity="0.96" />
      </linearGradient>
      <radialGradient id="mochiBlush" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ff8e8e" stop-opacity="0.95" />
        <stop offset="100%" stop-color="#ff8e8e" stop-opacity="0" />
      </radialGradient>
      <filter id="mochiSoftShadow" x="-16%" y="-12%" width="132%" height="136%">
        <feDropShadow dx="0" dy="8" stdDeviation="6" flood-color="#140f0a" flood-opacity="0.22" />
      </filter>
    </defs>

    <ellipse
      v-if="!bust"
      class="mochi-ground"
      cx="120"
      cy="214"
      :rx="dragging ? 44 : 66"
      :ry="dragging ? 7 : 11"
      fill="#100d0a"
      :fill-opacity="dragging ? 0.14 : 0.24"
    />

    <g v-if="listening && fxOn" class="mochi-listen-waves" opacity="0.72">
      <path d="M 38 110 C 31 120 31 134 38 144" stroke="#62d99b" stroke-width="2.5" stroke-linecap="round" />
      <path d="M 29 102 C 19 117 19 137 29 152" stroke="#62d99b" stroke-width="2" stroke-linecap="round" opacity="0.55" />
      <path d="M 202 110 C 209 120 209 134 202 144" stroke="#62d99b" stroke-width="2.5" stroke-linecap="round" />
      <path d="M 211 102 C 221 117 221 137 211 152" stroke="#62d99b" stroke-width="2" stroke-linecap="round" opacity="0.55" />
    </g>

    <g class="mochi-body-group" filter="url(#mochiSoftShadow)">

      <g class="mochi-sprout">
        <path d="M120 56 C120 44 123 36 128 30" stroke="#c89452" stroke-width="3.2" stroke-linecap="round" />
        <path
          d="M128 19 L131.5 26.5 L139 30 L131.5 33.5 L128 41 L124.5 33.5 L117 30 L124.5 26.5 Z"
          fill="url(#mochiSprout)"
        />
      </g>

      <ellipse cx="75" cy="70" rx="18" ry="21" transform="rotate(-18 75 70)" fill="url(#mochiBodyGrad)" stroke="#d9c4a8" stroke-width="2.2" />
      <ellipse cx="76" cy="72" rx="9" ry="11" transform="rotate(-18 76 72)" fill="#f3c5ba" fill-opacity="0.55" />

      <ellipse cx="165" cy="70" rx="18" ry="21" transform="rotate(18 165 70)" fill="url(#mochiBodyGrad)" stroke="#d9c4a8" stroke-width="2.2" />
      <ellipse cx="164" cy="72" rx="9" ry="11" transform="rotate(18 164 72)" fill="#f3c5ba" fill-opacity="0.55" />

      <path
        d="M52 142 C48 92 74 54 120 54 C166 54 192 92 188 142 C185 182 162 204 120 204 C78 204 55 182 52 142 Z"
        fill="url(#mochiBodyGrad)"
        stroke="#d8c3a6"
        stroke-width="2.4"
      />

      <path d="M84 72 C97 63 114 61 130 64" stroke="#ffffff" stroke-width="4" stroke-linecap="round" opacity="0.72" />

      <g v-if="!bust && !showDesk" class="mochi-feet">
        <ellipse class="foot-l" cx="92" cy="202" rx="14" ry="8" fill="#efe1cd" stroke="#d4bc9c" stroke-width="2" />
        <ellipse class="foot-r" cx="148" cy="202" rx="14" ry="8" fill="#efe1cd" stroke="#d4bc9c" stroke-width="2" />
      </g>

      <ellipse cx="77" cy="134" rx="16" ry="10" fill="url(#mochiBlush)" :opacity="blushOpacity" />
      <ellipse cx="163" cy="134" rx="16" ry="10" fill="url(#mochiBlush)" :opacity="blushOpacity" />

      <g class="mochi-eyes">

        <template v-if="eyeMode === 'normal' || eyeMode === 'wide'">
          <g :transform="`translate(${pupilDx * 0.25}, ${pupilDy * 0.25})`">
            <ellipse cx="92" cy="118" :rx="eyeMode === 'wide' ? 11.5 : 10" :ry="eyeMode === 'wide' ? 13 : 11.5" fill="#2c2320" />
            <ellipse cx="148" cy="118" :rx="eyeMode === 'wide' ? 11.5 : 10" :ry="eyeMode === 'wide' ? 13 : 11.5" fill="#2c2320" />

            <circle :cx="89 + pupilDx * 0.55" :cy="114 + pupilDy * 0.55" r="3.6" fill="#ffffff" />
            <circle :cx="95 + pupilDx * 0.35" :cy="122 + pupilDy * 0.35" r="1.6" fill="#ffffff" opacity="0.82" />
            <circle :cx="145 + pupilDx * 0.55" :cy="114 + pupilDy * 0.55" r="3.6" fill="#ffffff" />
            <circle :cx="151 + pupilDx * 0.35" :cy="122 + pupilDy * 0.35" r="1.6" fill="#ffffff" opacity="0.82" />

            <rect v-if="sleepyLid > 0" x="78" y="104" width="28" :height="sleepyLid + 3" rx="4" fill="#f7efe3" />
            <rect v-if="sleepyLid > 0" x="134" y="104" width="28" :height="sleepyLid + 3" rx="4" fill="#f7efe3" />
          </g>
        </template>

        <!-- 眨眼 / 睡眠 -->
        <template v-else-if="eyeMode === 'blink' || eyeMode === 'sleep'">
          <path d="M82 119 Q92 125 102 119" stroke="#3b2f2a" stroke-width="3.2" stroke-linecap="round" />
          <path d="M138 119 Q148 125 158 119" stroke="#3b2f2a" stroke-width="3.2" stroke-linecap="round" />
        </template>

        <!-- 弯月笑眼 -->
        <template v-else-if="eyeMode === 'arc'">
          <path d="M81 121 Q92 108 103 121" stroke="#3b2f2a" stroke-width="3.4" stroke-linecap="round" />
          <path d="M137 121 Q148 108 159 121" stroke="#3b2f2a" stroke-width="3.4" stroke-linecap="round" />
        </template>

        <!-- 星星眼（兴奋 / 办成 / 惊喜） -->
        <template v-else-if="eyeMode === 'star'">
          <path d="M92 106 L95.3 114.2 L104 117.5 L95.3 120.8 L92 129 L88.7 120.8 L80 117.5 L88.7 114.2 Z" fill="#d99a44" />
          <path d="M148 106 L151.3 114.2 L160 117.5 L151.3 120.8 L148 129 L144.7 120.8 L136 117.5 L144.7 114.2 Z" fill="#d99a44" />
        </template>

        <!-- 得意小眯眼 -->
        <template v-else-if="eyeMode === 'smug'">
          <path d="M81 116 L103 119" stroke="#3b2f2a" stroke-width="3.2" stroke-linecap="round" />
          <path d="M159 116 L137 119" stroke="#3b2f2a" stroke-width="3.2" stroke-linecap="round" />
          <ellipse cx="92" cy="122" rx="7" ry="4.5" fill="#2c2320" />
          <ellipse cx="148" cy="122" rx="7" ry="4.5" fill="#2c2320" />
        </template>

        <!-- 生气 -->
        <template v-else-if="eyeMode === 'angry'">
          <ellipse cx="92" cy="121" rx="8.5" ry="9" fill="#2c2320" />
          <ellipse cx="148" cy="121" rx="8.5" ry="9" fill="#2c2320" />
          <circle cx="90" cy="118" r="2.6" fill="#fff" />
          <circle cx="146" cy="118" r="2.6" fill="#fff" />
          <path d="M80 107 L103 114" stroke="#3b2f2a" stroke-width="3.4" stroke-linecap="round" />
          <path d="M160 107 L137 114" stroke="#3b2f2a" stroke-width="3.4" stroke-linecap="round" />
        </template>

        <!-- 难过 / 委屈 -->
        <template v-else-if="eyeMode === 'sad'">
          <ellipse cx="92" cy="121" rx="9" ry="10" fill="#2c2320" />
          <ellipse cx="148" cy="121" rx="9" ry="10" fill="#2c2320" />
          <circle cx="89" cy="118" r="3.4" fill="#fff" />
          <circle cx="145" cy="118" r="3.4" fill="#fff" />
          <circle cx="95" cy="126" r="2.4" fill="#a8d8ff" opacity="0.88" />
          <circle cx="151" cy="126" r="2.4" fill="#a8d8ff" opacity="0.88" />
          <path d="M80 113 L100 107" stroke="#3b2f2a" stroke-width="2.8" stroke-linecap="round" />
          <path d="M160 113 L140 107" stroke="#3b2f2a" stroke-width="2.8" stroke-linecap="round" />
        </template>

        <!-- 无语 / 苦笑 -->
        <template v-else-if="eyeMode === 'flat'">
          <line x1="81" y1="118" x2="103" y2="118" stroke="#3b2f2a" stroke-width="3.2" stroke-linecap="round" />
          <line x1="137" y1="118" x2="159" y2="118" stroke="#3b2f2a" stroke-width="3.2" stroke-linecap="round" />
        </template>

        <!-- 办砸晕眼 > < -->
        <template v-else-if="eyeMode === 'dizzy'">
          <path d="M84 112 L98 119 L84 126" stroke="#3b2f2a" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
          <path d="M156 112 L142 119 L156 126" stroke="#3b2f2a" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
        </template>
      </g>

      <!-- 嘴巴组（实时声波口型 + 情绪嘴型） -->
      <g class="mochi-mouth">
        <template v-if="mouthMode === 'speak'">
          <ellipse
            cx="120"
            cy="141"
            :rx="6.5 + mouthOpen * 4.5"
            :ry="3.2 + mouthOpen * 8.2"
            fill="#c95d5d"
            stroke="#3b2f2a"
            stroke-width="2.4"
          />
          <ellipse v-if="mouthOpen > 0.35" cx="120" :cy="144 + mouthOpen * 2.5" rx="4.5" ry="2.5" fill="#f39c9c" />
        </template>
        <path v-else-if="mouthMode === 'smile'" d="M108 136 Q120 148 132 136" stroke="#3b2f2a" stroke-width="3" stroke-linecap="round" />
        <path v-else-if="mouthMode === 'cat'" d="M109 138 Q114.5 144 120 138 Q125.5 144 131 138" stroke="#3b2f2a" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" />
        <ellipse v-else-if="mouthMode === 'oh'" cx="120" cy="140" rx="5.2" ry="6.2" fill="#d97b7b" stroke="#3b2f2a" stroke-width="2.4" />
        <path v-else-if="mouthMode === 'frown'" d="M111 144 Q120 136 129 144" stroke="#3b2f2a" stroke-width="2.8" stroke-linecap="round" />
        <path v-else-if="mouthMode === 'wavy'" d="M110 141 Q115 137 120 141 T130 141" stroke="#3b2f2a" stroke-width="2.8" stroke-linecap="round" />
        <ellipse v-else-if="mouthMode === 'yawn'" cx="120" cy="142" rx="6" ry="8" fill="#d48080" stroke="#3b2f2a" stroke-width="2.2" />
        <line v-else x1="112" y1="140" x2="128" y2="140" stroke="#3b2f2a" stroke-width="2.8" stroke-linecap="round" />
      </g>

      <!-- BongoCat 悬浮极简小桌（仅打字伴奏时淡入） -->
      <g v-if="showDesk && !bust" class="mochi-desk">
        <rect x="34" y="176" width="172" height="18" rx="9" fill="url(#mochiDesk)" stroke="rgba(217,168,108,0.45)" stroke-width="1.5" />
        <!-- 极简微光键帽条 -->
        <rect x="78" y="182" width="84" height="5" rx="2.5" fill="rgba(242,240,236,0.22)" />
        <!-- 敲击波纹环 -->
        <circle v-if="leftPawDown" cx="76" cy="180" r="14" stroke="#e4b777" stroke-width="2" class="tap-ring" />
        <circle v-if="rightPawDown" cx="164" cy="180" r="14" stroke="#e4b777" stroke-width="2" class="tap-ring" />
      </g>

      <!-- 左右两只圆爪（支持 Bongo 交替敲桌 / 被拎起悬空 / 干活捧本） -->
      <g v-if="!bust" class="mochi-paws">
        <ellipse
          class="paw-l"
          :class="{ down: leftPawDown, up: showDesk && !leftPawDown }"
          :cx="showDesk ? 76 : 64"
          :cy="showDesk ? (leftPawDown ? 178 : 158) : (dragging ? 150 : 162)"
          rx="15"
          ry="11"
          :transform="showDesk ? (leftPawDown ? 'rotate(12 76 178)' : 'rotate(-26 76 158)') : 'rotate(-24 64 162)'"
          fill="#fff8ef"
          stroke="#d8c3a6"
          stroke-width="2.2"
        />
        <ellipse
          class="paw-r"
          :class="{ down: rightPawDown, up: showDesk && !rightPawDown }"
          :cx="showDesk ? 164 : 176"
          :cy="showDesk ? (rightPawDown ? 178 : 158) : (dragging ? 150 : 162)"
          rx="15"
          ry="11"
          :transform="showDesk ? (rightPawDown ? 'rotate(-12 164 178)' : 'rotate(26 164 158)') : 'rotate(24 176 162)'"
          fill="#fff8ef"
          stroke="#d8c3a6"
          stroke-width="2.2"
        />
      </g>
    </g>

    <!-- 情境小挂件与氛围特效（矢量绘制，无丑陋系统 emoji） -->
    <g v-if="showSparkles" class="mochi-fx-sparkles">
      <path d="M46 66 L48.5 72 L54.5 74.5 L48.5 77 L46 83 L43.5 77 L37.5 74.5 L43.5 72 Z" fill="#f0c57c" />
      <path d="M196 58 L198 62.5 L202.5 64.5 L198 66.5 L196 71 L194 66.5 L189.5 64.5 L194 62.5 Z" fill="#f7b7b7" />
    </g>

    <g v-if="showSweat" class="mochi-fx-sweat">
      <path d="M180 84 C180 84 187 95 187 100 A 7 7 0 0 1 173 100 C173 95 180 84 180 84 Z" fill="#9cd3ff" stroke="#5da8e8" stroke-width="1.5" />
    </g>

    <g v-if="showZzz" class="mochi-fx-zzz" fill="#d9c6aa" font-family="ui-sans-serif, system-ui" font-weight="700">
      <text x="176" y="74" font-size="14" class="z1">z</text>
      <text x="190" y="56" font-size="18" class="z2">Z</text>
    </g>

    <g v-if="showThinking" class="mochi-fx-think">
      <circle cx="179" cy="74" r="4" fill="#f4ebdc" stroke="#d8c3a6" stroke-width="1.5" />
      <circle cx="191" cy="60" r="6.5" fill="#f4ebdc" stroke="#d8c3a6" stroke-width="1.5" />
    </g>

    <g v-if="showWorking && !bust" class="mochi-fx-work">
      <rect x="174" y="118" width="32" height="24" rx="5" fill="#23252d" stroke="#d9a86c" stroke-width="1.6" />
      <line x1="181" y1="126" x2="199" y2="126" stroke="#f2d6a6" stroke-width="2" stroke-linecap="round" />
      <line x1="181" y1="133" x2="194" y2="133" stroke="#9ec5ff" stroke-width="2" stroke-linecap="round" />
    </g>

    <g v-if="showWaiting" class="mochi-fx-wait">
      <circle cx="192" cy="64" r="13" fill="#242228" stroke="#d9a86c" stroke-width="1.8" />
      <text x="192" y="69" text-anchor="middle" fill="#f5d59d" font-size="15" font-weight="700" font-family="ui-sans-serif, system-ui">?</text>
    </g>
  </svg>
</template>

<style scoped>
.mochi-svg {
  width: 100%;
  height: 100%;
  max-width: 248px;
  max-height: 248px;
  overflow: visible;
  user-select: none;
  pointer-events: none;
}
.mochi-svg.bust {
  max-width: 100%;
  max-height: 100%;
}
.mochi-sprout {
  transform-origin: 120px 56px;
  animation: mochiSproutSway 3.4s ease-in-out infinite;
}
@keyframes mochiSproutSway {
  0%, 100% { transform: rotate(-4deg); }
  50% { transform: rotate(5deg); }
}
.mochi-svg.walking .foot-l {
  animation: footStep 0.36s ease-in-out infinite;
  transform-origin: 92px 202px;
}
.mochi-svg.walking .foot-r {
  animation: footStep 0.36s ease-in-out infinite 0.18s;
  transform-origin: 148px 202px;
}
@keyframes footStep {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-6px); }
}
.mochi-paws ellipse {
  transition: transform 0.06s ease-out;
}
.tap-ring {
  animation: tapRingOut 0.24s ease-out forwards;
  transform-origin: center;
  transform-box: fill-box;
}
@keyframes tapRingOut {
  0% { opacity: 0.9; transform: scale(0.5); }
  100% { opacity: 0; transform: scale(1.45); }
}
.mochi-fx-sparkles {
  animation: fxTwinkle 1.4s ease-in-out infinite;
}
@keyframes fxTwinkle {
  0%, 100% { opacity: 0.55; transform: scale(0.92); }
  50% { opacity: 1; transform: scale(1.08); }
}
.mochi-fx-zzz .z1 {
  animation: zFloat 2.2s ease-in-out infinite;
}
.mochi-fx-zzz .z2 {
  animation: zFloat 2.2s ease-in-out infinite 0.6s;
}
@keyframes zFloat {
  0%, 100% { opacity: 0.35; transform: translate(0, 4px); }
  50% { opacity: 0.95; transform: translate(3px, -5px); }
}
.mochi-fx-work,
.mochi-fx-wait,
.mochi-fx-think {
  animation: gentleBob 2.2s ease-in-out infinite;
}
@keyframes gentleBob {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-4px); }
}
.mochi-listen-waves {
  animation: listenPulse 1.5s ease-in-out infinite;
}
@keyframes listenPulse {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 0.85; }
}
</style>
