import { z } from 'zod';

// Wire protocol. One JSON object per WebSocket text frame, discriminated by "type".
//
// Plugin -> server:  hello, sids, snapshot, result
// Server -> plugin:  cmd
// UI -> server:      assign, setSquawk, setClearedAlt, setCleared, settings
// Server -> UI:      state, cmdResult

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
  groundState: z.string(),
  /** pilot's EOBT as filed, normally "HHMM" UTC; missing before plugin 0.4 */
  eobt: z.string().optional(),
  /** raw flight strip annotation 0 as written by the CDM plugin; missing before plugin 0.6 */
  cdm: z.string().optional(),
  position: position.optional(),
});

export const pluginMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    airport: z.string(),
    version: z.string(),
    /** loaded plugins that can assign squawks ("ccams", "topsky"); missing before plugin 0.5 */
    squawkProviders: z.array(z.string()).default([]),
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
    /** plugin refuses writes (observer, playback or ".delivery readonly on"); missing before plugin 0.7 */
    readOnly: z.boolean().optional(),
    readOnlyReason: z.string().optional(),
    flights: z.array(pluginFlightSchema),
  }),
  z.object({ type: z.literal('result'), id: z.string(), ok: z.boolean(), error: z.string().optional() }),
]);

export type PluginFlight = z.infer<typeof pluginFlightSchema>;
export type PluginMessage = z.infer<typeof pluginMessageSchema>;

/** setCleared: value "1" sets, "0" revokes. assignSquawk: value "ifr" / "vfr", done by CCAMS or TopSky. */
export type PluginAction = 'setRoute' | 'setSquawk' | 'setClearedAlt' | 'setCleared' | 'assignSquawk';

/** Kept flat with a string value so the plugin can parse it without a JSON library. */
export interface PluginCommand {
  type: 'cmd';
  id: string;
  action: PluginAction;
  callsign: string;
  value: string;
}

export const uiMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('assign'),
    callsign: z.string(),
    sid: z.string(),
    rwy: z.string(),
    initial: z.number().int().positive().optional(),
  }),
  z.object({ type: z.literal('setSquawk'), callsign: z.string(), squawk: z.string().regex(/^[0-7]{4}$/) }),
  z.object({ type: z.literal('setClearedAlt'), callsign: z.string(), altitude: z.number().int().positive() }),
  z.object({ type: z.literal('setCleared'), callsign: z.string(), cleared: z.boolean().default(true) }),
  /** new code from CCAMS / TopSky */
  z.object({ type: z.literal('assignSquawk'), callsign: z.string() }),
  z.object({
    type: z.literal('settings'),
    lvp: z.boolean().optional(),
    autoSquawk: z.boolean().optional(),
    autoSid: z.boolean().optional(),
    areas: z.record(z.boolean()).optional(),
    customRules: z.record(z.boolean()).optional(),
  }),
]);

export type UiMessage = z.infer<typeof uiMessageSchema>;
