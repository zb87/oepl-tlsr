import { describe, expect, it } from 'vitest';
import {
  FONT_SIZE_PRESETS,
  formatFontSummary,
  normalizeFontConfig,
} from '../shared/fonts.js';
import { rasterizeSvgToRgba } from '../server/engine/rasterizer.js';
import {
  LARGE_CJK_FONT_STACK,
  SMALL_CJK_FONT_STACK,
  measureUnifiedTextWidth,
  renderUnifiedText,
  resolveEffectiveFont,
} from '../server/plugins/sdk.js';

function countInkAndGrey(rgba: Uint8Array): { darkCount: number; greyCount: number } {
  let darkCount = 0;
  let greyCount = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    if (r < 40 && g < 40 && b < 40) darkCount++;
    if (r === g && g === b && r > 10 && r < 245) greyCount++;
  }
  return { darkCount, greyCount };
}

function countDiffPixels(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
      diff++;
    }
  }
  return diff;
}

describe('Unified composite typography & FreeType hinting', () => {
  it('removes font-family selection, keeps size/bold config, and ignores legacy saved family keys', () => {
    expect(FONT_SIZE_PRESETS).toEqual([10, 12, 13, 14, 15, 16, 18, 20, 24, 28, 32]);

    const norm = normalizeFontConfig({ family: 'pixel-12', size: 18, bold: true, color: 'red', align: 'center' });
    expect('family' in norm).toBe(false);
    expect(norm.size).toBe(18);
    expect(norm.bold).toBe(true);
    expect(norm.color).toBe('red');
    expect(norm.align).toBe('center');

    expect(formatFontSummary({ family: 'unifont', size: 16, bold: true })).toBe('16px · Bold · Left');
    expect(formatFontSummary({ size: 'auto' })).toBe('Auto · Left');
  });

  it('routes <=16px to DejaVu Sans + WenQuanYi Zen Hei Sharp and >16px to DejaVu Sans + Noto Sans CJK SC', () => {
    for (const px of [10, 12, 13, 14, 15, 16]) {
      const eff = resolveEffectiveFont({ size: px }, 12);
      expect(eff.fontSize).toBe(px);
      expect(eff.svgFontSize).toBe(px);
      expect(eff.fontFamily).toBe(SMALL_CJK_FONT_STACK);
    }
    for (const px of [17, 18, 20, 24, 32]) {
      const eff = resolveEffectiveFont({ size: px }, 12);
      expect(eff.fontSize).toBe(px);
      expect(eff.svgFontSize).toBe(px);
      expect(eff.fontFamily).toBe(LARGE_CJK_FONT_STACK);
    }
  });

  it('applies exact bold rules: non-CJK always bold, CJK unbolded <16px, +1px synthetic bold ===16px, Noto Bold >16px', () => {
    const renderPair = (text: string, size: number) => {
      const regOut = renderUnifiedText({
        boxX: 8,
        boxY: 8,
        boxW: 480,
        boxH: 40,
        text,
        font: { size, bold: false, align: 'left' },
        autoSizePx: size,
        background: 'white',
        colorMode: 'bwr',
      });
      const boldOut = renderUnifiedText({
        boxX: 8,
        boxY: 8,
        boxW: 480,
        boxH: 40,
        text,
        font: { size, bold: true, align: 'left' },
        autoSizePx: size,
        background: 'white',
        colorMode: 'bwr',
      });
      const regSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="56" viewBox="0 0 500 56"><rect width="500" height="56" fill="#FFFFFF"/>${regOut.svg}</svg>`;
      const boldSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="56" viewBox="0 0 500 56"><rect width="500" height="56" fill="#FFFFFF"/>${boldOut.svg}</svg>`;
      const reg = rasterizeSvgToRgba(regSvg, 500, 56);
      const bold = rasterizeSvgToRgba(boldSvg, 500, 56);
      return { reg, bold, regStats: countInkAndGrey(reg.rgba), boldStats: countInkAndGrey(bold.rgba) };
    };

    // Non-CJK: genuine DejaVu Sans Bold adds ink at every size
    for (const sz of [12, 14, 16, 18, 20]) {
      const { regStats, boldStats } = renderPair('1234567890ABCDEFG', sz);
      expect(regStats.greyCount).toBe(0);
      expect(boldStats.greyCount).toBe(0);
      expect(boldStats.darkCount).toBeGreaterThan(regStats.darkCount);
    }

    // CJK < 16px: never bolded (0 differing pixels between bold: false and bold: true)
    for (const sz of [12, 14, 15]) {
      const { reg, bold, regStats, boldStats } = renderPair('年月日温度湿度预警', sz);
      expect(regStats.greyCount).toBe(0);
      expect(boldStats.greyCount).toBe(0);
      expect(countDiffPixels(reg.rgba, bold.rgba)).toBe(0);
    }

    // CJK === 16px: +1px horizontal synthetic bold adds ink with 0 gray pixels
    {
      const { reg, bold, regStats, boldStats } = renderPair('年月日温度湿度预警', 16);
      expect(regStats.greyCount).toBe(0);
      expect(boldStats.greyCount).toBe(0);
      expect(boldStats.darkCount).toBeGreaterThan(regStats.darkCount);
      expect(countDiffPixels(reg.rgba, bold.rgba)).toBeGreaterThan(0);

      const regW = measureUnifiedTextWidth('年月日', { size: 16, bold: false }, 16);
      const boldW = measureUnifiedTextWidth('年月日', { size: 16, bold: true }, 16);
      expect(boldW).toBe(regW + 1);
    }

    // CJK > 16px: genuine Noto Sans CJK SC Bold adds ink with 0 gray pixels
    for (const sz of [18, 20, 24]) {
      const { regStats, boldStats } = renderPair('年月日温度湿度预警', sz);
      expect(regStats.greyCount).toBe(0);
      expect(boldStats.greyCount).toBe(0);
      expect(boldStats.darkCount).toBeGreaterThan(regStats.darkCount);
    }
  });

  it('rasterizes mixed ASCII/CJK text and accented Latin cleanly with zero gray pixels across 10-24px', () => {
    const sample = 'Zürich 14° 今天 周五 预警 ×1';
    for (const px of [10, 12, 13, 14, 15, 16, 18, 20, 24]) {
      for (const bold of [false, true]) {
        const rendered = renderUnifiedText({
          boxX: 8,
          boxY: 8,
          boxW: 384,
          boxH: 36,
          text: sample,
          font: { size: px, bold, align: 'center' },
          autoSizePx: px,
          background: 'white',
          colorMode: 'bwr',
        });
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="52" viewBox="0 0 400 52"><rect width="400" height="52" fill="#FFFFFF"/>${rendered.svg}</svg>`;
        const { rgba } = rasterizeSvgToRgba(svg, 400, 52);
        const { darkCount, greyCount } = countInkAndGrey(rgba);
        expect(darkCount).toBeGreaterThan(0);
        expect(greyCount).toBe(0);
      }
    }
  });

  it('produces different grid-fitted output compared to unhinted Resvg (which emits anti-aliased gray pixels)', () => {
    const cases = [
      { family: SMALL_CJK_FONT_STACK, text: '1234567890ABCDEFG', size: 18 },
      { family: LARGE_CJK_FONT_STACK, text: '温度湿度逾期预警', size: 20 },
    ];

    for (const c of cases) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="44" viewBox="0 0 320 44"><rect width="320" height="44" fill="#FFFFFF"/><text x="8" y="30" font-family="${c.family}" font-size="${c.size}" fill="#000000">${c.text}</text></svg>`;
      const hinted = rasterizeSvgToRgba(svg, 320, 44, { hinting: true });
      const unhinted = rasterizeSvgToRgba(svg, 320, 44, { hinting: false });

      const hStats = countInkAndGrey(hinted.rgba);
      const uStats = countInkAndGrey(unhinted.rgba);
      expect(hStats.darkCount).toBeGreaterThan(0);
      expect(hStats.greyCount).toBe(0);
      expect(uStats.greyCount).toBeGreaterThan(0);
      expect(countDiffPixels(hinted.rgba, unhinted.rgba)).toBeGreaterThan(0);
    }
  });

  it('supports multi-color tspan segments and middle/end text-anchor alignment with hinting enabled', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="64" viewBox="0 0 320 64"><rect width="320" height="64" fill="#FFFFFF"/><text x="160" y="24" text-anchor="middle" font-family="${LARGE_CJK_FONT_STACK}" font-size="18" fill="#000000">9°<tspan fill="#FF0000">/14°</tspan></text><text x="310" y="52" text-anchor="end" font-family="${LARGE_CJK_FONT_STACK}" font-size="18" fill="#000000">预警<tspan fill="#FF0000">×1</tspan></text></svg>`;
    const { rgba } = rasterizeSvgToRgba(svg, 320, 64);

    let blackCount = 0;
    let redCount = 0;
    let otherCount = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      if (r === 255 && g === 255 && b === 255) continue;
      if (r === 0 && g === 0 && b === 0) blackCount++;
      else if (r === 255 && g === 0 && b === 0) redCount++;
      else otherCount++;
    }
    expect(blackCount).toBeGreaterThan(0);
    expect(redCount).toBeGreaterThan(0);
    expect(otherCount).toBe(0);
  });

  it('supports overflow modes (truncate, squeeze, shrink) preserving multi-color tspans and zero gray pixels', () => {
    const normTrunc = normalizeFontConfig({ size: 18, overflow: 'invalid' });
    expect(normTrunc.overflow).toBe('truncate');
    expect(formatFontSummary({ size: 18, overflow: 'truncate' })).toBe('18px · Left');
    expect(formatFontSummary({ size: 18, overflow: 'squeeze' })).toBe('18px · Left · Squeeze');
    expect(formatFontSummary({ size: 18, overflow: 'shrink' })).toBe('18px · Left · Shrink');

    const text = '-22°/-15°';
    const rawSvgInner = '-22°<tspan fill="#000000">/</tspan><tspan fill="#FF0000">-15°</tspan>';
    const boxW = 74;

    const renderMode = (overflow: 'truncate' | 'squeeze' | 'shrink') => {
      const out = renderUnifiedText({
        boxX: 8,
        boxY: 8,
        boxW,
        boxH: 30,
        text,
        rawSvgInner,
        font: { size: 18, bold: true, align: 'center', overflow },
        autoSizePx: 18,
        background: 'white',
        colorMode: 'bwr',
      });
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="46" viewBox="0 0 90 46"><rect width="90" height="46" fill="#FFFFFF"/>${out.svg}</svg>`;
      const { rgba } = rasterizeSvgToRgba(svg, 90, 46);
      let grey = 0;
      let ink = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        if (r === g && g === b && r > 10 && r < 245) grey++;
        if (r < 40 || (r > 200 && g < 40)) ink++;
      }
      return { out, grey, ink };
    };

    const truncRes = renderMode('truncate');
    expect(truncRes.out.svg).toContain('…');
    expect(truncRes.out.svg).not.toContain('<tspan');

    const squeezeRes = renderMode('squeeze');
    expect(squeezeRes.out.svg).not.toContain('…');
    expect(squeezeRes.out.svg).toContain('<tspan fill="#FF0000">');
    expect(squeezeRes.out.svg).toContain('letter-spacing=');
    expect(squeezeRes.out.measuredWidth).toBeLessThanOrEqual(boxW + 0.5);
    expect(squeezeRes.grey).toBe(0);
    expect(squeezeRes.ink).toBeGreaterThan(0);

    const shrinkRes = renderMode('shrink');
    expect(shrinkRes.out.svg).not.toContain('…');
    expect(shrinkRes.out.svg).toContain('<tspan fill="#FF0000">');
    expect(shrinkRes.out.fontSize).toBeLessThan(18);
    expect(shrinkRes.out.measuredWidth).toBeLessThanOrEqual(boxW + 0.5);
    expect(shrinkRes.grey).toBe(0);
    expect(shrinkRes.ink).toBeGreaterThan(0);
  });
});
