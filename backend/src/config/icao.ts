/**
 * ES's ICAO_Airlines.txt and ICAO_Airports.txt (package folder ICAO\), tab separated:
 * "DLH<TAB>Lufthansa - Germany<TAB>LUFTHANSA" and "EDDF<TAB>Frankfurt Rhein-Main<TAB>Germany". ";" starts a comment.
 */
export interface IcaoNames {
  airlines: Map<string, { name: string; telephony: string }>;
  airports: Map<string, string>;
}

/** The plugin sends every byte as one char (\u00XX); the files are Windows-1252, some packs ship UTF-8. */
export function decodeIcaoFile(content: string): string {
  const bytes = Buffer.from(content, 'latin1');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function rows(content: string, code: RegExp): string[][] {
  return decodeIcaoFile(content)
    .split(/\r?\n/)
    .map((l) => l.split('\t').map((x) => x.trim()))
    .filter((p) => code.test(p[0]) && p[1]);
}

export function parseIcaoNames(airlines: string, airports: string): IcaoNames {
  return {
    airlines: new Map(rows(airlines, /^[A-Z0-9]{3}$/).map((p) => [p[0], { name: p[1], telephony: p[2] ?? '' }])),
    airports: new Map(rows(airports, /^[A-Z0-9]{4}$/).map((p) => [p[0], p[2] ? `${p[1]}, ${p[2]}` : p[1]])),
  };
}

/** The airline of an ICAO callsign (three letters and a flight number), undefined for registrations like DEABC. */
export function airlineOf(names: IcaoNames | undefined, callsign: string) {
  const m = /^([A-Z]{3})\d/.exec(callsign.toUpperCase());
  return m ? names?.airlines.get(m[1]) : undefined;
}
