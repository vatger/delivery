import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadAirports } from './airport-config.service';

const raw = JSON.parse(readFileSync(resolve(__dirname, '../../fixtures/eddf.json'), 'utf8'));

describe('airport config', () => {
  const eddf = loadAirports(raw).get('EDDF')!;

  it('loads eddf.json', () => {
    expect(eddf.maxInitialClimb).toBe(7000);
    expect(eddf.variants.every((v) => v.cond.climbvia)).toBe(true);
    expect(eddf.runways).toEqual(['25C', '25L', '07C', '07R', '18']);
    expect([...new Set(eddf.variants.map((v) => v.wpt))]).toEqual([
      'ANEKI',
      'CINDY',
      'ERTES',
      'MARUN',
      'OBOKA',
      'SOBRA',
      'SULUS',
      'TOBAK',
      'ULKIG',
      'FKS',
    ]);
    expect(Object.keys(eddf.areas)).toEqual(['west18', 'east25', 'south', 'gat18']);
    expect(eddf.areas.east25.polygon).toHaveLength(10);
  });

  it('reads vSID 0.16 combinedRwys', () => {
    expect(eddf.combinedRwys).toEqual([]);
    const combined = loadAirports({ EDDF: { ...raw.EDDF, combinedRwys: { '25': ['25L', '25c'] } } }).get('EDDF')!;
    expect(combined.combinedRwys).toEqual([['25L', '25C']]);
  });

  it('merges conditions SID < designator < variant', () => {
    const f1 = eddf.variants.find((v) => v.id === 'ANEKI F 1')!;
    expect(f1.cond).toMatchObject({ rwy: '25C,25L', prio: 20, initial: 5000 }); // initial from designator F
    const d1 = eddf.variants.find((v) => v.id === 'ANEKI D 1')!;
    expect(d1.cond.initial).toBe(4000); // initial from SID level
    const fksB = eddf.variants.find((v) => v.id === 'FKS B 1')!;
    expect(fksB.cond).toMatchObject({ prio: 99, equip: { 'NON-RNAV': true } }); // prio and equip from SID level
    const marunN = eddf.variants.find((v) => v.id === 'MARUN N 1')!;
    expect(marunN.cond).toMatchObject({ wtc: 'HJ', engineCount: 34, timeFrom: 22, timeTo: 7, prio: 2 });
  });

  it('keeps config order', () => {
    const ids = eddf.variants.map((v) => v.id);
    expect(ids.indexOf('MARUN F 1')).toBeLessThan(ids.indexOf('MARUN F 2'));
  });

  it('rejects unknown condition fields', () => {
    const bad = structuredClone(raw);
    bad.EDDF.sids.ANEKI.F['1'].rwyy = '25C';
    expect(() => loadAirports(bad)).toThrow(/rwyy/);
  });

  it('rejects malformed values', () => {
    const bad = structuredClone(raw);
    bad.EDDF.sids.ANEKI.F['1'].prio = 'high';
    expect(() => loadAirports(bad)).toThrow(/sids\.ANEKI\.F\.1\.prio/);
  });
});
