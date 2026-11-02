import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import { AirportConfigService, LiveConfig } from '../config/airport-config.service';
import { allSids, suggest } from './engine';
import { Flight, Situation, Suggestion } from './types';

export type AirportSettings = Omit<Situation, 'now'>;

/** Holds the controller-set airport state (runways, LVP, areas, custom rules) and evaluates flights against it. */
@Injectable()
export class RulesService {
  private readonly settings = new Map<string, AirportSettings>();
  /** emits the ICAO code when another config version became active */
  readonly changes = new Subject<string>();

  constructor(private readonly config: AirportConfigService) {
    config.changes.subscribe((icao) => {
      this.dropUnknownToggles(icao);
      this.changes.next(icao);
    });
  }

  /** A new config version may rename or drop areas and custom rules; overrides for those are forgotten. */
  private dropUnknownToggles(icao: string) {
    const s = this.settings.get(icao);
    if (!s || !this.config.has(icao)) return;
    const airport = this.config.get(icao);
    const keep = (o: Record<string, boolean> | undefined, known: object) =>
      o && Object.fromEntries(Object.entries(o).filter(([k]) => k in known));
    this.settings.set(icao, { ...s, areas: keep(s.areas, airport.areas), customRules: keep(s.customRules, airport.customRules) });
  }

  /** The owner's vSID config while their plugin is connected; undefined returns to the stored versions. */
  useLiveConfig(icao: string, live?: LiveConfig) {
    this.config.setLive(icao, live);
  }

  /** Whether SID rules exist for the airport (a plugin may serve one without any config). */
  hasConfig(icao: string): boolean {
    return this.config.has(icao);
  }

  configSource(icao: string) {
    return this.config.source(icao);
  }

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
