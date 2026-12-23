import type {
  FontColorOption,
  FontConfig,
  IconSizeValue,
  TextAlignOption,
  TextOverflowMode,
  TextVerticalAlignOption,
  TextWidthMode,
} from './types.js';

export const FONT_SIZE_PRESETS = [10, 12, 13, 14, 15, 16, 18, 20, 24, 28, 32] as const;

export const TEXT_OVERFLOW_OPTIONS: Array<{ value: TextOverflowMode; label: string }> = [
  { value: 'truncate', label: 'Ellipsis (…)' },
  { value: 'squeeze', label: 'Squeeze' },
  { value: 'shrink', label: 'Shrink Size' },
];

export const FONT_COLOR_OPTIONS: Array<{ value: FontColorOption; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'black', label: 'Black' },
  { value: 'red', label: 'Red (BWR)' },
  { value: 'white', label: 'White' },
];

export const DEFAULT_FONT_CONFIG: FontConfig = {
  size: 'auto',
  color: 'auto',
  bold: false,
  align: 'left',
  verticalAlign: 'center',
  lineHeight: 'auto',
  widthMode: 'auto',
  overflow: 'truncate',
};

export function normalizeFontSize(raw: unknown, fallback: 'auto' | number = 'auto'): 'auto' | number {
  if (raw === 'auto') return 'auto';
  if (raw === 'sm') return 10;
  if (raw === 'md') return 12;
  if (raw === 'lg') return 16;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) {
    return Math.max(8, Math.min(72, Math.round(n)));
  }
  return fallback;
}

export function normalizeFontColor(raw: unknown, fallback: FontColorOption = 'auto'): FontColorOption {
  if (raw === 'auto' || raw === 'black' || raw === 'red' || raw === 'white') {
    return raw;
  }
  return fallback;
}

export function normalizeTextAlign(raw: unknown, fallback: TextAlignOption = 'left'): TextAlignOption {
  if (raw === 'left' || raw === 'center' || raw === 'right') {
    return raw;
  }
  return fallback;
}

export function normalizeTextVerticalAlign(
  raw: unknown,
  fallback: TextVerticalAlignOption = 'center'
): TextVerticalAlignOption {
  if (raw === 'top' || raw === 'center' || raw === 'bottom') {
    return raw;
  }
  if (raw === 'middle') return 'center';
  return fallback;
}

export function normalizeFontLineHeight(
  raw: unknown,
  fallback: 'auto' | number = 'auto'
): 'auto' | number {
  if (raw === 'auto' || raw === '' || raw === null || raw === undefined) {
    return raw === 'auto' ? 'auto' : fallback;
  }
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) {
    return Math.max(8, Math.min(120, Math.round(n)));
  }
  return fallback;
}

export function normalizeTextWidthMode(raw: unknown, fallback: TextWidthMode = 'auto'): TextWidthMode {
  if (raw === 'fixed' || raw === 'auto') {
    return raw;
  }
  return fallback;
}

export function normalizeTextOverflow(
  raw: unknown,
  fallback: TextOverflowMode = 'truncate'
): TextOverflowMode {
  if (raw === 'truncate' || raw === 'squeeze' || raw === 'shrink') {
    return raw;
  }
  return fallback;
}

export function normalizeFontConfig(
  raw: unknown,
  defaults: Partial<FontConfig> = {}
): FontConfig {
  const base: FontConfig = {
    ...DEFAULT_FONT_CONFIG,
    ...defaults,
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      size: normalizeFontSize(base.size),
      color: normalizeFontColor(base.color),
      bold: Boolean(base.bold),
      align: normalizeTextAlign(base.align),
      verticalAlign: normalizeTextVerticalAlign(base.verticalAlign),
      lineHeight: normalizeFontLineHeight(base.lineHeight),
      widthMode: normalizeTextWidthMode(base.widthMode),
      overflow: normalizeTextOverflow(base.overflow),
      ...(base.widthMode === 'fixed' && base.fixedWidth !== undefined
        ? { fixedWidth: Math.max(12, Math.min(800, Math.round(base.fixedWidth))) }
        : {}),
    };
  }
  // Ignore any legacy `family` property persisted in older saved layouts.
  const obj = raw as Record<string, unknown>;
  const widthMode = normalizeTextWidthMode(obj.widthMode, base.widthMode);
  const rawFixed = obj.fixedWidth !== undefined ? Number(obj.fixedWidth) : base.fixedWidth;
  const fixedWidth =
    widthMode === 'fixed'
      ? Math.max(12, Math.min(800, Math.round(Number.isFinite(rawFixed) && (rawFixed ?? 0) > 0 ? Number(rawFixed) : 48)))
      : undefined;

  return {
    size: normalizeFontSize(obj.size, base.size),
    color: normalizeFontColor(obj.color, base.color),
    bold: obj.bold !== undefined ? Boolean(obj.bold) : Boolean(base.bold),
    align: normalizeTextAlign(obj.align, base.align),
    verticalAlign: normalizeTextVerticalAlign(obj.verticalAlign, normalizeTextVerticalAlign(base.verticalAlign)),
    lineHeight: normalizeFontLineHeight(obj.lineHeight, normalizeFontLineHeight(base.lineHeight)),
    widthMode,
    overflow: normalizeTextOverflow(obj.overflow, normalizeTextOverflow(base.overflow)),
    ...(fixedWidth !== undefined ? { fixedWidth } : {}),
  };
}

export function formatFontSummary(raw: unknown, defaults: Partial<FontConfig> = {}): string {
  const f = normalizeFontConfig(raw, defaults);
  const szLabel = f.size === 'auto' ? 'Auto' : `${f.size}px`;
  const parts: string[] = [szLabel];
  if (typeof f.lineHeight === 'number') parts.push(`LH ${f.lineHeight}px`);
  if (f.bold) parts.push('Bold');
  if (f.color !== 'auto') parts.push(f.color[0].toUpperCase() + f.color.slice(1));
  parts.push(f.align[0].toUpperCase() + f.align.slice(1));
  if (f.verticalAlign && f.verticalAlign !== 'center') {
    parts.push(f.verticalAlign[0].toUpperCase() + f.verticalAlign.slice(1));
  }
  if (f.overflow === 'squeeze') parts.push('Squeeze');
  else if (f.overflow === 'shrink') parts.push('Shrink');
  if (f.widthMode === 'fixed' && f.fixedWidth) parts.push(`${f.fixedWidth}px`);
  return parts.join(' · ');
}

export function normalizeIconSize(
  raw: unknown,
  fallback: IconSizeValue = 'auto',
  min = 8,
  max = 128
): IconSizeValue {
  if (raw === 'auto') return 'auto';
  if (raw === '' || raw === null || raw === undefined) {
    return fallback;
  }
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (Number.isFinite(n) && n > 0) {
    return Math.max(min, Math.min(max, Math.round(n)));
  }
  return fallback;
}

export function formatIconSizeSummary(
  raw: unknown,
  optimizedSizes: number[] = [],
  min = 8,
  max = 128
): string {
  const val = normalizeIconSize(raw, 'auto', min, max);
  if (val === 'auto') return 'Auto (Smart Fit)';
  return optimizedSizes.includes(val) ? `${val}px · Optimized` : `${val}px · Custom`;
}
