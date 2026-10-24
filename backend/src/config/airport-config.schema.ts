import { z } from 'zod';

// Schema for the existing plugin's airport config (docs/eddf.json), loaded 1:1.
// SIDs nest three levels: SID base name -> designator letter -> numbered variant.
// Conditions may sit on any level and are inherited downwards (see normalize.ts).

const boolMap = z.record(z.boolean());

// "allow"/"deny" entries are numbered: { "1": "Y150", "2": "NOGRA,VEMUT" }.
const routeFilter = z
  .object({ allow: z.record(z.string()).optional(), deny: z.record(z.string()).optional() })
  .strict();

const rwyList = z.object({ any: z.string().optional(), all: z.string().optional() }).strict();
const rwyFilter = z.object({ allow: rwyList.optional(), deny: rwyList.optional() }).strict();

export const conditionsSchema = z
  .object({
    rwy: z.string().optional(),
    prio: z.number().optional(),
    initial: z.number().optional(),
    wtc: z.string().optional(),
    engineCount: z.number().optional(),
    engineType: z.string().optional(),
    acftType: boolMap.optional(),
    dest: boolMap.optional(),
    equip: boolMap.optional(),
    route: routeFilter.optional(),
    area: z.string().optional(),
    arrAsDep: z.boolean().optional(),
    actArrRwy: rwyFilter.optional(),
    customRule: z.string().optional(),
    lvp: z.number().optional(),
    pilotfiled: z.boolean().optional(),
    timeFrom: z.number().optional(),
    timeTo: z.number().optional(),
  });

// Unknown keys on a level must be the next level down; anything else fails validation.
const designatorSchema = conditionsSchema.catchall(conditionsSchema.strict());
const sidSchema = conditionsSchema.catchall(designatorSchema);

const pointSchema = z.object({ lat: z.string(), lon: z.string() }).strict();
const areaSchema = z
  .object({ active: z.boolean(), arrAsDep: z.boolean().optional() })
  .catchall(pointSchema);

export const airportSchema = z
  .object({
    elevation: z.number(),
    runways: z.string(),
    transAlt: z.number(),
    maxInitialClimb: z.number(),
    customRules: boolMap.default({}),
    intersections: z.record(z.string()).default({}),
    timeMode: z.boolean().default(false),
    timezone: z.string().default('UTC'),
    appSI: z.string().optional(),
    autoHandoff: z.boolean().optional(),
    // climbvia is the only flag among the SIDs; a union would hide the exact path of nested errors
    sids: z.object({ climbvia: z.boolean().optional() }).catchall(sidSchema),
    areas: z.record(areaSchema).default({}),
  })
  .strict();

export const configFileSchema = z.record(z.string().regex(/^[A-Z]{4}$/), airportSchema);

export type Conditions = z.infer<typeof conditionsSchema>;
export type RawAirport = z.infer<typeof airportSchema>;
