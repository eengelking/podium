// The Cypress tasks: they run in Node, inside the Cypress container, outside the browser. They ask scripts/e2e-up.sh (through the
// mounted /ctl folder, never a port or an engine socket) to restart, pause or resume the server, report as a reporter would, and
// answer diff requests as the reporter mod would. The admin secret stays in this process; a spec gets only the seed's fake tokens.
const fs = require('node:fs');
const path = require('node:path');
const { startDiffMod } = require('./diffs.cjs');

const CTL = '/ctl';
const SEED = '/repo/scripts/e2e-seed.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Writes a control request and waits for scripts/e2e-up.sh's answer. */
async function control(cmd, opts = {}) {
  const lines = [cmd];
  for (const e of opts.env ?? []) lines.push(`env=${e}`);
  if (opts.seedArgs) lines.push(`seed=${opts.seedArgs}`);
  if (opts.noSeed) lines.push('noseed=1');
  try {
    fs.unlinkSync(path.join(CTL, 'ack'));
  } catch {
    // none yet
  }
  fs.writeFileSync(path.join(CTL, 'req.tmp'), `${lines.join('\n')}\n`);
  fs.renameSync(path.join(CTL, 'req.tmp'), path.join(CTL, 'req'));
  // Checked every 25 ms (#1623): a restart's answer is read as soon as it is written, and a check is one stat of a mounted file. The 120 s are elapsed time (#1580).
  const end = performance.now() + 120_000;
  while (performance.now() < end) {
    if (fs.existsSync(path.join(CTL, 'ack'))) {
      const answer = fs.readFileSync(path.join(CTL, 'ack'), 'utf8').trim();
      if (answer !== 'ok') throw new Error(`the server control request "${cmd}" failed (see the run log)`);
      return;
    }
    await sleep(25);
  }
  throw new Error(`the server control request "${cmd}" got no answer in 120 s`);
}

