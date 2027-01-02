import { z } from 'zod';

// Wire protocol. One JSON object per WebSocket text frame, discriminated by "type".

const position = z.object({ lat: z.number(), lon: z.number() });

export const pluginFlightSchema = z.object({
  callsign: z.string(),
  /** ES plan type: "I" or "V"; missing (plugin < 0.3) counts as IFR */
  planType: z.string().optional(),
  origin: z.string(),
  dest: z.string(),
  /** ICAO type, e.g. "A320" */
  acftType: z.string(),
  /** L/M/H/J, "?" if unknown */
  wtc: z.string(),
  engineCount: z.number(),
  /** P/T/J/E, "?" if unknown */
  engineType: z.string(),
  /** ES capability letter (FAA suffix) */
  capabilities: z.string(),
  /** raw aircraft info, for ICAO plans e.g. "A320/M-SDE2E3FGHIJ1RWXY/LB1" */
  acftInfo: z.string(),
  route: z.string(),
  /** SID and runway as ES currently has them */
  sid: z.string(),
  rwy: z.string(),
  squawk: z.string(),
  clearedAlt: z.number(),
  rfl: z.number(),
  cleared: z.boolean(),
  /** ES state (ST-UP, PUSH, TAXI, DEPA, TXIN, PARK) or a Ground Radar plugin state (ONFREQ, DE-ICE, LINEUP, plugin 0.9); "" = none */
  groundState: z.string(),
  /** pilot's EOBT as filed, normally "HHMM" UTC; missing before plugin 0.4 */
  eobt: z
    .string()
    .optional()
    .transform((v) => (v && /^\d{1,3}$/.test(v.trim()) ? v.trim().padStart(4, '0') : v)), // pilots file "945" for 0945
  /** raw flight strip annotation 0 as written by the CDM plugin; missing before plugin 0.6 */
  cdm: z.string().optional(),
  position: position.optional(),
  /** PBN codes from the remarks ("PBN/A1B1C1D1" -> "A1B1C1D1"), "" if none; missing before plugin 0.13 */
  pbn: z.string().optional(),
  /** ES scratchpad = TopSky OP-TEXT2 (tag item List_OP2, "RMK"); missing before plugin 0.18 */
  scratchpad: z.string().optional(),
  /** code the pilot's transponder shows; missing without radar target and before plugin 0.20 */
  transponder: z.string().optional(),
  /** open vSID request as broadcast by vSID: type ("clearance", "rwy startup", ...) and unix seconds; plugin 0.21 */
  vsidReq: z.object({ type: z.string(), since: z.number() }).optional(),
  /** ES communication type: V voice, R receive voice only, T text only, ? unknown; plugin 0.22 */
  commType: z.string().optional(),
  /** further flight plan fields for the flight plan dialog (plugin 0.24); enroute/endurance as "HHMM" */
  alternate: z.string().optional(),
  remarks: z.string().optional(),
  tas: z.number().optional(),
  enroute: z.string().optional(),
  endurance: z.string().optional(),
});

/** Flight plan fields the flight plan dialog may write (CFlightPlanData setters), with the format each needs. */
export const FLIGHT_PLAN_FIELDS = {
  planType: { re: /^[IV]$/, hint: 'I or V' },
  acftInfo: { re: /^[\x21-\x7E]{1,60}$/, hint: 'e.g. A320/M-SDE2E3FGHIJ1RWXY/LB1, no spaces' },
  tas: { re: /^\d{1,4}$/, hint: 'knots' },
  origin: { re: /^[A-Z0-9]{4}$/, hint: 'ICAO' },
  dest: { re: /^[A-Z0-9]{4}$/, hint: 'ICAO' },
  alternate: { re: /^([A-Z0-9]{4})?$/, hint: 'ICAO or empty' },
  rfl: { re: /^\d{1,5}$/, hint: 'feet, e.g. 35000' },
  eobt: { re: /^([01]\d|2[0-3])[0-5]\d$/, hint: 'HHMM' },
  route: { re: /^[\x20-\x7E]{0,1000}$/, hint: 'letters, digits and punctuation' },
  remarks: { re: /^[\x20-\x7E]{0,1000}$/, hint: 'letters, digits and punctuation' },
  enroute: { re: /^\d\d[0-5]\d$/, hint: 'HHMM' },
  endurance: { re: /^\d\d[0-5]\d$/, hint: 'HHMM' },
} as const;
export type FlightPlanField = keyof typeof FLIGHT_PLAN_FIELDS;

