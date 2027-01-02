import { PluginFlight } from '../gateway/protocol';
import {
  buildRoute,
  canStartUp,
  compareVersions,
  equipment,
  minutesUntil,
  parseCdm,
  requestLabels,
  requestsEndedBy,
  rnavCapable,
  startupDefault,
  toEngineFlight,
  vsidProblem,
  vsidRequestProblem,
  withoutVsidReq,
} from './flight';

describe('requestLabels', () => {
  it('numbers each request type by age, runway requests per runway', () => {
    const f = (callsign: string, type: string, since: number, rwy = '25C') => ({ callsign, rwy, vsidReq: { type, since } });
    const labels = requestLabels([
      f('A', 'clearance', 200),
      f('B', 'clearance', 100),
      f('C', 'startup', 300),
      f('D', 'rwy startup', 400, '18'),
      f('E', 'rwy startup', 500, '25C'),
      { callsign: 'F', rwy: '25C' },
    ]);
    expect(Object.fromEntries(labels)).toEqual({ A: 'C2', B: 'C1', C: 'S1', D: 'R1', E: 'R1' });
  });

  it('counts runway start-ups in the start-up queue like vSID 0.16', () => {
    const f = (callsign: string, type: string, since: number, rwy: string) => ({ callsign, rwy, vsidReq: { type, since } });
    const dlh2 = f('DLH2', 'rwy startup', 200, '25C');
    const dlh3 = f('DLH3', 'startup', 300, '25C');
    expect(Object.fromEntries(requestLabels([f('DLH1', 'rwy startup', 100, '18'), dlh2, dlh3]))).toEqual({
      DLH1: 'R1',
      DLH2: 'R1',
      DLH3: 'S3',
    });
    // DLH1 "No Req": DLH3 moves up
    expect(Object.fromEntries(requestLabels([{ callsign: 'DLH1', rwy: '18' }, dlh2, dlh3]))).toEqual({ DLH2: 'R1', DLH3: 'S2' });
    // a runway departure has no airport-wide queue
    expect(requestLabels([f('A', 'rwy departure', 100, '18'), f('B', 'startup', 200, '18')]).get('B')).toBe('S1');
  });

  it('queues runway departures over combined runways like vSID 0.16', () => {
    const f = (callsign: string, since: number, rwy: string) => ({ callsign, rwy, vsidReq: { type: 'rwy departure', since } });
    const labels = requestLabels(
      [f('A', 300, '25C'), f('B', 100, '25L'), f('C', 200, '18'), f('D', 300, '25c'), f('E', 50, '07C')],
      [['25L', '25C']],
    );
    // equal times: vSID puts the higher callsign first
    expect(Object.fromEntries(labels)).toEqual({ A: 'D3', B: 'D1', C: 'D1', D: 'D2', E: 'D1' });
  });
});

describe('requestsEndedBy', () => {
  const f = (type: string, groundState = '', cleared = false, since = 100) => ({
    callsign: 'DLH1',
    cleared,
    groundState,
    vsidReq: { type, since },
  });
  const ended = (prev: ReturnType<typeof f>, next: ReturnType<typeof f>) => Object.fromEntries(requestsEndedBy([prev], [next]));

  it('ends a request like vSID 0.16 when ES moves the flight on', () => {
    expect(ended(f('clearance'), f('clearance', '', true))).toEqual({ DLH1: 100 });
    expect(ended(f('startup'), f('startup', 'ST-UP'))).toEqual({ DLH1: 100 });
    expect(ended(f('rwy startup'), f('rwy startup', 'ST-UP'))).toEqual({ DLH1: 100 });
    expect(ended(f('pushback', 'ST-UP'), f('pushback', 'PUSH'))).toEqual({ DLH1: 100 });
    expect(ended(f('taxi', 'PUSH'), f('taxi', 'TAXI'))).toEqual({ DLH1: 100 });
    expect(ended(f('rwy departure', 'LINEUP'), f('rwy departure', 'DEPA'))).toEqual({ DLH1: 100 });
  });

  it('keeps a request the change does not end, as vSID does', () => {
    expect(ended(f('pushback'), f('pushback', 'ST-UP'))).toEqual({}); // #34: start-up keeps a pushback request
    expect(ended(f('pushback', 'ST-UP'), f('pushback', 'TAXI'))).toEqual({}); // only the change into PUSH ends it
    expect(ended(f('taxi', 'TAXI'), f('taxi', 'TAXI'))).toEqual({}); // no change
    expect(ended(f('clearance', '', true), f('clearance', '', true))).toEqual({});
  });

  it('keeps a request made with the change, it was not there before', () => {
    expect(ended({ ...f('taxi', 'PUSH'), vsidReq: undefined } as never, f('taxi', 'TAXI'))).toEqual({});
    expect(ended(f('pushback', 'PUSH', false, 50), f('taxi', 'TAXI'))).toEqual({});
    expect(Object.fromEntries(requestsEndedBy([], [f('taxi', 'TAXI')]))).toEqual({});
  });
});

