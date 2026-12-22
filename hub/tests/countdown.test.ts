import { describe, expect, it } from 'vitest';
import { renderSingleTilePreview } from '../server/engine/pipeline.js';
import countdownPlugin from '../server/plugins/countdown/index.js';
import { computeCountdownState } from '../server/plugins/countdown/render.js';
import { diffCalendarDays, getZonedDateParts, parseStrictIsoDate } from '../server/utils/datetime.js';

describe('Countdown Days plugin', () => {
  const tile = countdownPlugin.tiles[0];

  it('computes DST-safe and timezone-safe calendar day differences', () => {
    // Across Europe/Zurich spring-forward DST (2026-03-29 has 23 hours)
    const beforeSpring = getZonedDateParts(new Date('2026-03-28T22:30:00.000Z'), 'Europe/Zurich'); // 23:30 CET
    const afterSpring = parseStrictIsoDate('2026-03-30')!;
    expect(beforeSpring.isoDate).toBe('2026-03-28');
    expect(diffCalendarDays(beforeSpring, afterSpring)).toBe(2);

    // Same instant is different calendar days in America/New_York vs Asia/Shanghai
    const instant = new Date('2026-12-31T20:00:00.000Z');
    const nyState = computeCountdownState(
      undefined,
      { targetDate: '2027-01-01', locale: 'en' },
      { now: instant, timezone: 'America/New_York' }
    );
    const shState = computeCountdownState(
      undefined,
      { targetDate: '2027-01-01', locale: 'zh-CN' },
      { now: instant, timezone: 'Asia/Shanghai' }
    );
    expect(nyState.rawDeltaDays).toBe(1); // Dec 31 15:00 EST -> 1 day left
    expect(nyState.unitText).toBe('DAY LEFT');
    expect(shState.rawDeltaDays).toBe(0); // Jan 1 04:00 CST -> D-Day
    expect(shState.isDDay).toBe(true);
    expect(shState.heroText).toBe('今天');
  });

  it('rejects invalid calendar dates and handles all pastMode options without false imminent highlight', () => {
    expect(parseStrictIsoDate('2026-02-30')).toBeNull();
    expect(parseStrictIsoDate('not-a-date')).toBeNull();

    const invalid = computeCountdownState(
      undefined,
      { targetDate: '2026-02-30' },
      { now: new Date('2026-12-22T10:00:00Z'), timezone: 'Europe/Zurich' }
    );
    expect(invalid.valid).toBe(false);

    // Past date with clamp_zero must NOT flash as imminent/D-Day
    const clamped = computeCountdownState(
      undefined,
      { targetDate: '2026-12-19', pastMode: 'clamp_zero', highlightImminent: true, imminentDays: 3 },
      { now: new Date('2026-12-22T10:00:00Z'), timezone: 'Europe/Zurich' }
    );
    expect(clamped.valid).toBe(true);
    expect(clamped.rawDeltaDays).toBe(-3);
    expect(clamped.heroText).toBe('0');
    expect(clamped.isImminent).toBe(false);
    expect(clamped.isDDay).toBe(false);

    const countUp = computeCountdownState(
      undefined,
      { targetDate: '2026-12-19', pastMode: 'count_up', locale: 'en' },
      { now: new Date('2026-12-22T10:00:00Z'), timezone: 'Europe/Zurich' }
    );
    expect(countUp.heroText).toBe('+3');
    expect(countUp.unitText).toBe('DAYS AGO');

    const doneLbl = computeCountdownState(
      undefined,
      { targetDate: '2026-12-19', pastMode: 'done_label', locale: 'de' },
      { now: new Date('2026-12-22T10:00:00Z'), timezone: 'Europe/Zurich' }
    );
    expect(doneLbl.heroText).toBe('VORBEI');
  });

  it('keeps computeContentHash stable within a calendar day and rolls over at midnight', () => {
    const cfg = { title: 'Trip', targetDate: '2027-01-15', pastMode: 'count_up', locale: 'en' };
    const morning = tile.computeContentHash!(
      { nowIso: '2026-12-22T07:00:00Z' },
      cfg,
      { now: new Date('2026-12-22T07:00:00Z'), timezone: 'Europe/Zurich' }
    );
    const evening = tile.computeContentHash!(
      { nowIso: '2026-12-22T22:30:00Z' },
      cfg,
      { now: new Date('2026-12-22T22:30:00Z'), timezone: 'Europe/Zurich' }
    );
    const nextDay = tile.computeContentHash!(
      { nowIso: '2026-12-23T00:05:00Z' },
      cfg,
      { now: new Date('2026-12-23T00:05:00Z'), timezone: 'Europe/Zurich' }
    );
    expect(morning).toBe(evening);
    expect(nextDay).not.toBe(morning);
  });

  it('always uses live data (no mock scenarios) and renders card, inline-unit, no-separator, and simple-text layouts cleanly', async () => {
    expect(countdownPlugin.mockScenarios).toEqual([]);
    expect(countdownPlugin.allowCustomMocks).toBe(false);

    const live = await countdownPlugin.fetchData({}, { timezone: 'Europe/Zurich' });
    const ctx = { now: new Date('2026-12-22T10:00:00Z'), timezone: 'Europe/Zurich' };

    // 1. Card layouts across strip, compact, square, and hero sizes in BWR/BW and all backgrounds
    const sizes: Array<[number, number]> = [
      [400, 48],
      [296, 40],
      [120, 80],
      [200, 220],
      [400, 300],
    ];
    for (const [w, h] of sizes) {
      for (const colorMode of ['bwr', 'bw'] as const) {
        const out = await renderSingleTilePreview({
          plugin: countdownPlugin,
          tile,
          globalConfig: {},
          tileConfig: {
            layoutType: 'card',
            title: 'Alpine Vacation',
            targetDate: '2026-12-24',
            locale: w === 296 ? 'zh-CN' : 'en',
          },
          data: live.data,
          width: w,
          height: h,
          colorMode,
          background: h === 80 ? 'black' : w === 296 ? 'red' : 'white',
          ctx,
        });
        expect(out.pngBuffer.length).toBeGreaterThan(100);
        expect(out.quant.logicalWidth).toBe(w);
        expect(out.quant.logicalHeight).toBe(h);
        expect(out.textHitBoxes.length).toBeGreaterThanOrEqual(2);
      }
    }

    // 2. Card layout: hide separator line + inline unit + custom unit label text
    const cardRendered = await tile.render(
      live.data,
      { width: 220, height: 200, colorMode: 'bwr', background: 'white' },
      {
        layoutType: 'card',
        title: 'Holiday',
        targetDate: '2027-01-03',
        showSeparator: false,
        unitPlacement: 'inline',
        customUnitText: 'DAYS TO GO',
      },
      ctx
    );
    expect(cardRendered.kind).toBe('svg');
    if (cardRendered.kind === 'svg') {
      expect(cardRendered.svg).not.toContain('<line ');
      expect(cardRendered.svg).toContain('DAYS TO GO');
      expect(cardRendered.svg).toContain('>12<');
    }

    // 3. Simple Text 1-line layout with independent prefix/number/suffix fonts & colors
    const simpleRendered = await tile.render(
      live.data,
      { width: 280, height: 48, colorMode: 'bwr', background: 'white' },
      {
        layoutType: 'simple-text',
        targetDate: '2027-01-03',
        prefixText: 'Only ',
        suffixText: ' days left!',
        prefixFont: { family: 'pixel-12', size: 12, color: 'black', bold: false, align: 'left', widthMode: 'auto' },
        numberFont: { family: 'dejavu-sans', size: 24, color: 'red', bold: true, align: 'center', widthMode: 'auto' },
        suffixFont: { family: 'pixel-12', size: 12, color: 'black', bold: false, align: 'left', widthMode: 'auto' },
      },
      ctx
    );
    expect(simpleRendered.kind).toBe('svg');
    if (simpleRendered.kind === 'svg') {
      expect(simpleRendered.svg).toContain('Only ');
      expect(simpleRendered.svg).toContain('>12<');
      expect(simpleRendered.svg).toContain(' days left!');
      expect(simpleRendered.svg).toContain('fill="#FF0000"');
      expect(simpleRendered.hitBoxes?.map((h) => h.fieldKey)).toEqual([
        'prefixFont',
        'numberFont',
        'suffixFont',
      ]);
    }
    const simpleRaster = await renderSingleTilePreview({
      plugin: countdownPlugin,
      tile,
      globalConfig: {},
      tileConfig: {
        layoutType: 'simple-text',
        targetDate: '2027-01-03',
        prefixText: 'Only ',
        suffixText: ' days left!',
      },
      data: live.data,
      width: 280,
      height: 48,
      colorMode: 'bwr',
      background: 'white',
      ctx,
    });
    expect(simpleRaster.pngBuffer.length).toBeGreaterThan(100);
  }, 20_000);
});
