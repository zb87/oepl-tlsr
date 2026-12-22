import { Cron } from 'croner';
import type { ScheduleConfig } from '../../shared/types.js';
import { DEFAULT_TIMEZONE } from '../config.js';
import type { HubDatabase } from '../db.js';
import { resolveEffectiveTagConfig } from './layeredConfig.js';

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseTimeHHMM(str: string): { hour: number; minute: number } | null {
  const m = HHMM_RE.exec(str.trim());
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export function scheduleToCronExpressions(schedule: ScheduleConfig): string[] {
  if (schedule.mode === 'daily_times') {
    const byMinute = new Map<number, Set<number>>();
    for (const raw of schedule.times ?? []) {
      const parsed = parseTimeHHMM(raw);
      if (!parsed) continue;
      if (!byMinute.has(parsed.minute)) byMinute.set(parsed.minute, new Set());
      byMinute.get(parsed.minute)!.add(parsed.hour);
    }
    const exprs: string[] = [];
    for (const [minute, hours] of [...byMinute.entries()].sort((a, b) => a[0] - b[0])) {
      const hList = [...hours].sort((a, b) => a - b).join(',');
      exprs.push(`${minute} ${hList} * * *`);
    }
    return exprs;
  }

  if (schedule.mode === 'interval') {
    const mins = Math.max(1, Math.min(1440, Math.round(schedule.everyMinutes || 60)));
    if (mins >= 60 && mins % 60 === 0) {
      const hrs = mins / 60;
      return [hrs === 24 ? '0 0 * * *' : `0 */${hrs} * * *`];
    }
    if (mins === 1) {
      return ['* * * * *'];
    }
    if (mins < 60 && 60 % mins === 0) {
      return [`*/${mins} * * * *`];
    }
    return ['* * * * *'];
  }

  return [schedule.expression.trim() || '5 0,6,12,18 * * *'];
}

function isInsideActiveWindow(date: Date, timezone: string, activeFrom?: string, activeTo?: string): boolean {
  if (!activeFrom || !activeTo) return true;
  const from = parseTimeHHMM(activeFrom);
  const to = parseTimeHHMM(activeTo);
  if (!from || !to) return true;

  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const [hhStr, mmStr] = fmt.format(date).split(':');
  const curMin = (Number(hhStr) % 24) * 60 + Number(mmStr);
  const fromMin = from.hour * 60 + from.minute;
  const toMin = to.hour * 60 + to.minute;

  if (fromMin <= toMin) {
    return curMin >= fromMin && curMin <= toMin;
  }
  return curMin >= fromMin || curMin <= toMin;
}

export function getNextRunsForSchedule(
  schedule: ScheduleConfig,
  defaultTz = DEFAULT_TIMEZONE,
  count = 5,
  fromDate = new Date()
): string[] {
  const tz = schedule.timezone || defaultTz;

  if (schedule.mode === 'interval') {
    const mins = Math.max(1, Math.min(1440, Math.round(schedule.everyMinutes || 60)));
    const irregular = (mins < 60 && 60 % mins !== 0) || (mins >= 60 && mins % 60 !== 0);
    if (irregular) {
      const out: string[] = [];
      let cursor = new Date(fromDate.getTime() + mins * 60_000);
      for (let i = 0; i < 48 && out.length < count; i++) {
        if (isInsideActiveWindow(cursor, tz, schedule.activeFrom, schedule.activeTo)) {
          out.push(cursor.toISOString());
        }
        cursor = new Date(cursor.getTime() + mins * 60_000);
      }
      return out;
    }
  }

  const exprs = scheduleToCronExpressions(schedule);
  const candidates: Date[] = [];

  for (const expr of exprs) {
    try {
      const job = new Cron(expr, { timezone: tz, paused: true });
      let cursor = fromDate;
      for (let i = 0; i < 500; i++) {
        const next = job.nextRun(cursor);
        if (!next) break;
        if (
          schedule.mode !== 'interval' ||
          isInsideActiveWindow(next, tz, schedule.activeFrom, schedule.activeTo)
        ) {
          candidates.push(next);
        }
        cursor = new Date(next.getTime() + 1000);
        if (candidates.length >= count * exprs.length) break;
      }
      job.stop();
    } catch {
      // Invalid cron expression yields empty preview
    }
  }

  candidates.sort((a, b) => a.getTime() - b.getTime());
  const deduped: string[] = [];
  for (const d of candidates) {
    const iso = d.toISOString();
    if (!deduped.includes(iso)) deduped.push(iso);
    if (deduped.length >= count) break;
  }
  return deduped;
}

export interface TagSchedulerCallbacks {
  onTriggerTag: (mac: string) => Promise<void>;
}

export class TagScheduler {
  private readonly jobs = new Map<string, Cron[]>();
  private readonly lastIntervalRunMs = new Map<string, number>();

  constructor(
    private readonly db: HubDatabase,
    private readonly callbacks: TagSchedulerCallbacks
  ) {}

  reloadAll(): void {
    this.stopAll();
    const tzDefault = this.db.getSettings().timezone || DEFAULT_TIMEZONE;
    const nowMs = Date.now();
    const allTriggers = this.db.listTriggerRows();
    const layoutIds = new Set(this.db.listLayoutRows().map((l) => l.id));

    for (const row of this.db.listBindingRows()) {
      const resolved = resolveEffectiveTagConfig({
        binding: row,
        baseSchedule: this.db.parseSchedule(row.schedule_json),
        triggerBindings: this.db.parseTriggerBindings(row.trigger_bindings_json),
        allTriggers,
        layoutExists: (id) => layoutIds.has(id),
        nowMs,
      });

      if (resolved.effective.layoutId && resolved.effective.schedule) {
        this.scheduleJob(`tag:${row.mac}`, resolved.effective.schedule, tzDefault, () =>
          this.callbacks.onTriggerTag(row.mac)
        );
      }
    }
    console.log(`[scheduler] Reloaded ${this.jobs.size} tag job(s)`);
  }

  private scheduleJob(
    key: string,
    schedule: ScheduleConfig,
    defaultTz: string,
    handler: () => Promise<void>
  ): void {
    const tz = schedule.timezone || defaultTz;
    const exprs = scheduleToCronExpressions(schedule);
    const created: Cron[] = [];

    for (const expr of exprs) {
      try {
        const job = new Cron(expr, { timezone: tz, protect: true }, async () => {
          const now = new Date();
          if (schedule.mode === 'interval') {
            if (!isInsideActiveWindow(now, tz, schedule.activeFrom, schedule.activeTo)) {
              console.log(
                `[scheduler] Skipped ${key} (${expr}): outside active window ${schedule.activeFrom}-${schedule.activeTo} (${tz})`
              );
              return;
            }
            const mins = Math.max(1, Math.min(1440, Math.round(schedule.everyMinutes || 60)));
            const irregular = (mins < 60 && 60 % mins !== 0) || (mins >= 60 && mins % 60 !== 0);
            if (irregular) {
              const prev = this.lastIntervalRunMs.get(key) ?? 0;
              if (now.getTime() - prev < (mins - 0.5) * 60_000) {
                console.log(`[scheduler] Skipped ${key} (${expr}): interval throttle (${mins}m)`);
                return;
              }
              this.lastIntervalRunMs.set(key, now.getTime());
            }
          }
          console.log(`[scheduler] Firing ${key} (${expr}, tz=${tz})`);
          try {
            await handler();
          } catch (err) {
            console.error(`[scheduler] Failed ${key} (${expr}):`, err);
          }
        });
        created.push(job);
        const nextRun = job.nextRun();
        console.log(
          `[scheduler] Scheduled ${key}: "${expr}" (tz=${tz}, mode=${schedule.mode}, next=${nextRun ? nextRun.toISOString() : 'none'})`
        );
      } catch (err) {
        console.error(`[scheduler] Invalid cron "${expr}" for ${key}:`, err);
      }
    }

    if (created.length > 0) {
      this.jobs.set(key, created);
    }
  }

  stopAll(): void {
    for (const jobs of this.jobs.values()) {
      for (const job of jobs) job.stop();
    }
    this.jobs.clear();
  }
}

export { TagScheduler as LayoutScheduler };
