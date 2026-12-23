import fs from 'node:fs';
import path from 'node:path';
import initFreeType, { FT, type Face, type FreeType } from '@zkl2333/freetype-wasm';
import { FONTS_DIR } from '../config.js';

export type CffHintMode = 'native' | 'autohint';

export interface FontMeta {
  filePath: string;
  faceIndex: number;
  familyNames: string[];
  styleName: string;
  isBold: boolean;
  hasTtHints: boolean;
  hasEmbeddedBitmaps: boolean;
  isCff: boolean;
  isPixelOutline: boolean;
}

interface PixelRun {
  dx: number;
  dy: number;
  len: number;
}

interface CachedGlyph {
  gid: number;
  advanceX26_6: number;
  runs: PixelRun[];
}

interface CachedFace {
  key: string;
  meta: FontMeta;
  face: Face;
  lastSizeKey: string;
}

const MAX_GLYPH_CACHE_ENTRIES = 8192;

const UNSUPPORTED_TEXT_ATTRS =
  /\b(?:transform|rotate|dx|dy|word-spacing|textLength|writing-mode|clip-path|opacity|fill-opacity|stroke|style)\s*=/i;

const GENERIC_FONT_FAMILIES = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
]);

// Initialize FreeType WASM once at module load so rasterization callers stay synchronous.
const ft: FreeType = await initFreeType();

let cachedFontMetas: FontMeta[] | null = null;
const faceCache = new Map<string, CachedFace>();
const glyphCache = new Map<string, CachedGlyph>();

function readTableDirectory(buf: Buffer, sfntOffset: number): Record<string, { off: number; len: number }> {
  const tables: Record<string, { off: number; len: number }> = {};
  if (sfntOffset + 12 > buf.length) return tables;
  const numTables = buf.readUInt16BE(sfntOffset + 4);
  for (let i = 0; i < numTables; i++) {
    const rec = sfntOffset + 12 + i * 16;
    if (rec + 16 > buf.length) break;
    const tag = buf.toString('ascii', rec, rec + 4);
    tables[tag] = {
      off: buf.readUInt32BE(rec + 8),
      len: buf.readUInt32BE(rec + 12),
    };
  }
  return tables;
}

function readNameRecords(buf: Buffer, nameTable: { off: number; len: number }): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const { off } = nameTable;
  if (off + 6 > buf.length) return out;
  const count = buf.readUInt16BE(off + 2);
  const strOff = buf.readUInt16BE(off + 4);

  const preferred: Array<{ nid: number; text: string }> = [];
  const fallback: Array<{ nid: number; text: string }> = [];

  for (let i = 0; i < count; i++) {
    const rec = off + 6 + i * 12;
    if (rec + 12 > buf.length) break;
    const pid = buf.readUInt16BE(rec);
    const lid = buf.readUInt16BE(rec + 4);
    const nid = buf.readUInt16BE(rec + 6);
    if (nid !== 1 && nid !== 2 && nid !== 16 && nid !== 17) continue;
    const len = buf.readUInt16BE(rec + 8);
    const offset = buf.readUInt16BE(rec + 10);
    const start = off + strOff + offset;
    if (start + len > buf.length) continue;

    if (pid === 3 && lid === 0x0409) {
      const raw = buf.subarray(start, start + len);
      // UTF-16BE decode without relying on TextDecoder quirks
      let text = '';
      for (let j = 0; j + 1 < raw.length; j += 2) {
        text += String.fromCharCode((raw[j] << 8) | raw[j + 1]);
      }
      preferred.push({ nid, text: text.trim() });
    } else if (pid === 1 && lid === 0) {
      fallback.push({ nid, text: buf.toString('latin1', start, start + len).trim() });
    }
  }

  for (const item of [...preferred, ...fallback]) {
    if (!item.text) continue;
    const list = out.get(item.nid) ?? [];
    if (!list.includes(item.text)) {
      list.push(item.text);
      out.set(item.nid, list);
    }
  }
  return out;
}

