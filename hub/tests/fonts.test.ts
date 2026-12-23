import { describe, expect, it } from 'vitest';
import {
  FONT_FAMILY_OPTIONS,
  FONT_SIZE_PRESETS,
  bestFontFamilyForSize,
  formatFontSummary,
  normalizeFontFamily,
} from '../shared/fonts.js';
import { rasterizeSvgToRgba } from '../server/engine/rasterizer.js';
import {
  measurePixelTextWidth,
  measureUnifiedTextWidth,
  pixelFontSvgSize,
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

describe('WenQuanYi Bitmap Song 13px-15px font support', () => {
  it('registers pixel-13, pixel-14, and pixel-15 options, presets, normalization, summaries, and best-match mapping', () => {
    const values = FONT_FAMILY_OPTIONS.map((o) => o.value);
    expect(values).toContain('pixel-13');
    expect(values).toContain('pixel-14');
    expect(values).toContain('pixel-15');
    expect(values.indexOf('pixel-12')).toBeLessThan(values.indexOf('pixel-13'));
    expect(values.indexOf('pixel-13')).toBeLessThan(values.indexOf('pixel-14'));
    expect(values.indexOf('pixel-14')).toBeLessThan(values.indexOf('pixel-15'));
    expect(values.indexOf('pixel-15')).toBeLessThan(values.indexOf('unifont'));

    expect(FONT_SIZE_PRESETS).toEqual([10, 12, 13, 14, 15, 16, 20, 24, 28, 32]);

    expect(normalizeFontFamily('pixel-13')).toBe('pixel-13');
    expect(normalizeFontFamily('pixel-14')).toBe('pixel-14');
    expect(normalizeFontFamily('pixel-15')).toBe('pixel-15');

    expect(formatFontSummary({ family: 'pixel-13', size: 'auto' })).toContain('WQY 13');
    expect(formatFontSummary({ family: 'pixel-14', size: 'auto' })).toContain('WQY 14');
    expect(formatFontSummary({ family: 'pixel-15', size: 'auto' })).toContain('WQY 15');

    expect(bestFontFamilyForSize(13, 'auto')).toBe('pixel-13');
    expect(bestFontFamilyForSize(14, 'auto')).toBe('pixel-14');
    expect(bestFontFamilyForSize(15, 'auto')).toBe('pixel-15');
    expect(bestFontFamilyForSize(24, 'pixel-13')).toBe('auto');
    expect(bestFontFamilyForSize(24, 'pixel-14')).toBe('auto');
    expect(bestFontFamilyForSize(24, 'pixel-15')).toBe('auto');
  });

  it('resolves logical fontSize separately from native svgFontSize for explicit and auto families', () => {
    const cases = [
      { family: 'pixel-13' as const, px: 13 as const, nativeSvg: 15 },
      { family: 'pixel-14' as const, px: 14 as const, nativeSvg: 15 },
      { family: 'pixel-15' as const, px: 15 as const, nativeSvg: 18 },
    ];

    for (const c of cases) {
      const explicitAuto = resolveEffectiveFont({ family: c.family, size: 'auto' }, 20, '今天');
      expect(explicitAuto.kind).toBe('pixel');
      expect(explicitAuto.metricSource).toBe(c.px);
      expect(explicitAuto.fontSize).toBe(c.px);
      expect(explicitAuto.svgFontSize).toBe(c.nativeSvg);
      expect(explicitAuto.fontFamily).toContain(`WenQuanYi Bitmap Song ${c.px}px`);

      const explicitScaled = resolveEffectiveFont({ family: c.family, size: c.px * 2 }, 12, '今天');
      expect(explicitScaled.fontSize).toBe(c.px * 2);
      expect(explicitScaled.svgFontSize).toBe(c.nativeSvg * 2);
      expect(pixelFontSvgSize(c.px, 28)).toBe(Number(((28 * c.nativeSvg) / c.px).toFixed(2)));

      const autoMatched = resolveEffectiveFont({ family: 'auto', size: c.px }, 12, 'Hello 今天');
      expect(autoMatched.kind).toBe('pixel');
      expect(autoMatched.metricSource).toBe(c.px);
      expect(autoMatched.fontSize).toBe(c.px);
      expect(autoMatched.svgFontSize).toBe(c.nativeSvg);
      expect(autoMatched.fontFamily).toContain(`WenQuanYi Bitmap Song ${c.px}px`);
    }
  });

  it('measures exact integer pixel widths for CJK and ASCII and falls back cleanly for missing Latin accents', () => {
    expect(measurePixelTextWidth('今天', 13)).toBe(26);
    expect(measurePixelTextWidth('今天', 14)).toBe(28);
    expect(measurePixelTextWidth('今天', 15)).toBe(30);

    expect(measurePixelTextWidth('H', 13)).toBe(8);
    expect(measurePixelTextWidth('H', 14)).toBe(8);
    expect(measurePixelTextWidth('H', 15)).toBe(9);

    expect(measureUnifiedTextWidth('今天', { family: 'pixel-13', size: 'auto' }, 12)).toBe(26);
    expect(measureUnifiedTextWidth('今天', { family: 'pixel-14', size: 'auto' }, 12)).toBe(28);
    expect(measureUnifiedTextWidth('今天', { family: 'pixel-15', size: 'auto' }, 12)).toBe(30);
    expect(measureUnifiedTextWidth('今天', { family: 'pixel-14', size: 'auto', bold: true }, 12)).toBe(29);

    // 'ü' is missing from WenQuanYi 13-15px; width should fall back to DejaVu Sans instead of 0
    for (const px of [13, 14, 15] as const) {
      const withUmlaut = measurePixelTextWidth('Zürich', px);
      const withoutUmlaut = measurePixelTextWidth('Zrich', px);
      expect(withUmlaut).toBeGreaterThan(withoutUmlaut + 4);
    }
  });

  it('rasterizes renderUnifiedText output at 13px, 14px, and 15px with zero anti-aliased gray pixels', () => {
    const sample = 'Hello 14° 今天 周五 预警 ×1';
    for (const px of [13, 14, 15] as const) {
      const configs = [
        { family: `pixel-${px}` as const, size: 'auto' as const, bold: false, align: 'left' as const },
        { family: `pixel-${px}` as const, size: 'auto' as const, bold: true, align: 'center' as const },
        { family: 'auto' as const, size: px, bold: false, align: 'right' as const },
      ];
      for (const font of configs) {
        const rendered = renderUnifiedText({
          boxX: 8,
          boxY: 8,
          boxW: 284,
          boxH: 32,
          text: sample,
          font,
          autoSizePx: 12,
          background: 'white',
          colorMode: 'bwr',
        });
        expect(rendered.fontSize).toBe(px);
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="48" viewBox="0 0 300 48"><rect width="300" height="48" fill="#FFFFFF"/>${rendered.svg}</svg>`;
        const { rgba } = rasterizeSvgToRgba(svg, 300, 48);
        const { darkCount, greyCount } = countInkAndGrey(rgba);
        expect(darkCount).toBeGreaterThan(0);
        expect(greyCount).toBe(0);
      }
    }
  });
});
