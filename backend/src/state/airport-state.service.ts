import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Subject } from 'rxjs';
import { type AtisInfo, depAtis, VatsimFeedService } from '../auth/vatsim-feed.service';
import { airportFromVsidFiles, decodePluginFile, mtowTable, rnavTypes } from '../config/airport-config.service';
import { apronFor, parseStands, Stand, standAt } from '../config/apron';
import { ApronConfigService } from '../config/apron-config.service';
import { DclConfigService } from '../config/dcl-config.service';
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
import { Suggestion } from '../rules/types';
import { CdmServerService, startupFrequencies } from './cdm-server.service';
import {
  cldMessage,
  clearanceText,
  DclRequest,
  dclTemplate,
  FSM,
  fsmMessage,
  HoppieMessage,
  parseCpdlc,
  parseDclRequest,
  parsePoll,
  type StartupTexts,
} from './dcl';
import {
  AircraftData,
  buildRoute,
  CdmTimes,
  canStartUp,
  explicitSid,
  mergeCdm,
  parseCdm,
  requestLabels,
  startupDefault,
  toEngineFlight,
} from './flight';

export interface PluginLink {
  send(cmd: PluginCommand): void;
  /** ends a connection that a newer one of the same controller replaced, so it cannot keep sending snapshots */
  close?(reason: string): void;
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
  /** apron the flight is handed to after the clearance, by its stand (apron config) */
  apron?: { name: string; frequency: string; color?: string };
  /** datalink clearance request and its progress */
  dcl?: DclView;
  /** open vSID request: queue label ("C2"), type and unix seconds it was made */
  request?: { label: string; type: string; since: number };
}

export type DclStatus = 'RCD' | 'SENT' | 'DONE' | 'VOICE' | 'TIMEOUT';

export interface DclView {
  status: DclStatus;
  atis?: string;
  stand?: string;
  remarks?: string;
  /** ISO time the request came in */
  receivedAt: string;
  /** the pilot's last answer to the clearance as sent (WILCO, UNABLE, STANDBY, CDA, ...) */
  answer?: string;
  /** clearance text that was sent, or (status RCD) what would go out with ES' current SID/runway */
  text?: string;
  preview?: { startup: string; noStartup: string };
}

interface DclEntry {
  status: DclStatus;
  request: DclRequest;
  receivedAt: number;
  sentAt?: number;
  /** CPDLC message id of the clearance, answered by WILCO/UNABLE with this as reference */
  min?: number;
  startup?: boolean;
  text?: string;
  answer?: string;
}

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
  /** who can hand out codes, and whether new flights get one automatically */
  squawk: { providers: string[]; auto: boolean };
  /** where the airport config comes from: the owner's vSID folder (live) or the stored server version */
  config: { source: 'vsid' | 'server'; detail: string; problem: string | null };
  /** the best SID is written into ES automatically */
  autoSid: boolean;
  /** GRP stands known for the airport, why there are none, and whether an apron config exists */
  stands: { count: number; problem: string | null; aprons: boolean };
  /** every rule of the apron config (id = position): staffed in ES (online) and effectively on (override or online) */
  aprons: { id: number; name: string; frequency: string; color?: string; online: boolean; on: boolean }[];
  /** start-up frequencies of the CDM plugin (CDMconfig.xml) for silent requests, the controller's own, why there are none */
  startupFrequencies: { list: string[]; own: string; problem: string | null };
  /** Hoppie DCL station run by the plugin; null before plugin 0.10 */
  datalink: { station: string; enabled: boolean; status: string } | null;
  /** where the PDC text comes from; null source: DCL cannot be switched on, problem says why */
  dcl: { source: 'server' | 'topsky' | null; problem: string | null };
  /** ATIS stations of the airport from the VATSIM feed, DEP / combined first */
  atis: AtisInfo[];
  flights: FlightView[];
  allSids: { sid: string; rwys: string[]; initial: number }[];
}

export interface CommandResult {
  ok: boolean;
  error?: string;
}

