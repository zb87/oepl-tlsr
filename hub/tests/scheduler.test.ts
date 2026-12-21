import { describe, expect, it } from 'vitest';
import { getNextRunsForSchedule, scheduleToCronExpressions } from '../server/engine/scheduler.js';

describe('InstanceScheduler schedule compilation', () => {
  it('groups daily_times into Europe/Zurich cron expressions and computes exact next runs', () => {
    const sched = {
      mode: 'daily_times' as const,
      times: ['00:05', '06:05', '12:05', '18:05'],
      timezone: 'Europe/Zurich',
    };
    const exprs = scheduleToCronExpressions(sched);
    expect(exprs).toEqual(['5 0,6,12,18 * * *']);

    // 2026-12-03 10:00:00 CET (+01:00) -> 09:00:00Z
    const from = new Date('2026-12-03T09:00:00.000Z');
    const next = getNextRunsForSchedule(sched, 'Europe/Zurich', 4, from);
    expect(next).toHaveLength(4);
    expect(next[0]).toBe('2026-12-03T11:05:00.000Z'); // 12:05 CET
    expect(next[1]).toBe('2026-12-03T17:05:00.000Z'); // 18:05 CET
    expect(next[2]).toBe('2026-12-03T23:05:00.000Z'); // 00:05 CET next day
    expect(next[3]).toBe('2026-12-04T05:05:00.000Z'); // 06:05 CET next day
  });

  it('respects activeFrom/activeTo quiet hours in interval mode', () => {
    const sched = {
      mode: 'interval' as const,
      everyMinutes: 60,
      activeFrom: '08:00',
      activeTo: '10:00',
      timezone: 'Europe/Zurich',
    };
    const from = new Date('2026-12-03T06:30:00.000Z'); // 07:30 CET
    const next = getNextRunsForSchedule(sched, 'Europe/Zurich', 4, from);
    expect(next.length).toBeGreaterThanOrEqual(3);
    expect(next[0]).toBe('2026-12-03T07:00:00.000Z'); // 08:00 CET
    expect(next[1]).toBe('2026-12-03T08:00:00.000Z'); // 09:00 CET
    expect(next[2]).toBe('2026-12-03T09:00:00.000Z'); // 10:00 CET
    expect(next[3]).toBe('2026-12-04T07:00:00.000Z'); // Skips night -> 08:00 CET next day
  });

  it('supports 1-minute interval expressions', () => {
    const exprs = scheduleToCronExpressions({
      mode: 'interval',
      everyMinutes: 1,
      timezone: 'Europe/Zurich',
    });
    expect(exprs).toEqual(['* * * * *']);
    const next = getNextRunsForSchedule(
      { mode: 'interval', everyMinutes: 1, timezone: 'Europe/Zurich' },
      'Europe/Zurich',
      2,
      new Date('2026-12-03T09:00:00.000Z')
    );
    expect(next[0]).toBe('2026-12-03T09:01:00.000Z');
    expect(next[1]).toBe('2026-12-03T09:02:00.000Z');
  });
});
