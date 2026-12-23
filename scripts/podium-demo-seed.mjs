// The invented fleet behind the demo (#1614): the people, machines, sessions, plans, chat and memories that fill the eight views of the
// docs carousel (Fleet, Kanban board, Chat, Admin > Reporting > Usage, Admin > Memory projects, My usage, My memories, My reporters).
// scripts/podium-demo.mjs starts a throwaway server and calls this; the history of the two usage views is scripts/podium-seed-history.ts.
// Every name, repository, path and figure here is invented. It reuses the e2e seed's HTTP client and report shape (scripts/e2e-seed.mjs),
// and it talks to the server only over its own routes, so the server derives everything it shows.
import { agent, client, sessionReport } from './e2e-seed.mjs';

/** The signed-in person of the demo. `Ed` of the history seed is renamed to this. */
export const ME = 'Jordan';
/** What scripts/podium-seed-history.ts renames, so the history and the live fleet name the same people and projects. */
export const RENAMES = { Ed: ME, 'claude-dashboard': 'web-portal' };
/** The people the history seed makes, plus Alex; the demo makes them first so that Admin issues each one a token and a certificate. */
export const PEOPLE = [ME, 'Alex', 'Priya', 'Marcus', 'Tomoko', 'Sam', 'Lena'];
export const GROUPS = { backend: [ME, 'Priya', 'Marcus', 'Alex'], platform: ['Tomoko', 'Sam'] };
/** The projects (repository names) and the groups that reach each. */
export const PROJECTS = { 'billing-api': ['backend'], 'mobile-app': ['platform', 'backend'], 'infra-notes': ['platform', 'backend'], 'web-portal': ['backend'] };
export const MAINTAINERS = { 'billing-api': [ME, 'Priya'], 'mobile-app': ['Tomoko'], 'infra-notes': [ME], 'web-portal': ['Marcus'] };

export const MACHINES = {
  studio: { name: 'studio-mac', id: 'a41c7f02d9e1', os: 'macOS 26.1' },
  ci: { name: 'ci-runner', id: 'b7390ce4a1f8', os: 'Ubuntu 24.04' },
  box: { name: 'build-box', id: 'c2d85a1f6b37', os: 'Debian 12, arm64' },
  alex: { name: 'alex-laptop', id: 'd90e4b73c5a2', os: 'Fedora 42' },
  priya: { name: 'priya-thinkpad', id: 'e5168cd0f794', os: 'Ubuntu 24.04' },
};

const ALL_KINDS = ['question', 'plan-approve', 'plan-feedback', 'permission', 'message', 'command'];
const step = (id, text, state, activeText = null, ownerAgentId = null, ownerLabel = null) => ({ id, text, state, activeText, ownerAgentId, ownerLabel });
const git = (branch, over = {}) => ({ branch, detached: false, isWorktree: false, worktreePath: null, ahead: 0, behind: 0, dirty: 0, ...over });
const tokens = (input, output) => ({ input, output, cacheRead: input * 5, cacheWrite: Math.round(input / 3) });

