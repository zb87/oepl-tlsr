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

  it('renders cleanly across strip, compact, square, and hero sizes in BWR/BW and all backgrounds', async () => {
    const sizes: Array<[number, number]> = [
      [400, 48],
      [296, 40],
      [120, 80],
      [200, 220],
      [400, 300],
    ];
    const scenarios = countdownPlugin.mockScenarios!;

    for (const [w, h] of sizes) {
      for (const colorMode of ['bwr', 'bw'] as const) {
        const mock = await scenarios[1].getData({}, { timezone: 'Europe/Zurich' });
        const out = await renderSingleTilePreview({
          plugin: countdownPlugin,
          tile,
          globalConfig: {},
          tileConfig: {
            title: 'Alpine Vacation',
            targetDate: '2027-01-01',
            locale: w === 296 ? 'zh-CN' : 'en',
          },
          data: mock.data,
          width: w,
          height: h,
          colorMode,
          background: h === 80 ? 'black' : w === 296 ? 'red' : 'white',
          ctx: { now: new Date('2026-12-22T10:00:00Z'), timezone: 'Europe/Zurich' },
        });
        expect(out.pngBuffer.length).toBeGreaterThan(100);
        expect(out.quant.logicalWidth).toBe(w);
        expect(out.quant.logicalHeight).toBe(h);
        expect(out.textHitBoxes.length).toBeGreaterThanOrEqual(2);
      }
    }
  }, 20_000);
});
