import crypto from 'node:crypto';
import { getZonedDateParts, parseStrictIsoDate } from '../../utils/datetime.js';
import type { NormalizedTaskItem, TasksData } from './types.js';

export const MAX_CALDAV_BYTES = 2 * 1024 * 1024; // 2 MB

const CALDAV_REPORT_BODY = `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:getetag/>
    <C:calendar-data/>
  </D:prop>
  <C:filter>
    <C:comp-filter name="VCALENDAR">
      <C:comp-filter name="VTODO"/>
    </C:comp-filter>
  </C:filter>
</C:calendar-query>`;

export function sanitizeUrlForError(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '(invalid URL)';
  }
}

export function validateCaldavUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('CalDAV URL is not configured (set in Tasks Plugin Settings or tile Data Override)');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid CalDAV URL format');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('CalDAV URL must use http:// or https://');
  }
  return parsed;
}

/**
 * Single-pass XML entity decoder supporting named entities and decimal/hex numeric
 * character references (such as `&#13;` / `&#x0D;` emitted by SabreDAV/Nextcloud/iCloud).
 */
export function decodeXmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g, (match, token: string) => {
    switch (token) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'amp':
        return '&';
      default: {
        if (token.startsWith('#x') || token.startsWith('#X')) {
          const cp = Number.parseInt(token.slice(2), 16);
          return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
        }
        if (token.startsWith('#')) {
          const cp = Number.parseInt(token.slice(1), 10);
          return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
        }
        return match;
      }
    }
  });
}

/**
 * Extracts all `<*:calendar-data>...</*:calendar-data>` payloads from a CalDAV
 * `207 Multi-Status` XML response, skipping self-closing tags and unwrapping CDATA.
 */
export function extractCalendarDataFromXml(xml: string): string[] {
  const blocks: string[] = [];
  // Negative lookbehind / non-slash guard before '>' ensures self-closing <C:calendar-data/> is never matched.
  const re = /<(?:[a-zA-Z0-9_-]+:)?calendar-data\b(?:[^>"']|"[^"]*"|'[^']*')*(?<!\/)>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?calendar-data\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    let inner = m[1] ?? '';
    const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(inner);
    if (cdata) {
      inner = cdata[1];
    } else {
      inner = decodeXmlEntities(inner);
    }
    if (inner.trim()) {
      blocks.push(inner);
    }
  }
  return blocks;
}

/**
 * Single-pass RFC 5545 TEXT property unescaping (`\\`, `\n`/`\N`, `\,`, `\;`).
 */
export function unescapeIcsText(raw: string): string {
  return raw.replace(/\\([\\nN,;])/g, (_m, ch: string) => {
    if (ch === 'n' || ch === 'N') return ' ';
    return ch;
  });
}

/**
 * Splits an RFC 5545 content line into `{ name, params, value }` by locating
 * the first `:` outside double-quoted parameter values.
 */
export function splitIcsContentLine(line: string): {
  name: string;
  params: Record<string, string>;
  value: string;
} | null {
  let inQuotes = false;
  let colonIdx = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ':' && !inQuotes) {
      colonIdx = i;
      break;
    }
  }
  if (colonIdx <= 0) return null;

  const head = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);

  // Split head on ';' outside double quotes
  const segments: string[] = [];
  let segStart = 0;
  inQuotes = false;
  for (let i = 0; i < head.length; i++) {
    const ch = head[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ';' && !inQuotes) {
      segments.push(head.slice(segStart, i));
      segStart = i + 1;
    }
  }
  segments.push(head.slice(segStart));

  const name = (segments[0] ?? '').trim().toUpperCase();
  if (!name) return null;

  const params: Record<string, string> = {};
  for (let i = 1; i < segments.length; i++) {
    const part = segments[i];
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const pKey = part.slice(0, eq).trim().toUpperCase();
    let pVal = part.slice(eq + 1).trim();
    if (pVal.startsWith('"') && pVal.endsWith('"') && pVal.length >= 2) {
      pVal = pVal.slice(1, -1);
    }
    params[pKey] = pVal;
  }

  return { name, params, value };
}

