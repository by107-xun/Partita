<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import UiIcon from "../components/UiIcon.vue";

interface GuideEntry {
  id: string;
  group: string;
  title: string;
  desc: string;
  view: string;
  icon: string;
  keywords: string;
  badge?: string;
}

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
  navigate: [targetView: string];
}>();

const query = ref("");
const inputEl = ref<HTMLInputElement | null>(null);

const ENTRIES: GuideEntry[] = [
  {
    id: "voiceprint_claim",
    group: "认识你和身边人",
    title: "认领随身听与熟人声纹",
    desc: "听手机随身听录到的未知声音，点两下绑定成具体熟人，线下见面与待办自动识别更准。",
    view: "phone:hear:voices",
    icon: "mic",
    keywords: "声纹 认领 说话人 随身听 旁边有人说 录音 声音 识别 绑定 voiceprint",
    badge: "建议先做",
  },
  {
    id: "people_archive",
    group: "认识你和身边人",
    title: "人物档案与资料卡",
    desc: "查看已记住的联系人、管理个人资料卡与二维码、修改关系标签或合并重复人物。",
    view: "people:list",
    icon: "users",
    keywords: "人物 档案 资料卡 二维码 好友 熟人 标签 备注 合并 people",
  },
  {
    id: "people_graph",
    group: "认识你和身边人",
    title: "人物关系图",
    desc: "直观查看联系人分组与互动关系，点击可打开档案。",
    view: "people:graph",
    icon: "compass",
    keywords: "关系图 星图 社交 网络 圈子 graph",
  },
  {
    id: "semantic_places",
    group: "认识你和身边人",
    title: "确认家 / 工位 / 常去地点",
    desc: "核对或手动纠正宿舍、公司、教室坐标，让到场自动销账和场景联动绝不误判。",
    view: "phone:life:places",
    icon: "compass",
    keywords: "地点 定位 位置 家 宿舍 工位 公司 办公室 教室 语义地点 gps location",
    badge: "建议先做",
  },
  {
    id: "persona_voice",
    group: "认识你和身边人",
    title: "定制桌宠人格与音色",
    desc: "调整她的人设背景、说话风格、语音克隆/TTS 音色以及气泡样式。",
    view: "persona",
    icon: "smile",
    keywords: "人格 人设 性格 设定 声音 音色 语音 说话 风格 persona",
  },
  {
    id: "parcel_butler",
    group: "让待办与日程更聪明",
    title: "快递与取件码管家",
    desc: "截图菜鸟/订单页自动抽取单号与取件码，支持自然口语问「到了几个快递」「买的电脑取件码是多少」并自动轮询物流。",
    view: "phone:life:parcel",
    icon: "inbox",
    keywords: "快递 取件码 取件号 菜鸟 驿站 包裹 物流 截图 到了几个 parcel",
    badge: "新功能",
  },
  {
    id: "matter_cards",
    group: "让待办与日程更聪明",
    title: "多态事项卡（同名区分）",
    desc: "把同名但职责/地点/时间不同的日常事项（如不同值班、不同小组）拆成独立档案，防止跨场次待办与事件串台。",
    view: "phone:life:matters",
    icon: "layers",
    keywords: "事项卡 同名 隔离 区分 值班 职责 地点 课表 串台 matter",
    badge: "新功能",
  },
  {
    id: "timetable_sessions",
    group: "让待办与日程更聪明",
    title: "导入课程表（单双周/校历）与课堂记录",
    desc: "截图或导入 .ics 课表、自动查学校校历定教学周，随身听提到「去上课」会自动补全具体课程、教室与老师。",
    view: "sessions",
    icon: "graduation",
    keywords: "课表 课程 单双周 校历 教学周 上课 会议 讲座 教室 老师 导入 timetable schedule ics",
    badge: "建议先做",
  },
  {
    id: "todo_watch",
    group: "让待办与日程更聪明",
    title: "待办清单 · 行动准备卡 · 自主权限",
    desc: "查看挂着的待办、临近日程的行动准备卡、一键恢复 24h 内划掉的事项，以及管理长期盯守与自主权限矩阵。",
    view: "todo",
    icon: "check-circle",
    keywords: "待办 提醒 恢复 撤销 销账 一直盯 周期 准备卡 权限 预算 todo watch prep",
  },
  {
    id: "unified_inbox",
    group: "让待办与日程更聪明",
    title: "待你处理（统一收件箱）",
    desc: "集中点头确认新抽出的待办、帮办提议、回复建议和习惯规律。",
    view: "inbox",
    icon: "inbox",
    keywords: "收件箱 确认 点头 提议 帮办 回复草稿 习惯 inbox",
  },
  {
    id: "wechat_sync",
    group: "让待办与日程更聪明",
    title: "接入微信消息线索",
    desc: "读取本机微信聊天记录，自动追踪跨群进展、提醒漏回消息与重要文件。",
    view: "wechat",
    icon: "message-circle",
    keywords: "微信 聊天 群聊 通讯录 朋友圈 消息 wechat",
  },
  {
    id: "qq_sync",
    group: "让待办与日程更聪明",
    title: "接入 QQ 只读消息线索",
    desc: "统一管理手机 QQ/TIM 通知桥、PC 端 OneBot 11（NapCat / Lagrange 只读）与官方 .txt 导出导入。",
    view: "qq",
    icon: "chat",
    keywords: "qq tim onebot napcat lagrange 群聊 私聊 聊天记录 导出 导入",
  },
  {
    id: "phone_pair",
    group: "连接你的设备与家居",
    title: "连接手机 App（配对 · 通话录音 · 随身听）",
    desc: "扫码配对手机端，启用离线随身听、通话录音接入、定位轨迹、实景 AR 合影与手机笔记同步。",
    view: "phone:link",
    icon: "smartphone",
    keywords: "手机 扫码 配对 随身听 通话录音 电话 笔记 ar 合影 拍照 phone",
  },
  {
    id: "watch_pair",
    group: "连接你的设备与家居",
    title: "连接手表（抬腕说话 · 气压楼层 · 睡眠）",
    desc: "连接穿戴端，支持抬腕语音、睡眠心率体征与气压楼层辅助判定。",
    view: "watch",
    icon: "watch",
    keywords: "手表 穿戴 心率 睡眠 气压 楼层 步数 watch",
  },
  {
    id: "desk_screen",
    group: "连接你的设备与家居",
    title: "开启桌面副屏（平板 / 扩展屏）",
    desc: "把闲置平板或扩展屏变成低功耗纯黑桌搭时钟、待办面板与快捷中控。",
    view: "desk",
    icon: "monitor",
    keywords: "副屏 平板 扩展屏 时钟 屏保 发热 节能 desk",
  },
  {
    id: "smart_home",
    group: "连接你的设备与家居",
    title: "智能家居与多房间自动化",
    desc: "接入灯具、充电站与摄像头等设备，配置分房间在座亮灯、离座熄屏与事件触发识别。",
    view: "smarthome",
    icon: "home",
    keywords: "智能家居 灯光 充电站 摄像头 房间 场景 联动 在座 离座 亮屏 smarthome",
  },
  {
    id: "game_teammate",
    group: "陪伴、具身与系统设置",
    title: "联机游戏 AI 独立队友",
    desc: "支持《星露谷物语》与《Minecraft》联机陪玩，可自动准备环境，局内支持语音对话与自主协作。",
    view: "life_xr:game",
    icon: "sparkles",
    keywords: "游戏 队友 联机 星露谷 我的世界 minecraft mc SMAPI Mineflayer 陪玩 开黑 game",
    badge: "新功能",
  },
  {
    id: "life_xr",
    group: "陪伴、具身与系统设置",
    title: "虚拟日常 · 游戏 · AR/VR",
    desc: "查看桌宠日常、相处状态、暂存消息，以及手机 AR 与 VRChat 连接。",
    view: "life_xr:life",
    icon: "sparkles",
    keywords: "虚拟生活 ar vr 具身 小日子 好感 灵魂 life xr",
  },
  {
    id: "memory_sky",
    group: "陪伴、具身与系统设置",
    title: "记忆与回忆",
    desc: "浏览回忆记录，查看或编辑个人画像、经历与规则。",
    view: "memory",
    icon: "book-heart",
    keywords: "记忆 回忆 星空 画像 经历 规则库 memory star",
  },
  {
    id: "periodic_reports",
    group: "陪伴、具身与系统设置",
    title: "每日 / 每周 / 年度复盘报告",
    desc: "阅读基于今天行为、情绪与睡眠自动生成的日/周/月/季/年复盘简报与长图海报。",
    view: "reports",
    icon: "bar-chart",
    keywords: "复盘 报告 日报 周报 月报 年报 日记 海报 report",
  },
  {
    id: "vision_privacy",
    group: "陪伴、具身与系统设置",
    title: "摄像头在座感知与隐私边界",
    desc: "管理电脑摄像头在座/环境识别、人脸核验以及隐私模式开关。",
    view: "vision",
    icon: "eye",
    keywords: "摄像头 视觉 在座 隐私 边界 人脸 识别 vision privacy",
  },
  {
    id: "desktop_guide_assist",
    group: "陪伴、具身与系统设置",
    title: "桌面伴随操作 · 干活与权限",
    desc: "管理桌宠帮办任务、浏览器/桌面自动化执行权限，也可直接口头说「开启桌面标注」让她圈出下一步操作。",
    view: "work",
    icon: "wrench",
    keywords: "桌面 标注 帮我点 伴随操作 引导 屏幕 鼠标 浏览器 gui 干活 权限 续标 guide work",
  },
  {
    id: "air_gesture",
    group: "连接你的设备与家居",
    title: "隔空手势操控电脑",
    desc: "通过摄像头识别手势控制电脑（翻页、切窗口、播放暂停、调音量），附带快捷轮盘与键盘。",
    view: "vision:gesture",
    icon: "sparkles",
    keywords: "手势 隔空 鼠标 键盘 轮盘 mediapipe gesture 遥控",
    badge: "新功能",
  },
  {
    id: "mail_calendar_sync",
    group: "连接你的设备与家居",
    title: "邮箱集成（QQ / 163 / Gmail）与手机日历",
    desc: "统一接入 QQ/163 邮箱收发与 Gmail 只读同步，以及手机系统日历读取与预览确认写回。",
    view: "integrations:mail",
    icon: "mail",
    keywords: "邮箱 qq邮箱 163 gmail 邮件 日历 calendar 同步",
  },
  {
    id: "rana_favorites",
    group: "连接你的设备与家居",
    title: "收藏库 Rana（B站 / 抖音同机部署与登录口）",
    desc: "登录 B 站或抖音后同步收藏内容，自动整理笔记，无需额外服务器。",
    view: "integrations:rana",
    icon: "star",
    keywords: "rana 收藏 b站 哔哩哔哩 抖音 扫码 登录 热梗 知识",
    badge: "新功能",
  },
  {
    id: "extensions_mcp",
    group: "连接你的设备与家居",
    title: "外部扩展（远程 MCP / 开放技能 / 视觉手眼）",
    desc: "安装与管理外部 MCP 服务器、复制 Partita Context MCP 给其他智能体、导入 SKILL.md 技能或联动 MiniSkydive。",
    view: "integrations:mcp",
    icon: "plug",
    keywords: "扩展 插件 mcp skill 技能 miniskydive 视觉手眼 context extensions",
  },
  {
    id: "boot_ceremony",
    group: "陪伴、具身与系统设置",
    title: "互动节奏与开机动画",
    desc: "调整主动发言频率、无声念头、自由互动模式与开机动画。",
    view: "settings:rhythm",
    icon: "sliders",
    keywords: "节奏 主动发言 念头 meta 开机 动画 特效 演出 boot",
  },
  {
    id: "model_settings",
    group: "陪伴、具身与系统设置",
    title: "模型路由 · 按需模块 · 本机小模型",
    desc: "配置云端/本机大模型槽位、开关控制台模块、查看 Token 费用账本与时区设置。",
    view: "settings:models",
    icon: "cpu",
    keywords: "模型 api key 费用 时区 模块 ollama 本机 settings model",
  },
];

