import { normalizeFontConfig, normalizeIconSize } from '../../shared/fonts.js';
import { hasFreeTypeGlyphs, measureFreeTypeTextWidth } from '../engine/freetypeText.js';
import type {
  ColorVariant,
  ConfigField,
  DitherMode,
  FontConfig,
  PluginLookupItem,
  PluginLookupResponse,
  PluginRecentPlaceDto,
  ScheduleConfig,
  TextHitBox,
  TileBgColor,
} from '../../shared/types.js';

export type {
  ColorVariant,
  ConfigField,
  DitherMode,
  FontConfig,
  PluginLookupItem,
  PluginLookupResponse,
  PluginRecentPlaceDto,
  ScheduleConfig,
  TextHitBox,
  TileBgColor,
};

export interface HaEntityLookupSummary {
  entityId: string;
  domain: string;
  friendlyName: string;
  state: string;
  unitOfMeasurement?: string;
}

export interface HaTodoItem {
  uid?: string;
  summary: string;
  status: string;
  due?: string;
  description?: string;
}

export interface PluginContext {
  timezone: string;
  signal?: AbortSignal;
  isTrigger?: boolean;
  dataDir?: string;
  getHaStates?: (opts?: {
    baseUrl?: string;
    accessToken?: string;
    signal?: AbortSignal;
  }) => Promise<Record<string, unknown>>;
  getHaTodoItems?: (opts: {
    entityId: string;
    signal?: AbortSignal;
  }) => Promise<{ items: HaTodoItem[]; friendlyName?: string }>;
  searchHaEntities?: (opts?: {
    q?: string;
    domain?: string;
    limit?: number;
  }) => Promise<{
    connected: boolean;
    entities: HaEntityLookupSummary[];
  }>;
  getHaCachedEntity?: (entityId: string) => HaEntityLookupSummary | null;
}

export interface PluginLookupContext extends PluginContext {
  config: Record<string, unknown>;
  limit: number;
  params?: Record<string, unknown>;
}

export interface RenderContext {
  now: Date;
  timezone: string;
  isTrigger?: boolean;
  dataDir?: string;
}

export interface TileRenderRect {
  width: number;
  height: number;
  colorMode: ColorVariant;
  background: TileBgColor;
}

export interface PluginTriggerDirective {
  active: boolean;
  reason?: string;
  priority?: number;
  ttlSeconds?: number;
  tagMacs?: string[];
}

export interface PluginFetchResult<TData = unknown> {
  data: TData;
  /** Canonical hash of meaningful content (excluding fetch timestamp) for Stage-1 change detection. */
  contentHash: string;
  /** Human-readable summary shown in activity logs. */
  summary?: string;
  /** Optional directive allowing a plugin to self-activate or self-clear trigger mode. */
  trigger?: PluginTriggerDirective;
}

export type PluginRenderOutput =
  | { kind: 'svg'; svg: string; recommendedDither?: DitherMode; hitBoxes?: TextHitBox[] }
  | { kind: 'rgba'; width: number; height: number; pixels: Uint8Array; recommendedDither?: DitherMode; hitBoxes?: TextHitBox[] };

export interface PluginMockScenario<TConfig = Record<string, unknown>, TData = unknown> {
  id: string;
  label: string;
  getData: (config: TConfig, ctx: PluginContext) => PluginFetchResult<TData> | Promise<PluginFetchResult<TData>>;
}

export interface PluginTileDefinition<
  TDataConfig extends Record<string, unknown> = Record<string, unknown>,
  TTileConfig extends Record<string, unknown> = Record<string, unknown>,
  TData = unknown,
> {
  id: string;
  name: string;
  description: string;
  configSchema: ConfigField[];
  recommendedDither?: DitherMode;
  defaultMinWidth?: number;
  defaultMinHeight?: number;
  /** Optional per-tile content hash so static/date tiles don't unnecessarily churn when unrelated fields change. */
  computeContentHash?: (
    data: TData,
    config: TDataConfig & TTileConfig,
    ctx: { now: Date; timezone: string }
  ) => string;
  render(
    data: TData,
    rect: TileRenderRect,
    config: TDataConfig & TTileConfig,
    ctx: RenderContext
  ): Promise<PluginRenderOutput> | PluginRenderOutput;
}

