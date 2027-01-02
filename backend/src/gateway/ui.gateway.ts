import { IncomingMessage } from 'node:http';
import { Logger, Optional } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import { WebSocket } from 'ws';
import { AuditLogService, actorContext } from '../audit/audit-log.service';
import { sessionOf } from '../auth/session';
import { AirportStateService } from '../state/airport-state.service';
import { CLOSE_UNAUTHORIZED } from './plugin.gateway';

export const CLOSE_FOREIGN_ORIGIN = 4403;

import { uiMessageSchema } from './protocol';

/**
 * SameSite=Lax still sends the session cookie from another subdomain of the same site, so a browser socket must come
 * from our own host (behind a proxy: X-Forwarded-Host). Clients without Origin (scripts) are no browser session.
 */
export function sameOrigin(req: IncomingMessage): boolean {
  const { origin } = req.headers;
  if (!origin) return true;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const forwarded = req.headers['x-forwarded-host'];
  return [req.headers.host, ...(Array.isArray(forwarded) ? forwarded : (forwarded?.split(',') ?? []))].some((h) => h?.trim() === host);
}

/**
 * Browser flight list: ws://host/ui?airport=EDDF, logged-in users only (session cookie). Gets the full state on
 * every change (a few dozen flights). Everyone sees the list; only the controller whose plugin serves the
 * airport may act on it.
 */
@WebSocketGateway({ path: '/ui', maxPayload: 16 * 1024 })
export class UiGateway implements OnGatewayConnection {
  private readonly log = new Logger(UiGateway.name);

  /**
   * The state per airport for the change being pushed: built once, not once per open tab (0.1 ms per flight and tab).
   * Subscribed before any socket, so it is emptied before the sockets read it.
   */
  private readonly views = new Map<string, object>();

  constructor(
    private readonly state: AirportStateService,
    @Optional() private readonly audit?: AuditLogService,
  ) {
    state.changes.subscribe((icao) => this.views.delete(icao));
  }

  /** Full state without the viewer's readOnly; a fresh one when fresh is set (a new socket). */
  private baseView(airport: string, fresh: boolean): object {
    let msg = fresh ? undefined : this.views.get(airport);
    if (!msg) {
      try {
        msg = this.state.view(airport);
      } catch (e) {
        return { type: 'noAirport', airport, reason: (e as Error).message }; // not kept: any ?airport= ends up here
      }
      this.views.set(airport, msg);
    }
    return msg;
  }

  handleConnection(ws: WebSocket, req: IncomingMessage) {
    if (!sameOrigin(req)) {
      this.log.warn(`UI socket from origin ${req.headers.origin} refused`);
      // not 4401: the UI reloads on that, which would loop
      ws.close(CLOSE_FOREIGN_ORIGIN, 'foreign origin');
      return;
    }
    const user = sessionOf(req);
    if (!user) {
      ws.close(CLOSE_UNAUTHORIZED, 'not logged in');
      return;
    }
    const fixed = new URL(req.url ?? '', 'http://x').searchParams.get('airport')?.toUpperCase() || undefined;
    // without ?airport= the list follows the airport the viewer's own plugin serves, also when it switches
    const current = () => fixed ?? this.state.airportOf(user.cid);
    let shown: string | undefined | null = null;
    const push = (changed?: string) => {
      const airport = current();
      if (airport === shown && changed !== undefined && changed !== airport) return;
      shown = airport;
      if (ws.readyState !== WebSocket.OPEN) return;
      let msg: object = { type: 'noAirport', airport: null, reason: 'your EuroScope plugin is not connected' };
      if (airport) {
        msg = this.baseView(airport, changed === undefined);
        if ((msg as { type: string }).type === 'state') msg = { ...msg, readOnly: this.state.viewerBlocked(airport, user.cid) ?? null };
      }
      ws.send(JSON.stringify(msg));
    };
    const sub = this.state.changes.subscribe(push);
    push();

    ws.on('message', async (data) => {
      let raw: unknown;
      let parsed;
      try {
        raw = JSON.parse(data.toString());
        parsed = uiMessageSchema.safeParse(raw);
      } catch {
        parsed = undefined;
      }
      // The UI may tag requests with an id to match the cmdResult; it is echoed untouched.
      // keep-alive of the UI's connection watchdog: answered, not logged
      if ((raw as { type?: unknown } | undefined)?.type === 'ping') {
        ws.send('{"type":"pong"}');
        return;
      }
      const rawId = (raw as { id?: unknown } | undefined)?.id;
      const id = typeof rawId === 'string' ? rawId : undefined;
      if (!parsed?.success) {
        ws.send(JSON.stringify({ type: 'cmdResult', id, ok: false, error: 'invalid message' }));
        return;
      }
      const msg = parsed.data;
      let result;
      const airport = current();
      const blocked = airport ? this.state.viewerBlocked(airport, user.cid) : 'no airport: your EuroScope plugin is not connected';
      // settings too: LVP, areas and rules move the automatic SIDs in ES
      if (blocked) result = { ok: false, error: blocked };
      else {
        try {
          // every ES command of this action is logged under this controller
          result = await actorContext.run({ cid: user.cid, name: user.name }, () => this.state.handleUiMessage(airport!, msg));
        } catch (e) {
          this.log.error(e);
          result = { ok: false, error: 'internal error' };
        }
      }
      const callsign = 'callsign' in msg ? msg.callsign : undefined;
      // the Hoppie logon code is a secret and stays out of the audit log
      const { type, callsign: _, code: _code, ...details } = msg as typeof msg & { callsign?: string; code?: string };
      this.audit?.write({
        airport: airport ?? undefined,
        kind: 'ui',
        by: user.cid,
        name: user.name,
        callsign,
        action: type,
        ...(Object.keys(details).length && { value: JSON.stringify(details) }),
        ok: result.ok,
        ...(result.error && { error: result.error }),
      });
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'cmdResult', id, request: msg.type, callsign, ...result }));
    });

    ws.on('close', () => sub.unsubscribe());
  }
}
