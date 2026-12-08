// SPEC 8.1 and DECISIONS 88 (#1496), Admin > Archived channels, the permanent delete of an archived group channel: the row's Actions menu (disabled items stay, with the reason in a tooltip), the admin secret
// that cannot ask or approve, a delete at once for the only Admin, and, with more Admins, a request that every Admin must approve (the last approval asks first), one refusal that ends it, and a cancel by the one who asked.
// Every Admin but the one acting gets a lower-right notice (deleted Critical, asked and refused Warning, approved Info); the actor and the people who were in the channel get none; the list shows no message text.
// Not asserted here (unit and server tests): the seven-day expiry and its notice (`server/src/admin/channelDelete.test.ts`, no clock hook in this suite), the reporter callouts, and the storage rules (`server/src/storage/contractChannelDelete.ts`).
// Order: one story on one server (the file resets it once, in `before`): each test reads what the one before it left. Dana is the only Admin until the third test adds Priya, and the last test adds Noor.

const API = '/api/fleet/respond/chat';
const NOTICES = '/api/fleet/respond/group-notices';
const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
const WORDS = 'delete-channel-private-words-4e9b';
const NEEDS_NAMED = 'Needs a named Admin. The admin secret cannot ask for or approve a delete.';

let dana;
let priya;
let noor;
let mia;
let fay;
const ids = {};

const admin = (method, url, body) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, body, failOnStatusCode: false, log: false });
/** Unlocks Admin as the admin secret with a request. */
const unlock = () => cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
/** Unlocks Admin as a named Admin with a request: the cookie is theirs, and their id is the one a delete is recorded under. */
const unlockAs = (p) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: p.name, token: p.token }, log: false }).its('status', { log: false }).should('eq', 200);
const personId = (name) => cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => rows.find((r) => r.name === name).id);
const dialog = () => cy.get('[role=dialog]');
const archivedTable = () => cy.get('table[aria-label="Archived channels"]');
const rowOf = (group) => archivedTable().contains('tbody tr', group);
/** Acknowledges what the signed-in person is owed, so a test reads only the notices it makes. */
const clearNotices = () => cy.request({ url: NOTICES, headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `${NOTICES}/${n.id}/acknowledge`, headers: H, log: false }));
/** What a person is owed of a permanent delete, as `<action>:<severity>`. A sign-in switches the browser's person, so a test calls this last. */
const deleteNoticesOf = (p) => {
  cy.signInAs(p);
  return cy.request({ url: NOTICES, headers: H, log: false }).its('body.notices', { log: false }).then((list) => list.filter((n) => n.action.startsWith('delete')).map((n) => `${n.action}:${n.severity}`));
};
// The row menu closes when the page scrolls, and Cypress scrolls to an element before it clicks, so the summary is scrolled to first, the menu is checked open, and an item is clicked with force.
const openMenu = (group) => {
  rowOf(group).find('summary').scrollIntoView().click();
  rowOf(group).find('details').should('have.attr', 'open');
};
const item = (label) => cy.contains('details[open] .mi', new RegExp(`^${label}$`));
const choose = (group, label) => {
  openMenu(group);
  item(label).click({ force: true });
};
const status = (words) => cy.contains('[role=status]', words);
const navCount = () => cy.get('nav[aria-label="Admin sections"]').contains('button.navbtn', /^Archived channels/);
/** Signs in as a named Admin (their own notices stay unread unless `keep`) and opens Admin > Archived channels as them. */
const openAs = (p, keep = false) => {
  cy.signInAs(p);
  if (!keep) clearNotices();
  unlockAs(p);
  cy.visit('/#/admin');
  cy.get('nav[aria-label="Admin sections"]', { timeout: 15000 });
  cy.adminPage('Archived channels');
};
/** The corner notices show on every page (#1506), Admin included: a named Admin reads one on Admin itself and follows its link to Admin > Archived channels. */
const openAdmin = () => {
  cy.visit('/#/admin');
  cy.get('nav[aria-label="Admin sections"]', { timeout: 15000 });
};
const openFromNotice = (p, words) => {
  cy.signInAs(p);
  unlockAs(p);
  openAdmin();
  return cy.contains('.corner .cnote', words, { timeout: 20000 });
};
const followLink = () => {
  cy.contains('.corner .cnote a', 'Review the request').click();
  cy.get('nav[aria-label="Admin sections"] [aria-current=page]').should('contain.text', 'Archived channels');
};
/** Makes a group of these people and deletes it, which archives its channel; yields nothing. */
const archive = (name, members) => {
  unlock();
  admin('POST', '/groups', { name }).its('body.id').then((id) => {
    ids[name] = id;
    for (const m of members) admin('PUT', `/people/${ids[m]}/groups/${id}`).its('status').should('eq', 200);
  });
  cy.then(() => admin('DELETE', `/groups/${ids[name]}`).its('status').should('eq', 200));
};

