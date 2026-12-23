import type {
  ComputedDividerLine,
  ComputedTileRect,
  DividerColor,
  DividerStyle,
  LayoutCanvasSpec,
  LayoutNode,
  LayoutStyle,
  SplitDirection,
  SplitDividerOverride,
  SplitNode,
  TileBgColor,
  TileBoxStyle,
  TileNode,
  TilePadding,
} from './types.js';

export function makeNodeId(prefix = 'node'): string {
  const uuid =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${uuid}`;
}

export function createEmptyTileNode(id?: string): TileNode {
  return {
    id: id || makeNodeId('tile'),
    kind: 'tile',
    pluginId: null,
    tileType: null,
    config: {},
    style: {
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      background: 'white',
    },
  };
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeTilePadding(raw?: Partial<TilePadding> | null): TilePadding {
  return {
    top: clampInt(raw?.top, 0, 32, 0),
    right: clampInt(raw?.right, 0, 32, 0),
    bottom: clampInt(raw?.bottom, 0, 32, 0),
    left: clampInt(raw?.left, 0, 32, 0),
  };
}

export function normalizeTileBackground(raw: unknown): TileBgColor {
  if (raw === 'black' || raw === 'red') return raw;
  return 'white';
}

export function normalizeTileBoxStyle(raw?: TileBoxStyle | null): { padding: TilePadding; background: TileBgColor } {
  return {
    padding: normalizeTilePadding(raw?.padding),
    background: normalizeTileBackground(raw?.background),
  };
}

export function normalizeDividerStyle(raw: unknown, fallback: DividerStyle = 'solid'): DividerStyle {
  if (raw === 'solid' || raw === 'dashed' || raw === 'none') return raw;
  return fallback;
}

export function normalizeSplitDividerOverride(raw: unknown): SplitDividerOverride {
  if (raw === 'solid' || raw === 'dashed' || raw === 'none' || raw === 'inherit') return raw;
  return 'inherit';
}

export function normalizeDividerThickness(raw: unknown): 1 | 2 {
  return Number(raw) === 2 ? 2 : 1;
}

export function normalizeDividerColor(raw: unknown): DividerColor {
  return raw === 'red' ? 'red' : 'black';
}

export function normalizeSplitGap(raw: unknown, fallback = 4): number {
  return clampInt(raw, 0, 24, fallback);
}

export function normalizeLayoutStyle(raw?: Partial<LayoutStyle> | null): LayoutStyle {
  return {
    dividerStyle: normalizeDividerStyle(raw?.dividerStyle, 'solid'),
  };
}

export function normalizeLayoutCanvas(raw?: Partial<LayoutCanvasSpec> | null): LayoutCanvasSpec {
  const width = clampInt(raw?.width, 40, 1600, 400);
  const height = clampInt(raw?.height, 24, 1200, 300);
  const colorMode = raw?.colorMode === 'bw' ? 'bw' : 'bwr';
  return {
    presetId: typeof raw?.presetId === 'string' && raw.presetId.trim() ? raw.presetId.trim() : undefined,
    width,
    height,
    colorMode,
  };
}

export function normalizeSplitRatio(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0.5;
  return Math.max(0.1, Math.min(0.9, Math.round(n * 10000) / 10000));
}

export interface SplitPixelMetrics {
  totalSpan: number;
  gap: number;
  availablePx: number;
  firstPx: number;
  secondPx: number;
  minFirstPx: number;
  maxFirstPx: number;
  minSecondPx: number;
  maxSecondPx: number;
}

export function computeSplitPixelMetrics(
  boundsSpan: number,
  gap: number,
  ratio: number
): SplitPixelMetrics {
  const totalSpan = Math.max(2, Math.round(boundsSpan));
  const effGap = Math.min(normalizeSplitGap(gap, 4), Math.max(0, totalSpan - 2));
  const availablePx = Math.max(2, totalSpan - effGap);
  const normRatio = normalizeSplitRatio(ratio);
  const firstPx = Math.max(1, Math.min(availablePx - 1, Math.round(availablePx * normRatio)));
  const secondPx = Math.max(1, availablePx - firstPx);
  const minFirstPx = Math.max(1, Math.ceil(availablePx * 0.1));
  const maxFirstPx = Math.min(availablePx - 1, Math.floor(availablePx * 0.9));
  const minSecondPx = Math.max(1, availablePx - maxFirstPx);
  const maxSecondPx = Math.min(availablePx - 1, availablePx - minFirstPx);
  return {
    totalSpan,
    gap: effGap,
    availablePx,
    firstPx,
    secondPx,
    minFirstPx,
    maxFirstPx,
    minSecondPx,
    maxSecondPx,
  };
}

export function splitRatioFromFirstPx(firstPx: number, availablePx: number): number {
  const avail = Math.max(2, Math.round(availablePx));
  const minFirst = Math.max(1, Math.ceil(avail * 0.1));
  const maxFirst = Math.min(avail - 1, Math.floor(avail * 0.9));
  const clampedPx = Math.max(minFirst, Math.min(maxFirst, Math.round(firstPx)));
  return normalizeSplitRatio(clampedPx / avail);
}

export function splitRatioFromSecondPx(secondPx: number, availablePx: number): number {
  const avail = Math.max(2, Math.round(availablePx));
  return splitRatioFromFirstPx(avail - Math.round(secondPx), avail);
}

export function normalizeLayoutNode(
  raw: unknown,
  seenIds = new Set<string>(),
  defaultGap = 4
): LayoutNode {
  if (!raw || typeof raw !== 'object') {
    return createEmptyTileNode();
  }
  const obj = raw as Record<string, unknown>;
  let id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : makeNodeId(obj.kind === 'split' ? 'split' : 'tile');
  if (seenIds.has(id)) {
    id = makeNodeId(obj.kind === 'split' ? 'split' : 'tile');
  }
  seenIds.add(id);

  if (obj.kind === 'split') {
    const direction: SplitDirection = obj.direction === 'column' ? 'column' : 'row';
    const ratio = normalizeSplitRatio(obj.ratio);
    const gap = normalizeSplitGap(obj.gap, defaultGap);
    const dividerStyle = normalizeSplitDividerOverride(obj.dividerStyle);
    const dividerThickness = normalizeDividerThickness(obj.dividerThickness);
    const dividerColor = normalizeDividerColor(obj.dividerColor);
    const first = normalizeLayoutNode(obj.first, seenIds, defaultGap);
    const second = normalizeLayoutNode(obj.second, seenIds, defaultGap);
    return {
      id,
      kind: 'split',
      direction,
      ratio,
      gap,
      dividerStyle,
      dividerThickness,
      dividerColor,
      first,
      second,
    };
  }

  const pluginId = typeof obj.pluginId === 'string' && obj.pluginId.trim() ? obj.pluginId.trim() : null;
  const tileType = pluginId && typeof obj.tileType === 'string' && obj.tileType.trim() ? obj.tileType.trim() : null;
  const config =
    obj.config && typeof obj.config === 'object' && !Array.isArray(obj.config)
      ? { ...(obj.config as Record<string, unknown>) }
      : {};
  const style = normalizeTileBoxStyle(obj.style as TileBoxStyle | undefined);
  return {
    id,
    kind: 'tile',
    pluginId,
    tileType,
    config,
    style,
  };
}

export function collectTileNodes(root: LayoutNode): TileNode[] {
  if (root.kind === 'tile') return [root];
  return [...collectTileNodes(root.first), ...collectTileNodes(root.second)];
}

export function findNodeById(root: LayoutNode, id: string): LayoutNode | null {
  if (root.id === id) return root;
  if (root.kind === 'split') {
    return findNodeById(root.first, id) ?? findNodeById(root.second, id);
  }
  return null;
}

export function findNodePath(root: LayoutNode, targetId: string): LayoutNode[] | null {
  if (root.id === targetId) return [root];
  if (root.kind === 'split') {
    const inFirst = findNodePath(root.first, targetId);
    if (inFirst) return [root, ...inFirst];
    const inSecond = findNodePath(root.second, targetId);
    if (inSecond) return [root, ...inSecond];
  }
  return null;
}

export function updateNodeById(
  root: LayoutNode,
  id: string,
  updater: (node: LayoutNode) => LayoutNode
): LayoutNode {
  if (root.id === id) {
    return updater(root);
  }
  if (root.kind === 'split') {
    const nextFirst = updateNodeById(root.first, id, updater);
    const nextSecond = updateNodeById(root.second, id, updater);
    if (nextFirst === root.first && nextSecond === root.second) {
      return root;
    }
    return {
      ...root,
      first: nextFirst,
      second: nextSecond,
    };
  }
  return root;
}

export function splitTileNode(
  root: LayoutNode,
  tileId: string,
  direction: SplitDirection
): { root: LayoutNode; newSplitId: string; newTileId: string } | null {
  const target = findNodeById(root, tileId);
  if (!target || target.kind !== 'tile') return null;

  const newSplitId = makeNodeId('split');
  const newTile = createEmptyTileNode(makeNodeId('tile'));
  const splitNode: SplitNode = {
    id: newSplitId,
    kind: 'split',
    direction,
    ratio: 0.5,
    gap: 4,
    dividerStyle: 'inherit',
    dividerThickness: 1,
    dividerColor: 'black',
    first: target,
    second: newTile,
  };

  const nextRoot = updateNodeById(root, tileId, () => splitNode);
  return { root: nextRoot, newSplitId, newTileId: newTile.id };
}

export function deleteTileNode(root: LayoutNode, tileId: string): LayoutNode | null {
  if (root.kind === 'tile') {
    // Cannot delete the sole root tile
    return null;
  }
  if (root.first.kind === 'tile' && root.first.id === tileId) {
    return root.second;
  }
  if (root.second.kind === 'tile' && root.second.id === tileId) {
    return root.first;
  }
  const nextFirst = deleteTileNode(root.first, tileId);
  if (nextFirst !== null && nextFirst !== root.first) {
    return { ...root, first: nextFirst };
  }
  const nextSecond = deleteTileNode(root.second, tileId);
  if (nextSecond !== null && nextSecond !== root.second) {
    return { ...root, second: nextSecond };
  }
  return root;
}

export function swapSplitChildren(root: LayoutNode, splitId: string): LayoutNode {
  return updateNodeById(root, splitId, (node) => {
    if (node.kind !== 'split') return node;
    return {
      ...node,
      first: node.second,
      second: node.first,
    };
  });
}

export function solveLayoutGeometry(
  root: LayoutNode,
  width: number,
  height: number,
  styleInput?: Partial<LayoutStyle> | null
): { tiles: ComputedTileRect[]; dividers: ComputedDividerLine[] } {
  const style = normalizeLayoutStyle(styleInput);
  const W = Math.max(1, Math.round(width));
  const H = Math.max(1, Math.round(height));

  const tiles: ComputedTileRect[] = [];
  const dividers: ComputedDividerLine[] = [];

  function walk(node: LayoutNode, bx: number, by: number, bw: number, bh: number): void {
    const x = Math.round(bx);
    const y = Math.round(by);
    const w = Math.max(1, Math.round(bw));
    const h = Math.max(1, Math.round(bh));

    if (node.kind === 'tile') {
      const box = normalizeTileBoxStyle(node.style);
      const rawPad = box.padding;
      // Clamp padding cleanly so innerWidth >= 1 and innerHeight >= 1
      let left = Math.min(rawPad.left, Math.max(0, w - 1));
      let right = Math.min(rawPad.right, Math.max(0, w - 1 - left));
      let top = Math.min(rawPad.top, Math.max(0, h - 1));
      let bottom = Math.min(rawPad.bottom, Math.max(0, h - 1 - top));
      const innerWidth = Math.max(1, w - left - right);
      const innerHeight = Math.max(1, h - top - bottom);

      tiles.push({
        nodeId: node.id,
        node,
        x,
        y,
        width: w,
        height: h,
        innerX: x + left,
        innerY: y + top,
        innerWidth,
        innerHeight,
        padding: { top, right, bottom, left },
        background: box.background,
      });
      return;
    }

    const ratio = normalizeSplitRatio(node.ratio);
    const splitGap = normalizeSplitGap(node.gap, 4);
    const effectiveStyle: DividerStyle =
      node.dividerStyle && node.dividerStyle !== 'inherit' ? node.dividerStyle : style.dividerStyle;
    const thickness = normalizeDividerThickness(node.dividerThickness);
    const color = normalizeDividerColor(node.dividerColor);

    if (node.direction === 'row') {
      if (w < 2) {
        walk(node.first, x, y, w, h);
        return;
      }
      const effGap = Math.min(splitGap, Math.max(0, w - 2));
      const avail = Math.max(2, w - effGap);
      const firstW = Math.max(1, Math.min(avail - 1, Math.round(avail * ratio)));
      const secondW = Math.max(1, avail - firstW);
      const secondX = x + firstW + effGap;
      const lineX = effGap > 0 ? x + firstW + Math.floor(effGap / 2) : x + firstW;

      const handleW = Math.max(8, effGap + 4);
      dividers.push({
        splitId: node.id,
        direction: 'row',
        style: effectiveStyle,
        thickness,
        color,
        gap: effGap,
        x1: lineX,
        y1: y,
        x2: lineX,
        y2: y + h - 1,
        handleX: Math.round(lineX - handleW / 2),
        handleY: y,
        handleW,
        handleH: h,
        boundsX: x,
        boundsY: y,
        boundsW: w,
        boundsH: h,
      });

      walk(node.first, x, y, firstW, h);
      walk(node.second, secondX, y, secondW, h);
    } else {
      if (h < 2) {
        walk(node.first, x, y, w, h);
        return;
      }
      const effGap = Math.min(splitGap, Math.max(0, h - 2));
      const avail = Math.max(2, h - effGap);
      const firstH = Math.max(1, Math.min(avail - 1, Math.round(avail * ratio)));
      const secondH = Math.max(1, avail - firstH);
      const secondY = y + firstH + effGap;
      const lineY = effGap > 0 ? y + firstH + Math.floor(effGap / 2) : y + firstH;

      const handleH = Math.max(8, effGap + 4);
      dividers.push({
        splitId: node.id,
        direction: 'column',
        style: effectiveStyle,
        thickness,
        color,
        gap: effGap,
        x1: x,
        y1: lineY,
        x2: x + w - 1,
        y2: lineY,
        handleX: x,
        handleY: Math.round(lineY - handleH / 2),
        handleW: w,
        handleH,
        boundsX: x,
        boundsY: y,
        boundsW: w,
        boundsH: h,
      });

      walk(node.first, x, y, w, firstH);
      walk(node.second, x, secondY, w, secondH);
    }
  }

  walk(root, 0, 0, W, H);
  return { tiles, dividers };
}
