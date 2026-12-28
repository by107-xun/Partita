import { HEADROOM_PX, bottomReservePx, headroomPx } from "../embodiment/stageFraming";

export interface DockTopInput {
  winW: number;
  winH: number;
  dockSize: number;
  isSprite: boolean;
  cropLevel?: "full" | "half" | "head" | string;
  measuredAnchorY?: number | null;
}

export interface DockOverlayInput {
  dockSide: "left" | "right";
  winW: number;
  winH: number;
  dockSize: number;
  dockOffset: number;
  cardTop?: number;
  maxCardW?: number;
  minSideW?: number;
  fitContent?: boolean;
}

export interface DockOverlayLayout {
  placement: "side" | "below" | "above";
  winLeft: number;
  winTop: number;
  width: number;
  maxHeight: number;
  shiftedUp: boolean;
  style: Record<string, string>;
}

const EDGE_PAD = 8;
const AVATAR_GAP = 8;

export function computeDockedCardTop(input: DockTopInput): number {
  const w = Math.max(160, Math.round(input.winW));
  const h = Math.max(120, Math.round(input.winH));
  const dockSize = Math.max(32, Math.round(input.dockSize));
  const minTop = EDGE_PAD;
  const maxTop = Math.max(minTop, h - dockSize - EDGE_PAD);

  let anchorY: number;
  if (typeof input.measuredAnchorY === "number" && Number.isFinite(input.measuredAnchorY) && input.measuredAnchorY > 0) {
    anchorY = input.measuredAnchorY;
  } else {
    const cardH = Math.max(80, h - EDGE_PAD * 2);
    const bottomReserve = bottomReservePx(cardH);
    const innerBottom = h - EDGE_PAD - bottomReserve;
    if (input.isSprite) {
      const innerTop = EDGE_PAD + HEADROOM_PX;
      const innerW = Math.max(80, w - EDGE_PAD * 2 - 16);
      const innerH = Math.max(80, innerBottom - innerTop);
      const drawnH = Math.min(innerW, innerH);
      const drawnTop = innerBottom - drawnH;
      anchorY = drawnTop + drawnH * 0.58;
    } else {
      const topY = EDGE_PAD + headroomPx(cardH);
      const charH = Math.max(80, innerBottom - topY);
      const ratio = input.cropLevel === "head" ? 0.54 : input.cropLevel === "half" ? 0.42 : 0.30;
      anchorY = topY + charH * ratio;
    }
  }

  return Math.round(Math.max(minTop, Math.min(maxTop, anchorY - dockSize / 2)));
}

export function computeDockedOverlayLayout(input: DockOverlayInput): DockOverlayLayout {
  const w = Math.max(160, Math.round(input.winW));
  const h = Math.max(140, Math.round(input.winH));
  const dockSize = Math.max(32, Math.round(input.dockSize));
  const maxOffset = Math.max(0, w - dockSize - EDGE_PAD);
  const offset = Math.max(0, Math.min(Math.round(input.dockOffset), maxOffset));
  const cardTop = Math.max(EDGE_PAD, Math.min(Math.max(EDGE_PAD, h - dockSize - EDGE_PAD), Math.round(input.cardTop ?? EDGE_PAD)));
  const maxCardW = input.maxCardW ?? 268;
  const minSideW = input.minSideW ?? 196;

  const cardLeft = input.dockSide === "left" ? offset : w - dockSize - offset;

  const visMinX = input.dockSide === "left" ? offset + EDGE_PAD : EDGE_PAD;
  const visMaxX = input.dockSide === "right" ? w - offset - EDGE_PAD : w - EDGE_PAD;
  const visW = Math.max(120, visMaxX - visMinX);

  const sideAvailW = input.dockSide === "right"
    ? Math.max(0, cardLeft - AVATAR_GAP - visMinX)
    : Math.max(0, visMaxX - (cardLeft + dockSize + AVATAR_GAP));

  if (sideAvailW >= minSideW) {
    const width = Math.round(Math.min(maxCardW, sideAvailW));
    const winLeft = input.dockSide === "right"
      ? Math.max(visMinX, cardLeft - AVATAR_GAP - width)
      : Math.min(visMaxX - width, cardLeft + dockSize + AVATAR_GAP);
    const minSideRoomH = input.fitContent ? 150 : 230;
    const roomBelow = Math.max(0, h - EDGE_PAD - cardTop);
    const fullRoom = Math.max(110, h - EDGE_PAD * 2);
    const needShiftUp = roomBelow < minSideRoomH && cardTop > EDGE_PAD;
    const winTop = needShiftUp
      ? Math.round(Math.max(EDGE_PAD, h - EDGE_PAD - Math.min(minSideRoomH + 30, fullRoom)))
      : cardTop;
    const maxHeight = Math.max(100, h - EDGE_PAD - winTop);
    const style: Record<string, string> = {
      top: `${Math.round(winTop - cardTop)}px`,
      bottom: "auto",
      left: input.fitContent && input.dockSide === "right" ? "auto" : `${Math.round(winLeft - cardLeft)}px`,
      right: input.fitContent && input.dockSide === "right" ? `${dockSize + AVATAR_GAP}px` : "auto",
      minWidth: "0px",
      maxWidth: `${width}px`,
      maxHeight: `${maxHeight}px`,
      transform: "none",
    };
    if (!input.fitContent) {
      style.width = `${width}px`;
      style.overflowX = "hidden";
      style.overflowY = "auto";
    }
    return {
      placement: "side",
      winLeft: Math.round(winLeft),
      winTop,
      width,
      maxHeight,
      shiftedUp: winTop < cardTop,
      style,
    };
  }

  const width = Math.round(Math.min(maxCardW, visW));
  const rawLeft = input.dockSide === "right" ? cardLeft + dockSize - width : cardLeft;
  const winLeft = Math.round(Math.max(visMinX, Math.min(visMaxX - width, rawLeft)));
  const belowWinTop = cardTop + dockSize + AVATAR_GAP;
  const roomBelow = Math.max(0, h - EDGE_PAD - belowWinTop);
  const roomAbove = Math.max(0, cardTop - AVATAR_GAP - EDGE_PAD);

  if (roomAbove > roomBelow && roomBelow < 170) {
    const maxHeight = Math.max(100, roomAbove);
    const style: Record<string, string> = {
      top: "auto",
      bottom: `${dockSize + AVATAR_GAP}px`,
      left: `${Math.round(winLeft - cardLeft)}px`,
      right: "auto",
      minWidth: "0px",
      maxWidth: `${width}px`,
      maxHeight: `${maxHeight}px`,
      transform: "none",
    };
    if (!input.fitContent) {
      style.width = `${width}px`;
      style.overflowX = "hidden";
      style.overflowY = "auto";
    }
    return {
      placement: "above",
      winLeft,
      winTop: EDGE_PAD,
      width,
      maxHeight,
      shiftedUp: true,
      style,
    };
  }

  const relTop = dockSize + AVATAR_GAP;
  const maxHeight = Math.max(100, roomBelow);
  const style: Record<string, string> = {
    top: `${relTop}px`,
    bottom: "auto",
    left: `${Math.round(winLeft - cardLeft)}px`,
    right: "auto",
    minWidth: "0px",
    maxWidth: `${width}px`,
    maxHeight: `${maxHeight}px`,
    transform: "none",
  };
  if (!input.fitContent) {
    style.width = `${width}px`;
    style.overflowX = "hidden";
    style.overflowY = "auto";
  }
  return {
    placement: "below",
    winLeft,
    winTop: belowWinTop,
    width,
    maxHeight,
    shiftedUp: false,
    style,
  };
}
