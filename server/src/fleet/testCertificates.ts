// A stand-in for the client certificate a reporter presents on the reporter port, for tests that run the routers in process (#683).
// The routes a reporter calls take a certificate and nothing else, and a supertest request has no TLS socket. This stamps the
// socket the way Node would after a verified handshake, with a certificate row the store holds, so `certAuth` runs for real:
// the row lookup, the revoke, the dates and the issuer checks all apply. Production code never reads the header the stamp is
// chosen by; a test names the person it speaks for by the token the person was made with.
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { PeopleStoreApi, PersonCertsApi } from '../storage/types.js';
import { parsePersonToken, tokenMatches } from './tokens.js';

/** The issuer every stand-in certificate names. */
const ISSUER = 'test-ca';
/** A stand-in never expires, so a test with a clock of its own cannot run past it. */
const FOREVER = '2100-01-01T00:00:00.000Z';

/** What `createFleetRouter` takes as `certs`, and the middleware that stamps the socket. Mount `stamp` on the app before the router. */
export interface StandInCertificates {
  certs: { store: PersonCertsApi; trustedIssuers: () => string[] };
  stamp: RequestHandler;
}

/**
 * Makes a person hold a live stand-in certificate, once, and returns its fingerprint. The stamp does this for every person a
 * test presents; call it directly to revoke or inspect one.
 */
async function ensureStandInCertificate(store: PersonCertsApi, personId: number, now = Date.now()): Promise<string> {
  const current = await store.current(personId);
  if (current) return current.fingerprint;
  const fingerprint = `standin-${personId}`;
  await store.replace(personId, { cert: `-----BEGIN CERTIFICATE-----\n${fingerprint}\n-----END CERTIFICATE-----\n`, info: { fingerprintSha256: fingerprint, serial: String(personId), notBefore: '1970-01-01T00:00:00.000Z', notAfter: FOREVER } as never, issuerFingerprint: ISSUER }, now);
  return fingerprint;
}

/**
 * One call for a test's app: mounts the stamp on `app` and returns the `certs` option for the router, so a router that
 * is built as `createFleetRouter(fleet, { ...standIn(app, storage), token, people })` takes a person by their token as a reporter with a certificate.
 */
export function standIn(app: { use: (h: RequestHandler) => unknown }, s: { people: PeopleStoreApi; personCerts: PersonCertsApi }, now?: () => number): Pick<StandInCertificates, 'certs'> {
  const c = standInCertificates({ people: s.people, store: s.personCerts, now });
  app.use(c.stamp);
  return { certs: c.certs };
}

/**
 * The stand-in for a reporter that holds a certificate. A request that names a person by their token (`X-Podium-Token`, which
 * the routes themselves ignore) is stamped with that person's certificate. A request that names nobody, or names someone the store does
 * not know, is stamped with nothing, so it reaches the route as a connection with no certificate.
 */
export function standInCertificates(deps: { people: PeopleStoreApi; store: PersonCertsApi; now?: () => number }): StandInCertificates {
  const stamp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // Requests share a connection (testSetup.ts), so the stamp goes with its request: what runs before the stamp never sees the last one.
    const { socket } = req;
    res.once('close', () => {
      for (const k of ['encrypted', 'authorized', 'getPeerCertificate']) Reflect.deleteProperty(socket, k);
    });
    try {
      const given = req.get('x-podium-token');
      const parsed = given ? parsePersonToken(given) : null;
      const person = parsed ? await deps.people.findByKeyId(parsed.keyId) : undefined;
      if (given && person && tokenMatches(given, person.tokenHash) && person.revokedAt === null) {
        const fingerprint = await ensureStandInCertificate(deps.store, person.id, deps.now?.());
        Object.assign(req.socket, { encrypted: true, authorized: true, getPeerCertificate: () => ({ fingerprint256: fingerprint }) });
      } else {
        Object.assign(req.socket, { encrypted: false });
      }
      next();
    } catch (err) {
      next(err);
    }
  };
  return { certs: { store: deps.store, trustedIssuers: () => [ISSUER] }, stamp };
}
