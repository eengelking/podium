// SPEC 8.1 Reporters page > Detail > Requests waiting for a person (#1389; PROJECT.md "An Admin Never Reads in Silence"): Admin > Reporters lists the requests between a
// person's own reporters without their words; reading one asks first, shows a red notice and tells the person, who sees it on My reporters, in the top bar, on the
// conversation in Chat and in a line afterward. The callout in the person's terminal is the reporter's and is not in the console (docs/e2e/COVERAGE.md).
// Order: the tests run in order on one server, and a later one reads what an earlier one left (named where it matters). The seed (--talk) gives Ed's reporters an
// Admin's proposal and an agent's request for access; `before` adds a message held for Ed's approval. The server runs with the test read window (QUICK_READS, #1623): a read
// clears about 10 seconds after its last ping instead of 30, by the server's clock, so the spec waits that out in a retrying query, and the Admin's open page pings every
// 5 seconds. The words still say 30 seconds. While Ed's pages show a live read, the Admin pings again from Node (`adminPing`), as the open page would.
import { QUICK_READS, seeded } from '../../../support/commands';

const H = { 'X-Podium-Admin': '1' };
const MACHINE = 'ed-mbp';
const HELD_WORDS = 'HELD-E2E: the old export endpoint still answers. Should I remove it?';
const REASON_WORDS = 'I need the arm64 build tested on a Raspberry Pi before the release.';
// The admin secret signs in as the actor "Admin secret", and that is the name the person is told.
const ADMIN = 'Admin secret';
const DOING = 'reading a held message in your Podium conversation between invoice-v2 and arm64-check';
const DID = 'read a held message in your Podium conversation between invoice-v2 and arm64-check';

const section = () => cy.get('section[aria-labelledby="ar-req-h"]');
const row = (title) => section().contains('[data-testid="admin-request"]', title);
const readButton = (title) => row(title).find('button[aria-haspopup="dialog"]');
const banner = () => cy.tid('admin-request-banner');
const dialog = () => cy.get('[role=dialog][aria-labelledby="ar-dlg-t"]');
const bar = () => cy.get('#podium-top');
const open = (machine = MACHINE) => {
  cy.openAdmin('Reporters');
  cy.get(`button[aria-label="Open details for ${machine}"]`).click();
  section().should('exist');
};
const readHeld = () => {
  readButton('Held message').click();
  dialog().contains('button', 'Read and tell Ed').click();
  banner().should('be.visible');
};
// What Ed's own calls answer, made from Node so the page the Admin has open stays as it is.
const asEd = (method, path, body) => cy.task('respond:as', { as: 'Ed', method, path, body }, { log: false });
const records = () => asEd('GET', '/request-reads').its('body.records');
/** Ed declines every waiting request of one kind. */
const declines = (kind) => asEd('GET', '/peers').then(({ body }) => {
  body.requests.filter((r) => r.kind === kind).forEach((r) => asEd('POST', `/peers/requests/${r.id}`, { answer: 'decline' }).its('status').should('eq', 200));
});
// Read inside `then`: the seed's manifest exists once cy.resetServer() has run.
const hold = (text) => cy.then(() => cy.task('mod:post', { who: 'Ed', path: `/sessions/${seeded().sessions.invoice}/peers/messages`, body: { to: 'arm64-check@build-pi', text } })).its('status').should('be.oneOf', [200, 202]);
/** The held message's reading route, once the Admin has read it (`adminReads`). */
let readingPath = null;
/** The Admin reads the held message and pings it, as the open page does. */
const adminReads = () => {
  cy.unlockAdmin();
  cy.request({ url: `/api/admin/reporters/${seeded().machines.mbp.id}/peers`, log: false }).then(({ body }) => {
    const id = body.requests.rows.find((r) => r.kind === 'message').id;
    const path = `/reporters/${seeded().machines.mbp.id}/peers/requests/${id}`;
    readingPath = `${path}/reading`;
    cy.request({ method: 'POST', url: `/api/admin${path}/read`, headers: H, log: false }).its('status').should('eq', 200);
    cy.request({ method: 'POST', url: `/api/admin${readingPath}`, headers: H, log: false }).its('status').should('eq', 200);
  });
};
/** The Admin's open page pings the read again, from Node, so the browser stays Ed's. */
const adminPing = () => cy.then(() => cy.task('admin:as', { method: 'POST', path: readingPath }, { log: false })).its('status').should('eq', 200);

