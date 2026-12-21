import { DEFAULT_OJP_API_URL } from '../../config.js';
import type { EpaperPlugin } from '../sdk.js';
import {
  DEFAULT_PRIORITY_RULES,
  computeStationboardContentHash,
  fetchStationDepartures,
  normalizeStationboardPayload,
  searchOjpStations,
  type SwissStationboardConfig,
  type SwissStationboardData,
} from './api.js';
import { SWISS_STATIONBOARD_MOCK_SCENARIOS } from './mocks.js';
import {
  STATIONBOARD_DEFAULT_FONTS,
  renderDeparturesListTile,
  renderNextDepartureTile,
} from './tiles.js';

const LOCALE_FIELD = {
  key: 'locale',
  label: 'Display Language',
  type: 'select' as const,
  default: 'en',
  options: [
    { value: 'en', label: 'English' },
    { value: 'de', label: 'Deutsch' },
    { value: 'zh-CN', label: '中文 (简体)' },
  ],
};

const swissStationboardPlugin: EpaperPlugin<SwissStationboardConfig, SwissStationboardData> = {
  id: 'swiss-stationboard',
  name: 'Swiss Stationboard (SBB)',
  version: '2.1.0',
  description:
    'Live Swiss public transport departure data providing modular departure list and next-train focus tiles.',
  globalConfigSchema: [
    {
      key: 'apiKey',
      label: 'OJP 2.0 API Key',
      type: 'string',
      secret: true,
      default: '',
      placeholder: 'Paste your opentransportdata.swiss API token',
      help: 'Free API key from https://opentransportdata.swiss (API Manager → OJP 2.0). Falls back to OPEN_TRANSPORT_API_KEY env var if blank.',
    },
    {
      key: 'apiUrl',
      label: 'OJP 2.0 Endpoint URL',
      type: 'string',
      default: DEFAULT_OJP_API_URL,
      placeholder: 'https://api.opentransportdata.swiss/ojp20',
      help: 'Official Open Transport Data Switzerland OJP 2.0 endpoint.',
    },
    {
      key: 'stationId',
      label: 'Default Station ID / SLOID',
      type: 'string',
      default: '8503000',
      placeholder: '8503000',
      help: 'Default Swiss DIDOK / SLOID station ID (e.g. 8503000 for Zürich HB, 8507000 for Bern).',
      required: true,
      lookup: {
        searchPlaceholder: 'Search SBB station (e.g. Zürich HB, Bern)…',
        minQueryLength: 2,
        entityLabel: 'station',
        contextKeys: ['apiKey', 'apiUrl'],
        recordRecents: true,
      },
    },
    {
      key: 'priorityRules',
      label: 'Default Priority Train Rules',
      type: 'string',
      default: DEFAULT_PRIORITY_RULES,
      placeholder: DEFAULT_PRIORITY_RULES,
      help: 'Comma-separated LINE or LINE>Dest1|Dest2 rules inherited by tiles unless overridden.',
    },
  ],
  dataConfigSchema: [
    {
      key: 'stationId',
      label: 'Station ID Override (Optional)',
      type: 'string',
      default: '',
      placeholder: 'Inherit global station ID',
      help: 'Leave blank to use the global Station ID.',
      lookup: {
        searchPlaceholder: 'Search SBB station…',
        minQueryLength: 2,
        entityLabel: 'station',
        recordRecents: true,
      },
    },
    {
      key: 'priorityRules',
      label: 'Priority Rules Override (Optional)',
      type: 'string',
      default: '',
      placeholder: 'Inherit global rules',
      help: 'Leave blank to use the global Priority Rules.',
    },
    {
      key: 'timeWindowMinutes',
      label: 'Upcoming Window (minutes)',
      type: 'number',
      default: 90,
      min: 15,
      max: 240,
      step: 5,
      help: 'Lookahead window for secondary departures.',
    },
  ],
  mockScenarios: SWISS_STATIONBOARD_MOCK_SCENARIOS,

  async searchFieldOptions(fieldKey, query, ctx) {
    if (fieldKey !== 'stationId') return [];
    return searchOjpStations(
      query,
      ctx.config as Partial<SwissStationboardConfig>,
      ctx.limit,
      ctx.signal
    );
  },

  async fetchData(config, ctx) {
    const raw = await fetchStationDepartures(config, ctx.signal);
    const now = new Date();
    const data = normalizeStationboardPayload(raw, config, now, ctx.timezone);
    const contentHash = computeStationboardContentHash(data);
    const top = data.priorityDepartures[0] ?? data.allDepartures[0];
    const summary = top
      ? `${data.stationName}: next ${top.line} → ${top.destination} @ ${top.plannedTime}${top.delayText ? ` (${top.delayText})` : ''}`
      : `${data.stationName}: 0 departures`;
    return { data, contentHash, summary };
  },

  tiles: [
    {
      id: 'departures-list',
      name: 'Departures List',
      description: 'Scroll-free list of priority and/or upcoming train departures with delay highlights.',
      recommendedDither: 0,
      defaultMinWidth: 140,
      defaultMinHeight: 70,
      configSchema: [
        {
          key: 'filterMode',
          label: 'Departures Filter',
          type: 'select',
          default: 'all',
          options: [
            { value: 'all', label: 'All (Priority Pinned + Upcoming)' },
            { value: 'priority', label: 'Priority Rules Only' },
            { value: 'other', label: 'Non-Priority Upcoming Only' },
          ],
        },
        {
          key: 'maxRows',
          label: 'Max Rows',
          type: 'number',
          default: 6,
          min: 1,
          max: 20,
          step: 1,
        },
        { key: 'headerFont', label: 'Station Header Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.headerFont },
        { key: 'lineFont', label: 'Line Badge Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.lineFont },
        { key: 'timeFont', label: 'Time Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.timeFont },
        { key: 'delayFont', label: 'Delay Text Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.delayFont },
        { key: 'destinationFont', label: 'Destination Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.destinationFont },
        { key: 'platformFont', label: 'Platform Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.platformFont },
        { key: 'showHeader', label: 'Show Station Name Header', type: 'boolean', default: true },
        { key: 'showPlatform', label: 'Show Platform Number', type: 'boolean', default: true },
        {
          key: 'delayRowRedMinutes',
          label: 'Full-Row Red Delay Threshold (min)',
          type: 'number',
          default: 3,
          min: 1,
          max: 30,
          step: 1,
        },
        LOCALE_FIELD,
      ],
      render(data, rect, config) {
        const out = renderDeparturesListTile(data, rect, config);
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
    {
      id: 'next-departure',
      name: 'Next Departure Focus Card',
      description: 'Compact spotlight card highlighting the next 1 or 2 priority departures.',
      recommendedDither: 0,
      defaultMinWidth: 110,
      defaultMinHeight: 54,
      configSchema: [
        {
          key: 'filterMode',
          label: 'Train Selection',
          type: 'select',
          default: 'priority',
          options: [
            { value: 'priority', label: 'Priority Rules First' },
            { value: 'all', label: 'Next Chronological Train' },
          ],
        },
        {
          key: 'count',
          label: 'Departures to Show',
          type: 'select',
          default: '1',
          options: [
            { value: '1', label: 'Next 1 Train' },
            { value: '2', label: 'Next 2 Trains' },
          ],
        },
        { key: 'headerFont', label: 'Station Header Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.headerFont },
        { key: 'lineFont', label: 'Line Badge Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.lineFont },
        { key: 'timeFont', label: 'Time Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.nextTimeFont },
        { key: 'delayFont', label: 'Delay Text Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.delayFont },
        { key: 'destinationFont', label: 'Destination Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.destinationFont },
        { key: 'platformFont', label: 'Platform Font', type: 'font', default: STATIONBOARD_DEFAULT_FONTS.platformFont },
        { key: 'showHeader', label: 'Show Station Name Header', type: 'boolean', default: true },
        { key: 'showPlatform', label: 'Show Platform Number', type: 'boolean', default: true },
        {
          key: 'delayRowRedMinutes',
          label: 'Full-Row Red Delay Threshold (min)',
          type: 'number',
          default: 3,
          min: 1,
          max: 30,
          step: 1,
        },
        LOCALE_FIELD,
      ],
      render(data, rect, config) {
        const out = renderNextDepartureTile(data, rect, config);
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
  ],
};

export default swissStationboardPlugin;
