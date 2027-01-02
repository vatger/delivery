import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { IncomingMessage } from 'node:http';
import { ForbiddenException, Logger, UnauthorizedException } from '@nestjs/common';
import { isListedAdmin } from './admin-store';

export interface SessionUser {
  cid: string;
  name: string;
  rating?: string;
}

export const SESSION_COOKIE = 'delivery_session';
export const SESSION_MS = 12 * 3600_000;

const PLACEHOLDER = 'change-me-to-a-long-random-string'; // from the example files before 1.0, so publicly known
if (process.env.NODE_ENV === 'production' && process.env.SESSION_SECRET)
  if (process.env.SESSION_SECRET === PLACEHOLDER || process.env.SESSION_SECRET.length < 16)
    throw new Error('SESSION_SECRET is the example value or too short: anyone could forge a login. Use e.g. `openssl rand -hex 32`');
// || and not ??: an empty value must never become the key
const SECRET = process.env.SESSION_SECRET || randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) new Logger('Session').warn('SESSION_SECRET not set: logins end with every backend restart');

/** Local use only: everyone without a session is this CID, as admin – no VATSIM login. Never on a public server. */
const LOCAL_CID = process.env.LOCAL_CID?.trim() || undefined;
if (LOCAL_CID && !/^\d+$/.test(LOCAL_CID)) throw new Error('LOCAL_CID must be a numeric VATSIM CID');
// the Docker image runs with NODE_ENV=production: a local .env passed to it must not open the server to everyone
if (process.env.NODE_ENV === 'production' && (LOCAL_CID || process.env.DEV_LOGIN === '1'))
  throw new Error('LOCAL_CID and DEV_LOGIN are for local use only and refused with NODE_ENV=production');
if (LOCAL_CID)
  new Logger('Session').warn(`LOCAL_CID=${LOCAL_CID}: every visitor is logged in as ${LOCAL_CID} with admin rights – local use only`);

const sign = (data: string, secret: string) => createHmac('sha256', secret).update(data).digest('base64url');

/** Cookie value "payload.signature"; the payload is readable but cannot be changed without the secret. */
export function signSession(user: SessionUser, now = Date.now(), secret = SECRET): string {
  const payload = Buffer.from(JSON.stringify({ ...user, exp: now + SESSION_MS })).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

export function verifySession(value: string | undefined, now = Date.now(), secret = SECRET): SessionUser | undefined {
  const [payload, sig] = value?.split('.') ?? [];
  if (!payload || !sig) return undefined;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  const { exp, ...user } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as SessionUser & { exp: number };
  return exp > now ? user : undefined;
}

export function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const value = part.slice(i + 1).trim();
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(value);
    } catch {
      // a malformed cookie of another app on the domain must not throw (it took the server down in the /ui handshake)
      out[part.slice(0, i).trim()] = value;
    }
  }
  return out;
}

export function sessionOf(req: IncomingMessage): SessionUser | undefined {
  return verifySession(cookies(req)[SESSION_COOKIE]) ?? (LOCAL_CID ? { cid: LOCAL_CID, name: `Local ${LOCAL_CID}` } : undefined);
}

export function isAdmin(cid: string): boolean {
  return cid === LOCAL_CID || isListedAdmin(cid);
}

export function requireUser(req: IncomingMessage): SessionUser {
  const user = sessionOf(req);
  if (!user) throw new UnauthorizedException('not logged in');
  return user;
}

export function requireAdmin(req: IncomingMessage): SessionUser {
  const user = requireUser(req);
  if (!isAdmin(user.cid)) throw new ForbiddenException('admins only');
  return user;
}