export interface EpaperPlugin<
  TDataConfig extends Record<string, unknown> = Record<string, unknown>,
  TData = unknown,
> {
  id: string;
  name: string;
  version: string;
  description: string;
  globalConfigSchema: ConfigField[];
  dataConfigSchema: ConfigField[];
  tiles: PluginTileDefinition<TDataConfig, Record<string, unknown>, TData>[];
  mockScenarios?: PluginMockScenario<TDataConfig, TData>[];
  /** Set false for plugins whose live data cannot be meaningfully snapshotted (e.g. uploaded images). Defaults to true. */
  allowCustomMocks?: boolean;
  /** Optional sanitizer/freezer applied before persisting live data as a saved mock snapshot. */
  prepareMockSnapshot?(data: TData, ctx: { now: Date; timezone: string }): TData;
  /** Optional hook to backfill missing entries in mock data from live data when available (e.g. HA entities). */
  mergeLiveFallbackForMock?(
    mockData: TData,
    config: TDataConfig,
    ctx: PluginContext
  ): Promise<TData> | TData;
  fetchData(config: TDataConfig, ctx: PluginContext): Promise<PluginFetchResult<TData>>;
  searchFieldOptions?(
    fieldKey: string,
    query: string,
    ctx: PluginLookupContext
  ): Promise<PluginLookupResponse | PluginLookupItem[]> | PluginLookupResponse | PluginLookupItem[];
  resolveFieldOption?(
    fieldKey: string,
    value: string,
    ctx: PluginLookupContext
  ): Promise<PluginLookupItem | null> | PluginLookupItem | null;
}

export function applyConfigDefaults(
  schema: ConfigField[],
  rawConfig?: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(rawConfig ?? {}) };
  for (const field of schema) {
    if (field.type === 'font') {
      out[field.key] = normalizeFontConfig(out[field.key], field.default);
    } else if (field.type === 'iconSize') {
      out[field.key] = normalizeIconSize(
        out[field.key],
        field.default,
        field.min ?? 8,
        field.max ?? 128
      );
    } else if (out[field.key] === undefined || out[field.key] === null) {
      out[field.key] = field.default;
    }
  }
  return out;
}

/**
 * Resolves effective plugin data config by starting from plugin global settings (with schema defaults),
 * then overlaying fields present in `dataConfigSchema` ONLY when the tile explicitly provides a non-empty override.
 * Fields exclusive to `globalConfigSchema` (such as `apiBaseUrl`) are never overridden by tiles.
 */
export function resolveEffectiveDataConfig(
  plugin: Pick<EpaperPlugin, 'globalConfigSchema' | 'dataConfigSchema'>,
  globalConfig?: Record<string, unknown>,
  tileConfig?: Record<string, unknown>
): Record<string, unknown> {
  const effective = applyConfigDefaults(plugin.globalConfigSchema, globalConfig);
  const rawTile = tileConfig ?? {};
  for (const field of plugin.dataConfigSchema) {
    const val = rawTile[field.key];
    if (field.type === 'string' || field.type === 'date' || field.type === 'select' || field.type === 'image') {
      if (typeof val === 'string' && val.trim() !== '') {
        effective[field.key] = val.trim();
      } else if (effective[field.key] === undefined) {
        effective[field.key] = field.default;
      }
    } else if (field.type === 'number') {
      if (typeof val === 'number' && Number.isFinite(val)) {
        effective[field.key] = val;
      } else if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) {
        effective[field.key] = Number(val);
      } else if (effective[field.key] === undefined) {
        effective[field.key] = field.default;
      }
    } else if (field.type === 'boolean') {
      if (typeof val === 'boolean') {
        effective[field.key] = val;
      } else if (effective[field.key] === undefined) {
        effective[field.key] = field.default;
      }
    }
  }
  return effective;
}

