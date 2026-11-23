// Datalink departure clearance (DCL) over Hoppie ACARS, modelled on TopSky's DCL (TopSky "Data Link Functions", chapter 1).
// The plugin only carries Hoppie messages; parsing and the RCD -> CLD -> WILCO/CDA sequence live here.

/** One message out of a Hoppie poll answer. */
export interface HoppieMessage {
  from: string;
  type: string;
  packet: string;
}

/**
 * "ok {DLH1 telex {REQUEST ...}} {123 DLH2 cpdlc {/data2/3/1/N/WILCO}}" -> messages.
 * The leading message id is optional; packets never contain braces.
 */
export function parsePoll(raw: string): HoppieMessage[] {
  if (!raw.trim().startsWith('ok')) return [];
  return [...raw.matchAll(/\{(?:\d+\s+)?(\S+)\s+(\S+)\s+\{([^}]*)\}\}/g)].map(([, from, type, packet]) => ({
    from: from.toUpperCase(),
    type: type.toLowerCase(),
    packet: packet.trim(),
  }));
}

export interface DclRequest {
  callsign: string;
  origin: string;
  dest: string;
  acftType?: string;
  stand?: string;
  /** ATIS letter the pilot has */
  atis?: string;
  remarks?: string;
  /** ARINC 623 request (or classic ending in "@@@"): replies go as telex, readback is a CDA telex. Otherwise CPDLC + WILCO. */
  telex: boolean;
}

