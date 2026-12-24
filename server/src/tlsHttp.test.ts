// Reporters over HTTP (#577, T11, #683): the HTTP listener refuses the routes a reporter calls, from every address, once a server has sign-in.
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from './logging/logger.js';
import { isRenewRoute, isReporterRoute, REPORTER_NEEDS_CERTIFICATE, reporterHttpGate, trimTrailingSlashes } from './tlsHttp.js';

const logger = createLogger({ format: 'json', write: () => {} });

describe('isReporterRoute', () => {
  it('knows the routes the mod calls, and not the ones the console calls', () => {
    for (const [m, p] of [
      ['POST', '/api/fleet/report'],
      ['POST', '/api/fleet/report/'],
      ['POST', '/API/Fleet/Report'],
      ['POST', '/api/fleet/hook'],
      ['GET', '/api/fleet/sessions/s1/peers'],
      ['POST', '/api/fleet/sessions/s1/peers/messages'],
      ['POST', '/api/fleet/sessions/s1/peers/access'],
      ['POST', '/api/fleet/sessions/s1/peers/requests/r1'],
      ['POST', '/api/fleet/sessions/s1/peers/deliveries/d1/result'],
      ['PUT', '/api/fleet/sessions/s1/diffs/r1'],
      ['PUT', '/api/fleet/sessions/s1/asks/a1'],
      ['GET', '/api/fleet/sessions/s1/asks/a1/answer'],
      ['POST', '/api/fleet/sessions/s1/asks/a1/close'],
      ['POST', '/api/fleet/sessions/s1/deliveries/d1/result'],
      ['POST', '/api/fleet/sessions/s1/recording'],
    ]) {
      expect(isReporterRoute(m, p), `${m} ${p}`).toBe(true);
    }
    for (const [m, p] of [
      ['GET', '/api/fleet/state'],
      ['GET', '/api/fleet/stream'],
      ['GET', '/api/fleet/sessions/s1'],
      ['DELETE', '/api/fleet/sessions/s1'],
      ['GET', '/api/fleet/peers/traffic'],
      ['POST', '/api/admin/unlock'],
      ['GET', '/'],
    ]) {
      expect(isReporterRoute(m, p), `${m} ${p}`).toBe(false);
    }
  });
});

function appWith(o: { signedIn?: boolean } = {}) {
  const app = express();
  app.set('trust proxy', true);
  const refused: Array<[string | null, string]> = [];
  const tokens: Array<[string, string | null, string]> = [];
  app.use(reporterHttpGate({ signedIn: () => o.signedIn ?? true, logger, rejected: (s, r) => refused.push([s, r]), refusedToken: (t, s, r) => tokens.push([t, s, r]) }));
  app.all('/{*splat}', (_req, res) => void res.json({ ok: true }));
  return { app, refused, tokens };
}

describe('reporterHttpGate', () => {
  it('refuses a reporter route over HTTP and says what to do', async () => {
    const { app, refused } = appWith();
    const res = await request(app).post('/api/fleet/report').set('X-Forwarded-For', '10.0.0.5');
    expect(res.status).toBe(403);
    expect(res.body.error).toBe(REPORTER_NEEDS_CERTIFICATE);
    expect(res.body.error).toMatch(/reporter config/);
    expect(refused[0]).toEqual(['10.0.0.5', expect.stringContaining('over HTTPS')]);
    expect((await request(app).post('/api/fleet/hook').set('X-Forwarded-For', '10.0.0.5')).status).toBe(403);
  });

  it('refuses a reporter on loopback too: there is no loopback exception (#683)', async () => {
    const { app } = appWith();
    expect((await request(app).post('/api/fleet/report')).status).toBe(403);
    expect((await request(app).post('/api/fleet/report').set('X-Forwarded-For', '127.0.0.1')).status).toBe(403);
    expect((await request(app).post('/api/fleet/report').set('X-Forwarded-For', '::1')).status).toBe(403);
  });

  it('refuses whether or not the HTTPS listener runs: with it down there is still no token to fall back to', async () => {
    // The gate knows nothing of the listener, so a server that could not start TLS refuses the same.
    const { app } = appWith();
    expect((await request(app).post('/api/fleet/sessions/s1/recording').set('X-Forwarded-For', '10.0.0.5')).status).toBe(403);
  });

  it('hands the token header of a refused request to refusedToken, with the source and the reason, and only when there is one (#684)', async () => {
    const { app, tokens } = appWith();
    await request(app).post('/api/fleet/report').set('X-Forwarded-For', '10.0.0.5').set('X-Podium-Token', 'pdm_abc_secret');
    await request(app).post('/api/fleet/report').set('X-Forwarded-For', '10.0.0.6');
    expect(tokens).toEqual([['pdm_abc_secret', '10.0.0.5', expect.stringContaining('over HTTPS')]]);
  });

  it('leaves the console alone', async () => {
    const { app } = appWith();
    expect((await request(app).get('/api/fleet/state').set('X-Forwarded-For', '10.0.0.5')).status).toBe(200);
    expect((await request(app).post('/api/admin/unlock')).status).toBe(200);
  });

  it('refuses nothing on a server with no sign-in, which takes a report from anyone', async () => {
    const { app } = appWith({ signedIn: false });
    expect((await request(app).post('/api/fleet/report').set('X-Forwarded-For', '10.0.0.5')).status).toBe(200);
  });

  it('never refuses a request that came in over TLS', () => {
    const gate = reporterHttpGate({ signedIn: () => true, logger });
    let called = false;
    const req = { method: 'POST', path: '/api/fleet/report', ip: '10.0.0.5', socket: { encrypted: true } };
    gate(req as never, {} as never, () => (called = true));
    expect(called).toBe(true);
  });
});

describe('trailing slashes (S8786)', () => {
  // `/\/+$/` took 3.4 s on 100000 slashes and a final character, and 13.8 s on 200000 (quadratic); the loop takes well under a millisecond.
  const ms = (run: () => void): number => {
    const t = process.hrtime.bigint();
    run();
    return Number(process.hrtime.bigint() - t) / 1e6;
  };

  it('trims a long run of slashes in linear time, followed by another character', () => {
    const path = `${'/'.repeat(100000)}x`;
    expect(ms(() => isReporterRoute('POST', path))).toBeLessThan(250);
    expect(ms(() => isRenewRoute(path))).toBeLessThan(250);
  });

  it('trims every trailing slash and only those', () => {
    expect(trimTrailingSlashes('/a//')).toBe('/a');
    expect(trimTrailingSlashes('//')).toBe('');
    expect(trimTrailingSlashes('/a/b')).toBe('/a/b');
    expect(trimTrailingSlashes('')).toBe('');
    expect(isRenewRoute('/API/reporter/renew//')).toBe(true);
    expect(isRenewRoute('/api/reporter/renew/x')).toBe(false);
  });
});
