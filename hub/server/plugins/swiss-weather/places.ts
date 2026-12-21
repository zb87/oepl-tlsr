import fs from 'node:fs';
import path from 'node:path';
import type { PluginLookupItem } from '../../../shared/types.js';

export const METEOSWISS_META_POINTS_URL =
  'https://data.geo.admin.ch/ch.meteoschweiz.ogd-local-forecasting/ogd-local-forecasting_meta_point.csv';

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface SwissPlaceEntry {
  plz6: string;
  plz4: string;
  name: string;
  elevation: number;
}

interface DiskCachePayload {
  fetchedAtMs: number;
  places: SwissPlaceEntry[];
}

interface MemoryCacheEntry {
  fetchedAtMs: number;
  places: SwissPlaceEntry[];
}

const memoryCache = new Map<string, MemoryCacheEntry>();
const inFlightLoads = new Map<string, Promise<SwissPlaceEntry[]>>();

const SWISS_CITY_ALIASES: Record<string, string[]> = {
  geneve: ['geneva', 'genf', 'ginevra'],
  zurich: ['zuerich', 'zurigo'],
  luzern: ['lucerne', 'lucerna'],
  basel: ['basle', 'bale', 'basilea'],
  bern: ['berne', 'berna'],
  'biel/bienne': ['biel', 'bienne'],
  fribourg: ['freiburg', 'friburgo'],
  neuchatel: ['neuenburg'],
  sion: ['sitten'],
  bellinzona: ['bellenz'],
  chur: ['coire', 'coira'],
  'st. gallen': ['st gallen', 'saint gallen', 'st-gallen', 'sankt gallen'],
  'st. moritz': ['st moritz', 'saint moritz', 'st-moritz', 'sankt moritz'],
  lausanne: ['losanna'],
  lugano: ['lugan'],
  locarno: ['luggarus'],
  schaffhausen: ['schaffhouse'],
  solothurn: ['soleure'],
  thun: ['thoune'],
  delémont: ['delemont', 'delsberg'],
  delemont: ['delsberg'],
  porrentruy: ['pruntrut'],
  sierre: ['siders'],
  brig: ['brigue'],
  visp: ['viege'],
  montreux: ['montreux'],
  yverdon: ['yverdon-les-bains'],
  martigny: ['martinach'],
  murten: ['morat'],
};

function cacheKeyFor(dataDir?: string): string {
  return dataDir ? path.resolve(dataDir) : '__mem__';
}

function diskCachePath(dataDir: string): string {
  return path.join(dataDir, 'cache', 'meteoswiss-plz.json');
}

export function clearSwissPlacesMemoryCache(): void {
  memoryCache.clear();
  inFlightLoads.clear();
}

export function normalizeSwissSearchText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ae/g, 'a')
    .replace(/oe/g, 'o')
    .replace(/ue/g, 'u')
    .replace(/ß/g, 'ss')
    .replace(/['’`\-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildNormalizedAliases(name: string): string[] {
  const norm = normalizeSwissSearchText(name);
  const aliases = new Set<string>([norm]);
  const rawLower = name.toLowerCase().trim();
  const baseAliases = SWISS_CITY_ALIASES[norm] ?? SWISS_CITY_ALIASES[rawLower];
  if (baseAliases) {
    for (const a of baseAliases) {
      aliases.add(normalizeSwissSearchText(a));
    }
  }
  // Also match simple leading city name before punctuation / qualifiers (e.g. "Biel/Bienne", "Lausanne 25")
  const slashParts = norm.split('/').map((s) => s.trim()).filter(Boolean);
  if (slashParts.length > 1) {
    for (const p of slashParts) {
      aliases.add(p);
      const extra = SWISS_CITY_ALIASES[p];
      if (extra) {
        for (const a of extra) aliases.add(normalizeSwissSearchText(a));
      }
    }
  }
  // Reverse alias lookup: if a known alias is exact token in SWISS_CITY_ALIASES
  for (const [canonical, list] of Object.entries(SWISS_CITY_ALIASES)) {
    const normCanon = normalizeSwissSearchText(canonical);
    if (norm === normCanon || norm.startsWith(`${normCanon} `)) {
      const suffix = norm.slice(normCanon.length);
      for (const a of list) {
        aliases.add(normalizeSwissSearchText(`${a}${suffix}`));
      }
    }
  }
  return [...aliases];
}

export function parseMeteoSwissPointsCsv(csvText: string): SwissPlaceEntry[] {
  const lines = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  if (lines.length < 2) return [];

  const header = lines[0].split(';').map((h) => h.trim().toLowerCase());
  const idxPointId = header.indexOf('point_id');
  const idxTypeId = header.indexOf('point_type_id');
  const idxPostalCode = header.indexOf('postal_code');
  const idxName = header.indexOf('point_name');
  const idxHeight = header.indexOf('point_height_masl');

  if (idxPointId === -1 || idxTypeId === -1 || idxName === -1) {
    return [];
  }

  const out: SwissPlaceEntry[] = [];
  const seen = new Set<string>();

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = line.split(';');
    const typeId = (cols[idxTypeId] ?? '').trim();
    if (typeId !== '2') continue; // Postal code center only

    const plz6 = (cols[idxPointId] ?? '').trim();
    if (!/^\d{6}$/.test(plz6) || seen.has(plz6)) continue;

    const rawPlz4 = idxPostalCode !== -1 ? (cols[idxPostalCode] ?? '').trim() : '';
    const plz4 = /^\d{4}$/.test(rawPlz4) ? rawPlz4 : plz6.slice(0, 4);
    const name = (cols[idxName] ?? '').trim();
    if (!name) continue;

    const rawElev = idxHeight !== -1 ? Number((cols[idxHeight] ?? '').trim()) : 0;
    const elevation = Number.isFinite(rawElev) ? Math.round(rawElev) : 0;

    seen.add(plz6);
    out.push({ plz6, plz4, name, elevation });
  }

  return out;
}