describe('an Admin reads a waiting request, and the person is told', () => {
  before(() => {
    cy.resetServer({ seedArgs: '--talk', env: QUICK_READS });
    hold(HELD_WORDS);
  });

  it('lists the requests without their words, and the server does not send them', () => {
    cy.unlockAdmin();
    cy.request({ url: `/api/admin/reporters/${seeded().machines.mbp.id}/peers`, log: false }).then(({ body }) => {
      expect(JSON.stringify(body)).not.to.contain('HELD-E2E');
      expect(JSON.stringify(body)).not.to.contain(REASON_WORDS);
    });
    open();
    section().should('contain.text', 'Requests waiting for Ed').and('contain.text', 'Ed is told every time you do.');
    // Three requests fit one page, so there is no pager (#1684).
    section().find('[data-testid="admin-request"]').should('have.length', 3);
    section().find('.apager').should('not.exist');
    row('Held message').should('contain.text', 'From invoice-v2 on ed-mbp to arm64-check on build-pi.');
    row('Access request').should('contain.text', 'Tester on ci-runner-01 asks to send to build-pi.');
    row('Admin proposal').should('contain.text', 'It holds no words, so there is nothing to read.').find('button').should('not.exist');
    section().should('not.contain.text', 'HELD-E2E').and('not.contain.text', REASON_WORDS);
  });

  it('asks first, with Cancel focused and what Ed will see, and cancelling reads nothing', () => {
    open();
    readButton('Held message').should('have.text', 'Read message…').click();
    dialog().should('contain.text', 'Read this held message?').and('contain.text', 'Ed is told that you read it, every time you read it.').and('contain.text', 'What they see').and('contain.text', `${ADMIN} (an Admin) is ${DOING}.`);
    dialog().contains('button', 'Cancel').should('have.focus');
    dialog().contains('button', 'Cancel').click();
    dialog().should('not.exist');
    readButton('Held message').should('have.focus');
    readButton('Access request').click();
    cy.get('body').type('{esc}');
    dialog().should('not.exist');
    records().should('have.length', 0);
  });

  it('shows the words under the row with a red notice, keeps them while it pings, and Stop reading takes them away', () => {
    cy.intercept('POST', '**/peers/requests/*/reading').as('ping');
    open();
    readHeld();
    cy.get('#ar-words').should('have.focus').and('have.text', HELD_WORDS);
    banner().should('contain.text', "Reading a held message of Ed's as an Admin.").and('contain.text', 'Their notice clears about 30 seconds after you stop.');
    cy.checkA11y();
    cy.atWidth(400);
    cy.document().its('documentElement').should((el) => expect(el.scrollWidth).to.be.at.most(400));
    cy.atWidth(1440);
    // The page pings every 5 seconds with the test window (the server gives it half of 10 seconds).
    cy.wait('@ping', { timeout: 30000 }).its('response.statusCode').should('eq', 200);
    cy.get('#ar-words').should('have.text', HELD_WORDS);
    section().find('button').filter(':contains("Stop reading")').should('have.length', 2).last().click();
    cy.get('#ar-words').should('not.exist');
    banner().should('not.exist');
    readButton('Held message').should('have.focus');
    cy.contains('.corner .cnote', 'Stopped reading').should('contain.text', 'Ed gets a line for this read.').find('button[aria-label="Close notice: Stopped reading"]').click();
    cy.contains('.corner .cnote', 'Stopped reading').should('not.exist');
    cy.openAdmin('Admin log');
    cy.contains('td', `${ADMIN} read a held message of Ed (Ed told`).should('exist');
  });

  it('counts the read in the top bar until Ed has seen its line on My reporters', () => {
    // The read of the last test, once its 10 seconds (the test window) have passed.
    cy.signIn('Ed');
    cy.openConsole('#/');
    bar().contains('a', 'My reporters · 3 waiting · 1 Admin read', { timeout: 60000 }).should('exist');
    cy.intercept('POST', '**/request-reads/seen').as('seen');
    bar().contains('a', 'My reporters').click();
    cy.tid('request-read-record').should('have.length', 1).and('contain.text', `${ADMIN} (an Admin) ${DID} on `);
    cy.wait('@seen');
    cy.openConsole('#/');
    bar().contains('a', 'My reporters · 3 waiting').should('not.contain.text', 'Admin read');
  });

  it('shows Ed a live read on every page: the tag, a red notice on My reporters, on the request and on the conversation in Chat', () => {
    adminReads();
    cy.signIn('Ed');
    adminPing();
    cy.visit('/#/history');
    bar().contains('a', 'My reporters').find('[data-testid="request-read-tag"]').should('contain.text', 'Admin reading');
    adminPing();
    cy.openConsole('#/me/reporters');
    cy.tid('request-read-notice').should('contain.text', `${ADMIN} (an Admin) is ${DOING}.`).and('contain.text', `The notice clears about 30 seconds after ${ADMIN} stops.`).find('button').should('not.exist');
    cy.get('[role=group][aria-label="A message waiting for approval"]').should('contain.text', 'Admin reading');
    cy.get('[role=region][aria-label="A message waiting for approval: its words"]').should('have.text', HELD_WORDS);
    cy.get('[role=group][aria-label="A request for access"]').should('not.contain.text', 'Admin reading');
    cy.checkA11y();
    const { invoice, arm } = seeded().sessions;
    const key = `d:dm:${[invoice, arm].sort().join('|')}`;
    adminPing();
    cy.openConsole('#/chat');
    cy.chatRow(key).should('contain.text', 'Admin reading').find('button.ch-row').click();
    cy.tid('request-read-notice').should('contain.text', `${ADMIN} (an Admin) is ${DOING}.`);
    // No more pings: it clears about 10 seconds (the test window) after the last one, and the line stays among the messages.
    cy.tid('request-read-notice', { timeout: 60000 }).should('not.exist');
    cy.tid('chat-record').filter(`:contains("${ADMIN} (an Admin) ${DID} on ")`).should('have.length', 2);
  });

  it('ends the open read when a second one is confirmed, and says a request that goes during a read was answered or removed', () => {
    open();
    readHeld();
    readButton('Access request').click();
    dialog().should('contain.text', 'Reading this ends the read you have open now');
    dialog().contains('button', 'Read and tell Ed').click();
    banner().should('contain.text', "Reading an agent's reason to Ed as an Admin.");
    cy.get('#ar-words').should('have.text', REASON_WORDS);
    section().should('not.contain.text', HELD_WORDS);
    // Ed answers it meanwhile: the next ping (5 seconds at most, the page pings every 5 seconds) says so.
    declines('access');
    section().contains('That request was answered or removed while you were reading', { timeout: 30000 }).should('exist');
    cy.get('#ar-words').should('not.exist');
    banner().should('not.exist');
  });

  it('says nothing was read when the request went before the Admin confirmed', () => {
    hold('HELD-E2E second: also waiting.');
    open();
    section().find('[data-testid="admin-request"]').filter(':contains("Held message")').first().find('button').click();
    dialog().should('exist');
    declines('message');
    dialog().contains('button', 'Read and tell Ed').click();
    section().should('contain.text', 'That request is no longer waiting: it was answered or removed before you read it. Nothing was read, and Ed was not told.');
    banner().should('not.exist');
  });

  it('drops the words when Lock Admin is pressed during a read, and the lock screen says so', () => {
    hold(HELD_WORDS);
    open();
    readHeld();
    cy.contains('button', 'Lock Admin').click();
    cy.contains('Admin is locked. The words you were reading were cleared, and the read has ended.').should('be.visible');
    cy.get('body').should('not.contain.text', HELD_WORDS);
  });

  it('drops the words when messaging is switched off during a read, and Ed keeps the records with messaging off', () => {
    open();
    readHeld();
    cy.setFlags({ 'peer-messaging': false });
    section().contains('Orchestrator messaging was switched off while you were reading.', { timeout: 30000 }).should('exist');
    cy.get('body').should('not.contain.text', HELD_WORDS);
    cy.contains('h2', 'Messaging').should('not.exist');
    cy.signIn('Ed');
    cy.openConsole('#/');
    bar().contains('a', 'Chat').should('not.exist');
    bar().contains('a', 'My reporters').should('exist').click();
    cy.contains('Orchestrator messaging is off').should('be.visible');
    cy.get('[data-testid="request-read-notes"]').should('contain.text', ADMIN);
    // Every other feature that offers a sign-in goes off too: a signed-out browser can still sign in for the records, and the dialog says the same as ever.
    cy.setFlags({ respond: false, 'file-diff': false, 'session-recording': false });
    bar().contains('button', 'Sign out').click();
    bar().contains('button', 'Sign in').click();
    cy.get('[role=dialog]').should('contain.text', 'Use your username and token to sign into Podium. If you do not have a username or token, reach out to your Administrator.').and('not.contain.text', 'To see your reporters');
    cy.then(() => cy.get('[role=dialog] input[type=password]').type(seeded().people.Ed.token, { log: false }));
    cy.get('[role=dialog] input[type=text]').type('Ed');
    cy.get('[role=dialog]').contains('button', 'Sign in').click();
    bar().should('contain.text', 'Signed in as Ed');
    cy.openConsole('#/me/reporters');
    cy.get('[data-testid="request-read-notes"]').should('contain.text', ADMIN);
    cy.setFlags({ 'peer-messaging': true, respond: true, 'file-diff': true, 'session-recording': true });
  });

  it('shows an Administrator their own request with Show and Hide, with no dialog, notice or record', () => {
    cy.unlockAdmin();
    cy.request({ url: '/api/admin/groups', log: false }).then(({ body }) => {
      const admins = body.rows.find((g) => g.builtIn && g.name === 'administrators');
      cy.request({ method: 'PUT', url: `/api/admin/people/${seeded().people.Ed.id}/groups/${admins.id}`, headers: H, log: false }).its('status').should('eq', 200);
    });
    hold('HELD-E2E own: mine to read.');
    records().then((before) => {
      cy.request({ method: 'POST', url: '/api/admin/unlock', headers: H, body: { name: 'Ed', token: seeded().people.Ed.token }, log: false });
      cy.visit('/#/admin');
      cy.adminPage('Reporters');
      cy.get(`button[aria-label="Open details for ${MACHINE}"]`).click();
      section().should('contain.text', 'Requests waiting for you');
      section().should('not.contain.text', 'mine to read');
      section().contains('button', 'Show message').first().should('have.attr', 'aria-expanded', 'false').click();
      dialog().should('not.exist');
      cy.get('#ar-words').should('contain.text', 'HELD-E2E');
      banner().should('not.exist');
      section().contains('button', 'Hide message').should('have.attr', 'aria-expanded', 'true').click();
      cy.get('#ar-words').should('not.exist');
      records().should('have.length', before.length);
    });
  });

  it('keeps "Stopped reading" when the Admin leaves the page that raised it, and takes it away when Admin is locked (#1547)', () => {
    hold('HELD-E2E last: one more to read.');
    open();
    readHeld();
    section().find('button').filter(':contains("Stop reading")').last().click();
    cy.contains('.corner .cnote', 'Stopped reading').should('exist');
    // Moving about the console without a reload: another Admin page, then the wall, then Admin again.
    cy.adminPage('Settings');
    cy.contains('.corner .cnote', 'Stopped reading').should('exist');
    bar().contains('a', 'Fleet').click();
    cy.cards().should('have.length.greaterThan', 0);
    cy.openNotices().contains('.cnote', 'Stopped reading').should('contain.text', 'Ed gets a line for this read.');
    cy.closeNotices();
    // The admin secret's console has no Admin link in the top bar, so the address is changed in place, with no reload.
    cy.window().then((win) => {
      win.location.hash = '#/admin';
    });
    cy.contains('button', 'Lock Admin').click();
    cy.contains('Admin is locked.').should('be.visible');
    cy.noticeBell().should('have.text', 'No notices');
    cy.get('.corner').should('not.exist');
  });
});
