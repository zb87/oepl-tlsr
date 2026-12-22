export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
  isoDate: string;
}

export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
  isoDate: string;
}

/**
 * Extracts calendar date/time parts in the given IANA timezone.
 * Safely falls back to current time if `date` is invalid (`NaN`).
 */
export function getZonedDateParts(
  date: Date,
  timezone = 'Europe/Zurich'
): ZonedDateParts {
  const safeDate = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = fmt.formatToParts(safeDate);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  const wdStr = get('weekday');
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const weekday = wdMap[wdStr] ?? safeDate.getDay();
  const isoDate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, hour, minute, weekday, isoDate };
}

/**
 * Strictly parses a `YYYY-MM-DD` calendar date string and verifies calendar validity
 * (rejecting e.g. `2026-02-30` or `2026-13-01`).
 */
export function parseStrictIsoDate(raw: unknown): CalendarDateParts | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return {
    year,
    month,
    day,
    isoDate: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

/**
 * Computes exact integer calendar day difference `(target - from)` using UTC midnights
 * so DST transitions never introduce ±1 hour rounding errors.
 */
export function diffCalendarDays(
  from: Pick<CalendarDateParts, 'year' | 'month' | 'day'>,
  target: Pick<CalendarDateParts, 'year' | 'month' | 'day'>
): number {
  const fromUtc = Date.UTC(from.year, from.month - 1, from.day);
  const targetUtc = Date.UTC(target.year, target.month - 1, target.day);
  return Math.round((targetUtc - fromUtc) / 86_400_000);
}
