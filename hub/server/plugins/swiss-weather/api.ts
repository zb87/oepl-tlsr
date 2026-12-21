import crypto from 'node:crypto';
import { getZonedDateParts } from './localize.js';

export interface SwissWeatherCurrent {
  time: number;
  icon: number;
  temperature: number;
}

export interface SwissWeatherForecastDay {
  dayDate: string;
  iconDay: number;
  temperatureMax: number;
  temperatureMin: number;
  precipitation?: number;
}

export interface SwissWeatherGraph {
  start: number;
  startLowResolution: number;
  temperatureMean1h: number[];
  precipitation10m: number[];
  precipitation1h: number[];
  weatherIcon3h: number[];
  sunrise?: number[];
  sunset?: number[];
}

export interface SwissWeatherWarning {
  warnLevel?: number;
  warnType?: number;
  text?: string;
}

export interface SwissWeatherData {
  postalCode: string;
  fetchedAt: string;
  currentWeather: SwissWeatherCurrent;
  forecast: SwissWeatherForecastDay[];
  graph: SwissWeatherGraph;
  warnings: SwissWeatherWarning[];
}

export interface SwissWeatherConfig extends Record<string, unknown> {
  postalCode: string;
}

function sanitizeArray(arr: unknown, maxLen: number): number[] {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, maxLen).map((v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n > 1000 || n < -200) return 0;
    return n;
  });
}

export function normalizeMeteoSwissPayload(postalCode: string, raw: Record<string, unknown>, now = new Date()): SwissWeatherData {
  const cw = (raw.currentWeather ?? {}) as Record<string, unknown>;
  const forecastRaw = Array.isArray(raw.forecast) ? (raw.forecast as Record<string, unknown>[]) : [];
  const graphRaw = (raw.graph ?? {}) as Record<string, unknown>;
  const warningsRaw = Array.isArray(raw.warnings) ? (raw.warnings as SwissWeatherWarning[]) : [];

  return {
    postalCode,
    fetchedAt: now.toISOString(),
    currentWeather: {
      time: Number(cw.time ?? now.getTime()),
      icon: Number(cw.icon ?? 1),
      temperature: Number(cw.temperature ?? 0),
    },
    forecast: forecastRaw.slice(0, 6).map((d) => ({
      dayDate: String(d.dayDate ?? ''),
      iconDay: Number(d.iconDay ?? 1),
      temperatureMax: Number(d.temperatureMax ?? 0),
      temperatureMin: Number(d.temperatureMin ?? 0),
      precipitation: d.precipitation !== undefined ? Number(d.precipitation) : undefined,
    })),
    graph: {
      start: Number(graphRaw.start ?? now.getTime()),
      startLowResolution: Number(graphRaw.startLowResolution ?? graphRaw.start ?? now.getTime()),
      temperatureMean1h: sanitizeArray(graphRaw.temperatureMean1h, 48),
      precipitation10m: sanitizeArray(graphRaw.precipitation10m, 160),
      precipitation1h: sanitizeArray(graphRaw.precipitation1h, 48),
      weatherIcon3h: sanitizeArray(graphRaw.weatherIcon3h, 16),
    },
    warnings: warningsRaw,
  };
}

/**
 * Computes a deterministic semantic hash of the weather data.
 * Excludes transient `fetchedAt` timestamps so polling unchanged data won't trigger e-paper refreshes.
 */
export function computeWeatherContentHash(
  data: SwissWeatherData,
  config: Pick<SwissWeatherConfig, 'postalCode'>,
  now: Date,
  timezone = 'Europe/Zurich'
): string {
  const zoned = getZonedDateParts(now, timezone);
  const canonical = {
    postalCode: config.postalCode,
    day: zoned.isoDate,
    current: {
      icon: data.currentWeather.icon,
      temp: Math.round(data.currentWeather.temperature * 10) / 10,
    },
    forecast: data.forecast.slice(0, 6).map((d) => ({
      dayDate: d.dayDate,
      iconDay: d.iconDay,
      min: Math.round(d.temperatureMin),
      max: Math.round(d.temperatureMax),
      precip: d.precipitation !== undefined ? Math.round(d.precipitation * 10) / 10 : 0,
    })),
    todayGraph: {
      temps: data.graph.temperatureMean1h.slice(0, 25).map((t) => Math.round(t * 2) / 2),
      p10m: data.graph.precipitation10m.slice(0, 144).map((p) => Math.round(p * 10) / 10),
      p1h: data.graph.precipitation1h.slice(0, 24).map((p) => Math.round(p * 10) / 10),
      icons: data.graph.weatherIcon3h.slice(0, 8),
    },
    warningsCount: data.warnings.length,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 24);
}

export async function fetchSwissWeather(
  config: Partial<SwissWeatherConfig>,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const plz = String(config.postalCode || '800100').trim();
  if (!/^\d{4,6}$/.test(plz)) {
    throw new Error(`Invalid Swiss postal code: "${plz}"`);
  }

  const url = `https://app-prod-ws.meteoswiss-app.ch/v1/plzDetail?plz=${plz}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'epaper-hub-swiss-weather/1.0',
      Accept: 'application/json',
    },
    signal: signal ?? AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return (await res.json()) as Record<string, unknown>;
}
