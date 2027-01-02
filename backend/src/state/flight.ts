import { PluginFlight } from '../gateway/protocol';
import { Flight } from '../rules/types';

// vSID's FAA capability -> ICAO equipment table (fplnManager getEquip); unknown letters count as L.
const FAA_TO_ICAO: Record<string, string> = {
  D: 'SDF',
  B: 'SDF',
  A: 'SDF',
  M: 'DFILTUV',
  N: 'DFILTUV',
  P: 'DFILTUV',
  Y: 'SDFIRY',
  C: 'SDFIRY',
  I: 'SDFIRY',
  V: 'SDFGRY',
  S: 'SDFGRY',
  G: 'SDFGRY',
  W: 'SDFWY',
  Z: 'SDE2E3FIJ1RWY',
  L: 'SDE2E3FGIJ1RWY',
};
const FULL_EQUIPMENT = FAA_TO_ICAO.L;

/** Aircraft data from the owner's vSID folder: MTOW (ICAO_Aircraft.json) and RNAV types (RNAV_List.json). */
export interface AircraftData {
  mtow?: Map<string, number>;
  rnavTypes?: Set<string>;
}

/**
 * Item 10a equipment as vSID sees it: types on vSID's RNAV list count as fully equipped; otherwise the ICAO
 * equipment ("A320/M-SDE2E3FGHIJ1RWXY/LB1" -> "SDE2E3FGHIJ1RWXY"), else the FAA capability letter mapped; "" unknown.
 */
export function equipment(f: Pick<PluginFlight, 'acftType' | 'capabilities' | 'acftInfo'>, rnavTypes?: Set<string>): string {
  if (rnavTypes?.has(f.acftType.toUpperCase())) return FULL_EQUIPMENT;
  const parts = f.acftInfo.toUpperCase().split('-');
  if (parts.length >= 2) return parts[1].split('/')[0];
  const cap = f.capabilities.trim().toUpperCase();
  return cap && cap !== '?' ? (FAA_TO_ICAO[cap] ?? FULL_EQUIPMENT) : '';
}

/** vSID's RNAV check: fails only for known equipment without A, B, G, R or I and no PBN. */
export function rnavCapable(equip: string, pbn: string): boolean {
  return !(equip.length > 1 && !/[ABGRI]/.test(equip) && !pbn);
}

/** aircraft: MTOW and RNAV types from the plugin's vSID folder; without them mtow rules never match. */
export function toEngineFlight(f: PluginFlight, aircraft: AircraftData = {}): Flight {
  const equip = equipment(f, aircraft.rnavTypes);
  const pbn = f.pbn ?? '';
  return {
    callsign: f.callsign,
    vfr: f.planType?.toUpperCase() === 'V',
    dest: f.dest,
    acftType: f.acftType,
    wtc: f.wtc,
    engineCount: f.engineCount,
    engineType: f.engineType,
    rnav: rnavCapable(equip, pbn),
    equip,
    pbn,
    route: f.route,
    filedSid: f.sid || undefined,
    mtow: aircraft.mtow?.get(f.acftType.toUpperCase()),
    position: f.position,
  };
}

/** CDM times of one flight, "HHMM" UTC; a missing field is left out. */
export interface CdmTimes {
  asrt?: string;
  tsac?: string;
  tobt?: string;
  tsat?: string;
  ttot?: string;
  ctot?: string;
  /** de-icing selected in CDM: "STND" or the name of the remote pad */
  deIce?: string;
  /** the pilot asked for de-icing on the VDGS (CDM server) */
  deIceRequested?: boolean;
  ecfmpId?: string;
  /** most penalising ATFCM regulation behind the CTOT, e.g. "LOWW" */
  regulation?: string;
  /** CDM network status from the CDM server ("REA", "COMPLY", "FLS-CDM", ...) */
  status?: string;
  /** who set the TOBT, as CDM's TOBT-SET-BY: P pilot, A ATC; undefined = nobody reported one, CDM took the EOBT */
  tobtSetBy?: 'P' | 'A';
  /** pilot's request from the vIFF VDGS (CDM server): "STUP" = silent start-up request, "CLR-121.855" = given with that frequency; also "PUSH", "TAXI" */
  request?: string;
  /** start-up was approved here for a silent request, but the CDM server still says STUP after a while */
  requestUnconfirmed?: boolean;
  /** the strip TOBT is newer than the server's: the status is not updated yet */
  statusPending?: boolean;
}

