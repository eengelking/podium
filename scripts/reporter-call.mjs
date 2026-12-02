#!/usr/bin/env node
// A reporter's way in for the scripts that seed, load or probe a throwaway server (#683): a person's reporter config file, over mutual
// TLS on the reporter port. A reporter has no token path any more, so a script that stands in for one holds a person's config as the mod does.
// Two ways to get a client:
//   reporterClient(configText)        a config the script already holds (one its own throwaway server just made for a person it added)
//   reporterFor(argv, { url })        the config a person already has, found the way a reporter finds it (`--config <file>`, else
//                                     PODIUM_REPORTER_CONFIG, else the current context or the newest file in ~/.podium/), or, with
//                                     `--open`, a plain HTTP client for a throwaway server started with no sign-in.
// A script that cannot get a usable client stops before it sends anything, with an explanation (ReporterSetupError), and so does one whose
// server does not trust the certificate. Nothing here retries.
import fs from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { findConfig } from '../plugin/core/tls/findConfig.ts';
import { podiumHome, resolveHome } from '../plugin/core/tls/reporterConfig.ts';
import { StartError, parseConfig, readConfig } from '../plugin/core/tls/config.mjs';

const HELP = `Usage: import { reporterClient, reporterFor, exitOnSetupError, reporterOptionsHelp } from './reporter-call.mjs'
reporterFor(argv, { url }) finds the person's reporter config (--config <file>, else PODIUM_REPORTER_CONFIG, else the current context or the newest
reporter-config-*.pem in ~/.podium/) and returns { call(method, path, body, headers), user, open, close }; with --open it returns a plain HTTP client
for a server with no sign-in. It stops with a ReporterSetupError, before anything is sent, when there is no usable config, when the config is for
another server than --url, or when the server does not trust the certificate. exitOnSetupError(err) prints that error and exits 2.
reporterClient(configText, { server, keepAlive, timeoutMs }) is the same client for a config text a script already holds.
A call answers { status, body } with the body parsed as JSON when it is.`;

/** The lines a script's own --help shows for the two options this module reads. `open` adds --open, for a script that can report to a server with no sign-in. */
export function reporterOptionsHelp({ open = true } = {}) {
  return [
    '  --config FILE  the reporter config of the person to report as (default: PODIUM_REPORTER_CONFIG, else the current context or the newest',
    '                 reporter-config-*.pem in ~/.podium/). It must be issued by THIS server: a throwaway server has its own CA, and a config from',
    '                 another server is refused at the TLS handshake. Get one with Admin > People > Reissue config or `podiumctl person add <name>`.',
    '  --reporter-url URL  the reporter port to report to (default: the host of --url, on the port after it, which is how a throwaway server is started:',
    '                 PORT=n, PODIUM_TLS_PORT=n+1). The config must name that same address, or the script stops: a config for another server on this',
    '                 machine (such as the one you use) must never receive a demo. Pass it to choose the address on purpose.',
    ...(open ? ['  --open         report over plain HTTP, with no certificate, to a throwaway server started with no sign-in (PODIUM_TOKEN empty)'] : []),
  ].join('\n');
}

/** A problem the person can fix, explained in full. The message is what the script prints; nothing was sent. */
export class ReporterSetupError extends Error {}

const HOW_TO_GET = 'To get a config: Admin > People > Reissue config in the console, or `podiumctl person add <name>` for a new person. Then pass the file with --config <file> or set PODIUM_REPORTER_CONFIG.';

/** The value after `--name` or in `--name=value`; null when the option is not there. */
export function optionValue(argv, name) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name) return argv[i + 1] ?? null;
    if (argv[i].startsWith(`${name}=`)) return argv[i].slice(name.length + 1);
  }
  return null;
}

/** `node:fs` as findConfig reads it. */
const nodeSource = (env) => ({
  env: { get: async (n) => env[n] },
  fs: {
    read: (p) => readFile(p, 'utf8'),
    list: async (p) => (await readdir(p ?? '.', { withFileTypes: true })).map((d) => ({ name: d.name, kind: d.isFile() ? 'file' : 'dir' })),
    exists: (p) => stat(p).then(() => true, () => false),
  },
});

/**
 * The config file, found the way a reporter finds it, with `--config` first. Returns { path, text }, or throws a ReporterSetupError that says
 * what was looked for and where, and how to get a config.
 */
