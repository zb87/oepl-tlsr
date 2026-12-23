import fs from 'node:fs';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { FONTS_DIR } from '../config.js';

let cachedFontFiles: string[] | null = null;

function getBundledFontFiles(): string[] {
  if (cachedFontFiles) return cachedFontFiles;
  if (!fs.existsSync(FONTS_DIR)) {
    cachedFontFiles = [];
    return cachedFontFiles;
  }
  cachedFontFiles = fs
    .readdirSync(FONTS_DIR)
    .filter((f) => /\.(ttf|otf|ttc)$/i.test(f))
    .sort()
    .map((f) => path.join(FONTS_DIR, f));
  return cachedFontFiles;
}

export interface RasterizedImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

const ON_DEMAND_FONTS: Array<{ fileSuffix: string; svgToken: string }> = [
  { fileSuffix: 'NotoSansCJKsc-Bold.otf', svgToken: 'Noto Sans CJK' },
  { fileSuffix: 'WenQuanYi.Bitmap.Song.13px.ttf', svgToken: 'WenQuanYi Bitmap Song 13px' },
  { fileSuffix: 'WenQuanYi.Bitmap.Song.14px.ttf', svgToken: 'WenQuanYi Bitmap Song 14px' },
  { fileSuffix: 'WenQuanYi.Bitmap.Song.15px.ttf', svgToken: 'WenQuanYi Bitmap Song 15px' },
];

export function rasterizeSvgToRgba(svg: string, expectedWidth: number, expectedHeight: number): RasterizedImage {
  const allFontFiles = getBundledFontFiles();
  const fontFiles = allFontFiles.filter((f) => {
    const rule = ON_DEMAND_FONTS.find((r) => f.endsWith(r.fileSuffix));
    return !rule || svg.includes(rule.svgToken);
  });
  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: expectedWidth,
    },
    font: {
      fontFiles,
      loadSystemFonts: false,
      defaultFontFamily: 'DejaVu Sans',
    },
    shapeRendering: 2, // geometricPrecision
    textRendering: 1,  // optimizeLegibility
  });

  const rendered = resvg.render();
  const w = rendered.width;
  const h = rendered.height;
  const pixels = rendered.pixels; // Uint8Array / Buffer RGBA

  if (w === expectedWidth && h === expectedHeight) {
    return {
      width: w,
      height: h,
      rgba: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength),
    };
  }

  // Pad/crop cleanly onto white canvas if aspect differs slightly
  const out = new Uint8Array(expectedWidth * expectedHeight * 4);
  out.fill(255);
  const copyW = Math.min(w, expectedWidth);
  const copyH = Math.min(h, expectedHeight);
  for (let y = 0; y < copyH; y++) {
    const srcOff = y * w * 4;
    const dstOff = y * expectedWidth * 4;
    out.set(pixels.subarray(srcOff, srcOff + copyW * 4), dstOff);
  }
  return { width: expectedWidth, height: expectedHeight, rgba: out };
}
