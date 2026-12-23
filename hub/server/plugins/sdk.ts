import fs from 'node:fs';
import path from 'node:path';
import { FONTS_DIR } from '../config.js';
import { normalizeFontConfig, normalizeIconSize } from '../../shared/fonts.js';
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

export const PIXEL_FONT_10 = "'Fusion Pixel 10px Prop zh-Hans', 'DejaVu Sans', sans-serif";
export const PIXEL_FONT_12 = "'Fusion Pixel 12px Prop zh-Hans', 'DejaVu Sans', sans-serif";
export const PIXEL_FONT_13 = "'WenQuanYi Bitmap Song 13px', 'DejaVu Sans', sans-serif";
export const PIXEL_FONT_14 = "'WenQuanYi Bitmap Song 14px', 'DejaVu Sans', sans-serif";
export const PIXEL_FONT_15 = "'WenQuanYi Bitmap Song 15px', 'DejaVu Sans', sans-serif";
export const PIXEL_FONT_16 = "'Unifont', 'DejaVu Sans', sans-serif";
export const HERO_FONT_STACK = "'DejaVu Sans', sans-serif";
export const VECTOR_CJK_FONT_STACK = "'Noto Sans CJK SC', 'DejaVu Sans', sans-serif";
export const EPAPER_FONT_STACK = PIXEL_FONT_12;

export function pixelFontForSize(px: PixelFontSize): string {
  if (px === 10) return PIXEL_FONT_10;
  if (px === 13) return PIXEL_FONT_13;
  if (px === 14) return PIXEL_FONT_14;
  if (px === 15) return PIXEL_FONT_15;
  if (px === 16) return PIXEL_FONT_16;
  return PIXEL_FONT_12;
}

interface ParsedFontMetrics {
  unitsPerEm: number;
  advanceWidth: (codepoint: number) => number;
  hasGlyph: (codepoint: number) => boolean;
}

const PIXEL_FONT_FILES: Record<PixelFontSize, string> = {
  10: 'fusion-pixel-10px-proportional-zh_hans.ttf',
  12: 'fusion-pixel-12px-proportional-zh_hans.ttf',
  13: 'WenQuanYi.Bitmap.Song.13px.ttf',
  14: 'WenQuanYi.Bitmap.Song.14px.ttf',
  15: 'WenQuanYi.Bitmap.Song.15px.ttf',
  16: 'unifont-18.0.02.otf',
};

const PIXEL_FONT_NATIVE_SVG_SIZE: Record<PixelFontSize, number> = {
  10: 10,
  12: 12,
  13: 15,
  14: 15,
  15: 18,
  16: 16,
};

export function pixelFontSvgSize(metricSource: PixelFontSize, displayFontSize: number): number {
  const nativeSvg = PIXEL_FONT_NATIVE_SVG_SIZE[metricSource];
  if (nativeSvg === metricSource) return displayFontSize;
  if (displayFontSize === metricSource) return nativeSvg;
  return Number(((displayFontSize * nativeSvg) / metricSource).toFixed(2));
}

const fontMetricsCache = new Map<PixelFontSize, ParsedFontMetrics | null>();