function scanFontFile(filePath: string): FontMeta[] {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 12) return [];

  const sfntOffsets: number[] = [];
  const headerTag = buf.toString('ascii', 0, 4);
  if (headerTag === 'ttcf' && buf.length >= 16) {
    const numFonts = buf.readUInt32BE(8);
    for (let i = 0; i < numFonts; i++) {
      const p = 12 + i * 4;
      if (p + 4 > buf.length) break;
      sfntOffsets.push(buf.readUInt32BE(p));
    }
  } else {
    sfntOffsets.push(0);
  }

  const metas: FontMeta[] = [];
  for (let faceIndex = 0; faceIndex < sfntOffsets.length; faceIndex++) {
    const tables = readTableDirectory(buf, sfntOffsets[faceIndex]);
    const names = tables.name ? readNameRecords(buf, tables.name) : new Map<number, string[]>();

    const familySet = new Set<string>();
    for (const fam of names.get(1) ?? []) familySet.add(fam.toLowerCase());
    for (const fam of names.get(16) ?? []) familySet.add(fam.toLowerCase());
    if (familySet.size === 0) continue;

    const styleName = (names.get(17)?.[0] ?? names.get(2)?.[0] ?? 'Regular').trim();
    let weightClass = 400;
    if (tables['OS/2'] && tables['OS/2'].off + 6 <= buf.length) {
      weightClass = buf.readUInt16BE(tables['OS/2'].off + 4);
    }

    const isBold = /\bbold\b/i.test(styleName) || weightClass >= 600;
    const hasTtHints = Boolean(tables.fpgm || tables.prep || tables['cvt ']);
    const hasEmbeddedBitmaps = Boolean(tables.EBLC || tables.EBDT);
    const isCff = Boolean(tables['CFF '] || tables.CFF2);
    const joinedFamilies = [...familySet].join(' ');
    const isPixelOutline =
      !hasTtHints && !hasEmbeddedBitmaps && /pixel|bitmap|unifont/i.test(joinedFamilies);

    metas.push({
      filePath,
      faceIndex,
      familyNames: [...familySet],
      styleName,
      isBold,
      hasTtHints,
      hasEmbeddedBitmaps,
      isCff,
      isPixelOutline,
    });
  }

  return metas;
}

export function getBundledFontMetas(): FontMeta[] {
  if (cachedFontMetas) return cachedFontMetas;
  const metas: FontMeta[] = [];
  if (fs.existsSync(FONTS_DIR)) {
    const files = fs
      .readdirSync(FONTS_DIR)
      .filter((f) => /\.(ttf|otf|ttc)$/i.test(f))
      .sort()
      .map((f) => path.join(FONTS_DIR, f));
    for (const file of files) {
      try {
        metas.push(...scanFontFile(file));
      } catch {
        // Ignore unreadable/corrupt font files during metadata discovery
      }
    }
  }
  cachedFontMetas = metas;
  return metas;
}

export function getLoadFlagsForFont(meta: FontMeta, cffHintMode: CffHintMode = 'native'): number {
  if (meta.isPixelOutline) {
    return FT.LOAD_RENDER | FT.LOAD_NO_HINTING | FT.LOAD_MONOCHROME;
  }
  if (meta.hasTtHints || meta.hasEmbeddedBitmaps) {
    return FT.LOAD_RENDER | FT.LOAD_TARGET_MONO | FT.LOAD_MONOCHROME;
  }
  if (meta.isCff) {
    return cffHintMode === 'autohint'
      ? FT.LOAD_RENDER | FT.LOAD_TARGET_MONO | FT.LOAD_MONOCHROME | FT.LOAD_FORCE_AUTOHINT
      : FT.LOAD_RENDER | FT.LOAD_TARGET_MONO | FT.LOAD_MONOCHROME;
  }
  return FT.LOAD_RENDER | FT.LOAD_TARGET_MONO | FT.LOAD_MONOCHROME;
}

export function isSyntheticBoldGlyph(meta: FontMeta, fontSizePx: number, wantBold: boolean): boolean {
  return wantBold && !meta.isBold && meta.hasEmbeddedBitmaps && Math.round(fontSizePx) === 16;
}

