import { Injectable, Optional } from '@nestjs/common';
import { Db } from '../db/db';

/**
 * Admin CIDs. ADMIN_CIDS from the environment only fills an empty list (addedBy "env"), after that the list on the
 * admin page is what counts: a removed admin must not come back with the next restart.
 */
@Injectable()
export class AdminStore {
  constructor(
    private readonly db: Db,
    @Optional() seed = process.env.ADMIN_CIDS ?? '',
  ) {
    const cids = this.db.admins.size ? [] : seed.split(',').map((c) => c.trim());
    for (const cid of cids) if (/^\d+$/.test(cid)) this.db.putAdmin(cid, { name: '', addedBy: 'env', addedAt: new Date().toISOString() });
    setAdminStore(this);
  }

  has(cid: string): boolean {
    return this.db.admins.has(cid);
  }

  list() {
    return [...this.db.admins].map(([cid, e]) => ({ cid, ...e }));
  }

  add(cid: string, by: string) {
    if (!/^\d{3,9}$/.test(cid)) throw new Error('CID must be numeric');
    if (this.has(cid)) throw new Error(`${cid} is already an admin`);
    this.db.putAdmin(cid, { name: '', addedBy: by, addedAt: new Date().toISOString() });
  }

  remove(cid: string) {
    if (!this.has(cid)) throw new Error(`${cid} is not an admin`);
    if (this.db.admins.size === 1) throw new Error('the last admin cannot be removed');
    this.db.deleteAdmin(cid);
  }

  /** Remembers the name an admin logged in with, for the list. */
  seen(cid: string, name: string) {
    const a = this.db.admins.get(cid);
    if (a && a.name !== name) this.db.putAdmin(cid, { ...a, name });
  }
}

let store: AdminStore | undefined;
/** The process-wide list for the module-level isAdmin(); set when the store is created. */
export const adminStore = () => {
  if (!store) throw new Error('admin store not created yet');
  return store;
};
/** Whether cid is on the list; false before the store exists. */
export const isListedAdmin = (cid: string) => store?.has(cid) ?? false;
export const setAdminStore = (s?: AdminStore) => {
  store = s;
};
