// Loads every vSID airport config in a folder and prints per airport whether it loads and how many SID variants it has.
// npx ts-node -T scripts/check-vsid-configs.ts "<package>/Plugins/vSID/vSID Airportconfig"
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAirports, validateAirport } from '../src/config/airport-config.service';

const dir = process.argv[2];
let failed = 0;
for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
  const json = JSON.parse(readFileSync(join(dir, f), 'utf8').replace(/^﻿/, '')) as Record<string, unknown>;
  for (const [icao, config] of Object.entries(json)) {
    const errors = validateAirport(icao, config);
    if (errors.length) {
      failed++;
      console.log(`${f} ${icao}: ${errors.length} errors\n  ${errors.slice(0, 5).join('\n  ')}`);
    } else console.log(`${f} ${icao}: ok, ${loadAirports({ [icao]: config }).get(icao)!.variants.length} variants`);
  }
}
process.exit(failed ? 1 : 0);
