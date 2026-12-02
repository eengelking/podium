#!/usr/bin/env node
// A reporter's way in for the scripts that seed or load a throwaway server (#683): a person's reporter config file, over mutual TLS on
// the reporter port. A reporter has no token path any more, so a script that stands in for one holds the person's config as the mod does.
// Usage as a module: `const r = reporterClient(configText); await r.call('POST', '/api/fleet/report', body)`.
import https from 'node:https';
import { parseConfig } from '../plugin/core/tls/config.mjs';

const HELP = `Usage: import { reporterClient } from './reporter-call.mjs'
reporterClient(configText, { server }) returns { call(method, path, body, headers), user }. It keeps no connection open, so nothing needs closing.
The server is the "# server:" line of the config unless given. A call answers { status, body } with the body parsed as JSON when it is.
Only a throwaway server: the CA in the config is the one trusted, and nothing is sent in clear.`;

/** The `# server: https://host:port` line of a reporter config, or null. */
export function serverOf(text) {
  for (const line of text.split('\n')) {
    const m = /^#\s*server:\s*(\S+)/.exec(line);
    if (m) return m[1];
  }
  return null;
}

export function reporterClient(configText, { server } = {}) {
  const cfg = parseConfig(configText);
  const base = new URL(server ?? serverOf(configText) ?? '');
  const agent = new https.Agent({ ca: cfg.ca, cert: cfg.cert, key: cfg.key, rejectUnauthorized: true });
  const call = (method, path, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = https.request(
        { agent, host: base.hostname, port: base.port, method, path, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': data.length } : {}), ...headers } },
        (res) => {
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
        },
      );
      req.on('error', reject);
      req.end(data);
    });
  return { call, user: cfg.user };
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href && process.argv.includes('--help')) console.log(HELP);
