import crypto from 'node:crypto';
import { normalizeFontConfig } from '../../../shared/fonts.js';
import type { EpaperPlugin } from '../sdk.js';
import {
  COUNTDOWN_DEFAULT_FONTS,
  normalizeCountdownLocale,
  normalizeCountdownValign,
  normalizeImminentDays,
  normalizeLayoutType,
  normalizePastMode,
  normalizeUnitPlacement,
  renderCountdownCardTile,
  resolveCountdownRefIsoDate,
  type CountdownData,
} from './render.js';

const countdownPlugin: EpaperPlugin<Record<string, unknown>, CountdownData> = {
  id: 'countdown',
  name: 'Countdown Days',
  version: '1.1.0',
  description: 'Displays days remaining until (or elapsed since) a configured target date using live calendar time.',
  globalConfigSchema: [],
  dataConfigSchema: [],
  // Countdown always computes against live calendar date (never mocked)
  allowCustomMocks: false,
  mockScenarios: [],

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
      name: 'Countdown',
      description: 'Displays days until a target date as a Card or single-line Simple Text.',
      recommendedDither: 0,
      defaultMinWidth: 90,
      defaultMinHeight: 24,
      configSchema: [
        {
          key: 'layoutType',
          label: 'Layout Type',
          type: 'select',
          default: 'card',
          options: [
            { value: 'card', label: 'Card Layout (Hero / Compact / Strip)' },
            { value: 'simple-text', label: 'Simple Text (1-Line Prefix + Number + Suffix)' },
          ],
        },
        {
          key: 'targetDate',
          label: 'Target Date',
          type: 'date',
          default: '2027-01-01',
          required: true,
          help: 'Calendar date in YYYY-MM-DD format.',
        },
        // ── Card Layout Options ──
        {
          key: 'title',
          label: 'Event Title',
          type: 'string',
          default: 'New Year',
          placeholder: 'e.g. Vacation, Exam, Anniversary',
          visibleWhen: { key: 'layoutType', values: ['card'] },
        },
        {
          key: 'showSeparator',
          label: 'Show Title Separator Line',
          type: 'boolean',
          default: true,
          visibleWhen: { key: 'layoutType', values: ['card'] },
        },
        {
          key: 'showUnit',
          label: 'Show Unit Label',
          type: 'boolean',
          default: true,
          visibleWhen: { key: 'layoutType', values: ['card'] },
        },
        {
          key: 'unitPlacement',
          label: 'Unit Label Placement',
          type: 'select',
          default: 'below',
          options: [
            { value: 'below', label: 'Below Countdown Number' },
            { value: 'inline', label: 'Same Line as Countdown Number' },
          ],
          visibleWhen: { key: 'layoutType', values: ['card'] },
        },
        {
          key: 'customUnitText',
          label: 'Custom Unit Label (Optional)',
          type: 'string',
          default: '',
          placeholder: 'Leave blank for auto (e.g. DAYS LEFT / 天)',
          help: 'Overrides the default unit label text.',
          visibleWhen: { key: 'layoutType', values: ['card'] },
        },
        {
          key: 'showTargetDate',
          label: 'Show Target Date Subtitle',
          type: 'boolean',
          default: true,
          visibleWhen: { key: 'layoutType', values: ['card'] },
        },
        // ── Simple Text Layout Options ──
        {
          key: 'prefixText',
          label: 'Prefix Text',
          type: 'string',
          default: 'In ',
          placeholder: 'e.g. Only ',
          help: 'Trailing spaces are preserved before the countdown number.',
          visibleWhen: { key: 'layoutType', values: ['simple-text'] },
        },
        {
          key: 'suffixText',
          label: 'Suffix Text',
          type: 'string',
          default: ' days',
          placeholder: 'e.g.  days left',
          help: 'Leading spaces are preserved after the countdown number.',
          visibleWhen: { key: 'layoutType', values: ['simple-text'] },
        },
        {
          key: 'valign',
          label: 'Vertical Align',
          type: 'select',
          default: 'middle',
          options: [
            { value: 'top', label: 'Top' },
            { value: 'middle', label: 'Middle' },
            { value: 'bottom', label: 'Bottom' },
          ],
          visibleWhen: { key: 'layoutType', values: ['simple-text'] },
        },
        // ── Shared Countdown Behavior ──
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
        // ── Typography ──
        {
          key: 'titleFont',
          label: 'Event Title Font',
          type: 'font',
          default: COUNTDOWN_DEFAULT_FONTS.titleFont,
          visibleWhen: { key: 'layoutType', values: ['card'] },
        },
        {
          key: 'prefixFont',
          label: 'Prefix Font & Color',
          type: 'font',
          default: COUNTDOWN_DEFAULT_FONTS.prefixFont,
          visibleWhen: { key: 'layoutType', values: ['simple-text'] },
        },
        {
          key: 'numberFont',
          label: 'Countdown Number Font & Color',
          type: 'font',
          default: COUNTDOWN_DEFAULT_FONTS.numberFont,
        },
        {
          key: 'suffixFont',
          label: 'Suffix Font & Color',
          type: 'font',
          default: COUNTDOWN_DEFAULT_FONTS.suffixFont,
          visibleWhen: { key: 'layoutType', values: ['simple-text'] },
        },
        {
          key: 'metaFont',
          label: 'Subtitle & Unit Font',
          type: 'font',
          default: COUNTDOWN_DEFAULT_FONTS.metaFont,
          visibleWhen: { key: 'layoutType', values: ['card'] },
        },
      ],

      computeContentHash(data, config, ctx) {
        const refIsoDate = resolveCountdownRefIsoDate(data, ctx);
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              refIsoDate,
              layoutType: normalizeLayoutType(config.layoutType),
              title: String(config.title ?? ''),
              targetDate: String(config.targetDate ?? ''),
              showSeparator: config.showSeparator !== false,
              unitPlacement: normalizeUnitPlacement(config.unitPlacement),
              customUnitText: String(config.customUnitText ?? ''),
              prefixText: String(config.prefixText ?? ''),
              suffixText: String(config.suffixText ?? ''),
              valign: normalizeCountdownValign(config.valign),
              pastMode: normalizePastMode(config.pastMode),
              highlightImminent: config.highlightImminent !== false,
              imminentDays: normalizeImminentDays(config.imminentDays ?? 3),
              showUnit: config.showUnit !== false,
              showTargetDate: config.showTargetDate !== false,
              locale: normalizeCountdownLocale(config.locale),
              titleFont: normalizeFontConfig(config.titleFont, COUNTDOWN_DEFAULT_FONTS.titleFont),
              prefixFont: normalizeFontConfig(config.prefixFont, COUNTDOWN_DEFAULT_FONTS.prefixFont),
              numberFont: normalizeFontConfig(config.numberFont, COUNTDOWN_DEFAULT_FONTS.numberFont),
              suffixFont: normalizeFontConfig(config.suffixFont, COUNTDOWN_DEFAULT_FONTS.suffixFont),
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