function readDiskCache(dataDir?: string): DiskCachePayload | null {
  if (!dataDir) return null;
  const filePath = diskCachePath(dataDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<DiskCachePayload>;
    if (
      typeof parsed.fetchedAtMs === 'number' &&
      Array.isArray(parsed.places) &&
      parsed.places.length > 0
    ) {
      return { fetchedAtMs: parsed.fetchedAtMs, places: parsed.places };
    }
  } catch {
    // ignore corrupt cache file
  }
  return null;
}

function writeDiskCache(dataDir: string, payload: DiskCachePayload): void {
  try {
    const filePath = diskCachePath(dataDir);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    // non-fatal if cache cannot be written
  }
}

export async function loadSwissPlaces(opts?: {
  dataDir?: string;
  signal?: AbortSignal;
  forceRefresh?: boolean;
}): Promise<SwissPlaceEntry[]> {
  const key = cacheKeyFor(opts?.dataDir);
  const nowMs = Date.now();

  if (!opts?.forceRefresh) {
    const mem = memoryCache.get(key);
    if (mem && nowMs - mem.fetchedAtMs < CACHE_TTL_MS && mem.places.length > 0) {
      return mem.places;
    }

    const disk = readDiskCache(opts?.dataDir);
    if (disk && nowMs - disk.fetchedAtMs < CACHE_TTL_MS) {
      memoryCache.set(key, disk);
      return disk.places;
    }
  }

  const existingInFlight = inFlightLoads.get(key);
  if (existingInFlight) {
    return existingInFlight;
  }

  const fetchPromise = (async (): Promise<SwissPlaceEntry[]> => {
    try {
      const timeoutSignal = AbortSignal.timeout(12_000);
      const signal = opts?.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
      const res = await fetch(METEOSWISS_META_POINTS_URL, {
        headers: {
          'User-Agent': 'epaper-hub-swiss-weather/1.0',
          Accept: 'text/csv,text/plain;q=0.9,*/*;q=0.8',
        },
        signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching MeteoSwiss place catalog`);
      }
      // MeteoSwiss ogd-local-forecasting_meta_point.csv is encoded in ISO-8859-1 (latin1).
      const buf = await res.arrayBuffer();
      const csvText = new TextDecoder('latin1').decode(buf);
      const places = parseMeteoSwissPointsCsv(csvText);
      if (places.length === 0) {
        throw new Error('MeteoSwiss place catalog returned 0 postal code entries');
      }
      const entry: DiskCachePayload = { fetchedAtMs: Date.now(), places };
      memoryCache.set(key, entry);
      if (opts?.dataDir) {
        writeDiskCache(opts.dataDir, entry);
      }
      return places;
    } catch (err) {
      // Fall back to stale memory or disk cache when available
      const staleMem = memoryCache.get(key);
      if (staleMem && staleMem.places.length > 0) {
        return staleMem.places;
      }
      const staleDisk = readDiskCache(opts?.dataDir);
      if (staleDisk && staleDisk.places.length > 0) {
        memoryCache.set(key, staleDisk);
        return staleDisk.places;
      }
      throw err;
    } finally {
      inFlightLoads.delete(key);
    }
  })();

  inFlightLoads.set(key, fetchPromise);
  return fetchPromise;
}

export function swissPlaceToLookupItem(place: SwissPlaceEntry): PluginLookupItem {
  return {
    value: place.plz6,
    label: place.name,
    subtitle: `PLZ ${place.plz4} · ${place.elevation}m`,
    meta: { plz4: place.plz4, elevation: place.elevation },
  };
}

export function searchSwissPlacesInList(
  places: SwissPlaceEntry[],
  rawQuery: string,
  limit = 12
): PluginLookupItem[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];
  const normQuery = normalizeSwissSearchText(trimmed);
  const tokens = normQuery.split(' ').filter(Boolean);
  const isDigits = /^\d+$/.test(trimmed);
  const clampedLimit = Math.max(1, Math.min(50, Math.round(limit)));

  const scored: Array<{ place: SwissPlaceEntry; score: number }> = [];

  for (const place of places) {
    let score = 0;

    if (isDigits) {
      if (place.plz6 === trimmed) {
        score = 1000;
      } else if (place.plz4 === trimmed) {
        score = 900 + (place.plz6.endsWith('00') ? 10 : 0);
      } else if (place.plz6.startsWith(trimmed) || place.plz4.startsWith(trimmed)) {
        score = 750 + (place.plz6.endsWith('00') ? 5 : 0);
      }
    } else {
      const candidates = buildNormalizedAliases(place.name);
      let best = 0;

      for (const cand of candidates) {
        if (cand === normQuery) {
          best = Math.max(best, 850 + (place.plz6.endsWith('00') ? 10 : 0));
        } else if (cand.startsWith(normQuery)) {
          best = Math.max(best, 650 + (place.plz6.endsWith('00') ? 5 : 0));
        } else if (
          normQuery.length >= 2 &&
          (cand.includes(` ${normQuery}`) || cand.includes(`/${normQuery}`))
        ) {
          best = Math.max(best, 500 + (place.plz6.endsWith('00') ? 5 : 0));
        } else if (cand.includes(normQuery)) {
          best = Math.max(best, 350);
        }
      }

      if (best === 0 && tokens.length > 1) {
        const hay = `${place.plz6} ${place.plz4} ${candidates.join(' ')}`;
        if (tokens.every((t) => hay.includes(t))) {
          best = 350 + (tokens.some((t) => t === place.plz4 || t === place.plz6) ? 100 : 0);
        }
      }

      score = best;
    }

    if (score > 0) {
      scored.push({ place, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aMain = a.place.plz6.endsWith('00') ? 0 : 1;
    const bMain = b.place.plz6.endsWith('00') ? 0 : 1;
    if (aMain !== bMain) return aMain - bMain;
    if (a.place.plz4 !== b.place.plz4) return a.place.plz4.localeCompare(b.place.plz4);
    if (a.place.plz6 !== b.place.plz6) return a.place.plz6.localeCompare(b.place.plz6);
    return a.place.name.localeCompare(b.place.name);
  });

  return scored.slice(0, clampedLimit).map((s) => swissPlaceToLookupItem(s.place));
}

export async function searchSwissPlaces(
  query: string,
  opts?: { dataDir?: string; signal?: AbortSignal; limit?: number }
): Promise<PluginLookupItem[]> {
  if (!query.trim()) return [];
  const places = await loadSwissPlaces({ dataDir: opts?.dataDir, signal: opts?.signal });
  return searchSwissPlacesInList(places, query, opts?.limit ?? 12);
}

/**
 * Cache-only lookup for enriching manual PLZ saves without triggering network I/O.
 */
export function resolveCachedSwissPlace(plz6: string, dataDir?: string): PluginLookupItem | null {
  const norm = plz6.trim();
  if (!norm) return null;
  const key = cacheKeyFor(dataDir);
  let places = memoryCache.get(key)?.places;
  if (!places) {
    const disk = readDiskCache(dataDir);
    if (disk) {
      memoryCache.set(key, disk);
      places = disk.places;
    }
  }
  if (!places) return null;
  const match = places.find((p) => p.plz6 === norm);
  return match ? swissPlaceToLookupItem(match) : null;
}