/** The live sessions: who, on which machine, in which repository, and what their reports say. */
export function demoSessions(now = Date.now()) {
  const s = (key, who, machine, repo, name, over = {}, extra = {}) => ({ key, who, machine, repo, id: `demo-${key}`, name, over, extra, born: now });
  return [
    s('invoice', ME, MACHINES.studio, 'billing-api', 'invoice-v2', {
      effort: 'xhigh', costUsd: 12.84, context: { tokens: 410_000, window: 1_000_000, percent: 41 }, tokens: tokens(820_000, 91_000),
      git: git('refactor/invoice-v2', { isWorktree: true, worktreePath: '/srv/work/billing-api/.worktrees/invoice-v2', ahead: 7, dirty: 3 }),
      plan: {
        title: 'Move invoices to the v2 schema', source: 'TaskCreate',
        steps: [
          step('1', 'Map the invoice call sites', 'done', null, 'demo-a-map', 'Explore · Haiku low'),
          step('2', 'Port the invoice endpoints', 'active', 'Porting the invoice endpoints', 'demo-a-port', 'fork · Opus xhigh'),
          step('3', 'Run the staging backfill', 'blocked'),
          step('4', 'Write the rollout notes', 'pending'),
          step('5', 'Update the API reference', 'pending'),
        ],
      },
      loop: { skills: ['code-review'], lastTool: 'Agent', toolCalls: 46, toolCounts: { Agent: 4, Read: 22, Edit: 14, Bash: 6 }, steps: { done: 23, total: null } },
      activity: [
        { at: now - 120_000, kind: 'tool', text: 'Agent Port the invoice endpoints' },
        { at: now - 90_000, kind: 'text', text: 'The staging backfill needs a database connection, so I am porting the endpoints first.' },
      ],
      files: {
        files: [
          { path: 'src/invoice/export.ts', status: 'modified', added: 124, removed: 36, from: null, rev: 'a1' },
          { path: 'src/invoice/export.test.ts', status: 'added', added: 88, removed: 0, from: null, rev: 'a2' },
          { path: 'src/invoice/totals.ts', status: 'renamed', added: 13, removed: 4, from: 'src/invoice/sum.ts', rev: 'a3' },
        ],
        total: 3, added: 225, removed: 40, since: 'start',
      },
    }, {
      agents: [
        agent('demo-a-map', { type: 'Explore', description: 'Map the invoice call sites', model: 'claude-haiku-5-5', effort: 'low', status: 'done', endedAt: now - 300_000, answerExcerpt: 'Found 42 call sites across 9 modules.' }),
        agent('demo-a-port', { kind: 'fork', type: 'fork', description: 'Port the invoice endpoints', model: 'claude-opus-5-5', effort: 'xhigh', effortSource: 'inherited', costUsdEst: 2.11, context: { tokens: 380_000, window: 1_000_000, percent: 38 } }),
        agent('demo-a-test', { description: 'Write the export tests', model: 'claude-sonnet-5-5', costUsdEst: 0.64 }),
      ],
    }),
    s('checkout', ME, MACHINES.studio, 'mobile-app', 'checkout-flow', {
      model: 'claude-sonnet-5-5', effort: 'medium', costUsd: 3.42, context: { tokens: 220_000, window: 1_000_000, percent: 22 }, tokens: tokens(310_000, 28_000),
      git: git('feature/one-tap-checkout', { ahead: 3, dirty: 2 }),
      plan: {
        title: 'One-tap checkout', source: 'TaskCreate',
        steps: [
          step('1', 'Sketch the checkout states', 'done'),
          step('2', 'Add the payment sheet', 'done'),
          step('3', 'Handle a declined card', 'active', 'Handling a declined card'),
          step('4', 'Test on a small screen', 'pending'),
        ],
      },
      loop: { skills: ['frontend-design'], lastTool: 'Edit', toolCalls: 31, toolCounts: { Read: 14, Edit: 12, Bash: 5 }, steps: { done: 17, total: null } },
    }),
    s('portal', ME, MACHINES.studio, 'web-portal', 'account-settings', {
      status: 'waiting', waitReason: 'input', waitNote: 'AskUserQuestion: how to show saved cards', effort: 'high', costUsd: 2.07,
      context: { tokens: 180_000, window: 1_000_000, percent: 18 }, git: git('feature/account-settings', { ahead: 1 }),
      asks: [{ id: 'toolu_demo_q', kind: 'question', agentId: null, openedAt: now - 42_000, questions: [{ question: 'How should saved cards be listed?', header: 'Saved cards', multiSelect: false, options: [{ label: 'One row each (Recommended)', description: 'Brand, last four digits and expiry.', preview: null }, { label: 'A compact menu', description: 'Fits a phone.', preview: null }] }] }],
      plan: { title: 'Account settings page', source: 'TaskCreate', steps: [step('1', 'Lay out the settings sections', 'done'), step('2', 'List the saved cards', 'active', 'Listing the saved cards'), step('3', 'Add the delete account flow', 'pending')] },
    }),
    s('release', ME, MACHINES.ci, 'billing-api', 'release-runner', {
      status: 'waiting', waitReason: 'permission', waitNote: 'Bash(git push origin release/2.4)', model: 'claude-sonnet-5-5', costUsd: 0.88,
      git: git('release/2.4', { ahead: 4 }), peers: true,
      asks: [{ id: 'toolu_demo_t', kind: 'permission', agentId: null, openedAt: now - 54_000, tool: { name: 'Bash', input: { command: 'git push origin release/2.4', description: 'Push the release branch' }, cut: false } }],
      plan: { title: 'Cut release 2.4', source: 'TaskCreate', steps: [step('1', 'Run the full test suite', 'done'), step('2', 'Build the release archive', 'done'), step('3', 'Push the release branch', 'active', 'Pushing the release branch'), step('4', 'Tag and publish', 'pending')] },
    }),
    s('tests', ME, MACHINES.ci, 'mobile-app', 'test-runner', {
      status: 'waiting', waitReason: 'input', model: 'claude-haiku-5-5', effort: 'low', costUsd: 0.31, peers: true, git: git('main'),
    }),
    s('runbook', ME, MACHINES.box, 'infra-notes', 'runbook-sweep', {
      model: 'claude-sonnet-5-5', effort: 'medium', costUsd: 1.19, peers: true, git: git('docs/runbooks', { dirty: 4 }),
      plan: { title: 'Refresh the on-call runbooks', source: 'TaskCreate', steps: [step('1', 'List the stale pages', 'done'), step('2', 'Rewrite the restore steps', 'active', 'Rewriting the restore steps'), step('3', 'Check every link', 'pending')] },
      background: { tasks: [{ type: 'shell', description: 'link check', status: 'running' }], wakeAt: null },
    }),
    s('search', ME, MACHINES.studio, 'web-portal', 'search-index', {
      status: 'done', endReason: 'prompt_input_exit', costUsd: 4.62, git: git('feature/search-index'),
      plan: { title: 'Faster product search', source: 'TaskCreate', steps: [step('1', 'Measure the slow queries', 'done'), step('2', 'Add the search index', 'done'), step('3', 'Compare before and after', 'done')] },
    }),
    s('alex', 'Alex', MACHINES.alex, 'mobile-app', 'push-notifications', {
      costUsd: 2.73, effort: 'high', git: git('feature/push-notifications', { ahead: 2 }),
      plan: { title: 'Order status push notifications', source: 'TaskCreate', steps: [step('1', 'Register the device token', 'done'), step('2', 'Send on status change', 'active', 'Sending on status change'), step('3', 'Add a quiet-hours setting', 'pending')] },
    }),
    s('priya', 'Priya', MACHINES.priya, 'billing-api', 'refund-webhooks', {
      model: 'claude-sonnet-5-5', costUsd: 1.36, git: git('fix/refund-webhooks', { dirty: 1 }),
      plan: { title: 'Make refund webhooks idempotent', source: 'TaskCreate', steps: [step('1', 'Reproduce the double refund', 'done'), step('2', 'Store the event ids', 'active', 'Storing the event ids'), step('3', 'Backfill the old events', 'blocked')] },
    }),
  ];
}

