import crypto from 'node:crypto';
import type { PluginLookupItem } from '../../../shared/types.js';
import { DEFAULT_OJP_API_URL, DEFAULT_OPEN_TRANSPORT_API_KEY } from '../../config.js';

export interface StationRef {
  name: string;
  ref?: string;
}

export interface DepartureArrivalTime {
  planned?: string;
  estimated?: string;
}

export interface PlatformInfo {
  planned?: string;
  estimated?: string;
}

export interface StationboardStop {
  station: StationRef;
  platform?: PlatformInfo;
  departure?: DepartureArrivalTime;
  arrival?: DepartureArrivalTime;
  cancelled?: boolean;
}

export interface StationboardJourney {
  journeyRef: string;
  operatingDayRef: string;
  name: string;
  origin: StationRef;
  destination: StationRef;
  stop: StationboardStop;
  cancelled?: boolean;
  attribute?: string;
}

export interface PriorityRule {
  line: string;
  destinations: string[];
}

export interface NormalizedDeparture {
  journeyRef: string;
  line: string;
  rawName: string;
  destination: string;
  plannedIso: string;
  estimatedIso: string | null;
  plannedTime: string; // HH:MM in target timezone
  estimatedTime: string | null; // HH:MM in target timezone
  plannedMs: number;
  delayMinutes: number;
  delayText: string | null;
  platform: string;
  platformChanged: boolean;
  cancelled: boolean;
  priorityRuleIndex: number; // -1 if not prioritized
}

export interface SwissStationboardConfig extends Record<string, unknown> {
  stationId: string;
  apiUrl: string;
  apiKey: string;
  priorityRules: string;
  timeWindowMinutes: number;
}

export interface SwissStationboardData {
  stationId: string;
  stationName: string;
  fetchedAt: string;
  priorityDepartures: NormalizedDeparture[];
  otherDepartures: NormalizedDeparture[];
  allDepartures: NormalizedDeparture[];
}

export const DEFAULT_PRIORITY_RULES =
  'IC1>Bern|Genève-Aéroport, S2>Zürich Flughafen';

export function formatServiceName(name: string): string {
  if (!name) return '';
  return name
    .replace(/^BUS\s*/i, '')
    .replace(/^BAT\s*/i, '')
    .replace(/\s+/g, '')
    .trim();
}

export function isPlatformRefinement(planned?: string, estimated?: string): boolean {
  if (!planned || !estimated) return false;
  const parts = String(planned)
    .split('/')
    .map((p) => p.trim());
  return parts.includes(String(estimated).trim());
}

export function getPlatformDisplay(platform?: PlatformInfo): {
  display: string;
  isChanged: boolean;
} {
  if (!platform) return { display: '', isChanged: false };
  const planned = platform.planned?.trim() || '';
  const estimated = platform.estimated?.trim() || '';
  if (estimated && planned && estimated !== planned) {
    if (isPlatformRefinement(planned, estimated)) {
      return { display: estimated, isChanged: false };
    }
    return { display: estimated, isChanged: true };
  }
  return { display: planned || estimated, isChanged: false };
}

export function parsePriorityRules(rulesStr: string): PriorityRule[] {
  const rules: PriorityRule[] = [];
  for (const part of String(rulesStr || '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const gtIdx = trimmed.indexOf('>');
    if (gtIdx === -1) {
      rules.push({ line: trimmed.toUpperCase().replace(/\s+/g, ''), destinations: [] });
    } else {
      const line = trimmed.slice(0, gtIdx).trim().toUpperCase().replace(/\s+/g, '');
      const dests = trimmed
        .slice(gtIdx + 1)
        .split('|')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean);
      if (line) {
        rules.push({ line, destinations: dests });
      }
    }
  }
  return rules;
}

function matchPriorityRule(line: string, destination: string, rules: PriorityRule[]): number {
  const normLine = line.toUpperCase().replace(/\s+/g, '');
  const normDest = destination.trim().toLowerCase();
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (normLine !== r.line) continue;
    if (r.destinations.length === 0) return i;
    if (r.destinations.some((d) => normDest === d || normDest.includes(d))) {
      return i;
    }
  }
  return -1;
}

