import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** One stored config version: the raw airport object as in eddf.json (without the ICAO key) plus metadata. */
export interface ConfigVersion {
  /** ISO time from which this version applies */
  wef: string;
  updatedBy: string;
  updatedAt: string;
  comment: string;
  config: unknown;
}

const AIRAC_REF = Date.UTC(2025, 0, 23); // AIRAC 2501
const AIRAC_MS = 28 * 86_400_000;

/** AIRAC cycle in effect at t, e.g. { ident: "2612", date: "2026-11-26" }. */
export function airacAt(t: Date | number) {
  const start = AIRAC_REF + Math.floor((+t - AIRAC_REF) / AIRAC_MS) * AIRAC_MS;
  const d = new Date(start);
  const dayOfYear = (start - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000;
  const ident = String(d.getUTCFullYear() % 100).padStart(2, '0') + String(Math.floor(dayOfYear / 28) + 1).padStart(2, '0');
  return { ident, date: d.toISOString().slice(0, 10) };
}

/** The next count AIRAC cycles starting after t. */
export function nextAiracs(t: Date | number, count: number) {
  const first = AIRAC_REF + (Math.floor((+t - AIRAC_REF) / AIRAC_MS) + 1) * AIRAC_MS;
  return Array.from({ length: count }, (_, i) => airacAt(first + i * AIRAC_MS));
}

/** File-safe id of a WEF time: 2026-11-26T00:00:00.000Z -> 20261126T0000Z */
export function versionId(wef: string): string {
  const d = new Date(wef);
  if (Number.isNaN(+d)) throw new Error(`invalid wef ${wef}`);
  return `${d.toISOString().replace(/[-:]/g, '').slice(0, 13)}Z`;
}

/**
 * Config versions as JSON files: {dir}/{ICAO}/{versionId}.json. Every overwrite or delete first copies the
 * old file to {ICAO}/history/, so nothing an admin saved is ever lost.
 */
export class ConfigStore {
  constructor(readonly dir: string) {}

  airports(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  }

  versions(icao: string): { id: string; version: ConfigVersion }[] {
    const dir = join(this.dir, icao);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => ({ id: f.slice(0, -5), version: JSON.parse(readFileSync(join(dir, f), 'utf8')) as ConfigVersion }))
      .sort((a, b) => Date.parse(a.version.wef) - Date.parse(b.version.wef));
  }

  /** Writes (or replaces) the version for v.wef and returns its id. */
  save(icao: string, v: ConfigVersion): string {
    const id = versionId(v.wef);
    const dir = join(this.dir, icao);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${id}.json`);
    this.archive(icao, id, v.updatedBy);
    // write-then-rename, so a crash never leaves a half-written active config behind
    writeFileSync(`${file}.tmp`, JSON.stringify(v, null, 2));
    renameSync(`${file}.tmp`, file);
    return id;
  }

  delete(icao: string, id: string, by: string) {
    if (!/^\d{8}T\d{4}Z$/.test(id)) throw new Error(`invalid version id ${id}`);
    this.archive(icao, id, by);
    unlinkSync(join(this.dir, icao, `${id}.json`));
  }

  private archive(icao: string, id: string, by: string) {
    const file = join(this.dir, icao, `${id}.json`);
    if (!existsSync(file)) return;
    const history = join(this.dir, icao, 'history');
    mkdirSync(history, { recursive: true });
    copyFileSync(file, join(history, `${id}_${Date.now()}_${by}.json`));
  }
}
