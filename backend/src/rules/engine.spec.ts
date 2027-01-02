import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadAirports, loadAirportsFromFile } from '../config/airport-config.service';
import { allSids, findSidWpt, sidName, suggest } from './engine';
import { Flight, Situation } from './types';

const eddf = loadAirportsFromFile(resolve(__dirname, '../../fixtures/eddf.json')).get('EDDF')!;

// 24 Oct 2026 is still CEST (UTC+2).
const DAY = new Date('2026-10-24T10:00:00Z'); // 12:00 local
const NIGHT = new Date('2026-10-24T22:30:00Z'); // 00:30 local

// Centroids of the eddf.json polygons (checked to lie inside).
const POS = {
  east25: { lat: 50.04891, lon: 8.58636 },
  south: { lat: 50.02813, lon: 8.56186 },
  west18: { lat: 50.03736, lon: 8.53572 },
};

const OPS25: Situation = { depRwys: ['25C', '18'], arrRwys: ['25R', '25L'], lvp: false, now: DAY };
const ONLY25C: Situation = { depRwys: ['25C'], arrRwys: ['25R', '25L'], lvp: false, now: DAY };
const OPS07: Situation = { depRwys: ['07C', '18'], arrRwys: ['07R', '07L'], lvp: false, now: DAY };

const A320 = { acftType: 'A320', wtc: 'M', engineCount: 2, engineType: 'J', rnav: true };
const B77W = { acftType: 'B77W', wtc: 'H', engineCount: 2, engineType: 'J', rnav: true };
const B744 = { acftType: 'B744', wtc: 'H', engineCount: 4, engineType: 'J', rnav: true };
const AT76 = { acftType: 'AT76', wtc: 'M', engineCount: 2, engineType: 'T', rnav: true };

function fl(callsign: string, dest: string, route: string, acft: Omit<Flight, 'callsign' | 'dest' | 'route'> = A320): Flight {
  return { callsign, dest, route, ...acft };
}

/** "MARUN M 1 @25C" – compact form for assertions */
function best(flight: Flight, s: Situation = OPS25): string | undefined {
  const b = suggest(eddf, flight, s).best;
  return b && `${b.variantId} @${b.rwy}`;
}

/** Small vSID-style airport for rules EDDF does not use. */
const test = loadAirports({
  EDDF: {
    elevation: 364,
    runways: '25C,25L,18',
    transAlt: 5000,
    maxInitialClimb: 7000,
    sids: {
      ALPHA: { A: { 1: { rwy: '25C', prio: 5 } }, B: { 1: { rwy: '25C', prio: 5 } }, C: { 1: { rwy: '25C', prio: 6 } } },
      BRAVO: { A: { 1: { rwy: '25C', prio: 99 } } },
      CHARLIE: { A: { 1: { rwy: '25C', prio: 10 } }, Z: { 1: { rwy: '25C', prio: 0, wtc: 'M' } } },
      DELTA: {
        initial: 5000,
        climbvia: true,
        clmbHighlight: true,
        A: { 1: { rwy: '25C', prio: 1, mtow: 80000 }, 2: { rwy: '25C', prio: 2 } },
      },
      ECHO: { A: { 1: { rwy: '25C', prio: 1, actDepRwy: { allow: { any: '18' } } }, 2: { rwy: '25C', prio: 2 } } },
      NG81: { 1: { 1: { wpt: 'ZELTI', rwy: '25C', prio: 1 } } },
      FOXTR: { A: { 1: { rwy: '25C', prio: 1, route: { allow: { 1: 'FOXTR,...,KILO' }, deny: { 1: 'FOXTR,LIMA' } } } } },
      XRAY: { wpt: 'XXX', A: { 1: { rwy: '18', prio: 50 } } },
      GOLF: { A: { 1: { rwy: '25C', prio: 1, equip: { 'NON-RNAV': true } } }, B: { 1: { rwy: '25C', prio: 2 } } },
      HOTEL: { trans: { INDIA: 'A', JULIE: 'XXX' }, wingType: 'L', allowDiffNumbers: true, A: { 1: { rwy: '25C', prio: 1 } } },
    },
  },
}).get('EDDF')!;

