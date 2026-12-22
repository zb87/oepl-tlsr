import crypto from 'node:crypto';
import { DEFAULT_HA_TOKEN, DEFAULT_HA_URL } from '../../config.js';
import { fetchHaStates } from '../../ha/client.js';
import type { HaEntityState } from '../../ha/types.js';
import type { EpaperPlugin } from '../sdk.js';
import { HA_MOCK_SCENARIOS, buildHaMockEntities } from './mocks.js';
import {
  HA_DEFAULT_FONTS,
  formatEntityNumeric,
  isBinaryEntityActive,
  isThresholdBreached,
  normalizeHaSensorListRows,
  renderBinaryStatusTile,
  renderSensorListTile,
  renderSensorMetricTile,
  type HomeAssistantData,
} from './tiles.js';

function hashObject(obj: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 24);
}

const homeAssistantPlugin: EpaperPlugin<Record<string, unknown>, HomeAssistantData> = {
  id: 'home-assistant',
  name: 'Home Assistant',
  version: '1.0.0',
  description:
    'Live Home Assistant sensors & binary states via WebSocket with debounced auto-push and Trigger rules.',
  globalConfigSchema: [
    {
      key: 'baseUrl',
      label: 'Home Assistant Base URL',
      type: 'string',
      default: DEFAULT_HA_URL,
      placeholder: 'http://homeassistant.local:8123',
      help: 'URL of your Home Assistant instance (falls back to HA_URL env var).',
    },
    {
      key: 'accessToken',
      label: 'Long-Lived Access Token',
      type: 'string',
      secret: true,
      default: '',
      placeholder: 'Paste your HA Long-Lived Access Token',
      help: 'Create in Home Assistant → Profile → Security → Long-lived access tokens (falls back to HA_TOKEN env var).',
    },
    {
      key: 'defaultLiveCooldownSec',
      label: 'Default Live Push Cooldown (s)',
      type: 'number',
      default: 60,
      min: 5,
      max: 3600,
      step: 5,
      help: 'Minimum seconds between automatic e-paper refreshes triggered by Home Assistant state changes.',
    },
  ],
  dataConfigSchema: [],
  mockScenarios: HA_MOCK_SCENARIOS.map((s) => ({
    id: s.id,
    label: s.label,
    getData() {
      const entities = buildHaMockEntities(s.id);
      return {
        data: { entities, isMock: true },
        contentHash: hashObject({ mock: s.id }),
        summary: `HA mock: ${s.label}`,
      };
    },
  })),

  prepareMockSnapshot(data) {
    const SAFE_ATTR_KEYS = new Set([
      'friendly_name',
      'unit_of_measurement',
      'device_class',
      'state_class',
      'icon',
      'attribution',
    ]);
    const sanitized: Record<string, HaEntityState> = {};
    const rawEntities = data?.entities && typeof data.entities === 'object' ? data.entities : {};
    for (const [id, ent] of Object.entries(rawEntities)) {
      if (!ent || typeof ent !== 'object') continue;
      const attrs: Record<string, unknown> = {};
      if (ent.attributes && typeof ent.attributes === 'object') {
        for (const [k, v] of Object.entries(ent.attributes)) {
          if (!SAFE_ATTR_KEYS.has(k)) continue;
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
            attrs[k] = v;
          }
        }
      }
      sanitized[id] = {
        entity_id: ent.entity_id || id,
        state: String(ent.state ?? ''),
        attributes: attrs,
        ...(ent.last_changed ? { last_changed: ent.last_changed } : {}),
        ...(ent.last_updated ? { last_updated: ent.last_updated } : {}),
      };
    }
    return { entities: sanitized, isMock: true };
  },

  async mergeLiveFallbackForMock(mockData, config, ctx) {
    if (!ctx.getHaStates) return mockData;
    const baseUrl =
      typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : undefined;
    const accessToken =
      typeof config.accessToken === 'string' && config.accessToken.trim()
        ? config.accessToken.trim()
        : undefined;
    try {
      const liveEntities = (await ctx.getHaStates({
        baseUrl,
        accessToken,
        signal: ctx.signal,
      })) as Record<string, HaEntityState>;
      return {
        ...mockData,
        entities: {
          ...liveEntities,
          ...(mockData?.entities ?? {}),
        },
      };
    } catch {
      // HA unconfigured or unreachable — keep mock entities as-is
      return mockData;
    }
  },

  async fetchData(config, ctx) {
    const baseUrl = typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : DEFAULT_HA_URL;
    const accessToken =
      typeof config.accessToken === 'string' && config.accessToken.trim() ? config.accessToken.trim() : DEFAULT_HA_TOKEN;

    let entities: Record<string, HaEntityState>;
    if (ctx.getHaStates) {
      entities = (await ctx.getHaStates({ baseUrl, accessToken, signal: ctx.signal })) as Record<string, HaEntityState>;
    } else {
      const map = await fetchHaStates(baseUrl, accessToken, { signal: ctx.signal });
      entities = Object.fromEntries(map.entries());
    }

    return {
      data: { entities },
      contentHash: `ha-count:${Object.keys(entities).length}`,
      summary: `HA: ${Object.keys(entities).length} entities`,
    };
  },

  async searchFieldOptions(fieldKey, query, ctx) {
    if (fieldKey !== 'entityId') return { items: [] };
    if (!ctx.searchHaEntities) {
      return { items: [], notice: 'Home Assistant service unavailable.' };
    }
    const rawDomains = ctx.params?.domains;
    const domain = Array.isArray(rawDomains)
      ? rawDomains.map((d) => String(d).trim()).filter(Boolean).join(',')
      : typeof rawDomains === 'string'
        ? rawDomains.trim()
        : undefined;
    const res = await ctx.searchHaEntities({
      q: query.trim() || undefined,
      domain: domain || undefined,
      limit: ctx.limit,
    });
    const items = res.entities.map((e) => ({
      value: e.entityId,
      label: e.friendlyName,
      subtitle: e.entityId,
      badge: e.unitOfMeasurement ? `${e.state} ${e.unitOfMeasurement}` : e.state,
      meta: { domain: e.domain },
    }));
    return {
      items,
      ...( !res.connected && items.length === 0
        ? { notice: 'HA offline — type an entity_id manually.' }
        : {}),
    };
  },

  resolveFieldOption(fieldKey, value, ctx) {
    if (fieldKey !== 'entityId' || !ctx.getHaCachedEntity) return null;
    const ent = ctx.getHaCachedEntity(value);
    if (!ent) return null;
    return {
      value: ent.entityId,
      label: ent.friendlyName,
      subtitle: ent.entityId,
      badge: ent.unitOfMeasurement ? `${ent.state} ${ent.unitOfMeasurement}` : ent.state,
      meta: { domain: ent.domain },
    };
  },

  tiles: [
    {
      id: 'sensor-metric',
      name: 'HA Sensor Metric',
      description: 'Single Home Assistant sensor with hero value, unit, and optional alert thresholds.',
      recommendedDither: 0,
      defaultMinWidth: 100,
      defaultMinHeight: 60,
      configSchema: [
        {
          key: 'entityId',
          label: 'Entity ID',
          type: 'string',
          default: 'sensor.living_room_temperature',
          placeholder: 'sensor.living_room_temperature',
          required: true,
          lookup: {
            searchPlaceholder: 'Search Home Assistant entity…',
            minQueryLength: 0,
            entityLabel: 'entity',
            limit: 30,
            recordRecents: true,
            allowAnyManualInput: true,
          },
        },
        {
          key: 'label',
          label: 'Custom Label (Optional)',
          type: 'string',
          default: '',
          placeholder: 'Defaults to friendly_name',
        },
        {
          key: 'unit',
          label: 'Unit Override (Optional)',
          type: 'string',
          default: '',
          placeholder: 'Defaults to unit_of_measurement',
        },
        {
          key: 'decimals',
          label: 'Decimal Places',
          type: 'select',
          default: 'auto',
          options: [
            { value: 'auto', label: 'Auto (As reported)' },
            { value: '0', label: '0 decimals' },
            { value: '1', label: '1 decimal' },
            { value: '2', label: '2 decimals' },
          ],
        },
        {
          key: 'highThreshold',
          label: 'High Alert Threshold (Optional)',
          type: 'string',
          default: '',
          placeholder: 'e.g. 1000',
          help: 'Highlight in red (BWR) or invert (BW) when value >= threshold.',
        },
        {
          key: 'lowThreshold',
          label: 'Low Alert Threshold (Optional)',
          type: 'string',
          default: '',
          placeholder: 'e.g. 20',
          help: 'Highlight in red (BWR) or invert (BW) when value <= threshold.',
        },
        { key: 'showLabel', label: 'Show Label', type: 'boolean', default: true },
        { key: 'showUnit', label: 'Show Unit', type: 'boolean', default: true },
        {
          key: 'livePush',
          label: 'Live Auto-Push on Change',
          type: 'boolean',
          default: false,
          help: 'Automatically refresh bound tags (respecting cooldown) when the displayed value changes.',
        },
        {
          key: 'livePushThreshold',
          label: 'Live Push Min Change Threshold (Optional)',
          type: 'string',
          default: '',
          placeholder: 'e.g. 0.5 (blank = any displayed change)',
          help: 'Only trigger Live Auto-Push when |new displayed value − current displayed value| is larger than this threshold (alert crossings still push immediately).',
        },
        { key: 'labelFont', label: 'Label Font', type: 'font', default: HA_DEFAULT_FONTS.metricLabel },
        { key: 'valueFont', label: 'Value Font', type: 'font', default: HA_DEFAULT_FONTS.metricValue },
      ],
      computeContentHash(data, cfg) {
        const entityId = typeof cfg.entityId === 'string' ? cfg.entityId.trim() : '';
        const ent = entityId ? data.entities[entityId] : undefined;
        return hashObject({
          tile: 'sensor-metric',
          entityId,
          val: formatEntityNumeric(ent?.state, cfg.decimals),
          unit: (typeof cfg.unit === 'string' && cfg.unit.trim()) || ent?.attributes?.unit_of_measurement || '',
          label: (typeof cfg.label === 'string' && cfg.label.trim()) || ent?.attributes?.friendly_name || '',
          breach: isThresholdBreached(ent?.state, cfg.highThreshold, cfg.lowThreshold),
        });
      },
      render(data, rect, cfg) {
        return { kind: 'svg', ...renderSensorMetricTile(data, rect, cfg), recommendedDither: 0 };
      },
    },
    {
      id: 'sensor-list',
      name: 'HA Sensor List',
      description: 'Compact multi-row table of up to 8 Home Assistant sensors with per-row alert thresholds.',
      recommendedDither: 0,
      defaultMinWidth: 160,
      defaultMinHeight: 90,
      configSchema: [
        {
          key: 'title',
          label: 'Header Title (Optional)',
          type: 'string',
          default: 'Home Sensors',
          placeholder: 'Home Sensors',
        },
        {
          key: 'rows',
          label: 'Sensor Rows (up to 8)',
          type: 'haEntityList',
          maxItems: 8,
          default: [
            { entityId: 'sensor.living_room_temperature', label: 'Living Room', decimals: '1' },
            { entityId: 'sensor.living_room_humidity', label: 'Humidity', decimals: '0' },
            { entityId: 'sensor.office_co2', label: 'Office CO₂', decimals: '0', highThreshold: '1000' },
          ],
        },
        { key: 'showDividers', label: 'Show Row Dividers', type: 'boolean', default: true },
        {
          key: 'livePush',
          label: 'Live Auto-Push on Change',
          type: 'boolean',
          default: false,
          help: 'Automatically refresh bound tags (respecting cooldown) when any listed entity’s displayed value changes.',
        },
        {
          key: 'livePushThreshold',
          label: 'Default Live Push Min Change Threshold (Optional)',
          type: 'string',
          default: '',
          placeholder: 'e.g. 1 (blank = any displayed change)',
          help: 'Default minimum change threshold compared to displayed values for rows without a per-row threshold.',
        },
        { key: 'headerFont', label: 'Header Font', type: 'font', default: HA_DEFAULT_FONTS.listHeader },
        { key: 'labelFont', label: 'Row Label Font', type: 'font', default: HA_DEFAULT_FONTS.listLabel },
        { key: 'valueFont', label: 'Row Value Font', type: 'font', default: HA_DEFAULT_FONTS.listValue },
      ],
      computeContentHash(data, cfg) {
        const rows = normalizeHaSensorListRows(cfg.rows, 8);
        return hashObject({
          tile: 'sensor-list',
          title: typeof cfg.title === 'string' ? cfg.title.trim() : '',
          rows: rows.map((r) => {
            const ent = data.entities[r.entityId];
            return {
              entityId: r.entityId,
              val: formatEntityNumeric(ent?.state, r.decimals),
              unit: r.unit || ent?.attributes?.unit_of_measurement || '',
              label: r.label || ent?.attributes?.friendly_name || r.entityId,
              breach: isThresholdBreached(ent?.state, r.highThreshold, r.lowThreshold),
            };
          }),
        });
      },
      render(data, rect, cfg) {
        return { kind: 'svg', ...renderSensorListTile(data, rect, cfg), recommendedDither: 0 };
      },
    },
    {
      id: 'binary-status',
      name: 'HA Binary / State Badge',
      description: 'Displays on/off, open/closed, or custom state badge with crisp icon and BWR highlight.',
      recommendedDither: 0,
      defaultMinWidth: 90,
      defaultMinHeight: 50,
      configSchema: [
        {
          key: 'entityId',
          label: 'Entity ID',
          type: 'string',
          default: 'binary_sensor.front_door',
          placeholder: 'binary_sensor.front_door',
          required: true,
          lookup: {
            searchPlaceholder: 'Search Home Assistant entity…',
            minQueryLength: 0,
            entityLabel: 'entity',
            limit: 30,
            recordRecents: true,
            allowAnyManualInput: true,
          },
        },
        {
          key: 'label',
          label: 'Custom Label (Optional)',
          type: 'string',
          default: '',
          placeholder: 'Defaults to friendly_name',
        },
        {
          key: 'activeStates',
          label: 'Active States (comma-separated)',
          type: 'string',
          default: 'on,open,home,detected,problem,playing,running,unlocked',
        },
        {
          key: 'activeLabel',
          label: 'Active Text Override (Optional)',
          type: 'string',
          default: 'OPEN',
        },
        {
          key: 'inactiveLabel',
          label: 'Inactive Text Override (Optional)',
          type: 'string',
          default: 'CLOSED',
        },
        {
          key: 'icon',
          label: 'Icon',
          type: 'select',
          default: 'door',
          options: [
            { value: 'dot', label: 'Status Dot' },
            { value: 'door', label: 'Door' },
            { value: 'lock', label: 'Lock' },
            { value: 'home', label: 'Home' },
            { value: 'power', label: 'Power' },
            { value: 'alert', label: 'Alert' },
            { value: 'water', label: 'Water / Leak' },
            { value: 'motion', label: 'Motion / Radar' },
            { value: 'battery', label: 'Battery' },
            { value: 'none', label: 'No Icon' },
          ],
        },
        {
          key: 'highlightMode',
          label: 'Active Highlight Mode',
          type: 'select',
          default: 'badge',
          options: [
            { value: 'badge', label: 'Highlighted State Badge' },
            { value: 'fill', label: 'Full Tile Fill' },
            { value: 'text', label: 'Colored Text Only' },
          ],
        },
        {
          key: 'livePush',
          label: 'Live Auto-Push on Change',
          type: 'boolean',
          default: false,
          help: 'Automatically refresh bound tags (respecting cooldown) when the displayed value changes.',
        },
        {
          key: 'livePushThreshold',
          label: 'Live Push Min Change Threshold (Optional)',
          type: 'string',
          default: '',
          placeholder: 'e.g. 0.5 (blank = any displayed change)',
          help: 'Only trigger Live Auto-Push when |new displayed value − current displayed value| is larger than this threshold (alert crossings still push immediately).',
        },
        { key: 'labelFont', label: 'Label Font', type: 'font', default: HA_DEFAULT_FONTS.badgeLabel },
        { key: 'stateFont', label: 'State Font', type: 'font', default: HA_DEFAULT_FONTS.badgeState },
      ],
      computeContentHash(data, cfg) {
        const entityId = typeof cfg.entityId === 'string' ? cfg.entityId.trim() : '';
        const ent = entityId ? data.entities[entityId] : undefined;
        return hashObject({
          tile: 'binary-status',
          entityId,
          raw: ent?.state ?? '',
          active: isBinaryEntityActive(ent?.state, cfg.activeStates),
          label: (typeof cfg.label === 'string' && cfg.label.trim()) || ent?.attributes?.friendly_name || entityId,
        });
      },
      render(data, rect, cfg) {
        return { kind: 'svg', ...renderBinaryStatusTile(data, rect, cfg), recommendedDither: 0 };
      },
    },
  ],
};

export default homeAssistantPlugin;
