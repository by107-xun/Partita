import { diffUiaSnapshots } from "./snapshotDiff";
import type { GuideAnnotation, UiaSnapshot } from "./types";

export interface TileDiffMetrics {
  meanAbsDiff: number;
  maxAbsDiff: number;
  changedTiles: number;
}

export interface ReadbackVerifyResult {
  verified: boolean;
  kind: "window_changed" | "uia_state_changed" | "visual_diff_changed" | "no_effect";
  summary: string;
  tileMetrics?: TileDiffMetrics;
}

export function computeTileDiffScore(
  beforeTiles?: readonly number[] | null,
  afterTiles?: readonly number[] | null,
): TileDiffMetrics | null {
  if (!beforeTiles?.length || !afterTiles?.length) return null;
  const n = Math.min(beforeTiles.length, afterTiles.length);
  if (n < 16) return null;
  let sum = 0;
  let max = 0;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs((beforeTiles[i] ?? 0) - (afterTiles[i] ?? 0));
    sum += d;
    if (d > max) max = d;
    if (d >= 10) changed++;
  }
  return {
    meanAbsDiff: Math.round((sum / n) * 100) / 100,
    maxAbsDiff: max,
    changedTiles: changed,
  };
}

export function verifyGuiActionReadback(params: {
  beforeSnap: UiaSnapshot | null;
  afterSnap: UiaSnapshot | null;
  beforeTiles?: readonly number[] | null;
  afterTiles?: readonly number[] | null;
  annotated: GuideAnnotation | null;
}): ReadbackVerifyResult {
  const { beforeSnap, afterSnap, beforeTiles, afterTiles, annotated } = params;

  if (beforeSnap && afterSnap && !afterSnap.skippedOwnWindow) {
    if (beforeSnap.hwnd !== afterSnap.hwnd || beforeSnap.app !== afterSnap.app) {
      const targetName = afterSnap.title.slice(0, 24) || afterSnap.app || "新窗口";
      return {
        verified: true,
        kind: "window_changed",
        summary: `读回确认已切到「${targetName}」`,
      };
    }
    if (beforeSnap.title !== afterSnap.title) {
      return {
        verified: true,
        kind: "window_changed",
        summary: `读回确认界面已更新为「${afterSnap.title.slice(0, 24)}」`,
      };
    }

    const diff = diffUiaSnapshots(beforeSnap, afterSnap, annotated, []);
    if (diff.annotatedStepDone || diff.stateChanges.length > 0) {
      const note = diff.stateChanges[0] || (annotated ? `「${annotated.label}」状态已更新` : "界面控件已响应");
      return {
        verified: true,
        kind: "uia_state_changed",
        summary: `读回确认：${note}`,
      };
    }
  }

  const tileMetrics = computeTileDiffScore(beforeTiles, afterTiles);
  if (tileMetrics && (tileMetrics.changedTiles >= 3 || tileMetrics.meanAbsDiff >= 3.2 || tileMetrics.maxAbsDiff >= 24)) {
    return {
      verified: true,
      kind: "visual_diff_changed",
      summary: `视觉读回确认画面已变化（${tileMetrics.changedTiles} 处区域刷新）`,
      tileMetrics,
    };
  }

  return {
    verified: false,
    kind: "no_effect",
    summary: "点击后界面没有明显变化（可能被遮挡或非可点击区域）",
    ...(tileMetrics ? { tileMetrics } : {}),
  };
}
