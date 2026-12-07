// SPEC 13.3 and DECISIONS 88 (#1492), Chat's group channels: the private channel of an Admin group of two or more people. Ed and Maya are put in the group platform-team through Admin's own routes,
// so its channel exists, and each sees it in the Chat list marked Private beside General and My group. The thread shows the membership lines ("added Ed", "added Maya") among the messages by time,
// the members (People and Agents) in the panel, a message Ed sends reaches Maya live, and Maya sends one back. Sam, who is in no group, is never shown it and is answered "no such conversation".
// Taking Maya out of the group takes the channel out of her list and writes a "removed" line Ed sees without a reload; deleting the group archives the channel, so it is in nobody's list.
// An Admin's read of a channel (#1490) is in `chat-group-admin-read.cy.js`.
// Order: the tests below are one story on one server (the file resets it once, in `before`): each reads what the one before it left. Not asserted here: Unarchive and the "Archived on" lines after it,
// which need Admin > Archived channels (#1511); the lines are unit tests in `frontend/src/fleet/chat.test.tsx`.

const API = '/api/fleet/respond/chat';
const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
const FROM_ED = 'The release branch is cut, group-first-4b1e';
const FROM_MAYA = 'Thanks Ed, tagging rc1 group-second-7c3d';

let maya;
let sam;
let gid;
let row;

/** Acknowledges what the person is owed (#1488): a group notice stays in the lower-right corner until it is dismissed, over the message box's Send button. */
const clearNotices = () => cy.request({ url: '/api/fleet/respond/group-notices', headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `/api/fleet/respond/group-notices/${n.id}/acknowledge`, headers: H, log: false }));
const openChat = (who) => {
  cy.signIn(who);
  clearNotices();
  cy.openConsole('#/chat');
  cy.chatRow('c:general').should('exist');
};
const openAs = (person) => {
  cy.signInAs(person);
  clearNotices();
  cy.openConsole('#/chat');
  cy.chatRow('c:general').should('exist');
};
const call = (method, url, body) => cy.request({ method, url: `${API}${url}`, headers: H, body, failOnStatusCode: false, log: false });
const admin = (method, url) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, failOnStatusCode: false, log: false });
/** Unlocks Admin with a request, not cy.session, which would blank the page the test has open. */
const unlock = () => cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
const personId = (name) => cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => rows.find((r) => r.name === name).id);

