import { LatLon } from './geo';

/** What the rules need to know about a departure. The plugin delivers most of it from the ES flight plan. */
export interface Flight {
  callsign: string;
  /** VFR plans get no SID at all */
  vfr?: boolean;
  dest: string;
  /** ICAO type, e.g. "A320" */
  acftType: string;
  /** ICAO wake category L/M/H/J */
  wtc: string;
  engineCount: number;
  /** J = jet, T = turboprop, P = piston */
  engineType: string;
  /** vSID's RNAV check passed (shown in the UI) */
  rnav: boolean;
  /** item 10a equipment as vSID derives it, and PBN from the remarks; without them only rnav counts */
  equip?: string;
  pbn?: string;
  /** filed route, may start with "SID/RWY" or "EDDF/RWY" tokens */
  route: string;
  /** SID as ES has it (filed or assigned), e.g. "MARUN7W" */
  filedSid?: string;
  /** max take-off mass in kg of the aircraft type (vSID's ICAO_Aircraft.json); unknown fails mtow rules */
  mtow?: number;
  position?: LatLon;
}

/** Controller-set state of the airport at the moment of evaluation. */
export interface Situation {
  depRwys: string[];
  arrRwys: string[];
  lvp: boolean;
  /** overrides for config customRules */
  customRules?: Record<string, boolean>;
  /** overrides for config areas[].active */
  areas?: Record<string, boolean>;
  now: Date;
  /** full SID names from the sector file (e.g. "MARUN9F") to resolve the number */
  knownSids?: string[];
}

export interface Candidate {
  /** full name if resolvable via knownSids, else base + "?" + designator */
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
  /** false: aircraft equipment does not fit (e.g. RNAV SID for a non-RNAV aircraft); offered, never suggested */
  equipOk: boolean;
  variantId: string;
}

/** A SID of the airport for the manual pick, with every runway it has in the config. */
export interface SidOption extends Pick<Candidate, 'sid' | 'initial' | 'climbVia' | 'sidHighlight' | 'clmbHighlight'> {
  rwys: string[];
}

export interface Rejection {
  variantId: string;
  reasons: string[];
}

export interface Suggestion {
  /** best equipment-compatible candidate */
  best?: Candidate;
  /** all matching variants, equipment-compatible first, then by prio */
  candidates: Candidate[];
  /** non-matching variants of the considered SIDs with the failed checks, for debugging and the UI tooltip */
  rejected: Rejection[];
}
