import { CdmServerService, cdmVersionProblem, parseDepAirport, parseMasters, startupFrequencies } from './cdm-server.service';

// Trimmed from GET https://viffsys.up.railway.app/ifps/depAirport?airport=EDDF on 2026-10-24.
const response = [
  {
    callsign: 'QTR2G',
    eobt: '1505',
    tobt: '1505',
    ctot: '1526',
    atot: '',
    atfcmData: { mostPenalisingRegulation: 'LB-VARNA-O' },
    cdmData: { tobt: '150500', tsat: '150500', ttot: '152600', ctot: '1526', asrt: '' },
  },
  {
    callsign: 'DLH590',
    eobt: '1444',
    tobt: '1444',
    ctot: '',
    cdmSts: 'REA', // fields of 2026-11-22
    atfcmData: { mostPenalisingRegulation: '' },
    cdmData: { tobt: '144400', tsat: '144400', ttot: '145800', ctot: '', asrt: '1443', confirmed: true },
  },
  {
    callsign: 'DLH9922',
    eobt: '1445',
    tobt: '1445',
    ctot: '',
    atfcmData: { mostPenalisingRegulation: '' },
    cdmData: { tobt: '', tsat: '', ttot: '', ctot: '', asrt: '' },
  },
  { callsign: 'GEC8160', ctot: '1530', atfcmData: { mostPenalisingRegulation: 'EDDF25' } }, // no cdmData block
  { noCallsign: true },
];

describe('parseDepAirport', () => {
  const flights = parseDepAirport(response);

  it('reads CDM times as HHMM and the CTOT with its regulation', () => {
    expect(flights.get('QTR2G')).toEqual({ tobt: '1505', tsat: '1505', ttot: '1526', ctot: '1526', regulation: 'LB-VARNA-O' });
    expect(flights.get('DLH590')).toEqual({
      tobt: '1444',
      tsat: '1444',
      ttot: '1458',
      asrt: '1443',
      status: 'REA',
    });
  });

  it('falls back to the top-level CTOT', () => {
    expect(flights.get('GEC8160')).toEqual({ ctot: '1530', regulation: 'EDDF25' });
  });

  it('leaves out flights without any time and malformed entries', () => {
    expect(flights.has('DLH9922')).toBe(false);
    expect(flights.size).toBe(3);
  });

  it('reads a de-icing request, only a real true counts', () => {
    const get = (reqDeIce: unknown) => parseDepAirport([{ callsign: 'A', cdmData: { reqDeIce } }]).get('A');
    expect(get(true)).toEqual({ deIceRequested: true });
    expect(get(false)).toBeUndefined();
    expect(get('true')).toBeUndefined();
  });

  it('copes with a non-array answer', () => {
    expect(parseDepAirport({ error: 'x' }).size).toBe(0);
  });

  it('reads the VDGS request until take-off', () => {
    const f = parseDepAirport([
      { callsign: 'A1', atot: '', cdmData: { request: 'STUP' } },
      { callsign: 'A2', cdmData: { request: 'CLR-121.855' } },
      { callsign: 'A3', atot: '1512', cdmData: { request: 'TAXI' } },
    ]);
    expect(f.get('A1')).toEqual({ request: 'STUP' });
    expect(f.get('A2')).toEqual({ request: 'CLR-121.855' });
    expect(f.has('A3')).toBe(false);
  });
});

describe('startupFrequencies', () => {
  const xml = `<CDM>
    <StartupFrequencies>
      <Airport icao="EDDF"><Frequency value="121.855" /><Frequency value=" 121.955 "/></Airport>
      <Airport icao="eddm"><Frequency value="121.705" /></Airport>
    </StartupFrequencies></CDM>`;
  it('takes the frequencies of one airport', () => {
    expect(startupFrequencies(xml, 'EDDF')).toEqual(['121.855', '121.955']);
    expect(startupFrequencies(xml, 'EDDM')).toEqual(['121.705']);
    expect(startupFrequencies(xml, 'EDDL')).toEqual([]);
    expect(startupFrequencies('<CDM/>', 'EDDF')).toEqual([]);
  });
});

describe('CdmServerService.boost', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });

  it('fetches on snapshots for a while after a CDM function, throttled', async () => {
    jest.useFakeTimers({ now: 100_000, doNotFake: ['nextTick', 'setImmediate'] });
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => [] });
    global.fetch = fetchMock as unknown as typeof fetch;
    const cdm = new CdmServerService();
    cdm.track('EDDF');

    cdm.refreshSoon('EDDF', []); // nothing stale, no boost
    expect(fetchMock).not.toHaveBeenCalled();

    cdm.boost('EDDF');
    cdm.refreshSoon('EDDF', []);
    cdm.refreshSoon('EDDF', []); // within 4 s
    expect(fetchMock).toHaveBeenCalledTimes(1);

    jest.setSystemTime(105_000);
    cdm.refreshSoon('EDDF', []);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    jest.setSystemTime(125_000); // boost over
    cdm.refreshSoon('EDDF', []);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('CDM masters', () => {
  it('reads GET /airport into stations per airport and drops what is not two plain strings', () => {
    // trimmed from GET https://api.viffsys.com/airport on 2026-11-28
    const masters = parseMasters([
      { _id: '6b0a', icao: 'EDDH', position: 'EDDH_E_GND', createdAt: '2026-11-28T11:58:54.288Z', __v: 0 },
      { icao: 'ekch', position: 'FlightStrips' },
      { icao: 'EDDF', position: 'EDDF__DEL' },
      { icao: 'EDDF', position: 'EDDF__DEL' },
      { icao: 'EDDF', position: 'EDDF_TWR' },
      { icao: 'EDDM', position: 42 },
      { icao: 'TOO_LONG', position: 'X_TWR' },
      null,
    ]);
    expect(masters).toEqual(
      new Map([
        ['EDDH', ['EDDH_E_GND']],
        ['EKCH', ['FLIGHTSTRIPS']],
        ['EDDF', ['EDDF__DEL', 'EDDF_TWR']],
      ]),
    );
    expect(parseMasters({ error: 'x' })).toEqual(new Map());
  });

  it('knows no master before the first answer and none for an unlisted airport after it', () => {
    const cdm = new CdmServerService();
    expect(cdm.masterOf('EDDF')).toBeUndefined();
    cdm.setMasters(new Map([['EDDH', ['EDDH_E_GND']]]));
    expect(cdm.masterOf('EDDF')).toEqual([]);
    expect(cdm.masterOf('EDDH')).toEqual(['EDDH_E_GND']);
  });
});

describe('cdmVersionProblem', () => {
  it('runs the CDM functions of the versions checked against the CDM source, startupClear from 2.32', () => {
    expect(cdmVersionProblem('2.32b')).toBeUndefined();
    expect(cdmVersionProblem('2.32.1b', 'startupClear')).toBeUndefined();
    expect(cdmVersionProblem('2.29.5.3', 'setTobt')).toBeUndefined();
    expect(cdmVersionProblem('2.30.3', 'startupClear')).toBe('startupClear needs CDM plugin 2.32 or newer, 2.30.3 is loaded');
    expect(cdmVersionProblem('2.29')).toBe('CDM plugin 2.29 is too old, Delivery needs 2.29.1 or newer');
    expect(cdmVersionProblem('2.33')).toBe('CDM plugin 2.33 is not known to Delivery yet (known up to 2.32.x)');
    expect(cdmVersionProblem('3.0')).toMatch(/not known/);
    expect(cdmVersionProblem('')).toBe('CDM plugin not loaded or its version not recognised');
    expect(cdmVersionProblem('beta')).toMatch(/not recognised/);
  });
});