describe('vSID fields', () => {
  it('mtow: only aircraft up to the limit; unknown mass fails', () => {
    const delta = (mtow?: number) => suggest(test, { ...fl('X', 'EDDM', 'DELTA Y1'), mtow }, OPS25).best?.variantId;
    expect(delta(78000)).toBe('DELTA A 1');
    expect(delta(351500)).toBe('DELTA A 2');
    expect(delta(undefined)).toBe('DELTA A 2');
  });

  it('actDepRwy: needs one of the runways active for departure', () => {
    expect(suggest(test, fl('X', 'EDDM', 'ECHO Y1'), OPS25).best?.variantId).toBe('ECHO A 1');
    expect(suggest(test, fl('X', 'EDDM', 'ECHO Y1'), { ...OPS25, depRwys: ['25C'] }).best?.variantId).toBe('ECHO A 2');
  });

  it('wpt: a fixed-number SID found by its waypoint, "XXX" fits any route', () => {
    const r = suggest(test, fl('X', 'ETNG', 'ZELTI Y1'), OPS25);
    expect(r.best).toMatchObject({ sid: 'NG81', variantId: 'NG81 1 1' });
    expect(r.candidates.map((c) => c.variantId)).toEqual(['NG81 1 1', 'XRAY A 1']);
  });

  it('trans: a SID with transitions is found by a transition waypoint, not by its own name', () => {
    expect(suggest(test, fl('X', 'EDDM', 'JULIE Y1'), OPS25).best?.variantId).toBe('HOTEL A 1');
    expect(findSidWpt(test, fl('X', 'EDDM', 'INDIA Y1'))).toBe('INDIA');
    expect(suggest(test, fl('X', 'EDDM', 'HOTEL Y1'), OPS25).candidates.map((c) => c.variantId)).not.toContain('HOTEL A 1');
  });

  it('route: "..." skips waypoints, otherwise the next one must follow; deny matches consecutively too', () => {
    const foxtr = (route: string) =>
      suggest(test, fl('X', 'EDDM', route), OPS25).rejected.find((x) => x.variantId === 'FOXTR A 1')?.reasons;
    expect(foxtr('FOXTR DCT MIKE NOVEM KILO')).toBeUndefined();
    expect(foxtr('FOXTR MIKE')).toEqual(['route.allow']);
    expect(foxtr('FOXTR LIMA KILO')).toEqual(['route.deny']);
  });

  it('equip: NON-RNAV needs known equipment without G, R, I and no PBN; others the RNAV check', () => {
    const golf = (equip: string, pbn = '') =>
      suggest(test, { ...fl('X', 'EDDM', 'GOLF Y1'), equip, pbn, rnav: !(equip.length > 1 && !/[ABGRI]/.test(equip) && !pbn) }, ONLY25C)
        .best?.variantId;
    expect(golf('SDFHY')).toBe('GOLF A 1');
    expect(golf('SDFGY')).toBe('GOLF B 1');
    expect(golf('SDFHY', 'D1')).toBe('GOLF B 1');
    expect(golf('')).toBe('GOLF B 1'); // unknown equipment: RNAV check passes, NON-RNAV fails
  });

  it('climbvia and initial inherit from the SID level', () => {
    expect(suggest(test, fl('X', 'EDDM', 'DELTA Y1'), OPS25).best).toMatchObject({
      initial: 5000,
      climbVia: true,
      clmbHighlight: true,
      sidHighlight: false,
    });
    expect(suggest(test, fl('X', 'EDDM', 'ALPHA Y1'), OPS25).best).toMatchObject({ initial: 7000, climbVia: false });
  });
});

describe('SID base from route', () => {
  it('takes the first configured SID point', () => {
    expect(findSidWpt(eddf, fl('X', 'EDDM', 'CINDY Z74 HAREM'))).toBe('CINDY');
    expect(findSidWpt(eddf, fl('X', 'EDDM', 'EDDF/25C CINDY8S/18 CINDY Z74'))).toBe('CINDY');
    expect(findSidWpt(eddf, fl('X', 'EDDM', 'DCT HAREM'))).toBeUndefined();
  });
});

