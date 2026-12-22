import { normalizeFontConfig } from '../../../shared/fonts.js';
import type { ColorVariant, FontConfig, TextHitBox, TileBgColor } from '../../../shared/types.js';
import {
  PIXEL_FONT_10,
  PIXEL_FONT_12,
  escapeXml,
  measureUnifiedTextWidth,
  renderUnifiedText,
  resolveAccentHex,
  resolveBackgroundHex,
  resolveEffectiveFont,
  resolveInkHex,
  type TileRenderRect,
} from '../sdk.js';
import {
  type NormalizedDeparture,
  type SwissStationboardData,
} from './api.js';

type StationLocale = 'en' | 'de' | 'zh-CN';

export const STATIONBOARD_DEFAULT_FONTS = {
  headerFont: {
    family: 'auto',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  lineFont: {
    family: 'auto',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
  timeFont: {
    family: 'auto',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  delayFont: {
    family: 'auto',
    size: 'auto',
    color: 'red',
    bold: true,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
  destinationFont: {
    family: 'auto',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  platformFont: {
    family: 'auto',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'right',
    widthMode: 'auto',
  } satisfies FontConfig,
  nextTimeFont: {
    family: 'dejavu-sans',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
};

const LABELS: Record<
  StationLocale,
  {
    priority: string;
    upcoming: string;
    cancelled: string;
    noDepartures: string;
    platformPrefix: string;
  }
> = {
  en: {
    priority: 'PRIORITY',
    upcoming: 'UPCOMING',
    cancelled: 'CANCEL',
    noDepartures: 'No departures',
    platformPrefix: 'Pl.',
  },
  de: {
    priority: 'PRIORITÄT',
    upcoming: 'ABFAHRTEN',
    cancelled: 'AUSFALL',
    noDepartures: 'Keine Abfahrten',
    platformPrefix: 'Gl.',
  },
  'zh-CN': {
    priority: '重点班次',
    upcoming: '即将发车',
    cancelled: '停运',
    noDepartures: '暂无班次',
    platformPrefix: '站台',
  },
};

function normalizeLocale(raw: unknown): StationLocale {
  if (raw === 'de' || raw === 'zh-CN' || raw === 'en') return raw;
  return 'en';
}

function resolveStationFont(
  cfg: Record<string, unknown>,
  key: string,
  defaults: FontConfig,
  legacyPx?: number
): FontConfig {
  const raw = cfg[key];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return normalizeFontConfig(raw, defaults);
  }
  return normalizeFontConfig(legacyPx !== undefined ? { size: legacyPx } : {}, defaults);
}

function pickListPixelFont(opt: unknown, width: number, rowH: number): 10 | 12 | 16 {
  if (opt === '10' || opt === 10) return 10;
  if (opt === '12' || opt === 12) return 12;
  if (opt === '16' || opt === 16) return 16;
  if (width >= 260 && rowH >= 22) return 16;
  if (width >= 150 && rowH >= 18) return 12;
  return 10;
}

function renderListRow(opts: {
  x: number;
  y: number;
  w: number;
  h: number;
  dep: NormalizedDeparture;
  colorMode: ColorVariant;
  bg: TileBgColor;
  delayThreshold: number;
  showPlatform: boolean;
  locale: StationLocale;
  pxFont: 10 | 12 | 16;
  isPriority: boolean;
  lineFont: FontConfig;
  timeFont: FontConfig;
  delayFont: FontConfig;
  destinationFont: FontConfig;
  platformFont: FontConfig;
}): { svg: string; hitBoxes: TextHitBox[] } {
  const {
    x,
    y,
    w,
    h,
    dep,
    colorMode,
    bg,
    delayThreshold,
    showPlatform,
    locale,
    pxFont,
    isPriority,
    lineFont,
    timeFont,
    delayFont,
    destinationFont,
    platformFont,
  } = opts;
  const lbl = LABELS[locale];
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const accent = resolveAccentHex(bg, colorMode);

  const isMajorDelay = dep.cancelled || dep.delayMinutes > delayThreshold;
  const rowColorHex = isMajorDelay ? accent : ink;
  const rowFallbackColor = isMajorDelay ? 'red' : 'auto';
  const delayFallbackColor = dep.delayMinutes > 0 || dep.cancelled ? 'red' : 'auto';

  const useHero = pxFont === 16 && w >= 420 && h >= 28;
  const autoBadgeSz = pxFont === 16 ? (w >= 260 ? 16 : 12) : pxFont;
  const effLine = resolveEffectiveFont(lineFont, autoBadgeSz, dep.line || '?');
  const badgeW =
    lineFont.widthMode === 'fixed' && lineFont.fixedWidth
      ? Math.max(18, Math.min(90, lineFont.fixedWidth))
      : useHero
        ? 56
        : pxFont === 16
          ? 44
          : pxFont === 12
            ? 36
            : 28;
  const badgeH = Math.min(
    h - 2,
    Math.max(effLine.fontSize + 4, useHero ? 24 : pxFont === 16 ? 20 : pxFont === 12 ? 16 : 13)
  );
  const badgeX = x + (isMajorDelay ? 5 : 1);
  const badgeY = Math.round(y + (h - badgeH) / 2);

  const autoTimeSz = useHero ? 18 : pxFont;
  const timeColW =
    timeFont.widthMode === 'fixed' && timeFont.fixedWidth
      ? Math.max(24, Math.min(100, timeFont.fixedWidth))
      : useHero
        ? 64
        : pxFont === 16
          ? 52
          : pxFont === 12
            ? 40
            : 32;
  const gap = w >= 320 ? 8 : w >= 200 ? 5 : 3;
  const timeX = badgeX + badgeW + gap;
  const delayX = timeX + timeColW + 2;
  const delayDisplay = dep.cancelled ? lbl.cancelled : dep.delayText;

  const autoDelaySz = pxFont;
  const delayW = delayDisplay
    ? delayFont.widthMode === 'fixed' && delayFont.fixedWidth
      ? Math.max(18, Math.min(80, delayFont.fixedWidth))
      : Math.ceil(measureUnifiedTextWidth(delayDisplay, delayFont, autoDelaySz)) + 6
    : 0;
  const destX = delayDisplay ? delayX + delayW + 4 : timeX + timeColW + gap;

  const platStr = showPlatform && dep.platform ? dep.platform : '';
  const showPlatNow = Boolean(platStr) && w >= 165;
  const autoPlatSz = pxFont === 16 && w < 340 ? 12 : pxFont;
  const platW = showPlatNow
    ? platformFont.widthMode === 'fixed' && platformFont.fixedWidth
      ? Math.max(14, Math.min(72, platformFont.fixedWidth))
      : Math.max(
          autoPlatSz === 10 ? 14 : 18,
          Math.ceil(measureUnifiedTextWidth(platStr, platformFont, autoPlatSz)) + (dep.platformChanged ? 6 : 2)
        )
    : 0;
  const platRightX = x + w - 2;
  const destMaxW = Math.max(16, platRightX - (showPlatNow ? platW + 4 : 0) - destX);
  const destColW =
    destinationFont.widthMode === 'fixed' && destinationFont.fixedWidth
      ? Math.min(destMaxW, Math.max(16, destinationFont.fixedWidth))
      : destMaxW;

  const parts: string[] = [];
  const hitBoxes: TextHitBox[] = [];

  if (isMajorDelay) {
    parts.push(`<rect x="${x}" y="${y + 2}" width="3" height="${Math.max(4, h - 4)}" fill="${rowColorHex}" shape-rendering="crispEdges"/>`);
  }

  const solidBadge = isPriority || isMajorDelay;
  if (solidBadge) {
    parts.push(`<rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" fill="${rowColorHex}" shape-rendering="crispEdges"/>`);
  } else {
    parts.push(`<rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" fill="${bgHex}" stroke="${rowColorHex}" stroke-width="1" shape-rendering="crispEdges"/>`);
  }

  parts.push(
    renderUnifiedText({
      boxX: badgeX + 2,
      boxY: badgeY,
      boxW: Math.max(8, badgeW - 4),
      boxH: badgeH,
      text: dep.line || '?',
      font: lineFont,
      autoSizePx: autoBadgeSz,
      background: solidBadge ? (isMajorDelay && colorMode === 'bwr' ? 'red' : bg === 'black' ? 'white' : 'black') : bg,
      colorMode,
      fallbackColor: solidBadge ? (rowColorHex === '#FFFFFF' ? 'black' : 'white') : rowFallbackColor,
    }).svg
  );
  hitBoxes.push({ fieldKey: 'lineFont', label: 'Line Badge Font', x: badgeX, y: badgeY, width: badgeW, height: badgeH });

  // Planned time
  parts.push(
    renderUnifiedText({
      boxX: timeX,
      boxY: y,
      boxW: timeColW,
      boxH: h,
      text: dep.plannedTime,
      font: timeFont,
      autoSizePx: autoTimeSz,
      background: bg,
      colorMode,
      fallbackColor: rowFallbackColor,
    }).svg
  );
  hitBoxes.push({ fieldKey: 'timeFont', label: 'Time Font', x: timeX, y, width: timeColW, height: h });

  if (dep.cancelled) {
    const sy = Math.round(y + h / 2);
    parts.push(`<line x1="${timeX - 1}" y1="${sy}" x2="${timeX + timeColW - 2}" y2="${sy}" stroke="${rowColorHex}" stroke-width="1.5" shape-rendering="crispEdges"/>`);
  }

  // Delay pill
  if (delayDisplay) {
    const effDelay = resolveEffectiveFont(delayFont, autoDelaySz, delayDisplay);
    const pillH = Math.min(h - 2, effDelay.fontSize + 4);
    const pillY = Math.round(y + (h - pillH) / 2);
    const delayInk = resolveInkHex(delayFont.color === 'auto' ? delayFallbackColor : delayFont.color, bg, colorMode);
    parts.push(`<rect x="${delayX}" y="${pillY}" width="${delayW}" height="${pillH}" fill="${bgHex}" stroke="${delayInk}" stroke-width="1" shape-rendering="crispEdges"/>`);
    parts.push(
      renderUnifiedText({
        boxX: delayX + 1,
        boxY: pillY,
        boxW: Math.max(8, delayW - 2),
        boxH: pillH,
        text: delayDisplay,
        font: delayFont,
        autoSizePx: autoDelaySz,
        background: bg,
        colorMode,
        fallbackColor: delayFallbackColor,
      }).svg
    );
    hitBoxes.push({ fieldKey: 'delayFont', label: 'Delay Text Font', x: delayX, y: pillY, width: delayW, height: pillH });
  }

  // Destination
  const rawDest = dep.destination || '—';
  const autoDestSz = useHero ? 18 : pxFont;
  parts.push(
    renderUnifiedText({
      boxX: destX,
      boxY: y,
      boxW: destColW,
      boxH: h,
      text: rawDest,
      font: destinationFont,
      autoSizePx: autoDestSz,
      background: bg,
      colorMode,
      fallbackColor: rowFallbackColor,
    }).svg
  );
  hitBoxes.push({ fieldKey: 'destinationFont', label: 'Destination Font', x: destX, y, width: destColW, height: h });

  // Platform
  if (showPlatNow) {
    const bx = platRightX - platW;
    const platColHex = dep.platformChanged ? accent : rowColorHex;
    const effPlat = resolveEffectiveFont(platformFont, autoPlatSz, platStr);
    if (dep.platformChanged) {
      const bh = Math.min(h - 2, effPlat.fontSize + 4);
      const by = Math.round(y + (h - bh) / 2);
      parts.push(`<rect x="${bx}" y="${by}" width="${platW}" height="${bh}" fill="${platColHex}" shape-rendering="crispEdges"/>`);
      parts.push(
        renderUnifiedText({
          boxX: bx + 1,
          boxY: by,
          boxW: Math.max(8, platW - 2),
          boxH: bh,
          text: platStr,
          font: { ...platformFont, align: 'center' },
          autoSizePx: autoPlatSz,
          background: colorMode === 'bwr' ? 'red' : 'black',
          colorMode,
          fallbackColor: platColHex === '#FFFFFF' ? 'black' : 'white',
        }).svg
      );
      hitBoxes.push({ fieldKey: 'platformFont', label: 'Platform Font', x: bx, y: by, width: platW, height: bh });
    } else {
      parts.push(
        renderUnifiedText({
          boxX: bx,
          boxY: y,
          boxW: platW,
          boxH: h,
          text: platStr,
          font: platformFont,
          autoSizePx: autoPlatSz,
          background: bg,
          colorMode,
          fallbackColor: rowFallbackColor,
        }).svg
      );
      hitBoxes.push({ fieldKey: 'platformFont', label: 'Platform Font', x: bx, y, width: platW, height: h });
    }
  }

  return { svg: parts.join(''), hitBoxes };
}

/**
 * Tile 1: Departures List
 */
export function renderDeparturesListTile(
  data: SwissStationboardData,
  rect: TileRenderRect,
  cfg: Record<string, unknown>
): { svg: string; hitBoxes: TextHitBox[] } {
  const { width: W, height: H, colorMode, background: bg } = rect;
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const locale = normalizeLocale(cfg.locale);
  const lbl = LABELS[locale];

  const filterMode = cfg.filterMode === 'priority' || cfg.filterMode === 'other' ? cfg.filterMode : 'all';
  const maxRows = Math.max(1, Math.min(20, Math.round(Number(cfg.maxRows ?? 6))));
  const showHeader = cfg.showHeader !== false && H >= 46;
  const showPlatform = cfg.showPlatform !== false;
  const delayThreshold = Math.max(1, Math.round(Number(cfg.delayRowRedMinutes ?? 3)));

  const legacyPx =
    cfg.fontSize === '10' ? 10 : cfg.fontSize === '12' ? 12 : cfg.fontSize === '16' ? 16 : undefined;
  const headerFont = resolveStationFont(cfg, 'headerFont', STATIONBOARD_DEFAULT_FONTS.headerFont);
  const lineFont = resolveStationFont(cfg, 'lineFont', STATIONBOARD_DEFAULT_FONTS.lineFont);
  const timeFont = resolveStationFont(cfg, 'timeFont', STATIONBOARD_DEFAULT_FONTS.timeFont, legacyPx);
  const delayFont = resolveStationFont(cfg, 'delayFont', STATIONBOARD_DEFAULT_FONTS.delayFont, legacyPx);
  const destinationFont = resolveStationFont(cfg, 'destinationFont', STATIONBOARD_DEFAULT_FONTS.destinationFont, legacyPx);
  const platformFont = resolveStationFont(cfg, 'platformFont', STATIONBOARD_DEFAULT_FONTS.platformFont, legacyPx);

  const padX = W >= 140 ? 4 : 2;
  const padY = H >= 44 ? 2 : 0;
  const innerW = Math.max(12, W - padX * 2);

  const parts: string[] = [`<rect width="${W}" height="${H}" fill="${bgHex}"/>`];
  const hitBoxes: TextHitBox[] = [];
  let curY = padY;

  if (showHeader) {
    const autoHdrSz: 10 | 12 | 16 = W >= 300 && H >= 240 ? 16 : W >= 240 ? 12 : 10;
    const effHdr = resolveEffectiveFont(headerFont, autoHdrSz, data.stationName);
    const hdrH = effHdr.fontSize + 2;
    const hdrBoxW =
      headerFont.widthMode === 'fixed' && headerFont.fixedWidth
        ? Math.min(innerW, headerFont.fixedWidth)
        : innerW;
    parts.push(
      renderUnifiedText({
        boxX: padX,
        boxY: curY,
        boxW: hdrBoxW,
        boxH: hdrH,
        baselineY: curY + effHdr.fontSize,
        text: data.stationName,
        font: headerFont,
        autoSizePx: autoHdrSz,
        background: bg,
        colorMode,
      }).svg
    );
    hitBoxes.push({ fieldKey: 'headerFont', label: 'Station Header Font', x: padX, y: curY, width: hdrBoxW, height: hdrH + 2 });
    const lineY = curY + effHdr.fontSize + 4;
    parts.push(`<line x1="${padX}" y1="${lineY}" x2="${W - padX}" y2="${lineY}" stroke="${ink}" stroke-width="1" shape-rendering="crispEdges"/>`);
    curY = lineY + 3;
  }

  let rowsSource: Array<{ dep: NormalizedDeparture; isPriority: boolean }> = [];
  if (filterMode === 'priority') {
    rowsSource = data.priorityDepartures.map((dep) => ({ dep, isPriority: true }));
  } else if (filterMode === 'other') {
    rowsSource = data.otherDepartures.map((dep) => ({ dep, isPriority: false }));
  } else {
    rowsSource = [
      ...data.priorityDepartures.map((dep) => ({ dep, isPriority: true })),
      ...data.otherDepartures.map((dep) => ({ dep, isPriority: false })),
    ];
  }
  rowsSource = rowsSource.slice(0, maxRows);

  const availH = Math.max(12, H - padY - curY);
  if (rowsSource.length === 0) {
    const emptySz: 10 | 12 = W >= 160 ? 12 : 10;
    parts.push(
      renderUnifiedText({
        boxX: padX,
        boxY: curY,
        boxW: innerW,
        boxH: availH,
        text: lbl.noDepartures,
        font: { ...destinationFont, align: 'center', bold: false },
        autoSizePx: emptySz,
        background: bg,
        colorMode,
      }).svg
    );
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">${parts.join('')}</svg>`,
      hitBoxes,
    };
  }

  const minRowH = 14;
  const customRowLH =
    typeof destinationFont.lineHeight === 'number' || typeof timeFont.lineHeight === 'number'
      ? Math.max(
          typeof destinationFont.lineHeight === 'number' ? destinationFont.lineHeight : 0,
          typeof timeFont.lineHeight === 'number' ? timeFont.lineHeight : 0
        )
      : null;
  const slotCount = customRowLH
    ? Math.max(1, Math.min(maxRows, Math.floor(availH / Math.max(minRowH, customRowLH))))
    : Math.max(1, Math.min(maxRows, Math.floor(availH / minRowH)));
  const visibleRows = rowsSource.slice(0, slotCount);
  const rowH = customRowLH
    ? Math.max(minRowH, customRowLH)
    : Math.max(minRowH, Math.floor(availH / slotCount));
  const pxFont = pickListPixelFont(cfg.fontSize, W, rowH);

  for (let i = 0; i < visibleRows.length; i++) {
    const ry = curY + i * rowH;
    if (i > 0) {
      parts.push(`<line x1="${padX}" y1="${ry}" x2="${W - padX}" y2="${ry}" stroke="${ink}" stroke-width="1" stroke-dasharray="1,3" shape-rendering="crispEdges"/>`);
    }
    const rowOut = renderListRow({
      x: padX,
      y: ry,
      w: innerW,
      h: rowH,
      dep: visibleRows[i].dep,
      colorMode,
      bg,
      delayThreshold,
      showPlatform,
      locale,
      pxFont,
      isPriority: visibleRows[i].isPriority,
      lineFont,
      timeFont,
      delayFont,
      destinationFont,
      platformFont,
    });
    parts.push(rowOut.svg);
    hitBoxes.push(...rowOut.hitBoxes);
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${pxFont === 10 ? PIXEL_FONT_10 : PIXEL_FONT_12}">${parts.join('')}</svg>`,
    hitBoxes,
  };
}

/**
 * Tile 2: Next Departure Focus Card
 */
export function renderNextDepartureTile(
  data: SwissStationboardData,
  rect: TileRenderRect,
  cfg: Record<string, unknown>
): { svg: string; hitBoxes: TextHitBox[] } {
  const { width: W, height: H, colorMode, background: bg } = rect;
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const accent = resolveAccentHex(bg, colorMode);
  const locale = normalizeLocale(cfg.locale);
  const lbl = LABELS[locale];

  const filterMode = cfg.filterMode === 'all' ? 'all' : 'priority';
  const count = Number(cfg.count) === 2 ? 2 : 1;
  const showHeader = cfg.showHeader !== false && H >= 58;
  const showPlatform = cfg.showPlatform !== false;
  const delayThreshold = Math.max(1, Math.round(Number(cfg.delayRowRedMinutes ?? 3)));
  const legacyScale = String(cfg.fontSize ?? 'auto');

  const headerFont = resolveStationFont(cfg, 'headerFont', STATIONBOARD_DEFAULT_FONTS.headerFont);
  const lineFont = resolveStationFont(cfg, 'lineFont', STATIONBOARD_DEFAULT_FONTS.lineFont);
  const timeFont = resolveStationFont(
    cfg,
    'timeFont',
    STATIONBOARD_DEFAULT_FONTS.nextTimeFont,
    legacyScale === 'sm' ? 14 : legacyScale === 'md' ? 18 : legacyScale === 'lg' ? 24 : undefined
  );
  const delayFont = resolveStationFont(cfg, 'delayFont', STATIONBOARD_DEFAULT_FONTS.delayFont);
  const destinationFont = resolveStationFont(cfg, 'destinationFont', STATIONBOARD_DEFAULT_FONTS.destinationFont);
  const platformFont = resolveStationFont(cfg, 'platformFont', STATIONBOARD_DEFAULT_FONTS.platformFont);

  const sourceList =
    filterMode === 'priority' && data.priorityDepartures.length > 0
      ? data.priorityDepartures
      : data.allDepartures;
  const items = sourceList.slice(0, count);

  const padX = W >= 120 ? 5 : 2;
  const padY = H >= 50 ? 3 : 1;
  const innerW = Math.max(12, W - padX * 2);
  const parts: string[] = [`<rect width="${W}" height="${H}" fill="${bgHex}"/>`];
  const hitBoxes: TextHitBox[] = [];

  let curY = padY;
  if (showHeader) {
    const autoHdrSz: 10 | 12 = W >= 220 ? 12 : 10;
    const effHdr = resolveEffectiveFont(headerFont, autoHdrSz, data.stationName);
    const hdrBoxW =
      headerFont.widthMode === 'fixed' && headerFont.fixedWidth
        ? Math.min(innerW, headerFont.fixedWidth)
        : innerW;
    parts.push(
      renderUnifiedText({
        boxX: padX,
        boxY: curY,
        boxW: hdrBoxW,
        boxH: effHdr.fontSize + 2,
        baselineY: curY + effHdr.fontSize,
        text: data.stationName,
        font: headerFont,
        autoSizePx: autoHdrSz,
        background: bg,
        colorMode,
      }).svg
    );
    hitBoxes.push({ fieldKey: 'headerFont', label: 'Station Header Font', x: padX, y: curY, width: hdrBoxW, height: effHdr.fontSize + 4 });
    const ly = curY + effHdr.fontSize + 4;
    parts.push(`<line x1="${padX}" y1="${ly}" x2="${W - padX}" y2="${ly}" stroke="${ink}" stroke-width="1" shape-rendering="crispEdges"/>`);
    curY = ly + 4;
  }

  const availH = Math.max(12, H - padY - curY);
  if (items.length === 0) {
    const sz: 10 | 12 = W >= 140 ? 12 : 10;
    parts.push(
      renderUnifiedText({
        boxX: padX,
        boxY: curY,
        boxW: innerW,
        boxH: availH,
        text: lbl.noDepartures,
        font: { ...destinationFont, align: 'center', bold: false },
        autoSizePx: sz,
        background: bg,
        colorMode,
      }).svg
    );
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">${parts.join('')}</svg>`,
      hitBoxes,
    };
  }

  const slotH = Math.floor(availH / items.length);
  items.forEach((dep, idx) => {
    const sy = curY + idx * slotH;
    if (idx > 0) {
      parts.push(`<line x1="${padX}" y1="${sy}" x2="${W - padX}" y2="${sy}" stroke="${ink}" stroke-width="1" stroke-dasharray="2,2" shape-rendering="crispEdges"/>`);
    }

    const isMajorDelay = dep.cancelled || dep.delayMinutes > delayThreshold;
    const rowColorHex = isMajorDelay ? accent : ink;
    const rowFallback = isMajorDelay ? 'red' : 'auto';
    const delayFallback = dep.delayMinutes > 0 || dep.cancelled ? 'red' : 'auto';
    const delayDisplay = dep.cancelled ? lbl.cancelled : dep.delayText;

    const twoLines = slotH >= 46;
    const autoTimeSize =
      legacyScale === 'lg'
        ? Math.min(28, Math.max(16, Math.round(slotH * 0.44)))
        : legacyScale === 'sm'
          ? 14
          : legacyScale === 'md'
            ? 18
            : Math.min(26, Math.max(14, Math.round(slotH * (twoLines ? 0.42 : 0.62))));

    if (twoLines) {
      const effTime = resolveEffectiveFont(timeFont, autoTimeSize, dep.plannedTime);
      const badgeW =
        lineFont.widthMode === 'fixed' && lineFont.fixedWidth
          ? Math.max(20, Math.min(80, lineFont.fixedWidth))
          : Math.min(48, Math.max(30, Math.round(measureUnifiedTextWidth(dep.line || '?', lineFont, 12) + 10)));
      const badgeH = Math.min(20, Math.max(14, effTime.fontSize));
      const line1MidY = sy + Math.round(slotH * 0.34);
      const badgeY = Math.round(line1MidY - badgeH / 2);

      parts.push(`<rect x="${padX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" fill="${rowColorHex}" shape-rendering="crispEdges"/>`);
      const badgeFontSz: 10 | 12 = badgeH >= 17 ? 12 : 10;
      parts.push(
        renderUnifiedText({
          boxX: padX + 2,
          boxY: badgeY,
          boxW: Math.max(8, badgeW - 4),
          boxH: badgeH,
          text: dep.line || '?',
          font: lineFont,
          autoSizePx: badgeFontSz,
          background: isMajorDelay && colorMode === 'bwr' ? 'red' : bg === 'black' ? 'white' : 'black',
          colorMode,
          fallbackColor: rowColorHex === '#FFFFFF' ? 'black' : 'white',
        }).svg
      );
      hitBoxes.push({ fieldKey: 'lineFont', label: 'Line Badge Font', x: padX, y: badgeY, width: badgeW, height: badgeH });

      const timeX = padX + badgeW + 6;
      const timeActualW = Math.ceil(measureUnifiedTextWidth(dep.plannedTime, timeFont, autoTimeSize));
      const timeBoxW =
        timeFont.widthMode === 'fixed' && timeFont.fixedWidth
          ? Math.min(innerW - badgeW - 6, Math.max(24, timeFont.fixedWidth))
          : timeActualW + 2;
      const timeBaseY = Math.round(line1MidY + effTime.fontSize * 0.35);
      parts.push(
        renderUnifiedText({
          boxX: timeX,
          boxY: badgeY,
          boxW: timeBoxW,
          boxH: effTime.fontSize + 2,
          baselineY: timeBaseY,
          text: dep.plannedTime,
          font: timeFont,
          autoSizePx: autoTimeSize,
          background: bg,
          colorMode,
          fallbackColor: rowFallback,
        }).svg
      );
      hitBoxes.push({
        fieldKey: 'timeFont',
        label: 'Time Font',
        x: timeX,
        y: Math.max(sy, timeBaseY - effTime.fontSize),
        width: timeBoxW,
        height: effTime.fontSize + 4,
      });

      if (delayDisplay) {
        const dx = timeX + timeBoxW + 6;
        const autoDFont: 10 | 12 = effTime.fontSize >= 20 ? 12 : 10;
        const effD = resolveEffectiveFont(delayFont, autoDFont, delayDisplay);
        const dw =
          delayFont.widthMode === 'fixed' && delayFont.fixedWidth
            ? Math.max(18, Math.min(72, delayFont.fixedWidth))
            : Math.ceil(measureUnifiedTextWidth(delayDisplay, delayFont, autoDFont)) + 6;
        if (dx + dw <= W - padX - (showPlatform && dep.platform ? 28 : 0)) {
          const dh = effD.fontSize + 4;
          const dy = Math.round(line1MidY - dh / 2);
          const delayInk = resolveInkHex(delayFont.color === 'auto' ? delayFallback : delayFont.color, bg, colorMode);
          parts.push(`<rect x="${dx}" y="${dy}" width="${dw}" height="${dh}" fill="${bgHex}" stroke="${delayInk}" stroke-width="1" shape-rendering="crispEdges"/>`);
          parts.push(
            renderUnifiedText({
              boxX: dx + 1,
              boxY: dy,
              boxW: Math.max(8, dw - 2),
              boxH: dh,
              text: delayDisplay,
              font: delayFont,
              autoSizePx: autoDFont,
              background: bg,
              colorMode,
              fallbackColor: delayFallback,
            }).svg
          );
          hitBoxes.push({ fieldKey: 'delayFont', label: 'Delay Text Font', x: dx, y: dy, width: dw, height: dh });
        }
      }

      if (showPlatform && dep.platform) {
        const pStr = W >= 180 ? `${lbl.platformPrefix} ${dep.platform}` : dep.platform;
        const autoPFont: 10 | 12 = effTime.fontSize >= 20 ? 12 : 10;
        const effP = resolveEffectiveFont(platformFont, autoPFont, pStr);
        const pBoxW =
          platformFont.widthMode === 'fixed' && platformFont.fixedWidth
            ? Math.min(Math.floor(innerW * 0.4), Math.max(16, platformFont.fixedWidth))
            : Math.min(Math.floor(innerW * 0.4), Math.ceil(measureUnifiedTextWidth(pStr, platformFont, autoPFont)) + 6);
        const pBoxX = W - padX - pBoxW;
        parts.push(
          renderUnifiedText({
            boxX: pBoxX,
            boxY: Math.round(line1MidY - effP.fontSize / 2),
            boxW: pBoxW,
            boxH: effP.fontSize + 2,
            baselineY: Math.round(line1MidY + effP.fontSize * 0.35),
            text: pStr,
            font: platformFont,
            autoSizePx: autoPFont,
            background: bg,
            colorMode,
            fallbackColor: dep.platformChanged ? 'red' : rowFallback,
          }).svg
        );
        hitBoxes.push({
          fieldKey: 'platformFont',
          label: 'Platform Font',
          x: pBoxX,
          y: Math.round(line1MidY - effP.fontSize / 2),
          width: pBoxW,
          height: effP.fontSize + 4,
        });
      }

      // Line 2: Destination
      const line2MidY = sy + Math.round(slotH * 0.76);
      const autoDestFont: 10 | 12 | 16 = slotH >= 64 && W >= 180 ? 16 : W >= 130 ? 12 : 10;
      const effDest = resolveEffectiveFont(destinationFont, autoDestFont, dep.destination || '—');
      const destBoxW =
        destinationFont.widthMode === 'fixed' && destinationFont.fixedWidth
          ? Math.min(innerW, Math.max(20, destinationFont.fixedWidth))
          : innerW;
      parts.push(
        renderUnifiedText({
          boxX: padX,
          boxY: Math.round(line2MidY - effDest.fontSize / 2),
          boxW: destBoxW,
          boxH: effDest.fontSize + 2,
          baselineY: Math.round(line2MidY + effDest.fontSize * 0.35),
          text: dep.destination || '—',
          font: destinationFont,
          autoSizePx: autoDestFont,
          background: bg,
          colorMode,
          fallbackColor: rowFallback,
        }).svg
      );
      hitBoxes.push({
        fieldKey: 'destinationFont',
        label: 'Destination Font',
        x: padX,
        y: Math.round(line2MidY - effDest.fontSize / 2),
        width: destBoxW,
        height: effDest.fontSize + 4,
      });
    } else {
      const rowOut = renderListRow({
        x: padX,
        y: sy,
        w: innerW,
        h: slotH,
        dep,
        colorMode,
        bg,
        delayThreshold,
        showPlatform,
        locale,
        pxFont: pickListPixelFont(legacyScale === 'sm' ? '10' : legacyScale === 'lg' ? '16' : 'auto', W, slotH),
        isPriority: dep.priorityRuleIndex >= 0,
        lineFont,
        timeFont,
        delayFont,
        destinationFont,
        platformFont,
      });
      parts.push(rowOut.svg);
      hitBoxes.push(...rowOut.hitBoxes);
    }
  });

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">${parts.join('')}</svg>`,
    hitBoxes,
  };
}
