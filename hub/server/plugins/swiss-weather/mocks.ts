import type { PluginMockScenario } from '../sdk.js';
import {
  computeWeatherContentHash,
  type SwissWeatherConfig,
  type SwissWeatherData,
} from './api.js';

function buildBaseForecast(startDate: Date, temps: Array<[number, number, number, number]>): SwissWeatherData['forecast'] {
  return temps.map(([iconDay, tMin, tMax, precip], idx) => {
    const d = new Date(startDate.getTime() + idx * 86400 * 1000);
    const iso = d.toISOString().slice(0, 10);
    return {
      dayDate: iso,
      iconDay,
      temperatureMin: tMin,
      temperatureMax: tMax,
      precipitation: precip,
    };
  });
}

function makeScenario(
  id: string,
  label: string,
  build: (cfg: SwissWeatherConfig, now: Date) => SwissWeatherData
): PluginMockScenario<SwissWeatherConfig, SwissWeatherData> {
  return {
    id,
    label,
    getData: (config, ctx) => {
      const now = new Date();
      const data = build(config, now);
      return {
        data,
        contentHash: computeWeatherContentHash(data, config, now, ctx.timezone),
        summary: `${config.postalCode}: ${data.currentWeather.temperature.toFixed(1)}°C (${label})`,
      };
    },
  };
}