/**
 * Resolves full merged config passed into `tile.render()`, combining:
 * 1. Effective plugin data config (global + non-empty tile data overrides)
 * 2. Tile-specific presentation config with defaults applied
 */
export function applyTileConfigDefaults(
  plugin: Pick<EpaperPlugin, 'globalConfigSchema' | 'dataConfigSchema'>,
  tile: Pick<PluginTileDefinition, 'configSchema'>,
  rawTileConfig?: Record<string, unknown>,
  globalConfig?: Record<string, unknown>
): Record<string, unknown> {
  const effectiveData = resolveEffectiveDataConfig(plugin, globalConfig, rawTileConfig);
  const tilePart = applyConfigDefaults(tile.configSchema, rawTileConfig);
  return {
    ...tilePart,
    ...effectiveData,
  };
}

export function resolveBackgroundHex(background: TileBgColor, colorMode: ColorVariant): string {
  if (background === 'black') return '#000000';
  if (background === 'red') return colorMode === 'bwr' ? '#FF0000' : '#000000';
  return '#FFFFFF';
}

export function resolveInkHex(color: unknown, background: TileBgColor, colorMode: ColorVariant): string {
  const isDarkBg = background === 'black' || background === 'red';
  if (color === 'white') return '#FFFFFF';
  if (color === 'black') return '#000000';
  if (color === 'red') {
    if (colorMode === 'bwr' && background !== 'red') return '#FF0000';
    return isDarkBg ? '#FFFFFF' : '#000000';
  }
  // 'auto'
  return isDarkBg ? '#FFFFFF' : '#000000';
}

export function resolveAccentHex(background: TileBgColor, colorMode: ColorVariant): string {
  if (background === 'red') return '#FFFFFF';
  if (colorMode === 'bwr') return '#FF0000';
  return background === 'black' ? '#FFFFFF' : '#000000';
}

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export type PixelFontSize = 10 | 12 | 13 | 14 | 15 | 16;

export const SMALL_CJK_FONT_STACK = "'DejaVu Sans', 'WenQuanYi Zen Hei Sharp', sans-serif";
export const LARGE_CJK_FONT_STACK = "'DejaVu Sans', 'Noto Sans CJK SC', sans-serif";
export const HERO_FONT_STACK = "'DejaVu Sans', sans-serif";
export const VECTOR_CJK_FONT_STACK = LARGE_CJK_FONT_STACK;
export const EPAPER_FONT_STACK = SMALL_CJK_FONT_STACK;

// Legacy font stack aliases preserved for plugin call sites.
export const PIXEL_FONT_10 = SMALL_CJK_FONT_STACK;
export const PIXEL_FONT_12 = SMALL_CJK_FONT_STACK;
export const PIXEL_FONT_13 = SMALL_CJK_FONT_STACK;
export const PIXEL_FONT_14 = SMALL_CJK_FONT_STACK;
export const PIXEL_FONT_15 = SMALL_CJK_FONT_STACK;
export const PIXEL_FONT_16 = SMALL_CJK_FONT_STACK;

export function unifiedFontStackForSize(px: number): string {
  return Math.round(px) <= 16 ? SMALL_CJK_FONT_STACK : LARGE_CJK_FONT_STACK;
}

export function pixelFontForSize(px: PixelFontSize): string {
  return unifiedFontStackForSize(px);
}

