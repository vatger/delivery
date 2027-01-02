import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Subject } from 'rxjs';
import { CdmTimes, compareVersions } from './flight';

// The CDM plugin (rpuig2001) keeps TOBT/TSAT/TTOT/CTOT in memory and syncs them with its "VIFF system" server;
// only a few fields end up in the strip annotation, and an observer sees none of them. So the times come
// from the same server the plugin uses: GET {url}/ifps/depAirport?airport=EDDF (public, JSON array).
// API docs: https://github.com/rpuig2001/CDM/wiki/vIFF-API-Documentation (reading needs no API key)
const DEFAULT_URL = 'https://api.viffsys.com';
const POLL_MS = 20_000;
/** older data is dropped rather than shown as current */
const MAX_AGE_MS = 5 * 60_000;
/** a strip TOBT the server does not have yet is fetched again at most this often ... */
const REFRESH_MS = 4_000;
/** ... and this many times, then the 20 s poll takes over */
const MAX_REFRESHES = 4;
/** after a CDM function (TOBT, REA, ASRT …) the server is asked that often for this long: CDM posts it there, nobody tells us when */
const BOOST_MS = 20_000;
/** the master list is fetched again on demand (plugin connect) at most this often */
const MASTERS_REFRESH_MS = 5_000;
/**
 * Test setups only: a fixed master list instead of GET {url}/airport, "EDDF:EDDF_DEL,EDDM:EDDM_DEL" (the real server
 * never lists the fake plugin's callsign). Refused in production like DEV_LOGIN.
 */
const FIXED_MASTERS = process.env.CDM_MASTERS?.trim() || undefined;
if (FIXED_MASTERS && process.env.NODE_ENV === 'production')
  throw new Error('CDM_MASTERS is for test setups only and refused with NODE_ENV=production');

interface ServerFlight {
  callsign?: string;
  tobt?: string;
  ctot?: string;
  atot?: string;
  /** CDM network status, e.g. "REA", "COMPLY", "FLS-CDM", "AIRB"; "" when none */
  cdmSts?: string;
  atfcmData?: { mostPenalisingRegulation?: string };
  cdmData?: {
    tobt?: string;
    tsat?: string;
    ttot?: string;
    ctot?: string;
    asrt?: string;
    request?: string;
    reqDeIce?: boolean;
  };
}

/** The <StartupFrequencies> of one airport in the CDM plugin's CDMconfig.xml, e.g. ["121.855", "121.955"]. */
export function startupFrequencies(xml: string, icao: string): string[] {
  const block = /<StartupFrequencies\b[^>]*>([\s\S]*?)<\/StartupFrequencies>/i.exec(xml)?.[1] ?? '';
  for (const [, code, body] of block.matchAll(/<Airport\b[^>]*\bicao\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/Airport>/gi))
    if (code.trim().toUpperCase() === icao) return [...body.matchAll(/<Frequency\b[^>]*\bvalue\s*=\s*"([^"]*)"/gi)].map((m) => m[1].trim());
  return [];
}

/** "151500" or "1515" -> "1515"; anything else -> undefined */
function hhmm(v: unknown): string | undefined {
  return typeof v === 'string' && /^\d{4}(\d{2})?$/.test(v.trim()) ? v.trim().slice(0, 4) : undefined;
}

/** CDM times per callsign from a depAirport response; flights without any time are left out. */
export function parseDepAirport(json: unknown): Map<string, CdmTimes> {
  const out = new Map<string, CdmTimes>();
  if (!Array.isArray(json)) return out;
  for (const f of json as ServerFlight[]) {
    if (!f?.callsign) continue;
    const c = f.cdmData ?? {};
    const times: CdmTimes = {
      tobt: hhmm(c.tobt),
      tsat: hhmm(c.tsat),
      ttot: hhmm(c.ttot),
      asrt: hhmm(c.asrt),
      ctot: hhmm(c.ctot) ?? hhmm(f.ctot),
      regulation: f.atfcmData?.mostPenalisingRegulation || undefined,
      status: f.cdmSts?.trim() || undefined,
      deIceRequested: c.reqDeIce === true || undefined,
      // like the CDM plugin: a request counts only until take-off
      request: (!f.atot?.trim() && typeof c.request === 'string' && c.request.trim().toUpperCase()) || undefined,
    };
    if (!times.ctot) delete times.regulation; // a regulation without slot is not news for delivery
    const defined = Object.fromEntries(Object.entries(times).filter(([, v]) => v !== undefined)) as CdmTimes;
    if (Object.keys(defined).length) out.set(f.callsign.toUpperCase(), defined);
  }
  return out;
}

