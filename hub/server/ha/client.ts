import type { HaEntitySummaryDto, HaTestResultDto } from '../../shared/types.js';
import type { HaTodoItem } from '../plugins/sdk.js';
import type { HaEntityState } from './types.js';

export function normalizeHaBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Home Assistant URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Home Assistant URL must use http:// or https://: ${rawUrl}`);
  }
  return trimmed;
}

export function toHaWsUrl(baseUrl: string): string {
  const normalized = normalizeHaBaseUrl(baseUrl);
  if (!normalized) throw new Error('Home Assistant URL is empty');
  return `${normalized.replace(/^http/i, 'ws')}/api/websocket`;
}

export function haStateToSummary(s: HaEntityState): HaEntitySummaryDto {
  const dot = s.entity_id.indexOf('.');
  const domain = dot > 0 ? s.entity_id.slice(0, dot) : 'unknown';
  const attrs = s.attributes ?? {};
  const friendlyName =
    typeof attrs.friendly_name === 'string' && attrs.friendly_name.trim()
      ? attrs.friendly_name.trim()
      : s.entity_id;
  const unitOfMeasurement =
    typeof attrs.unit_of_measurement === 'string' && attrs.unit_of_measurement.trim()
      ? attrs.unit_of_measurement.trim()
      : undefined;
  const deviceClass =
    typeof attrs.device_class === 'string' && attrs.device_class.trim()
      ? attrs.device_class.trim()
      : undefined;
  return {
    entityId: s.entity_id,
    domain,
    friendlyName,
    state: String(s.state ?? ''),
    ...(unitOfMeasurement ? { unitOfMeasurement } : {}),
    ...(deviceClass ? { deviceClass } : {}),
    ...(s.last_changed ? { lastChanged: s.last_changed } : {}),
  };
}

export async function fetchHaStates(
  baseUrl: string,
  accessToken: string,
  opts?: { signal?: AbortSignal; fetchImpl?: typeof fetch }
): Promise<Map<string, HaEntityState>> {
  const cleanUrl = normalizeHaBaseUrl(baseUrl);
  const cleanToken = accessToken.trim();
  if (!cleanUrl) throw new Error('Home Assistant URL is not configured');
  if (!cleanToken) throw new Error('Home Assistant Access Token is not configured');

  const doFetch = opts?.fetchImpl ?? fetch;
  const res = await doFetch(`${cleanUrl}/api/states`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${cleanToken}`,
      Accept: 'application/json',
    },
    signal: opts?.signal ?? AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Home Assistant HTTP ${res.status}: ${res.statusText || 'request failed'}`);
  }
  const list = (await res.json()) as unknown;
  if (!Array.isArray(list)) {
    throw new Error('Unexpected Home Assistant /api/states response format');
  }
  const map = new Map<string, HaEntityState>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<HaEntityState>;
    if (typeof rec.entity_id !== 'string' || !rec.entity_id) continue;
    map.set(rec.entity_id, {
      entity_id: rec.entity_id,
      state: String(rec.state ?? ''),
      attributes: rec.attributes && typeof rec.attributes === 'object' ? rec.attributes : {},
      last_changed: typeof rec.last_changed === 'string' ? rec.last_changed : undefined,
      last_updated: typeof rec.last_updated === 'string' ? rec.last_updated : undefined,
    });
  }
  return map;
}

