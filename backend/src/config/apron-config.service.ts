import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import { Db } from '../db/db';
import { ApronConfig, apronSchema } from './apron';

/** Validation errors with their path, empty when the config is fine. */
export function validateApron(config: unknown): string[] {
  const r = apronSchema.safeParse(config);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}

/** Apron frequency config per airport (kind "apron" in the database). One row, no versions; the replaced one goes to the history. */
@Injectable()
export class ApronConfigService {
  private readonly configs = new Map<string, { config: ApronConfig; updatedBy: string; updatedAt: string }>();
  /** emits the ICAO code after a save */
  readonly changes = new Subject<string>();

  constructor(private readonly db: Db) {
    for (const r of db.configsOf('apron')) {
      const config = JSON.parse(r.config);
      if (validateApron(config).length === 0) this.configs.set(r.icao, { config, updatedBy: r.updatedBy, updatedAt: r.updatedAt });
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
    const stored = { config, updatedBy: by, updatedAt: new Date().toISOString() };
    this.db.putConfig(
      { kind: 'apron', icao, wef: '', config: JSON.stringify(config), comment: '', updatedBy: by, updatedAt: stored.updatedAt },
      by,
    );
    this.configs.set(icao, stored);
    this.changes.next(icao);
  }
}