/** Server values first; what a controller set locally in the strip annotation (e.g. ASRT) wins. */
export function mergeCdm(server: CdmTimes | undefined, annotation: CdmTimes | undefined): CdmTimes | undefined {
  if (!server && !annotation) return undefined;
  return { ...server, ...annotation };
}

// Field order of the CDM plugin (rpuig2001/CDM, CDM_TimerAndStrip.cpp):
// ASRT/TSAC/TOBT/TSAT/TTOT/deIce/ecfmpId/manualCtot/CTOC/setBy
const CDM_FIELDS = ['asrt', 'tsac', 'tobt', 'tsat', 'ttot', 'deIce', 'ecfmpId', 'manualCtot', 'ctoc', 'setBy'] as const;

/** Parses flight strip annotation 0 of the CDM plugin. Undefined when the annotation is not CDM data. */
export function parseCdm(annotation: string | undefined): CdmTimes | undefined {
  if (!annotation?.includes('/')) return undefined;
  const raw: Record<string, string> = {};
  for (const [i, v] of annotation.split('/').slice(0, CDM_FIELDS.length).entries()) raw[CDM_FIELDS[i]] = v.trim();
  // times may carry seconds ("HHMMSS"); anything else in a time slot means it is not CDM's annotation
  const time = (v: string | undefined) => (v && /^\d{4}(\d{2})?$/.test(v) ? v.slice(0, 4) : undefined);
  const out: CdmTimes = {
    asrt: time(raw.asrt),
    tsac: time(raw.tsac),
    tobt: time(raw.tobt),
    tsat: time(raw.tsat),
    ttot: time(raw.ttot),
    ctot: time(raw.manualCtot) ?? time(raw.ctoc),
    deIce: raw.deIce || undefined,
    ecfmpId: raw.ecfmpId || undefined,
    tobtSetBy: raw.setBy === 'P' || raw.setBy === 'A' ? raw.setBy : undefined,
  };
  const defined = Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as CdmTimes;
  return Object.keys(defined).length ? defined : undefined;
}

/** Minutes from now until "HHMM" UTC, wrapped to ±12 h so times past midnight work both ways. */
export function minutesUntil(hhmm: string, now: Date): number {
  const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2, 4));
  const diff = t - (now.getUTCHours() * 60 + now.getUTCMinutes());
  return ((diff + 720 + 1440) % 1440) - 720;
}

/** The start-up window: TSAT -5 to +5 min. */
const STARTUP_TSAT_WINDOW_MIN = 5;

/**
 * Whether the clearance comes with start-up approved by default: only inside the TSAT window, so never without a TSAT.
 * The controller can always switch it.
 * shortcut: only the TSAT window counts so far; stand, de-icing, traffic and CTOT rules are still to be defined.
 */
export function startupDefault(cdm: CdmTimes | undefined, now: Date): { approved: boolean; reason: string } {
  if (!cdm?.tsat) return { approved: false, reason: 'no TSAT' };
  const inMin = minutesUntil(cdm.tsat, now);
  if (inMin < -STARTUP_TSAT_WINDOW_MIN) return { approved: false, reason: `TSAT ${cdm.tsat}Z expired` };
  if (inMin <= STARTUP_TSAT_WINDOW_MIN) return { approved: true, reason: `TSAT ${cdm.tsat}Z` };
  return { approved: false, reason: `TSAT ${cdm.tsat}Z in ${inMin} min` };
}

/** Codes that mean "nothing assigned yet"; 1234 is the default of some add-ons (PMDG) that ends up as assigned code. */
export function needsSquawk(squawk: string): boolean {
  return ['', '0000', '2000', '1234'].includes(squawk.trim());
}

