import { useCallback, useEffect, useRef, useState } from 'react';
import type { CmdResult, StateMessage, UiRequest } from '@/lib/protocol';

const TIMEOUT_MS = 15_000;
/** a ping every PING_MS; without any message for STALE_MS the socket counts as dead (half-open TCP never closes) */
const PING_MS = 10_000;
const STALE_MS = 25_000;

/**
 * Live airport state from the backend (/ui WebSocket) plus a request function that resolves with the cmdResult.
 * Without an airport the backend sends the one the user's own plugin serves, and follows it when it changes.
 */
export function useAirport(airport?: string) {
  const [state, setState] = useState<StateMessage>();
  /** why there is no airport to show (own plugin not connected, no config), from the backend */
  const [noAirport, setNoAirport] = useState<string>();
  const [connected, setConnected] = useState(false);
  const ws = useRef<WebSocket>(undefined);
  const pending = useRef(new Map<string, (r: CmdResult) => void>());

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;
    let lastSeen = Date.now();

    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const socket = new WebSocket(`${proto}://${location.host}/ui${airport ? `?airport=${airport}` : ''}`);
      ws.current = socket;
      lastSeen = Date.now();
      socket.onopen = () => setConnected(true);
      socket.onmessage = (e) => {
        lastSeen = Date.now();
        const msg = JSON.parse(e.data);
        if (msg.type === 'state') {
          setState(msg);
          setNoAirport(undefined);
        } else if (msg.type === 'noAirport') {
          setState(undefined);
          setNoAirport(msg.airport ? `${msg.airport}: ${msg.reason}` : msg.reason);
        } else if (msg.type === 'cmdResult' && msg.id) {
          pending.current.get(msg.id)?.(msg);
          pending.current.delete(msg.id);
        }
      };
      socket.onclose = (e) => {
        setConnected(false);
        // session expired: back to the login screen
        if (e.code === 4401) return location.reload();
        if (!closed) retry = setTimeout(connect, 2000);
      };
    };
    connect();
    const watchdog = setInterval(() => {
      const socket = ws.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastSeen < STALE_MS) return socket.send('{"type":"ping"}');
      // dead connection: drop it without waiting for a close handshake that never comes, and start over
      socket.onclose = null;
      socket.close();
      setConnected(false);
      connect();
    }, PING_MS);

    return () => {
      closed = true;
      clearTimeout(retry);
      clearInterval(watchdog);
      ws.current?.close();
    };
  }, [airport]);

  const request = useCallback((req: UiRequest): Promise<CmdResult> => {
    const socket = ws.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ type: 'cmdResult', ok: false, error: 'no connection to the backend' });
    }
    // only matches the answer; crypto.randomUUID exists on https and localhost only, not on http://<LAN IP>
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.current.delete(id);
        resolve({ type: 'cmdResult', id, ok: false, error: 'no answer from the backend' });
      }, TIMEOUT_MS);
      pending.current.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      socket.send(JSON.stringify({ ...req, id }));
    });
  }, []);

  return { state, noAirport, connected, request };
}
