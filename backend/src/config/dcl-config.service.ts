import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Injectable, Optional } from '@nestjs/common';
import { Subject } from 'rxjs';
import { z } from 'zod';
import { clearanceText, DCL_FIELDS, type StartupTexts } from '../state/dcl';

// PDC texts set up by admins: { "texts": [ { "name", "airports": ["EDDF"], "text": "CLRD TO <ades> ..." } ],
// "constants": { "vdgs": "VATS.IM/VDGS" } }. Placeholders are the flight fields (DCL_FIELDS) or a constant.

export const dclConfigSchema = z
  .object({
    texts: z.array(
      z
        .object({
          name: z.string().trim().min(1, 'name is missing'),
          airports: z.array(z.string().regex(/^[A-Z]{4}$/, 'ICAO must be four capital letters')),
          /** the PDC text; with textNoStartup set, only while start-up is approved */
          text: z.string().trim().min(1, 'text is missing'),
          /** the PDC text while start-up is not approved; empty means text */
          textNoStartup: z.string().trim().optional(),
          /** fill <startup_own>; empty means the default wording */
          startup: z.string().trim().optional(),
          noStartup: z.string().trim().optional(),
        })
        .strict(),
    ),
    constants: z.record(z.string().regex(/^[a-z_]+$/, 'name: lower-case letters and _ only'), z.string()).default({}),
  })
  .strict();

export type DclConfig = z.infer<typeof dclConfigSchema>;

/** Validation errors, empty when the config is fine. */
export function validateDcl(config: unknown): string[] {
  const r = dclConfigSchema.safeParse(config);
  // "texts.0.name" reads as "text 1, name" in the editor
  const where = (p: (string | number)[]) =>
    p[0] === 'texts' && typeof p[1] === 'number' ? [`text ${p[1] + 1}`, ...p.slice(2)].join(', ') : p.join('.');
  if (!r.success) return r.error.issues.map((i) => `${where(i.path)}: ${i.message}`);
  const errors: string[] = [];
  for (const name of Object.keys(r.data.constants))
    if (name in DCL_FIELDS) errors.push(`constant <${name}> is already a flight placeholder`);
  const seen = new Map<string, string>();
  for (const t of r.data.texts) {
    for (const a of t.airports) {
      if (seen.has(a)) errors.push(`${a} is in "${seen.get(a)}" and "${t.name}"; an airport can have one text only`);
      seen.set(a, t.name);
    }
    for (const [, k] of [t.text, t.textNoStartup ?? '', t.startup ?? '', t.noStartup ?? ''].join(' ').matchAll(/<([^<>]*)>/g))
      if (!(k in DCL_FIELDS) && !(k in r.data.constants)) errors.push(`"${t.name}": unknown placeholder <${k}>`);
    if (/<startup_own>/.test(`${t.startup ?? ''} ${t.noStartup ?? ''}`))
      errors.push(`"${t.name}": the start-up texts cannot contain <startup_own>`);
  }
  return errors;
}

const SAMPLE = {
  dest: 'EDDM',
  rwy: '25C',
  sid: 'MARUN7F',
  squawk: '1000',
  frequency: '121.900',
  nextFrequency: '121.855',
  atis: 'K',
  remarks: '',
};

/** Each text filled with sample data, with and without start-up, for the admin editor. */
export function dclPreviews(config: DclConfig): { startup: string; noStartup: string }[] {
  return config.texts.map((t) => ({
    startup: clearanceText(t.text, { ...SAMPLE, startup: true }, config.constants, t),
    noStartup: clearanceText(t.text, { ...SAMPLE, startup: false }, config.constants, t),
  }));
}

interface Stored {
  config: DclConfig;
  updatedBy: string;
  updatedAt: string;
}

/** {DATA_DIR}/dcl.json, one file for all airports; every save keeps the previous file in dcl-history/. */
@Injectable()
export class DclConfigService {
  private readonly file: string;
  private stored?: Stored;
  /** emits the ICAO codes whose text may have changed after a save */
  readonly changes = new Subject<string[]>();

  constructor(@Optional() file?: string) {
    this.file = file ?? resolve(process.env.DATA_DIR ?? resolve(__dirname, '../../data'), 'dcl.json');
    if (!existsSync(this.file)) return;
    const stored = JSON.parse(readFileSync(this.file, 'utf8'));
    if (validateDcl(stored.config).length === 0) this.stored = { ...stored, config: dclConfigSchema.parse(stored.config) };
  }

  meta(): Stored {
    return this.stored ?? { config: { texts: [], constants: {} }, updatedBy: '', updatedAt: '' };
  }

  /** The text for the airport and the constants to fill it with. */
  textFor(icao: string): { name: string; template: string; constants: Record<string, string>; startupTexts: StartupTexts } | undefined {
    const c = this.stored?.config;
    const t = c?.texts.find((x) => x.airports.includes(icao));
    return (
      t && {
        name: t.name,
        template: t.text,
        constants: c!.constants,
        startupTexts: { startup: t.startup, noStartup: t.noStartup, textNoStartup: t.textNoStartup },
      }
    );
  }

  /**
   * First text for an airport without one, taken from its TopSky DCL line: joins a text with the same wording,
   * else becomes a text of its own. TopSky placeholders we do not fill become empty constants (lower case, as
   * constants are named), so the admin sees them. Returns false when the airport already has a text or the
   * line does not pass the check.
   */
  adopt(icao: string, template: string): boolean {
    if (this.textFor(icao)) return false;
    const { texts, constants } = this.meta().config;
    const added: Record<string, string> = {};
    const text = template.replace(/<([^<>]*)>/g, (all, k: string) => {
      if (k in DCL_FIELDS || k in constants) return all;
      const name = k.toLowerCase();
      if (!/^[a-z_]+$/.test(name)) return '';
      if (!(name in DCL_FIELDS) && !(name in constants)) added[name] = '';
      return `<${name}>`;
    });
    const same = texts.find((t) => t.text === text);
    const config: DclConfig = {
      texts: same
        ? texts.map((t) => (t === same ? { ...t, airports: [...t.airports, icao] } : t))
        : [...texts, { name: `${icao} (TopSky)`, airports: [icao], text }],
      constants: { ...constants, ...added },
    };
    if (validateDcl(config).length) return false;
    this.save(config, 'topsky');
    return true;
  }

  /** Validated by the caller. */
  save(config: DclConfig, by: string) {
    const before = this.meta().config.texts.flatMap((t) => t.airports);
    const history = join(dirname(this.file), 'dcl-history');
    mkdirSync(history, { recursive: true });
    if (existsSync(this.file)) copyFileSync(this.file, join(history, `dcl_${Date.now()}_${by}.json`));
    this.stored = { config: dclConfigSchema.parse(config), updatedBy: by, updatedAt: new Date().toISOString() };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.stored, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
    this.changes.next([...new Set([...before, ...config.texts.flatMap((t) => t.airports)])]);
  }
}
