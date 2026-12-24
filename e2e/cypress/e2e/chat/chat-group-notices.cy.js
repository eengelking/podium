// SPEC 13.3 and DECISIONS 88 rule 9 (#1488, #1547), the notices of a change to a group's channel: every current member is told in the lower-right corner, on any page (History and Admin included), and the notice stays until it is dismissed.
// The corner shows one notice at a time, so where a person is owed two the second is read in the list, and "gone" is read from the notifications area.
// A member's notice has Acknowledge; the person who was removed is told in a critical notice that has only the X, naming who removed them and which group. A revoke is a warning and a restore an info,
// and each writes a line in the channel ("revoked Kit's token", "restored Kit"). A named Admin who makes the change is not told of it, and the others are (the admin secret has no person, so it is never a member).
// Not asserted here (unit and server tests): the reporter callouts (`server/src/fleet/groupNotices.test.ts`, each harness's tests), the Admin log rows (`server/src/admin/groupNoticesAdmin.test.ts`), and the archive, unarchive
// and rename notices. A person whose token is revoked cannot sign in, so the notice owed to them is not read here.
// Order: the tests below are one story on one server (the file resets it once, in `before`): each reads what the one before it left. Each test first acknowledges what its viewers are owed, so it reads only its own.

const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
const NOTICES = '/api/fleet/respond/group-notices';
const GROUP = 'night-shift';

let maya;
let sam;
let kit;
let dana;
let gid;
const ids = {};

const admin = (method, url) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, failOnStatusCode: false, log: false });
/** Unlocks Admin as the admin secret with a request, which leaves the open page as it is. */
const unlock = () => cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
const asSecret = (method, url) => {
  unlock();
  return admin(method, url).its('status').should('eq', 200);
};
const personId = (name) => cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => rows.find((r) => r.name === name).id);
/** Acknowledges what the signed-in person is owed, so a test reads only the notices it makes. */
const clearNotices = () => cy.request({ url: NOTICES, headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `${NOTICES}/${n.id}/acknowledge`, headers: H, log: false }));
const openAs = (person) => {
  cy.signInAs(person);
  clearNotices();
  cy.openConsole('#/chat');
  cy.chatRow('c:general').should('exist');
};
const openAsEd = () => {
  cy.signIn('Ed');
  clearNotices();
  cy.openConsole('#/chat');
  cy.chatRow('c:general').should('exist');
};
const reopenChannel = () => {
  cy.reload();
  cy.chatRow(`g:${gid}`).find('button.ch-row').click();
  cy.tid('chat-group-channel').should('exist');
};
const notice = (words) => cy.contains('.corner .cnote', words, { timeout: 20000 });

