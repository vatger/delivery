import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Subject } from 'rxjs';
import { AuditLogService, actorContext } from '../audit/audit-log.service';
import { type AtisInfo, VatsimFeedService } from '../auth/vatsim-feed.service';
import { airportFromVsidFiles, decodePluginFile, mtowTable, rnavTypes } from '../config/airport-config.service';
import { apronFor, apronFrequencies, parseStands, Stand, standAt } from '../config/apron';
import { ApronConfigService } from '../config/apron-config.service';
import { DclConfigService } from '../config/dcl-config.service';
import { airlineOf, type IcaoNames, parseIcaoNames } from '../config/icao';
import {
  FLIGHT_PLAN_FIELDS,
  PLUGIN_VERSION,
  PluginAction,
  PluginCommand,
  PluginFlight,
  PluginMessage,
  UiMessage,
} from '../gateway/protocol';
import { RulesService } from '../rules/rules.service';
import { SidOption, Suggestion } from '../rules/types';
import { checkVfpc, parseVfpc, type VfpcConfig, type VfpcResult } from '../rules/vfpc';
import { CdmServerService, cdmVersionProblem, startupFrequencies } from './cdm-server.service';
import { CommandResult, DclDesk, DclHost, DclView } from './dcl-desk';
import {
  AircraftData,
  buildRoute,
  CdmTimes,
  canStartUp,
  duplicateSquawks,
  explicitSid,
  mergeCdm,
  needsSquawk,
  parseCdm,
  requestLabels,
  requestsEndedBy,
  startupDefault,
  toEngineFlight,
  vsidProblem,
  vsidRequestProblem,
  withoutVsidReq,
} from './flight';

export type { CommandResult } from './dcl-desk';

export interface PluginLink {
  send(cmd: PluginCommand): void;
  /**
   * ends a connection that a newer one took the place of, so it cannot keep sending snapshots; sameController: the newer one
   * is another EuroScope of the same controller, this one must not reconnect or the two throw each other out forever
   */
  close?(reason: string, sameController: boolean): void;
}

export interface FlightView extends Omit<PluginFlight, 'cdm'> {
  rnav: boolean;
  suggestion: Suggestion;
  /** CDM plugin times, parsed from the raw annotation */
  cdm?: CdmTimes;
  /** default for "start-up approved" in the clearance, with the reason; missing once past start-up (PUSH, TAXI ...) */
  startup?: ReturnType<typeof startupDefault>;
  /** GRP stand the aircraft stands on, from its position */
  stand?: string;
  /** ICAO_Airports.txt name of the destination */
  destName?: string;
  /** ICAO_Airlines.txt entry of the callsign's airline: radiotelephony designator and name */
  airline?: { telephony: string; name: string };
  /** apron the flight is handed to after the clearance, by its stand (apron config) */
  apron?: { name: string; frequency: string; color?: string };
  /** datalink clearance request and its progress */
  dcl?: DclView;
  /** open vSID request: queue label ("C2"), type and unix seconds it was made */
  request?: { label: string; type: string; since: number };
  /** VFPC check of the SID ES has; missing for VFR, without Sid.json or when the airport is not in it */
  vfpc?: VfpcResult;
  /** internal note of the Delivery controllers (never in ES) */
  note?: Note;
}

export interface Note {
  text: string;
  /** name of the controller who wrote it */
  by: string;
  /** unix ms */
  at: number;
}

/** a note is kept this long after its flight left the list (reconnect, reposition), then dropped */
const NOTE_KEEP_MS = 30 * 60_000;

export interface StateMessage {
  type: 'state';
  airport: string;
  /** static airport facts the UI needs, e.g. to show altitude vs flight level */
  airportInfo: ReturnType<RulesService['airportInfo']>;
  pluginConnected: boolean;
  /** version of the connected plugin (null when none) and the one this backend needs */
  plugin: { version: string | null; required: string };
  /** who works the airport through the plugin */
  owner: PluginOwner | null;
  /** everyone whose plugin is connected for this airport; the master's plugin does all ES writes and the automation */
  controllers: (PluginOwner & { master: boolean })[];
  /** reason writes are refused (observer, not this viewer's session …), null when this viewer may write */
  readOnly: string | null;
  settings: ReturnType<RulesService['getSettings']>;
  /** effective area and custom rule switches (config default + overrides) */
  toggles: ReturnType<RulesService['toggles']>;
  /** who can hand out codes (new flights always get one automatically) */
  squawk: { providers: string[] };
  /** where the airport config comes from: the owner's vSID folder (live) or the stored server version */
  config: { source: 'vsid' | 'server'; detail: string; problem: string | null };
  /** GRP stands known for the airport, why there are none, and whether an apron config exists */
  stands: { count: number; problem: string | null; aprons: boolean };
  /** every frequency of the apron config (rules and fallbacks): staffed in ES (online) and effectively on (override or online) */
  aprons: { name: string; frequency: string; color?: string; online: boolean; on: boolean }[];
  /**
   * CDM functions run only in the plugin of the CDM master (vIFF GET /airport): its stations (null while unknown),
   * the connected controller CDM commands go to, and why they cannot run right now (null when they can)
   */
  cdmMaster: { stations: string[] | null; via: string | null; problem: string | null };
  /** the owner's vSID plugin: version (null = none or not recognised) and why the request sync may fail (null = fine) */
  vsid: { version: string | null; problem: string | null };
  /** why the owner's VFPC Sid.json cannot be used (null when fine or there is none) */
  vfpc: { problem: string | null };
  /** start-up frequencies of the CDM plugin (CDMconfig.xml) for silent requests, the controller's own, why there are none */
  startupFrequencies: { list: string[]; own: string; problem: string | null };
  /** Hoppie DCL station run by the plugin; null before plugin 0.10 */
  datalink: { station: string; enabled: boolean; status: string } | null;
  /** where the PDC text comes from; null source: DCL cannot be switched on, problem says why */
  dcl: { source: 'server' | 'topsky' | null; problem: string | null };
  /** ATIS stations of the airport from the VATSIM feed, DEP / combined first */
  atis: AtisInfo[];
  flights: FlightView[];
  allSids: SidOption[];
}

/** Controller behind the connected plugin: CID from the plugin token, callsign as reported by ES. */
export interface PluginOwner {
  cid: string;
  callsign?: string;
}

/**
 * Plugin of a co-controller: they may act in the UI, their writes go through the master. Standby for the master.
 * Exception: CDM functions run in the plugin of the CDM master, which may be a co-controller (cdmTarget).
 */
