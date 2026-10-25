import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

const DEFAULT_URL = 'https://data.vatsim.net/v3/vatsim-data.json';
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
  private timer?: ReturnType<typeof setInterval>;

  onModuleInit() {
    if (!this.enabled) return this.log.warn('VATSIM_FEED_CHECK=off: plugin owners are not checked against the data feed');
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
      this.controllers = { at: Date.now(), byCid: parseControllers(await res.json()) };
    } catch (e) {
      this.log.warn(`VATSIM data feed: ${(e as Error).message}`);
    }
  }

  /** Why cid may not write as callsign, or undefined when the feed confirms it (or the check is off). */
  blockReason(cid: string, callsign: string | undefined, now = Date.now()): string | undefined {
    if (!this.enabled) return undefined;
    if (!this.controllers) return 'read-only: waiting for the VATSIM data feed';
    if (now - this.controllers.at > MAX_AGE_MS) return undefined;
    if (!callsign) return 'read-only: EuroScope reports no callsign (not connected, or plugin older than 0.12)';
    const online = this.controllers.byCid.get(cid);
    if (online === callsign.toUpperCase()) return undefined;
    return `read-only: CID ${cid} is not online as controller ${callsign} on VATSIM`;
  }

  /** For tests. */
  setControllers(byCid: Map<string, string>, at = Date.now()) {
    this.controllers = { at, byCid };
  }
}