/** The Activity pane's lines: [session, seconds ago, kind, agent, text]. */
export const EVENTS = [
  ['invoice', 460, 'spawn', 'demo-a-map', 'launched Explore (Haiku low): Map the invoice call sites'],
  ['invoice', 300, 'spawn', 'demo-a-port', 'forked fork (inherits Opus xhigh): Port the invoice endpoints'],
  ['invoice', 120, 'spawn', 'demo-a-test', 'launched general-purpose (Sonnet medium): Write the export tests'],
  ['checkout', 240, 'spawn', null, 'loaded the frontend-design skill'],
  ['priya', 180, 'spawn', null, 'reproduced the double refund in a test'],
  ['release', 54, 'spawn', null, 'asks to push release/2.4'],
];

/** One session's report. The sign of life repeats it without the activity, so the feed holds each line once. */
export function reportOf(s, over = {}) {
  const r = sessionReport(s.who, s.machine, s.id, s.name, {
    cwd: `/srv/work/${s.repo}`, projectRoot: `/srv/work/${s.repo}`, repoName: `acme/${s.repo}`, originRepo: s.repo,
    brain: 'sync', peers: false, activityFeed: true, attached: true, respond: { level: 'everything', accepts: ALL_KINDS, limits: [] },
    tokens: tokens(120_000, 14_000), ...s.over, ...over,
  }, s.extra);
  r.events = EVENTS.filter(([key]) => key === s.key).map(([, secondsAgo, kind, agentId, text], i) => ({ id: `${s.id}:${agentId ?? 'main'}:${kind}:${i + 1}`, t: s.born - secondsAgo * 1000, kind, agentId, text, data: null }));
  return r;
}

