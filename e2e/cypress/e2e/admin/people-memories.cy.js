// SPEC 13.3, 13.8 and 13.13, Admin > Memories > People's memories, and the project's Open memories and Project log (#1403, mockup/podium-admin-memories.html, PROJECT.md "An Admin Never Reads in Silence"):
// the list of people holds counts and no content; opening a person's list or one of their memories asks first, naming who is told and what they see (Cancel reads nothing and leaves no record); a read shows
// a red banner with Stop reading; there is no search, filter or edit (the server refuses each); the person is told in the lower-right corner (Critical, with an X that only closes it, while the read is live; Info with an X that dismisses it after);
// a delete asks a reason and a purge asks one too and says every copy goes and the secret is to be rotated, a reason that looks like a secret is refused, and the person is told of each with the Admin's name
// and the reason, never the memory's text; the Memory record lists the reads, deletes and purges with who was told and no text, and its Show choice picks one kind. The admin secret names no Admin, so it reads nothing.
// Not asserted here: the reporter callout (`podium-reporter`) that goes with each notice, which needs a live session (`server/src/admin/adminMemories.test.ts`, `frontend/src/fleet/memoryReadNotices.test.tsx`).
// Order: the tests below are one story on one server (the file resets it once, in `before`): each reads what the one before it left.
// The server runs with the test read window (SHORT_READS, #1623): a read clears about 15 seconds after its last ping instead of 30 (the words still say 30), and Dana pings
// again from Node (`danaPings`) just before Alex's page opens on her live read, as her open page would.
import { SHORT_READS, seeded } from '../../../support/commands';

const ADMIN = { 'X-Podium-Admin': '1' };
const H = { 'X-Podium-Respond': '1' };
const R = '/api/fleet/respond';
const BRAIN = `${R}/brain`;
const CREW = 'night-crew';
const PROJECT = 'shop';
// A key of the shape the server refuses in a reason, built in two parts so no scanner reads it as a real one.
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;
const DELETE_WHY = 'Moved to the archive under the team rule';
const PURGE_WHY = 'A cloud key was pasted into the body';

let sid;
let dana;
let alexId;
let pid;
const memory = {};