export function measureFreeTypeTextWidth(
  text: string,
  fontFamily: string,
  fontSizePx: number,
  wantBold = false,
  cffHintMode: CffHintMode = 'native',
  letterSpacingPx = 0
): number {
  if (!text || !Number.isFinite(fontSizePx) || fontSizePx <= 0) return 0;
  const familyStack = parseFontFamilyStack(fontFamily);
  const candidates = resolveCandidateMetas(familyStack, wantBold);
  if (candidates.length === 0) return 0;

  const faces = candidates.map((m) => getOrLoadFace(m));
  const letterSpacing26_6 = Math.round(letterSpacingPx * 64);
  let penX26_6 = 0;
  let prevEntry: CachedFace | null = null;
  let prevGid = 0;
  let hasSyntheticBold = false;
  let glyphIndex = 0;

  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;

    let chosen = faces[0];
    if (cp !== 0x20) {
      for (const candidate of faces) {
        if (candidate.face.charIndex(cp) !== 0) {
          chosen = candidate;
          break;
        }
      }
    }

    if (glyphIndex > 0 && letterSpacing26_6 !== 0) {
      penX26_6 += letterSpacing26_6;
    }

    const flags = getLoadFlagsForFont(chosen.meta, cffHintMode);
    const glyph = loadCachedGlyph(chosen, cp, fontSizePx, flags);
    if (prevEntry && prevEntry.key === chosen.key && prevGid !== 0 && glyph.gid !== 0) {
      ensureFaceSize(chosen, fontSizePx);
      penX26_6 += chosen.face.kerning(prevGid, glyph.gid, FT.KERNING_DEFAULT).x;
    }
    if (isSyntheticBoldGlyph(chosen.meta, fontSizePx, wantBold) && glyph.runs.length > 0) {
      hasSyntheticBold = true;
    }
    penX26_6 += glyph.advanceX26_6;
    prevEntry = chosen;
    prevGid = glyph.gid;
    glyphIndex++;
  }

  return penX26_6 / 64 + (hasSyntheticBold ? 1 : 0);
}

export function hasFreeTypeGlyphs(text: string, fontFamily: string, wantBold = false): boolean {
  const familyStack = parseFontFamilyStack(fontFamily);
  const candidates = resolveCandidateMetas(familyStack, wantBold);
  if (candidates.length === 0) return false;
  const faces = candidates.map((m) => getOrLoadFace(m));
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || cp === 0x20) continue;
    let found = false;
    for (const f of faces) {
      if (f.face.charIndex(cp) !== 0) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

function getOrLoadFace(meta: FontMeta): CachedFace {
  const key = `${meta.filePath}#${meta.faceIndex}`;
  const existing = faceCache.get(key);
  if (existing) return existing;
  const bytes = fs.readFileSync(meta.filePath);
  const face = ft.newFace(bytes, meta.faceIndex);
  const entry: CachedFace = { key, meta, face, lastSizeKey: '' };
  faceCache.set(key, entry);
  return entry;
}

function ensureFaceSize(entry: CachedFace, fontSizePx: number): string {
  const rounded = Math.round(fontSizePx);
  const isInteger = Math.abs(fontSizePx - rounded) < 1e-3;
  const sizeKey = isInteger ? `px:${rounded}` : `pt:${Math.round(fontSizePx * 64)}`;
  if (entry.lastSizeKey !== sizeKey) {
    if (isInteger) {
      entry.face.setPixelSize(rounded, 0);
    } else {
      entry.face.setCharSize(0, Math.round(fontSizePx * 64), 72, 72);
    }
    entry.lastSizeKey = sizeKey;
  }
  return sizeKey;
}

function extractMonoRuns(
  buffer: Uint8Array,
  width: number,
  rows: number,
  pitch: number,
  bitmapLeft: number,
  bitmapTop: number
): PixelRun[] {
  const runs: PixelRun[] = [];
  const absPitch = Math.abs(pitch);
  for (let row = 0; row < rows; row++) {
    const srcRow = pitch >= 0 ? row : rows - 1 - row;
    const rowOff = srcRow * absPitch;
    const dy = row - bitmapTop;
    let runStart = -1;
    for (let col = 0; col < width; col++) {
      const bit = (buffer[rowOff + (col >> 3)] & (0x80 >> (col & 7))) !== 0;
      if (bit) {
        if (runStart < 0) runStart = col;
      } else if (runStart >= 0) {
        runs.push({ dx: bitmapLeft + runStart, dy, len: col - runStart });
        runStart = -1;
      }
    }
    if (runStart >= 0) {
      runs.push({ dx: bitmapLeft + runStart, dy, len: width - runStart });
    }
  }
  return runs;
}

function loadCachedGlyph(
  entry: CachedFace,
  codepoint: number,
  fontSizePx: number,
  flags: number
): CachedGlyph {
  const sizeKey = ensureFaceSize(entry, fontSizePx);
  const cacheKey = `${entry.key}|${sizeKey}|${flags}|${codepoint}`;
  const cached = glyphCache.get(cacheKey);
  if (cached) return cached;

  const gid = entry.face.charIndex(codepoint);
  const loaded = entry.face.loadGlyph({ index: gid, flags });

  let runs: PixelRun[] = [];
  if (loaded.width > 0 && loaded.rows > 0 && loaded.buffer.length > 0) {
    if (loaded.pixelMode === FT.PIXEL_MODE_MONO) {
      runs = extractMonoRuns(
        loaded.buffer,
        loaded.width,
        loaded.rows,
        loaded.pitch,
        loaded.bitmapLeft,
        loaded.bitmapTop
      );
    } else if (loaded.pixelMode === FT.PIXEL_MODE_GRAY) {
      const absPitch = Math.abs(loaded.pitch);
      for (let row = 0; row < loaded.rows; row++) {
        const srcRow = loaded.pitch >= 0 ? row : loaded.rows - 1 - row;
        const rowOff = srcRow * absPitch;
        const dy = row - loaded.bitmapTop;
        let runStart = -1;
        for (let col = 0; col < loaded.width; col++) {
          const on = loaded.buffer[rowOff + col] >= 128;
          if (on) {
            if (runStart < 0) runStart = col;
          } else if (runStart >= 0) {
            runs.push({ dx: loaded.bitmapLeft + runStart, dy, len: col - runStart });
            runStart = -1;
          }
        }
        if (runStart >= 0) {
          runs.push({ dx: loaded.bitmapLeft + runStart, dy, len: loaded.width - runStart });
        }
      }
    }
  }

  const glyph: CachedGlyph = {
    gid,
    advanceX26_6: loaded.advance.x,
    runs,
  };

  if (glyphCache.size >= MAX_GLYPH_CACHE_ENTRIES) {
    glyphCache.clear();
  }
  glyphCache.set(cacheKey, glyph);
  return glyph;
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawAttrs)) !== null) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : (m[3] ?? '');
  }
  return attrs;
}