interface Secondary {
  link: PluginLink;
  owner?: PluginOwner;
  pluginVersion?: string;
  readOnly?: string;
  /** last message of each kind (hello, sids, vsid, stands, dcl, snapshot), replayed when it becomes master */
  cached: Map<PluginMessage['type'], PluginMessage>;
}

interface AirportState {
  /** the master: snapshots, config files, automation, DCL station and every write to ES */
  plugin?: PluginLink;
  secondaries: Secondary[];
  owner?: PluginOwner;
  /** why the plugin refuses writes (observer, playback, manual switch); no commands are sent while set */
  readOnly?: string;
  /** from the plugin's hello; anything but PLUGIN_VERSION blocks writes */
  pluginVersion?: string;
  flights: PluginFlight[];
  squawkProviders: string[];
  autoSquawk: boolean;
  /** automatic code requests per callsign: when last asked and how often */
  squawkRequested: Map<string, { at: number; attempts: number }>;
  /** accepted assignSquawk commands whose audit entry waits for the code CCAMS/TopSky sets (old code, who asked) */
  squawkAudit: Map<string, { before: string; by: string; name?: string }>;
  /** an automatic request is on its way; the next one waits for it plus a gap */
  squawkBusy: boolean;
  /** callsigns whose finished vSID request is being ended ("No Req" sent, not yet gone from the snapshot) */
  endingRequests: Set<string>;
  /** vSID requests ES ended without a broadcast (requestsEndedBy): callsign -> the request's unix seconds */
  endedRequests: Map<string, number>;
  autoSid: boolean;
  /** "SID/RWY" we wrote automatically per callsign; an explicit route SID that differs was set by hand */
  sidAuto: Map<string, { value: string; attempts: number; at: number }>;
  sidBusy: boolean;
  /** controller's primary frequency from ES, "" if none */
  frequency: string;
  /** primary frequencies of all controllers ES sees */
  online: string[];
  /** apron on/off set by the controller, by frequency; others follow online */
  apronOverrides: Record<string, boolean>;
  datalink?: { station: string; enabled: boolean; status: string };
  /** MTOW and RNAV types from the owner's vSID folder */
  aircraft?: AircraftData;
  /** why the owner's vSID config is not used (not found, invalid), shown in the UI */
  vsidProblem?: string;
  /** the owner's vSID plugin in ES: loaded, version, loaded before vDEL (from its vsid message) */
  vsidPlugin?: { loaded: boolean; version: string; loadedFirst: boolean };
  /** GRP stands of the airport, from the owner's plugin */
  stands: Stand[];
  /** airline and airport names from the owner's ES package */
  icao?: IcaoNames;
  /** why there are no stands (file not found), shown in the UI */
  standsProblem?: string;
  /** datalink clearances and the PDC text in use */
  dcl: DclDesk;
  /** <StartupFrequencies> of the airport from the owner's CDMconfig.xml, or why there are none */
  startupFrequencies: string[];
  startupFrequenciesProblem?: string;
  /** the master's CDM plugin version from its cdmConfig ("" = not loaded or not recognised) */
  cdmVersion: string;
  /** the owner's VFPC Sid.json, or why it is invalid */
  vfpc?: VfpcConfig;
  vfpcProblem?: string;
  /** silent start-up requests approved here: when, by callsign */
  startupCleared: Map<string, number>;
  /** since when (unix ms) the master's plugin may write without a break; flights that show up soon after are not new */
  writableSince?: number;
  /** "dest|eobt" of every departure seen since then, by callsign */
  seenPlans: Map<string, string>;
  /** flights whose clearance flag is left over from their previous flight: reset attempts, by callsign */
  leftovers: Map<string, number>;
  /** internal notes by callsign; shared by every vDEL viewer of the airport, in memory only */
  notes: Map<string, Note>;
  /** since when (unix ms) a flight with a note is missing from the snapshots */
  notesGone: Map<string, number>;
}

