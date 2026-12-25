import type { ColorVariant, FontConfig, TextAlignOption, TextHitBox, TileBgColor } from '../../../shared/types.js';
import { normalizeFontConfig, normalizeIconSize } from '../../../shared/fonts.js';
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
  resolveLineHeightPx,
  type TileRenderRect,
} from '../sdk.js';
import type { SwissWeatherData } from './api.js';
import { renderWeatherIcon } from './icons.js';
import {
  formatDayName,
  normalizeLocale,
  type WeatherLocale,
} from './localize.js';
import type { PixelIconSize } from './pixel-icons.js';

export const WEATHER_DEFAULT_FONTS = {
  currentLocation: {
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  currentTemp: {
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  currentMinMax: {
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'right',
    widthMode: 'auto',
  } satisfies FontConfig,
  currentRain: {
    size: 'auto',
    color: 'red',
    bold: true,
    align: 'right',
    widthMode: 'auto',
  } satisfies FontConfig,
  currentWarning: {
    size: 'auto',
    color: 'red',
    bold: true,
    align: 'right',
    widthMode: 'auto',
  } satisfies FontConfig,
  upcomingDay: {
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  upcomingRain: {
    size: 'auto',
    color: 'red',
    bold: false,
    align: 'right',
    widthMode: 'auto',
  } satisfies FontConfig,
  upcomingTemp: {
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'right',
    widthMode: 'auto',
  } satisfies FontConfig,
  horizDay: {
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
  horizTemp: {
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
  horizRain: {
    size: 'auto',
    color: 'red',
    bold: true,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
  chartTempAxis: {
    size: 'auto',
    color: 'red',
    bold: false,
    align: 'right',
    widthMode: 'auto',
  } satisfies FontConfig,
  chartRainAxis: {
    size: 'auto',
    color: 'auto',
    bold: false,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  chartTimeAxis: {
    size: 'auto',
    color: 'auto',
    bold: false,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
};

function rainDropletSize(fontSize: number): number {
  return Math.max(10, Math.round(fontSize * 0.9));
}

function warningIconSize(fontSize: number): number {
  return Math.max(10, Math.round(fontSize * 0.92));
}

function renderDropletIcon(x: number, y: number, size: number, fill: string): string {
  return `<svg x="${Math.round(x)}" y="${Math.round(y)}" width="${size}" height="${size}" viewBox="0 0 16 16"><path fill="${fill}" d="M8 1.2C8 1.2 3.2 6.8 3.2 10.2C3.2 12.85 5.35 15 8 15C10.65 15 12.8 12.85 12.8 10.2C12.8 6.8 8 1.2 8 1.2Z"/></svg>`;
}

function renderWarningIcon(x: number, y: number, size: number, fill: string, innerFill: string): string {
  return (
    `<svg x="${Math.round(x)}" y="${Math.round(y)}" width="${size}" height="${size}" viewBox="0 0 16 16">` +
    `<path fill="${fill}" d="M8 1.4L15 14.2H1L8 1.4Z"/>` +
    `<rect x="7.15" y="5.6" width="1.7" height="4.8" fill="${innerFill}" shape-rendering="crispEdges"/>` +
    `<rect x="7.15" y="11.4" width="1.7" height="1.7" fill="${innerFill}" shape-rendering="crispEdges"/>` +
    `</svg>`
  );
}

function alignBlockX(areaX: number, areaW: number, blockW: number, align: TextAlignOption): number {
  if (align === 'center') {
    return Math.round(areaX + Math.max(0, (areaW - blockW) / 2));
  }
  if (align === 'right') {
    return Math.round(areaX + Math.max(0, areaW - blockW));
  }
  return Math.round(areaX);
}

function layoutInlineMetaPair(
  areaX: number,
  areaW: number,
  rainW: number,
  rainAlign: TextAlignOption,
  warnW: number,
  warnAlign: TextAlignOption,
  gap = 8
): { rainX: number; warnX: number } {
  if (rainAlign === warnAlign) {
    if (rainAlign === 'left') {
      const rainX = Math.round(areaX);
      return { rainX, warnX: rainX + rainW + gap };
    }
    if (rainAlign === 'center') {
      const start = Math.round(areaX + Math.max(0, (areaW - (rainW + gap + warnW)) / 2));
      return { rainX: start, warnX: start + rainW + gap };
    }
    const warnX = Math.round(areaX + Math.max(0, areaW - warnW));
    return { rainX: Math.max(Math.round(areaX), warnX - gap - rainW), warnX };
  }

  if (rainAlign === 'left' && warnAlign === 'right') {
    return {
      rainX: Math.round(areaX),
      warnX: Math.round(areaX + Math.max(0, areaW - warnW)),
    };
  }
  if (rainAlign === 'right' && warnAlign === 'left') {
    return {
      rainX: Math.round(areaX + Math.max(0, areaW - rainW)),
      warnX: Math.round(areaX),
    };
  }
  if (rainAlign === 'left' && warnAlign === 'center') {
    const rainX = Math.round(areaX);
    const warnX = Math.min(
      Math.round(areaX + areaW - warnW),
      Math.max(rainX + rainW + gap, Math.round(areaX + (areaW - warnW) / 2))
    );
    return { rainX, warnX };
  }
  if (rainAlign === 'center' && warnAlign === 'right') {
    const warnX = Math.round(areaX + areaW - warnW);
    const rainX = Math.max(
      Math.round(areaX),
      Math.min(warnX - gap - rainW, Math.round(areaX + (areaW - rainW) / 2))
    );
    return { rainX, warnX };
  }
  if (rainAlign === 'center' && warnAlign === 'left') {
    const warnX = Math.round(areaX);
    const rainX = Math.min(
      Math.round(areaX + areaW - rainW),
      Math.max(warnX + warnW + gap, Math.round(areaX + (areaW - rainW) / 2))
    );
    return { rainX, warnX };
  }
  // rainAlign === 'right' && warnAlign === 'center'
  const rainX = Math.round(areaX + areaW - rainW);
  const warnX = Math.max(
    Math.round(areaX),
    Math.min(rainX - gap - warnW, Math.round(areaX + (areaW - warnW) / 2))
  );
  return { rainX, warnX };
}

function renderRainCell(opts: {
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  centerY: number;
  rainStr: string;
  rainFont: FontConfig;
  autoSizePx?: number;
  bg: TileBgColor;
  colorMode: ColorVariant;
}): string {
  const autoSz = opts.autoSizePx ?? 10;
  const effRain = resolveEffectiveFont(opts.rainFont, autoSz, opts.rainStr);
  const rainColorHex = resolveInkHex(
    opts.rainFont.color === 'auto' ? 'red' : opts.rainFont.color,
    opts.bg,
    opts.colorMode
  );
  const dropSz = rainDropletSize(effRain.fontSize);
  const rainTextW = measureUnifiedTextWidth(opts.rainStr, opts.rainFont, autoSz);
  const showDrop = opts.boxW >= rainTextW + dropSz + 2;
  const textBoxX = showDrop ? opts.boxX + dropSz + 2 : opts.boxX;
  const textBoxW = Math.max(8, opts.boxW - (showDrop ? dropSz + 2 : 0));
  let out = '';
  if (showDrop) {
    const dropX =
      opts.rainFont.align === 'left'
        ? opts.boxX
        : opts.rainFont.align === 'center'
          ? Math.round(opts.boxX + Math.max(0, (opts.boxW - rainTextW - dropSz - 2) / 2))
          : Math.round(opts.boxX + opts.boxW - rainTextW - dropSz - 2);
    const dropY = Math.round(opts.centerY - dropSz / 2);
    out += renderDropletIcon(dropX, dropY, dropSz, rainColorHex);
  }
  out += renderUnifiedText({
    boxX: textBoxX,
    boxY: opts.boxY,
    boxW: textBoxW,
    boxH: opts.boxH,
    baselineY: Math.round(opts.centerY + effRain.fontSize * 0.36),
    text: opts.rainStr,
    font: opts.rainFont,
    autoSizePx: autoSz,
    background: opts.bg,
    colorMode: opts.colorMode,
    fallbackColor: 'red',
  }).svg;
  return out;
}

function renderIconWithTextRow(opts: {
  x: number;
  centerY: number;
  maxW: number;
  iconSz: number;
  iconGap?: number;
  renderIcon: (ix: number, iy: number, sz: number) => string;
  text: string;
  font: FontConfig;
  autoSizePx: number;
  background: TileBgColor;
  colorMode: ColorVariant;
  fallbackColor?: string;
}): string {
  const gap = opts.iconGap ?? 3;
  const eff = resolveEffectiveFont(opts.font, opts.autoSizePx, opts.text);
  const iconY = Math.round(opts.centerY - opts.iconSz / 2);
  const textX = Math.round(opts.x + opts.iconSz + gap);
  const textW = Math.max(8, Math.round(opts.maxW - opts.iconSz - gap));
  const baselineY = Math.round(opts.centerY + eff.fontSize * 0.36);
  const textSvg = renderUnifiedText({
    boxX: textX,
    boxY: Math.round(opts.centerY - eff.fontSize / 2),
    boxW: textW,
    boxH: eff.fontSize + 2,
    baselineY,
    text: opts.text,
    font: { ...opts.font, align: 'left' },
    autoSizePx: opts.autoSizePx,
    background: opts.background,
    colorMode: opts.colorMode,
    fallbackColor: opts.fallbackColor,
  }).svg;
  return `${opts.renderIcon(opts.x, iconY, opts.iconSz)}${textSvg}`;
}

function fitFontSize(text: string, maxWidthPx: number, font: FontConfig, candidates: number[]): number {
  if (font.size !== 'auto') return font.size;
  for (const sz of candidates) {
    if (measureUnifiedTextWidth(text, { ...font, size: sz }, sz) <= maxWidthPx) return sz;
  }
  return candidates[candidates.length - 1];
}

function resolveFont(
  cfg: Record<string, unknown>,
  key: string,
  defaults: FontConfig,
  legacyScaleSize?: number
): FontConfig {
  const raw = cfg[key];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return normalizeFontConfig(raw, defaults);
  }
  const patch: Partial<FontConfig> = {};
  if (legacyScaleSize !== undefined && cfg.fontSize !== undefined && cfg.fontSize !== 'auto') {
    patch.size = legacyScaleSize;
  }
  return normalizeFontConfig(patch, defaults);
}

function pickIconSizeFit(maxSize: number): 16 | 24 | 32 | 48 | 64 {
  if (maxSize >= 64) return 64;
  if (maxSize >= 48) return 48;
  if (maxSize >= 32) return 32;
  if (maxSize >= 24) return 24;
  return 16;
}

function makeRangeInnerSvg(minStr: string, maxStr: string, inkHex: string, accentHex: string, fontColor: FontConfig['color']): string {
  if (fontColor === 'auto') {
    return `${escapeXml(minStr)}<tspan fill="${inkHex}">/</tspan><tspan fill="${accentHex}">${escapeXml(maxStr)}</tspan>`;
  }
  return `${escapeXml(minStr)}/${escapeXml(maxStr)}`;
}

/**
 * Tile 1: Current & Today Weather Card
 */
export function renderCurrentTodayTile(
  data: SwissWeatherData,
  rect: TileRenderRect,
  cfg: Record<string, unknown>
): { svg: string; hitBoxes: TextHitBox[] } {
  const { width: W, height: H, colorMode, background: bg } = rect;
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const accent = resolveAccentHex(bg, colorMode);
  const locale: WeatherLocale = normalizeLocale(String(cfg.locale ?? 'zh-CN'));

  const showCurrentTemp = Boolean(cfg.showCurrentTemp);
  const showMinMax = cfg.showMinMax !== false;
  const showPrecipitation = cfg.showPrecipitation !== false;
  const showWarning = cfg.showWarning !== false;
  const showIcon = cfg.showIcon !== false;
  const iconAlign: 'left' | 'center' | 'right' =
    cfg.iconAlign === 'center' || cfg.iconAlign === 'right' ? cfg.iconAlign : 'left';
  const locationLabel = typeof cfg.locationLabel === 'string' ? cfg.locationLabel.trim() : '';
  const legacyScale = String(cfg.fontSize ?? 'auto');

  const cw = data.currentWeather;
  const today = data.forecast[0];
  const todayIcon = today?.iconDay ?? cw.icon;
  const minStr = today ? `${Math.round(today.temperatureMin)}°` : '--';
  const maxStr = today ? `${Math.round(today.temperatureMax)}°` : '--';
  const currStr = `${cw.temperature.toFixed(1)}°`;
  const rangeStr = `${minStr}/${maxStr}`;
  const precip = today?.precipitation ? Math.round(today.precipitation * 10) / 10 : 0;
  const warnText = showWarning && data.warnings.length > 0 ? `×${data.warnings.length}` : '';

  const padX = W >= 140 ? 6 : 2;
  const padY = H >= 90 ? 4 : 2;
  const innerW = Math.max(8, W - padX * 2);
  const innerH = Math.max(8, H - padY * 2);

  const pxSize: 10 | 12 | 16 =
    legacyScale === 'sm' ? 10 : legacyScale === 'md' ? 12 : legacyScale === 'lg' ? 16 : innerW >= 240 && innerH >= 140 ? 16 : innerW >= 140 && innerH >= 85 ? 12 : 10;

  const locFont = resolveFont(cfg, 'locationFont', WEATHER_DEFAULT_FONTS.currentLocation, legacyScale === 'sm' ? 10 : legacyScale === 'lg' ? 16 : 12);
  const currFont = resolveFont(cfg, 'currentTempFont', WEATHER_DEFAULT_FONTS.currentTemp, legacyScale === 'sm' ? 16 : legacyScale === 'lg' ? 28 : undefined);
  const rangeFont = resolveFont(cfg, 'minMaxFont', WEATHER_DEFAULT_FONTS.currentMinMax, legacyScale === 'sm' ? 14 : legacyScale === 'lg' ? 22 : undefined);
  const rainFont = resolveFont(cfg, 'rainFont', WEATHER_DEFAULT_FONTS.currentRain, legacyScale === 'sm' ? 10 : legacyScale === 'lg' ? 14 : undefined);
  const rawWarnFont = resolveFont(cfg, 'warningFont', WEATHER_DEFAULT_FONTS.currentWarning);
  const safeWarnFont: FontConfig = bg === 'white' && rawWarnFont.color === 'white' ? { ...rawWarnFont, color: 'red' } : rawWarnFont;
  const reqIconSize = normalizeIconSize(cfg.iconSize, 'auto', 12, 112);

  const hitBoxes: TextHitBox[] = [];
  const parts: string[] = [`<rect width="${W}" height="${H}" fill="${bgHex}"/>`];
  let topY = padY;

  if (locationLabel && innerH >= 52) {
    const autoHdrSz = pxSize === 10 ? 10 : 12;
    const effLoc = resolveEffectiveFont(locFont, autoHdrSz, locationLabel);
    const hdrH = effLoc.fontSize + 2;
    const locBoxW = locFont.widthMode === 'fixed' && locFont.fixedWidth ? Math.min(innerW, locFont.fixedWidth) : innerW;
    const locBoxX = alignBlockX(padX, innerW, locBoxW, locFont.align);
    parts.push(
      renderUnifiedText({
        boxX: locBoxX,
        boxY: topY,
        boxW: locBoxW,
        boxH: hdrH,
        baselineY: topY + effLoc.fontSize,
        text: locationLabel,
        font: locFont,
        autoSizePx: autoHdrSz,
        background: bg,
        colorMode,
      }).svg
    );
    hitBoxes.push({
      fieldKey: 'locationFont',
      label: 'Location Header Font',
      x: locBoxX,
      y: topY,
      width: locBoxW,
      height: hdrH + 2,
    });
    topY += effLoc.fontSize + 5;
  }

  const bodyH = Math.max(12, H - padY - topY);
  const layoutMode =
    cfg.layoutMode === 'horizontal' ||
    cfg.layoutMode === 'horizontal-stacked' ||
    cfg.layoutMode === 'vertical'
      ? cfg.layoutMode
      : 'auto';
  const isStackedRows = layoutMode === 'horizontal-stacked';
  const isWideAspect =
    layoutMode === 'horizontal' || isStackedRows
      ? true
      : layoutMode === 'vertical'
        ? false
        : innerW >= bodyH * 1.45 && innerW >= 120;

  if (isWideAspect) {
    const hasCurr = showCurrentTemp;
    const hasMinMax = showMinMax;
    const hasRain = showPrecipitation && precip > 0;
    const hasWarn = Boolean(warnText);
    const hasAnyRight = hasMinMax || hasRain || hasWarn;

    const pickWideAutoIconSize = (): number => {
      if (legacyScale === 'lg') return pickIconSizeFit(Math.min(bodyH - 4, Math.floor(innerW * 0.30), 64));
      if (legacyScale === 'sm') return pickIconSizeFit(Math.min(bodyH - 4, Math.floor(innerW * 0.28), 32));
      if (bodyH >= 96 && innerW >= 320) {
        const cap = Math.min(bodyH - 6, Math.floor(innerW * 0.30));
        for (const s of [112, 96, 80, 64]) {
          if (s <= cap) return s;
        }
        return 64;
      }
      if (bodyH >= 56 && !hasCurr && !hasMinMax) {
        return pickIconSizeFit(Math.min(64, bodyH - 2, Math.floor(innerW * 0.48)));
      }
      return pickIconSizeFit(Math.min(bodyH - 4, Math.floor(innerW * 0.34)));
    };
    const autoIconSize = pickWideAutoIconSize();
    const iconSize = showIcon
      ? reqIconSize === 'auto'
        ? autoIconSize
        : reqIconSize
      : 0;
    const iconY = Math.round(topY + Math.max(0, (bodyH - iconSize) / 2));

    let contentLeftX = padX;
    let contentRightX = W - padX;
    if (showIcon) {
      let iconX = padX;
      if (!hasCurr && !hasAnyRight) {
        iconX =
          iconAlign === 'center'
            ? padX + Math.round((innerW - iconSize) / 2)
            : iconAlign === 'right'
              ? W - padX - iconSize
              : padX;
      } else if (iconAlign === 'right') {
        iconX = W - padX - iconSize;
        contentRightX = iconX - 8;
      } else {
        iconX = padX;
        contentLeftX = padX + iconSize + 8;
      }
      parts.push(renderWeatherIcon(todayIcon, iconX, iconY, iconSize, colorMode));
      hitBoxes.push({
        fieldKey: 'iconSize',
        label: 'Weather Icon Size',
        kind: 'icon',
        x: iconX,
        y: iconY,
        width: iconSize,
        height: iconSize,
      });
    }

    const contentAvailW = Math.max(24, contentRightX - contentLeftX);

    if (isStackedRows) {
      const hasMeta = hasRain || hasWarn;
      const activeRowCount = (hasCurr ? 1 : 0) + (hasMinMax ? 1 : 0) + (hasMeta ? 1 : 0);
      const stackedMetaAutoPx =
        legacyScale === 'lg'
          ? 16
          : legacyScale === 'sm'
            ? 10
            : activeRowCount >= 3
              ? bodyH >= 180 && contentAvailW >= 200
                ? 24
                : bodyH >= 135 && contentAvailW >= 160
                  ? 18
                  : bodyH >= 100 && contentAvailW >= 120
                    ? 16
                    : bodyH >= 74
                      ? 12
                      : 10
              : bodyH >= 110 && innerW >= 320
                ? 24
                : bodyH >= 84 && innerW >= 240
                  ? 18
                  : bodyH >= 56 && innerW >= 120
                    ? 12
                    : 10;

      const rainTxt = `${precip}mm`;
      const effRain = resolveEffectiveFont(rainFont, stackedMetaAutoPx, rainTxt);
      const rainTextW = hasRain ? measureUnifiedTextWidth(rainTxt, rainFont, stackedMetaAutoPx) : 0;
      const rainDropSz = rainDropletSize(effRain.fontSize);
      const rainBlockW = hasRain ? rainDropSz + 3 + Math.ceil(rainTextW) + 1 : 0;

      const effWarn = resolveEffectiveFont(safeWarnFont, stackedMetaAutoPx, warnText || '×1');
      const warnTextW = hasWarn ? measureUnifiedTextWidth(warnText, safeWarnFont, stackedMetaAutoPx) : 0;
      const warnTriSz = warningIconSize(effWarn.fontSize);
      const warnBlockW = hasWarn ? warnTriSz + 3 + Math.ceil(warnTextW) + 1 : 0;

      const canInlineRainAndAlert = hasRain && hasWarn && rainBlockW + 8 + warnBlockW <= contentAvailW;
      const rainRowH = hasRain ? Math.max(rainDropSz, effRain.fontSize) + 2 : 0;
      const warnRowH = hasWarn ? Math.max(warnTriSz, effWarn.fontSize) + 2 : 0;
      const metaRowH = canInlineRainAndAlert
        ? Math.max(rainRowH, warnRowH)
        : rainRowH + warnRowH + (hasRain && hasWarn ? 4 : 0);

      const numGaps = Math.max(0, activeRowCount - 1);
      const baseGap = bodyH >= 100 ? 4 : 2;
      const availTempH = Math.max(12, bodyH - metaRowH - numGaps * baseGap);
      const allTempCands = [64, 56, 48, 40, 36, 32, 28, 24, 20, 16, 12];

      let cf = 0;
      let currBoxW = 0;
      let currRowH = 0;
      if (hasCurr) {
        currBoxW =
          currFont.widthMode === 'fixed' && currFont.fixedWidth
            ? Math.min(contentAvailW, currFont.fixedWidth)
            : contentAvailW;
        const currCapH = hasMinMax
          ? Math.max(12, Math.floor(availTempH * 0.54))
          : Math.max(12, Math.floor(availTempH * (hasMeta ? 0.85 : 0.78)));
        const baseCands =
          legacyScale === 'lg'
            ? [34, 28, 22, 16]
            : legacyScale === 'sm'
              ? [20, 16, 14, 12]
              : allTempCands;
        const filtered = baseCands.filter((c) => c <= currCapH);
        cf = fitFontSize(currStr, currBoxW, currFont, filtered.length ? filtered : [12]);
        currRowH = resolveLineHeightPx(currFont, cf);
      }

      let rf = 0;
      let rangeBoxW = 0;
      let rangeRowH = 0;
      if (hasMinMax) {
        rangeBoxW =
          rangeFont.widthMode === 'fixed' && rangeFont.fixedWidth
            ? Math.min(contentAvailW, rangeFont.fixedWidth)
            : contentAvailW;
        const rangeCapH = hasCurr
          ? Math.max(12, availTempH - currRowH)
          : Math.max(12, Math.floor(availTempH * (hasMeta ? 0.85 : 0.78)));
        const baseCands =
          legacyScale === 'lg'
            ? [28, 24, 20, 16]
            : legacyScale === 'sm'
              ? [18, 15, 13, 11]
              : allTempCands;
        const filtered = baseCands.filter((c) => c <= rangeCapH);
        rf = fitFontSize(rangeStr, rangeBoxW, rangeFont, filtered.length ? filtered : [12]);
        rangeRowH = resolveLineHeightPx(rangeFont, rf);
      }

      const contentOnlyH = currRowH + rangeRowH + metaRowH;
      const rowGap =
        numGaps > 0 ? Math.max(0, Math.min(baseGap, Math.floor((bodyH - contentOnlyH) / numGaps))) : 0;
      const totalStackH = contentOnlyH + numGaps * rowGap;
      let curY = topY + Math.max(0, Math.round((bodyH - totalStackH) / 2));

      if (hasCurr && curY < H - padY) {
        const boxX = alignBlockX(contentLeftX, contentAvailW, currBoxW, currFont.align);
        const baselineY = Math.round(curY + (currRowH - cf) / 2 + cf * 0.86);
        parts.push(
          renderUnifiedText({
            boxX,
            boxY: curY,
            boxW: currBoxW,
            boxH: currRowH,
            baselineY,
            text: currStr,
            font: currFont,
            autoSizePx: cf,
            background: bg,
            colorMode,
          }).svg
        );
        hitBoxes.push({
          fieldKey: 'currentTempFont',
          label: 'Current Temp Font',
          x: boxX,
          y: curY,
          width: currBoxW,
          height: currRowH,
        });
        curY += currRowH + rowGap;
      }

      if (hasMinMax && curY < H - padY) {
        const boxX = alignBlockX(contentLeftX, contentAvailW, rangeBoxW, rangeFont.align);
        const baselineY = Math.round(curY + (rangeRowH - rf) / 2 + rf * 0.86);
        const rangeInk = resolveInkHex(rangeFont.color, bg, colorMode);
        const rawInner = makeRangeInnerSvg(minStr, maxStr, rangeInk, accent, rangeFont.color);
        parts.push(
          renderUnifiedText({
            boxX,
            boxY: curY,
            boxW: rangeBoxW,
            boxH: rangeRowH,
            baselineY,
            text: rangeStr,
            rawSvgInner: rawInner,
            font: rangeFont,
            autoSizePx: rf,
            background: bg,
            colorMode,
          }).svg
        );
        hitBoxes.push({
          fieldKey: 'minMaxFont',
          label: 'Today Range Font',
          x: boxX,
          y: curY,
          width: rangeBoxW,
          height: rangeRowH,
        });
        curY += rangeRowH + rowGap;
      }

      if (hasMeta && curY < H - padY) {
        const rainColorHex = resolveInkHex(rainFont.color === 'auto' ? 'red' : rainFont.color, bg, colorMode);
        const warnColorHex = resolveInkHex(safeWarnFont.color === 'auto' ? 'red' : safeWarnFont.color, bg, colorMode);

        if (canInlineRainAndAlert) {
          const rowCenterY = curY + Math.round(metaRowH / 2);
          const { rainX: rainAreaX, warnX: warnAreaX } = layoutInlineMetaPair(
            contentLeftX,
            contentAvailW,
            rainBlockW,
            rainFont.align,
            warnBlockW,
            safeWarnFont.align,
            8
          );

          parts.push(
            renderIconWithTextRow({
              x: rainAreaX,
              centerY: rowCenterY,
              maxW: rainBlockW,
              iconSz: rainDropSz,
              renderIcon: (ix, iy, sz) => renderDropletIcon(ix, iy, sz, rainColorHex),
              text: rainTxt,
              font: rainFont,
              autoSizePx: stackedMetaAutoPx,
              background: bg,
              colorMode,
              fallbackColor: 'red',
            })
          );
          hitBoxes.push({
            fieldKey: 'rainFont',
            label: 'Rain Text Font',
            x: rainAreaX,
            y: curY,
            width: rainBlockW,
            height: metaRowH,
          });

          parts.push(
            renderIconWithTextRow({
              x: warnAreaX,
              centerY: rowCenterY,
              maxW: warnBlockW,
              iconSz: warnTriSz,
              renderIcon: (ix, iy, sz) => renderWarningIcon(ix, iy, sz, warnColorHex, bgHex),
              text: warnText,
              font: safeWarnFont,
              autoSizePx: stackedMetaAutoPx,
              background: bg,
              colorMode,
              fallbackColor: 'red',
            })
          );
          hitBoxes.push({
            fieldKey: 'warningFont',
            label: 'Weather Alert Font',
            x: warnAreaX,
            y: curY,
            width: warnBlockW,
            height: metaRowH,
          });
        } else {
          if (hasRain && curY < H - padY) {
            const drawRainW = Math.min(contentAvailW, rainBlockW);
            const rainAreaX = alignBlockX(contentLeftX, contentAvailW, drawRainW, rainFont.align);
            const rowCenterY = curY + Math.round(rainRowH / 2);
            parts.push(
              renderIconWithTextRow({
                x: rainAreaX,
                centerY: rowCenterY,
                maxW: drawRainW,
                iconSz: rainDropSz,
                renderIcon: (ix, iy, sz) => renderDropletIcon(ix, iy, sz, rainColorHex),
                text: rainTxt,
                font: rainFont,
                autoSizePx: stackedMetaAutoPx,
                background: bg,
                colorMode,
                fallbackColor: 'red',
              })
            );
            hitBoxes.push({
              fieldKey: 'rainFont',
              label: 'Rain Text Font',
              x: rainAreaX,
              y: curY,
              width: drawRainW,
              height: rainRowH,
            });
            curY += rainRowH + 4;
          }

          if (hasWarn && curY < H - padY) {
            const drawWarnW = Math.min(contentAvailW, warnBlockW);
            const warnAreaX = alignBlockX(contentLeftX, contentAvailW, drawWarnW, safeWarnFont.align);
            const rowCenterY = curY + Math.round(warnRowH / 2);
            parts.push(
              renderIconWithTextRow({
                x: warnAreaX,
                centerY: rowCenterY,
                maxW: drawWarnW,
                iconSz: warnTriSz,
                renderIcon: (ix, iy, sz) => renderWarningIcon(ix, iy, sz, warnColorHex, bgHex),
                text: warnText,
                font: safeWarnFont,
                autoSizePx: stackedMetaAutoPx,
                background: bg,
                colorMode,
                fallbackColor: 'red',
              })
            );
            hitBoxes.push({
              fieldKey: 'warningFont',
              label: 'Weather Alert Font',
              x: warnAreaX,
              y: curY,
              width: drawWarnW,
              height: warnRowH,
            });
          }
        }
      }
    } else {
      const metaAutoPx =
      legacyScale === 'lg'
        ? 16
        : legacyScale === 'sm'
          ? 10
          : bodyH >= 110 && innerW >= 320
            ? 28
            : bodyH >= 84 && innerW >= 240
              ? 20
              : bodyH >= 56 && innerW >= 180 && !hasMinMax
                ? 20
                : bodyH >= 56 && innerW >= 120
                  ? 12
                  : 10;

    const rainTxt = `${precip}mm`;
    const effRain = resolveEffectiveFont(rainFont, metaAutoPx, rainTxt);
    const rainTextW = hasRain ? measureUnifiedTextWidth(rainTxt, rainFont, metaAutoPx) : 0;
    const rainDropSz = rainDropletSize(effRain.fontSize);
    const rainBlockW = hasRain ? rainDropSz + 3 + Math.ceil(rainTextW) + 1 : 0;

    const effWarn = resolveEffectiveFont(safeWarnFont, metaAutoPx, warnText || '×1');
    const warnTextW = hasWarn ? measureUnifiedTextWidth(warnText, safeWarnFont, metaAutoPx) : 0;
    const warnTriSz = warningIconSize(effWarn.fontSize);
    const warnBlockW = hasWarn ? warnTriSz + 3 + Math.ceil(warnTextW) + 1 : 0;

    const inlineMetaW = hasRain && hasWarn ? rainBlockW + 8 + warnBlockW : Math.max(rainBlockW, warnBlockW);

    const baseCurrCands = (legacyScale === 'lg' ? [34, 28, 22, 16] : legacyScale === 'sm' ? [20, 16, 14, 12] : [64, 56, 48, 40, 36, 32, 28, 24, 20, 16, 12])
      .filter((c) => c <= bodyH * 0.78 || c === 12);
    const currCands = baseCurrCands.length ? baseCurrCands : [16];
    const allRangeCands = [64, 56, 48, 40, 36, 32, 28, 24, 20, 16, 12];
    const rangeCapH =
      !hasRain && !hasWarn && !hasCurr
        ? Math.max(12, Math.floor(bodyH * 0.78))
        : Math.max(12, Math.floor(bodyH * 0.56));
    const autoRangeCands = allRangeCands.filter((c) => c <= rangeCapH);
    const rangeCands =
      legacyScale === 'lg'
        ? [28, 24, 20, 16]
        : legacyScale === 'sm'
          ? [18, 15, 13, 11]
          : autoRangeCands.length > 0
            ? autoRangeCands
            : [12];

    let midColW = 0;
    let rightBoxW = 0;
    if (hasCurr && !hasAnyRight) {
      midColW = contentAvailW;
    } else if (!hasCurr && hasAnyRight) {
      rightBoxW = contentAvailW;
    } else if (hasCurr && hasAnyRight) {
      const colSep = 6;
      const availCols = Math.max(24, contentAvailW - colSep);

      const currMeasureSz = currFont.size === 'auto' ? currCands[0] : currFont.size;
      const currDesiredRaw = Math.ceil(measureUnifiedTextWidth(currStr, { ...currFont, size: currMeasureSz }, currMeasureSz)) + 2;
      const currDesiredW =
        currFont.widthMode === 'fixed' && currFont.fixedWidth
          ? Math.min(availCols - 24, currFont.fixedWidth)
          : currDesiredRaw;

      const rangeMeasureSz = rangeFont.size === 'auto' ? rangeCands[0] : rangeFont.size;
      const rangeDesiredRaw = hasMinMax
        ? Math.ceil(measureUnifiedTextWidth(rangeStr, { ...rangeFont, size: rangeMeasureSz }, rangeMeasureSz)) + 2
        : 0;
      const rightDesiredW = Math.max(
        rangeFont.widthMode === 'fixed' && rangeFont.fixedWidth
          ? Math.min(availCols - 24, rangeFont.fixedWidth)
          : rangeDesiredRaw,
        inlineMetaW
      );

      if (currDesiredW + rightDesiredW <= availCols) {
        midColW = currDesiredW;
        rightBoxW = availCols - midColW;
      } else if (currFont.size !== 'auto' && rangeFont.size === 'auto') {
        midColW = Math.min(currDesiredW, Math.max(Math.round(availCols * 0.75), availCols - Math.max(40, inlineMetaW)));
        rightBoxW = Math.max(24, availCols - midColW);
      } else if (rangeFont.size !== 'auto' && currFont.size === 'auto') {
        rightBoxW = Math.min(rightDesiredW, Math.round(availCols * 0.75));
        midColW = Math.max(24, availCols - rightBoxW);
      } else {
        const totalDesired = Math.max(1, currDesiredW + rightDesiredW);
        midColW = Math.max(24, Math.min(availCols - 24, Math.round((availCols * currDesiredW) / totalDesired)));
        rightBoxW = Math.max(24, availCols - midColW);
      }
    }

    if (hasCurr && midColW > 0) {
      const boxW = currFont.widthMode === 'fixed' && currFont.fixedWidth ? Math.min(midColW, currFont.fixedWidth) : midColW;
      const currBoxX = alignBlockX(contentLeftX, midColW, boxW, currFont.align);
      const cf = fitFontSize(currStr, boxW, currFont, currCands);
      const currY = Math.round(topY + bodyH / 2 + cf * 0.35);
      parts.push(
        renderUnifiedText({
          boxX: currBoxX,
          boxY: topY + Math.round((bodyH - cf) / 2),
          boxW,
          boxH: cf,
          baselineY: currY,
          text: currStr,
          font: currFont,
          autoSizePx: cf,
          background: bg,
          colorMode,
        }).svg
      );
      hitBoxes.push({
        fieldKey: 'currentTempFont',
        label: 'Current Temp Font',
        x: currBoxX,
        y: Math.max(topY, Math.round(topY + bodyH / 2 - cf / 2)),
        width: boxW,
        height: cf + 4,
      });
    }

    if (hasAnyRight && rightBoxW > 0) {
      const rightColX = contentRightX - rightBoxW;
      const canInlineRainAndAlert = hasRain && hasWarn && rainBlockW + 8 + warnBlockW <= rightBoxW;
      const rainRowH = hasRain ? Math.max(rainDropSz, effRain.fontSize) + 2 : 0;
      const warnRowH = hasWarn ? Math.max(warnTriSz, effWarn.fontSize) + 2 : 0;
      const metaRowH = canInlineRainAndAlert
        ? Math.max(rainRowH, warnRowH)
        : rainRowH + warnRowH + (hasRain && hasWarn ? 4 : 0);

      let rf = 0;
      let rangeBoxW = 0;
      if (hasMinMax) {
        rangeBoxW = rangeFont.widthMode === 'fixed' && rangeFont.fixedWidth ? Math.min(rightBoxW, rangeFont.fixedWidth) : rightBoxW;
        rf = fitFontSize(rangeStr, rangeBoxW, rangeFont, rangeCands);
      }

      const rightGapY = 6;
      const totalRightH =
        (hasMinMax ? rf : 0) + (hasMinMax && (hasRain || hasWarn) ? rightGapY : 0) + metaRowH;
      let curY = topY + Math.max(1, Math.round((bodyH - totalRightH) / 2));

      if (hasMinMax) {
        const boxX = alignBlockX(rightColX, rightBoxW, rangeBoxW, rangeFont.align);
        const ry = Math.round(curY + rf * 0.88);
        const rangeInk = resolveInkHex(rangeFont.color, bg, colorMode);
        const rawInner = makeRangeInnerSvg(minStr, maxStr, rangeInk, accent, rangeFont.color);
        parts.push(
          renderUnifiedText({
            boxX,
            boxY: curY,
            boxW: rangeBoxW,
            boxH: rf + 2,
            baselineY: ry,
            text: rangeStr,
            rawSvgInner: rawInner,
            font: rangeFont,
            autoSizePx: rf,
            background: bg,
            colorMode,
          }).svg
        );
        hitBoxes.push({
          fieldKey: 'minMaxFont',
          label: 'Today Range Font',
          x: boxX,
          y: curY,
          width: rangeBoxW,
          height: rf + 4,
        });
        curY += rf + rightGapY;
      }

      const rainColorHex = resolveInkHex(rainFont.color === 'auto' ? 'red' : rainFont.color, bg, colorMode);
      const warnColorHex = resolveInkHex(safeWarnFont.color === 'auto' ? 'red' : safeWarnFont.color, bg, colorMode);

      if (canInlineRainAndAlert && curY + metaRowH <= H - padY + 2) {
        const rowCenterY = curY + Math.round(metaRowH / 2);
        const { rainX: rainAreaX, warnX: warnAreaX } = layoutInlineMetaPair(
          rightColX,
          rightBoxW,
          rainBlockW,
          rainFont.align,
          warnBlockW,
          safeWarnFont.align,
          8
        );

        parts.push(
          renderIconWithTextRow({
            x: rainAreaX,
            centerY: rowCenterY,
            maxW: rainBlockW,
            iconSz: rainDropSz,
            renderIcon: (ix, iy, sz) => renderDropletIcon(ix, iy, sz, rainColorHex),
            text: rainTxt,
            font: rainFont,
            autoSizePx: metaAutoPx,
            background: bg,
            colorMode,
            fallbackColor: 'red',
          })
        );
        hitBoxes.push({
          fieldKey: 'rainFont',
          label: 'Rain Text Font',
          x: rainAreaX,
          y: curY,
          width: rainBlockW,
          height: metaRowH,
        });

        parts.push(
          renderIconWithTextRow({
            x: warnAreaX,
            centerY: rowCenterY,
            maxW: warnBlockW,
            iconSz: warnTriSz,
            renderIcon: (ix, iy, sz) => renderWarningIcon(ix, iy, sz, warnColorHex, bgHex),
            text: warnText,
            font: safeWarnFont,
            autoSizePx: metaAutoPx,
            background: bg,
            colorMode,
            fallbackColor: 'red',
          })
        );
        hitBoxes.push({
          fieldKey: 'warningFont',
          label: 'Weather Alert Font',
          x: warnAreaX,
          y: curY,
          width: warnBlockW,
          height: metaRowH,
        });
      } else {
        if (hasRain && curY + rainRowH <= H - padY + 2) {
          const drawRainW = Math.min(rightBoxW, rainBlockW);
          const rainAreaX = alignBlockX(rightColX, rightBoxW, drawRainW, rainFont.align);
          const rowCenterY = curY + Math.round(rainRowH / 2);
          parts.push(
            renderIconWithTextRow({
              x: rainAreaX,
              centerY: rowCenterY,
              maxW: drawRainW,
              iconSz: rainDropSz,
              renderIcon: (ix, iy, sz) => renderDropletIcon(ix, iy, sz, rainColorHex),
              text: rainTxt,
              font: rainFont,
              autoSizePx: metaAutoPx,
              background: bg,
              colorMode,
              fallbackColor: 'red',
            })
          );
          hitBoxes.push({
            fieldKey: 'rainFont',
            label: 'Rain Text Font',
            x: rainAreaX,
            y: curY,
            width: drawRainW,
            height: rainRowH,
          });
          curY += rainRowH + 4;
        }

        if (hasWarn && curY + warnRowH <= H - padY + 2) {
          const drawWarnW = Math.min(rightBoxW, warnBlockW);
          const warnAreaX = alignBlockX(rightColX, rightBoxW, drawWarnW, safeWarnFont.align);
          const rowCenterY = curY + Math.round(warnRowH / 2);
          parts.push(
            renderIconWithTextRow({
              x: warnAreaX,
              centerY: rowCenterY,
              maxW: drawWarnW,
              iconSz: warnTriSz,
              renderIcon: (ix, iy, sz) => renderWarningIcon(ix, iy, sz, warnColorHex, bgHex),
              text: warnText,
              font: safeWarnFont,
              autoSizePx: metaAutoPx,
              background: bg,
              colorMode,
              fallbackColor: 'red',
            })
          );
          hitBoxes.push({
            fieldKey: 'warningFont',
            label: 'Weather Alert Font',
            x: warnAreaX,
            y: curY,
            width: drawWarnW,
            height: warnRowH,
          });
        }
      }
    }
    }
  } else {
    // Vertical / Square compact card
    const hasRain = showPrecipitation && precip > 0;
    const hasWarn = Boolean(warnText);
    const rainTxt = `${precip}mm`;
    const effRain = resolveEffectiveFont(rainFont, pxSize, rainTxt);
    const rw = hasRain ? measureUnifiedTextWidth(rainTxt, rainFont, pxSize) : 0;
    const rainDropSz = rainDropletSize(effRain.fontSize);
    const rainBoxW = hasRain ? rainDropSz + 3 + Math.ceil(rw) + 1 : 0;

    const effWarn = resolveEffectiveFont(safeWarnFont, pxSize, warnText || '×1');
    const ww = hasWarn ? measureUnifiedTextWidth(warnText, safeWarnFont, pxSize) : 0;
    const warnTriSz = warningIconSize(effWarn.fontSize);
    const warnBoxW = hasWarn ? warnTriSz + 3 + Math.ceil(ww) + 1 : 0;

    const rainRowH = hasRain ? Math.max(rainDropSz, effRain.fontSize) + 2 : 0;
    const warnRowH = hasWarn ? Math.max(warnTriSz, effWarn.fontSize) + 2 : 0;
    const combineBottomRainAlert = hasRain && hasWarn && rainBoxW + 8 + warnBoxW <= innerW;

    const maxIconByH = Math.round(bodyH * (showMinMax && showCurrentTemp ? 0.36 : 0.48));
    const maxIconByW = Math.round(innerW * 0.48);
    const autoIconSize = pickIconSizeFit(Math.min(maxIconByH, maxIconByW, legacyScale === 'lg' ? 64 : legacyScale === 'sm' ? 32 : 48));
    const iconSize = showIcon
      ? reqIconSize === 'auto'
        ? autoIconSize
        : reqIconSize
      : 0;

    const iconX = showIcon
      ? iconAlign === 'center'
        ? padX + Math.round((innerW - iconSize) / 2)
        : iconAlign === 'right'
          ? W - padX - iconSize
          : padX
      : padX;

    const rainOnTopRight =
      showIcon &&
      !combineBottomRainAlert &&
      hasRain &&
      iconAlign !== 'right' &&
      (iconAlign === 'left'
        ? innerW - iconSize - 4 >= rw + 2
        : W - padX - (iconX + iconSize + 4) >= rainBoxW);
    const rainOnTopLeft =
      showIcon &&
      !combineBottomRainAlert &&
      hasRain &&
      iconAlign === 'right' &&
      iconX - padX - 4 >= rw + 2;
    const rainPlacedOnTop = rainOnTopRight || rainOnTopLeft;
    const rainOnBottom = hasRain && !rainPlacedOnTop && !combineBottomRainAlert;

    let curY = topY;
    const rainColorHex = resolveInkHex(rainFont.color === 'auto' ? 'red' : rainFont.color, bg, colorMode);
    const warnColorHex = resolveInkHex(safeWarnFont.color === 'auto' ? 'red' : safeWarnFont.color, bg, colorMode);

    if (showIcon) {
      const iconOnly = !showCurrentTemp && !showMinMax && !hasRain && !hasWarn;
      const iconY = iconOnly ? Math.round(topY + Math.max(0, (bodyH - iconSize) / 2)) : curY;
      const topRowH = Math.max(iconSize, rainPlacedOnTop ? rainRowH : iconSize);
      parts.push(renderWeatherIcon(todayIcon, iconX, iconY, iconSize, colorMode));
      hitBoxes.push({
        fieldKey: 'iconSize',
        label: 'Weather Icon Size',
        kind: 'icon',
        x: iconX,
        y: iconY,
        width: iconSize,
        height: iconSize,
      });

      if (rainOnTopRight) {
        const spaceRight = W - padX - (iconX + iconSize + 4);
        const drawRainW = Math.min(spaceRight, rainBoxW);
        const rainAreaX = alignBlockX(iconX + iconSize + 4, spaceRight, drawRainW, rainFont.align);
        const centerY = curY + Math.round(iconSize / 2);
        parts.push(
          renderIconWithTextRow({
            x: rainAreaX,
            centerY,
            maxW: drawRainW,
            iconSz: rainDropSz,
            renderIcon: (ix, iy, sz) => renderDropletIcon(ix, iy, sz, rainColorHex),
            text: rainTxt,
            font: rainFont,
            autoSizePx: pxSize,
            background: bg,
            colorMode,
            fallbackColor: 'red',
          })
        );
        hitBoxes.push({
          fieldKey: 'rainFont',
          label: 'Rain Text Font',
          x: rainAreaX,
          y: Math.max(curY, Math.round(centerY - rainRowH / 2)),
          width: drawRainW,
          height: rainRowH,
        });
      } else if (rainOnTopLeft) {
        const spaceLeft = iconX - padX - 4;
        const drawRainW = Math.min(spaceLeft, rainBoxW);
        const rainAreaX = alignBlockX(padX, spaceLeft, drawRainW, rainFont.align);
        const centerY = curY + Math.round(iconSize / 2);
        parts.push(
          renderIconWithTextRow({
            x: rainAreaX,
            centerY,
            maxW: drawRainW,
            iconSz: rainDropSz,
            renderIcon: (ix, iy, sz) => renderDropletIcon(ix, iy, sz, rainColorHex),
            text: rainTxt,
            font: rainFont,
            autoSizePx: pxSize,
            background: bg,
            colorMode,
            fallbackColor: 'red',
          })
        );
        hitBoxes.push({
          fieldKey: 'rainFont',
          label: 'Rain Text Font',
          x: rainAreaX,
          y: Math.max(curY, Math.round(centerY - rainRowH / 2)),
          width: drawRainW,
          height: rainRowH,
        });
      }

      curY += topRowH + (bodyH >= 100 ? 6 : 3);
    }

    const bottomMetaReserve =
      combineBottomRainAlert || hasWarn || rainOnBottom
        ? Math.max(warnRowH, rainRowH, 16) + 4
        : 0;

    if (showCurrentTemp && curY + 12 <= H - padY) {
      const remH = H - padY - curY - (showMinMax ? 0 : bottomMetaReserve);
      const shareH = showMinMax ? Math.round(remH * 0.48) : remH;
      const cands = legacyScale === 'lg' ? [34, 28, 22, 18, 14] : legacyScale === 'sm' ? [18, 15, 13, 11] : [28, 24, 20, 16, 13, 11];
      const filtered = cands.filter((c) => c <= shareH + 2 || c === cands[cands.length - 1]);
      const boxW = currFont.widthMode === 'fixed' && currFont.fixedWidth ? Math.min(innerW, currFont.fixedWidth) : innerW;
      const currBoxX = alignBlockX(padX, innerW, boxW, currFont.align);
      const cf = fitFontSize(currStr, boxW, currFont, filtered.length ? filtered : [12]);
      const cy = Math.round(curY + cf * 0.9);
      parts.push(
        renderUnifiedText({
          boxX: currBoxX,
          boxY: curY,
          boxW,
          boxH: cf + 2,
          baselineY: cy,
          text: currStr,
          font: currFont,
          autoSizePx: cf,
          background: bg,
          colorMode,
        }).svg
      );
      hitBoxes.push({
        fieldKey: 'currentTempFont',
        label: 'Current Temp Font',
        x: currBoxX,
        y: curY,
        width: boxW,
        height: cf + 3,
      });
      curY = cy + (bodyH >= 100 ? 6 : 3);
    }

    if (showMinMax && curY + 11 <= H - padY) {
      const remH = H - padY - curY - bottomMetaReserve;
      const cands = legacyScale === 'lg' ? [26, 22, 18, 14] : legacyScale === 'sm' ? [16, 14, 12, 10] : [22, 18, 16, 14, 12, 10];
      const filtered = cands.filter((c) => c <= Math.max(12, remH) || c === cands[cands.length - 1]);
      const boxW = rangeFont.widthMode === 'fixed' && rangeFont.fixedWidth ? Math.min(innerW, rangeFont.fixedWidth) : innerW;
      const rangeBoxX = alignBlockX(padX, innerW, boxW, rangeFont.align);
      const rf = fitFontSize(rangeStr, boxW, rangeFont, filtered.length ? filtered : [11]);
      const ry = Math.round(curY + rf * 0.9);
      const rangeInk = resolveInkHex(rangeFont.color, bg, colorMode);
      const rawInner = makeRangeInnerSvg(minStr, maxStr, rangeInk, accent, rangeFont.color);
      parts.push(
        renderUnifiedText({
          boxX: rangeBoxX,
          boxY: curY,
          boxW,
          boxH: rf + 2,
          baselineY: ry,
          text: rangeStr,
          rawSvgInner: rawInner,
          font: rangeFont,
          autoSizePx: rf,
          background: bg,
          colorMode,
        }).svg
      );
      hitBoxes.push({
        fieldKey: 'minMaxFont',
        label: 'Today Range Font',
        x: rangeBoxX,
        y: curY,
        width: boxW,
        height: rf + 3,
      });
      curY = ry + 5;
    }

    if (combineBottomRainAlert) {
      const rowH = Math.max(warnRowH, rainRowH);
      if (curY + rowH <= H - padY + 2) {
        const rowCenterY = curY + Math.round(rowH / 2);
        const { rainX: rainAreaX, warnX: warnAreaX } = layoutInlineMetaPair(
          padX,
          innerW,
          rainBoxW,
          rainFont.align,
          warnBoxW,
          safeWarnFont.align,
          8
        );
        parts.push(
          renderIconWithTextRow({
            x: warnAreaX,
            centerY: rowCenterY,
            maxW: warnBoxW,
            iconSz: warnTriSz,
            renderIcon: (ix, iy, sz) => renderWarningIcon(ix, iy, sz, warnColorHex, bgHex),
            text: warnText,
            font: safeWarnFont,
            autoSizePx: pxSize,
            background: bg,
            colorMode,
            fallbackColor: 'red',
          })
        );
        hitBoxes.push({
          fieldKey: 'warningFont',
          label: 'Weather Alert Font',
          x: warnAreaX,
          y: curY,
          width: warnBoxW,
          height: rowH,
        });

        parts.push(
          renderIconWithTextRow({
            x: rainAreaX,
            centerY: rowCenterY,
            maxW: rainBoxW,
            iconSz: rainDropSz,
            renderIcon: (ix, iy, sz) => renderDropletIcon(ix, iy, sz, rainColorHex),
            text: rainTxt,
            font: rainFont,
            autoSizePx: pxSize,
            background: bg,
            colorMode,
            fallbackColor: 'red',
          })
        );
        hitBoxes.push({
          fieldKey: 'rainFont',
          label: 'Rain Text Font',
          x: rainAreaX,
          y: curY,
          width: rainBoxW,
          height: rowH,
        });
      }
    } else if (hasWarn && curY + warnRowH <= H - padY + 2) {
      const drawWarnW = Math.min(innerW, warnBoxW);
      const warnAreaX = alignBlockX(padX, innerW, drawWarnW, safeWarnFont.align);
      const rowCenterY = curY + Math.round(warnRowH / 2);
      parts.push(
        renderIconWithTextRow({
          x: warnAreaX,
          centerY: rowCenterY,
          maxW: drawWarnW,
          iconSz: warnTriSz,
          renderIcon: (ix, iy, sz) => renderWarningIcon(ix, iy, sz, warnColorHex, bgHex),
          text: warnText,
          font: safeWarnFont,
          autoSizePx: pxSize,
          background: bg,
          colorMode,
          fallbackColor: 'red',
        })
      );
      hitBoxes.push({
        fieldKey: 'warningFont',
        label: 'Weather Alert Font',
        x: warnAreaX,
        y: curY,
        width: drawWarnW,
        height: warnRowH,
      });
    } else if (rainOnBottom && curY + rainRowH <= H - padY + 2) {
      const drawRainW = Math.min(innerW, rainBoxW);
      const rainAreaX = alignBlockX(padX, innerW, drawRainW, rainFont.align);
      const rowCenterY = curY + Math.round(rainRowH / 2);
      parts.push(
        renderIconWithTextRow({
          x: rainAreaX,
          centerY: rowCenterY,
          maxW: drawRainW,
          iconSz: rainDropSz,
          renderIcon: (ix, iy, sz) => renderDropletIcon(ix, iy, sz, rainColorHex),
          text: rainTxt,
          font: rainFont,
          autoSizePx: pxSize,
          background: bg,
          colorMode,
          fallbackColor: 'red',
        })
      );
      hitBoxes.push({
        fieldKey: 'rainFont',
        label: 'Rain Text Font',
        x: rainAreaX,
        y: curY,
        width: drawRainW,
        height: rainRowH,
      });
    }
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">${parts.join('')}</svg>`,
    hitBoxes,
  };
}

/**
 * Tile 2: Upcoming Weather Vertical Stack — Fixed column setup so icons align across all days.
 * Side-by-side (default): Day | Icon | Rain | Temp
 * Stacked: Day | Icon | Temp over Rain (vertically centered)
 */
export function renderUpcomingVerticalTile(
  data: SwissWeatherData,
  rect: TileRenderRect,
  cfg: Record<string, unknown>
): { svg: string; hitBoxes: TextHitBox[] } {
  const { width: W, height: H, colorMode, background: bg } = rect;
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const accent = resolveAccentHex(bg, colorMode);
  const locale: WeatherLocale = normalizeLocale(String(cfg.locale ?? 'zh-CN'));

  const includeToday = Boolean(cfg.includeToday);
  const reqDays = Math.max(1, Math.min(6, Math.round(Number(cfg.days ?? 4))));
  const showPrecip = cfg.showPrecipitation !== false;
  const showIcon = cfg.showIcon !== false;
  const showRowDividers = cfg.showRowDividers !== false;
  const reqTempRainLayout: 'auto' | 'side-by-side' | 'stacked' =
    cfg.tempRainLayout === 'stacked' || cfg.tempRainLayout === 'side-by-side'
      ? cfg.tempRainLayout
      : 'auto';

  const startIdx = includeToday ? 0 : 1;
  const candidateDays = data.forecast.slice(startIdx, startIdx + reqDays);
  const padX = W >= 100 ? 4 : 2;
  const padY = H >= 60 ? 2 : 0;
  const innerW = Math.max(8, W - padX * 2);
  const innerH = Math.max(8, H - padY * 2);

  if (candidateDays.length === 0) {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${bgHex}"/></svg>`,
      hitBoxes: [],
    };
  }

  const minRowH = 15;
  const maxFitRows = Math.max(1, Math.min(candidateDays.length, Math.floor(innerH / minRowH)));
  const days = candidateDays.slice(0, maxFitRows);
  const rowH = Math.floor(innerH / days.length);

  const legacyFontOpt = cfg.fontSize;
  const autoRowFont: number =
    rowH >= 72 && innerW >= 250
      ? 32
      : rowH >= 56 && innerW >= 210
        ? 24
        : rowH >= 44 && innerW >= 170
          ? 20
          : rowH >= 28 && innerW >= 140
            ? 16
            : rowH >= 20 && innerW >= 100
              ? 12
              : 10;
  const autoRainFont: number =
    rowH >= 72 && innerW >= 250
      ? 22
      : rowH >= 56 && innerW >= 210
        ? 16
        : rowH >= 38 && innerW >= 170
          ? 12
          : 10;
  const legacyPx =
    legacyFontOpt === '10' || legacyFontOpt === 10
      ? 10
      : legacyFontOpt === '12' || legacyFontOpt === 12
        ? 12
        : legacyFontOpt === '16' || legacyFontOpt === 16
          ? 16
          : undefined;

  const dayFont = resolveFont(cfg, 'dayFont', WEATHER_DEFAULT_FONTS.upcomingDay, legacyPx);
  const rainFont = resolveFont(cfg, 'rainFont', WEATHER_DEFAULT_FONTS.upcomingRain);
  const tempFont = resolveFont(cfg, 'tempFont', WEATHER_DEFAULT_FONTS.upcomingTemp, legacyPx);

  const reqIconSize = normalizeIconSize(cfg.iconSize, 'auto', 12, 64);
  const autoIconSz: number =
    rowH >= 76 ? 56 : rowH >= 60 ? 48 : rowH >= 44 ? 32 : rowH >= 26 ? 24 : 16;
  const iconSz = reqIconSize === 'auto' ? autoIconSz : reqIconSize;

  const rowModels = days.map((d, idx) => {
    const isToday = includeToday && idx === 0;
    const dayLabel = formatDayName(d.dayDate, locale, isToday);
    const minStr = `${Math.round(d.temperatureMin)}°`;
    const maxStr = `${Math.round(d.temperatureMax)}°`;
    const tempPlain = `${minStr}/${maxStr}`;
    const dPrecip = d.precipitation ? Math.round(d.precipitation * 10) / 10 : 0;
    const rainStr = showPrecip && dPrecip > 0 ? `${dPrecip}mm` : '';
    return { d, dayLabel, minStr, maxStr, tempPlain, dPrecip, rainStr };
  });

  const hasAnyRain = showPrecip && rowModels.some((r) => r.dPrecip > 0);
  const colGap = innerW >= 150 ? 4 : 2;

  const measuredDayMax = Math.ceil(
    Math.max(16, ...rowModels.map((r) => measureUnifiedTextWidth(r.dayLabel, dayFont, autoRowFont)))
  );
  let dayColW =
    dayFont.widthMode === 'fixed'
      ? Math.max(16, Math.min(Math.floor(innerW * 0.45), dayFont.fixedWidth ?? 38))
      : Math.min(Math.floor(innerW * 0.45), measuredDayMax + 2);

  const measuredTempMax = Math.ceil(
    Math.max(24, ...rowModels.map((r) => measureUnifiedTextWidth(r.tempPlain, tempFont, autoRowFont)))
  );

  let measuredRainMax = 0;
  if (hasAnyRain) {
    const effRain = resolveEffectiveFont(rainFont, autoRainFont, '1.2mm');
    const dropSz = rainDropletSize(effRain.fontSize);
    measuredRainMax = Math.ceil(
      Math.max(
        18,
        ...rowModels
          .filter((r) => r.rainStr)
          .map((r) => measureUnifiedTextWidth(r.rainStr, rainFont, autoRainFont) + dropSz + 3)
      )
    );
  }

  let tempRainLayout: 'side-by-side' | 'stacked';
  if (reqTempRainLayout === 'stacked' || reqTempRainLayout === 'side-by-side') {
    tempRainLayout = reqTempRainLayout;
  } else {
    const effTempH = resolveEffectiveFont(tempFont, autoRowFont, '10°/20°').fontSize;
    const effRainH = hasAnyRain ? Math.max(rainDropletSize(resolveEffectiveFont(rainFont, autoRainFont, '1.2mm').fontSize), resolveEffectiveFont(rainFont, autoRainFont, '1.2mm').fontSize) : 0;
    const sideBySideNeeded =
      dayColW + (showIcon ? iconSz + colGap : 0) + measuredRainMax + measuredTempMax + colGap * 2;
    tempRainLayout =
      hasAnyRain && sideBySideNeeded > innerW && rowH >= effTempH + effRainH + 6
        ? 'stacked'
        : 'side-by-side';
  }

  let tempColW = 0;
  let rainColW = 0;
  let rightColW = 0;

  if (tempRainLayout === 'stacked') {
    const maxRightCap = Math.floor(innerW * 0.62);
    const desiredTempW =
      tempFont.widthMode === 'fixed'
        ? Math.max(24, Math.min(maxRightCap, tempFont.fixedWidth ?? 56))
        : Math.min(maxRightCap, measuredTempMax + 2);
    const desiredRainW = hasAnyRain
      ? rainFont.widthMode === 'fixed'
        ? Math.max(18, Math.min(maxRightCap, rainFont.fixedWidth ?? 44))
        : Math.min(maxRightCap, measuredRainMax + 2)
      : 0;
    rightColW = Math.max(desiredTempW, desiredRainW);
    if (dayColW + rightColW + colGap > innerW) {
      const scale = (innerW - colGap) / (dayColW + rightColW);
      dayColW = Math.max(14, Math.floor(dayColW * scale));
      rightColW = Math.max(20, innerW - colGap - dayColW);
    }
  } else {
    tempColW =
      tempFont.widthMode === 'fixed'
        ? Math.max(24, Math.min(Math.floor(innerW * 0.5), tempFont.fixedWidth ?? 56))
        : Math.min(Math.floor(innerW * 0.5), measuredTempMax + 2);

    // Shrink slightly only if day + temp alone exceed innerW
    if (dayColW + tempColW + colGap > innerW) {
      const scale = (innerW - colGap) / (dayColW + tempColW);
      dayColW = Math.max(14, Math.floor(dayColW * scale));
      tempColW = Math.max(20, innerW - colGap - dayColW);
    }

    if (hasAnyRain) {
      const desiredRainW =
        rainFont.widthMode === 'fixed'
          ? Math.max(18, Math.min(Math.floor(innerW * 0.35), rainFont.fixedWidth ?? 44))
          : Math.min(Math.floor(innerW * 0.35), measuredRainMax + 2);

      const remAfterDayTemp = innerW - dayColW - tempColW - colGap * 2;
      const minNeededForIcon = showIcon ? Math.min(iconSz, 20) + colGap : 0;
      if (remAfterDayTemp >= desiredRainW + iconSz + colGap) {
        rainColW = desiredRainW;
      } else if (remAfterDayTemp >= desiredRainW + minNeededForIcon) {
        rainColW = desiredRainW;
      } else if (remAfterDayTemp >= 20 && (!showIcon || remAfterDayTemp - 20 >= minNeededForIcon)) {
        rainColW = Math.max(18, remAfterDayTemp - minNeededForIcon);
      }
    }
  }

  const col1X = padX;
  const rightColX = tempRainLayout === 'stacked' ? W - padX - rightColW : 0;
  const col4X = W - padX - tempColW;
  const col3X = rainColW > 0 ? col4X - colGap - rainColW : col4X;
  const iconColX = col1X + dayColW + colGap;
  const iconColRight =
    tempRainLayout === 'stacked'
      ? rightColX - colGap
      : rainColW > 0
        ? col3X - colGap
        : col4X - colGap;
  const iconColW = Math.max(0, iconColRight - iconColX);
  const canShowIcon = showIcon && (reqIconSize !== 'auto' || iconColW >= 12);

  const hitBoxes: TextHitBox[] = [];
  const rowsSvg = rowModels
    .map((row, idx) => {
      const ry = padY + idx * rowH;
      const divider =
        showRowDividers && idx > 0
          ? `<line x1="${padX}" y1="${ry}" x2="${W - padX}" y2="${ry}" stroke="${ink}" stroke-width="1" stroke-dasharray="2,2" shape-rendering="crispEdges"/>`
          : '';

      const daySvg = renderUnifiedText({
        boxX: col1X,
        boxY: ry,
        boxW: dayColW,
        boxH: rowH,
        text: row.dayLabel,
        font: dayFont,
        autoSizePx: autoRowFont,
        background: bg,
        colorMode,
      }).svg;
      hitBoxes.push({
        fieldKey: 'dayFont',
        label: 'Day Text Font',
        x: col1X,
        y: ry,
        width: dayColW,
        height: rowH,
      });

      let iconSvg = '';
      if (canShowIcon) {
        const effIconSz =
          reqIconSize === 'auto'
            ? iconColW >= autoIconSz
              ? autoIconSz
              : iconColW >= 24
                ? 24
                : 16
            : reqIconSize;
        const ix = Math.round(iconColX + (iconColW - effIconSz) / 2);
        const iy = Math.round(ry + (rowH - effIconSz) / 2);
        iconSvg = renderWeatherIcon(row.d.iconDay, ix, iy, effIconSz, colorMode);
        hitBoxes.push({
          fieldKey: 'iconSize',
          label: 'Weather Icon Size',
          kind: 'icon',
          x: ix,
          y: iy,
          width: effIconSz,
          height: effIconSz,
        });
      }

      const tempInk = resolveInkHex(tempFont.color, bg, colorMode);
      const tempRaw = makeRangeInnerSvg(row.minStr, row.maxStr, tempInk, accent, tempFont.color);

      if (tempRainLayout === 'stacked') {
        const tempBoxW =
          tempFont.widthMode === 'fixed' && tempFont.fixedWidth
            ? Math.min(rightColW, tempFont.fixedWidth)
            : rightColW;
        const tempBoxX = alignBlockX(rightColX, rightColW, tempBoxW, tempFont.align);

        if (!row.rainStr) {
          const tempSvg = renderUnifiedText({
            boxX: tempBoxX,
            boxY: ry,
            boxW: tempBoxW,
            boxH: rowH,
            text: row.tempPlain,
            rawSvgInner: tempRaw,
            font: tempFont,
            autoSizePx: autoRowFont,
            background: bg,
            colorMode,
          }).svg;
          hitBoxes.push({
            fieldKey: 'tempFont',
            label: 'Temperature Font',
            x: tempBoxX,
            y: ry,
            width: tempBoxW,
            height: rowH,
          });
          return `${divider}${daySvg}${iconSvg}${tempSvg}`;
        }

        const effTemp = resolveEffectiveFont(tempFont, autoRowFont, row.tempPlain);
        const tempH = resolveLineHeightPx(tempFont, effTemp.fontSize);
        const effRain = resolveEffectiveFont(rainFont, autoRainFont, row.rainStr);
        const dropSz = rainDropletSize(effRain.fontSize);
        const rainH = resolveLineHeightPx(rainFont, Math.max(dropSz, effRain.fontSize));
        const gapY =
          rowH > tempH + rainH + 2
            ? Math.min(6, Math.max(2, Math.round((rowH - tempH - rainH) * 0.16)))
            : rowH > tempH + rainH
              ? 1
              : 0;
        const blockH = tempH + gapY + rainH;
        const blockTopY = ry + Math.round((rowH - blockH) / 2);

        const tempSvg = renderUnifiedText({
          boxX: tempBoxX,
          boxY: blockTopY,
          boxW: tempBoxW,
          boxH: tempH,
          text: row.tempPlain,
          rawSvgInner: tempRaw,
          font: tempFont,
          autoSizePx: autoRowFont,
          background: bg,
          colorMode,
        }).svg;
        hitBoxes.push({
          fieldKey: 'tempFont',
          label: 'Temperature Font',
          x: tempBoxX,
          y: Math.max(ry, blockTopY),
          width: tempBoxW,
          height: Math.max(10, Math.min(rowH, tempH + Math.ceil(gapY / 2))),
        });

        const rainBoxW =
          rainFont.widthMode === 'fixed' && rainFont.fixedWidth
            ? Math.min(rightColW, rainFont.fixedWidth)
            : rightColW;
        const rainBoxX = alignBlockX(rightColX, rightColW, rainBoxW, rainFont.align);
        const rainTopY = blockTopY + tempH + gapY;
        const rainCenterY = rainTopY + Math.round(rainH / 2);
        const rainSvg = renderRainCell({
          boxX: rainBoxX,
          boxY: rainTopY,
          boxW: rainBoxW,
          boxH: rainH,
          centerY: rainCenterY,
          rainStr: row.rainStr,
          rainFont,
          autoSizePx: autoRainFont,
          bg,
          colorMode,
        });
        hitBoxes.push({
          fieldKey: 'rainFont',
          label: 'Rain Text Font',
          x: rainBoxX,
          y: Math.max(ry, rainTopY),
          width: rainBoxW,
          height: Math.max(10, Math.min(ry + rowH - rainTopY, rainH + 2)),
        });

        return `${divider}${daySvg}${iconSvg}${tempSvg}${rainSvg}`;
      }

      let rainSvg = '';
      if (rainColW > 0) {
        if (row.rainStr) {
          rainSvg = renderRainCell({
            boxX: col3X,
            boxY: ry,
            boxW: rainColW,
            boxH: rowH,
            centerY: ry + Math.round(rowH / 2),
            rainStr: row.rainStr,
            rainFont,
            autoSizePx: autoRainFont,
            bg,
            colorMode,
          });
        }
        hitBoxes.push({
          fieldKey: 'rainFont',
          label: 'Rain Text Font',
          x: col3X,
          y: ry,
          width: rainColW,
          height: rowH,
        });
      }

      const tempSvg = renderUnifiedText({
        boxX: col4X,
        boxY: ry,
        boxW: tempColW,
        boxH: rowH,
        text: row.tempPlain,
        rawSvgInner: tempRaw,
        font: tempFont,
        autoSizePx: autoRowFont,
        background: bg,
        colorMode,
      }).svg;
      hitBoxes.push({
        fieldKey: 'tempFont',
        label: 'Temperature Font',
        x: col4X,
        y: ry,
        width: tempColW,
        height: rowH,
      });

      return `${divider}${daySvg}${iconSvg}${rainSvg}${tempSvg}`;
    })
    .join('');

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">
      <rect width="${W}" height="${H}" fill="${bgHex}"/>
      ${rowsSvg}
    </svg>`,
    hitBoxes,
  };
}

/**
 * Tile 3: Upcoming Weather Horizontal Strip
 */
export function renderUpcomingHorizontalTile(
  data: SwissWeatherData,
  rect: TileRenderRect,
  cfg: Record<string, unknown>
): { svg: string; hitBoxes: TextHitBox[] } {
  const { width: W, height: H, colorMode, background: bg } = rect;
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const accent = resolveAccentHex(bg, colorMode);
  const locale: WeatherLocale = normalizeLocale(String(cfg.locale ?? 'zh-CN'));

  const includeToday = Boolean(cfg.includeToday);
  const reqDays = Math.max(2, Math.min(6, Math.round(Number(cfg.days ?? 5))));
  const showPrecip = cfg.showPrecipitation !== false;
  const showColDividers = cfg.showColumnDividers !== false;

  const startIdx = includeToday ? 0 : 1;
  const candidateDays = data.forecast.slice(startIdx, startIdx + reqDays);
  const maxFitCols = Math.max(1, Math.min(candidateDays.length, Math.floor(W / 38)));
  const days = candidateDays.slice(0, maxFitCols);

  if (days.length === 0) {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${bgHex}"/></svg>`,
      hitBoxes: [],
    };
  }

  const colW = W / days.length;
  const autoFont: 10 | 12 | 16 = colW >= 72 && H >= 110 ? 16 : colW >= 54 && H >= 68 ? 12 : 10;
  const autoRainFont: 10 | 12 | 16 = colW >= 72 && H >= 110 ? 16 : colW >= 54 && H >= 84 ? 12 : 10;
  const legacyPx =
    cfg.fontSize === '10' ? 10 : cfg.fontSize === '12' ? 12 : cfg.fontSize === '16' ? 16 : undefined;
  const dayFont = resolveFont(cfg, 'dayFont', WEATHER_DEFAULT_FONTS.horizDay, legacyPx);
  const tempFont = resolveFont(cfg, 'tempFont', WEATHER_DEFAULT_FONTS.horizTemp, legacyPx);
  const rainFont = resolveFont(cfg, 'rainFont', WEATHER_DEFAULT_FONTS.horizRain);

  const reqIconSize = normalizeIconSize(cfg.iconSize, 'auto', 12, 64);
  const autoIconSz: number = H >= 120 && colW >= 72 ? 48 : H >= 100 && colW >= 60 ? 32 : H >= 66 && colW >= 44 ? 24 : 16;
  const iconSz = reqIconSize === 'auto' ? autoIconSz : reqIconSize;
  const hitBoxes: TextHitBox[] = [];

  // Compute shared vertical metrics once across all columns and pre-reserve the precipitation row
  // whenever showPrecipitation is enabled and tile height allows it, so day labels, icons, and
  // temperatures stay perfectly aligned across dry and rainy days.
  const effDay = resolveEffectiveFont(dayFont, autoFont, 'Mon');
  const effTemp = resolveEffectiveFont(tempFont, autoFont, '10°/20°');
  const effRain = resolveEffectiveFont(rainFont, autoRainFont, '2mm');
  const dayLineH = resolveLineHeightPx(dayFont, effDay.fontSize + 4);
  const tempLineH = resolveLineHeightPx(tempFont, effTemp.fontSize + 4);
  const rainLineH = resolveLineHeightPx(rainFont, effRain.fontSize + 4);
  const iconGapBottom = 2;
  const reserveRainRow = showPrecip && H >= iconSz + effDay.fontSize + effTemp.fontSize + effRain.fontSize + 12;
  const blockH = dayLineH + iconSz + iconGapBottom + tempLineH + (reserveRainRow ? rainLineH : 0);
  const startY = Math.max(0, Math.round((H - blockH) / 2));

  const dayTop = startY;
  const iconY = dayTop + dayLineH;
  const tempTop = iconY + iconSz + iconGapBottom;
  const rainTop = tempTop + tempLineH;

  const colsSvg = days
    .map((d, idx) => {
      const leftX = Math.round(idx * colW);
      const cellW = Math.max(16, Math.round(colW) - 4);
      const cx = Math.round(idx * colW + colW / 2);

      const dPrecip = d.precipitation ? Math.round(d.precipitation * 10) / 10 : 0;
      const showRainRow = reserveRainRow && dPrecip > 0;

      const divider =
        showColDividers && idx > 0
          ? `<line x1="${leftX}" y1="4" x2="${leftX}" y2="${H - 4}" stroke="${ink}" stroke-width="1" stroke-dasharray="2,2" shape-rendering="crispEdges"/>`
          : '';

      const isToday = includeToday && idx === 0;
      const dayLabel = formatDayName(d.dayDate, locale, isToday);
      const dayBoxW = dayFont.widthMode === 'fixed' && dayFont.fixedWidth ? Math.min(cellW, dayFont.fixedWidth) : cellW;
      const dayBoxX = Math.round(cx - dayBoxW / 2);
      const daySvg = renderUnifiedText({
        boxX: dayBoxX,
        boxY: dayTop,
        boxW: dayBoxW,
        boxH: dayLineH,
        text: dayLabel,
        font: dayFont,
        autoSizePx: autoFont,
        background: bg,
        colorMode,
      }).svg;
      hitBoxes.push({
        fieldKey: 'dayFont',
        label: 'Day Text Font',
        x: dayBoxX,
        y: dayTop,
        width: dayBoxW,
        height: dayLineH,
      });

      const minStr = `${Math.round(d.temperatureMin)}°`;
      const maxStr = `${Math.round(d.temperatureMax)}°`;
      const tempInk = resolveInkHex(tempFont.color, bg, colorMode);
      const tempBoxW = tempFont.widthMode === 'fixed' && tempFont.fixedWidth ? Math.min(cellW, tempFont.fixedWidth) : cellW;
      const tempBoxX = Math.round(cx - tempBoxW / 2);
      const tempSvg = renderUnifiedText({
        boxX: tempBoxX,
        boxY: tempTop,
        boxW: tempBoxW,
        boxH: tempLineH,
        text: `${minStr}/${maxStr}`,
        rawSvgInner: makeRangeInnerSvg(minStr, maxStr, tempInk, accent, tempFont.color),
        font: tempFont,
        autoSizePx: autoFont,
        background: bg,
        colorMode,
      }).svg;
      hitBoxes.push({
        fieldKey: 'tempFont',
        label: 'Temperature Font',
        x: tempBoxX,
        y: tempTop,
        width: tempBoxW,
        height: tempLineH,
      });

      let rainSvg = '';
      if (showRainRow) {
        const rainBoxW = rainFont.widthMode === 'fixed' && rainFont.fixedWidth ? Math.min(cellW, rainFont.fixedWidth) : cellW;
        const rainBoxX = Math.round(cx - rainBoxW / 2);
        rainSvg = renderUnifiedText({
          boxX: rainBoxX,
          boxY: rainTop,
          boxW: rainBoxW,
          boxH: rainLineH,
          text: `${dPrecip}mm`,
          font: rainFont,
          autoSizePx: autoRainFont,
          background: bg,
          colorMode,
          fallbackColor: 'red',
        }).svg;
        hitBoxes.push({
          fieldKey: 'rainFont',
          label: 'Rain Text Font',
          x: rainBoxX,
          y: rainTop,
          width: rainBoxW,
          height: rainLineH,
        });
      }

      const iconX = Math.round(cx - iconSz / 2);
      hitBoxes.push({
        fieldKey: 'iconSize',
        label: 'Weather Icon Size',
        kind: 'icon',
        x: iconX,
        y: iconY,
        width: iconSz,
        height: iconSz,
      });

      return `
        ${divider}
        ${daySvg}
        ${renderWeatherIcon(d.iconDay, iconX, iconY, iconSz, colorMode)}
        ${tempSvg}
        ${rainSvg}
      `;
    })
    .join('');

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">
      <rect width="${W}" height="${H}" fill="${bgHex}"/>
      ${colsSvg}
    </svg>`,
    hitBoxes,
  };
}

/**
 * Computes tight integer Y-axis bounds for the 24h temperature chart.
 * Guarantees minTempAxis <= floor(minT) <= minT and maxTempAxis >= ceil(maxT) >= maxT,
 * with tempDiff = step * rowCount for integer step >= 1.
 */
export function computeTempAxisBounds(
  minT: number,
  maxT: number,
  rowCount: number
): { minTempAxis: number; maxTempAxis: number; tempDiff: number; step: number } {
  const safeRows = Math.max(1, Math.floor(rowCount));
  const minInt = Math.floor(minT);
  const maxInt = Math.ceil(maxT);
  const step = Math.max(1, Math.ceil((maxInt - minInt) / safeRows));
  const tempDiff = step * safeRows;
  const idealMin = Math.round((minT + maxT - tempDiff) / 2);
  const minTempAxis = Math.max(maxInt - tempDiff, Math.min(minInt, idealMin)) || 0;
  const maxTempAxis = (minTempAxis + tempDiff) || 0;
  return { minTempAxis, maxTempAxis, tempDiff, step };
}

/**
 * Builds an SVG path using Fritsch-Carlson monotone cubic Hermite interpolation
 * converted to cubic Bezier segments so the curve never overshoots data extrema.
 */
function buildMonotoneSplinePath(
  temps: number[],
  gx: number,
  gy: number,
  gw: number,
  gh: number,
  maxTempAxis: number,
  tempDiff: number
): string {
  const n = temps.length;
  if (n < 2) return '';

  const d: number[] = new Array(n - 1);
  for (let k = 0; k < n - 1; k++) {
    d[k] = temps[k + 1] - temps[k];
  }

  const m: number[] = new Array(n).fill(0);
  if (n === 2) {
    m[0] = d[0];
    m[1] = d[0];
  } else {
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    }
  }

  for (let k = 0; k < n - 1; k++) {
    if (d[k] === 0) {
      m[k] = 0;
      m[k + 1] = 0;
    } else {
      const a = m[k] / d[k];
      const b = m[k + 1] / d[k];
      const r = Math.hypot(a, b);
      if (r > 3) {
        const scale = 3 / r;
        m[k] = scale * a * d[k];
        m[k + 1] = scale * b * d[k];
      }
    }
  }

  const colW = gw / (n - 1);
  const toY = (val: number) => gy + ((maxTempAxis - val) / tempDiff) * gh;

  let path = `M${gx.toFixed(1)} ${toY(temps[0]).toFixed(1)}`;
  for (let k = 0; k < n - 1; k++) {
    const x0 = gx + k * colW;
    const x3 = gx + (k + 1) * colW;
    const x1 = x0 + colW / 3;
    const x2 = x3 - colW / 3;
    const y1 = toY(temps[k] + m[k] / 3);
    const y2 = toY(temps[k + 1] - m[k + 1] / 3);
    const y3 = toY(temps[k + 1]);
    path += ` C${x1.toFixed(1)} ${y1.toFixed(1)},${x2.toFixed(1)} ${y2.toFixed(1)},${x3.toFixed(1)} ${y3.toFixed(1)}`;
  }
  return path;
}

/**
 * Tile 4: 24-Hour Temperature & Precipitation Chart
 */
export function renderChart24hTile(
  data: SwissWeatherData,
  rect: TileRenderRect,
  cfg: Record<string, unknown>
): { svg: string; hitBoxes: TextHitBox[] } {
  const { width: W, height: H, colorMode, background: bg } = rect;
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const accent = resolveAccentHex(bg, colorMode);

  const autoAxis: 10 | 12 = W >= 360 && H >= 170 ? 12 : 10;
  const legacyPx = cfg.fontSize === '10' ? 10 : cfg.fontSize === '12' ? 12 : undefined;
  const tempAxisFont = resolveFont(cfg, 'tempAxisFont', WEATHER_DEFAULT_FONTS.chartTempAxis, legacyPx);
  const rainAxisFont = resolveFont(cfg, 'rainAxisFont', WEATHER_DEFAULT_FONTS.chartRainAxis, legacyPx);
  const timeAxisFont = resolveFont(cfg, 'timeAxisFont', WEATHER_DEFAULT_FONTS.chartTimeAxis, legacyPx);

  const effTempAxis = resolveEffectiveFont(tempAxisFont, autoAxis, '20°');
  const effRainAxis = resolveEffectiveFont(rainAxisFont, autoAxis, '4mm');
  const effTimeAxis = resolveEffectiveFont(timeAxisFont, autoAxis, '12:00');

  const showIconsRow = cfg.showIconsRow !== false && H >= 72 && W >= 140;
  const showPrecipBars = cfg.showPrecipBars !== false;
  const showRightPrecipAxis = cfg.showRightPrecipAxis !== false && showPrecipBars && W >= 160;
  const showTimeAxis = cfg.showTimeAxis !== false && H >= 48;

  const reqIconSize = normalizeIconSize(cfg.iconSize, 'auto', 12, 48);
  const autoIconSz: PixelIconSize = H >= 220 && W >= 360 ? 32 : H >= 150 && W >= 340 ? 24 : 16;
  const iconSz = reqIconSize === 'auto' ? autoIconSz : reqIconSize;
  const iconCount = W >= 300 ? 8 : 4;

  const leftAxisW =
    tempAxisFont.widthMode === 'fixed' && tempAxisFont.fixedWidth
      ? Math.min(64, Math.max(18, tempAxisFont.fixedWidth))
      : effTempAxis.fontSize >= 12
        ? 32
        : 26;
  const topPad = showIconsRow ? iconSz + 6 : 6;
  const bottomPad = showTimeAxis ? effTimeAxis.fontSize + 8 : 6;

  const gy = topPad;
  const gh = Math.max(16, H - topPad - bottomPad);
  const rowCount = gh >= 100 ? 4 : gh >= 56 ? 3 : 2;
  const patternId = `precipHatch-${bg}-${colorMode}`;

  const graph = data.graph;

  let hourOffset = 0;
  let maxPrec = rowCount;
  if (showPrecipBars) {
    if (graph.start && graph.startLowResolution) {
      hourOffset = Math.max((graph.startLowResolution - graph.start) / 3600000, 0);
    }
    const allPrec: number[] = [];
    for (let h = 0; h < 24; h++) {
      if (h < hourOffset) {
        for (let m = 0; m < 6; m++) {
          const idx = h * 6 + m;
          const rawVal = graph.precipitation10m?.[idx] ?? 0;
          const val = rawVal > 100 || rawVal < 0 ? 0 : rawVal;
          if (val > 0) allPrec.push(val);
        }
      } else {
        const idx = Math.floor(h - hourOffset);
        const rawVal = graph.precipitation1h?.[idx] ?? 0;
        const val = rawVal > 100 || rawVal < 0 ? 0 : rawVal;
        if (val > 0) allPrec.push(val);
      }
    }
    maxPrec = Math.ceil(Math.max(0, ...allPrec) / rowCount) * rowCount;
    if (maxPrec === 0) maxPrec = rowCount;
  }

  const precipLabels = Array.from({ length: rowCount + 1 }, (_, i) => {
    const pVal = Math.round((maxPrec - (maxPrec / rowCount) * i) * 10) / 10;
    return `${pVal}mm`;
  });

  const maxRainLabelW = showRightPrecipAxis
    ? Math.max(
        ...precipLabels.map((lbl) =>
          Math.ceil(measureUnifiedTextWidth(lbl, rainAxisFont, autoAxis))
        )
      )
    : 0;
  const rightAxisW = showRightPrecipAxis
    ? rainAxisFont.widthMode === 'fixed' && rainAxisFont.fixedWidth
      ? Math.min(80, Math.max(16, rainAxisFont.fixedWidth))
      : Math.min(Math.floor(W * 0.3), Math.max(26, maxRainLabelW + 7))
    : 6;

  const gx = leftAxisW;
  const gw = Math.max(24, W - leftAxisW - rightAxisW);

  // 1. 3h Icons Row
  const allIcons = (graph.weatherIcon3h ?? []).slice(0, 8);
  const iconHitBoxes: TextHitBox[] = [];
  let iconsSvg = '';
  if (showIconsRow && allIcons.length > 0) {
    const step = allIcons.length >= iconCount ? Math.max(1, Math.floor(8 / iconCount)) : 1;
    const picked: number[] = [];
    for (let i = 0; i < 8; i += step) {
      if (allIcons[i] !== undefined) picked.push(allIcons[i]);
    }
    const slotW = gw / picked.length;
    const actualIconSz = reqIconSize === 'auto' ? Math.min(iconSz, Math.max(12, Math.floor(slotW))) : reqIconSize;
    iconsSvg = picked
      .map((iconId, pos) => {
        const ix = Math.round(gx + pos * slotW + (slotW - actualIconSz) / 2);
        iconHitBoxes.push({
          fieldKey: 'iconSize',
          label: '3h Icon Size',
          kind: 'icon',
          x: ix,
          y: 2,
          width: actualIconSz,
          height: actualIconSz,
        });
        return renderWeatherIcon(iconId, ix, 2, actualIconSz, colorMode);
      })
      .join('');
  }

  // 2. Temperature spline (0..24h)
  const rawTemps = (graph.temperatureMean1h ?? []).slice(0, 25);
  if (rawTemps.length === 24) rawTemps.push(rawTemps[23]);
  let lastValid = 0;
  let validTemps = rawTemps.map((t) => {
    if (!Number.isFinite(t) || t > 100 || t < -100) {
      return lastValid;
    }
    lastValid = t;
    return t;
  });
  if (validTemps.length === 0) {
    const today = data.forecast[0];
    validTemps = today ? [today.temperatureMin, today.temperatureMax] : [0, 5];
  }

  const maxT = Math.max(...validTemps);
  const minT = Math.min(...validTemps);
  const { maxTempAxis, tempDiff, step } = computeTempAxisBounds(minT, maxT, rowCount);
  const tempPath = buildMonotoneSplinePath(validTemps, gx, gy, gw, gh, maxTempAxis, tempDiff);

  // 3. Precipitation bars
  let barsSvg = '';
  if (showPrecipBars) {
    const bars: { x: number; val: number; width: number }[] = [];

    for (let h = 0; h < 24; h++) {
      if (h < hourOffset) {
        const colW = gw / 24 / 6;
        const barW = Math.max(colW - 0.5, 1);
        for (let m = 0; m < 6; m++) {
          const idx = h * 6 + m;
          const rawVal = graph.precipitation10m?.[idx] ?? 0;
          const val = rawVal > 100 || rawVal < 0 ? 0 : rawVal;
          if (val > 0) {
            bars.push({ x: gx + (h * 6 + m) * colW, val, width: barW });
          }
        }
      } else {
        const colW = gw / 24;
        const barW = Math.max(colW - 1, 1);
        const idx = Math.floor(h - hourOffset);
        const rawVal = graph.precipitation1h?.[idx] ?? 0;
        const val = rawVal > 100 || rawVal < 0 ? 0 : rawVal;
        if (val > 0) {
          bars.push({ x: gx + h * colW, val, width: barW });
        }
      }
    }

    const precipFill = colorMode === 'bwr' && bg !== 'black' ? '#000000' : `url(#${patternId})`;
    const precipStroke = colorMode === 'bw' || bg === 'black' ? ` stroke="${ink}" stroke-width="0.7"` : '';
    barsSvg = bars
      .map((b) => {
        const bh = Math.max(Math.round((b.val / maxPrec) * gh), 2);
        const by = gy + gh - bh;
        return `<rect x="${Math.round(b.x)}" y="${by}" width="${Math.max(1, Math.round(b.width))}" height="${bh}" fill="${precipFill}"${precipStroke} shape-rendering="crispEdges"/>`;
      })
      .join('');
  }

  // 4. Grid & Y-axis labels
  const hitBoxes: TextHitBox[] = [
    ...iconHitBoxes,
    { fieldKey: 'tempAxisFont', label: 'Temp Axis Font', x: 0, y: gy, width: leftAxisW, height: gh },
  ];
  if (showRightPrecipAxis) {
    hitBoxes.push({ fieldKey: 'rainAxisFont', label: 'Rain Axis Font', x: gx + gw, y: gy, width: rightAxisW, height: gh });
  }

  const rowH = gh / rowCount;
  let gridSvg = '';
  for (let i = 0; i <= rowCount; i++) {
    const y = Math.round(gy + i * rowH);
    const tVal = maxTempAxis - step * i;
    const isBottom = i === rowCount;
    gridSvg += `<line x1="${gx}" y1="${y}" x2="${gx + gw}" y2="${y}" stroke="${ink}" stroke-width="1"${isBottom ? '' : ' stroke-dasharray="2,3"'} shape-rendering="crispEdges"/>`;
    const labelY = y + Math.round(effTempAxis.fontSize * 0.35);
    gridSvg += renderUnifiedText({
      boxX: 1,
      boxY: y - Math.round(effTempAxis.fontSize / 2),
      boxW: Math.max(10, leftAxisW - 5),
      boxH: effTempAxis.fontSize,
      baselineY: labelY,
      text: `${tVal}°`,
      font: tempAxisFont,
      autoSizePx: autoAxis,
      background: bg,
      colorMode,
      fallbackColor: 'red',
    }).svg;
    if (showRightPrecipAxis) {
      const rainLabelY = y + Math.round(effRainAxis.fontSize * 0.35);
      gridSvg += renderUnifiedText({
        boxX: gx + gw + 4,
        boxY: y - Math.round(effRainAxis.fontSize / 2),
        boxW: Math.max(10, rightAxisW - 5),
        boxH: effRainAxis.fontSize,
        baselineY: rainLabelY,
        text: precipLabels[i],
        font: rainAxisFont,
        autoSizePx: autoAxis,
        background: bg,
        colorMode,
      }).svg;
    }
  }

  // 5. X-axis labels
  let bottomLabels = '';
  if (showTimeAxis) {
    const bottomY = gy + gh + effTimeAxis.fontSize + 4;
    const slotW = Math.max(24, Math.floor(gw / 4));
    bottomLabels = [0, 6, 12, 18, 24]
      .map((hr) => {
        const lx = Math.round(gx + (hr / 24) * gw);
        const align = hr === 0 ? 'left' : hr === 24 ? 'right' : 'center';
        const boxX = hr === 0 ? lx : hr === 24 ? lx - slotW : Math.round(lx - slotW / 2);
        const label = W < 280 ? `${String(hr).padStart(2, '0')}` : `${String(hr).padStart(2, '0')}:00`;
        return renderUnifiedText({
          boxX,
          boxY: gy + gh + 3,
          boxW: slotW,
          boxH: effTimeAxis.fontSize + 2,
          baselineY: bottomY,
          text: label,
          font: { ...timeAxisFont, align },
          autoSizePx: autoAxis,
          background: bg,
          colorMode,
        }).svg;
      })
      .join('');
    hitBoxes.push({
      fieldKey: 'timeAxisFont',
      label: 'Time Axis Font',
      x: gx,
      y: gy + gh + 1,
      width: gw,
      height: Math.max(12, H - (gy + gh + 1)),
    });
  }

  const splineSvg = tempPath
    ? `<path d="${tempPath}" fill="none" stroke="${bgHex}" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round"/><path d="${tempPath}" fill="none" stroke="${accent}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
    : '';

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${autoAxis === 10 ? PIXEL_FONT_10 : PIXEL_FONT_12}">
      <defs>
        <pattern id="${patternId}" width="4" height="4" patternUnits="userSpaceOnUse">
          <rect width="4" height="4" fill="${bgHex}"/>
          <path d="M0,4 L4,0" stroke="${ink}" stroke-width="1"/>
        </pattern>
      </defs>
      <rect width="${W}" height="${H}" fill="${bgHex}"/>
      ${iconsSvg}
      ${gridSvg}
      ${barsSvg}
      ${splineSvg}
      ${bottomLabels}
    </svg>`,
    hitBoxes,
  };
}