function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|quot|apos|amp);/g, (_all, ent: string) => {
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent === 'amp') return '&';
    if (ent.startsWith('#x')) {
      const cp = parseInt(ent.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    }
    if (ent.startsWith('#')) {
      const cp = parseInt(ent.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    }
    return '';
  });
}

function escapeAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseFontFamilyStack(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((part) => part.trim().replace(/^['"]|['"]$/g, '').trim().toLowerCase())
    .filter((name) => name.length > 0 && !GENERIC_FONT_FAMILIES.has(name));
}

function parseIsBold(raw: string | undefined): boolean {
  if (!raw) return false;
  const v = raw.trim().toLowerCase();
  if (v === 'bold' || v === 'bolder') return true;
  const num = Number(v);
  return Number.isFinite(num) && num >= 600;
}

function resolveCandidateMetas(familyStack: string[], wantBold: boolean): FontMeta[] {
  const all = getBundledFontMetas();
  const candidates: FontMeta[] = [];
  const seen = new Set<string>();

  const pushUnique = (meta: FontMeta) => {
    const key = `${meta.filePath}#${meta.faceIndex}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(meta);
    }
  };

  for (const fam of familyStack) {
    const matches = all.filter((m) => m.familyNames.includes(fam));
    if (matches.length === 0) continue;
    const preferred = matches.filter((m) => m.isBold === wantBold);
    const others = matches.filter((m) => m.isBold !== wantBold);
    for (const m of preferred) pushUnique(m);
    for (const m of others) pushUnique(m);
  }
  return candidates;
}

interface StyledSegment {
  text: string;
  fill: string;
}

function parseTextSegments(
  innerXml: string,
  defaultFill: string,
  preserveWhitespace: boolean
): StyledSegment[] | null {
  const segments: StyledSegment[] = [];
  const fillStack: string[] = [defaultFill];
  const tagRe = /<(\/?)([a-zA-Z_:][\w:.-]*)([^>]*)>/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(innerXml)) !== null) {
    if (m.index > lastIndex) {
      const text = decodeXmlEntities(innerXml.slice(lastIndex, m.index));
      if (text.length > 0) {
        segments.push({ text, fill: fillStack[fillStack.length - 1] });
      }
    }
    const isClose = m[1] === '/';
    const tagName = m[2].toLowerCase();
    const rawAttrs = m[3];

    if (tagName !== 'tspan') {
      return null;
    }

    if (isClose) {
      if (fillStack.length > 1) fillStack.pop();
    } else {
      const attrs = parseAttributes(rawAttrs);
      const attrKeys = Object.keys(attrs);
      // Only allow fill on <tspan>; anything else falls back to Resvg
      if (attrKeys.some((k) => k !== 'fill')) {
        return null;
      }
      const nextFill = attrs.fill ?? fillStack[fillStack.length - 1];
      if (!rawAttrs.trimEnd().endsWith('/')) {
        fillStack.push(nextFill);
      }
    }
    lastIndex = tagRe.lastIndex;
  }

  if (lastIndex < innerXml.length) {
    const text = decodeXmlEntities(innerXml.slice(lastIndex));
    if (text.length > 0) {
      segments.push({ text, fill: fillStack[fillStack.length - 1] });
    }
  }

  if (preserveWhitespace) {
    return segments.map((seg) => ({
      ...seg,
      text: seg.text.replace(/[\t\r\n]/g, ' '),
    }));
  }

  // Collapse XML whitespace across segments and trim leading/trailing spaces
  const collapsed: StyledSegment[] = [];
  let prevEndedWithSpace = true;
  for (const seg of segments) {
    let out = '';
    for (const ch of seg.text) {
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        if (!prevEndedWithSpace) {
          out += ' ';
          prevEndedWithSpace = true;
        }
      } else {
        out += ch;
        prevEndedWithSpace = false;
      }
    }
    if (out.length > 0) {
      collapsed.push({ text: out, fill: seg.fill });
    }
  }
  while (collapsed.length > 0) {
    const last = collapsed[collapsed.length - 1];
    const trimmed = last.text.replace(/ +$/g, '');
    if (trimmed.length === 0) {
      collapsed.pop();
    } else {
      last.text = trimmed;
      break;
    }
  }
  return collapsed;
}

export interface PreprocessSvgOptions {
  cffHintMode?: CffHintMode;
}

export interface PreprocessSvgResult {
  svg: string;
  hadRemainingText: boolean;
  replacedCount: number;
}

export function preprocessSvgTextWithFreeType(
  svg: string,
  expectedWidth: number,
  expectedHeight: number,
  options: PreprocessSvgOptions = {}
): PreprocessSvgResult {
  const cffHintMode: CffHintMode = options.cffHintMode ?? 'native';

  const rootMatch = /<svg\b([^>]*)>/i.exec(svg);
  if (!rootMatch) {
    return { svg, hadRemainingText: svg.includes('<text'), replacedCount: 0 };
  }
  const rootAttrs = parseAttributes(rootMatch[1]);

  if (rootAttrs.viewBox) {
    const parts = rootAttrs.viewBox.trim().split(/[\s,]+/).map(Number);
    if (
      parts.length !== 4 ||
      parts.some((n) => !Number.isFinite(n)) ||
      Math.abs(parts[0]) > 1e-3 ||
      Math.abs(parts[1]) > 1e-3 ||
      Math.abs(parts[2] - expectedWidth) > 1e-3 ||
      Math.abs(parts[3] - expectedHeight) > 1e-3
    ) {
      return { svg, hadRemainingText: true, replacedCount: 0 };
    }
  }
  if (rootAttrs.width !== undefined) {
    const w = parseFloat(rootAttrs.width);
    if (Number.isFinite(w) && Math.abs(w - expectedWidth) > 1e-3) {
      return { svg, hadRemainingText: true, replacedCount: 0 };
    }
  }
  if (rootAttrs.height !== undefined) {
    const h = parseFloat(rootAttrs.height);
    if (Number.isFinite(h) && Math.abs(h - expectedHeight) > 1e-3) {
      return { svg, hadRemainingText: true, replacedCount: 0 };
    }
  }

  const rootFontFamily = rootAttrs['font-family'];
  const rootFontSize = rootAttrs['font-size'];
  const rootFontWeight = rootAttrs['font-weight'];
  const rootFill = rootAttrs.fill ?? '#000000';

  let hadRemainingText = false;
  let replacedCount = 0;

  const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  const outSvg = svg.replace(textRe, (fullMatch, rawAttrs: string, innerXml: string) => {
    if (UNSUPPORTED_TEXT_ATTRS.test(rawAttrs)) {
      hadRemainingText = true;
      return fullMatch;
    }

    const attrs = parseAttributes(rawAttrs);
    const x = attrs.x !== undefined ? parseFloat(attrs.x) : 0;
    const y = attrs.y !== undefined ? parseFloat(attrs.y) : 0;
    const fontSize = parseFloat(attrs['font-size'] ?? rootFontSize ?? '16');
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(fontSize) || fontSize <= 0) {
      hadRemainingText = true;
      return fullMatch;
    }

    const familyStack = parseFontFamilyStack(attrs['font-family'] ?? rootFontFamily);
    const wantBold = parseIsBold(attrs['font-weight'] ?? rootFontWeight);
    const candidates = resolveCandidateMetas(familyStack, wantBold);
    if (candidates.length === 0) {
      hadRemainingText = true;
      return fullMatch;
    }

    const preserveWhitespace = attrs['xml:space'] === 'preserve';
    const defaultFill = attrs.fill ?? rootFill;
    const segments = parseTextSegments(innerXml, defaultFill, preserveWhitespace);
    if (!segments) {
      hadRemainingText = true;
      return fullMatch;
    }
    if (segments.length === 0) {
      replacedCount++;
      return '';
    }

    const faces = candidates.map((m) => getOrLoadFace(m));
    const anchor = attrs['text-anchor'] ?? 'start';

    interface PositionedGlyph {
      fill: string;
      entry: CachedFace;
      glyph: CachedGlyph;
      penX26_6: number;
    }

    const rawLetterSpacing = attrs['letter-spacing'];
    const parsedLs = rawLetterSpacing !== undefined ? parseFloat(rawLetterSpacing) : 0;
    const letterSpacing26_6 = Number.isFinite(parsedLs) ? Math.round(parsedLs * 64) : 0;

    const positioned: PositionedGlyph[] = [];
    let penX26_6 = 0;
    let prevEntry: CachedFace | null = null;
    let prevGid = 0;
    let hasSyntheticBold = false;
    let glyphIndex = 0;

    for (const seg of segments) {
      for (const ch of seg.text) {
        const cp = ch.codePointAt(0);
        if (cp === undefined) continue;

        let chosen = faces[0];
        if (cp !== 0x20) {
          for (const candidate of faces) {
            if (candidate.face.charIndex(cp) !== 0) {
              chosen = candidate;
              break;
            }
          }
        }

        if (glyphIndex > 0 && letterSpacing26_6 !== 0) {
          penX26_6 += letterSpacing26_6;
        }

        const flags = getLoadFlagsForFont(chosen.meta, cffHintMode);
        const glyph = loadCachedGlyph(chosen, cp, fontSize, flags);

        if (prevEntry && prevEntry.key === chosen.key && prevGid !== 0 && glyph.gid !== 0) {
          ensureFaceSize(chosen, fontSize);
          penX26_6 += chosen.face.kerning(prevGid, glyph.gid, FT.KERNING_DEFAULT).x;
        }
        if (isSyntheticBoldGlyph(chosen.meta, fontSize, wantBold) && glyph.runs.length > 0) {
          hasSyntheticBold = true;
        }

        positioned.push({ fill: seg.fill, entry: chosen, glyph, penX26_6 });
        penX26_6 += glyph.advanceX26_6;
        prevEntry = chosen;
        prevGid = glyph.gid;
        glyphIndex++;
      }
    }

    const totalW = penX26_6 / 64 + (hasSyntheticBold ? 1 : 0);
    let startX: number;
    if (anchor === 'middle') {
      startX = Math.round(x - totalW / 2);
    } else if (anchor === 'end') {
      startX = Math.round(x - totalW);
    } else {
      startX = Math.round(x);
    }
    const baselineY = Math.round(y);

    // Group horizontal 1px runs by fill color, preserving SVG paint order across distinct fills
    const colorOrder: string[] = [];
    const pathParts = new Map<string, string[]>();
    for (const item of positioned) {
      if (item.glyph.runs.length === 0) continue;
      let parts = pathParts.get(item.fill);
      if (!parts) {
        parts = [];
        pathParts.set(item.fill, parts);
        colorOrder.push(item.fill);
      }
      const gx = startX + Math.round(item.penX26_6 / 64);
      const synthBold = isSyntheticBoldGlyph(item.entry.meta, fontSize, wantBold);
      for (const r of item.glyph.runs) {
        const len = synthBold ? r.len + 1 : r.len;
        parts.push(`M${gx + r.dx} ${baselineY + r.dy}h${len}v1h${-len}z`);
      }
    }

    replacedCount++;
    if (colorOrder.length === 0) return '';
    return colorOrder
      .map((fill) => {
        const d = pathParts.get(fill)!.join('');
        return `<path fill="${escapeAttr(fill)}" shape-rendering="crispEdges" d="${d}"/>`;
      })
      .join('');
  });

  if (/<text\b/i.test(outSvg)) {
    hadRemainingText = true;
  }

  return { svg: outSvg, hadRemainingText, replacedCount };
}
