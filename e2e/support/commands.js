// Helpers every spec uses. Each one is a retrying query or a quiet request: none waits a fixed time.
let manifest = null;

/**
 * The server timings a spec of an Admin's read passes to cy.resetServer({ env }) (#1623, DECISIONS 50): a read stays live 15 seconds after its last ping instead of 30,
 * and the page pings every 7.5 seconds instead of 15, which the server tells it. A spec that shows a read live for longer than a few steps pings again from Node
 * (`respond:as`, `admin:as`, `console:call`), as the Admin's open page would, so the read never lapses on a slow machine.
 */
export const SHORT_READS = ['PODIUM_TEST_TIMINGS=1', 'PODIUM_TEST_READ_LIVE_MS=15000'];

/**
 * A shorter read window still, 10 seconds with the page pinging every 5, for the specs that wait a notice out several times (admin-read-notices, access-notices, reporter-requests).
 * Every read they show live is pinged again from Node just before the page looks at it, and the page's own pings keep an open read live, so 10 seconds is long enough
 * for a slow runner (CI runs 3 to 4 times slower than a laptop, and the nightly runs this on three databases) and each wait costs about two thirds of SHORT_READS's.
 */
export const QUICK_READS = ['PODIUM_TEST_TIMINGS=1', 'PODIUM_TEST_READ_LIVE_MS=10000'];

/** The seed manifest (fake tokens, session ids, machine ids) after cy.resetServer(). */
export const seeded = () => {
  if (!manifest) throw new Error('call cy.resetServer() in before() first');
  return manifest;
};

/** A seeded person's end of a conversation: `person:<people.id>` (#1284), never the name. Call it inside a test or hook, after cy.resetServer(). */
export const personKey = (name) => {
  const p = seeded().people[name];
  if (!p) throw new Error(`no seeded person "${name}"`);
  return `person:${p.id}`;
};

/** The sidebar key of a person's Direct Message with an agent's session (an agent's id sorts before `person:`), for cy.chatRow(). */
export const personDmRow = (sessionId, name) => `d:dm:${sessionId}|${personKey(name)}`;

const H_ADMIN ={ 'X-Podium-Admin': '1' };
const H_RESPOND = { 'X-Podium-Respond': '1' };

/** Restarts the server on a wiped database and reseeds it; yields the manifest. Options: env ['NAME=VALUE'], seedArgs, history, noSeed. */
Cypress.Commands.add('resetServer', (opts) =>
  cy.task('server:reset', opts ?? null, { timeout: 130000, log: false }).then((m) => {
    manifest = m;
    Cypress.session.clearAllSavedSessions();
    return m;
  }),
);

/**
 * Yields this run's admin secret, the one way a spec reads it. `cy.env` asks Cypress's Node process and gives up after a fixed 4 s, whatever `defaultCommandTimeout` says, so a busy machine
 * failed a sign-in (#1519). It is the same kind of ask as `cy.task`, so it gets the same limit. `scripts/e2e-map.mjs` fails on a spec that calls `cy.env` itself.
 */
Cypress.Commands.add('adminSecret', () => cy.env(['ADMIN_SECRET'], { timeout: Cypress.config('taskTimeout') }).then(({ ADMIN_SECRET }) => ADMIN_SECRET));

/** The saved sign-in to respond, under `id`: made once with this name and token, then checked before it is reused. */
const respondSession = (id, name, token) =>
  cy.session(
    id,
    () => {
      cy.request({ method: 'POST', url: '/api/fleet/respond/sign-in', headers: H_RESPOND, body: { name, token }, log: false }).its('status', { log: false }).should('eq', 200);
    },
    {
      // A spec that signs out ends the saved session on the server, so it is checked before it is reused.
      validate: () => {
        cy.request({ url: '/api/fleet/respond/me', log: false }).its('body.signedIn', { log: false }).should('eq', true);
      },
      cacheAcrossSpecs: false,
    },
  );

