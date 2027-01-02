import type { Candidate, FlightView, SidOption } from './protocol';

/**
 * Where a departure stands in the delivery workflow. Drives row colour, list section and what Enter does.
 *   nosid   – IFR, no rule matches and nothing assigned: controller must pick a SID
 *   todo    – suggestion not applied yet
 *   ready   – SID and initial climb set, clearance not given yet
 *   cleared – clearance flag set
 *   vfr     – no SID business
 */
export type Status = 'nosid' | 'todo' | 'ready' | 'cleared' | 'vfr';

export interface Row {
  flight: FlightView;
  status: Status;
  best?: Candidate;
  /** SID/runway ES currently has: an explicit "SID/RWY" route token wins over ES' own guess */
  current?: { sid: string; rwy: string };
  /** a SID was put into the route explicitly (by us or another tool) */
  explicit: boolean;
  /** current SID differs from the suggestion although assigned on purpose */
  manual: boolean;
  /** SID, runway and climb the clearance would contain right now */
  plan?: { sid: string; rwy: string; initial: number };
}

const ROUTE_SID = /^([A-Z]{2,5}\d[A-Z])\/(\d{2}[LCR]?)$/;

export function explicitSid(route: string): { sid: string; rwy: string } | undefined {
  const first = route.trim().toUpperCase().split(/\s+/)[0] ?? '';
  const m = ROUTE_SID.exec(first);
  return m ? { sid: m[1], rwy: m[2] } : undefined;
}

export function toRow(flight: FlightView): Row {
  const best = flight.suggestion.best;
  const fromRoute = explicitSid(flight.route);
  const current = fromRoute ?? (flight.sid ? { sid: flight.sid, rwy: flight.rwy } : undefined);
  const matches = !!best && !!current && current.sid === best.sid && current.rwy === best.rwy;
  const decided = !!fromRoute || matches;

  let status: Status;
  if (flight.planType?.toUpperCase() === 'V') status = 'vfr';
  else if (flight.cleared) status = 'cleared';
  else if (!best && !fromRoute) status = 'nosid';
  else if (decided && flight.clearedAlt > 0) status = 'ready';
  else status = 'todo';

  const sidRwy = decided ? current : best;
  const initial = flight.clearedAlt > 0 ? flight.clearedAlt : best?.initial;
  const plan = sidRwy && initial ? { sid: sidRwy.sid, rwy: sidRwy.rwy, initial } : undefined;

  return { flight, status, best, current, explicit: !!fromRoute, manual: !!fromRoute && !matches, plan };
}

/** vSID display options (climb via SID, highlights) of a SID: the matching variant's, else (picked by hand) the config's. */
export function sidOptions(f: FlightView, allSids: SidOption[], plan?: { sid: string; rwy: string }) {
  if (!plan) return undefined;
  return f.suggestion.candidates.find((c) => c.sid === plan.sid && c.rwy === plan.rwy) ?? allSids.find((s) => s.sid === plan.sid);
}

/** No usable code, as the backend's needsSquawk: empty, or a default code that counts as not assigned. */
export function noSquawk(squawk: string): boolean {
  return ['', '0000', '2000', '1234'].includes(squawk.trim());
}

/** Who set the TOBT, for tooltips and the clearance dialog. */
export function tobtSource(cdm: FlightView['cdm']): string {
  return cdm?.tobtSetBy === 'P' ? 'by pilot' : cdm?.tobtSetBy === 'A' ? 'by ATC' : 'from EOBT';
}

/** De-icing as the CDM plugin's DE-ICE tag item: what is selected, else REQ for an open request of the pilot. */
export function deIceLabel(cdm: FlightView['cdm']): string | undefined {
  return cdm?.deIce ?? (cdm?.deIceRequested ? 'REQ' : undefined);
}

/** Minutes from now until EOBT, with the day wrap handled (EOBTs are a few hours around now at most). */
export function minutesUntil(eobt: string | undefined, now: Date): number | undefined {
  const m = /^(\d{2})(\d{2})$/.exec(eobt?.trim() ?? '');
  if (!m) return undefined;
  let diff = Number(m[1]) * 60 + Number(m[2]) - (now.getUTCHours() * 60 + now.getUTCMinutes());
  if (diff < -720) diff += 1440;
  if (diff > 720) diff -= 1440;
  return diff;
}