export async function testHaConnection(
  baseUrl: string,
  accessToken: string,
  opts?: { fetchImpl?: typeof fetch }
): Promise<HaTestResultDto> {
  let cleanUrl: string;
  try {
    cleanUrl = normalizeHaBaseUrl(baseUrl);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const cleanToken = accessToken.trim();
  if (!cleanUrl) return { ok: false, error: 'Home Assistant Base URL is required' };
  if (!cleanToken) return { ok: false, error: 'Home Assistant Access Token is required' };

  const doFetch = opts?.fetchImpl ?? fetch;
  try {
    const [cfgRes, statesMap] = await Promise.all([
      doFetch(`${cleanUrl}/api/config`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${cleanToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      }),
      fetchHaStates(cleanUrl, cleanToken, { fetchImpl: doFetch }),
    ]);
    if (!cfgRes.ok) {
      return { ok: false, error: `HTTP ${cfgRes.status}: ${cfgRes.statusText || 'auth or URL failed'}` };
    }
    const cfg = (await cfgRes.json()) as { version?: string; location_name?: string };
    const haVersion = typeof cfg.version === 'string' ? cfg.version : undefined;
    const loc = typeof cfg.location_name === 'string' && cfg.location_name ? ` (${cfg.location_name})` : '';
    return {
      ok: true,
      haVersion,
      entityCount: statesMap.size,
      message: `Connected to HA ${haVersion ?? ''}${loc} · ${statesMap.size} entities`.replace(/\s+/g, ' ').trim(),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function extractHaTodoItemsFromResponse(raw: unknown, entityId: string): HaTodoItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const sr =
    obj.service_response && typeof obj.service_response === 'object'
      ? (obj.service_response as Record<string, unknown>)
      : obj;
  const entityBlock = sr[entityId] ?? Object.values(sr)[0];
  if (!entityBlock || typeof entityBlock !== 'object') return [];
  const rawItems = (entityBlock as Record<string, unknown>).items;
  if (!Array.isArray(rawItems)) return [];

  const out: HaTodoItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const summary = typeof rec.summary === 'string' ? rec.summary.trim() : '';
    if (!summary) continue;
    out.push({
      ...(typeof rec.uid === 'string' && rec.uid.trim() ? { uid: rec.uid.trim() } : {}),
      summary,
      status: typeof rec.status === 'string' ? rec.status.trim() : 'needs_action',
      ...(typeof rec.due === 'string' && rec.due.trim() ? { due: rec.due.trim() } : {}),
      ...(typeof rec.description === 'string' && rec.description.trim()
        ? { description: rec.description.trim() }
        : {}),
    });
  }
  return out;
}

export async function fetchHaTodoItems(
  baseUrl: string,
  accessToken: string,
  entityId: string,
  opts?: { signal?: AbortSignal; fetchImpl?: typeof fetch }
): Promise<HaTodoItem[]> {
  const cleanUrl = normalizeHaBaseUrl(baseUrl);
  const cleanToken = accessToken.trim();
  const cleanEntity = entityId.trim();
  if (!cleanUrl) throw new Error('Home Assistant URL is not configured (set in Home Assistant Plugin Settings)');
  if (!cleanToken) throw new Error('Home Assistant Access Token is not configured');
  if (!cleanEntity || !cleanEntity.startsWith('todo.')) {
    throw new Error(`Invalid Home Assistant To-do entity ID "${cleanEntity || '(empty)'}" — must start with "todo."`);
  }

  const doFetch = opts?.fetchImpl ?? fetch;
  const endpoint = `${cleanUrl}/api/services/todo/get_items?return_response`;
  const headers = {
    Authorization: `Bearer ${cleanToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  const makeSignal = () =>
    opts?.signal
      ? AbortSignal.any([opts.signal, AbortSignal.timeout(12_000)])
      : AbortSignal.timeout(12_000);

  let res = await doFetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ entity_id: cleanEntity, status: ['needs_action', 'completed'] }),
    signal: makeSignal(),
  });

  // Some older Home Assistant versions reject an array for `status`; gracefully fall back to default open items.
  if (res.status === 400) {
    res = await doFetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ entity_id: cleanEntity }),
      signal: makeSignal(),
    });
  }

  if (!res.ok) {
    throw new Error(`Home Assistant todo.get_items HTTP ${res.status}: ${res.statusText || 'request failed'}`);
  }

  const json = (await res.json()) as unknown;
  return extractHaTodoItemsFromResponse(json, cleanEntity);
}
