import type {
  ColorVariant,
  FontConfig,
  HaSensorListRow,
  TextHitBox,
  TileBgColor,
} from '../../../shared/types.js';
import { normalizeFontConfig } from '../../../shared/fonts.js';
import type { HaEntityState } from '../../ha/types.js';
import {
  PIXEL_FONT_12,
  escapeXml,
  measureUnifiedTextWidth,
  renderUnifiedText,
  resolveAccentHex,
  resolveBackgroundHex,
  resolveInkHex,
  resolveLineHeightPx,
  truncateUnifiedText,
  type TileRenderRect,
} from '../sdk.js';

export interface HomeAssistantData {
  entities: Record<string, HaEntityState>;
  isMock?: boolean;
}

export const HA_DEFAULT_FONTS = {
  metricLabel: {
    family: 'pixel-12',
    size: 'auto',
    color: 'auto',
    bold: false,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  metricValue: {
    family: 'dejavu-sans',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  listHeader: {
    family: 'auto',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  listLabel: {
    family: 'auto',
    size: 'auto',
    color: 'auto',
    bold: false,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  listValue: {
    family: 'auto',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'right',
    widthMode: 'auto',
  } satisfies FontConfig,
  badgeLabel: {
    family: 'pixel-12',
    size: 'auto',
    color: 'auto',
    bold: false,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
  badgeState: {
    family: 'pixel-12',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
};

export function normalizeHaSensorListRows(raw: unknown, maxItems = 8): HaSensorListRow[] {
  if (!Array.isArray(raw)) return [];
  const out: HaSensorListRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const entityId = typeof rec.entityId === 'string' ? rec.entityId.trim() : '';
    if (!entityId) continue;
    const decimals =
      rec.decimals === '0' || rec.decimals === '1' || rec.decimals === '2' ? rec.decimals : 'auto';
    out.push({
      entityId,
      label: typeof rec.label === 'string' ? rec.label.trim() : '',
      unit: typeof rec.unit === 'string' ? rec.unit.trim() : '',
      decimals,
      highThreshold:
        rec.highThreshold === undefined || rec.highThreshold === null ? '' : String(rec.highThreshold).trim(),
      lowThreshold:
        rec.lowThreshold === undefined || rec.lowThreshold === null ? '' : String(rec.lowThreshold).trim(),
      livePushThreshold:
        rec.livePushThreshold === undefined || rec.livePushThreshold === null
          ? ''
          : String(rec.livePushThreshold).trim(),
    });
    if (out.length >= maxItems) break;
  }
  return out;
}

export interface HaLiveWatchRule {
  entityId: string;
  kind: 'numeric' | 'binary';
  decimals?: 'auto' | '0' | '1' | '2';
  highThreshold?: string;
  lowThreshold?: string;
  activeStates?: string;
  minChangeThreshold?: number | null;
}

export function parsePositiveThreshold(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function extractHaLiveWatchRulesFromTile(
  tileType: string | null | undefined,
  config: Record<string, unknown> | undefined
): HaLiveWatchRule[] {
  if (!config) return [];
  if (tileType === 'sensor-metric') {
    const entityId = typeof config.entityId === 'string' ? config.entityId.trim() : '';
    if (!entityId) return [];
    const decimals =
      config.decimals === '0' || config.decimals === '1' || config.decimals === '2'
        ? config.decimals
        : 'auto';
    return [
      {
        entityId,
        kind: 'numeric',
        decimals,
        highThreshold:
          config.highThreshold === undefined || config.highThreshold === null
            ? ''
            : String(config.highThreshold).trim(),
        lowThreshold:
          config.lowThreshold === undefined || config.lowThreshold === null
            ? ''
            : String(config.lowThreshold).trim(),
        minChangeThreshold: parsePositiveThreshold(config.livePushThreshold),
      },
    ];
  }
  if (tileType === 'sensor-list') {
    const tileThreshold = parsePositiveThreshold(config.livePushThreshold);
    return normalizeHaSensorListRows(config.rows, 8).map((r) => ({
      entityId: r.entityId,
      kind: 'numeric' as const,
      decimals: r.decimals ?? 'auto',
      highThreshold: r.highThreshold ?? '',
      lowThreshold: r.lowThreshold ?? '',
      minChangeThreshold: parsePositiveThreshold(r.livePushThreshold) ?? tileThreshold,
    }));
  }
  if (tileType === 'binary-status') {
    const entityId = typeof config.entityId === 'string' ? config.entityId.trim() : '';
    if (!entityId) return [];
    return [
      {
        entityId,
        kind: 'binary',
        activeStates: typeof config.activeStates === 'string' ? config.activeStates : undefined,
      },
    ];
  }
  return [];
}

/**
 * Determines whether a Home Assistant entity state change should trigger a Live Auto-Push
 * relative to the currently displayed state on a tag.
 *
 * - Always decimal-aware: if the formatted displayed value (after rounding to `decimals`)
 *   and alert-threshold breach state are unchanged, returns `false`.
 * - If `minChangeThreshold` (> 0) is configured and both displayed values are numeric,
 *   returns `true` only when `|newDisplayed - oldDisplayed| > minChangeThreshold`
 *   (or when crossing an alert threshold / transitioning to or from unavailable).
 */
export function shouldTriggerHaLivePush(
  rule: HaLiveWatchRule,
  displayedRawState: string | undefined,
  nextRawState: string | undefined
): boolean {
  if (displayedRawState === undefined) return true;

  if (rule.kind === 'binary') {
    const prevActive = isBinaryEntityActive(displayedRawState, rule.activeStates);
    const nextActive = isBinaryEntityActive(nextRawState, rule.activeStates);
    if (prevActive !== nextActive) return true;
    const prevUnavail = isUnavailableState(displayedRawState);
    const nextUnavail = isUnavailableState(nextRawState);
    if (prevUnavail !== nextUnavail) return true;
    return String(displayedRawState).trim() !== String(nextRawState ?? '').trim();
  }

  const prevBreach = isThresholdBreached(displayedRawState, rule.highThreshold, rule.lowThreshold);
  const nextBreach = isThresholdBreached(nextRawState, rule.highThreshold, rule.lowThreshold);
  if (prevBreach !== nextBreach) return true;

  const prevFormatted = formatEntityNumeric(displayedRawState, rule.decimals);
  const nextFormatted = formatEntityNumeric(nextRawState, rule.decimals);
  if (prevFormatted === nextFormatted) return false;

  if (rule.minChangeThreshold !== null && rule.minChangeThreshold !== undefined && rule.minChangeThreshold > 0) {
    const prevNum = Number(prevFormatted);
    const nextNum = Number(nextFormatted);
    if (Number.isFinite(prevNum) && Number.isFinite(nextNum)) {
      return Math.abs(nextNum - prevNum) > rule.minChangeThreshold + 1e-9;
    }
  }

  return true;
}

export function extractHaEntityIdsFromTile(
  tileType: string | null | undefined,
  config: Record<string, unknown> | undefined
): string[] {
  if (!config) return [];
  if (tileType === 'sensor-metric' || tileType === 'binary-status') {
    const id = typeof config.entityId === 'string' ? config.entityId.trim() : '';
    return id ? [id] : [];
  }
  if (tileType === 'sensor-list') {
    return Array.from(new Set(normalizeHaSensorListRows(config.rows, 8).map((r) => r.entityId)));
  }
  return [];
}

export function isUnavailableState(raw: string | undefined | null): boolean {
  if (raw === undefined || raw === null) return true;
  const s = String(raw).trim().toLowerCase();
  return s === '' || s === 'unavailable' || s === 'unknown' || s === 'none';
}

export function formatEntityNumeric(
  rawState: string | undefined | null,
  decimals: unknown = 'auto'
): string {
  if (isUnavailableState(rawState)) return '—';
  const trimmed = String(rawState).trim();
  const num = Number(trimmed);
  if (Number.isFinite(num)) {
    if (decimals === '0' || decimals === '1' || decimals === '2') {
      return num.toFixed(Number(decimals));
    }
    return trimmed;
  }
  return trimmed;
}

export function isThresholdBreached(
  rawState: string | undefined | null,
  highThreshold: unknown,
  lowThreshold: unknown
): 'high' | 'low' | null {
  if (isUnavailableState(rawState)) return null;
  const val = Number(String(rawState).trim());
  if (!Number.isFinite(val)) return null;
  const highStr = highThreshold === undefined || highThreshold === null ? '' : String(highThreshold).trim();
  const lowStr = lowThreshold === undefined || lowThreshold === null ? '' : String(lowThreshold).trim();
  if (highStr !== '') {
    const hi = Number(highStr);
    if (Number.isFinite(hi) && val >= hi) return 'high';
  }
  if (lowStr !== '') {
    const lo = Number(lowStr);
    if (Number.isFinite(lo) && val <= lo) return 'low';
  }
  return null;
}

function getFriendlyName(entity: HaEntityState | undefined, fallback: string): string {
  const fn = entity?.attributes?.friendly_name;
  return typeof fn === 'string' && fn.trim() ? fn.trim() : fallback;
}

function getUnit(entity: HaEntityState | undefined, override: unknown): string {
  if (typeof override === 'string' && override.trim() !== '') return override.trim();
  const u = entity?.attributes?.unit_of_measurement;
  return typeof u === 'string' ? u.trim() : '';
}

function pickAutoMetricSize(w: number, h: number, hasLabel: boolean): number {
  const availH = hasLabel ? h * 0.62 : h * 0.78;
  const est = Math.min(availH, w * 0.28);
  if (est >= 46) return 48;
  if (est >= 38) return 40;
  if (est >= 30) return 32;
  if (est >= 24) return 26;
  if (est >= 19) return 20;
  if (est >= 14) return 16;
  return 12;
}

function renderStatusIcon(icon: string, cx: number, cy: number, size: number, color: string, active: boolean): string {
  const r = Math.max(4, Math.floor(size / 2));
  const strokeW = Math.max(1.5, Math.round(size / 12));
  switch (icon) {
    case 'none':
      return '';
    case 'dot':
      return active
        ? `<circle cx="${cx}" cy="${cy}" r="${r - 1}" fill="${color}"/>`
        : `<circle cx="${cx}" cy="${cy}" r="${r - 2}" fill="none" stroke="${color}" stroke-width="${strokeW}"/>`;
    case 'door': {
      const w = Math.round(size * 0.68);
      const h = Math.round(size * 0.9);
      const x = Math.round(cx - w / 2);
      const y = Math.round(cy - h / 2);
      const knobX = Math.round(x + w * 0.72);
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${active ? color : 'none'}" stroke="${color}" stroke-width="${strokeW}" shape-rendering="crispEdges"/>` +
        `<rect x="${knobX}" y="${Math.round(cy - 1)}" width="3" height="3" fill="${active ? '#FFFFFF' : color}" shape-rendering="crispEdges"/>`;
    }
    case 'lock': {
      const bw = Math.round(size * 0.72);
      const bh = Math.round(size * 0.5);
      const bx = Math.round(cx - bw / 2);
      const by = Math.round(cy - bh / 2 + size * 0.16);
      const sr = Math.round(size * 0.22);
      const archShift = active ? -Math.round(size * 0.1) : 0;
      return `<path d="M${cx - sr} ${by} V${by - sr + archShift} A${sr} ${sr} 0 0 1 ${cx + sr} ${by - sr + archShift} V${active ? by - Math.round(size * 0.16) : by}" fill="none" stroke="${color}" stroke-width="${strokeW}"/>` +
        `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="2" fill="${color}" shape-rendering="crispEdges"/>`;
    }
    case 'home': {
      const hw = Math.round(size * 0.44);
      const top = Math.round(cy - size * 0.44);
      const mid = Math.round(cy - size * 0.04);
      const bot = Math.round(cy + size * 0.42);
      return `<polygon points="${cx},${top} ${cx - hw},${mid} ${cx + hw},${mid}" fill="${color}"/>` +
        `<rect x="${cx - hw + 2}" y="${mid}" width="${(hw - 2) * 2}" height="${bot - mid}" fill="${active ? color : 'none'}" stroke="${color}" stroke-width="${strokeW}" shape-rendering="crispEdges"/>`;
    }
    case 'power': {
      const pr = Math.round(size * 0.36);
      return `<path d="M${cx - pr * 0.65} ${cy - pr * 0.55} A${pr} ${pr} 0 1 0 ${cx + pr * 0.65} ${cy - pr * 0.55}" fill="none" stroke="${color}" stroke-width="${strokeW}"/>` +
        `<line x1="${cx}" y1="${cy - pr - 2}" x2="${cx}" y2="${cy}" stroke="${color}" stroke-width="${strokeW}" shape-rendering="crispEdges"/>`;
    }
    case 'alert': {
      const hw = Math.round(size * 0.46);
      const top = Math.round(cy - size * 0.42);
      const bot = Math.round(cy + size * 0.38);
      return `<polygon points="${cx},${top} ${cx - hw},${bot} ${cx + hw},${bot}" fill="${active ? color : 'none'}" stroke="${color}" stroke-width="${strokeW}"/>` +
        `<rect x="${cx - 1}" y="${Math.round(cy - size * 0.1)}" width="2" height="${Math.round(size * 0.25)}" fill="${active ? '#FFFFFF' : color}" shape-rendering="crispEdges"/>` +
        `<rect x="${cx - 1}" y="${Math.round(cy + size * 0.2)}" width="2" height="2" fill="${active ? '#FFFFFF' : color}" shape-rendering="crispEdges"/>`;
    }
    case 'water': {
      const top = Math.round(cy - size * 0.44);
      const bot = Math.round(cy + size * 0.38);
      const hw = Math.round(size * 0.32);
      return `<path d="M${cx} ${top} C${cx + hw} ${cy - 2}, ${cx + hw} ${bot}, ${cx} ${bot} C${cx - hw} ${bot}, ${cx - hw} ${cy - 2}, ${cx} ${top} Z" fill="${active ? color : 'none'}" stroke="${color}" stroke-width="${strokeW}"/>`;
    }
    case 'motion': {
      return `<circle cx="${cx}" cy="${cy}" r="${Math.max(3, Math.round(size * 0.16))}" fill="${color}"/>` +
        `<circle cx="${cx}" cy="${cy}" r="${Math.round(size * 0.32)}" fill="none" stroke="${color}" stroke-width="${strokeW}" stroke-dasharray="${active ? '' : '3 3'}"/>` +
        `<circle cx="${cx}" cy="${cy}" r="${Math.round(size * 0.45)}" fill="none" stroke="${color}" stroke-width="${Math.max(1, strokeW - 0.5)}"/>`;
    }
    case 'battery': {
      const bw = Math.round(size * 0.78);
      const bh = Math.round(size * 0.46);
      const bx = Math.round(cx - bw / 2 - 1);
      const by = Math.round(cy - bh / 2);
      return `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="none" stroke="${color}" stroke-width="${strokeW}" shape-rendering="crispEdges"/>` +
        `<rect x="${bx + bw}" y="${Math.round(cy - bh * 0.22)}" width="3" height="${Math.round(bh * 0.44)}" fill="${color}" shape-rendering="crispEdges"/>` +
        (active ? `<rect x="${bx + 3}" y="${by + 3}" width="${Math.max(2, bw - 6)}" height="${Math.max(2, bh - 6)}" fill="${color}" shape-rendering="crispEdges"/>` : '');
    }
    default:
      return `<circle cx="${cx}" cy="${cy}" r="${r - 2}" fill="${active ? color : 'none'}" stroke="${color}" stroke-width="${strokeW}"/>`;
  }
}

export function renderSensorMetricTile(
  data: HomeAssistantData,
  rect: TileRenderRect,
  cfg: Record<string, unknown>
): { svg: string; hitBoxes: TextHitBox[] } {
  const { width: W, height: H, colorMode, background } = rect;
  const entityId = typeof cfg.entityId === 'string' ? cfg.entityId.trim() : '';
  const entity = entityId ? data.entities[entityId] : undefined;
  const label =
    typeof cfg.label === 'string' && cfg.label.trim()
      ? cfg.label.trim()
      : entityId
        ? getFriendlyName(entity, entityId)
        : 'Select Entity';
  const showLabel = cfg.showLabel !== false;
  const showUnit = cfg.showUnit !== false;
  const formattedVal = entityId ? formatEntityNumeric(entity?.state, cfg.decimals) : '—';
  const unit = entityId && showUnit ? getUnit(entity, cfg.unit) : '';
  const breach = entityId ? isThresholdBreached(entity?.state, cfg.highThreshold, cfg.lowThreshold) : null;

  const isBreached = breach !== null;
  const invertOnBreach = isBreached && colorMode === 'bw';
  const bgHex = invertOnBreach ? '#000000' : resolveBackgroundHex(background, colorMode);
  const effBg: TileBgColor = invertOnBreach ? 'black' : background;
  const accentHex = resolveAccentHex(effBg, colorMode);
  const alertColor = isBreached
    ? colorMode === 'bwr'
      ? (effBg === 'red' ? '#FFFFFF' : '#FF0000')
      : '#FFFFFF'
    : 'auto';

  const padX = Math.max(4, Math.min(12, Math.round(W * 0.06)));
  const padY = Math.max(3, Math.min(10, Math.round(H * 0.08)));
  const innerW = Math.max(10, W - padX * 2);
  const innerH = Math.max(10, H - padY * 2);

  const labelFont = normalizeFontConfig(cfg.labelFont, HA_DEFAULT_FONTS.metricLabel);
  const valueFont = normalizeFontConfig(cfg.valueFont, HA_DEFAULT_FONTS.metricValue);
  const autoLabelSize = H >= 110 && W >= 150 ? 16 : 12;
  const labelH = showLabel ? Math.min(Math.round(innerH * 0.34), autoLabelSize + 6) : 0;
  const valAreaY = padY + labelH;
  const valAreaH = Math.max(12, innerH - labelH);
  const autoValSize = pickAutoMetricSize(innerW, H, showLabel);

  const parts: string[] = [`<rect width="${W}" height="${H}" fill="${bgHex}"/>`];
  const hitBoxes: TextHitBox[] = [];

  if (showLabel) {
    const lblRes = renderUnifiedText({
      boxX: padX,
      boxY: padY,
      boxW: innerW,
      boxH: labelH,
      text: label,
      font: labelFont,
      autoSizePx: autoLabelSize,
      background: effBg,
      colorMode,
      fallbackColor: isBreached && colorMode === 'bwr' ? 'red' : 'auto',
    });
    parts.push(lblRes.svg);
    hitBoxes.push({
      fieldKey: 'labelFont',
      label: 'Label Font',
      x: padX,
      y: padY,
      width: innerW,
      height: labelH,
    });
  }

  const displayStr = unit && formattedVal !== '—' ? `${formattedVal} ${unit}` : formattedVal;
  const valRes = renderUnifiedText({
    boxX: padX,
    boxY: valAreaY,
    boxW: innerW,
    boxH: valAreaH,
    text: displayStr,
    font: valueFont,
    autoSizePx: autoValSize,
    background: effBg,
    colorMode,
    fallbackColor: alertColor,
  });
  parts.push(valRes.svg);
  hitBoxes.push({
    fieldKey: 'valueFont',
    label: 'Value Font',
    x: padX,
    y: valAreaY,
    width: innerW,
    height: valAreaH,
  });

  if (isBreached && colorMode === 'bwr' && effBg !== 'red') {
    parts.push(
      `<rect x="0" y="0" width="4" height="${H}" fill="${accentHex}" shape-rendering="crispEdges"/>`
    );
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">${parts.join('')}</svg>`;
  return { svg, hitBoxes };
}

export function renderSensorListTile(
  data: HomeAssistantData,
  rect: TileRenderRect,
  cfg: Record<string, unknown>
): { svg: string; hitBoxes: TextHitBox[] } {
  const { width: W, height: H, colorMode, background } = rect;
  const bgHex = resolveBackgroundHex(background, colorMode);
  const rows = normalizeHaSensorListRows(cfg.rows, 8);
  const title = typeof cfg.title === 'string' ? cfg.title.trim() : '';
  const showDividers = cfg.showDividers !== false;

  const headerFont = normalizeFontConfig(cfg.headerFont, HA_DEFAULT_FONTS.listHeader);
  const labelFont = normalizeFontConfig(cfg.labelFont, HA_DEFAULT_FONTS.listLabel);
  const valueFont = normalizeFontConfig(cfg.valueFont, HA_DEFAULT_FONTS.listValue);

  const padX = Math.max(4, Math.min(10, Math.round(W * 0.04)));
  const padY = Math.max(3, Math.min(8, Math.round(H * 0.04)));
  const innerW = Math.max(10, W - padX * 2);
  const ruleInk = resolveInkHex('auto', background, colorMode);
  const accentHex = resolveAccentHex(background, colorMode);

  const parts: string[] = [`<rect width="${W}" height="${H}" fill="${bgHex}"/>`];
  const hitBoxes: TextHitBox[] = [];

  let cursorY = padY;
  if (title) {
    const hdrSize = H >= 115 && W >= 150 ? 16 : 12;
    const hdrH = resolveLineHeightPx(headerFont, hdrSize + 6);
    const hRes = renderUnifiedText({
      boxX: padX,
      boxY: cursorY,
      boxW: innerW,
      boxH: hdrH,
      text: title,
      font: headerFont,
      autoSizePx: hdrSize,
      background,
      colorMode,
    });
    parts.push(hRes.svg);
    hitBoxes.push({
      fieldKey: 'headerFont',
      label: 'Header Font',
      x: padX,
      y: cursorY,
      width: innerW,
      height: hdrH,
    });
    cursorY += hdrH + 2;
    parts.push(
      `<line x1="${padX}" y1="${cursorY}" x2="${W - padX}" y2="${cursorY}" stroke="${ruleInk}" stroke-width="1" shape-rendering="crispEdges"/>`
    );
    cursorY += 3;
  }

  if (rows.length === 0) {
    const msg = renderUnifiedText({
      boxX: padX,
      boxY: cursorY,
      boxW: innerW,
      boxH: Math.max(16, H - cursorY - padY),
      text: 'Add HA sensors in tile config',
      font: { ...labelFont, align: 'center' },
      autoSizePx: 12,
      background,
      colorMode,
    });
    parts.push(msg.svg);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">${parts.join('')}</svg>`;
    return { svg, hitBoxes };
  }

  const availH = Math.max(12, H - cursorY - padY);
  const customRowLH =
    typeof labelFont.lineHeight === 'number' || typeof valueFont.lineHeight === 'number'
      ? Math.max(
          typeof labelFont.lineHeight === 'number' ? labelFont.lineHeight : 0,
          typeof valueFont.lineHeight === 'number' ? valueFont.lineHeight : 0
        )
      : null;
  const rowH = customRowLH ? Math.max(10, customRowLH) : Math.floor(availH / rows.length);
  const maxFitRows = customRowLH ? Math.max(1, Math.min(rows.length, Math.floor(availH / rowH))) : rows.length;
  const autoRowSize = rowH >= 20 && W >= 150 ? 16 : rowH >= 15 ? 12 : 10;

  for (let i = 0; i < maxFitRows; i++) {
    const r = rows[i];
    const rowY = cursorY + i * rowH;
    const entity = data.entities[r.entityId];
    const label = r.label || getFriendlyName(entity, r.entityId);
    const formattedVal = formatEntityNumeric(entity?.state, r.decimals);
    const unit = getUnit(entity, r.unit);
    const valText = unit && formattedVal !== '—' ? `${formattedVal} ${unit}` : formattedVal;
    const breach = isThresholdBreached(entity?.state, r.highThreshold, r.lowThreshold);

    const rowIsBreached = breach !== null;
    const valW = Math.min(
      Math.round(innerW * 0.55),
      Math.max(30, Math.ceil(measureUnifiedTextWidth(valText, valueFont, autoRowSize)) + 6)
    );
    const lblW = Math.max(16, innerW - valW - 6);

    if (rowIsBreached && colorMode === 'bw') {
      parts.push(
        `<rect x="${padX - 1}" y="${rowY + 1}" width="${innerW + 2}" height="${Math.max(10, rowH - 2)}" fill="${ruleInk}" shape-rendering="crispEdges"/>`
      );
    }

    const rowBg: TileBgColor = rowIsBreached && colorMode === 'bw' ? (background === 'black' ? 'white' : 'black') : background;
    const rowColor = rowIsBreached && colorMode === 'bwr' ? 'red' : 'auto';

    const lRes = renderUnifiedText({
      boxX: padX,
      boxY: rowY,
      boxW: lblW,
      boxH: rowH,
      text: label,
      font: labelFont,
      autoSizePx: autoRowSize,
      background: rowBg,
      colorMode,
      fallbackColor: rowColor,
    });
    const vRes = renderUnifiedText({
      boxX: padX + lblW + 6,
      boxY: rowY,
      boxW: valW,
      boxH: rowH,
      text: valText,
      font: valueFont,
      autoSizePx: autoRowSize,
      background: rowBg,
      colorMode,
      fallbackColor: rowColor,
    });
    parts.push(lRes.svg, vRes.svg);

    if (i === 0) {
      hitBoxes.push(
        { fieldKey: 'labelFont', label: 'Row Label Font', x: padX, y: rowY, width: lblW, height: rowH },
        { fieldKey: 'valueFont', label: 'Row Value Font', x: padX + lblW + 6, y: rowY, width: valW, height: rowH }
      );
    }

    if (showDividers && i < rows.length - 1) {
      const ly = rowY + rowH;
      parts.push(
        `<line x1="${padX}" y1="${ly}" x2="${W - padX}" y2="${ly}" stroke="${rowIsBreached && colorMode === 'bwr' ? accentHex : ruleInk}" stroke-width="1" stroke-dasharray="2 2" shape-rendering="crispEdges"/>`
      );
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">${parts.join('')}</svg>`;
  return { svg, hitBoxes };
}

export function isBinaryEntityActive(rawState: string | undefined | null, activeStatesCfg: unknown): boolean {
  if (isUnavailableState(rawState)) return false;
  const actual = String(rawState).trim().toLowerCase();
  const listStr =
    typeof activeStatesCfg === 'string' && activeStatesCfg.trim()
      ? activeStatesCfg
      : 'on,open,home,detected,problem,playing,running,unlocked';
  const activeSet = new Set(
    listStr
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  return activeSet.has(actual);
}

export function renderBinaryStatusTile(
  data: HomeAssistantData,
  rect: TileRenderRect,
  cfg: Record<string, unknown>
): { svg: string; hitBoxes: TextHitBox[] } {
  const { width: W, height: H, colorMode, background } = rect;
  const entityId = typeof cfg.entityId === 'string' ? cfg.entityId.trim() : '';
  const entity = entityId ? data.entities[entityId] : undefined;
  const label =
    typeof cfg.label === 'string' && cfg.label.trim()
      ? cfg.label.trim()
      : entityId
        ? getFriendlyName(entity, entityId)
        : 'Select Entity';
  const active = entityId ? isBinaryEntityActive(entity?.state, cfg.activeStates) : false;
  const highlightMode =
    cfg.highlightMode === 'fill' || cfg.highlightMode === 'text' ? cfg.highlightMode : 'badge';
  const stateLabel = isUnavailableState(entity?.state)
    ? '—'
    : active
      ? (typeof cfg.activeLabel === 'string' && cfg.activeLabel.trim() ? cfg.activeLabel.trim() : String(entity?.state ?? 'ON'))
      : (typeof cfg.inactiveLabel === 'string' && cfg.inactiveLabel.trim() ? cfg.inactiveLabel.trim() : String(entity?.state ?? 'OFF'));
  const iconKind = typeof cfg.icon === 'string' ? cfg.icon : 'dot';

  const useFill = active && highlightMode === 'fill';
  const effBg: TileBgColor = useFill ? (colorMode === 'bwr' ? 'red' : 'black') : background;
  const bgHex = resolveBackgroundHex(effBg, colorMode);
  const accentColor = active
    ? useFill
      ? '#FFFFFF'
      : colorMode === 'bwr' && effBg !== 'red'
        ? '#FF0000'
        : resolveInkHex('auto', effBg, colorMode)
    : resolveInkHex('auto', effBg, colorMode);

  const labelFont = normalizeFontConfig(cfg.labelFont, HA_DEFAULT_FONTS.badgeLabel);
  const stateFont = normalizeFontConfig(cfg.stateFont, HA_DEFAULT_FONTS.badgeState);

  const pad = Math.max(4, Math.min(10, Math.round(Math.min(W, H) * 0.08)));
  const innerW = Math.max(10, W - pad * 2);
  const parts: string[] = [`<rect width="${W}" height="${H}" fill="${bgHex}"/>`];
  const hitBoxes: TextHitBox[] = [];

  const showIcon = iconKind !== 'none' && H >= 44;
  const horizontal = W >= H * 1.9;

  if (horizontal) {
    const iconSize = showIcon ? Math.max(16, Math.min(36, H - pad * 2 - 4)) : 0;
    let curX = pad;
    if (showIcon) {
      parts.push(renderStatusIcon(iconKind, curX + Math.round(iconSize / 2), Math.round(H / 2), iconSize, accentColor, active));
      curX += iconSize + 8;
    }
    const remW = Math.max(20, W - curX - pad);
    const badgeW = Math.min(
      Math.round(remW * 0.48),
      Math.max(36, Math.ceil(measureUnifiedTextWidth(stateLabel, stateFont, 12)) + 16)
    );
    const lblW = Math.max(16, remW - badgeW - 6);
    const lRes = renderUnifiedText({
      boxX: curX,
      boxY: pad,
      boxW: lblW,
      boxH: H - pad * 2,
      text: label,
      font: { ...labelFont, align: 'left' },
      autoSizePx: H >= 80 ? 16 : 12,
      background: effBg,
      colorMode,
    });
    parts.push(lRes.svg);
    hitBoxes.push({ fieldKey: 'labelFont', label: 'Label Font', x: curX, y: pad, width: lblW, height: H - pad * 2 });

    const bx = W - pad - badgeW;
    const bh = Math.min(H - pad * 2, 28);
    const by = Math.round((H - bh) / 2);
    const drawBadge = active && highlightMode === 'badge';
    if (drawBadge) {
      parts.push(
        `<rect x="${bx}" y="${by}" width="${badgeW}" height="${bh}" rx="3" fill="${accentColor}" shape-rendering="crispEdges"/>`
      );
    }
    const sBg: TileBgColor = drawBadge ? (colorMode === 'bwr' ? 'red' : 'black') : effBg;
    const sRes = renderUnifiedText({
      boxX: bx,
      boxY: by,
      boxW: badgeW,
      boxH: bh,
      text: stateLabel,
      font: { ...stateFont, align: 'center' },
      autoSizePx: 12,
      background: sBg,
      colorMode,
      fallbackColor: active && !drawBadge && colorMode === 'bwr' ? 'red' : 'auto',
    });
    parts.push(sRes.svg);
    hitBoxes.push({ fieldKey: 'stateFont', label: 'State Font', x: bx, y: by, width: badgeW, height: bh });
  } else {
    const iconSize = showIcon ? Math.max(18, Math.min(44, Math.round(Math.min(W, H) * 0.36))) : 0;
    const lblAuto = W >= 140 && H >= 100 ? 16 : 12;
    const stAuto = W >= 140 && H >= 100 ? 16 : 12;
    const lblH = lblAuto + 6;
    const stH = stAuto + 10;
    const totalH = (showIcon ? iconSize + 6 : 0) + lblH + stH;
    let cy = Math.max(pad, Math.round((H - totalH) / 2));

    if (showIcon) {
      parts.push(renderStatusIcon(iconKind, Math.round(W / 2), cy + Math.round(iconSize / 2), iconSize, accentColor, active));
      cy += iconSize + 6;
    }

    const lRes = renderUnifiedText({
      boxX: pad,
      boxY: cy,
      boxW: innerW,
      boxH: lblH,
      text: truncateUnifiedText(label, innerW, labelFont, lblAuto),
      font: labelFont,
      autoSizePx: lblAuto,
      background: effBg,
      colorMode,
    });
    parts.push(lRes.svg);
    hitBoxes.push({ fieldKey: 'labelFont', label: 'Label Font', x: pad, y: cy, width: innerW, height: lblH });
    cy += lblH + 2;

    const drawBadge = active && highlightMode === 'badge';
    const badgeW = drawBadge
      ? Math.min(innerW, Math.max(40, Math.ceil(measureUnifiedTextWidth(stateLabel, stateFont, stAuto)) + 18))
      : innerW;
    const bx = Math.round((W - badgeW) / 2);
    if (drawBadge) {
      parts.push(
        `<rect x="${bx}" y="${cy}" width="${badgeW}" height="${stH}" rx="3" fill="${accentColor}" shape-rendering="crispEdges"/>`
      );
    }
    const sBg: TileBgColor = drawBadge ? (colorMode === 'bwr' ? 'red' : 'black') : effBg;
    const sRes = renderUnifiedText({
      boxX: bx,
      boxY: cy,
      boxW: badgeW,
      boxH: stH,
      text: stateLabel,
      font: stateFont,
      autoSizePx: stAuto,
      background: sBg,
      colorMode,
      fallbackColor: active && !drawBadge && colorMode === 'bwr' ? 'red' : 'auto',
    });
    parts.push(sRes.svg);
    hitBoxes.push({ fieldKey: 'stateFont', label: 'State Font', x: bx, y: cy, width: badgeW, height: stH });
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">${parts.join('')}</svg>`;
  return { svg, hitBoxes };
}
