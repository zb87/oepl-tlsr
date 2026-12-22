import crypto from 'node:crypto';
import { normalizeFontConfig } from '../../../shared/fonts.js';
import type { ConfigField, FontConfig, TextHitBox } from '../../../shared/types.js';
import { getZonedDateParts } from '../../utils/datetime.js';
import {
  PIXEL_FONT_12,
  measureUnifiedTextWidth,
  renderUnifiedText,
  resolveBackgroundHex,
  resolveEffectiveFont,
  resolveLineHeightPx,
  type EpaperPlugin,
  type TileRenderRect,
} from '../sdk.js';

export interface BasicWidgetsData {
  nowIso: string;
  isMock?: boolean;
}

type WidgetLocale = 'zh-CN' | 'en' | 'de';
type AlignY = 'top' | 'middle' | 'bottom';

const WEEKDAYS_LONG: Record<WidgetLocale, string[]> = {
  'zh-CN': ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  de: ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'],
};

const WEEKDAYS_SHORT: Record<WidgetLocale, string[]> = {
  'zh-CN': ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  de: ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'],
};

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_EN_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTHS_DE = [
  'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];

export const DEFAULT_CUSTOM_TEXT_FONT: FontConfig = {
  family: 'auto',
  size: 'auto',
  color: 'auto',
  bold: true,
  align: 'left',
  widthMode: 'auto',
};

export const DEFAULT_DATE_FONT: FontConfig = {
  family: 'auto',
  size: 'auto',
  color: 'auto',
  bold: true,
  align: 'left',
  widthMode: 'auto',
};

export const DEFAULT_REFRESH_TIME_FONT: FontConfig = {
  family: 'auto',
  size: 'auto',
  color: 'auto',
  bold: false,
  align: 'right',
  widthMode: 'auto',
};

function normLocale(raw: unknown): WidgetLocale {
  return raw === 'en' || raw === 'de' || raw === 'zh-CN' ? raw : 'zh-CN';
}

function normAlignY(raw: unknown, fallback: AlignY = 'middle'): AlignY {
  return raw === 'top' || raw === 'middle' || raw === 'bottom' ? raw : fallback;
}

function pickAutoFontSize(width: number, height: number, maxLines = 1, compactRole = false): number {
  const perLineH = Math.floor(height / Math.max(1, maxLines));
  if (compactRole) {
    if (perLineH >= 40 && width >= 140) return 16;
    if (perLineH >= 20) return 12;
    return 10;
  }
  if (perLineH >= 52 && width >= 300) return 36;
  if (perLineH >= 46 && width >= 240) return 32;
  if (perLineH >= 42 && width >= 180) return 28;
  if (perLineH >= 34 && width >= 120) return 24;
  if (perLineH >= 22 && width >= 80) return 16;
  if (perLineH >= 15) return 12;
  return 10;
}

function resolveFontConfigCompat(
  cfg: Record<string, unknown>,
  key: string,
  defaults: FontConfig
): FontConfig {
  const raw = cfg[key];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return normalizeFontConfig(raw, defaults);
  }
  return normalizeFontConfig(
    {
      size: cfg.fontSize,
      bold: cfg.bold,
      align: cfg.align,
      color: cfg.color,
    },
    defaults
  );
}

