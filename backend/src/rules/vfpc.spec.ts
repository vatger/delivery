import { checkVfpc, parseVfpc, VfpcFlight } from './vfpc';

// excerpt of the EDGG package Sid.json, with its forbidden_fls numbers and waypoints in airways
const { config } = parseVfpc(`[
  { "icao": "EDDF", "sids": {
    "CINDY": [
      { "direction": "ANY", "max_fl": 230, "destinations": ["EDDM", "EDM"], "airways": ["T104"] },
      { "direction": "ANY", "forbidden_fls": 250, "airways": ["Y161", "ASLEP"] }
    ],
    "MARUN": [{ "direction": "EVEN", "min_fl": 100, "airways": ["Y150"] }],
    "CHA": [{ "direction": "ANY", "max_fl": 90, "navigation": "DFIS" }]
  }},
  { "icao": "EDDS", "sids": {
    "ROTWE": [
      { "direction": "ANY", "engine": "J", "airways": ["N850"] },
      { "direction": "ANY", "max_fl": 200, "engine": "JTP" }
    ],
    "SUL": [{ "suffix": "Y", "direction": "ANY" }]
  }}
]`);

const flight = (o: Partial<VfpcFlight> = {}): VfpcFlight => ({
  dest: 'EGLL',
  route: 'CINDY Y161 ASLEP',
  rfl: 36000,
  engineType: 'J',
  capabilities: 'L',
  ...o,
});
const check = (sid: string, o?: Partial<VfpcFlight>, origin = 'EDDF') => checkVfpc(config, origin, flight(o), sid);

describe('VFPC check', () => {
  it('passes the first variant whose filters fit', () => {
    expect(check('CINDY8S')).toEqual({ sid: 'CINDY', fails: [], reasons: [] });
    expect(check('CINDY8S', { dest: 'EDMA', route: 'CINDY T104 X', rfl: 24000 })?.fails).toEqual(['MAX']);
  });

  it('takes forbidden_fls as a number and airways as whole route tokens', () => {
    expect(check('CINDY8S', { rfl: 25000 })?.fails).toEqual(['FLR']);
    expect(check('CINDY8S', { route: 'CINDY Y1610 X' })?.fails).toEqual(['SID']);
    expect(check('CINDY8S', { route: 'CINDY/N0450F360 ASLEP' })?.fails).toEqual([]);
  });

  it('checks even/odd and minimum level', () => {
    expect(check('MARUN7F', { route: 'MARUN Y150', rfl: 9000 })?.fails).toEqual(['E/O', 'MIN']);
    expect(check('MARUN7F', { route: 'MARUN Y150', rfl: 38000 })?.fails).toEqual([]);
  });

  it('lets an engine mismatch fall through and checks every engine letter', () => {
    expect(checkVfpc(config, 'EDDS', flight({ route: 'ROTWE N850', engineType: 'T', rfl: 18000 }), 'ROTWE3E')?.fails).toEqual([]);
    expect(checkVfpc(config, 'EDDS', flight({ route: 'ROTWE N850', engineType: 'E', rfl: 18000 }), 'ROTWE3E')?.fails).toEqual(['ENG']);
  });

  it('matches a suffix at the end of the designator', () => {
    expect(checkVfpc(config, 'EDDS', flight(), 'SUL2Y')?.fails).toEqual([]);
    expect(checkVfpc(config, 'EDDS', flight(), 'SUL2E')?.fails).toEqual(['SID']);
  });

  it('checks the navigation capability letter', () => {
    expect(check('CHA1F', { rfl: 7000, capabilities: 'L' })?.fails).toEqual(['NAV']);
    expect(check('CHA1F', { rfl: 7000, capabilities: 'S' })?.fails).toEqual([]);
  });

  it('reports a missing or unknown SID, skips VFR and unknown airports', () => {
    expect(check('')?.fails).toEqual(['SID']);
    expect(check('TOBAK1F')?.reasons).toEqual(['TOBAK is not in Sid.json for EDDF']);
    expect(check('CINDY8S', { planType: 'V' })).toBeUndefined();
    expect(check('CINDY8S', {}, 'EDDK')).toBeUndefined();
  });

  it('says why a config cannot be read', () => {
    expect(parseVfpc('[{').error).toMatch(/not valid JSON/);
    expect(parseVfpc('[{"icao":"EDDF","sids":{"X":[{"max_fl":"x"}]}}]').error).toMatch(/0\.sids\.X\.0\.max_fl/);
  });
});
