import { describe, expect, it } from 'vitest';
import {
  deIceLabel,
  explicitSid,
  minutesUntil,
  noSquawk,
  openDcl,
  parseAltitude,
  runwayCounts,
  sidOptions,
  sortRows,
  splitRows,
  textOnly,
  toRow,
} from './flight-status';
import type { Candidate, FlightView } from './protocol';

const best: Candidate = {
  sid: 'MARUN9F',
  base: 'MARUN',
  designator: 'F',
  rwy: '25C',
  prio: 20,
  initial: 5000,
  climbVia: false,
  sidHighlight: false,
  clmbHighlight: false,
  equipOk: true,
  variantId: 'MARUN-F-1',
};

const flight = (over: Partial<FlightView> = {}): FlightView =>
  ({
    callsign: 'DLH1',
    planType: 'I',
    origin: 'EDDF',
    dest: 'EDDM',
    acftType: 'A320',
    wtc: 'M',
    engineCount: 2,
    engineType: 'J',
    capabilities: '',
    acftInfo: '',
    route: 'MARUN Y163 ...',
    sid: '',
    rwy: '',
    squawk: '',
    clearedAlt: 0,
    rfl: 35000,
    cleared: false,
    groundState: '',
    suggestion: { best, candidates: [best], rejected: [] },
    ...over,
  }) as FlightView;

const at = (hhmm: string) => new Date(`2026-11-24T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`);

describe('explicitSid', () => {
  it('reads a leading SID/RWY token', () => {
    expect(explicitSid(' marun9f/25c MARUN Y163')).toEqual({ sid: 'MARUN9F', rwy: '25C' });
  });
  it('ignores routes without one', () => {
    expect(explicitSid('MARUN Y163')).toBeUndefined();
    expect(explicitSid('')).toBeUndefined();
  });
});

describe('openDcl', () => {
  it('lists unanswered requests, the oldest first', () => {
    const row = (callsign: string, status: string, receivedAt: string) =>
      toRow(flight({ callsign, dcl: { status, receivedAt } as FlightView['dcl'] }));
    const rows = [
      row('NEW', 'RCD', '2027-01-02T12:03:00Z'),
      row('SENT', 'SENT', '2027-01-02T12:00:00Z'),
      toRow(flight()),
      row('OLD', 'RCD', '2027-01-02T12:01:00Z'),
    ];
    expect(openDcl(rows).map((r) => r.flight.callsign)).toEqual(['OLD', 'NEW']);
  });
});

describe('sidOptions', () => {
  const all = ['MARUN9F', 'OBOKA4M'].map((sid) => ({
    sid,
    rwys: ['25C'],
    initial: 5000,
    climbVia: true,
    sidHighlight: false,
    clmbHighlight: false,
  }));
  it('takes the matching variant, else the config entry of a SID picked by hand', () => {
    expect(sidOptions(flight(), all, { sid: 'MARUN9F', rwy: '25C' })?.climbVia).toBe(false);
    expect(sidOptions(flight(), all, { sid: 'OBOKA4M', rwy: '25C' })?.climbVia).toBe(true);
    expect(sidOptions(flight(), all, { sid: 'XXX1A', rwy: '25C' })).toBeUndefined();
    expect(sidOptions(flight(), all)).toBeUndefined();
  });
});

describe('noSquawk', () => {
  it('counts default codes as not assigned', () => {
    expect(['', '0000', '2000', '1234'].every(noSquawk)).toBe(true);
    expect(noSquawk('2551')).toBe(false);
  });
});

describe('deIceLabel', () => {
  it('shows the selection before the request', () => {
    expect(deIceLabel({ deIceRequested: true })).toBe('REQ');
    expect(deIceLabel({ deIceRequested: true, deIce: 'STND' })).toBe('STND');
    expect(deIceLabel({})).toBeUndefined();
  });
});

describe('toRow status', () => {
  it('vfr, cleared, nosid, todo, ready', () => {
    expect(toRow(flight({ planType: 'V' })).status).toBe('vfr');
    expect(toRow(flight({ cleared: true })).status).toBe('cleared');
    expect(toRow(flight({ suggestion: { candidates: [], rejected: [] } })).status).toBe('nosid');
    expect(toRow(flight()).status).toBe('todo');
    expect(toRow(flight({ route: 'MARUN9F/25C MARUN', clearedAlt: 5000 })).status).toBe('ready');
  });
  it('marks a deliberately different SID as manual', () => {
    const r = toRow(flight({ route: 'OBOKA4G/25C OBOKA', clearedAlt: 5000 }));
    expect(r).toMatchObject({ status: 'ready', manual: true, plan: { sid: 'OBOKA4G', rwy: '25C', initial: 5000 } });
  });
});

describe('minutesUntil', () => {
  it('wraps around midnight', () => {
    expect(minutesUntil('0010', at('2350'))).toBe(20);
    expect(minutesUntil('2350', at('0010'))).toBe(-20);
  });
  it('rejects bad input', () => {
    expect(minutesUntil('945', at('0900'))).toBeUndefined();
    expect(minutesUntil(undefined, at('0900'))).toBeUndefined();
  });
});