describe('chat: a group channel', () => {
  before(() => {
    cy.resetServer({ seedArgs: '--talk' });
    cy.addPerson('Maya').then((p) => { maya = p; });
    cy.addPerson('Sam').then((p) => { sam = p; });
    cy.request({ method: 'POST', url: '/api/admin/groups', headers: ADMIN, body: { name: 'platform-team' } }).then((res) => {
      gid = res.body.id;
      row = `g:${gid}`;
    });
    cy.then(() => personId('Ed').then((id) => admin('PUT', `/people/${id}/groups/${gid}`)).its('status').should('eq', 200));
    cy.then(() => personId('Maya').then((id) => admin('PUT', `/people/${id}/groups/${gid}`)).its('status').should('eq', 200));
  });

  it('lists the channel for Ed beside General and My group, marked private, with its two people', () => {
    openChat('Ed');
    cy.chatRow(row).should('contain.text', 'platform-team').and('contain.text', 'Private').and('contain.text', '2 people');
    cy.get('#list-ch > li').first().should('have.attr', 'data-testid', 'chat-row-c:general');
    cy.chatRow('c:group').should('exist');
    cy.get('#sec-ch .ch-count').should('have.text', '3');
  });

  it('opens it with the membership lines, who can read it and its members, and takes a message from Ed', () => {
    openChat('Ed');
    cy.chatRow(row).find('button.ch-row').click();
    cy.tid('chat-group-channel').should('exist');
    cy.get('#th-h').should('contain.text', 'platform-team');
    cy.tid('chat-group-private').should('contain.text', 'Private');
    cy.tid('chat-group-scope').should('contain.text', 'Only the people in the group platform-team, and the agents they join, can read and post here.');
    cy.tid('chat-group-line').should('have.length', 2).first().should('contain.text', 'added Ed to the group platform-team');
    cy.tid('chat-members-toggle').click();
    cy.get('#ch-members').should('contain.text', 'Ed').and('contain.text', 'Maya').and('contain.text', 'In the group platform-team');
    cy.get('#ch-members button[aria-label="Close members"]').click();
    cy.get('textarea[data-testid="chat-box"]').type(FROM_ED);
    cy.tid('chat-send').click();
    cy.tid('chat-message').should('have.length', 1).first().should('contain.text', FROM_ED);
    // The lines come before the message: merged by time.
    cy.get('.ch-msgs > li').then(($li) => {
      const kinds = [...$li].filter((li) => !li.classList.contains('ch-day')).map((li) => (li.classList.contains('gc-line') ? 'line' : 'message'));
      expect(kinds).to.deep.eq(['line', 'line', 'message']);
    });
  });

  it('shows Maya the channel with an unread count, reads it, and lets her answer Ed live', () => {
    openAs(maya);
    cy.chatRow(row).find('.unread').should('have.text', '1');
    cy.chatRow(row).find('button.ch-row').click();
    cy.tid('chat-message').should('have.length', 1).first().should('contain.text', FROM_ED).and('contain.text', 'Ed');
    cy.chatRow(row).find('.unread').should('not.exist');
    cy.get('textarea[data-testid="chat-box"]').type(FROM_MAYA);
    cy.tid('chat-send').click();
    cy.tid('chat-message').should('have.length', 2).last().should('contain.text', FROM_MAYA);
  });

  it('lets Ed add one of his own running agents from the members panel, shows it to Maya as joined by Ed, and takes it out again', () => {
    openChat('Ed');
    cy.chatRow(row).find('button.ch-row').click();
    cy.tid('chat-members-toggle').click();
    cy.tid('chat-group-add-agents').should('have.attr', 'aria-expanded', 'false').click();
    cy.tid('chat-group-own-agents').as('own').find('li').should('have.length.at.least', 1).first().find('bdi').invoke('text').as('agent');
    cy.get('@own').find('li').first().contains('button', 'Add').click();
    cy.get('@agent').then((name) => {
      cy.get('#ch-members').contains('.ch-mem-row', name).should('contain.text', 'Joined by you');
      cy.get('@own').contains('li', name).find('button').should('have.text', 'Remove');
      openAs(maya);
      cy.chatRow(row).find('button.ch-row').click();
      cy.tid('chat-members-toggle').click();
      cy.get('#ch-members').contains('.ch-mem-row', name).should('contain.text', 'Joined by Ed');
      cy.tid('chat-group-add-agents').click();
      cy.tid('chat-group-own-agents').should('not.contain.text', name);
      openChat('Ed');
      cy.chatRow(row).find('button.ch-row').click();
      cy.tid('chat-members-toggle').click();
      cy.tid('chat-group-add-agents').click();
      cy.tid('chat-group-own-agents').contains('li', name).contains('button', 'Remove').click();
      cy.get('#ch-members').should('not.contain.text', 'Joined by you');
    });
  });

  it('never shows it to a person in no group, and answers them as it answers a channel that does not exist', () => {
    const refused = (r) => {
      expect(r.status).to.eq(404);
      expect(r.body.error).to.eq('There is no such conversation.');
    };
    openAs(sam);
    cy.chatRow(row).should('not.exist');
    cy.get('#list-ch > li').should('have.length', 2);
    call('GET', `/group-channels/${gid}/messages?limit=50`).then(refused);
    call('POST', `/group-channels/${gid}/messages`, { text: 'let me in' }).then(refused);
    call('GET', '/group-channels').its('body.channels').should('have.length', 0);
  });

  it('takes the channel out of Maya\'s list when she is removed from the group, and shows Ed the line live', () => {
    openChat('Ed');
    cy.chatRow(row).find('button.ch-row').click();
    cy.tid('chat-group-line').should('have.length', 2);
    unlock();
    personId('Maya').then((id) => admin('DELETE', `/people/${id}/groups/${gid}`)).its('status').should('eq', 200);
    cy.tid('chat-group-line').should('have.length', 3).last().should('contain.text', 'removed Maya from the group platform-team').and('contain.text', 'Maya lost access, and Maya\'s messages stay.');
    cy.tid('chat-members-toggle').should('contain.text', '1');
    openAs(maya);
    cy.chatRow(row).should('not.exist');
    call('GET', `/group-channels/${gid}/messages?limit=50`).its('status').should('eq', 404);
  });

  it('is in no Chat list once its group is deleted, for a member or for an Admin, and cannot be read', () => {
    unlock();
    personId('Maya').then((id) => admin('PUT', `/people/${id}/groups/${gid}`)).its('status').should('eq', 200);
    openChat('Ed');
    cy.chatRow(row).should('exist');
    unlock();
    admin('DELETE', `/groups/${gid}`).its('status').should('eq', 200);
    cy.chatRow(row).should('not.exist');
    cy.tid('chat-group-channel').should('not.exist');
    cy.chatRow('c:general').find('button.ch-row').should('have.attr', 'aria-current', 'true');
    call('GET', `/group-channels/${gid}/messages?limit=50`).its('status').should('eq', 404);
    cy.signIn('Admin');
    call('GET', '/group-channels').its('body.channels').should('have.length', 0);
  });
});
