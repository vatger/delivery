import { Logger } from '@nestjs/common';
import { depAtis, VatsimFeedService } from '../auth/vatsim-feed.service';
import { decodePluginFile } from '../config/airport-config.service';
import { DclConfigService } from '../config/dcl-config.service';
import { PluginAction, PluginFlight, UiMessage } from '../gateway/protocol';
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
import { canStartUp, needsSquawk } from './flight';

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

export interface CommandResult {
  ok: boolean;
  error?: string;
}

/** What the desk needs from the airport it runs for. */
export interface DclHost {
  readonly icao: string;
  pluginConnected(): boolean;
  flights(): PluginFlight[];
  /** controller's primary frequency, "" if none */
  frequency(): string;
  /** apron frequency of the flight's stand, if its apron is staffed */
  nextFrequency(f: PluginFlight): string | undefined;
  send(action: PluginAction, callsign: string, value: string, msgType: 'telex' | 'cpdlc'): Promise<CommandResult>;
  setCleared(callsign: string): Promise<CommandResult>;
  giveStartup(f: PluginFlight): Promise<CommandResult>;
  changed(): void;
  /** audit log entry for a message from the pilot */
  audit?(callsign: string, action: string, value: string): void;
}

/** like TopSky: a request without clearance, or a clearance without readback, falls back to voice */
const DCL_REQUEST_TIMEOUT_MS = 10 * 60_000;
const DCL_READBACK_TIMEOUT_MS = 5 * 60_000;

/** Datalink clearances of one airport: requests, the RCD -> CLD -> WILCO/CDA sequence and the PDC text in use. */
export class DclDesk {
  private readonly log = new Logger('DclDesk');
  private readonly entries = new Map<string, DclEntry>();
  /** last CPDLC message id and running clearance number sent from this station */
  private msgId = 0;
  private number = 0;
  /** clearance text from the owner's TopSkyCPDLC.txt, or why there is none */
  private topsky?: string;
  private topskyProblem?: string;
  /** the line still waits to become the airport's server text (adoptTopsky) */
  private adoptable = false;

  constructor(
    private readonly host: DclHost,
    private readonly texts?: DclConfigService,
    private readonly feed?: VatsimFeedService,
  ) {}

  /** The owner's TopSky file left with their plugin (or a new plugin sends its own). */
  forgetTopsky() {
    this.topsky = undefined;
    this.topskyProblem = undefined;
    this.adoptable = false;
  }

  /** The "DCL:" lines of the owner's TopSkyCPDLC.txt. */
  topskyFile(msg: { path: string; content: string; error: string }) {
    const { icao } = this.host;
    this.topsky = dclTemplate(decodePluginFile(msg.content), icao);
    this.topskyProblem = this.topsky ? undefined : msg.error || `no DCL line for ${icao} in ${msg.path}`;
    this.adoptable = !!this.topsky;
  }

  /**
   * The first TopSky line of an airport becomes its server text, edited in the admin area from then on. It is stored for
   * good, so the caller makes sure that the plugin may write: an observer's file must not get there.
   */
  adoptTopsky() {
    if (!this.adoptable) return;
    this.adoptable = false;
    const { icao } = this.host;
    try {
      if (this.topsky && this.texts?.adopt(icao, this.topsky)) this.log.log(`${icao} DCL text taken from TopSky`);
    } catch (err) {
      this.log.warn(`${icao} could not save the TopSky DCL text: ${(err as Error).message}`);
    }
  }

  /**
   * The PDC text for the airport: the admin's text first, else the DCL line of the owner's TopSkyCPDLC.txt.
   * Without either, problem says why and DCL stays off.
   */
  source(): {
    source: 'server' | 'topsky' | null;
    template?: string;
    constants?: Record<string, string>;
    startupTexts?: StartupTexts;
    problem?: string;
  } {
    const { icao } = this.host;
    const own = this.texts?.textFor(icao);
    if (own) return { source: 'server', template: own.template, constants: own.constants, startupTexts: own.startupTexts };
    if (this.topsky) return { source: 'topsky', template: this.topsky };
    const topsky = this.topskyProblem ?? (this.host.pluginConnected() ? 'TopSkyCPDLC.txt not received yet' : 'plugin not connected');
    return { source: null, problem: `no PDC text for ${icao} in the admin area, and none from TopSky (${topsky})` };
  }

