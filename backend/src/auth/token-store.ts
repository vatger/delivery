import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Injectable, Optional } from '@nestjs/common';
import { Subject } from 'rxjs';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * One plugin token per CID. The controller creates it in the UI and enters it in EuroScope once; only its
 * hash is stored, so the file does not reveal usable tokens.
 */
@Injectable()
export class TokenStore {
  private readonly file: string;
  private tokens: Record<string, { hash: string; createdAt: string }>;
  /** emits the CID whose old token stopped working (new token or revoked): its open plugin connection is closed */
  readonly revoked = new Subject<string>();

  constructor(@Optional() file?: string) {
    this.file = file ?? resolve(process.env.DATA_DIR ?? resolve(__dirname, '../../data'), 'tokens.json');
    this.tokens = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
  }

  /** New token for cid; replaces (and so revokes) the previous one. Shown once, never stored in clear. */
  create(cid: string): string {
    const token = `dlv_${randomBytes(24).toString('base64url')}`;
    this.tokens[cid] = { hash: hash(token), createdAt: new Date().toISOString() };
    this.persist();
    this.revoked.next(cid);
    return token;
  }

  revoke(cid: string) {
    delete this.tokens[cid];
    this.persist();
    this.revoked.next(cid);
  }

  createdAt(cid: string): string | undefined {
    return this.tokens[cid]?.createdAt;
  }

  cidFor(token: string): string | undefined {
    const h = hash(token);
    return Object.entries(this.tokens).find(([, t]) => t.hash === h)?.[0];
  }

  private persist() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.tokens, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }
}
