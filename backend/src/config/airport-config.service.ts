import { Injectable, NotFoundException } from '@nestjs/common';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { configFileSchema } from './airport-config.schema';
import { Airport, normalizeAirport } from './airport';

/** Parses and normalizes a config file of the form { ICAO: {...} }. Throws with the zod issues on invalid input. */
export function loadAirports(json: unknown): Map<string, Airport> {
  const parsed = configFileSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`invalid airport config:\n${issues}`);
  }
  return new Map(Object.entries(parsed.data).map(([icao, raw]) => [icao, normalizeAirport(icao, raw)]));
}

export function loadAirportsFromFile(path: string): Map<string, Airport> {
  return loadAirports(JSON.parse(readFileSync(path, 'utf8')));
}

@Injectable()
export class AirportConfigService {
  private readonly airports: Map<string, Airport>;

  constructor() {
    // Config files live next to the project for now; later per-airport configs get their own store.
    const files = (process.env.AIRPORT_CONFIGS ?? resolve(__dirname, '../../../docs/eddf.json')).split(';');
    this.airports = new Map(files.flatMap((f) => [...loadAirportsFromFile(f)]));
  }

  get(icao: string): Airport {
    const airport = this.airports.get(icao.toUpperCase());
    if (!airport) throw new NotFoundException(`no config for ${icao}`);
    return airport;
  }

  list(): string[] {
    return [...this.airports.keys()];
  }
}
