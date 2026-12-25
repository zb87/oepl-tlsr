import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSingleTilePreview } from '../server/engine/pipeline.js';
import { rasterizeSvgToRgba } from '../server/engine/rasterizer.js';
import { pixelText } from '../server/plugins/sdk.js';
import { computeWeatherContentHash, fetchSwissWeather } from '../server/plugins/swiss-weather/api.js';
import {
  clearSwissPlacesMemoryCache,
  parseMeteoSwissPointsCsv,
  resolveCachedSwissPlace,
  searchSwissPlaces,
  searchSwissPlacesInList,
} from '../server/plugins/swiss-weather/places.js';
import { renderWeatherIcon } from '../server/plugins/swiss-weather/icons.js';
import swissWeatherPlugin from '../server/plugins/swiss-weather/index.js';
import { SWISS_WEATHER_MOCK_SCENARIOS } from '../server/plugins/swiss-weather/mocks.js';
import { mapMeteoSwissIconToArchetype } from '../server/plugins/swiss-weather/pixel-icons.js';
import { computeTempAxisBounds } from '../server/plugins/swiss-weather/tiles.js';

const TILE_TEST_RECTS = [
  { width: 380, height: 260 },
  { width: 200, height: 220 },
  { width: 290, height: 110 },
  { width: 140, height: 90 },
];

