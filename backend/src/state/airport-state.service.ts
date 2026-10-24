import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Subject } from 'rxjs';
import { PluginAction, PluginCommand, PluginFlight, PluginMessage, UiMessage } from '../gateway/protocol';
import { RulesService } from '../rules/rules.service';
import { Suggestion } from '../rules/types';
import { CdmServerService } from './cdm-server.service';
import { CdmTimes, buildRoute, explicitSid, mergeCdm, parseCdm, toEngineFlight } from './flight';

export interface PluginLink {
  send(cmd: PluginCommand): void;
}

export interface FlightView extends Omit<PluginFlight, 'cdm'> {
  rnav: boolean;
  suggestion: Suggestion;
  /** CDM plugin times, parsed from the raw annotation */
  cdm?: CdmTimes;
}

export interface StateMessage {
  type: 'state';
  airport: string;
  /** static airport facts the UI needs, e.g. to show altitude vs flight level */
  airportInfo: ReturnType<RulesService['airportInfo']>;
  pluginConnected: boolean;
  /** reason the plugin refuses writes (e.g. observer), null when writes are allowed */
  readOnly: string | null;
  settings: ReturnType<RulesService['getSettings']>;
  /** effective area and custom rule switches (config default + overrides) */
  toggles: ReturnType<RulesService['toggles']>;
  /** who can hand out codes, and whether new flights get one automatically */
  squawk: { providers: string[]; auto: boolean };
  /** the best SID is written into ES automatically */
  autoSid: boolean;
  flights: FlightView[];
  allSids: { sid: string; rwys: string[]; initial: number }[];
}

export interface CommandResult {
  ok: boolean;
  error?: string;
}

interface AirportState {
  plugin?: PluginLink;
  /** why the plugin refuses writes (observer, playback, manual switch); no commands are sent while set */
  readOnly?: string;
  flights: PluginFlight[];
  squawkProviders: string[];
  autoSquawk: boolean;
  /** automatic code requests per callsign: when last asked and how often */
  squawkRequested: Map<string, { at: number; attempts: number }>;
  /** an automatic request is on its way; the next one waits for it plus a gap */
  squawkBusy: boolean;
  autoSid: boolean;
  /** "SID/RWY" we wrote automatically per callsign; an explicit route SID that differs was set by hand */
  sidAuto: Map<string, { value: string; attempts: number; at: number }>;
  sidBusy: boolean;
}

const COMMAND_TIMEOUT_MS = 10_000;
const SQUAWK_MAX_ATTEMPTS = 3;
const SID_MAX_ATTEMPTS = 2;

/** Codes that mean "nothing assigned yet". */
export function needsSquawk(squawk: string): boolean {
  return ['', '0000', '2000'].includes(squawk.trim());
}

/** Live picture per airport: what the plugin reports, the rule suggestions on top, and commands back to ES. */
@Injectable()
export class AirportStateService {
  private readonly log = new Logger(AirportStateService.name);
  private readonly airports = new Map<string, AirportState>();
  private readonly pending = new Map<string, (r: CommandResult) => void>();
  /** emits the ICAO code whenever that airport's state changed */
  readonly changes = new Subject<string>();

  /**
   * Pacing of automatic squawk requests. CCAMS fetches each code from its web service and dropped most of
   * a burst of requests sent right after connecting (2026-10-24), so they go out one at a time.
   */
  squawkGapMs = 1500;
  /** a flight still without code this long after its request is asked again (up to SQUAWK_MAX_ATTEMPTS) */
  squawkRetryMs = 20_000;
  /** pause between automatic SID assignments, keeps ES responsive while a list is worked through */
  sidGapMs = 300;
  /** the route change reaches us with a later snapshot; until then the same SID is not written again */
  sidRetryMs = 15_000;

  constructor(
    private readonly rules: RulesService,
    private readonly cdm: CdmServerService,
  ) {
    cdm.changes.subscribe((icao) => this.changes.next(icao));
  }

  private state(icao: string): AirportState {
    let s = this.airports.get(icao);
    if (!s) {
      s = {
        flights: [],
        squawkProviders: [],
        autoSquawk: true,
        squawkRequested: new Map(),
        squawkBusy: false,
        autoSid: true,
        sidAuto: new Map(),
        sidBusy: false,
      };
      this.airports.set(icao, s);
    }
    return s;
  }

