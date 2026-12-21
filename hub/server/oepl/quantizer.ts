import crypto from 'node:crypto';
import type { ColorVariant, DitherMode, Rotation } from '../../shared/types.js';
import { packPlanesWithOptionalG5 } from './g5.js';

export interface QuantizeTargetSpec {
  width: number;      // Physical panel width (ti.w)
  height: number;     // Physical panel height (ti.h)
  bufRot: number;     // Panel controller framebuffer rotation (ti.rot: 0..3)
  bpp: number;        // 1 or 2
  hwColor: string;    // 'BW' | 'BWR' | 'BWY' | 'BWRY'
  rotate: Rotation;   // Tag rotation 0..3
  dither: DitherMode; // 0=Nearest, 1=Error Diffusion, 2=Pattern
  invert: boolean;
  allowG5: boolean;
  forceBw: boolean;
}

export interface QuantizeResult {
  payload: Uint8Array;
  payloadHash: string; // MD5 hex (32 lowercase chars) matching OEPL AP
  datatype: number;    // 0x31 (G5), 0x21 (RAW 2bpp), 0x20 (RAW 1bpp)
  formatLabel: string;
  payloadBytes: number;
  rawBytes: number;
  /** Logical upright width/height after tag rotation */
  logicalWidth: number;
  logicalHeight: number;
  /** Effective framebuffer dimensions sent to controller */
  bufWidth: number;
  bufHeight: number;
  /** Upright quantized RGBA buffer (logicalWidth x logicalHeight) for WYSIWYG PNG preview */
  previewRgba: Uint8Array;
  hasColor: boolean;
  effectiveColorMode: ColorVariant;
}

// Realistic e-paper ink colors for human WYSIWYG preview
const PREVIEW_PALETTE: Record<string, [number, number, number]> = {
  white: [247, 246, 242],
  black: [22, 22, 22],
  red: [200, 32, 32],
  yellow: [235, 200, 20],
};

function isGrey(r: number, g: number, b: number): boolean {
  return Math.abs(r - g) < 20 && Math.abs(b - g) < 20;
}

function colorDist(
  r: number,
  g: number,
  b: number,
  grey: boolean,
  pr: number,
  pg: number,
  pb: number,
  isCol: boolean
): number {
  if (grey && isCol) return 1e12;
  const dr = r - pr;
  const dg = g - pg;
  const db = b - pb;
  return ((300 * dr * dr + 547 * dg * dg + 153 * db * db) / 100) | 0;
}

function buildPalettes(hwColor: string, bpp: number): {
  outPal: [number, number, number][];
  matchPal: [number, number, number][];
} {
  const outPal: [number, number, number][] = [PREVIEW_PALETTE.white, PREVIEW_PALETTE.black];
  const matchPal: [number, number, number][] = [
    [255, 255, 255],
    [0, 0, 0],
  ];

  if (bpp > 1) {
    if (hwColor === 'BWR') {
      outPal.push(PREVIEW_PALETTE.red);
      matchPal.push([255, 0, 0]);
    } else if (hwColor === 'BWY') {
      outPal.push(PREVIEW_PALETTE.yellow);
      matchPal.push([255, 255, 0]);
    } else if (hwColor === 'BWRY') {
      outPal.push(PREVIEW_PALETTE.red, PREVIEW_PALETTE.yellow);
      matchPal.push([255, 0, 0], [255, 255, 0]);
    }
  }
  return { outPal, matchPal };
}

export function getLogicalDimensions(width: number, height: number, rotate: Rotation): { width: number; height: number } {
  const rot = ((rotate % 4) + 4) % 4;
  return rot % 2 ? { width: height, height: width } : { width, height };
}

/**
 * Quantizes an upright RGBA buffer locally into the canonical un-inverted e-paper match palette
 * (`#FFFFFF`, `#000000`, `#FF0000`...) using the requested dither mode.
 * Ideal for mixed-dither multi-tile compositing so error diffusion never bleeds across tile boundaries.
 */