/** @param {{ flag?: string | null, env?: Record<string, string | undefined> }} [opts] */
export async function findReporterConfig({ flag = null, env = process.env } = {}) {
  const { home } = resolveHome(env);
  const asked = flag || env.PODIUM_REPORTER_CONFIG || undefined;
  const found = await findConfig(nodeSource(env), { config: asked, context: env.PODIUM_REPORTER_CONTEXT || undefined, home });
  if (found.found) return { path: found.found.path, text: await readFile(found.found.path, 'utf8') };
  if (asked) {
    throw new ReporterSetupError(`${flag ? '--config' : 'PODIUM_REPORTER_CONFIG'} names ${asked}, which is missing or is not a Podium reporter config file (version 1, with a name, an https server and an issued-at line).\n${HOW_TO_GET}\nNothing was sent.`);
  }
  const looked = home ? `${podiumHome(home)}/ (the current context in contexts.json, then the newest reporter-config-*.pem)` : 'the home folder (none is set)';
  throw new ReporterSetupError(
    `No reporter config found. Looked at: --config (not given), PODIUM_REPORTER_CONFIG (not set), and ${looked}${found.contextProblem ? `. ${found.contextProblem.text}` : ''}.\n` +
      'This script reports as a person, with that person\'s reporter config over mutual TLS; a server with sign-in takes a report in no other way.\n' +
      `${HOW_TO_GET}\nNothing was sent.`,
  );
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/** True when both addresses name the same host and port; the loopback names count as one. */
function sameServer(a, b) {
  const [x, y] = [new URL(a), new URL(b)];
  return (x.hostname === y.hostname || (LOOPBACK.has(x.hostname) && LOOPBACK.has(y.hostname))) && x.port === y.port;
}

/** The reporter address a throwaway server at the console address `url` has: the same host, on the port after it. */
function derivedReporterOrigin(url) {
  const u = new URL(url);
  return `https://${u.hostname}:${Number(u.port || 80) + 1}`;
}

/** The `# server: https://host:port` line of a reporter config, or null. */
export function serverOf(text) {
  for (const line of text.split('\n')) {
    const m = /^#\s*server:\s*(\S+)/.exec(line);
    if (m) return m[1];
  }
  return null;
}

/** The codes a TLS failure carries when one side does not trust the other's certificate. */
const TRUST_CODES = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_UNTRUSTED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED']);
/** A server that turns a client certificate away under TLS 1.3 does it after the handshake, so the client sees the connection closed with no answer. */
const isHangUp = (err) => err?.code === 'ECONNRESET' && /socket hang up/.test(err.message ?? '');
const isTrustFailure = (err) => TRUST_CODES.has(err?.code) || /^ERR_SSL_.*(ALERT|CERTIFICATE)/.test(err?.code ?? '') || /alert (unknown ca|bad certificate|certificate)/i.test(err?.message ?? '') || isHangUp(err);

/** What to tell a person when the server and the certificate do not trust each other. */
function trustMessage(server, file, err) {
  return (
    `The server at ${server} did not accept the reporter certificate${file ? ` in ${file}` : ''}, and the connection stopped at the TLS handshake (${isHangUp(err) ? 'the server closed the connection without answering, which is how it turns away a certificate its CA did not issue' : (err.code ?? err.message)}).\n` +
    "The cause: this server's CA did not issue that certificate. Each server has its own CA, and a throwaway server's is new, so a config made for another server is refused.\n" +
    'Two ways out:\n' +
    '  1. Use a config issued by THIS server: --config <file>, or PODIUM_REPORTER_CONFIG. Get one with Admin > People > Reissue config, or `podiumctl person add <name>`.\n' +
    '  2. Where the script supports it, start its own server with no sign-in (PODIUM_TOKEN empty) and pass --open: no certificate is needed there.\n' +
    'It was not retried.'
  );
}

/** One request, over `mod` (http or https). Resolves { status, body }; a body that is JSON is parsed. */
function send(mod, options, data, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = mod.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = text;
        }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    if (timeoutMs) req.setTimeout(timeoutMs, () => req.destroy(new Error(`no answer in ${timeoutMs} ms`)));
    req.on('error', reject);
    req.end(data);
  });
}

const payload = (body, headers) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return { data, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': data.length } : {}), ...headers } };
};

/**
 * The client of a reporter config text: the CA in it is the one trusted, and the person's certificate is sent. A trust failure stops the
 * client: the call that met it and every later one reject with the same ReporterSetupError, with no further connection.
 * `file` only names the config in a message.
 */
