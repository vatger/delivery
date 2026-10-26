import { Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { Subject } from 'rxjs';
import { configFileSchema } from './airport-config.schema';
import { Airport, normalizeAirport } from './airport';
import { ConfigStore, ConfigVersion } from './config-store';

/** Parses and normalizes a config file of the form { ICAO: {...} }. Throws with the zod issues on invalid input. */
export function loadAirports(json: unknown): Map<string, Airport> {
  const parsed = configFileSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`invalid airport config:\n${issues}`);
  }
  return new Map(Object.entries(parsed.data).map(([icao, raw]) => [icao, normalizeAirport(icao, raw)]));
}

export function loadAirportsFromFile(path: string): Map<string, Airport> {
  return loadAirports(JSON.parse(readFileSync(path, 'utf8')));
}

/** Validation errors of one airport's raw config, empty when it loads. */
export function validateAirport(icao: string, config: unknown): string[] {
  try {
    loadAirports({ [icao]: config });
    return [];
  } catch (e) {
    return (e as Error).message.replace(/^invalid airport config:\n/, '').split('\n');
  }
}

/** Plugin file content back to text: the plugin escapes each non-ASCII byte as \u00XX, i.e. latin1 of the UTF-8 bytes. */
export function decodePluginFile(content: string): string {
  return Buffer.from(content, 'latin1').toString('utf8').replace(/^﻿/, '');
}

/**
 * The config for icao among vSID's airport config files. Like vSID, a later file containing the airport wins.
 * Returns the loaded airport, or the reason it cannot be used.
 */
export function airportFromVsidFiles(icao: string, files: { name: string; content: string }[]): { airport?: Airport; raw?: unknown; file?: string; errors: string[] } {
  let found: { name: string; config: unknown } | undefined;
  for (const f of files) {
    try {
      const json = JSON.parse(decodePluginFile(f.content)) as Record<string, unknown>;
      if (json && typeof json === 'object' && icao in json) found = { name: f.name, config: json[icao] };
    } catch {
      // a broken file of another airport must not block this one; vSID skips it too
    }
  }
  if (!found) return { errors: [`no vSID config for ${icao} in ${files.length} files`] };
  const errors = validateAirport(icao, found.config);
  if (errors.length) return { file: found.name, errors };
  return { airport: loadAirports({ [icao]: found.config }).get(icao)!, raw: found.config, file: found.name, errors: [] };
}

/** MTOW in kg per ICAO type from vSID's ICAO_Aircraft.json; empty when missing or unreadable. */
export function mtowTable(content: string): Map<string, number> {
  try {
    const list = JSON.parse(decodePluginFile(content)) as { ICAO?: string; MTOW?: number }[];
    return new Map(list.filter((a) => a.ICAO && typeof a.MTOW === 'number').map((a) => [a.ICAO!.toUpperCase(), a.MTOW!]));
  } catch {
    return new Map();
  }
}

/** Types vSID treats as RNAV capable whatever they file (RNAV_List.json: { "RNAV": ["B738", ...] }). */
export function rnavTypes(content: string): Set<string> {
  try {
    const list = (JSON.parse(decodePluginFile(content)) as { RNAV?: string[] }).RNAV;
    return new Set((Array.isArray(list) ? list : []).map((t) => String(t).toUpperCase()));
  } catch {
    return new Set();
  }
}

/** A controller's vSID config in use for an airport; raw is the config as in the vSID file, for admins to take over. */
export interface LiveConfig {
  airport: Airport;
  source: string;
  raw: unknown;
}

interface LoadedVersion {
  id: string;
  wef: number;
  meta: ConfigVersion;
  airport: Airport;
}

/** Versions written before the store existed apply from here on. */
const IMPORT_WEF = '2000-01-01T00:00:00.000Z';
const CHECK_MS = 30_000;

/**
 * Airport configs with versions: each applies from its WEF until the next one starts, so configs for a future
 * AIRAC can be prepared ahead and switch over on their own. Stored as files (ConfigStore) under DATA_DIR.
 */
