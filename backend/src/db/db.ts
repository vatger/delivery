import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { InternalServerErrorException, Logger } from '@nestjs/common';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { PrismaClient } from './generated/client';

export interface ConfigRow {
  kind: string;
  icao: string;
  wef: string;
  /** JSON text */
  config: string;
  comment: string;
  updatedBy: string;
  updatedAt: string;
}
export interface AdminRow {
  name: string;
  addedBy: string;
  addedAt: string;
}
export interface TokenRow {
  hash: string;
  createdAt: string;
}

const key = (r: { kind: string; icao: string; wef: string }) => `${r.kind}|${r.icao}|${r.wef}`;

/**
 * The SQLite database (Prisma) behind one in-memory copy. Reads are synchronous from the copy, so the services
 * keep their synchronous API; every change updates the copy and is written to the database in order, in the
 * background (flush() waits for it). Without a client (tests) it is a plain in-memory store.
 * ponytail: a crash between the change and its write loses that one change; the copy is the only reader, so it
 * never disagrees with the database otherwise. Make the services async if that ever matters.
 */
export class Db {
  private readonly log = new Logger('Db');
  readonly configs = new Map<string, ConfigRow>();
  readonly admins = new Map<string, AdminRow>();
  readonly tokens = new Map<string, TokenRow>();
  private queue: Promise<unknown> = Promise.resolve();
  private last: Promise<unknown> = this.queue;

  constructor(private readonly prisma?: PrismaClient) {}

  /**
   * Opens {dir}/delivery.db: applies the schema migrations, loads everything, and imports the old JSON files
   * (configs/, apron/, dcl.json, tokens.json) on the first start with an empty database.
   */
  static async open(dir: string): Promise<Db> {
    const file = join(dir, 'delivery.db');
    // the migration SQL ships with the backend; the CLI is the only thing that knows how to track what ran
    const root = resolve(__dirname, '../..');
    // node + the CLI's entry file: node_modules/.bin/prisma is a shell script that Windows cannot spawn
    execFileSync(process.execPath, [join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: `file:${file}` },
      stdio: 'pipe',
    });
    const db = new Db(new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${file}` }) }));
    await db.load();
    if (db.configs.size + db.admins.size + db.tokens.size === 0) await db.importLegacy(dir);
    return db;
  }

  private async load() {
    const p = this.prisma!;
    for (const r of await p.config.findMany()) this.configs.set(key(r), r);
    for (const { cid, ...r } of await p.admin.findMany()) this.admins.set(cid, r);
    for (const { cid, ...r } of await p.token.findMany()) this.tokens.set(cid, r);
  }

  /** Waits until everything changed so far is written. */
  flush() {
    return this.queue;
  }

  async close() {
    await this.flush();
    await this.prisma?.$disconnect();
  }

  private write(op: (p: PrismaClient) => Promise<unknown>) {
    if (!this.prisma) return;
    this.last = this.queue.then(() => op(this.prisma!));
    this.queue = this.last.catch((e) => this.log.error(`database write failed: ${(e as Error).message}`));
  }

  /** Call right after a change, before any await: resolves once it is in the database, else throws what the user must know. */
  async saved() {
    try {
      await this.last;
    } catch {
      throw new InternalServerErrorException('not written to the database: the change applies now but is lost with the next restart');
    }
  }

  // --- configs: sid (icao, wef), apron (icao, wef ""), pdc (icao "", wef "")
  configsOf(kind: string, icao?: string): ConfigRow[] {
    return [...this.configs.values()].filter((r) => r.kind === kind && (icao === undefined || r.icao === icao));
  }

  /** Stores the row; the row it replaces goes to the history. */
  putConfig(row: ConfigRow, by: string) {
    const old = this.configs.get(key(row));
    this.configs.set(key(row), row);
    const { kind, icao, wef } = row;
    this.write(async (p) => {
      if (old) await p.configHistory.create({ data: { ...old, archivedBy: by, archivedAt: new Date().toISOString() } });
      await p.config.upsert({ where: { kind_icao_wef: { kind, icao, wef } }, create: row, update: row });
    });
  }

  deleteConfig(kind: string, icao: string, wef: string, by: string) {
    const old = this.configs.get(key({ kind, icao, wef }));
    if (!old) return;
    this.configs.delete(key(old));
    this.write(async (p) => {
      await p.configHistory.create({ data: { ...old, archivedBy: by, archivedAt: new Date().toISOString() } });
      await p.config.delete({ where: { kind_icao_wef: { kind, icao, wef } } });
    });
  }

  history(kind: string, icao: string) {
    return this.prisma!.configHistory.findMany({ where: { kind, icao } });
  }

  // --- admins
  putAdmin(cid: string, row: AdminRow) {
    this.admins.set(cid, row);
    this.write((p) => p.admin.upsert({ where: { cid }, create: { cid, ...row }, update: row }));
  }

  deleteAdmin(cid: string) {
    this.admins.delete(cid);
    this.write((p) => p.admin.delete({ where: { cid } }));
  }

  // --- tokens
  putToken(cid: string, row: TokenRow) {
    this.tokens.set(cid, row);
    this.write((p) => p.token.upsert({ where: { cid }, create: { cid, ...row }, update: row }));
  }

  deleteToken(cid: string) {
    if (!this.tokens.delete(cid)) return;
    this.write((p) => p.token.delete({ where: { cid } }));
  }

  /** The JSON layout of before the database: configs/{ICAO}/*.json, apron/{ICAO}.json, dcl.json, tokens.json, admins.json. */
  private async importLegacy(dir: string) {
    const json = (...p: string[]) => JSON.parse(readFileSync(join(dir, ...p), 'utf8'));
    const files = (d: string, re: RegExp) => (existsSync(join(dir, d)) ? readdirSync(join(dir, d)).filter((f) => re.test(f)) : []);
    let n = 0;
    const cfg = (
      kind: string,
      icao: string,
      wef: string,
      v: { config: unknown; comment?: string; updatedBy: string; updatedAt: string },
    ) => {
      this.putConfig(
        { kind, icao, wef, config: JSON.stringify(v.config), comment: v.comment ?? '', updatedBy: v.updatedBy, updatedAt: v.updatedAt },
        'import',
      );
      n++;
    };
    if (existsSync(join(dir, 'configs')))
      for (const icao of readdirSync(join(dir, 'configs'), { withFileTypes: true }).filter((e) => e.isDirectory()))
        for (const f of files(join('configs', icao.name), /\.json$/)) {
          const v = json('configs', icao.name, f);
          cfg('sid', icao.name, v.wef, v);
        }
    for (const f of files('apron', /^[A-Z]{4}\.json$/)) cfg('apron', f.slice(0, 4), '', json('apron', f));
    if (existsSync(join(dir, 'dcl.json'))) cfg('pdc', '', '', json('dcl.json'));
    if (existsSync(join(dir, 'tokens.json'))) for (const [cid, t] of Object.entries<TokenRow>(json('tokens.json'))) this.putToken(cid, t);
    if (existsSync(join(dir, 'admins.json'))) for (const [cid, a] of Object.entries<AdminRow>(json('admins.json'))) this.putAdmin(cid, a);
    await this.flush();
    if (n || this.tokens.size || this.admins.size)
      this.log.log(`imported ${n} configs, ${this.tokens.size} tokens, ${this.admins.size} admins from the JSON files in ${dir}`);
  }
}

/** DATA_DIR, default backend/data. */
export const dataDir = () => resolve(process.env.DATA_DIR ?? resolve(__dirname, '../../data'));
