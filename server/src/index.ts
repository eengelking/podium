import { config as loadEnv } from "dotenv";
import os from "node:os";
import path from "node:path";
import { repoRoot } from "./serverRoot.js";

const REPO_ROOT = repoRoot(import.meta.url);
// quiet: dotenv 17 and later print an "injected env" line at startup, which the logger's text output pins (#11).
loadEnv({ path: path.join(REPO_ROOT, ".env"), quiet: true });

import fs from "node:fs";
import http from "node:http";
import express from "express";
import { createRouter } from "./routes.js";
import { dataDir, openStorageTarget } from "./storage/index.js";
import { databaseAtStart } from "./dbStart.js";
import { configFromEnv, Fleet } from "./fleet/fleet.js";
import { createFleetRouter } from "./fleet/routes.js";
import { reportDepsOf } from "./fleet/reportDeps.js";
import { createAdminRouter } from "./admin/adminRouter.js";
import { Lockout } from "./fleet/lockout.js";
import { failureLimiter, parseFailureLimit } from "./failureLimiter.js";
import { parseCompression } from "./compress.js";
import { serveSpa } from "./spa.js";
import { readTestTimings } from "./testTimings.js";
import { createRespondBridge } from "./fleet/respondBridge.js";
import { purgeStored, retainStored, startSweeper } from "./fleet/sweeper.js";
import { REPORTER_SUPPORT } from "./fleet/compat.js";
import { createServerLogging } from "./logging/setup.js";
import { requestLog } from "./logging/requestLog.js";
import { inlineScriptHashes, securityHeaders } from "./securityHeaders.js";
import { hostCheck, parseAllowedHosts } from "./hostCheck.js";
import { createPlainHttpWatch } from "./plainHttp.js";
import { parseTrustProxy } from "./trustProxy.js";
import { tlsDir, warnIfTlsNotPersistent } from "./tlsStorage.js";
import { createReporterRenewRouter } from "./tlsReporterRenew.js";
import { publicTlsPort, startTls } from "./tlsServer.js";
import { holdSignalsDuringStart } from "./startupSignals.js";
import { TlsBoot } from "./tlsBoot.js";
import { LiveTlsSettings } from "./tlsLive.js";
import { createTlsStatusRouter } from "./tlsStatus.js";
import { reporterHttpGate } from "./tlsHttp.js";
import { refusedTokenNoter } from "./fleet/refusedToken.js";
import { RESPOND } from "./storage/rows.js";
import { startUpdateCheck } from "./fleet/updateCheck.js";
import { openWithVersionRecord } from "./versionRecord.js";

const PORT = process.env.PORT ? Number(process.env.PORT) : 4317;
const HOST = process.env.HOST || "127.0.0.1";
// DATA_DIR (PODIUM_DATA_DIR, else the folder of a file-based database) is where the TLS folder lives. Reading it reads PODIUM_DB, so an unknown kind throws here, before anything else.
const DATA_DIR = dataDir(process.env);
const TOKEN = process.env.PODIUM_TOKEN || null;

// Logging (#140): levels, a text or JSON format, and optional shipping to a central platform such as VictoriaLogs.
const logging = createServerLogging(process.env, { secrets: TOKEN ? [TOKEN] : [] });
const { logger } = logging;

// Reaching the database at start (#1624, SPEC 7.2): PODIUM_DB and PODIUM_DB_PASSWORD_FILE are read once, and a database on the network is
// waited for until it answers, before anything migrates or listens. A refused setting, a database that refuses the connection for good, or
// one that does not answer in time is logged in one line, without a password, and the server exits non-zero. DB_PATH is the label (a plain
// path as given, or `host:port/dbname` for a database on the network, never a user or a password), which only names the database in the log
// and the health check.
const DB_SPEC = await databaseAtStart(process.env, logger).catch(async (err: Error) => {
  logger.error("db.start_failed", `podium: ${err.message}; Podium will not start`, { code: (err as { code?: string }).code ?? "DB_CONFIG", reason: err.message });
  await logging.close(1000);
  process.exit(1);
});
const DB_PATH = DB_SPEC.label;
// A short hand-set secret can be guessed (#255); `podiumctl` makes a 192-bit one. Never print the secret.
if (TOKEN && TOKEN.length < 24) {
  logger.warn("server.weak_token", `podium: PODIUM_TOKEN is only ${TOKEN.length} characters; use at least 24 (podiumctl makes a long one for you)`, { length: TOKEN.length });
}