describe('admin: permanent delete of an archived channel', () => {
  before(() => {
    cy.resetServer();
    cy.addPerson('Dana').then((p) => { dana = p; });
    cy.addPerson('Priya').then((p) => { priya = p; });
    cy.addPerson('Noor').then((p) => { noor = p; });
    cy.addPerson('Mia').then((p) => { mia = p; });
    cy.addPerson('Fay').then((p) => { fay = p; });
    for (const name of ['Dana', 'Priya', 'Noor', 'Mia', 'Fay']) personId(name).then((id) => { ids[name] = id; });
    cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows').then((rows) => { ids.admins = rows.find((g) => g.name.toLowerCase() === 'administrators').id; });
    cy.then(() => admin('PUT', `/people/${ids.Dana}/groups/${ids.admins}`).its('status').should('eq', 200));
    // solo-crew has a message in it, and Fay was in it and left before it was archived. team-b is a second archived channel, so the count beside the menu has somewhere to drop to.
    unlock();
    admin('POST', '/groups', { name: 'solo-crew' }).its('body.id').then((id) => { ids['solo-crew'] = id; });
    cy.then(() => admin('PUT', `/people/${ids.Mia}/groups/${ids['solo-crew']}`).its('status').should('eq', 200));
    cy.then(() => admin('PUT', `/people/${ids.Fay}/groups/${ids['solo-crew']}`).its('status').should('eq', 200));
    cy.then(() => cy.signInAs(mia));
    cy.then(() => cy.request({ method: 'POST', url: `${API}/group-channels/${ids['solo-crew']}/messages`, headers: H, body: { text: WORDS }, log: false }).its('status', { log: false }).should('eq', 201));
    unlock();
    cy.then(() => admin('DELETE', `/people/${ids.Fay}/groups/${ids['solo-crew']}`).its('status').should('eq', 200));
    cy.then(() => admin('DELETE', `/groups/${ids['solo-crew']}`).its('status').should('eq', 200));
    archive('team-b', ['Mia', 'Fay']);
  });

  it('shows the Actions menu with every item, disabled ones kept with their reason, and gives the admin secret no way to ask or approve', () => {
    cy.openAdmin('Archived channels');
    rowOf('solo-crew').should('exist');
    cy.get('body').should('not.contain.text', WORDS);
    navCount().should('contain.text', '2');
    openMenu('solo-crew');
    cy.get('details[open] [role=menuitem]').should(($i) => expect([...$i].map((i) => i.textContent.trim())).to.deep.eq(['Unarchive', 'Delete permanently', 'Approve', 'Refuse', 'Cancel request']));
    item('Unarchive').should('not.be.disabled');
    // Dana is the only named Admin, so the ask reads Delete permanently; the admin secret has no person to ask as.
    item('Delete permanently').should('be.disabled');
    item('Approve').should('be.disabled');
    item('Refuse').should('be.disabled');
    item('Cancel request').should('be.disabled');
    cy.get('details[open] [role=tooltip]').should('contain.text', NEEDS_NAMED).and('contain.text', 'No request is open.');
    cy.get('body').type('{esc}');
    rowOf('solo-crew').find('details').should('not.have.attr', 'open');
    admin('POST', `/archived-channels/${ids['solo-crew']}/delete-request`).should((r) => {
      expect(r.status).to.eq(403);
      expect(r.body.code).to.eq('named-admin');
    });
    rowOf('solo-crew').should('exist');
  });

  it('deletes at once for the only Admin: a question that says so, the row gone, the count down, no notice to anyone, and the Admin log line', () => {
    openAs(dana);
    cy.contains('Delete permanently removes the channel’s messages').should('exist');
    choose('solo-crew', 'Delete permanently');
    dialog().should('contain.text', 'You are the only Admin, so your approval is enough.').and('contain.text', 'It is deleted when you confirm.').and('contain.text', 'It cannot be undone, and it cannot be unarchived.').and('contain.text', 'The Admin log records it.');
    dialog().contains('button', 'Delete permanently').click();
    dialog().should('not.exist');
    status(/solo-crew-\d+ was permanently deleted\./);
    archivedTable().should('not.contain.text', 'solo-crew');
    navCount().should('contain.text', '1');
    admin('POST', `/archived-channels/${ids['solo-crew']}/unarchive`).its('status').should('eq', 404);
    admin('GET', '/archived-channels').its('body.total').should('eq', 1);
    cy.openAdmin('Admin log');
    cy.get('[aria-label="Admin log"]').contains('tr', /Permanently deleted the channel .+ \(no other Admin existed\)/).should('contain.text', 'Dana');
    cy.get('[aria-label="Admin log"]').should('not.contain.text', WORDS);
    deleteNoticesOf(dana).should('deep.eq', []);
    deleteNoticesOf(mia).should('deep.eq', []);
    deleteNoticesOf(fay).should('deep.eq', []);
  });

  it('asks every Admin with two: a Pending badge with its count and expiry, Unarchive off, and the others told in a Warning that the actor never sees', () => {
    cy.then(() => {
      unlock();
      admin('PUT', `/people/${ids.Priya}/groups/${ids.admins}`).its('status').should('eq', 200);
    });
    archive('team-a', ['Mia', 'Fay']);
    openAs(dana);
    choose('team-a', 'Request permanent delete');
    dialog().should('contain.text', 'This asks every Admin to approve. Nothing is deleted until all 2 have approved. Your request counts as your approval.').and('contain.text', 'One refusal ends the request.').and('contain.text', 'While it is open, this channel cannot be unarchived.');
    dialog().contains('button', 'Request permanent delete').click();
    dialog().should('not.exist');
    status(/You asked to delete team-a-\d+\. 1 of 2 Admins have approved\./);
    rowOf('team-a').should('contain.text', 'Pending').and('contain.text', 'Asked by Dana').and('contain.text', '1 of 2 approved: Dana (you).').and('contain.text', 'Not answered: Priya.').and('contain.text', 'Expires in 7 days').and('contain.text', 'Unarchive is off until it is answered, expires or is refused.');
    openMenu('team-a');
    item('Unarchive').should('be.disabled');
    item('Request permanent delete').should('be.disabled');
    item('Approve').should('be.disabled');
    item('Cancel request').should('not.be.disabled');
    cy.get('details[open] [role=tooltip]').should('contain.text', 'Off while a delete request is open.').and('contain.text', 'A request is already open.').and('contain.text', 'You already answered.');
    cy.get('body').type('{esc}');
    cy.then(() => admin('POST', `/archived-channels/${ids['team-a']}/unarchive`).its('status').should('eq', 409));
    deleteNoticesOf(dana).should('deep.eq', []);
    deleteNoticesOf(mia).should('deep.eq', []);
    deleteNoticesOf(fay).should('deep.eq', []);
    deleteNoticesOf(priya).should('deep.eq', ['delete_requested:warning']);
  });

  it('shows the Admin who is asked a Warning with a link to answer it, and the last approval asks first, deletes at once and tells the Admin who asked in a Critical notice', () => {
    openFromNotice(priya, 'asked to permanently delete team-a').should('have.attr', 'data-severity', 'warn').and('contain.text', 'Warning').and('contain.text', 'Your answer is needed: 1 of 2 Admins has approved.');
    // The same notice is in the corner on the wall too, and on Admin again: it belongs to no page (#1506).
    cy.openConsole('#/');
    cy.contains('.corner .cnote', 'asked to permanently delete team-a', { timeout: 20000 }).should('have.attr', 'data-severity', 'warn');
    openAdmin();
    cy.contains('.corner .cnote', 'asked to permanently delete team-a', { timeout: 20000 });
    followLink();
    rowOf('team-a').should('contain.text', 'Pending').and('contain.text', 'Not answered: Priya (you).');
    openMenu('team-a');
    item('Approve').should('not.be.disabled');
    item('Cancel request').should('be.disabled');
    cy.get('details[open] [role=tooltip]').should('contain.text', 'Only the Admin who asked can cancel it.');
    item('Approve').click({ force: true });
    dialog().should('contain.text', 'Your approval is the last one.').and('contain.text', 'Dana asked.').and('contain.text', 'When you approve, the channel is deleted at once.');
    dialog().contains('button', 'Approve and delete').click();
    dialog().should('not.exist');
    status(/team-a-\d+ was permanently deleted\./);
    archivedTable().should('not.contain.text', 'team-a');
    navCount().should('contain.text', '1');
    deleteNoticesOf(priya).should('deep.eq', ['delete_requested:warning']);
    deleteNoticesOf(dana).should('deep.eq', ['deleted:critical']);
    deleteNoticesOf(mia).should('deep.eq', []);
    cy.signInAs(dana);
    cy.openConsole('#/');
    cy.contains('.corner .cnote', /team-a(-\d+)? was permanently deleted\. All 2 Admins approved\./, { timeout: 20000 }).should('have.attr', 'data-severity', 'crit').and('contain.text', 'Critical');
  });

  it('ends a request on one refusal: a Refused badge, nothing deleted, the row and Unarchive kept, and the Admin who asked told in a Warning', () => {
    openAs(dana);
    choose('team-b', 'Request permanent delete');
    dialog().contains('button', 'Request permanent delete').click();
    dialog().should('not.exist');
    rowOf('team-b').should('contain.text', 'Pending');
    openAs(priya);
    choose('team-b', 'Refuse');
    status(/You refused\. The request to delete team-b-\d+ ended and nothing was deleted\./);
    rowOf('team-b').should('contain.text', 'Refused').and('contain.text', 'Refused by Priya').and('contain.text', 'Nothing was deleted.').and('not.contain.text', 'Pending');
    openMenu('team-b');
    item('Unarchive').should('not.be.disabled');
    cy.get('body').type('{esc}');
    admin('GET', '/archived-channels').its('body.total').should('eq', 1);
    deleteNoticesOf(priya).should('deep.eq', []);
    deleteNoticesOf(dana).should('deep.eq', ['delete_refused:warning']);
    deleteNoticesOf(mia).should('deep.eq', []);
  });

  it('lets only the Admin who asked take a request back, which clears it and tells nobody', () => {
    openAs(dana);
    choose('team-b', 'Request permanent delete');
    dialog().contains('button', 'Request permanent delete').click();
    dialog().should('not.exist');
    rowOf('team-b').should('contain.text', 'Pending');
    openAs(priya);
    openMenu('team-b');
    item('Cancel request').should('be.disabled');
    cy.get('body').type('{esc}');
    admin('POST', `/archived-channels/${ids['team-b']}/delete-request/cancel`).its('body.code').should('eq', 'not-requester');
    openAs(dana);
    choose('team-b', 'Cancel request');
    status(/You took back the request to delete team-b-\d+\./);
    rowOf('team-b').should('not.contain.text', 'Pending').and('not.contain.text', 'Refused');
    openMenu('team-b');
    item('Unarchive').should('not.be.disabled');
    item('Cancel request').should('be.disabled');
    cy.get('body').type('{esc}');
    deleteNoticesOf(priya).should('deep.eq', []);
    deleteNoticesOf(mia).should('deep.eq', []);
  });

  it('needs all three Admins when there are three: an approval with no question tells the others in an Info notice, and the last one deletes', () => {
    cy.then(() => {
      unlock();
      admin('PUT', `/people/${ids.Noor}/groups/${ids.admins}`).its('status').should('eq', 200);
    });
    archive('team-c', ['Mia', 'Fay']);
    // What Noor was owed before the request (the archive, joining Administrators) is acknowledged first, so only the delete's notices are left.
    cy.then(() => cy.signInAs(noor));
    clearNotices();
    openAs(dana);
    choose('team-c', 'Request permanent delete');
    dialog().should('contain.text', 'Nothing is deleted until all 3 have approved.');
    dialog().contains('button', 'Request permanent delete').click();
    dialog().should('not.exist');
    rowOf('team-c').should('contain.text', '1 of 3 approved: Dana (you).').and('contain.text', 'Not answered: Priya, Noor.');
    deleteNoticesOf(priya).should('deep.eq', ['delete_requested:warning']);
    deleteNoticesOf(noor).should('deep.eq', ['delete_requested:warning']);
    openAs(priya);
    choose('team-c', 'Approve');
    dialog().should('not.exist');
    status(/You approved deleting team-c-\d+\. 2 of 3 Admins have approved\./);
    rowOf('team-c').should('contain.text', 'Pending').and('contain.text', '2 of 3 approved').and('contain.text', 'Not answered: Noor.');
    deleteNoticesOf(priya).should('deep.eq', []);
    deleteNoticesOf(dana).should('deep.eq', ['delete_approved:info']);
    // Noor is still owed the request's Warning, which the popup shows ahead of the approval's Info (#1547), so both are read in the list on Admin.
    cy.signInAs(noor);
    unlockAs(noor);
    openAdmin();
    cy.noticeBell({ timeout: 20000 }).should('contain.text', '2 notices');
    cy.openNotices().contains('.cnote', 'approved deleting team-c').should('have.attr', 'data-severity', 'info').and('contain.text', 'Info').and('contain.text', '2 of 3 Admins have approved.');
    cy.closeNotices();
    // Only a request carries the link, so an approval is followed by opening Admin directly.
    cy.visit('/#/admin');
    cy.get('nav[aria-label="Admin sections"]', { timeout: 15000 });
    cy.adminPage('Archived channels');
    choose('team-c', 'Approve');
    dialog().should('contain.text', 'Your approval is the last one.').and('contain.text', 'Dana asked, and Priya approved.');
    dialog().contains('button', 'Approve and delete').click();
    dialog().should('not.exist');
    status(/team-c-\d+ was permanently deleted\./);
    archivedTable().should('not.contain.text', 'team-c');
    navCount().should('contain.text', '1');
    deleteNoticesOf(noor).should('deep.eq', ['delete_requested:warning', 'delete_approved:info']);
    deleteNoticesOf(dana).should('deep.eq', ['delete_approved:info', 'deleted:critical']);
    deleteNoticesOf(priya).should('deep.eq', ['deleted:critical']);
    deleteNoticesOf(mia).should('deep.eq', []);
  });
});
