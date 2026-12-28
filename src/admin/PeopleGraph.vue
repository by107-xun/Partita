<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { PeopleGraphEdge, PeopleGraphNode } from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ nodes: PeopleGraphNode[]; edges: PeopleGraphEdge[] }>();
const emit = defineEmits<{ (e: "open", personId: number): void }>();

type SkyMode = "sky" | "constellations" | "bonds" | "all";

const skyMode = ref<SkyMode>("sky");
const searchQuery = ref("");
const hoverId = ref<string | null>(null);
const selectedId = ref<string | null>(null);
const chainIds = ref<string[]>([]);
const pathMode = ref(false);
const pathStartId = ref<string | null>(null);
const pathEndId = ref<string | null>(null);
const activeConstellationId = ref<string | null>(null);
const drawerOpen = ref(true);

const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const svgEl = ref<SVGSVGElement | null>(null);
let panDrag: { startX: number; startY: number; origX: number; origY: number; moved: boolean } | null = null;

function hash01(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

const nodeById = computed(() => {
  const m = new Map<string, PeopleGraphNode>();
  for (const n of props.nodes) m.set(n.id, n);
  return m;
});

interface NeighborInfo {
  otherId: string;
  other: PeopleGraphNode;
  kind: PeopleGraphEdge["kind"];
  label: string;
  guess: boolean;
  weight: number;
}

const adjacency = computed(() => {
  const map = new Map<string, NeighborInfo[]>();
  const nm = nodeById.value;
  for (const n of props.nodes) map.set(n.id, []);
  for (const e of props.edges) {
    const na = nm.get(e.a);
    const nb = nm.get(e.b);
    if (!na || !nb) continue;
    const baseLabel =
      e.label ||
      (e.kind === "private" ? "私聊" : e.kind === "member" ? "同群" : e.kind === "talk" ? "群内互动" : "关联");
    map.get(e.a)?.push({ otherId: e.b, other: nb, kind: e.kind, label: baseLabel, guess: !!e.guess, weight: e.weight });
    map.get(e.b)?.push({ otherId: e.a, other: na, kind: e.kind, label: baseLabel, guess: !!e.guess, weight: e.weight });
  }
  for (const [nodeId, list] of map.entries()) {
    list.sort((a, b) => {
      const aLabeled = a.kind === "link" || (a.label !== "同群" && a.label !== "私聊" && a.label !== "群内互动") ? 1 : 0;
      const bLabeled = b.kind === "link" || (b.label !== "同群" && b.label !== "私聊" && b.label !== "群内互动") ? 1 : 0;
      if (aLabeled !== bLabeled) return bLabeled - aLabeled;
      if (a.guess !== b.guess) return a.guess ? 1 : -1;
      return b.weight - a.weight;
    });
    const seen = new Set<string>();
    const deduped: NeighborInfo[] = [];
    for (const item of list) {
      if (seen.has(item.otherId)) continue;
      seen.add(item.otherId);
      deduped.push(item);
    }
    map.set(nodeId, deduped);
  }
  return map;
});

const personRelationTag = computed(() => {
  const tags = new Map<string, { label: string; confirmed: boolean }>();
  for (const e of props.edges) {
    if (!e.label) continue;
    const target = e.a === "me" ? e.b : e.b === "me" ? e.a : null;
    if (!target) continue;
    const prev = tags.get(target);
    if (!prev || (!e.guess && prev.confirmed === false)) {
      tags.set(target, { label: e.label, confirmed: !e.guess });
    }
  }
  return tags;
});

interface ConstellationMeta {
  groupId: string;
  name: string;
  shortName: string;
  members: PeopleGraphNode[];
  hue: string;
}

const CONSTELLATION_HUES = [
  "#8FB8F2",
  "#DFC088",
  "#9DD8C4",
  "#B8A7E8",
  "#E0A5B5",
  "#8BC9DB",
  "#C7CF94",
  "#A9B8E6",
];

const constellations = computed<ConstellationMeta[]>(() => {
  const groups = props.nodes
    .filter((n) => n.kind === "group")
    .map((g) => {
      const members = (adjacency.value.get(g.id) ?? [])
        .filter((nb) => nb.other.kind === "person")
        .map((nb) => nb.other)
        .sort((a, b) => b.weight - a.weight);
      const clean = g.label.replace(/^群[··\s]?/, "").trim();
      const shortName = clean.length > 9 ? `${clean.slice(0, 8)}…` : clean;
      return { groupId: g.id, name: clean, shortName, members };
    })
    .filter((g) => g.members.length >= 2)
    .sort((a, b) => b.members.length - a.members.length);

  return groups.map((g, i) => ({
    ...g,
    hue: CONSTELLATION_HUES[i % CONSTELLATION_HUES.length],
  }));
});

const globalStats = computed(() => {
  const people = props.nodes.filter((n) => n.kind === "person");
  const groups = props.nodes.filter((n) => n.kind === "group");
  const labeled = props.edges.filter((e) => !!e.label).length;
  const brightStars = [...people]
    .filter((p) => p.weight > 0 || personRelationTag.value.has(p.id))
    .sort((a, b) => {
      const aConf = personRelationTag.value.get(a.id)?.confirmed ? 12 : 0;
      const bConf = personRelationTag.value.get(b.id)?.confirmed ? 12 : 0;
      return b.weight + bConf - (a.weight + aConf);
    })
    .slice(0, 10);
  return {
    peopleCount: people.length,
    groupCount: groups.length,
    labeledCount: labeled,
    brightStars,
  };
});

interface StarNode {
  node: PeopleGraphNode;
  x: number;
  y: number;
  mag: 0 | 1 | 2 | 3 | 4;
  coreR: number;
  haloR: number;
  spikeLen: number;
  tint: string;
  constellationId?: string;
  showLabelAtRest: boolean;
  labelDy: number;
}

function measureSvgTextW(text: string, fontSize: number, letterSpacingEm = 0.04): number {
  if (!text) return 0;
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x2e80 || (code >= 0xff00 && code <= 0xffef)) {
      w += fontSize * 1.06;
    } else if (code >= 0x41 && code <= 0x5a) {
      w += fontSize * 0.68;
    } else if ((code >= 0x30 && code <= 0x39) || code === 0x2b || code === 0x25) {
      w += fontSize * 0.6;
    } else if (code === 0x20 || code === 0x2e || code === 0x2f || code === 0x3f || code === 0xb7 || code === 0x28 || code === 0x29) {
      w += fontSize * 0.44;
    } else {
      w += fontSize * 0.56;
    }
  }
  return w + Math.max(0, text.length - 1) * fontSize * letterSpacingEm;
}

interface LabelBox {
  x: number;
  y: number;
  hw: number;
  hh: number;
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return Math.abs(a.x - b.x) < a.hw + b.hw && Math.abs(a.y - b.y) < a.hh + b.hh;
}

interface ConstellationRegion {
  id: string;
  name: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  hue: string;
  memberCount: number;
  labelX: number;
  labelY: number;
  backbone: Array<{ a: string; b: string }>;
}

interface BgDustStar {
  x: number;
  y: number;
  r: number;
  opacity: number;
  twinkle: boolean;
  delay: string;
}

function buildStarMST(points: Array<{ id: string; x: number; y: number }>): Array<{ a: string; b: string }> {
  if (points.length <= 1) return [];
  const used = new Set<number>([0]);
  const edges: Array<{ a: string; b: string }> = [];
  while (used.size < points.length) {
    let bestU = -1;
    let bestV = -1;
    let bestD = Infinity;
    for (const u of used) {
      for (let v = 0; v < points.length; v++) {
        if (used.has(v)) continue;
        const d = Math.hypot(points[u].x - points[v].x, points[u].y - points[v].y);
        if (d < bestD) {
          bestD = d;
          bestU = u;
          bestV = v;
        }
      }
    }
    if (bestV < 0) break;
    used.add(bestV);
    edges.push({ a: points[bestU].id, b: points[bestV].id });
  }
  return edges;
}

function relaxStars(stars: StarNode[], minDist = 48, iterations = 14) {
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < stars.length; i++) {
      for (let j = i + 1; j < stars.length; j++) {
        const a = stars[i];
        const b = stars[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.01;
        const target = a.mag === 0 || b.mag === 0 ? minDist + 24 : a.mag <= 1 && b.mag <= 1 ? minDist + 10 : minDist;
        if (d < target) {
          const push = (target - d) * 0.42;
          const nx = dx / d;
          const ny = dy / d;
          if (a.mag !== 0) {
            a.x -= nx * push;
            a.y -= ny * push;
          }
          if (b.mag !== 0) {
            b.x += nx * push;
            b.y += ny * push;
          }
        }
      }
    }
  }
}