/** Controller behind the connected plugin: CID from the plugin token, callsign as reported by ES. */
export interface PluginOwner {
  cid: string;
  callsign?: string;
}

/** Plugin of a co-controller: they may act in the UI, their writes go through the master. Standby for the master. */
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
  /** an automatic request is on its way; the next one waits for it plus a gap */
  squawkBusy: boolean;
  /** callsigns whose finished vSID request is being ended ("No Req" sent, not yet gone from the snapshot) */
  endingRequests: Set<string>;
  autoSid: boolean;
  /** "SID/RWY" we wrote automatically per callsign; an explicit route SID that differs was set by hand */
  sidAuto: Map<string, { value: string; attempts: number; at: number }>;
  sidBusy: boolean;
  /** controller's primary frequency from ES, "" if none */
  frequency: string;
  /** primary frequencies of all controllers ES sees */
  online: string[];
  /** apron on/off set by the controller, by rule position; others follow online */
  apronOverrides: Record<string, boolean>;
  datalink?: { station: string; enabled: boolean; status: string };
  /** MTOW and RNAV types from the owner's vSID folder */
  aircraft?: AircraftData;
  /** why the owner's vSID config is not used (not found, invalid), shown in the UI */
  vsidProblem?: string;
  /** GRP stands of the airport, from the owner's plugin */
  stands: Stand[];
  /** why there are no stands (file not found), shown in the UI */
  standsProblem?: string;
  /** clearance text from the owner's TopSkyCPDLC.txt, or why there is none */
  dclTemplate?: string;
  dclProblem?: string;
  dcl: Map<string, DclEntry>;
  /** last CPDLC message id and running clearance number sent from this station */
  dclMsgId: number;
  dclNumber: number;
  /** <StartupFrequencies> of the airport from the owner's CDMconfig.xml, or why there are none */
  startupFrequencies: string[];
  startupFrequenciesProblem?: string;
  /** silent start-up requests approved here: when, by callsign */
  startupCleared: Map<string, number>;
}