/** Signs the browser in as a seeded person (cookie only, no typing). 'Admin' signs in with the admin secret, and only then is the secret asked for. */
Cypress.Commands.add('signIn', (name) => {
  // A seeded token is fake and new for each database, so a reset makes a new id; the admin secret is never part of one (Admin has a fixed label).
  if (name === 'Admin') {
    cy.adminSecret().then((secret) => respondSession(['respond', 'Admin'], name, secret));
    return;
  }
  const token = seeded().people[name]?.token;
  if (!token) throw new Error(`no seeded person "${name}"`);
  respondSession(['respond', name, token], name, token);
});

/** Unlocks Admin in the browser (the cookie, no typing). */
Cypress.Commands.add('unlockAdmin', () => {
  cy.adminSecret().then((ADMIN_SECRET) => {
    cy.session(
      'admin', // a fixed label: the secret is never part of a session's id
      () => {
        cy.request({ method: 'POST', url: '/api/admin/unlock', headers: H_ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }).its('status', { log: false }).should('eq', 200);
      },
      {
        validate: () => {
          cy.request({ url: '/api/admin/settings', log: false }).its('status', { log: false }).should('eq', 200);
        },
        cacheAcrossSpecs: false,
      },
    );
  });
});

/** Visits a hash route and waits until the stream is live. */
Cypress.Commands.add('openConsole', (hash = '#/', opts = {}) => {
  cy.visit(`/${hash}`, opts);
  cy.get('[data-testid="connection-pill"]', { timeout: 15000 }).should('have.attr', 'data-state', 'live');
});

// The columns of a table once its layout has stopped changing (#1144): each heading's [left, width], the left taken from the table's own edge because a wide
// table scrolls under a click. A table that is still drawing (a reply arriving, a column added) is waited out, not measured, so a slow database cannot
// leave the first measurement ahead of the table.
Cypress.Commands.add('columnEdges', { prevSubject: false }, (table) => {
  const edges = ($t) => {
    const x = $t[0].getBoundingClientRect().left;
    return [...$t.find('thead th')].map((th) => {
      const r = th.getBoundingClientRect();
      return [Math.round((r.left - x) * 10) / 10, Math.round(r.width * 10) / 10];
    });
  };
  let seen = '';
  let since = 0;
  const settle = () =>
    table().should(($t) => {
      const now = JSON.stringify(edges($t));
      if (now !== seen) {
        seen = now;
        since = Date.now();
      }
      expect(Date.now() - since, 'the columns have stopped moving').to.be.at.least(600);
    });
  return settle().then(($t) => ({ edges, now: edges($t) }));
});

/** One seeded card on the wall, by its key in SESSIONS (scripts/e2e-seed.mjs). */
Cypress.Commands.add('card', (key) => cy.get(`button.card.sc[data-session="${seeded().sessions[key]}"]`));

/** The element with this data-testid. */
Cypress.Commands.add('tid', (id, opts) => cy.get(`[data-testid="${id}"]`, opts));

/** A row of Chat's sidebar by its key: `c:general`, `c:group`, `d:<the server's thread, dm:a|b with the two ids sorted>` or `a:<session id>` (its data-testid is `chat-row-<key>`). */
Cypress.Commands.add('chatRow', (key) => cy.get(`[data-testid="chat-row-${key}"]`));

/**
 * A row of People and agents, found on whichever page it is on. The list is paged ten at a time and a row that needs the person (an agent running, delegating or waiting for you, #1338)
 * sorts above one that does not, so a person with no Direct Message may be past page 1: the first page is waited for, then Next is pressed until the row is on the page.
 * Yields the row.
 */
const showChatRow = (key, pagesLeft = 8) => {
  cy.get('#list-pe > li').should('have.length.greaterThan', 0);
  cy.get('body').then(($b) => {
    if ($b.find(`[data-testid="chat-row-${key}"]`).length) return;
    const next = $b.find('nav[aria-label="People and agents pages"] button[aria-label="Next page"]:not(:disabled)');
    if (!next.length || pagesLeft === 0) throw new Error(`chat-row-${key} is on no page of People and agents`);
    cy.wrap(next).click();
    showChatRow(key, pagesLeft - 1);
  });
};
Cypress.Commands.add('showChatRow', (key) => {
  showChatRow(key);
  return cy.chatRow(key);
});