function renderTextBlockSvg(opts: {
  rect: TileRenderRect;
  lines: string[];
  font: FontConfig;
  fieldKey: string;
  fieldLabel: string;
  valign: AlignY;
  compactRole?: boolean;
}): { svg: string; hitBoxes: TextHitBox[] } {
  const { rect, lines, font, fieldKey, fieldLabel, valign, compactRole = false } = opts;
  const W = rect.width;
  const H = rect.height;
  const bgHex = resolveBackgroundHex(rect.background, rect.colorMode);

  const cleanLines = lines.length > 0 ? lines : [''];
  const padX = W >= 36 ? 2 : 0;
  const availW = Math.max(4, W - padX * 2);
  const boxW =
    font.widthMode === 'fixed' && font.fixedWidth
      ? Math.max(8, Math.min(availW, font.fixedWidth))
      : availW;

  let autoSize = pickAutoFontSize(W, H, cleanLines.length, compactRole);
  if (font.size === 'auto') {
    const candidates = compactRole ? [16, 12, 10] : [36, 32, 28, 24, 20, 16, 12, 10];
    const startIdx = candidates.findIndex((c) => c <= autoSize);
    const tryList = startIdx >= 0 ? candidates.slice(startIdx) : [10];
    for (const sz of tryList) {
      const fitsAll = cleanLines.every(
        (l) => measureUnifiedTextWidth(l, { ...font, size: sz }, sz) <= boxW
      );
      autoSize = sz;
      if (fitsAll) break;
    }
  }
  const effSample = resolveEffectiveFont(font, autoSize, cleanLines[0] || '');
  const rawSize = effSample.fontSize;

  let boxX = padX;
  if (boxW < availW) {
    if (font.align === 'center') boxX = Math.round((W - boxW) / 2);
    else if (font.align === 'right') boxX = Math.max(padX, W - padX - boxW);
  }

  const lineGap = Math.max(2, Math.round(rawSize * 0.25));
  const autoLineH = rawSize + lineGap;
  const lineH = resolveLineHeightPx(font, autoLineH);
  const maxFitLines = Math.max(1, Math.floor((H + Math.max(0, lineH - rawSize)) / Math.max(1, lineH)));
  const visibleLines = cleanLines.slice(0, maxFitLines);
  const blockH =
    typeof font.lineHeight === 'number'
      ? visibleLines.length * lineH
      : visibleLines.length * rawSize + Math.max(0, visibleLines.length - 1) * lineGap;

  const effectiveValign: AlignY =
    font.verticalAlign === 'top'
      ? 'top'
      : font.verticalAlign === 'bottom'
        ? 'bottom'
        : valign;

  let startTopY: number;
  if (effectiveValign === 'top') {
    startTopY = 2;
  } else if (effectiveValign === 'bottom') {
    startTopY = Math.max(0, H - blockH - 2);
  } else {
    startTopY = Math.max(0, Math.round((H - blockH) / 2));
  }

  const textSvgs = visibleLines
    .map((line, idx) => {
      const lineTop = startTopY + idx * lineH;
      const lineBoxH = typeof font.lineHeight === 'number' ? lineH : rawSize;
      const baseY = typeof font.lineHeight === 'number' ? undefined : Math.round(lineTop + rawSize * 0.85);
      return renderUnifiedText({
        boxX,
        boxY: lineTop,
        boxW,
        boxH: lineBoxH,
        ...(baseY !== undefined ? { baselineY: baseY } : {}),
        text: line,
        font,
        autoSizePx: autoSize,
        background: rect.background,
        colorMode: rect.colorMode,
      }).svg;
    })
    .join('');

  const measuredW = Math.min(
    boxW,
    Math.max(16, Math.ceil(Math.max(...visibleLines.map((l) => measureUnifiedTextWidth(l, font, autoSize)))) + 4)
  );
  const hitW = font.widthMode === 'fixed' ? boxW : Math.min(boxW, Math.max(measuredW, Math.min(boxW, 48)));
  const hitX =
    font.widthMode === 'fixed'
      ? boxX
      : font.align === 'center'
        ? Math.max(boxX, Math.round(boxX + (boxW - hitW) / 2))
        : font.align === 'right'
          ? Math.max(boxX, boxX + boxW - hitW)
          : boxX;
  const hitY = Math.max(0, Math.min(H - 8, startTopY - 2));
  const hitH = Math.min(H - hitY, Math.max(14, blockH + 4));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">
    <rect width="${W}" height="${H}" fill="${bgHex}"/>
    ${textSvgs}
  </svg>`;

  return {
    svg,
    hitBoxes: [{ fieldKey, label: fieldLabel, x: hitX, y: hitY, width: hitW, height: hitH }],
  };
}

const VALIGN_FIELD: ConfigField = {
  key: 'valign',
  label: 'Vertical Align',
  type: 'select',
  default: 'middle',
  options: [
    { value: 'top', label: 'Top' },
    { value: 'middle', label: 'Middle' },
    { value: 'bottom', label: 'Bottom' },
  ],
};

const LOCALE_FIELD: ConfigField = {
  key: 'locale',
  label: 'Language',
  type: 'select',
  default: 'zh-CN',
  options: [
    { value: 'zh-CN', label: '中文 (简体)' },
    { value: 'en', label: 'English' },
    { value: 'de', label: 'Deutsch' },
  ],
};

function formatDateByMode(now: Date, format: string, locale: WidgetLocale, timezone: string): string {
  const { year, month, day, weekday } = getZonedDateParts(now, timezone);
  if (format === 'iso') {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  if (format === 'weekday') {
    return WEEKDAYS_LONG[locale][weekday];
  }
  if (format === 'long') {
    if (locale === 'zh-CN') return `${year}年${month}月${day}日 ${WEEKDAYS_LONG['zh-CN'][weekday]}`;
    if (locale === 'de') return `${WEEKDAYS_LONG.de[weekday]}, ${day}. ${MONTHS_DE[month - 1]} ${year}`;
    return `${WEEKDAYS_LONG.en[weekday]}, ${MONTHS_EN_LONG[month - 1]} ${day}, ${year}`;
  }
  if (format === 'compact') {
    if (locale === 'zh-CN') return `${month}/${day} ${WEEKDAYS_SHORT['zh-CN'][weekday]}`;
    if (locale === 'de') return `${WEEKDAYS_SHORT.de[weekday]} ${day}.${month}.`;
    return `${WEEKDAYS_SHORT.en[weekday]} ${month}/${day}`;
  }
  // 'short'
  if (locale === 'zh-CN') return `${month}月${day}日 ${WEEKDAYS_SHORT['zh-CN'][weekday]}`;
  if (locale === 'de') return `${WEEKDAYS_SHORT.de[weekday]}, ${day}.${month}.${year}`;
  return `${WEEKDAYS_SHORT.en[weekday]}, ${MONTHS_EN[month - 1]} ${day}`;
}

function formatRefreshTimeByMode(
  now: Date,
  format: string,
  locale: WidgetLocale,
  prefix: string,
  timezone: string
): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const hh = get('hour') === '24' ? '00' : get('hour');
  const mm = get('minute');
  const ss = get('second');
  const mon = get('month');
  const day = get('day');

  let timeStr = `${hh}:${mm}`;
  if (format === 'HH:mm:ss') timeStr = `${hh}:${mm}:${ss}`;
  else if (format === 'MM-DD HH:mm') timeStr = `${mon}-${day} ${hh}:${mm}`;

  const cleanPrefix = prefix.trim();
  if (cleanPrefix) return `${cleanPrefix} ${timeStr}`;
  if (format === 'label') {
    if (locale === 'zh-CN') return `更新 ${hh}:${mm}`;
    if (locale === 'de') return `Stand ${hh}:${mm}`;
    return `Updated ${hh}:${mm}`;
  }
  return timeStr;
}

const basicWidgetsPlugin: EpaperPlugin<Record<string, unknown>, BasicWidgetsData> = {
  id: 'basic-widgets',
  name: 'Basic Widgets',
  version: '1.1.0',
  description: 'Lightweight building-block tiles for custom text, current date, and refresh timestamp.',
  globalConfigSchema: [],
  dataConfigSchema: [],
  mockScenarios: [
    {
      id: 'sample',
      label: 'Sample Clock (2026-12-14 09:30)',
      getData() {
        return {
          data: { nowIso: '2026-12-14T08:30:00.000Z', isMock: true },
          contentHash: 'clock-static',
          summary: 'Sample timestamp',
        };
      },
    },
  ],

  async fetchData() {
    // Elapsed wall-clock time is NOT treated as an underlying data change for layout skipping.
    return {
      data: { nowIso: new Date().toISOString() },
      contentHash: 'clock-static',
      summary: 'Clock / Date',
    };
  },

  tiles: [
    {
      id: 'custom-text',
      name: 'Custom Text',
      description: 'Displays static custom text with unified font styling and alignment.',
      recommendedDither: 0,
      defaultMinWidth: 60,
      defaultMinHeight: 20,
      configSchema: [
        {
          key: 'text',
          label: 'Text Content',
          type: 'string',
          default: 'E-Paper Hub',
          placeholder: 'Enter text (use \\n for line breaks)',
          help: 'Use \\n for multiple lines.',
        },
        {
          key: 'textFont',
          label: 'Text Font',
          type: 'font',
          default: DEFAULT_CUSTOM_TEXT_FONT,
        },
        VALIGN_FIELD,
      ],
      computeContentHash(_data, config) {
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              text: String(config.text ?? ''),
              textFont: resolveFontConfigCompat(config, 'textFont', DEFAULT_CUSTOM_TEXT_FONT),
              valign: String(config.valign ?? 'middle'),
            })
          )
          .digest('hex')
          .slice(0, 16);
      },
      render(_data, rect, config) {
        const rawText = String(config.text ?? 'E-Paper Hub').replace(/\\n/g, '\n');
        const lines = rawText.split('\n');
        const font = resolveFontConfigCompat(config, 'textFont', DEFAULT_CUSTOM_TEXT_FONT);
        const out = renderTextBlockSvg({
          rect,
          lines,
          font,
          fieldKey: 'textFont',
          fieldLabel: 'Text Font',
          valign: normAlignY(config.valign, 'middle'),
        });
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
    {
      id: 'date',
      name: 'Date',
      description: 'Displays the current calendar date and weekday in localized formats.',
      recommendedDither: 0,
      defaultMinWidth: 80,
      defaultMinHeight: 20,
      configSchema: [
        {
          key: 'format',
          label: 'Date Format',
          type: 'select',
          default: 'short',
          options: [
            { value: 'short', label: 'Short (12月14日 周一 / Mon, Dec 14)' },
            { value: 'long', label: 'Long (Full Year & Weekday)' },
            { value: 'compact', label: 'Compact (12/14 周一)' },
            { value: 'weekday', label: 'Weekday Only' },
            { value: 'iso', label: 'ISO (YYYY-MM-DD)' },
          ],
        },
        LOCALE_FIELD,
        {
          key: 'dateFont',
          label: 'Date Font',
          type: 'font',
          default: DEFAULT_DATE_FONT,
        },
        VALIGN_FIELD,
      ],
      computeContentHash(data, config, ctx) {
        const refDate = data?.isMock && data.nowIso ? new Date(data.nowIso) : ctx.now;
        const { isoDate } = getZonedDateParts(refDate, ctx.timezone);
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              isoDate,
              format: String(config.format ?? 'short'),
              locale: String(config.locale ?? 'zh-CN'),
              dateFont: resolveFontConfigCompat(config, 'dateFont', DEFAULT_DATE_FONT),
              valign: String(config.valign ?? 'middle'),
            })
          )
          .digest('hex')
          .slice(0, 16);
      },
      render(data, rect, config, ctx) {
        const refDate = data?.isMock && data.nowIso ? new Date(data.nowIso) : ctx.now;
        const locale = normLocale(config.locale);
        const text = formatDateByMode(refDate, String(config.format ?? 'short'), locale, ctx.timezone);
        const font = resolveFontConfigCompat(config, 'dateFont', DEFAULT_DATE_FONT);
        const out = renderTextBlockSvg({
          rect,
          lines: [text],
          font,
          fieldKey: 'dateFont',
          fieldLabel: 'Date Font',
          valign: normAlignY(config.valign, 'middle'),
        });
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
    {
      id: 'refresh-time',
      name: 'Refresh Time',
      description: 'Displays the timestamp of the last actual layout update (ignored during change checks).',
      recommendedDither: 0,
      defaultMinWidth: 54,
      defaultMinHeight: 18,
      configSchema: [
        {
          key: 'prefix',
          label: 'Prefix Label (Optional)',
          type: 'string',
          default: '',
          placeholder: 'e.g. Updated',
        },
        {
          key: 'format',
          label: 'Time Format',
          type: 'select',
          default: 'HH:mm',
          options: [
            { value: 'HH:mm', label: 'HH:mm (09:30)' },
            { value: 'label', label: 'Localized Label (更新 09:30 / Updated 09:30)' },
            { value: 'MM-DD HH:mm', label: 'MM-DD HH:mm (12-14 09:30)' },
            { value: 'HH:mm:ss', label: 'HH:mm:ss (09:30:00)' },
          ],
        },
        LOCALE_FIELD,
        {
          key: 'timeFont',
          label: 'Refresh Time Font',
          type: 'font',
          default: DEFAULT_REFRESH_TIME_FONT,
        },
        VALIGN_FIELD,
      ],
      computeContentHash(_data, config) {
        // Deliberately excludes `ctx.now` so advancing clock minutes alone never triggers a screen refresh.
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              prefix: String(config.prefix ?? ''),
              format: String(config.format ?? 'HH:mm'),
              locale: String(config.locale ?? 'zh-CN'),
              timeFont: resolveFontConfigCompat(config, 'timeFont', DEFAULT_REFRESH_TIME_FONT),
              valign: String(config.valign ?? 'middle'),
            })
          )
          .digest('hex')
          .slice(0, 16);
      },
      render(data, rect, config, ctx) {
        const refDate = data?.isMock && data.nowIso ? new Date(data.nowIso) : ctx.now;
        const locale = normLocale(config.locale);
        const text = formatRefreshTimeByMode(
          refDate,
          String(config.format ?? 'HH:mm'),
          locale,
          String(config.prefix ?? ''),
          ctx.timezone
        );
        const font = resolveFontConfigCompat(config, 'timeFont', DEFAULT_REFRESH_TIME_FONT);
        const out = renderTextBlockSvg({
          rect,
          lines: [text],
          font,
          fieldKey: 'timeFont',
          fieldLabel: 'Refresh Time Font',
          valign: normAlignY(config.valign, 'middle'),
          compactRole: true,
        });
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
  ],
};

export default basicWidgetsPlugin;