function parseSfntMetrics(filePath: string): ParsedFontMetrics | null {
  if (!fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  if (buf.length < 12) return null;

  const numTables = buf.readUInt16BE(4);
  const tables: Record<string, number> = {};
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    if (off + 16 > buf.length) break;
    const tag = buf.toString('ascii', off, off + 4);
    tables[tag] = buf.readUInt32BE(off + 8);
  }
  if (tables.head === undefined || tables.hhea === undefined || tables.hmtx === undefined || tables.cmap === undefined) {
    return null;
  }

  const unitsPerEm = buf.readUInt16BE(tables.head + 18);
  const numHMetrics = buf.readUInt16BE(tables.hhea + 34);
  const hmtxOff = tables.hmtx;
  const advOfGid = (gid: number): number => {
    const idx = Math.min(Math.max(0, gid), numHMetrics - 1);
    return buf.readUInt16BE(hmtxOff + idx * 4);
  };

  const cmapOff = tables.cmap;
  const numSub = buf.readUInt16BE(cmapOff + 2);
  let sub4: number | null = null;
  let sub12: number | null = null;
  for (let i = 0; i < numSub; i++) {
    const off = cmapOff + 4 + i * 8;
    const subOff = cmapOff + buf.readUInt32BE(off + 4);
    if (subOff + 2 > buf.length) continue;
    const fmt = buf.readUInt16BE(subOff);
    if (fmt === 12) sub12 = subOff;
    else if (fmt === 4 && sub4 === null) sub4 = subOff;
  }

  const gidOf = (cp: number): number => {
    if (sub12 !== null) {
      const nGroups = buf.readUInt32BE(sub12 + 12);
      let lo = 0;
      let hi = nGroups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const gOff = sub12 + 16 + mid * 12;
        const start = buf.readUInt32BE(gOff);
        const end = buf.readUInt32BE(gOff + 4);
        if (cp < start) hi = mid - 1;
        else if (cp > end) lo = mid + 1;
        else return buf.readUInt32BE(gOff + 8) + (cp - start);
      }
      return 0;
    }
    if (sub4 !== null && cp <= 0xffff) {
      const segCount = buf.readUInt16BE(sub4 + 6) >> 1;
      const endCodes = sub4 + 14;
      const startCodes = endCodes + segCount * 2 + 2;
      const idDeltas = startCodes + segCount * 2;
      const idRangeOffsets = idDeltas + segCount * 2;
      for (let i = 0; i < segCount; i++) {
        const end = buf.readUInt16BE(endCodes + i * 2);
        if (cp <= end) {
          const start = buf.readUInt16BE(startCodes + i * 2);
          if (cp < start) return 0;
          const delta = buf.readInt16BE(idDeltas + i * 2);
          const ro = buf.readUInt16BE(idRangeOffsets + i * 2);
          if (ro === 0) return (cp + delta) & 0xffff;
          const addr = idRangeOffsets + i * 2 + ro + (cp - start) * 2;
          const g = buf.readUInt16BE(addr);
          return g ? (g + delta) & 0xffff : 0;
        }
      }
    }
    return 0;
  };

  return {
    unitsPerEm,
    advanceWidth: (cp: number) => advOfGid(gidOf(cp)),
    hasGlyph: (cp: number) => gidOf(cp) !== 0,
  };
}

const HERO_FONT_FILES: Record<'regular' | 'bold', string> = {
  regular: 'DejaVuSans.ttf',
  bold: 'DejaVuSans-Bold.ttf',
};

const heroFontMetricsCache = new Map<'regular' | 'bold', ParsedFontMetrics | null>();

function getHeroFontMetrics(bold: boolean): ParsedFontMetrics | null {
  const key = bold ? 'bold' : 'regular';
  if (heroFontMetricsCache.has(key)) return heroFontMetricsCache.get(key) ?? null;
  const parsed = parseSfntMetrics(path.join(FONTS_DIR, HERO_FONT_FILES[key]));
  heroFontMetricsCache.set(key, parsed);
  return parsed;
}

let vectorCjkFontMetrics: ParsedFontMetrics | null | undefined;

function getVectorCjkFontMetrics(): ParsedFontMetrics | null {
  if (vectorCjkFontMetrics !== undefined) return vectorCjkFontMetrics;
  vectorCjkFontMetrics = parseSfntMetrics(path.join(FONTS_DIR, 'NotoSansCJKsc-Bold.otf'));
  return vectorCjkFontMetrics;
}

function getFontMetrics(px: PixelFontSize): ParsedFontMetrics | null {
  if (fontMetricsCache.has(px)) return fontMetricsCache.get(px) ?? null;
  const parsed = parseSfntMetrics(path.join(FONTS_DIR, PIXEL_FONT_FILES[px]));
  fontMetricsCache.set(px, parsed);
  return parsed;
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

/** Measures exact pixel advance width for 10px/12px/13px/14px/15px/16px pixel fonts (accepts plain text or XML with tspan tags). */
export function measurePixelTextWidth(textWithOptionalTags: string, px: PixelFontSize): number {
  const plain = stripXmlAndDecode(textWithOptionalTags);
  const metrics = getFontMetrics(px);
  const fallback = getHeroFontMetrics(false);
  const svgPx = pixelFontSvgSize(px, px);
  let total = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0) ?? 32;
    if (metrics && (cp === 0x20 || metrics.hasGlyph(cp))) {
      total += (metrics.advanceWidth(cp) * svgPx) / metrics.unitsPerEm;
    } else if (fallback && (cp === 0x20 || fallback.hasGlyph(cp))) {
      total += (fallback.advanceWidth(cp) * svgPx) / fallback.unitsPerEm;
    } else {
      total += cp > 0x2e00 ? px : Math.round(px / 2);
    }
  }
  return total;
}