  /**
   * Writes the best SID (with runway and initial climb) into ES for the next open IFR flight that needs it:
   * flights without an explicit route SID, and flights whose SID we set automatically before but the rules
   * now pick differently (runway change, LVP, area). A SID set by hand or a cleared flight is never touched.
   * Runs again after each answer, so the list is worked through one flight at a time.
   */
  private autoAssignSids(icao: string) {
    const s = this.state(icao);
    if (!s.autoSid || !s.plugin || s.readOnly || s.sidBusy) return;
    const now = new Date();
    for (const f of s.flights) {
      if (f.cleared || f.planType?.toUpperCase() === 'V') continue;
      const best = this.rules.suggest(icao, toEngineFlight(f), now).best;
      if (!best || best.sid.includes('?')) continue;
      const target = `${best.sid}/${best.rwy}`;
      const explicit = explicitSid(f.route);
      const prev = s.sidAuto.get(f.callsign);
      if (explicit === target) continue;
      if (explicit && explicit !== prev?.value) continue; // set by hand (or by another tool)
      const again = prev?.value === target;
      if (again && now.getTime() - prev.at < this.sidRetryMs) continue; // written, ES has not reported it yet
      const attempts = again ? prev.attempts : 0;
      if (attempts >= SID_MAX_ATTEMPTS) continue; // ES keeps refusing this one

      s.sidAuto.set(f.callsign, { value: target, attempts: attempts + 1, at: now.getTime() });
      s.sidBusy = true;
      this.assignSid(icao, f, best.sid, best.rwy, best.initial).then((r) => {
        if (!r.ok) this.log.warn(`${icao} automatic SID ${target} for ${f.callsign} failed: ${r.error}`);
        setTimeout(() => {
          s.sidBusy = false;
          this.autoAssignSids(icao);
        }, this.sidGapMs);
      });
      return;
    }
  }

