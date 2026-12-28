import { describe, expect, it } from 'vitest';
import { formatFontSummary, normalizeFontConfig } from '../shared/fonts.js';
import { renderSingleTilePreview } from '../server/engine/pipeline.js';
import { renderUnifiedText, resolveLineHeightPx } from '../server/plugins/sdk.js';
import { fetchHaTodoItems } from '../server/ha/client.js';
import {
  decodeXmlEntities,
  extractCalendarDataFromXml,
  fetchCaldavTasks,
  parseVtodosFromIcs,
  splitIcsContentLine,
  unescapeIcsText,
} from '../server/plugins/tasks/caldav.js';
import { normalizeHaTodoItems, parseHaDueString } from '../server/plugins/tasks/haTodo.js';
import tasksPlugin from '../server/plugins/tasks/index.js';

describe('Tasks plugin: CalDAV parser, HA To-do & tile rendering', () => {
  const tile = tasksPlugin.tiles[0];

  it('decodes XML entities in a single pass and ignores self-closing calendar-data tags', () => {
    expect(decodeXmlEntities('A &amp;lt; B&#13;\nC&#x0D;\n&quot;ok&quot;')).toBe(
      'A &lt; B\r\nC\r\n"ok"'
    );

    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
        <D:response>
          <D:propstat><D:prop><C:calendar-data/></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:propstat><D:prop><C:calendar-data>BEGIN:VCALENDAR&#13;
BEGIN:VTODO&#13;
UID:t1&#13;
SUMMARY:Buy milk &amp; eggs&#13;
STATUS:NEEDS-ACTION&#13;
END:VTODO&#13;
END:VCALENDAR</C:calendar-data></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:propstat><D:prop><C:calendar-data><![CDATA[BEGIN:VCALENDAR
BEGIN:VTODO
UID:t2
SUMMARY:CDATA Task
END:VTODO
END:VCALENDAR]]></C:calendar-data></D:prop></D:propstat>
        </D:response>
      </D:multistatus>`;

    const blocks = extractCalendarDataFromXml(xml);
    expect(blocks).toHaveLength(2);
    const parsed1 = parseVtodosFromIcs(blocks[0], 'Europe/Zurich');
    expect(parsed1.items).toHaveLength(1);
    expect(parsed1.items[0].title).toBe('Buy milk & eggs');
    const parsed2 = parseVtodosFromIcs(blocks[1], 'Europe/Zurich');
    expect(parsed2.items[0].title).toBe('CDATA Task');
  });

  it('parses RFC 5545 VTODOs with folded lines, quoted colons, VALARM exclusion, and recurrence IDs', () => {
    const split = splitIcsContentLine('DUE;TZID="UTC+01:00":20261225T140000');
    expect(split).toEqual({
      name: 'DUE',
      params: { TZID: 'UTC+01:00' },
      value: '20261225T140000',
    });
    expect(unescapeIcsText('Line1\\nLine2\\, literal\\\\n')).toBe('Line1 Line2, literal\\n');

    const ics = [
      'BEGIN:VCALENDAR',
      'X-WR-CALNAME:Home Projects',
      'BEGIN:VTIMEZONE',
      'TZID:Europe/Zurich',
      'END:VTIMEZONE',
      'BEGIN:VTODO',
      'UID:task-1',
      'SUMMARY;ALTREP="https://example.com/1":Finish e-paper',
      '  hub design\\, urgently',
      'DUE;VALUE=DATE:20261224',
      'PRIORITY:1',
      'STATUS:NEEDS-ACTION',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'SUMMARY:ALARM SHOULD NOT OVERWRITE TASK',
      'END:VALARM',
      'END:VTODO',
      'BEGIN:VTODO',
      'UID:task-rec',
      'RECURRENCE-ID:20261225',
      'SUMMARY:Recurring Dec 25',
      'DUE:20261225T233000Z',
      'PRIORITY:5',
      'END:VTODO',
      'BEGIN:VTODO',
      'UID:task-done',
      'SUMMARY:Completed via percent',
      'PERCENT-COMPLETE:100',
      'END:VTODO',
      'BEGIN:VTODO',
      'UID:task-cancel',
      'SUMMARY:Should be skipped',
      'STATUS:CANCELLED',
      'END:VTODO',
      'END:VCALENDAR',
    ].join('\r\n');

    const res = parseVtodosFromIcs(ics, 'Europe/Zurich');
    expect(res.calendarName).toBe('Home Projects');
    expect(res.items).toHaveLength(3);
    expect(res.items[0]).toMatchObject({
      id: 'task-1',
      title: 'Finish e-paper hub design, urgently',
      dueDate: '2026-12-24',
      priority: 1,
      completed: false,
    });
    // 2026-12-25T23:30:00Z in Europe/Zurich (CET = UTC+1) is 2026-12-26 00:30!
    expect(res.items[1]).toMatchObject({
      id: 'task-rec#20261225',
      title: 'Recurring Dec 25',
      dueDate: '2026-12-26',
      dueTime: '00:30',
      priority: 2,
      completed: false,
    });
    expect(res.items[2]).toMatchObject({
      id: 'task-done',
      completed: true,
    });
  });

  it('falls back to GET on 405/501 and strips URL credentials from CalDAV errors', async () => {
    const methods: string[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      methods.push(init?.method ?? 'GET');
      if (init?.method === 'REPORT') {
        return new Response('Method Not Allowed', { status: 405 });
      }
      return new Response(
        'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:g1\r\nSUMMARY:From GET fallback\r\nEND:VTODO\r\nEND:VCALENDAR',
        { status: 200, headers: { 'content-type': 'text/calendar' } }
      );
    };

    const data = await fetchCaldavTasks({
      url: 'https://cloud.example.com/dav/work-list/',
      username: 'alice',
      password: 'super-secret-password',
      timezone: 'Europe/Zurich',
      fetchImpl: mockFetch,
    });
    expect(methods).toEqual(['REPORT', 'GET']);
    expect(data.listName).toBe('Work List');
    expect(data.items[0].title).toBe('From GET fallback');

    const failFetch: typeof fetch = async () => new Response('Unauthorized', { status: 401 });
    await expect(
      fetchCaldavTasks({
        url: 'https://alice:topsecret@cloud.example.com/dav/private/',
        timezone: 'Europe/Zurich',
        fetchImpl: failFetch,
      })
    ).rejects.toThrow(/https:\/\/cloud\.example\.com\/dav\/private\//);
    await expect(
      fetchCaldavTasks({
        url: 'https://alice:topsecret@cloud.example.com/dav/private/',
        timezone: 'Europe/Zurich',
        fetchImpl: failFetch,
      })
    ).rejects.not.toThrow(/topsecret/);
  });

  it('normalizes HA To-do items safely (naive ISO local time, fallback UID, 400 retry)', async () => {
    expect(parseHaDueString('2026-12-25', 'Europe/Zurich')).toEqual({ dueDate: '2026-12-25' });
    // Naive local datetime must NOT be shifted by OS timezone
    expect(parseHaDueString('2026-12-25T00:15:00', 'America/New_York')).toEqual({
      dueDate: '2026-12-25',
      dueTime: '00:15',
    });
    expect(parseHaDueString('2026-12-25T23:30:00Z', 'Europe/Zurich')).toEqual({
      dueDate: '2026-12-26',
      dueTime: '00:30',
    });

    const bodies: unknown[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}'));
      bodies.push(parsed);
      if (Array.isArray(parsed.status)) {
        return new Response('Bad Request', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          service_response: {
            'todo.shopping_list': {
              items: [
                { summary: 'Milk', status: 'needs_action', due: '2026-12-22' },
                { uid: 'u2', summary: 'Bread', status: 'completed' },
              ],
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const raw = await fetchHaTodoItems('http://ha.local:8123', 'tok', 'todo.shopping_list', {
      fetchImpl: mockFetch,
    });
    expect(bodies).toHaveLength(2);
    const normalized = normalizeHaTodoItems('todo.shopping_list', raw, 'Europe/Zurich', 'Groceries');
    expect(normalized.listName).toBe('Groceries');
    expect(normalized.items).toHaveLength(2);
    expect(normalized.items[0].id).toMatch(/^ha-/);
    expect(normalized.items[1]).toMatchObject({ id: 'u2', completed: true });

    await expect(
      fetchHaTodoItems('http://ha.local:8123', 'tok', 'sensor.temperature', { fetchImpl: mockFetch })
    ).rejects.toThrow(/must start with "todo\."/);
  });

  it('renders task-list tile cleanly across sizes, grouping modes, overflow, and empty state', async () => {
    const busy = await tasksPlugin.mockScenarios![0].getData({}, { timezone: 'Europe/Zurich' });
    const empty = await tasksPlugin.mockScenarios![3].getData({}, { timezone: 'Europe/Zurich' });

    const configs = [
      { w: 400, h: 300, colorMode: 'bwr' as const, groupBy: 'due', showCompleted: true, locale: 'en', data: busy.data },
      { w: 200, h: 240, colorMode: 'bw' as const, groupBy: 'due', showCompleted: false, locale: 'zh-CN', data: busy.data },
      { w: 140, h: 120, colorMode: 'bwr' as const, groupBy: 'none', showCompleted: false, locale: 'de', data: busy.data },
      { w: 296, h: 152, colorMode: 'bwr' as const, groupBy: 'due', showCompleted: false, locale: 'en', data: empty.data },
    ];

    for (const c of configs) {
      const out = await renderSingleTilePreview({
        plugin: tasksPlugin,
        tile,
        globalConfig: {},
        tileConfig: {
          groupBy: c.groupBy,
          showCompleted: c.showCompleted,
          locale: c.locale,
        },
        data: c.data,
        width: c.w,
        height: c.h,
        colorMode: c.colorMode,
        background: 'white',
        ctx: { now: new Date('2026-12-22T10:00:00Z'), timezone: 'Europe/Zurich' },
      });
      expect(out.pngBuffer.length).toBeGreaterThan(100);
      expect(out.quant.logicalWidth).toBe(c.w);
      expect(out.quant.logicalHeight).toBe(c.h);
      expect(out.textHitBoxes.length).toBeGreaterThanOrEqual(1);
    }

    // Regression: custom Unifont 16px Bold metaFont renders full Chinese due dates without truncation or 10px clipping
    const unifont16 = {
      size: 16,
      color: 'auto',
      bold: true,
      align: 'right',
      widthMode: 'auto',
    };
    const svgOut = await tile.render(
      busy.data,
      { width: 420, height: 320, colorMode: 'bwr', background: 'white' },
      {
        groupBy: 'due',
        locale: 'zh-CN',
        headerFont: { ...unifont16, align: 'left' },
        sectionFont: { ...unifont16, align: 'left' },
        itemFont: { ...unifont16, bold: false, align: 'left' },
        metaFont: unifont16,
      },
      { now: new Date('2026-12-22T10:00:00Z'), timezone: 'Europe/Zurich' }
    );
    expect(svgOut.kind).toBe('svg');
    if (svgOut.kind === 'svg') {
      expect(svgOut.svg).toContain('>逾期2天<');
      expect(svgOut.svg).toContain('>今天<');
      expect(svgOut.svg).toContain('>明天<');
      expect(svgOut.svg).toContain('>12月28日<');
      expect(svgOut.svg).not.toContain('font-size="10"');
    }

    // Verify FontConfig lineHeight (default auto) & verticalAlign (top/center/bottom)
    const defFont = normalizeFontConfig({});
    expect(defFont.lineHeight).toBe('auto');
    expect(defFont.verticalAlign).toBe('center');
    expect(resolveLineHeightPx(defFont, 22)).toBe(22);

    const customFont = normalizeFontConfig({ lineHeight: 28, verticalAlign: 'top', size: 16 });
    expect(customFont.lineHeight).toBe(28);
    expect(customFont.verticalAlign).toBe('top');
    expect(resolveLineHeightPx(customFont, 22)).toBe(28);
    expect(formatFontSummary(customFont)).toContain('LH 28px');
    expect(formatFontSummary(customFont)).toContain('Top');

    const extractY = (svg: string) => Number(/y="(\d+)"/.exec(svg)?.[1] ?? NaN);
    const yTop = extractY(
      renderUnifiedText({
        boxX: 0, boxY: 0, boxW: 120, boxH: 40, text: 'Hi',
        font: { size: 12, verticalAlign: 'top' }, autoSizePx: 12, background: 'white', colorMode: 'bwr',
      }).svg
    );
    const yCenter = extractY(
      renderUnifiedText({
        boxX: 0, boxY: 0, boxW: 120, boxH: 40, text: 'Hi',
        font: { size: 12, verticalAlign: 'center' }, autoSizePx: 12, background: 'white', colorMode: 'bwr',
      }).svg
    );
    const yBottom = extractY(
      renderUnifiedText({
        boxX: 0, boxY: 0, boxW: 120, boxH: 40, text: 'Hi',
        font: { size: 12, verticalAlign: 'bottom' }, autoSizePx: 12, background: 'white', colorMode: 'bwr',
      }).svg
    );
    expect(yTop).toBeLessThan(yCenter);
    expect(yCenter).toBeLessThan(yBottom);
  }, 20_000);

  it('formats completed and upcoming task dates consistently in zh-CN and compact modes', async () => {
    const sampleData = {
      listName: '待办事项',
      items: [
        { id: 't1', title: '买回国机票', completed: false, dueDate: '2027-01-01' },
        { id: 't2', title: '年度报税', completed: true, dueDate: '2026-12-27' },
      ],
    };
    const ctx = { now: new Date('2026-12-28T01:00:00Z'), timezone: 'Europe/Zurich' };
    const cfg = { groupBy: 'due', showCompleted: true, locale: 'zh-CN' };

    const wide = await tile.render(
      sampleData,
      { width: 240, height: 220, colorMode: 'bwr', background: 'white' },
      cfg,
      ctx
    );
    expect(wide.kind).toBe('svg');
    if (wide.kind === 'svg') {
      expect(wide.svg).toContain('>1月1日<');
      expect(wide.svg).toContain('>12月27日<');
      expect(wide.svg).not.toContain('>12/27<');
    }

    const compact = await tile.render(
      sampleData,
      { width: 170, height: 220, colorMode: 'bwr', background: 'white' },
      cfg,
      ctx
    );
    expect(compact.kind).toBe('svg');
    if (compact.kind === 'svg') {
      expect(compact.svg).toContain('>1/1<');
      expect(compact.svg).toContain('>12/27<');
    }
  });
});
