import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AirportConfigService, validateAirport } from './airport-config.service';
import { airacAt, ConfigStore, nextAiracs, versionId } from './config-store';

const eddf = JSON.parse(readFileSync(resolve(__dirname, '../../fixtures/eddf.json'), 'utf8')).EDDF;

describe('AIRAC', () => {
  it('knows published cycle dates', () => {
    expect(airacAt(Date.UTC(2025, 0, 23))).toEqual({ ident: '2501', date: '2025-01-23' });
    expect(airacAt(Date.UTC(2026, 0, 21))).toEqual({ ident: '2513', date: '2025-12-25' });
    expect(airacAt(Date.UTC(2026, 9, 25))).toEqual({ ident: '2610', date: '2026-10-01' });
    expect(airacAt(Date.UTC(2020, 11, 31))).toEqual({ ident: '2014', date: '2020-12-31' });
    expect(nextAiracs(Date.UTC(2026, 9, 25), 2)).toEqual([
      { ident: '2611', date: '2026-10-29' },
      { ident: '2612', date: '2026-11-26' },
    ]);
  });

  it('turns a WEF into a file-safe id', () => {
    expect(versionId('2026-11-26T00:00:00Z')).toBe('20261126T0000Z');
    expect(() => versionId('soon')).toThrow();
  });
});

describe('config versions', () => {
  let dir: string;
  let configs: AirportConfigService;
  const now = Date.now();
  const iso = (t: number) => new Date(t).toISOString();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'delivery-cfg-'));
    const store = new ConfigStore(dir);
    store.save('EDDF', { wef: iso(0), updatedBy: 'test', updatedAt: iso(0), comment: '', config: eddf });
    configs = new AirportConfigService(store);
  });

  it('loads the stored version', () => {
    expect(configs.list()).toEqual(['EDDF']);
    expect(configs.get('EDDF').transAlt).toBe(5000);
  });

  it('switches to a future version once its WEF has passed', () => {
    const changed: string[] = [];
    configs.changes.subscribe((icao) => changed.push(icao));
    const wef = now + 60_000;
    configs.store.save('EDDF', { wef: iso(wef), updatedBy: '1', updatedAt: iso(now), comment: '', config: { ...eddf, transAlt: 6000 } });
    configs.reload('EDDF');
    expect(configs.get('EDDF').transAlt).toBe(5000);
    expect(changed).toEqual([]);
    configs.checkActivation(wef + 1);
    expect(changed).toEqual(['EDDF']);
  });

  it('keeps a copy in history when a version is overwritten or deleted', () => {
    const v = { wef: iso(now + 86_400_000), updatedBy: '1', updatedAt: iso(now), comment: '', config: eddf };
    const id = configs.store.save('EDDF', v);
    configs.store.save('EDDF', { ...v, comment: 'fix' });
    configs.store.delete('EDDF', id, '2');
    expect(readdirSync(join(dir, 'EDDF', 'history'))).toHaveLength(2);
    expect(configs.store.versions('EDDF')).toHaveLength(1);
  });

  it('reports validation errors with their path', () => {
    expect(validateAirport('EDDF', eddf)).toEqual([]);
    expect(validateAirport('EDDF', { ...eddf, transAlt: 'high' })[0]).toMatch(/^EDDF\.transAlt: /);
  });
});
