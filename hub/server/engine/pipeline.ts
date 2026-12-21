import { normalizeTileBoxStyle, solveLayoutGeometry } from '../../shared/layoutTree.js';
import type {
  ColorOverride,
  ColorVariant,
  ComputedDividerLine,
  ComputedTileRect,
  DitherMode,
  LayoutDisplayOverride,
  LayoutNode,
  LayoutStyle,
  Rotation,
  TextHitBox,
  TileBgColor,
  TilePadding,
} from '../../shared/types.js';
import { encodeRgbaToPng } from '../oepl/png.js';
import {
  getLogicalDimensions,
  quantizeAndEncode,
  quantizeRgbaToMatchPalette,
  type QuantizeResult,
} from '../oepl/quantizer.js';
import {
  PIXEL_FONT_10,
  PIXEL_FONT_12,
  applyTileConfigDefaults,
  escapeXml,
  pixelText,
  resolveAccentHex,
  resolveBackgroundHex,
  resolveInkHex,
  truncatePixelText,
  type EpaperPlugin,
  type PluginRenderOutput,
  type PluginTileDefinition,
} from '../plugins/sdk.js';
import { rasterizeSvgToRgba } from './rasterizer.js';

export interface DisplayHardwareSpec {
  width: number;
  height: number;
  bufRot: number;
  bpp: number;
  hwColor: string;
  capabilities: number;
  apLut: number;
}

export interface DisplayRenderOptions {
  colorMode: ColorOverride;
  rotate: Rotation;
  lut: number;
  dither: DitherMode;
  invert: boolean;
}

export function applyDisplayOverrides(
  base: DisplayRenderOptions,
  ...overrides: Array<Partial<LayoutDisplayOverride> | null | undefined>
): { opts: DisplayRenderOptions; overridden: boolean } {
  let colorMode: ColorOverride = base.colorMode;
  let lut: number = base.lut;
  let overridden = false;

  for (const ov of overrides) {
    if (!ov) continue;
    if (ov.colorMode === 'bwr' || ov.colorMode === 'bw') {
      colorMode = ov.colorMode;
      overridden = true;
    }
    if (typeof ov.lut === 'number' && Number.isFinite(ov.lut) && ov.lut >= 0) {
      lut = Math.max(0, Math.min(4, Math.round(ov.lut)));
      overridden = true;
    }
  }

  return {
    opts: { ...base, colorMode, lut },
    overridden,
  };
}

export function resolveEffectiveColorAndLut(
  hw: DisplayHardwareSpec,
  opts: Pick<DisplayRenderOptions, 'colorMode' | 'lut'>,
  layoutColorMode: ColorVariant = 'bwr'
): { colorMode: ColorVariant; forceBw: boolean; lut: number } {
  const supportsColor = hw.bpp > 1 && hw.hwColor !== 'BW';
  let colorMode: ColorVariant;
  let forceBw: boolean;

  if (!supportsColor || opts.colorMode === 'bw') {
    colorMode = 'bw';
    forceBw = true;
  } else if (opts.colorMode === 'bwr') {
    colorMode = 'bwr';
    forceBw = false;
  } else {
    // 'inherit' — follow layout canvas colorMode (already clamped to 'bw' for BW-only tags above)
    colorMode = layoutColorMode === 'bw' ? 'bw' : 'bwr';
    forceBw = colorMode === 'bw';
  }

  const rawLut = Number.isFinite(opts.lut) ? Math.round(opts.lut) : 1;
  const lut = Math.max(0, Math.min(4, rawLut));

  return { colorMode, forceBw, lut };
}

export interface ResolvedTileRenderInput {
  status: 'ok' | 'cached' | 'error' | 'empty';
  plugin?: EpaperPlugin;
  tile?: PluginTileDefinition;
  globalConfig?: Record<string, unknown>;
  data?: unknown;
  error?: string;
}

export interface PipelineRenderOutput extends QuantizeResult {
  pngBuffer: Uint8Array;
  effectiveLut: number;
  tileRects: ComputedTileRect[];
  dividers: ComputedDividerLine[];
  textHitBoxes: TextHitBox[];
}

