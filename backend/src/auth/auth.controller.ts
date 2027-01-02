import { randomBytes } from 'node:crypto';
import {
  Controller,
  Delete,
  Get,
  Logger,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Db } from '../db/db';
import { adminStore } from './admin-store';
import { cookies, isAdmin, requireUser, SESSION_COOKIE, SESSION_MS, SessionUser, sessionOf, signSession } from './session';
import { TokenStore } from './token-store';

const STATE_COOKIE = 'delivery_oauth';

interface Profile {
  id?: number | string;
  name?: string;
  rating?: string;
}

/**
 * Login providers, chosen with AUTH_PROVIDER: "vatger" (default, VATGER OAuth, see
 * https://vatsim-germany.org/.well-known/openid-configuration) or "vatsim" (VATSIM Connect; AUTH_DEV=1 or the
 * dev image uses auth-dev.vatsim.net, else auth.vatsim.net). AUTHORIZE_URI, TOKEN_URI and USER_URI override the endpoints.
 */
export const PROVIDERS = {
  vatger: {
    label: 'VATGER',
    authorize: 'https://vatsim-germany.org/oauth/authorize',
    // server to server; VATGER's internal host has no https yet, switch both to https://vatsim-germany.org once it has
    token: 'http://hp.vatsim-germany.org/oauth/token',
    user: 'http://hp.vatsim-germany.org/oauth/userinfo',
    scope: 'name rating',
    // id = VATSIM CID (no scope needed), fullname from scope "name", rating_atc_short from scope "rating"
    profile: (j: { id?: number | string; fullname?: string; rating_atc_short?: string }): Profile => ({
      id: j.id,
      name: j.fullname,
      rating: j.rating_atc_short,
    }),
  },
  vatsim: {
    label: 'VATSIM',
    authorize: 'https://auth.vatsim.net/oauth/authorize',
    token: 'https://auth.vatsim.net/oauth/token',
    user: 'https://auth.vatsim.net/api/user',
    scope: 'full_name vatsim_details',
    // { data: { cid, personal: { name_full }, vatsim: { rating: { short } } } }
    profile: (j: {
      data?: { cid?: number | string; personal?: { name_full?: string }; vatsim?: { rating?: { short?: string } } };
    }): Profile => ({
      id: j.data?.cid,
      name: j.data?.personal?.name_full,
      rating: j.data?.vatsim?.rating?.short,
    }),
  },
};
const PROVIDER_KEY = (process.env.AUTH_PROVIDER ?? 'vatger') as keyof typeof PROVIDERS;
if (!(PROVIDER_KEY in PROVIDERS)) throw new Error(`AUTH_PROVIDER must be one of ${Object.keys(PROVIDERS).join(', ')}`);
const PROVIDER = PROVIDERS[PROVIDER_KEY];
const DEV_HOST = PROVIDER_KEY === 'vatsim' && process.env.AUTH_DEV === '1';
const endpoint = (override: string | undefined, url: string) => override ?? (DEV_HOST ? url.replace('//auth.', '//auth-dev.') : url);
const AUTHORIZE_URI = endpoint(process.env.AUTHORIZE_URI, PROVIDER.authorize);
const TOKEN_URI = endpoint(process.env.TOKEN_URI, PROVIDER.token);
const USER_URI = endpoint(process.env.USER_URI, PROVIDER.user);
/** Where the browser lands after login; "/" works when backend and UI share the origin (or the Vite proxy). */
const APP_URL = process.env.APP_URL ?? '/';
/** Test-only: /auth/dev?cid=… logs in without VATSIM and plugin token "dev-<cid>" is accepted. Never on a public server. */
export const DEV_LOGIN = process.env.DEV_LOGIN === '1';

// REDIRECT_URI is the public address of this server, set for every real login
const secure = [APP_URL, process.env.REDIRECT_URI].some((u) => u?.startsWith('https:'));
const cookieOpts = { httpOnly: true, sameSite: 'lax' as const, path: '/', secure };

/** Browser login via OAuth2 code flow (VATGER or VATSIM Connect, see PROVIDERS) and the controller's plugin token. */
@Controller('auth')
export class AuthController {
  private readonly log = new Logger(AuthController.name);

