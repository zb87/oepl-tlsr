import { normalizeFontConfig } from '../../../shared/fonts.js';
import type { ColorVariant, FontConfig, TextHitBox, TileBgColor } from '../../../shared/types.js';
import {
  diffCalendarDays,
  getZonedDateParts,
  parseStrictIsoDate,
  type CalendarDateParts,
} from '../../utils/datetime.js';
import {
  PIXEL_FONT_12,
  escapeXml,
  measureUnifiedTextWidth,
  renderUnifiedText,
  resolveAccentHex,
  resolveBackgroundHex,
  resolveEffectiveFont,
  resolveInkHex,
  truncateUnifiedText,
  type TileRenderRect,
} from '../sdk.js';

export type CountdownLocale = 'en' | 'zh-CN' | 'de';
export type CountdownPastMode = 'count_up' | 'clamp_zero' | 'done_label';

export interface CountdownData {
  nowIso: string;
  isMock?: boolean;
  mockDeltaDays?: number;
}

export const COUNTDOWN_DEFAULT_FONTS = {
  titleFont: {
    family: 'pixel-12',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
  numberFont: {
    family: 'dejavu-sans',
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
  metaFont: {
    family: 'pixel-10',
    size: 'auto',
    color: 'auto',
    bold: false,
    align: 'center',
    widthMode: 'auto',
  } satisfies FontConfig,
};

interface LocaleStrings {
  daysLeft: string;
  dayLeft: string;
  daysLeftShort: string;
  today: string;
  todayUnit: string;
  daysAgo: string;
  dayAgo: string;
  passed: string;
  invalidDate: string;
  monthsShort: string[];
}

const LOCALE_COPY: Record<CountdownLocale, LocaleStrings> = {
  en: {
    daysLeft: 'DAYS LEFT',
    dayLeft: 'DAY LEFT',
    daysLeftShort: 'd',
    today: 'TODAY',
    todayUnit: 'D-DAY',
    daysAgo: 'DAYS AGO',
    dayAgo: 'DAY AGO',
    passed: 'PASSED',
    invalidDate: 'Set Target Date',
    monthsShort: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  },
  'zh-CN': {
    daysLeft: '天后',
    dayLeft: '天后',
    daysLeftShort: '天',
    today: '今天',
    todayUnit: '就是今天',
    daysAgo: '天前',
    dayAgo: '天前',
    passed: '已过期',
    invalidDate: '请设置目标日期',
    monthsShort: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
  },
  de: {
    daysLeft: 'TAGE',
    dayLeft: 'TAG',
    daysLeftShort: 'T',
    today: 'HEUTE',
    todayUnit: 'STICHTAG',
    daysAgo: 'TAGE HER',
    dayAgo: 'TAG HER',
    passed: 'VORBEI',
    invalidDate: 'Datum setzen',
    monthsShort: ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'],
  },
};

export function normalizeCountdownLocale(raw: unknown): CountdownLocale {
  return raw === 'zh-CN' || raw === 'de' || raw === 'en' ? raw : 'en';
}

export function normalizePastMode(raw: unknown): CountdownPastMode {
  return raw === 'clamp_zero' || raw === 'done_label' || raw === 'count_up' ? raw : 'count_up';
}

export function normalizeImminentDays(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 3;
  return Math.max(0, Math.min(30, Math.round(n)));
}

export function resolveCountdownRefIsoDate(
  data: CountdownData | undefined,
  ctx: { now: Date; timezone: string }
): string {
  if (data?.isMock && typeof data.mockDeltaDays === 'number' && Number.isFinite(data.mockDeltaDays)) {
    return `mock-delta:${Math.round(data.mockDeltaDays)}`;
  }
  const refDate = data?.isMock && data.nowIso ? new Date(data.nowIso) : ctx.now;
  return getZonedDateParts(refDate, ctx.timezone).isoDate;
}

export interface CountdownComputed {
  valid: boolean;
  target: CalendarDateParts | null;
  rawDeltaDays: number;
  heroText: string;
  unitText: string;
  stripBadgeText: string;
  isDDay: boolean;
  isImminent: boolean;
  isPast: boolean;
  formattedTargetDate: string;
}

function formatTargetDateText(
  target: CalendarDateParts,
  locale: CountdownLocale,
  compact: boolean
): string {
  if (compact) return target.isoDate;
  if (locale === 'zh-CN') return `${target.year}年${target.month}月${target.day}日`;
  const mon = LOCALE_COPY[locale].monthsShort[target.month - 1] ?? String(target.month);
  if (locale === 'de') return `${target.day}. ${mon} ${target.year}`;
  return `${mon} ${target.day}, ${target.year}`;
}

export function computeCountdownState(
  data: CountdownData | undefined,
  config: Record<string, unknown>,
  ctx: { now: Date; timezone: string },
  compactDate = false
): CountdownComputed {
  const locale = normalizeCountdownLocale(config.locale);
  const copy = LOCALE_COPY[locale];
  const pastMode = normalizePastMode(config.pastMode);
  const highlightImminent = config.highlightImminent !== false;
  const imminentDays = normalizeImminentDays(config.imminentDays ?? 3);
  const target = parseStrictIsoDate(config.targetDate);

  if (!target) {
    return {
      valid: false,
      target: null,
      rawDeltaDays: 0,
      heroText: '—',
      unitText: copy.invalidDate,
      stripBadgeText: '—',
      isDDay: false,
      isImminent: false,
      isPast: false,
      formattedTargetDate: '',
    };
  }

  let rawDeltaDays: number;
  if (data?.isMock && typeof data.mockDeltaDays === 'number' && Number.isFinite(data.mockDeltaDays)) {
    rawDeltaDays = Math.round(data.mockDeltaDays);
  } else {
    const refDate = data?.isMock && data.nowIso ? new Date(data.nowIso) : ctx.now;
    const today = getZonedDateParts(refDate, ctx.timezone);
    rawDeltaDays = diffCalendarDays(today, target);
  }

  const isDDay = rawDeltaDays === 0;
  const isPast = rawDeltaDays < 0;
  // Raw delta drives highlight so pastMode='clamp_zero' on past dates never flashes as D-Day
  const isImminent = highlightImminent && rawDeltaDays >= 0 && rawDeltaDays <= imminentDays;

  let heroText: string;
  let unitText: string;
  let stripBadgeText: string;

  if (rawDeltaDays > 0) {
    heroText = String(rawDeltaDays);
    unitText = rawDeltaDays === 1 ? copy.dayLeft : copy.daysLeft;
    stripBadgeText = `${rawDeltaDays}${copy.daysLeftShort}`;
  } else if (rawDeltaDays === 0) {
    heroText = copy.today;
    unitText = copy.todayUnit;
    stripBadgeText = copy.today;
  } else {
    const elapsed = Math.abs(rawDeltaDays);
    if (pastMode === 'clamp_zero') {
      heroText = '0';
      unitText = copy.daysLeft;
      stripBadgeText = `0${copy.daysLeftShort}`;
    } else if (pastMode === 'done_label') {
      heroText = copy.passed;
      unitText = '';
      stripBadgeText = copy.passed;
    } else {
      heroText = `+${elapsed}`;
      unitText = elapsed === 1 ? copy.dayAgo : copy.daysAgo;
      stripBadgeText = `+${elapsed}${copy.daysLeftShort}`;
    }
  }

  return {
    valid: true,
    target,
    rawDeltaDays,
    heroText,
    unitText,
    stripBadgeText,
    isDDay,
    isImminent,
    isPast,
    formattedTargetDate: formatTargetDateText(target, locale, compactDate),
  };
}

interface HighlightPalette {
  usePill: boolean;
  pillFill: string;
  textColorOption: 'black' | 'white' | 'red';
  inkHex: string;
}

/**
 * Resolves crisp, high-contrast foreground/pill colors across all 6 combinations of
 * background (`white`/`black`/`red`) × colorMode (`bw`/`bwr`).
 */
function resolveHighlightPalette(
  bg: TileBgColor,
  colorMode: ColorVariant,
  isImminent: boolean,
  isDDay: boolean,
  preferPill: boolean
): HighlightPalette {
  const defaultInk = resolveInkHex('auto', bg, colorMode);
  const defaultColorOpt: 'black' | 'white' = defaultInk === '#FFFFFF' ? 'white' : 'black';

  if (!isImminent) {
    return {
      usePill: false,
      pillFill: 'none',
      textColorOption: defaultColorOpt,
      inkHex: defaultInk,
    };
  }

  if (colorMode === 'bwr') {
    if (bg === 'red') {
      // On red background in BWR, a crisp white pill with red text pops cleanly
      return {
        usePill: true,
        pillFill: '#FFFFFF',
        textColorOption: 'red',
        inkHex: '#FF0000',
      };
    }
    // On white or black background in BWR: solid red pill on D-Day/strip, bold red ink for imminent
    if (isDDay || preferPill) {
      return {
        usePill: true,
        pillFill: '#FF0000',
        textColorOption: 'white',
        inkHex: '#FFFFFF',
      };
    }
    return {
      usePill: false,
      pillFill: 'none',
      textColorOption: 'red',
      inkHex: '#FF0000',
    };
  }

  // BW mode (note: 'red' background renders as black in BW)
  if (bg === 'white') {
    return {
      usePill: true,
      pillFill: '#000000',
      textColorOption: 'white',
      inkHex: '#FFFFFF',
    };
  }
  return {
    usePill: true,
    pillFill: '#FFFFFF',
    textColorOption: 'black',
    inkHex: '#000000',
  };
}

function fitHeroFontSize(
  text: string,
  font: FontConfig,
  maxWidth: number,
  maxHeight: number
): number {
  const ceiling = Math.max(12, Math.min(72, Math.floor(maxHeight)));
  if (font.size !== 'auto') {
    return Math.max(10, Math.min(72, font.size));
  }
  const candidates = [64, 56, 48, 42, 36, 32, 28, 24, 20, 18, 16, 14, 12];
  for (const sz of candidates) {
    if (sz > ceiling) continue;
    const w = measureUnifiedTextWidth(text, { ...font, size: sz }, sz);
    if (w <= maxWidth) return sz;
  }
  return 12;
}

function pickSubtitlePixelSize(w: number, h: number): 10 | 12 | 16 {
  if (w >= 260 && h >= 180) return 16;
  if (w >= 140 && h >= 110) return 12;
  return 10;
}

export function renderCountdownCardTile(
  data: CountdownData | undefined,
  rect: TileRenderRect,
  config: Record<string, unknown>,
  ctx: { now: Date; timezone: string }
): { svg: string; hitBoxes: TextHitBox[] } {
  const W = rect.width;
  const H = rect.height;
  const bgHex = resolveBackgroundHex(rect.background, rect.colorMode);
  const inkHex = resolveInkHex('auto', rect.background, rect.colorMode);
  const accentHex = resolveAccentHex(rect.background, rect.colorMode);

  const titleText = String(config.title ?? 'New Year').trim();
  const showUnit = config.showUnit !== false;
  const showTargetDate = config.showTargetDate !== false;

  const titleFont = normalizeFontConfig(config.titleFont, COUNTDOWN_DEFAULT_FONTS.titleFont);
  const numberFont = normalizeFontConfig(config.numberFont, COUNTDOWN_DEFAULT_FONTS.numberFont);
  const metaFont = normalizeFontConfig(config.metaFont, COUNTDOWN_DEFAULT_FONTS.metaFont);

  const isStrip = H < 64 && W >= H * 2.2;
  const isCompact = !isStrip && (H < 110 || W < 120);
  const computed = computeCountdownState(data, config, ctx, W < 160 || isStrip);

  const parts: string[] = [];
  const hitBoxes: TextHitBox[] = [];

  if (!computed.valid) {
    const pad = Math.min(8, Math.max(2, Math.floor(Math.min(W, H) * 0.06)));
    const innerW = Math.max(10, W - pad * 2);
    const titleOut = renderUnifiedText({
      boxX: pad,
      boxY: Math.max(2, Math.round(H * 0.25)),
      boxW: innerW,
      boxH: 16,
      text: titleText || 'Countdown',
      font: titleFont,
      autoSizePx: H >= 80 ? 12 : 10,
      background: rect.background,
      colorMode: rect.colorMode,
    });
    const msgOut = renderUnifiedText({
      boxX: pad,
      boxY: Math.round(H * 0.56),
      boxW: innerW,
      boxH: 14,
      text: computed.unitText,
      font: metaFont,
      autoSizePx: 10,
      background: rect.background,
      colorMode: rect.colorMode,
      fallbackColor: accentHex === '#FF0000' ? 'red' : 'auto',
    });
    parts.push(
      `<rect x="1" y="1" width="${Math.max(1, W - 2)}" height="${Math.max(1, H - 2)}" fill="none" stroke="${accentHex}" stroke-width="1" stroke-dasharray="3 3" shape-rendering="crispEdges"/>`,
      titleOut.svg,
      msgOut.svg
    );
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">
      <rect width="${W}" height="${H}" fill="${bgHex}"/>
      ${parts.join('\n')}
    </svg>`;
    return { svg, hitBoxes };
  }

  // ── Mode 1: Horizontal Strip ─────────────────────────────────────────
  if (isStrip) {
    const padX = Math.max(4, Math.min(10, Math.round(W * 0.025)));
    const badgeLabel = showUnit ? computed.stripBadgeText : computed.heroText;
    const maxBadgeW = Math.max(36, Math.round(W * 0.42));
    const badgeFontSize = fitHeroFontSize(badgeLabel, numberFont, maxBadgeW - 12, Math.max(12, H - 10));
    const stripNumFont: FontConfig = {
      ...numberFont,
      align: 'center',
      size: numberFont.size === 'auto' ? badgeFontSize : numberFont.size,
    };
    const measuredBadgeTextW = Math.min(
      maxBadgeW - 8,
      Math.ceil(measureUnifiedTextWidth(badgeLabel, stripNumFont, badgeFontSize))
    );
    const pillPadX = computed.isImminent ? 7 : 2;
    const badgeBoxW = Math.min(maxBadgeW, measuredBadgeTextW + pillPadX * 2);
    const badgeBoxH = Math.min(H - 4, badgeFontSize + (computed.isImminent ? 8 : 4));
    const badgeX = Math.max(padX, W - padX - badgeBoxW);
    const badgeY = Math.round((H - badgeBoxH) / 2);

    const hl = resolveHighlightPalette(rect.background, rect.colorMode, computed.isImminent, computed.isDDay, true);
    if (hl.usePill) {
      parts.push(
        `<rect x="${badgeX}" y="${badgeY}" width="${badgeBoxW}" height="${badgeBoxH}" rx="3" fill="${hl.pillFill}" shape-rendering="crispEdges"/>`
      );
    }

    const effectiveNumBg: TileBgColor = hl.usePill
      ? hl.pillFill === '#FF0000'
        ? 'red'
        : hl.pillFill === '#000000'
          ? 'black'
          : 'white'
      : rect.background;
    const effectiveNumFont: FontConfig =
      numberFont.color === 'auto' ? { ...stripNumFont, color: hl.textColorOption } : stripNumFont;
    const numOut = renderUnifiedText({
      boxX: badgeX,
      boxY: badgeY,
      boxW: badgeBoxW,
      boxH: badgeBoxH,
      text: badgeLabel,
      font: effectiveNumFont,
      autoSizePx: badgeFontSize,
      background: effectiveNumBg,
      colorMode: rect.colorMode,
    });
    parts.push(numOut.svg);
    hitBoxes.push({
      fieldKey: 'numberFont',
      label: 'Countdown Number Font',
      x: badgeX,
      y: badgeY,
      width: badgeBoxW,
      height: badgeBoxH,
    });

    const leftW = Math.max(16, badgeX - padX - 6);
    const showDateInStrip = showTargetDate && H >= 42 && computed.formattedTargetDate.length > 0;
    const stripTitleFont: FontConfig = {
      ...titleFont,
      align: titleFont.align === 'center' ? 'left' : titleFont.align,
    };
    const stripMetaFont: FontConfig = {
      ...metaFont,
      align: metaFont.align === 'center' ? 'left' : metaFont.align,
    };

    if (titleText) {
      const tAuto: 10 | 12 | 16 = H >= 46 ? 12 : 10;
      const tY = showDateInStrip ? Math.max(2, Math.round(H * 0.14)) : Math.round((H - tAuto) / 2);
      const tH = showDateInStrip ? Math.round(H * 0.44) : tAuto + 4;
      const tOut = renderUnifiedText({
        boxX: padX,
        boxY: tY,
        boxW: leftW,
        boxH: tH,
        text: titleText,
        font: stripTitleFont,
        autoSizePx: tAuto,
        background: rect.background,
        colorMode: rect.colorMode,
      });
      parts.push(tOut.svg);
      hitBoxes.push({
        fieldKey: 'titleFont',
        label: 'Event Title Font',
        x: padX,
        y: Math.max(0, tY - 1),
        width: leftW,
        height: Math.max(14, tH),
      });
    }

    if (showDateInStrip) {
      const dY = Math.round(H * 0.58);
      const dH = Math.max(12, H - dY - 2);
      const dOut = renderUnifiedText({
        boxX: padX,
        boxY: dY,
        boxW: leftW,
        boxH: dH,
        text: computed.formattedTargetDate,
        font: stripMetaFont,
        autoSizePx: 10,
        background: rect.background,
        colorMode: rect.colorMode,
      });
      parts.push(dOut.svg);
      hitBoxes.push({
        fieldKey: 'metaFont',
        label: 'Subtitle & Unit Font',
        x: padX,
        y: dY,
        width: leftW,
        height: dH,
      });
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">
      <rect width="${W}" height="${H}" fill="${bgHex}"/>
      ${parts.join('\n')}
    </svg>`;
    return { svg, hitBoxes };
  }

  // ── Mode 2 & 3: Compact Card & Standard Hero Card ────────────────────
  const padX = Math.max(4, Math.min(14, Math.round(W * 0.05)));
  const padY = Math.max(4, Math.min(12, Math.round(H * 0.05)));
  const innerW = Math.max(16, W - padX * 2);

  const hasTitle = titleText.length > 0;
  const hasUnit = showUnit && computed.unitText.length > 0;
  const hasDate = showTargetDate && computed.formattedTargetDate.length > 0 && (!isCompact || H >= 84);

  const titleAutoPx: 10 | 12 | 16 = isCompact ? 10 : pickSubtitlePixelSize(W, H);
  const metaAutoPx: 10 | 12 | 16 = isCompact ? 10 : H >= 170 && W >= 220 ? 12 : 10;

  const effTitle = resolveEffectiveFont(titleFont, titleAutoPx, titleText);
  const effMeta = resolveEffectiveFont(metaFont, metaAutoPx, computed.unitText || computed.formattedTargetDate);

  const titleBandH = hasTitle ? effTitle.fontSize + (isCompact ? 4 : 8) : 0;
  const showDivider = hasTitle && !isCompact && H >= 135;
  const dividerGap = showDivider ? 7 : hasTitle ? 3 : 0;
  const unitBandH = hasUnit ? effMeta.fontSize + (isCompact ? 3 : 6) : 0;
  const dateBandH = hasDate ? effMeta.fontSize + (isCompact ? 4 : 8) : 0;

  const reservedH = padY * 2 + titleBandH + dividerGap + unitBandH + dateBandH;
  const heroAvailH = Math.max(16, H - reservedH);

  const hl = resolveHighlightPalette(rect.background, rect.colorMode, computed.isImminent, computed.isDDay, false);
  const pillExtraW = hl.usePill ? (isCompact ? 12 : 18) : 0;
  const pillExtraH = hl.usePill ? (isCompact ? 6 : 10) : 0;

  const heroFontSize = fitHeroFontSize(
    computed.heroText,
    numberFont,
    Math.max(16, innerW - pillExtraW),
    Math.max(12, heroAvailH - pillExtraH)
  );
  const effNum = resolveEffectiveFont(numberFont, heroFontSize, computed.heroText);
  const heroVisualH = effNum.fontSize + pillExtraH;

  // Vertical layout: Title pinned near top, Date pinned near bottom, Hero + Unit centered in middle zone
  let middleTop = padY;
  if (hasTitle) {
    const tOut = renderUnifiedText({
      boxX: padX,
      boxY: padY,
      boxW: innerW,
      boxH: titleBandH,
      text: titleText,
      font: titleFont,
      autoSizePx: titleAutoPx,
      background: rect.background,
      colorMode: rect.colorMode,
    });
    parts.push(tOut.svg);
    hitBoxes.push({
      fieldKey: 'titleFont',
      label: 'Event Title Font',
      x: padX,
      y: padY,
      width: innerW,
      height: Math.max(14, titleBandH),
    });
    middleTop = padY + titleBandH;

    if (showDivider) {
      const ruleY = Math.round(middleTop + 2);
      const ruleW = Math.max(24, Math.min(innerW, Math.round(innerW * 0.72)));
      const ruleX = Math.round((W - ruleW) / 2);
      parts.push(
        `<line x1="${ruleX}" y1="${ruleY}" x2="${ruleX + ruleW}" y2="${ruleY}" stroke="${computed.isImminent ? accentHex : inkHex}" stroke-width="1" shape-rendering="crispEdges"/>`
      );
    }
    middleTop += dividerGap;
  }

  const middleBottom = H - padY - dateBandH;
  const middleH = Math.max(heroVisualH, middleBottom - middleTop);
  const unitGap = hasUnit ? (isCompact ? 2 : 5) : 0;
  const centerGroupH = heroVisualH + (hasUnit ? unitGap + effMeta.fontSize : 0);
  const heroTopY = Math.max(middleTop, Math.round(middleTop + (middleH - centerGroupH) / 2));

  // Render hero number (with optional pill when highlighted)
  const measuredHeroW = Math.min(
    Math.max(12, innerW - pillExtraW),
    Math.ceil(measureUnifiedTextWidth(computed.heroText, { ...numberFont, size: effNum.fontSize }, effNum.fontSize))
  );
  const pillW = Math.min(innerW, measuredHeroW + pillExtraW);
  const pillH = Math.min(middleH, heroVisualH);
  let pillX = padX;
  if (numberFont.align === 'center') pillX = Math.round(padX + (innerW - pillW) / 2);
  else if (numberFont.align === 'right') pillX = Math.max(padX, padX + innerW - pillW);

  if (hl.usePill) {
    parts.push(
      `<rect x="${pillX}" y="${heroTopY}" width="${pillW}" height="${pillH}" rx="${isCompact ? 3 : 4}" fill="${hl.pillFill}" shape-rendering="crispEdges"/>`
    );
  }

  const effectiveNumBg: TileBgColor = hl.usePill
    ? hl.pillFill === '#FF0000'
      ? 'red'
      : hl.pillFill === '#000000'
        ? 'black'
        : 'white'
    : rect.background;
  const effectiveNumFont: FontConfig =
    numberFont.color === 'auto' ? { ...numberFont, color: hl.textColorOption } : numberFont;

  const numOut = renderUnifiedText({
    boxX: hl.usePill ? pillX : padX,
    boxY: heroTopY,
    boxW: hl.usePill ? pillW : innerW,
    boxH: pillH,
    text: computed.heroText,
    font: effectiveNumFont,
    autoSizePx: heroFontSize,
    background: effectiveNumBg,
    colorMode: rect.colorMode,
  });
  parts.push(numOut.svg);
  hitBoxes.push({
    fieldKey: 'numberFont',
    label: 'Countdown Number Font',
    x: hl.usePill ? pillX : padX,
    y: heroTopY,
    width: hl.usePill ? pillW : innerW,
    height: Math.max(16, pillH),
  });

  // Render unit label below hero number
  if (hasUnit) {
    const unitY = heroTopY + pillH + unitGap;
    const unitH = Math.max(12, effMeta.fontSize + 2);
    const unitFallbackColor =
      computed.isImminent && !hl.usePill && rect.colorMode === 'bwr' && rect.background !== 'red'
        ? 'red'
        : 'auto';
    const uOut = renderUnifiedText({
      boxX: padX,
      boxY: unitY,
      boxW: innerW,
      boxH: unitH,
      text: computed.unitText,
      font: metaFont,
      autoSizePx: metaAutoPx,
      background: rect.background,
      colorMode: rect.colorMode,
      fallbackColor: unitFallbackColor,
    });
    parts.push(uOut.svg);
    hitBoxes.push({
      fieldKey: 'metaFont',
      label: 'Subtitle & Unit Font',
      x: padX,
      y: unitY,
      width: innerW,
      height: unitH,
    });
  }

  // Render target date subtitle at bottom
  if (hasDate) {
    const dateY = Math.max(heroTopY + pillH + (hasUnit ? unitGap + effMeta.fontSize + 2 : 2), H - padY - dateBandH);
    const dOut = renderUnifiedText({
      boxX: padX,
      boxY: dateY,
      boxW: innerW,
      boxH: dateBandH,
      text: truncateUnifiedText(computed.formattedTargetDate, innerW, metaFont, metaAutoPx),
      font: metaFont,
      autoSizePx: metaAutoPx,
      background: rect.background,
      colorMode: rect.colorMode,
    });
    parts.push(dOut.svg);
    if (!hasUnit) {
      hitBoxes.push({
        fieldKey: 'metaFont',
        label: 'Subtitle & Unit Font',
        x: padX,
        y: dateY,
        width: innerW,
        height: Math.max(12, dateBandH),
      });
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">
    <rect width="${W}" height="${H}" fill="${bgHex}"/>
    ${parts.join('\n')}
  </svg>`;

  return { svg, hitBoxes };
}
