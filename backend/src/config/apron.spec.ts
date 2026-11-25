import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apronFor, parseStands, standAt } from './apron';
import { ApronConfigService, validateApron } from './apron-config.service';

const STANDS = `// A1
STAND:EDDF:A1:N050.02.56.972:E008.34.14.956:30
USE:A
STAND:EDDF:V107:N050.02.11.000:E008.32.40.000:40
STAND:EDDM:A1:N048.21.00.000:E011.47.00.000:30
STAND:EDDF:BROKEN:somewhere:E008.34.14.956:30
STAND:EDDF:A54
COORD:N050.02.49.909:E008.33.51.247
COORD:N050.02.52.404:E008.33.49.795
COORD:N050.02.52.149:E008.33.48.747
COORD:N050.02.49.649:E008.33.50.176
HEADING:337:10
STAND:EDDM:X1
COORD:N048.21.00.000:E011.47.00.000`;

const config = {
  rules: [
    { name: 'Apron North', frequency: '121.855', stands: 'A*, B1-B20' },
    { name: 'Apron South', frequency: '121.705', stands: 'V*' },
  ],
};

describe('apron', () => {
  it('parses the stands of one airport and skips broken lines', () => {
    const stands = parseStands(STANDS, 'EDDF');
    expect(stands.map((s) => s.name)).toEqual(['A1', 'V107', 'A54']);
    expect(stands[0]).toMatchObject({ radius: 30 });
    expect(stands[2]).toMatchObject({ polygon: expect.arrayContaining([]) });
  });

  it('parses polygon stands with decimal coordinates (EDDM)', () => {
    const eddm = `STAND:EDDM:103
COORD:48.356429130116716:11.781248495497964
COORD:48.35571455294632:11.781360212583627
COORD:48.35569300205695:11.781074982056134
COORD:48.35640679712926:11.780958379911397
COORD:48.356429130116716:11.781248495497964
CALLSIGN:BAW
USE:A
MANUAL
BLOCKS:103A,103B`;
    const stands = parseStands(eddm, 'EDDM');
    expect(stands.map((s) => s.name)).toEqual(['103']);
    expect(standAt(stands, { lat: 48.35606, lon: 11.78116 })).toBe('103');
    expect(standAt(stands, { lat: 48.3565, lon: 11.7815 })).toBeUndefined();
  });

  it('finds the stand whose radius contains the aircraft', () => {
    const stands = parseStands(STANDS, 'EDDF');
    const a1 = (stands[0] as { pos: { lat: number; lon: number } }).pos;
    expect(standAt(stands, a1)).toBe('A1');
    expect(standAt(stands, { lat: a1.lat + 0.0002, lon: a1.lon })).toBe('A1'); // ~22 m north
    expect(standAt(stands, { lat: a1.lat + 0.0004, lon: a1.lon })).toBeUndefined(); // ~44 m
    expect(standAt(stands, undefined)).toBeUndefined();
    expect(standAt(stands, { lat: 50 + 2 / 60 + 51 / 3600, lon: 8 + 33 / 60 + 50 / 3600 })).toBe('A54'); // inside the polygon
  });

  it('matches stands by prefix, range and name; first rule wins', () => {
    expect(apronFor(config, 'A26')?.name).toBe('Apron North');
    expect(apronFor(config, 'B12')?.name).toBe('Apron North');
    expect(apronFor(config, 'B21')).toBeUndefined();
    expect(apronFor(config, 'v107')?.frequency).toBe('121.705');
    expect(apronFor(undefined, 'A1')).toBeUndefined();
  });

  it('falls back to the first apron while the stand apron is not staffed, else none', () => {
    expect(apronFor(config, 'V107', (i) => i === 1)?.name).toBe('Apron South');
    expect(apronFor(config, 'V107', (i) => i === 0)?.name).toBe('Apron North');
    expect(apronFor(config, 'V107', () => false)).toBeUndefined();
    expect(apronFor(config, 'B21', () => true)).toBeUndefined();
  });

  it('validates and stores the config, keeping the old file in history', () => {
    expect(validateApron(config)).toEqual([]);
    expect(validateApron({ rules: [{ name: 'X', frequency: '121.8', stands: 'A*' }] })[0]).toMatch(/^rules\.0\.frequency/);
    expect(validateApron({ rules: [{ name: 'X', frequency: '121.800', stands: 'A*', color: '#12abEF' }] })).toEqual([]);
    expect(validateApron({ rules: [{ name: 'X', frequency: '121.800', stands: 'A*', color: 'red' }] })[0]).toMatch(/^rules\.0\.color/);
    const dir = mkdtempSync(join(tmpdir(), 'delivery-apron-'));
    const store = new ApronConfigService(dir);
    store.save('EDDF', config, '1');
    store.save('EDDF', { rules: [] }, '2');
    expect(new ApronConfigService(dir).get('EDDF')).toEqual({ rules: [] });
    expect(new ApronConfigService(dir).meta('EDDF')?.updatedBy).toBe('2');
  });
});