/** Measures advance width in pixels for the bundled Noto Sans CJK SC Bold vector font (with DejaVu Sans Bold fallback). */
export function measureVectorTextWidth(textWithOptionalTags: string, px: number): number {
  const plain = stripXmlAndDecode(textWithOptionalTags);
  const primary = getVectorCjkFontMetrics();
  const fallback = getHeroFontMetrics(true);
  let total = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0) ?? 32;
    if (primary && (cp === 0x20 || primary.hasGlyph(cp))) {
      total += (primary.advanceWidth(cp) * px) / primary.unitsPerEm;
    } else if (fallback && (cp === 0x20 || fallback.hasGlyph(cp))) {
      total += (fallback.advanceWidth(cp) * px) / fallback.unitsPerEm;
    } else {
      total += cp > 0x2e00 ? px : px * 0.6;
    }
  }
  return total;
}

/** Checks whether all non-space glyphs in the text exist in the bundled DejaVu Sans hero font. */
export function hasHeroFontGlyphs(textWithOptionalTags: string, bold = true): boolean {
  const plain = stripXmlAndDecode(textWithOptionalTags);
  const metrics = getHeroFontMetrics(bold);
  if (!metrics) return false;
  for (const ch of plain) {
    const cp = ch.codePointAt(0) ?? 32;
    if (cp === 0x20) continue;
    if (!metrics.hasGlyph(cp)) return false;
  }
  return true;
}

/** Measures advance width in pixels for the bundled DejaVu Sans hero font at the given font size. */
export function measureHeroTextWidth(textWithOptionalTags: string, px: number, bold = true): number {
  const plain = stripXmlAndDecode(textWithOptionalTags);
  const metrics = getHeroFontMetrics(bold);
  let total = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0) ?? 32;
    if (metrics) {
      total += (metrics.advanceWidth(cp) * px) / metrics.unitsPerEm;
    } else {
      total += px * 0.65;
    }
  }
  return total;
}