/** Sets the feature flags (and other settings) through Admin's route. The admin secret stays in Node's env, never in a log. */
Cypress.Commands.add('putSettings', (body) => {
  cy.adminSecret().then((ADMIN_SECRET) => {
    cy.request({ method: 'POST', url: '/api/admin/unlock', headers: H_ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false });
    cy.request({ method: 'PUT', url: '/api/admin/settings', headers: H_ADMIN, body, log: false }).its('status', { log: false }).should('eq', 200);
  });
});
Cypress.Commands.add('setFlags', (flags) => cy.putSettings({ features: flags }));

/** Reports a seeded session again as a reporter would: `over` merges into its session, `agents` maps an agent id to changed fields, `steps` maps a plan step id to its new state. */
/** Ed, who owns the seeded ed-mbp reporter, allows an Admin to respond to his sessions on it, or takes that back (#1251): off by default. */
Cypress.Commands.add('adminMayRespond', (allow) =>
  cy.task('respond:as', { as: 'Ed', method: 'PUT', path: `/peers/reporters/${encodeURIComponent(seeded().machines.mbp.id)}/admin-respond`, body: { allow } }).its('status').should('eq', 200));

Cypress.Commands.add('reportAgain', (key, over, agents, steps, v2, reporter) => cy.task('fleet:report', { key, over, agents, steps, v2, reporter }, { log: false }));

/**
 * Runs axe-core on the page with the WCAG 2.0 to 2.2 A and AA rules, color-contrast and target-size included, and fails with a readable list.
 * `known` lists violations that are real, not yet fixed and tracked: each is { rule, target: RegExp, html?: RegExp (the element's own markup, to be exact) } and is let through only while axe still
 * reports it, so the list cannot go stale (a known violation that is gone fails the test until it is removed from the list).
 */
Cypress.Commands.add('checkA11y', (opts = {}) => {
  const known = opts.known ?? [];
  cy.task('axe:source', null, { log: false }).then((source) => {
    cy.window({ log: false }).then(async (win) => {
      if (!win.axe) win.eval(source);
      const result = await win.axe.run(opts.context ?? win.document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
        rules: { 'color-contrast': { enabled: true }, 'target-size': { enabled: true } },
      });
      const nodes = result.violations.flatMap((v) => v.nodes.map((n) => ({ rule: v.id, impact: v.impact, help: v.help, target: n.target.join(' '), html: n.html })));
      const matches = (k, n) => k.rule === n.rule && k.target.test(n.target) && (!k.html || k.html.test(n.html));
      const isKnown = (n) => known.some((k) => matches(k, n));
      const unknown = nodes.filter((n) => !isKnown(n));
      const lines = unknown.map((n) => `${n.rule} (${n.impact}): ${n.help}: ${n.target}`);
      expect(lines, `axe violations:\n${lines.join('\n')}`).to.have.length(0);
      const stale = known.filter((k) => !nodes.some((n) => matches(k, n)));
      const staleLines = stale.map((k) => `${k.rule} ${k.target}`);
      expect(staleLines, `known violations that axe no longer reports (remove them from the list):\n${staleLines.join('\n')}`).to.have.length(0);
    });
  });
});

/** Lets the page read and write the clipboard (Chrome asks for a permission a headless run cannot answer). */
Cypress.Commands.add('grantClipboard', () => {
  cy.then(() => Cypress.automation('remote:debugger:protocol', { command: 'Browser.grantPermissions', params: { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: Cypress.config('baseUrl') } }));
});

/** The banner row under the top bar that holds the Wall options drawer (#1129), on every page that shows the banner. */
Cypress.Commands.add('displaySettings', () => cy.get('[role=region][aria-label="Display settings"]'));

/**
 * Opens the Wall options drawer, which starts shut on every page load (#1129), and yields its controls: Refresh every, the Shortcuts switch,
 * Theme and the Mode radios. A press outside it or Escape shuts it again, so a test opens it right before it uses a control.
 */
