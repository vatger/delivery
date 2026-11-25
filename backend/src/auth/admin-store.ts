import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface AdminEntry {
  name: string;
  addedBy: string;
  addedAt: string;
}

/**
 * Admin CIDs, {DATA_DIR}/admins.json. ADMIN_CIDS from the environment is only a seed: CIDs missing from the file are
 * added at start (addedBy "env"), after that the list on the admin page is what counts.
 */
export class AdminStore {
  private readonly admins: Record<string, AdminEntry>;

  constructor(
    private readonly file = resolve(process.env.DATA_DIR ?? resolve(__dirname, '../../data'), 'admins.json'),
    seed = process.env.ADMIN_CIDS ?? '',
  ) {
    this.admins = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    let changed = false;
    for (const cid of seed.split(',').map((c) => c.trim())) {
      if (/^\d+$/.test(cid) && !this.admins[cid]) {
        this.admins[cid] = { name: '', addedBy: 'env', addedAt: new Date().toISOString() };
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  has(cid: string): boolean {
    return cid in this.admins;
  }

  list() {
    return Object.entries(this.admins).map(([cid, e]) => ({ cid, ...e }));
  }

  add(cid: string, by: string) {
    if (!/^\d{3,9}$/.test(cid)) throw new Error('CID must be numeric');
    if (this.has(cid)) throw new Error(`${cid} is already an admin`);
    this.admins[cid] = { name: '', addedBy: by, addedAt: new Date().toISOString() };
    this.persist();
  }

  remove(cid: string) {
    if (!this.has(cid)) throw new Error(`${cid} is not an admin`);
    if (Object.keys(this.admins).length === 1) throw new Error('the last admin cannot be removed');
    delete this.admins[cid];
    this.persist();
  }

  /** Remembers the name an admin logged in with, for the list. */
  seen(cid: string, name: string) {
    const a = this.admins[cid];
    if (a && a.name !== name) {
      a.name = name;
      this.persist();
    }
  }

  private persist() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.admins, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }
}

let store: AdminStore | undefined;
/** The process-wide list; created on first use so tests can swap it. */
export const adminStore = () => (store ??= new AdminStore());
export const setAdminStore = (s?: AdminStore) => {
  store = s;
};
