// Mirror of the backend's /ui protocol (backend/src/gateway/protocol.ts, backend/src/state/airport-state.service.ts).

export interface Candidate {
  sid: string;
  base: string;
  designator: string;
  rwy: string;
  prio: number;
  initial: number;
  climbVia: boolean;
  /** vSID display options: the list underlines the SID / the climb */
  sidHighlight: boolean;
  clmbHighlight: boolean;
  equipOk: boolean;
  variantId: string;
}

export interface SidOption extends Pick<Candidate, 'sid' | 'initial' | 'climbVia' | 'sidHighlight' | 'clmbHighlight'> {
  rwys: string[];
}

export interface Suggestion {
  best?: Candidate;
  candidates: Candidate[];
  rejected: { variantId: string; reasons: string[] }[];
}

export interface FlightView {
  callsign: string;
  planType?: string;
  origin: string;
  dest: string;
  acftType: string;
  wtc: string;
  engineCount: number;
  engineType: string;
  capabilities: string;
  acftInfo: string;
  route: string;
  sid: string;
  rwy: string;
  squawk: string;
  clearedAlt: number;
  rfl: number;
  cleared: boolean;
  /** ES state (ST-UP, PUSH, TAXI, DEPA) or a Ground Radar plugin state (ONFREQ, DE-ICE, LINEUP); "" = none */
  groundState: string;
  /** ES scratchpad = TopSky RMK (OP-TEXT2, List_OP2); missing before plugin 0.18 */
  scratchpad?: string;
  /** code the pilot's transponder shows; missing without radar target */
  transponder?: string;
  /** ES communication type: V voice, R receive voice only, T text only, ? unknown */
  commType?: string;
  /** further flight plan fields for the flight plan dialog (plugin 0.24); enroute/endurance "HHMM" */
  alternate?: string;
  remarks?: string;
  tas?: number;
  enroute?: string;
  endurance?: string;
  /** open vSID request: queue label ("C2"), type and unix seconds it was made */
  request?: { label: string; type: string; since: number };
  /** internal note of the Delivery controllers (not in ES): text, who wrote it, unix ms */
  note?: { text: string; by: string; at: number };
  /** VFPC check of the SID ES has (fails empty = OK); missing for VFR, without Sid.json or airport not in it */
  vfpc?: { sid: string; fails: ('SID' | 'ENG' | 'E/O' | 'MIN' | 'MAX' | 'FLR' | 'NAV')[]; reasons: string[] };
  /** default for "start-up approved" with the clearance; missing once past start-up */
  startup?: { approved: boolean; reason: string };
  /** GRP stand from the aircraft position */
  stand?: string;
  /** destination name from ES's ICAO_Airports.txt */
  destName?: string;
  /** airline of the callsign from ES's ICAO_Airlines.txt */
  airline?: { telephony: string; name: string };
  /** apron frequency the flight is handed to, by its stand */
  apron?: { name: string; frequency: string; color?: string };
  /** datalink clearance (Hoppie DCL) request and its progress */
  dcl?: {
    status: 'RCD' | 'SENT' | 'DONE' | 'VOICE' | 'TIMEOUT';
    /** the pilot's last answer as sent: WILCO, UNABLE, STANDBY, CDA, ... */
    answer?: string;
    atis?: string;
    stand?: string;
    remarks?: string;
    receivedAt: string;
    /** the clearance as sent */
    text?: string;
    /** status RCD: the clearance with ES' current SID/runway, with and without start-up */
    preview?: { startup: string; noStartup: string };
  };
  /** "HHMM" UTC as filed */
  eobt?: string;
  /** times from the CDM plugin, "HHMM" UTC */
  cdm?: {
    asrt?: string;
    tsac?: string;
    tobt?: string;
    tsat?: string;
    ttot?: string;
    ctot?: string;
    /** de-icing selected in CDM: "STND" or the name of the remote pad */
    deIce?: string;
    /** the pilot asked for de-icing on the VDGS */
    deIceRequested?: boolean;
    ecfmpId?: string;
    /** ATFCM regulation behind the CTOT */
    regulation?: string;
    /** CDM network status ("REA", "COMPLY", "FLS-CDM", ...) */
    status?: string;
    /** who set the TOBT: P pilot, A ATC; undefined = nobody reported one, CDM took the EOBT */
    tobtSetBy?: 'P' | 'A';
    /** the TOBT just changed and the CDM server has not caught up: the status is old */
    statusPending?: boolean;
    /** pilot's request from the vIFF VDGS: "STUP" = silent start-up request, "CLR-121.855" = given; also "PUSH", "TAXI" */
    request?: string;
    /** start-up approved here, but the CDM server still shows the request */
    requestUnconfirmed?: boolean;
  };
  position?: { lat: number; lon: number };
  rnav: boolean;
  suggestion: Suggestion;
}