export function truncatePixelText(
  text: string,
  maxWidthPx: number,
  fontSize: PixelFontSize,
  bold = false
): string {
  const s = text.trim();
  if (!s || maxWidthPx <= 0) return '';
  const extra = bold ? 1 : 0;
  if (measurePixelTextWidth(s, fontSize) + extra <= maxWidthPx) return s;
  const ell = '…';
  const ellW = measurePixelTextWidth(ell, fontSize);
  if (ellW + extra > maxWidthPx) return '';
  let out = '';
  for (const ch of s) {
    if (measurePixelTextWidth(out + ch, fontSize) + ellW + extra > maxWidthPx) break;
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

export function truncateVectorText(text: string, maxWidthPx: number, fontSizePx: number): string {
  const s = text.trim();
  if (!s || maxWidthPx <= 0) return '';
  if (measureVectorTextWidth(s, fontSizePx) <= maxWidthPx) return s;
  const ell = '…';
  const ellW = measureVectorTextWidth(ell, fontSizePx);
  if (ellW > maxWidthPx) return '';
  let out = '';
  for (const ch of s) {
    if (measureVectorTextWidth(out + ch, fontSizePx) + ellW > maxWidthPx) break;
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
  const y = Math.round(opts.y);
  const fill = opts.fill ?? '#000000';
  const extraAttr = opts.extra ? ` ${opts.extra}` : '';
  const font = pixelFontForSize(opts.size);
  const svgFontSize = pixelFontSvgSize(opts.size, opts.size);

  if (opts.bold) {
    const totalW = measurePixelTextWidth(opts.text, opts.size) + 1;
    let x: number;
    if (opts.anchor === 'middle') {
      x = Math.floor(opts.x - totalW / 2);
    } else if (opts.anchor === 'end') {
      x = Math.round(opts.x - totalW);
    } else {
      x = Math.round(opts.x);
    }
    return (
      `<text x="${x}" y="${y}" font-family="${font}" font-size="${svgFontSize}" fill="${fill}"${extraAttr}>${opts.text}</text>` +
      `<text x="${x + 1}" y="${y}" font-family="${font}" font-size="${svgFontSize}" fill="${fill}"${extraAttr}>${opts.text}</text>`
    );
  }

  // Avoid SVG text-anchor="middle" on odd-width pixel strings, which centers glyphs on X.5 subpixels and blurs 1px stems.
  if (opts.anchor === 'middle') {
    const x = Math.floor(opts.x - measurePixelTextWidth(opts.text, opts.size) / 2);
    return `<text x="${x}" y="${y}" font-family="${font}" font-size="${svgFontSize}" fill="${fill}"${extraAttr}>${opts.text}</text>`;
  }

  const x = Math.round(opts.x);
  const anchorAttr = opts.anchor === 'end' ? ' text-anchor="end"' : '';
  return `<text x="${x}" y="${y}" font-family="${font}" font-size="${svgFontSize}" fill="${fill}"${anchorAttr}${extraAttr}>${opts.text}</text>`;
}

export function hasCjkChars(s: string): boolean {
  return /[\u2E00-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/.test(s);
}

export interface ResolvedUnifiedFont {
  kind: 'pixel' | 'vector-dejavu' | 'vector-cjk';
  metricSource: PixelFontSize | 'dejavu' | 'cjk';
  fontSize: number;
  svgFontSize: number;
  fontFamily: string;
  bold: boolean;
}

export function resolveEffectiveFont(
  fontInput: Partial<FontConfig> | FontConfig | unknown,
  autoSizePx: number,
  sampleText = ''
): ResolvedUnifiedFont {
  const font = normalizeFontConfig(fontInput);
  const cleanSample = stripXmlAndDecode(sampleText);
  const numericAuto = Math.max(8, Math.min(72, Math.round(autoSizePx || 12)));

  if (font.family === 'pixel-10') {
    const fontSize = font.size === 'auto' ? 10 : font.size;
    return { kind: 'pixel', metricSource: 10, fontSize, svgFontSize: fontSize, fontFamily: PIXEL_FONT_10, bold: font.bold };
  }
  if (font.family === 'pixel-12') {
    const fontSize = font.size === 'auto' ? 12 : font.size;
    return { kind: 'pixel', metricSource: 12, fontSize, svgFontSize: fontSize, fontFamily: PIXEL_FONT_12, bold: font.bold };
  }
  if (font.family === 'pixel-13') {
    const fontSize = font.size === 'auto' ? 13 : font.size;
    return {
      kind: 'pixel',
      metricSource: 13,
      fontSize,
      svgFontSize: pixelFontSvgSize(13, fontSize),
      fontFamily: PIXEL_FONT_13,
      bold: font.bold,
    };
  }
  if (font.family === 'pixel-14') {
    const fontSize = font.size === 'auto' ? 14 : font.size;
    return {
      kind: 'pixel',
      metricSource: 14,
      fontSize,
      svgFontSize: pixelFontSvgSize(14, fontSize),
      fontFamily: PIXEL_FONT_14,
      bold: font.bold,
    };
  }
  if (font.family === 'pixel-15') {
    const fontSize = font.size === 'auto' ? 15 : font.size;
    return {
      kind: 'pixel',
      metricSource: 15,
      fontSize,
      svgFontSize: pixelFontSvgSize(15, fontSize),
      fontFamily: PIXEL_FONT_15,
      bold: font.bold,
    };
  }
  if (font.family === 'unifont') {
    const fontSize = font.size === 'auto' ? 16 : font.size;
    return { kind: 'pixel', metricSource: 16, fontSize, svgFontSize: fontSize, fontFamily: PIXEL_FONT_16, bold: font.bold };
  }

  const fontSize = font.size === 'auto' ? numericAuto : font.size;

  if (font.family === 'dejavu-sans') {
    if (!hasCjkChars(cleanSample) && hasHeroFontGlyphs(cleanSample, font.bold)) {
      return { kind: 'vector-dejavu', metricSource: 'dejavu', fontSize, svgFontSize: fontSize, fontFamily: HERO_FONT_STACK, bold: font.bold };
    }
    return { kind: 'vector-cjk', metricSource: 'cjk', fontSize, svgFontSize: fontSize, fontFamily: VECTOR_CJK_FONT_STACK, bold: font.bold };
  }

  if (font.family === 'noto-cjk') {
    return { kind: 'vector-cjk', metricSource: 'cjk', fontSize, svgFontSize: fontSize, fontFamily: VECTOR_CJK_FONT_STACK, bold: font.bold };
  }

  // family === 'auto'
  if (
    fontSize === 10 ||
    fontSize === 12 ||
    fontSize === 13 ||
    fontSize === 14 ||
    fontSize === 15 ||
    fontSize === 16
  ) {
    return {
      kind: 'pixel',
      metricSource: fontSize,
      fontSize,
      svgFontSize: pixelFontSvgSize(fontSize, fontSize),
      fontFamily: pixelFontForSize(fontSize),
      bold: font.bold,
    };
  }
  if (!hasCjkChars(cleanSample) && hasHeroFontGlyphs(cleanSample, font.bold)) {
    return { kind: 'vector-dejavu', metricSource: 'dejavu', fontSize, svgFontSize: fontSize, fontFamily: HERO_FONT_STACK, bold: font.bold };
  }
  return { kind: 'vector-cjk', metricSource: 'cjk', fontSize, svgFontSize: fontSize, fontFamily: VECTOR_CJK_FONT_STACK, bold: font.bold };
}

export function measureUnifiedTextWidth(
  textWithOptionalTags: string,
  fontInput: Partial<FontConfig> | FontConfig | unknown,
  autoSizePx: number
): number {
  const eff = resolveEffectiveFont(fontInput, autoSizePx, textWithOptionalTags);
  const plain = stripXmlAndDecode(textWithOptionalTags);
  if (typeof eff.metricSource === 'number') {
    const metrics = getFontMetrics(eff.metricSource);
    const fallback = getHeroFontMetrics(false);
    let total = 0;
    for (const ch of plain) {
      const cp = ch.codePointAt(0) ?? 32;
      if (metrics && (cp === 0x20 || metrics.hasGlyph(cp))) {
        total += (metrics.advanceWidth(cp) * eff.svgFontSize) / metrics.unitsPerEm;
      } else if (fallback && (cp === 0x20 || fallback.hasGlyph(cp))) {
        total += (fallback.advanceWidth(cp) * eff.svgFontSize) / fallback.unitsPerEm;
      } else {
        total += cp > 0x2e00 ? eff.fontSize : eff.fontSize * 0.55;
      }
    }
    return total + (eff.bold ? 1 : 0);
  }
  if (eff.metricSource === 'dejavu') {
    return measureHeroTextWidth(plain, eff.fontSize, eff.bold);
  }
  return measureVectorTextWidth(plain, eff.fontSize);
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
  const useRaw =
    Boolean(opts.rawSvgInner) &&
    measureUnifiedTextWidth(opts.text, font, opts.autoSizePx) <= availW + 0.5;
  const renderedContent = useRaw
    ? opts.rawSvgInner!
    : escapeXml(truncateUnifiedText(opts.text, availW, font, opts.autoSizePx));
  const plainForWidth = useRaw ? opts.text : stripXmlAndDecode(renderedContent);
  const widthPx = measureUnifiedTextWidth(plainForWidth, font, opts.autoSizePx);

  let baselineY: number;
  if (opts.baselineY !== undefined) {
    baselineY = Math.round(opts.baselineY);
  } else if (font.verticalAlign === 'top') {
    baselineY = Math.round(opts.boxY + eff.fontSize * 0.85);
  } else if (font.verticalAlign === 'bottom') {
    baselineY = Math.round(opts.boxY + opts.boxH - eff.fontSize * 0.15);
  } else {
    baselineY = Math.round(opts.boxY + opts.boxH / 2 + eff.fontSize * 0.35);
  }

  let x: number;
  let anchorAttr = '';
  if (font.align === 'center') {
    if (eff.kind === 'pixel') {
      x = Math.floor(opts.boxX + Math.max(0, (opts.boxW - widthPx) / 2));
    } else {
      x = Math.round(opts.boxX + opts.boxW / 2);
      anchorAttr = ' text-anchor="middle"';
    }
  } else if (font.align === 'right') {
    if (eff.kind === 'pixel' && eff.bold) {
      x = Math.round(opts.boxX + opts.boxW - widthPx);
    } else {
      x = Math.round(opts.boxX + opts.boxW);
      anchorAttr = ' text-anchor="end"';
    }
  } else {
    x = Math.round(opts.boxX);
  }

  if (eff.kind === 'pixel' && eff.bold) {
    // When bold on pixel font, we position explicitly via `x` computed from total width above for center/right
    const boldX =
      font.align === 'center'
        ? x
        : font.align === 'right'
          ? Math.round(opts.boxX + opts.boxW - widthPx)
          : Math.round(opts.boxX);
    const svg =
      `<text x="${boldX}" y="${baselineY}" font-family="${eff.fontFamily}" font-size="${eff.svgFontSize}" fill="${ink}">${renderedContent}</text>` +
      `<text x="${boldX + 1}" y="${baselineY}" font-family="${eff.fontFamily}" font-size="${eff.svgFontSize}" fill="${ink}">${renderedContent}</text>`;
    return { svg, fontSize: eff.fontSize, measuredWidth: widthPx };
  }

  const weightAttr = eff.kind !== 'pixel' && eff.bold ? ' font-weight="700"' : '';
  const svg = `<text x="${x}" y="${baselineY}" font-family="${eff.fontFamily}" font-size="${eff.svgFontSize}"${weightAttr}${anchorAttr} fill="${ink}">${renderedContent}</text>`;
  return { svg, fontSize: eff.fontSize, measuredWidth: widthPx };
}