const filteredGroups = computed(() => {
  const q = query.value.trim().toLowerCase();
  const list = q
    ? ENTRIES.filter((e) =>
        `${e.title} ${e.desc} ${e.group} ${e.keywords}`.toLowerCase().includes(q),
      )
    : ENTRIES;
  const groups: Array<{ name: string; items: GuideEntry[] }> = [];
  for (const item of list) {
    let g = groups.find((x) => x.name === item.group);
    if (!g) {
      g = { name: item.group, items: [] };
      groups.push(g);
    }
    g.items.push(item);
  }
  return groups;
});

function pick(item: GuideEntry) {
  emit("navigate", item.view);
  emit("close");
  query.value = "";
}

function onKeydown(ev: KeyboardEvent) {
  if (ev.key === "Escape" && props.open) {
    emit("close");
  }
}

watch(
  () => props.open,
  async (v) => {
    if (v) {
      await nextTick();
      inputEl.value?.focus();
    }
  },
);

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="fg-backdrop" role="dialog" aria-modal="true" aria-label="功能导览与快速上手" @click.self="emit('close')">
      <div class="fg-panel">
        <header class="fg-head">
          <div>
            <span class="fg-eyebrow"></span>
            <h2 class="fg-title">功能导览</h2>
          </div>
          <button type="button" class="fg-close" aria-label="关闭导览" @click="emit('close')">✕</button>
        </header>

        <div class="fg-search-box">
          <span class="fg-search-ic" aria-hidden="true">⌕</span>
          <input
            ref="inputEl"
            v-model="query"
            class="fg-search"
            type="search"
            placeholder="输入想做的事，例如：查取件码、星露谷队友、认领声纹、改宿舍位置、导入课表…"
          />
          <kbd class="fg-kbd">ESC</kbd>
        </div>

        <div class="fg-body">
          <section v-for="grp in filteredGroups" :key="grp.name" class="fg-group">
            <h3 class="fg-group-title">{{ grp.name }}</h3>
            <div class="fg-grid">
              <button
                v-for="item in grp.items"
                :key="item.id"
                type="button"
                class="fg-card"
                @click="pick(item)"
              >
                <span class="fg-card-ic"><UiIcon :name="item.icon" :size="16" /></span>
                <div class="fg-card-copy">
                  <div class="fg-card-top">
                    <span class="fg-card-title">{{ item.title }}</span>
                    <span v-if="item.badge" class="fg-card-badge">{{ item.badge }}</span>
                  </div>
                  <p class="fg-card-desc">{{ item.desc }}</p>
                </div>
                <span class="fg-arrow" aria-hidden="true">→</span>
              </button>
            </div>
          </section>

          <div v-if="!filteredGroups.length" class="fg-empty">
            没有匹配「{{ query }}」的功能，试试搜「声纹」「地点」「课表」「手机」「待办」。
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.fg-backdrop {
  position: fixed;
  inset: 0;
  z-index: 900;
  background: rgba(8, 10, 15, 0.68);
  backdrop-filter: blur(8px);
  display: grid;
  place-items: center;
  padding: 20px;
}

