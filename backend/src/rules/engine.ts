import { Airport, SidVariant, splitList } from '../config/airport';
import { Conditions } from '../config/airport-config.schema';
import { pointInPolygon } from './geo';
import { Candidate, Flight, Rejection, Situation, Suggestion } from './types';

// Semantics agreed in PLAN.md ("Regel-Semantik"). In short:
// - lower prio wins, ties keep config order
// - a runway is usable if active for departure, or (arrAsDep) active for arrival
// - area: aircraft inside the polygon AND the area is switched active
// - lvp: 0 = only without LVP, 1 = only with LVP
// - equip: SIDs without an equip rule need RNAV; {"NON-RNAV": true} admits non-RNAV aircraft.
//   A mismatch does not reject: the variant stays selectable but ranks behind all equipment-compatible ones.

const DEFAULT_PRIO = 100;
const SID_NAME = /^([A-Z]{2,5})(\d)([A-Z])$/;

/** Route tokens without "/RWY" suffixes, e.g. "MARUN7F/25C" -> "MARUN7F". */
export function routeTokens(route: string): string[] {
  return route
    .toUpperCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.split('/')[0]);
}

/** SID base the flight departs on: first route point that is a configured SID (bare fix or full SID name). */
export function findSidBase(airport: Airport, flight: Flight): string | undefined {
  const candidates = [flight.filedSid ?? '', ...routeTokens(flight.route)];
  for (const t of candidates) {
    const base = SID_NAME.exec(t)?.[1] ?? t;
    if (airport.sidBases.includes(base)) return base;
  }
  return undefined;
}

function filedSid(flight: Flight): { base: string; designator: string } | undefined {
  for (const t of [flight.filedSid ?? '', ...routeTokens(flight.route)]) {
    const m = SID_NAME.exec(t);
    if (m) return { base: m[1], designator: m[3] };
  }
  return undefined;
}

/** true/false maps: a false key excludes, any true key turns the map into an allow-list. */
function boolMapAllows(map: Record<string, boolean>, value: string): boolean {
  if (map[value] === false) return false;
  const allowList = Object.entries(map).filter(([, v]) => v);
  return allowList.length === 0 || map[value] === true;
}

/** "NOGRA,VEMUT" matches if both points appear in this order. */
function routeContains(tokens: string[], entry: string): boolean {
  let i = 0;
  for (const want of splitList(entry)) {
    while (i < tokens.length && tokens[i] !== want) i++;
    if (i === tokens.length) return false;
    i++;
  }
  return true;
}

function localHour(now: Date, timezone: string): number {
  const part = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(now)
    .find((p) => p.type === 'hour');
  return Number(part?.value);
}

function equipOk(c: Conditions, flight: Flight): boolean {
  return flight.rnav ? c.equip?.['RNAV'] !== false : c.equip?.['NON-RNAV'] === true;
}

function inTimeWindow(hour: number, from: number, to: number): boolean {
  return from <= to ? hour >= from && hour < to : hour >= from || hour < to;
}

