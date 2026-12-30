// Vitest setup (see vitest.config.ts). Not used at run time.
//
// supertest listens on the wildcard address and then connects to 127.0.0.1. On macOS a server bound
// to 127.0.0.1:P in another process wins those connections even though the wildcard bind of P also
// succeeds, so under load a test can be answered by someone else's server (404s, 401s, `{}`).
// Binding a bare `listen(0)` to loopback closes that gap: two binds to 127.0.0.1 cannot share a port.
//
// supertest reads `address().port` right after `listen(0)`, so the bind has to be synchronous. A
// public `listen(0, '127.0.0.1')` resolves the host first and is not, so this uses `_listen2`, the
// call `listen` itself ends in. If a future Node drops it, the plain listen is used and the
// wildcard behaviour (and the flake) comes back.
import http from 'node:http';
import net from 'node:net';
import supertest from 'supertest';
import { afterAll, afterEach } from 'vitest';

type Listen = (this: net.Server, ...args: unknown[]) => net.Server;
type Internal = net.Server & { _listen2?: (address: string, port: number, addressType: 4 | 6, backlog: number) => void };

const listen = net.Server.prototype.listen as unknown as Listen;

net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
  const server = this as Internal;
  if (args[0] === 0 && typeof args[1] !== 'string' && typeof server._listen2 === 'function' && !server.listening) {
    const cb = args.find((a) => typeof a === 'function') as (() => void) | undefined;
    if (cb) server.once('listening', cb);
    server._listen2('127.0.0.1', 0, 4, 511);
    return server;
  }
  return listen.apply(this, args);
} as typeof net.Server.prototype.listen;

// supertest opens a server and a `Connection: close` connection for every request, then closes both. The closed connection holds its port
// in TIME_WAIT for 30 s, and a whole run made over 20,000 of them, close to all 16,384 local ports macOS has (`EADDRNOTAVAIL` on
// connect and listen). Here an app keeps one server and a keep-alive agent for the length of a test, so its requests reuse a connection.
// After each test the idle connections are closed with a reset, which leaves no port in TIME_WAIT. Two apps never share a connection.
// Only a server that is not listening yet, as supertest makes for an app, is replaced; one a test started itself is left alone.
interface Shared { server: http.Server; agent: http.Agent }
const shared = new Map<unknown, Shared>();

function sharedFor(app: http.RequestListener): Shared {
  let s = shared.get(app);
  if (!s) {
    s = { server: http.createServer(app), agent: new http.Agent({ keepAlive: true }) };
    s.server.keepAliveTimeout = 0; // the server never closes an idle connection, so a request cannot be sent on one that is closing
    s.server.listen(0);
    shared.set(app, s);
  }
  return s;
}

const serverAddress = supertest.Test.prototype.serverAddress;
supertest.Test.prototype.serverAddress = function (server, path) {
  // supertest has already wrapped the app in an http.Server that is not listening; its one request listener is the app.
  if (!(server instanceof http.Server) || server.listening) return serverAddress.call(this, server, path);
  const [app, ...more] = server.listeners('request') as http.RequestListener[];
  if (!app || more.length) return serverAddress.call(this, server, path);
  const s = sharedFor(app);
  this.agent(s.agent);
  return serverAddress.call(this, s.server, path);
};

/** Closes what no request is using. A connection still in use (a stream a test left open) stays, and is looked at again after the next test. */
function closeIdle(): void {
  for (const [app, s] of shared) {
    for (const socket of Object.values(s.agent.freeSockets).flat()) socket?.resetAndDestroy();
    if (Object.keys(s.agent.sockets).length || Object.keys(s.agent.requests).length) continue;
    s.server.close();
    shared.delete(app);
  }
}
afterEach(closeIdle);
afterAll(closeIdle);