export function quantizeRgbaToMatchPalette(
  srcRgba: Uint8Array,
  width: number,
  height: number,
  opts: {
    hwColor: string;
    bpp: number;
    forceBw: boolean;
    dither: DitherMode;
  }
): Uint8Array {
  const srcW = Math.max(1, Math.round(width));
  const srcH = Math.max(1, Math.round(height));
  if (srcRgba.length < srcW * srcH * 4) {
    throw new Error(`Source RGBA buffer size mismatch: got ${srcRgba.length}, expected ${srcW * srcH * 4}`);
  }

  const bpp = opts.forceBw ? 1 : Number(opts.bpp || (opts.hwColor === 'BW' ? 1 : 2));
  const { matchPal: pal } = buildPalettes(opts.hwColor, bpp);

  const outRgba = new Uint8Array(srcW * srcH * 4);
  const errCur = opts.dither === 1 ? new Int32Array((srcW + 4) * 3) : null;
  const errNext = opts.dither === 1 ? new Int32Array((srcW + 4) * 3) : null;

  for (let sy = 0; sy < srcH; sy++) {
    if (errNext) errNext.fill(0);
    const rev = errCur !== null && (sy & 1) !== 0;
    const dir = rev ? -1 : 1;

    for (let i = 0; i < srcW; i++) {
      const sx = rev ? srcW - 1 - i : i;
      const so = (sy * srcW + sx) * 4;
      const alpha = srcRgba[so + 3];
      const sr = alpha === 255 ? srcRgba[so] : Math.round((srcRgba[so] * alpha + 255 * (255 - alpha)) / 255);
      const sg = alpha === 255 ? srcRgba[so + 1] : Math.round((srcRgba[so + 1] * alpha + 255 * (255 - alpha)) / 255);
      const sb = alpha === 255 ? srcRgba[so + 2] : Math.round((srcRgba[so + 2] * alpha + 255 * (255 - alpha)) / 255);

      let chosen = -1;
      for (let c = 0; c < pal.length; c++) {
        if (sr === pal[c][0] && sg === pal[c][1] && sb === pal[c][2]) {
          chosen = c;
          break;
        }
      }

      if (chosen < 0 && opts.dither === 1 && errCur && errNext) {
        const ci = (sx + 2) * 3;
        const er = sr + ((errCur[ci] + 16) >> 5);
        const eg = sg + ((errCur[ci + 1] + 16) >> 5);
        const eb = sb + ((errCur[ci + 2] + 16) >> 5);
        const grey = isGrey(sr, sg, sb);
        let best = 0;
        let bestD = 1e15;
        for (let c = 0; c < pal.length; c++) {
          const dist = colorDist(er, eg, eb, grey, pal[c][0], pal[c][1], pal[c][2], c >= 2);
          if (dist < bestD) {
            bestD = dist;
            best = c;
            if (dist === 0) break;
          }
        }
        chosen = best;
        const mp = pal[best];
        let xr = er - mp[0];
        let xg = eg - mp[1];
        let xb = eb - mp[2];
        const m = Math.max(Math.abs(xr), Math.abs(xg), Math.abs(xb));
        if (m > 255) {
          xr = ((xr * 255) / m) | 0;
          xg = ((xg * 255) / m) | 0;
          xb = ((xb * 255) / m) | 0;
        }
        const addE = (buf: Int32Array, px: number, wt: number) => {
          const k = (px + 2) * 3;
          buf[k] += xr * wt;
          buf[k + 1] += xg * wt;
          buf[k + 2] += xb * wt;
        };
        addE(errCur, sx + dir, 8);
        addE(errCur, sx + 2 * dir, 4);
        addE(errNext, sx - 2, 2);
        addE(errNext, sx - 1, 4);
        addE(errNext, sx, 8);
        addE(errNext, sx + 1, 4);
        addE(errNext, sx + 2, 2);
      } else if (chosen < 0) {
        const grey = isGrey(sr, sg, sb);
        let c1 = 0;
        let c2 = 1;
        let d1 = 1e15;
        let d2 = 1e15;
        for (let c = 0; c < pal.length; c++) {
          const dist = colorDist(sr, sg, sb, grey, pal[c][0], pal[c][1], pal[c][2], c >= 2);
          if (dist < d1) {
            c2 = c1;
            d2 = d1;
            c1 = c;
            d1 = dist;
          } else if (dist < d2) {
            c2 = c;
            d2 = dist;
          }
        }
        chosen = c1;
        if (opts.dither === 2) {
          const rgb1 = (pal[c1][0] << 16) | (pal[c1][1] << 8) | pal[c1][2];
          const rgb2 = (pal[c2][0] << 16) | (pal[c2][1] << 8) | pal[c2][2];
          if (rgb2 > rgb1) {
            const tc = c1;
            c1 = c2;
            c2 = tc;
            const td = d1;
            d1 = d2;
            d2 = td;
          }
          const wt = d1 + d2 > 0 ? d1 / (d1 + d2) : 0;
          let lvl = 4;
          if (wt <= 0.03) lvl = 0;
          else if (wt < 0.3) lvl = 1;
          else if (wt < 0.7) lvl = 2;
          else if (wt < 0.97) lvl = 3;
          const checker = ((sx + sy) & 1) !== 0;
          const sparse = (sy & 1) !== 0 && (((sy >> 1) + sx) & 1) !== 0;
          if (lvl === 0) chosen = c1;
          else if (lvl === 1) chosen = sparse ? c2 : c1;
          else if (lvl === 2) chosen = checker ? c2 : c1;
          else if (lvl === 3) chosen = sparse ? c1 : c2;
          else chosen = c2;
        }
      }

      const mp = pal[chosen];
      outRgba[so] = mp[0];
      outRgba[so + 1] = mp[1];
      outRgba[so + 2] = mp[2];
      outRgba[so + 3] = 255;
    }

    if (errCur && errNext) errCur.set(errNext);
  }

  return outRgba;
}

