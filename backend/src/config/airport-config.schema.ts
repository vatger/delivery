import { z } from 'zod';

// Schema for vSID airport configs (github.com/Gameagle/vSID, configparser.cpp), loaded 1:1.
// SIDs nest four levels: sids (whole airport) -> SID waypoint/base -> designator -> id.
// Conditions may sit on any level and are inherited downwards (see airport.ts).

const boolMap = z.record(z.boolean());

// "allow"/"deny" entries are numbered: { "1": "Y150", "2": "NOGRA,VEMUT" }.
const routeFilter = z.object({ allow: z.record(z.string()).optional(), deny: z.record(z.string()).optional() }).strict();

const rwyList = z.object({ any: z.string().optional(), all: z.string().optional() }).strict();
const rwyFilter = z.object({ allow: rwyList.optional(), deny: rwyList.optional() }).strict();

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const conditionsSchema = z.object({
  rwy: z.string().optional(),
  prio: z.number().optional(),
  initial: z.number().optional(),
  climbvia: z.boolean().optional(),
  /** route waypoint the SID starts at; "XXX" = any route */
  wpt: z.string().optional(),
  wtc: z.string().optional(),
  engineCount: z.number().optional(),
  engineType: z.string().optional(),
  /** max take-off mass in kg the aircraft type may have */
  mtow: z.number().optional(),
  acftType: boolMap.optional(),
  dest: boolMap.optional(),
  equip: boolMap.optional(),
  route: routeFilter.optional(),
  area: z.string().optional(),
  /** not read by vSID on SID level (only on areas); accepted so such configs load, without effect */
  arrAsDep: z.boolean().optional(),
  actArrRwy: rwyFilter.optional(),
  actDepRwy: rwyFilter.optional(),
  customRule: z.string().optional(),
  lvp: z.union([z.number(), z.boolean()]).optional(),
  pilotfiled: z.boolean().optional(),
  timeFrom: z.number().optional(),
  timeTo: z.number().optional(),
  /** transitions: route waypoint -> designator ("XXX" = none); such a SID is found by these waypoints instead of wpt */
  trans: z.record(z.string()).optional(),
  /** shortcut: accepted but not checked, the plugin sends no wing type (heli/fixed wing); add it if heli SIDs are needed */
  wingType: z.string().optional(),
  allowDiffNumbers: z.boolean().optional(),
  /** vSID display options: the flight list underlines the SID / the climb */
  sidHighlight: z.boolean().optional(),
  clmbHighlight: z.boolean().optional(),
});

// Unknown keys on a level must be the next level down; anything else fails validation.
const idSchema = conditionsSchema.strict();
const designatorSchema = conditionsSchema.catchall(idSchema);
const sidSchema = conditionsSchema.catchall(designatorSchema);

const pointSchema = z.object({ lat: z.string(), lon: z.string() }).strict();
const areaSchema = z.object({ active: z.boolean(), arrAsDep: z.boolean().optional() }).catchall(pointSchema);

export const airportSchema = z
  .object({
    elevation: z.number(),
    runways: z.string(),
    transAlt: z.number(),
    maxInitialClimb: z.number(),
    customRules: boolMap.default({}),
    intersections: z.record(z.string()).default({}),
    /** vSID 0.16: runways that share one request queue, e.g. {"25": ["25L", "25C"]} */
    combinedRwys: z.record(z.array(z.string())).default({}),
    timeMode: z.boolean().default(false),
    timezone: z.string().refine(isTimeZone, 'unknown time zone, use e.g. Europe/Berlin').default('UTC'),
    appSI: z.string().optional(),
    autoHandoff: z.boolean().optional(),
    sids: conditionsSchema.catchall(sidSchema),
    areas: z.record(areaSchema).default({}),
  })
  .strict();

export const configFileSchema = z.record(z.string().regex(/^[A-Z]{4}$/), airportSchema);

export type Conditions = z.infer<typeof conditionsSchema>;
export type RawAirport = z.infer<typeof airportSchema>;
