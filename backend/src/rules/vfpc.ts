import { z } from 'zod';

// VFPC (github.com/hpeter2/VFPC, GPL-3.0) Sid.json: per airport and SID waypoint a list of variants, top to bottom.
// Read as the configs are meant, not with VFPC's quirks: forbidden_fls may be a number (VFPC ignores it then), airways
// match whole route tokens (VFPC: substrings), engine letters each count ("JTP"), and a variant whose engine does not
// fit falls through to the next one (VFPC fails it with ENG).

const list = <T extends z.ZodTypeAny>(t: T) => z.union([t, z.array(t)]).transform((v) => (Array.isArray(v) ? v : [v]));

const variantSchema = z.object({
  suffix: z.string().optional(),
  destinations: z.array(z.string()).optional(),
  airways: z.array(z.string()).optional(),
  engine: list(z.string()).optional(),
  navigation: z.string().optional(),
  direction: z.string().default('ANY'),
  min_fl: z.number().optional(),
  max_fl: z.number().optional(),
  forbidden_fls: list(z.number()).optional(),
});
const configSchema = z.array(z.object({ icao: z.string(), sids: z.record(z.string(), z.array(variantSchema)).default({}) }).passthrough());

export type VfpcVariant = z.infer<typeof variantSchema>;
/** airport ICAO -> SID waypoint -> variants */
export type VfpcConfig = Map<string, Record<string, VfpcVariant[]>>;

/** Fail codes as the VFPC tag item shows them. */
export type VfpcFail = 'SID' | 'ENG' | 'E/O' | 'MIN' | 'MAX' | 'FLR' | 'NAV';

export interface VfpcResult {
  /** SID waypoint checked, "" if there was no SID */
  sid: string;
  /** empty = OK */
  fails: VfpcFail[];
  reasons: string[];
}

export function parseVfpc(text: string): { config?: VfpcConfig; error?: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { error: `Sid.json is not valid JSON: ${(e as Error).message}` };
  }
  const r = configSchema.safeParse(json);
  if (!r.success) {
    const i = r.error.issues[0];
    return { error: `Sid.json: ${i.path.join('.')}: ${i.message}` };
  }
  return { config: new Map(r.data.map((a) => [a.icao.toUpperCase(), a.sids])) };
}

export interface VfpcFlight {
  planType?: string;
  dest: string;
  route: string;
  /** feet */
  rfl: number;
  engineType: string;
  capabilities: string;
}

/** undefined when nothing is to be checked: VFR, or the airport is not in the config. */
export function checkVfpc(config: VfpcConfig | undefined, origin: string, f: VfpcFlight, sid: string): VfpcResult | undefined {
  const sids = config?.get(origin.toUpperCase());
  if (!sids || f.planType?.toUpperCase() === 'V') return undefined;
  const name = sid.trim().toUpperCase();
  const base = /^[A-Z]+/.exec(name)?.[0] ?? '';
  const designator = name.slice(base.length);
  if (!base || (!designator && base !== 'VCT')) return { sid: '', fails: ['SID'], reasons: ['no SID assigned'] };
  const variants = sids[base];
  if (!variants) return { sid: base, fails: ['SID'], reasons: [`${base} is not in Sid.json for ${origin}`] };

  const dest = f.dest.toUpperCase();
  const tokens = new Set(f.route.toUpperCase().split(/[\s/]+/));
  const engine = f.engineType.toUpperCase();
  const fl = Math.floor(f.rfl / 100);
  let engineMiss: string | undefined;
  for (const v of variants) {
    if (v.suffix && !designator.endsWith(v.suffix.toUpperCase())) continue;
    if (v.destinations?.length && !v.destinations.some((d) => dest.startsWith(d.toUpperCase()))) continue;
    if (v.airways?.length && !v.airways.some((a) => tokens.has(a.toUpperCase()))) continue;
    const engines = v.engine?.join('').toUpperCase();
    if (engines && !engines.includes(engine)) {
      engineMiss ??= engines;
      continue;
    }
    const fails: VfpcFail[] = [];
    const reasons: string[] = [];
    const fail = (code: VfpcFail, reason: string) => {
      fails.push(code);
      reasons.push(reason);
    };
    const direction = v.direction.toUpperCase();
    const even = Math.floor(f.rfl / 1000) % 2 === 0;
    if ((direction === 'EVEN' && !even) || (direction === 'ODD' && even)) fail('E/O', `FL${fl} is not ${direction.toLowerCase()}`);
    if (v.min_fl && fl < v.min_fl) fail('MIN', `FL${fl} below minimum FL${v.min_fl}`);
    if (v.max_fl && fl > v.max_fl) fail('MAX', `FL${fl} above maximum FL${v.max_fl}`);
    if (v.forbidden_fls?.includes(fl)) fail('FLR', `FL${fl} is not allowed`);
    if (v.navigation && !(f.capabilities && v.navigation.toUpperCase().includes(f.capabilities.toUpperCase())))
      fail('NAV', `capability ${f.capabilities || '?'} not in ${v.navigation}`);
    return { sid: base, fails, reasons };
  }
  if (engineMiss) return { sid: base, fails: ['ENG'], reasons: [`engine ${engine || '?'} not allowed on ${base} (${engineMiss})`] };
  return { sid: base, fails: ['SID'], reasons: [`route or destination fits no ${base} entry in Sid.json`] };
}