/** The time a flight is planned to go: CDM TSAT, else TOBT, else the filed EOBT. */
export function plannedTime(f: Row['flight']): string | undefined {
  return f.cdm?.tsat ?? f.cdm?.tobt ?? f.eobt;
}

/** Flights by TSAT / TOBT / EOBT (nothing known last), callsign as tie breaker. */
export function sortByEobt(rows: Row[], now: Date): Row[] {
  const key = (r: Row) => minutesUntil(plannedTime(r.flight), now) ?? Number.MAX_SAFE_INTEGER;
  return [...rows].sort((a, b) => key(a) - key(b) || a.flight.callsign.localeCompare(b.flight.callsign));
}

/**
 * Text-only pilot: ES communication type T (any case), or, while ES knows no type (?, blank), "/T/" in the remarks
 * as filed by the pilot. A type set to V or R by the controller wins over the remarks.
 */
export function textOnly(f: Pick<Row['flight'], 'commType' | 'remarks'>): boolean {
  const t = f.commType?.trim().toUpperCase() ?? '';
  if (t === 'T') return true;
  return (t === '' || t === '?') && /\/T\//i.test(f.remarks ?? '');
}

/** Ground states before start-up (as backend canStartUp): a cleared flight here still waits for start-up. */
const BEFORE_STARTUP = ['', 'ONFREQ', 'DE-ICE', 'PARK'];

/** Cleared, start-up can still be given. */
export function awaitsStartup(r: Row): boolean {
  return r.status === 'cleared' && BEFORE_STARTUP.includes(r.flight.groundState);
}

/** Ground states from start-up until take-off. */
const TOWARDS_RUNWAY = ['ST-UP', 'PUSH', 'TAXI', 'LINEUP'];

/**
 * The top bar's flights towards the runway: every IFR flight from start-up up to and including line-up, also one
 * without the clearance flag (DCL before WILCO, start-up given elsewhere); at take-off (DEPA) it drops out.
 * Active DEP runways always show, even at 0.
 */
export function runwayCounts(rows: Row[], depRwys: string[] = []): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(depRwys.map((r) => [r, 0]));
  for (const r of rows) {
    const rwy = r.current?.rwy || r.flight.rwy;
    if (rwy && r.status !== 'vfr' && TOWARDS_RUNWAY.includes(r.flight.groundState)) counts[rwy] = (counts[rwy] ?? 0) + 1;
  }
  return counts;
}

export type Section = 'awaiting' | 'open' | 'cleared';
export const SORT_KEYS = ['tobt', 'tsat', 'asrt', 'rwy', 'sid'] as const;
export type SortKey = (typeof SORT_KEYS)[number];
/** A section's column sort; none means by TSAT / TOBT / EOBT. */
export interface Sort {
  key: SortKey;
  desc: boolean;
}

/** Sorted by the chosen column, values nobody has last (also when descending); the planned time breaks ties. */
export function sortRows(rows: Row[], now: Date, sort?: Sort): Row[] {
  const base = sortByEobt(rows, now);
  if (!sort) return base;
  const value = (r: Row): number | string | undefined => {
    const f = r.flight;
    // what the RWY/SID columns show: the plan; a flight without one sorts last
    if (sort.key === 'rwy') return r.plan?.rwy;
    if (sort.key === 'sid') return r.plan?.sid;
    return minutesUntil(sort.key === 'tobt' ? (f.cdm?.tobt ?? f.eobt) : f.cdm?.[sort.key], now);
  };
  return base
    .map((r, i) => ({ r, i, v: value(r) }))
    .sort((a, b) => {
      if (a.v === undefined || b.v === undefined) return a.v === b.v ? a.i - b.i : a.v === undefined ? 1 : -1;
      const c = typeof a.v === 'number' ? a.v - (b.v as number) : String(a.v).localeCompare(String(b.v));
      return (sort.desc ? -c : c) || a.i - b.i;
    })
    .map((x) => x.r);
}

/** Flights with an unanswered DCL request, the longest waiting first. */
export function openDcl(rows: Row[]): Row[] {
  return rows
    .filter((r) => r.flight.dcl?.status === 'RCD')
    .sort((a, b) => a.flight.dcl!.receivedAt.localeCompare(b.flight.dcl!.receivedAt));
}

/** Flights whose pilot asked for clearance (vSID request) on top, the oldest request first; the rest keep their order. */
function clearanceRequestsFirst(rows: Row[]): Row[] {
  const asked = (r: Row) => r.flight.request?.type === 'clearance';
  return [...rows.filter(asked).sort((a, b) => a.flight.request!.since - b.flight.request!.since), ...rows.filter((r) => !asked(r))];
}

