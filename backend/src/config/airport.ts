import { LatLon, parseCoordinate } from '../rules/geo';
import { Conditions, conditionsSchema, RawAirport } from './airport-config.schema';

/**
 * One SID variant ("id" in vSID) with all inherited conditions merged in (sids < waypoint < designator < id).
 * vSID calls a SID base + number + designator; the number comes from the sector file unless the config fixes it
 * (military "NG81" = base NG8, number 1, no designator).
 */
export interface SidVariant {
  /** e.g. "MARUN F 2" – stable id for logs and tests */
  id: string;
  base: string;
  /** "" for SIDs without letter */
  designator: string;
  /** fixed SID number from the config, otherwise taken from the sector file */
  number?: string;
  /** route waypoint that selects this SID; "XXX" = any route */
  wpt: string;
  cond: Conditions;
  /** position in the config file; on equal prio the later variant wins (as in vSID) */
  order: number;
}

export interface Area {
  name: string;
  active: boolean;
  /** inside this (active) area, arrival runways count as departure runways */
  arrAsDep: boolean;
  polygon: LatLon[];
}

export interface Airport {
  icao: string;
  elevation: number;
  runways: string[];
  transAlt: number;
  maxInitialClimb: number;
  customRules: Record<string, boolean>;
  timeMode: boolean;
  timezone: string;
  /** groups of runways that share one runway request queue (vSID combinedRwys) */
  combinedRwys: string[][];
  variants: SidVariant[];
  areas: Record<string, Area>;
}

const conditionKeys = new Set(Object.keys(conditionsSchema.shape));

function splitLevel(obj: Record<string, unknown>) {
  const own: Record<string, unknown> = {};
  const children: [string, Record<string, unknown>][] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (conditionKeys.has(k)) own[k] = v;
    else children.push([k, v as Record<string, unknown>]);
  }
  return { own: own as Conditions, children };
}

/**
 * Lower level wins per key. route, actArrRwy and actDepRwy are replaced per allow/deny like in vSID, so a
 * variant's "deny" keeps the SID's "allow". shortcut: vSID applies a level's keys only to children that follow
 * them in the file; here they apply to all children. No EDGG config relies on the order (checked 2026-10-25).
 */
function inherit(parent: Conditions, own: Conditions): Conditions {
  const out: Conditions = { ...parent, ...own };
  for (const k of ['route', 'actArrRwy', 'actDepRwy'] as const) {
    if (parent[k] && own[k]) out[k] = { ...parent[k], ...own[k] } as never;
  }
  return out;
}

/** "NG81" -> base NG8 + fixed number 1 (vSID: last char a digit, more than one digit, longer than 2). */
function splitFixedNumber(key: string): { base: string; number?: string } {
  const digits = key.replace(/\D/g, '').length;
  return /\d$/.test(key) && digits > 1 && key.length > 2 ? { base: key.slice(0, -1), number: key.slice(-1) } : { base: key };
}

export function normalizeAirport(icao: string, raw: RawAirport): Airport {
  const variants: SidVariant[] = [];
  const field = splitLevel(raw.sids as Record<string, unknown>);

  for (const [baseKey, sid] of field.children) {
    const { base, number } = splitFixedNumber(baseKey);
    const sidLevel = splitLevel(sid);
    const sidCond = inherit(field.own, sidLevel.own);
    for (const [desigKey, desig] of sidLevel.children) {
      // a key with a digit or "XXX" is a SID without designator letter
      const designator = /\d/.test(desigKey) || desigKey === 'XXX' ? '' : desigKey;
      const desigLevel = splitLevel(desig);
      const desigCond = inherit(sidCond, desigLevel.own);
      for (const [idKey, variant] of desigLevel.children) {
        const cond = inherit(desigCond, variant as Conditions);
        variants.push({
          id: `${baseKey} ${desigKey} ${idKey}`,
          base,
          designator,
          number,
          // the lowest level's wpt wins; without one a SID is found by its name (vSID: a fixed-number base keeps the airport-level wpt)
          wpt: (
            (variant as Conditions).wpt ??
            desigLevel.own.wpt ??
            sidLevel.own.wpt ??
            (number ? field.own.wpt : undefined) ??
            base
          ).toUpperCase(),
          cond,
          order: variants.length,
        });
      }
    }
  }

  const areas: Record<string, Area> = {};
  for (const [name, a] of Object.entries(raw.areas)) {
    const points = Object.keys(a)
      .filter((k) => /^p\d+$/.test(k))
      .sort((x, y) => Number(x.slice(1)) - Number(y.slice(1)))
      .map((k) => {
        const p = a[k] as { lat: string; lon: string };
        return { lat: parseCoordinate(p.lat), lon: parseCoordinate(p.lon) };
      });
    areas[name] = { name, active: a.active, arrAsDep: a.arrAsDep ?? false, polygon: points };
  }

  return {
    icao,
    elevation: raw.elevation,
    runways: splitList(raw.runways),
    transAlt: raw.transAlt,
    maxInitialClimb: raw.maxInitialClimb,
    customRules: raw.customRules,
    timeMode: raw.timeMode,
    timezone: raw.timezone,
    combinedRwys: Object.values(raw.combinedRwys).map((g) => g.map((r) => r.toUpperCase())),
    variants,
    areas,
  };
}

export function splitList(s: string | undefined): string[] {
  return (s ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}
