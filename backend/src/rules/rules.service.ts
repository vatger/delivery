import { Injectable } from '@nestjs/common';
import { AirportConfigService } from '../config/airport-config.service';
import { allSids, suggest } from './engine';
import { Flight, Situation, Suggestion } from './types';

export type AirportSettings = Omit<Situation, 'now'>;

/** Holds the controller-set airport state (runways, LVP, areas, custom rules) and evaluates flights against it. */
@Injectable()
export class RulesService {
  private readonly settings = new Map<string, AirportSettings>();

  constructor(private readonly config: AirportConfigService) {}

  getSettings(icao: string): AirportSettings {
    return this.settings.get(icao) ?? { depRwys: [], arrRwys: [], lvp: false };
  }

  updateSettings(icao: string, patch: Partial<AirportSettings>): AirportSettings {
    const next = { ...this.getSettings(icao), ...patch };
    this.settings.set(icao, next);
    return next;
  }

  suggest(icao: string, flight: Flight, now = new Date()): Suggestion {
    return suggest(this.config.get(icao), flight, { ...this.getSettings(icao), now });
  }

  airportInfo(icao: string) {
    const { elevation, transAlt, maxInitialClimb, runways } = this.config.get(icao);
    return { elevation, transAlt, maxInitialClimb, runways };
  }

  /** Areas and custom rules with config defaults and controller overrides applied, for the UI switches. */
  toggles(icao: string): { areas: Record<string, boolean>; customRules: Record<string, boolean> } {
    const airport = this.config.get(icao);
    const s = this.getSettings(icao);
    const areas = Object.fromEntries(Object.values(airport.areas).map((a) => [a.name, s.areas?.[a.name] ?? a.active]));
    return { areas, customRules: { ...airport.customRules, ...s.customRules } };
  }

  allSids(icao: string) {
    return allSids(this.config.get(icao), this.getSettings(icao).knownSids);
  }
}