/** Callsigns whose code another flight already has; the cleared or earlier flight keeps it. */
export function duplicateSquawks(flights: { callsign: string; squawk: string; cleared: boolean }[]): Set<string> {
  const out = new Set<string>();
  for (const [i, f] of flights.entries())
    if (!needsSquawk(f.squawk) && flights.some((o, j) => j !== i && o.squawk === f.squawk && (o.cleared || (j < i && !f.cleared))))
      out.add(f.callsign);
  return out;
}

/** Ground states from which start-up still makes sense (PARK: on block after a previous flight); later ones (PUSH, TAXI, ...) are never set back. */
export function canStartUp(groundState: string): boolean {
  return ['', 'ONFREQ', 'DE-ICE', 'PARK'].includes(groundState);
}

// "CINDY8S", or a military SID with fixed number and no letter like "NG81"
const SID_TOKEN = /^(?:[A-Z]{2,5}\d[A-Z]|[A-Z]{2}\d{2,4})$/;
const RWY = /^\d{2}[LCR]?$/;

/** "SID/RWY" if the route starts with an explicitly assigned departure, e.g. "CINDY8S/18". */
export function explicitSid(route: string): string | undefined {
  const first = route.trim().toUpperCase().split(/\s+/)[0] ?? '';
  const [sid, rwy] = first.split('/');
  return SID_TOKEN.test(sid) && rwy !== undefined && RWY.test(rwy) ? first : undefined;
}

/**
 * Route with "SID/RWY" in front, which is how ES takes a SID from the route.
 * Leading tokens that already carry a departure (ORIG, ORIG/RWY, SID, SID/RWY) are replaced.
 */
export function buildRoute(route: string, sid: string, rwy: string, origin: string): string {
  if (!SID_TOKEN.test(sid)) throw new Error(`"${sid}" is not a full SID name`);
  if (!RWY.test(rwy)) throw new Error(`"${rwy}" is not a runway`);
  const tokens = route.toUpperCase().split(/\s+/).filter(Boolean);
  while (tokens.length > 0) {
    const [head, suffix] = tokens[0].split('/');
    const isDeparture = head === origin || SID_TOKEN.test(head);
    if (!isDeparture || (suffix !== undefined && !RWY.test(suffix))) break;
    tokens.shift();
  }
  return [`${sid}/${rwy}`, ...tokens].join(' ');
}

/** ES ground state that makes vSID 0.16 drop a request of the type (on the change into that state only) */
const ENDED_BY_STATE: Record<string, string[]> = {
  'ST-UP': ['startup', 'rwy startup'],
  PUSH: ['pushback'],
  TAXI: ['taxi'],
  DEPA: ['rwy departure'],
};

/**
 * Plugin versions as the plugin reads them from CDM.dll / vSID.dll ("2.32.1b", "0.16.0"): -1 if a is older than b, 0 if
 * equal on the parts b has (so "2.32.1b" is within "2.32"), 1 if newer; undefined unless a starts with a dotted number.
 */
export function compareVersions(a: string, b: string): number | undefined {
  const parts = (v: string) => /^(\d+(?:\.\d+)*)[a-z]*$/i.exec(v.trim())?.[1].split('.').map(Number);
  const x = parts(a);
  const y = parts(b) ?? [];
  if (!x) return undefined;
  for (let i = 0; i < y.length; i++) if ((x[i] ?? 0) !== y[i]) return (x[i] ?? 0) < y[i] ? -1 : 1;
  return 0;
}

/** vSID request sync as Delivery knows it: up to 0.16 (RWY Departure, requests dropped locally without broadcast). */
const VSID_NEWEST = '0.16';
const VSID_SINCE: Record<string, string> = { 'RWY Departure': '0.16' };

/**
 * Why the request sync with the controller's own vSID may fail, undefined if it should work: loaded before Delivery (its
 * broadcasts never reach us), version not recognised or newer than known. Nothing to say without vSID in ES.
 */
export function vsidProblem(v: { loaded: boolean; version: string; loadedFirst: boolean }): string | undefined {
  if (!v.loaded) return undefined;
  if (v.loadedFirst) return 'vSID was loaded before Delivery, so its requests do not reach the REQ column: unload vSID and load it again';
  const cmp = compareVersions(v.version, VSID_NEWEST);
  if (cmp === undefined) return 'vSID version not recognised, requests may not match';
  if (cmp > 0) return `vSID ${v.version} is not known to Delivery yet (known up to ${VSID_NEWEST}.x), requests may not match`;
  return undefined;
}

