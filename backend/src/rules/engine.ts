import { Airport, SidVariant, splitList } from '../config/airport';
import { Conditions } from '../config/airport-config.schema';
import { pointInPolygon } from './geo';
import { Candidate, Flight, Rejection, SidOption, Situation, Suggestion } from './types';

// Port of vSID's SID selection (github.com/Gameagle/vSID, VSIDPlugin::processSid), so its airport configs give the
// same SIDs here. In short:
// - a SID is considered if its wpt is the flight's SID waypoint (or "XXX" = any)
// - lower prio wins; on equal prio the later variant in the config wins; prio 99 (also the default) is never
//   suggested, only offered; a matching prio 0 means "no automatic SID" for the flight
// - runways: active departure runways; arrival runways count too inside an active area with arrAsDep
// - equip: SIDs without equip need RNAV; {"NON-RNAV": ...} needs a non-RNAV aircraft. A mismatch does not reject:
//   the variant stays selectable but ranks behind all equipment-compatible ones and is never suggested.
// Deliberate differences: a "deny" route that does not match does not end the check of further deny routes, and a
// route entry only matches when all its waypoints are found (vSID accepts a route that ends early).

const DEFAULT_PRIO = 99;
const MANUAL_ONLY_PRIO = 99;
const FORCE_MANUAL_PRIO = 0;
const ANY_WPT = 'XXX';

/** Route tokens without "/..." suffixes, e.g. "MARUN7F/25C" -> "MARUN7F". */
export function routeTokens(route: string): string[] {
  return route
    .toUpperCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.split('/')[0]);
}

/**
 * The route waypoint that selects the SIDs (vSID findSidWpt): the waypoint of the SID ES has, if it is in the
 * route, otherwise the first route point that is some SID's waypoint.
 */
export function findSidWpt(airport: Airport, flight: Flight): string | undefined {
  const tokens = routeTokens(flight.route);
  const wpts = new Set(airport.variants.flatMap((v) => [v.wpt, ...transWpts(v)]).filter((w) => w !== ANY_WPT));
  const esWpt = flight.filedSid?.toUpperCase().slice(0, -2);
  if (esWpt && wpts.has(esWpt) && tokens.includes(esWpt)) return esWpt;
  return tokens.find((t) => wpts.has(t));
}

function transWpts(v: SidVariant): string[] {
  return Object.keys(v.cond.trans ?? {}).map((k) => k.toUpperCase());
}

/** true/false maps: a false key excludes, any true key turns the map into an allow-list. */
function boolMapAllows(map: Record<string, boolean>, value: string): boolean {
  if (map[value] === false) return false;
  const allowList = Object.entries(map).filter(([, v]) => v);
  return allowList.length === 0 || map[value] === true;
}

/**
 * "NOGRA,VEMUT": NOGRA is in the route and VEMUT directly follows (DCT in between is ignored);
 * "..." allows any waypoints before the next one.
 */
export function routeMatches(tokens: string[], entry: string): boolean {
  const parts = splitList(entry);
  let pos = tokens.indexOf(parts[0]);
  if (pos < 0) return false;
  let skip = false;
  for (const wpt of parts) {
    if (wpt === '...') {
      skip = true;
      continue;
    }
    let matched = false;
    while (pos < tokens.length) {
      const t = tokens[pos++];
      if (t === 'DCT') continue;
      if (t === wpt) {
        matched = true;
        break;
      }
      if (!skip) return false;
    }
    if (!matched) return false;
    skip = false;
  }
  return true;
}

function localHour(now: Date, timezone: string): number {
  const part = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(now)
    .find((p) => p.type === 'hour');
  return Number(part?.value);
}

function inTimeWindow(hour: number, from: number, to: number): boolean {
  return from <= to ? hour >= from && hour < to : hour >= from || hour < to;
}

/**
 * vSID's equipment check; an empty equip means RNAV. NON-RNAV needs known equipment (or PBN) without G, R, I and
 * no PBN. Other keys are letters that must (true) or must not (false) be in the equipment.
 */
function equipOk(c: Conditions, flight: Flight): boolean {
  const equip = Object.fromEntries(Object.entries(c.equip ?? {}).map(([k, v]) => [k.toUpperCase(), v]));
  if (Object.keys(equip).length === 0 || 'RNAV' in equip) return flight.rnav;
  if (flight.equip === undefined) return 'NON-RNAV' in equip ? !flight.rnav : true;
  const pbn = flight.pbn ?? '';
  if ('NON-RNAV' in equip) return !(flight.equip.length < 2 && !pbn) && !/[GRI]/.test(flight.equip) && !pbn;
  return Object.entries(equip).every(([letter, must]) => flight.equip!.includes(letter) === must);
}

