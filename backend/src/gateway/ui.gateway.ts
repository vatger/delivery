import { Logger } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import { IncomingMessage } from 'http';
import { filter } from 'rxjs';
import { WebSocket } from 'ws';
import { sessionOf } from '../auth/session';
import { AirportStateService } from '../state/airport-state.service';
import { CLOSE_UNAUTHORIZED } from './plugin.gateway';
import { uiMessageSchema } from './protocol';

/**
 * Browser flight list: ws://host/ui?airport=EDDF, logged-in users only (session cookie). Gets the full state on
 * every change (a few dozen flights). Everyone sees the list; only the controller whose plugin serves the
 * airport may act on it.
 */
@WebSocketGateway({ path: '/ui' })
export class UiGateway implements OnGatewayConnection {
  private readonly log = new Logger(UiGateway.name);

  constructor(private readonly state: AirportStateService) {}

  handleConnection(ws: WebSocket, req: IncomingMessage) {
    const user = sessionOf(req);
    if (!user) {
      ws.close(CLOSE_UNAUTHORIZED, 'not logged in');
      return;
    }
    const airport = (new URL(req.url ?? '', 'http://x').searchParams.get('airport') ?? 'EDDF').toUpperCase();
    const push = () => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(this.state.view(airport, user.cid)));
    const sub = this.state.changes.pipe(filter((icao) => icao === airport)).subscribe(push);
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
      const rawId = (raw as { id?: unknown } | undefined)?.id;
      const id = typeof rawId === 'string' ? rawId : undefined;
      if (!parsed?.success) {
        ws.send(JSON.stringify({ type: 'cmdResult', id, ok: false, error: 'invalid message' }));
        return;
      }
      const msg = parsed.data;
      let result;
      const blocked = this.state.viewerBlocked(airport, user.cid);
      // settings too: LVP, areas and rules move the automatic SIDs in ES
      if (blocked) result = { ok: false, error: blocked };
      else {
        try {
          result = await this.state.handleUiMessage(airport, msg);
        } catch (e) {
          this.log.error(e);
          result = { ok: false, error: 'internal error' };
        }
      }
      const callsign = 'callsign' in msg ? msg.callsign : undefined;
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'cmdResult', id, request: msg.type, callsign, ...result }));
    });

    ws.on('close', () => sub.unsubscribe());
  }
}
