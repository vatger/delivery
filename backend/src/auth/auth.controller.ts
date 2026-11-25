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
import { adminStore } from './admin-store';
import { cookies, isAdmin, requireUser, SESSION_COOKIE, SESSION_MS, SessionUser, sessionOf, signSession } from './session';
import { TokenStore } from './token-store';

const STATE_COOKIE = 'delivery_oauth';
// VATGER OAuth, see https://vatsim-germany.org/.well-known/openid-configuration
const AUTHORIZE_URI = process.env.AUTHORIZE_URI ?? 'https://vatsim-germany.org/oauth/authorize';
const TOKEN_URI = process.env.TOKEN_URI ?? 'http://hp.vatsim-germany.org/oauth/token';
const USER_URI = process.env.USER_URI ?? 'http://hp.vatsim-germany.org/oauth/userinfo';
/** Where the browser lands after login; "/" works when backend and UI share the origin (or the Vite proxy). */
const APP_URL = process.env.APP_URL ?? '/';
/** Test-only: /auth/dev?cid=… logs in without VATSIM and plugin token "dev-<cid>" is accepted. Never on a public server. */
export const DEV_LOGIN = process.env.DEV_LOGIN === '1';

const cookieOpts = { httpOnly: true, sameSite: 'lax' as const, path: '/', secure: APP_URL.startsWith('https:') };

/** Browser login via VATGER OAuth2 (code flow) and the controller's plugin token. */
@Controller('auth')
export class AuthController {
  private readonly log = new Logger(AuthController.name);

  constructor(private readonly tokens: TokenStore) {
    if (DEV_LOGIN) this.log.warn('DEV_LOGIN=1: anyone can log in as any CID – test setups only');
  }

  private setSession(res: Response, user: SessionUser) {
    res.cookie(SESSION_COOKIE, signSession(user), { ...cookieOpts, maxAge: SESSION_MS });
  }

  @Get('login')
  login(@Res() res: Response) {
    const { CLIENT_ID: clientId, REDIRECT_URI: redirect } = process.env;
    if (!clientId || !redirect) throw new ServiceUnavailableException('VATGER login not configured (CLIENT_ID, REDIRECT_URI)');
    const state = randomBytes(16).toString('hex');
    res.cookie(STATE_COOKIE, state, { ...cookieOpts, maxAge: 10 * 60_000 });
    const q = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: 'name rating',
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
      this.log.warn(`VATGER token exchange: HTTP ${tokenRes.status} ${await tokenRes.text()}`);
      throw new UnauthorizedException('VATGER login failed');
    }
    const { access_token } = (await tokenRes.json()) as { access_token: string };
    const userRes = await fetch(USER_URI, {
      headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/json' },
    });
    if (!userRes.ok) throw new UnauthorizedException('VATGER login failed');
    // id = VATSIM CID (no scope needed), fullname from scope "name", rating_atc_short from scope "rating"
    const info = (await userRes.json()) as { id?: number | string; fullname?: string; rating_atc_short?: string };
    if (!/^\d+$/.test(String(info.id ?? ''))) throw new UnauthorizedException('VATGER login failed');
    const user = { cid: String(info.id), name: info.fullname ?? String(info.id), rating: info.rating_atc_short };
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
    if (!user) return { user: null };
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
  createToken(@Req() req: Request) {
    return { token: this.tokens.create(requireUser(req).cid) };
  }

  @Delete('token')
  revokeToken(@Req() req: Request) {
    this.tokens.revoke(requireUser(req).cid);
    return { ok: true };
  }
}
