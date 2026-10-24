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
  rnav: boolean;
  /** filed route, may start with "SID/RWY" or "EDDF/RWY" tokens */
  route: string;
  /** SID the pilot filed, if any (e.g. "MARUN7W") */
  filedSid?: string;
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
  /** false: aircraft equipment does not fit (e.g. RNAV SID for a non-RNAV aircraft); offered, never suggested */
  equipOk: boolean;
  variantId: string;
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