/**
 * Exact TypeScript port of OEPL AP's `buildDirectBitmapPayload` (web_ui.html)
 * and `StreamingQuantizer` (image_pipeline.cpp).
 */
export function quantizeAndEncode(srcRgba: Uint8Array, spec: QuantizeTargetSpec): QuantizeResult {
  const rot = (((spec.rotate % 4) + 4) % 4) as Rotation;
  const srcW = rot % 2 ? spec.height : spec.width;
  const srcH = rot % 2 ? spec.width : spec.height;
  if (srcRgba.length < srcW * srcH * 4) {
    throw new Error(`Source RGBA buffer size mismatch: got ${srcRgba.length}, expected ${srcW * srcH * 4}`);
  }

  const rb = Number(spec.bufRot || 0);
  const effRot = rb % 2 ? (rot + 3 + (rb - 1)) % 4 : (rot + rb) % 4;
  const bufw = effRot % 2 ? srcH : srcW;
  const bufh = effRot % 2 ? srcW : srcH;
  const planeBytes = (bufw * bufh + 7) >> 3;
  const bpp = spec.forceBw ? 1 : Number(spec.bpp || (spec.hwColor === 'BW' ? 1 : 2));

  const p0 = new Uint8Array(planeBytes);
  const p1 = bpp > 1 ? new Uint8Array(planeBytes) : null;

  const { outPal, matchPal } = buildPalettes(spec.hwColor, bpp);

  const pal = matchPal.map((c) => [...c] as [number, number, number]);
  if (spec.invert) {
    const t = pal[0];
    pal[0] = pal[1];
    pal[1] = t;
  }

  const previewRgba = new Uint8Array(srcW * srcH * 4);
  const errCur = spec.dither === 1 ? new Int32Array((srcW + 4) * 3) : null;
  const errNext = spec.dither === 1 ? new Int32Array((srcW + 4) * 3) : null;
  let hasColor = false;

  for (let sy = 0; sy < srcH; sy++) {
    if (errNext) errNext.fill(0);
    const rev = errCur !== null && (sy & 1) !== 0;
    const dir = rev ? -1 : 1;

    for (let i = 0; i < srcW; i++) {
      const sx = rev ? srcW - 1 - i : i;
      const so = (sy * srcW + sx) * 4;
      const alpha = srcRgba[so + 3];
      // Composite semi-transparent pixels over white paper
      const sr = alpha === 255 ? srcRgba[so] : Math.round((srcRgba[so] * alpha + 255 * (255 - alpha)) / 255);
      const sg = alpha === 255 ? srcRgba[so + 1] : Math.round((srcRgba[so + 1] * alpha + 255 * (255 - alpha)) / 255);
      const sb = alpha === 255 ? srcRgba[so + 2] : Math.round((srcRgba[so + 2] * alpha + 255 * (255 - alpha)) / 255);

      let dx = sx;
      let dy = sy;
      if (effRot === 1) {
        dx = bufw - 1 - sy;
        dy = sx;
      } else if (effRot === 2) {
        dx = bufw - 1 - sx;
        dy = bufh - 1 - sy;
      } else if (effRot === 3) {
        dx = sy;
        dy = bufh - 1 - sx;
      }

      let chosen = -1;
      for (let c = 0; c < pal.length; c++) {
        if (sr === pal[c][0] && sg === pal[c][1] && sb === pal[c][2]) {
          chosen = c;
          break;
        }
      }

      if (chosen < 0 && spec.dither === 1 && errCur && errNext) {
        const ci = (sx + 2) * 3;
        const er = sr + ((errCur[ci] + 16) >> 5);
        const eg = sg + ((errCur[ci + 1] + 16) >> 5);
        const eb = sb + ((errCur[ci + 2] + 16) >> 5);
        const grey = isGrey(sr, sg, sb);
        let best = 0;
        let bestD = 1e15;
        for (let c = 0; c < pal.length; c++) {
          const dist = colorDist(er, eg, eb, grey, pal[c][0], pal[c][1], pal[c][2], c >= 2);
          if (dist < bestD) {
            bestD = dist;
            best = c;
            if (dist === 0) break;
          }
        }
        chosen = best;
        const mp = pal[best];
        let xr = er - mp[0];
        let xg = eg - mp[1];
        let xb = eb - mp[2];
        const m = Math.max(Math.abs(xr), Math.abs(xg), Math.abs(xb));
        if (m > 255) {
          xr = ((xr * 255) / m) | 0;
          xg = ((xg * 255) / m) | 0;
          xb = ((xb * 255) / m) | 0;
        }
        const addE = (buf: Int32Array, px: number, wt: number) => {
          const k = (px + 2) * 3;
          buf[k] += xr * wt;
          buf[k + 1] += xg * wt;
          buf[k + 2] += xb * wt;
        };
        addE(errCur, sx + dir, 8);
        addE(errCur, sx + 2 * dir, 4);
        addE(errNext, sx - 2, 2);
        addE(errNext, sx - 1, 4);
        addE(errNext, sx, 8);
        addE(errNext, sx + 1, 4);
        addE(errNext, sx + 2, 2);
      } else if (chosen < 0) {
        const grey = isGrey(sr, sg, sb);
        let c1 = 0;
        let c2 = 1;
        let d1 = 1e15;
        let d2 = 1e15;
        for (let c = 0; c < pal.length; c++) {
          const dist = colorDist(sr, sg, sb, grey, pal[c][0], pal[c][1], pal[c][2], c >= 2);
          if (dist < d1) {
            c2 = c1;
            d2 = d1;
            c1 = c;
            d1 = dist;
          } else if (dist < d2) {
            c2 = c;
            d2 = dist;
          }
        }
        chosen = c1;
        if (spec.dither === 2) {
          const rgb1 = (pal[c1][0] << 16) | (pal[c1][1] << 8) | pal[c1][2];
          const rgb2 = (pal[c2][0] << 16) | (pal[c2][1] << 8) | pal[c2][2];
          if (rgb2 > rgb1) {
            const tc = c1;
            c1 = c2;
            c2 = tc;
            const td = d1;
            d1 = d2;
            d2 = td;
          }
          const wt = d1 + d2 > 0 ? d1 / (d1 + d2) : 0;
          let lvl = 4;
          if (wt <= 0.03) lvl = 0;
          else if (wt < 0.3) lvl = 1;
          else if (wt < 0.7) lvl = 2;
          else if (wt < 0.97) lvl = 3;
          const checker = ((dx + dy) & 1) !== 0;
          const sparse = (dy & 1) !== 0 && (((dy >> 1) + dx) & 1) !== 0;
          if (lvl === 0) chosen = c1;
          else if (lvl === 1) chosen = sparse ? c2 : c1;
          else if (lvl === 2) chosen = checker ? c2 : c1;
          else if (lvl === 3) chosen = sparse ? c1 : c2;
          else chosen = c2;
        }
      }

      if (chosen >= 2) hasColor = true;
      const bitPos = dy * bufw + dx;
      const byteIdx = bitPos >> 3;
      const mask = 1 << (7 - (bitPos & 7));
      if (chosen === 1 || chosen === 3) p0[byteIdx] |= mask;
      if (p1 && (chosen === 2 || chosen === 3)) p1[byteIdx] |= mask;

      // Upright preview pixel uses outPal[chosen] (with invert visually applied if requested)
      const visIdx = spec.invert && chosen < 2 ? 1 - chosen : chosen;
      const dp = outPal[visIdx];
      previewRgba[so] = dp[0];
      previewRgba[so + 1] = dp[1];
      previewRgba[so + 2] = dp[2];
      previewRgba[so + 3] = 255;
    }

    if (errCur && errNext) errCur.set(errNext);
  }

  const writeTwoPlanes = bpp > 1 && hasColor;
  const packed = packPlanesWithOptionalG5(p0, writeTwoPlanes ? p1 : null, bufw, bufh, spec.allowG5);
  const payloadHash = crypto.createHash('md5').update(packed.payload).digest('hex');

  return {
    payload: packed.payload,
    payloadHash,
    datatype: packed.datatype,
    formatLabel: packed.formatLabel,
    payloadBytes: packed.payload.length,
    rawBytes: packed.rawBytes,
    logicalWidth: srcW,
    logicalHeight: srcH,
    bufWidth: bufw,
    bufHeight: bufh,
    previewRgba,
    hasColor,
    effectiveColorMode: bpp > 1 && !spec.forceBw ? 'bwr' : 'bw',
  };
}
