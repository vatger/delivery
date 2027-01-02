import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdminStore } from '../auth/admin-store';
import { TokenStore } from '../auth/token-store';
import { ApronConfigService } from '../config/apron-config.service';
import { ConfigStore } from '../config/config-store';
import { DclConfigService } from '../config/dcl-config.service';
import { Db } from './db';

const dir = () => mkdtempSync(join(tmpdir(), 'delivery-db-'));
const v = (comment: string) => ({
  wef: '2026-11-26T00:00:00.000Z',
  updatedBy: '1',
  updatedAt: '2026-11-25T00:00:00.000Z',
  comment,
  config: { a: 1 },
});

describe('Db (SQLite)', () => {
  jest.setTimeout(30_000);

  it('keeps everything over a restart and archives replaced and deleted configs', async () => {
    const d = dir();
    const db = await Db.open(d);
    const store = new ConfigStore(db);
    const id = store.save('EDDF', v('first'));
    store.save('EDDF', v('second'));
    new ApronConfigService(db).save('EDDF', { rules: [] }, '7');
    new TokenStore(db).create('111');
    new AdminStore(db, '1000001');
    await db.flush();
    expect(await db.history('sid', 'EDDF')).toHaveLength(1);
    store.delete('EDDF', id, '2');
    await db.close();

    const again = await Db.open(d);
    expect(new ConfigStore(again).versions('EDDF')).toEqual([]);
    expect(await again.history('sid', 'EDDF')).toHaveLength(2);
    expect(new ApronConfigService(again).meta('EDDF')?.updatedBy).toBe('7');
    expect(again.tokens.has('111')).toBe(true);
    expect(new AdminStore(again, '').has('1000001')).toBe(true);
    await again.close();
  });

  it('tells the caller when a change did not reach the database', async () => {
    const db = await Db.open(dir());
    db.putAdmin('111', { name: '', addedBy: 'env', addedAt: '' });
    await expect(db.saved()).resolves.toBeUndefined();
    await (db as unknown as { prisma: { $executeRawUnsafe(q: string): Promise<unknown> } }).prisma.$executeRawUnsafe('DROP TABLE "Admin"');
    db.deleteAdmin('111');
    await expect(db.saved()).rejects.toThrow('not written to the database');
    db.putToken('222', { hash: 'h', createdAt: '' }); // later changes are still written
    await expect(db.saved()).resolves.toBeUndefined();
    await db.close();
  });

  it('imports the old JSON files once, on the first start with an empty database', async () => {
    const d = dir();
    mkdirSync(join(d, 'configs', 'EDDF'), { recursive: true });
    writeFileSync(join(d, 'configs', 'EDDF', '20261126T0000Z.json'), JSON.stringify(v('old')));
    mkdirSync(join(d, 'apron'));
    writeFileSync(
      join(d, 'apron', 'EDDF.json'),
      JSON.stringify({
        config: { rules: [{ name: 'N', frequency: '121.800', stands: 'A*' }] },
        updatedBy: '3',
        updatedAt: '2026-11-01T00:00:00.000Z',
      }),
    );
    writeFileSync(
      join(d, 'dcl.json'),
      JSON.stringify({ config: { texts: [], constants: {} }, updatedBy: '4', updatedAt: '2026-11-01T00:00:00.000Z' }),
    );
    writeFileSync(join(d, 'tokens.json'), JSON.stringify({ 222: { hash: 'h', createdAt: '2026-11-01T00:00:00.000Z' } }));
    writeFileSync(join(d, 'admins.json'), JSON.stringify({ 333: { name: 'X', addedBy: 'env', addedAt: '2026-11-01T00:00:00.000Z' } }));

    const db = await Db.open(d);
    expect(new ConfigStore(db).versions('EDDF')[0].version.comment).toBe('old');
    expect(new ApronConfigService(db).get('EDDF')?.rules).toHaveLength(1);
    expect(new DclConfigService(db).meta().updatedBy).toBe('4');
    expect(db.tokens.has('222')).toBe(true);
    expect(db.admins.get('333')?.name).toBe('X');
    await db.close();

    // a second start must not import again over what the database now holds
    writeFileSync(join(d, 'admins.json'), JSON.stringify({ 444: { name: '', addedBy: 'env', addedAt: '2026-11-01T00:00:00.000Z' } }));
    const again = await Db.open(d);
    expect(again.admins.has('444')).toBe(false);
    await again.close();
  });
});