const layout = computed(() => {
  const nm = nodeById.value;
  const allNodes = props.nodes;
  const owner = nm.get("me") ?? allNodes.find((n) => n.kind === "owner") ?? null;

  const people = allNodes
    .filter((n) => n.kind === "person")
    .sort((a, b) => {
      const aConf = personRelationTag.value.get(a.id)?.confirmed ? 1 : 0;
      const bConf = personRelationTag.value.get(b.id)?.confirmed ? 1 : 0;
      const aScore = a.weight * 2.2 + aConf * 18 + (personRelationTag.value.has(a.id) ? 7 : 0);
      const bScore = b.weight * 2.2 + bConf * 18 + (personRelationTag.value.has(b.id) ? 7 : 0);
      if (bScore !== aScore) return bScore - aScore;
      return a.label.localeCompare(b.label, "zh");
    });

  const stars: StarNode[] = [];
  const regions: ConstellationRegion[] = [];
  const placedIds = new Set<string>();

  const pushStar = (
    node: PeopleGraphNode,
    x: number,
    y: number,
    mag: StarNode["mag"],
    tint: string,
    showLabelAtRest: boolean,
    constellationId?: string,
  ) => {
    if (placedIds.has(node.id)) return;
    placedIds.add(node.id);
    const coreR = mag === 0 ? 5.6 : mag === 1 ? 4.1 : mag === 4 ? 3.5 : mag === 2 ? 2.9 : 2.1;
    const haloR = mag === 0 ? 22 : mag === 1 ? 14 : mag === 4 ? 12 : mag === 2 ? 9.5 : 6.5;
    const spikeLen = mag === 0 ? 21 : mag === 1 ? 12.5 : mag === 4 ? 8.5 : 0;
    const labelDy = mag === 0 ? spikeLen + 12 : mag === 1 ? spikeLen + 10 : coreR + 14;
    stars.push({ node, x, y, mag, coreR, haloR, spikeLen, tint, constellationId, showLabelAtRest, labelDy });
  };

  if (owner) {
    pushStar(owner, 0, 0, 0, "#FFF6DF", true);
  }

  const q = searchQuery.value.trim().toLowerCase();

  if (skyMode.value === "bonds") {
    const relIds = new Set<string>();
    for (const e of props.edges) {
      if (!e.label) continue;
      if (e.a !== "me") relIds.add(e.a);
      if (e.b !== "me") relIds.add(e.b);
    }
    const relPeople = people.filter((p) => relIds.has(p.id));
    const golden = 2.399963229728653;
    relPeople.forEach((p, i) => {
      const conf = personRelationTag.value.get(p.id)?.confirmed;
      const baseR = conf ? 132 + (i % 3) * 38 : 225 + (i % 3) * 42;
      const a = i * golden - Math.PI / 2 + (hash01(p.id) - 0.5) * 0.28;
      const r = baseR + (hash01(`${p.id}:r`) - 0.5) * 26;
      pushStar(p, Math.cos(a) * r, Math.sin(a) * r, conf ? 1 : 2, conf ? "#F6DEB0" : "#B8D2F7", true);
    });
    relaxStars(stars, 56, 16);
  } else {
    const maxConstellations = skyMode.value === "all" ? 10 : skyMode.value === "constellations" ? 8 : 6;
    const topConsts = constellations.value.slice(0, maxConstellations);

    if (skyMode.value !== "constellations") {
      const innerCrown = people.slice(0, 7);
      const step = (Math.PI * 2) / Math.max(1, innerCrown.length);
      innerCrown.forEach((p, i) => {
        const jitterA = (hash01(`${p.id}:a`) - 0.5) * 0.34;
        const a = i * step - Math.PI / 2 + 0.35 + jitterA;
        const r = 118 + (i % 2 === 0 ? 0 : 34) + (hash01(`${p.id}:r`) - 0.5) * 24;
        const confirmed = personRelationTag.value.get(p.id)?.confirmed;
        pushStar(p, Math.cos(a) * r, Math.sin(a) * r, 1, confirmed ? "#F7DFB0" : "#DCEBFF", true);
      });
    }

    const sectorCount = Math.max(1, topConsts.length);
    topConsts.forEach((c, ci) => {
      const sectorAngle = (ci / sectorCount) * Math.PI * 2 - Math.PI / 2 + 0.24 + (hash01(`${c.groupId}:sa`) - 0.5) * 0.14;
      const sectorR =
        skyMode.value === "constellations"
          ? 248 + (ci % 2) * 52
          : 288 + (ci % 2) * 58;
      const cx = Math.cos(sectorAngle) * sectorR;
      const cy = Math.sin(sectorAngle) * sectorR;

      const maxMembers = skyMode.value === "all" ? 10 : skyMode.value === "constellations" ? 8 : 5;
      const membersToPlace = c.members.filter((m) => !placedIds.has(m.id)).slice(0, maxMembers);
      const groupNode = nm.get(c.groupId);

      const clusterPoints: Array<{ id: string; x: number; y: number }> = [];

      if (groupNode) {
        pushStar(groupNode, cx, cy, 4, c.hue, false, c.groupId);
        clusterPoints.push({ id: groupNode.id, x: cx, y: cy });
      }

      const mCount = membersToPlace.length;
      membersToPlace.forEach((m, mi) => {
        const spread = Math.min(Math.PI * 1.45, Math.max(1.2, mCount * 0.58));
        const baseA = sectorAngle + (mCount === 1 ? 0 : (mi / (mCount - 1) - 0.5) * spread);
        const a = baseA + (hash01(`${m.id}:ca`) - 0.5) * 0.35;
        const dist = 54 + (mi % 2) * 34 + hash01(`${m.id}:cr`) * 28;
        const mx = cx + Math.cos(a) * dist;
        const my = cy + Math.sin(a) * dist;
        const isBright = m.weight >= 14 || !!personRelationTag.value.get(m.id)?.confirmed;
        const showRest = isBright || mi < 3 || skyMode.value === "constellations";
        pushStar(m, mx, my, isBright ? 1 : 2, isBright ? "#F5E2BC" : c.hue, showRest, c.groupId);
        clusterPoints.push({ id: m.id, x: mx, y: my });
      });

      const nearExisting = c.members
        .filter((m) => placedIds.has(m.id) && !clusterPoints.some((p) => p.id === m.id))
        .slice(0, 2);
      for (const ex of nearExisting) {
        const found = stars.find((s) => s.node.id === ex.id);
        if (found && Math.hypot(found.x - cx, found.y - cy) < 230) {
          clusterPoints.push({ id: found.node.id, x: found.x, y: found.y });
        }
      }

      if (clusterPoints.length >= 2) {
        regions.push({
          id: c.groupId,
          name: c.shortName,
          cx,
          cy,
          rx: 95,
          ry: 78,
          hue: c.hue,
          memberCount: c.members.length,
          labelX: cx,
          labelY: cy,
          backbone: buildStarMST(clusterPoints),
        });
      }
    });

    const remainingTarget = skyMode.value === "all" ? people.length : skyMode.value === "constellations" ? 0 : 28;
    const extras = people.filter((p) => !placedIds.has(p.id)).slice(0, Math.max(0, remainingTarget - placedIds.size + 1));
    const golden = 2.399963229728653;
    extras.forEach((p, i) => {
      const a = i * golden + 0.9;
      const baseR = skyMode.value === "all" ? 330 + Math.sqrt(i + 1) * 32 : 200 + (i % 3) * 58;
      const r = baseR + (hash01(`${p.id}:er`) - 0.5) * 32;
      const isMid = p.weight >= 6 || personRelationTag.value.has(p.id);
      pushStar(p, Math.cos(a) * r, Math.sin(a) * r, isMid ? 2 : 3, isMid ? "#CFE1FA" : "#8EA6CC", isMid && i < 12);
    });

    if (q) {
      let extraIdx = 0;
      for (const n of allNodes) {
        if (placedIds.has(n.id)) continue;
        if (n.label.toLowerCase().includes(q)) {
          const a = extraIdx++ * 1.15 - 0.6;
          const r = 210 + extraIdx * 18;
          pushStar(n, Math.cos(a) * r, Math.sin(a) * r, 2, "#F6DEB0", true);
        }
      }
    }

    relaxStars(stars, skyMode.value === "all" ? 44 : 56, 18);

    const occupiedStatic: LabelBox[] = stars.map((s) => ({
      x: s.x,
      y: s.y,
      hw: Math.max(s.haloR + 3, s.mag <= 1 ? 15 : 11),
      hh: Math.max(s.haloR + 3, s.mag <= 1 ? 15 : 11),
    }));
    const sortedForLabel = [...stars].sort((a, b) => a.mag - b.mag || b.node.weight - a.node.weight);
    for (const s of sortedForLabel) {
      const baseDown = s.mag === 0 ? s.spikeLen + 12 : s.mag === 1 ? s.spikeLen + 10 : s.coreR + 14;
      const baseUp = -(s.mag === 0 ? s.spikeLen + 12 : s.mag === 1 ? s.spikeLen + 11 : s.coreR + 13);
      if (s.mag === 0) {
        s.labelDy = baseDown;
        occupiedStatic.push({ x: s.x, y: s.y + baseDown, hw: 44, hh: 9 });
        continue;
      }
      const txt = shortStarName(s.node, false);
      const fs = s.mag === 1 ? 12 : 11.2;
      const hw = measureSvgTextW(txt, fs, 0.03) / 2 + 5;
      const hh = 8;
      const candidates = [baseDown, baseUp, baseDown + 10, baseUp - 10];
      let bestDy = baseDown;
      let bestHits = Infinity;
      for (const dy of candidates) {
        const box: LabelBox = { x: s.x, y: s.y + dy, hw, hh };
        let hits = 0;
        for (const o of occupiedStatic) {
          if (Math.abs(o.x - s.x) < 0.1 && Math.abs(o.y - s.y) < 0.1) continue;
          if (boxesOverlap(box, o)) hits += 1;
        }
        if (hits < bestHits) {
          bestHits = hits;
          bestDy = dy;
          if (hits === 0) break;
        }
      }
      s.labelDy = bestDy;
      if (s.showLabelAtRest) {
        occupiedStatic.push({ x: s.x, y: s.y + bestDy, hw, hh });
      }
    }

    const starMapTmp = new Map(stars.map((s) => [s.node.id, s]));
    for (const reg of regions) {
      const pts = stars.filter((s) => s.constellationId === reg.id);
      if (!pts.length) continue;
      let sx = 0;
      let sy = 0;
      for (const p of pts) {
        sx += p.x;
        sy += p.y;
      }
      reg.cx = sx / pts.length;
      reg.cy = sy / pts.length;
      let maxDx = 56;
      let maxDy = 48;
      let minY = reg.cy;
      let maxY = reg.cy;
      let minX = reg.cx;
      let maxX = reg.cx;
      for (const p of pts) {
        maxDx = Math.max(maxDx, Math.abs(p.x - reg.cx) + 34);
        maxDy = Math.max(maxDy, Math.abs(p.y - reg.cy) + 30);
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
      }
      reg.rx = Math.min(185, maxDx);
      reg.ry = Math.min(155, maxDy);

      const titleHw = measureSvgTextW(reg.name, 11, 0.14) / 2 + 8;
      const titleHh = 9;
      const titleCandidates: Array<{ x: number; y: number }> = [
        { x: reg.cx, y: minY - 30 },
        { x: reg.cx, y: minY - 48 },
        { x: reg.cx, y: maxY + 36 },
        { x: reg.cx - 52, y: minY - 30 },
        { x: reg.cx + 52, y: minY - 30 },
        { x: reg.cx, y: minY - 68 },
        { x: reg.cx, y: maxY + 54 },
        { x: minX - titleHw - 18, y: reg.cy },
        { x: maxX + titleHw + 18, y: reg.cy },
      ];
      let bestPos = titleCandidates[0];
      let bestScore = Infinity;
      for (const cand of titleCandidates) {
        const box: LabelBox = { x: cand.x, y: cand.y, hw: titleHw, hh: titleHh };
        let hits = 0;
        for (const o of occupiedStatic) {
          if (boxesOverlap(box, o)) hits += 1;
        }
        if (hits < bestScore) {
          bestScore = hits;
          bestPos = cand;
          if (hits === 0) break;
        }
      }
      reg.labelX = bestPos.x;
      reg.labelY = bestPos.y;
      occupiedStatic.push({ x: bestPos.x, y: bestPos.y, hw: titleHw, hh: titleHh });

      const mstPts = reg.backbone
        .flatMap((e) => [e.a, e.b])
        .filter((v, idx, arr) => arr.indexOf(v) === idx)
        .map((id) => starMapTmp.get(id))
        .filter((s): s is StarNode => !!s)
        .map((s) => ({ id: s.node.id, x: s.x, y: s.y }));
      reg.backbone = buildStarMST(mstPts);
    }
  }

  const map = new Map<string, StarNode>();
  let maxExt = 290;
  for (const s of stars) {
    map.set(s.node.id, s);
    maxExt = Math.max(maxExt, Math.hypot(s.x, s.y) + 56);
  }
  for (const reg of regions) {
    const titleHw = measureSvgTextW(reg.name, 11, 0.14) / 2 + 16;
    maxExt = Math.max(maxExt, Math.abs(reg.labelX) + titleHw, Math.abs(reg.labelY) + 28);
  }
  const extent = maxExt + 18;

  const edges = props.edges.filter((e) => {
    if (!map.has(e.a) || !map.has(e.b)) return false;
    if (skyMode.value === "bonds") return !!e.label;
    return true;
  });

  const bgStars: BgDustStar[] = [];
  for (let i = 0; i < 150; i++) {
    const h1 = hash01(`bgx:${i}`);
    const h2 = hash01(`bgy:${i}`);
    const h3 = hash01(`bgr:${i}`);
    bgStars.push({
      x: (h1 * 2 - 1) * extent * 1.15,
      y: (h2 * 2 - 1) * extent * 1.15,
      r: 0.55 + h3 * 1.05,
      opacity: 0.1 + hash01(`bgo:${i}`) * 0.28,
      twinkle: i % 5 === 0,
      delay: `${(hash01(`bgd:${i}`) * 5).toFixed(2)}s`,
    });
  }

  return {
    stars,
    map,
    edges,
    regions,
    bgStars,
    bounds: { x: -extent, y: -extent, w: extent * 2, h: extent * 2 },
  };
});