const admin = (method, url, body) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, body, failOnStatusCode: false, log: false });
/** Opens Admin as a named person (their own name and token, as the lock screen takes them), by request so nothing is typed. */
const adminAs = (p) => cy.session(['admin-as', p.name, p.token], () => {
  cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: p.name, token: p.token }, log: false }).its('status', { log: false }).should('eq', 200);
}, { cacheAcrossSpecs: false });
const openPeople = () => {
  adminAs(dana);
  cy.visit('/#/admin');
  cy.get('nav[aria-label="Admin sections"]', { timeout: 15000 });
  cy.adminPage('People\'s memories');
  cy.get('h1').should('have.text', 'People\'s memories');
};
const save = (name, body, over = {}) =>
  cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/memories`, { type: 'feedback', name, description: `About ${name}`, body, global: true, anyway: true, ...over }, 'Alex').then((res) => {
    expect(res.status, JSON.stringify(res.body)).to.eq(201);
    memory[name] = res.body.id;
  });
/** Dana reads Alex's list through the route, with the confirmation said yes to, which is what the page's yes sends. */
const danaReadsAlex = () => {
  adminAs(dana);
  cy.request({ url: `/api/admin/brain/people/${alexId}/memories?confirm=1`, log: false }).its('status').should('eq', 200);
};
/** `ping`, when given, is Dana's open page pinging her read again just before Alex's page opens (from Node, so the browser stays Alex's): the read is live when it loads. */
const alexOpensConsole = (ping) => {
  cy.signIn('Alex');
  if (ping) ping();
  cy.openConsole('#/');
};
/** Dana's open page pings a read, through Admin's route, from Node with an unlock of her own. `path` is under /api/admin. */
const danaPings = (path, body = {}) => cy.then(() => cy.task('admin:as', { name: dana.name, token: dana.token, method: 'POST', path, body }, { log: false })).its('status').should('eq', 200);
/** A notice of the list of every notice, by its words. */
const inList = (words, opts) => cy.openNotices().contains('.cnote', words, opts);
const confirmRead = () => {
  cy.tid('read-confirm-yes').click();
};
const show = (name) => cy.contains('[role=group][aria-label=Show] button', name).click().should('have.attr', 'aria-pressed', 'true');
/** A person's Read memories button, by its label. */
const readButton = (name) => cy.get(`button[aria-label="Read ${name}'s memories"]`);
const recordRows = () => cy.tid('memory-record').find('tbody tr');

describe('admin: People\'s memories, and every read told', () => {
  before(() => {
    cy.resetServer({ env: SHORT_READS }).then((m) => {
      sid = m.sessions.alex;
      alexId = seeded().people.Alex.id;
    });
    cy.setFlags({ brain: true });
    // Alex turns the brain on for the machine the seeded session reports from, so the agent's saves are kept.
    cy.signIn('Alex');
    cy.request(`${BRAIN}/access`).its('body.reporters').then((rs) => {
      const alex = rs.find((r) => r.machine === 'alex-laptop');
      cy.request({ method: 'PUT', url: `${BRAIN}/access/${encodeURIComponent(alex.key)}`, headers: H, body: { mode: 'sync', access: 'readwrite' } }).its('status').should('eq', 200);
    });
    cy.then(() => {
      save('feedback_prefer-tabs', 'Use tabs. Never spaces in the tabs file.', { tags: ['style'] });
      save('user_short-commits', 'Short commits are kept short.', { type: 'user' });
      save('feedback_freeze-date', 'The freeze starts on the first Monday.');
    });
    // Dana is an Admin with a name and a token of her own, so a read has someone to tell the person of; she is not in the crew that owns the shop.
    cy.addPerson('Dana').then((p) => { dana = p; });
    admin('POST', '/groups', { name: CREW }).its('body.id').as('gid');
    admin('POST', '/brain/projects', { name: PROJECT }).its('body.id').then((id) => { pid = id; });
    cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows').then((rows) => { cy.wrap(rows.find((g) => g.name.toLowerCase() === 'administrators').id).as('admins'); });
    cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows').then((rows) => { cy.wrap(rows.find((r) => r.name === 'Dana').id).as('danaId'); });
    cy.then(function () {
      admin('PUT', `/people/${this.danaId}/groups/${this.admins}`).its('status').should('eq', 200);
      admin('PUT', `/people/${alexId}/groups/${this.gid}`).its('status').should('eq', 200);
      admin('PUT', `/brain/projects/${pid}/groups/${this.gid}`).its('status').should('eq', 200);
      admin('PUT', `/brain/projects/${pid}/maintainers/${alexId}`).its('status').should('eq', 200);
    });
  });

  it('puts People\'s memories in the Memories group and lists each person with counts and nothing of their content', () => {
    openPeople();
    cy.get('nav[aria-label="Admin sections"]').find('[role=group][aria-label="Memories"] button.navbtn').should(($b) => expect([...$b].map((b) => b.textContent.replace(/\d+$/, '').trim())).to.deep.eq(['Memory projects', 'People\'s memories', 'Memory record', 'Memory settings']));
    cy.contains('How many memories each person holds. Opening a person\'s list or a memory reads their content, and they are told every time.');
    cy.tid('people-memories').contains('tr', 'Alex').within(() => {
      cy.get('[data-l=Memories]').should('have.text', '3');
      cy.get('[data-l="Recently deleted"]').should('have.text', '0');
    });
    cy.tid('people-memories').should('not.contain.text', 'Use tabs').and('not.contain.text', 'feedback_prefer-tabs');
    readButton('Dana').should('be.disabled');
    cy.get('main[aria-label=Admin] input[type=search]').should('have.length', 1).and('have.attr', 'id', 'people-q');
    cy.contains('A person\'s memory searches, offers, conflicts, import lists, sync state, directory rules and votes are theirs alone. Admin has no page that shows them.');
  });

  it('asks before it reads, names who is told and what they see, and reads nothing and leaves no record when it is cancelled', () => {
    openPeople();
    readButton('Alex').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Read Alex\'s memories?').and('contain.text', 'Alex is told.').and('contain.text', 'You can read, delete and purge. You cannot add, edit, search or filter.')
      .and('contain.text', 'The Admin log records your name, Alex\'s and the time, never the text.');
    cy.tid('read-confirm-see').should('contain.text', 'Dana (an Admin) is reading your memories').and('contain.text', 'podium-reporter').and('contain.text', 'The agent never gets this message.');
    cy.tid('read-confirm-yes').should('have.text', 'Read and tell Alex');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.tid('people-memories').should('be.visible');
    cy.tid('read-banner').should('not.exist');
    cy.request('/api/admin/brain/record').its('body.total').should('eq', 0);
  });

  it('reads after the yes: a red banner with Stop reading, the list with no search or filter, and the server refusing both and every edit', () => {
    openPeople();
    readButton('Alex').click();
    confirmRead();
    cy.get('h1').should('have.text', 'Alex\'s memories');
    cy.contains('You can read, delete and purge. There is no search or filter, and no edit.');
    cy.tid('read-banner').should('contain.text', 'Reading Alex\'s memories as an Admin. You cannot add or edit.').and('contain.text', 'Alex is told while you read, in the console and in their session, and a line stays afterward.').and('contain.text', 'Stop reading');
    cy.get('table[aria-label="Memories of Alex"] tbody tr').should('have.length', 3);
    cy.get('main[aria-label=Admin] input[type=search], main[aria-label=Admin] #mm-q, main[aria-label=Admin] #mm-tag, main[aria-label=Admin] #mm-type').should('not.exist');
    cy.get('#sort-person option').should(($o) => expect([...$o].map((o) => o.textContent)).to.include.members(['Changed, newest first', 'Created, oldest first', 'State, Recently deleted first']));
    cy.contains('table[aria-label="Memories of Alex"] tr', 'feedback_prefer-tabs').should('contain.text', 'About feedback_prefer-tabs');
    cy.get('table[aria-label="Memories of Alex"]').should('not.contain.text', 'Use tabs');
    for (const f of ['q', 'tag', 'type', 'search']) {
      cy.request({ url: `/api/admin/brain/people/${alexId}/memories?confirm=1&${f}=x`, failOnStatusCode: false, log: false }).its('status').should('eq', 400);
    }
    for (const method of ['POST', 'PUT', 'PATCH']) {
      cy.request({ method, url: `/api/admin/brain/memories/${memory['feedback_prefer-tabs']}`, headers: ADMIN, body: { body: 'changed' }, failOnStatusCode: false, log: false }).should((res) => {
        expect(res.status).to.eq(403);
        expect(res.body.code).to.eq('admin-no-edit');
      });
    }
    cy.contains('button', 'Stop reading').click();
    cy.tid('people-memories').should('be.visible');
    cy.openNotices().contains('.cnote', 'You stopped reading');
  });

  it('refuses the admin secret, which names no Admin to tell the person of, and says so on the page', () => {
    cy.openAdmin('People\'s memories');
    readButton('Alex').click();
    cy.tid('read-error').should('contain.text', 'sign in with your own name and token');
    cy.get('[role=alertdialog]').should('not.exist');
    cy.request({ url: `/api/admin/brain/people/${alexId}/memories?confirm=1`, failOnStatusCode: false, log: false }).should((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('admin-read-needs-notice');
    });
  });

  it('tells the person in the console, Critical with an X that only closes it while the read is live and Info with an X after, which dismisses it', () => {
    cy.intercept('POST', '**/brain/admin-reads/seen').as('seen');
    danaReadsAlex();
    alexOpensConsole(() => danaPings(`/brain/people/${alexId}/reading`));
    inList('Dana (an Admin) is reading your memories', { timeout: 20000 }).should('have.attr', 'data-severity', 'crit').and('contain.text', 'Critical').and('contain.text', 'The notice clears about 30 seconds after Dana stops.')
      .and('contain.text', 'It stays in the list while the read is live.').within(() => {
        cy.get('button.x').should('exist');
        cy.contains('a', 'Open My memories').should('have.attr', 'href', '#/me/memories');
      });
    cy.closeNotices();
    // Dana reads on no more, so about 15 seconds later (the test window) it is over: the live notice goes and an Info notice with an X takes its place.
    cy.contains('.cnote', 'is reading your memories', { timeout: 60000 }).should('not.exist');
    inList('Dana (an Admin) read your memories').should('have.attr', 'data-severity', 'info').and('contain.text', 'Info').and('not.contain.text', 'feedback_prefer-tabs').find('button.x').click();
    cy.wait('@seen').its('response.statusCode').should('eq', 200);
    cy.reload();
    cy.get('[data-testid="connection-pill"]', { timeout: 15000 }).should('have.attr', 'data-state', 'live');
    cy.request(`${BRAIN}/admin-reads`).its('body').should((b) => {
      expect(b.live).to.have.length(0);
      expect(b.ended).to.have.length(0);
    });
  });

  it('asks before it opens one memory, and a delete asks for a reason, then tells Alex and moves the memory to Recently deleted', () => {
    openPeople();
    readButton('Alex').click();
    confirmRead();
    cy.tid(`memory-open-${memory['feedback_prefer-tabs']}`).click();
    cy.get('[role=alertdialog]').should('contain.text', 'Open feedback_prefer-tabs?').and('contain.text', 'This is Alex\'s memory.').and('contain.text', 'Alex is told that you opened it.');
    cy.tid('read-confirm-yes').should('have.text', 'Open and tell Alex').click();
    cy.get('h1').should('have.text', 'feedback_prefer-tabs');
    cy.tid('memory-body').should('contain.text', 'Use tabs. Never spaces in the tabs file.');
    cy.contains('button', 'Edit').should('not.exist');
    cy.contains('You cannot edit it, vote on it or share it.');
    cy.tid('memory-delete').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Delete feedback_prefer-tabs?').and('contain.text', 'It moves to Recently deleted. Agents stop getting it now. Alex can restore it.').and('contain.text', 'Alex is told, with your name and your reason.');
    cy.tid('remove-memory-yes').should('have.text', 'Delete and tell Alex').click();
    cy.get('#remove-why-e').should('have.text', 'Write a reason.');
    cy.get('[role=alertdialog]').should('exist');
    cy.get('#remove-why').type(DELETE_WHY);
    cy.tid('remove-memory-yes').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.tid('memory-deleted').should('contain.text', 'Deleted. Gone for good on').and('contain.text', 'Dana deleted it.').and('contain.text', 'Only Alex can restore it.').and('contain.text', `Reason: ${DELETE_WHY}`);
    cy.tid('memory-delete').should('not.exist');
    cy.openNotices().contains('.cnote', 'Deleted').should('contain.text', 'feedback_prefer-tabs is in Recently deleted').and('contain.text', '1 person is told.');
  });

  it('a purge says every copy goes and the secret is to be rotated, refuses a reason that holds a secret, and leaves only a record with no text', () => {
    openPeople();
    readButton('Alex').click();
    confirmRead();
    cy.tid(`memory-open-${memory['user_short-commits']}`).click();
    cy.tid('read-confirm-yes').click();
    cy.get('h1').should('have.text', 'user_short-commits');
    cy.tid('memory-purge').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Purge user_short-commits: exposed secret').and('contain.text', 'Every copy is removed at once and cannot be restored').and('contain.text', 'Alex is told, with your name and your reason.')
      .and('contain.text', 'Rotate the secret.').and('contain.text', 'Say what leaked and where, never the value itself.');
    cy.tid('remove-memory-yes').should('have.text', 'Purge').click();
    cy.get('#remove-why-e').should('have.text', 'Write a reason.');
    cy.get('#remove-why').type(`Leaked ${KEY} in it`);
    cy.tid('remove-memory-yes').click();
    cy.get('#remove-why-e').should('contain.text', 'looks like it holds a secret');
    cy.get('[role=alertdialog]').should('exist');
    cy.get('#remove-why').clear().type(PURGE_WHY);
    cy.tid('remove-memory-yes').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.get('h1').should('have.text', 'Purged memory');
    cy.contains('Only a record is left. It has no text and cannot be restored.');
    cy.contains('dt', 'Purged by').next().should('contain.text', 'Dana');
    // The tombstone's Reason row shows the reason the Admin typed (#1584); the plain words for the store's code show only when nobody typed one (not reachable here: a time-out needs the clock).
    cy.contains('dt', /^Reason$/).next().should('have.text', PURGE_WHY);
    cy.contains('Rotate the secret.');
    cy.get('main[aria-label=Admin]').should('not.contain.text', 'Short commits are kept short.');
    cy.openNotices().contains('.cnote', 'Purged. Now rotate the secret').should('contain.text', 'Every copy Podium holds is gone.');
  });

  it('tells Alex of the delete and of the purge, Critical until Alex closes each, with the Admin\'s name and reason and none of the memory\'s text', () => {
    cy.intercept('POST', '**/brain/admin-reads/seen').as('seen');
    alexOpensConsole();
    inList('deleted one of your memories', { timeout: 20000 }).should('have.attr', 'data-severity', 'crit').and('contain.text', 'Critical').and('contain.text', `Dana (an Admin) deleted one of your memories. Reason: ${DELETE_WHY}`)
      .and('not.contain.text', 'feedback_prefer-tabs').and('not.contain.text', 'Use tabs').within(() => cy.contains('a', 'Open Recently deleted').should('have.attr', 'href', '#/me/memories/trash'));
    cy.get('#podium-notice-list').contains('.cnote', 'purged one of your memories').should('have.attr', 'data-severity', 'crit').and('contain.text', `Dana (an Admin) purged one of your memories, with every copy, for an exposed secret. Reason: ${PURGE_WHY}`)
      .and('not.contain.text', 'user_short-commits').and('not.contain.text', 'Short commits').find('button.x').click();
    cy.wait('@seen').its('response.statusCode').should('eq', 200);
    cy.reload();
    cy.get('[data-testid="connection-pill"]', { timeout: 15000 }).should('have.attr', 'data-state', 'live');
    cy.request(`${BRAIN}/admin-reads`).its('body.acts').should((acts) => {
      expect(acts).to.have.length(1);
      expect(acts[0].kind).to.eq('memory_deleted');
    });
    // The deleted memory is in Alex's Recently deleted, where Alex alone can restore it; the purged one is gone.
    cy.openConsole('#/me/memories/trash');
    cy.get('[data-testid=trash-list]').should('contain.text', 'feedback_prefer-tabs').and('not.contain.text', 'user_short-commits');
    // The Admin's typed reason is kept with the memory, so Alex sees it in the list and on the memory's page (#1584).
    cy.get('[data-testid=trash-list]').should('contain.text', DELETE_WHY).and('contain.text', 'An Admin, Dana');
    cy.contains('a.mm-open', 'feedback_prefer-tabs').click();
    cy.contains('[role=region]', 'Deleted. Gone for good').should('contain.text', `Why: ${DELETE_WHY}`).and('contain.text', 'An Admin, Dana deleted it');
    cy.get('[role=region] a.btn').contains('Back to Recently deleted').should('exist');
  });

  it('shows the typed reason of a deleted memory in the Admin\'s read of the person\'s list, and not on a memory still live', () => {
    openPeople();
    cy.tid('people-memories').contains('tr', 'Alex').within(() => {
      cy.get('[data-l=Memories]').should('have.text', '1');
      cy.get('[data-l="Recently deleted"]').should('have.text', '1');
    });
    readButton('Alex').click();
    confirmRead();
    cy.get('table[aria-label="Memories of Alex"] tbody tr').should('have.length', 2);
    cy.contains('table[aria-label="Memories of Alex"] tr', 'feedback_prefer-tabs').should('contain.text', `Reason: ${DELETE_WHY}`);
    cy.contains('table[aria-label="Memories of Alex"] tr', 'feedback_freeze-date').should('not.contain.text', 'Reason: ');
    cy.contains('button', 'Stop reading').click();
  });

  it('keeps every read, delete and purge in the Memory record with who was told and no text, and its Show choice picks one kind', () => {
    cy.openAdmin('Memory record');
    cy.get('nav[aria-label="Admin sections"] [aria-current=page]').should('contain.text', 'Memory record');
    recordRows().should(($r) => {
      const text = $r.text();
      expect(text).to.contain('Dana (an Admin) read Alex’s memories');
      expect(text).to.contain(`deleted one of your memories. Reason: ${DELETE_WHY}`);
      expect(text).to.contain(`purged one of your memories, with every copy, for an exposed secret. Reason: ${PURGE_WHY}`);
    });
    cy.contains('th', 'Told').should('exist');
    show('Reads');
    recordRows().should(($r) => {
      expect($r.length).to.be.greaterThan(0);
      $r.each((_i, tr) => expect(tr.textContent).to.contain(' read Alex’s memories'));
    });
    show('Deletes and purges');
    recordRows().should(($r) => {
      expect($r).to.have.length(2);
      $r.each((_i, tr) => {
        expect(tr.textContent).to.contain('Dana').and.to.contain('Alex');
        expect(tr.textContent).to.match(/deleted one of your|purged one of your/);
      });
    });
    show('Join, read and leave');
    cy.tid('memory-record').should('not.exist');
    show('All');
    cy.get('main[aria-label=Admin]').should('not.contain.text', 'Use tabs').and('not.contain.text', 'Short commits').and('not.contain.text', 'freeze starts');
    cy.request('/api/admin/brain/record?show=deletes').its('body.total').should('eq', 2);
    cy.request({ url: '/api/admin/brain/record?show=bad', failOnStatusCode: false }).its('status').should('eq', 400);
  });

  it('asks before a project\'s memories or log are read by an Admin who is not a member, and tells its maintainer', () => {
    adminAs(dana);
    cy.visit('/#/admin');
    cy.get('nav[aria-label="Admin sections"]', { timeout: 15000 });
    cy.adminPage('Memory projects');
    cy.get(`button[aria-label="Manage ${PROJECT}"]`).click();
    cy.get('h1').should('have.text', PROJECT);
    cy.tid('project-open-memories').should('have.text', 'Open memories').and('have.attr', 'aria-haspopup', 'dialog');
    cy.tid('project-open-log').should('have.text', 'Project log');
    cy.tid('project-open-memories').click();
    cy.get('[role=alertdialog]').should('contain.text', `Read ${PROJECT}'s memories?`).and('contain.text', `You are not a member of ${PROJECT}.`).and('contain.text', 'Alex is told that you read its memories, and the words you search them for.');
    cy.tid('read-confirm-yes').should('have.text', 'Read and tell them');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.get('h1').should('have.text', PROJECT);
    // The server asks too, and records nothing until the page has said yes.
    cy.request({ url: `/api/admin/brain/projects/${pid}/memories`, failOnStatusCode: false, log: false }).should((res) => {
      expect(res.status).to.eq(409);
      expect(res.body.code).to.eq('confirm');
      expect(res.body.confirm.who.names).to.deep.eq(['Alex']);
    });
    cy.tid('project-open-memories').click();
    cy.tid('read-confirm-yes').click();
    cy.get('h1').should('have.text', `${PROJECT}: memories`);
    cy.tid('read-banner').should('contain.text', `Reading ${PROJECT}'s memories as an Admin who is not a member`).and('contain.text', 'Alex is told while you read');
    cy.tid('project-memories-empty').should('contain.text', 'No memories yet');
    cy.tid('project-memories-log').click();
    cy.get('[role=alertdialog]').should('contain.text', `Read ${PROJECT}'s log?`).and('contain.text', 'Alex is told that you read its memory log.');
    cy.tid('read-confirm-yes').should('have.text', 'Read the log and tell them');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    // The maintainer is told, Critical, with an X that only closes it, while it is live.
    danaReadsProject();
    alexOpensConsole(() => danaPings(`/brain/projects/${pid}/reading`, { what: 'memories' }));
    inList(`Dana (an Admin, not a member) is reading ${PROJECT}’s memories`, { timeout: 20000 }).should('have.attr', 'data-severity', 'crit').within(() => cy.get('button.x').should('exist'));
  });

  it('draws a memory\'s text as Markdown, names a link into a project and tells that project\'s maintainer of it too', () => {
    cy.signIn('Alex');
    cy.request({ method: 'POST', url: `${BRAIN}/projects/${pid}/memories`, headers: H, body: { type: 'project', name: 'project_release-order', description: 'The order of a release', body: 'Changelog, then dist.' } }).then((res) => {
      expect(res.status, JSON.stringify(res.body)).to.eq(201);
      // An agent's save, so the link is by ID as a save stores it.
      save('feedback_release-table', `**Only** when green. See [[id:${res.body.memoryId}]].\n\n| Suite | Command |\n|---|---|\n| Server | \`npm test\` |`);
    });
    openPeople();
    readButton('Alex').click();
    confirmRead();
    cy.then(() => cy.tid(`memory-open-${memory['feedback_release-table']}`).click());
    cy.get('[role=alertdialog]').should('contain.text', 'Alex is told that you opened it.').and('contain.text', `It links to a memory of ${PROJECT}, so Alex is told that you saw its name.`);
    cy.tid('read-confirm-yes').should('have.text', 'Open and tell them').click();
    cy.tid('memory-body').should('contain.text', 'See project_release-order.').within(() => {
      cy.contains('strong', 'Only');
      cy.contains('table td', 'npm test');
      cy.get('button, a').should('not.exist');
    });
    cy.tid('read-banner').should('contain.text', `Alex is told you saw the name of a memory of ${PROJECT}.`);
    alexOpensConsole();
    inList(`Dana (an Admin, not a member) saw the name of a memory of ${PROJECT}`, { timeout: 20000 });
  });
});

/** Dana reads the shop's memories through the route, with the page's yes, so the maintainer is told. */
function danaReadsProject() {
  adminAs(dana);
  cy.request({ url: `/api/admin/brain/projects/${pid}/memories?confirm=1`, log: false }).its('status').should('eq', 200);
}
