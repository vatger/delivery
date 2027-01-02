import { Db } from '../db/db';
import { AdminStore } from './admin-store';

describe('AdminStore', () => {
  it('seeds from the env list once, then the list counts', () => {
    const db = new Db();
    const s = new AdminStore(db, '1000001, x,1000002');
    expect(s.list().map((a) => [a.cid, a.addedBy])).toEqual([
      ['1000001', 'env'],
      ['1000002', 'env'],
    ]);
    s.remove('1000002');
    expect(new AdminStore(db, '1000001').has('1000002')).toBe(false);
    expect(new AdminStore(db, '1000001,1000002').has('1000002')).toBe(false); // removed stays removed over a restart
  });

  it('adds, validates and keeps the last admin', () => {
    const s = new AdminStore(new Db(), '1000001');
    s.add('1000002', '1000001');
    expect(() => s.add('1000002', '1000001')).toThrow('already');
    expect(() => s.add('abc', '1000001')).toThrow('numeric');
    s.remove('1000001');
    expect(() => s.remove('1000002')).toThrow('last admin');
  });

  it('remembers names', () => {
    const db = new Db();
    new AdminStore(db, '1000001').seen('1000001', 'Max');
    expect(new AdminStore(db, '').list()[0].name).toBe('Max');
  });
});