const COMMAND_TIMEOUT_MS = 10_000;
/** ES fills its list for a while after connecting; flights that appear then may have been cleared by someone before */
const ARRIVAL_SETTLE_MS = 2 * 60_000;
const LEFTOVER_MAX_ATTEMPTS = 3;
const SQUAWK_MAX_ATTEMPTS = 3;
/** a silent start-up approved here should show as "CLR-" on the CDM server within two of its polls */
const STARTUP_CONFIRM_MS = 45_000;
const SID_MAX_ATTEMPTS = 2;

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
    @Optional() private readonly feed?: VatsimFeedService,
    @Optional() private readonly aprons?: ApronConfigService,
    @Optional() private readonly dclTexts?: DclConfigService,
    @Optional() private readonly audit?: AuditLogService,
  ) {
    dclTexts?.changes.subscribe((icaos) => {
      for (const icao of icaos) {
        this.sendDclAllowed(icao);
        this.changes.next(icao);
      }
    });
    cdm.changes.subscribe((icao) => this.changes.next(icao));
    feed?.atisChanges.subscribe((icao) => this.changes.next(icao));
    aprons?.changes.subscribe((icao) => {
      // overrides are keyed by rule position, which a new config may shift
      this.state(icao).apronOverrides = {};
      this.changes.next(icao);
    });
    // another config version became active: suggestions change, automatic SIDs follow
    rules.changes.subscribe((icao) => {
      this.autoAssignSids(icao);
      this.changes.next(icao);
    });
  }

  /** Why nothing may be written to ES right now: wrong plugin version, the plugin's own reason, the owner failing the VATSIM feed check or not being delivery. */
  private writeBlocked(icao: string, s: AirportState): string | undefined {
    return this.linkBlocked(icao, { ...s, pluginVersion: s.plugin ? s.pluginVersion : undefined });
  }

  private linkBlocked(icao: string, l: { pluginVersion?: string; readOnly?: string; owner?: PluginOwner }): string | undefined {
    return this.linkProblem(icao, l) ?? (l.owner && this.feed?.deliveryOnly(l.owner.callsign, icao));
  }

  /** Why this plugin cannot run commands at all, whoever gives them. */
  private linkProblem(icao: string, l: { pluginVersion?: string; readOnly?: string; owner?: PluginOwner }): string | undefined {
    // the gateway takes nothing from a plugin before its hello, so an unset version only occurs in tests
    if (l.pluginVersion !== undefined && l.pluginVersion !== PLUGIN_VERSION)
      return `plugin ${l.pluginVersion} does not match this server, install plugin ${PLUGIN_VERSION}`;
    return l.readOnly ?? (l.owner && this.feed?.blockReason(l.owner.cid, l.owner.callsign, icao));
  }

  /** The airport this controller's plugin serves right now (as master or co-controller), if it is connected. */
  airportOf(cid: string): string | undefined {
    for (const [icao, s] of this.airports)
      if ((s.plugin && s.owner?.cid === cid) || s.secondaries.some((x) => x.owner?.cid === cid)) return icao;
    return undefined;
  }

  /** Why this viewer may not act on the airport, undefined if they may: the master and co-controllers with their own plugin. */
  viewerBlocked(icao: string, cid: string): string | undefined {
    const s = this.airports.get(icao); // not state(): a viewer's ?airport= must not create one
    // settings would stay and steer the automatic SIDs of whoever connects next
    if (!s?.plugin) return `read-only: no plugin is connected for ${icao}`;
    if (s.owner && s.owner.cid !== cid) {
      const own = s.secondaries.find((x) => x.owner?.cid === cid);
      if (!own) return `read-only: ${s.owner.callsign ?? `CID ${s.owner.cid}`} works ${icao}`;
      // a co-controller's writes go through the master, so both must be able to write
      return this.writeBlocked(icao, s) ?? this.linkBlocked(icao, own);
    }
    return this.writeBlocked(icao, s);
  }

  /** Names of the GRP stands the owner's plugin sent for the airport, and why there are none (admin coverage view). */
  standNames(icao: string): { stands: string[]; problem: string | null } {
    const s = this.airports.get(icao);
    return { stands: [...new Set(s?.stands.map((x) => x.name) ?? [])], problem: s?.standsProblem ?? null };
  }

  private state(icao: string): AirportState {
    let s = this.airports.get(icao);
    if (!s) {
      s = {
        secondaries: [],
        flights: [],
        squawkProviders: [],
        autoSquawk: true,
        squawkRequested: new Map(),
        squawkAudit: new Map(),
        squawkBusy: false,
        endingRequests: new Set(),
        endedRequests: new Map(),
        autoSid: true,
        sidAuto: new Map(),
        sidBusy: false,
        frequency: '',
        online: [],
        apronOverrides: {},
        dcl: new DclDesk(this.dclHost(icao), this.dclTexts, this.feed),
        stands: [],
        startupFrequencies: [],
        startupFrequenciesProblem: 'no CDMconfig.xml from the plugin yet',
        cdmVersion: '',
        startupCleared: new Map(),
        seenPlans: new Map(),
        leftovers: new Map(),
        notes: new Map(),
        notesGone: new Map(),
      };
      this.airports.set(icao, s);
    }
    return s;
  }

  /** The airport as the DCL desk sees it; looked up on each call, as plugin and flights change. */
  private dclHost(icao: string): DclHost {
    return {
      icao,
      pluginConnected: () => !!this.state(icao).plugin,
      flights: () => this.state(icao).flights,
      frequency: () => this.state(icao).frequency,
      nextFrequency: (f) => this.apronOf(icao, f).apron?.frequency,
      send: (action, callsign, value, msgType) => this.send(icao, action, callsign, value, msgType),
      setCleared: (callsign) => this.send(icao, 'setCleared', callsign, '1'),
      giveStartup: (f) => this.giveStartup(icao, f),
      changed: () => this.changes.next(icao),
      audit: (callsign, action, value) => this.audit?.write({ airport: icao, kind: 'dcl', by: 'pilot', callsign, action, value }),
    };
  }

  /**
   * Writes the best SID (with runway and initial climb) into ES for the next open IFR flight that needs it:
   * flights without an explicit route SID, and flights whose SID we set automatically before but the rules
   * now pick differently (runway change, LVP, area). A SID set by hand or a cleared flight is never touched.
   * Runs again after each answer, so the list is worked through one flight at a time.
   */
  private autoAssignSids(icao: string) {
    // started from a UI action (settings): still the backend's own work, not the controller's
    if (actorContext.getStore()) return void actorContext.exit(() => this.autoAssignSids(icao));
    const s = this.state(icao);
    if (!s.autoSid || !s.plugin || this.writeBlocked(icao, s) || s.sidBusy || !this.rules.config.has(icao)) return;
    const now = new Date();
    for (const f of s.flights) {
      if (f.cleared || f.planType?.toUpperCase() === 'V') continue;
      let best: Suggestion['best'];
      try {
        best = this.rules.suggest(icao, toEngineFlight(f, s.aircraft), now).best;
      } catch (e) {
        // called from timers and subscriptions, where nobody catches: a bad config must not end the process
        this.log.error(`${icao} no automatic SIDs, the config fails: ${(e as Error).message}`);
        return;
      }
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
    if (actorContext.getStore()) return void actorContext.exit(() => this.autoAssignSquawks(icao));
    const s = this.state(icao);
    if (!s.autoSquawk || !s.plugin || this.writeBlocked(icao, s) || s.squawkBusy) return;
    const now = Date.now();
    // VFR codes (7000) are shared by design
    const duplicates = duplicateSquawks(s.flights.filter((f) => f.planType?.toUpperCase() !== 'V'));
    const next = s.flights.find((f) => {
      const vfr = f.planType?.toUpperCase() === 'V';
      if (f.cleared || !(needsSquawk(f.squawk) || duplicates.has(f.callsign)) || (!vfr && s.squawkProviders.length === 0)) return false;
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

  /**
   * A plugin announced itself. The same controller reconnecting replaces the old link. Another controller joins as
   * co-controller; it takes over (takeOver) once its own snapshot shows it may write while the master may not.
   * Deciding at hello made two blocked plugins (two observers) throw each other out on every reconnect.
   * Returns a refusal reason (there is none at the moment), undefined when the plugin is accepted.
   */
  pluginConnected(icao: string, link: PluginLink, owner?: PluginOwner, takeOver = false): string | undefined {
    const s = this.state(icao);
    // a new login may have just become CDM master
    this.cdm.track(icao);
    this.cdm.refreshMasters();
    const old = s.secondaries.find((x) => x.link === link || (owner && x.owner?.cid === owner.cid));
    if (old) {
      s.secondaries.splice(s.secondaries.indexOf(old), 1);
      if (old.link !== link) old.link.close?.('replaced by a newer connection', true);
    }
    const same = old?.link === link ? old : undefined;
    if (s.plugin && s.plugin !== link && s.owner && owner && s.owner.cid !== owner.cid && !takeOver) {
      s.secondaries.push({ ...same, cached: same?.cached ?? new Map(), link, owner });
      this.linkLog(icao, owner, 'co-controller connected');
      // only one Hoppie station per airport: the master's
      const master = s.owner.callsign ?? `CID ${s.owner.cid}`;
      link.send({ type: 'cmd', id: randomUUID(), action: 'dclAllowed', callsign: '', value: `DCL runs at ${master}` });
      this.changes.next(icao);
      return undefined;
    }
    // a replaced master (blocked: observer, old plugin) is closed; its plugin reconnects and joins as co-controller
    if (s.plugin && s.plugin !== link) s.plugin.close?.('replaced by a newer connection', s.owner?.cid === owner?.cid);
    if (s.plugin !== link) {
      // a new connection sends its own vSID folder right after hello; a repeated hello (new callsign) keeps it
      s.aircraft = undefined;
      s.pluginVersion = undefined;
      s.vsidProblem = undefined;
      s.vsidPlugin = undefined;
      s.vfpc = s.vfpcProblem = undefined;
      s.dcl.forgetTopsky();
      s.cdmVersion = '';
      this.rules.config.setLive(icao);
    }
    if (s.plugin !== link || s.owner?.cid !== owner?.cid) this.linkLog(icao, owner, takeOver ? 'takes over as master' : 'master connected');
    s.plugin = link;
    s.owner = owner;
    s.writableSince = undefined;
    s.readOnly = undefined; // the new plugin reports its own state with the next snapshot
    this.sendDclAllowed(icao); // an admin text allows DCL before the TopSky file arrives
    // a co-controller taking over: what its plugin sent so far applies at once
    for (const m of same?.cached.values() ?? []) this.handlePluginMessage(icao, m, link);
    this.changes.next(icao);
    return undefined;
  }

  /** The owner's vSID folder: its config for this airport applies while the plugin stays connected. */
  private useVsid(icao: string, msg: Extract<PluginMessage, { type: 'vsid' }>) {
    const s = this.state(icao);
    s.vsidPlugin = { loaded: msg.loaded, version: msg.version, loadedFirst: msg.loadedFirst };
    if (msg.loaded && vsidProblem(s.vsidPlugin)) this.log.warn(`${icao} ${vsidProblem(s.vsidPlugin)}`);
    s.aircraft = {
      mtow: msg.aircraft ? mtowTable(msg.aircraft) : undefined,
      rnavTypes: msg.rnavList ? rnavTypes(msg.rnavList) : undefined,
    };
    if (!msg.path) {
      s.vsidProblem = `no vSID folder: ${msg.error || 'not found'}`;
      this.rules.config.setLive(icao);
      return;
    }
    const r = airportFromVsidFiles(icao, msg.files);
    s.vsidProblem = r.airport ? undefined : `vSID config not used: ${r.errors.slice(0, 3).join('; ')}`;
    if (s.vsidProblem) this.log.warn(`${icao} ${s.vsidProblem}`);
    this.rules.config.setLive(icao, r.airport && { airport: r.airport, raw: r.raw, source: r.file! }); // file name only: the full path shows the controller's Windows user (#64)
  }

  /** Stand from the aircraft position and the apron its stand belongs to. */
  private apronOf(icao: string, f: PluginFlight): Pick<FlightView, 'stand' | 'apron'> {
    const stand = standAt(this.state(icao).stands, f.position);
    const list = this.apronList(icao);
    const on = (freq: string) => !!list.find((a) => a.frequency === freq)?.on;
    const rule = apronFor(this.aprons?.get(icao), stand, on, this.rules.getSettings(icao).depRwys);
    return { stand, apron: rule && { name: rule.name, frequency: rule.frequency, color: rule.color } };
  }

  /** Every frequency of the apron config, once; staffed when a controller in ES (or this one) is on it. */
  private apronList(icao: string): StateMessage['aprons'] {
    const s = this.state(icao);
    return apronFrequencies(this.aprons?.get(icao)).map((a) => {
      const online = s.online.includes(a.frequency) || s.frequency === a.frequency;
      return { ...a, online, on: s.apronOverrides[a.frequency] ?? online };
    });
  }

  pluginDisconnected(icao: string, link: PluginLink) {
    const s = this.state(icao);
    const secondary = s.secondaries.findIndex((x) => x.link === link);
    if (secondary >= 0) {
      this.linkLog(icao, s.secondaries[secondary].owner, 'co-controller disconnected');
      s.secondaries.splice(secondary, 1);
      this.changes.next(icao);
      return;
    }
    if (s.plugin !== link) return; // a newer connection already took over
    this.linkLog(icao, s.owner, 'master disconnected');
    s.plugin = undefined;
    s.owner = undefined;
    // the owner's vSID config leaves with their plugin
    s.aircraft = undefined;
    s.vsidProblem = undefined;
    s.vsidPlugin = undefined;
    s.vfpc = s.vfpcProblem = undefined;
    s.dcl.forgetTopsky();
    this.rules.config.setLive(icao);
    // a co-controller takes over, one that may write first
    const next = s.secondaries.find((x) => !this.linkBlocked(icao, x)) ?? s.secondaries[0];
    if (next) {
      this.log.log(`${icao}: master left, ${next.owner?.callsign ?? next.owner?.cid ?? '?'} takes over`);
      this.pluginConnected(icao, next.link, next.owner);
    } else {
      this.cdm.untrack(icao);
      // nothing to keep for an airport that only existed through its plugin
      if (!this.rules.config.has(icao)) this.airports.delete(icao);
    }
    this.changes.next(icao);
  }

  /** A message of a connected plugin; without link (tests) it counts as the master's. */
  handlePluginMessage(icao: string, msg: PluginMessage, link?: PluginLink) {
    const s0 = this.state(icao);
    // any link: CDM commands also go to a co-controller that is CDM master; ids are random, so a result is its own
    if (msg.type === 'result') {
      this.pending.get(msg.id)?.({ ok: msg.ok, error: msg.error });
      this.pending.delete(msg.id);
      return;
    }
    if (link && link !== s0.plugin) {
      // co-controller: only what decides whether they may write is used, the rest waits for a takeover
      const sec = s0.secondaries.find((x) => x.link === link);
      if (!sec || msg.type === 'hoppie') return;
      sec.cached.set(msg.type, msg);
      const before = this.linkBlocked(icao, sec);
      if (msg.type === 'hello') sec.pluginVersion = msg.version;
      if (msg.type === 'snapshot') sec.readOnly = msg.readOnly ? msg.readOnlyReason || 'read-only' : undefined;
      if (msg.type === 'snapshot' && !this.linkBlocked(icao, sec) && this.writeBlocked(icao, s0)) {
        this.log.log(`${icao}: master may not write, ${sec.owner?.callsign ?? sec.owner?.cid ?? '?'} takes over`);
        this.pluginConnected(icao, link, sec.owner, true);
        return;
      }
      if (this.linkBlocked(icao, sec) !== before) this.changes.next(icao);
      return;
    }
    switch (msg.type) {
      case 'hello': {
        const s = this.state(icao);
        this.cdm.track(icao);
        s.pluginVersion = msg.version;
        s.squawkProviders = msg.squawkProviders;
        s.squawkRequested.clear();
        break;
      }
      case 'sids':
        this.rules.updateSettings(icao, { knownSids: [...new Set(msg.sids.map((s) => s.name.toUpperCase()))] });
        this.autoAssignSids(icao);
        break;
      case 'snapshot': {
        const s = this.state(icao);
        this.rules.updateSettings(icao, { depRwys: msg.runways.dep, arrRwys: msg.runways.arr });
        const readOnly = msg.readOnly ? msg.readOnlyReason || 'read-only' : undefined;
        if (readOnly !== s.readOnly) this.linkLog(icao, s.owner, readOnly ? 'read-only' : 'writable', readOnly);
        s.readOnly = readOnly;
        if (!this.writeBlocked(icao, s)) s.dcl.adoptTopsky();
        this.resetLeftovers(icao, msg.flights);
        // a request stays ended while the plugin still reports it; a new request (other time) shows again
        for (const [cs, since] of requestsEndedBy(s.flights, msg.flights)) s.endedRequests.set(cs, since);
        for (const [cs, since] of s.endedRequests)
          if (msg.flights.find((f) => f.callsign === cs)?.vsidReq?.since !== since) s.endedRequests.delete(cs);
        // CDM saw the take-off: still on the ground in ES means stale data (reconnect, reposition), not a departure
        s.flights = msg.flights
          .filter((f) => this.cdm.get(icao, f.callsign)?.status !== 'AIRB')
          .map((f) => (s.endedRequests.has(f.callsign) ? { ...f, vsidReq: undefined } : f));
        s.frequency = msg.frequency ?? '';
        s.online = msg.online ?? [];
        s.datalink = msg.datalink;
        s.dcl.expire();
        // a callsign that comes back (reconnect, next day's flight) starts over, else its attempts run out for good
        const present = new Set(s.flights.map((f) => f.callsign));
        for (const cs of s.sidAuto.keys()) if (!present.has(cs)) s.sidAuto.delete(cs);
        for (const cs of s.squawkRequested.keys()) if (!present.has(cs)) s.squawkRequested.delete(cs);
        for (const [cs, p] of s.squawkAudit) {
          const f = s.flights.find((x) => x.callsign === cs);
          if (f && (f.squawk === p.before || needsSquawk(f.squawk))) continue;
          s.squawkAudit.delete(cs);
          if (f) this.audit?.write({ airport: icao, kind: 'cmd', callsign: cs, action: 'assignSquawk', value: f.squawk, ok: true, ...p });
        }
        this.endFinishedRequests(icao, msg.flights);
        for (const cs of s.startupCleared.keys()) if (this.cdm.get(icao, cs)?.request !== 'STUP') s.startupCleared.delete(cs);
        for (const cs of s.notes.keys()) {
          if (present.has(cs)) s.notesGone.delete(cs);
          else if (!s.notesGone.has(cs)) s.notesGone.set(cs, Date.now());
          else if (Date.now() - s.notesGone.get(cs)! > NOTE_KEEP_MS) {
            s.notes.delete(cs);
            s.notesGone.delete(cs);
          }
        }
        this.autoAssignSids(icao);
        this.autoAssignSquawks(icao);
        this.cdm.refreshSoon(
          icao,
          msg.flights.flatMap((f) => {
            const tobt = parseCdm(f.cdm)?.tobt;
            return this.cdm.stale(icao, f.callsign, tobt) ? [`${f.callsign}:${tobt}`] : [];
          }),
        );
        break;
      }
      case 'stands': {
        const s = this.state(icao);
        s.stands = parseStands(decodePluginFile(msg.content), icao);
        s.standsProblem = s.stands.length ? undefined : msg.error || `no stands for ${icao} in ${msg.path || 'GRpluginStands.txt'}`;
        break;
      }
      case 'dcl': {
        const s = this.state(icao);
        s.dcl.topskyFile(msg);
        // before the first snapshot nobody knows whether this plugin may write; the snapshot adopts it then
        if (s.writableSince !== undefined && !this.writeBlocked(icao, s)) s.dcl.adoptTopsky();
        this.sendDclAllowed(icao);
        break;
      }
      case 'icao': {
        const s = this.state(icao);
        s.icao = parseIcaoNames(msg.airlines, msg.airports);
        if (msg.error) this.log.warn(`${icao} ICAO names: ${msg.error}`);
        break;
      }
      case 'cdmConfig': {
        const s = this.state(icao);
        s.cdmVersion = msg.version;
        s.startupFrequencies = startupFrequencies(decodePluginFile(msg.content), icao);
        s.startupFrequenciesProblem = s.startupFrequencies.length
          ? undefined
          : msg.error || `no <StartupFrequencies> for ${icao} in ${msg.path || 'CDMconfig.xml'}`;
        break;
      }
      case 'vsid':
        this.useVsid(icao, msg);
        break;
      case 'vfpc': {
        const s = this.state(icao);
        const r = msg.path ? parseVfpc(decodePluginFile(msg.content)) : {};
        s.vfpc = r.config;
        s.vfpcProblem = r.error;
        if (!msg.path) this.log.log(`${icao} no VFPC Sid.json: ${msg.error}`);
        if (r.error) this.log.warn(`${icao} ${r.error}`);
        break;
      }
      case 'hoppie':
        this.state(icao).dcl.poll(msg.raw);
        break;
    }
    this.changes.next(icao);
  }

  /**
   * The plugin that may run CDM functions: the one whose ES login is CDM master of the airport (vIFF GET /airport, the
   * same callsign CDM registers, relief logins included). On a CDM slave the CDM plugin works from the master's data;
   * its functions must not be triggered there. The master's own CDM plugin still checks master and AtcMe itself.
   */
  private cdmTarget(icao: string): { link: PluginLink; owner: PluginOwner; cdmVersion: string } | { error: string } {
    const s = this.state(icao);
    const stations = this.cdm.masterOf(icao);
    if (!stations) return { error: 'CDM master unknown (CDM server not reachable)' };
    if (!stations.length) return { error: `no CDM master for ${icao}` };
    const links = [
      ...(s.plugin ? [{ link: s.plugin, owner: s.owner, blocked: this.writeBlocked(icao, s), cdmVersion: s.cdmVersion }] : []),
      ...s.secondaries.map((x) => {
        const config = x.cached.get('cdmConfig');
        const cdmVersion = config?.type === 'cdmConfig' ? config.version : '';
        // not linkBlocked: delivery's CDM commands also go through a CDM master that is not delivery itself
        return { link: x.link, owner: x.owner, blocked: this.linkProblem(icao, x), cdmVersion };
      }),
    ];
    const hit = links.find((l) => l.owner?.callsign && stations.includes(l.owner.callsign.toUpperCase()));
    if (!hit?.owner) return { error: `CDM master ${stations.join(', ')} is not connected to vDEL` };
    if (hit.blocked) return { error: `CDM master ${hit.owner.callsign}: ${hit.blocked}` };
    const version = cdmVersionProblem(hit.cdmVersion);
    if (version) return { error: `CDM master ${hit.owner.callsign}: ${version}` };
    return { link: hit.link, owner: hit.owner, cdmVersion: hit.cdmVersion };
  }

  private cdmMasterView(icao: string): StateMessage['cdmMaster'] {
    const t = this.cdmTarget(icao);
    return {
      stations: this.cdm.masterOf(icao) ?? null,
      via: 'owner' in t ? (t.owner.callsign ?? null) : null,
      problem: 'error' in t ? t.error : null,
    };
  }

  /** A CDM plugin function (CDM_FUNCTIONS), run in the CDM master's plugin only. */
  private sendCdm(icao: string, callsign: string, value: string): Promise<CommandResult> {
    const t = this.cdmTarget(icao);
    if ('error' in t) return Promise.resolve({ ok: false, error: t.error });
    const fn = value.split(':')[0];
    const version = cdmVersionProblem(t.cdmVersion, fn);
    if (version) return Promise.resolve({ ok: false, error: version });
    return this.send(icao, 'cdm', callsign, value, undefined, t.link);
  }

  /** Full state for one viewer; with viewerCid, readOnly also says whether this viewer may act. */
  view(icao: string, viewerCid?: string): StateMessage {
    const { combinedRwys } = this.rules.config.get(icao); // throws without a config, before state() creates the airport
    const s = this.state(icao);
    const now = new Date();
    const requests = requestLabels(s.flights, combinedRwys);
    return {
      type: 'state',
      airport: icao,
      airportInfo: this.rules.airportInfo(icao),
      pluginConnected: !!s.plugin,
      plugin: { version: s.plugin ? (s.pluginVersion ?? null) : null, required: PLUGIN_VERSION },
      owner: s.owner ?? null,
      controllers: [
        ...(s.plugin && s.owner ? [{ ...s.owner, master: true }] : []),
        ...s.secondaries.flatMap((x) => (x.owner ? [{ ...x.owner, master: false }] : [])),
      ],
      readOnly: (viewerCid ? this.viewerBlocked(icao, viewerCid) : this.writeBlocked(icao, s)) ?? null,
      settings: this.rules.getSettings(icao),
      toggles: this.rules.toggles(icao),
      squawk: { providers: s.squawkProviders },
      config: {
        source: this.rules.config.source(icao).kind,
        detail: this.rules.config.source(icao).detail,
        problem: s.vsidProblem ?? null,
      },
      datalink: s.datalink ?? null,
      dcl: { source: s.dcl.source().source, problem: s.dcl.source().problem ?? null },
      atis: this.feed?.atis(icao) ?? [],
      stands: { count: s.stands.length, problem: s.standsProblem ?? null, aprons: !!this.aprons?.get(icao) },
      aprons: this.apronList(icao),
      cdmMaster: this.cdmMasterView(icao),
      vsid: { version: s.vsidPlugin?.version || null, problem: s.vsidPlugin ? (vsidProblem(s.vsidPlugin) ?? null) : null },
      startupFrequencies: { list: s.startupFrequencies, own: s.frequency, problem: s.startupFrequenciesProblem ?? null },
      vfpc: { problem: s.vfpcProblem ?? null },
      flights: s.flights.map((f) => {
        const flight = toEngineFlight(f, s.aircraft);
        const strip = parseCdm(f.cdm);
        const cdm = mergeCdm(this.cdm.get(icao, f.callsign), strip);
        if (cdm && this.cdm.stale(icao, f.callsign, strip?.tobt)) cdm.statusPending = true;
        // started up another way (override, ES): the request is answered for us
        if (cdm?.request === 'STUP' && !canStartUp(f.groundState)) delete cdm.request;
        const clearedAt = s.startupCleared.get(f.callsign);
        if (cdm?.request === 'STUP' && clearedAt && Date.now() - clearedAt > STARTUP_CONFIRM_MS) cdm.requestUnconfirmed = true;
        return {
          ...f,
          cdm,
          rnav: flight.rnav,
          suggestion: this.rules.suggest(icao, flight, now),
          startup: canStartUp(f.groundState) ? startupDefault(cdm, now) : undefined,
          dcl: s.dcl.view(f),
          request: f.vsidReq && { label: requests.get(f.callsign)!, type: f.vsidReq.type, since: f.vsidReq.since },
          ...this.apronOf(icao, f),
          destName: s.icao?.airports.get(f.dest),
          airline: airlineOf(s.icao, f.callsign),
          vfpc: checkVfpc(s.vfpc, f.origin, f, f.sid),
          note: s.notes.get(f.callsign),
        };
      }),
      allSids: this.rules.allSids(icao),
    };
  }

  /** Tests only: switch the automatic SIDs / squawks off to count the commands of one action. The app keeps both on. */
  setAutomation(icao: string, on: { sid?: boolean; squawk?: boolean }) {
    const s = this.state(icao);
    if (on.sid !== undefined) s.autoSid = on.sid;
    if (on.squawk !== undefined) s.autoSquawk = on.squawk;
    this.autoAssignSids(icao);
    this.autoAssignSquawks(icao);
  }

  /** Executes a UI action; resolves once the plugin confirmed (or failed) every resulting ES call. */
  async handleUiMessage(icao: string, msg: UiMessage): Promise<CommandResult> {
    if (msg.type === 'settings') {
      const { type, aprons, ...patch } = msg;
      const s = this.state(icao);
      for (const [name, v] of Object.entries(aprons ?? {})) {
        if (v === null) delete s.apronOverrides[name];
        else s.apronOverrides[name] = v;
      }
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
    if (msg.type === 'setDcl' || msg.type === 'setHoppieLogon') return this.datalinkSetting(icao, msg);
    if (msg.type === 'setNote') {
      const s = this.state(icao);
      if (!s.flights.some((f) => f.callsign === msg.callsign)) return { ok: false, error: 'unknown callsign' };
      const text = msg.text.trim();
      const actor = actorContext.getStore();
      if (text) s.notes.set(msg.callsign, { text, by: actor?.name || String(actor?.cid ?? ''), at: Date.now() });
      else s.notes.delete(msg.callsign);
      this.changes.next(icao);
      return { ok: true };
    }

    const flight = this.state(icao).flights.find((f) => f.callsign === msg.callsign);
    if (!flight) return { ok: false, error: `unknown callsign ${msg.callsign}` };

    switch (msg.type) {
      case 'assign': {
        // only what the SID picker offers: a SID of the airport config on one of its runways
        const known = this.rules.allSids(icao).some((s) => s.sid === msg.sid && s.rwys.includes(msg.rwy));
        if (!known) return { ok: false, error: `${msg.sid}/${msg.rwy} is not a SID of ${icao}` };
        return this.assignSid(icao, flight, msg.sid, msg.rwy, msg.initial);
      }
      case 'setSquawk':
        return this.send(icao, 'setSquawk', msg.callsign, msg.squawk);
      case 'setClearedAlt':
        return this.send(icao, 'setClearedAlt', msg.callsign, String(msg.altitude));
      case 'setCleared': {
        const r = await this.send(icao, 'setCleared', msg.callsign, msg.cleared ? '1' : '0');
        // a revoked clearance takes back a start-up that was given with it (not yet pushing)
        if (r.ok && !msg.cleared && flight.groundState === 'ST-UP') return this.send(icao, 'setGroundState', msg.callsign, 'NSTS');
        if (!r.ok || !msg.cleared || !msg.startup || !canStartUp(flight.groundState)) return r;
        return this.giveStartup(icao, flight);
      }
      case 'startup':
        if (!flight.cleared) return { ok: false, error: 'no clearance yet' };
        if (!canStartUp(flight.groundState)) return { ok: false, error: `already ${flight.groundState}` };
        // manual: only the ground state in ES, when the way through the CDM plugin fails
        if (msg.manual) return this.send(icao, 'setGroundState', msg.callsign, 'ST-UP');
        return this.giveStartup(icao, flight, msg.frequency);
      case 'setGroundState':
        return this.send(icao, 'setGroundState', msg.callsign, msg.state);
      case 'setScratchpad':
        return this.send(icao, 'setScratchpad', msg.callsign, msg.text);
      case 'setFlightPlan': {
        const { re, hint } = FLIGHT_PLAN_FIELDS[msg.field];
        if (!re.test(msg.value)) return { ok: false, error: `${msg.field}: ${hint}` };
        return this.send(icao, 'setFlightPlan', msg.callsign, `${msg.field}:${msg.value}`);
      }
      case 'vsidRequest': {
        // vSID queues runway requests per runway and drops them without one
        if (msg.request.startsWith('RWY ') && !flight.rwy) return { ok: false, error: `${msg.request} needs a departure runway` };
        const vsidVersion = this.state(icao).vsidPlugin?.version;
        const tooOld = vsidVersion ? vsidRequestProblem(vsidVersion, msg.request) : undefined;
        if (tooOld) return { ok: false, error: tooOld };
        return this.broadcastRequest(icao, flight, msg.request);
      }
      case 'assignSquawk': {
        const vfr = flight.planType?.toUpperCase() === 'V';
        const s = this.state(icao);
        if (!vfr && s.squawkProviders.length === 0) return { ok: false, error: 'neither CCAMS nor TopSky is loaded in EuroScope' };
        // asked by hand: no automatic retries on top
        s.squawkRequested.set(msg.callsign, { at: Date.now(), attempts: SQUAWK_MAX_ATTEMPTS });
        return this.send(icao, 'assignSquawk', msg.callsign, vfr ? 'vfr' : 'ifr');
      }
      case 'sendDcl':
        return this.state(icao).dcl.send(flight, msg);
      case 'rejectDcl':
        return this.state(icao).dcl.reject(msg.callsign);
      case 'cdm': {
        const timed = msg.action.startsWith('set') && msg.action !== 'setRea';
        // only the TOBT can be removed with an empty time
        if (timed && (msg.time === undefined || (msg.time === '' && msg.action !== 'setTobt')))
          return { ok: false, error: `${msg.action} needs a time (HHMM)` };
        const r = await this.sendCdm(icao, msg.callsign, timed ? `${msg.action}:${msg.time}` : msg.action);
        // CDM gives no answer; it shows on the CDM server, so look there more often for a while
        if (r.ok) this.cdm.boost(icao);
        return r;
      }
    }
  }

  /**
   * Start-up approval (ground state ST-UP). A silent request from the vIFF VDGS (CDM server "STUP") is answered through
   * the CDM plugin's own function, which tells the pilot the frequency and sets ST-UP itself.
   */
  private async giveStartup(icao: string, flight: PluginFlight, frequency?: string): Promise<CommandResult> {
    if (this.cdm.get(icao, flight.callsign)?.request !== 'STUP') return this.send(icao, 'setGroundState', flight.callsign, 'ST-UP');
    const s = this.state(icao);
    const list = s.startupFrequencies;
    // the CDM plugin ignores any other frequency without a word
    if (frequency && !list.includes(frequency))
      return { ok: false, error: `${frequency} is not a start-up frequency of ${icao} in CDMconfig.xml` };
    // picked in the start-up dialog, else the stand's staffed apron, else our own, else the list's first
    const freq = frequency ?? [this.apronOf(icao, flight).apron?.frequency, s.frequency].find((f) => f && list.includes(f)) ?? list[0];
    if (!freq) return { ok: false, error: `silent start-up request: ${s.startupFrequenciesProblem ?? 'no start-up frequencies'}` };
    const r = await this.sendCdm(icao, flight.callsign, `startupClear:${freq}`);
    if (r.ok) s.startupCleared.set(flight.callsign, Date.now());
    return r;
  }

  /** vSID's own sync: broadcast ".vsid_req_<type>/<unix s>" through the scratchpad, then put the old text back; the same type again keeps its time, like vSID. */
  private async broadcastRequest(icao: string, flight: PluginFlight, request: string): Promise<CommandResult> {
    const same = flight.vsidReq?.type === request.toLowerCase();
    const since = same ? flight.vsidReq!.since : Math.floor(Date.now() / 1000);
    const r = await this.send(icao, 'setScratchpad', flight.callsign, `.vsid_req_${request}/${since}`);
    if (!r.ok) return r;
    return this.send(icao, 'setScratchpad', flight.callsign, withoutVsidReq(flight.scratchpad ?? ''));
  }

  /**
   * After a landing ES keeps clearance flag and ground state of the finished flight. Once the pilot files the next plan
   * the flight shows up as a departure that looks cleared, so the flag (and on block the ground state) is taken back.
   * Left alone: flights seen before with the same plan (reconnect) and everything until ES has settled.
   * Runs before s.flights is replaced: that is the previous list.
   */
  private resetLeftovers(icao: string, flights: PluginFlight[]) {
    const s = this.state(icao);
    if (!s.plugin || this.writeBlocked(icao, s)) {
      s.writableSince = undefined;
      return;
    }
    const now = Date.now();
    if (s.writableSince === undefined) {
      s.writableSince = now;
      s.seenPlans.clear();
      s.leftovers.clear();
    }
    const present = new Set(s.flights.map((f) => f.callsign));
    for (const f of flights) {
      const plan = `${f.dest}|${f.eobt ?? ''}`;
      const known = present.has(f.callsign) || s.seenPlans.get(f.callsign) === plan;
      s.seenPlans.set(f.callsign, plan);
      if (known || now - s.writableSince < ARRIVAL_SETTLE_MS) continue;
      if (f.cleared && ['TXIN', 'PARK'].includes(f.groundState)) s.leftovers.set(f.callsign, 0);
    }
    for (const [cs, attempts] of s.leftovers) {
      const f = flights.find((x) => x.callsign === cs);
      if (!f?.cleared || attempts >= LEFTOVER_MAX_ATTEMPTS) {
        s.leftovers.delete(cs);
        continue;
      }
      s.leftovers.set(cs, attempts + 1);
      void this.send(icao, 'setCleared', cs, '0').then(async (r) => {
        if (!r.ok) return this.log.warn(`${icao} resetting the old clearance of ${cs} failed: ${r.error}`);
        s.leftovers.delete(cs);
        // still taxiing in: ground control needs that state
        if (f.groundState === 'PARK') await this.send(icao, 'setGroundState', cs, 'NSTS');
      });
    }
  }

  /** A clearance request ends with the clearance, a start-up request with the start-up, however they were given (app, DCL, ES). */
  private endFinishedRequests(icao: string, flights: PluginFlight[]) {
    const s = this.state(icao);
    if (!s.plugin || this.writeBlocked(icao, s)) return;
    // the flights as the plugin reports them: a request hidden by endedRequests still gets its "No Req"
    const done = flights.filter(
      (f) => (f.vsidReq?.type === 'clearance' && f.cleared) || (f.vsidReq?.type === 'startup' && !canStartUp(f.groundState)),
    );
    for (const cs of s.endingRequests) if (!done.some((f) => f.callsign === cs)) s.endingRequests.delete(cs);
    for (const f of done) {
      if (s.endingRequests.has(f.callsign)) continue;
      s.endingRequests.add(f.callsign);
      // failed: try again with a later snapshot
      void this.broadcastRequest(icao, f, 'No Req').then((r) => r.ok || s.endingRequests.delete(f.callsign));
    }
  }

  /** DCL switch and Hoppie logon code of the master's plugin, the one that runs the airport's DCL station. */
  private async datalinkSetting(icao: string, msg: Extract<UiMessage, { type: 'setDcl' | 'setHoppieLogon' }>): Promise<CommandResult> {
    const { owner } = this.state(icao);
    const cid = actorContext.getStore()?.cid;
    if (owner && cid && owner.cid !== cid) return { ok: false, error: `DCL runs in the plugin of ${owner.callsign ?? `CID ${owner.cid}`}` };
    if (msg.type === 'setDcl') return this.send(icao, 'dcl', '', msg.on ? 'on' : 'off');
    // the code is a secret: passed on, but neither stored nor written to the audit log
    const r = await this.sendToPlugin(icao, 'hoppieLogon', '', msg.code);
    this.audit?.write({ airport: icao, kind: 'cmd', action: 'hoppieLogon', ok: r.ok, ...(r.error && { error: r.error }) });
    return r;
  }

  /** Tells the plugin whether it may run the DCL station; sent even while read-only, the plugin then polls nothing anyway. */
  private sendDclAllowed(icao: string) {
    const { plugin, owner } = this.state(icao);
    if (!plugin) return;
    const { template, problem } = this.state(icao).dcl.source();
    // the plugin does not know this reason: it would poll, and so consume, messages nobody can answer
    const noAccess = owner && this.feed?.deliveryOnly(owner.callsign, icao);
    plugin.send({ type: 'cmd', id: randomUUID(), action: 'dclAllowed', callsign: '', value: noAccess ?? (template ? '' : problem!) });
  }

  /** A plugin connection change, logged under the controller whose plugin it is. */
  private linkLog(icao: string, owner: PluginOwner | undefined, action: string, value?: string) {
    this.audit?.write({ airport: icao, kind: 'link', by: owner?.cid ?? '?', name: owner?.callsign, action, value });
  }

  /** Every command to ES, logged with its result and who caused it (the controller of the UI action, else "system"). */
  private async send(
    icao: string,
    action: PluginAction,
    callsign: string,
    value: string,
    msgType?: PluginCommand['msgType'],
    to?: PluginLink,
  ): Promise<CommandResult> {
    const actor = actorContext.getStore();
    const before = this.state(icao).flights.find((f) => f.callsign === callsign)?.squawk ?? '';
    const r = await this.sendToPlugin(icao, action, callsign, value, msgType, to);
    if (action === 'assignSquawk' && r.ok) {
      // the command only says "ifr"/"vfr": log the code once the snapshot shows it
      this.state(icao).squawkAudit.set(callsign, { before, by: actor?.cid ?? 'system', ...(actor?.name && { name: actor.name }) });
      return r;
    }
    this.audit?.write({ airport: icao, kind: 'cmd', callsign, action, value, ok: r.ok, ...(r.error && { error: r.error }) });
    return r;
  }

  private sendToPlugin(
    icao: string,
    action: PluginAction,
    callsign: string,
    value: string,
    msgType?: PluginCommand['msgType'],
    /** another link than the master's (CDM master); the caller checked that it may write */
    to?: PluginLink,
  ): Promise<CommandResult> {
    const s = this.state(icao);
    const plugin = to ?? s.plugin;
    const readOnly = to ? undefined : this.writeBlocked(icao, s);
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
      this.log.log(`${icao} ${action} ${callsign} ${action === 'hoppieLogon' ? '***' : value}`);
      plugin.send({ type: 'cmd', id, action, callsign, value, ...(msgType && { msgType }) });
    });
  }
}