  /** Raw answer of a Hoppie poll of the master's plugin. */
  poll(raw: string) {
    for (const m of parsePoll(raw)) this.handle(m);
  }

  /**
   * One message to an aircraft over Hoppie, in the form its request used: telex, or a CPDLC uplink with
   * response attribute ra (WU = WILCO/UNABLE expected, NE = no answer). min is the CPDLC message id to use.
   */
  private uplink(callsign: string, text: string, telex: boolean, ra: 'WU' | 'NE', min?: number): Promise<CommandResult> {
    if (telex) return this.host.send('hoppieSend', callsign, text, 'telex');
    return this.host.send('hoppieSend', callsign, `/data2/${min ?? ++this.msgId}//${ra}/${text}`, 'cpdlc');
  }

  private fsm(callsign: string, lines: string[], telex: boolean) {
    return this.uplink(callsign, fsmMessage(this.host.icao, callsign, lines, telex, new Date()), telex, 'NE');
  }

  private handle(m: HoppieMessage) {
    this.host.audit?.(m.from, `pilot ${m.type}`, m.packet.slice(0, 2000));
    const entry = this.entries.get(m.from);
    if (m.type === 'telex') {
      const request = parseDclRequest(m.packet);
      if (request) return this.request(m.from, request);
      if (entry?.status === 'SENT' && /^CDA\b/i.test(m.packet)) return this.answered(m.from, 'CDA');
    } else if (m.type === 'cpdlc') {
      const p = parseCpdlc(m.packet);
      if (!p || entry?.status !== 'SENT' || p.mrn !== entry.min) return;
      this.answered(m.from, p.text);
    }
  }

  private request(callsign: string, request: DclRequest) {
    if (!this.host.flights().some((f) => f.callsign === callsign)) {
      this.fsm(callsign, FSM.noFlightPlan, request.telex);
      return;
    }
    // the plugin should not even be online then; a request that still comes in is sent to voice right away
    if (!this.source().template) {
      this.fsm(callsign, FSM.voice, request.telex);
      return;
    }
    this.entries.set(callsign, { status: 'RCD', request, receivedAt: Date.now() });
    this.fsm(callsign, FSM.received, request.telex);
  }

  /**
   * The pilot's answer to the clearance, kept as sent. WILCO/CDA confirm it: ES clearance flag and, if given,
   * start-up. UNABLE sends the pilot to voice; STANDBY waits again; anything else is only shown.
   */
  private async answered(callsign: string, answer: string) {
    const { icao } = this.host;
    const e = this.entries.get(callsign)!;
    e.answer = answer;
    this.host.changed();
    if (answer.startsWith('STANDBY')) e.sentAt = Date.now(); // the readback timeout starts again
    if (answer.startsWith('UNABLE')) {
      e.status = 'VOICE';
      // the request was accepted and a clearance sent, so not "RCD REJECTED": the clearance is cancelled
      this.fsm(callsign, FSM.cancelled, e.request.telex);
    }
    if (!/^(WILCO|CDA)\b/.test(answer)) return;
    e.status = 'DONE';
    this.fsm(callsign, FSM.confirmed, e.request.telex);
    const r = await this.host.setCleared(callsign);
    const flight = this.host.flights().find((f) => f.callsign === callsign);
    if (r.ok && e.startup && flight && canStartUp(flight.groundState)) {
      const st = await this.host.giveStartup(flight);
      if (!st.ok) this.log.warn(`${icao} DCL ${callsign} confirmed, but the start-up failed: ${st.error}`);
    }
    if (!r.ok) this.log.warn(`${icao} DCL ${callsign} confirmed, but setting the clearance flag failed: ${r.error}`);
  }