/** A sign of life for a session `n` beats in: the numbers of a running one creep up, so a recording shows the wall moving. */
export function beatOf(s, n) {
  const running = (s.over.status ?? 'running') === 'running';
  const loop = s.over.loop ?? { skills: [], lastTool: 'Read', toolCalls: 4, toolCounts: { Read: 4 }, steps: { done: 6, total: null } };
  const r = reportOf(s, running ? { costUsd: Math.round(((s.over.costUsd ?? 1.55) + n * 0.01) * 100) / 100, loop: { ...loop, toolCalls: loop.toolCalls + n } } : {});
  delete r.session.activity;
  r.events = [];
  if (running) r.session.tokens = tokens(r.session.tokens.input + n * 1200, r.session.tokens.output + n * 150);
  return r;
}

/** The memories each person's agent saves, and the project memories a maintainer writes. */
export const PERSONAL_MEMORIES = [
  { type: 'user', name: 'user_short-commits', description: 'Commit messages stay short', body: 'Keep commit subjects under 60 characters and say why in the body.', global: true, tags: ['git'] },
  { type: 'user', name: 'user_explain-before-refactor', description: 'Say the plan before a large change', body: 'Before touching more than three files, list what will change and wait for a go-ahead.', global: true, tags: ['workflow'] },
  { type: 'feedback', name: 'feedback_prefer-tabs', description: 'Tabs in Makefiles only', body: 'Use two spaces in TypeScript and tabs only where Make requires them.', global: true, tags: ['style'] },
  { type: 'feedback', name: 'feedback_no-new-dependencies', description: 'Ask before adding a package', body: 'Write the few lines yourself when you can; ask before adding a dependency.', global: true, tags: ['workflow', 'style'] },
  { type: 'feedback', name: 'feedback_test-first', description: 'Reproduce a bug in a test first', body: 'A fix starts with a failing test that shows the bug.', global: true, tags: ['testing'] },
  { type: 'project', name: 'project_invoice-rounding', description: 'Invoice totals round once, at the end', body: 'Sum the line items in minor units and round the total once. Rounding each line drifts by a cent.', tags: ['billing'] },
  { type: 'reference', name: 'reference_staging-backfill', description: 'How the staging backfill runs', body: 'The backfill reads from the replica and writes in batches of 500. Run it outside office hours.', tags: ['billing', 'staging'] },
];