describe('Swiss Weather fine-grained tiles & multi-color rendering', () => {
  it('renders all 4 weather tiles cleanly across wide, square, and compact dimensions in BWR and BW', async () => {
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS.find((s) => s.id === 'heavy-rain')!;
    const fetched = await scenario.getData(
      { postalCode: '800100' },
      { timezone: 'Europe/Zurich' }
    );
    const fixedNow = new Date('2026-12-03T12:05:00.000Z');

    for (const tile of swissWeatherPlugin.tiles) {
      for (const rect of TILE_TEST_RECTS) {
        for (const colorMode of ['bwr', 'bw'] as const) {
          const out = await renderSingleTilePreview({
            plugin: swissWeatherPlugin,
            tile,
            globalConfig: { postalCode: '800100' },
            tileConfig: { locale: 'zh-CN', showPrecipitation: true, days: 4 },
            data: fetched.data,
            width: rect.width,
            height: rect.height,
            colorMode,
            ctx: { now: fixedNow, timezone: 'Europe/Zurich' },
          });
          expect(out.pngBuffer[0]).toBe(137);
          expect(out.quant.logicalWidth).toBe(rect.width);
          expect(out.quant.logicalHeight).toBe(rect.height);
          if (colorMode === 'bw') {
            expect(out.quant.hasColor).toBe(false);
          }
        }
      }
    }
  }, 40_000);

  it('respects upcoming-vertical options (days, includeToday, showPrecipitation, fontSize)', async () => {
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS.find((s) => s.id === 'heavy-rain')!;
    const fetched = await scenario.getData(
      { postalCode: '800100' },
      { timezone: 'Europe/Zurich' }
    );
    const tile = swissWeatherPlugin.tiles.find((t) => t.id === 'upcoming-vertical')!;
    const now = new Date('2026-12-05T05:05:00.000Z');

    const withRain = tile.render(
      fetched.data,
      { width: 220, height: 220, colorMode: 'bwr', background: 'white' },
      {
        days: 3,
        includeToday: true,
        locale: 'zh-CN',
        dayFont: { size: 16, color: 'auto', bold: true, align: 'left', widthMode: 'fixed', fixedWidth: 44 },
        rainFont: { size: 10, color: 'red', bold: false, align: 'right', widthMode: 'fixed', fixedWidth: 40 },
        tempFont: { size: 16, color: 'auto', bold: true, align: 'right', widthMode: 'fixed', fixedWidth: 64 },
        showPrecipitation: true,
        showIcon: true,
      },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(withRain.kind).toBe('svg');
    if (withRain.kind === 'svg') {
      expect(withRain.svg).toContain('>今天<');
      expect(withRain.svg).toContain('mm<');
      expect(withRain.svg).toContain('font-size="16"');
      expect(withRain.hitBoxes?.some((h) => h.fieldKey === 'dayFont')).toBe(true);
      expect(withRain.hitBoxes?.some((h) => h.fieldKey === 'rainFont')).toBe(true);
      expect(withRain.hitBoxes?.some((h) => h.fieldKey === 'tempFont')).toBe(true);
    }

    const noRain = tile.render(
      fetched.data,
      { width: 220, height: 220, colorMode: 'bwr', background: 'white' },
      { days: 3, includeToday: false, locale: 'en', fontSize: '12', showPrecipitation: false, showIcon: true },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(noRain.kind).toBe('svg');
    if (noRain.kind === 'svg') {
      expect(noRain.svg).not.toContain('>Today<');
      expect(noRain.svg).not.toContain('mm<');
      expect(noRain.svg).toContain('font-size="12"');
      expect(noRain.hitBoxes?.some((h) => h.fieldKey === 'rainFont')).toBe(false);
    }

    // Check 4-column icon alignment & 0mm rain collapse: icons across rows MUST share exact x coordinate
    const varyTempsData = structuredClone(fetched.data);
    varyTempsData.forecast[1].temperatureMin = -12;
    varyTempsData.forecast[1].temperatureMax = 15;
    varyTempsData.forecast[1].precipitation = 0;
    varyTempsData.forecast[2].temperatureMin = 2;
    varyTempsData.forecast[2].temperatureMax = 8;
    varyTempsData.forecast[2].precipitation = 4.2;
    varyTempsData.forecast[3].temperatureMin = 0;
    varyTempsData.forecast[3].temperatureMax = 5;
    varyTempsData.forecast[3].precipitation = 0;

    const alignedOut = tile.render(
      varyTempsData,
      { width: 230, height: 180, colorMode: 'bwr', background: 'white' },
      { days: 3, includeToday: false, locale: 'en', fontSize: '12', tempRainLayout: 'side-by-side', showPrecipitation: true, showIcon: true },
      { now, timezone: 'Europe/Zurich' }
    );
    if (alignedOut.kind === 'svg') {
      // Icons from renderWeatherIcon emit <image x="..." .../> or nested <svg x="..." .../> (or droplet)
      const dayBoxes = alignedOut.hitBoxes!.filter((h) => h.fieldKey === 'dayFont');
      const rainBoxes = alignedOut.hitBoxes!.filter((h) => h.fieldKey === 'rainFont');
      const tempBoxes = alignedOut.hitBoxes!.filter((h) => h.fieldKey === 'tempFont');
      expect(dayBoxes).toHaveLength(3);
      expect(rainBoxes).toHaveLength(3);
      expect(tempBoxes).toHaveLength(3);
      // All rows have identical day/rain/temp column bounds so icon column is strictly aligned
      expect(new Set(dayBoxes.map((b) => b.width)).size).toBe(1);
      expect(new Set(rainBoxes.map((b) => b.x)).size).toBe(1);
      expect(new Set(tempBoxes.map((b) => b.x)).size).toBe(1);
    }

    // Zero rain across all displayed rows -> rain column collapses to 0 width even with showPrecipitation=true
    const dryData = structuredClone(varyTempsData);
    for (const d of dryData.forecast) d.precipitation = 0;
    const dryOut = tile.render(
      dryData,
      { width: 230, height: 180, colorMode: 'bwr', background: 'white' },
      { days: 3, includeToday: false, locale: 'en', showPrecipitation: true, showIcon: true },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(dryOut.hitBoxes?.some((h) => h.fieldKey === 'rainFont')).toBe(false);
  });

  it('maps and renders all 70 MeteoSwiss icon IDs cleanly across fixed pixel and vector sizes', () => {
    const ids = [
      ...Array.from({ length: 35 }, (_, i) => i + 1),
      ...Array.from({ length: 35 }, (_, i) => i + 101),
    ];
    for (const id of ids) {
      expect(mapMeteoSwissIconToArchetype(id)).toBeTruthy();
      for (const sz of [16, 24, 32, 48, 88]) {
        const bwr = renderWeatherIcon(id, 0, 0, sz, 'bwr');
        const bw = renderWeatherIcon(id, 0, 0, sz, 'bw');
        expect(bwr.length).toBeGreaterThan(20);
        expect(bw.length).toBeGreaterThan(20);
        expect(bw).not.toContain('#FF0000');
      }
    }
  });

  it('renders centered pixelText labels with zero anti-aliased gray pixels at 10px, 12px, 13px, 14px, 15px, and 16px', () => {
    const words = ['Today', 'Thu', 'Fri', 'Sat', '14°', '9°|<tspan fill="#FF0000">14°</tspan>', 'Alert x1', '预警 ×1', '今天', '周五'];
    for (const size of [10, 12, 13, 14, 15, 16] as const) {
      const elements = words
        .map((w, idx) => pixelText({ x: 151, y: 24 + idx * 24, size, text: w, anchor: 'middle' }))
        .join('');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="280" viewBox="0 0 300 280"><rect width="300" height="280" fill="#FFFFFF"/>${elements}</svg>`;
      const { rgba } = rasterizeSvgToRgba(svg, 300, 280);
      let greyCount = 0;
      let darkCount = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        if (r === g && g === b && r > 10 && r < 245) greyCount++;
        if (r < 40 && g < 40 && b < 40) darkCount++;
      }
      expect(darkCount).toBeGreaterThan(0);
      expect(greyCount).toBe(0);
    }
  });

  it('does not expose showUpdatedStamp on weather tiles', () => {
    for (const tile of swissWeatherPlugin.tiles) {
      expect(tile.configSchema.some((f) => f.key === 'showUpdatedStamp')).toBe(false);
    }
  });

  it('includes extreme-cold mock scenario with -20/-15 range, rain, and alerts', async () => {
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS.find((s) => s.id === 'extreme-cold');
    expect(scenario).toBeTruthy();
    const fetched = await scenario!.getData(
      { postalCode: '800100' },
      { timezone: 'Europe/Zurich' }
    );
    expect(fetched.data.warnings.length).toBeGreaterThanOrEqual(1);
    expect(fetched.data.forecast.some((d) => Math.round(d.temperatureMin) === -20 && Math.round(d.temperatureMax) === -15)).toBe(true);
    expect(fetched.data.forecast[0].precipitation).toBeGreaterThan(0);
  });

  it('exposes iconSize selector with optimizedSizes, clickable icon hitboxes, and same-line rain+alert when wide', async () => {
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS.find((s) => s.id === 'extreme-cold')!;
    const fetched = await scenario.getData(
      { postalCode: '800100' },
      { timezone: 'Europe/Zurich' }
    );
    const fixedNow = new Date('2026-12-05T12:00:00.000Z');

    for (const tile of swissWeatherPlugin.tiles) {
      const iconField = tile.configSchema.find((f) => f.key === 'iconSize');
      expect(iconField?.type).toBe('iconSize');
      expect(iconField?.default).toBe('auto');
      if (iconField?.type === 'iconSize') {
        expect(iconField.optimizedSizes.length).toBeGreaterThanOrEqual(3);
      }
      const rendered = tile.render(
        fetched.data,
        { width: 320, height: 180, colorMode: 'bwr', background: 'white' },
        { iconSize: 28, days: 4, showPrecipitation: true, showWarning: true },
        { now: fixedNow, timezone: 'Europe/Zurich' }
      );
      expect(rendered.hitBoxes?.some((h) => h.fieldKey === 'iconSize' && h.kind === 'icon' && h.width === 28)).toBe(true);
    }

    const currTile = swissWeatherPlugin.tiles.find((t) => t.id === 'current-today')!;
    for (const rect of [
      { width: 380, height: 120 }, // wide layout
      { width: 220, height: 220 }, // compact square/vertical layout
    ]) {
      const out = currTile.render(
        fetched.data,
        { ...rect, colorMode: 'bwr', background: 'white' },
        { locale: 'en', showPrecipitation: true, showWarning: true },
        { now: fixedNow, timezone: 'Europe/Zurich' }
      );
      const rainBox = out.hitBoxes?.find((h) => h.fieldKey === 'rainFont');
      const warnBox = out.hitBoxes?.find((h) => h.fieldKey === 'warningFont');
      expect(rainBox).toBeTruthy();
      expect(warnBox).toBeTruthy();
      // Rain & alert share the same vertical band (inline row) and don't overlap horizontally
      expect(Math.abs(rainBox!.y - warnBox!.y)).toBeLessThanOrEqual(6);
      expect(rainBox!.x + rainBox!.width <= warnBox!.x || warnBox!.x + warnBox!.width <= rainBox!.x).toBe(true);
    }
  });

  it('renders current-today with full range width when current temp is hidden, inline rain+icon alert (×N), and scaled icons', async () => {

    const scenario = SWISS_WEATHER_MOCK_SCENARIOS.find((s) => s.id === 'heavy-rain')!;
    const fetched = await scenario.getData(
      { postalCode: '800100' },
      { timezone: 'Europe/Zurich' }
    );
    const fixedNow = new Date('2026-12-05T12:00:00.000Z');
    const currTile = swissWeatherPlugin.tiles.find((t) => t.id === 'current-today')!;

    // Screenshot repro: 240x125 with showCurrentTemp=false, 32px min/max, 16px rain & alert
    const wideNoCurr = currTile.render(
      fetched.data,
      { width: 240, height: 125, colorMode: 'bwr', background: 'white' },
      {
        locale: 'zh-CN',
        iconSize: 64,
        showCurrentTemp: false,
        showMinMax: true,
        showPrecipitation: true,
        showWarning: true,
        minMaxFont: { size: 32, color: 'auto', bold: true, align: 'right', widthMode: 'auto' },
        rainFont: { size: 16, color: 'red', bold: false, align: 'right', widthMode: 'auto' },
        warningFont: { size: 16, color: 'white', bold: true, align: 'left', widthMode: 'auto' },
      },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    expect(wideNoCurr.kind).toBe('svg');
    if (wideNoCurr.kind === 'svg') {
      expect(wideNoCurr.svg).toContain('9°');
      expect(wideNoCurr.svg).toContain('14°');
      expect(wideNoCurr.svg).not.toContain('…');
      expect(wideNoCurr.svg).toContain('×1');
      expect(wideNoCurr.svg).not.toContain('预警');
      // Scaled icons (16 * 0.9 = 14 / 16 * 0.92 = 15) and legacy white->red guard on white background
      expect(wideNoCurr.svg).toContain('width="14" height="14"');
      expect(wideNoCurr.svg).toContain('width="15" height="15"');
      expect(wideNoCurr.svg).toContain('fill="#FF0000"');
    }
    const wideRain = wideNoCurr.hitBoxes?.find((h) => h.fieldKey === 'rainFont');
    const wideWarn = wideNoCurr.hitBoxes?.find((h) => h.fieldKey === 'warningFont');
    expect(wideRain).toBeTruthy();
    expect(wideWarn).toBeTruthy();
    expect(Math.abs(wideRain!.y - wideWarn!.y)).toBeLessThanOrEqual(4);
    expect(wideWarn!.x).toBeLessThan(wideRain!.x);
    expect(wideWarn!.x + wideWarn!.width).toBeLessThanOrEqual(wideRain!.x);

    // Schema exposes showIcon (default true) & iconAlign (left|center|right, default left)
    const showIconField = currTile.configSchema.find((f) => f.key === 'showIcon');
    const iconAlignField = currTile.configSchema.find((f) => f.key === 'iconAlign');
    expect(showIconField?.type).toBe('boolean');
    expect(showIconField?.default).toBe(true);
    expect(iconAlignField?.type).toBe('select');
    expect(iconAlignField?.default).toBe('left');

    // Vertical/square card with iconAlign='center' centers the icon horizontally
    const centeredVert = currTile.render(
      fetched.data,
      { width: 180, height: 215, colorMode: 'bwr', background: 'white' },
      { iconSize: 64, iconAlign: 'center', showCurrentTemp: false, showMinMax: true, showPrecipitation: true, showWarning: true },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const centeredIconBox = centeredVert.hitBoxes?.find((h) => h.fieldKey === 'iconSize');
    expect(centeredIconBox).toBeTruthy();
    expect(Math.abs(centeredIconBox!.x + centeredIconBox!.width / 2 - 90)).toBeLessThanOrEqual(1);

    // Hiding the weather icon removes the icon & hitbox and lets text span full width/height
    for (const rect of [
      { width: 180, height: 215 },
      { width: 240, height: 125 },
    ]) {
      const noIcon = currTile.render(
        fetched.data,
        { ...rect, colorMode: 'bwr', background: 'white' },
        { showIcon: false, showCurrentTemp: true, showMinMax: true, showPrecipitation: true, showWarning: true },
        { now: fixedNow, timezone: 'Europe/Zurich' }
      );
      expect(noIcon.hitBoxes?.some((h) => h.fieldKey === 'iconSize')).toBe(false);
      expect(noIcon.hitBoxes?.some((h) => h.fieldKey === 'currentTempFont')).toBe(true);
      expect(noIcon.hitBoxes?.some((h) => h.fieldKey === 'minMaxFont')).toBe(true);
    }

    // 171x70 auto keeps horizontal side-by-side layout (relaxed from 160px innerW to 120px innerW) & explicit layoutMode overrides work
    const layoutModeField = currTile.configSchema.find((f) => f.key === 'layoutMode');
    expect(layoutModeField?.type).toBe('select');
    expect(layoutModeField?.default).toBe('auto');

    const narrowWideAuto = currTile.render(
      fetched.data,
      { width: 171, height: 70, colorMode: 'bwr', background: 'white' },
      { showCurrentTemp: false, showMinMax: false, showPrecipitation: true, showWarning: true },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const nRain = narrowWideAuto.hitBoxes?.find((h) => h.fieldKey === 'rainFont');
    const nIcon = narrowWideAuto.hitBoxes?.find((h) => h.fieldKey === 'iconSize');
    expect(nRain).toBeTruthy();
    expect(nIcon).toBeTruthy();
    // Horizontal layout puts rain to the right of the left icon
    expect(nRain!.x).toBeGreaterThan(nIcon!.x + nIcon!.width);

    const forcedVert = currTile.render(
      fetched.data,
      { width: 240, height: 125, colorMode: 'bwr', background: 'white' },
      { layoutMode: 'vertical', showCurrentTemp: false, showMinMax: true, showPrecipitation: true, showWarning: true },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const vIcon = forcedVert.hitBoxes?.find((h) => h.fieldKey === 'iconSize');
    const vRange = forcedVert.hitBoxes?.find((h) => h.fieldKey === 'minMaxFont');
    expect(vIcon).toBeTruthy();
    expect(vRange).toBeTruthy();
    // Vertical layout stacks range below icon rather than side-by-side
    expect(vRange!.y).toBeGreaterThanOrEqual(vIcon!.y + vIcon!.height);

    // Manual iconSize is honored without clamping (e.g. 64px on 80x80 tile, 40px on compact vertical tile)
    const iconOnly80 = currTile.render(
      fetched.data,
      { width: 80, height: 80, colorMode: 'bwr', background: 'white' },
      { iconSize: 64, showCurrentTemp: false, showMinMax: false, showPrecipitation: false, showWarning: false },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const box80 = iconOnly80.hitBoxes?.find((h) => h.fieldKey === 'iconSize');
    expect(box80?.width).toBe(64);
    expect(box80?.height).toBe(64);
    if (iconOnly80.kind === 'svg') {
      expect(iconOnly80.svg).toContain('width="64" height="64"');
    }

    const upVertTile = swissWeatherPlugin.tiles.find((t) => t.id === 'upcoming-vertical')!;
    const upCompact = upVertTile.render(
      fetched.data,
      { width: 160, height: 100, colorMode: 'bwr', background: 'white' },
      { iconSize: 40, days: 4 },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const upBox = upCompact.hitBoxes?.find((h) => h.fieldKey === 'iconSize');
    expect(upBox?.width).toBe(40);
    expect(upBox?.height).toBe(40);
  });

  it('updates computeWeatherContentHash when 6th forecast day changes', async () => {
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS.find((s) => s.id === 'foggy-winter')!;
    const now = new Date('2026-12-05T05:05:00.000Z');
    const fetched = await scenario.getData(
      { postalCode: '800100' },
      { timezone: 'Europe/Zurich' }
    );
    const data = structuredClone(fetched.data);
    const hashBefore = computeWeatherContentHash(data, { postalCode: '800100' }, now, 'Europe/Zurich');
    data.forecast[5].temperatureMax += 2;
    const hashAfter = computeWeatherContentHash(data, { postalCode: '800100' }, now, 'Europe/Zurich');
    expect(hashAfter).not.toBe(hashBefore);
  });

  it('honors left, center, and right alignment for current-today range, rain, and alert in wide and vertical layouts', async () => {
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS.find((s) => s.id === 'heavy-rain')!;
    const fetched = await scenario.getData(
      { postalCode: '800100' },
      { timezone: 'Europe/Zurich' }
    );
    const fixedNow = new Date('2026-12-05T12:00:00.000Z');
    const currTile = swissWeatherPlugin.tiles.find((t) => t.id === 'current-today')!;

    // Wide layout: icon on left, all 3 aligned left
    const wideLeft = currTile.render(
      fetched.data,
      { width: 320, height: 120, colorMode: 'bwr', background: 'white' },
      {
        iconSize: 64,
        showCurrentTemp: false,
        showMinMax: true,
        showPrecipitation: true,
        showWarning: true,
        minMaxFont: { size: 28, color: 'auto', bold: true, align: 'left', widthMode: 'auto' },
        rainFont: { size: 16, color: 'red', bold: false, align: 'left', widthMode: 'auto' },
        warningFont: { size: 16, color: 'red', bold: true, align: 'left', widthMode: 'auto' },
      },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const wlIcon = wideLeft.hitBoxes!.find((h) => h.fieldKey === 'iconSize')!;
    const wlRange = wideLeft.hitBoxes!.find((h) => h.fieldKey === 'minMaxFont')!;
    const wlRain = wideLeft.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!;
    const wlWarn = wideLeft.hitBoxes!.find((h) => h.fieldKey === 'warningFont')!;
    const expectedRightColX = wlIcon.x + wlIcon.width + 8;
    expect(wlRange.x).toBe(expectedRightColX);
    expect(wlRain.x).toBe(expectedRightColX);
    expect(wlWarn.x).toBeGreaterThan(wlRain.x + wlRain.width);
    if (wideLeft.kind === 'svg') {
      const rangeTextTag = wideLeft.svg.match(/<text[^>]*>9°<tspan/)?.[0] ?? '';
      expect(rangeTextTag).not.toContain('text-anchor="end"');
      expect(rangeTextTag).not.toContain('text-anchor="middle"');
    }

    // Wide layout: center and right alignments shift rain + alert blocks horizontally
    const wideCenter = currTile.render(
      fetched.data,
      { width: 320, height: 120, colorMode: 'bwr', background: 'white' },
      {
        iconSize: 64,
        showCurrentTemp: false,
        showMinMax: true,
        showPrecipitation: true,
        showWarning: true,
        minMaxFont: { size: 28, color: 'auto', bold: true, align: 'center', widthMode: 'auto' },
        rainFont: { size: 16, color: 'red', bold: false, align: 'center', widthMode: 'auto' },
        warningFont: { size: 16, color: 'red', bold: true, align: 'center', widthMode: 'auto' },
      },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const wideRight = currTile.render(
      fetched.data,
      { width: 320, height: 120, colorMode: 'bwr', background: 'white' },
      {
        iconSize: 64,
        showCurrentTemp: false,
        showMinMax: true,
        showPrecipitation: true,
        showWarning: true,
        minMaxFont: { size: 28, color: 'auto', bold: true, align: 'right', widthMode: 'auto' },
        rainFont: { size: 16, color: 'red', bold: false, align: 'right', widthMode: 'auto' },
        warningFont: { size: 16, color: 'red', bold: true, align: 'right', widthMode: 'auto' },
      },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const wcRain = wideCenter.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!;
    const wrRain = wideRight.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!;
    const wrWarn = wideRight.hitBoxes!.find((h) => h.fieldKey === 'warningFont')!;
    expect(wcRain.x).toBeGreaterThan(wlRain.x);
    expect(wrRain.x).toBeGreaterThan(wcRain.x);
    expect(wrWarn.x + wrWarn.width).toBe(320 - 6);

    // Wide layout: rain alone honors left vs right
    const wideRainLeft = currTile.render(
      fetched.data,
      { width: 320, height: 120, colorMode: 'bwr', background: 'white' },
      {
        iconSize: 64,
        showCurrentTemp: false,
        showMinMax: false,
        showPrecipitation: true,
        showWarning: false,
        rainFont: { size: 16, color: 'red', bold: false, align: 'left', widthMode: 'auto' },
      },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    expect(wideRainLeft.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!.x).toBe(expectedRightColX);

    // Vertical layout: warn alone and rain alone honor left / center / right
    const vertRainLeft = currTile.render(
      fetched.data,
      { width: 160, height: 220, colorMode: 'bwr', background: 'white' },
      {
        layoutMode: 'vertical',
        showIcon: false,
        showCurrentTemp: false,
        showMinMax: true,
        showPrecipitation: true,
        showWarning: false,
        minMaxFont: { size: 22, color: 'auto', bold: true, align: 'left', widthMode: 'auto' },
        rainFont: { size: 16, color: 'red', bold: false, align: 'left', widthMode: 'auto' },
      },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const vertWarnRight = currTile.render(
      fetched.data,
      { width: 160, height: 220, colorMode: 'bwr', background: 'white' },
      {
        layoutMode: 'vertical',
        showIcon: false,
        showCurrentTemp: false,
        showMinMax: true,
        showPrecipitation: false,
        showWarning: true,
        minMaxFont: { size: 22, color: 'auto', bold: true, align: 'right', widthMode: 'auto' },
        warningFont: { size: 16, color: 'red', bold: true, align: 'right', widthMode: 'auto' },
      },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    expect(vertRainLeft.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!.x).toBe(6);
    const vwr = vertWarnRight.hitBoxes!.find((h) => h.fieldKey === 'warningFont')!;
    expect(vwr.x + vwr.width).toBe(160 - 6);
  });

  it('supports tempRainLayout="stacked" on upcoming-vertical with vertical centering and aligned icons', async () => {
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS.find((s) => s.id === 'heavy-rain')!;
    const fetched = await scenario.getData(
      { postalCode: '800100' },
      { timezone: 'Europe/Zurich' }
    );
    const data = structuredClone(fetched.data);
    // Ensure a mix of rainy and dry rows
    data.forecast[1].temperatureMin = 8;
    data.forecast[1].temperatureMax = 14;
    data.forecast[1].precipitation = 6.2;
    data.forecast[2].temperatureMin = 7;
    data.forecast[2].temperatureMax = 13;
    data.forecast[2].precipitation = 0.5;
    data.forecast[3].temperatureMin = 8;
    data.forecast[3].temperatureMax = 15;
    data.forecast[3].precipitation = 0;
    data.forecast[4].temperatureMin = 10;
    data.forecast[4].temperatureMax = 17;
    data.forecast[4].precipitation = 0;
    data.forecast[5].temperatureMin = 7;
    data.forecast[5].temperatureMax = 12;
    data.forecast[5].precipitation = 10.8;

    const upTile = swissWeatherPlugin.tiles.find((t) => t.id === 'upcoming-vertical')!;
    const layoutField = upTile.configSchema.find((f) => f.key === 'tempRainLayout');
    expect(layoutField?.type).toBe('select');
    expect(layoutField?.default).toBe('auto');

    // current-today showCurrentTemp defaults to false
    const currTile = swissWeatherPlugin.tiles.find((t) => t.id === 'current-today')!;
    const showCurrField = currTile.configSchema.find((f) => f.key === 'showCurrentTemp');
    expect(showCurrField?.default).toBe(false);

    // On a large 7.5" sidebar (310x428, 5 rows) with all-auto defaults, upcoming-vertical auto-stacks temp over rain
    const autoLarge = upTile.render(
      data,
      { width: 310, height: 428, colorMode: 'bwr', background: 'white' },
      { days: 5, includeToday: false, locale: 'zh-CN', showPrecipitation: true, showIcon: true },
      { now: new Date('2026-12-05T05:05:00.000Z'), timezone: 'Europe/Zurich' }
    );
    const alTemp0 = autoLarge.hitBoxes!.find((h) => h.fieldKey === 'tempFont')!;
    const alRain0 = autoLarge.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!;
    expect(alTemp0.x).toBe(alRain0.x);
    expect(alTemp0.y).toBeLessThan(alRain0.y);
    const alIcon0 = autoLarge.hitBoxes!.find((h) => h.fieldKey === 'iconSize')!;
    expect(alIcon0.width).toBe(56);

    // On a large 7.5" current-today (462x127) with all-auto defaults, auto icon scales to 112px and omits current temp
    const autoCurrLarge = currTile.render(
      data,
      { width: 462, height: 127, colorMode: 'bwr', background: 'white' },
      { locale: 'zh-CN' },
      { now: new Date('2026-12-05T05:05:00.000Z'), timezone: 'Europe/Zurich' }
    );
    expect(autoCurrLarge.hitBoxes?.some((h) => h.fieldKey === 'currentTempFont')).toBe(false);
    expect(autoCurrLarge.hitBoxes?.find((h) => h.fieldKey === 'iconSize')?.width).toBe(112);

    const now = new Date('2026-12-05T05:05:00.000Z');
    const hashSideBySide = upTile.computeContentHash!(data, { days: 5, tempRainLayout: 'side-by-side' }, { now, timezone: 'Europe/Zurich' });
    const hashStacked = upTile.computeContentHash!(data, { days: 5, tempRainLayout: 'stacked' }, { now, timezone: 'Europe/Zurich' });
    expect(hashStacked).not.toBe(hashSideBySide);

    const rendered = upTile.render(
      data,
      { width: 220, height: 245, colorMode: 'bwr', background: 'white' },
      {
        days: 5,
        includeToday: false,
        locale: 'zh-CN',
        tempRainLayout: 'stacked',
        showPrecipitation: true,
        showIcon: true,
        dayFont: { size: 16, color: 'auto', bold: true, align: 'left', widthMode: 'fixed', fixedWidth: 38 },
        tempFont: { size: 16, color: 'auto', bold: true, align: 'right', widthMode: 'auto' },
        rainFont: { size: 10, color: 'red', bold: false, align: 'right', widthMode: 'auto' },
      },
      { now, timezone: 'Europe/Zurich' }
    );

    expect(rendered.kind).toBe('svg');
    if (rendered.kind === 'svg') {
      // No truncation ellipsis on any temperature range
      expect(rendered.svg).not.toContain('…');
      expect(rendered.svg).toContain('8°');
      expect(rendered.svg).toContain('14°');
      expect(rendered.svg).toContain('6.2mm');
      expect(rendered.svg).toContain('10.8mm');
    }

    const iconBoxes = rendered.hitBoxes!.filter((h) => h.fieldKey === 'iconSize');
    const tempBoxes = rendered.hitBoxes!.filter((h) => h.fieldKey === 'tempFont');
    const rainBoxes = rendered.hitBoxes!.filter((h) => h.fieldKey === 'rainFont');
    expect(iconBoxes).toHaveLength(5);
    expect(tempBoxes).toHaveLength(5);
    expect(rainBoxes).toHaveLength(3); // rows 0, 1, 4 have rain

    // Icons align on the exact same x coordinate across rainy and dry rows
    expect(new Set(iconBoxes.map((b) => b.x)).size).toBe(1);

    // Rainy rows: temperature is stacked above rain in the same right column
    expect(tempBoxes[0].x).toBe(rainBoxes[0].x);
    expect(tempBoxes[0].y + tempBoxes[0].height).toBeLessThanOrEqual(rainBoxes[0].y + 2);
    expect(tempBoxes[4].x).toBe(rainBoxes[2].x);
    expect(tempBoxes[4].y).toBeLessThan(rainBoxes[2].y);

    // Rainy row stacked block is vertically centered in its row
    const rowH = Math.floor((245 - 4) / 5);
    const padY = 2;
    const row0Center = padY + rowH / 2;
    const stack0Center = (tempBoxes[0].y + rainBoxes[0].y + rainBoxes[0].height) / 2;
    expect(Math.abs(stack0Center - row0Center)).toBeLessThanOrEqual(3);

    // Dry row (index 2): temp box spans the full row height so text is vertically centered alone
    expect(tempBoxes[2].y).toBe(padY + 2 * rowH);
    expect(tempBoxes[2].height).toBe(rowH);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('queries the official MeteoSwiss endpoint directly without any proxy', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ currentWeather: { temperature: 12.3, icon: 1, time: 0 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const raw = await fetchSwissWeather({ postalCode: '800100' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://app-prod-ws.meteoswiss-app.ch/v1/plzDetail?plz=800100');
    expect((raw.currentWeather as { temperature: number }).temperature).toBe(12.3);
  });

  it('parses Latin-1 MeteoSwiss CSV, caches to disk with stale fallback, and ranks diacritic/alias queries', async () => {
    clearSwissPlacesMemoryCache();
    const csvUtf8 = [
      'point_id;point_type_id;station_abbr;postal_code;point_name;point_type_de;point_type_fr;point_type_it;point_type_en;point_height_masl',
      '59;1;KLO;;Zürich / Kloten;Station;Station;Stazione;Station;426.0',
      '800100;2;;8001;Zürich;PLZ;NPA;CAP;Postal code center;408.0',
      '800200;2;;8002;Zürich;PLZ;NPA;CAP;Postal code center;412.0',
      '120100;2;;1201;Genève;PLZ;NPA;CAP;Postal code center;381.0',
      '600300;2;;6003;Luzern;PLZ;NPA;CAP;Postal code center;439.0',
      '166000;2;;1660;Château-d\'Oex;PLZ;NPA;CAP;Postal code center;962.0',
      '392000;2;;3920;Zermatt;PLZ;NPA;CAP;Postal code center;1610.0',
    ].join('\r\n');

    const parsed = parseMeteoSwissPointsCsv(csvUtf8);
    expect(parsed).toHaveLength(6); // Station row 59 excluded
    expect(parsed.find((p) => p.plz6 === '800100')?.name).toBe('Zürich');
    expect(parsed.find((p) => p.plz6 === '166000')?.name).toBe("Château-d'Oex");

    // Ranking checks
    expect(searchSwissPlacesInList(parsed, '800100')[0].value).toBe('800100');
    expect(searchSwissPlacesInList(parsed, '8001')[0].value).toBe('800100');
    expect(searchSwissPlacesInList(parsed, 'Zurich')[0].value).toBe('800100');
    expect(searchSwissPlacesInList(parsed, 'Zuerich')[0].value).toBe('800100');
    expect(searchSwissPlacesInList(parsed, 'Geneva')[0].value).toBe('120100');
    expect(searchSwissPlacesInList(parsed, 'Lucerne')[0].value).toBe('600300');
    expect(searchSwissPlacesInList(parsed, '8002 zurich')[0].value).toBe('800200');

    // Encode CSV as ISO-8859-1 bytes to verify latin1 decoding
    const latin1Bytes = Uint8Array.from(csvUtf8, (ch) => ch.charCodeAt(0) & 0xff);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-plz-'));
    try {
      const fetchMock = vi.fn(async () =>
        new Response(latin1Bytes, { status: 200, headers: { 'Content-Type': 'text/csv' } })
      );
      vi.stubGlobal('fetch', fetchMock);

      const first = await searchSwissPlaces('Geneve', { dataDir: tmpDir });
      expect(first[0].value).toBe('120100');
      expect(first[0].label).toBe('Genève');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Cached lookup reuses memory cache without fetching again
      const second = await searchSwissPlaces('Zurich', { dataDir: tmpDir });
      expect(second[0].label).toBe('Zürich');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Clearing memory cache still hits disk cache even when network fails
      clearSwissPlacesMemoryCache();
      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
      const resolved = resolveCachedSwissPlace('800100', tmpDir);
      expect(resolved?.label).toBe('Zürich');
      expect(resolved?.subtitle).toBe('PLZ 8001 · 408m');

      const fromDisk = await searchSwissPlaces('Zermatt', { dataDir: tmpDir });
      expect(fromDisk[0].value).toBe('392000');
    } finally {
      clearSwissPlacesMemoryCache();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('pre-reserves precipitation row space in upcoming-horizontal so dry and rainy columns stay aligned', async () => {
    const horizTile = swissWeatherPlugin.tiles.find((t) => t.id === 'upcoming-horizontal')!;
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS[0];
    const fetched = await scenario.getData({ postalCode: '800100' }, { timezone: 'Europe/Zurich' });
    // Force alternating dry (0mm) and rainy (5.2mm) days
    const mixed = {
      ...fetched.data,
      forecast: fetched.data.forecast.map((d, i) => ({
        ...d,
        precipitation: i % 2 === 0 ? 0 : 5.2,
      })),
    };

    const rendered = horizTile.render(
      mixed,
      { width: 400, height: 110, colorMode: 'bwr', background: 'white' },
      { days: 4, includeToday: true, showPrecipitation: true },
      { now: new Date('2026-12-22T10:00:00Z'), timezone: 'Europe/Zurich' }
    );
    const dayYs = (rendered.hitBoxes ?? []).filter((h) => h.fieldKey === 'dayFont').map((h) => h.y);
    const iconYs = (rendered.hitBoxes ?? []).filter((h) => h.fieldKey === 'iconSize').map((h) => h.y);
    const tempYs = (rendered.hitBoxes ?? []).filter((h) => h.fieldKey === 'tempFont').map((h) => h.y);
    expect(dayYs.length).toBe(4);
    expect(new Set(dayYs).size).toBe(1);
    expect(new Set(iconYs).size).toBe(1);
    expect(new Set(tempYs).size).toBe(1);
  });

  it('displays mm unit on the 24h chart precipitation axis without truncation', async () => {
    const chartTile = swissWeatherPlugin.tiles.find((t) => t.id === 'chart-24h')!;
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS[0];
    const fetched = await scenario.getData({ postalCode: '800100' }, { timezone: 'Europe/Zurich' });
    const now = new Date('2026-12-23T09:00:00Z');

    // Dry / zero-rain -> rowCount=4 default ticks: 0mm, 1mm, 2mm, 3mm, 4mm
    const dryData = structuredClone(fetched.data);
    dryData.graph.precipitation10m = new Array(144).fill(0);
    dryData.graph.precipitation1h = new Array(24).fill(0);
    const dryOut = chartTile.render(
      dryData,
      { width: 380, height: 180, colorMode: 'bwr', background: 'white' },
      { showRightPrecipAxis: true },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(dryOut.kind).toBe('svg');
    if (dryOut.kind === 'svg') {
      for (const lbl of ['0mm', '1mm', '2mm', '3mm', '4mm']) {
        expect(dryOut.svg).toContain(`>${lbl}<`);
      }
      expect(dryOut.svg).not.toContain('…');
    }

    // Heavy rain (peak 12mm -> 0mm, 3mm, 6mm, 9mm, 12mm) fits double-digit mm labels cleanly
    const heavyData = structuredClone(dryData);
    heavyData.graph.precipitation1h[10] = 12;
    const heavyOut = chartTile.render(
      heavyData,
      { width: 380, height: 180, colorMode: 'bwr', background: 'white' },
      { showRightPrecipAxis: true },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(heavyOut.kind).toBe('svg');
    if (heavyOut.kind === 'svg') {
      for (const lbl of ['0mm', '3mm', '6mm', '9mm', '12mm']) {
        expect(heavyOut.svg).toContain(`>${lbl}<`);
      }
      expect(heavyOut.svg).not.toContain('…');
    }

    // Hidden right axis omits mm labels and rainAxisFont hitbox
    const hiddenOut = chartTile.render(
      dryData,
      { width: 380, height: 180, colorMode: 'bwr', background: 'white' },
      { showRightPrecipAxis: false },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(hiddenOut.kind).toBe('svg');
    if (hiddenOut.kind === 'svg') {
      expect(hiddenOut.svg).not.toContain('mm<');
    }
    expect(hiddenOut.hitBoxes?.some((h) => h.fieldKey === 'rainAxisFont')).toBe(false);
  });

  it('respects explicit lineHeight and overflow (squeeze/shrink) on upcoming-horizontal tile', async () => {
    const horizTile = swissWeatherPlugin.tiles.find((t) => t.id === 'upcoming-horizontal')!;
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS[0];
    const fetched = await scenario.getData({ postalCode: '800100' }, { timezone: 'Europe/Zurich' });
    const cold = {
      ...fetched.data,
      forecast: fetched.data.forecast.map((d, i) => ({
        ...d,
        temperatureMin: -22 - (i % 3),
        temperatureMax: -14 - (i % 2),
        precipitation: 12.6,
      })),
    };
    const now = new Date('2026-12-23T10:00:00Z');

    const baseOut = horizTile.render(
      cold,
      { width: 400, height: 150, colorMode: 'bwr', background: 'white' },
      {
        days: 5,
        includeToday: false,
        showPrecipitation: true,
        dayFont: { size: 18, bold: true, align: 'center', lineHeight: 22 },
        tempFont: { size: 16, bold: true, align: 'center', lineHeight: 20, overflow: 'truncate' },
        rainFont: { size: 14, bold: false, align: 'center', lineHeight: 18 },
      },
      { now, timezone: 'Europe/Zurich' }
    );

    const tallerOut = horizTile.render(
      cold,
      { width: 400, height: 150, colorMode: 'bwr', background: 'white' },
      {
        days: 5,
        includeToday: false,
        showPrecipitation: true,
        dayFont: { size: 18, bold: true, align: 'center', lineHeight: 34 },
        tempFont: { size: 16, bold: true, align: 'center', lineHeight: 30, overflow: 'squeeze' },
        rainFont: { size: 14, bold: false, align: 'center', lineHeight: 22 },
      },
      { now, timezone: 'Europe/Zurich' }
    );

    const baseDay = baseOut.hitBoxes!.find((h) => h.fieldKey === 'dayFont')!;
    const baseIcon = baseOut.hitBoxes!.find((h) => h.fieldKey === 'iconSize')!;
    const baseTemp = baseOut.hitBoxes!.find((h) => h.fieldKey === 'tempFont')!;
    const baseRain = baseOut.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!;

    const tallDay = tallerOut.hitBoxes!.find((h) => h.fieldKey === 'dayFont')!;
    const tallIcon = tallerOut.hitBoxes!.find((h) => h.fieldKey === 'iconSize')!;
    const tallTemp = tallerOut.hitBoxes!.find((h) => h.fieldKey === 'tempFont')!;
    const tallRain = tallerOut.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!;

    expect(tallDay.height).toBe(34);
    expect(tallTemp.height).toBe(30);
    expect(tallRain.height).toBe(22);
    expect(tallIcon.y - (tallDay.y + tallDay.height)).toBe(0);
    expect(tallDay.height).toBeGreaterThan(baseDay.height);
    expect(tallRain.y - (tallIcon.y + tallIcon.height)).toBeGreaterThan(
      baseRain.y - (baseIcon.y + baseIcon.height)
    );
    expect(baseTemp.height).toBe(20);

    // Default truncate overflows on 5 narrow 80px cols at 16px bold with "-22°/-14°"
    expect(baseOut.kind).toBe('svg');
    expect(tallerOut.kind).toBe('svg');
    if (baseOut.kind === 'svg' && tallerOut.kind === 'svg') {
      expect(baseOut.svg).toContain('…');
      expect(tallerOut.svg).not.toContain('…');
      expect(tallerOut.svg).toContain('letter-spacing=');
    }

    const shrinkOut = horizTile.render(
      cold,
      { width: 400, height: 150, colorMode: 'bwr', background: 'white' },
      {
        days: 5,
        includeToday: false,
        showPrecipitation: true,
        dayFont: { size: 18, bold: true, align: 'center', lineHeight: 28 },
        tempFont: { size: 16, bold: true, align: 'center', lineHeight: 26, overflow: 'shrink' },
        rainFont: { size: 14, bold: false, align: 'center', lineHeight: 20 },
      },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(shrinkOut.kind).toBe('svg');
    if (shrinkOut.kind === 'svg') {
      expect(shrinkOut.svg).not.toContain('…');
    }
  });

  it('computes tight integer Y-axis bounds that always contain the temperature range', () => {
    expect(computeTempAxisBounds(6.4, 9.1, 4)).toEqual({
      minTempAxis: 6,
      maxTempAxis: 10,
      tempDiff: 4,
      step: 1,
    });
    expect(computeTempAxisBounds(6.9, 9.9, 4)).toEqual({
      minTempAxis: 6,
      maxTempAxis: 10,
      tempDiff: 4,
      step: 1,
    });
    expect(computeTempAxisBounds(6.1, 7.9, 4)).toEqual({
      minTempAxis: 5,
      maxTempAxis: 9,
      tempDiff: 4,
      step: 1,
    });
    expect(computeTempAxisBounds(5.2, 9.8, 4)).toEqual({
      minTempAxis: 4,
      maxTempAxis: 12,
      tempDiff: 8,
      step: 2,
    });
    expect(computeTempAxisBounds(7.0, 7.0, 4)).toEqual({
      minTempAxis: 5,
      maxTempAxis: 9,
      tempDiff: 4,
      step: 1,
    });
    expect(computeTempAxisBounds(-20.3, -14.7, 4)).toEqual({
      minTempAxis: -21,
      maxTempAxis: -13,
      tempDiff: 8,
      step: 2,
    });
    expect(computeTempAxisBounds(-4, 0, 4)).toEqual({
      minTempAxis: -4,
      maxTempAxis: 0,
      tempDiff: 4,
      step: 1,
    });

    // Sweep rowCount = 2, 3, 4 across fractional and integer ranges
    for (const rowCount of [2, 3, 4]) {
      for (const minT of [-15.7, -4.0, -0.2, 0, 6.1, 6.4, 12.8]) {
        for (const span of [0, 0.3, 1.8, 2.7, 4.0, 5.5, 11.2]) {
          const maxT = minT + span;
          const { minTempAxis, maxTempAxis, tempDiff, step } = computeTempAxisBounds(minT, maxT, rowCount);
          expect(minTempAxis).toBeLessThanOrEqual(minT);
          expect(maxTempAxis).toBeGreaterThanOrEqual(maxT);
          expect(Number.isInteger(step) && step >= 1).toBe(true);
          expect(tempDiff).toBe(step * rowCount);
          expect(maxTempAxis - minTempAxis).toBe(tempDiff);
          for (let i = 0; i <= rowCount; i++) {
            expect(Number.isInteger(maxTempAxis - step * i)).toBe(true);
          }
        }
      }
    }
  });

  it('keeps chart-24h temperature axis and monotone spline strictly within grid boundaries', async () => {
    const chartTile = swissWeatherPlugin.tiles.find((t) => t.id === 'chart-24h')!;
    const scenario = SWISS_WEATHER_MOCK_SCENARIOS[0];
    const fetched = await scenario.getData({ postalCode: '800100' }, { timezone: 'Europe/Zurich' });
    const now = new Date('2026-12-25T14:10:00Z');

    const extractGridAndPathYs = (svg: string) => {
      const lineYs = [...svg.matchAll(/<line[^>]*y1="(-?\d+(?:\.\d+)?)"[^>]*y2="(-?\d+(?:\.\d+)?)"[^>]*>/g)]
        .filter((m) => m[1] === m[2])
        .map((m) => Number(m[1]));
      expect(lineYs.length).toBeGreaterThanOrEqual(2);
      const gridTop = Math.min(...lineYs);
      const gridBottom = Math.max(...lineYs);

      const pathMatches = [...svg.matchAll(/<path d="(M[^"]+)"[^>]*stroke-width="2\.4"/g)];
      expect(pathMatches.length).toBe(1);
      const dAttr = pathMatches[0][1];
      const coords = [...dAttr.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)];
      expect(coords.length).toBeGreaterThan(2);
      const ys = coords.map((m) => Number(m[2]));
      return { gridTop, gridBottom, ys };
    };

    // Screenshot repro: 6.4..9.1 should produce 6°..10° (not 7°..11°) and stay inside the chart
    const reproData = structuredClone(fetched.data);
    reproData.graph.temperatureMean1h = [
      8.1, 8.3, 8.6, 7.6, 7.2, 7.4, 7.0, 6.7, 6.4, 6.6,
      7.0, 7.6, 8.0, 8.7, 9.1, 8.9, 8.6, 8.3, 8.0, 7.6,
      7.3, 7.0, 6.7, 6.5, 6.4,
    ];
    const reproOut = chartTile.render(
      reproData,
      { width: 380, height: 180, colorMode: 'bwr', background: 'white' },
      { showRightPrecipAxis: true },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(reproOut.kind).toBe('svg');
    if (reproOut.kind === 'svg') {
      for (const lbl of ['6°', '7°', '8°', '9°', '10°']) {
        expect(reproOut.svg).toContain(`>${lbl}<`);
      }
      expect(reproOut.svg).not.toContain('>11°<');
      const { gridTop, gridBottom, ys } = extractGridAndPathYs(reproOut.svg);
      for (const y of ys) {
        expect(y).toBeGreaterThanOrEqual(gridTop - 0.1);
        expect(y).toBeLessThanOrEqual(gridBottom + 0.1);
      }
    }

    // Sharp flat-trough / flat-peak overshoot case: [10, 6, 6, 10, ...]
    const overshootData = structuredClone(fetched.data);
    overshootData.graph.temperatureMean1h = Array.from({ length: 25 }, (_, i) => {
      const m = i % 4;
      return m === 1 || m === 2 ? 6 : 10;
    });
    const overshootOut = chartTile.render(
      overshootData,
      { width: 380, height: 180, colorMode: 'bwr', background: 'white' },
      { showRightPrecipAxis: true },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(overshootOut.kind).toBe('svg');
    if (overshootOut.kind === 'svg') {
      for (const lbl of ['6°', '7°', '8°', '9°', '10°']) {
        expect(overshootOut.svg).toContain(`>${lbl}<`);
      }
      const { gridTop, gridBottom, ys } = extractGridAndPathYs(overshootOut.svg);
      for (const y of ys) {
        expect(y).toBeGreaterThanOrEqual(gridTop - 0.1);
        expect(y).toBeLessThanOrEqual(gridBottom + 0.1);
      }
    }
  });

  it('supports layoutMode="horizontal-stacked" on current-today with 3 rows (current, range, rain+alerts)', async () => {
    const currTile = swissWeatherPlugin.tiles.find((t) => t.id === 'current-today')!;
    const layoutField = currTile.configSchema.find((f) => f.key === 'layoutMode');
    expect(layoutField?.type).toBe('select');
    if (layoutField?.type === 'select') {
      expect(layoutField.options.some((o) => o.value === 'horizontal-stacked')).toBe(true);
    }

    const scenario = SWISS_WEATHER_MOCK_SCENARIOS.find((s) => s.id === 'extreme-cold')!;
    const fetched = await scenario.getData({ postalCode: '800100' }, { timezone: 'Europe/Zurich' });
    const data = structuredClone(fetched.data);
    data.currentWeather.temperature = -18.5;
    data.forecast[0].temperatureMin = -20;
    data.forecast[0].temperatureMax = -15;
    data.forecast[0].precipitation = 18.4;
    data.warnings = [{ warnLevel: 3, warnType: 1 }, { warnLevel: 2, warnType: 2 }];
    const now = new Date('2026-12-25T14:26:00Z');

    const hStacked = currTile.computeContentHash!(
      data,
      { layoutMode: 'horizontal-stacked', showCurrentTemp: true },
      { now, timezone: 'Europe/Zurich' }
    );
    const hHoriz = currTile.computeContentHash!(
      data,
      { layoutMode: 'horizontal', showCurrentTemp: true },
      { now, timezone: 'Europe/Zurich' }
    );
    const hVert = currTile.computeContentHash!(
      data,
      { layoutMode: 'vertical', showCurrentTemp: true },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(hStacked).not.toBe(hHoriz);
    expect(hStacked).not.toBe(hVert);

    const out = currTile.render(
      data,
      { width: 380, height: 125, colorMode: 'bwr', background: 'white' },
      {
        layoutMode: 'horizontal-stacked',
        showCurrentTemp: true,
        showMinMax: true,
        showPrecipitation: true,
        showWarning: true,
      },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(out.kind).toBe('svg');
    if (out.kind === 'svg') {
      expect(out.svg).toContain('-18.5°');
      expect(out.svg).toContain('-20°');
      expect(out.svg).toContain('-15°');
      expect(out.svg).toContain('18.4mm');
      expect(out.svg).toContain('×2');
      expect(out.svg).not.toContain('…');
    }
    const iconBox = out.hitBoxes!.find((h) => h.fieldKey === 'iconSize')!;
    const currBox = out.hitBoxes!.find((h) => h.fieldKey === 'currentTempFont')!;
    const rangeBox = out.hitBoxes!.find((h) => h.fieldKey === 'minMaxFont')!;
    const rainBox = out.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!;
    const warnBox = out.hitBoxes!.find((h) => h.fieldKey === 'warningFont')!;
    expect(iconBox.x + iconBox.width).toBeLessThan(currBox.x);
    expect(currBox.y + currBox.height).toBeLessThanOrEqual(rangeBox.y + 1);
    expect(rangeBox.y + rangeBox.height).toBeLessThanOrEqual(rainBox.y + 1);
    expect(Math.abs(rainBox.y - warnBox.y)).toBeLessThanOrEqual(4);
    expect(
      rainBox.x + rainBox.width <= warnBox.x || warnBox.x + warnBox.width <= rainBox.x
    ).toBe(true);

    // iconAlign='right' puts all 3 rows to the left of the icon
    const rightIconOut = currTile.render(
      data,
      { width: 380, height: 125, colorMode: 'bwr', background: 'white' },
      {
        layoutMode: 'horizontal-stacked',
        iconAlign: 'right',
        showCurrentTemp: true,
        showMinMax: true,
        showPrecipitation: true,
        showWarning: true,
      },
      { now, timezone: 'Europe/Zurich' }
    );
    const rIcon = rightIconOut.hitBoxes!.find((h) => h.fieldKey === 'iconSize')!;
    const rCurr = rightIconOut.hitBoxes!.find((h) => h.fieldKey === 'currentTempFont')!;
    expect(rCurr.x + rCurr.width).toBeLessThanOrEqual(rIcon.x);

    // showIcon=false omits icon hitbox and spans full inner width
    const noIconOut = currTile.render(
      data,
      { width: 380, height: 125, colorMode: 'bwr', background: 'white' },
      {
        layoutMode: 'horizontal-stacked',
        showIcon: false,
        showCurrentTemp: true,
        showMinMax: true,
        showPrecipitation: true,
        showWarning: true,
      },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(noIconOut.hitBoxes?.some((h) => h.fieldKey === 'iconSize')).toBe(false);
    const nCurr = noIconOut.hitBoxes!.find((h) => h.fieldKey === 'currentTempFont')!;
    expect(nCurr.x).toBe(6);
    expect(nCurr.width).toBe(380 - 12);

    // Subset with showMinMax=false stacks current temp cleanly above inline rain + alerts
    const noRangeOut = currTile.render(
      data,
      { width: 380, height: 125, colorMode: 'bwr', background: 'white' },
      {
        layoutMode: 'horizontal-stacked',
        showCurrentTemp: true,
        showMinMax: false,
        showPrecipitation: true,
        showWarning: true,
      },
      { now, timezone: 'Europe/Zurich' }
    );
    expect(noRangeOut.hitBoxes?.some((h) => h.fieldKey === 'minMaxFont')).toBe(false);
    const nrCurr = noRangeOut.hitBoxes!.find((h) => h.fieldKey === 'currentTempFont')!;
    const nrRain = noRangeOut.hitBoxes!.find((h) => h.fieldKey === 'rainFont')!;
    const nrWarn = noRangeOut.hitBoxes!.find((h) => h.fieldKey === 'warningFont')!;
    expect(nrCurr.y + nrCurr.height).toBeLessThanOrEqual(nrRain.y + 1);
    expect(Math.abs(nrRain.y - nrWarn.y)).toBeLessThanOrEqual(4);
  });
});
