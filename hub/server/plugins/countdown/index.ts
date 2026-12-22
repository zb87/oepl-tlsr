import crypto from 'node:crypto';
import { normalizeFontConfig } from '../../../shared/fonts.js';
import type { EpaperPlugin } from '../sdk.js';
import {
  COUNTDOWN_DEFAULT_FONTS,
  normalizeCountdownLocale,
  normalizeImminentDays,
  normalizePastMode,
  renderCountdownCardTile,
  resolveCountdownRefIsoDate,
  type CountdownData,
} from './render.js';

const countdownPlugin: EpaperPlugin<Record<string, unknown>, CountdownData> = {
  id: 'countdown',
  name: 'Countdown Days',
  version: '1.0.0',
  description: 'Displays days remaining until (or elapsed since) a configured target date.',
  globalConfigSchema: [],
  dataConfigSchema: [],

  mockScenarios: [
    {
      id: 'upcoming-12d',
      label: '12 Days Left',
      getData() {
        return {
          data: { nowIso: '2026-12-20T08:00:00.000Z', isMock: true, mockDeltaDays: 12 },
          contentHash: 'countdown-mock-12d',
          summary: 'Mock: 12 days left',
        };
      },
    },
    {
      id: 'imminent-2d',
      label: '2 Days Left (Imminent)',
      getData() {
        return {
          data: { nowIso: '2026-12-30T08:00:00.000Z', isMock: true, mockDeltaDays: 2 },
          contentHash: 'countdown-mock-2d',
          summary: 'Mock: 2 days left (imminent)',
        };
      },
    },
    {
      id: 'd-day',
      label: 'Today (D-Day)',
      getData() {
        return {
          data: { nowIso: '2027-01-01T08:00:00.000Z', isMock: true, mockDeltaDays: 0 },
          contentHash: 'countdown-mock-0d',
          summary: 'Mock: D-Day (Today)',
        };
      },
    },
    {
      id: 'past-3d',
      label: '3 Days Ago (Passed)',
      getData() {
        return {
          data: { nowIso: '2027-01-04T08:00:00.000Z', isMock: true, mockDeltaDays: -3 },
          contentHash: 'countdown-mock-past-3d',
          summary: 'Mock: 3 days ago',
        };
      },
    },
  ],

  prepareMockSnapshot(data, ctx) {
    return {
      nowIso: data?.nowIso || ctx.now.toISOString(),
      isMock: true,
    };
  },

  async fetchData() {
    return {
      data: { nowIso: new Date().toISOString() },
      contentHash: 'countdown-clock',
      summary: 'Countdown',
    };
  },

  tiles: [
    {
      id: 'countdown-card',
      name: 'Countdown Card',
      description: 'Adaptive hero/compact/strip countdown showing days until a configured target date.',
      recommendedDither: 0,
      defaultMinWidth: 90,
      defaultMinHeight: 36,
      configSchema: [
        {
          key: 'title',
          label: 'Event Title',
          type: 'string',
          default: 'New Year',
          placeholder: 'e.g. Vacation, Exam, Anniversary',
        },
        {
          key: 'targetDate',
          label: 'Target Date',
          type: 'date',
          default: '2027-01-01',
          required: true,
          help: 'Calendar date in YYYY-MM-DD format.',
        },
        {
          key: 'pastMode',
          label: 'Past Date Behavior',
          type: 'select',
          default: 'count_up',
          options: [
            { value: 'count_up', label: 'Count Up (+3 / Days Ago)' },
            { value: 'clamp_zero', label: 'Stop at 0' },
            { value: 'done_label', label: 'Show Passed Label' },
          ],
        },
        {
          key: 'highlightImminent',
          label: 'Highlight D-Day & Imminent Days',
          type: 'boolean',
          default: true,
          help: 'Uses red highlight (BWR) or inverted pill (BW) when within the imminent threshold.',
        },
        {
          key: 'imminentDays',
          label: 'Imminent Threshold (days)',
          type: 'number',
          default: 3,
          min: 0,
          max: 30,
          step: 1,
          help: '0 highlights D-Day only; e.g. 3 highlights 0–3 days remaining.',
        },
        {
          key: 'showUnit',
          label: 'Show Unit Label',
          type: 'boolean',
          default: true,
        },
        {
          key: 'showTargetDate',
          label: 'Show Target Date Subtitle',
          type: 'boolean',
          default: true,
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
          key: 'titleFont',
          label: 'Event Title Font',
          type: 'font',
          default: COUNTDOWN_DEFAULT_FONTS.titleFont,
        },
        {
          key: 'numberFont',
          label: 'Countdown Number Font',
          type: 'font',
          default: COUNTDOWN_DEFAULT_FONTS.numberFont,
        },
        {
          key: 'metaFont',
          label: 'Subtitle & Unit Font',
          type: 'font',
          default: COUNTDOWN_DEFAULT_FONTS.metaFont,
        },
      ],

      computeContentHash(data, config, ctx) {
        const refIsoDate = resolveCountdownRefIsoDate(data, ctx);
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              refIsoDate,
              title: String(config.title ?? ''),
              targetDate: String(config.targetDate ?? ''),
              pastMode: normalizePastMode(config.pastMode),
              highlightImminent: config.highlightImminent !== false,
              imminentDays: normalizeImminentDays(config.imminentDays ?? 3),
              showUnit: config.showUnit !== false,
              showTargetDate: config.showTargetDate !== false,
              locale: normalizeCountdownLocale(config.locale),
              titleFont: normalizeFontConfig(config.titleFont, COUNTDOWN_DEFAULT_FONTS.titleFont),
              numberFont: normalizeFontConfig(config.numberFont, COUNTDOWN_DEFAULT_FONTS.numberFont),
              metaFont: normalizeFontConfig(config.metaFont, COUNTDOWN_DEFAULT_FONTS.metaFont),
            })
          )
          .digest('hex')
          .slice(0, 16);
      },

      render(data, rect, config, ctx) {
        const out = renderCountdownCardTile(data, rect, config, ctx);
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
  ],
};

export default countdownPlugin;