warnIfTlsNotPersistent({ dataDir: DATA_DIR, logger });

// The end-to-end suite shortens the idle, lock and read-notice times behind PODIUM_TEST_TIMINGS=1 (#791, #1623, DECISIONS 50); a real server never sets it.
// They are read before the storage is opened and the fleet is built, because the reporting threshold is the storage's and the read window is the fleet's.
const testTimings = readTestTimings(process.env, logger);
const fleetConfig = { ...configFromEnv(process.env, { home: os.homedir(), dbPath: DB_PATH, dbKind: DB_SPEC.kind }), readLiveMs: testTimings.readLiveMs };
// The data folder keeps the version that last migrated the data, for `podiumctl backup` (#1392). It is written only once every
// database is open: the Fleet opens the Activity history's, which an adapter may keep apart and migrate only then.
const { storage, fleet } = await openWithVersionRecord(DATA_DIR, DB_SPEC, logger, async () => {
  // A real server sets no test timing, so `reportingMs` is undefined and the storage keeps its 2-minute reporting threshold (#1623).
  const storage = await openStorageTarget(DB_SPEC, { reportingMs: testTimings.reportingMs });
  // The Activity history lives in its own file beside the database (#432), opened by the storage; nothing is written to it under the default policy.
  const fleet = new Fleet(storage, fleetConfig, Date.now, logger, { authOn: TOKEN !== null, secret: TOKEN });
  // The live set is read from the database before anything listens or sweeps.
  await fleet.init();
  return { storage, fleet };
});
// The brain's search index is built from the store in steps that give the event loop back (#1399); a search says `indexing` until it is done.
void fleet.brainSearch.start().catch(() => undefined);
// Chat's search index (#1036) reads a conversation the first time a search needs it; this starts its check of what it holds against the store every 10 minutes.
fleet.chatSearch.start();
const people = storage.people;
const tlsSettings = new LiveTlsSettings(storage.tlsSettings, storage.tx);
// The TLS settings are read synchronously (by the renewer and the issuer); load them before anything listens.
await tlsSettings.load();
// Holds the listener from the turn it starts serving (tlsBoot.ts).
const tlsBoot = new TlsBoot();
// People's client certificates (#583). A certificate is trusted only if the running CA issued it; both read the listener when asked, since it starts after this.
const personCerts = storage.personCerts;
const trustedIssuers = () => tlsBoot.listener?.trust.trustedIssuers() ?? [];
// What signs a person's certificate, for the Admin and for a reporter renewing its own. Its lifetime is tls.reporter.lifetimeDays.
// TLS is always on (#683) and the console's port opens only after the listener is adopted, so it is there whenever a route calls this.
const personIssuer = () => ({ dir: tlsDir(DATA_DIR), port: publicTlsPort(process.env.PODIUM_TLS_PUBLIC_PORT, tlsBoot.listener!.port), caCerts: () => [tlsBoot.listener!.trust.currentCa()], rotation: () => tlsBoot.listener!.trust.deliverable(), days: tlsSettings.getReporter().lifetimeDays });
const reporters = storage.reporters;
const stopSweeper = startSweeper(
  fleet,
  undefined,
  logger,
  () => retainStored(storage, logger, Date.now(), () => void fleet.brainChanged([]), (expired) => fleet.offersLapsed(expired)),
  // The same 5-minute run purges session recordings (#353), each on its own so one failing does not stop the other.
  () => purgeStored(fleet.activityHistory, fleet.recordings, people, logger, Date.now()),
);
// The release check (#499): once a day, and only while the Admin's Release check switch is on.
const stopUpdateCheck = startUpdateCheck(fleet.updates);