/** "allow any/all" and "deny any/all" against a set of active runways; vSID checks "all" before "any". */
function rwyFilterOk(f: Conditions['actArrRwy'], active: Set<string>): boolean {
  if (!f) return true;
  const { allow, deny } = f;
  if (allow?.all) {
    if (!splitList(allow.all).every((r) => active.has(r))) return false;
  } else if (allow?.any && !splitList(allow.any).some((r) => active.has(r))) return false;
  if (deny?.all) {
    if (splitList(deny.all).every((r) => active.has(r))) return false;
  } else if (deny?.any && splitList(deny.any).some((r) => active.has(r))) return false;
  return true;
}

function lvpValue(c: Conditions): number {
  return c.lvp === undefined ? -1 : Number(c.lvp);
}

/** Effective switches (config default + controller override), looked up case-insensitively like vSID. */
function makeLookup(airport: Airport, s: Situation) {
  const rules = new Map(Object.entries({ ...airport.customRules, ...s.customRules }).map(([k, v]) => [k.toUpperCase(), v]));
  const areas = new Map(Object.values(airport.areas).map((a) => [a.name.toUpperCase(), { ...a, active: s.areas?.[a.name] ?? a.active }]));
  return { rules, areas, anyRuleActive: [...rules.values()].some(Boolean) };
}

export function sidName(v: Pick<SidVariant, 'base' | 'designator' | 'number'>, knownSids?: string[]): string {
  if (v.number) return `${v.base}${v.number}${v.designator}`;
  // no RegExp: base and designator come from a config file and may contain anything
  const at = v.base.length;
  const known = knownSids
    ?.map((n) => n.toUpperCase())
    .find((n) => n.startsWith(v.base) && /^\d$/.test(n.charAt(at)) && n.slice(at + 1) === v.designator);
  return known ?? `${v.base}?${v.designator}`;
}