describe('scenario flights (ES dump 2026-10-24, runway 25 + 18)', () => {
  // ES assigned SIDs from the sector file only; where the config knows better (wtc, dest, route) we differ on purpose.
  it.each([
    ['DLH8EE', 'EDDM', 'CINDY Z74 HAREM T104 ROKIL ROKI1B', A320, 'CINDY S 1 @18'], // ES: CINDY8S
    ['ITY407', 'LIRF', 'ANEKI Y163 NATOR TRA', A320, 'ANEKI L 1 @18'], // ES: ANEKI3L
    ['DLH4HK', 'EKCH', 'MARUN Y150 TOLGI SAS', A320, 'MARUN M 1 @25C'], // ES: MARUN9M
    ['DLH216', 'EDDC', 'SULUS L984 KULOK Z715', A320, 'SULUS S 1 @18'], // ES: SULUS7S
    ['DLH900', 'EGLL', 'SOBRA Y180 BITBU Y181', A320, 'SOBRA L 1 @18'], // ES: SOBRA3L
    ['LOT3CG', 'EPWA', 'TOBAK N858 FEDZA Y172', A320, 'TOBAK M 1 @25C'], // ES: TOBAK9M
    ['KAL530', 'RKSI', 'CINDY Z74 LAMPU NOMBO', B77W, 'CINDY S 1 @18'], // ES: CINDY8S
    ['BOX412', 'KJFK', 'OBOKA Z29 TORNU BREDA', B77W, 'OBOKA G 1 @25C'], // ES: OBOKA4M, but heavy twins get G
  ])('%s to %s', (cs, dest, route, acft, expected) => {
    expect(best(fl(cs, dest, route, acft))).toBe(expected);
  });

  it('DLH6LY to EDDN gets no CINDY (dest EDDN excluded)', () => {
    const r = suggest(eddf, fl('DLH6LY', 'EDDN', 'CINDY Z74 HAREM T104 DKB'), OPS25);
    expect(r.best).toBeUndefined();
    expect(r.rejected.find((x) => x.variantId === 'CINDY S 1')?.reasons).toEqual(['dest']);
  });

  it('DLH760 via Z650 gets no SULUS (route.deny)', () => {
    const r = suggest(eddf, fl('DLH760', 'VIDP', 'SULUS Z650 VEMUT PEPIK'), OPS25);
    expect(r.best).toBeUndefined();
    expect(r.rejected.find((x) => x.variantId === 'SULUS S 1')?.reasons).toEqual(['route.allow', 'route.deny']);
  });
});

describe('prio and area', () => {
  const only25C = { ...OPS25, depRwys: ['25C'] };
  const cindy = (position?: { lat: number; lon: number }) => ({ ...fl('X', 'EDDM', 'CINDY Z74'), position });

  it('area variant (prio 1) beats standard (prio 20) when active and aircraft inside', () => {
    expect(best(cindy(POS.east25), { ...only25C, areas: { east25: true } })).toBe('CINDY F 2 @25C');
  });

  it('falls back when the area is inactive', () => {
    expect(best(cindy(POS.east25), only25C)).toBe('CINDY F 1 @25C');
  });

  it('falls back when the aircraft stands elsewhere or has no position', () => {
    expect(best(cindy(POS.south), { ...only25C, areas: { east25: true } })).toBe('CINDY F 1 @25C');
    expect(best(cindy(undefined), { ...only25C, areas: { east25: true } })).toBe('CINDY F 1 @25C');
  });

  it('lists all matches best first', () => {
    const r = suggest(eddf, cindy(POS.east25), { ...OPS25, areas: { east25: true } });
    expect(r.candidates.map((c) => c.variantId)).toEqual(['CINDY F 2', 'CINDY S 1', 'CINDY F 1', 'CINDY L 1']);
  });

  it('equal prio: the later variant in the config wins (as in vSID)', () => {
    const r = suggest(test, fl('X', 'EDDM', 'ALPHA Y1'), { ...OPS25, depRwys: ['25C'] });
    expect(r.candidates.map((c) => c.variantId)).toEqual(['ALPHA B 1', 'ALPHA A 1', 'ALPHA C 1']);
    expect(r.best?.variantId).toBe('ALPHA B 1');
  });

  it('prio 99 is offered, never suggested; a matching prio 0 means no automatic SID', () => {
    expect(suggest(test, fl('X', 'EDDM', 'BRAVO Y1'), ONLY25C).best).toBeUndefined();
    expect(suggest(test, fl('X', 'EDDM', 'BRAVO Y1'), ONLY25C).candidates.map((c) => c.variantId)).toEqual(['BRAVO A 1']);
    expect(suggest(test, fl('X', 'EDDM', 'CHARLIE Y1'), ONLY25C).best).toBeUndefined();
    expect(suggest(test, fl('X', 'EDDM', 'CHARLIE Y1', B77W), ONLY25C).best?.variantId).toBe('CHARLIE A 1');
  });
});

describe('arrAsDep', () => {
  const marun = { ...fl('X', 'EKCH', 'MARUN Y150'), position: POS.south };
  const s = { ...OPS25, depRwys: ['25C'], arrRwys: ['25L', '25R'], areas: { south: true } };

  it('uses an arrival-only runway for arrAsDep variants', () => {
    expect(best(marun, s)).toBe('MARUN H 2 @25L');
  });

  it('never uses an arrival-only runway for other variants', () => {
    const r = suggest(eddf, marun, s);
    expect(r.candidates.map((c) => c.variantId)).not.toContain('MARUN H 1');
    expect(r.rejected.find((x) => x.variantId === 'MARUN H 1')?.reasons).toEqual(['rwy']);
  });
});