/** The plugin version this backend speaks to; keep equal to VERSION in plugin/DeliveryPlugin.cpp (checked by a test). */
export const PLUGIN_VERSION = '0.32';

/** Local paths reach every UI client; the Windows user folder would show the controller's (often real) name (#64). */
export const hideUserDir = (s: string) => s.replace(/[a-z]:[\\/]users[\\/][^\\/]+/gi, '%USERPROFILE%');
const localPath = z.string().transform(hideUserDir);

export const pluginMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    airport: z.string().regex(/^[A-Za-z]{4}$/, 'not an ICAO code'),
    version: z.string().max(20),
    /** loaded plugins that can assign squawks ("ccams", "topsky"); missing before plugin 0.5 */
    squawkProviders: z.array(z.string()).default([]),
    /** controller's ES callsign, e.g. "EDDF_DEL", checked against the VATSIM feed; missing before plugin 0.12 */
    callsign: z.string().max(20).optional(),
  }),
  z.object({
    type: z.literal('sids'),
    airport: z.string(),
    sids: z.array(z.object({ name: z.string(), rwy: z.string() })),
  }),
  z.object({
    type: z.literal('snapshot'),
    airport: z.string(),
    runways: z.object({ dep: z.array(z.string()), arr: z.array(z.string()) }),
    /** plugin refuses writes (observer, playback or ".vdel readonly on"); missing before plugin 0.7 */
    readOnly: z.boolean().optional(),
    readOnlyReason: z.string().optional(),
    /** controller's primary frequency, e.g. "121.900"; "" when none (plugin 0.10) */
    frequency: z.string().optional(),
    /** primary frequencies of all controllers ES sees (plugin 0.19), to tell which aprons are staffed */
    online: z.array(z.string()).optional(),
    /** Hoppie DCL station as run by the plugin (plugin 0.10); logon: the plugin has a Hoppie logon code (0.28) */
    datalink: z
      .object({
        station: z.string(),
        enabled: z.boolean(),
        status: z.string(),
        logon: z.boolean().default(false),
        /** while DCL is off: the station is online at Hoppie, someone else uses it */
        busy: z.boolean().default(false),
      })
      .optional(),
    flights: z.array(pluginFlightSchema),
  }),
  z.object({ type: z.literal('result'), id: z.string(), ok: z.boolean(), error: z.string().optional() }),
  /** raw answer of a Hoppie poll that contained messages (plugin 0.10) */
  z.object({ type: z.literal('hoppie'), raw: z.string() }),
  /**
   * The controller's local vSID airport configs (plugin 0.13), sent after hello. File contents are the raw bytes
   * with every non-ASCII byte escaped as \u00XX (JStr), so they decode via latin1 -> utf8. aircraft is vSID's
   * ICAO_Aircraft.json (MTOW per type), "" if not found.
   */
  /**
   * The STAND lines for this airport from GRP's GRpluginStands.txt (plugin 0.14), sent after hello; content "" and
   * error set when the file was not found.
   */
  z.object({ type: z.literal('stands'), path: localPath, content: z.string(), error: localPath.default('') }),
  /** The "DCL:" lines of the TopSkyCPDLC.txt next to the loaded TopSky.dll (plugin 0.23), sent after hello. */
  z.object({ type: z.literal('dcl'), path: localPath, content: z.string(), error: localPath.default('') }),
  /** The CDMconfig.xml next to the loaded CDM.dll (plugin 0.25): its <StartupFrequencies> for silent start-up requests. */
  z.object({
    type: z.literal('cdmConfig'),
    path: localPath,
    content: z.string(),
    error: localPath.default(''),
    /** the CDM plugin's own version, e.g. "2.32b" (plugin 0.27); "" when not loaded or not recognised */
    version: z.string().max(20).default(''),
  }),
  /**
   * ES's ICAO_Airlines.txt and ICAO_Airports.txt from the package folder ICAO (plugin 0.26), sent after hello: names for
   * the callsign (radiotelephony) and the destination. Missing files are "" with error set.
   */
  z.object({
    type: z.literal('icao'),
    path: localPath,
    airlines: z.string().max(5_000_000),
    airports: z.string().max(5_000_000),
    error: localPath.default(''),
  }),
  /** VFPC's Sid.json (plugin 0.29): Plugins\VFPC next to vDEL, else next to a loaded VFPC.dll; path "" with error if none */
  z.object({ type: z.literal('vfpc'), path: localPath, content: z.string().max(5_000_000), error: localPath.default('') }),
  z.object({
    type: z.literal('vsid'),
    path: localPath,
    files: z.array(z.object({ name: z.string(), content: z.string() })),
    aircraft: z.string().default(''),
    /** vSID's RNAV_List.json, "" if not found */
    rnavList: z.string().default(''),
    /** why no folder was found, "" when path is set */
    error: localPath.default(''),
    /** the vSID plugin in ES (plugin 0.27): loaded, its version ("" = not recognised), loaded before vDEL */
    loaded: z.boolean().default(false),
    version: z.string().max(20).default(''),
    loadedFirst: z.boolean().default(false),
  }),
]);

