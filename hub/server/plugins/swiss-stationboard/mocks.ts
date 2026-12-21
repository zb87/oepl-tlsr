import type { PluginMockScenario } from '../sdk.js';
import {
  computeStationboardContentHash,
  normalizeStationboardPayload,
  type StationboardJourney,
  type SwissStationboardConfig,
  type SwissStationboardData,
} from './api.js';

function makeMockJourney(opts: {
  id: string;
  name: string;
  origin: string;
  destination: string;
  plannedIso: string;
  estimatedIso?: string;
  platformPlanned: string;
  platformEstimated?: string;
  cancelled?: boolean;
}): StationboardJourney {
  return {
    journeyRef: `mock:${opts.id}`,
    operatingDayRef: '2026-12-03',
    name: opts.name,
    origin: { name: opts.origin },
    destination: { name: opts.destination },
    stop: {
      station: { name: 'Zürich HB' },
      platform: {
        planned: opts.platformPlanned,
        estimated: opts.platformEstimated,
      },
      departure: {
        planned: opts.plannedIso,
        estimated: opts.estimatedIso,
      },
      cancelled: opts.cancelled,
    },
    cancelled: opts.cancelled,
  };
}

function addMinutesIso(base: Date, minutes: number): string {
  return new Date(base.getTime() + minutes * 60_000).toISOString();
}

interface ExtraSpec {
  id: string;
  name: string;
  origin: string;
  destination: string;
  offsetMin: number;
  delayMin?: number;
  platform: string;
  platformChangedTo?: string;
  cancelled?: boolean;
}

function buildExtraJourneys(base: Date, prefix: string, specs: ExtraSpec[]): StationboardJourney[] {
  return specs.map((s) =>
    makeMockJourney({
      id: `${prefix}-${s.id}`,
      name: s.name,
      origin: s.origin,
      destination: s.destination,
      plannedIso: addMinutesIso(base, s.offsetMin),
      estimatedIso: s.delayMin ? addMinutesIso(base, s.offsetMin + s.delayMin) : undefined,
      platformPlanned: s.platform,
      platformEstimated: s.platformChangedTo,
      cancelled: s.cancelled,
    })
  );
}

const STANDARD_FOLLOWUP_TRAINS: ExtraSpec[] = [
  { id: 'f1', name: 'S8', origin: 'Winterthur', destination: 'Zürich HB', offsetMin: 24, platform: '41' },
  { id: 'f2', name: 'IR36', origin: 'Basel SBB', destination: 'Zürich HB', offsetMin: 27, platform: '12' },
  { id: 'f3', name: 'IC3', origin: 'Chur', destination: 'Basel SBB', offsetMin: 29, platform: '9' },
  { id: 'f4', name: 'S2', origin: 'Zürich Flughafen', destination: 'Ziegelbrücke', offsetMin: 31, platform: '34' },
  { id: 'f5', name: 'S8', origin: 'Zürich HB', destination: 'Winterthur', offsetMin: 36, platform: '42' },
  { id: 'f6', name: 'S12', origin: 'Brugg AG', destination: 'Winterthur', offsetMin: 39, platform: '33' },
  { id: 'f7', name: 'IC8', origin: 'Brig', destination: 'Romanshorn', offsetMin: 41, platform: '14' },
  { id: 'f8', name: 'IC5', origin: 'Lausanne', destination: 'St. Gallen', offsetMin: 46, platform: '11' },
  { id: 'f9', name: 'IR36', origin: 'Zürich HB', destination: 'Basel SBB', offsetMin: 49, platform: '12' },
  { id: 'f10', name: 'IC1', origin: 'St. Gallen', destination: 'Bern', offsetMin: 52, platform: '31' },
  { id: 'f11', name: 'S2', origin: 'Ziegelbrücke', destination: 'Zürich Flughafen', offsetMin: 58, platform: '33' },
  { id: 'f12', name: 'S12', origin: 'Winterthur', destination: 'Brugg AG', offsetMin: 61, platform: '34' },
  { id: 'f13', name: 'S8', origin: 'Zürich HB', destination: 'Winterthur', offsetMin: 66, platform: '42' },
  { id: 'f14', name: 'IC3', origin: 'Basel SBB', destination: 'Chur', offsetMin: 69, platform: '9' },
  { id: 'f15', name: 'IC5', origin: 'St. Gallen', destination: 'Lausanne', offsetMin: 73, platform: '11' },
  { id: 'f16', name: 'IR36', origin: 'Basel SBB', destination: 'Zürich HB', offsetMin: 76, platform: '12' },
  { id: 'f17', name: 'IC8', origin: 'Romanshorn', destination: 'Brig', offsetMin: 80, platform: '14' },
  { id: 'f18', name: 'S2', origin: 'Zürich Flughafen', destination: 'Ziegelbrücke', offsetMin: 84, platform: '34' },
];

// Base time: 2026-12-03T07:55:00+01:00 = 2026-12-03T06:55:00Z
const MOCK_NOW = new Date('2026-12-03T06:55:00.000Z');