  /** "SID/RWY" in front of the route, then the initial climb as cleared altitude. */
  private async assignSid(icao: string, flight: PluginFlight, sid: string, rwy: string, initial?: number): Promise<CommandResult> {
    let route: string;
    try {
      route = buildRoute(flight.route, sid, rwy, icao);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
    const r = await this.send(icao, 'setRoute', flight.callsign, route);
    if (!r.ok || initial === undefined) return r;
    return this.send(icao, 'setClearedAlt', flight.callsign, String(initial));
  }

  /**
   * Requests a code from CCAMS/TopSky (VFR: CCAMS or 7000) for the next open flight without one.
   * Runs again after each answer, so the whole list is worked through one request at a time; the code
   * itself shows up with a later snapshot.
   */
  private autoAssignSquawks(icao: string) {
    const s = this.state(icao);
    if (!s.autoSquawk || !s.plugin || s.readOnly || s.squawkBusy) return;
    const now = Date.now();
    const next = s.flights.find((f) => {
      const vfr = f.planType?.toUpperCase() === 'V';
      if (f.cleared || !needsSquawk(f.squawk) || (!vfr && s.squawkProviders.length === 0)) return false;
      const asked = s.squawkRequested.get(f.callsign);
      return !asked || (asked.attempts < SQUAWK_MAX_ATTEMPTS && now - asked.at >= this.squawkRetryMs);
    });
    if (!next) return;

    const asked = s.squawkRequested.get(next.callsign);
    s.squawkRequested.set(next.callsign, { at: now, attempts: (asked?.attempts ?? 0) + 1 });
    s.squawkBusy = true;
    const vfr = next.planType?.toUpperCase() === 'V';
    this.send(icao, 'assignSquawk', next.callsign, vfr ? 'vfr' : 'ifr').then((r) => {
      if (!r.ok) this.log.warn(`${icao} automatic squawk for ${next.callsign} failed: ${r.error}`);
      setTimeout(() => {
        s.squawkBusy = false;
        this.autoAssignSquawks(icao);
      }, this.squawkGapMs);
    });
  }

  pluginConnected(icao: string, link: PluginLink) {
    this.state(icao).plugin = link;
    this.changes.next(icao);
  }

  pluginDisconnected(icao: string, link: PluginLink) {
    const s = this.state(icao);
    if (s.plugin !== link) return; // a newer connection already took over
    s.plugin = undefined;
    this.changes.next(icao);
  }

  handlePluginMessage(icao: string, msg: PluginMessage) {
    switch (msg.type) {
      case 'hello': {
        const s = this.state(icao);
        this.cdm.track(icao);
        s.squawkProviders = msg.squawkProviders;
        s.squawkRequested.clear();
        break;
      }
      case 'sids':
        this.rules.updateSettings(icao, { knownSids: [...new Set(msg.sids.map((s) => s.name.toUpperCase()))] });
        this.autoAssignSids(icao);
        break;
      case 'snapshot':
        this.rules.updateSettings(icao, { depRwys: msg.runways.dep, arrRwys: msg.runways.arr });
        this.state(icao).readOnly = msg.readOnly ? msg.readOnlyReason || 'read-only' : undefined;
        this.state(icao).flights = msg.flights;
        this.autoAssignSids(icao);
        this.autoAssignSquawks(icao);
        break;
      case 'result':
        this.pending.get(msg.id)?.({ ok: msg.ok, error: msg.error });
        this.pending.delete(msg.id);
        return;
    }
    this.changes.next(icao);
  }

  view(icao: string): StateMessage {
    const s = this.state(icao);
    const now = new Date();
    return {
      type: 'state',
      airport: icao,
      airportInfo: this.rules.airportInfo(icao),
      pluginConnected: !!s.plugin,
      readOnly: s.readOnly ?? null,
      settings: this.rules.getSettings(icao),
      toggles: this.rules.toggles(icao),
      squawk: { providers: s.squawkProviders, auto: s.autoSquawk },
      autoSid: s.autoSid,
      flights: s.flights.map((f) => {
        const flight = toEngineFlight(f);
        const cdm = mergeCdm(this.cdm.get(icao, f.callsign), parseCdm(f.cdm));
        return { ...f, cdm, rnav: flight.rnav, suggestion: this.rules.suggest(icao, flight, now) };
      }),
      allSids: this.rules.allSids(icao),
    };
  }

  /** Executes a UI action; resolves once the plugin confirmed (or failed) every resulting ES call. */
  async handleUiMessage(icao: string, msg: UiMessage): Promise<CommandResult> {
    if (msg.type === 'settings') {
      const { type, autoSquawk, autoSid, ...patch } = msg;
      const s = this.state(icao);
      if (autoSquawk !== undefined) s.autoSquawk = autoSquawk;
      if (autoSid !== undefined) s.autoSid = autoSid;
      const current = this.rules.getSettings(icao);
      this.rules.updateSettings(icao, {
        ...patch,
        areas: { ...current.areas, ...patch.areas },
        customRules: { ...current.customRules, ...patch.customRules },
      });
      // LVP, areas and rules change the suggestions; automatic SIDs follow
      this.autoAssignSids(icao);
      this.autoAssignSquawks(icao);
      this.changes.next(icao);
      return { ok: true };
    }

    const flight = this.state(icao).flights.find((f) => f.callsign === msg.callsign);
    if (!flight) return { ok: false, error: `unknown callsign ${msg.callsign}` };

    switch (msg.type) {
      case 'assign':
        return this.assignSid(icao, flight, msg.sid, msg.rwy, msg.initial);
      case 'setSquawk':
        return this.send(icao, 'setSquawk', msg.callsign, msg.squawk);
      case 'setClearedAlt':
        return this.send(icao, 'setClearedAlt', msg.callsign, String(msg.altitude));
      case 'setCleared':
        return this.send(icao, 'setCleared', msg.callsign, msg.cleared ? '1' : '0');
      case 'assignSquawk': {
        const vfr = flight.planType?.toUpperCase() === 'V';
        const s = this.state(icao);
        if (!vfr && s.squawkProviders.length === 0) return { ok: false, error: 'neither CCAMS nor TopSky is loaded in EuroScope' };
        // asked by hand: no automatic retries on top
        s.squawkRequested.set(msg.callsign, { at: Date.now(), attempts: SQUAWK_MAX_ATTEMPTS });
        return this.send(icao, 'assignSquawk', msg.callsign, vfr ? 'vfr' : 'ifr');
      }
    }
  }

  private send(icao: string, action: PluginAction, callsign: string, value: string): Promise<CommandResult> {
    const { plugin, readOnly } = this.state(icao);
    if (!plugin) return Promise.resolve({ ok: false, error: 'plugin not connected' });
    // Second guard next to the plugin's own: nothing reaches ES while it reports read-only.
    if (readOnly) return Promise.resolve({ ok: false, error: readOnly });
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: 'plugin did not answer' });
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      this.log.log(`${icao} ${action} ${callsign} ${value}`);
      plugin.send({ type: 'cmd', id, action, callsign, value });
    });
  }
}