  constructor(
    private readonly tokens: TokenStore,
    private readonly db: Db,
  ) {
    for (const uri of [TOKEN_URI, USER_URI])
      if (!uri.startsWith('https:')) this.log.warn(`${uri}: login data goes out unencrypted, use https (TOKEN_URI, USER_URI)`);
    if (DEV_LOGIN) this.log.warn('DEV_LOGIN=1: anyone can log in as any CID – test setups only');
  }

  private setSession(res: Response, user: SessionUser) {
    res.cookie(SESSION_COOKIE, signSession(user), { ...cookieOpts, maxAge: SESSION_MS });
  }

  @Get('login')
  login(@Res() res: Response) {
    const { CLIENT_ID: clientId, REDIRECT_URI: redirect } = process.env;
    if (!clientId || !redirect) throw new ServiceUnavailableException(`${PROVIDER.label} login not configured (CLIENT_ID, REDIRECT_URI)`);
    const state = randomBytes(16).toString('hex');
    res.cookie(STATE_COOKIE, state, { ...cookieOpts, maxAge: 10 * 60_000 });
    const q = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: PROVIDER.scope,
      state,
    });
    res.redirect(`${AUTHORIZE_URI}?${q}`);
  }

  @Get('callback')
  async callback(@Query('code') code: string, @Query('state') state: string, @Req() req: Request, @Res() res: Response) {
    if (!code || !state || cookies(req)[STATE_COOKIE] !== state) throw new UnauthorizedException('login expired, try again');
    res.clearCookie(STATE_COOKIE, cookieOpts);
    const tokenRes = await fetch(TOKEN_URI, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: process.env.CLIENT_ID ?? '',
        client_secret: process.env.CLIENT_SECRET ?? '',
        redirect_uri: process.env.REDIRECT_URI ?? '',
        code,
      }),
    });
    if (!tokenRes.ok) {
      this.log.warn(`${PROVIDER.label} token exchange: HTTP ${tokenRes.status} ${await tokenRes.text()}`);
      throw new UnauthorizedException(`${PROVIDER.label} login failed`);
    }
    const { access_token } = (await tokenRes.json()) as { access_token: string };
    const userRes = await fetch(USER_URI, {
      headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/json' },
    });
    if (!userRes.ok) throw new UnauthorizedException(`${PROVIDER.label} login failed`);
    const info = PROVIDER.profile((await userRes.json()) as never);
    if (!/^\d+$/.test(String(info.id ?? ''))) throw new UnauthorizedException(`${PROVIDER.label} login failed`);
    const user = { cid: String(info.id), name: info.name ?? String(info.id), rating: info.rating };
    this.log.log(`login ${user.cid} (${user.name})`);
    this.setSession(res, user);
    res.redirect(APP_URL);
  }

  @Get('dev')
  dev(@Query('cid') cid: string, @Query('name') name: string | undefined, @Res() res: Response) {
    if (!DEV_LOGIN) throw new NotFoundException();
    if (!/^\d+$/.test(cid ?? '')) throw new UnauthorizedException('cid must be numeric');
    this.setSession(res, { cid, name: name ?? `Dev ${cid}` });
    res.redirect(APP_URL);
  }

  @Get('me')
  me(@Req() req: Request) {
    const user = sessionOf(req);
    if (!user) return { user: null, provider: PROVIDER.label };
    const admin = isAdmin(user.cid);
    if (admin) adminStore().seen(user.cid, user.name);
    return { user: { ...user, admin, tokenCreatedAt: this.tokens.createdAt(user.cid) ?? null } };
  }

  @Post('logout')
  logout(@Res() res: Response) {
    res.clearCookie(SESSION_COOKIE, cookieOpts);
    res.json({ ok: true });
  }

  /** New plugin token for the logged-in user; the old one stops working. */
  @Post('token')
  async createToken(@Req() req: Request) {
    const token = this.tokens.create(requireUser(req).cid);
    await this.db.saved();
    return { token };
  }

  @Delete('token')
  async revokeToken(@Req() req: Request) {
    this.tokens.revoke(requireUser(req).cid);
    await this.db.saved();
    return { ok: true };
  }
}
