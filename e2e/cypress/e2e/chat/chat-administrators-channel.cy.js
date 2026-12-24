// SPEC 7.2 (#1493), the Administrators group's channel: the built-in group always has a channel, whatever the number of Admins, so a group of none or one has it too. Admin > Groups says "Channel always on,
// cannot be archived or renamed", Maya (an Admin with a person token) sees it in her Chat list marked Private and can post in it, Sam (in no group) never sees it and is answered "no such conversation",
// the admin secret sees no group channel, and no route deletes or renames the group (so the channel is never archived or renamed). One story on one server: each test reads what the one before left.

const API = '/api/fleet/respond/chat';
const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
const FROM_MAYA = 'Admins only, group-admins-9a2f';

let maya;
let sam;
let gid;
let row;

const call = (method, url, body) => cy.request({ method, url: `${API}${url}`, headers: H, body, failOnStatusCode: false, log: false });
const admin = (method, url, body) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, body, failOnStatusCode: false, log: false });
/** Acknowledges what the person is owed (#1488): a group notice stays in the lower-right corner until dismissed, over the message box's Send button. */
const clearNotices = () => cy.request({ url: '/api/fleet/respond/group-notices', headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `/api/fleet/respond/group-notices/${n.id}/acknowledge`, headers: H, log: false }));
/** Unlocks Admin with a request, not cy.session, which would blank the page the test has open. */
const unlock = () => cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
const personId = (name) => cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => rows.find((r) => r.name === name).id);

describe('chat: the Administrators channel', () => {
  before(() => {
    cy.resetServer();
    cy.addPerson('Maya').then((p) => { maya = p; });
    cy.addPerson('Sam').then((p) => { sam = p; });
    cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows').then((rows) => {
      gid = rows.find((g) => g.builtIn).id;
      row = `g:${gid}`;
    });
  });

  it('says in Admin > Groups that the channel is always on, with no one in the group', () => {
    cy.openAdmin('Groups');
    cy.contains('table[aria-label="Groups"] tr', 'administrators').should('contain.text', 'Channel always on, cannot be archived or renamed').and('not.contain.text', 'No channel yet');
  });

  it('lists it for an Admin with a person token, beside General and My group, marked private', () => {
    unlock();
    personId('Maya').then((id) => admin('PUT', `/people/${id}/groups/${gid}`)).its('status').should('eq', 200);
    cy.signInAs(maya);
    cy.openConsole('#/chat');
    cy.chatRow('c:general').should('exist');
    cy.chatRow(row).should('contain.text', 'administrators').and('contain.text', 'Private');
    cy.chatRow('c:group').should('exist');
  });

  it('opens it for Maya, who is its only member, and takes a message from her', () => {
    cy.signInAs(maya);
    clearNotices();
    cy.openConsole('#/chat');
    cy.chatRow(row).find('button.ch-row').click();
    cy.tid('chat-group-channel').should('exist');
    cy.get('#th-h').should('contain.text', 'administrators');
    cy.get('textarea[data-testid="chat-box"]').type(FROM_MAYA);
    cy.tid('chat-send').click();
    cy.tid('chat-message').should('have.length', 1).first().should('contain.text', FROM_MAYA);
  });

  it('never shows it to a person in no group, and answers them as it answers a channel that does not exist', () => {
    const refused = (r) => {
      expect(r.status).to.eq(404);
      expect(r.body.error).to.eq('There is no such conversation.');
    };
    cy.signInAs(sam);
    cy.openConsole('#/chat');
    cy.chatRow('c:general').should('exist');
    cy.chatRow(row).should('not.exist');
    call('GET', `/group-channels/${gid}/messages?limit=50`).then(refused);
    call('POST', `/group-channels/${gid}/messages`, { text: 'let me in' }).then(refused);
    call('GET', '/group-channels').its('body.channels').should('have.length', 0);
  });

  it('shows the admin secret no group channel, and lets no route delete or rename the group', () => {
    cy.signIn('Admin');
    call('GET', '/group-channels').its('body.channels').should('have.length', 0);
    unlock();
    admin('DELETE', `/groups/${gid}`).then((r) => {
      expect(r.status).to.eq(400);
      expect(r.body.error).to.eq('administrators is built in and cannot be deleted');
    });
    admin('PUT', `/groups/${gid}`, { name: 'bosses' }).then((r) => {
      expect(r.status).to.eq(400);
      expect(r.body.error).to.eq('administrators is built in and cannot be renamed');
    });
    cy.signInAs(maya);
    call('GET', '/group-channels').its('body.channels').should('have.length', 1).its(0).should('have.property', 'name', 'administrators');
  });
});
