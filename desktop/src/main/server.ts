import { randomUUID } from 'node:crypto';
import { createServer } from 'node:https';
import WebSocket, { WebSocketServer } from 'ws';
import { MAX_MESSAGE_BYTES, parsePhoneMessage } from '../shared/protocol.ts';
import type { PhoneMessage, ComputerMessage } from '../shared/protocol.ts';

export type ServerEvent =
  | { kind: 'request'; connId: string; name: string }
  | { kind: 'request-gone'; connId: string }
  | { kind: 'connected'; deviceId: string; name: string; audio: boolean }
  | { kind: 'signal'; deviceId: string; message: PhoneMessage }
  | { kind: 'dropped' | 'stopped'; deviceId: string };

export type PhoneServer = {
  accept(connId: string): void;
  decline(connId: string): void;
  send(deviceId: string, m: ComputerMessage): void;
  disconnect(deviceId: string): void;
  close(): Promise<void>;
};

type Hello = Extract<PhoneMessage, { type: 'hello' }>;
type Connection = {
  socket: WebSocket;
  connId: string;
  hello?: Hello;
  state: 'new' | 'pending' | 'accepted' | 'finished';
};

export async function startServer(o: {
  port: number; key: string; cert: string;
  isTrusted(id: string, token?: string): boolean;
  issueToken(id: string, name: string): string;
  onEvent(e: ServerEvent): void;
  timings?: { helloTimeoutMs?: number; pingIntervalMs?: number };
}): Promise<PhoneServer> {
  const https = createServer({ key: o.key, cert: o.cert });
  const wss = new WebSocketServer({
    server: https, path: '/', maxPayload: MAX_MESSAGE_BYTES,
    verifyClient: ({ req }, done) => done(req.headers.origin === undefined, 403),
  });
  const pending = new Map<string, Connection>();
  const accepted = new Map<string, Connection>();

  function finish(c: Connection, event?: 'stopped' | 'dropped' | 'request-gone') {
    const previous = c.state;
    c.state = 'finished';
    pending.delete(c.connId);
    const id = c.hello?.deviceId;
    if (id && accepted.get(id) === c) accepted.delete(id);
    if (previous === 'pending' && event === 'request-gone') {
      o.onEvent({ kind: 'request-gone', connId: c.connId });
    } else if (previous === 'accepted' && id && (event === 'stopped' || event === 'dropped')) {
      o.onEvent({ kind: event, deviceId: id });
    }
  }

  function send(c: Connection, message: ComputerMessage) {
    if (c.socket.readyState === WebSocket.OPEN) c.socket.send(JSON.stringify(message));
  }

  function confirm(c: Connection, token: string) {
    const hello = c.hello!;
    const old = accepted.get(hello.deviceId);
    if (old) {
      finish(old);
      old.socket.close();
    }
    pending.delete(c.connId);
    c.state = 'accepted';
    accepted.set(hello.deviceId, c);
    send(c, { type: 'accepted', token });
    o.onEvent({ kind: 'connected', deviceId: hello.deviceId, name: hello.name, audio: hello.audio });
  }

  wss.on('connection', socket => {
    const c: Connection = { socket, connId: randomUUID(), state: 'new' };
    const helloTimer = setTimeout(() => socket.terminate(), o.timings?.helloTimeoutMs ?? 5000);
    let misses = 0;
    socket.on('pong', () => { misses = 0; });
    socket.ping();
    const heartbeat = setInterval(() => {
      if (++misses >= 2) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) socket.ping();
    }, o.timings?.pingIntervalMs ?? 3000);
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      clearTimeout(helloTimer);
      clearInterval(heartbeat);
      finish(c, c.state === 'pending' ? 'request-gone' : 'dropped');
    });
    socket.on('message', (data, binary) => {
      if (c.state === 'finished') return;
      try {
        const message = binary ? null : parsePhoneMessage(data.toString());
        if (!message || (c.state === 'new' && message.type !== 'hello')
          || (c.state !== 'new' && message.type === 'hello')) {
          socket.close(1008);
          return;
        }
        if (message.type === 'hello') {
          clearTimeout(helloTimer);
          c.hello = message;
          if (message.token !== undefined && o.isTrusted(message.deviceId, message.token)) {
            confirm(c, message.token);
          } else if (pending.size >= 3) {
            socket.close(1008);
          } else {
            c.state = 'pending';
            pending.set(c.connId, c);
            send(c, { type: 'pending' });
            o.onEvent({ kind: 'request', connId: c.connId, name: message.name });
          }
        } else if (c.state === 'accepted') {
          if (message.type === 'stop') {
            finish(c, 'stopped');
            socket.close();
          } else {
            o.onEvent({ kind: 'signal', deviceId: c.hello!.deviceId, message });
          }
        }
      } catch (error) {
        console.error('Phone connection failed', error);
        socket.terminate();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    wss.once('error', reject);
    https.listen(o.port, () => {
      wss.removeListener('error', reject);
      resolve();
    });
  });
  let closing: Promise<void> | undefined;
  return {
    accept(connId) {
      const c = pending.get(connId);
      if (!c || c.socket.readyState !== WebSocket.OPEN) return;
      try {
        confirm(c, o.issueToken(c.hello!.deviceId, c.hello!.name));
      } catch (error) {
        console.error('Phone acceptance failed', error);
        c.socket.terminate();
      }
    },
    decline(connId) {
      const c = pending.get(connId);
      if (!c) return;
      finish(c);
      send(c, { type: 'declined' });
      c.socket.close();
    },
    send(deviceId, message) {
      const c = accepted.get(deviceId);
      if (c) send(c, message);
    },
    disconnect(deviceId) {
      const c = accepted.get(deviceId);
      if (!c) return;
      send(c, { type: 'stop' });
      finish(c, 'stopped');
      c.socket.close();
    },
    close() {
      closing ??= new Promise<void>((resolve, reject) => {
        for (const c of pending.values()) finish(c);
        for (const c of accepted.values()) finish(c);
        for (const socket of wss.clients) socket.terminate();
        wss.close();
        https.close(error => error ? reject(error) : resolve());
      });
      return closing;
    },
  };
}
