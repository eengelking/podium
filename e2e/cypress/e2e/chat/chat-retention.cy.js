// SPEC 8.1 and SPEC 7.2 (#1495), Chat's retention: a server that never set the days keeps chat 90 days, Chat shows it in a note at the foot of its list, and the note moves on an open
// page when an Admin saves another number. Admin > Settings has a Chat section that says what the number covers (group channels too, an archived channel never removed) and refuses a bad one in words.
// An Admin is told where it is set; a person is not. One story on one server: each test reads what the one before left, and the last puts the default back.

const ADMIN = { 'X-Podium-Admin': '1' };
const KEEP = '#keep';

let maya;

/** Unlocks Admin with a request, not cy.session, which would blank the page the test has open. */
const unlock = () => cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
const setDays = (n) => {
  unlock();
  return cy.request({ method: 'PUT', url: '/api/admin/settings', headers: ADMIN, body: { chat: { retainDays: n } }, log: false }).its('status').should('eq', 200);
};

describe('chat: the retention note and its setting', () => {
  before(() => {
    cy.resetServer();
    cy.addPerson('Maya').then((p) => { maya = p; });
  });

  it('keeps chat 90 days on a server that never set the days, and tells a person so without saying where it is set', () => {
    unlock();
    cy.request({ url: '/api/admin/settings', headers: ADMIN, log: false }).its('body.chat.retainDays').should('eq', 90);
    cy.signInAs(maya);
    cy.openConsole('#/chat');
    cy.get(KEEP).should('contain.text', 'Chat keeps messages for 90 days.').and('contain.text', "A group channel's membership lines are never removed.").and('not.contain.text', 'Admin > Settings');
  });

  it('moves the note on an open page when an Admin saves another number, with no reload', () => {
    cy.signInAs(maya);
    cy.openConsole('#/chat');
    cy.get(KEEP).should('contain.text', 'for 90 days.');
    setDays(14);
    cy.get(KEEP).should('contain.text', 'Chat keeps messages for 14 days.');
    setDays(1);
    cy.get(KEEP).should('contain.text', 'Chat keeps messages for 1 day.');
    setDays(90);
    cy.get(KEEP).should('contain.text', 'Chat keeps messages for 90 days.');
  });

  it('tells an Admin where it is set and that an archived channel is never removed', () => {
    cy.signIn('Admin');
    cy.openConsole('#/chat');
    cy.get(KEEP).should('contain.text', 'Chat keeps messages for 90 days.').and('contain.text', 'An Admin sets it in Admin > Settings.').and('contain.text', 'retention never removes an archived channel');
  });

  it('has a Chat section in Admin > Settings that says what it covers, saves a good number and refuses a bad one', () => {
    cy.openAdmin('Settings');
    cy.get('h2#admin-chat-h').should('have.text', 'Chat');
    cy.get('#chat-retainDays').should('have.value', '90');
    cy.get('#chat-retainDays').closest('.srow').invoke('text').should('contain', 'a group channel is deleted this long after it was sent').and('contain', 'an archived channel is never removed by this').and('contain', 'The default is 90 days');
    cy.intercept('PUT', '**/api/admin/settings').as('saveSettings');
    cy.get('#chat-retainDays').clear().type('400').blur();
    cy.get('#chat-retainDays').closest('.srow').invoke('text').should('contain', 'Keep chat messages must be a whole number from 1 to 365. Nothing was saved. The saved value, 90, still applies.');
    cy.get('#chat-retainDays').clear().type('30').blur();
    cy.wait('@saveSettings');
    cy.reload();
    cy.adminPage('Settings');
    cy.get('#chat-retainDays').should('have.value', '30');
    setDays(90);
  });

  it('shows the Chat section only while orchestrator messaging is on', () => {
    cy.openAdmin('Settings');
    cy.get('h2#admin-chat-h').should('exist');
    cy.settingSwitch('feature-peer-messaging').click();
    cy.get('h2#admin-chat-h').should('not.exist');
    cy.settingSwitch('feature-peer-messaging').click();
    cy.get('h2#admin-chat-h').should('exist');
  });
});