describe('sorting', () => {
  const now = at('1000');
  const a = toRow(flight({ callsign: 'A', eobt: '1030' }));
  const b = toRow(flight({ callsign: 'B', eobt: '1010', cdm: { tsat: '1040' } as FlightView['cdm'] }));
  const c = toRow(flight({ callsign: 'C' }));

  it('sorts by TSAT, else EOBT, unknown last', () => {
    expect(sortRows([c, b, a], now).map((r) => r.flight.callsign)).toEqual(['A', 'B', 'C']);
  });
  it('keeps flights without a value last when descending', () => {
    expect(sortRows([c, a, b], now, { key: 'tsat', desc: true }).map((r) => r.flight.callsign)).toEqual(['B', 'A', 'C']);
  });
  it('puts clearance requests on top of the open section, oldest first', () => {
    const late = toRow(flight({ callsign: 'L', eobt: '1100', request: { label: 'C1', type: 'clearance', since: 20 } }));
    const early = toRow(flight({ callsign: 'E', eobt: '1200', request: { label: 'C2', type: 'clearance', since: 10 } }));
    expect(splitRows([a, late, early], now).open.map((r) => r.flight.callsign)).toEqual(['E', 'L', 'A']);
  });
  it('splits cleared flights by start-up', () => {
    const waiting = toRow(flight({ callsign: 'W', cleared: true, groundState: 'ONFREQ' }));
    const started = toRow(flight({ callsign: 'S', cleared: true, groundState: 'ST-UP' }));
    const onBlock = toRow(flight({ callsign: 'X', cleared: true, groundState: 'PARK' }));
    const s = splitRows([waiting, started, a, onBlock], now);
    expect([s.awaiting, s.open, s.cleared].map((g) => g.map((r) => r.flight.callsign))).toEqual([['W', 'X'], ['A'], ['S']]);
  });
  it('moves VFR flights out of the open section by clearance flag or from start-up on', () => {
    const vfr = (callsign: string, extra: Partial<FlightView>) => toRow(flight({ callsign, planType: 'V', ...extra }));
    const rows = [
      vfr('F', { cleared: true }),
      vfr('S', { groundState: 'ST-UP' }),
      vfr('T', { groundState: 'TAXI' }),
      vfr('N', {}),
      vfr('P', { groundState: 'PARK' }),
    ];
    const s = splitRows(rows, now);
    expect([s.awaiting, s.open, s.cleared].map((g) => g.map((r) => r.flight.callsign))).toEqual([[], ['N', 'P'], ['F', 'S', 'T']]);
  });
  it('counts per runway every flight from start-up to line-up, with or without clearance flag', () => {
    const rows = [
      flight({ callsign: 'S', cleared: true, groundState: 'ST-UP', rwy: '18' }),
      flight({ callsign: 'T', cleared: true, groundState: 'TAXI', rwy: '18' }),
      flight({ callsign: 'L', cleared: true, groundState: 'LINEUP', rwy: '18' }),
      flight({ callsign: 'U', cleared: false, groundState: 'ST-UP', rwy: '18' }),
      flight({ callsign: 'D', cleared: true, groundState: 'DE-ICE', rwy: '18' }),
      flight({ callsign: 'A', cleared: true, groundState: 'DEPA', rwy: '18' }),
      flight({ callsign: 'V', planType: 'V', groundState: 'TAXI', rwy: '18' }),
    ].map((f) => toRow(f));
    expect(runwayCounts(rows, ['18', '07C'])).toEqual({ '18': 4, '07C': 0 });
  });
});

describe('textOnly', () => {
  it('takes T in any case, the remarks only while ES knows no type', () => {
    expect(textOnly({ commType: 'T' })).toBe(true);
    expect(textOnly({ commType: 't' })).toBe(true);
    expect(textOnly({ commType: ' ', remarks: 'PBN/A1 /t/' })).toBe(true);
    expect(textOnly({ commType: '?', remarks: '/T/ RMK/TCAS' })).toBe(true);
    expect(textOnly({ commType: 'V', remarks: '/T/' })).toBe(false);
    expect(textOnly({ commType: '?', remarks: '/V/' })).toBe(false);
    expect(textOnly({})).toBe(false);
  });
});

describe('parseAltitude (TA 5000)', () => {
  it('accepts altitudes and levels on the right side of the TA', () => {
    expect(parseAltitude('5000', 5000)).toEqual({ ft: 5000 });
    expect(parseAltitude('A50', 5000)).toEqual({ ft: 5000 });
    expect(parseAltitude('fl70', 5000)).toEqual({ ft: 7000 });
    expect(parseAltitude('70', 5000)).toEqual({ ft: 7000 });
  });
  it('rejects the wrong side of the TA and out of range', () => {
    expect(parseAltitude('FL50', 5000)).toHaveProperty('error');
    expect(parseAltitude('A70', 5000)).toHaveProperty('error');
    expect(parseAltitude('FL610', 5000)).toHaveProperty('error');
    expect(parseAltitude('abc', 5000)).toHaveProperty('error');
  });
});
