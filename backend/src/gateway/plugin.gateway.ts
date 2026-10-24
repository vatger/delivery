import { Logger } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import { IncomingMessage } from 'http';
import { WebSocket } from 'ws';
import { AirportStateService, PluginLink } from '../state/airport-state.service';
import { pluginMessageSchema } from './protocol';

/**
 * ES plugin connection. The plugin opens it outbound, so nothing is listening on the controller's PC.
 * Raw frames instead of @SubscribeMessage: the plugin speaks {type: ...}, not Nest's {event, data}.
 */
@WebSocketGateway({ path: '/plugin' })
export class PluginGateway implements OnGatewayConnection {
  private readonly log = new Logger(PluginGateway.name);

  constructor(private readonly state: AirportStateService) {}

  handleConnection(ws: WebSocket, req: IncomingMessage) {
    this.log.log(`plugin connected from ${req.socket.remoteAddress}`);
    let airport: string | undefined;
    const link: PluginLink = { send: (cmd) => ws.send(JSON.stringify(cmd)) };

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
      if (msg.type === 'hello') {
        airport = msg.airport.toUpperCase();
        this.log.log(`plugin ${msg.version} serves ${airport}`);
        this.state.pluginConnected(airport, link);
      }
      if (!airport) {
        this.log.warn(`plugin sent ${msg.type} before hello`);
        return;
      }
      this.state.handlePluginMessage(airport, msg);
    });

    ws.on('close', (code) => {
      this.log.log(`plugin for ${airport ?? '?'} disconnected (${code})`);
      if (airport) this.state.pluginDisconnected(airport, link);
    });
  }
}