/** Why vSID (of that version, "" = unknown) does not know this request type, undefined if it does or the version is unknown. */
export function vsidRequestProblem(version: string, request: string): string | undefined {
  const since = VSID_SINCE[request];
  if (!since || (compareVersions(version, since) ?? 0) >= 0) return undefined;
  return `${request} needs vSID ${since} or newer, ${version} is loaded`;
}

/**
 * The scratchpad text without a vSID request broadcast in it (".vsid_req_<type>/<n>", any case). The text to restore
 * after our own broadcast comes from a snapshot that may have caught someone else's broadcast (vSID, or the CDM plugin's
 * vSID mode, which leaves it there for up to 5 s); writing that back would send their request again (#54, #59).
 */
export function withoutVsidReq(scratchpad: string): string {
  return scratchpad.replace(/\.vsid_req_[^/]*(?:\/\d*)?/gi, '').trim();
}

/**
 * Requests vSID 0.16 drops locally, without a "No Req" broadcast, between two snapshots: a clearance request when the
 * clearance flag gets set, others when the ground state changes into the state above. Like vSID only on the change, and
 * only for a request that was already there before it. Returns callsign -> the request's unix seconds.
 */
export function requestsEndedBy(
  prev: Pick<PluginFlight, 'callsign' | 'cleared' | 'groundState' | 'vsidReq'>[],
  next: Pick<PluginFlight, 'callsign' | 'cleared' | 'groundState' | 'vsidReq'>[],
): Map<string, number> {
  const ended = new Map<string, number>();
  for (const f of next) {
    const p = prev.find((x) => x.callsign === f.callsign);
    const req = f.vsidReq;
    if (!req || !p?.vsidReq || p.vsidReq.since !== req.since || p.vsidReq.type !== req.type) continue;
    const type = req.type.toLowerCase();
    const byClearance = type === 'clearance' && !p.cleared && f.cleared;
    const byState = p.groundState !== f.groundState && !!ENDED_BY_STATE[f.groundState]?.includes(type);
    if (byClearance || byState) ended.set(f.callsign, req.since);
  }
  return ended;
}

/**
 * vSID's request tag item: a letter and the place in the queue, the oldest request being 1 ("C2"). Plain requests
 * use the type's first letter and queue per type, a "rwy startup" counting in the start-up queue too (vSID 0.16 files
 * it in the airport-wide queue as well; departure has none). Runway requests show "D" for "rwy departure", else "R",
 * and queue per runway: a request sits in the queue of its runway and of every runway combined with it
 * (combinedRwys), and vSID shows the place in the first of those queues. Returns callsign -> label.
 */
export function requestLabels(
  flights: Pick<PluginFlight, 'callsign' | 'rwy' | 'vsidReq'>[],
  combinedRwys: string[][] = [],
): Map<string, string> {
  const targets = (rwy = '') => {
    const r = rwy.toUpperCase();
    return new Set([r, ...combinedRwys.filter((g) => g.includes(r)).flat()]);
  };
  const reqs = flights.flatMap((f) =>
    f.vsidReq ? [{ callsign: f.callsign, type: f.vsidReq.type.toLowerCase(), since: f.vsidReq.since, rwys: targets(f.rwy) }] : [],
  );
  const labels = new Map<string, string>();
  for (const f of reqs) {
    const isRwy = f.type.startsWith('rwy ');
    const queueRwy = [...f.rwys].sort()[0];
    const queue = isRwy
      ? reqs.filter((g) => g.type === f.type && g.rwys.has(queueRwy))
      : reqs.filter((g) => g.type === f.type || (f.type === 'startup' && g.type === 'rwy startup'));
    // vSID orders by request time, equal times by callsign descending
    const place = 1 + queue.filter((g) => g.since < f.since || (g.since === f.since && g.callsign > f.callsign)).length;
    const letter = isRwy ? (f.type === 'rwy departure' ? 'D' : 'R') : f.type.charAt(0).toUpperCase();
    labels.set(f.callsign, `${letter}${place}`);
  }
  return labels;
}