/**
 * CDM plugin versions whose tag functions vDEL knows, checked against src/models/Constant.hpp of rpuig2001/CDM for
 * every release (no ID was ever reused for another function): all of plugin CDM_FUNCTIONS since 2.29.1, startupClear
 * since 2.32. A newer minor version is unknown until checked the same way: then raise CDM_NEWEST.
 */
const CDM_OLDEST = '2.29.1';
const CDM_NEWEST = '2.32';
const CDM_SINCE: Record<string, string> = { startupClear: '2.32' };

/**
 * Why a CDM plugin function may not run with this CDM plugin version, undefined if it may. version as the plugin reads
 * it from CDM.dll ("" = CDM not loaded or the version not recognised); fn: a CDM_FUNCTIONS name, none = any function.
 */
export function cdmVersionProblem(version: string, fn?: string): string | undefined {
  const cmp = (b: string) => compareVersions(version, b);
  if (cmp(CDM_OLDEST) === undefined) return 'CDM plugin not loaded or its version not recognised';
  if (cmp(CDM_OLDEST)! < 0) return `CDM plugin ${version} is too old, vDEL needs ${CDM_OLDEST} or newer`;
  if (cmp(CDM_NEWEST)! > 0) return `CDM plugin ${version} is not known to vDEL yet (known up to ${CDM_NEWEST}.x)`;
  const since = fn && CDM_SINCE[fn];
  if (since && cmp(since)! < 0) return `${fn} needs CDM plugin ${since} or newer, ${version} is loaded`;
  return undefined;
}

/**
 * CDM master stations per airport from GET {url}/airport: every listed position is master in the CDM plugin (an ES
 * login such as "EDDF_DEL", or another client such as "FlightStrips"). Entries that are not two plain strings are dropped.
 */
export function parseMasters(json: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!Array.isArray(json)) return out;
  for (const e of json as { icao?: unknown; position?: unknown }[]) {
    if (typeof e?.icao !== 'string' || typeof e.position !== 'string') continue;
    const icao = e.icao.trim().toUpperCase();
    const position = e.position.trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(icao) || !position || position.length > 40) continue;
    out.set(icao, [...new Set([...(out.get(icao) ?? []), position])]);
  }
  return out;
}

