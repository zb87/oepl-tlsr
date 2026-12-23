import type {
  FontColorOption,
  FontConfig,
  FontFamilyId,
  IconSizeValue,
  TextAlignOption,
  TextVerticalAlignOption,
  TextWidthMode,
} from './types.js';

export const FONT_FAMILY_OPTIONS: Array<{ value: FontFamilyId; label: string; hint?: string }> = [
  { value: 'auto', label: 'Auto (Smart Default)' },
  { value: 'pixel-10', label: 'Fusion Pixel 10px' },
  { value: 'pixel-12', label: 'Fusion Pixel 12px' },
  { value: 'pixel-13', label: 'WenQuanYi Bitmap Song 13px' },
  { value: 'pixel-14', label: 'WenQuanYi Bitmap Song 14px' },
  { value: 'pixel-15', label: 'WenQuanYi Bitmap Song 15px' },
  { value: 'unifont', label: 'Unifont 16px Pixel' },
  { value: 'dejavu-sans', label: 'DejaVu Sans (Vector)' },
  { value: 'noto-cjk', label: 'Noto Sans CJK SC (Vector)' },
];

export const FONT_SIZE_PRESETS = [10, 12, 13, 14, 15, 16, 20, 24, 28, 32] as const;

export const FONT_COLOR_OPTIONS: Array<{ value: FontColorOption; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'black', label: 'Black' },
  { value: 'red', label: 'Red (BWR)' },
  { value: 'white', label: 'White' },
];

export const DEFAULT_FONT_CONFIG: FontConfig = {
  family: 'auto',
  size: 'auto',
  color: 'auto',
  bold: false,
  align: 'left',
  verticalAlign: 'center',
  lineHeight: 'auto',
  widthMode: 'auto',
};

export function normalizeFontFamily(raw: unknown, fallback: FontFamilyId = 'auto'): FontFamilyId {
  if (
    raw === 'auto' ||
    raw === 'pixel-10' ||
    raw === 'pixel-12' ||
    raw === 'pixel-13' ||
    raw === 'pixel-14' ||
    raw === 'pixel-15' ||
    raw === 'unifont' ||
    raw === 'dejavu-sans' ||
    raw === 'noto-cjk'
  ) {
    return raw;
  }
  return fallback;
}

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
      family: normalizeFontFamily(base.family),
      size: normalizeFontSize(base.size),
      color: normalizeFontColor(base.color),
      bold: Boolean(base.bold),
      align: normalizeTextAlign(base.align),
      verticalAlign: normalizeTextVerticalAlign(base.verticalAlign),
      lineHeight: normalizeFontLineHeight(base.lineHeight),
      widthMode: normalizeTextWidthMode(base.widthMode),
      ...(base.widthMode === 'fixed' && base.fixedWidth !== undefined
        ? { fixedWidth: Math.max(12, Math.min(800, Math.round(base.fixedWidth))) }
        : {}),
    };
  }
  const obj = raw as Record<string, unknown>;
  const widthMode = normalizeTextWidthMode(obj.widthMode, base.widthMode);
  const rawFixed = obj.fixedWidth !== undefined ? Number(obj.fixedWidth) : base.fixedWidth;
  const fixedWidth =
    widthMode === 'fixed'
      ? Math.max(12, Math.min(800, Math.round(Number.isFinite(rawFixed) && (rawFixed ?? 0) > 0 ? Number(rawFixed) : 48)))
      : undefined;

  return {
    family: normalizeFontFamily(obj.family, base.family),
    size: normalizeFontSize(obj.size, base.size),
    color: normalizeFontColor(obj.color, base.color),
    bold: obj.bold !== undefined ? Boolean(obj.bold) : Boolean(base.bold),
    align: normalizeTextAlign(obj.align, base.align),
    verticalAlign: normalizeTextVerticalAlign(obj.verticalAlign, normalizeTextVerticalAlign(base.verticalAlign)),
    lineHeight: normalizeFontLineHeight(obj.lineHeight, normalizeFontLineHeight(base.lineHeight)),
    widthMode,
    ...(fixedWidth !== undefined ? { fixedWidth } : {}),
  };
}

export function formatFontSummary(raw: unknown, defaults: Partial<FontConfig> = {}): string {
  const f = normalizeFontConfig(raw, defaults);
  const famLabel =
    f.family === 'auto'
      ? 'Auto'
      : f.family === 'pixel-10'
        ? 'Pixel 10'
        : f.family === 'pixel-12'
          ? 'Pixel 12'
          : f.family === 'pixel-13'
            ? 'WQY 13'
            : f.family === 'pixel-14'
              ? 'WQY 14'
              : f.family === 'pixel-15'
                ? 'WQY 15'
                : f.family === 'unifont'
                  ? 'Unifont'
                  : f.family === 'dejavu-sans'
                    ? 'DejaVu'
                    : 'Noto CJK';
  const szLabel = f.size === 'auto' ? 'Auto' : `${f.size}px`;
  const parts: string[] = [famLabel, szLabel];
  if (typeof f.lineHeight === 'number') parts.push(`LH ${f.lineHeight}px`);
  if (f.bold) parts.push('Bold');
  if (f.color !== 'auto') parts.push(f.color[0].toUpperCase() + f.color.slice(1));
  parts.push(f.align[0].toUpperCase() + f.align.slice(1));
  if (f.verticalAlign && f.verticalAlign !== 'center') {
    parts.push(f.verticalAlign[0].toUpperCase() + f.verticalAlign.slice(1));
  }
  if (f.widthMode === 'fixed' && f.fixedWidth) parts.push(`${f.fixedWidth}px`);
  return parts.join(' · ');
}

export function bestFontFamilyForSize(size: number, currentFamily: FontFamilyId): FontFamilyId {
  if (size === 10) return 'pixel-10';
  if (size === 12) return 'pixel-12';
  if (size === 13) return 'pixel-13';
  if (size === 14) return 'pixel-14';
  if (size === 15) return 'pixel-15';
  if (size === 16) return 'unifont';
  if (
    currentFamily === 'pixel-10' ||
    currentFamily === 'pixel-12' ||
    currentFamily === 'pixel-13' ||
    currentFamily === 'pixel-14' ||
    currentFamily === 'pixel-15' ||
    currentFamily === 'unifont'
  ) {
    return 'auto';
  }
  return currentFamily;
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
