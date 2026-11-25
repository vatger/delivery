import { Injectable } from '@nestjs/common';
import { Db } from '../db/db';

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
 * Config versions of the airports (kind "sid" in the database), one per WEF. Every overwrite or delete keeps the
 * old row in the config history, so nothing an admin saved is ever lost.
 */
@Injectable()
export class ConfigStore {
  constructor(private readonly db: Db) {}

  airports(): string[] {
    return [...new Set(this.db.configsOf('sid').map((r) => r.icao))];
  }

  versions(icao: string): { id: string; version: ConfigVersion }[] {
    return this.db
      .configsOf('sid', icao)
      .map((r) => ({
        id: versionId(r.wef),
        version: {
          wef: r.wef,
          updatedBy: r.updatedBy,
          updatedAt: r.updatedAt,
          comment: r.comment,
          config: JSON.parse(r.config),
        } as ConfigVersion,
      }))
      .sort((a, b) => Date.parse(a.version.wef) - Date.parse(b.version.wef));
  }

  /** Writes (or replaces) the version for v.wef and returns its id. */
  save(icao: string, v: ConfigVersion): string {
    const id = versionId(v.wef);
    // the WEF is stored as the normalised UTC time, so one id always means one row
    const wef = new Date(Math.floor(Date.parse(v.wef) / 60_000) * 60_000).toISOString();
    this.db.putConfig(
      { kind: 'sid', icao, wef, config: JSON.stringify(v.config), comment: v.comment, updatedBy: v.updatedBy, updatedAt: v.updatedAt },
      v.updatedBy,
    );
    return id;
  }

  delete(icao: string, id: string, by: string) {
    if (!/^\d{8}T\d{4}Z$/.test(id)) throw new Error(`invalid version id ${id}`);
    const row = this.db.configsOf('sid', icao).find((r) => versionId(r.wef) === id);
    if (row) this.db.deleteConfig('sid', icao, row.wef, by);
  }
}
