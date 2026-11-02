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
import { cookies, isAdmin, requireUser, SESSION_COOKIE, SESSION_MS, SessionUser, sessionOf, signSession } from './session';
import { TokenStore } from './token-store';

const STATE_COOKIE = 'delivery_oauth';
const AUTH_URL = (process.env.VATSIM_AUTH_URL ?? 'https://auth.vatsim.net').replace(/\/$/, '');
/** Where the browser lands after login; "/" works when backend and UI share the origin (or the Vite proxy). */
const APP_URL = process.env.APP_URL ?? '/';
/** Test-only: /auth/dev?cid=… logs in without VATSIM and plugin token "dev-<cid>" is accepted. Never on a public server. */
export const DEV_LOGIN = process.env.DEV_LOGIN === '1';

const cookieOpts = { httpOnly: true, sameSite: 'lax' as const, path: '/', secure: APP_URL.startsWith('https:') };

/** Browser login via VATSIM Connect (OAuth2 code flow) and the controller's plugin token. */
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
    const { VATSIM_CLIENT_ID: clientId, VATSIM_REDIRECT_URI: redirect } = process.env;
    if (!clientId || !redirect)
      throw new ServiceUnavailableException('VATSIM login not configured (VATSIM_CLIENT_ID, VATSIM_REDIRECT_URI)');
    const state = randomBytes(16).toString('hex');
    res.cookie(STATE_COOKIE, state, { ...cookieOpts, maxAge: 10 * 60_000 });
    const q = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: 'full_name vatsim_details',
      state,
    });
    res.redirect(`${AUTH_URL}/oauth/authorize?${q}`);
  }

  @Get('callback')
  async callback(@Query('code') code: string, @Query('state') state: string, @Req() req: Request, @Res() res: Response) {
    if (!code || !state || cookies(req)[STATE_COOKIE] !== state) throw new UnauthorizedException('login expired, try again');
    res.clearCookie(STATE_COOKIE, cookieOpts);
    const tokenRes = await fetch(`${AUTH_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: process.env.VATSIM_CLIENT_ID ?? '',
        client_secret: process.env.VATSIM_CLIENT_SECRET ?? '',
        redirect_uri: process.env.VATSIM_REDIRECT_URI ?? '',
        code,
      }),
    });
    if (!tokenRes.ok) {
      this.log.warn(`VATSIM token exchange: HTTP ${tokenRes.status} ${await tokenRes.text()}`);
      throw new UnauthorizedException('VATSIM login failed');
    }
    const { access_token } = (await tokenRes.json()) as { access_token: string };
    const userRes = await fetch(`${AUTH_URL}/api/user`, {
      headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/json' },
    });
    if (!userRes.ok) throw new UnauthorizedException('VATSIM login failed');
    const { data } = (await userRes.json()) as {
      data: { cid: string | number; personal?: { name_full?: string }; vatsim?: { rating?: { short?: string } } };
    };
    const user = { cid: String(data.cid), name: data.personal?.name_full ?? String(data.cid), rating: data.vatsim?.rating?.short };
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
    return { user: { ...user, admin: isAdmin(user.cid), tokenCreatedAt: this.tokens.createdAt(user.cid) ?? null } };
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