function registerTasks(on, config) {
  const origin = config.baseUrl;
  let seedMod = null;
  let manifest = null;
  let stopDiffs = null;
  const seedModule = async () => (seedMod ??= await import(SEED));
  // Where the run is, for scripts/e2e-watchdog.mjs to name if nothing is printed any more (#1461).
  const at = (where) => {
    fs.writeFileSync(path.join(CTL, 'at.json'), JSON.stringify(where));
    return null;
  };
  let spec = '';
  const readManifest = () => JSON.parse(fs.readFileSync(path.join(CTL, 'seed.json'), 'utf8'));

  on('before:spec', (s) => void at({ spec: (spec = s.relative) }));
  on('after:spec', (s) => void at({ spec: s.relative, ended: true }));
  on('task', {
    /** Notes the test that starts (e2e/support/e2e.js calls it before each one), as "suite > title". */
    'test:started': (test) => at({ spec, test }),
    /** Restarts the server on a wiped database and reseeds it. Returns the manifest: person tokens, session ids, machine ids. */
    async 'server:reset'(opts) {
      await stopDiffs?.();
      stopDiffs = null;
      const o = opts ?? {};
      await control('restart', o);
      manifest = o.noSeed ? null : readManifest();
      return manifest;
    },
    async 'server:pause'() {
      await control('pause');
      return null;
    },
    async 'server:resume'() {
      await control('resume');
      return null;
    },
    /** Reports one seeded session again with `over` merged into its `session` and `agents` merged into its agents, as the reporter's next report would. */
    async 'fleet:report'({ key, over, who, agents, steps, v2, reporter, machine, events }) {
      const seed = await seedModule();
      const m = manifest ?? readManifest();
      const r = seed.fleetReports({}, { rich: true, reporters: true }).find((x) => x.key === key);
      if (!r) throw new Error(`no seeded session "${key}"`);
      const body = { ...r.body, sentAt: Date.now(), session: { ...r.body.session, ...over } };
      // `machine` reports it from another machine than the seeded session's, so it is that machine's own reporter (#1740).
      if (machine) body.machine = { ...body.machine, ...machine };
      // `v2` sends it as a report v2, which accepts any text as `effort` (#936).
      // `v2` may also be { harness: { id, name, version, surface }, capabilities } to report as another harness (#853).
      if (v2) Object.assign(body, { v: 2, harness: { id: 'claude-code', name: 'Claude Code', version: '0', surface: null }, capabilities: {}, ...(typeof v2 === 'object' ? v2 : {}) });
      // An OpenCode report comes from the OpenCode reporter, under its own name and a version it supports (#967).
      if (body.harness?.id === 'opencode') body.reporter = { ...body.reporter, name: 'podium-reporter-opencode', version: '1.4.0' };
      // `reporter` is merged into the reporter's own record: its `build` and `nightly` (#1394).
      if (reporter) body.reporter = { ...body.reporter, ...reporter };
      // `steps` maps a plan step id to its new state.
      if (steps && body.session.plan) body.session.plan = { ...body.session.plan, steps: body.session.plan.steps.map((st) => (steps[st.id] ? { ...st, state: steps[st.id] } : st)) };
      // `agents` maps an agent id to the fields to change on it.
      if (agents) body.agents = r.body.agents.map((a) => (agents[a.id] ? { ...a, ...agents[a.id] } : a));
      // `events` are sent beside the seeded ones, which the server already holds.
      if (events) body.events = [...r.body.events, ...events];
      const res = await seed.client(origin).mod(m.people[who ?? r.who].config, 'POST', '/report', body);
      if (res.status >= 300) throw new Error(`report ${key}: ${res.status} ${JSON.stringify(res.body)}`);
      return res.body;
    },
    /** Reports an agent that has done nothing yet, as a reporter does at launch (#1112): no cost, tokens, context, plan or agent, status waiting. `id` is its session id, `end` reports it done. */
    async 'fleet:launch'({ id, name, who, end, from, over }) {
      const seed = await seedModule();
      const m = manifest ?? readManifest();
      // `from` is the seeded session whose person and machine the launched one reports from (default `idle`, Ed's), and `over` replaces fields of its session, such as `originRepo` (#1407): a session starts in a project only when its first report names one.
      const r = seed.fleetReports({}, {}).find((x) => x.key === (from ?? 'idle'));
      const s = r.body.session;
      const session = {
        ...s, id, name, cwd: `/Users/dev/${name}`, projectRoot: `/Users/dev/${name}`, repoName: null, git: null, effort: null, model: null, rateLimits: [], blowouts: 0, plan: null, loop: null,
        costUsd: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, context: { tokens: null, window: null, percent: null },
        status: end ? 'done' : 'waiting', waitReason: end ? null : 'input', endReason: end ? 'launched' : null, startedAt: Date.now(), ...over,
      };
      const res = await seed.client(origin).mod(m.people[who ?? r.who].config, 'POST', '/report', { ...r.body, sentAt: Date.now(), session, agents: [], events: [] });
      if (res.status >= 300) throw new Error(`launch ${id}: ${res.status} ${JSON.stringify(res.body)}`);
      return res.body;
    },
    /** Sends as a signed-in person from Node (a second browser): `as` is Ed, Alex or Admin, `path` is under /api/fleet/respond, `body` is the JSON. Yields { status, body }. */
    async 'respond:as'({ as, method, path, body }) {
      const seed = await seedModule();
      const m = manifest ?? readManifest();
      const c = seed.client(origin);
      const token = as === 'Admin' ? config.env.ADMIN_SECRET : m.people[as].token;
      const login = await c.browser('POST', '/sign-in', { name: as, token });
      if (login.status !== 200) throw new Error(`sign-in as ${as}: ${login.status}`);
      return c.browser(method ?? 'POST', path, body);
    },
    /**
     * Calls an Admin route (under /api/admin) from Node, unlocked as `name` with `token` (a person made with cy.addPerson), or as the admin secret when they are left out: the browser's
     * cookies are not touched, so a page stays open as the person looking at it. For an Admin's ping of an open read (#1623). Yields { status, body }, whatever the status.
     */
    async 'admin:as'({ name, token, method, path, body }) {
      const seed = await seedModule();
      const c = seed.client(origin);
      const unlock = await c.admin('POST', '/unlock', name ? { name, token } : { name: 'Admin', token: config.env.ADMIN_SECRET });
      if (unlock.status !== 200) throw new Error(`Admin unlock as ${name ?? 'the admin secret'} answered ${unlock.status}`);
      return c.admin(method ?? 'POST', path, body);
    },
    /** Posts as the reporter mod of a seeded person (their reporter config, over mutual TLS), under /api/fleet: for a delivery's result, which the feed turns into a note. */
    async 'mod:post'({ who, path, body }) {
      const seed = await seedModule();
      const m = manifest ?? readManifest();
      return seed.client(origin).mod(m.people[who ?? 'Ed'].config, 'POST', path, body);
    },
    /** Calls as the reporter mod of a seeded person with any method, under /api/fleet: a chat agent's post or read (#683). Yields { status, body }, whatever the status. */
    async 'mod:call'({ who, method, path, body }) {
      const seed = await seedModule();
      const m = manifest ?? readManifest();
      // `path` is the whole path, as a spec writes it; `mod` adds the /api/fleet prefix itself.
      return seed.client(origin).mod(m.people[who ?? 'Ed'].config, method ?? 'GET', path.replace(/^\/api\/fleet/, ''), body);
    },
    /** Calls the console's own routes (under /api/fleet/respond) as a person who signs in here, in Node, with a cookie of their own: the browser's cookie is not touched, so a page stays open as the person who is looking at it. Yields { status, body }, whatever the status. The token is a seed's fake one. */
    async 'console:call'({ name, token, method, path, body }) {
      const seed = await seedModule();
      const c = seed.client(origin);
      const sign = await c.browser('POST', '/sign-in', { name, token });
      if (sign.status !== 200) throw new Error(`sign-in as ${name} answered ${sign.status}`);
      return c.browser(method ?? 'GET', path, body);
    },
    /** Reads as the reporter mod of a seeded person (their reporter config), under /api/fleet: the answer to an ask is read this way (the hook's long poll). Yields { status, body }. */
    async 'mod:get'({ who, path }) {
      const seed = await seedModule();
      const m = manifest ?? readManifest();
      return seed.client(origin).mod(m.people[who ?? 'Ed'].config, 'GET', path);
    },
    /** Starts answering the console's diff requests for the invoice session, as the reporter mod would. */
    async 'diffs:start'(over) {
      const m = manifest ?? readManifest();
      await stopDiffs?.();
      stopDiffs = startDiffMod(origin, m.people.Ed.config, await seedModule(), over ?? {});
      return null;
    },
    async 'diffs:stop'() {
      await stopDiffs?.();
      stopDiffs = null;
      return null;
    },
    /** The text of the newest file the browser downloaded (an export) whose name holds `name`; waits up to 8 s for it to exist and hold content (a file the browser has created but not yet written reads as empty). */
    async 'download:read'(name) {
      const dir = '/out/downloads';
      for (let i = 0; i < 80; i++) {
        const files = fs.existsSync(dir)
          ? fs.readdirSync(dir).filter((f) => f.includes(name) && !f.endsWith('.crdownload') && fs.statSync(path.join(dir, f)).size > 0)
          : [];
        if (files.length) {
          files.sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs);
          return { name: files[0], text: fs.readFileSync(path.join(dir, files[0]), 'utf8') };
        }
        await sleep(100);
      }
      throw new Error(`no downloaded file with "${name}" in its name and content`);
    },
    'download:clear'() {
      fs.rmSync('/out/downloads', { recursive: true, force: true });
      return null;
    },
    /** Reads axe-core's source so a spec can inject it into the page (mounted read-only from the repo's node_modules). */
    'axe:source'() {
      return fs.readFileSync('/repo/axe.min.js', 'utf8');
    },
  });
  on('after:run', () => stopDiffs?.());
}

module.exports = { registerTasks };