describe('time window (local time, Europe/Berlin)', () => {
  const oboka = fl('X', 'KJFK', 'OBOKA Z29');

  it('day: medium gets E', () => {
    expect(best(oboka, OPS07)).toBe('OBOKA E 1 @07C');
  });

  it('night 22-07: night variant D 2 (prio 1)', () => {
    expect(best(oboka, { ...OPS07, now: NIGHT })).toBe('OBOKA D 2 @07C');
  });

  it('uses local time, not UTC', () => {
    expect(best(oboka, { ...OPS07, now: new Date('2026-10-24T20:30:00Z') })).toBe('OBOKA D 2 @07C'); // 22:30 local
    expect(best(oboka, { ...OPS07, now: new Date('2026-10-24T05:30:00Z') })).toBe('OBOKA E 1 @07C'); // 07:30 local
  });
});

describe('aircraft conditions', () => {
  it('wtc: heavy gets D, medium E on 07', () => {
    expect(best(fl('X', 'LIRF', 'ANEKI Y163', B77W), { ...OPS07, depRwys: ['07C'] })).toBe('ANEKI D 1 @07C');
    expect(best(fl('X', 'LIRF', 'ANEKI Y163', A320), { ...OPS07, depRwys: ['07C'] })).toBe('ANEKI E 1 @07C');
  });

  it('engineCount 34: four-engine heavy gets N at night', () => {
    expect(best(fl('X', 'KJFK', 'OBOKA Z29', B744), { ...OPS25, now: NIGHT })).toBe('OBOKA N 1 @25C');
    expect(best(fl('X', 'KJFK', 'OBOKA Z29', B744), OPS25)).toBe('OBOKA M 1 @25C');
  });

  it('engineType: turboprop gets P, jet F', () => {
    const s = { ...OPS25, depRwys: ['25C'] };
    expect(best(fl('X', 'EGLL', 'SOBRA Y180', AT76), s)).toBe('SOBRA P 1 @25C');
    expect(best(fl('X', 'EGLL', 'SOBRA Y180', A320), s)).toBe('SOBRA F 1 @25C');
  });

  it('acftType: excluded types do not get the heavy-twin variant', () => {
    // B753 is wake M in reality; flagged H here only to isolate the acftType check
    const r = suggest(eddf, fl('X', 'KJFK', 'OBOKA Z29', { ...B77W, acftType: 'B753' }), OPS25);
    expect(r.best?.variantId).toBe('OBOKA M 1');
    expect(r.rejected.find((x) => x.variantId === 'OBOKA G 1')?.reasons).toEqual(['acftType']);
  });

  it('equip: non-RNAV aircraft get no automatic SID (vSID shows EQUIP), RNAV SIDs offered; FKS is prio 99, manual only', () => {
    const r = suggest(eddf, fl('X', 'EKCH', 'MARUN Y150', { ...A320, rnav: false }), OPS25);
    expect(r.best).toBeUndefined();
    expect(r.candidates.map((c) => `${c.variantId} ${c.equipOk}`)).toEqual([
      'MARUN M 1 false',
      'MARUN S 1 false',
      'MARUN T 1 false', // same prio as G, later in the config
      'MARUN G 1 false',
    ]);
  });

  it('VFR: no SID at all, not even FKS for the non-RNAV C172', () => {
    // DEFRA from the ES scenario: C172/L-VGD/C, route "VFR", dest ZZZZ
    const defra = {
      ...fl('DEFRA', 'ZZZZ', 'VFR', { acftType: 'C172', wtc: 'L', engineCount: 1, engineType: 'P', rnav: false }),
      vfr: true,
    };
    expect(suggest(eddf, defra, OPS25)).toEqual({ candidates: [], rejected: [] });
  });

  it('equip: RNAV aircraft never get FKS', () => {
    const r = suggest(eddf, fl('X', 'EKCH', 'MARUN Y150'), OPS25);
    expect(r.candidates.some((c) => c.base === 'FKS')).toBe(false);
  });
});