export function parseIcsDueValue(
  rawValue: string,
  params: Record<string, string>,
  timezone: string
): { dueDate?: string; dueTime?: string } {
  const val = rawValue.trim();
  if (!val) return {};

  // Date-only: YYYYMMDD (e.g. DUE;VALUE=DATE:20261225)
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(val);
  if (dateOnly || params.VALUE?.toUpperCase() === 'DATE') {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(val);
    if (!m) return {};
    const valid = parseStrictIsoDate(`${m[1]}-${m[2]}-${m[3]}`);
    return valid ? { dueDate: valid.isoDate } : {};
  }

  // UTC timestamp: YYYYMMDDTHHMMSSZ
  const utcMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(val);
  if (utcMatch) {
    const d = new Date(
      Date.UTC(
        Number(utcMatch[1]),
        Number(utcMatch[2]) - 1,
        Number(utcMatch[3]),
        Number(utcMatch[4]),
        Number(utcMatch[5]),
        Number(utcMatch[6])
      )
    );
    if (!Number.isNaN(d.getTime())) {
      const zoned = getZonedDateParts(d, timezone);
      return {
        dueDate: zoned.isoDate,
        dueTime: `${String(zoned.hour).padStart(2, '0')}:${String(zoned.minute).padStart(2, '0')}`,
      };
    }
  }

  // Local / TZID datetime: YYYYMMDDTHHMMSS
  const localMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?$/.exec(val);
  if (localMatch) {
    const valid = parseStrictIsoDate(`${localMatch[1]}-${localMatch[2]}-${localMatch[3]}`);
    if (!valid) return {};
    const hh = Number(localMatch[4]);
    const mm = Number(localMatch[5]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return {
        dueDate: valid.isoDate,
        dueTime: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
      };
    }
    return { dueDate: valid.isoDate };
  }

  return {};
}

function mapIcsPriority(raw: string): 1 | 2 | 3 | undefined {
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  if (n <= 4) return 1;
  if (n === 5) return 2;
  if (n <= 9) return 3;
  return undefined;
}

/**
 * Parses `VTODO` entries from an RFC 5545 iCalendar string, preserving order,
 * excluding nested `VALARM` components, and skipping `CANCELLED` items.
 */
export function parseVtodosFromIcs(
  icsText: string,
  timezone: string
): { items: NormalizedTaskItem[]; calendarName?: string } {
  // Unfold CRLF/LF + single space/tab continuation lines
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  let calendarName: string | undefined;
  let inVtodo = false;
  let nestedDepth = 0;

  interface VtodoDraft {
    uid: string;
    recurrenceId: string;
    summary: string;
    status: string;
    percentComplete: number;
    hasCompletedProp: boolean;
    dueDate?: string;
    dueTime?: string;
    priority?: 1 | 2 | 3;
  }

  let current: VtodoDraft | null = null;
  const items: NormalizedTaskItem[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const parsed = splitIcsContentLine(line);
    if (!parsed) continue;
    const { name, params, value } = parsed;

    if (name === 'BEGIN') {
      const comp = value.trim().toUpperCase();
      if (!inVtodo && comp === 'VTODO') {
        inVtodo = true;
        nestedDepth = 0;
        current = {
          uid: '',
          recurrenceId: '',
          summary: '',
          status: '',
          percentComplete: 0,
          hasCompletedProp: false,
        };
      } else if (inVtodo) {
        nestedDepth++;
      }
      continue;
    }

    if (name === 'END') {
      const comp = value.trim().toUpperCase();
      if (inVtodo && nestedDepth > 0) {
        nestedDepth--;
      } else if (inVtodo && comp === 'VTODO') {
        if (current) {
          const statusUp = current.status.toUpperCase();
          if (statusUp !== 'CANCELLED' && current.summary) {
            const completed =
              statusUp === 'COMPLETED' ||
              current.hasCompletedProp ||
              current.percentComplete >= 100;
            const compositeUid = current.uid
              ? current.recurrenceId
                ? `${current.uid}#${current.recurrenceId}`
                : current.uid
              : `vtodo-${crypto
                  .createHash('sha1')
                  .update(`${items.length}|${current.summary}|${current.dueDate ?? ''}`)
                  .digest('hex')
                  .slice(0, 12)}`;
            items.push({
              id: compositeUid,
              title: current.summary,
              completed,
              ...(current.dueDate ? { dueDate: current.dueDate } : {}),
              ...(current.dueTime ? { dueTime: current.dueTime } : {}),
              ...(current.priority ? { priority: current.priority } : {}),
            });
          }
        }
        inVtodo = false;
        nestedDepth = 0;
        current = null;
      }
      continue;
    }

    if (!inVtodo) {
      if (name === 'X-WR-CALNAME' && !calendarName) {
        const cal = unescapeIcsText(value).trim();
        if (cal) calendarName = cal;
      }
      continue;
    }

    // Ignore properties inside nested components such as BEGIN:VALARM ... END:VALARM
    if (nestedDepth > 0 || !current) continue;

    switch (name) {
      case 'UID':
        current.uid = value.trim();
        break;
      case 'RECURRENCE-ID':
        current.recurrenceId = value.trim();
        break;
      case 'SUMMARY':
        current.summary = unescapeIcsText(value).trim();
        break;
      case 'STATUS':
        current.status = value.trim();
        break;
      case 'COMPLETED':
        if (value.trim()) current.hasCompletedProp = true;
        break;
      case 'PERCENT-COMPLETE': {
        const pct = Number.parseInt(value.trim(), 10);
        if (Number.isFinite(pct)) current.percentComplete = pct;
        break;
      }
      case 'DUE': {
        const parsedDue = parseIcsDueValue(value, params, timezone);
        if (parsedDue.dueDate) current.dueDate = parsedDue.dueDate;
        if (parsedDue.dueTime) current.dueTime = parsedDue.dueTime;
        break;
      }
      case 'PRIORITY':
        current.priority = mapIcsPriority(value);
        break;
    }
  }

  return { items, calendarName };
}