describe('canStartUp', () => {
  it('until start-up, also on block after a previous flight', () => {
    expect(['', 'ONFREQ', 'DE-ICE', 'PARK'].every(canStartUp)).toBe(true);
    expect(['ST-UP', 'PUSH', 'TAXI', 'LINEUP', 'DEPA', 'TXIN'].some(canStartUp)).toBe(false);
  });
});

describe('startupDefault', () => {
  const now = new Date('2026-10-25T23:58:00Z');

  it('holds start-up without a TSAT', () => {
    expect(startupDefault(undefined, now)).toEqual({ approved: false, reason: 'no TSAT' });
    expect(startupDefault({ tobt: '2358' }, now)).toEqual({ approved: false, reason: 'no TSAT' });
  });

  it('approves inside the TSAT window', () => {
    expect(startupDefault({ tsat: '0003' }, now).approved).toBe(true); // 5 min, across midnight
    expect(startupDefault({ tsat: '2353' }, now).approved).toBe(true); // 5 min ago
  });

  it('holds start-up once the TSAT window has passed', () => {
    expect(startupDefault({ tsat: '2352' }, now)).toEqual({ approved: false, reason: 'TSAT 2352Z expired' });
  });

  it('holds start-up while the TSAT is further away', () => {
    expect(startupDefault({ tsat: '0004' }, now)).toEqual({ approved: false, reason: 'TSAT 0004Z in 6 min' });
    expect(minutesUntil('2350', now)).toBe(-8);
  });
});

describe('parseCdm', () => {
  it('reads the CDM plugin annotation ASRT/TSAC/TOBT/TSAT/TTOT/deIce/ecfmpId/manualCtot/CTOC/setBy', () => {
    expect(parseCdm('/1405/1400/1405/1418//EU123//1430/')).toEqual({
      tsac: '1405',
      tobt: '1400',
      tsat: '1405',
      ttot: '1418',
      ecfmpId: 'EU123',
      ctot: '1430',
    });
  });

  it('reads who set the TOBT, anything but P and A counts as nobody', () => {
    expect(parseCdm('//1400///////P//')?.tobtSetBy).toBe('P');
    expect(parseCdm('//1400///////A')?.tobtSetBy).toBe('A');
    expect(parseCdm('//1400///////X')?.tobtSetBy).toBeUndefined();
    expect(parseCdm('//1400/////////')?.tobtSetBy).toBeUndefined();
  });

  it('cuts seconds and prefers a manual CTOT', () => {
    expect(parseCdm('140230//140000/////1500/1430/')).toMatchObject({ asrt: '1402', tobt: '1400', ctot: '1500' });
  });

  it('takes 4- and 6-digit times side by side and drops anything shorter or longer (CDM slave data)', () => {
    // as a CDM slave shows them: TSAT from the server (HHMM), TTOT from the master (HHMMSS), a broken TSAC
    expect(parseCdm('/21/2100/2105/211800//////A')).toMatchObject({ tobt: '2100', tsat: '2105', ttot: '2118' });
    expect(parseCdm('/21/2100/2105/211800//////A')?.tsac).toBeUndefined();
    expect(parseCdm('//2100/21050//')).toMatchObject({ tobt: '2100' });
    expect(parseCdm('//2100/21050//')?.tsat).toBeUndefined();
  });

  it('ignores empty or foreign annotations', () => {
    expect(parseCdm(undefined)).toBeUndefined();
    expect(parseCdm('')).toBeUndefined();
    expect(parseCdm('///////////')).toBeUndefined();
    expect(parseCdm('ON STAND A12')).toBeUndefined();
  });
});

describe('toEngineFlight', () => {
  const base = {
    callsign: 'X',
    origin: 'EDDF',
    dest: 'ZZZZ',
    acftType: 'C172',
    wtc: 'L',
    engineCount: 1,
    engineType: 'P',
    capabilities: '',
    acftInfo: 'C172/L-VGD/C',
    route: 'VFR',
    sid: '',
    rwy: '',
    squawk: '7000',
    clearedAlt: 0,
    rfl: 1500,
    cleared: false,
    groundState: '',
  } as PluginFlight;

  it('marks VFR plans, treats I and a missing plan type as IFR', () => {
    expect(toEngineFlight({ ...base, planType: 'V' }).vfr).toBe(true);
    expect(toEngineFlight({ ...base, planType: 'I' }).vfr).toBe(false);
    expect(toEngineFlight(base).vfr).toBe(false);
  });
});