Cypress.Commands.add('openWallOptions', () => {
  cy.displaySettings().find('button[aria-label="Wall options"]').click().should('have.attr', 'aria-expanded', 'true');
  return cy.displaySettings().find('.wallopts-body').should('be.visible');
});

/** The Shortcuts switch inside the Wall options drawer (open it first with cy.openWallOptions). */
Cypress.Commands.add('shortcutsSwitch', () => cy.displaySettings().find('.wallopts-body [role=switch]'));

/** The cards on the wall, in the order shown. */
Cypress.Commands.add('cards', () => cy.get('button.card.sc'));

/** Sets the browser's viewport to a named width the suite checks: 400 (phone), 760, 1040 (the stacked-layout edge) or 1440. */
Cypress.Commands.add('atWidth', (w) => cy.viewport(w, w <= 500 ? 800 : 900));

/**
 * A call as a seeded person's reporter (#683): their reporter config over mutual TLS on the reporter port, run in Node by a task, since the
 * browser cannot present a client certificate and a token is no reporter credential. Yields { status, body } whatever the status.
 */
Cypress.Commands.add('asReporter', (method, path, body, who = 'Ed') => cy.task('mod:call', { who, method, path, body }, { log: false }));

/** Adds a person through Admin's route and yields { name, token } (the token is a fake one the server just made). */
Cypress.Commands.add('addPerson', (name) => {
  cy.adminSecret().then((ADMIN_SECRET) => {
    cy.request({ method: 'POST', url: '/api/admin/unlock', headers: H_ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false });
    cy.request({ method: 'POST', url: '/api/admin/people', headers: H_ADMIN, body: { name }, log: false }).then((res) => {
      expect(res.status).to.be.oneOf([200, 201]);
      return { name, token: res.body.token };
    });
  });
});

/** Signs in as a person made with cy.addPerson. */
Cypress.Commands.add('signInAs', ({ name, token }) => {
  cy.session(['respond', name, token], () => {
    cy.request({ method: 'POST', url: '/api/fleet/respond/sign-in', headers: H_RESPOND, body: { name, token }, log: false }).its('status', { log: false }).should('eq', 200);
  }, { cacheAcrossSpecs: false });
});

/** The Admin menu button with this name (as it reads, without its count badge). */
Cypress.Commands.add('adminPage', (name) => {
  cy.get('nav[aria-label="Admin sections"]').contains('button.navbtn', new RegExp(`^${name}`)).click();
  cy.get('nav[aria-label="Admin sections"] [aria-current=page]').should('contain.text', name);
});

/** The on/off switch of a Settings row, by the row's id: feature-<flag>, notice-<id>, background, card-title-machine, forget-reporters. */
Cypress.Commands.add('settingSwitch', (id) => cy.get(`[role=switch][aria-labelledby^="set-${id}-n"]`));

// The notifications (#1547). The popup in the corner shows one notice at a time, so "it is there" and "it is gone" are read from the area's counts or from the
// list, which hold every notice not yet dismissed.

/** The line of the notifications area: "No notices", or the count and the count of each severity. */
Cypress.Commands.add('noticeBell', (opts) => cy.tid('notice-bell', opts));

/** Opens the list of every notice from the area and yields it. */
Cypress.Commands.add('openNotices', () => {
  cy.noticeBell().click();
  return cy.get('#podium-notice-list').should('be.visible');
});

/** Closes the list with its X, which dismisses nothing. */
Cypress.Commands.add('closeNotices', () => {
  cy.get('#podium-notice-list button[aria-label="Close notifications"]').click();
  cy.get('#podium-notice-list').should('not.exist');
});

/** Opens Admin on a page, already unlocked (by cookie, no typing). */
Cypress.Commands.add('openAdmin', (page) => {
  cy.unlockAdmin();
  cy.visit('/#/admin');
  cy.get('nav[aria-label="Admin sections"]', { timeout: 15000 });
  if (page) cy.adminPage(page);
});
