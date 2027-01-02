import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Subject } from 'rxjs';

const DEFAULT_URL = 'https://data.vatsim.net/v3/vatsim-data.json';
/** shortcut: a new ATIS letter shows up to ~45 s late (feed + poll); relay vATIS' local websocket via the plugin if that is too slow */
const POLL_MS = 30_000;
/** shortcut: older data counts as "feed down" and lets writes through (the token still binds the CID); fail closed if abused */
const MAX_AGE_MS = 5 * 60_000;

/** "callsign" per CID of everyone connected as controller (facility > 0, i.e. not observer). */
export function parseControllers(json: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const list = (json as { controllers?: { cid?: unknown; callsign?: unknown; facility?: unknown }[] })?.controllers;
  for (const c of Array.isArray(list) ? list : []) {
    if (typeof c.callsign === 'string' && Number(c.facility) > 0) out.set(String(c.cid), c.callsign.toUpperCase());
  }
  return out;
}

export interface AtisInfo {
  callsign: string;
  /** letter, null when the station sends none */
  code: string | null;
  /** from EDDF_D_ATIS / EDDF_A_ATIS; null for a combined EDDF_ATIS */
  kind: 'DEP' | 'ARR' | null;
  /** the ATIS text lines as the station sends them */
  text: string[];
}

/** ATIS stations per ICAO. vATIS fills atis_code; older clients only say "INFORMATION K" in the text. */
export function parseAtis(json: unknown): Map<string, AtisInfo[]> {
  const out = new Map<string, AtisInfo[]>();
  const list = (json as { atis?: { callsign?: unknown; atis_code?: unknown; text_atis?: unknown }[] })?.atis;
  for (const a of Array.isArray(list) ? list : []) {
    if (typeof a.callsign !== 'string') continue;
    const callsign = a.callsign.toUpperCase();
    const m = /^([A-Z0-9]{4})(?:_([DA]))?_ATIS$/.exec(callsign);
    if (!m) continue;
    const lines = Array.isArray(a.text_atis) ? a.text_atis.filter((l): l is string => typeof l === 'string') : [];
    const text = lines.join(' ').toUpperCase();
    const code =
      typeof a.atis_code === 'string' && /^[A-Z]$/i.test(a.atis_code)
        ? a.atis_code.toUpperCase()
        : (/\bINFORMATION ([A-Z])\b/.exec(text)?.[1] ?? null);
    const entry: AtisInfo = { callsign, code, kind: m[2] === 'D' ? 'DEP' : m[2] === 'A' ? 'ARR' : null, text: lines };
    const rank = (a: AtisInfo) => (a.kind === 'ARR' ? 1 : 0); // DEP / combined first, as shown in the UI
    out.set(
      m[1],
      [...(out.get(m[1]) ?? []), entry].sort((x, y) => rank(x) - rank(y)),
    );
  }
  return out;
}

/** Letter for departures: the DEP ATIS, else the combined one. */
export function depAtis(list: AtisInfo[]): string | undefined {
  return (list.find((a) => a.kind === 'DEP') ?? list.find((a) => a.kind === null))?.code ?? undefined;
}

/**
 * Whether a station belongs to the airport: its own stations (EDDF_DEL, EDDF_N_GND), and approach or centre of the same
 * country (EDGG_CTR), which cover airports top-down. ET (German military) counts as ED. Only delivery may write
 * (deliveryOnly); the others can still be the CDM master whose plugin runs the CDM functions.
 * shortcut: the country is the two-letter ICAO prefix, no list of who covers what; add one if a centre outside must work an airport
 */
export function stationCovers(callsign: string, icao: string): boolean {
  const [station] = callsign.toUpperCase().split('_');
  const country = (s: string) => s.slice(0, 2).replace('ET', 'ED');
  return station === icao || (/_(APP|DEP|CTR|FSS)$/i.test(callsign) && country(station) === country(icao));
}

/**
 * Cross-check of a plugin's owner against the VATSIM data feed: the CID behind the plugin token must be online
 * as controller with the callsign the plugin reports. A leaked token alone is then not enough to take over an
 * airport. VATSIM_FEED_CHECK=off for sweatbox/scenario tests, which the feed does not list.
 */
@Injectable()
export class VatsimFeedService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(VatsimFeedService.name);
  private readonly url = process.env.VATSIM_FEED_URL ?? DEFAULT_URL;
  readonly enabled = process.env.VATSIM_FEED_CHECK !== 'off';
  private controllers?: { at: number; byCid: Map<string, string> };
  private atisByIcao = new Map<string, AtisInfo[]>();
  /** emits each ICAO whose ATIS stations or letters changed since the last poll */
  readonly atisChanges = new Subject<string>();
  private timer?: ReturnType<typeof setInterval>;

  onModuleInit() {
    // the ATIS letters are fetched even with the owner check off
    if (!this.enabled) this.log.warn('VATSIM_FEED_CHECK=off: plugin owners are not checked against the data feed');
    this.fetch();
    this.timer = setInterval(() => this.fetch(), POLL_MS);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async fetch() {
    try {
      const res = await fetch(this.url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      this.controllers = { at: Date.now(), byCid: parseControllers(json) };
      this.setAtis(parseAtis(json));
    } catch (e) {
      this.log.warn(`VATSIM data feed: ${(e as Error).message}`);
    }
  }

  /** Why this station has no write access at icao, undefined for the airport's delivery (EDDF_DEL, EDDF_N_DEL) or with the check off. */
  deliveryOnly(callsign: string | undefined, icao: string): string | undefined {
    if (!this.enabled || (callsign && stationCovers(callsign, icao) && /_DEL$/i.test(callsign))) return undefined;
    return `read-only: only ${icao} delivery may write, not ${callsign ?? 'a station without callsign'}`;
  }

  /** Why cid does not count as callsign at icao, or undefined when the feed confirms it (or the check is off). */
  blockReason(cid: string, callsign: string | undefined, icao: string, now = Date.now()): string | undefined {
    if (!this.enabled) return undefined;
    if (callsign && !stationCovers(callsign, icao)) return `read-only: ${callsign} does not cover ${icao}`;
    if (!this.controllers) return 'read-only: waiting for the VATSIM data feed';
    if (now - this.controllers.at > MAX_AGE_MS) return undefined;
    if (!callsign) return 'read-only: EuroScope reports no callsign (not connected, or plugin older than 0.12)';
    const online = this.controllers.byCid.get(cid);
    if (online === callsign.toUpperCase()) return undefined;
    return `read-only: CID ${cid} is not online as controller ${callsign} on VATSIM`;
  }

  /** ATIS stations of the airport, DEP / combined first; [] when none is online. */
  atis(icao: string): AtisInfo[] {
    return this.atisByIcao.get(icao) ?? [];
  }

  /** Replaces the ATIS picture and reports the airports that changed (public for tests). */
  setAtis(next: Map<string, AtisInfo[]>) {
    const prev = this.atisByIcao;
    this.atisByIcao = next;
    for (const icao of new Set([...prev.keys(), ...next.keys()]))
      if (JSON.stringify(prev.get(icao)) !== JSON.stringify(next.get(icao))) this.atisChanges.next(icao);
  }

  /** For tests. */
  setControllers(byCid: Map<string, string>, at = Date.now()) {
    this.controllers = { at, byCid };
  }
}
