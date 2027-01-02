import { IncomingMessage } from 'node:http';
import { Logger } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import { WebSocket } from 'ws';
import { DEV_LOGIN } from '../auth/auth.controller';
import { TokenStore } from '../auth/token-store';
import { AirportStateService, PluginLink } from '../state/airport-state.service';
import { type PluginMessage, pluginMessageSchema } from './protocol';

/** Close codes the plugin knows: bad token; another controller took over; another EuroScope of the same controller (no reconnect). */
export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_TAKEN = 4409;
export const CLOSE_REPLACED = 4410;

/**
 * ES plugin connection. The plugin opens it outbound, so nothing is listening on the controller's PC.
 * It authenticates with the controller's plugin token ("Authorization: Bearer …"), which ties it to a CID.
 * Raw frames instead of @SubscribeMessage: the plugin speaks {type: ...}, not Nest's {event, data}.
 */
// the biggest message holds ES' ICAO files or the vSID configs, a few MB
@WebSocketGateway({ path: '/plugin', maxPayload: 16 * 1024 * 1024 })
export class PluginGateway implements OnGatewayConnection {
  private readonly log = new Logger(PluginGateway.name);

  constructor(
    private readonly state: AirportStateService,
    private readonly tokens: TokenStore,
  ) {}

  private cidOf(req: IncomingMessage): string | undefined {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return undefined;
    if (DEV_LOGIN && /^dev-\d+$/.test(token)) return token.slice(4);
    return this.tokens.cidFor(token);
  }

  handleConnection(ws: WebSocket, req: IncomingMessage) {
    const cid = this.cidOf(req);
    if (!cid) {
      this.log.warn(`plugin from ${req.socket.remoteAddress} refused: missing or unknown token`);
      ws.close(CLOSE_UNAUTHORIZED, 'invalid plugin token');
      return;
    }
    this.log.log(`plugin of CID ${cid} connected from ${req.socket.remoteAddress}`);
    let airport: string | undefined;
    const link: PluginLink = {
      send: (cmd) => ws.send(JSON.stringify(cmd)),
      close: (reason, sameController) => ws.close(sameController ? CLOSE_REPLACED : CLOSE_TAKEN, reason),
    };
    // one bad message (or an airport without config) must not take the server down: nobody else catches in a socket event
    const guarded = (what: string, fn: () => void) => {
      try {
        fn();
      } catch (e) {
        this.log.error(`plugin ${what} for ${airport} failed: ${(e as Error).message}`);
      }
    };
    const handle = (msg: PluginMessage) => {
      if (msg.type === 'hello') {
        const icao = msg.airport.toUpperCase();
        // the controller switched airports in ES: the old one is free again
        if (airport && airport !== icao) {
          this.state.pluginDisconnected(airport, link);
          airport = undefined;
        }
        airport = icao; // before connecting: if that throws, the close below still cleans up
        const refused = this.state.pluginConnected(icao, link, { cid, callsign: msg.callsign?.toUpperCase() });
        if (refused) {
          this.log.warn(`plugin of CID ${cid} (${msg.callsign ?? '?'}) refused: ${refused}`);
          ws.close(CLOSE_TAKEN, refused.slice(0, 120));
          return;
        }
        this.log.log(`plugin ${msg.version} of CID ${cid} (${msg.callsign ?? '?'}) serves ${airport}`);
      }
      if (!airport) {
        this.log.warn(`plugin sent ${msg.type} before hello`);
        return;
      }
      this.state.handlePluginMessage(airport, msg, link);
    };

    ws.on('message', (data) => {
      let parsed;
      try {
        parsed = pluginMessageSchema.safeParse(JSON.parse(data.toString()));
      } catch {
        this.log.warn(`plugin sent invalid JSON: ${data.toString().slice(0, 200)}`);
        return;
      }
      if (!parsed.success) {
        this.log.warn(`plugin message rejected: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
        return;
      }
      const msg = parsed.data;
      guarded(`message ${msg.type}`, () => handle(msg));
    });

    // the token is only checked here, so a new or revoked token must end the connection that still uses the old one
    const revoked = this.tokens.revoked.subscribe((c) => {
      if (c !== cid) return;
      this.log.warn(`plugin of CID ${cid}: token replaced or revoked, closing`);
      ws.close(CLOSE_UNAUTHORIZED, 'plugin token revoked');
    });

    ws.on('close', (code) => {
      revoked.unsubscribe();
      this.log.log(`plugin for ${airport ?? '?'} disconnected (${code})`);
      guarded('disconnect', () => airport && this.state.pluginDisconnected(airport, link));
    });
  }
}