const app = express();
app.disable("x-powered-by");
// Off unless the owner names the proxy hops to trust, so a client cannot choose its own source address (#305).
app.set("trust proxy", parseTrustProxy(process.env.PODIUM_TRUST_PROXY));
const frontendDist = path.join(REPO_ROOT, "frontend", "dist");
// The page's one inline script (it sets the theme before first paint) is allowed by hash; no other inline script runs (#249).
let pageScripts: string[] = [];
const pagePath = path.join(frontendDist, "index.html");
// With no built UI (the server alone, or the dev server serving the UI) there is no page to allow scripts for.
if (fs.existsSync(pagePath)) {
  try {
    pageScripts = inlineScriptHashes(fs.readFileSync(pagePath, "utf8"));
  } catch (err) {
    logger.warn("server.csp", `podium: no inline script allowed by the content security policy: ${(err as Error).message}`, { reason: (err as Error).message });
  }
}
// First, ahead of every route: a name that is not ours is a page on another site rebound to this address (#256).
app.use(hostCheck({ bind: HOST, allowed: parseAllowedHosts(process.env.PODIUM_ALLOWED_HOSTS), logger }));
app.use(securityHeaders({ scriptHashes: pageScripts }));
// A server with sign-in refuses the routes a reporter calls over HTTP, from every address, loopback included: a reporter uses a certificate (#683).
app.use(reporterHttpGate({ signedIn: () => TOKEN !== null, logger, refusedToken: refusedTokenNoter({ people, reporters, logger }), rejected: (source, reason) => void reporters.rejected(source, reason, Date.now()).catch((err: Error) => logger.warn("reporters.reject_note_failed", `podium: could not note a refused reporter request: ${err.message}`, { reason: err.message })) }));
app.use(requestLog(logger));
// Five wrong credentials from one address lock it out of Admin's unlock and the sign-in to respond together (#206).
const lockout = new Lockout(Date.now, undefined, testTimings.lockMs);
// Admin opens without a second sign-in for a browser already signed in to respond as an Administrator (#215).
const respondBridge = createRespondBridge();
// Responding over plain HTTP beyond loopback sends the sign-in unencrypted: say so, never block (#306).
const plainHttp = createPlainHttpWatch({ bind: HOST, respondOn: () => fleet.features.featureOn(RESPOND), logger });
// Failed requests from one address are limited ahead of every /api route; successful ones are never counted. PODIUM_FAILURE_LIMIT raises it.
app.use("/api", failureLimiter({ logger, max: parseFailureLimit(process.env.PODIUM_FAILURE_LIMIT) }));
app.use("/api/fleet", createFleetRouter(fleet, { token: TOKEN, people, reporters, logger, lockout, signInIdleMs: testTimings.signInIdleMs, signInCheckMs: testTimings.signInCheckMs, respondBridge, onSignIn: plainHttp.onSignIn, certs: { store: personCerts, trustedIssuers }, compression: parseCompression(process.env.PODIUM_COMPRESSION) }));
// A reporter renews its own certificate, authenticated by the one it holds (#585).
app.use("/api/reporter", createReporterRenewRouter({ certs: personCerts, people, tx: storage.tx, logger, now: Date.now, settings: () => tlsSettings.getReporter(), trustedIssuers, issuer: personIssuer }));
app.use("/api/admin", createAdminRouter({ secret: TOKEN, storage, people, credentials: fleet.credentials, projects: storage.projects, brainAdmin: fleet.brainAdmin, onBrainAccessChanged: () => fleet.brainAccessChanged(), onGroupsChanged: () => void fleet.groupsChanged(), onGroupNoticesChanged: () => fleet.groupNotices.changed(), onAccessNoticesChanged: () => fleet.accessNotices.changed(), onAsksEnded: (projectId, asks, appointed) => fleet.projectAsksEnded(projectId, asks, appointed), reporters, peers: fleet.peers, chat: fleet.chat.settings, stopOwed: (admin, ownerId, kind, what) => fleet.chat.stopOwed(admin, ownerId, kind, what), noteConversationRead: (viewer, a, b) => fleet.chat.noteConversationRead(viewer, a, b), requestReads: fleet.requestReads, activityHistory: { history: fleet.activityHistory, settings: fleet.activityHistorySettings }, onActivityHistoryChanged: () => void fleet.activityHistoryChanged(), adminActs: fleet.adminActs, recordings: { service: fleet.recordings, settings: fleet.recordingSettings, changed: (sid) => fleet.recordingChanged(sid) }, logRetainMs: fleetConfig.retention.adminLogMs, wall: fleet.wall, prices: fleet.prices, features: fleet.features, reports: reportDepsOf(fleet), certificates: { settings: tlsSettings, renewer: () => tlsBoot.listener!.renewer, rotation: () => tlsBoot.listener!.rotation, people: { store: personCerts, issuer: personIssuer } }, logger, lockout, idleMs: testTimings.adminIdleMs, respondBridge, onRespondOn: plainHttp.onFlagOn }));
// The header's certificate countdown: the dates and a few flags, no token, like the other reads the console makes (T8).
app.use("/api/tls", createTlsStatusRouter({ view: () => tlsBoot.listener!.renewer.statusView() }));
app.use(createRouter());

