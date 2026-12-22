import crypto from 'node:crypto';
import { normalizeFontConfig } from '../../../shared/fonts.js';
import { getZonedDateParts } from '../../utils/datetime.js';
import type { EpaperPlugin } from '../sdk.js';
import { fetchCaldavTasks } from './caldav.js';
import { normalizeHaTodoItems } from './haTodo.js';
import { TASKS_MOCK_SCENARIOS } from './mocks.js';
import {
  TASKS_DEFAULT_FONTS,
  normalizeGroupBy,
  normalizeSortBy,
  normalizeTasksLocale,
  renderTaskListTile,
  resolveTasksTodayDate,
} from './tiles.js';
import {
  computeTasksContentHash,
  normalizeTaskProvider,
  type TasksData,
  type TasksDataConfig,
} from './types.js';

const tasksPlugin: EpaperPlugin<TasksDataConfig, TasksData> = {
  id: 'tasks',
  name: 'Tasks (To-Do)',
  version: '1.0.0',
  description:
    'Displays a read-only to-do checklist fetched from Home Assistant To-do lists or CalDAV (VTODO) servers.',
  globalConfigSchema: [
    {
      key: 'provider',
      label: 'Default Task Source',
      type: 'select',
      default: 'ha-todo',
      options: [
        { value: 'ha-todo', label: 'Home Assistant To-do (todo.*)' },
        { value: 'caldav', label: 'CalDAV (VTODO — Nextcloud / iCloud / Radicale)' },
      ],
      help: 'Home Assistant To-do reuses Hub’s existing Home Assistant connection (and bridges Local To-do, Google Tasks, Todoist, Shopping List, etc.).',
    },
    {
      key: 'haEntityId',
      label: 'Default HA To-do Entity',
      type: 'string',
      default: '',
      placeholder: 'todo.shopping_list',
      help: 'Default Home Assistant todo.* entity (used when Task Source is Home Assistant To-do).',
      lookup: {
        searchPlaceholder: 'Search Home Assistant to-do list…',
        minQueryLength: 0,
        entityLabel: 'to-do list',
        params: { domains: ['todo'] },
        limit: 30,
        recordRecents: true,
        allowAnyManualInput: true,
      },
    },
    {
      key: 'caldavUrl',
      label: 'Default CalDAV Tasklist URL',
      type: 'string',
      default: '',
      placeholder: 'https://cloud.example.com/remote.php/dav/calendars/user/tasks/',
      help: 'CalDAV VTODO collection URL (or direct .ics URL) for Nextcloud Tasks, Apple iCloud Reminders, Radicale, Baïkal, or Fastmail.',
    },
    {
      key: 'caldavUsername',
      label: 'CalDAV Username',
      type: 'string',
      default: '',
      placeholder: 'user@example.com',
      help: 'Username for HTTP Basic authentication (optional if URL requires no auth).',
    },
    {
      key: 'caldavPassword',
      label: 'CalDAV Password / App Password',
      type: 'string',
      secret: true,
      default: '',
      placeholder: 'App-specific password',
      help: 'Stored centrally in Hub global settings; never duplicated in tiles or saved mock snapshots.',
    },
  ],
  dataConfigSchema: [
    {
      key: 'provider',
      label: 'Task Source Override (Optional)',
      type: 'select',
      default: '',
      options: [
        { value: '', label: 'Inherit Global Setting' },
        { value: 'ha-todo', label: 'Home Assistant To-do (todo.*)' },
        { value: 'caldav', label: 'CalDAV (VTODO)' },
      ],
      help: 'Leave on Inherit Global Setting to use the default configured in Plugin Settings.',
    },
    {
      key: 'haEntityId',
      label: 'HA To-do Entity Override (Optional)',
      type: 'string',
      default: '',
      placeholder: 'Inherit global HA To-do entity',
      help: 'Pick a specific todo.* list for this tile (when using Home Assistant To-do).',
      lookup: {
        searchPlaceholder: 'Search Home Assistant to-do list…',
        minQueryLength: 0,
        entityLabel: 'to-do list',
        params: { domains: ['todo'] },
        limit: 30,
        recordRecents: true,
        allowAnyManualInput: true,
      },
    },
    {
      key: 'caldavUrl',
      label: 'CalDAV URL Override (Optional)',
      type: 'string',
      default: '',
      placeholder: 'Inherit global CalDAV URL',
      help: 'Optional per-tile CalDAV tasklist URL (reuses global CalDAV username/password).',
    },
  ],
  mockScenarios: TASKS_MOCK_SCENARIOS,

  prepareMockSnapshot(data, ctx) {
    const refDate = data?.referenceDate || getZonedDateParts(ctx.now, ctx.timezone).isoDate;
    return {
      provider: normalizeTaskProvider(data?.provider),
      listName: typeof data?.listName === 'string' && data.listName.trim() ? data.listName.trim() : 'Tasks',
      items: Array.isArray(data?.items) ? data.items : [],
      referenceDate: refDate,
      isMock: true,
    };
  },

  async searchFieldOptions(fieldKey, query, ctx) {
    if (fieldKey !== 'haEntityId') return { items: [] };
    if (!ctx.searchHaEntities) {
      return { items: [], notice: 'Home Assistant service unavailable.' };
    }
    const res = await ctx.searchHaEntities({
      q: query.trim() || undefined,
      domain: 'todo',
      limit: ctx.limit,
    });
    const items = res.entities.map((e) => ({
      value: e.entityId,
      label: e.friendlyName,
      subtitle: e.entityId,
      badge: `${e.state} open`,
      meta: { domain: e.domain },
    }));
    return {
      items,
      ...(!res.connected && items.length === 0
        ? { notice: 'HA offline — type a todo.* entity_id manually.' }
        : {}),
    };
  },

  resolveFieldOption(fieldKey, value, ctx) {
    if (fieldKey !== 'haEntityId' || !ctx.getHaCachedEntity) return null;
    const ent = ctx.getHaCachedEntity(value);
    if (!ent) return null;
    return {
      value: ent.entityId,
      label: ent.friendlyName,
      subtitle: ent.entityId,
      badge: `${ent.state} open`,
      meta: { domain: ent.domain },
    };
  },

  async fetchData(config, ctx) {
    const provider = normalizeTaskProvider(config.provider);

    if (provider === 'caldav') {
      const url = typeof config.caldavUrl === 'string' ? config.caldavUrl.trim() : '';
      const data = await fetchCaldavTasks({
        url,
        username: typeof config.caldavUsername === 'string' ? config.caldavUsername : '',
        password: typeof config.caldavPassword === 'string' ? config.caldavPassword : '',
        timezone: ctx.timezone,
        signal: ctx.signal,
      });
      const openCount = data.items.filter((i) => !i.completed).length;
      return {
        data,
        contentHash: computeTasksContentHash(data),
        summary: `${data.listName}: ${openCount} open`,
      };
    }

    // Home Assistant To-do provider
    const entityId = typeof config.haEntityId === 'string' ? config.haEntityId.trim() : '';
    if (!entityId) {
      throw new Error(
        'Home Assistant To-do entity is not configured (choose a todo.* entity in Tasks settings or tile Data Override)'
      );
    }
    if (!ctx.getHaTodoItems) {
      throw new Error('Home Assistant To-do provider is unavailable');
    }

    const res = await ctx.getHaTodoItems({ entityId, signal: ctx.signal });
    const data = normalizeHaTodoItems(entityId, res.items, ctx.timezone, res.friendlyName);
    const openCount = data.items.filter((i) => !i.completed).length;
    return {
      data,
      contentHash: computeTasksContentHash(data),
      summary: `${data.listName}: ${openCount} open`,
    };
  },

  tiles: [
    {
      id: 'task-list',
      name: 'Task List',
      description:
        'Rich e-paper checklist with checkboxes, due-date badges, red overdue/today highlights, priority markers, and optional grouping.',
      recommendedDither: 0,
      defaultMinWidth: 110,
      defaultMinHeight: 70,
      configSchema: [
        {
          key: 'title',
          label: 'Custom Header Title (Optional)',
          type: 'string',
          default: '',
          placeholder: 'Defaults to list name',
        },
        {
          key: 'groupBy',
          label: 'Grouping',
          type: 'select',
          default: 'due',
          options: [
            { value: 'due', label: 'Grouped (Overdue / Today / Upcoming / Other)' },
            { value: 'none', label: 'Flat Checklist' },
          ],
        },
        {
          key: 'sortBy',
          label: 'Sort Order',
          type: 'select',
          default: 'due',
          options: [
            { value: 'due', label: 'Due Date (Overdue First)' },
            { value: 'priority', label: 'Priority (High First)' },
            { value: 'source', label: 'Source Order' },
          ],
        },
        {
          key: 'maxItems',
          label: 'Max Tasks',
          type: 'number',
          default: 12,
          min: 1,
          max: 30,
          step: 1,
        },
        {
          key: 'showCompleted',
          label: 'Show Completed Tasks (Struck Through)',
          type: 'boolean',
          default: false,
        },
        {
          key: 'showDueDate',
          label: 'Show Due Date Badges',
          type: 'boolean',
          default: true,
        },
        {
          key: 'showPriority',
          label: 'Show Priority Markers',
          type: 'boolean',
          default: true,
        },
        {
          key: 'showHeader',
          label: 'Show List Header',
          type: 'boolean',
          default: true,
        },
        {
          key: 'showCount',
          label: 'Show Open Count Badge',
          type: 'boolean',
          default: true,
        },
        {
          key: 'livePush',
          label: 'HA Live Auto-Push on Open Count Change',
          type: 'boolean',
          default: false,
          help: 'For HA To-do lists: pushes updates when items are added/completed/removed (in-place title/due edits refresh on schedule).',
        },
        {
          key: 'locale',
          label: 'Language',
          type: 'select',
          default: 'en',
          options: [
            { value: 'en', label: 'English' },
            { value: 'zh-CN', label: '中文 (简体)' },
            { value: 'de', label: 'Deutsch' },
          ],
        },
        {
          key: 'headerFont',
          label: 'List Header Font',
          type: 'font',
          default: TASKS_DEFAULT_FONTS.headerFont,
        },
        {
          key: 'sectionFont',
          label: 'Section Header Font',
          type: 'font',
          default: TASKS_DEFAULT_FONTS.sectionFont,
        },
        {
          key: 'itemFont',
          label: 'Task Item Font',
          type: 'font',
          default: TASKS_DEFAULT_FONTS.itemFont,
        },
        {
          key: 'metaFont',
          label: 'Due Date & Meta Font',
          type: 'font',
          default: TASKS_DEFAULT_FONTS.metaFont,
        },
      ],

      computeContentHash(data, config, ctx) {
        const today = resolveTasksTodayDate(data, ctx);
        const dataHash = computeTasksContentHash(
          data ?? { provider: 'ha-todo', listName: '', items: [] }
        );
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              today: today.isoDate,
              dataHash,
              title: String(config.title ?? ''),
              groupBy: normalizeGroupBy(config.groupBy),
              sortBy: normalizeSortBy(config.sortBy),
              maxItems: Number(config.maxItems ?? 12),
              showCompleted: Boolean(config.showCompleted),
              showDueDate: config.showDueDate !== false,
              showPriority: config.showPriority !== false,
              showHeader: config.showHeader !== false,
              showCount: config.showCount !== false,
              locale: normalizeTasksLocale(config.locale),
              headerFont: normalizeFontConfig(config.headerFont, TASKS_DEFAULT_FONTS.headerFont),
              sectionFont: normalizeFontConfig(config.sectionFont, TASKS_DEFAULT_FONTS.sectionFont),
              itemFont: normalizeFontConfig(config.itemFont, TASKS_DEFAULT_FONTS.itemFont),
              metaFont: normalizeFontConfig(config.metaFont, TASKS_DEFAULT_FONTS.metaFont),
            })
          )
          .digest('hex')
          .slice(0, 20);
      },

      render(data, rect, config, ctx) {
        const out = renderTaskListTile(data, rect, config, ctx);
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
  ],
};

export default tasksPlugin;
