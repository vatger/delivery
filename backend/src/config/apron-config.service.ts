import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Injectable, Optional } from '@nestjs/common';
import { Subject } from 'rxjs';
import { ApronConfig, apronSchema } from './apron';

/** Validation errors with their path, empty when the config is fine. */
export function validateApron(config: unknown): string[] {
  const r = apronSchema.safeParse(config);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}

/**
 * Apron frequency config per airport: {DATA_DIR}/apron/{ICAO}.json. One file, no versions; every save keeps
 * the previous file in apron/history/.
 */
@Injectable()
export class ApronConfigService {
  private readonly dir: string;
  private readonly configs = new Map<string, { config: ApronConfig; updatedBy: string; updatedAt: string }>();
  /** emits the ICAO code after a save */
  readonly changes = new Subject<string>();

  constructor(@Optional() dir?: string) {
    this.dir = dir ?? resolve(process.env.DATA_DIR ?? resolve(__dirname, '../../data'), 'apron');
    if (!existsSync(this.dir)) return;
    for (const f of readdirSync(this.dir).filter((n) => /^[A-Z]{4}\.json$/.test(n))) {
      const stored = JSON.parse(readFileSync(join(this.dir, f), 'utf8'));
      if (validateApron(stored.config).length === 0) this.configs.set(f.slice(0, 4), stored);
    }
  }

  get(icao: string): ApronConfig | undefined {
    return this.configs.get(icao.toUpperCase())?.config;
  }

  meta(icao: string) {
    return this.configs.get(icao.toUpperCase());
  }

  airports(): string[] {
    return [...this.configs.keys()];
  }

  /** Validated by the caller. */
  save(icao: string, config: ApronConfig, by: string) {
    mkdirSync(join(this.dir, 'history'), { recursive: true });
    const file = join(this.dir, `${icao}.json`);
    if (existsSync(file)) copyFileSync(file, join(this.dir, 'history', `${icao}_${Date.now()}_${by}.json`));
    const stored = { config, updatedBy: by, updatedAt: new Date().toISOString() };
    writeFileSync(`${file}.tmp`, JSON.stringify(stored, null, 2));
    renameSync(`${file}.tmp`, file);
    this.configs.set(icao, stored);
    this.changes.next(icao);
  }
}
