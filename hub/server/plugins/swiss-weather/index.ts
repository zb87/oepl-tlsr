import crypto from 'node:crypto';
import { normalizeFontConfig, normalizeIconSize } from '../../../shared/fonts.js';
import type { EpaperPlugin } from '../sdk.js';
import {
  computeWeatherContentHash,
  fetchSwissWeather,
  normalizeMeteoSwissPayload,
  type SwissWeatherConfig,
  type SwissWeatherData,
} from './api.js';
import { SWISS_WEATHER_MOCK_SCENARIOS } from './mocks.js';
import { resolveCachedSwissPlace, searchSwissPlaces } from './places.js';
import {
  WEATHER_DEFAULT_FONTS,
  renderChart24hTile,
  renderCurrentTodayTile,
  renderUpcomingHorizontalTile,
  renderUpcomingVerticalTile,
} from './tiles.js';

const LOCALE_FIELD = {
  key: 'locale',
  label: 'Display Language',
  type: 'select' as const,
  default: 'zh-CN',
  options: [
    { value: 'zh-CN', label: '中文 (简体)' },
    { value: 'en', label: 'English' },
    { value: 'de', label: 'Deutsch' },
  ],
};

function serializeForecastHashes(data: SwissWeatherData, startIdx: number, count: number): unknown[] {
  return data.forecast.slice(startIdx, startIdx + count).map((d) => ({
    dayDate: d.dayDate,
    iconDay: d.iconDay,
    min: Math.round(d.temperatureMin),
    max: Math.round(d.temperatureMax),
    precip: d.precipitation !== undefined ? Math.round(d.precipitation * 10) / 10 : 0,
  }));
}