@Injectable()
export class AirportConfigService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(AirportConfigService.name);
  readonly store: ConfigStore;
  private versions = new Map<string, LoadedVersion[]>();
  private activeIds = new Map<string, string>();
  private live = new Map<string, LiveConfig>();
  private timer?: ReturnType<typeof setInterval>;
  /** emits the ICAO code when another version became active (WEF passed or the active one was edited) */
  readonly changes = new Subject<string>();

  constructor(@Optional() store?: ConfigStore) {
    this.store = store ?? new ConfigStore(resolve(process.env.DATA_DIR ?? resolve(__dirname, '../../data'), 'configs'));
    if (this.store.airports().length === 0) this.importSeed();
    for (const icao of this.store.airports()) this.reload(icao);
  }

  onModuleInit() {
    this.timer = setInterval(() => this.checkActivation(), CHECK_MS);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** First start: the config files of AIRPORT_CONFIGS (default docs/eddf.json) become the first versions. */
  private importSeed() {
    const files = (process.env.AIRPORT_CONFIGS ?? resolve(__dirname, '../../../docs/eddf.json')).split(';');
    for (const f of files) {
      const raw = JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;
      loadAirports(raw); // refuse to import something that does not load
      for (const [icao, config] of Object.entries(raw)) {
        this.store.save(icao, { wef: IMPORT_WEF, updatedBy: 'import', updatedAt: new Date().toISOString(), comment: `imported from ${f}`, config });
      }
      this.log.log(`imported ${Object.keys(raw).join(', ')} from ${f}`);
    }
  }

  /** Re-reads one airport from the store; a version that does not load is skipped with an error, not fatal. */
  reload(icao: string) {
    const loaded: LoadedVersion[] = [];
    for (const { id, version } of this.store.versions(icao)) {
      try {
        loaded.push({ id, wef: Date.parse(version.wef), meta: version, airport: loadAirports({ [icao]: version.config }).get(icao)! });
      } catch (e) {
        this.log.error(`${icao} version ${id} skipped: ${(e as Error).message}`);
      }
    }
    this.versions.set(icao, loaded);
    this.checkActivation();
  }

  private active(icao: string, now = Date.now()): LoadedVersion | undefined {
    const list = this.versions.get(icao.toUpperCase()) ?? [];
    let best: LoadedVersion | undefined;
    for (const v of list) if (v.wef <= now) best = v;
    return best;
  }

  /** Announces airports whose active version changed since the last check. */
  checkActivation(now = Date.now()) {
    for (const icao of this.versions.keys()) {
      const v = this.active(icao, now);
      const key = v ? `${v.id}@${v.meta.updatedAt}` : '';
      const prev = this.activeIds.get(icao);
      if (key === prev) continue;
      this.activeIds.set(icao, key);
      if (prev === undefined) continue; // first load, nobody is listening yet
      this.log.log(`${icao} now uses config version ${v?.id ?? 'none'}`);
      this.changes.next(icao);
    }
  }

  /**
   * Config from the owner's vSID folder; it applies instead of the stored versions while that plugin is connected.
   * undefined goes back to the stored versions.
   */
  setLive(icao: string, live?: LiveConfig) {
    if (live) this.live.set(icao, live);
    else if (!this.live.delete(icao)) return;
    this.log.log(`${icao} now uses ${live ? `the vSID config ${live.source}` : `config version ${this.activeId(icao) ?? 'none'}`}`);
    this.changes.next(icao);
  }

  /** Where the config in use comes from, for the UI. */
  source(icao: string): { kind: 'vsid' | 'server'; detail: string } {
    const live = this.live.get(icao);
    return live ? { kind: 'vsid', detail: live.source } : { kind: 'server', detail: this.activeId(icao) ?? 'none' };
  }

  get(icao: string): Airport {
    const live = this.live.get(icao.toUpperCase());
    if (live) return live.airport;
    const v = this.active(icao);
    if (!v) throw new NotFoundException(`no config for ${icao}`);
    return v.airport;
  }

  liveConfig(icao: string): LiveConfig | undefined {
    return this.live.get(icao.toUpperCase());
  }

  /** Airports with a live vSID config right now. */
  liveAirports(): string[] {
    return [...this.live.keys()];
  }

  /** A config applies (stored version in effect or live vSID config); get() throws otherwise. */
  has(icao: string): boolean {
    return this.live.has(icao.toUpperCase()) || !!this.active(icao);
  }

  activeId(icao: string): string | undefined {
    return this.active(icao)?.id;
  }

  list(): string[] {
    return [...this.versions.keys()].filter((icao) => this.active(icao));
  }
}