export type PluginFlight = z.infer<typeof pluginFlightSchema>;
export type PluginMessage = z.infer<typeof pluginMessageSchema>;

/**
 * setCleared: value "1" sets, "0" revokes. assignSquawk: value "ifr" / "vfr", done by CCAMS or TopSky.
 * setGroundState: value is a Ground Radar plugin broadcast code, e.g. "ST-UP" (plugin 0.9).
 * setScratchpad: value is the new scratchpad text (TopSky RMK / List_OP2, plugin 0.18).
 * hoppieSend: value is the Hoppie packet for callsign, msgType "telex" or "cpdlc" (plugin 0.10).
 * cdm: value is a CDM plugin function, "setTobt:HHMM" with the time (plugin 0.11). The CDM plugin gives no
 * feedback; "ok" means the function was started, not that CDM accepted it.
 * dclAllowed: value "" allows DCL for the airport, otherwise it is the reason why not (plugin 0.23); the plugin
 * switches DCL off and refuses ".vdel dcl on". Sent without waiting for a result.
 * dcl: value "on" / "off", the DCL switch of the web UI (plugin 0.28). hoppieLogon: value is the Hoppie logon code the
 * plugin stores like ".vdel hoppie" (0.28); a secret, never logged.
 */
export type PluginAction =
  | 'setRoute'
  | 'setSquawk'
  | 'setClearedAlt'
  | 'setCleared'
  | 'assignSquawk'
  | 'setGroundState'
  | 'setScratchpad'
  | 'hoppieSend'
  | 'cdm'
  | 'dclAllowed'
  | 'dcl'
  | 'hoppieLogon'
  | 'setFlightPlan';

/** Kept flat with a string value so the plugin can parse it without a JSON library. */
export interface PluginCommand {
  type: 'cmd';
  id: string;
  action: PluginAction;
  callsign: string;
  value: string;
  msgType?: 'telex' | 'cpdlc';
}

export const CDM_ACTIONS = [
  'readyTobt',
  'asrtRea',
  'setRea',
  'removeRea',
  'setTobt',
  'toggleAsrt',
  'readyEobt',
  'setEobt',
  'eobtToTobt',
  'addTsac',
  'setTsac',
  'removeTsac',
  'deiceNone',
  'deiceStand',
  'deiceRemote1',
  'deiceRemote2',
  'deiceRemote3',
  'deiceRemote4',
  'deiceRemote5',
  'removeCtot',
  'disableCtot',
  'enableCtot',
  'setManualCtot',
  'removeManualCtot',
  'evSlotToTobt',
  'evSlotToCtot',
  'addCtoc',
  'setCtoc',
  'removeCtoc',
  'setCdt',
] as const;

/** Ground states a departure can be set to by hand (plugin GROUND_STATE_CODES). */
export const GROUND_STATES = ['NSTS', 'ONFREQ', 'DE-ICE', 'ST-UP', 'PUSH', 'TAXI', 'LINEUP', 'DEPA'] as const;

/** vSID's request menu entries (0.16) without "RWY Startup"; vSID drops runway requests without a runway in the flight plan. */
export const VSID_REQUESTS = ['Clearance', 'Startup', 'Pushback', 'Taxi', 'RWY Departure', 'No Req'] as const;

/** cleared altitude / initial climb in feet, the range the UI accepts (1000 ft – FL600) */
const altitude = z.number().int().min(1000).max(60000);

