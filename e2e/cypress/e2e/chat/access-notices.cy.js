// SPEC 13.13 and DECISIONS 83 (#1433, mockup/podium-memory-notices.html views 3, 4, 6 and 7), the notices of a change to who can read a project and of an Admin's reads, in the lower-right corner on any page:
// an Info notice when access is given (to the person, in their own words, and to the project's maintainer in the others'), a Warning to the maintainer when it is taken from someone, and a Critical notice to the person
// removed from a group that has a channel, which is one notice with the group's own (its X hides it in this browser and acknowledges the group notice). An Admin's read of a group channel and of a project's memory log
// is Critical with an X that only closes it while it is live (and the member's own channel row says "Admin reading"), then an Info notice that has an X, which tells the server it was seen. The corner shows one notice at a time, so each
// is read in the list of every notice. Not asserted here (unit and server tests): the join, read and leave alert, which needs an Admin's read of a memory (`server/src/admin/accessAlerts.test.ts`,
// `frontend/src/fleet/accessNotices.test.tsx`), and the reporter callouts (`server/src/fleet/accessNoticeRoutes.test.ts`).
// Order: the tests below are one story on one server (the file resets it once, in `before`): each reads what the one before it left. A hidden notice is hidden by the browser, which every test starts with none hidden.
// The server runs with the test read window (QUICK_READS, #1623): an Admin's read clears about 10 seconds after its last ping instead of 30 (the words still say 30), and Dana
// pings again from Node (`danaPings`) just before Maya's page opens on a live read, as Dana's open page would.
import { QUICK_READS } from '../../../support/commands';

const R = '/api/fleet/respond';
const CHAT = `${R}/chat`;
const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
const CREW = 'night-crew';
const PROJECT = 'shop';

let maya;
let sam;
let kit;
let dana;
let gid;
let pid;
const ids = {};

const admin = (method, url, body) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, body, failOnStatusCode: false, log: false });
/** Unlocks Admin as the admin secret with a request, which leaves the open page as it is. */
const unlock = () => cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
const asSecret = (method, url, body) => {
  unlock();
  return admin(method, url, body).its('status').should('be.oneOf', [200, 201]);
};
const personId = (name) => cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => rows.find((r) => r.name === name).id);
/** Acknowledges the group notices the signed-in person is owed, so the list holds the access notices and the reads of a test and no other. */
const clearGroupNotices = () => cy.request({ url: `${R}/group-notices`, headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `${R}/group-notices/${n.id}/acknowledge`, headers: H, log: false }));
const openAs = (person) => {
  cy.signInAs(person);
  clearGroupNotices();
  cy.openConsole('#/chat');
  cy.chatRow('c:general').should('exist');
};
/** A notice of the list of every notice, by its test id and words. */
const inList = (words, opts) => cy.openNotices().contains('.cnote', words, opts);
const accessNotice = (words) => inList(words, { timeout: 20000 });
/** Dana's open page pings her read again, from Node with a sign-in of her own, so the browser can be another person's. `path` is under /api/fleet/respond. */
const danaPings = (path, body = {}) => cy.then(() => cy.task('console:call', { name: dana.name, token: dana.token, method: 'POST', path, body }, { log: false })).its('status').should('eq', 200);