const COMMAND_TIMEOUT_MS = 10_000;
/** like TopSky: a request without clearance, or a clearance without readback, falls back to voice */
const DCL_REQUEST_TIMEOUT_MS = 10 * 60_000;
const DCL_READBACK_TIMEOUT_MS = 5 * 60_000;
const SQUAWK_MAX_ATTEMPTS = 3;
/** a silent start-up approved here should show as "CLR-" on the CDM server within two of its polls */
const STARTUP_CONFIRM_MS = 45_000;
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
    @Optional() private readonly feed?: VatsimFeedService,
    @Optional() private readonly aprons?: ApronConfigService,
    @Optional() private readonly dclTexts?: DclConfigService,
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

  /** Why nothing may be written to ES right now: wrong plugin version, the plugin's own reason, or the owner failing the VATSIM feed check. */
  private writeBlocked(s: AirportState): string | undefined {
    return this.linkBlocked({ ...s, pluginVersion: s.plugin ? s.pluginVersion : undefined });
  }

  private linkBlocked(l: { pluginVersion?: string; readOnly?: string; owner?: PluginOwner }): string | undefined {
    // the gateway takes nothing from a plugin before its hello, so an unset version only occurs in tests
    if (l.pluginVersion !== undefined && l.pluginVersion !== PLUGIN_VERSION)
      return `plugin ${l.pluginVersion} does not match this server, install plugin ${PLUGIN_VERSION}`;
    return l.readOnly ?? (l.owner && this.feed?.blockReason(l.owner.cid, l.owner.callsign));
  }

  /** The airport this controller's plugin serves right now (as master or co-controller), if it is connected. */
  airportOf(cid: string): string | undefined {
    for (const [icao, s] of this.airports)
      if ((s.plugin && s.owner?.cid === cid) || s.secondaries.some((x) => x.owner?.cid === cid)) return icao;
    return undefined;
  }

  /** Why this viewer may not act on the airport, undefined if they may: the master and co-controllers with their own plugin. */
  viewerBlocked(icao: string, cid: string): string | undefined {
    const s = this.state(icao);
    if (s.owner && s.owner.cid !== cid) {
      const own = s.secondaries.find((x) => x.owner?.cid === cid);
      if (!own) return `read-only: ${s.owner.callsign ?? `CID ${s.owner.cid}`} works ${icao}`;
      // a co-controller's writes go through the master, so both must be able to write
      return this.writeBlocked(s) ?? this.linkBlocked(own);
    }
    return this.writeBlocked(s);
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
        squawkBusy: false,
        endingRequests: new Set(),
        autoSid: true,
        sidAuto: new Map(),
        sidBusy: false,
        frequency: '',
        online: [],
        apronOverrides: {},
        dcl: new Map(),
        stands: [],
        dclMsgId: 0,
        dclNumber: 0,
        startupFrequencies: [],
        startupFrequenciesProblem: 'no CDMconfig.xml from the plugin yet',
        startupCleared: new Map(),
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
    if (!s.autoSid || !s.plugin || this.writeBlocked(s) || s.sidBusy || !this.rules.hasConfig(icao)) return;
    const now = new Date();
    for (const f of s.flights) {
      if (f.cleared || f.planType?.toUpperCase() === 'V') continue;
      const best = this.rules.suggest(icao, toEngineFlight(f, s.aircraft), now).best;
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
    if (!s.autoSquawk || !s.plugin || this.writeBlocked(s) || s.squawkBusy) return;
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

  /**
   * One message to an aircraft over Hoppie, in the form its request used: telex, or a CPDLC uplink with
   * response attribute ra (WU = WILCO/UNABLE expected, NE = no answer). min is the CPDLC message id to use.
   */
  private uplink(icao: string, callsign: string, text: string, telex: boolean, ra: 'WU' | 'NE', min?: number): Promise<CommandResult> {
    const s = this.state(icao);
    if (telex) return this.send(icao, 'hoppieSend', callsign, text, 'telex');
    return this.send(icao, 'hoppieSend', callsign, `/data2/${min ?? ++s.dclMsgId}//${ra}/${text}`, 'cpdlc');
  }

  private handleHoppie(icao: string, m: HoppieMessage) {
    const s = this.state(icao);
    const entry = s.dcl.get(m.from);
    if (m.type === 'telex') {
      const request = parseDclRequest(m.packet);
      if (request) return this.dclRequest(icao, m.from, request);
      if (entry?.status === 'SENT' && /^CDA\b/i.test(m.packet)) return this.dclAnswered(icao, m.from, 'CDA');
    } else if (m.type === 'cpdlc') {
      const p = parseCpdlc(m.packet);
      if (!p || entry?.status !== 'SENT' || p.mrn !== entry.min) return;
      this.dclAnswered(icao, m.from, p.text);
    }
  }

  private dclRequest(icao: string, callsign: string, request: DclRequest) {
    const s = this.state(icao);
    const now = new Date();
    if (!s.flights.some((f) => f.callsign === callsign)) {
      this.uplink(icao, callsign, fsmMessage(icao, callsign, FSM.noFlightPlan, request.telex, now), request.telex, 'NE');
      return;
    }
    // the plugin should not even be online then; a request that still comes in is sent to voice right away
    if (!this.dclSource(icao).template) {
      this.uplink(icao, callsign, fsmMessage(icao, callsign, FSM.voice, request.telex, now), request.telex, 'NE');
      return;
    }
    s.dcl.set(callsign, { status: 'RCD', request, receivedAt: now.getTime() });
    this.uplink(icao, callsign, fsmMessage(icao, callsign, FSM.received, request.telex, now), request.telex, 'NE');
  }

  /**
   * The pilot's answer to the clearance, kept as sent. WILCO/CDA confirm it: ES clearance flag and, if given,
   * start-up. UNABLE sends the pilot to voice; STANDBY waits again; anything else is only shown.
   */
  private async dclAnswered(icao: string, callsign: string, answer: string) {
    const s = this.state(icao);
    const e = s.dcl.get(callsign)!;
    e.answer = answer;
    this.changes.next(icao);
    if (answer.startsWith('STANDBY')) e.sentAt = Date.now(); // the readback timeout starts again
    if (answer.startsWith('UNABLE')) {
      e.status = 'VOICE';
      // the request was accepted and a clearance sent, so not "RCD REJECTED": the clearance is cancelled
      this.uplink(icao, callsign, fsmMessage(icao, callsign, FSM.cancelled, e.request.telex, new Date()), e.request.telex, 'NE');
    }
    if (!/^(WILCO|CDA)\b/.test(answer)) return;
    e.status = 'DONE';
    this.uplink(icao, callsign, fsmMessage(icao, callsign, FSM.confirmed, e.request.telex, new Date()), e.request.telex, 'NE');
    const r = await this.send(icao, 'setCleared', callsign, '1');
    const flight = s.flights.find((f) => f.callsign === callsign);
    if (r.ok && e.startup && flight && canStartUp(flight.groundState)) {
      const st = await this.giveStartup(icao, flight);
      if (!st.ok) this.log.warn(`${icao} DCL ${callsign} confirmed, but the start-up failed: ${st.error}`);
    }
    if (!r.ok) this.log.warn(`${icao} DCL ${callsign} confirmed, but setting the clearance flag failed: ${r.error}`);
  }

  /** Runs with every snapshot: falls back to voice after the timeouts, forgets flights that left the list. */
  private expireDcl(icao: string) {
    const s = this.state(icao);
    const now = new Date();
    for (const [callsign, e] of s.dcl) {
      if (!s.flights.some((f) => f.callsign === callsign)) {
        s.dcl.delete(callsign);
        continue;
      }
      const lines =
        e.status === 'RCD' && now.getTime() - e.receivedAt > DCL_REQUEST_TIMEOUT_MS
          ? FSM.requestTimeout
          : e.status === 'SENT' && now.getTime() - (e.sentAt ?? 0) > DCL_READBACK_TIMEOUT_MS
            ? FSM.cancelled
            : undefined;
      if (!lines) continue;
      e.status = 'TIMEOUT';
      this.uplink(icao, callsign, fsmMessage(icao, callsign, lines, e.request.telex, now), e.request.telex, 'NE');
    }
  }

  private dclView(icao: string, f: PluginFlight): DclView | undefined {
    const s = this.state(icao);
    const e = s.dcl.get(f.callsign);
    if (!e) return undefined;
    const { atis, stand, remarks } = e.request;
    const view: DclView = {
      status: e.status,
      atis,
      stand,
      remarks,
      receivedAt: new Date(e.receivedAt).toISOString(),
      text: e.text,
      answer: e.answer,
    };
    const { template, constants, startupTexts } = this.dclSource(icao);
    if (e.status === 'RCD' && template && f.sid && f.rwy && !needsSquawk(f.squawk) && s.frequency) {
      const data = {
        dest: f.dest,
        rwy: f.rwy,
        sid: f.sid,
        squawk: f.squawk,
        frequency: s.frequency,
        nextFrequency: this.apronOf(icao, f).apron?.frequency,
        atis: this.clearanceAtis(icao, e),
      };
      view.preview = {
        startup: clearanceText(template, { ...data, startup: true }, constants, startupTexts),
        noStartup: clearanceText(template, { ...data, startup: false }, constants, startupTexts),
      };
    }
    return view;
  }

  /** The clearance carries the current DEP ATIS; the pilot's letter only when no ATIS is online. */
  private clearanceAtis(icao: string, e: DclEntry): string | undefined {
    return depAtis(this.feed?.atis(icao) ?? []) ?? e.request.atis;
  }

  private async sendDcl(icao: string, flight: PluginFlight, msg: Extract<UiMessage, { type: 'sendDcl' }>): Promise<CommandResult> {
    const s = this.state(icao);
    const e = s.dcl.get(flight.callsign);
    if (e?.status !== 'RCD') return { ok: false, error: 'no open DCL request' };
    if (needsSquawk(flight.squawk)) return { ok: false, error: 'no squawk assigned yet' };
    if (!s.frequency) return { ok: false, error: 'no primary frequency set in EuroScope' };
    const source = this.dclSource(icao);
    if (!source.template) return { ok: false, error: `DCL not available: ${source.problem}` };
    const body = clearanceText(
      source.template,
      {
        dest: flight.dest,
        rwy: msg.rwy,
        sid: msg.sid,
        squawk: flight.squawk,
        frequency: s.frequency,
        nextFrequency: this.apronOf(icao, flight).apron?.frequency,
        atis: this.clearanceAtis(icao, e),
        startup: msg.startup,
        remarks: msg.remarks,
      },
      source.constants,
      source.startupTexts,
    );
    const telex = e.request.telex;
    const min = ++s.dclMsgId;
    // marked SENT before the uplink so an early readback finds it
    Object.assign(e, { status: 'SENT', sentAt: Date.now(), min, startup: msg.startup, text: body });
    const r = await this.uplink(
      icao,
      flight.callsign,
      cldMessage(icao, flight.callsign, ++s.dclNumber, body, telex, new Date()),
      telex,
      'WU',
      min,
    );
    if (!r.ok) Object.assign(e, { status: 'RCD', sentAt: undefined, min: undefined, text: undefined });
    this.changes.next(icao);
    return r;
  }

  private async rejectDcl(icao: string, callsign: string): Promise<CommandResult> {
    const e = this.state(icao).dcl.get(callsign);
    if (e?.status !== 'RCD') return { ok: false, error: 'no open DCL request' };
    const r = await this.uplink(icao, callsign, fsmMessage(icao, callsign, FSM.voice, e.request.telex, new Date()), e.request.telex, 'NE');
    if (r.ok) e.status = 'VOICE';
    this.changes.next(icao);
    return r;
  }

  /**
   * A plugin announced itself. The same controller reconnecting replaces the old link. Another controller joins as
   * co-controller while the master may write (connected as controller and confirmed by the feed), else becomes
   * master. Returns a refusal reason (there is none at the moment), undefined when the plugin is accepted.
   */
  pluginConnected(icao: string, link: PluginLink, owner?: PluginOwner): string | undefined {
    const s = this.state(icao);
    const old = s.secondaries.find((x) => x.link === link || (owner && x.owner?.cid === owner.cid));
    if (old) {
      s.secondaries.splice(s.secondaries.indexOf(old), 1);
      if (old.link !== link) old.link.close?.('replaced by a newer connection');
    }
    const same = old?.link === link ? old : undefined;
    if (s.plugin && s.plugin !== link && s.owner && owner && s.owner.cid !== owner.cid && !this.writeBlocked(s)) {
      s.secondaries.push({ ...same, cached: same?.cached ?? new Map(), link, owner });
      // only one Hoppie station per airport: the master's
      const master = s.owner.callsign ?? `CID ${s.owner.cid}`;
      link.send({ type: 'cmd', id: randomUUID(), action: 'dclAllowed', callsign: '', value: `DCL runs at ${master}` });
      this.changes.next(icao);
      return undefined;
    }
    // a blocked master (observer, old plugin) is closed; its plugin reconnects and joins as co-controller
    if (s.plugin && s.plugin !== link) s.plugin.close?.('replaced by a newer connection');
    if (s.plugin !== link) {
      // a new connection sends its own vSID folder right after hello; a repeated hello (new callsign) keeps it
      s.aircraft = undefined;
      s.pluginVersion = undefined;
      s.vsidProblem = undefined;
      s.dclTemplate = undefined;
      s.dclProblem = undefined;
      this.rules.useLiveConfig(icao);
    }
    s.plugin = link;
    s.owner = owner;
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
    s.aircraft = {
      mtow: msg.aircraft ? mtowTable(msg.aircraft) : undefined,
      rnavTypes: msg.rnavList ? rnavTypes(msg.rnavList) : undefined,
    };
    if (!msg.path) {
      s.vsidProblem = `no vSID folder: ${msg.error || 'not found'}`;
      this.rules.useLiveConfig(icao);
      return;
    }
    const r = airportFromVsidFiles(icao, msg.files);
    s.vsidProblem = r.airport ? undefined : `vSID config not used: ${r.errors.slice(0, 3).join('; ')}`;
    if (s.vsidProblem) this.log.warn(`${icao} ${s.vsidProblem}`);
    this.rules.useLiveConfig(icao, r.airport && { airport: r.airport, raw: r.raw, source: `${msg.path}\\${r.file}` });
  }

  /** Stand from the aircraft position and the apron its stand belongs to. */
  private apronOf(icao: string, f: PluginFlight): Pick<FlightView, 'stand' | 'apron'> {
    const stand = standAt(this.state(icao).stands, f.position);
    const list = this.apronList(icao);
    const rule = apronFor(this.aprons?.get(icao), stand, (i) => list[i].on);
    return { stand, apron: rule && { name: rule.name, frequency: rule.frequency, color: rule.color } };
  }

  /** Every apron rule of the config, by position; staffed when a controller in ES (or this one) is on its frequency. */
  private apronList(icao: string): StateMessage['aprons'] {
    const s = this.state(icao);
    return (this.aprons?.get(icao)?.rules ?? []).map((r, id) => {
      const online = s.online.includes(r.frequency) || s.frequency === r.frequency;
      return { id, name: r.name, frequency: r.frequency, color: r.color, online, on: s.apronOverrides[id] ?? online };
    });
  }

  pluginDisconnected(icao: string, link: PluginLink) {
    const s = this.state(icao);
    const secondary = s.secondaries.findIndex((x) => x.link === link);
    if (secondary >= 0) {
      s.secondaries.splice(secondary, 1);
      this.changes.next(icao);
      return;
    }
    if (s.plugin !== link) return; // a newer connection already took over
    s.plugin = undefined;
    s.owner = undefined;
    // the owner's vSID config leaves with their plugin
    s.aircraft = undefined;
    s.vsidProblem = undefined;
    s.dclTemplate = undefined;
    s.dclProblem = undefined;
    this.rules.useLiveConfig(icao);
    // a co-controller takes over, one that may write first
    const next = s.secondaries.find((x) => !this.linkBlocked(x)) ?? s.secondaries[0];
    if (next) {
      this.log.log(`${icao}: master left, ${next.owner?.callsign ?? next.owner?.cid ?? '?'} takes over`);
      this.pluginConnected(icao, next.link, next.owner);
    }
    this.changes.next(icao);
  }

  /** A message of a connected plugin; without link (tests) it counts as the master's. */
  handlePluginMessage(icao: string, msg: PluginMessage, link?: PluginLink) {
    const s0 = this.state(icao);
    if (link && link !== s0.plugin) {
      // co-controller: only what decides whether they may write is used, the rest waits for a takeover
      const sec = s0.secondaries.find((x) => x.link === link);
      if (!sec || msg.type === 'hoppie' || msg.type === 'result') return;
      sec.cached.set(msg.type, msg);
      const before = this.linkBlocked(sec);
      if (msg.type === 'hello') sec.pluginVersion = msg.version;
      if (msg.type === 'snapshot') sec.readOnly = msg.readOnly ? msg.readOnlyReason || 'read-only' : undefined;
      if (this.linkBlocked(sec) !== before) this.changes.next(icao);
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
        s.readOnly = msg.readOnly ? msg.readOnlyReason || 'read-only' : undefined;
        s.flights = msg.flights;
        s.frequency = msg.frequency ?? '';
        s.online = msg.online ?? [];
        s.datalink = msg.datalink;
        this.expireDcl(icao);
        this.endFinishedRequests(icao);
        for (const cs of s.startupCleared.keys()) if (this.cdm.get(icao, cs)?.request !== 'STUP') s.startupCleared.delete(cs);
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
        s.dclTemplate = dclTemplate(decodePluginFile(msg.content), icao);
        s.dclProblem = s.dclTemplate ? undefined : msg.error || `no DCL line for ${icao} in ${msg.path}`;
        // the first TopSky line of an airport becomes its server text, edited in the admin area from then on
        try {
          if (s.dclTemplate && this.dclTexts?.adopt(icao, s.dclTemplate)) this.log.log(`${icao} DCL text taken from TopSky`);
        } catch (err) {
          this.log.warn(`${icao} could not save the TopSky DCL text: ${(err as Error).message}`);
        }
        this.sendDclAllowed(icao);
        break;
      }
      case 'cdmConfig': {
        const s = this.state(icao);
        s.startupFrequencies = startupFrequencies(decodePluginFile(msg.content), icao);
        s.startupFrequenciesProblem = s.startupFrequencies.length
          ? undefined
          : msg.error || `no <StartupFrequencies> for ${icao} in ${msg.path || 'CDMconfig.xml'}`;
        break;
      }
      case 'vsid':
        this.useVsid(icao, msg);
        break;
      case 'hoppie':
        for (const m of parsePoll(msg.raw)) this.handleHoppie(icao, m);
        break;
      case 'result':
        this.pending.get(msg.id)?.({ ok: msg.ok, error: msg.error });
        this.pending.delete(msg.id);
        return;
    }
    this.changes.next(icao);
  }

  /** Full state for one viewer; with viewerCid, readOnly also says whether this viewer may act. */
  view(icao: string, viewerCid?: string): StateMessage {
    const s = this.state(icao);
    const now = new Date();
    const requests = requestLabels(s.flights);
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
      readOnly: (viewerCid ? this.viewerBlocked(icao, viewerCid) : this.writeBlocked(s)) ?? null,
      settings: this.rules.getSettings(icao),
      toggles: this.rules.toggles(icao),
      squawk: { providers: s.squawkProviders, auto: s.autoSquawk },
      config: { source: this.rules.configSource(icao).kind, detail: this.rules.configSource(icao).detail, problem: s.vsidProblem ?? null },
      autoSid: s.autoSid,
      datalink: s.datalink ?? null,
      dcl: { source: this.dclSource(icao).source, problem: this.dclSource(icao).problem ?? null },
      atis: this.feed?.atis(icao) ?? [],
      stands: { count: s.stands.length, problem: s.standsProblem ?? null, aprons: !!this.aprons?.get(icao) },
      aprons: this.apronList(icao),
      startupFrequencies: { list: s.startupFrequencies, own: s.frequency, problem: s.startupFrequenciesProblem ?? null },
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
          dcl: this.dclView(icao, f),
          request: f.vsidReq && { label: requests.get(f.callsign)!, type: f.vsidReq.type, since: f.vsidReq.since },
          ...this.apronOf(icao, f),
        };
      }),
      allSids: this.rules.allSids(icao),
    };
  }

  /** Executes a UI action; resolves once the plugin confirmed (or failed) every resulting ES call. */
  async handleUiMessage(icao: string, msg: UiMessage): Promise<CommandResult> {
    if (msg.type === 'settings') {
      const { type, autoSquawk, autoSid, aprons, ...patch } = msg;
      const s = this.state(icao);
      if (autoSquawk !== undefined) s.autoSquawk = autoSquawk;
      if (autoSid !== undefined) s.autoSid = autoSid;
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
      case 'vsidRequest':
        return this.broadcastRequest(icao, flight, msg.request);
      case 'assignSquawk': {
        const vfr = flight.planType?.toUpperCase() === 'V';
        const s = this.state(icao);
        if (!vfr && s.squawkProviders.length === 0) return { ok: false, error: 'neither CCAMS nor TopSky is loaded in EuroScope' };
        // asked by hand: no automatic retries on top
        s.squawkRequested.set(msg.callsign, { at: Date.now(), attempts: SQUAWK_MAX_ATTEMPTS });
        return this.send(icao, 'assignSquawk', msg.callsign, vfr ? 'vfr' : 'ifr');
      }
      case 'sendDcl':
        return this.sendDcl(icao, flight, msg);
      case 'rejectDcl':
        return this.rejectDcl(icao, msg.callsign);
      case 'cdm':
        if (!msg.action.startsWith('set') || msg.action === 'setRea') return this.send(icao, 'cdm', msg.callsign, msg.action);
        // only the TOBT can be removed with an empty time
        if (msg.time === undefined || (msg.time === '' && msg.action !== 'setTobt'))
          return { ok: false, error: `${msg.action} needs a time (HHMM)` };
        return this.send(icao, 'cdm', msg.callsign, `${msg.action}:${msg.time}`);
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
    const r = await this.send(icao, 'cdm', flight.callsign, `startupClear:${freq}`);
    if (r.ok) s.startupCleared.set(flight.callsign, Date.now());
    return r;
  }

  /** vSID's own sync: broadcast ".vsid_req_<type>/<unix s>" through the scratchpad, then put the old text back; the same type again keeps its time, like vSID. */
  private async broadcastRequest(icao: string, flight: PluginFlight, request: string): Promise<CommandResult> {
    const same = flight.vsidReq?.type === request.toLowerCase();
    const since = same ? flight.vsidReq!.since : Math.floor(Date.now() / 1000);
    const r = await this.send(icao, 'setScratchpad', flight.callsign, `.vsid_req_${request}/${since}`);
    if (!r.ok) return r;
    return this.send(icao, 'setScratchpad', flight.callsign, flight.scratchpad ?? '');
  }

  /** A clearance request ends with the clearance, a start-up request with the start-up, however they were given (app, DCL, ES). */
  private endFinishedRequests(icao: string) {
    const s = this.state(icao);
    if (!s.plugin || this.writeBlocked(s)) return;
    const done = s.flights.filter(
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

  /**
   * The PDC text for the airport: the admin's text first, else the DCL line of the owner's TopSkyCPDLC.txt.
   * Without either, problem says why and DCL stays off.
   */
  private dclSource(icao: string): {
    source: 'server' | 'topsky' | null;
    template?: string;
    constants?: Record<string, string>;
    startupTexts?: StartupTexts;
    problem?: string;
  } {
    const own = this.dclTexts?.textFor(icao);
    if (own) return { source: 'server', template: own.template, constants: own.constants, startupTexts: own.startupTexts };
    const s = this.state(icao);
    if (s.dclTemplate) return { source: 'topsky', template: s.dclTemplate };
    const topsky = s.dclProblem ?? (s.plugin ? 'TopSkyCPDLC.txt not received yet' : 'plugin not connected');
    return { source: null, problem: `no PDC text for ${icao} in the admin area, and none from TopSky (${topsky})` };
  }

  /** Tells the plugin whether it may run the DCL station; sent even while read-only, the plugin then polls nothing anyway. */
  private sendDclAllowed(icao: string) {
    const plugin = this.state(icao).plugin;
    if (!plugin) return;
    const { template, problem } = this.dclSource(icao);
    plugin.send({ type: 'cmd', id: randomUUID(), action: 'dclAllowed', callsign: '', value: template ? '' : problem! });
  }

  private send(
    icao: string,
    action: PluginAction,
    callsign: string,
    value: string,
    msgType?: PluginCommand['msgType'],
  ): Promise<CommandResult> {
    const s = this.state(icao);
    const { plugin } = s;
    const readOnly = this.writeBlocked(s);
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
      plugin.send({ type: 'cmd', id, action, callsign, value, ...(msgType && { msgType }) });
    });
  }
}
