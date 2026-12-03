// Reporters over HTTP (#577, T11, #683). A reporter connects with a certificate on the reporter port and nothing else, so the HTTP
// listener never serves the routes a reporter calls once a server has sign-in: no Admin setting allows it and loopback is no exception.
// The console is never touched, so an Admin can always sign in.
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Logger } from './logging/logger.js';
import { REPORTER_ROUTES as REPORTER_ROUTE_TEMPLATES } from '../../plugin/core/tls/routes.mjs';

/**
 * The calls the mod makes, each behind the reporter's credential: reports, hooks, and the held requests for peers and answers.
 * The list is `plugin/core/tls/routes.mjs`, the one copy the mod's helper forwards from and this gate matches against (#668, #948).
 */
const REPORTER_ROUTES: Array<[string, RegExp]> = REPORTER_ROUTE_TEMPLATES.map(([method, path]) => [method, new RegExp(`^${path.replaceAll(':id', '[^/]+')}$`)]);

/** `s` without the `/` characters at its end. A loop, not `/\/+$/`, which is quadratic on a long run of slashes followed by another character. */
export const trimTrailingSlashes = (s: string): string => {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
};

/** Express routes case-insensitively and ignores one trailing slash, so the match must too, or `/API/fleet/report/` would slip past the gate. */
export const isReporterRoute = (method: string, path: string): boolean => {
  const p = trimTrailingSlashes(path.toLowerCase());
  return REPORTER_ROUTES.some(([m, re]) => m === method && re.test(p));
};

/** `POST /api/reporter/renew`, matched the way Express does (case-insensitive, one trailing slash ignored). */
export const isRenewRoute = (path: string): boolean => trimTrailingSlashes(path.toLowerCase()) === '/api/reporter/renew';

/** Whether a request came in over the HTTPS listener (the socket, never a forwarded header). */
const isEncrypted = (req: Pick<Request, 'socket'>): boolean => (req.socket as { encrypted?: boolean }).encrypted === true;

/** What a reporter is told when it presents anything but a certificate: what to do, in words the reporter shows as they are (SPEC 6, #683). */
export const REPORTER_NEEDS_CERTIFICATE = 'reporters connect with a reporter config over HTTPS on the reporter port; a token is not accepted (Admin > People makes the config, or: podiumctl person add <name>)';

export interface ReporterHttpGateOptions {
  /** Whether the server has sign-in (a token is configured). A server with none takes reports from anyone and refuses nothing. Read each time. */
  signedIn: () => boolean;
  logger: Logger;
  /** Told of every refusal, for the Reporters page's rejected list. */
  rejected?: (source: string | null, reason: string) => void;
  /** Told of the `X-Podium-Token` a refused request carried, with its source and the reason, so the person it belongs to can be told (#684). The gate runs before sign-in, so it cannot say whose it is; the caller checks the token. Never logged here. */
  refusedToken?: (token: string, source: string | null, reason: string) => void;
}

export function reporterHttpGate(o: ReporterHttpGateOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (isEncrypted(req) || !isReporterRoute(req.method, req.path) || !o.signedIn()) return next();
    // `req.ip` follows X-Forwarded-For only from a hop named in PODIUM_TRUST_PROXY (#305), so a header cannot claim a source.
    const ip = req.ip ?? '';
    o.logger.warn('tls.http_refused', `podium: refused ${req.method} ${req.path} from ${ip || 'unknown'} over HTTP: ${REPORTER_NEEDS_CERTIFICATE}`, { route: req.path, method: req.method, status: 403, source: ip || null });
    o.rejected?.(ip || null, REPORTER_NEEDS_CERTIFICATE);
    const token = req.get('x-podium-token');
    if (token) o.refusedToken?.(token, ip || null, REPORTER_NEEDS_CERTIFICATE);
    res.status(403).json({ ok: false, error: REPORTER_NEEDS_CERTIFICATE, path: '$' });
  };
}