.fg-panel {
  width: min(860px, 100%);
  max-height: min(84vh, 760px);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  border-radius: 18px;
  box-shadow: var(--shadow-pop);
  overflow: hidden;
}

.fg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 22px 12px;
  border-bottom: 1px solid var(--border-subtle);
}
.fg-eyebrow {
  display: block;
  font-family: var(--font-mono);
  font-size: 10.5px;
  letter-spacing: 0.12em;
  color: var(--accent);
}
.fg-title {
  margin: 4px 0 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}
.fg-close {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  cursor: pointer;
}
.fg-close:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.fg-search-box {
  position: relative;
  display: flex;
  align-items: center;
  padding: 12px 22px;
  border-bottom: 1px solid var(--border-subtle);
}
.fg-search-ic {
  position: absolute;
  left: 34px;
  color: var(--text-muted);
  font-size: 15px;
  pointer-events: none;
}
.fg-search {
  width: 100%;
  padding: 10px 56px 10px 34px;
  border-radius: 11px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 13.5px;
  outline: none;
}
.fg-search:focus {
  border-color: var(--accent-border);
}
.fg-kbd {
  position: absolute;
  right: 34px;
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-muted);
}

.fg-body {
  padding: 16px 22px 22px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.fg-group-title {
  margin: 0 0 10px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-secondary);
}

.fg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: 10px;
}

.fg-card {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  text-align: left;
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.fg-card:hover {
  border-color: var(--accent-border);
  background: var(--bg-hover);
}
.fg-card-ic {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border-radius: 9px;
  display: grid;
  place-items: center;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent);
}
.fg-card-copy {
  flex: 1;
  min-width: 0;
}
.fg-card-top {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.fg-card-title {
  font-size: 13.5px;
  font-weight: 600;
}
.fg-card-badge {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--status-ok) 15%, transparent);
  color: var(--status-ok);
  font-weight: 550;
}
.fg-card-desc {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.fg-arrow {
  color: var(--text-muted);
  font-size: 13px;
  margin-top: 6px;
}
.fg-card:hover .fg-arrow {
  color: var(--accent);
}

.fg-empty {
  text-align: center;
  padding: 36px 12px;
  font-size: 13px;
  color: var(--text-muted);
}
</style>
