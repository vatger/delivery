import { Conditions, RawAirport, conditionsSchema } from './airport-config.schema';
import { LatLon, parseCoordinate } from '../rules/geo';

/** One numbered SID variant with all inherited conditions merged in (SID < designator < variant). */
export interface SidVariant {
  /** e.g. "MARUN F 2" – stable id for logs and tests */
  id: string;
  base: string;
  designator: string;
  cond: Conditions;
  /** position in the config file, breaks prio ties */
  order: number;
}

export interface Area {
  name: string;
  active: boolean;
  polygon: LatLon[];
}

export interface Airport {
  icao: string;
  elevation: number;
  runways: string[];
  transAlt: number;
  maxInitialClimb: number;
  climbVia: boolean;
  customRules: Record<string, boolean>;
  timeMode: boolean;
  timezone: string;
  sidBases: string[];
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

export function normalizeAirport(icao: string, raw: RawAirport): Airport {
  const variants: SidVariant[] = [];
  const sidBases: string[] = [];
  let climbVia = false;

  for (const [base, sid] of Object.entries(raw.sids)) {
    if (typeof sid === 'boolean') {
      if (base === 'climbvia') climbVia = sid;
      else throw new Error(`${icao}: unexpected flag sids.${base}`);
      continue;
    }
    sidBases.push(base);
    const sidLevel = splitLevel(sid);
    for (const [designator, desig] of sidLevel.children) {
      if (!/^[A-Z]$/.test(designator)) throw new Error(`${icao}: ${base}.${designator} is not a designator letter`);
      const desigLevel = splitLevel(desig);
      for (const [num, variant] of desigLevel.children) {
        if (!/^\d+$/.test(num)) throw new Error(`${icao}: ${base}.${designator}.${num} is not a variant number`);
        variants.push({
          id: `${base} ${designator} ${num}`,
          base,
          designator,
          cond: { ...sidLevel.own, ...desigLevel.own, ...(variant as Conditions) },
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
    areas[name] = { name, active: a.active, polygon: points };
  }

  return {
    icao,
    elevation: raw.elevation,
    runways: splitList(raw.runways),
    transAlt: raw.transAlt,
    maxInitialClimb: raw.maxInitialClimb,
    climbVia,
    customRules: raw.customRules,
    timeMode: raw.timeMode,
    timezone: raw.timezone,
    sidBases,
    variants,
    areas,
  };
}

export function splitList(s: string | undefined): string[] {
  return (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);
}