/** @param {string} configText @param {{ server?: string, file?: string | null, keepAlive?: boolean, timeoutMs?: number }} [opts] */
export function reporterClient(configText, { server, file = null, keepAlive = false, timeoutMs = 0 } = {}) {
  const cfg = parseConfig(configText);
  const origin = server ?? serverOf(configText) ?? '';
  const base = new URL(origin);
  const agent = new https.Agent({ ca: cfg.ca, cert: cfg.cert, key: cfg.key, rejectUnauthorized: true, keepAlive });
  let stopped = null;
  const call = async (method, path, body, headers = {}) => {
    if (stopped) throw stopped;
    const { data, headers: h } = payload(body, headers);
    try {
      return await send(https, { agent, host: base.hostname, port: base.port, method, path, headers: h }, data, timeoutMs);
    } catch (err) {
      if (!isTrustFailure(err)) throw err;
      stopped = new ReporterSetupError(trustMessage(base.host, file, err));
      throw stopped;
    }
  };
  return { call, user: cfg.user, open: false, close: () => agent.destroy() };
}

/** A client with no certificate, for a throwaway server started with no sign-in: plain HTTP to `url`. */
export function openClient(url, { timeoutMs = 0 } = {}) {
  const base = new URL(url);
  const call = (method, path, body, headers = {}) => {
    const { data, headers: h } = payload(body, headers);
    return send(http, { host: base.hostname, port: base.port, method, path, headers: h }, data, timeoutMs);
  };
  return { call, user: null, open: true, close: () => {} };
}

/**
 * The client a script reports with. `--open` gives the plain HTTP one for `url`. Otherwise the person's config is found (`--config`, then
 * PODIUM_REPORTER_CONFIG, then ~/.podium/), checked (readable by the owner only, parses, not expired) and checked to be for the server at
 * `url`, and its client is returned. Throws a ReporterSetupError before anything is sent.
 */
/**
 * @param {string[]} argv
 * @param {{ url?: string, env?: Record<string, string | undefined>, keepAlive?: boolean, timeoutMs?: number }} [opts]
 */
export async function reporterFor(argv, { url, env = process.env, keepAlive = false, timeoutMs = 0 } = {}) {
  if (argv.includes('--open')) {
    if (!url) throw new ReporterSetupError('--open needs --url: the throwaway server with no sign-in to report to. Nothing was sent.');
    return openClient(url, { timeoutMs });
  }
  const { path } = await findReporterConfig({ flag: optionValue(argv, '--config'), env });
  let cfg;
  try {
    cfg = readConfig(path);
  } catch (err) {
    if (!(err instanceof StartError)) throw err;
    throw new ReporterSetupError(`The reporter config ${path} cannot be used: ${err.message}.\n${HOW_TO_GET}\nNothing was sent.`);
  }
  if (cfg.notAfter < Date.now()) throw new ReporterSetupError(`The certificate in ${path} expired on ${new Date(cfg.notAfter).toISOString().slice(0, 10)}.\nReissue it: Admin > People > Reissue config, then pass the new file with --config <file>.\nNothing was sent.`);
  if (cfg.notBefore > Date.now()) throw new ReporterSetupError(`The certificate in ${path} is not valid yet (from ${new Date(cfg.notBefore).toISOString().slice(0, 10)}); check this machine's clock, or reissue the config.\nNothing was sent.`);
  const text = fs.readFileSync(path, 'utf8');
  const server = serverOf(text);
  const chosen = optionValue(argv, '--reporter-url');
  if (chosen) {
    let ok = false;
    try {
      ok = new URL(chosen).protocol === 'https:';
    } catch {
      /* not a URL */
    }
    if (!ok) throw new ReporterSetupError(`--reporter-url ${chosen} is not an https address such as https://host:4392. Nothing was sent.`);
    return reporterClient(text, { server: chosen, file: path, keepAlive, timeoutMs });
  }
  // The config names the server it was issued for. A demo or load run must reach the server it was pointed at, and never another one on this machine, such as the one you use.
  const expected = url ? derivedReporterOrigin(url) : null;
  if (expected && server && !sameServer(server, expected)) {
    throw new ReporterSetupError(
      `The reporter config ${path} is for the server at ${new URL(server).host}, but this script was pointed at ${new URL(url).host}, whose reporter port would be ${new URL(expected).host}.\n` +
        'A config works only against the server that issued it, and a demo or load run must not reach a server you use. Use a config issued by the server you pointed the script at: --config <file> or PODIUM_REPORTER_CONFIG.\n' +
        `If that server's reporter port is not the one after its console port, name it: --reporter-url https://host:port.\n` +
        'Nothing was sent.',
    );
  }
  return reporterClient(text, { file: path, keepAlive, timeoutMs });
}

/**
 * For a script's top level: prints a ReporterSetupError's explanation and exits 2; any other error is thrown again.
 * @param {unknown} err
 * @returns {never}
 */
export function exitOnSetupError(err) {
  if (!(err instanceof ReporterSetupError)) throw err;
  console.error(err.message);
  process.exit(2);
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href && process.argv.includes('--help')) console.log(HELP);
