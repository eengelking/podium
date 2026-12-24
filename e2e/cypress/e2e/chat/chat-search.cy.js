// SPEC 8.1 Chat page (#1036), search: the field "Search all your chats" in the sidebar (a search landmark, "Search Chat"), Enter opens the results pane, which finds a message in General, in My group and in a group
// channel the person is in, marks the words, puts the pinned message first under "Pinned" and the rest under "Other results", says "No message matches" for nothing, and is cleared by "Clear search". A group channel
// the person left shows nothing. The admin secret is told it cannot search. Not asserted here (unit and server tests): the filters' parsing, the paging, and the audiences' routes. An Admin's search of a group
// channel they are not in is in `chat-group-admin-read.cy.js`.
// Order: the tests run in order on one server and a later one reads what an earlier one left (named where it matters); the file resets the server once, in `before`.

const API = '/api/fleet/respond/chat';
const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
const CREW = 'search-crew';
const GENERAL_PINNED = 'Quartz rollout checklist for the pinned note.';
const GENERAL_PLAIN = 'Rotate the quartz key at noon.';
const ALEX = 'Alex mentions quartz in General.';
const MINE = 'A quartz note in My group.';
const CREW_TEXT = 'The quartz stays in the crew channel.';

let maya;
let gid;
const ids = {};

const admin = (method, url) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, failOnStatusCode: false, log: false });
const as = (who, method, path, body) => cy.task('respond:as', { as: who, method, path, body }, { log: false });
const say = (who, channel, text) => as(who, 'POST', `/chat/channels/${channel}/messages`, { text }).its('status', { log: false }).should('eq', 201);
const personId = (name) => cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => rows.find((r) => r.name === name).id);
/** Acknowledges what the person is owed, so a notice in the lower-right corner never covers what a test clicks. */
const clearNotices = () => cy.request({ url: '/api/fleet/respond/group-notices', headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `/api/fleet/respond/group-notices/${n.id}/acknowledge`, headers: H, log: false }));
const search = (words) => {
  cy.get('input[aria-label="Search all your chats"]').clear().type(`${words}{enter}`);
};
const openEd = () => {
  cy.signIn('Ed');
  clearNotices();
  cy.openConsole('#/chat');
  cy.chatRow('c:general').should('exist');
};

describe('chat: search', () => {
  before(() => {
    cy.resetServer();
    cy.putSettings({ chat: { perMinute: 600 } });
    cy.addPerson('Maya').then((p) => { maya = p; });
    cy.request({ method: 'POST', url: '/api/admin/groups', headers: ADMIN, body: { name: CREW }, log: false }).then((res) => { gid = res.body.id; });
    personId('Ed').then((id) => { ids.Ed = id; });
    personId('Maya').then((id) => { ids.Maya = id; });
    cy.then(() => {
      for (const name of ['Ed', 'Maya']) admin('PUT', `/people/${ids[name]}/groups/${gid}`).its('status').should('eq', 200);
    });
    say('Ed', 'general', GENERAL_PINNED);
    say('Ed', 'general', GENERAL_PLAIN);
    say('Alex', 'general', ALEX);
    say('Ed', 'group', MINE);
    cy.then(() => cy.signInAs(maya));
    cy.then(() => cy.request({ method: 'POST', url: `${API}/group-channels/${gid}/messages`, headers: H, body: { text: CREW_TEXT }, log: false }).its('status').should('eq', 201));
    // Ed pins the checklist, so it is the one the results put first.
    cy.signIn('Ed');
    cy.request({ url: `${API}/channels/general/messages?limit=100`, log: false }).its('body.messages').then((ms) => {
      as('Ed', 'PUT', `/chat/channels/general/messages/${ms.find((m) => m.text === GENERAL_PINNED).id}/pin`, { memory: 'me' }).its('status', { log: false }).should('eq', 201);
    });
  });

  it('has a search field in the sidebar, and Enter finds the words in every conversation the person reads, the pinned message first', () => {
    openEd();
    cy.get('[role=search][aria-label="Search Chat"] input').should('have.attr', 'placeholder', 'Search all your chats');
    cy.tid('chat-search-pane').should('not.exist');
    search('quartz');
    cy.tid('chat-search-pane').find('#sx-h').should('contain.text', 'Results for “quartz”');
    cy.tid('chat-search-hit').should('have.length', 5);
    cy.tid('chat-search-pane').should('contain.text', '5 results in 3 conversations').and('contain.text', 'Pinned first');
    cy.tid('chat-search-hit').first().should('have.class', 'pinned').and('contain.text', 'Pinned').and('contain.text', GENERAL_PINNED);
    cy.tid('chat-search-hit').filter('.pinned').should('have.length', 1);
    cy.tid('chat-search-pane').find('.ch-day').should('have.length', 2).first().should('contain.text', 'Pinned');
    cy.tid('chat-search-pane').find('.ch-day').last().should('contain.text', 'Other results');
    cy.tid('chat-search-hit').each(($h) => expect($h.find('.sx-tx b').text().toLowerCase()).to.contain('quartz'));
    cy.tid('chat-search-hit').should(($h) => {
      const all = $h.text();
      for (const t of [GENERAL_PLAIN, ALEX, MINE, CREW_TEXT]) expect(all).to.contain(t);
    });
  });

  it('says so when nothing matches, and clears the search', () => {
    openEd();
    search('zzznomatchzzz');
    cy.tid('chat-search-none').should('contain.text', 'No message matches “zzznomatchzzz”.');
    cy.tid('chat-search-hit').should('not.exist');
    cy.tid('chat-search-clear').click();
    cy.tid('chat-search-pane').should('not.exist');
    cy.get('input[aria-label="Search all your chats"]').should('have.value', '');
  });

  it('shows nothing of a group channel the person left', () => {
    cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
    admin('DELETE', `/people/${ids.Ed}/groups/${gid}`).its('status').should('eq', 200);
    openEd();
    cy.chatRow(`g:${gid}`).should('not.exist');
    search('quartz');
    cy.tid('chat-search-hit').should('have.length', 4);
    cy.tid('chat-search-hit').should(($h) => expect($h.text()).not.to.contain(CREW_TEXT));
    cy.tid('chat-search-pane').should('contain.text', '4 results in 2 conversations');
  });

  it('tells the admin secret that it cannot search Chat', () => {
    cy.signIn('Admin');
    cy.openConsole('#/chat');
    search('quartz');
    cy.tid('chat-search-secret').should('contain.text', 'The admin secret cannot search Chat.');
    cy.tid('chat-search-hit').should('not.exist');
  });
});
