import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSingleTilePreview } from '../server/engine/pipeline.js';
import { rasterizeSvgToRgba } from '../server/engine/rasterizer.js';
import {
  DEFAULT_PRIORITY_RULES,
  buildOjpLocationRequestXml,
  buildOjpStopEventRequestXml,
  fetchStationDepartures,
  normalizeStationboardPayload,
  parseOjpLocationResponseXml,
  parseOjpStopEventResponseXml,
  searchOjpStations,
  type StationboardJourney,
  type SwissStationboardConfig,
} from '../server/plugins/swiss-stationboard/api.js';
import swissStationboardPlugin from '../server/plugins/swiss-stationboard/index.js';
import { SWISS_STATIONBOARD_MOCK_SCENARIOS } from '../server/plugins/swiss-stationboard/mocks.js';

const BASE_CONFIG: SwissStationboardConfig = {
  stationId: '8503000',
  apiUrl: 'https://api.opentransportdata.swiss/ojp20',
  apiKey: 'test-token',
  priorityRules: DEFAULT_PRIORITY_RULES,
  timeWindowMinutes: 90,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Swiss Stationboard fine-grained tiles', () => {
  it('pins IC1 -> Bern/Genève and S2 -> Zürich Flughafen without duplicating them in upcoming list and infers stationName from API', () => {
    const now = new Date('2026-12-03T06:50:00.000Z');
    const journeys: StationboardJourney[] = [
      {
        journeyRef: 'j-s2-zh',
        operatingDayRef: '2026-12-03',
        name: 'S2',
        origin: { name: 'Ziegelbrücke' },
        destination: { name: 'Zürich Flughafen' },
        stop: {
          station: { name: 'Zürich HB' },
          platform: { planned: '33' },
          departure: { planned: '2026-12-03T06:58:00Z' },
        },
      },
      {
        journeyRef: 'j-s2-ziegel',
        operatingDayRef: '2026-12-03',
        name: 'S2',
        origin: { name: 'Zürich Flughafen' },
        destination: { name: 'Ziegelbrücke' },
        stop: {
          station: { name: 'Zürich HB' },
          platform: { planned: '34' },
          departure: { planned: '2026-12-03T06:59:00Z' },
        },
      },
      {
        journeyRef: 'j-ic1-bern',
        operatingDayRef: '2026-12-03',
        name: 'IC1',
        origin: { name: 'St. Gallen' },
        destination: { name: 'Bern' },
        stop: {
          station: { name: 'Zürich HB' },
          platform: { planned: '31' },
          departure: { planned: '2026-12-03T07:02:00Z' },
        },
      },
    ];

    const normalized = normalizeStationboardPayload(journeys, BASE_CONFIG, now, 'Europe/Zurich');
    expect(normalized.stationName).toBe('Zürich HB');
    expect(normalized.priorityDepartures.map((d) => d.journeyRef)).toEqual(['j-s2-zh', 'j-ic1-bern']);
    expect(normalized.otherDepartures.map((d) => d.journeyRef)).toEqual(['j-s2-ziegel']);
    expect(normalized.priorityDepartures[0].plannedTime).toBe('07:58');
  });

  it('renders departures-list and next-departure cleanly across sizes, filterModes, and BWR/BW', async () => {
    const fixedNow = new Date('2026-12-03T06:55:00.000Z');
    const scenario = SWISS_STATIONBOARD_MOCK_SCENARIOS.find((s) => s.id === 'major-delay-cancelled')!;
    const fetched = await scenario.getData(BASE_CONFIG, { timezone: 'Europe/Zurich' });

    const rects = [
      { width: 390, height: 240 },
      { width: 200, height: 180 },
      { width: 280, height: 110 },
      { width: 150, height: 80 },
    ];

    for (const tile of swissStationboardPlugin.tiles) {
      for (const rect of rects) {
        for (const colorMode of ['bwr', 'bw'] as const) {
          const out = await renderSingleTilePreview({
            plugin: swissStationboardPlugin,
            tile,
            globalConfig: BASE_CONFIG,
            tileConfig: { locale: 'en', showPlatform: true, showHeader: true, delayRowRedMinutes: 3 },
            data: fetched.data,
            width: rect.width,
            height: rect.height,
            colorMode,
            ctx: { now: fixedNow, timezone: 'Europe/Zurich' },
          });
          expect(out.pngBuffer[0]).toBe(137);
          if (colorMode === 'bw') {
            expect(out.quant.hasColor).toBe(false);
          }
        }
      }
    }

    // Check crisp pixel text (zero mid-grey AA) on compact departures-list
    const listTile = swissStationboardPlugin.tiles.find((t) => t.id === 'departures-list')!;
    const svgOut = listTile.render(
      fetched.data,
      { width: 290, height: 150, colorMode: 'bwr', background: 'white' },
      { filterMode: 'priority', maxRows: 4, fontSize: '12', showHeader: true, showPlatform: true, delayRowRedMinutes: 3, locale: 'en' },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    expect(svgOut.kind).toBe('svg');
    if (svgOut.kind === 'svg') {
      expect(svgOut.svg).toContain('#FF0000');
      expect(svgOut.hitBoxes?.some((h) => h.fieldKey === 'headerFont')).toBe(true);
      expect(svgOut.hitBoxes?.some((h) => h.fieldKey === 'destinationFont')).toBe(true);
      expect(svgOut.hitBoxes?.some((h) => h.fieldKey === 'timeFont')).toBe(true);
      const { rgba } = rasterizeSvgToRgba(svgOut.svg, 290, 150);
      let greyCount = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        if (r === g && g === b && r > 15 && r < 240) greyCount++;
      }
      expect(greyCount).toBe(0);
    }

    // showUpdatedStamp is removed from configSchema
    expect(listTile.configSchema.some((f) => f.key === 'showUpdatedStamp')).toBe(false);

    // All 4 mock scenarios provide at least 20 items within the 90-minute default window
    for (const sc of SWISS_STATIONBOARD_MOCK_SCENARIOS) {
      const res = await sc.getData(BASE_CONFIG, { timezone: 'Europe/Zurich' });
      expect(res.data.allDepartures.length).toBeGreaterThanOrEqual(20);
      expect(res.data.priorityDepartures.length + res.data.otherDepartures.length).toBeGreaterThanOrEqual(20);
    }

    // Row height scales automatically based on selected maxRows (no 34px cap)
    const commute = await SWISS_STATIONBOARD_MOCK_SCENARIOS.find((s) => s.id === 'commute-ontime')!.getData(
      BASE_CONFIG,
      { timezone: 'Europe/Zurich' }
    );
    const out4 = listTile.render(
      commute.data,
      { width: 294, height: 428, colorMode: 'bwr', background: 'white' },
      { filterMode: 'all', maxRows: 4, showHeader: false, showPlatform: true, locale: 'en' },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const out12 = listTile.render(
      commute.data,
      { width: 294, height: 428, colorMode: 'bwr', background: 'white' },
      { filterMode: 'all', maxRows: 12, showHeader: false, showPlatform: true, locale: 'en' },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    const timeBoxes4 = out4.hitBoxes!.filter((h) => h.fieldKey === 'timeFont');
    const timeBoxes12 = out12.hitBoxes!.filter((h) => h.fieldKey === 'timeFont');
    expect(timeBoxes4).toHaveLength(4);
    expect(timeBoxes12).toHaveLength(12);
    expect(timeBoxes4[0].height).toBeGreaterThan(80);
    expect(timeBoxes4[0].height).toBeGreaterThan(timeBoxes12[0].height * 2);
  }, 40_000);

  it('builds OJP 2.0 XML requests with escaped station IDs and parses responses with dedup, delays, modes, and entities', () => {
    const reqXml = buildOjpStopEventRequestXml('8503000&test', 'departure', '2026-12-03T06:55:00.000Z');
    expect(reqXml).toContain('version="2.0"');
    expect(reqXml).toContain('<siri:StopPointRef>8503000&amp;test</siri:StopPointRef>');
    expect(reqXml).toContain('<StopEventType>departure</StopEventType>');

    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0">
  <OJPResponse>
    <siri:ServiceDelivery>
      <OJPStopEventDelivery>
        <StopEventResult>
          <StopEvent>
            <ThisCall>
              <CallAtStop>
                <siri:StopPointRef>8503000</siri:StopPointRef>
                <StopPointName><Text>Z&#252;rich HB</Text></StopPointName>
                <PlannedQuay><Text>31</Text></PlannedQuay>
                <ServiceDeparture><TimetabledTime>2026-12-03T07:02:18Z</TimetabledTime></ServiceDeparture>
              </CallAtStop>
            </ThisCall>
            <Service>
              <OperatingDayRef>2026-12-03</OperatingDayRef>
              <JourneyRef>ojp:ic1</JourneyRef>
              <Mode><PtMode>rail</PtMode></Mode>
              <PublishedServiceName><Text>IC1</Text></PublishedServiceName>
              <OriginText><Text>St. Gallen</Text></OriginText>
              <DestinationText><Text>Gen&#232;ve-A&#233;roport</Text></DestinationText>
            </Service>
          </StopEvent>
        </StopEventResult>
        <StopEventResult>
          <StopEvent>
            <ThisCall>
              <CallAtStop>
                <siri:StopPointRef>8503000</siri:StopPointRef>
                <StopPointName><Text>Zürich HB</Text></StopPointName>
                <PlannedQuay><Text>31</Text></PlannedQuay>
                <EstimatedQuay><Text>32</Text></EstimatedQuay>
                <ServiceDeparture>
                  <TimetabledTime>2026-12-03T07:02:00Z</TimetabledTime>
                  <EstimatedTime>2026-12-03T07:08:00Z</EstimatedTime>
                </ServiceDeparture>
              </CallAtStop>
            </ThisCall>
            <Service>
              <OperatingDayRef>2026-12-03</OperatingDayRef>
              <JourneyRef>ojp:ic1</JourneyRef>
              <Mode><PtMode>rail</PtMode></Mode>
              <PublishedServiceName><Text>IC1</Text></PublishedServiceName>
              <OriginText><Text>St. Gallen</Text></OriginText>
              <DestinationText><Text>Genève-Aéroport &amp; Bern</Text></DestinationText>
              <Attribute><UserText><Text>Low floor</Text></UserText></Attribute>
            </Service>
          </StopEvent>
        </StopEventResult>
        <StopEventResult>
          <StopEvent>
            <ThisCall>
              <CallAtStop>
                <siri:StopPointRef>8503000</siri:StopPointRef>
                <StopPointName><Text>Zürich HB</Text></StopPointName>
                <ServiceDeparture><TimetabledTime>2026-12-03T07:05:00Z</TimetabledTime></ServiceDeparture>
                <NotServicedStop>true</NotServicedStop>
              </CallAtStop>
            </ThisCall>
            <Service>
              <OperatingDayRef>2026-12-03</OperatingDayRef>
              <JourneyRef>ojp:t11</JourneyRef>
              <Mode><PtMode>tram</PtMode></Mode>
              <PublishedLineName><Text>11</Text></PublishedLineName>
              <OriginText><Text>Rehalp</Text></OriginText>
              <DestinationText><Text>Auzelg</Text></DestinationText>
              <Cancelled>true</Cancelled>
            </Service>
          </StopEvent>
        </StopEventResult>
        <StopEventResult>
          <StopEvent>
            <ThisCall>
              <CallAtStop>
                <siri:StopPointRef>8503000</siri:StopPointRef>
                <StopPointName><Text>Zürich HB</Text></StopPointName>
                <ServiceDeparture><TimetabledTime>2026-12-03T07:10:00Z</TimetabledTime></ServiceDeparture>
              </CallAtStop>
            </ThisCall>
            <Service>
              <OperatingDayRef>2026-12-03</OperatingDayRef>
              <JourneyRef>ojp:b31</JourneyRef>
              <Mode><PtMode>bus</PtMode></Mode>
              <PublishedServiceName><Text>31</Text></PublishedServiceName>
              <OriginText><Text>Kienastenwies</Text></OriginText>
              <DestinationText><Text>Schlieren</Text></DestinationText>
            </Service>
          </StopEvent>
        </StopEventResult>
      </OJPStopEventDelivery>
    </siri:ServiceDelivery>
  </OJPResponse>
</OJP>`;

    const journeys = parseOjpStopEventResponseXml(sampleXml);
    expect(journeys).toHaveLength(3); // duplicate ojp:ic1 merged to the higher-scoring real-time entry
    const ic1 = journeys.find((j) => j.journeyRef === 'ojp:ic1')!;
    expect(ic1.stop.platform).toEqual({ planned: '31', estimated: '32' });
    expect(ic1.stop.departure?.estimated).toBe('2026-12-03T07:08:00Z');
    expect(ic1.destination.name).toBe('Genève-Aéroport & Bern');
    expect(ic1.attribute).toBe('Low floor');

    const tram = journeys.find((j) => j.journeyRef === 'ojp:t11')!;
    expect(tram.name).toBe('T11');
    expect(tram.cancelled).toBe(true);
    expect(tram.stop.cancelled).toBe(true);

    const bus = journeys.find((j) => j.journeyRef === 'ojp:b31')!;
    expect(bus.name).toBe('B31');
  });

  it('requires an API key and sends Bearer auth header to the official OJP 2.0 endpoint', async () => {
    await expect(
      fetchStationDepartures({ stationId: '8503000', apiKey: '' })
    ).rejects.toThrow(/opentransportdata\.swiss/i);

    const fetchMock = vi.fn(async () =>
      new Response('<OJP><OJPResponse><siri:ServiceDelivery><OJPStopEventDelivery/></siri:ServiceDelivery></OJPResponse></OJP>', {
        status: 200,
        headers: { 'Content-Type': 'application/xml' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchStationDepartures({
      stationId: '8503000',
      apiUrl: 'https://api.opentransportdata.swiss/ojp20',
      apiKey: 'my-secret-ojp-token',
    });
    expect(res).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe('https://api.opentransportdata.swiss/ojp20');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer my-secret-ojp-token');
    expect(headers['Content-Type']).toBe('application/xml');
  });

  it('builds OJP 2.0 location requests, emits StopPlaceRef for station-level SLOIDs, and parses StopPlace/StopPoint results', async () => {
    // Station-level SLOID emits <StopPlaceRef>; DIDOK emits <siri:StopPointRef>
    const sloidReq = buildOjpStopEventRequestXml('ch:1:sloid:7000', 'departure', '2026-12-03T06:55:00.000Z');
    expect(sloidReq).toContain('<StopPlaceRef>ch:1:sloid:7000</StopPlaceRef>');
    const didokReq = buildOjpStopEventRequestXml('8503000', 'departure', '2026-12-03T06:55:00.000Z');
    expect(didokReq).toContain('<siri:StopPointRef>8503000</siri:StopPointRef>');

    const lirReq = buildOjpLocationRequestXml('Zürich & Bern', 10, '2026-12-03T06:55:00.000Z');
    expect(lirReq).toContain('<OJPLocationInformationRequest>');
    expect(lirReq).toContain('<Name>Zürich &amp; Bern</Name>');
    expect(lirReq).toContain('<Type>stop</Type>');
    expect(lirReq).toContain('<NumberOfResults>10</NumberOfResults>');

    const sampleResp = `<?xml version="1.0" encoding="UTF-8"?>
<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0">
  <OJPResponse>
    <siri:ServiceDelivery>
      <OJPLocationInformationDelivery>
        <PlaceResult>
          <Place>
            <StopPoint>
              <siri:StopPointRef>8503006</siri:StopPointRef>
              <StopPointName><Text>Zürich Oerlikon</Text></StopPointName>
            </StopPoint>
            <Mode><PtMode>rail</PtMode></Mode>
            <Mode><PtMode>tram</PtMode></Mode>
          </Place>
          <Probability>0.8</Probability>
        </PlaceResult>
        <PlaceResult>
          <Place>
            <StopPlace>
              <StopPlaceRef>ch:1:sloid:3000</StopPlaceRef>
              <StopPlaceName><Text>Zürich HB</Text></StopPlaceName>
            </StopPlace>
            <Mode><PtMode>rail</PtMode></Mode>
            <Mode><PtMode>tram</PtMode></Mode>
            <Mode><PtMode>bus</PtMode></Mode>
          </Place>
          <Probability>1.0</Probability>
        </PlaceResult>
        <PlaceResult>
          <Place>
            <StopPlace>
              <StopPlaceRef>ch:1:sloid:3000</StopPlaceRef>
              <StopPlaceName><Text>Zürich HB</Text></StopPlaceName>
            </StopPlace>
            <Mode><PtMode>rail</PtMode></Mode>
          </Place>
          <Probability>0.5</Probability>
        </PlaceResult>
      </OJPLocationInformationDelivery>
    </siri:ServiceDelivery>
  </OJPResponse>
</OJP>`;

    const parsed = parseOjpLocationResponseXml(sampleResp);
    expect(parsed).toHaveLength(2); // deduplicated ch:1:sloid:3000
    expect(parsed[0].stationId).toBe('ch:1:sloid:3000');
    expect(parsed[0].name).toBe('Zürich HB');
    expect(parsed[0].modes).toEqual(['Train', 'Tram', 'Bus']);
    expect(parsed[1].stationId).toBe('8503006');
    expect(parsed[1].modes).toEqual(['Train', 'Tram']);

    await expect(
      searchOjpStations('Bern', { apiKey: '' })
    ).rejects.toThrow(/API key is required/i);

    const fetchMock = vi.fn(async () =>
      new Response(sampleResp, { status: 200, headers: { 'Content-Type': 'application/xml' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    const items = await searchOjpStations('Zürich', { apiKey: 'draft-key', apiUrl: 'https://api.opentransportdata.swiss/ojp20' }, 5);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      value: 'ch:1:sloid:3000',
      label: 'Zürich HB',
      subtitle: 'ch:1:sloid:3000 · Train, Tram, Bus',
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer draft-key');
  });
});