/** VFR has no clearance or start-up in the app: the flag or a ground state from ST-UP on finishes it. */
function vfrDone(r: Row): boolean {
  return r.status === 'vfr' && (r.flight.cleared || !BEFORE_STARTUP.includes(r.flight.groundState));
}

/** awaiting: cleared, no start-up yet (top); open: not cleared; cleared: start-up given or later, finished VFR (bottom). */
export function splitRows(
  rows: Row[],
  now: Date,
  sorts: Partial<Record<Section, Sort>> = {},
): { awaiting: Row[]; open: Row[]; cleared: Row[] } {
  const cleared = rows.filter((r) => r.status === 'cleared' || vfrDone(r));
  const waits = awaitsStartup;
  return {
    awaiting: sortRows(cleared.filter(waits), now, sorts.awaiting),
    open: clearanceRequestsFirst(
      sortRows(
        rows.filter((r) => !cleared.includes(r)),
        now,
        sorts.open,
      ),
    ),
    cleared: sortRows(
      cleared.filter((r) => !waits(r)),
      now,
      sorts.cleared,
    ),
  };
}

export const STATUS_LABEL: Record<Status, string> = {
  nosid: 'no SID',
  todo: 'to do',
  ready: 'ready',
  cleared: 'cleared',
  vfr: 'VFR',
};

/** Colour per status. One hue each, used for the row stripe, counters and the legend. */
export const STATUS_COLOR: Record<Status, { stripe: string; text: string; chip: string }> = {
  nosid: { stripe: 'bg-red-500', text: 'text-red-400', chip: 'bg-red-500/15 text-red-300 ring-red-500/40' },
  todo: { stripe: 'bg-amber-400', text: 'text-amber-300', chip: 'bg-amber-400/15 text-amber-200 ring-amber-400/40' },
  ready: { stripe: 'bg-sky-400', text: 'text-sky-300', chip: 'bg-sky-400/15 text-sky-200 ring-sky-400/40' },
  cleared: { stripe: 'bg-emerald-500', text: 'text-emerald-400', chip: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/40' },
  vfr: { stripe: 'bg-zinc-500', text: 'text-zinc-400', chip: 'bg-zinc-500/15 text-zinc-300 ring-zinc-500/40' },
};

/** Human readable rejection reasons (engine check names). */
export const REASON_LABEL: Record<string, string> = {
  rwy: 'runway not active',
  wtc: 'wake category',
  engineCount: 'engine count',
  engineType: 'engine type',
  acftType: 'aircraft type excluded',
  dest: 'destination excluded',
  'route.allow': 'route does not match',
  'route.deny': 'route excluded',
  area: 'area inactive / not in area',
  customRule: 'custom rule off',
  lvp: 'LVP',
  time: 'time of day',
  pilotfiled: 'not filed by pilot',
  actArrRwy: 'arrival runways do not match',
};

/** "5000 ft" up to the transition altitude, "FL70" above. */
export function formatAltitude(ft: number, transAlt: number): string {
  return ft > transAlt ? `FL${Math.round(ft / 100)}` : `${ft} ft`;
}

/**
 * Parses an initial climb. "FL70"/"F70" is a flight level, "A5000"/"A50" an altitude,
 * a bare number is feet ("5000") or hundreds ("70"). Levels and altitudes on the wrong
 * side of the transition altitude are rejected so the readback cannot be wrong.
 */
export function parseAltitude(input: string, transAlt: number): { ft: number } | { error: string } {
  const m = /^(FL|F|A)?\s*(\d{1,5})$/.exec(input.trim().toUpperCase());
  if (!m) return { error: 'e.g. 5000, A50 or FL70' };
  const [, prefix, digits] = m;
  const n = Number(digits);
  const ft = prefix === 'FL' || prefix === 'F' ? n * 100 : n < 1000 ? n * 100 : n;
  if (ft < 1000 || ft > 60000) return { error: 'between 1000 ft and FL600' };
  if ((prefix === 'FL' || prefix === 'F') && ft <= transAlt)
    return { error: `FL${n} is not above the transition altitude (${transAlt} ft)` };
  if (prefix === 'A' && ft > transAlt) return { error: `${ft} ft is above the transition altitude – use FL${ft / 100}` };
  return { ft };
}