serveSpa(app, frontendDist, {}, parseCompression(process.env.PODIUM_COMPRESSION));

// Built-in TLS (#577): HTTPS on a second port serves the reporter routes, always (#683, DECISIONS 87: there is no way to turn it off). It is
// started before the console opens, because Podium never runs without it: when the CA or the serving certificate cannot be made (OpenSSL
// missing, a folder that cannot be written), startTls has logged the error with its code and the cause, and the process exits non-zero.
// A signal that arrives while the CA is being made is held until it is written (startupSignals.ts), and then stops the server cleanly below.
const startHold = holdSignalsDuringStart(process, (event, signal) => logger.info(event, `Received ${signal} while starting; stopping as soon as TLS is made`, { signal }));
const tlsListener = await startTls({ settings: () => tlsSettings.get(), env: process.env, app, dataDir: DATA_DIR, bind: HOST, httpPort: PORT, allowedHosts: parseAllowedHosts(process.env.PODIUM_ALLOWED_HOSTS), logger }).catch((err: Error) => {
  logger.error("tls.failed", `podium: TLS is not started: ${err.message}; Podium will not start without TLS`, { code: "TLS_CERTIFICATE", reason: err.message });
  return null;
});
startHold.release();
const stoppedDuringStart = startHold.received();
if (!tlsListener || stoppedDuringStart) {
  // Either TLS could not start (exit 1) or a signal asked to stop while it was being made (exit 0): the HTTP listener never opens, and the
  // reporter listener, if it came up, and the databases close first.
  tlsListener?.server.close();
  fleet.close();
  await storage.close().catch(() => undefined);
  await logging.close(1000);
  process.exit(tlsListener ? 0 : 1);
}
tlsBoot.adopt(tlsListener);

// http.createServer(app).listen is what Express 4's app.listen did. Express 5's also hands a listen error to the callback, which would
// log "listening" for a port that is taken and leave the process running; here the error stays uncaught and stops the process (#392).
const server = http.createServer(app).listen(PORT, HOST, () => {
  // The settings an agent needs to read a deployment; never the token, a header value or a ship URL's password.
  const s = logging.settings;
  logger.info("server.start", `Podium server listening on http://${HOST}:${PORT}`, {
    bind: HOST,
    port: PORT,
    db_path: DB_PATH,
    db_kind: DB_SPEC.kind,
    auth: TOKEN !== null,
    node_version: process.version,
    reporter_support: Object.entries(REPORTER_SUPPORT).map(([name, r]) => `${name} ${r.min} to ${r.max}`).join(", "),
    log_level: s.level,
    log_format: s.format,
    log_shipping: s.shipping,
    log_ship_endpoint: s.shipEndpoint,
    log_ship_buffer: s.shipBuffer,
    stale_after_ms: fleetConfig.staleAfterMs,
    hook_stale_after_ms: fleetConfig.hookStaleAfterMs,
    drop_after_ms: fleetConfig.dropAfterMs,
    linger_ms: fleetConfig.lingerMs,
    detached_hide_after_ms: fleetConfig.detachedHideAfterMs,
    retain_samples_ms: fleetConfig.retention.samplesMs,
    retain_events_ms: fleetConfig.retention.eventsMs,
    retain_sessions_ms: fleetConfig.retention.sessionsMs,
    retain_admin_log_ms: fleetConfig.retention.adminLogMs,
    retain_rollup_ms: fleetConfig.retention.rollupMs,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  logger.info("server.console", `Podium fleet console: http://${HOST}:${PORT}/#/  (database ${DB_PATH})`, { url: `http://${HOST}:${PORT}/#/` });
  plainHttp.atStart();
});

let closing = false;
function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  logger.info("server.stop", `Received ${signal}, shutting down`, { signal });
  stopSweeper();
  stopUpdateCheck();
  fleet.close();
  tlsBoot.listener?.server.close();
  server.close(() => {
    // Messages and writes already asked for finish before the databases close; the storage closes both files, each after its own queue is drained.
    void fleet.flush().then(() => storage.close()).catch(() => undefined).then(() => {
      // The last lines (this shutdown among them) go out before the process does, for at most a second.
      void logging.close(1000).finally(() => process.exit(0));
    });
  });
  // SSE sockets were ended above; anything still open after 2 s is cut.
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