/** Departure clearance request in the classic Hoppie format or as ARINC 623 RCD. */
export function parseDclRequest(packet: string): DclRequest | undefined {
  const text = packet.toUpperCase();
  const classic =
    /^REQUEST PREDEP CLEARANCE\s+(\S+)\s+(\S+)\s+TO\s+([A-Z]{4})\s+AT\s+([A-Z]{4})(?:\s+STAND\s+(\S+))?(?:\s+ATIS\s+([A-Z]))?\s*([\s\S]*)$/.exec(
      text.trim(),
    );
  if (classic) {
    const [, callsign, acftType, dest, origin, stand, atis, rest] = classic;
    const telex = rest.trim().endsWith('@@@');
    const remarks = rest
      .replace(/@@@\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    return { callsign, acftType, dest, origin, stand, atis, remarks: remarks || undefined, telex };
  }
  // RCD 000 / ABC123-EFHK-GATE 22-ESSA / ATIS P / -TYP/A320 / -RMK/HELLO
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (!/^RCD\b/.test(lines[0] ?? '')) return undefined;
  const route = /^([A-Z0-9]+)-([A-Z]{4})-(?:(?:GATE|STAND)\s*([^-]*))?-([A-Z]{4})$/.exec(lines[1] ?? '');
  if (!route) return undefined;
  const field = (re: RegExp) => lines.map((l) => re.exec(l)?.[1]).find(Boolean);
  return {
    callsign: route[1],
    origin: route[2],
    stand: route[3]?.trim() || undefined,
    dest: route[4],
    atis: field(/^ATIS\s+([A-Z])$/),
    acftType: field(/^-TYP\/(\S+)/),
    remarks: field(/^-RMK\/(.+)/),
    telex: true,
  };
}

export interface CpdlcPacket {
  /** message id */
  min: number;
  /** id of the message this answers */
  mrn?: number;
  /** response attribute: WU, AN, R, NE, Y, N */
  ra: string;
  text: string;
}

/** "/data2/<min>/<mrn>/<ra>/<text>" */
export function parseCpdlc(packet: string): CpdlcPacket | undefined {
  const m = /^\/data2\/(\d+)\/(\d*)\/([A-Z]*)\/([\s\S]*)$/i.exec(packet.trim());
  if (!m) return undefined;
  return { min: Number(m[1]), mrn: m[2] ? Number(m[2]) : undefined, ra: m[3].toUpperCase(), text: m[4].trim().toUpperCase() };
}

/**
 * The clearance text for airport from TopSkyCPDLC.txt lines "DCL:<ICAO>,<ICAO>:<type>:<text>"; the first line
 * listing the airport wins. shortcut: the type (SID) is not looked at, read it once a package has several per airport.
 */
export function dclTemplate(content: string, airport: string): string | undefined {
  for (const line of content.split(/\r?\n/)) {
    const m = /^DCL:([^:]*):[^:]*:(.*)$/i.exec(line.trim());
    if (
      m &&
      m[1]
        .toUpperCase()
        .split(',')
        .map((a) => a.trim())
        .includes(airport)
    )
      return m[2].trim();
  }
  return undefined;
}

export interface ClearanceData {
  dest: string;
  rwy: string;
  sid: string;
  squawk: string;
  /** own primary frequency, e.g. "121.900" */
  frequency: string;
  /** apron frequency of the stand, if its apron is staffed */
  nextFrequency?: string;
  atis?: string;
  startup: boolean;
  remarks?: string;
}

/** Placeholders filled from the flight (TopSky names), with what they become; shown in the admin editor. */
export const DCL_FIELDS: Record<string, string> = {
  ades: 'destination, e.g. EDDM',
  drwy: 'departure runway',
  sid: 'SID',
  assr: 'assigned squawk',
  freq_own: 'own primary frequency',
  freq_next: 'apron frequency of the stand, empty without a staffed apron',
  atis: '"ATIS K", empty without ATIS',
  startup_own: 'the start-up text of the PDC text, by default "START-UP APPROVED" or "REPORT READY ON <freq_own>"',
  startup_next: '"START-UP APPROVED" or "REPORT READY ON" the apron frequency (own one without a staffed apron)',
  rmk: 'remarks typed in the clearance dialog',
};

/**
 * Body of the clearance (without header), as it is shown to the controller. constants are the admin's own
 * placeholders; anything else we do not fill stays empty.
 */
export function clearanceText(
  template: string,
  d: ClearanceData,
  constants: Record<string, string> = {},
  startupTexts: StartupTexts = {},
): string {
  const fields: Record<string, string> = {
    ...constants,
    ades: d.dest,
    drwy: d.rwy,
    sid: d.sid,
    assr: d.squawk,
    freq_own: d.frequency,
    freq_next: d.nextFrequency ?? '',
    atis: d.atis ? `ATIS ${d.atis}` : '',
    rmk: d.remarks ?? '',
  };
  const fill = (text: string) =>
    text
      .replace(/<([a-z_/]+)>/gi, (_, k: string) => fields[k] ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  const own = d.startup ? startupTexts.startup : startupTexts.noStartup;
  fields.startup_own = fill(own || (d.startup ? 'START-UP APPROVED' : 'REPORT READY ON <freq_own>'));
  fields.startup_next = d.startup ? 'START-UP APPROVED' : `REPORT READY ON ${d.nextFrequency || d.frequency}`;
  // PDC texts are always sent in capitals, whatever the admin typed
  return fill((!d.startup && startupTexts.textNoStartup) || template).toUpperCase();
}

/** The admin's wording for <startup_own>, and the text without start-up; empty or missing means the default. */
export interface StartupTexts {
  /** whole PDC text when start-up is not approved; missing means the one text for both */
  textNoStartup?: string;
  startup?: string;
  noStartup?: string;
}

/** "1314 260215": UTC time and date as used in the CLD/FSM headers. */
function stamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(now.getUTCHours())}${p(now.getUTCMinutes())} ${p(now.getUTCFullYear() % 100)}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}`;
}

/** Telex lines are CRLF separated; CPDLC uplinks show a line break as one space (TopSky: <cr/lf>). */
function join(lines: string[], telex: boolean): string {
  return lines.join(telex ? '\r\n' : ' ');
}

/** Header format of the EDGG TopSky setup: CPDLC_CLD_Header / CPDLC_FSM_Header. */
export function cldMessage(airport: string, callsign: string, number: number, body: string, telex: boolean, now: Date): string {
  return join([`CLD ${stamp(now)} ${airport} PDC ${String(number % 1000).padStart(3, '0')} ${callsign}`, body], telex);
}

export function fsmMessage(airport: string, callsign: string, lines: string[], telex: boolean, now: Date): string {
  return join([`FSM ${stamp(now)} ${airport} ${callsign}`, ...lines], telex);
}

export const FSM = {
  received: ['RCD RECEIVED', 'REQUEST BEING PROCESSED', 'STANDBY'],
  noFlightPlan: ['RCD REJECTED', 'FLIGHT PLAN NOT HELD', 'REVERT TO VOICE PROCEDURES'],
  voice: ['RCD REJECTED', 'REVERT TO VOICE PROCEDURES'],
  requestTimeout: ['RCD REJECTED', 'REVERT TO VOICE PROCEDURES'],
  confirmed: ['CDA RECEIVED', 'CLEARANCE CONFIRMED'],
  cancelled: ['CLEARANCE CANCELLED', 'REVERT TO VOICE PROCEDURES'],
};
