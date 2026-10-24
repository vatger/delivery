import { PluginFlight } from '../gateway/protocol';
import { Flight } from '../rules/types';

// FAA capability letters that mean RNAV (see GetCapibilities in EuroScopePlugIn.h).
const RNAV_CAPABILITIES = new Set(['Y', 'C', 'I', 'E', 'F', 'G', 'R', 'W', 'Q']);

/**
 * RNAV capability from ES data. ICAO plans ("A320/M-SDE2E3FGHIJ1RWXY/LB1") are decided by the PBN
 * letter R in item 10a; otherwise the FAA capability letter. Unknown counts as RNAV, as nearly all
 * VATSIM traffic is, so missing data never forces the non-RNAV SID.
 */
export function deriveRnav(capabilities: string, acftInfo: string): boolean {
  const icao = /^[A-Z0-9]{2,4}\/[LMHJ]-([A-Z0-9]+)\//.exec(acftInfo.toUpperCase());
  if (icao) return icao[1].includes('R');
  if (capabilities && capabilities !== '?') return RNAV_CAPABILITIES.has(capabilities.toUpperCase());
  return true;
}

export function toEngineFlight(f: PluginFlight): Flight {
  return {
    callsign: f.callsign,
    vfr: f.planType?.toUpperCase() === 'V',
    dest: f.dest,
    acftType: f.acftType,
    wtc: f.wtc,
    engineCount: f.engineCount,
    engineType: f.engineType,
    rnav: deriveRnav(f.capabilities, f.acftInfo),
    route: f.route,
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
  deIce?: string;
  ecfmpId?: string;
  /** most penalising ATFCM regulation behind the CTOT, e.g. "LOWW" */
  regulation?: string;
}

/** Server values first; what a controller set locally in the strip annotation (e.g. ASRT) wins. */
export function mergeCdm(server: CdmTimes | undefined, annotation: CdmTimes | undefined): CdmTimes | undefined {
  if (!server && !annotation) return undefined;
  return { ...server, ...annotation };
}

// Field order of the CDM plugin (rpuig2001/CDM, CDM_TimerAndStrip.cpp):
// ASRT/TSAC/TOBT/TSAT/TTOT/deIce/ecfmpId/manualCtot/CTOC/setBy
const CDM_FIELDS = ['asrt', 'tsac', 'tobt', 'tsat', 'ttot', 'deIce', 'ecfmpId', 'manualCtot', 'ctoc'] as const;

/** Parses flight strip annotation 0 of the CDM plugin. Undefined when the annotation is not CDM data. */
export function parseCdm(annotation: string | undefined): CdmTimes | undefined {
  if (!annotation || !annotation.includes('/')) return undefined;
  const raw: Record<string, string> = {};
  annotation.split('/').forEach((v, i) => i < CDM_FIELDS.length && (raw[CDM_FIELDS[i]] = v.trim()));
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
  };
  const defined = Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as CdmTimes;
  return Object.keys(defined).length ? defined : undefined;
}

const SID_TOKEN = /^[A-Z]{2,5}\d[A-Z]$/;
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
