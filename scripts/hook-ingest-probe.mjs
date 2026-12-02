#!/usr/bin/env node
// Probes how a settings hook (`curl`) can authenticate to POST /api/fleet/hook against a throwaway Podium server with TLS on (#686).
// It makes one person, takes their reporter config as the Admin route hands it out, and runs the same hook call five ways, so the
// findings on #686 can be repeated. It prints one line per probe. It uses the system `curl` at /usr/bin/curl.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const HELP = `Usage: node scripts/hook-ingest-probe.mjs --url <console url> --secret <admin secret> --out <empty folder>

Runs the settings-hook call (POST /api/fleet/hook) against a throwaway Podium server (TLS is always on), seven ways:
the reporter config file as generated, its blocks split by role, the same file with the person's certificate first, no
certificate (with and without the admin secret in X-Podium-Token), and over HTTP with and without that header. Probes 1 to 3 present the config the server
makes for the person this script adds, the way a settings hook does (whether curl takes each file layout depends on its TLS library: #686). Probes 4 to 7 must be REFUSED (#683): a secret or a token is no
way in on a reporter route, so each line shows the refusal the server gives. There is no ~/.podium/ lookup and no --config, because the probe needs
the config of a person made on this throwaway server. Writes the person's config and the split files to --out (mode 0600; it holds a private
key, so use a temporary folder and delete it after).

  --url     the throwaway server's console URL, such as http://127.0.0.1:4391
  --secret  its admin secret (PODIUM_TOKEN)
  --out     a folder to write the files to (made if missing)
  -h        show this help

Never point it at a server you use: it adds a person and sessions named probe-*.`;

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  console.log(HELP);
  process.exit(0);
}
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : '');
const URL_ = arg('--url');
const SECRET = arg('--secret') || process.env.PODIUM_TOKEN || '';
const OUT = arg('--out');
if (!URL_ || !SECRET || !OUT) {
  console.error(HELP);
  process.exit(2);
}
const base = new URL(URL_).origin;
mkdirSync(OUT, { recursive: true, mode: 0o700 });

let cookie = '';
async function admin(method, p, body) {
  const res = await fetch(new URL(`/api/admin${p}`, base), { method, headers: { 'Content-Type': 'application/json', 'X-Podium-Admin': '1', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  return { status: res.status, body: await res.json() };
}

const unlocked = await admin('POST', '/unlock', { name: 'Admin', token: SECRET });
if (unlocked.status !== 200) throw new Error(`unlock: ${unlocked.status}`);
const made = await admin('POST', '/people', { name: `Hook Probe ${Date.now().toString(36)}` });
if (made.status !== 201 || !made.body.config) throw new Error(`the server did not hand out a reporter config (did the server start its TLS?): ${made.status}`);
// Only a reporter config is written to disk: every line is a `# ` comment, a PEM marker or base64, or the script stops.
const PEM_LINE = /^(# [ -~]*|-----(BEGIN|END) [A-Z ]+-----|[A-Za-z0-9+/=]*)$/;
const pemOnly = (text) => {
  const lines = String(text).split('\n');
  if (!lines.every((l) => PEM_LINE.test(l))) throw new Error('the config holds something other than comments and PEM blocks');
  return lines.join('\n');
};
const config = pemOnly(made.body.config.content);
const file = path.join(OUT, 'reporter.config'); // a fixed name: the server's filename is not used to build a path
writeFileSync(file, config, { mode: 0o600 });
const server = /^# server: (.+)$/m.exec(config)?.[1];
if (!server) throw new Error('the config has no server line');

// The blocks by role: a certificate that is a CA has basicConstraints CA:TRUE, the person's does not. Here the file's own order is
// known (CA, then the person's certificate, then the key), which is what the server writes.
const blocks = config.match(/-----BEGIN ([A-Z ]+)-----[\s\S]*?-----END \1-----\n/g) ?? [];
const keyBlock = blocks.find((b) => b.includes('PRIVATE KEY'));
const certs = blocks.filter((b) => b.includes('CERTIFICATE'));
const caBlocks = certs.slice(0, -1);
const leaf = certs.at(-1);
const w = (name, text) => {
  const f = path.join(OUT, name);
  writeFileSync(f, pemOnly(text), { mode: 0o600 });
  return f;
};
const caFile = w('ca.pem', caBlocks.join(''));
const certFile = w('cert.pem', leaf);
const keyFile = w('key.pem', keyBlock);
const leafFirst = w('leaf-first.pem', `${config.split('\n').filter((l) => l.startsWith('#')).join('\n')}\n${leaf}${keyBlock}${caBlocks.join('')}`);

const CURL = '/usr/bin/curl'; // the system curl (macOS and most Linux), by full path so a PATH entry cannot stand in for it
const run = Date.now().toString(36);
const payload = (id) => JSON.stringify({ hook_event_name: 'SessionStart', session_id: `${id}-${run}`, cwd: 'probe' });
function hook(label, url, extra, id) {
  let out = '';
  let code = 0;
  try {
    out = execFileSync(CURL, ['-s', '-m', '5', '-w', ' [%{http_code}]', '-X', 'POST', '-H', 'Content-Type: application/json', ...extra, '--data-binary', payload(id), url], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    code = err.status ?? 1;
    out = String(err.stdout ?? '');
  }
  console.log(`${label.padEnd(58)} curl exit ${code}  ${out.trim() || '(no answer)'}`);
}
const hookUrl = `${server}/api/fleet/hook`;
console.log(`reporter port: ${server}\n`);
hook('1. the file as generated: --cert F --cacert F', hookUrl, ['--cert', file, '--cacert', file], 'probe-1');
hook('2. split by role: --cert cert --key key --cacert ca', hookUrl, ['--cert', certFile, '--key', keyFile, '--cacert', caFile], 'probe-2');
hook('3. the person certificate first: --cert F --cacert F', hookUrl, ['--cert', leafFirst, '--cacert', leafFirst], 'probe-3');
hook('4. (refused) no client certificate', hookUrl, ['--cacert', caFile], 'probe-4');
hook('5. (refused) no client certificate, admin secret in X-Podium-Token', hookUrl, ['--cacert', caFile, '-H', `X-Podium-Token: ${SECRET}`], 'probe-5');
hook('6. (refused) over HTTP, no credential', `${base}/api/fleet/hook`, [], 'probe-6');
hook('7. (refused) over HTTP, token (loopback)', `${base}/api/fleet/hook`, ['-H', `X-Podium-Token: ${SECRET}`], 'probe-7');
console.log(`\nFiles in ${OUT} hold a private key. Delete the folder when done.`);
