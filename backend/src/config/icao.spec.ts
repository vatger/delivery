import { airlineOf, parseIcaoNames } from './icao';

// as the plugin sends it: one char per byte, Windows-1252 (ü = 0xFC)
const AIRLINES = ';comment\r\nDLH\tLufthansa - Germany\tLUFTHANSA\r\nBAW\tBritish Airways - United Kingdom\tSPEEDBIRD\r\nbroken line\r\n';
const AIRPORTS = 'EDDF\tFrankfurt Rhein-Main\t Germany\r\nEDDM\tMünchen\tGermany\r\nKJFK\tNew York John F. Kennedy Inter\t USA - NY\r\n';

describe('ICAO names', () => {
  const names = parseIcaoNames(AIRLINES, AIRPORTS);

  it('reads airlines and airports, skipping comments and broken lines', () => {
    expect(names.airlines.size).toBe(2);
    expect(names.airports.get('EDDF')).toBe('Frankfurt Rhein-Main, Germany');
    expect(names.airports.get('EDDM')).toBe('München, Germany');
  });

  it('decodes UTF-8 files too', () => {
    const utf8 = Buffer.from('EDDM\tMünchen\tGermany\n', 'utf8').toString('latin1');
    expect(parseIcaoNames('', utf8).airports.get('EDDM')).toBe('München, Germany');
  });

  it('finds the airline of a callsign, not of a registration', () => {
    expect(airlineOf(names, 'DLH8EE')).toEqual({ name: 'Lufthansa - Germany', telephony: 'LUFTHANSA' });
    expect(airlineOf(names, 'DLHAB')).toBeUndefined();
    expect(airlineOf(names, 'XYZ123')).toBeUndefined();
    expect(airlineOf(undefined, 'DLH8EE')).toBeUndefined();
  });
});