/** everything a browser sends ends up in the audit log, so every text has a limit */
const callsign = z.string().max(20);

export const uiMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('assign'),
    callsign,
    sid: z.string().max(20),
    rwy: z.string().max(5),
    initial: altitude.optional(),
  }),
  z.object({ type: z.literal('setSquawk'), callsign, squawk: z.string().regex(/^[0-7]{4}$/) }),
  z.object({ type: z.literal('setClearedAlt'), callsign, altitude }),
  /** startup: with the clearance, also approve start-up (ground state ST-UP) */
  z.object({ type: z.literal('setCleared'), callsign, cleared: z.boolean().default(true), startup: z.boolean().optional() }),
  /** start-up approved (ground state ST-UP) for a flight that already has its clearance */
  z.object({
    type: z.literal('startup'),
    callsign,
    /** for a silent VDGS request: the frequency the pilot gets, one of the CDMconfig.xml start-up frequencies */
    frequency: z.string().max(10).optional(),
    /** only ST-UP in ES, not through the CDM plugin (override) */
    manual: z.boolean().optional(),
  }),
  /** any ground state by hand, as a Ground Radar plugin broadcast code; NSTS clears it */
  z.object({ type: z.literal('setGroundState'), callsign, state: z.enum(GROUND_STATES) }),
  /** internal note of the Delivery controllers: stays in vDEL, never written to ES; "" removes it */
  z.object({
    type: z.literal('setNote'),
    callsign,
    text: z
      .string()
      .max(200)
      .refine((t) => ![...t].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127), 'no control characters'),
  }),
  /** scratchpad / TopSky RMK; printable ASCII only, ES stores ANSI */
  z.object({
    type: z.literal('setScratchpad'),
    callsign,
    text: z
      .string()
      .max(100)
      .regex(/^[\x20-\x7E]*$/),
  }),
  /** vSID request (vSID's request menu); "No Req" ends it */
  z.object({ type: z.literal('vsidRequest'), callsign, request: z.enum(VSID_REQUESTS) }),
  /** new code from CCAMS / TopSky */
  z.object({ type: z.literal('assignSquawk'), callsign }),
  /** answers a DCL request; sid/rwy as just assigned, ES may not report them yet */
  z.object({
    type: z.literal('sendDcl'),
    callsign,
    sid: z.string().max(20),
    rwy: z.string().max(5),
    startup: z.boolean(),
    remarks: z.string().max(100).optional(),
  }),
  /** DCL request answered with "revert to voice" */
  z.object({ type: z.literal('rejectDcl'), callsign }),
  /** the master plugin's Hoppie DCL station on / off (plugin 0.28) */
  z.object({ type: z.literal('setDcl'), on: z.boolean() }),
  /** Hoppie logon code for the master plugin (plugin 0.28); passed on, never stored or logged */
  z.object({ type: z.literal('setHoppieLogon'), code: z.string().regex(/^[A-Za-z0-9]{4,32}$/) }),
  /** one flight plan field from the flight plan dialog (plugin 0.24), format per FLIGHT_PLAN_FIELDS */
  z.object({
    type: z.literal('setFlightPlan'),
    callsign,
    field: z.enum(Object.keys(FLIGHT_PLAN_FIELDS) as [FlightPlanField, ...FlightPlanField[]]),
    value: z.string().max(1000),
  }),
  /**
   * CDM plugin functions (plugin CDM_FUNCTIONS). The set* actions take a time HHMM; setTobt with an empty time
   * removes the TOBT. readyTobt = "TOBT now". The actions after setTobt need plugin 0.15.
   */
  z.object({
    type: z.literal('cdm'),
    callsign,
    action: z.enum(CDM_ACTIONS),
    time: z
      .string()
      .regex(/^(([01]\d|2[0-3])[0-5]\d)?$/)
      .optional(),
  }),
  z.object({
    type: z.literal('settings'),
    lvp: z.boolean().optional(),
    areas: z.record(z.string().max(100), z.boolean()).optional(),
    customRules: z.record(z.string().max(100), z.boolean()).optional(),
    /** apron on/off by frequency; null drops the override, the apron then follows ES again */
    aprons: z.record(z.string().regex(/^1[1-3]\d\.\d{3}$/), z.boolean().nullable()).optional(),
  }),
]);

export type UiMessage = z.infer<typeof uiMessageSchema>;