const swissWeatherPlugin: EpaperPlugin<SwissWeatherConfig, SwissWeatherData> = {
  id: 'swiss-weather',
  name: 'Swiss Weather (MeteoSwiss)',
  version: '2.1.0',
  description:
    'MeteoSwiss weather data providing modular tiles for current conditions, multi-day forecasts, and 24-hour charts.',
  globalConfigSchema: [
    {
      key: 'postalCode',
      label: 'Default Swiss Postal Code (PLZ)',
      type: 'string',
      default: '800100',
      placeholder: '800100',
      help: 'Default 4–6 digit MeteoSwiss postal code (e.g. 800100 for Zürich) inherited by weather tiles unless overridden.',
      required: true,
      lookup: {
        searchPlaceholder: 'Search Swiss city or PLZ (e.g. Zürich, 8001)…',
        minQueryLength: 1,
        entityLabel: 'place',
        recordRecents: true,
      },
    },
  ],
  dataConfigSchema: [
    {
      key: 'postalCode',
      label: 'Postal Code Override (Optional)',
      type: 'string',
      default: '',
      placeholder: 'Inherit global PLZ',
      help: 'Leave blank to use the global Swiss Weather postal code.',
      lookup: {
        searchPlaceholder: 'Search Swiss city or PLZ…',
        minQueryLength: 1,
        entityLabel: 'place',
        autoFillFieldKey: 'locationLabel',
        recordRecents: true,
      },
    },
  ],
  mockScenarios: SWISS_WEATHER_MOCK_SCENARIOS,

  async searchFieldOptions(fieldKey, query, ctx) {
    if (fieldKey !== 'postalCode') return [];
    return searchSwissPlaces(query, {
      dataDir: ctx.dataDir,
      signal: ctx.signal,
      limit: ctx.limit,
    });
  },

  resolveFieldOption(fieldKey, value, ctx) {
    if (fieldKey !== 'postalCode') return null;
    return resolveCachedSwissPlace(value, ctx.dataDir);
  },

  async fetchData(config, ctx) {
    const raw = await fetchSwissWeather(config, ctx.signal);
    const now = new Date();
    const plz = String(config.postalCode || '800100').trim();
    const data = normalizeMeteoSwissPayload(plz, raw, now);
    const contentHash = computeWeatherContentHash(data, { postalCode: plz }, now, ctx.timezone);
    const today = data.forecast[0];
    const precip = today?.precipitation ?? 0;
    const summary = `${data.postalCode}: ${data.currentWeather.temperature.toFixed(1)}°C${
      today ? ` (${Math.round(today.temperatureMin)}°..${Math.round(today.temperatureMax)}°)` : ''
    }${precip > 0 ? `, ${precip.toFixed(1)}mm` : ''}`;
    return { data, contentHash, summary };
  },

  tiles: [
    {
      id: 'current-today',
      name: 'Current & Today Weather',
      description: 'Displays current temperature, weather icon, today range, precipitation, and alerts.',
      recommendedDither: 0,
      defaultMinWidth: 110,
      defaultMinHeight: 70,
      configSchema: [
        {
          key: 'locationLabel',
          label: 'Location Label (Optional)',
          type: 'string',
          default: '',
          placeholder: 'Zürich',
        },
        LOCALE_FIELD,
        {
          key: 'layoutMode',
          label: 'Layout Mode',
          type: 'select',
          default: 'auto',
          options: [
            { value: 'auto', label: 'Auto (By Aspect Ratio)' },
            { value: 'horizontal', label: 'Horizontal (Side-by-Side)' },
            { value: 'horizontal-stacked', label: 'Horizontal (Stacked Rows)' },
            { value: 'vertical', label: 'Vertical (Stacked)' },
          ],
        },
        { key: 'showIcon', label: 'Show Weather Icon', type: 'boolean', default: true },
        {
          key: 'iconSize',
          label: 'Weather Icon Size',
          type: 'iconSize',
          default: 'auto',
          optimizedSizes: [16, 24, 32, 48, 64],
          presetSizes: [16, 24, 32, 40, 48, 56, 64, 80],
          min: 12,
          max: 112,
        },
        {
          key: 'iconAlign',
          label: 'Weather Icon Alignment',
          type: 'select',
          default: 'left',
          options: [
            { value: 'left', label: 'Left' },
            { value: 'center', label: 'Center' },
            { value: 'right', label: 'Right' },
          ],
        },
        { key: 'locationFont', label: 'Location Header Font', type: 'font', default: WEATHER_DEFAULT_FONTS.currentLocation },
        { key: 'currentTempFont', label: 'Current Temp Font', type: 'font', default: WEATHER_DEFAULT_FONTS.currentTemp },
        { key: 'minMaxFont', label: 'Today Range Font', type: 'font', default: WEATHER_DEFAULT_FONTS.currentMinMax },
        { key: 'rainFont', label: 'Rain Text Font', type: 'font', default: WEATHER_DEFAULT_FONTS.currentRain },
        { key: 'warningFont', label: 'Weather Alert Font', type: 'font', default: WEATHER_DEFAULT_FONTS.currentWarning },
        { key: 'showCurrentTemp', label: 'Show Current Temp', type: 'boolean', default: false },
        { key: 'showMinMax', label: 'Show Today Min/Max', type: 'boolean', default: true },
        { key: 'showPrecipitation', label: 'Show Today Precipitation', type: 'boolean', default: true },
        { key: 'showWarning', label: 'Show Weather Alerts', type: 'boolean', default: true },
      ],
      computeContentHash(data, config) {
        const today = data.forecast[0];
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              postalCode: data.postalCode,
              currTemp: Boolean(config.showCurrentTemp) ? Math.round(data.currentWeather.temperature * 10) / 10 : null,
              currIcon: data.currentWeather.icon,
              today: today
                ? {
                    dayDate: today.dayDate,
                    iconDay: today.iconDay,
                    min: Math.round(today.temperatureMin),
                    max: Math.round(today.temperatureMax),
                    precip: today.precipitation !== undefined ? Math.round(today.precipitation * 10) / 10 : 0,
                  }
                : null,
              warningsCount: config.showWarning !== false ? data.warnings.length : 0,
              locale: config.locale,
              locationLabel: config.locationLabel,
              showCurrentTemp: Boolean(config.showCurrentTemp),
              showMinMax: config.showMinMax !== false,
              showPrecipitation: config.showPrecipitation !== false,
              showWarning: config.showWarning !== false,
              showIcon: config.showIcon !== false,
              layoutMode: String(config.layoutMode ?? 'auto'),
              iconAlign: String(config.iconAlign ?? 'left'),
              iconSize: normalizeIconSize(config.iconSize, 'auto', 12, 112),
              fonts: [
                normalizeFontConfig(config.locationFont, WEATHER_DEFAULT_FONTS.currentLocation),
                normalizeFontConfig(config.currentTempFont, WEATHER_DEFAULT_FONTS.currentTemp),
                normalizeFontConfig(config.minMaxFont, WEATHER_DEFAULT_FONTS.currentMinMax),
                normalizeFontConfig(config.rainFont, WEATHER_DEFAULT_FONTS.currentRain),
                normalizeFontConfig(config.warningFont, WEATHER_DEFAULT_FONTS.currentWarning),
              ],
            })
          )
          .digest('hex')
          .slice(0, 16);
      },
      render(data, rect, config) {
        const out = renderCurrentTodayTile(data, rect, config);
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
    {
      id: 'upcoming-vertical',
      name: 'Upcoming Weather (Vertical Stack)',
      description: 'Aligned 4-column vertical stack of upcoming daily forecasts (Day, Icon, Rain, Temp).',
      recommendedDither: 0,
      defaultMinWidth: 110,
      defaultMinHeight: 72,
      configSchema: [
        {
          key: 'days',
          label: 'Days to Display',
          type: 'number',
          default: 4,
          min: 1,
          max: 6,
          step: 1,
        },
        { key: 'includeToday', label: 'Include Today as First Row', type: 'boolean', default: false },
        LOCALE_FIELD,
        {
          key: 'tempRainLayout',
          label: 'Temp & Rain Layout',
          type: 'select',
          default: 'auto',
          options: [
            { value: 'auto', label: 'Auto (Stack When Narrow)' },
            { value: 'side-by-side', label: 'Side-by-Side (Rain | Temp)' },
            { value: 'stacked', label: 'Stacked (Temp over Rain)' },
          ],
          help: 'Automatically stacks temperature over precipitation when horizontal space is tight, or force a fixed mode.',
        },
        {
          key: 'iconSize',
          label: 'Weather Icon Size',
          type: 'iconSize',
          default: 'auto',
          optimizedSizes: [16, 24, 32],
          presetSizes: [16, 20, 24, 28, 32, 40, 48],
          min: 12,
          max: 64,
        },
        { key: 'dayFont', label: 'Day Text Font', type: 'font', default: WEATHER_DEFAULT_FONTS.upcomingDay },
        { key: 'rainFont', label: 'Rain Text Font', type: 'font', default: WEATHER_DEFAULT_FONTS.upcomingRain },
        { key: 'tempFont', label: 'Temperature Font', type: 'font', default: WEATHER_DEFAULT_FONTS.upcomingTemp },
        { key: 'showPrecipitation', label: 'Show Precipitation (mm)', type: 'boolean', default: true },
        { key: 'showIcon', label: 'Show Weather Icon', type: 'boolean', default: true },
        { key: 'showRowDividers', label: 'Show Dashed Row Dividers', type: 'boolean', default: true },
      ],
      computeContentHash(data, config) {
        const startIdx = Boolean(config.includeToday) ? 0 : 1;
        const reqDays = Math.max(1, Math.min(6, Math.round(Number(config.days ?? 4))));
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              postalCode: data.postalCode,
              forecast: serializeForecastHashes(data, startIdx, reqDays),
              days: reqDays,
              includeToday: Boolean(config.includeToday),
              locale: config.locale,
              tempRainLayout:
                config.tempRainLayout === 'stacked' || config.tempRainLayout === 'side-by-side'
                  ? config.tempRainLayout
                  : 'auto',
              showPrecipitation: config.showPrecipitation !== false,
              showIcon: config.showIcon !== false,
              showRowDividers: config.showRowDividers !== false,
              iconSize: normalizeIconSize(config.iconSize, 'auto', 12, 64),
              fonts: [
                normalizeFontConfig(config.dayFont, WEATHER_DEFAULT_FONTS.upcomingDay),
                normalizeFontConfig(config.rainFont, WEATHER_DEFAULT_FONTS.upcomingRain),
                normalizeFontConfig(config.tempFont, WEATHER_DEFAULT_FONTS.upcomingTemp),
              ],
            })
          )
          .digest('hex')
          .slice(0, 16);
      },
      render(data, rect, config) {
        const out = renderUpcomingVerticalTile(data, rect, config);
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
    {
      id: 'upcoming-horizontal',
      name: 'Upcoming Weather (Horizontal Row)',
      description: 'Horizontal columns of upcoming daily forecasts suited for wide strips.',
      recommendedDither: 0,
      defaultMinWidth: 160,
      defaultMinHeight: 64,
      configSchema: [
        {
          key: 'days',
          label: 'Days to Display',
          type: 'number',
          default: 5,
          min: 2,
          max: 6,
          step: 1,
        },
        { key: 'includeToday', label: 'Include Today as First Column', type: 'boolean', default: false },
        LOCALE_FIELD,
        {
          key: 'iconSize',
          label: 'Weather Icon Size',
          type: 'iconSize',
          default: 'auto',
          optimizedSizes: [16, 24, 32],
          presetSizes: [16, 20, 24, 28, 32, 40, 48],
          min: 12,
          max: 64,
        },
        { key: 'dayFont', label: 'Day Text Font', type: 'font', default: WEATHER_DEFAULT_FONTS.horizDay },
        { key: 'tempFont', label: 'Temperature Font', type: 'font', default: WEATHER_DEFAULT_FONTS.horizTemp },
        { key: 'rainFont', label: 'Rain Text Font', type: 'font', default: WEATHER_DEFAULT_FONTS.horizRain },
        { key: 'showPrecipitation', label: 'Show Precipitation (mm)', type: 'boolean', default: true },
        { key: 'showColumnDividers', label: 'Show Column Dividers', type: 'boolean', default: true },
      ],
      computeContentHash(data, config) {
        const startIdx = Boolean(config.includeToday) ? 0 : 1;
        const reqDays = Math.max(2, Math.min(6, Math.round(Number(config.days ?? 5))));
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              postalCode: data.postalCode,
              forecast: serializeForecastHashes(data, startIdx, reqDays),
              days: reqDays,
              includeToday: Boolean(config.includeToday),
              locale: config.locale,
              showPrecipitation: config.showPrecipitation !== false,
              showColumnDividers: config.showColumnDividers !== false,
              iconSize: normalizeIconSize(config.iconSize, 'auto', 12, 64),
              fonts: [
                normalizeFontConfig(config.dayFont, WEATHER_DEFAULT_FONTS.horizDay),
                normalizeFontConfig(config.tempFont, WEATHER_DEFAULT_FONTS.horizTemp),
                normalizeFontConfig(config.rainFont, WEATHER_DEFAULT_FONTS.horizRain),
              ],
            })
          )
          .digest('hex')
          .slice(0, 16);
      },
      render(data, rect, config) {
        const out = renderUpcomingHorizontalTile(data, rect, config);
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
    {
      id: 'chart-24h',
      name: '24-Hour Temperature & Rain Chart',
      description: '24-hour temperature spline with precipitation bars and 3-hour sky icons.',
      recommendedDither: 0,
      defaultMinWidth: 160,
      defaultMinHeight: 72,
      configSchema: [
        { key: 'showIconsRow', label: 'Show 3h Weather Icons', type: 'boolean', default: true },
        { key: 'showPrecipBars', label: 'Show Precipitation Bars', type: 'boolean', default: true },
        { key: 'showRightPrecipAxis', label: 'Show Right Rain Axis', type: 'boolean', default: true },
        { key: 'showTimeAxis', label: 'Show Bottom Time Axis', type: 'boolean', default: true },
        {
          key: 'iconSize',
          label: '3h Icon Size',
          type: 'iconSize',
          default: 'auto',
          optimizedSizes: [16, 24, 32],
          presetSizes: [16, 20, 24, 28, 32],
          min: 12,
          max: 48,
        },
        { key: 'tempAxisFont', label: 'Temp Axis Font', type: 'font', default: WEATHER_DEFAULT_FONTS.chartTempAxis },
        { key: 'rainAxisFont', label: 'Rain Axis Font', type: 'font', default: WEATHER_DEFAULT_FONTS.chartRainAxis },
        { key: 'timeAxisFont', label: 'Time Axis Font', type: 'font', default: WEATHER_DEFAULT_FONTS.chartTimeAxis },
      ],
      computeContentHash(data, config) {
        return crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              postalCode: data.postalCode,
              temps: data.graph.temperatureMean1h.slice(0, 25).map((t) => Math.round(t * 2) / 2),
              p10m: data.graph.precipitation10m.slice(0, 144).map((p) => Math.round(p * 10) / 10),
              p1h: data.graph.precipitation1h.slice(0, 24).map((p) => Math.round(p * 10) / 10),
              icons: data.graph.weatherIcon3h.slice(0, 8),
              showIconsRow: config.showIconsRow !== false,
              showPrecipBars: config.showPrecipBars !== false,
              showRightPrecipAxis: config.showRightPrecipAxis !== false,
              showTimeAxis: config.showTimeAxis !== false,
              iconSize: normalizeIconSize(config.iconSize, 'auto', 12, 48),
              fonts: [
                normalizeFontConfig(config.tempAxisFont, WEATHER_DEFAULT_FONTS.chartTempAxis),
                normalizeFontConfig(config.rainAxisFont, WEATHER_DEFAULT_FONTS.chartRainAxis),
                normalizeFontConfig(config.timeAxisFont, WEATHER_DEFAULT_FONTS.chartTimeAxis),
              ],
            })
          )
          .digest('hex')
          .slice(0, 16);
      },
      render(data, rect, config) {
        const out = renderChart24hTile(data, rect, config);
        return { kind: 'svg', svg: out.svg, recommendedDither: 0, hitBoxes: out.hitBoxes };
      },
    },
  ],
};

export default swissWeatherPlugin;
