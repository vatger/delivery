import { PluginFlight } from '../gateway/protocol';
import { buildRoute, deriveRnav, parseCdm, toEngineFlight } from './flight';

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

  it('cuts seconds and prefers a manual CTOT', () => {
    expect(parseCdm('140230//140000/////1500/1430/')).toMatchObject({ asrt: '1402', tobt: '1400', ctot: '1500' });
  });

  it('ignores empty or foreign annotations', () => {
    expect(parseCdm(undefined)).toBeUndefined();
    expect(parseCdm('')).toBeUndefined();
    expect(parseCdm('///////////')).toBeUndefined();
    expect(parseCdm('ON STAND A12')).toBeUndefined();
  });
});

describe('toEngineFlight', () => {
  const base = { callsign: 'X', origin: 'EDDF', dest: 'ZZZZ', acftType: 'C172', wtc: 'L', engineCount: 1, engineType: 'P',
    capabilities: '', acftInfo: 'C172/L-VGD/C', route: 'VFR', sid: '', rwy: '', squawk: '7000', clearedAlt: 0, rfl: 1500,
    cleared: false, groundState: '' } as PluginFlight;

  it('marks VFR plans, treats I and a missing plan type as IFR', () => {
    expect(toEngineFlight({ ...base, planType: 'V' }).vfr).toBe(true);
    expect(toEngineFlight({ ...base, planType: 'I' }).vfr).toBe(false);
    expect(toEngineFlight(base).vfr).toBe(false);
  });
});

describe('deriveRnav', () => {
  it('uses the PBN letter of ICAO equipment', () => {
    expect(deriveRnav('?', 'A320/M-SDE2E3FGHIJ1RWXY/LB1')).toBe(true);
    expect(deriveRnav('?', 'C172/L-SDFGY/S')).toBe(false);
  });

  it('falls back to the FAA capability letter', () => {
    expect(deriveRnav('L', 'B738')).toBe(false);
    expect(deriveRnav('G', 'B738')).toBe(true);
    expect(deriveRnav('A', 'H/B744/A')).toBe(false);
  });

  it('treats unknown as RNAV', () => {
    expect(deriveRnav('?', '')).toBe(true);
    expect(deriveRnav('', 'A320')).toBe(true);
  });
});

describe('buildRoute', () => {
  const route = 'CINDY Z74 HAREM T104 ROKIL ROKI1B';

  it('puts SID/RWY in front', () => {
    expect(buildRoute(route, 'CINDY8S', '18', 'EDDF')).toBe('CINDY8S/18 CINDY Z74 HAREM T104 ROKIL ROKI1B');
  });

  it('replaces an existing SID, with or without runway', () => {
    expect(buildRoute('CINDY7S/18 ' + route, 'CINDY8S', '18', 'EDDF')).toBe('CINDY8S/18 ' + route);
    expect(buildRoute('CINDY7S ' + route, 'CINDY8S', '18', 'EDDF')).toBe('CINDY8S/18 ' + route);
  });

  it('drops origin tokens', () => {
    expect(buildRoute('EDDF/25C ' + route, 'CINDY8S', '18', 'EDDF')).toBe('CINDY8S/18 ' + route);
    expect(buildRoute('EDDF ' + route, 'CINDY8S', '18', 'EDDF')).toBe('CINDY8S/18 ' + route);
  });

  it('keeps speed/level groups and normal points', () => {
    expect(buildRoute('N0450F350 ' + route, 'CINDY8S', '18', 'EDDF')).toBe('CINDY8S/18 N0450F350 ' + route);
  });

  it('rejects unresolved SID names and bad runways', () => {
    expect(() => buildRoute(route, 'CINDY?S', '18', 'EDDF')).toThrow();
    expect(() => buildRoute(route, 'CINDY8S', 'XX', 'EDDF')).toThrow();
  });
});