function bgToMatchRgb(bg: TileBgColor, colorMode: ColorVariant): [number, number, number] {
  if (bg === 'black') return [0, 0, 0];
  if (bg === 'red') return colorMode === 'bwr' ? [255, 0, 0] : [0, 0, 0];
  return [255, 255, 255];
}

function fillRectRgba(
  buf: Uint8Array,
  bufW: number,
  bufH: number,
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: [number, number, number]
): void {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(bufW, Math.round(x + w));
  const y1 = Math.min(bufH, Math.round(y + h));
  const [r, g, b] = rgb;
  for (let py = y0; py < y1; py++) {
    let off = (py * bufW + x0) * 4;
    for (let px = x0; px < x1; px++) {
      buf[off] = r;
      buf[off + 1] = g;
      buf[off + 2] = b;
      buf[off + 3] = 255;
      off += 4;
    }
  }
}

function blitClippedRgba(
  dst: Uint8Array,
  dstW: number,
  dstH: number,
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dx: number,
  dy: number,
  clipW: number,
  clipH: number
): void {
  const copyW = Math.min(srcW, clipW, dstW - dx);
  const copyH = Math.min(srcH, clipH, dstH - dy);
  if (copyW <= 0 || copyH <= 0) return;

  const startX = Math.max(0, dx);
  const startY = Math.max(0, dy);
  const sxOff = startX - dx;
  const syOff = startY - dy;
  const effW = Math.min(copyW - sxOff, dstW - startX);
  const effH = Math.min(copyH - syOff, dstH - startY);
  if (effW <= 0 || effH <= 0) return;

  for (let row = 0; row < effH; row++) {
    const srcStart = ((row + syOff) * srcW + sxOff) * 4;
    const dstStart = ((startY + row) * dstW + startX) * 4;
    dst.set(src.subarray(srcStart, srcStart + effW * 4), dstStart);
  }
}

function drawDividersOnRgba(
  buf: Uint8Array,
  bufW: number,
  bufH: number,
  dividers: ComputedDividerLine[],
  colorMode: ColorVariant
): void {
  const setPixel = (px: number, py: number, rgb: [number, number, number]) => {
    if (px < 0 || py < 0 || px >= bufW || py >= bufH) return;
    const off = (py * bufW + px) * 4;
    buf[off] = rgb[0];
    buf[off + 1] = rgb[1];
    buf[off + 2] = rgb[2];
    buf[off + 3] = 255;
  };

  for (const d of dividers) {
    if (d.style === 'none') continue;
    const rgb: [number, number, number] =
      d.color === 'red' && colorMode === 'bwr' ? [255, 0, 0] : [0, 0, 0];

    if (d.direction === 'row') {
      const startX = d.x1 - (d.thickness === 2 ? 1 : 0);
      for (let py = d.y1; py <= d.y2; py++) {
        if (d.style === 'dashed' && ((py - d.y1) & 3) >= 2) continue;
        for (let t = 0; t < d.thickness; t++) {
          setPixel(startX + t, py, rgb);
        }
      }
    } else {
      const startY = d.y1 - (d.thickness === 2 ? 1 : 0);
      for (let px = d.x1; px <= d.x2; px++) {
        if (d.style === 'dashed' && ((px - d.x1) & 3) >= 2) continue;
        for (let t = 0; t < d.thickness; t++) {
          setPixel(px, startY + t, rgb);
        }
      }
    }
  }
}

