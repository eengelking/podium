// SPEC 8.1 and DECISIONS 88 rule 7 (#1511), Admin > Archived channels: deleting a group archives its channel, the page lists it (names, who and when, the people then and the messages, never any text),
// searches it, and unarchives it after a question: the same id comes back to Chat for its members, who are told in the lower-right corner, and the Admin log records it. While another group uses the
// name the unarchive is refused in the dialog, with nothing changed. One story on one server: each test reads what the one before left.

const API = '/api/fleet/respond/chat';
const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
const GROUP = 'design-crew';
const WORDS = 'archived-channel-private-words-7c1d';

let ann;
let bob;
let gid;

const admin = (method, url, body) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, body, failOnStatusCode: false, log: false });
/** Unlocks Admin with a request, not cy.session, which would blank the page the test has open. */
const unlock = () => cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
const personId = (name) => cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => rows.find((r) => r.name === name).id);
const dialog = () => cy.get('[role=dialog]');
const archivedTable = () => cy.get('table[aria-label="Archived channels"]');
// The row's Actions menu closes when the page scrolls, and Cypress scrolls to an element before it clicks, so the summary is scrolled to first, the menu is checked open, and the item is clicked with force (#1496).
const chooseFor = (group, label) => {
  archivedTable().contains('tbody tr', group).find('summary').scrollIntoView().click();
  archivedTable().contains('tbody tr', group).find('details').should('have.attr', 'open');
  cy.contains('details[open] .mi', label).click({ force: true });
};
/** Acknowledges what the signed-in person is owed, so a test reads only the notices it makes. */
const clearNotices = () => cy.request({ url: '/api/fleet/respond/group-notices', headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `/api/fleet/respond/group-notices/${n.id}/acknowledge`, headers: H, log: false }));

describe('admin: archived channels', () => {
  before(() => {
    cy.resetServer();
    cy.addPerson('Ann').then((p) => { ann = p; });
    cy.addPerson('Bob').then((p) => { bob = p; });
    unlock();
    admin('POST', '/groups', { name: GROUP }).its('body.id').then((id) => { gid = id; });
    personId('Ann').then((id) => admin('PUT', `/people/${id}/groups/${gid}`).its('status').should('eq', 200));
    personId('Bob').then((id) => admin('PUT', `/people/${id}/groups/${gid}`).its('status').should('eq', 200));
  });

  it('says there is none while nothing is archived, and has no search', () => {
    cy.openAdmin('Archived channels');
    cy.contains('h1', 'Archived channels');
    cy.contains('No archived channels.').should('be.visible');
    cy.contains('A group channel is archived when its group is deleted.').should('be.visible');
    cy.get('#admin-archived-search').should('not.exist');
  });

  it('lists the channel of a deleted group with its counts and no message text, and takes it out of Chat', () => {
    cy.signInAs(ann);
    cy.request({ method: 'POST', url: `${API}/group-channels/${gid}/messages`, headers: H, body: { text: WORDS }, log: false }).its('status', { log: false }).should('eq', 201);
    cy.openAdmin('Groups');
    cy.get(`button[aria-label="Delete the group ${GROUP}"]`).click();
    dialog().should('contain.text', 'Its channel is archived with it, and keeps its messages. An Admin can unarchive it from Archived channels.');
    dialog().contains('button', 'Delete group').click();
    dialog().should('not.exist');
    cy.adminPage('Archived channels');
    archivedTable().contains('tbody tr', new RegExp(`^${GROUP}-\\d+`)).within(() => {
      cy.get('td').eq(1).should('have.text', GROUP);
      cy.get('td').eq(2).should('contain.text', 'by Admin');
      cy.get('td').eq(3).should('have.text', '2');
      cy.get('td').eq(4).should('have.text', '1');
    });
    cy.get('nav[aria-label="Admin sections"] [aria-current=page]').should('contain.text', '1');
    // One channel fits one page, so there is no pager (#1684).
    archivedTable().find('tbody tr').should('have.length', 1);
    cy.get('.apager').should('not.exist');
    cy.get('body').should('not.contain.text', WORDS);
    cy.signInAs(ann);
    cy.openConsole('#/chat');
    cy.chatRow('c:general').should('exist');
    cy.chatRow(`g:${gid}`).should('not.exist');
  });

  it('searches by the group name and says so when nothing matches', () => {
    cy.openAdmin('Archived channels');
    cy.get('#admin-archived-search').type('zzzz');
    cy.contains('No archived channel matches “zzzz”.').should('be.visible');
    cy.contains('button', 'Clear search').click();
    archivedTable().contains('td', GROUP).should('exist');
    cy.get('#admin-archived-search').should('have.value', '').type('DESIGN');
    archivedTable().contains('td', GROUP).should('exist');
  });

  it('refuses the unarchive while another group has the name, with the reason in the dialog, and changes nothing', () => {
    unlock();
    admin('POST', '/groups', { name: GROUP }).its('status').should('eq', 201);
    cy.openAdmin('Archived channels');
    chooseFor(GROUP, 'Unarchive');
    dialog().contains('button', 'Unarchive channel').click();
    dialog().find('[role=alert]').should('contain.text', `Cannot unarchive. The name ${GROUP} is used by another group or channel. Rename that group in Admin > Groups`);
    dialog().contains('button', 'Unarchive channel').should('have.attr', 'aria-disabled', 'true');
    dialog().contains('button', 'Cancel').click();
    dialog().should('not.exist');
    archivedTable().contains('td', GROUP).should('exist');
  });

  it('unarchives it once the name is free: the same channel returns to Chat with its message, its members are told, and the Admin log records it', () => {
    unlock();
    cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => {
      const other = rows.find((g) => g.name === GROUP);
      admin('PUT', `/groups/${other.id}`, { name: 'design-crew-new' }).its('status').should('eq', 200);
    });
    cy.signInAs(ann);
    clearNotices();
    cy.openAdmin('Archived channels');
    chooseFor(GROUP, 'Unarchive');
    dialog().should('contain.text', 'All Admins and the 2 people who were in it when it was archived');
    dialog().contains('button', 'Unarchive channel').click();
    dialog().should('not.exist');
    cy.contains('No archived channels.').should('be.visible');
    cy.signInAs(bob);
    cy.openConsole('#/chat');
    cy.chatRow(`g:${gid}`).should('contain.text', GROUP).find('button.ch-row').click();
    cy.tid('chat-message').should('have.length', 1).first().should('contain.text', WORDS);
    // Bob may be owed other notices of this group too, and the corner shows one at a time (#1547): read it in the list.
    cy.noticeBell({ timeout: 20000 }).should('not.have.text', 'No notices');
    cy.openNotices().contains('.cnote', `The group ${GROUP} was unarchived by`, { timeout: 20000 }).should('contain.text', 'Its channel is back, with its messages and membership lines.');
    cy.closeNotices();
    cy.openAdmin('Admin log');
    cy.get('[aria-label="Admin log"]').contains('tr', `Unarchived the channel ${GROUP}`).should('contain.text', 'Admin secret');
    cy.get('[aria-label="Admin log"]').should('not.contain.text', WORDS);
  });
});
