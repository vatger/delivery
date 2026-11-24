import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Subject } from 'rxjs';
import { CdmTimes } from './flight';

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

interface ServerFlight {
  callsign?: string;
  tobt?: string;
  ctot?: string;
  atot?: string;
  /** CDM network status, e.g. "REA", "COMPLY", "FLS-CDM", "AIRB"; "" when none */
  cdmSts?: string;
  atfcmData?: { mostPenalisingRegulation?: string };
  cdmData?: { tobt?: string; tsat?: string; ttot?: string; ctot?: string; asrt?: string; confirmed?: boolean; request?: string };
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
      tobtConfirmed: typeof c.confirmed === 'boolean' && hhmm(c.tobt) ? c.confirmed : undefined,
      // like the CDM plugin: a request counts only until take-off
      request: (!f.atot?.trim() && typeof c.request === 'string' && c.request.trim().toUpperCase()) || undefined,
    };
    if (!times.ctot) delete times.regulation; // a regulation without slot is not news for delivery
    const defined = Object.fromEntries(Object.entries(times).filter(([, v]) => v !== undefined)) as CdmTimes;
    if (Object.keys(defined).length) out.set(f.callsign.toUpperCase(), defined);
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
  /** emits the ICAO code when new times arrived */
  readonly changes = new Subject<string>();

  onModuleInit() {
    if (process.env.CDM_SERVER_URL === 'off') return;
    this.timer = setInterval(() => this.airports.forEach((a) => this.fetch(a)), POLL_MS);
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

  get(icao: string, callsign: string): CdmTimes | undefined {
    const d = this.data.get(icao);
    if (!d || Date.now() - d.at > MAX_AGE_MS) return undefined;
    return d.flights.get(callsign.toUpperCase());
  }

  /** The strip has a TOBT the server does not show yet (e.g. just set): its status and confirmation are behind. */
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
