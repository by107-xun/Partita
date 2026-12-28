import { ref } from "vue";
import type RichBubble from "../components/RichBubble.vue";
import type { RichBubbleAction, RichBubbleCard, RichBubbleTodoItem } from "../../shared/protocol";

export interface UsePetRichBubbleDeps {
  isBubblesMuted: () => boolean;
  isFullscreenQuiet: () => boolean;
  clearPokeBanner: () => void;
  setBubbleLockUntil: (untilMs: number) => void;
  markActive: () => void;
  sendWs: (msg: Record<string, unknown>) => void;
  showBubble: (text: string, stay?: number, priority?: boolean, sticker?: string) => void;
  openAdmin: (tab?: string) => void;
}

export function usePetRichBubble(deps: UsePetRichBubbleDeps) {
  const richBubble = ref<RichBubbleCard | null>(null);
  const richBubbleComp = ref<InstanceType<typeof RichBubble> | null>(null);
  const richBubbleHovering = ref(false);
  let richBubbleTimer: number | undefined;

  function clearRichBubble() {
    richBubble.value = null;
    richBubbleHovering.value = false;
    if (richBubbleTimer) {
      window.clearTimeout(richBubbleTimer);
      richBubbleTimer = undefined;
    }
  }

  function scheduleRichBubbleDismiss(stayMs: number) {
    if (richBubbleTimer) window.clearTimeout(richBubbleTimer);
    richBubbleTimer = window.setTimeout(function tick() {
      if (richBubbleHovering.value) {
        richBubbleTimer = window.setTimeout(tick, 1800);
        return;
      }
      richBubble.value = null;
      richBubbleTimer = undefined;
    }, stayMs);
  }

  function showRichBubble(card: RichBubbleCard, fallbackText = "") {
    if (deps.isBubblesMuted()) return;
    if (deps.isFullscreenQuiet() && card.kind !== "todo_checklist" && card.kind !== "confirm") return;
    deps.clearPokeBanner();
    const normalized: RichBubbleCard = {
      ...card,
      body: card.body || fallbackText || undefined,
    };
    richBubble.value = normalized;
    const stay = Math.max(6000, Math.min(30_000, card.stayMs ?? 14_000));
    deps.setBubbleLockUntil(Date.now() + stay);
    scheduleRichBubbleDismiss(stay);
  }

  function onRichBubbleHover(hovering: boolean) {
    richBubbleHovering.value = hovering;
  }

  function onRichBubbleToggleTodo(item: RichBubbleTodoItem) {
    deps.markActive();
    deps.sendWs({
      type: "close_todo",
      payload: { id: item.id, state: "done", why: "桌面富气泡直接勾选完成" },
    });
    const cur = richBubble.value;
    if (cur?.todos?.length && cur.todos.every((t) => t.id === item.id || t.done)) {
      window.setTimeout(() => {
        if (richBubble.value === cur) {
          clearRichBubble();
          deps.showBubble("✓ 已勾选办完啦～", 2400, true);
        }
      }, 650);
    }
  }

  function onRichBubbleAction(action: RichBubbleAction) {
    deps.markActive();
    if (action.kind === "dismiss") {
      clearRichBubble();
      return;
    }
    if (action.kind === "close_todo" && typeof action.todoId === "number") {
      deps.sendWs({
        type: "close_todo",
        payload: { id: action.todoId, state: "done", why: "桌面富气泡一键标完" },
      });
      clearRichBubble();
      deps.showBubble("✓ 记下办完啦～", 2400, true);
      return;
    }
    if (action.kind === "answer_pending") {
      deps.sendWs({ type: "answer_pending", payload: { ok: Boolean(action.yes) } });
      clearRichBubble();
      return;
    }
    if (action.kind === "open_admin") {
      deps.openAdmin(action.tab);
      clearRichBubble();
      return;
    }
    if (action.kind === "send_text" && action.text?.trim()) {
      clearRichBubble();
      deps.sendWs({ type: "user_message", payload: { text: action.text.trim() } });
    }
  }

  return {
    richBubble,
    richBubbleComp,
    richBubbleHovering,
    clearRichBubble,
    scheduleRichBubbleDismiss,
    showRichBubble,
    onRichBubbleHover,
    onRichBubbleToggleTodo,
    onRichBubbleAction,
  };
}