export const PROJECT_MEMORIES = {
  'billing-api': [
    ['project', 'money-in-minor-units', 'Money is stored in minor units', 'Amounts are integers in the currency minor unit. Never use floating point for money.'],
    ['feedback', 'idempotency-keys', 'Every write endpoint takes an idempotency key', 'A retried request must not charge twice.'],
    ['reference', 'webhook-signing', 'How webhooks are signed', 'Each webhook carries an HMAC of the body and a timestamp; reject one older than five minutes.'],
    ['project', 'invoice-v2-rollout', 'Invoice v2 ships behind a flag', 'Turn the flag on for internal accounts first.'],
  ],
  'mobile-app': [
    ['project', 'small-screens-first', 'Design for the smallest screen first', 'The narrowest supported width is 320 points.'],
    ['feedback', 'optimistic-updates', 'Show the change before the server answers', 'Roll it back with a message if the call fails.'],
    ['reference', 'release-train', 'The app ships every other Tuesday', 'Branches are cut the Thursday before.'],
  ],
  'infra-notes': [
    ['project', 'restore-drill', 'Restores are rehearsed monthly', 'A backup that was never restored is not a backup.'],
    ['reference', 'alert-routing', 'Where each alert goes', 'Paging alerts go to the on-call person; the rest go to the team channel.'],
  ],
  'web-portal': [['feedback', 'accessible-forms', 'Every input has a label', 'Placeholders are not labels.']],
};

export const CHANNEL = { name: 'release-2-4', description: 'Everything for release 2.4: blockers, the cut and the notes.', link: { kind: 'milestone', ref: '2.4' } };
/** Posts in General and in the release channel, in order: who wrote each. */
export const GENERAL_POSTS = [
  [ME, 'Morning all. The invoice v2 port is under way, so shout if billing looks odd on staging.'],
  ['Priya', 'Refund webhooks are next for me. I will post here when the fix is up.'],
];
export const CHANNEL_POSTS = [
  [ME, 'Opened this for 2.4. Release branch is cut from main at noon.'],
  ['Priya', 'Refund fix is in review. It needs one more test for a repeated event.'],
  ['Alex', 'Push notifications are feature complete. Quiet hours can wait for 2.5.'],
  [ME, '@release-runner@ci-runner please run the full suite on the release branch and report here.'],
  ['agent:release', 'Full suite passed on release/2.4: 1,284 tests, none failed. The archive builds. I am waiting for approval to push the branch.'],
  ['Alex', 'Nice. I will write the release notes this afternoon.'],
  [ME, 'Approving the push now. Tagging after the notes are in.'],
  ['Priya', 'Refund fix merged. 2.4 is ready from my side.'],
];
/** Messages between the person's own orchestrators, delivered as a reporter would: [from, to, text]. */
export const AGENT_TALK = [
  ['invoice', 'tests', 'Please run the unit tests on refactor/invoice-v2 and tell me what fails.'],
  ['tests', 'invoice', '2 of 214 failed: both expect the old currency field in the export.'],
  ['invoice', 'tests', 'Fixed in the last commit. Run the two again.'],
  ['tests', 'invoice', 'Both pass now.'],
  ['runbook', 'release', 'What is the rollback step for 2.4? I am adding it to the runbook.'],
  ['release', 'runbook', 'Redeploy the 2.3 archive and run the down migration for the invoice table.'],
];

