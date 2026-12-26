// supertest opens a server and a connection for every request and closes both, which leaves a port in TIME_WAIT for 30 s each time.
// A whole run did that some 20,000 times and used up macOS's 16,384 local ports (EADDRNOTAVAIL). testSetup.ts keeps one server and
// its idle connections for each app during a test, and closes them after it with a reset, which leaves nothing in TIME_WAIT.
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import net from 'node:net';
import express from 'express';
import request from 'supertest';

/** An app that records the server's side of each request's connection. */
function recording() {
  const app = express();
  const sockets: net.Socket[] = [];
  app.use((req, _res, next) => {
    sockets.push(req.socket);
    next();
  });
  app.get('/', (_req, res) => void res.json({ ok: true }));
  app.post('/', express.json(), (req, res) => void res.json(req.body));
  return { app, sockets };
}

describe('supertest requests reuse a connection', () => {
  it('sends every request to one app over one connection, on one port', async () => {
    const { app, sockets } = recording();
    for (let i = 0; i < 5; i++) expect((await request(app).get('/')).body).toEqual({ ok: true });
    expect((await request(app).post('/').send({ a: 1 })).body).toEqual({ a: 1 });
    expect((await request.agent(app).get('/')).status).toBe(200);
    expect(sockets).toHaveLength(7);
    expect(new Set(sockets).size).toBe(1);
  });

  it('gives requests made at the same time a connection each', async () => {
    const { app, sockets } = recording();
    await Promise.all([1, 2, 3].map(() => request(app).get('/')));
    expect(new Set(sockets).size).toBe(3);
  });

  it('never shares a connection between two apps', async () => {
    const a = recording();
    const b = recording();
    await request(a.app).get('/');
    await request(b.app).get('/');
    await request(a.app).get('/');
    expect(new Set(a.sockets).size).toBe(1);
    expect(a.sockets).not.toContain(b.sockets[0]);
  });
});

describe('a connection ends with its test', () => {
  const { app, sockets } = recording();
  const reset: (number | undefined)[] = [];
  const resetAndDestroy = net.Socket.prototype.resetAndDestroy;
  let port: number | undefined;

  beforeAll(() => {
    net.Socket.prototype.resetAndDestroy = function (this: net.Socket) {
      reset.push(this.localPort);
      return resetAndDestroy.call(this);
    };
  });

  it('is open while the test runs', async () => {
    await request(app).get('/');
    port = sockets[0].remotePort;
    expect(sockets[0].destroyed).toBe(false);
    expect(reset).toEqual([]);
  });

  it('is reset afterward, not closed, so its port is free at once, and the app can be used again', async () => {
    await expect.poll(() => sockets[0].destroyed).toBe(true);
    expect(reset).toEqual([port]);
    expect((await request(app).get('/')).status).toBe(200);
    expect(sockets[1]).not.toBe(sockets[0]);
  });

  afterAll(async () => {
    net.Socket.prototype.resetAndDestroy = resetAndDestroy;
    expect((await request(app).get('/')).status).toBe(200); // a request in a hook works too
  });
});