/** Polls the CDM server for every airport a plugin serves and keeps the latest times per callsign. */
@Injectable()
export class CdmServerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(CdmServerService.name);
  private readonly url = (process.env.CDM_SERVER_URL ?? DEFAULT_URL).replace(/\/$/, '');
  private readonly airports = new Set<string>();
  private readonly data = new Map<string, { at: number; flights: Map<string, CdmTimes> }>();
  private timer?: ReturnType<typeof setInterval>;
  private failing = false;
  private readonly lastFetch = new Map<string, number>();
  /** per airport: "CALLSIGN:TOBT" -> refreshes spent on it */
  private readonly refreshes = new Map<string, Map<string, number>>();
  /** per airport: until when every refreshSoon fetches (see BOOST_MS) */
  private readonly boosts = new Map<string, number>();
  /** CDM master stations by airport and when they were fetched; unset until the first answer */
  private masters?: { at: number; byIcao: Map<string, string[]> };
  private lastMastersFetch = 0;
  /** emits the ICAO code when new times (or CDM masters) arrived */
  readonly changes = new Subject<string>();

  onModuleInit() {
    if (FIXED_MASTERS) {
      const list = FIXED_MASTERS.split(',').map((x) => ({ icao: x.split(':')[0], position: x.split(':')[1] }));
      this.setMasters(parseMasters(list));
      this.log.warn(`CDM_MASTERS=${FIXED_MASTERS}: fixed CDM masters instead of the server – test setups only`);
    }
    if (process.env.CDM_SERVER_URL === 'off') return;
    this.timer = setInterval(() => {
      this.airports.forEach((a) => this.fetch(a));
      if (this.airports.size) void this.fetchMasters();
    }, POLL_MS);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Starts polling an airport (idempotent); fetches right away the first time. */
  track(icao: string) {
    if (this.airports.has(icao)) return;
    this.airports.add(icao);
    if (this.timer) this.fetch(icao);
  }

  /** Stops polling an airport nobody serves any more; its last times age out on their own (a quick reconnect keeps them). */
  untrack(icao: string) {
    this.airports.delete(icao);
    for (const m of [this.lastFetch, this.refreshes, this.boosts]) m.delete(icao);
  }

  /** The stations that are CDM master of the airport (upper case, [] = none); undefined while unknown or too old. */
  masterOf(icao: string): string[] | undefined {
    if (!this.masters || (!FIXED_MASTERS && Date.now() - this.masters.at > MAX_AGE_MS)) return undefined;
    return this.masters.byIcao.get(icao) ?? [];
  }

  /** Fetches the master list now (a plugin connected or changed its callsign), throttled; the poll keeps it fresh otherwise. */
  refreshMasters() {
    if (!this.timer || Date.now() - this.lastMastersFetch < MASTERS_REFRESH_MS) return;
    void this.fetchMasters();
  }

  /** for tests and CDM_MASTERS */
  setMasters(byIcao: Map<string, string[]>) {
    this.masters = { at: Date.now(), byIcao };
    for (const icao of this.airports) this.changes.next(icao);
  }

  get(icao: string, callsign: string): CdmTimes | undefined {
    const d = this.data.get(icao);
    if (!d || Date.now() - d.at > MAX_AGE_MS) return undefined;
    return d.flights.get(callsign.toUpperCase());
  }

  /** The strip has a TOBT the server does not show yet (e.g. just set): its status is behind. */
  stale(icao: string, callsign: string, stripTobt: string | undefined): boolean {
    const tobt = this.get(icao, callsign)?.tobt;
    return !!tobt && !!stripTobt && tobt !== stripTobt;
  }

  /** A CDM function was just run: the next refreshSoon calls fetch every REFRESH_MS for BOOST_MS. */
  boost(icao: string) {
    this.boosts.set(icao, Date.now() + BOOST_MS);
  }

  /** Fetches early for the stale flights ("CALLSIGN:TOBT"), throttled, and gives up on each after MAX_REFRESHES. */
  refreshSoon(icao: string, stale: string[]) {
    const old = this.refreshes.get(icao);
    const spent = new Map(stale.map((k) => [k, old?.get(k) ?? 0])); // keeps only what is still stale
    this.refreshes.set(icao, spent);
    const boosted = (this.boosts.get(icao) ?? 0) > Date.now();
    if (!this.airports.has(icao) || (!boosted && ![...spent.values()].some((n) => n < MAX_REFRESHES))) return;
    if (Date.now() - (this.lastFetch.get(icao) ?? 0) < REFRESH_MS) return;
    for (const [k, n] of spent) spent.set(k, n + 1);
    void this.fetch(icao);
  }

  /** for tests and manual feeding */
  set(icao: string, flights: Map<string, CdmTimes>) {
    this.data.set(icao, { at: Date.now(), flights });
    this.changes.next(icao);
  }

  private async fetchMasters() {
    if (FIXED_MASTERS) return;
    this.lastMastersFetch = Date.now();
    try {
      const res = await fetch(`${this.url}/airport`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.setMasters(parseMasters(await res.json()));
    } catch (e) {
      // the list ages out (masterOf undefined) and CDM functions stop; the depAirport poll already logs an outage
      this.log.debug(`CDM master list not loaded: ${(e as Error).message}`);
    }
  }

  private async fetch(icao: string) {
    this.lastFetch.set(icao, Date.now());
    try {
      const res = await fetch(`${this.url}/ifps/depAirport?airport=${encodeURIComponent(icao)}`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.set(icao, parseDepAirport(await res.json()));
      if (this.failing) this.log.log(`CDM server reachable again`);
      this.failing = false;
    } catch (e) {
      // log once per outage, not every 20 s
      if (!this.failing) this.log.warn(`CDM server ${this.url} not reachable: ${(e as Error).message}`);
      this.failing = true;
    }
  }
}
