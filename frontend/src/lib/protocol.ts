// Mirror of the backend's /ui protocol (backend/src/gateway/protocol.ts, backend/src/state/airport-state.service.ts).

export interface Candidate {
  sid: string;
  base: string;
  designator: string;
  rwy: string;
  prio: number;
  initial: number;
  climbVia: boolean;
  equipOk: boolean;
  variantId: string;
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
  groundState: string;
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
    deIce?: string;
    ecfmpId?: string;
    /** ATFCM regulation behind the CTOT */
    regulation?: string;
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
  /** reason the plugin refuses writes (e.g. observer), null when writes are allowed */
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
  /** loaded code providers ("ccams", "topsky") and whether new flights get a code automatically */
  squawk: { providers: string[]; auto: boolean };
  /** the best SID is written into ES automatically */
  autoSid: boolean;
  flights: FlightView[];
  allSids: { sid: string; rwys: string[]; initial: number }[];
}

export type UiRequest =
  | { type: 'assign'; callsign: string; sid: string; rwy: string; initial?: number }
  | { type: 'setSquawk'; callsign: string; squawk: string }
  | { type: 'setClearedAlt'; callsign: string; altitude: number }
  | { type: 'setCleared'; callsign: string; cleared: boolean }
  | { type: 'assignSquawk'; callsign: string }
  | { type: 'settings'; lvp?: boolean; autoSquawk?: boolean; autoSid?: boolean; areas?: Record<string, boolean>; customRules?: Record<string, boolean> };

export interface CmdResult {
  type: 'cmdResult';
  id?: string;
  request?: string;
  callsign?: string;
  ok: boolean;
  error?: string;
}