async function readResponseTextWithCap(res: Response, maxBytes = MAX_CALDAV_BYTES): Promise<string> {
  const clHeader = res.headers.get('content-length');
  if (clHeader) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      throw new Error(`CalDAV response exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MB safety limit`);
    }
  }

  if (!res.body) {
    const txt = await res.text();
    if (Buffer.byteLength(txt, 'utf8') > maxBytes) {
      throw new Error(`CalDAV response exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MB safety limit`);
    }
    return txt;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`CalDAV response exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MB safety limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder('utf-8').decode(combined);
}

export function deriveCaldavListName(url: URL, calendarName?: string): string {
  if (calendarName && calendarName.trim()) return calendarName.trim();
  const segments = url.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  const last = segments[segments.length - 1];
  if (last) {
    try {
      const decoded = decodeURIComponent(last).replace(/\.ics$/i, '').replace(/[_-]+/g, ' ').trim();
      if (decoded) return decoded.replace(/\b\w/g, (c) => c.toUpperCase());
    } catch {
      // ignore malformed URI escape
    }
  }
  return 'Tasks';
}

export async function fetchCaldavTasks(opts: {
  url: string;
  username?: string;
  password?: string;
  timezone: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<TasksData> {
  const parsedUrl = validateCaldavUrl(opts.url);
  const safeDisplayUrl = sanitizeUrlForError(parsedUrl.toString());
  const doFetch = opts.fetchImpl ?? fetch;

  const headers: Record<string, string> = {
    Accept: 'application/xml, text/xml, text/calendar',
  };
  const username = (opts.username ?? '').trim();
  const password = opts.password ?? '';
  if (username || password) {
    headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  }

  const makeSignal = () =>
    opts.signal
      ? AbortSignal.any([opts.signal, AbortSignal.timeout(12_000)])
      : AbortSignal.timeout(12_000);

  const isDirectIcs = /\.ics$/i.test(parsedUrl.pathname);
  let res: Response;
  if (isDirectIcs) {
    res = await doFetch(parsedUrl.toString(), {
      method: 'GET',
      headers,
      signal: makeSignal(),
    });
  } else {
    res = await doFetch(parsedUrl.toString(), {
      method: 'REPORT',
      headers: {
        ...headers,
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: CALDAV_REPORT_BODY,
      signal: makeSignal(),
    });

    if (res.status === 405 || res.status === 501) {
      res = await doFetch(parsedUrl.toString(), {
        method: 'GET',
        headers,
        signal: makeSignal(),
      });
    }
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error(`CalDAV authentication failed (HTTP ${res.status}) for ${safeDisplayUrl}`);
  }
  if (!res.ok) {
    throw new Error(`CalDAV HTTP ${res.status} (${res.statusText || 'request failed'}) for ${safeDisplayUrl}`);
  }

  const body = await readResponseTextWithCap(res, MAX_CALDAV_BYTES);
  const contentType = (res.headers.get('content-type') || '').toLowerCase();

  let icsPayloads: string[];
  if (contentType.includes('text/calendar') || body.trimStart().startsWith('BEGIN:VCALENDAR')) {
    icsPayloads = [body];
  } else {
    icsPayloads = extractCalendarDataFromXml(body);
  }

  const items: NormalizedTaskItem[] = [];
  let calendarName: string | undefined;
  const seenIds = new Set<string>();

  for (const ics of icsPayloads) {
    const parsed = parseVtodosFromIcs(ics, opts.timezone);
    if (!calendarName && parsed.calendarName) calendarName = parsed.calendarName;
    for (const item of parsed.items) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      items.push(item);
    }
  }

  const listName = deriveCaldavListName(parsedUrl, calendarName);
  return {
    provider: 'caldav',
    listName,
    items: items.map((it) => ({ ...it, listName })),
  };
}