describe('chat: the notices of a group channel', () => {
  before(() => {
    cy.resetServer();
    cy.addPerson('Maya').then((p) => { maya = p; });
    cy.addPerson('Sam').then((p) => { sam = p; });
    cy.addPerson('Kit').then((p) => { kit = p; });
    cy.addPerson('Dana').then((p) => { dana = p; });
    cy.request({ method: 'POST', url: '/api/admin/groups', headers: ADMIN, body: { name: GROUP }, log: false }).then((res) => { gid = res.body.id; });
    cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows').then((rows) => { ids.admins = rows.find((g) => g.name.toLowerCase() === 'administrators').id; });
    for (const name of ['Ed', 'Maya', 'Kit', 'Dana', 'Sam']) personId(name).then((id) => { ids[name] = id; });
    cy.then(() => {
      for (const name of ['Ed', 'Maya', 'Kit', 'Dana']) admin('PUT', `/people/${ids[name]}/groups/${gid}`).its('status').should('eq', 200);
      admin('PUT', `/people/${ids.Dana}/groups/${ids.admins}`).its('status').should('eq', 200);
    });
  });

  it('tells a member, live and on any page, that a person was added: an Info notice with Acknowledge and an X that only closes the popup, which Acknowledge clears for good', () => {
    cy.intercept('POST', '**/group-notices/*/acknowledge').as('ack');
    cy.intercept('GET', '**/group-notices').as('read');
    openAs(maya);
    cy.openConsole('#/me/reporters');
    cy.get('h1').should('have.text', 'My reporters');
    cy.then(() => asSecret('PUT', `/people/${ids.Sam}/groups/${gid}`));
    notice(`Sam was added to ${GROUP} by an Admin.`).should('have.attr', 'data-severity', 'info').and('contain.text', 'Info').and('contain.text', 'Sam can read everything in the channel.').within(() => {
      cy.contains('button', 'Acknowledge').should('exist');
      cy.get('button.x').should('exist');
    });
    // Its X puts the popup away and dismisses nothing: the notice stays in the list and the area (#1657).
    notice(`Sam was added to ${GROUP} by an Admin.`).find('button.x').click();
    cy.get('.corner').should('not.exist');
    cy.noticeBell().should('contain.text', '1 notice');
    cy.openNotices().contains('.cnote', `Sam was added to ${GROUP} by an Admin.`).contains('button', 'Acknowledge').should('exist');
    cy.closeNotices();
    // A page load shows it in the popup again, since only this page's popup was put away.
    cy.reload();
    notice(`Sam was added to ${GROUP} by an Admin.`);
    // The same notice is on History and on Admin, which show no group channel (#1547).
    cy.visit('/#/history');
    cy.get('table.htable').should('exist');
    notice(`Sam was added to ${GROUP} by an Admin.`);
    cy.visit('/#/admin');
    cy.get('main[aria-label=Admin]').should('exist');
    notice(`Sam was added to ${GROUP} by an Admin.`).contains('button', 'Acknowledge').click();
    cy.wait('@ack').its('response.statusCode').should('eq', 200);
    cy.noticeBell().should('have.text', 'No notices');
    cy.get('.corner').should('not.exist');
    cy.reload();
    cy.wait('@read').its('response.body.notices').should((list) => expect(list.filter((n) => n.action === 'added' && n.personName === 'Sam')).to.have.length(0));
    cy.noticeBell().should('have.text', 'No notices');
    cy.get('.corner').should('not.exist');
  });

  it('tells the person removed in a Critical notice that names who and which group and has only the X, and tells the members with a Warning to acknowledge', () => {
    cy.intercept('POST', '**/group-notices/*/acknowledge').as('ack');
    openAs(maya);
    openAs(sam);
    cy.then(() => asSecret('DELETE', `/people/${ids.Sam}/groups/${gid}`));
    notice(`You were removed from ${GROUP} by an Admin.`).should('have.attr', 'data-severity', 'crit').and('contain.text', 'Critical').and('contain.text', 'You can no longer read its channel.').within(() => {
      cy.get('button.x').should('have.attr', 'aria-label').and('match', /^Close notice: /);
      cy.contains('button', 'Acknowledge').should('not.exist');
    });
    notice('You were removed from').find('button.x').click();
    cy.wait('@ack').its('response.statusCode').should('eq', 200);
    cy.noticeBell().should('have.text', 'No notices');
    cy.get('.corner').should('not.exist');
    // The members are told too, as a Warning they acknowledge.
    cy.signInAs(maya);
    cy.openConsole('#/chat');
    notice(`Sam was removed from ${GROUP} by an Admin.`).should('have.attr', 'data-severity', 'warn').and('contain.text', 'Warning').and('contain.text', 'What Sam wrote stays.').contains('button', 'Acknowledge').should('exist');
  });

  it('tells a member of a revoke as a Warning and of a restore as an Info, and writes a line for each in the channel Ed has open', () => {
    openAsEd();
    cy.chatRow(`g:${gid}`).find('button.ch-row').click();
    cy.tid('chat-group-channel').should('exist');
    cy.then(() => asSecret('POST', `/people/${ids.Kit}/revoke`));
    notice(`Kit was revoked by an Admin, so Kit is not a member of ${GROUP} while it is revoked.`).should('have.attr', 'data-severity', 'warn').and('contain.text', 'Warning').contains('button', 'Acknowledge').should('exist');
    // A revoke refreshes the consoles like any membership change (a fresh snapshot, which is a chat signal), so the open thread reads its lines again; the channel is opened afresh here all the same, so the check does not wait on that read.
    reopenChannel();
    cy.tid('chat-group-line').last().should('contain.text', "An Admin revoked Kit's token. Kit is not a member while it is revoked, and has no access.");
    cy.tid('chat-members-toggle').click();
    cy.get('#ch-members').should('not.contain.text', 'Kit');
    cy.get('#ch-members button[aria-label="Close panel"]').click();
    cy.then(() => asSecret('POST', `/people/${ids.Kit}/rotate`));
    // The revoke's Warning is still owed and stays in the popup; the restore's Info waits behind it, and both are in the list.
    cy.noticeBell({ timeout: 20000 }).should('contain.text', '2 notices').and('contain.text', '1 warning').and('contain.text', '1 info');
    notice('Kit was revoked by an Admin');
    cy.openNotices().contains('.cnote', `Kit was restored by an Admin, so Kit is a member of ${GROUP} again and can read everything in it.`).should('have.attr', 'data-severity', 'info').and('contain.text', 'Info').contains('button', 'Acknowledge').should('exist');
    cy.closeNotices();
    reopenChannel();
    cy.tid('chat-group-line').last().should('contain.text', 'An Admin restored Kit. Kit is a member again and can read everything in this channel.');
  });

  it('does not tell a named Admin of a change they made, and tells the other member, naming the Admin', () => {
    cy.intercept('GET', '**/group-notices').as('read');
    openAs(maya);
    openAs(dana);
    cy.then(() => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Dana', token: dana.token }, log: false }).its('status').should('eq', 200));
    cy.then(() => admin('PUT', `/people/${ids.Sam}/groups/${gid}`).its('status').should('eq', 200));
    cy.signInAs(maya);
    cy.openConsole('#/chat');
    notice(`Sam was added to ${GROUP} by Dana (an Admin).`).should('have.attr', 'data-severity', 'info');
    cy.signInAs(dana);
    cy.openConsole('#/chat');
    cy.chatRow('c:general').should('exist');
    cy.wait('@read').its('response.body.notices').should((list) => expect(list.filter((n) => n.action === 'added' && n.personName === 'Sam')).to.have.length(0));
    // Dana is owed nothing at all: the area counts none and the corner draws nothing.
    cy.noticeBell().should('have.text', 'No notices');
    cy.get('.corner').should('not.exist');
  });
});