function stripXmlAndDecode(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Measures exact FreeType advance width (in px) for the unified font stack at the given pixel size. */
export function measurePixelTextWidth(textWithOptionalTags: string, px: PixelFontSize, bold = false): number {
  const plain = stripXmlAndDecode(textWithOptionalTags);
  return measureFreeTypeTextWidth(plain, unifiedFontStackForSize(px), px, bold);
}

/** Measures advance width in pixels for the large CJK vector font stack (DejaVu Sans + Noto Sans CJK SC). */
export function measureVectorTextWidth(textWithOptionalTags: string, px: number, bold = false): number {
  const plain = stripXmlAndDecode(textWithOptionalTags);
  return measureFreeTypeTextWidth(plain, LARGE_CJK_FONT_STACK, px, bold);
}

/** Checks whether all non-space glyphs in the text exist in the bundled DejaVu Sans font. */
export function hasHeroFontGlyphs(textWithOptionalTags: string, bold = true): boolean {
  const plain = stripXmlAndDecode(textWithOptionalTags);
  return hasFreeTypeGlyphs(plain, HERO_FONT_STACK, bold);
}

/** Measures advance width in pixels for DejaVu Sans (with CJK fallback if needed) at the given font size. */
export function measureHeroTextWidth(textWithOptionalTags: string, px: number, bold = true): number {
  const plain = stripXmlAndDecode(textWithOptionalTags);
  return measureFreeTypeTextWidth(plain, unifiedFontStackForSize(px), px, bold);
}

export function truncatePixelText(
  text: string,
  maxWidthPx: number,
  fontSize: PixelFontSize,
  bold = false
): string {
  const s = text.trim();
  if (!s || maxWidthPx <= 0) return '';
  if (measurePixelTextWidth(s, fontSize, bold) <= maxWidthPx) return s;
  const ell = '…';
  const ellW = measurePixelTextWidth(ell, fontSize, bold);
  if (ellW > maxWidthPx) return '';
  let out = '';
  for (const ch of s) {
    if (measurePixelTextWidth(out + ch, fontSize, bold) + ellW > maxWidthPx) break;
    out += ch;
  }
  return out ? `${out}${ell}` : ell;
}

export function truncateHeroText(text: string, maxWidthPx: number, fontSizePx: number, bold = true): string {
  const s = text.trim();
  if (!s || maxWidthPx <= 0) return '';
  if (measureHeroTextWidth(s, fontSizePx, bold) <= maxWidthPx) return s;
  const ell = '…';
  const ellW = measureHeroTextWidth(ell, fontSizePx, bold);
  if (ellW > maxWidthPx) return '';
  let out = '';
  for (const ch of s) {
    if (measureHeroTextWidth(out + ch, fontSizePx, bold) + ellW > maxWidthPx) break;
    out += ch;
  }
  return out ? `${out}${ell}` : ell;
}

export function truncateVectorText(text: string, maxWidthPx: number, fontSizePx: number, bold = false): string {
  const s = text.trim();
  if (!s || maxWidthPx <= 0) return '';
  if (measureVectorTextWidth(s, fontSizePx, bold) <= maxWidthPx) return s;
  const ell = '…';
  const ellW = measureVectorTextWidth(ell, fontSizePx, bold);
  if (ellW > maxWidthPx) return '';
  let out = '';
  for (const ch of s) {
    if (measureVectorTextWidth(out + ch, fontSizePx, bold) + ellW > maxWidthPx) break;
    out += ch;
  }
  return out ? `${out}${ell}` : ell;
}

export function pixelText(opts: {
  x: number;
  y: number;
  size: PixelFontSize;
  text: string;
  fill?: string;
  anchor?: 'start' | 'middle' | 'end';
  bold?: boolean;
  extra?: string;
}): string {
  const x = Math.round(opts.x);
  const y = Math.round(opts.y);
  const fill = opts.fill ?? '#000000';
  const extraAttr = opts.extra ? ` ${opts.extra}` : '';
  const font = unifiedFontStackForSize(opts.size);
  const weightAttr = opts.bold ? ' font-weight="700"' : '';
  const anchorAttr =
    opts.anchor === 'middle'
      ? ' text-anchor="middle"'
      : opts.anchor === 'end'
        ? ' text-anchor="end"'
        : '';
  return `<text x="${x}" y="${y}" font-family="${font}" font-size="${opts.size}"${weightAttr} fill="${fill}"${anchorAttr}${extraAttr}>${opts.text}</text>`;
}

export function hasCjkChars(s: string): boolean {
  return /[\u2E00-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/.test(s);
}

export interface ResolvedUnifiedFont {
  kind: 'pixel' | 'vector-dejavu' | 'vector-cjk';
  fontSize: number;
  svgFontSize: number;
  fontFamily: string;
  bold: boolean;
}

export function resolveEffectiveFont(
  fontInput: Partial<FontConfig> | FontConfig | unknown,
  autoSizePx: number,
  _sampleText = ''
): ResolvedUnifiedFont {
  const font = normalizeFontConfig(fontInput);
  const numericAuto = Math.max(8, Math.min(72, Math.round(autoSizePx || 12)));
  const fontSize = font.size === 'auto' ? numericAuto : font.size;
  const isSmall = Math.round(fontSize) <= 16;
  return {
    kind: isSmall ? 'pixel' : 'vector-cjk',
    fontSize,
    svgFontSize: fontSize,
    fontFamily: isSmall ? SMALL_CJK_FONT_STACK : LARGE_CJK_FONT_STACK,
    bold: font.bold,
  };
}

export function measureUnifiedTextWidth(
  textWithOptionalTags: string,
  fontInput: Partial<FontConfig> | FontConfig | unknown,
  autoSizePx: number
): number {
  const eff = resolveEffectiveFont(fontInput, autoSizePx, textWithOptionalTags);
  const plain = stripXmlAndDecode(textWithOptionalTags);
  return measureFreeTypeTextWidth(plain, eff.fontFamily, eff.fontSize, eff.bold);
}

export function truncateUnifiedText(
  text: string,
  maxWidthPx: number,
  fontInput: Partial<FontConfig> | FontConfig | unknown,
  autoSizePx: number
): string {
  const s = text.trim();
  if (!s || maxWidthPx <= 0) return '';
  if (measureUnifiedTextWidth(s, fontInput, autoSizePx) <= maxWidthPx) return s;
  const ell = '…';
  if (measureUnifiedTextWidth(ell, fontInput, autoSizePx) > maxWidthPx) return '';
  let out = '';
  for (const ch of s) {
    if (measureUnifiedTextWidth(out + ch + ell, fontInput, autoSizePx) > maxWidthPx) break;
    out += ch;
  }
  return out ? `${out}${ell}` : ell;
}

export function resolveLineHeightPx(
  fontInput: Partial<FontConfig> | FontConfig | unknown,
  autoLineHeightPx: number
): number {
  const norm = normalizeFontConfig(fontInput);
  if (typeof norm.lineHeight === 'number' && Number.isFinite(norm.lineHeight)) {
    return Math.max(8, Math.min(120, Math.round(norm.lineHeight)));
  }
  return Math.max(8, Math.round(autoLineHeightPx));
}

export function renderUnifiedText(opts: {
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  baselineY?: number;
  text: string;
  font: Partial<FontConfig> | FontConfig | unknown;
  autoSizePx: number;
  background: TileBgColor;
  colorMode: ColorVariant;
  fallbackColor?: string;
  rawSvgInner?: string;
}): { svg: string; fontSize: number; measuredWidth: number } {
  const font = normalizeFontConfig(opts.font);
  const eff = resolveEffectiveFont(font, opts.autoSizePx, opts.text);
  const ink = resolveInkHex(
    font.color === 'auto' ? (opts.fallbackColor ?? 'auto') : font.color,
    opts.background,
    opts.colorMode
  );

  const availW = Math.max(2, opts.boxW);
  const plainText = stripXmlAndDecode(opts.text);
  const overflow = font.overflow ?? 'truncate';

  let fitFontSize = eff.fontSize;
  let fitFontFamily = eff.fontFamily;
  let letterSpacing = 0;

  const measureFit = (sz: number, ls: number): number => {
    const fam = unifiedFontStackForSize(sz);
    return measureFreeTypeTextWidth(plainText, fam, sz, eff.bold, 'native', ls);
  };

  const tryTighten = (sz: number): number | null => {
    const maxLs = sz >= 18 ? 2 : sz >= 12 ? 1.5 : 1;
    for (const ls of [-0.5, -1, -1.5, -2]) {
      if (Math.abs(ls) > maxLs) continue;
      if (measureFit(sz, ls) <= availW + 0.5) {
        return ls;
      }
    }
    return null;
  };

  if (measureFit(fitFontSize, 0) > availW + 0.5) {
    if (overflow === 'shrink') {
      const minSz = Math.min(eff.fontSize, 8);
      let matched = false;
      for (let sz = eff.fontSize - 1; sz >= minSz; sz--) {
        if (measureFit(sz, 0) <= availW + 0.5) {
          fitFontSize = sz;
          fitFontFamily = unifiedFontStackForSize(sz);
          matched = true;
          break;
        }
      }
      if (!matched) {
        fitFontSize = minSz;
        fitFontFamily = unifiedFontStackForSize(minSz);
      }
    } else if (overflow === 'squeeze') {
      const tightened = tryTighten(eff.fontSize);
      if (tightened !== null) {
        letterSpacing = tightened;
      } else {
        const minSz = Math.min(eff.fontSize, 8);
        let matched = false;
        for (let sz = eff.fontSize - 1; sz >= minSz; sz--) {
          if (measureFit(sz, 0) <= availW + 0.5) {
            fitFontSize = sz;
            fitFontFamily = unifiedFontStackForSize(sz);
            letterSpacing = 0;
            matched = true;
            break;
          }
          const ls = tryTighten(sz);
          if (ls !== null) {
            fitFontSize = sz;
            fitFontFamily = unifiedFontStackForSize(sz);
            letterSpacing = ls;
            matched = true;
            break;
          }
        }
        if (!matched) {
          fitFontSize = minSz;
          fitFontFamily = unifiedFontStackForSize(minSz);
          letterSpacing = -1;
        }
      }
    }
  }

  const fitsFull = measureFit(fitFontSize, letterSpacing) <= availW + 0.5;
  let renderedContent: string;
  let plainForWidth: string;
  if (fitsFull) {
    renderedContent = opts.rawSvgInner ? opts.rawSvgInner : escapeXml(opts.text);
    plainForWidth = plainText;
  } else {
    const s = plainText.trim();
    const ell = '…';
    const ellW = measureFreeTypeTextWidth(ell, fitFontFamily, fitFontSize, eff.bold, 'native', letterSpacing);
    let truncated = '';
    if (s && ellW <= availW) {
      let out = '';
      for (const ch of s) {
        if (
          measureFreeTypeTextWidth(out + ch + ell, fitFontFamily, fitFontSize, eff.bold, 'native', letterSpacing) >
          availW
        ) {
          break;
        }
        out += ch;
      }
      truncated = out ? `${out}${ell}` : ell;
    }
    renderedContent = escapeXml(truncated);
    plainForWidth = truncated;
  }

  const widthPx = measureFreeTypeTextWidth(
    plainForWidth,
    fitFontFamily,
    fitFontSize,
    eff.bold,
    'native',
    letterSpacing
  );

  let baselineY: number;
  if (opts.baselineY !== undefined) {
    baselineY = Math.round(opts.baselineY);
  } else if (font.verticalAlign === 'top') {
    baselineY = Math.round(opts.boxY + fitFontSize * 0.85);
  } else if (font.verticalAlign === 'bottom') {
    baselineY = Math.round(opts.boxY + opts.boxH - fitFontSize * 0.15);
  } else {
    baselineY = Math.round(opts.boxY + opts.boxH / 2 + fitFontSize * 0.35);
  }

  let x: number;
  let anchorAttr = '';
  if (font.align === 'center') {
    x = Math.round(opts.boxX + opts.boxW / 2);
    anchorAttr = ' text-anchor="middle"';
  } else if (font.align === 'right') {
    x = Math.round(opts.boxX + opts.boxW);
    anchorAttr = ' text-anchor="end"';
  } else {
    x = Math.round(opts.boxX);
  }

  const weightAttr = eff.bold ? ' font-weight="700"' : '';
  const lsAttr = letterSpacing !== 0 ? ` letter-spacing="${letterSpacing}"` : '';
  const svg = `<text x="${x}" y="${baselineY}" font-family="${fitFontFamily}" font-size="${fitFontSize}"${weightAttr}${lsAttr}${anchorAttr} fill="${ink}">${renderedContent}</text>`;
  return { svg, fontSize: fitFontSize, measuredWidth: widthPx };
}