  /** Runs with every snapshot: falls back to voice after the timeouts, forgets flights that left the list. */
  expire() {
    const flights = this.host.flights();
    const now = Date.now();
    for (const [callsign, e] of this.entries) {
      if (!flights.some((f) => f.callsign === callsign)) {
        this.entries.delete(callsign);
        continue;
      }
      const lines =
        e.status === 'RCD' && now - e.receivedAt > DCL_REQUEST_TIMEOUT_MS
          ? FSM.requestTimeout
          : e.status === 'SENT' && now - (e.sentAt ?? 0) > DCL_READBACK_TIMEOUT_MS
            ? FSM.cancelled
            : undefined;
      if (!lines) continue;
      e.status = 'TIMEOUT';
      this.fsm(callsign, lines, e.request.telex);
    }
  }

  /** The clearance carries the current DEP ATIS; the pilot's letter only when no ATIS is online. */
  private atis(e: DclEntry): string | undefined {
    return depAtis(this.feed?.atis(this.host.icao) ?? []) ?? e.request.atis;
  }

  view(f: PluginFlight): DclView | undefined {
    const e = this.entries.get(f.callsign);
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
    const { template, constants, startupTexts } = this.source();
    const frequency = this.host.frequency();
    if (e.status === 'RCD' && template && f.sid && f.rwy && !needsSquawk(f.squawk) && frequency) {
      const data = {
        dest: f.dest,
        rwy: f.rwy,
        sid: f.sid,
        squawk: f.squawk,
        frequency,
        nextFrequency: this.host.nextFrequency(f),
        atis: this.atis(e),
      };
      view.preview = {
        startup: clearanceText(template, { ...data, startup: true }, constants, startupTexts),
        noStartup: clearanceText(template, { ...data, startup: false }, constants, startupTexts),
      };
    }
    return view;
  }

  async send(flight: PluginFlight, msg: Extract<UiMessage, { type: 'sendDcl' }>): Promise<CommandResult> {
    const e = this.entries.get(flight.callsign);
    if (e?.status !== 'RCD') return { ok: false, error: 'no open DCL request' };
    if (needsSquawk(flight.squawk)) return { ok: false, error: 'no squawk assigned yet' };
    const frequency = this.host.frequency();
    if (!frequency) return { ok: false, error: 'no primary frequency set in EuroScope' };
    const source = this.source();
    if (!source.template) return { ok: false, error: `DCL not available: ${source.problem}` };
    const body = clearanceText(
      source.template,
      {
        dest: flight.dest,
        rwy: msg.rwy,
        sid: msg.sid,
        squawk: flight.squawk,
        frequency,
        nextFrequency: this.host.nextFrequency(flight),
        atis: this.atis(e),
        startup: msg.startup,
        remarks: msg.remarks,
      },
      source.constants,
      source.startupTexts,
    );
    const telex = e.request.telex;
    const min = ++this.msgId;
    // marked SENT before the uplink so an early readback finds it
    Object.assign(e, { status: 'SENT', sentAt: Date.now(), min, startup: msg.startup, text: body });
    const r = await this.uplink(
      flight.callsign,
      cldMessage(this.host.icao, flight.callsign, ++this.number, body, telex, new Date()),
      telex,
      'WU',
      min,
    );
    if (!r.ok) Object.assign(e, { status: 'RCD', sentAt: undefined, min: undefined, text: undefined });
    this.host.changed();
    return r;
  }

  async reject(callsign: string): Promise<CommandResult> {
    const e = this.entries.get(callsign);
    if (e?.status !== 'RCD') return { ok: false, error: 'no open DCL request' };
    const r = await this.fsm(callsign, FSM.voice, e.request.telex);
    if (r.ok) e.status = 'VOICE';
    this.host.changed();
    return r;
  }
}