export interface StateMessage {
  type: 'state';
  airport: string;
  airportInfo: { elevation: number; transAlt: number; maxInitialClimb: number; runways: string[] };
  pluginConnected: boolean;
  /** version of the connected plugin (null when none) and the one the backend needs; another version blocks writes */
  plugin: { version: string | null; required: string };
  /** controllers whose plugin is connected; the master's plugin writes to ES for all of them */
  controllers: { cid: string; callsign?: string; master: boolean }[];
  /** reason writes are refused (observer, another controller works the airport …), null when this user may write */
  readOnly: string | null;
  settings: {
    depRwys: string[];
    arrRwys: string[];
    lvp: boolean;
    areas?: Record<string, boolean>;
    customRules?: Record<string, boolean>;
    knownSids?: string[];
  };
  toggles: { areas: Record<string, boolean>; customRules: Record<string, boolean> };
  /** loaded code providers ("ccams", "topsky"); new flights always get a code automatically */
  squawk: { providers: string[] };
  /** where the airport config comes from: the owner's vSID folder (live) or the stored server version */
  config: { source: 'vsid' | 'server'; detail: string; problem: string | null };
  /** Hoppie DCL station run by the plugin; null before plugin 0.10 */
  /** logon: the plugin has a Hoppie logon code (plugin 0.28) */
  /** busy: while DCL is off, the station is online at Hoppie (someone else uses it) */
  datalink: { station: string; enabled: boolean; status: string; logon: boolean; busy: boolean } | null;
  /** where the PDC text comes from (admin area or the TopSky file); source null: DCL cannot be switched on */
  dcl: { source: 'server' | 'topsky' | null; problem: string | null };
  /** GRP stands known (from the plugin), why none, and whether an apron config exists */
  stands: { count: number; problem: string | null; aprons: boolean };
  /** every frequency of the apron config (rules and fallbacks): staffed in ES (online) and effectively on (override or online) */
  aprons: { name: string; frequency: string; color?: string; online: boolean; on: boolean }[];
  /**
   * CDM functions run only in the plugin of the CDM master (vIFF GET /airport): its stations (null while unknown), the
   * connected controller CDM commands go to, and why they cannot run right now (null when they can)
   */
  cdmMaster: { stations: string[] | null; via: string | null; problem: string | null };
  /** the owner's vSID plugin: version (null = none or not recognised) and why the request sync may fail (null = fine) */
  vsid: { version: string | null; problem: string | null };
  /** why the owner's VFPC Sid.json cannot be used (null when fine or there is none) */
  vfpc: { problem: string | null };
  /** start-up frequencies of the CDM plugin (CDMconfig.xml) for silent requests, the controller's own, why there are none */
  startupFrequencies: { list: string[]; own: string; problem: string | null };
  /** ATIS stations from the VATSIM feed, DEP / combined first; kind null = combined ATIS */
  atis: Atis[];
  flights: FlightView[];
  allSids: SidOption[];
}

export interface Atis {
  callsign: string;
  code: string | null;
  kind: 'DEP' | 'ARR' | null;
  /** ATIS text lines as the station sends them */
  text: string[];
}

/** Letter for departures: the DEP ATIS, else the combined one (backend depAtis). */
export function depAtis(list: Atis[] = []): string | undefined {
  return (list.find((a) => a.kind === 'DEP') ?? list.find((a) => a.kind === null))?.code ?? undefined;
}