export const SWISS_WEATHER_MOCK_SCENARIOS: PluginMockScenario<SwissWeatherConfig, SwissWeatherData>[] = [
  makeScenario('sunny', 'Clear Sunny Spring (18.4°C)', (cfg, now) => {
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const temps = [
      11.2, 10.6, 10.1, 9.8, 9.6, 10.2, 11.4, 13.0, 14.8, 16.5, 17.6, 18.4, 19.2, 19.8, 20.1, 19.7, 18.9, 17.6,
      16.2, 14.9, 13.8, 12.9, 12.1, 11.5, 11.0,
    ];
    return {
      postalCode: cfg.postalCode || '800100',
      fetchedAt: now.toISOString(),
      currentWeather: { time: now.getTime(), icon: 1, temperature: 18.4 },
      forecast: buildBaseForecast(dayStart, [
        [1, 10, 20, 0],
        [2, 11, 21, 0],
        [1, 12, 23, 0],
        [3, 11, 19, 0.4],
        [1, 9, 21, 0],
        [2, 10, 20, 0],
      ]),
      graph: {
        start: dayStart.getTime(),
        startLowResolution: dayStart.getTime() + 12 * 3600 * 1000,
        temperatureMean1h: temps,
        precipitation10m: new Array(72).fill(0),
        precipitation1h: new Array(24).fill(0),
        weatherIcon3h: [101, 101, 1, 1, 1, 1, 2, 101],
      },
      warnings: [],
    };
  }),

  makeScenario('heavy-rain', 'Heavy Rain & Thunderstorms (11.6°C)', (cfg, now) => {
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const temps = [
      12.8, 12.5, 12.1, 11.9, 11.8, 11.6, 11.7, 12.0, 12.6, 13.4, 14.1, 14.3, 13.9, 13.0, 12.2, 11.6, 11.2, 10.8,
      10.5, 10.3, 10.1, 9.8, 9.6, 9.5, 9.4,
    ];
    const p10m = new Array(84).fill(0).map((_, i) => {
      if (i >= 18 && i <= 38) return Number((1.2 + Math.sin(i * 0.5) * 2.4 + 2.0).toFixed(1));
      if (i >= 54 && i <= 75) return Number((0.8 + Math.cos(i * 0.4) * 1.5 + 1.2).toFixed(1));
      return 0;
    });
    const p1h = new Array(24).fill(0).map((_, h) => (h >= 14 && h <= 19 ? 2.6 : h >= 20 ? 0.6 : 0));
    return {
      postalCode: cfg.postalCode || '800100',
      fetchedAt: now.toISOString(),
      currentWeather: { time: now.getTime(), icon: 12, temperature: 11.6 },
      forecast: buildBaseForecast(dayStart, [
        [12, 9, 14, 18.4],
        [9, 8, 13, 6.2],
        [4, 7, 15, 0.5],
        [2, 8, 18, 0],
        [1, 10, 20, 0],
        [17, 7, 14, 10.8],
      ]),
      graph: {
        start: dayStart.getTime(),
        startLowResolution: dayStart.getTime() + 14 * 3600 * 1000,
        temperatureMean1h: temps,
        precipitation10m: p10m,
        precipitation1h: p1h,
        weatherIcon3h: [5, 12, 12, 9, 12, 9, 4, 3],
      },
      warnings: [{ warnLevel: 2, warnType: 1, text: 'Thunderstorm warning' }],
    };
  }),

  makeScenario('snowstorm', 'Alpine Snowfall (-2.8°C)', (cfg, now) => {
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const temps = [
      -1.5, -2.0, -2.4, -2.8, -3.1, -3.2, -3.0, -2.6, -2.1, -1.5, -1.0, -0.7, -0.5, -0.8, -1.3, -1.9, -2.5, -3.0,
      -3.4, -3.8, -4.1, -4.3, -4.5, -4.6, -4.8,
    ];
    const p10m = new Array(72).fill(0).map((_, i) => (i >= 12 && i <= 50 ? 1.1 : 0));
    const p1h = new Array(24).fill(0).map((_, h) => (h >= 12 && h <= 17 ? 1.4 : 0));
    return {
      postalCode: cfg.postalCode || '800100',
      fetchedAt: now.toISOString(),
      currentWeather: { time: now.getTime(), icon: 10, temperature: -2.8 },
      forecast: buildBaseForecast(dayStart, [
        [10, -5, 0, 8.5],
        [11, -6, -1, 3.2],
        [35, -7, 1, 0],
        [2, -5, 2, 0],
        [1, -4, 4, 0],
        [10, -6, 0, 4.1],
      ]),
      graph: {
        start: dayStart.getTime(),
        startLowResolution: dayStart.getTime() + 12 * 3600 * 1000,
        temperatureMean1h: temps,
        precipitation10m: p10m,
        precipitation1h: p1h,
        weatherIcon3h: [10, 10, 10, 11, 10, 35, 35, 105],
      },
      warnings: [{ warnLevel: 3, warnType: 3, text: 'Heavy snow' }],
    };
  }),

  makeScenario('foggy-winter', 'Winter High Fog & Frost (-0.2°C)', (cfg, now) => {
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const temps = [
      -1.8, -1.9, -2.1, -2.0, -1.7, -1.2, -0.6, -0.2, 0.3, 0.8, 1.4, 1.9, 2.1, 2.0, 1.6, 1.0, 0.4, -0.1,
      -0.6, -1.0, -1.3, -1.6, -1.8, -2.0, -2.1,
    ];
    return {
      postalCode: cfg.postalCode || '800100',
      fetchedAt: now.toISOString(),
      currentWeather: { time: now.getTime(), icon: 27, temperature: -0.2 },
      forecast: buildBaseForecast(dayStart, [
        [27, -2, 2, 0],
        [35, -1, 1, 0],
        [3, -2, 3, 0],
        [2, -1, 5, 0],
        [17, 0, 4, 3.4],
        [17, 4, 7, 10.8],
      ]),
      graph: {
        start: dayStart.getTime(),
        startLowResolution: dayStart.getTime() + 14 * 3600 * 1000,
        temperatureMean1h: temps,
        precipitation10m: new Array(72).fill(0),
        precipitation1h: new Array(24).fill(0),
        weatherIcon3h: [28, 28, 27, 27, 3, 3, 27, 28],
      },
      warnings: [],
    };
  }),

  makeScenario('extreme-cold', 'Extreme Cold, Rain & Alerts (-18.6°C)', (cfg, now) => {
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const temps = [
      -23.4, -22.9, -22.5, -21.8, -21.2, -20.5, -19.8, -19.2, -18.6, -17.8, -16.9, -15.8, -15.1, -14.6, -14.2, -14.8, -15.7, -16.8,
      -17.9, -18.8, -19.6, -20.4, -21.1, -21.7, -22.3,
    ];
    const p10m = new Array(84).fill(0).map((_, i) => (i >= 10 && i <= 62 ? Number((1.4 + Math.abs(Math.sin(i * 0.35)) * 2.2).toFixed(1)) : 0));
    const p1h = new Array(24).fill(0).map((_, h) => (h >= 10 && h <= 20 ? 3.2 : 0.8));
    return {
      postalCode: cfg.postalCode || '800100',
      fetchedAt: now.toISOString(),
      currentWeather: { time: now.getTime(), icon: 12, temperature: -18.6 },
      forecast: buildBaseForecast(dayStart, [
        [12, -20, -15, 18.4],
        [10, -22, -14, 12.6],
        [12, -20, -15, 15.2],
        [17, -19, -11, 8.4],
        [20, -24, -16, 21.5],
        [11, -18, -10, 4.8],
      ]),
      graph: {
        start: dayStart.getTime(),
        startLowResolution: dayStart.getTime() + 14 * 3600 * 1000,
        temperatureMean1h: temps,
        precipitation10m: p10m,
        precipitation1h: p1h,
        weatherIcon3h: [12, 10, 20, 12, 17, 10, 12, 11],
      },
      warnings: [
        { warnLevel: 4, warnType: 2, text: 'Severe frost & freezing rain' },
        { warnLevel: 3, warnType: 1, text: 'Gale force winds' },
      ],
    };
  }),
];