/** SID + runway suggestion for one departure. */
export function suggest(airport: Airport, flight: Flight, s: Situation): Suggestion {
  if (flight.vfr) return { candidates: [], rejected: [] };
  const tokens = routeTokens(flight.route);
  const sidWpt = findSidWpt(airport, flight);
  // a SID with transitions is found by its transition waypoints only (vSID)
  const considered = airport.variants.filter((v) =>
    v.cond.trans ? !!sidWpt && transWpts(v).includes(sidWpt) : v.wpt === sidWpt || v.wpt === ANY_WPT,
  );
  const { rules, areas, anyRuleActive } = makeLookup(airport, s);
  const arr = new Set(s.arrRwys);
  const areaNames = (c: Conditions) => splitList(c.area).map((a) => a.toUpperCase());

  // With a custom rule on, areas with arrAsDep of SIDs under an active rule open the arrival runways for all SIDs.
  const depAll = new Set(s.depRwys);
  if (anyRuleActive) {
    for (const v of airport.variants) {
      const rule = v.cond.customRule?.toUpperCase();
      if (!rule || rules.get(rule) === false) continue;
      if (areaNames(v.cond).some((n) => areas.get(n)?.active && areas.get(n)?.arrAsDep)) arr.forEach((r) => depAll.add(r));
    }
  }

  // time-restricted SIDs only count while the airport's time mode is on and one of their waypoint's windows is open
  const hour = localHour(s.now, airport.timezone);
  const timeWpts = new Set(
    airport.timeMode
      ? airport.variants
          .filter((v) => v.cond.timeFrom !== undefined && v.cond.timeTo !== undefined && inTimeWindow(hour, v.cond.timeFrom, v.cond.timeTo))
          .map((v) => v.wpt)
      : [],
  );

  const found: { candidate: Candidate; order: number }[] = [];
  const rejected: Rejection[] = [];
  for (const v of considered) {
    const c = v.cond;
    const failed: string[] = [];
    const dep = new Set(depAll);
    const names = areaNames(c);
    const inside = (n: string) => {
      const a = areas.get(n);
      return !!a?.active && !!flight.position && pointInPolygon(flight.position, a.polygon);
    };
    if (names.some(inside)) names.forEach((n) => areas.get(n)?.arrAsDep && arr.forEach((r) => dep.add(r)));

    if (!rwyFilterOk(c.actArrRwy, new Set(s.arrRwys))) failed.push('actArrRwy');
    if (!rwyFilterOk(c.actDepRwy, dep)) failed.push('actDepRwy');
    const rule = c.customRule?.toUpperCase();
    if (rule && (anyRuleActive ? rules.get(rule) === false : true)) failed.push('customRule');
    if (names.length && (names.every((n) => areas.has(n) && !areas.get(n)!.active) || !names.some(inside))) failed.push('area');
    const lvp = lvpValue(c);
    if ((s.lvp && lvp === 0) || (!s.lvp && lvp !== 0 && lvp !== -1)) failed.push('lvp');
    if (c.engineType && !c.engineType.includes(flight.engineType)) failed.push('engineType');
    if (c.acftType && !boolMapAllows(c.acftType, flight.acftType)) failed.push('acftType');
    if (c.engineCount && !String(c.engineCount).includes(String(flight.engineCount))) failed.push('engineCount');
    if (c.wtc && !c.wtc.includes(flight.wtc)) failed.push('wtc');
    if (c.mtow && (flight.mtow === undefined || flight.mtow > c.mtow)) failed.push('mtow');
    if (c.dest && !boolMapAllows(c.dest, flight.dest)) failed.push('dest');
    if (c.route?.allow && !Object.values(c.route.allow).some((e) => routeMatches(tokens, e))) failed.push('route.allow');
    if (c.route?.deny && Object.values(c.route.deny).some((e) => routeMatches(tokens, e))) failed.push('route.deny');
    if ((c.timeFrom !== undefined || c.timeTo !== undefined) && !timeWpts.has(v.wpt)) failed.push('time');
    if (c.pilotfiled) {
      const name = sidName(v, s.knownSids);
      const filed = flight.filedSid?.toUpperCase() ?? '';
      const same = name.includes('?')
        ? filed.startsWith(v.base) && filed.endsWith(v.designator) && filed.length === name.length
        : filed === name;
      if (!same) failed.push('pilotfiled');
    }

    const rwys = splitList(c.rwy).filter((r) => dep.has(r));
    if (rwys.length === 0) failed.unshift('rwy');
    if (failed.length > 0) {
      rejected.push({ variantId: v.id, reasons: failed });
      continue;
    }
    for (const rwy of rwys) {
      found.push({
        order: v.order,
        candidate: {
          sid: sidName(v, s.knownSids),
          base: v.base,
          designator: v.designator,
          rwy,
          prio: c.prio ?? DEFAULT_PRIO,
          initial: c.initial ?? airport.maxInitialClimb,
          climbVia: c.climbvia ?? false,
          sidHighlight: c.sidHighlight ?? false,
          clmbHighlight: c.clmbHighlight ?? false,
          equipOk: equipOk(c, flight),
          variantId: v.id,
        },
      });
    }
  }

  found.sort(
    (a, b) => Number(b.candidate.equipOk) - Number(a.candidate.equipOk) || a.candidate.prio - b.candidate.prio || b.order - a.order,
  );
  const candidates = found.map((f) => f.candidate);
  const usable = candidates.filter((c) => c.equipOk);
  const forceManual = usable.some((c) => c.prio === FORCE_MANUAL_PRIO);
  return { best: forceManual ? undefined : usable.find((c) => c.prio !== MANUAL_ONLY_PRIO), candidates, rejected };
}

/**
 * Every SID/runway combination of the airport, for the manual override dropdown.
 * initial, climbVia and the highlights are the first variant's, as vSID takes them for a SID set by hand.
 */
export function allSids(airport: Airport, knownSids?: string[]): SidOption[] {
  const byName = new Map<string, Omit<SidOption, 'sid' | 'rwys'> & { rwys: Set<string> }>();
  for (const v of airport.variants) {
    const name = sidName(v, knownSids);
    const entry = byName.get(name) ?? {
      rwys: new Set<string>(),
      initial: v.cond.initial ?? airport.maxInitialClimb,
      climbVia: v.cond.climbvia ?? false,
      sidHighlight: v.cond.sidHighlight ?? false,
      clmbHighlight: v.cond.clmbHighlight ?? false,
    };
    splitList(v.cond.rwy).forEach((r) => entry.rwys.add(r));
    byName.set(name, entry);
  }
  return [...byName].map(([sid, e]) => ({ sid, ...e, rwys: [...e.rwys] }));
}
