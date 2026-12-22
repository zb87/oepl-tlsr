import crypto from 'node:crypto';
import { getZonedDateParts, parseStrictIsoDate } from '../../utils/datetime.js';
import type { HaTodoItem } from '../sdk.js';
import type { NormalizedTaskItem, TasksData } from './types.js';

/**
 * Parses a Home Assistant `todo` item `due` string into `{ dueDate, dueTime }` in `timezone`.
 *
 * Important: Naive ISO datetimes (e.g. `"2026-12-25T14:00:00"` with no `Z` or `±HH:MM`)
 * are parsed directly as floating local calendar date/time rather than passing through
 * `new Date(...)`, which would shift them via the server's OS timezone.
 */
export function parseHaDueString(
  raw: string | undefined,
  timezone: string
): { dueDate?: string; dueTime?: string } {
  if (!raw || typeof raw !== 'string') return {};
  const s = raw.trim();
  if (!s) return {};

  // Date-only: YYYY-MM-DD
  const strictDate = parseStrictIsoDate(s);
  if (strictDate) {
    return { dueDate: strictDate.isoDate };
  }

  // Naive local datetime (no Z or ±HH:MM offset): YYYY-MM-DD[T ]HH:mm(:ss)?
  const naiveMatch = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(s);
  if (naiveMatch) {
    const valid = parseStrictIsoDate(naiveMatch[1]);
    if (!valid) return {};
    const hh = Number(naiveMatch[2]);
    const mm = Number(naiveMatch[3]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return {
        dueDate: valid.isoDate,
        dueTime: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
      };
    }
    return { dueDate: valid.isoDate };
  }

  // Offset-aware ISO timestamp (has trailing Z or ±HH:MM / ±HHMM)
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) {
      const zoned = getZonedDateParts(parsed, timezone);
      return {
        dueDate: zoned.isoDate,
        dueTime: `${String(zoned.hour).padStart(2, '0')}:${String(zoned.minute).padStart(2, '0')}`,
      };
    }
  }

  // Fallback: leading YYYY-MM-DD prefix if present
  const prefix = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (prefix) {
    const valid = parseStrictIsoDate(prefix[1]);
    if (valid) return { dueDate: valid.isoDate };
  }

  return {};
}

export function formatHaTodoFallbackName(entityId: string): string {
  const bare = entityId.replace(/^todo\./i, '').replace(/[_-]+/g, ' ').trim();
  if (!bare) return 'Tasks';
  return bare.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function normalizeHaTodoItems(
  entityId: string,
  rawItems: HaTodoItem[],
  timezone: string,
  friendlyName?: string
): TasksData {
  const listName = (friendlyName && friendlyName.trim()) || formatHaTodoFallbackName(entityId);
  const items: NormalizedTaskItem[] = [];

  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    const title = typeof raw.summary === 'string' ? raw.summary.trim() : '';
    if (!title) continue;
    const completed = String(raw.status ?? '').toLowerCase() === 'completed';
    const { dueDate, dueTime } = parseHaDueString(raw.due, timezone);
    const id =
      typeof raw.uid === 'string' && raw.uid.trim()
        ? raw.uid.trim()
        : `ha-${crypto
            .createHash('sha1')
            .update(`${i}|${title}|${dueDate ?? ''}|${completed ? '1' : '0'}`)
            .digest('hex')
            .slice(0, 12)}`;

    items.push({
      id,
      title,
      completed,
      ...(dueDate ? { dueDate } : {}),
      ...(dueTime ? { dueTime } : {}),
      listName,
    });
  }

  return {
    provider: 'ha-todo',
    listName,
    items,
  };
}
