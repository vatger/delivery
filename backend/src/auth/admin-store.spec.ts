import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdminStore } from './admin-store';

const file = () => join(mkdtempSync(join(tmpdir(), 'admins-')), 'admins.json');

describe('AdminStore', () => {
  it('seeds from the env list once, then the file counts', () => {
    const f = file();
    const s = new AdminStore(f, '1000001, x,1000002');
    expect(s.list().map((a) => [a.cid, a.addedBy])).toEqual([
      ['1000001', 'env'],
      ['1000002', 'env'],
    ]);
    s.remove('1000002');
    expect(new AdminStore(f, '1000001').has('1000002')).toBe(false);
    expect(new AdminStore(f, '1000001,1000002').has('1000002')).toBe(true); // a changed seed adds, never removes
  });

  it('adds, validates and keeps the last admin', () => {
    const s = new AdminStore(file(), '1000001');
    s.add('1000002', '1000001');
    expect(() => s.add('1000002', '1000001')).toThrow('already');
    expect(() => s.add('abc', '1000001')).toThrow('numeric');
    s.remove('1000001');
    expect(() => s.remove('1000002')).toThrow('last admin');
  });

  it('remembers names', () => {
    const f = file();
    new AdminStore(f, '1000001').seen('1000001', 'Max');
    expect(new AdminStore(f, '').list()[0].name).toBe('Max');
  });
});