/** Checks everything except the runway; returns the names of the failed checks. */
function failedChecks(c: Conditions, variant: SidVariant, airport: Airport, flight: Flight, s: Situation): string[] {
  const failed: string[] = [];
  const tokens = routeTokens(flight.route);

  if (c.wtc && !c.wtc.includes(flight.wtc)) failed.push('wtc');
  if (c.engineCount !== undefined && !String(c.engineCount).includes(String(flight.engineCount))) failed.push('engineCount');
  if (c.engineType && !c.engineType.includes(flight.engineType)) failed.push('engineType');
  if (c.acftType && !boolMapAllows(c.acftType, flight.acftType)) failed.push('acftType');
  if (c.dest && !boolMapAllows(c.dest, flight.dest)) failed.push('dest');

  if (c.route?.allow && !Object.values(c.route.allow).some((e) => routeContains(tokens, e))) failed.push('route.allow');
  if (c.route?.deny && Object.values(c.route.deny).some((e) => routeContains(tokens, e))) failed.push('route.deny');

  if (c.area) {
    const area = airport.areas[c.area];
    const active = s.areas?.[c.area] ?? area?.active ?? false;
    if (!area || !active || !flight.position || !pointInPolygon(flight.position, area.polygon)) failed.push('area');
  }

  if (c.customRule && !(s.customRules?.[c.customRule] ?? airport.customRules[c.customRule] ?? false)) {
    failed.push('customRule');
  }

  if (c.lvp !== undefined && (c.lvp === 1) !== s.lvp) failed.push('lvp');

  if (airport.timeMode && c.timeFrom !== undefined && c.timeTo !== undefined) {
    if (!inTimeWindow(localHour(s.now, airport.timezone), c.timeFrom, c.timeTo)) failed.push('time');
  }

  if (c.pilotfiled) {
    const f = filedSid(flight);
    if (!f || f.base !== variant.base || f.designator !== variant.designator) failed.push('pilotfiled');
  }

  if (c.actArrRwy) {
    const { allow, deny } = c.actArrRwy;
    const arr = s.arrRwys;
    if (allow?.any && !splitList(allow.any).some((r) => arr.includes(r))) failed.push('actArrRwy');
    else if (allow?.all && !splitList(allow.all).every((r) => arr.includes(r))) failed.push('actArrRwy');
    else if (deny?.any && splitList(deny.any).some((r) => arr.includes(r))) failed.push('actArrRwy');
    else if (deny?.all && splitList(deny.all).every((r) => arr.includes(r))) failed.push('actArrRwy');
  }

  return failed;
}

export function resolveSidName(base: string, designator: string, knownSids?: string[]): string {
  const known = knownSids?.find((n) => {
    const m = SID_NAME.exec(n.toUpperCase());
    return m && m[1] === base && m[3] === designator;
  });
  return known?.toUpperCase() ?? `${base}?${designator}`;
}

/** SID + runway suggestion for one departure. */
export function suggest(airport: Airport, flight: Flight, s: Situation): Suggestion {
  if (flight.vfr) return { candidates: [], rejected: [] };
  const base = findSidBase(airport, flight);
  const considered = airport.variants.filter(
    (v) => v.base === base || (!flight.rnav && v.cond.equip?.['NON-RNAV'] === true),
  );

  const candidates: Candidate[] = [];
  const rejected: Rejection[] = [];
  for (const v of considered) {
    const c = v.cond;
    const reasons = failedChecks(c, v, airport, flight, s);
    const rwys = splitList(c.rwy).filter((r) => s.depRwys.includes(r) || (c.arrAsDep === true && s.arrRwys.includes(r)));
    if (rwys.length === 0) reasons.unshift('rwy');
    if (reasons.length > 0) {
      rejected.push({ variantId: v.id, reasons });
      continue;
    }
    for (const rwy of rwys) {
      candidates.push({
        sid: resolveSidName(v.base, v.designator, s.knownSids),
        base: v.base,
        designator: v.designator,
        rwy,
        prio: c.prio ?? DEFAULT_PRIO,
        initial: c.initial ?? airport.maxInitialClimb,
        climbVia: airport.climbVia,
        equipOk: equipOk(c, flight),
        variantId: v.id,
      });
    }
  }

  // Array.prototype.sort is stable, so equal prio keeps config order (and runway order within a variant).
  candidates.sort((a, b) => Number(b.equipOk) - Number(a.equipOk) || a.prio - b.prio);
  return { best: candidates.find((c) => c.equipOk), candidates, rejected };
}

/**
 * Every SID/runway combination of the airport, for the manual override dropdown.
 * initial is the first variant's; variants of one SID share it in eddf.json.
 */
export function allSids(airport: Airport, knownSids?: string[]): { sid: string; rwys: string[]; initial: number }[] {
  const byName = new Map<string, { rwys: Set<string>; initial: number }>();
  for (const v of airport.variants) {
    const name = resolveSidName(v.base, v.designator, knownSids);
    const entry = byName.get(name) ?? { rwys: new Set<string>(), initial: v.cond.initial ?? airport.maxInitialClimb };
    splitList(v.cond.rwy).forEach((r) => entry.rwys.add(r));
    byName.set(name, entry);
  }
  return [...byName].map(([sid, e]) => ({ sid, rwys: [...e.rwys], initial: e.initial }));
}