const shortestPath = computed<{ nodeIds: string[]; edges: PeopleGraphEdge[] } | null>(() => {
  if (!pathStartId.value || !pathEndId.value || pathStartId.value === pathEndId.value) return null;
  const start = pathStartId.value;
  const end = pathEndId.value;
  const map = layout.value.map;
  if (!map.has(start) || !map.has(end)) return null;

  const adj = new Map<string, Array<{ next: string; edge: PeopleGraphEdge }>>();
  for (const e of layout.value.edges) {
    if (!adj.has(e.a)) adj.set(e.a, []);
    if (!adj.has(e.b)) adj.set(e.b, []);
    adj.get(e.a)!.push({ next: e.b, edge: e });
    adj.get(e.b)!.push({ next: e.a, edge: e });
  }

  const prev = new Map<string, { from: string; edge: PeopleGraphEdge }>();
  const visited = new Set<string>([start]);
  const queue: string[] = [start];
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === end) break;
    for (const step of adj.get(cur) ?? []) {
      if (visited.has(step.next)) continue;
      visited.add(step.next);
      prev.set(step.next, { from: cur, edge: step.edge });
      queue.push(step.next);
    }
  }
  if (!prev.has(end)) return null;
  const nodeIds: string[] = [end];
  const edges: PeopleGraphEdge[] = [];
  let cursor = end;
  while (cursor !== start) {
    const p = prev.get(cursor)!;
    edges.push(p.edge);
    nodeIds.push(p.from);
    cursor = p.from;
  }
  nodeIds.reverse();
  edges.reverse();
  return { nodeIds, edges };
});

const searchMatches = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return null;
  const hit = new Set<string>();
  for (const s of layout.value.stars) {
    if (s.node.label.toLowerCase().includes(q)) hit.add(s.node.id);
  }
  return hit;
});

const focusId = computed(() => hoverId.value ?? selectedId.value);

const activeConstellationMembers = computed(() => {
  if (!activeConstellationId.value) return null;
  const set = new Set<string>([activeConstellationId.value]);
  for (const s of layout.value.stars) {
    if (s.constellationId === activeConstellationId.value) set.add(s.node.id);
  }
  for (const nb of adjacency.value.get(activeConstellationId.value) ?? []) {
    if (layout.value.map.has(nb.otherId)) set.add(nb.otherId);
  }
  return set;
});

const litEdges = computed(() => {
  if (shortestPath.value) return shortestPath.value.edges;
  const fid = focusId.value;
  const all = layout.value.edges;
  if (fid) {
    return all.filter((e) => e.a === fid || e.b === fid);
  }
  if (activeConstellationMembers.value) {
    const m = activeConstellationMembers.value;
    return all.filter((e) => m.has(e.a) && m.has(e.b));
  }
  if (skyMode.value === "bonds") return all;
  return [];
});

const chainSegments = computed(() => {
  const ids = chainIds.value;
  if (ids.length < 2) return [];
  const segs: Array<{ a: string; b: string; label: string }> = [];
  for (let i = 0; i < ids.length - 1; i++) {
    const u = ids[i];
    const v = ids[i + 1];
    if (!layout.value.map.has(u) || !layout.value.map.has(v)) continue;
    const edge = layout.value.edges.find((e) => (e.a === u && e.b === v) || (e.a === v && e.b === u));
    segs.push({ a: u, b: v, label: edge?.label || "" });
  }
  return segs;
});

const quietBackboneBonds = computed(() => {
  if (skyMode.value === "bonds" || skyMode.value === "constellations") return [];
  return layout.value.edges.filter((e) => e.kind === "link" || (e.kind === "private" && e.weight >= 14)).slice(0, 14);
});

const litNodeIds = computed(() => {
  if (shortestPath.value) return new Set(shortestPath.value.nodeIds);
  const fid = focusId.value;
  if (fid) {
    const s = new Set<string>([fid, ...chainIds.value]);
    for (const e of litEdges.value) {
      s.add(e.a);
      s.add(e.b);
    }
    return s;
  }
  if (activeConstellationMembers.value) return activeConstellationMembers.value;
  if (searchMatches.value) return searchMatches.value;
  return null;
});

const isDimStar = (id: string) => {
  const lit = litNodeIds.value;
  return !!lit && !lit.has(id);
};

interface PlacedEdgeLabel {
  key: string;
  text: string;
  x: number;
  y: number;
  w: number;
  guess: boolean;
  bridge: boolean;
}