/** CDM plugin functions the backend knows (backend CDM_ACTIONS). */
export type CdmAction =
  | 'readyTobt'
  | 'asrtRea'
  | 'setRea'
  | 'removeRea'
  | 'setTobt'
  | 'toggleAsrt'
  | 'readyEobt'
  | 'setEobt'
  | 'eobtToTobt'
  | 'addTsac'
  | 'setTsac'
  | 'removeTsac'
  | 'deiceNone'
  | 'deiceStand'
  | 'deiceRemote1'
  | 'deiceRemote2'
  | 'deiceRemote3'
  | 'deiceRemote4'
  | 'deiceRemote5'
  | 'removeCtot'
  | 'disableCtot'
  | 'enableCtot'
  | 'setManualCtot'
  | 'removeManualCtot'
  | 'evSlotToTobt'
  | 'evSlotToCtot'
  | 'addCtoc'
  | 'setCtoc'
  | 'removeCtoc'
  | 'setCdt';

/** Ground Radar plugin broadcast codes the backend accepts (backend GROUND_STATES); NSTS clears the state. */
/** vSID's request menu (0.16) without "RWY Startup" (backend VSID_REQUESTS) */
export const VSID_REQUESTS = ['Clearance', 'Startup', 'Pushback', 'Taxi', 'RWY Departure', 'No Req'] as const;
export type VsidRequest = (typeof VSID_REQUESTS)[number];

export type GroundStateCode = 'NSTS' | 'ONFREQ' | 'DE-ICE' | 'ST-UP' | 'PUSH' | 'TAXI' | 'LINEUP' | 'DEPA';

export type FlightPlanField =
  | 'planType'
  | 'acftInfo'
  | 'tas'
  | 'origin'
  | 'dest'
  | 'alternate'
  | 'rfl'
  | 'eobt'
  | 'route'
  | 'remarks'
  | 'enroute'
  | 'endurance';

export type UiRequest =
  | { type: 'assign'; callsign: string; sid: string; rwy: string; initial?: number }
  | { type: 'setSquawk'; callsign: string; squawk: string }
  | { type: 'setClearedAlt'; callsign: string; altitude: number }
  | { type: 'setCleared'; callsign: string; cleared: boolean; startup?: boolean }
  | { type: 'assignSquawk'; callsign: string }
  | { type: 'setGroundState'; callsign: string; state: GroundStateCode }
  | { type: 'setScratchpad'; callsign: string; text: string }
  /** internal note, only in Delivery (not written to ES); "" removes it */
  | { type: 'setNote'; callsign: string; text: string }
  | { type: 'vsidRequest'; callsign: string; request: VsidRequest }
  | { type: 'sendDcl'; callsign: string; sid: string; rwy: string; startup: boolean; remarks?: string }
  | { type: 'rejectDcl'; callsign: string }
  /** the master plugin's Hoppie DCL station on / off (plugin 0.28) */
  | { type: 'setDcl'; on: boolean }
  /** Hoppie logon code for the master plugin (plugin 0.28), letters and digits */
  | { type: 'setHoppieLogon'; code: string }
  /** one flight plan field (plugin 0.24); the backend checks the format */
  | { type: 'setFlightPlan'; callsign: string; field: FlightPlanField; value: string }
  /** frequency: for a silent VDGS request, one of startupFrequencies; manual: only ST-UP in ES, not through CDM */
  | { type: 'startup'; callsign: string; frequency?: string; manual?: boolean }
  /** runs the CDM plugin's own function; set* take a time HHMM, setTobt with '' removes the TOBT */
  | { type: 'cdm'; callsign: string; action: CdmAction; time?: string }
  | {
      type: 'settings';
      lvp?: boolean;
      areas?: Record<string, boolean>;
      customRules?: Record<string, boolean>;
      /** by apron frequency; null drops the override, the apron then follows ES again */
      aprons?: Record<string, boolean | null>;
    };

export interface CmdResult {
  type: 'cmdResult';
  id?: string;
  request?: string;
  callsign?: string;
  ok: boolean;
  error?: string;
}
