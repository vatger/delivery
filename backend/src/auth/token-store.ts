import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import { Db } from '../db/db';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * One plugin token per CID. The controller creates it in the UI and enters it in EuroScope once; only its
 * hash is stored, so the database does not reveal usable tokens.
 */
@Injectable()
export class TokenStore {
  /** emits the CID whose old token stopped working (new token or revoked): its open plugin connection is closed */
  readonly revoked = new Subject<string>();

  constructor(private readonly db: Db) {}

  /** New token for cid; replaces (and so revokes) the previous one. Shown once, never stored in clear. */
  create(cid: string): string {
    const token = `dlv_${randomBytes(24).toString('base64url')}`;
    this.db.putToken(cid, { hash: hash(token), createdAt: new Date().toISOString() });
    this.revoked.next(cid);
    return token;
  }

  revoke(cid: string) {
    this.db.deleteToken(cid);
    this.revoked.next(cid);
  }

  createdAt(cid: string): string | undefined {
    return this.db.tokens.get(cid)?.createdAt;
  }

  cidFor(token: string): string | undefined {
    const h = hash(token);
    return [...this.db.tokens].find(([, t]) => t.hash === h)?.[0];
  }
}
