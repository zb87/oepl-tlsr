import { describe, expect, it } from 'vitest';
import { ScheduledCronJob, getNextRunsForSchedule, scheduleToCronExpressions } from '../server/engine/scheduler.js';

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

describe('ScheduledCronJob deterministic timer loop', () => {
  function createFakeTimers() {
    let nextId = 1;
    const timers = new Map<number, { fn: () => void; delay: number }>();
    const setTimeoutFn = ((fn: () => void, delay?: number) => {
      const id = nextId++;
      timers.set(id, { fn, delay: Number(delay ?? 0) });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    const clearTimeoutFn = ((id: unknown) => {
      timers.delete(id as number);
    }) as typeof clearTimeout;
    const fireNext = () => {
      const first = timers.entries().next();
      if (first.done) throw new Error('No pending timer');
      const [id, entry] = first.value;
      timers.delete(id);
      entry.fn();
    };
    return { timers, setTimeoutFn, clearTimeoutFn, fireNext };
  }

  it('does not skip a run when setTimeout wakes early and crosses the boundary', async () => {
    let nowMs = Date.parse('2026-12-25T19:21:35.763Z');
    const fake = createFakeTimers();
    const firedAt: number[] = [];

    const job = new ScheduledCronJob(
      '*/20 * * * *',
      {
        timezone: 'Europe/Zurich',
        nowFn: () => nowMs,
        setTimeoutFn: fake.setTimeoutFn,
        clearTimeoutFn: fake.clearTimeoutFn,
      },
      () => {
        firedAt.push(nowMs);
      }
    );

    expect(job.nextRun()?.toISOString()).toBe('2026-12-25T19:40:00.000Z');

    // Early wakeups before 19:40:00.000Z must keep target locked to 19:40:00.000Z
    nowMs = Date.parse('2026-12-25T19:39:59.995Z');
    fake.fireNext();
    expect(firedAt).toHaveLength(0);
    expect(job.nextRun()?.toISOString()).toBe('2026-12-25T19:40:00.000Z');

    nowMs = Date.parse('2026-12-25T19:39:59.999Z');
    fake.fireNext();
    expect(firedAt).toHaveLength(0);
    expect(job.nextRun()?.toISOString()).toBe('2026-12-25T19:40:00.000Z');

    // Once wall clock reaches target, handler fires exactly once and advances
    nowMs = Date.parse('2026-12-25T19:40:00.000Z');
    fake.fireNext();
    await Promise.resolve();
    expect(firedAt).toEqual([Date.parse('2026-12-25T19:40:00.000Z')]);
    expect(job.nextRun()?.toISOString()).toBe('2026-12-25T20:00:00.000Z');

    job.stop();
  });

  it('prevents overlapping executions while an async handler is running', async () => {
    let nowMs = Date.parse('2026-12-25T19:19:00.000Z');
    const fake = createFakeTimers();
    let resolveFirst!: () => void;
    let calls = 0;

    const job = new ScheduledCronJob(
      '*/20 * * * *',
      {
        timezone: 'Europe/Zurich',
        nowFn: () => nowMs,
        setTimeoutFn: fake.setTimeoutFn,
        clearTimeoutFn: fake.clearTimeoutFn,
      },
      async () => {
        calls++;
        if (calls === 1) {
          await new Promise<void>((res) => {
            resolveFirst = res;
          });
        }
      }
    );

    nowMs = Date.parse('2026-12-25T19:20:00.000Z');
    fake.fireNext();
    expect(calls).toBe(1);
    expect(job.nextRun()?.toISOString()).toBe('2026-12-25T19:40:00.000Z');

    // Still pending at 19:40 -> overlapping invocation is skipped, target still advances
    nowMs = Date.parse('2026-12-25T19:40:00.000Z');
    fake.fireNext();
    expect(calls).toBe(1);
    expect(job.nextRun()?.toISOString()).toBe('2026-12-25T20:00:00.000Z');

    // Complete first run -> 20:00 fires normally
    resolveFirst();
    await new Promise((r) => setTimeout(r, 0));

    nowMs = Date.parse('2026-12-25T20:00:00.000Z');
    fake.fireNext();
    expect(calls).toBe(2);
    expect(job.nextRun()?.toISOString()).toBe('2026-12-25T20:20:00.000Z');

    job.stop();
  });

  it('fires once without a catch-up storm on forward clock jumps', async () => {
    let nowMs = Date.parse('2026-12-25T19:39:59.000Z');
    const fake = createFakeTimers();
    let calls = 0;

    const job = new ScheduledCronJob(
      '*/20 * * * *',
      {
        timezone: 'Europe/Zurich',
        nowFn: () => nowMs,
        setTimeoutFn: fake.setTimeoutFn,
        clearTimeoutFn: fake.clearTimeoutFn,
      },
      () => {
        calls++;
      }
    );

    nowMs = Date.parse('2026-12-25T20:45:00.000Z');
    fake.fireNext();
    await Promise.resolve();
    expect(calls).toBe(1);
    expect(job.nextRun()?.toISOString()).toBe('2026-12-25T21:00:00.000Z');

    job.stop();
  });

  it('cancels pending timer and prevents subsequent fires after stop()', () => {
    let nowMs = Date.parse('2026-12-25T19:39:59.000Z');
    const fake = createFakeTimers();
    let calls = 0;

    const job = new ScheduledCronJob(
      '*/20 * * * *',
      {
        timezone: 'Europe/Zurich',
        nowFn: () => nowMs,
        setTimeoutFn: fake.setTimeoutFn,
        clearTimeoutFn: fake.clearTimeoutFn,
      },
      () => {
        calls++;
      }
    );

    expect(fake.timers.size).toBe(1);
    job.stop();
    expect(fake.timers.size).toBe(0);
    expect(calls).toBe(0);
  });
});