const litEdgeLabels = computed<PlacedEdgeLabel[]>(() => {
  const src = shortestPath.value ? shortestPath.value.edges : litEdges.value;
  if (!src.length) return [];
  if (!focusId.value && !shortestPath.value && skyMode.value !== "bonds") return [];

  const byPair = new Map<string, PeopleGraphEdge>();
  for (const e of src) {
    const txt = edgeDisplayLabel(e);
    if (!txt) continue;
    const pk = e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`;
    const prev = byPair.get(pk);
    if (!prev || (prev.guess && !e.guess) || (!prev.label && e.label)) {
      byPair.set(pk, e);
    }
  }

  const placed: LabelBox[] = [];
  for (const s of layout.value.stars) {
    const rPad = Math.max(s.coreR + 7, s.mag === 0 ? 18 : s.mag === 1 ? 13 : 9);
    placed.push({ x: s.x, y: s.y, hw: rPad, hh: rPad });
    if (showLabelFor(s)) {
      const name = shortStarName(s.node, focusId.value === s.node.id || s.mag === 0);
      const fs = s.mag === 0 ? 13 : s.mag === 1 ? 12 : 11.2;
      const lhw = measureSvgTextW(name, fs, 0.04) / 2 + 6;
      placed.push({ x: s.x, y: s.y + s.labelDy, hw: lhw, hh: 9 });
    }
  }
  for (const reg of layout.value.regions) {
    const thw = measureSvgTextW(reg.name, 11, 0.14) / 2 + 6;
    placed.push({ x: reg.labelX, y: reg.labelY, hw: thw, hh: 9 });
  }

  const out: PlacedEdgeLabel[] = [];
  const anchors = [0.5, 0.38, 0.62, 0.30, 0.70, 0.44, 0.56];
  const normalOffsets = [0, -14, 14, -24, 24];
  for (const [pk, e] of byPair.entries()) {
    if (out.length >= (shortestPath.value ? 10 : 7)) break;
    const c = starLineCoords(e.a, e.b);
    if (!c) continue;
    const dx = c.x2 - c.x1;
    const dy = c.y2 - c.y1;
    const len = Math.hypot(dx, dy);
    if (len < 58 && !shortestPath.value) continue;
    const nx = -dy / len;
    const ny = dx / len;
    const text = edgeDisplayLabel(e);
    const pillW = Math.ceil(measureSvgTextW(text, 9.5, 0.04) + 18);
    const hw = pillW / 2 + 3;
    const hh = 11.5;
    let chosen: { x: number; y: number } | null = null;
    for (const off of normalOffsets) {
      for (const t of anchors) {
        const x = c.x1 + dx * t + nx * off;
        const y = c.y1 + dy * t + ny * off;
        const box: LabelBox = { x, y, hw, hh };
        if (!placed.some((p) => boxesOverlap(p, box))) {
          chosen = { x, y };
          break;
        }
      }
      if (chosen) break;
    }
    if (!chosen) continue;
    placed.push({ x: chosen.x, y: chosen.y, hw, hh });
    out.push({ key: pk, text, x: chosen.x, y: chosen.y, w: pillW, guess: !!e.guess, bridge: !!shortestPath.value });
  }
  return out;
});

function edgeDisplayLabel(e: PeopleGraphEdge): string {
  if (e.label) return `${e.label}${e.guess ? "?" : ""}`;
  if (shortestPath.value) {
    return e.kind === "private" ? "私聊" : e.kind === "member" ? "同群" : e.kind === "talk" ? "互动" : "关联";
  }
  return "";
}

function showLabelFor(s: StarNode): boolean {
  if (s.mag === 0) return true;
  if (focusId.value === s.node.id || litNodeIds.value?.has(s.node.id)) return true;
  if (searchMatches.value?.has(s.node.id)) return true;
  if (zoom.value >= 1.4) return true;
  return s.showLabelAtRest;
}

const activeViewBox = computed(() => {
  const b = layout.value.bounds;
  const cx = b.x + b.w / 2 - panX.value;
  const cy = b.y + b.h / 2 - panY.value;
  const w = b.w / zoom.value;
  const h = b.h / zoom.value;
  return `${(cx - w / 2).toFixed(1)} ${(cy - h / 2).toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`;
});

function starLineCoords(aId: string, bId: string): { x1: number; y1: number; x2: number; y2: number; mx: number; my: number } | null {
  const pa = layout.value.map.get(aId);
  const pb = layout.value.map.get(bId);
  if (!pa || !pb) return null;
  return {
    x1: pa.x,
    y1: pa.y,
    x2: pb.x,
    y2: pb.y,
    mx: (pa.x + pb.x) / 2,
    my: (pa.y + pb.y) / 2,
  };
}

function starPathD(aId: string, bId: string): string {
  const c = starLineCoords(aId, bId);
  if (!c) return "";
  return `M ${c.x1.toFixed(1)} ${c.y1.toFixed(1)} L ${c.x2.toFixed(1)} ${c.y2.toFixed(1)}`;
}

function flarePath(len: number, waist = 1.45): string {
  const l = len.toFixed(1);
  const w = waist.toFixed(2);
  return `M 0 ${(-len).toFixed(1)} L ${w} ${(-waist).toFixed(2)} L ${l} 0 L ${w} ${w} L 0 ${l} L ${(-waist).toFixed(2)} ${w} L ${(-len).toFixed(1)} 0 L ${(-waist).toFixed(2)} ${(-waist).toFixed(2)} Z`;
}

function shortStarName(n: PeopleGraphNode, expanded = false): string {
  if (n.kind === "owner") return "我";
  const raw = n.kind === "group" ? n.label.replace(/^群[··\s]?/, "").trim() : n.label.trim();
  const limit = expanded ? 14 : n.kind === "group" ? 9 : 8;
  if (raw.length <= limit) return raw;
  const cut = raw.slice(0, limit - 1).replace(/[\s、，,(\[（【·-]+$/, "");
  return `${cut || raw.slice(0, limit - 1)}…`;
}

const inspected = computed(() => {
  const id = selectedId.value ?? hoverId.value;
  if (!id) return null;
  const node = nodeById.value.get(id);
  if (!node) return null;
  const allNeighbors = adjacency.value.get(id) ?? [];
  const peopleLinks = allNeighbors.filter((x) => x.other.kind !== "group");
  const groupLinks = allNeighbors.filter((x) => x.other.kind === "group");
  const tag = personRelationTag.value.get(id);
  const magLabel =
    node.kind === "owner"
      ? "我"
      : node.kind === "group"
        ? `群聊 · ${peopleLinks.length} 人`
        : node.weight >= 24
          ? "核心联系人"
          : node.weight >= 8
            ? "常联系"
            : node.weight > 0
              ? "有过私聊"
              : "同群成员";
  return { node, tag, magLabel, peopleLinks, groupLinks };
});

function screenToSvgScale(): number {
  const el = svgEl.value;
  if (!el) return 1;
  const rect = el.getBoundingClientRect();
  if (!rect.width) return 1;
  return (layout.value.bounds.w / zoom.value) / rect.width;
}

function onWheel(ev: WheelEvent) {
  ev.preventDefault();
  const factor = ev.deltaY < 0 ? 1.14 : 0.88;
  zoom.value = Math.min(3.4, Math.max(0.55, Number((zoom.value * factor).toFixed(3))));
}

function onCanvasDown(ev: PointerEvent) {
  if (ev.button !== 0) return;
  panDrag = { startX: ev.clientX, startY: ev.clientY, origX: panX.value, origY: panY.value, moved: false };
  (ev.currentTarget as Element).setPointerCapture(ev.pointerId);
}

function onCanvasMove(ev: PointerEvent) {
  if (!panDrag) return;
  const dx = ev.clientX - panDrag.startX;
  const dy = ev.clientY - panDrag.startY;
  if (Math.hypot(dx, dy) > 4) panDrag.moved = true;
  if (panDrag.moved) {
    const scale = screenToSvgScale();
    panX.value = panDrag.origX + dx * scale;
    panY.value = panDrag.origY + dy * scale;
  }
}

function onCanvasUp(ev: PointerEvent) {
  if (!panDrag) return;
  const wasClick = !panDrag.moved;
  panDrag = null;
  try { (ev.currentTarget as Element).releasePointerCapture(ev.pointerId); } catch {  }
  if (wasClick) {
    clearSelection();
  }
}

function areDirectlyConnected(a: string, b: string): boolean {
  return layout.value.edges.some((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));
}

function onStarClick(s: StarNode, ev: MouseEvent) {
  const id = s.node.id;
  activeConstellationId.value = null;

  if (pathMode.value || (ev.shiftKey && selectedId.value && selectedId.value !== id)) {
    if (!pathStartId.value) {
      pathStartId.value = selectedId.value && ev.shiftKey ? selectedId.value : id;
      if (ev.shiftKey && selectedId.value && selectedId.value !== id) {
        pathEndId.value = id;
        pathMode.value = true;
      } else {
        pathEndId.value = null;
      }
    } else if (!pathEndId.value && id !== pathStartId.value) {
      pathEndId.value = id;
    } else {
      pathStartId.value = id;
      pathEndId.value = null;
    }
    selectedId.value = id;
    return;
  }

  if (selectedId.value === id) {
    selectedId.value = null;
    chainIds.value = [];
    return;
  }
  if (selectedId.value && areDirectlyConnected(selectedId.value, id)) {
    const existingIdx = chainIds.value.indexOf(id);
    if (existingIdx >= 0) {
      chainIds.value = chainIds.value.slice(0, existingIdx + 1);
    } else {
      const base = chainIds.value.length ? chainIds.value : [selectedId.value];
      chainIds.value = [...base.slice(-6), id];
    }
    selectedId.value = id;
    return;
  }
  selectedId.value = id;
  chainIds.value = [id];
}

function onStarDblClick(s: StarNode) {
  if (s.node.personId) emit("open", s.node.personId);
}

function hopToStar(id: string) {
  activeConstellationId.value = null;
  const existing = layout.value.map.get(id);
  if (!existing) {
    skyMode.value = "all";
  }
  if (selectedId.value && selectedId.value !== id && areDirectlyConnected(selectedId.value, id)) {
    const idx = chainIds.value.indexOf(id);
    chainIds.value = idx >= 0 ? chainIds.value.slice(0, idx + 1) : [...(chainIds.value.length ? chainIds.value : [selectedId.value]).slice(-6), id];
  } else {
    chainIds.value = [id];
  }
  selectedId.value = id;
  const target = layout.value.map.get(id);
  if (target) {
    panX.value = -target.x * 0.55;
    panY.value = -target.y * 0.55;
    if (zoom.value < 1.15) zoom.value = 1.2;
  }
}

function jumpChainTo(idx: number) {
  const id = chainIds.value[idx];
  if (!id) return;
  chainIds.value = chainIds.value.slice(0, idx + 1);
  selectedId.value = id;
  const target = layout.value.map.get(id);
  if (target) {
    panX.value = -target.x * 0.5;
    panY.value = -target.y * 0.5;
  }
}

function focusConstellation(reg: ConstellationRegion) {
  pathMode.value = false;
  pathStartId.value = null;
  pathEndId.value = null;
  selectedId.value = null;
  chainIds.value = [];
  activeConstellationId.value = activeConstellationId.value === reg.id ? null : reg.id;
  if (activeConstellationId.value) {
    panX.value = -reg.cx * 0.6;
    panY.value = -reg.cy * 0.6;
    zoom.value = Math.max(zoom.value, 1.28);
  }
}

function focusFirstSearch() {
  const hits = searchMatches.value;
  if (!hits || !hits.size) return;
  const first = [...hits][0];
  if (first) hopToStar(first);
}

function togglePathMode() {
  pathMode.value = !pathMode.value;
  if (pathMode.value) {
    activeConstellationId.value = null;
    pathStartId.value = selectedId.value;
    pathEndId.value = null;
  } else {
    pathStartId.value = null;
    pathEndId.value = null;
  }
}

function clearSelection() {
  selectedId.value = null;
  chainIds.value = [];
  activeConstellationId.value = null;
  if (pathMode.value) {
    pathStartId.value = null;
    pathEndId.value = null;
  }
}

function switchMode(m: SkyMode) {
  skyMode.value = m;
  clearSelection();
  pathMode.value = false;
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
}

function zoomBy(factor: number) {
  zoom.value = Math.min(3.4, Math.max(0.55, Number((zoom.value * factor).toFixed(3))));
}

function resetView() {
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
  clearSelection();
  pathMode.value = false;
  searchQuery.value = "";
}

watch(() => props.nodes.length, () => {
  if (selectedId.value && !nodeById.value.has(selectedId.value)) clearSelection();
});
</script>

<template>
  <div class="sky-studio">

    <header class="sky-bar">
      <div class="sky-brand">
        <span class="sky-north-star" aria-hidden="true">✦</span>
        <div>
          <h3 class="sky-title">人物关系图</h3>
          <p class="sky-sub">
            {{ globalStats.peopleCount }} 人 · {{ constellations.length }} 个群 · {{ globalStats.labeledCount }} 条已知关系
          </p>
        </div>
      </div>

      <div class="sky-modes" role="tablist" aria-label="星图视角">
        <button type="button" class="sky-tab" :class="{ on: skyMode === 'sky' }" @click="switchMode('sky')">
          全部关系
        </button>
        <button type="button" class="sky-tab" :class="{ on: skyMode === 'constellations' }" @click="switchMode('constellations')">
          按群聊
        </button>
        <button type="button" class="sky-tab" :class="{ on: skyMode === 'bonds' }" @click="switchMode('bonds')">
          已知关系
        </button>
        <button type="button" class="sky-tab" :class="{ on: skyMode === 'all' }" @click="switchMode('all')">
          全部人员
        </button>
      </div>

      <div class="sky-tools">
        <button
          type="button"
          class="sky-tool-btn"
          :class="{ on: pathMode }"
          title="依次点击两个人，查看他们之间的最短关联路径（支持 Shift+点击）"
          @click="togglePathMode"
        >
          <span class="tool-star">✧</span>
          {{ pathMode ? "退出查找" : "查找关系路径" }}
        </button>

        <div class="sky-search">
          <UiIcon name="search" :size="12" class="sky-search-ic" />
          <input
            v-model="searchQuery"
            class="sky-search-input"
            type="search"
            placeholder="搜索人名或群名…"
            @keydown.enter.prevent="focusFirstSearch"
          />
          <button
            v-if="searchMatches && searchMatches.size > 0"
            type="button"
            class="sky-hit-btn"
            @click="focusFirstSearch"
          >
            {{ searchMatches.size }}
          </button>
        </div>

        <button
          type="button"
          class="sky-drawer-toggle"
          :title="drawerOpen ? '收起星图侧栏，收起/展开侧栏' : '展开星图侧栏'"
          @click="drawerOpen = !drawerOpen"
        >
          {{ drawerOpen ? "收起侧栏" : "关系索引" }}
        </button>
      </div>
    </header>

    <div class="sky-body" :class="{ solo: !drawerOpen }">
      <div class="sky-vault">

        <div v-if="pathMode" class="sky-hud-pill path">
          <span class="hud-dot" />
          <template v-if="!pathStartId">
            请点击第一个人作为起点
          </template>
          <template v-else-if="!pathEndId">
            起点 <b>{{ nodeById.get(pathStartId)?.label }}</b> · 再点击另一个人查看关系路径
          </template>
          <template v-else-if="shortestPath">
            <b>{{ nodeById.get(pathStartId)?.label }}</b>
            <span class="hud-sep">↔</span>
            <b>{{ nodeById.get(pathEndId)?.label }}</b>
            <span class="hud-meta">{{ shortestPath.edges.length }} 步相连</span>
          </template>
          <template v-else>
            <b>{{ nodeById.get(pathStartId)?.label }}</b> 与 <b>{{ nodeById.get(pathEndId)?.label }}</b> 当前视图下暂无关联
          </template>
          <button type="button" class="hud-clear" @click="togglePathMode">完成</button>
        </div>

        <div v-else-if="chainIds.length >= 2" class="sky-hud-pill chain">
          <span class="hud-label">浏览路径</span>
          <template v-for="(cid, idx) in chainIds" :key="cid">
            <span v-if="idx > 0" class="hud-sep">→</span>
            <button
              type="button"
              class="hud-crumb"
              :class="{ cur: idx === chainIds.length - 1 }"
              @click="jumpChainTo(idx)"
            >
              {{ nodeById.get(cid)?.kind === "owner" ? "我" : nodeById.get(cid)?.label }}
            </button>
          </template>
          <button type="button" class="hud-clear" @click="clearSelection">清空</button>
        </div>

        <div v-else-if="activeConstellationId" class="sky-hud-pill constellation">
          <span class="hud-dot" />
          <span>正在点亮 <b>{{ layout.regions.find((r) => r.id === activeConstellationId)?.name }}</b></span>
          <button type="button" class="hud-clear" @click="activeConstellationId = null">收起</button>
        </div>

        <!-- 主 SVG 星空画布 -->
        <svg
          ref="svgEl"
          :viewBox="activeViewBox"
          class="sky-svg"
          role="img"
          aria-label="人物关系图"
          @wheel="onWheel"
          @pointerdown="onCanvasDown"
          @pointermove="onCanvasMove"
          @pointerup="onCanvasUp"
          @pointercancel="onCanvasUp"
        >
          <defs>
            <!-- 深空星云径向柔光 -->
            <radialGradient id="skyMilkyGlow" cx="50%" cy="46%" r="60%">
              <stop offset="0%" stop-color="#1E335C" stop-opacity="0.34" />
              <stop offset="48%" stop-color="#111F3B" stop-opacity="0.16" />
              <stop offset="100%" stop-color="#060A13" stop-opacity="0" />
            </radialGradient>
            <radialGradient id="skyPolarisGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stop-color="#FFECC2" stop-opacity="0.6" />
              <stop offset="42%" stop-color="#D9B675" stop-opacity="0.16" />
              <stop offset="100%" stop-color="#D9B675" stop-opacity="0" />
            </radialGradient>
            <filter id="skyStarBloom" x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="2.6" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id="skyLineGlow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="2.0" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id="skyNebulaBlur" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="24" />
            </filter>
          </defs>

          <!-- 1. 深空背景银河晕染 + 微弱星尘（非侵入，静谧高雅） -->
          <g pointer-events="none">
            <ellipse cx="0" cy="-12" :rx="layout.bounds.w * 0.44" :ry="layout.bounds.h * 0.28" transform="rotate(-22)" fill="url(#skyMilkyGlow)" />
            <circle
              v-for="(bs, bi) in layout.bgStars"
              :key="`bg-${bi}`"
              :cx="bs.x.toFixed(1)"
              :cy="bs.y.toFixed(1)"
              :r="bs.r.toFixed(2)"
              :opacity="bs.opacity.toFixed(2)"
              fill="#DCE8FF"
              :class="{ 'bg-twinkle': bs.twinkle }"
              :style="bs.twinkle ? { animationDelay: bs.delay } : undefined"
            />
          </g>

          <!-- 2. 星座星云底晕 + 星座 MST 细线骨架 + 衬线星座名（点击星座名整片点亮！） -->
          <g>
            <g
              v-for="reg in layout.regions"
              :key="`reg-${reg.id}`"
              class="sky-region"
              :class="{
                lit: activeConstellationId === reg.id,
                dim: !!litNodeIds && activeConstellationId !== reg.id && !reg.backbone.some((b) => litNodeIds?.has(b.a) || litNodeIds?.has(b.b)),
              }"
            >
              <!-- 极柔羽化星云云气（无硬椭圆边界，与回忆星空银河质感一致） -->
              <ellipse
                :cx="reg.cx.toFixed(1)"
                :cy="reg.cy.toFixed(1)"
                :rx="reg.rx.toFixed(1)"
                :ry="reg.ry.toFixed(1)"
                :fill="reg.hue"
                filter="url(#skyNebulaBlur)"
                class="sky-nebula"
                pointer-events="none"
              />
              <!-- 星座 MST 骨架细线（猎户座/北斗式干净折线，零交叉！） -->
              <path
                v-for="(seg, si) in reg.backbone"
                :key="`mst-${reg.id}-${si}`"
                :d="starPathD(seg.a, seg.b)"
                :stroke="reg.hue"
                class="sky-mst-line"
                fill="none"
                pointer-events="none"
              />
              <!-- 可点击的衬线星座称号 -->
              <text
                :x="reg.labelX.toFixed(1)"
                :y="reg.labelY.toFixed(1)"
                text-anchor="middle"
                dominant-baseline="central"
                class="sky-const-title"
                :fill="reg.hue"
                @pointerdown.stop
                @click.stop="focusConstellation(reg)"
              >
                {{ reg.name }}
              </text>
            </g>
          </g>

          <!-- 3. 静止态微弱亲密星轨（未选星时淡淡提示核心关系，绝不凌乱） -->
          <g v-if="!focusId && !shortestPath && !activeConstellationId" pointer-events="none">
            <path
              v-for="(e, i) in quietBackboneBonds"
              :key="`quiet-${e.a}-${e.b}-${i}`"
              :d="starPathD(e.a, e.b)"
              class="sky-quiet-bond"
              :class="`k-${e.kind}`"
              fill="none"
            />
          </g>

          <!-- 4. 已走过的「星光连线轨迹」（点击相邻星一路点亮留下的金线） -->
          <g v-if="chainSegments.length && !shortestPath" pointer-events="none">
            <path
              v-for="(seg, i) in chainSegments"
              :key="`chain-${seg.a}-${seg.b}-${i}`"
              :d="starPathD(seg.a, seg.b)"
              class="sky-chain-line"
              fill="none"
              filter="url(#skyLineGlow)"
            />
          </g>

          <!-- 5. 点击点亮的星座光丝（带流畅绘线入场动画！） -->
          <g v-if="litEdges.length" pointer-events="none">
            <path
              v-for="(e, i) in litEdges"
              :key="`lit-${focusId || 'p'}-${e.a}-${e.b}-${e.kind}-${i}`"
              :d="starPathD(e.a, e.b)"
              class="sky-lit-edge"
              :class="[
                `k-${e.kind}`,
                {
                  guess: e.guess,
                  bridge: !!shortestPath,
                },
              ]"
              fill="none"
              filter="url(#skyLineGlow)"
            />
          </g>

          <!-- 6. 漫天星点节点层（纯天文星体几何：星芒 + 星核 + 柔光晕，零圆球头像） -->
          <g>
            <g
              v-for="s in layout.stars"
              :key="s.node.id"
              class="sky-star"
              :class="[
                `mag-${s.mag}`,
                {
                  dim: isDimStar(s.node.id),
                  focused: focusId === s.node.id,
                  selected: selectedId === s.node.id,
                  inChain: chainIds.includes(s.node.id),
                  pathPin: pathStartId === s.node.id || pathEndId === s.node.id,
                  matched: !!searchMatches?.has(s.node.id),
                },
              ]"
              :transform="`translate(${s.x.toFixed(1)},${s.y.toFixed(1)})`"
              @mouseenter="hoverId = s.node.id"
              @mouseleave="hoverId = null"
              @pointerdown.stop
              @click.stop="onStarClick(s, $event)"
              @dblclick.stop="onStarDblClick(s)"
            >
              <!-- 透明大热区，确保纤细星点极易点击 -->
              <circle :r="Math.max(15, s.haloR + 2)" fill="transparent" />

              <!-- 选中/寻路/聚焦星环波纹 -->
              <circle
                v-if="focusId === s.node.id || pathStartId === s.node.id || pathEndId === s.node.id || searchMatches?.has(s.node.id)"
                :r="s.haloR + 5"
                class="sky-pulse-ring"
              />
              <circle
                v-if="selectedId === s.node.id || pathStartId === s.node.id || pathEndId === s.node.id"
                :r="s.haloR"
                class="sky-lock-ring"
              />

              <!-- 北极星（我）：精致双层 8 芒指南星 -->
              <template v-if="s.mag === 0">
                <circle :r="s.haloR + 12" fill="url(#skyPolarisGlow)" />
                <circle :r="s.haloR - 5" class="sky-polaris-ring" />
                <path :d="flarePath(s.spikeLen * 0.62, 1.05)" transform="rotate(45)" fill="#E6C687" opacity="0.65" />
                <path :d="flarePath(s.spikeLen, 1.65)" fill="#FFF8E7" filter="url(#skyStarBloom)" />
                <circle :r="s.coreR" fill="#FFFFFF" />
              </template>

              <!-- 常联系人 / 星座主锚星：4 芒锐利星光 + 柔光晕 -->
              <template v-else-if="s.mag === 1 || s.mag === 4">
                <circle :r="s.haloR" :fill="s.tint" opacity="0.14" />
                <circle :r="s.haloR * 0.52" :fill="s.tint" opacity="0.26" />
                <path :d="flarePath(s.spikeLen, s.mag === 1 ? 1.25 : 1.0)" :fill="s.tint" filter="url(#skyStarBloom)" />
                <circle :r="s.coreR" fill="#FFFDF7" />

                <circle
                  v-if="personRelationTag.get(s.node.id)?.confirmed"
                  :r="s.coreR + 3.4"
                  class="sky-verified-halo"
                />
              </template>

              <!-- 二等/三等常规星点：通透星核 + 细微光晕 -->
              <template v-else>
                <circle :r="s.haloR" :fill="s.tint" opacity="0.13" />
                <circle :r="s.coreR + 1.2" :fill="s.tint" opacity="0.55" />
                <circle :r="s.coreR" fill="#F8FBFF" />
                <circle
                  v-if="personRelationTag.get(s.node.id)?.confirmed"
                  :r="s.coreR + 3.2"
                  class="sky-verified-halo"
                />
              </template>

              <!-- 星名排版：清爽留白在星体正下方或正上方（自动防碰撞），零底框遮挡 -->
              <text
                v-if="showLabelFor(s)"
                :y="s.labelDy.toFixed(1)"
                text-anchor="middle"
                dominant-baseline="central"
                class="sky-star-label"
                :class="[`mag-${s.mag}`, { strong: focusId === s.node.id || chainIds.includes(s.node.id) }]"
              >
                {{ shortStarName(s.node, focusId === s.node.id || s.mag === 0) }}
              </text>
            </g>
          </g>

          <!-- 7. 点亮星轨上的纤细关系注记（精确字宽测量 + 垂直居中 + 全量防碰撞排布） -->
          <g v-if="litEdgeLabels.length" pointer-events="none">
            <g
              v-for="lbl in litEdgeLabels"
              :key="`elbl-${lbl.key}`"
              :transform="`translate(${lbl.x.toFixed(1)},${lbl.y.toFixed(1)})`"
            >
              <rect
                :x="(-lbl.w / 2).toFixed(1)"
                y="-9.5"
                :width="lbl.w"
                height="19"
                rx="9.5"
                class="sky-edge-tag-bg"
                :class="{ guess: lbl.guess, bridge: lbl.bridge }"
              />
              <text x="0" y="0" text-anchor="middle" dominant-baseline="central" class="sky-edge-tag-txt">
                {{ lbl.text }}
              </text>
            </g>
          </g>
        </svg>

        <!-- 左下角极简单行观测注记 -->
        <div class="sky-legend">
          <span><i class="lg-star polaris">✦</i>我</span>
          <span><i class="lg-star bright">✦</i>亮星</span>
          <span><i class="lg-dot gold" />羁绊</span>
          <span><i class="lg-dot blue" />私聊 / 同群</span>
          <span class="lg-hint">点击星点展开连线</span>
        </div>

        <!-- 右下角缩放复位胶囊 -->
        <div class="sky-zoom-pill">
          <button type="button" title="缩小" @click="zoomBy(0.84)">−</button>
          <span>{{ Math.round(zoom * 100) }}%</span>
          <button type="button" title="放大" @click="zoomBy(1.18)">+</button>
          <button type="button" class="reset" title="复位星图" @click="resetView">复位</button>
        </div>
      </div>

      <!-- 右侧暗夜玻璃星图档案栏（完全融入夜空，零丑陋圆球头像） -->
      <aside v-if="drawerOpen" class="sky-drawer">
        <template v-if="inspected">
          <div class="dr-hero">
            <div class="dr-emblem" :class="inspected.node.kind" aria-hidden="true">
              <svg viewBox="0 0 36 36" width="34" height="34">
                <circle cx="18" cy="18" r="14" class="emb-ring" />
                <path
                  d="M18 4 L19.6 16.4 L32 18 L19.6 19.6 L18 32 L16.4 19.6 L4 18 L16.4 16.4 Z"
                  class="emb-flare"
                />
                <circle cx="18" cy="18" r="2.8" fill="#FFFDF7" />
              </svg>
            </div>
            <div class="dr-meta">
              <div class="dr-name-row">
                <h4 class="dr-name">{{ inspected.node.label }}</h4>
                <span v-if="inspected.tag" class="dr-rel" :class="{ confirmed: inspected.tag.confirmed }">
                  {{ inspected.tag.label }}{{ inspected.tag.confirmed ? "" : "?" }}
                </span>
              </div>
              <p class="dr-tier">{{ inspected.magLabel }}</p>
            </div>
          </div>

          <div class="dr-actions">
            <button
              type="button"
              class="dr-btn"
              @click="pathMode = true; pathStartId = inspected.node.id; pathEndId = null"
            >
              从此人查找路径
            </button>
            <button
              v-if="inspected.node.personId"
              type="button"
              class="dr-btn sky-act-gold"
              @click="emit('open', inspected.node.personId!)"
            >
              打开完整档案
            </button>
          </div>

          <div v-if="inspected.peopleLinks.length" class="dr-section">
            <div class="dr-sec-hd">
              <span>相关联系人</span>
              <em>{{ inspected.peopleLinks.length }}</em>
            </div>
            <ul class="dr-list">
              <li v-for="(nb, idx) in inspected.peopleLinks.slice(0, 14)" :key="`pl-${nb.otherId}-${idx}`">
                <button type="button" class="dr-item" @click="hopToStar(nb.otherId)">
                  <span class="dr-star-ic" :class="{ gold: nb.kind === 'link' || !nb.guess }">✦</span>
                  <span class="dr-item-name">{{ nb.other.label }}</span>
                  <span class="dr-item-tag" :class="{ guess: nb.guess }">
                    {{ nb.label }}{{ nb.guess ? "?" : "" }}
                  </span>
                </button>
              </li>
            </ul>
          </div>

          <div v-if="inspected.groupLinks.length" class="dr-section">
            <div class="dr-sec-hd">
              <span>共同群聊</span>
              <em>{{ inspected.groupLinks.length }}</em>
            </div>
            <div class="dr-chips">
              <button
                v-for="(gb, idx) in inspected.groupLinks"
                :key="`gl-${gb.otherId}-${idx}`"
                type="button"
                class="dr-chip"
                @click="hopToStar(gb.otherId)"
              >
                <span class="chip-glint">✧</span>
                {{ gb.other.label.replace(/^群[··\s]?/, "") }}
              </button>
            </div>
          </div>
        </template>

        <!-- 未选星时：星图导航索引（亮星名录 + 星座列表） -->
        <template v-else>
          <div class="dr-overview">
            <p class="dr-intro">
              点击任意联系人查看关联关系；也可使用「查找关系路径」查看任意两人如何产生交集。
            </p>
          </div>

          <div v-if="globalStats.brightStars.length" class="dr-section">
            <div class="dr-sec-hd">
              <span>常联系人</span>
              <em>{{ globalStats.brightStars.length }}</em>
            </div>
            <ul class="dr-list">
              <li v-for="p in globalStats.brightStars" :key="p.id">
                <button type="button" class="dr-item" @click="hopToStar(p.id)">
                  <span class="dr-star-ic gold">✦</span>
                  <span class="dr-item-name">{{ p.label }}</span>
                  <span v-if="personRelationTag.get(p.id)" class="dr-item-tag" :class="{ guess: !personRelationTag.get(p.id)?.confirmed }">
                    {{ personRelationTag.get(p.id)?.label }}
                  </span>
                  <span v-else class="dr-item-mag">★ {{ Math.max(1, Math.round(p.weight)) }}</span>
                </button>
              </li>
            </ul>
          </div>

          <div v-if="constellations.length" class="dr-section">
            <div class="dr-sec-hd">
              <span>群聊分组</span>
              <em>{{ constellations.length }}</em>
            </div>
            <div class="dr-chips">
              <button
                v-for="c in constellations.slice(0, 10)"
                :key="c.groupId"
                type="button"
                class="dr-chip"
                :class="{ on: activeConstellationId === c.groupId }"
                @click="
                  layout.regions.find((r) => r.id === c.groupId)
                    ? focusConstellation(layout.regions.find((r) => r.id === c.groupId)!)
                    : hopToStar(c.groupId)
                "
              >
                <span class="chip-dot" :style="{ background: c.hue }" />
                {{ c.shortName }} · {{ c.members.length }} 人
              </button>
            </div>
          </div>
        </template>
      </aside>
    </div>
  </div>
</template>

<style scoped>

.sky-studio {
  --sky-0: #060a13;
  --sky-1: #0b1324;
  --sky-2: #101b33;
  --sky-border: rgba(176, 206, 255, 0.13);
  --sky-border-hi: rgba(232, 201, 142, 0.36);
  --sky-text: #eaf1ff;
  --sky-muted: #8499bd;
  --sky-gold: #e7c98a;
  --sky-blue: #90bcf5;
  --sky-mint: #9ce2c8;

  display: flex;
  flex-direction: column;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid var(--sky-border);
  background: radial-gradient(120% 90% at 50% 0%, #101d38 0%, var(--sky-0) 68%);
  color: var(--sky-text);
  box-shadow: 0 22px 54px rgba(2, 6, 16, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.05);
}

.sky-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 16px;
  background: rgba(8, 13, 25, 0.78);
  border-bottom: 1px solid var(--sky-border);
  backdrop-filter: blur(12px);
}

.sky-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.sky-north-star {
  font-size: 16px;
  color: var(--sky-gold);
  text-shadow: 0 0 12px rgba(231, 201, 138, 0.65);
  line-height: 1;
}

.sky-title {
  margin: 0;
  font-family: "Cormorant Garamond", "Songti SC", "Noto Serif SC", Georgia, serif;
  font-size: 15.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: #f6efe0;
}

.sky-sub {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--sky-muted);
  letter-spacing: 0.03em;
}

.sky-modes {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(176, 206, 255, 0.11);
  gap: 2px;
}

.sky-tab {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--sky-muted);
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 999px;
  cursor: pointer;
  transition: color 0.18s ease, background 0.18s ease;
  white-space: nowrap;
}

.sky-tab:hover {
  color: var(--sky-text);
}

.sky-tab.on {
  background: rgba(231, 201, 138, 0.15);
  color: #f8e6bd;
  box-shadow: inset 0 0 0 1px rgba(231, 201, 138, 0.3);
}

.sky-tools {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sky-tool-btn,
.sky-drawer-toggle {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid rgba(176, 206, 255, 0.16);
  background: rgba(16, 27, 51, 0.6);
  color: #c7d9f7;
  font-size: 11.5px;
  padding: 5px 11px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.18s ease, background 0.18s ease, color 0.18s ease;
}

.sky-tool-btn:hover,
.sky-drawer-toggle:hover {
  border-color: rgba(231, 201, 138, 0.42);
  color: #fff6e1;
}

.sky-tool-btn.on {
  background: rgba(231, 201, 138, 0.18);
  border-color: rgba(231, 201, 138, 0.55);
  color: #ffefc8;
}

.tool-star {
  color: var(--sky-gold);
  font-size: 12px;
}

.sky-search {
  position: relative;
  display: flex;
  align-items: center;
  background: rgba(7, 12, 23, 0.72);
  border: 1px solid rgba(176, 206, 255, 0.15);
  border-radius: 999px;
  padding: 0 8px 0 10px;
  height: 29px;
  width: 150px;
  transition: border-color 0.18s ease, width 0.2s ease;
}

.sky-search:focus-within {
  border-color: rgba(231, 201, 138, 0.45);
  width: 176px;
}

.sky-search-ic {
  color: var(--sky-muted);
  flex-shrink: 0;
}

.sky-search-input {
  width: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--sky-text);
  font-size: 12px;
  padding: 0 6px;
}

.sky-search-input::placeholder {
  color: rgba(132, 153, 189, 0.65);
}

.sky-hit-btn {
  appearance: none;
  border: 0;
  background: rgba(231, 201, 138, 0.22);
  color: #ffefc8;
  font-size: 10.5px;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  padding: 1px 6px;
  border-radius: 999px;
  cursor: pointer;
}

.sky-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 288px;
  min-height: 480px;
  height: min(58vh, 610px);
}

.sky-body.solo {
  grid-template-columns: minmax(0, 1fr);
}

.sky-vault {
  position: relative;
  overflow: hidden;
  background:
    radial-gradient(65% 58% at 50% 48%, rgba(25, 44, 84, 0.36) 0%, rgba(10, 17, 33, 0.12) 55%, transparent 100%),
    radial-gradient(45% 40% at 82% 20%, rgba(74, 58, 118, 0.16) 0%, transparent 100%),
    radial-gradient(45% 40% at 18% 78%, rgba(30, 68, 92, 0.14) 0%, transparent 100%),
    #060a13;
}

.sky-svg {
  width: 100%;
  height: 100%;
  display: block;
  cursor: grab;
  user-select: none;
}

.sky-svg:active {
  cursor: grabbing;
}

.sky-hud-pill {
  position: absolute;
  top: 14px;
  left: 14px;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  max-width: calc(100% - 28px);
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(9, 15, 29, 0.84);
  border: 1px solid rgba(231, 201, 138, 0.32);
  backdrop-filter: blur(10px);
  font-size: 12px;
  color: #dbe8ff;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
}

.sky-hud-pill b {
  color: #fceac2;
  font-weight: 600;
}

.hud-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--sky-gold);
  box-shadow: 0 0 8px var(--sky-gold);
}

.hud-label {
  font-size: 10.5px;
  color: var(--sky-gold);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding-right: 2px;
}

.hud-sep {
  color: rgba(231, 201, 138, 0.55);
  font-size: 11px;
}

.hud-meta {
  font-size: 11px;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  color: var(--sky-mint);
  padding-left: 2px;
}

.hud-crumb {
  appearance: none;
  border: 0;
  background: transparent;
  color: #bfd4f8;
  font-size: 12px;
  padding: 1px 4px;
  border-radius: 6px;
  cursor: pointer;
}

.hud-crumb:hover,
.hud-crumb.cur {
  color: #fff2d1;
  background: rgba(231, 201, 138, 0.14);
}

.hud-clear {
  appearance: none;
  border: 1px solid rgba(176, 206, 255, 0.22);
  background: rgba(255, 255, 255, 0.05);
  color: #c8daf8;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  cursor: pointer;
  margin-left: 4px;
}

.hud-clear:hover {
  border-color: rgba(231, 201, 138, 0.48);
  color: #fff5dd;
}

.bg-twinkle {
  animation: skyTwinkle 4.8s ease-in-out infinite;
}

@keyframes skyTwinkle {
  0%, 100% { opacity: 0.12; }
  50% { opacity: 0.42; }
}

.sky-region {
  transition: opacity 0.28s ease;
}

.sky-region.dim {
  opacity: 0.26;
}

.sky-nebula {
  opacity: 0.085;
  transition: opacity 0.28s ease;
}

.sky-region.lit .sky-nebula {
  opacity: 0.17;
}

.sky-mst-line {
  stroke-width: 0.85;
  stroke-opacity: 0.18;
  stroke-dasharray: 2 3;
  transition: stroke-opacity 0.28s ease, stroke-width 0.28s ease;
}

.sky-region.lit .sky-mst-line {
  stroke-opacity: 0.52;
  stroke-width: 1.15;
  stroke-dasharray: none;
}

.sky-const-title {
  font-family: "Cormorant Garamond", "Songti SC", "Noto Serif SC", Georgia, serif;
  font-size: 11px;
  letter-spacing: 0.14em;
  opacity: 0.62;
  paint-order: stroke;
  stroke: rgba(6, 10, 19, 0.85);
  stroke-width: 2.8px;
  stroke-linejoin: round;
  cursor: pointer;
  transition: opacity 0.2s ease;
}

.sky-const-title:hover,
.sky-region.lit .sky-const-title {
  opacity: 0.98;
}

.sky-quiet-bond {
  stroke: #9ab9e8;
  stroke-width: 0.75;
  stroke-opacity: 0.14;
}

.sky-quiet-bond.k-link {
  stroke: #e7c98a;
  stroke-opacity: 0.24;
}

.sky-chain-line {
  stroke: #f0cf8e;
  stroke-width: 1.8;
  stroke-opacity: 0.78;
  stroke-linecap: round;
}

.sky-lit-edge {
  stroke: #8cb7f2;
  stroke-width: 1.25;
  stroke-opacity: 0.72;
  stroke-linecap: round;
  stroke-dasharray: 900;
  stroke-dashoffset: 0;
  animation: skyDrawLine 0.42s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.sky-lit-edge.k-link {
  stroke: #edd095;
  stroke-width: 1.75;
  stroke-opacity: 0.92;
}

.sky-lit-edge.k-private {
  stroke: #a4ccf8;
  stroke-width: 1.45;
  stroke-opacity: 0.82;
}

.sky-lit-edge.guess {
  stroke-dasharray: 4 4;
  animation: none;
  stroke-opacity: 0.65;
}

.sky-lit-edge.bridge {
  stroke: #f6d796;
  stroke-width: 2.2;
  stroke-opacity: 0.96;
}

@keyframes skyDrawLine {
  from {
    stroke-dashoffset: 380;
    stroke-opacity: 0.12;
  }
  to {
    stroke-dashoffset: 0;
  }
}

.sky-star {
  cursor: pointer;
  transition: opacity 0.24s ease;
}

.sky-star.dim {
  opacity: 0.34;
}

.sky-polaris-ring {
  fill: none;
  stroke: rgba(231, 201, 138, 0.36);
  stroke-width: 0.8;
  stroke-dasharray: 2 3;
}

.sky-verified-halo {
  fill: none;
  stroke: rgba(156, 226, 200, 0.55);
  stroke-width: 0.85;
}

.sky-pulse-ring {
  fill: none;
  stroke: rgba(231, 201, 138, 0.42);
  stroke-width: 0.9;
  animation: skyRingPulse 2.4s ease-out infinite;
}

.sky-lock-ring {
  fill: none;
  stroke: rgba(247, 222, 168, 0.72);
  stroke-width: 1.05;
  stroke-dasharray: 3 3;
}

@keyframes skyRingPulse {
  0% { opacity: 0.75; stroke-width: 1.1; }
  100% { opacity: 0.08; stroke-width: 0.4; }
}

.sky-star-label {
  fill: rgba(218, 232, 254, 0.84);
  font-size: 11.2px;
  font-weight: 400;
  letter-spacing: 0.03em;
  paint-order: stroke;
  stroke: rgba(6, 10, 19, 0.88);
  stroke-width: 3.2px;
  stroke-linejoin: round;
  pointer-events: none;
  transition: fill 0.2s ease, font-size 0.2s ease;
}

.sky-star-label.mag-0 {
  fill: #fcebc4;
  font-family: "Cormorant Garamond", "Songti SC", "Noto Serif SC", Georgia, serif;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.08em;
}

.sky-star-label.mag-1 {
  fill: #f1f6ff;
  font-size: 12px;
}

.sky-star-label.strong {
  fill: #fff6df;
  font-weight: 600;
}

.sky-edge-tag-bg {
  fill: rgba(8, 14, 28, 0.9);
  stroke: rgba(231, 201, 138, 0.48);
  stroke-width: 0.8;
}

.sky-edge-tag-bg.guess {
  stroke-dasharray: 2.5 2;
  stroke: rgba(144, 188, 245, 0.45);
}

.sky-edge-tag-bg.bridge {
  fill: rgba(18, 28, 49, 0.94);
  stroke: rgba(246, 215, 150, 0.75);
}

.sky-edge-tag-txt {
  fill: #f9e9c4;
  font-size: 9.5px;
  letter-spacing: 0.04em;
}

.sky-legend {
  position: absolute;
  left: 14px;
  bottom: 12px;
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  white-space: nowrap;
  gap: 10px;
  max-width: calc(100% - 178px);
  overflow: hidden;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(7, 12, 23, 0.72);
  border: 1px solid rgba(176, 206, 255, 0.11);
  backdrop-filter: blur(8px);
  font-size: 11px;
  color: var(--sky-muted);
  pointer-events: none;
}

.sky-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.lg-star {
  font-style: normal;
  font-size: 11px;
  line-height: 1;
}

.lg-star.polaris {
  color: #ffefc8;
}

.lg-star.bright {
  color: #cfe3ff;
}

.lg-dot {
  width: 11px;
  height: 1.5px;
  border-radius: 2px;
  display: inline-block;
}

.lg-dot.gold {
  background: var(--sky-gold);
}

.lg-dot.blue {
  background: var(--sky-blue);
}

.lg-hint {
  color: rgba(164, 189, 232, 0.65);
  border-left: 1px solid rgba(176, 206, 255, 0.14);
  padding-left: 10px;
}

.sky-zoom-pill {
  position: absolute;
  right: 14px;
  bottom: 12px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-radius: 999px;
  background: rgba(7, 12, 23, 0.78);
  border: 1px solid rgba(176, 206, 255, 0.14);
  backdrop-filter: blur(8px);
  font-size: 11px;
  color: var(--sky-muted);
}

.sky-zoom-pill span {
  min-width: 38px;
  text-align: center;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  color: #cdddf7;
}

.sky-zoom-pill button {
  appearance: none;
  border: 0;
  background: rgba(255, 255, 255, 0.05);
  color: #dbe8ff;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
}

.sky-zoom-pill button.reset {
  width: auto;
  padding: 0 9px;
  font-size: 11px;
  margin-left: 2px;
}

.sky-zoom-pill button:hover {
  background: rgba(231, 201, 138, 0.22);
  color: #fff4d8;
}

.sky-drawer {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  overflow-y: auto;
  background: rgba(9, 15, 28, 0.86);
  border-left: 1px solid var(--sky-border);
  backdrop-filter: blur(14px);
}

.dr-hero {
  display: flex;
  align-items: center;
  gap: 11px;
}

.dr-emblem {
  width: 38px;
  height: 38px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: radial-gradient(circle at 50% 50%, rgba(231, 201, 138, 0.16), rgba(14, 24, 46, 0.85));
  border: 1px solid rgba(231, 201, 138, 0.24);
  flex-shrink: 0;
}

.dr-emblem.group {
  background: radial-gradient(circle at 50% 50%, rgba(144, 188, 245, 0.18), rgba(14, 24, 46, 0.85));
  border-color: rgba(144, 188, 245, 0.26);
}

.emb-ring {
  fill: none;
  stroke: rgba(231, 201, 138, 0.34);
  stroke-width: 0.9;
  stroke-dasharray: 2.5 2.5;
}

.dr-emblem.group .emb-ring {
  stroke: rgba(144, 188, 245, 0.4);
}

.emb-flare {
  fill: #f6ddb0;
}

.dr-emblem.group .emb-flare {
  fill: #a5caf8;
}

.dr-meta {
  min-width: 0;
  flex: 1;
}

.dr-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.dr-name {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: #f6f0e2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dr-rel {
  font-size: 10.5px;
  padding: 1.5px 7px;
  border-radius: 999px;
  background: rgba(144, 188, 245, 0.14);
  border: 1px solid rgba(144, 188, 245, 0.3);
  color: #c5defc;
}

.dr-rel.confirmed {
  background: rgba(156, 226, 200, 0.14);
  border-color: rgba(156, 226, 200, 0.36);
  color: #b8f1dc;
}

.dr-tier {
  margin: 3px 0 0;
  font-size: 11px;
  color: var(--sky-muted);
}

.dr-actions {
  display: flex;
  gap: 8px;
}

.dr-btn {
  appearance: none;
  flex: 1;
  border: 1px solid rgba(176, 206, 255, 0.18);
  background: rgba(255, 255, 255, 0.04);
  color: #d0e1fc;
  font-size: 11.5px;
  padding: 6px 10px;
  border-radius: 9px;
  cursor: pointer;
  transition: all 0.16s ease;
}

.dr-btn:hover {
  border-color: rgba(231, 201, 138, 0.45);
  color: #fff6df;
}

.dr-btn.sky-act-gold {
  background: rgba(231, 201, 138, 0.16);
  border-color: rgba(231, 201, 138, 0.42);
  color: #fcebc4;
}

.dr-btn.sky-act-gold:hover {
  background: rgba(231, 201, 138, 0.24);
  color: #fff8e6;
}

.dr-overview {
  padding: 10px 12px;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid rgba(176, 206, 255, 0.09);
}

.dr-intro {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: #9bb0d4;
}

.dr-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dr-sec-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--sky-muted);
  letter-spacing: 0.06em;
}

.dr-sec-hd em {
  font-style: normal;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 10.5px;
  color: rgba(231, 201, 138, 0.78);
}

.dr-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.dr-item {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: #d6e4fb;
  padding: 6px 8px;
  border-radius: 8px;
  cursor: pointer;
  text-align: left;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.dr-item:hover {
  background: rgba(231, 201, 138, 0.09);
  border-color: rgba(231, 201, 138, 0.22);
}

.dr-star-ic {
  font-size: 11px;
  color: var(--sky-blue);
  flex-shrink: 0;
}

.dr-star-ic.gold {
  color: var(--sky-gold);
}

.dr-item-name {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dr-item-tag {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(231, 201, 138, 0.13);
  color: #f6e1b2;
  white-space: nowrap;
}

.dr-item-tag.guess {
  background: rgba(144, 188, 245, 0.11);
  color: #a9c6ee;
}

.dr-item-mag {
  font-size: 10.5px;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  color: var(--sky-muted);
}

.dr-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.dr-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid rgba(176, 206, 255, 0.15);
  background: rgba(255, 255, 255, 0.03);
  color: #c2d6f6;
  font-size: 11px;
  padding: 4px 9px;
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.dr-chip:hover,
.dr-chip.on {
  border-color: rgba(231, 201, 138, 0.45);
  background: rgba(231, 201, 138, 0.14);
  color: #fff2d1;
}

.chip-glint {
  color: var(--sky-blue);
  font-size: 10px;
}

.chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

@media (max-width: 920px) {
  .sky-body {
    grid-template-columns: 1fr;
    height: auto;
  }
  .sky-vault {
    height: 520px;
  }
  .sky-drawer {
    border-left: 0;
    border-top: 1px solid var(--sky-border);
    max-height: 320px;
  }
  .lg-hint {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .bg-twinkle,
  .sky-lit-edge,
  .sky-pulse-ring {
    animation: none !important;
  }
}
</style>
