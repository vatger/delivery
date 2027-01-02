import { EventEmitter } from 'node:events';
import { IncomingMessage } from 'node:http';
import { WebSocket } from 'ws';
import { SESSION_COOKIE, signSession } from '../auth/session';
import { TokenStore } from '../auth/token-store';
import { Db } from '../db/db';
import { AirportStateService } from '../state/airport-state.service';
import { CLOSE_UNAUTHORIZED, PluginGateway } from './plugin.gateway';
import { PLUGIN_VERSION, pluginMessageSchema } from './protocol';
import { CLOSE_FOREIGN_ORIGIN, sameOrigin, UiGateway } from './ui.gateway';

/** Enough of a ws socket for the gateways: messages in, sent frames and the close code out. */
class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sent: unknown[] = [];
  closed?: number;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code: number) {
    this.closed = code;
    this.readyState = WebSocket.CLOSED;
    this.emit('close', code);
  }
  receive(msg: object) {
    this.emit('message', Buffer.from(JSON.stringify(msg)));
  }
}

const req = (headers: Record<string, string>, url = '/ui') =>
  ({ headers, url, socket: { remoteAddress: '127.0.0.1' } }) as unknown as IncomingMessage;

describe('sameOrigin', () => {
  it('accepts no origin, our host and the proxy host, refuses others', () => {
    expect(sameOrigin(req({ host: 'delivery.example.org' }))).toBe(true);
    expect(sameOrigin(req({ host: 'delivery.example.org', origin: 'https://delivery.example.org' }))).toBe(true);
    expect(
      sameOrigin(req({ host: 'localhost:8080', 'x-forwarded-host': 'delivery.example.org', origin: 'https://delivery.example.org' })),
    ).toBe(true);
    expect(sameOrigin(req({ host: 'delivery.example.org', origin: 'https://forum.example.org' }))).toBe(false);
    expect(sameOrigin(req({ host: 'delivery.example.org', origin: 'null' }))).toBe(false);
  });
});

describe('PluginGateway', () => {
  const setup = () => {
    const tokens = new TokenStore(new Db());
    const state = { pluginConnected: jest.fn(), pluginDisconnected: jest.fn(), handlePluginMessage: jest.fn() };
    const gateway = new PluginGateway(state as unknown as AirportStateService, tokens);
    const connect = (token?: string) => {
      const ws = new FakeSocket();
      gateway.handleConnection(ws as unknown as WebSocket, req(token ? { authorization: `Bearer ${token}` } : {}, '/plugin'));
      return ws;
    };
    return { tokens, state, connect };
  };

  it('refuses a missing or unknown token', () => {
    const { connect } = setup();
    expect(connect().closed).toBe(CLOSE_UNAUTHORIZED);
    expect(connect('dlv_nope').closed).toBe(CLOSE_UNAUTHORIZED);
  });

  it('ignores everything before hello, then serves the airport of the hello', () => {
    const { tokens, state, connect } = setup();
    const ws = connect(tokens.create('111'));
    expect(ws.closed).toBeUndefined();
    ws.receive({ type: 'hoppie', raw: 'ok' });
    expect(state.handlePluginMessage).not.toHaveBeenCalled();
    ws.receive({ type: 'hello', airport: 'eddf', version: PLUGIN_VERSION, callsign: 'eddf_del' });
    expect(state.pluginConnected).toHaveBeenCalledWith('EDDF', expect.anything(), { cid: '111', callsign: 'EDDF_DEL' });
    expect(state.handlePluginMessage).toHaveBeenCalledWith('EDDF', expect.objectContaining({ type: 'hello' }), expect.anything());
  });

  it('survives a message handler that throws, and refuses an airport that is no ICAO code', () => {
    const { tokens, state, connect } = setup();
    const ws = connect(tokens.create('111'));
    ws.receive({ type: 'hello', airport: '../x', version: PLUGIN_VERSION });
    expect(state.pluginConnected).not.toHaveBeenCalled();
    state.pluginConnected.mockImplementation(() => {
      throw new Error('bad config');
    });
    state.pluginDisconnected.mockImplementation(() => {
      throw new Error('bad config');
    });
    expect(() => ws.receive({ type: 'hello', airport: 'EDDF', version: PLUGIN_VERSION })).not.toThrow();
    expect(() => ws.close(1000)).not.toThrow();
  });

  it('closes the open connection when its token is replaced or revoked', () => {
    const { tokens, state, connect } = setup();
    const ws = connect(tokens.create('111'));
    ws.receive({ type: 'hello', airport: 'EDDF', version: PLUGIN_VERSION });
    const other = connect(tokens.create('222'));
    tokens.create('111');
    expect(ws.closed).toBe(CLOSE_UNAUTHORIZED);
    expect(state.pluginDisconnected).toHaveBeenCalledWith('EDDF', expect.anything());
    expect(other.closed).toBeUndefined();
    tokens.revoke('222');
    expect(other.closed).toBe(CLOSE_UNAUTHORIZED);
  });
});

describe('UiGateway', () => {
  const cookie = `${SESSION_COOKIE}=${signSession({ cid: '111', name: 'Test' })}`;
  const setup = () => {
    const state = new AirportStateService(
      { changes: { subscribe: () => undefined } } as never,
      {
        changes: { subscribe: () => undefined },
      } as never,
    );
    const view = jest.spyOn(state, 'view').mockReturnValue({ type: 'state', airport: 'EDDF', readOnly: 'x' } as never);
    jest.spyOn(state, 'viewerBlocked').mockImplementation((_, cid) => (cid === '111' ? undefined : 'read-only'));
    const gateway = new UiGateway(state);
    const connect = (headers: Record<string, string>) => {
      const ws = new FakeSocket();
      gateway.handleConnection(ws as unknown as WebSocket, req(headers, '/ui?airport=EDDF'));
      return ws;
    };
    return { state, view, connect };
  };

  it('refuses a foreign origin and a missing session', () => {
    const { connect } = setup();
    expect(connect({ host: 'a.example.org', origin: 'https://b.example.org', cookie }).closed).toBe(CLOSE_FOREIGN_ORIGIN);
    expect(connect({ host: 'a.example.org', cookie: 'x=%' }).closed).toBe(CLOSE_UNAUTHORIZED);
  });

  it('builds the state once per change for all tabs, with each viewer’s own readOnly', () => {
    const { state, view, connect } = setup();
    const tabs = [connect({ host: 'h', cookie }), connect({ host: 'h', cookie })];
    view.mockClear();
    state.changes.next('EDDF');
    expect(view).toHaveBeenCalledTimes(1);
    for (const ws of tabs) expect(ws.sent.at(-1)).toEqual({ type: 'state', airport: 'EDDF', readOnly: null });
  });
});

describe('plugin paths', () => {
  it('hides the Windows user folder in paths and errors (#64)', () => {
    const msg = pluginMessageSchema.parse({
      type: 'stands',
      path: String.raw`C:\Users\Jane Doe\AppData\Roaming\EuroScope\GRpluginStands.txt`,
      content: '',
      error: 'no GRpluginStands.txt (nothing in c:/users/jane/ES)',
    });
    expect(msg).toMatchObject({
      path: String.raw`%USERPROFILE%\AppData\Roaming\EuroScope\GRpluginStands.txt`,
      error: 'no GRpluginStands.txt (nothing in %USERPROFILE%/ES)',
    });
  });
});