describe('airport state', () => {
  it('lvp: heavy twin loses the lvp:0 variant under LVP', () => {
    const boxer = fl('BOX412', 'KJFK', 'OBOKA Z29', B77W);
    expect(best(boxer, OPS25)).toBe('OBOKA G 1 @25C');
    expect(best(boxer, { ...OPS25, lvp: true })).toBe('OBOKA M 1 @25C');
  });

  it('customRule: allnorth switches MARUN to F', () => {
    const marun = fl('X', 'EKCH', 'MARUN Y150');
    expect(best(marun, OPS25)).toBe('MARUN M 1 @25C');
    expect(best(marun, { ...OPS25, customRules: { allnorth: true } })).toBe('MARUN F 3 @25C');
  });

  it('actArrRwy: runway 18 SID depends on arrival direction', () => {
    const marun = fl('X', 'EKCH', 'MARUN Y150');
    expect(best(marun, { ...OPS25, depRwys: ['18'] })).toBe('MARUN S 1 @18');
    expect(best(marun, { ...OPS07, depRwys: ['18'] })).toBe('MARUN R 1 @18');
  });
});

describe('route and filing', () => {
  it('route.allow: listed points must appear in order', () => {
    expect(best(fl('X', 'LOWW', 'ERTES NOGRA VEMUT'), OPS07)).toBe('ERTES D 1 @07C');
    const r = suggest(eddf, fl('X', 'LOWW', 'ERTES VEMUT NOGRA'), OPS07);
    expect(r.best).toBeUndefined();
    expect(r.rejected.find((x) => x.variantId === 'ERTES D 1')?.reasons).toEqual(['route.allow']);
  });

  it('pilotfiled: filed W variant beats M', () => {
    expect(best({ ...fl('X', 'EKCH', 'MARUN Y150'), filedSid: 'MARUN7W' })).toBe('MARUN W 1 @25C');
    expect(best(fl('X', 'EKCH', 'MARUN7W/25C MARUN Y150'))).toBe('MARUN M 1 @25C'); // only ES' SID field counts
    expect(best({ ...fl('X', 'EKCH', 'MARUN Y150'), filedSid: 'MARUN7M' })).toBe('MARUN M 1 @25C');
  });
});

describe('result fields', () => {
  it('initial climb: variant > designator > SID level', () => {
    const s = { ...OPS25, depRwys: ['25C'] };
    expect(suggest(eddf, fl('X', 'EGLL', 'SOBRA Y180'), s).best?.initial).toBe(5000); // SOBRA F designator
    expect(suggest(eddf, fl('X', 'EGLL', 'SOBRA Y180'), OPS25).best?.initial).toBe(4000); // SOBRA L 1 variant
    expect(suggest(eddf, fl('X', 'EDDM', 'CINDY Z74'), OPS25).best?.initial).toBe(4000); // CINDY SID level
    expect(suggest(eddf, fl('X', 'EKCH', 'MARUN Y150'), OPS25).best?.initial).toBe(7000); // MARUN M designator
  });

  it('resolves the SID number from known sector file SIDs', () => {
    const f = fl('X', 'EDDM', 'CINDY Z74');
    expect(suggest(eddf, f, OPS25).best?.sid).toBe('CINDY?S');
    expect(suggest(eddf, f, { ...OPS25, knownSids: ['CINDY7L', 'CINDY8S'] }).best?.sid).toBe('CINDY8S');
  });

  it('carries the climb via flag', () => {
    expect(suggest(eddf, fl('X', 'EDDM', 'CINDY Z74'), OPS25).best?.climbVia).toBe(true);
  });

  it('allSids lists every SID with its runways for manual selection', () => {
    const list = allSids(eddf, ['MARUN9F']);
    expect(list.find((x) => x.sid === 'MARUN9F')?.rwys).toEqual(['25C', '25L']);
    expect(list.find((x) => x.sid === 'FKS?B')?.rwys).toEqual(['18']);
    expect(list.find((x) => x.sid === 'MARUN9F')?.initial).toBe(5000);
    expect(list.find((x) => x.sid === 'MARUN9F')).toMatchObject({ climbVia: true, sidHighlight: false, clmbHighlight: false });
    expect(list.length).toBe(new Set(eddf.variants.map((v) => v.base + v.designator)).size);
  });
});

describe('names and time zones from a config file', () => {
  it('takes SID names literally, whatever characters they hold', () => {
    const known = ['MARUN7F', 'A(B3C'];
    expect(sidName({ base: 'MARUN', designator: 'F', number: '' }, known)).toBe('MARUN7F');
    expect(sidName({ base: 'A(B', designator: 'C', number: '' }, known)).toBe('A(B3C');
    expect(sidName({ base: 'MA.UN', designator: 'F', number: '' }, known)).toBe('MA.UN?F');
  });

  it('refuses a time zone that does not exist', () => {
    const json = JSON.parse(readFileSync(resolve(__dirname, '../../fixtures/eddf.json'), 'utf8'));
    json.EDDF.timezone = 'Europe/Frankfurt';
    expect(() => loadAirports(json)).toThrow('unknown time zone');
  });
});