const must = (r, what) => {
  if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)}`);
  return r;
};

/** Makes the groups and people through Admin's routes. Returns { people: name → { id, token, config }, groups: name → id }. */
export async function seedPeople(c, secret) {
  must(await c.admin('POST', '/unlock', { name: 'Admin', token: secret }), 'unlock');
  must(await c.admin('PUT', '/settings', {
    features: { 'activity-feed': true, 'activity-output': true, respond: true, 'file-diff': true, 'peer-messaging': true, brain: true, 'my-usage': true, 'update-check': false },
  }), 'flags');
  const groups = {};
  for (const name of Object.keys(GROUPS)) groups[name] = must(await c.admin('POST', '/groups', { name }), `group ${name}`).body.id;
  const people = {};
  for (const name of PEOPLE) {
    const made = must(await c.admin('POST', '/people', { name }), `person ${name}`);
    if (!made.body.config?.content) throw new Error(`person ${name}: the server made no reporter config (is TLS on?): ${JSON.stringify(made.body.configError ?? null)}`);
    people[name] = { id: made.body.person.id, token: made.body.token, config: made.body.config.content };
  }
  for (const [group, members] of Object.entries(GROUPS)) for (const m of members) must(await c.admin('PUT', `/people/${people[m].id}/groups/${groups[group]}`), `${m} in ${group}`);
  return { people, groups };
}

/** A person's own browser: a sign-in with cookies of its own. */
async function signedIn(origin, name, token) {
  const c = client(origin);
  must(await c.browser('POST', '/sign-in', { name, token }), `sign in ${name}`);
  return c;
}

/**
 * Fills a fresh throwaway server with the live fleet, the chat and the memories. `people` and `groups` come from seedPeople.
 * Returns `{ sessions, beat }`: `beat(n)` sends every session's next sign of life.
 */
export async function seedFleet({ origin, admin, people, groups }) {
  const sessions = demoSessions();
  const byKey = Object.fromEntries(sessions.map((s) => [s.key, s]));
  const mod = (s, method, path, body) => admin.mod(people[s.who].config, method, path, body);
  const send = async (s, body = reportOf(s)) => must(await mod(s, 'POST', '/report', body), `report ${s.key}`);
  const projects = await seedProjects({ admin, people, groups });
  for (const s of sessions) await send(s);

  const browsers = {};
  for (const name of [ME, 'Alex', 'Priya', 'Marcus', 'Tomoko']) browsers[name] = await signedIn(origin, name, people[name].token);
  const me = browsers[ME];

  await seedMessages({ admin, me, byKey, mod, send });
  await seedChat({ browsers, byKey, mod });
  await seedBrain({ browsers, projects, byKey, mod });
  // Everyone's last word, so each session shows as it was seeded.
  for (const s of sessions) await send(s, beatOf(s, 0));
  return { sessions, beat: async (n) => { for (const s of sessions) await send(s, beatOf(s, n)); } };
}

/** Who may message whom between the person's machines, a conversation or two, and the requests that wait on My reporters. */
async function seedMessages({ admin, me, byKey, mod, send }) {
  const { studio, ci, box } = MACHINES;
  must(await admin.admin('PUT', '/settings', { peerMessaging: { perMinute: 60 } }), 'message limits');
  for (const s of Object.values(byKey)) if (s.who === ME) s.over.peers = true;
  for (const s of Object.values(byKey)) if (s.who === ME) await send(s);
  for (const [from, to, level] of [[studio, studio, 'send'], [studio, ci, 'send'], [ci, studio, 'send'], [ci, box, 'send'], [box, ci, 'send'], [studio, box, 'ask'], [box, studio, 'see']]) {
    must(await me.browser('PUT', '/peers/rights', { from: from.id, to: to.id, level }), `right ${from.name} to ${to.name}`);
  }
  for (const [from, to, text] of AGENT_TALK) {
    const a = byKey[from];
    const b = byKey[to];
    must(await mod(a, 'POST', `/sessions/${a.id}/peers/messages`, { to: `${b.name}@${b.machine.name}`, text }), `message ${from} to ${to}`);
    // The receiver reports idle and takes what its reply hands it, as the mod does.
    const got = await send(b, reportOf(b, { status: 'waiting', waitReason: 'input', asks: [] }));
    for (const d of got.body?.peerDeliveries ?? []) {
      if (d.kind === 'message') must(await mod(b, 'POST', `/sessions/${b.id}/peers/deliveries/${d.id}/result`, { result: 'took', at: Date.now() }), 'taken');
    }
    await send(b);
  }
  const runbook = byKey.runbook;
  must(await mod(runbook, 'POST', `/sessions/${runbook.id}/peers/access`, { to: studio.name, right: 'send', reason: 'I want to ask the invoice agent which restore steps changed.' }), 'access request');
}

async function seedChat({ browsers, byKey, mod }) {
  const me = browsers[ME];
  must(await me.browser('POST', '/chat/channels', { name: CHANNEL.name, description: CHANNEL.description, link: CHANNEL.link }), 'channel');
  const post = async (channel, who, text) => {
    if (who.startsWith('agent:')) {
      const s = byKey[who.slice('agent:'.length)];
      return must(await mod(s, 'POST', `/sessions/${s.id}/chat/channels/${channel}/messages`, { text }), `agent post in ${channel}`);
    }
    return must(await browsers[who].browser('POST', `/chat/channels/${channel}/messages`, { text }), `post by ${who} in ${channel}`);
  };
  for (const [who, text] of GENERAL_POSTS) await post('general', who, text);
  for (const [who, text] of CHANNEL_POSTS) await post(CHANNEL.name, who, text);
}

/**
 * The projects, their groups and maintainers. They are made before the first report: a session joins a project only when its first
 * report names the project's repository.
 */
async function seedProjects({ admin, people, groups }) {
  const projects = {};
  for (const name of Object.keys(PROJECTS)) {
    projects[name] = must(await admin.admin('POST', '/brain/projects', { name }), `project ${name}`).body.id;
    for (const g of PROJECTS[name]) must(await admin.admin('PUT', `/brain/projects/${projects[name]}/groups/${groups[g]}`), `${name} to ${g}`);
    for (const who of MAINTAINERS[name]) must(await admin.admin('PUT', `/brain/projects/${projects[name]}/maintainers/${people[who].id}`), `${who} maintains ${name}`);
  }
  return projects;
}

/** The memories: the project ones a maintainer writes, and the person's own that their agent saves and reads. */
async function seedBrain({ browsers, projects, byKey, mod }) {
  const me = browsers[ME];
  for (const [name, memories] of Object.entries(PROJECT_MEMORIES)) {
    const who = browsers[MAINTAINERS[name][0]];
    for (const [type, slug, description, body] of memories) {
      must(await who.browser('POST', `/brain/projects/${projects[name]}/memories`, { type, name: `${type}_${slug}`, description, body }), `memory ${slug} of ${name}`);
    }
  }
  // The person turns memory on for each of their machines, then their agent saves and reads.
  for (const [name, browser] of [[ME, me], ['Alex', browsers.Alex], ['Priya', browsers.Priya]]) {
    for (const r of must(await browser.browser('GET', '/brain/access'), `${name} brain access`).body.reporters) {
      must(await browser.browser('PUT', `/brain/access/${encodeURIComponent(r.key)}`, { mode: 'sync', access: 'readwrite' }), `${name} turns ${r.machine} on`);
    }
  }
  const invoice = byKey.invoice;
  const saved = [];
  for (const m of PERSONAL_MEMORIES) {
    const made = must(await mod(invoice, 'POST', `/sessions/${invoice.id}/brain/memories`, { ...m, anyway: true }), `memory ${m.name}`);
    saved.push(made.body.id);
  }
  // Reads and votes, so the pages show which memories are used.
  for (const [i, id] of saved.entries()) {
    must(await mod(invoice, 'GET', `/sessions/${invoice.id}/brain/memories/${id}`), 'memory read');
    if (i % 2 === 0) must(await me.browser('POST', `/brain/memories/${id}/vote`, { reason: 'up' }), 'vote');
  }
  must(await me.browser('POST', `/brain/memories/${saved[0]}/pin`, { pinned: true }), 'pin');
  // Something waits under "Needs you": a teammate asks for a change to a project the person maintains.
  must(await browsers.Priya.browser('POST', `/brain/projects/${projects['billing-api']}/requests`, {
    action: 'add', type: 'feedback', name: 'feedback_log-request-ids', description: 'Log the request id with every error', body: 'It is the only way to follow one payment through the services.', reason: 'We lost an hour without it last week.',
  }), 'change request');
}