describe('equipment and RNAV (as vSID)', () => {
  const acft = (acftType: string, capabilities: string, acftInfo: string) => ({ acftType, capabilities, acftInfo });

  it('reads item 10a of ICAO plans; any of A, B, G, R, I counts as RNAV', () => {
    expect(equipment(acft('A320', '?', 'A320/M-SDE2E3FGHIJ1RWXY/LB1'))).toBe('SDE2E3FGHIJ1RWXY');
    expect(rnavCapable(equipment(acft('C172', '?', 'C172/L-SDFGY/S')), '')).toBe(true); // G
    expect(rnavCapable('SDFHY', '')).toBe(false);
    expect(rnavCapable('SDFHY', 'D1')).toBe(true); // PBN in the remarks
  });

  it('falls back to the FAA capability letter, unknown letters count as fully equipped', () => {
    expect(equipment(acft('B744', 'A', 'H/B744/A'))).toBe('SDF');
    expect(rnavCapable(equipment(acft('B744', 'A', 'H/B744/A')), '')).toBe(false);
    expect(equipment(acft('B738', 'L', 'B738'))).toBe('SDE2E3FGIJ1RWY');
    expect(equipment(acft('B738', 'Q', 'B738'))).toBe('SDE2E3FGIJ1RWY');
  });

  it('types on the RNAV list are RNAV whatever they file; unknown equipment passes the RNAV check', () => {
    expect(equipment(acft('B738', 'A', 'B738/M-SDFHY/S'), new Set(['B738']))).toBe('SDE2E3FGIJ1RWY');
    expect(rnavCapable(equipment(acft('A320', '?', '')), '')).toBe(true);
  });
});

describe('buildRoute', () => {
  const route = 'CINDY Z74 HAREM T104 ROKIL ROKI1B';

  it('puts SID/RWY in front', () => {
    expect(buildRoute(route, 'CINDY8S', '18', 'EDDF')).toBe('CINDY8S/18 CINDY Z74 HAREM T104 ROKIL ROKI1B');
  });

  it('replaces an existing SID, with or without runway', () => {
    expect(buildRoute(`CINDY7S/18 ${route}`, 'CINDY8S', '18', 'EDDF')).toBe(`CINDY8S/18 ${route}`);
    expect(buildRoute(`CINDY7S ${route}`, 'CINDY8S', '18', 'EDDF')).toBe(`CINDY8S/18 ${route}`);
  });

  it('drops origin tokens', () => {
    expect(buildRoute(`EDDF/25C ${route}`, 'CINDY8S', '18', 'EDDF')).toBe(`CINDY8S/18 ${route}`);
    expect(buildRoute(`EDDF ${route}`, 'CINDY8S', '18', 'EDDF')).toBe(`CINDY8S/18 ${route}`);
  });

  it('keeps speed/level groups and normal points', () => {
    expect(buildRoute(`N0450F350 ${route}`, 'CINDY8S', '18', 'EDDF')).toBe(`CINDY8S/18 N0450F350 ${route}`);
  });

  it('rejects unresolved SID names and bad runways', () => {
    expect(() => buildRoute(route, 'CINDY?S', '18', 'EDDF')).toThrow();
    expect(() => buildRoute(route, 'CINDY8S', 'XX', 'EDDF')).toThrow();
  });
});

describe('withoutVsidReq', () => {
  it('drops a vSID request broadcast (vSID or the CDM plugin, any case) and keeps the rest', () => {
    expect(withoutVsidReq('.VSID_REQ_STARTUP/1795809174')).toBe('');
    expect(withoutVsidReq('.vsid_req_No Req/1795809360')).toBe('');
    expect(withoutVsidReq('.vsid_req_RWY Departure/17958')).toBe('');
    expect(withoutVsidReq('WAIT FOR TUG')).toBe('WAIT FOR TUG');
    expect(withoutVsidReq('TUG .VSID_REQ_TAXI/1795809174')).toBe('TUG');
    expect(withoutVsidReq('')).toBe('');
    expect(withoutVsidReq('TUG .vsid_req_No Req')).toBe('TUG'); // like the plugin: no time, up to the end
  });
});

describe('plugin versions', () => {
  it('compares versions as read from CDM.dll / vSID.dll, a shorter b covering its patch releases', () => {
    expect(compareVersions('2.32.1b', '2.32')).toBe(0);
    expect(compareVersions('2.31', '2.32')).toBe(-1);
    expect(compareVersions('0.16.0', '0.15.0.1')).toBe(1);
    expect(compareVersions('', '0.16')).toBeUndefined();
  });

  it('says why the request sync with vSID may fail, nothing without vSID', () => {
    expect(vsidProblem({ loaded: false, version: '', loadedFirst: false })).toBeUndefined();
    expect(vsidProblem({ loaded: true, version: '0.16.0', loadedFirst: false })).toBeUndefined();
    expect(vsidProblem({ loaded: true, version: '0.15.0.1', loadedFirst: false })).toBeUndefined();
    expect(vsidProblem({ loaded: true, version: '0.16.0', loadedFirst: true })).toMatch(/loaded before Delivery/);
    expect(vsidProblem({ loaded: true, version: '', loadedFirst: false })).toMatch(/not recognised/);
    expect(vsidProblem({ loaded: true, version: '0.17.0', loadedFirst: false })).toMatch(/not known to Delivery yet/);
  });

  it('refuses RWY Departure for a vSID before 0.16', () => {
    expect(vsidRequestProblem('0.15.0.1', 'RWY Departure')).toBe('RWY Departure needs vSID 0.16 or newer, 0.15.0.1 is loaded');
    expect(vsidRequestProblem('0.16.0', 'RWY Departure')).toBeUndefined();
    expect(vsidRequestProblem('0.15.0.1', 'Startup')).toBeUndefined();
    expect(vsidRequestProblem('', 'RWY Departure')).toBeUndefined();
  });
});