describe('chat: the notices of a change to who can read a project, and of an Admin\'s reads', () => {
  before(() => {
    cy.resetServer({ env: QUICK_READS });
    cy.addPerson('Maya').then((p) => { maya = p; });
    cy.addPerson('Sam').then((p) => { sam = p; });
    cy.addPerson('Kit').then((p) => { kit = p; });
    cy.addPerson('Dana').then((p) => { dana = p; });
    admin('POST', '/groups', { name: CREW }).its('body.id').then((id) => { gid = id; });
    admin('POST', '/brain/projects', { name: PROJECT }).its('body.id').then((id) => { pid = id; });
    cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows').then((rows) => { ids.admins = rows.find((g) => g.name.toLowerCase() === 'administrators').id; });
    for (const name of ['Maya', 'Sam', 'Kit', 'Dana']) personId(name).then((id) => { ids[name] = id; });
    cy.then(() => {
      // Maya and Kit are in the crew, so it has a channel; the shop is the crew's, and Maya maintains it. Dana is an Admin who is not in the crew.
      for (const name of ['Maya', 'Kit']) admin('PUT', `/people/${ids[name]}/groups/${gid}`).its('status').should('eq', 200);
      admin('PUT', `/people/${ids.Dana}/groups/${ids.admins}`).its('status').should('eq', 200);
      admin('PUT', `/brain/projects/${pid}/groups/${gid}`).its('status').should('eq', 200);
      admin('PUT', `/brain/projects/${pid}/maintainers/${ids.Maya}`).its('status').should('eq', 200);
    });
  });

  it('tells the person who was added an Info notice in their own words, and its X hides it in this browser only', () => {
    cy.intercept('GET', '**/access-notices').as('feed');
    cy.then(() => asSecret('PUT', `/people/${ids.Sam}/groups/${gid}`));
    openAs(sam);
    cy.wait('@feed');
    accessNotice(`Admin added you to the ${CREW} group. You can now read ${PROJECT}’s memories.`).should('have.attr', 'data-severity', 'info').and('contain.text', 'Info').find('button.x').should('have.attr', 'aria-label').and('match', /^Close notice: /);
    cy.closeNotices();
    cy.noticeBell().should('contain.text', '1 notice').and('contain.text', '1 info');
    cy.openNotices().contains('.cnote', 'Admin added you to').find('button.x').click();
    cy.noticeBell().should('have.text', 'No notices');
    // The server keeps it (another browser of Sam's still has it), and a reload of this browser hides it again.
    cy.request({ url: `${R}/access-notices`, headers: H, log: false }).its('body.notices').should((list) => expect(list.filter((n) => n.action === 'person-added' && n.kind === 'person')).to.have.length(1));
    cy.reload();
    cy.wait('@feed');
    cy.noticeBell().should('have.text', 'No notices');
  });

  it('tells the project\'s maintainer, as an Info notice, that someone was given access, in the words about that person', () => {
    openAs(maya);
    accessNotice(`Admin added Sam to the ${CREW} group. Sam can now read ${PROJECT}’s memories.`).should('have.attr', 'data-severity', 'info').and('contain.text', 'Info');
  });

  it('tells a person removed from a group with a channel in one Critical notice that names the channel and the project, and its X also acknowledges the group notice', () => {
    cy.intercept('POST', '**/group-notices/*/acknowledge').as('ack');
    cy.signInAs(kit);
    clearGroupNotices();
    cy.then(() => asSecret('DELETE', `/people/${ids.Kit}/groups/${gid}`));
    cy.openConsole('#/chat');
    cy.chatRow('c:general').should('exist');
    accessNotice(`You were removed from ${CREW} by Admin. You can no longer read its channel or ${PROJECT}’s memories. What you wrote stays in the channel.`).should('have.attr', 'data-severity', 'crit').and('contain.text', 'Critical').within(() => {
      cy.contains('button', 'Acknowledge').should('not.exist');
      cy.get('button.x').should('exist');
    });
    // It is one notice: the channel's own notice of the same removal is not listed beside it.
    cy.get('#podium-notice-list .cnote').should($l => expect([...$l].filter((c) => c.textContent.includes('You were removed')).length).to.eq(1));
    cy.get('#podium-notice-list').should('not.contain.text', `You were removed from ${CREW} by an Admin.`);
    cy.contains('#podium-notice-list .cnote', 'You were removed').find('button.x').click();
    cy.wait('@ack').its('response.statusCode').should('eq', 200);
    // What is left is Kit's own Info notices of being added to the crew; the removal's Critical is gone, and stays hidden after a reload.
    cy.noticeBell().should('contain.text', '2 notices').and('contain.text', '2 info');
    cy.reload();
    cy.chatRow('c:general').should('exist');
    cy.noticeBell().should('contain.text', '2 notices').and('contain.text', '2 info');
    cy.request({ url: `${R}/group-notices`, headers: H, log: false }).its('body.notices').should((list) => expect(list.filter((n) => n.action === 'removed')).to.have.length(0));
  });

  it('tells the maintainer, as a Warning, that access was taken from someone', () => {
    openAs(maya);
    accessNotice(`Admin removed Kit from the ${CREW} group. Kit can no longer read ${PROJECT}’s memories.`).should('have.attr', 'data-severity', 'warn').and('contain.text', 'Warning');
  });

  it('tells a member, Critical with an X that only closes it while an Admin reads their group channel and marks the channel on their row, then Info with an X that dismisses it when the read ends', () => {
    cy.intercept('GET', '**/group-channel-reads').as('reads');
    cy.intercept('POST', '**/group-channel-reads/seen').as('seen');
    cy.signInAs(dana);
    cy.request({ method: 'POST', url: `${CHAT}/group-channels/${gid}/read`, headers: H, body: { confirm: true }, log: false }).its('status').should('eq', 200);
    danaPings(`/chat/group-channels/${gid}/reading`);
    openAs(maya);
    cy.wait('@reads');
    cy.chatRow(`g:${gid}`).find('[data-testid="chat-tag-reading"]').should('contain.text', 'Admin reading');
    inList(`Dana (an Admin) is reading the channel ${CREW}.`).should('have.attr', 'data-severity', 'crit').and('contain.text', 'Critical').and('contain.text', 'Everyone in it is told while an Admin reads.')
      .and('contain.text', 'The notice clears about 30 seconds after Dana stops.').and('contain.text', 'It cannot be dismissed while the read is live.').within(() => {
        cy.get('button.x').should('exist');
        cy.contains('a', 'Open the channel').should('have.attr', 'href', '#/chat');
      });
    // The X of a live read closes the card for this opening of the list and dismisses nothing: it is listed again, and counted, until the read ends (#1657).
    cy.contains('#podium-notice-list .cnote', 'is reading the channel').find('button.x').click();
    cy.get('#podium-notice-list').should('not.contain.text', 'is reading the channel');
    cy.closeNotices();
    cy.noticeBell().should('contain.text', '1 critical');
    cy.openNotices().should('contain.text', 'is reading the channel');
    cy.closeNotices();
    // Dana does not read on, so about 10 seconds later (the test window) it is over: the live notice and the tag go, and an Info notice that has an X takes its place.
    cy.contains('.cnote', 'is reading the channel', { timeout: 60000 }).should('not.exist');
    cy.chatRow(`g:${gid}`).find('[data-testid="chat-tag-reading"]').should('not.exist');
    inList(`Dana (an Admin) read the channel ${CREW}.`).should('have.attr', 'data-severity', 'info').and('contain.text', 'Info').find('button.x').click();
    cy.wait('@seen').its('response.statusCode').should('eq', 200);
    cy.reload();
    cy.wait('@reads');
    cy.chatRow('c:general').should('exist');
    cy.openNotices().should('not.contain.text', 'read the channel');
    cy.request({ url: `${R}/group-channel-reads`, headers: H, log: false }).its('body').should((b) => {
      expect(b.live).to.have.length(0);
      expect(b.ended).to.have.length(0);
    });
  });

  it('tells a project\'s maintainer, Critical with an X that only closes it while an Admin who is not a member reads its memory log and Info with an X that dismisses it after, and the Admin log says it with no text', () => {
    cy.intercept('GET', '**/access-notices').as('feed');
    cy.intercept('POST', '**/project-reads/seen').as('seen');
    cy.signInAs(dana);
    // An Admin who is not a member reads the log only after the page's confirmation (#1403): without `confirm=1` the server asks and records nothing.
    cy.request({ url: `${R}/brain/projects/${pid}/log`, headers: H, failOnStatusCode: false, log: false }).should((res) => {
      expect(res.status).to.eq(409);
      expect(res.body.code).to.eq('confirm');
    });
    cy.request({ url: `${R}/brain/projects/${pid}/log?confirm=1`, headers: H, log: false }).its('status').should('eq', 200);
    danaPings(`/brain/projects/${pid}/reading`, { what: 'log' });
    openAs(maya);
    cy.wait('@feed');
    inList(`Dana (an Admin, not a member) is reading ${PROJECT}’s memory log.`).should('have.attr', 'data-severity', 'crit').and('contain.text', 'Critical').and('contain.text', 'The notice clears about 30 seconds after Dana stops.')
      .and('contain.text', 'It cannot be dismissed while the read is live.').within(() => cy.get('button.x').should('exist'));
    cy.closeNotices();
    cy.contains('.cnote', 'is reading', { timeout: 60000 }).should('not.exist');
    inList(`Dana (an Admin, not a member) read ${PROJECT}’s memory log.`).should('have.attr', 'data-severity', 'info').and('contain.text', 'Info').find('button.x').click();
    cy.wait('@seen').its('response.statusCode').should('eq', 200);
    cy.reload();
    cy.wait('@feed');
    cy.chatRow('c:general').should('exist');
    cy.openNotices().should('not.contain.text', 'memory log.');
    cy.request({ url: `${R}/access-notices`, headers: H, log: false }).its('body.projectReads').should((p) => {
      expect(p.live).to.have.length(0);
      expect(p.ended).to.have.length(0);
    });
    cy.openAdmin('Admin log');
    cy.get('[aria-label="Admin log"]').contains('tr', `Dana read ${PROJECT}’s memory log, not being a member`);
  });
});