export const SWISS_STATIONBOARD_MOCK_SCENARIOS: PluginMockScenario<
  SwissStationboardConfig,
  SwissStationboardData
>[] = [
  {
    id: 'commute-ontime',
    label: 'Workday Morning (On-time IC1 & S2)',
    getData(cfg, ctx) {
      const journeys: StationboardJourney[] = [
        makeMockJourney({
          id: 'ic1-bern-1',
          name: 'IC1',
          origin: 'St. Gallen',
          destination: 'Genève-Aéroport',
          plannedIso: '2026-12-03T06:58:00Z',
          estimatedIso: '2026-12-03T06:58:00Z',
          platformPlanned: '31',
        }),
        makeMockJourney({
          id: 's8-win',
          name: 'S8',
          origin: 'Zürich HB',
          destination: 'Winterthur',
          plannedIso: '2026-12-03T07:01:00Z',
          platformPlanned: '42',
        }),
        makeMockJourney({
          id: 's2-zrh-1',
          name: 'S2',
          origin: 'Ziegelbrücke',
          destination: 'Zürich Flughafen',
          plannedIso: '2026-12-03T07:02:00Z',
          platformPlanned: '33',
        }),
        makeMockJourney({
          id: 'ic3-chur',
          name: 'IC3',
          origin: 'Basel SBB',
          destination: 'Chur',
          plannedIso: '2026-12-03T07:06:00Z',
          platformPlanned: '9',
        }),
        makeMockJourney({
          id: 'ir36-bs',
          name: 'IR36',
          origin: 'Zürich HB',
          destination: 'Basel SBB',
          plannedIso: '2026-12-03T07:11:00Z',
          platformPlanned: '12',
        }),
        makeMockJourney({
          id: 's12-win',
          name: 'S12',
          origin: 'Brugg AG',
          destination: 'Winterthur',
          plannedIso: '2026-12-03T07:13:00Z',
          platformPlanned: '34',
        }),
        makeMockJourney({
          id: 'ic8-brig',
          name: 'IC8',
          origin: 'Romanshorn',
          destination: 'Brig',
          plannedIso: '2026-12-03T07:15:00Z',
          platformPlanned: '14',
        }),
        makeMockJourney({
          id: 'ic1-bern-2',
          name: 'IC1',
          origin: 'St. Gallen',
          destination: 'Bern',
          plannedIso: '2026-12-03T07:28:00Z',
          platformPlanned: '31',
        }),
        ...buildExtraJourneys(MOCK_NOW, 'commute', STANDARD_FOLLOWUP_TRAINS),
      ];
      const data = normalizeStationboardPayload(journeys, cfg, MOCK_NOW, ctx.timezone);
      const contentHash = computeStationboardContentHash(data);
      return { data, contentHash, summary: `${data.stationName}: ${data.allDepartures.length} departures` };
    },
  },
  {
    id: 'minor-delays',
    label: 'Minor Delays (+1 to +3 min, red +x only)',
    getData(cfg, ctx) {
      const journeys: StationboardJourney[] = [
        makeMockJourney({
          id: 'ic1-bern-d2',
          name: 'IC1',
          origin: 'St. Gallen',
          destination: 'Genève-Aéroport',
          plannedIso: '2026-12-03T06:58:00Z',
          estimatedIso: '2026-12-03T07:00:00Z', // +2
          platformPlanned: '31',
        }),
        makeMockJourney({
          id: 's2-zrh-d3',
          name: 'S2',
          origin: 'Ziegelbrücke',
          destination: 'Zürich Flughafen',
          plannedIso: '2026-12-03T07:02:00Z',
          estimatedIso: '2026-12-03T07:05:00Z', // +3
          platformPlanned: '33',
        }),
        makeMockJourney({
          id: 's8-win-d1',
          name: 'S8',
          origin: 'Zürich HB',
          destination: 'Winterthur',
          plannedIso: '2026-12-03T07:01:00Z',
          estimatedIso: '2026-12-03T07:02:00Z', // +1
          platformPlanned: '42',
        }),
        makeMockJourney({
          id: 'ic3-chur',
          name: 'IC3',
          origin: 'Basel SBB',
          destination: 'Chur',
          plannedIso: '2026-12-03T07:04:00Z',
          platformPlanned: '9',
        }),
        makeMockJourney({
          id: 'ir36-bs-d2',
          name: 'IR36',
          origin: 'Zürich HB',
          destination: 'Basel SBB',
          plannedIso: '2026-12-03T07:11:00Z',
          estimatedIso: '2026-12-03T07:13:00Z', // +2
          platformPlanned: '12',
        }),
        makeMockJourney({
          id: 's12-win',
          name: 'S12',
          origin: 'Brugg AG',
          destination: 'Winterthur',
          plannedIso: '2026-12-03T07:13:00Z',
          platformPlanned: '34',
        }),
        makeMockJourney({
          id: 'ic8-brig',
          name: 'IC8',
          origin: 'Romanshorn',
          destination: 'Brig',
          plannedIso: '2026-12-03T07:17:00Z',
          platformPlanned: '14',
        }),
        ...buildExtraJourneys(
          MOCK_NOW,
          'minor',
          STANDARD_FOLLOWUP_TRAINS.map((s, idx) =>
            idx % 4 === 0 ? { ...s, delayMin: (idx % 3) + 1 } : s
          )
        ),
      ];
      const data = normalizeStationboardPayload(journeys, cfg, MOCK_NOW, ctx.timezone);
      const contentHash = computeStationboardContentHash(data);
      return { data, contentHash, summary: `${data.stationName}: minor delays (+1..+3)` };
    },
  },
  {
    id: 'major-delay-cancelled',
    label: 'Major Delay (>3 min, full red row) + Platform Change',
    getData(cfg, ctx) {
      const journeys: StationboardJourney[] = [
        makeMockJourney({
          id: 'ic1-bern-d6',
          name: 'IC1',
          origin: 'St. Gallen',
          destination: 'Genève-Aéroport',
          plannedIso: '2026-12-03T06:58:00Z',
          estimatedIso: '2026-12-03T07:04:00Z', // +6 -> whole row red
          platformPlanned: '31',
          platformEstimated: '32',
        }),
        makeMockJourney({
          id: 's2-zrh-d2',
          name: 'S2',
          origin: 'Ziegelbrücke',
          destination: 'Zürich Flughafen',
          plannedIso: '2026-12-03T07:02:00Z',
          estimatedIso: '2026-12-03T07:04:00Z', // +2 -> +2 red only
          platformPlanned: '33',
        }),
        makeMockJourney({
          id: 's8-win-canc',
          name: 'S8',
          origin: 'Zürich HB',
          destination: 'Winterthur',
          plannedIso: '2026-12-03T07:01:00Z',
          platformPlanned: '42',
          cancelled: true,
        }),
        makeMockJourney({
          id: 'ic3-chur-d5',
          name: 'IC3',
          origin: 'Basel SBB',
          destination: 'Chur',
          plannedIso: '2026-12-03T07:06:00Z',
          estimatedIso: '2026-12-03T07:11:00Z', // +5 -> whole row red
          platformPlanned: '9',
        }),
        makeMockJourney({
          id: 'ir36-bs',
          name: 'IR36',
          origin: 'Zürich HB',
          destination: 'Basel SBB',
          plannedIso: '2026-12-03T07:11:00Z',
          platformPlanned: '12',
        }),
        makeMockJourney({
          id: 's12-win',
          name: 'S12',
          origin: 'Brugg AG',
          destination: 'Winterthur',
          plannedIso: '2026-12-03T07:13:00Z',
          platformPlanned: '34',
        }),
        ...buildExtraJourneys(
          MOCK_NOW,
          'major',
          STANDARD_FOLLOWUP_TRAINS.map((s, idx) => {
            if (idx === 2) return { ...s, delayMin: 5, platformChangedTo: '10' };
            if (idx === 6) return { ...s, cancelled: true };
            if (idx === 10) return { ...s, delayMin: 7 };
            return s;
          })
        ),
      ];
      const data = normalizeStationboardPayload(journeys, cfg, MOCK_NOW, ctx.timezone);
      const contentHash = computeStationboardContentHash(data);
      return { data, contentHash, summary: `${data.stationName}: +6m IC1 & cancelled S8` };
    },
  },
  {
    id: 'weekend-bern',
    label: 'Weekend Morning (IC1 → Bern Highlight)',
    getData(cfg, ctx) {
      const weekendNow = new Date('2026-12-05T05:27:00.000Z'); // 06:27 CET
      const journeys: StationboardJourney[] = [
        makeMockJourney({
          id: 'ic1-bern-wknd',
          name: 'IC1',
          origin: 'St. Gallen',
          destination: 'Bern',
          plannedIso: '2026-12-05T05:31:00Z',
          estimatedIso: '2026-12-05T05:32:00Z', // +1
          platformPlanned: '31',
        }),
        makeMockJourney({
          id: 's2-zrh-wknd',
          name: 'S2',
          origin: 'Ziegelbrücke',
          destination: 'Zürich Flughafen',
          plannedIso: '2026-12-05T05:38:00Z',
          platformPlanned: '33',
        }),
        makeMockJourney({
          id: 's2-ziegel-wknd',
          name: 'S2',
          origin: 'Zürich Flughafen',
          destination: 'Ziegelbrücke',
          plannedIso: '2026-12-05T05:39:00Z',
          platformPlanned: '34',
        }),
        makeMockJourney({
          id: 'ic3-chur-wknd',
          name: 'IC3',
          origin: 'Basel SBB',
          destination: 'Chur',
          plannedIso: '2026-12-05T05:42:00Z',
          platformPlanned: '9',
        }),
        ...buildExtraJourneys(weekendNow, 'wknd', STANDARD_FOLLOWUP_TRAINS),
      ];
      const data = normalizeStationboardPayload(journeys, cfg, weekendNow, ctx.timezone);
      const contentHash = computeStationboardContentHash(data);
      return { data, contentHash, summary: `${data.stationName}: weekend IC1 → Bern` };
    },
  },
];