function renderEmptyTileSvg(
  w: number,
  h: number,
  colorMode: ColorVariant,
  bg: TileBgColor,
  isPreview: boolean
): string {
  const bgHex = resolveBackgroundHex(bg, colorMode);
  if (!isPreview || w < 24 || h < 18) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${bgHex}"/></svg>`;
  }
  const ink = resolveInkHex('auto', bg, colorMode);
  const label = truncatePixelText('Empty Tile', w - 12, 10, false);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${PIXEL_FONT_10}">
    <rect width="${w}" height="${h}" fill="${bgHex}"/>
    <rect x="2" y="2" width="${Math.max(1, w - 4)}" height="${Math.max(1, h - 4)}" fill="none" stroke="${ink}" stroke-width="1" stroke-dasharray="3 3" shape-rendering="crispEdges"/>
    ${label ? pixelText({ x: Math.round(w / 2), y: Math.round(h / 2 + 4), size: 10, text: escapeXml(label), fill: ink, anchor: 'middle' }) : ''}
  </svg>`;
}

function renderTileErrorSvg(
  w: number,
  h: number,
  colorMode: ColorVariant,
  bg: TileBgColor,
  title: string,
  errMsg: string
): string {
  const bgHex = resolveBackgroundHex(bg, colorMode);
  const ink = resolveInkHex('auto', bg, colorMode);
  const accent = resolveAccentHex(bg, colorMode);
  if (w < 20 || h < 18) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${bgHex}"/><line x1="0" y1="0" x2="${w}" y2="${h}" stroke="${accent}" stroke-width="1"/></svg>`;
  }
  const sz: 10 | 12 = h >= 44 && w >= 120 ? 12 : 10;
  const maxW = Math.max(8, w - 10);
  const head = truncatePixelText(title || 'Tile Error', maxW, sz, true);
  const body = h >= 34 ? truncatePixelText(errMsg || 'Fetch failed', maxW, 10, false) : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${PIXEL_FONT_12}">
    <rect width="${w}" height="${h}" fill="${bgHex}"/>
    <rect x="1" y="1" width="${Math.max(1, w - 2)}" height="${Math.max(1, h - 2)}" fill="none" stroke="${accent}" stroke-width="1" stroke-dasharray="2 2" shape-rendering="crispEdges"/>
    ${head ? pixelText({ x: 5, y: 4 + sz, size: sz, text: escapeXml(head), fill: accent, bold: true }) : ''}
    ${body ? pixelText({ x: 5, y: 10 + sz + 10, size: 10, text: escapeXml(body), fill: ink }) : ''}
  </svg>`;
}

function resolveTileEffectiveDither(
  tileConfig: Record<string, unknown>,
  tileDef: PluginTileDefinition | undefined,
  renderOut: PluginRenderOutput,
  fallbackDither: DitherMode
): DitherMode {
  const raw = tileConfig.dither;
  if (raw === '0' || raw === 0) return 0;
  if (raw === '1' || raw === 1) return 1;
  if (raw === '2' || raw === 2) return 2;
  if (renderOut.recommendedDither !== undefined) return renderOut.recommendedDither;
  if (tileDef?.recommendedDither !== undefined) return tileDef.recommendedDither;
  return fallbackDither;
}

function renderOutputToRgba(
  rendered: PluginRenderOutput,
  expectedWidth: number,
  expectedHeight: number,
  bg: TileBgColor,
  colorMode: ColorVariant
): Uint8Array {
  if (rendered.kind === 'svg') {
    return rasterizeSvgToRgba(rendered.svg, expectedWidth, expectedHeight).rgba;
  }
  if (rendered.width === expectedWidth && rendered.height === expectedHeight) {
    return rendered.pixels;
  }
  const out = new Uint8Array(expectedWidth * expectedHeight * 4);
  fillRectRgba(out, expectedWidth, expectedHeight, 0, 0, expectedWidth, expectedHeight, bgToMatchRgb(bg, colorMode));
  blitClippedRgba(
    out,
    expectedWidth,
    expectedHeight,
    rendered.pixels,
    rendered.width,
    rendered.height,
    0,
    0,
    expectedWidth,
    expectedHeight
  );
  return out;
}

export async function renderLayoutToDisplayPayload(params: {
  tree: LayoutNode;
  style: LayoutStyle;
  tileInputs: Map<string, ResolvedTileRenderInput>;
  hw: DisplayHardwareSpec;
  opts: DisplayRenderOptions;
  layoutColorMode?: ColorVariant;
  ctx: {
    now: Date;
    timezone: string;
    allowG5Override?: boolean;
    isTrigger?: boolean;
    dataDir?: string;
    isPreview?: boolean;
  };
}): Promise<PipelineRenderOutput> {
  const { tree, style, tileInputs, hw, opts, layoutColorMode, ctx } = params;
  const { colorMode, forceBw, lut } = resolveEffectiveColorAndLut(hw, opts, layoutColorMode ?? 'bwr');
  const logical = getLogicalDimensions(hw.width, hw.height, opts.rotate);
  const geometry = solveLayoutGeometry(tree, logical.width, logical.height, style);

  const compositeRgba = new Uint8Array(logical.width * logical.height * 4);
  fillRectRgba(compositeRgba, logical.width, logical.height, 0, 0, logical.width, logical.height, [255, 255, 255]);
  const textHitBoxes: TextHitBox[] = [];

  for (const rect of geometry.tiles) {
    const bgRgb = bgToMatchRgb(rect.background, colorMode);
    fillRectRgba(compositeRgba, logical.width, logical.height, rect.x, rect.y, rect.width, rect.height, bgRgb);

    const input = tileInputs.get(rect.nodeId);
    let tileRgba: Uint8Array;
    let tileDither: DitherMode = 0;

    if (!input || input.status === 'empty' || !input.plugin || !input.tile) {
      const svg = renderEmptyTileSvg(
        rect.innerWidth,
        rect.innerHeight,
        colorMode,
        rect.background,
        Boolean(ctx.isPreview)
      );
      tileRgba = rasterizeSvgToRgba(svg, rect.innerWidth, rect.innerHeight).rgba;
    } else if (input.status === 'error') {
      const svg = renderTileErrorSvg(
        rect.innerWidth,
        rect.innerHeight,
        colorMode,
        rect.background,
        `${input.plugin.name}`,
        input.error ?? 'Fetch error'
      );
      tileRgba = rasterizeSvgToRgba(svg, rect.innerWidth, rect.innerHeight).rgba;
    } else {
      try {
        const mergedCfg = applyTileConfigDefaults(
          input.plugin,
          input.tile,
          rect.node.config,
          input.globalConfig
        );
        const rendered = await input.tile.render(
          input.data,
          {
            width: rect.innerWidth,
            height: rect.innerHeight,
            colorMode,
            background: rect.background,
          },
          mergedCfg,
          {
            now: ctx.now,
            timezone: ctx.timezone,
            isTrigger: ctx.isTrigger,
            dataDir: ctx.dataDir,
          }
        );
        tileDither = resolveTileEffectiveDither(rect.node.config, input.tile, rendered, opts.dither);
        if (rendered.hitBoxes && rendered.hitBoxes.length > 0) {
          for (const hb of rendered.hitBoxes) {
            textHitBoxes.push({
              tileId: rect.nodeId,
              fieldKey: hb.fieldKey,
              label: hb.label,
              ...(hb.kind ? { kind: hb.kind } : {}),
              x: rect.innerX + hb.x,
              y: rect.innerY + hb.y,
              width: hb.width,
              height: hb.height,
            });
          }
        }
        const rawTileRgba = renderOutputToRgba(
          rendered,
          rect.innerWidth,
          rect.innerHeight,
          rect.background,
          colorMode
        );
        tileRgba = quantizeRgbaToMatchPalette(rawTileRgba, rect.innerWidth, rect.innerHeight, {
          hwColor: hw.hwColor,
          bpp: hw.bpp,
          forceBw,
          dither: tileDither,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const svg = renderTileErrorSvg(
          rect.innerWidth,
          rect.innerHeight,
          colorMode,
          rect.background,
          input.tile.name,
          msg
        );
        tileRgba = rasterizeSvgToRgba(svg, rect.innerWidth, rect.innerHeight).rgba;
      }
    }

    blitClippedRgba(
      compositeRgba,
      logical.width,
      logical.height,
      tileRgba,
      rect.innerWidth,
      rect.innerHeight,
      rect.innerX,
      rect.innerY,
      rect.innerWidth,
      rect.innerHeight
    );
  }

  drawDividersOnRgba(compositeRgba, logical.width, logical.height, geometry.dividers, colorMode);

  const allowG5 = ctx.allowG5Override !== undefined ? ctx.allowG5Override : (hw.capabilities & 8) !== 0;
  const quant = quantizeAndEncode(compositeRgba, {
    width: hw.width,
    height: hw.height,
    bufRot: hw.bufRot,
    bpp: hw.bpp,
    hwColor: hw.hwColor,
    rotate: opts.rotate,
    dither: 0, // Composite pixels are already quantized per-tile to canonical match palette
    invert: opts.invert,
    allowG5,
    forceBw,
  });

  const pngBuffer = encodeRgbaToPng(quant.previewRgba, quant.logicalWidth, quant.logicalHeight);

  return {
    ...quant,
    pngBuffer,
    effectiveLut: lut,
    tileRects: geometry.tiles,
    dividers: geometry.dividers,
    textHitBoxes,
  };
}

export async function renderSingleTilePreview(params: {
  plugin: EpaperPlugin;
  tile: PluginTileDefinition;
  globalConfig: Record<string, unknown>;
  tileConfig: Record<string, unknown>;
  data: unknown;
  width: number;
  height: number;
  colorMode: ColorVariant;
  dither?: DitherMode;
  invert?: boolean;
  background?: TileBgColor;
  padding?: Partial<TilePadding>;
  ctx: { now: Date; timezone: string; dataDir?: string };
}): Promise<{
  pngBuffer: Uint8Array;
  quant: QuantizeResult;
  effectiveDither: DitherMode;
  textHitBoxes: TextHitBox[];
}> {
  const W = Math.max(16, Math.min(1600, Math.round(params.width)));
  const H = Math.max(16, Math.min(1200, Math.round(params.height)));
  const box = normalizeTileBoxStyle({
    padding: params.padding,
    background: params.background ?? 'white',
  });
  const pad = box.padding;
  const left = Math.min(pad.left, Math.max(0, W - 1));
  const right = Math.min(pad.right, Math.max(0, W - 1 - left));
  const top = Math.min(pad.top, Math.max(0, H - 1));
  const bottom = Math.min(pad.bottom, Math.max(0, H - 1 - top));
  const innerW = Math.max(1, W - left - right);
  const innerH = Math.max(1, H - top - bottom);

  const mergedCfg = applyTileConfigDefaults(
    params.plugin,
    params.tile,
    params.tileConfig,
    params.globalConfig
  );

  const rendered = await params.tile.render(
    params.data,
    {
      width: innerW,
      height: innerH,
      colorMode: params.colorMode,
      background: box.background,
    },
    mergedCfg,
    {
      now: params.ctx.now,
      timezone: params.ctx.timezone,
      dataDir: params.ctx.dataDir,
    }
  );

  const effectiveDither = resolveTileEffectiveDither(
    params.tileConfig,
    params.tile,
    rendered,
    params.dither ?? 0
  );

  const outerRgba = new Uint8Array(W * H * 4);
  fillRectRgba(outerRgba, W, H, 0, 0, W, H, bgToMatchRgb(box.background, params.colorMode));

  const innerRgba = renderOutputToRgba(rendered, innerW, innerH, box.background, params.colorMode);
  blitClippedRgba(outerRgba, W, H, innerRgba, innerW, innerH, left, top, innerW, innerH);

  const quant = quantizeAndEncode(outerRgba, {
    width: W,
    height: H,
    bufRot: 0,
    bpp: params.colorMode === 'bwr' ? 2 : 1,
    hwColor: params.colorMode === 'bwr' ? 'BWR' : 'BW',
    rotate: 0,
    dither: effectiveDither,
    invert: Boolean(params.invert),
    allowG5: true,
    forceBw: params.colorMode === 'bw',
  });

  const pngBuffer = encodeRgbaToPng(quant.previewRgba, quant.logicalWidth, quant.logicalHeight);
  const textHitBoxes: TextHitBox[] = (rendered.hitBoxes ?? []).map((hb) => ({
    fieldKey: hb.fieldKey,
    label: hb.label,
    ...(hb.kind ? { kind: hb.kind } : {}),
    x: left + hb.x,
    y: top + hb.y,
    width: hb.width,
    height: hb.height,
  }));
  return { pngBuffer, quant, effectiveDither, textHitBoxes };
}