export function formatZonedHHMM(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const h = (parts.find((p) => p.type === 'hour')?.value ?? '00').padStart(2, '0');
  const m = (parts.find((p) => p.type === 'minute')?.value ?? '00').padStart(2, '0');
  return `${h === '24' ? '00' : h}:${m}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_match, ent: string) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const code = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    if (ent.startsWith('#')) {
      const code = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    return _match;
  });
}

interface XmlNode {
  name: string;
  text: string;
  children: XmlNode[];
}

function stripNsPrefix(tagName: string): string {
  const colonIdx = tagName.indexOf(':');
  return colonIdx === -1 ? tagName : tagName.slice(colonIdx + 1);
}

/**
 * Minimal zero-dependency XML tree parser for OJP 2.0 responses.
 * Strips namespace prefixes, ignores attributes/comments/PIs, decodes XML entities.
 */
function parseXmlTree(xmlText: string): XmlNode {
  const root: XmlNode = { name: '#root', text: '', children: [] };
  const stack: XmlNode[] = [root];
  const tokenRe = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<\/?([A-Za-z_][\w.:-]*)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*(\/?)>|([^<]+)/gi;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(xmlText)) !== null) {
    const [, cdata, tagName, selfClose, textChunk] = m;
    const raw = m[0];
    if (cdata !== undefined) {
      stack[stack.length - 1].text += cdata;
    } else if (tagName !== undefined) {
      if (raw.startsWith('</')) {
        const local = stripNsPrefix(tagName);
        for (let i = stack.length - 1; i >= 1; i--) {
          if (stack[i].name === local) {
            stack.length = i;
            break;
          }
        }
      } else {
        const node: XmlNode = { name: stripNsPrefix(tagName), text: '', children: [] };
        stack[stack.length - 1].children.push(node);
        if (selfClose !== '/') {
          stack.push(node);
        }
      }
    } else if (textChunk !== undefined) {
      stack[stack.length - 1].text += unescapeXml(textChunk);
    }
  }
  return root;
}

function xmlChild(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((c) => c.name === name);
}

function xmlChildren(node: XmlNode | undefined, name: string): XmlNode[] {
  return node ? node.children.filter((c) => c.name === name) : [];
}

function xmlDescendant(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (child.name === name) return child;
    const nested = xmlDescendant(child, name);
    if (nested) return nested;
  }
  return undefined;
}

function xmlText(node: XmlNode | undefined): string {
  if (!node) return '';
  const textChild = xmlChild(node, 'Text');
  if (textChild) return textChild.text.trim();
  return node.text.trim();
}

function parseOjpCallAtStop(callNode: XmlNode | undefined): StationboardStop {
  const data = xmlChild(callNode, 'CallAtStop') ?? callNode;
  const stop: StationboardStop = {
    station: {
      name: xmlText(xmlChild(data, 'StopPointName')),
      ref: xmlText(xmlChild(data, 'StopPointRef')),
    },
  };

  const plannedQuay = xmlChild(data, 'PlannedQuay');
  const estimatedQuay = xmlChild(data, 'EstimatedQuay');
  if (plannedQuay || estimatedQuay) {
    stop.platform = {};
    if (plannedQuay) stop.platform.planned = xmlText(plannedQuay);
    if (estimatedQuay) stop.platform.estimated = xmlText(estimatedQuay);
  }

  const depNode = xmlChild(data, 'ServiceDeparture');
  if (depNode) {
    stop.departure = {};
    const planned = xmlChild(depNode, 'TimetabledTime');
    const estimated = xmlChild(depNode, 'EstimatedTime');
    if (planned) stop.departure.planned = xmlText(planned);
    if (estimated) stop.departure.estimated = xmlText(estimated);
  }

  const arrNode = xmlChild(data, 'ServiceArrival');
  if (arrNode) {
    stop.arrival = {};
    const planned = xmlChild(arrNode, 'TimetabledTime');
    const estimated = xmlChild(arrNode, 'EstimatedTime');
    if (planned) stop.arrival.planned = xmlText(planned);
    if (estimated) stop.arrival.estimated = xmlText(estimated);
  }

  if (xmlText(xmlChild(data, 'NotServicedStop')) === 'true') {
    stop.cancelled = true;
  }

  return stop;
}

function scoreJourneyCandidate(j: StationboardJourney): number {
  let score = 0;
  const plannedTime = j.stop?.departure?.planned || j.stop?.arrival?.planned;
  const estimatedTime = j.stop?.departure?.estimated || j.stop?.arrival?.estimated;
  if (estimatedTime) score += 10;
  if (j.cancelled || j.stop?.cancelled) score += 8;
  if (typeof plannedTime === 'string' && plannedTime.endsWith(':00Z')) score += 5;
  if (j.stop?.platform?.planned || j.stop?.platform?.estimated) score += 2;
  if (j.attribute) score += 1;
  return score;
}

function deduplicateJourneys(journeys: StationboardJourney[]): StationboardJourney[] {
  const map = new Map<string | symbol, StationboardJourney>();
  for (const j of journeys) {
    if (!j.journeyRef) {
      map.set(Symbol(), j);
      continue;
    }
    const key = j.operatingDayRef ? `${j.journeyRef}|${j.operatingDayRef}` : j.journeyRef;
    const existing = map.get(key);
    if (!existing || scoreJourneyCandidate(j) > scoreJourneyCandidate(existing)) {
      map.set(key, j);
    }
  }
  return Array.from(map.values());
}

export interface OjpStationSearchResult {
  stationId: string;
  name: string;
  municipality?: string;
  modes: string[];
  probability: number;
}

const OJP_MODE_LABELS: Record<string, string> = {
  rail: 'Train',
  train: 'Train',
  tram: 'Tram',
  bus: 'Bus',
  water: 'Boat',
  ferry: 'Boat',
  funicular: 'Cableway',
  telecabin: 'Cableway',
  cableway: 'Cableway',
  metro: 'Metro',
  underground: 'Metro',
};

function isStationLevelSloid(id: string): boolean {
  return /^ch:\d+:sloid:\d+$/i.test(id.trim());
}

export function buildOjpStopEventRequestXml(
  stationId: string,
  type: 'departure' | 'arrival' = 'departure',
  timestamp?: string
): string {
  const depArrTime = timestamp || new Date().toISOString();
  const safeStationId = escapeXml(stationId);
  const safeTime = escapeXml(depArrTime);
  const refTag = isStationLevelSloid(stationId)
    ? `<StopPlaceRef>${safeStationId}</StopPlaceRef>`
    : `<siri:StopPointRef>${safeStationId}</siri:StopPointRef>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.0">
  <OJPRequest>
    <siri:ServiceRequest>
      <siri:ServiceRequestContext>
        <siri:Language>de</siri:Language>
      </siri:ServiceRequestContext>
      <siri:RequestTimestamp>${safeTime}</siri:RequestTimestamp>
      <siri:RequestorRef>epaper_hub</siri:RequestorRef>
      <OJPStopEventRequest>
        <siri:RequestTimestamp>${safeTime}</siri:RequestTimestamp>
        <siri:MessageIdentifier>SER_1</siri:MessageIdentifier>
        <Location>
          <PlaceRef>
            ${refTag}
            <Name>
              <Text>${safeStationId}</Text>
            </Name>
          </PlaceRef>
          <DepArrTime>${safeTime}</DepArrTime>
        </Location>
        <Params>
          <NumberOfResults>30</NumberOfResults>
          <StopEventType>${type}</StopEventType>
          <IncludePreviousCalls>false</IncludePreviousCalls>
          <IncludeOnwardCalls>false</IncludeOnwardCalls>
          <UseRealtimeData>full</UseRealtimeData>
        </Params>
      </OJPStopEventRequest>
    </siri:ServiceRequest>
  </OJPRequest>
</OJP>`;
}

export function buildOjpLocationRequestXml(
  query: string,
  limit = 12,
  timestamp?: string
): string {
  const reqTime = timestamp || new Date().toISOString();
  const safeQuery = escapeXml(query.trim());
  const safeTime = escapeXml(reqTime);
  const clampedLimit = Math.max(1, Math.min(30, Math.round(limit)));
  return `<?xml version="1.0" encoding="UTF-8"?>
<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.0">
  <OJPRequest>
    <siri:ServiceRequest>
      <siri:ServiceRequestContext>
        <siri:Language>de</siri:Language>
      </siri:ServiceRequestContext>
      <siri:RequestTimestamp>${safeTime}</siri:RequestTimestamp>
      <siri:RequestorRef>epaper_hub</siri:RequestorRef>
      <OJPLocationInformationRequest>
        <siri:RequestTimestamp>${safeTime}</siri:RequestTimestamp>
        <siri:MessageIdentifier>LIR_1</siri:MessageIdentifier>
        <InitialInput>
          <Name>${safeQuery}</Name>
        </InitialInput>
        <Restrictions>
          <Type>stop</Type>
          <NumberOfResults>${clampedLimit}</NumberOfResults>
          <IncludePtModes>true</IncludePtModes>
        </Restrictions>
      </OJPLocationInformationRequest>
    </siri:ServiceRequest>
  </OJPRequest>
</OJP>`;
}

export function parseOjpLocationResponseXml(xmlTextInput: string): OjpStationSearchResult[] {
  const tree = parseXmlTree(xmlTextInput);
  const delivery = xmlDescendant(tree, 'OJPLocationInformationDelivery');
  if (!delivery) return [];

  const resultNodes = xmlChildren(delivery, 'PlaceResult');
  const out: Array<{ item: OjpStationSearchResult; order: number }> = [];
  const seen = new Map<string, number>();

  resultNodes.forEach((result, idx) => {
    const place = xmlChild(result, 'Place');
    if (!place) return;
    const stopPlace = xmlChild(place, 'StopPlace');
    const stopPoint = xmlChild(place, 'StopPoint');

    const stationId = (
      xmlText(xmlChild(stopPlace, 'StopPlaceRef')) ||
      xmlText(xmlChild(stopPoint, 'StopPointRef')) ||
      ''
    ).trim();
    if (!stationId) return;

    const name = (
      xmlText(xmlChild(stopPlace, 'StopPlaceName')) ||
      xmlText(xmlChild(stopPoint, 'StopPointName')) ||
      xmlText(xmlChild(place, 'Name')) ||
      stationId
    ).trim();

    const municipalityRaw = xmlText(xmlChild(place, 'TopographicPlaceName')).trim();
    const municipality =
      municipalityRaw && municipalityRaw.toLowerCase() !== name.toLowerCase()
        ? municipalityRaw
        : undefined;

    const modeNodes = xmlChildren(place, 'Mode');
    const modeSet = new Set<string>();
    for (const mn of modeNodes) {
      const ptMode = xmlText(xmlChild(mn, 'PtMode')).toLowerCase();
      if (!ptMode) continue;
      modeSet.add(OJP_MODE_LABELS[ptMode] ?? ptMode);
    }

    const probRaw = Number(xmlText(xmlChild(result, 'Probability')));
    const probability = Number.isFinite(probRaw) ? probRaw : 0;

    const item: OjpStationSearchResult = {
      stationId,
      name,
      ...(municipality ? { municipality } : {}),
      modes: [...modeSet],
      probability,
    };

    const existingIdx = seen.get(stationId);
    if (existingIdx !== undefined) {
      if (probability > out[existingIdx].item.probability) {
        out[existingIdx].item = item;
      }
      return;
    }
    seen.set(stationId, out.length);
    out.push({ item, order: idx });
  });

  out.sort((a, b) => {
    if (b.item.probability !== a.item.probability) {
      return b.item.probability - a.item.probability;
    }
    return a.order - b.order;
  });

  return out.map((x) => x.item);
}

export async function searchOjpStations(
  query: string,
  config: Partial<SwissStationboardConfig>,
  limit = 12,
  signal?: AbortSignal
): Promise<PluginLookupItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const apiKey = String(config.apiKey || DEFAULT_OPEN_TRANSPORT_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      'Open Transport Data Switzerland API key is required to search SBB stations. Configure it in Plugin Settings (Swiss Stationboard) or via OPEN_TRANSPORT_API_KEY.'
    );
  }

  const apiUrl = String(config.apiUrl || DEFAULT_OJP_API_URL).trim();
  const xmlBody = buildOjpLocationRequestXml(trimmed, limit);

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 10_000);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/xml',
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/xml',
        'User-Agent': 'epaper-hub-swiss-stationboard/2.2',
      },
      body: xmlBody,
      signal: combinedSignal,
    });
    if (!res.ok) {
      throw new Error(`OJP 2.0 API HTTP ${res.status} (${apiUrl})`);
    }
    const responseXml = await res.text();
    const results = parseOjpLocationResponseXml(responseXml);
    return results.slice(0, Math.max(1, Math.min(30, Math.round(limit)))).map((r) => ({
      value: r.stationId,
      label: r.name,
      subtitle: `${r.stationId}${r.modes.length ? ` · ${r.modes.join(', ')}` : ''}`,
      meta: {
        modes: r.modes,
        probability: r.probability,
        ...(r.municipality ? { municipality: r.municipality } : {}),
      },
    }));
  } finally {
    clearTimeout(timer);
  }
}

export function parseOjpStopEventResponseXml(xmlTextInput: string): StationboardJourney[] {
  const tree = parseXmlTree(xmlTextInput);
  const delivery = xmlDescendant(tree, 'OJPStopEventDelivery');
  if (!delivery) return [];

  const resultNodes = xmlChildren(delivery, 'StopEventResult');
  const journeys: StationboardJourney[] = [];

  for (const result of resultNodes) {
    const stopEvent = xmlChild(result, 'StopEvent') ?? result;
    const service = xmlChild(stopEvent, 'Service');
    const thisCall = xmlChild(stopEvent, 'ThisCall');

    const mode = xmlText(xmlChild(xmlChild(service, 'Mode'), 'PtMode'));
    let name =
      xmlText(xmlChild(service, 'PublishedServiceName')) ||
      xmlText(xmlChild(service, 'PublishedLineName')) ||
      '';
    if (mode === 'tram') name = `T${name}`;
    else if (mode === 'bus') name = `B${name}`;

    const journey: StationboardJourney = {
      journeyRef: xmlText(xmlChild(service, 'JourneyRef')),
      operatingDayRef: xmlText(xmlChild(service, 'OperatingDayRef')),
      name,
      origin: {
        name: xmlText(xmlChild(service, 'OriginText')),
        ref: xmlText(xmlChild(service, 'OriginStopPointRef')),
      },
      destination: {
        name: xmlText(xmlChild(service, 'DestinationText')),
        ref: xmlText(xmlChild(service, 'DestinationStopPointRef')),
      },
      stop: parseOjpCallAtStop(thisCall),
    };

    if (xmlText(xmlChild(service, 'Cancelled')) === 'true') {
      journey.cancelled = true;
    }

    const firstAttr = xmlChild(service, 'Attribute');
    if (firstAttr) {
      const attrText = xmlText(xmlChild(firstAttr, 'UserText')) || xmlText(xmlChild(firstAttr, 'Text'));
      if (attrText) journey.attribute = attrText;
    }

    journeys.push(journey);
  }

  return deduplicateJourneys(journeys);
}

export async function fetchStationDepartures(
  config: Partial<SwissStationboardConfig>,
  signal?: AbortSignal
): Promise<StationboardJourney[]> {
  const apiKey = String(config.apiKey || DEFAULT_OPEN_TRANSPORT_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      'Open Transport Data Switzerland API key is required. Obtain a free OJP 2.0 key at https://opentransportdata.swiss and configure it in Plugin Settings (Swiss Stationboard) or via OPEN_TRANSPORT_API_KEY.'
    );
  }

  const stationId = String(config.stationId || '8503000').trim();
  const apiUrl = String(config.apiUrl || DEFAULT_OJP_API_URL).trim();
  const xmlBody = buildOjpStopEventRequestXml(stationId, 'departure');

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 12_000);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/xml',
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/xml',
        'User-Agent': 'epaper-hub-swiss-stationboard/2.2',
      },
      body: xmlBody,
      signal: combinedSignal,
    });
    if (!res.ok) {
      throw new Error(`OJP 2.0 API HTTP ${res.status} (${apiUrl})`);
    }
    const responseXml = await res.text();
    return parseOjpStopEventResponseXml(responseXml);
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeStationboardPayload(
  rawJourneys: StationboardJourney[],
  config: Partial<SwissStationboardConfig>,
  now = new Date(),
  timezone = 'Europe/Zurich'
): SwissStationboardData {
  const stationId = String(config.stationId || '8503000').trim();
  const rules = parsePriorityRules(String(config.priorityRules ?? DEFAULT_PRIORITY_RULES));
  const timeWindowMin = Math.max(0, Number(config.timeWindowMinutes ?? 90));
  const nowMs = now.getTime();

  let inferredStationName = '';
  const normalized: NormalizedDeparture[] = [];

  for (const j of rawJourneys) {
    if (!inferredStationName && j.stop?.station?.name) {
      inferredStationName = j.stop.station.name;
    }
    const timeObj = j.stop?.departure ?? j.stop?.arrival;
    const plannedIso = timeObj?.planned;
    if (!plannedIso) continue;
    const plannedDate = new Date(plannedIso);
    if (Number.isNaN(plannedDate.getTime())) continue;

    const estimatedIso = timeObj?.estimated ?? null;
    const estimatedDate = estimatedIso ? new Date(estimatedIso) : null;
    const validEst = estimatedDate && !Number.isNaN(estimatedDate.getTime()) ? estimatedDate : null;
    const effectiveMs = (validEst ?? plannedDate).getTime();

    // Filter out trains that already departed > 60s ago
    if (effectiveMs < nowMs - 60_000) continue;

    const delayMinutes = validEst
      ? Math.round((validEst.getTime() - plannedDate.getTime()) / 60_000)
      : 0;

    let delayText: string | null = null;
    if (delayMinutes > 15 && validEst) {
      delayText = formatZonedHHMM(validEst, timezone);
    } else if (delayMinutes > 0) {
      delayText = `+${delayMinutes}`;
    } else if (delayMinutes < -15 && validEst) {
      delayText = formatZonedHHMM(validEst, timezone);
    } else if (delayMinutes < 0) {
      delayText = `${delayMinutes}`;
    }

    const line = formatServiceName(j.name || '');
    const destination = String(j.destination?.name || '').trim();
    const plat = getPlatformDisplay(j.stop?.platform);
    const cancelled = Boolean(j.cancelled || j.stop?.cancelled);
    const priorityRuleIndex = matchPriorityRule(line, destination, rules);

    normalized.push({
      journeyRef: j.journeyRef,
      line,
      rawName: j.name || line,
      destination,
      plannedIso,
      estimatedIso,
      plannedTime: formatZonedHHMM(plannedDate, timezone),
      estimatedTime: validEst ? formatZonedHHMM(validEst, timezone) : null,
      plannedMs: plannedDate.getTime(),
      delayMinutes,
      delayText,
      platform: plat.display,
      platformChanged: plat.isChanged,
      cancelled,
      priorityRuleIndex,
    });
  }

  normalized.sort((a, b) => a.plannedMs - b.plannedMs);

  const pickedKeys = new Set<string>();
  const keyOf = (d: NormalizedDeparture) => `${d.journeyRef}|${d.plannedIso}`;
  const priorityDepartures: NormalizedDeparture[] = [];

  for (let pass = 0; pass < 2; pass++) {
    for (let rIdx = 0; rIdx < rules.length; rIdx++) {
      const match = normalized.find(
        (d) => d.priorityRuleIndex === rIdx && !pickedKeys.has(keyOf(d))
      );
      if (match) {
        pickedKeys.add(keyOf(match));
        priorityDepartures.push(match);
      }
    }
  }
  priorityDepartures.sort((a, b) => a.plannedMs - b.plannedMs);

  const nonPriority = normalized.filter((d) => !pickedKeys.has(keyOf(d)));
  const windowCutoffMs = timeWindowMin > 0 ? nowMs + timeWindowMin * 60_000 : Infinity;
  const withinWindow = nonPriority.filter((d) => d.plannedMs <= windowCutoffMs);
  const otherDepartures = withinWindow.length >= 8 ? withinWindow : nonPriority.slice(0, 12);

  return {
    stationId,
    stationName: inferredStationName || `Station ${stationId}`,
    fetchedAt: now.toISOString(),
    priorityDepartures,
    otherDepartures,
    allDepartures: normalized,
  };
}

export function computeStationboardContentHash(data: SwissStationboardData): string {
  const project = (d: NormalizedDeparture) => ({
    line: d.line,
    dest: d.destination,
    planned: d.plannedTime,
    delay: d.delayMinutes,
    plat: d.platform,
    platChg: d.platformChanged,
    cancelled: d.cancelled,
  });

  const canonical = {
    stationId: data.stationId,
    stationName: data.stationName,
    priority: data.priorityDepartures.slice(0, 6).map(project),
    other: data.otherDepartures.slice(0, 14).map(project),
  };

  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 24);
}
