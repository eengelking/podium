// SPEC 13.3, 8.1 and DECISIONS 88 rule 8 (#1490), an Admin's read of a group channel: an Admin who is not a member sees the channel in a "Group channels" section of the Chat list, apart from their own, and
// opening it shows a page with no content and a "Read as an Admin..." button. The warning's Cancel reads nothing (no record); confirming reads, tells every member, and shows a red banner with Stop reading and no
// message box. A sole Admin (no other Admin who can sign in) also sees the sole-Admin banner on any read, with members or not. A member sees a red notice naming the Admin (the "Admin reading" tag is on the Admin's own Group channels row and, since #1433, on the member's own row),
// and a record line that stays. The admin secret is offered no read and the route refuses it 403 `needs-named-admin`. An Admin who is a member reads as a member with no record. An Admin's browse of a person's
// conversations (`?owner=`) lists no group channel, and an archived channel cannot be read. An Admin's search (#1036) of a group channel picked in the results' Conversation filter asks first with its own warning ("Search and tell N members"), shows a red note with Stop, and tells the members the same way. Not asserted here (unit and server tests): the reporter callout and the Admin log rows.
// Order: the tests below are one story on one server (the file resets it once, in `before`): each reads what the one before it left. The read that a member must see live is made through the API the way the
// Admin's open page makes it, because only one browser is open at a time. A reading shows for 30 seconds after the last ping, so a tag read on a row is read on a channel no one has read.
// The server runs with the test read window (SHORT_READS, #1623): 15 seconds instead of 30 (the words still say 30), and Dana pings again from Node (`danaPings`) before
// another person's page opens on her live read, as her open page would.
import { SHORT_READS } from '../../../support/commands';

const API = '/api/fleet/respond/chat';
const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
const CREW = 'night-crew';
const QUIET = 'quiet-crew';
const TEXT = 'The rollout key rotates at noon, crew-text-5d2a';

let maya;
let sam;
let dana;
let erin;
let gid;
let qid;
let iid;
const ids = {};

const admin = (method, url) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, failOnStatusCode: false, log: false });
/** Unlocks Admin as the admin secret with a request, which leaves the open page as it is. */
const unlock = () => cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
const personId = (name) => cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => rows.find((r) => r.name === name).id);
const call = (method, url, body) => cy.request({ method, url: `${API}${url}`, headers: H, body, failOnStatusCode: false, log: false });
/** Acknowledges what the person is owed, so a notice left in the lower-right corner never covers what a test clicks. */
const clearNotices = () => cy.request({ url: '/api/fleet/respond/group-notices', headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `/api/fleet/respond/group-notices/${n.id}/acknowledge`, headers: H, log: false }));
const openAs = (person) => {
  cy.signInAs(person);
  clearNotices();
  cy.openConsole('#/chat');
  cy.chatRow('c:general').should('exist');
};
const openOther = (id) => {
  cy.chatRow(`g:${id}`).closest('#list-gr').should('exist');
  cy.chatRow(`g:${id}`).find('button.ch-row').click();
  cy.tid('chat-group-before-read').should('exist');
};
const reads = (id) => call('GET', `/group-channels/${id}/reads`).its('body.adminReads', { log: false });
/** Dana's open page pings her read again, from Node with a sign-in of her own, so the browser can be another person's. `path` is under /api/fleet/respond. */
const danaPings = (path, body = {}) => cy.then(() => cy.task('console:call', { name: dana.name, token: dana.token, method: 'POST', path, body }, { log: false })).its('status').should('eq', 200);

describe('chat: an Admin reads a group channel', () => {
  before(() => {
    cy.resetServer({ env: SHORT_READS });
    cy.addPerson('Maya').then((p) => { maya = p; });
    cy.addPerson('Sam').then((p) => { sam = p; });
    cy.addPerson('Dana').then((p) => { dana = p; });
    cy.addPerson('Erin').then((p) => { erin = p; });
    cy.addPerson('Kit');
    cy.addPerson('Lee');
    cy.request({ method: 'POST', url: '/api/admin/groups', headers: ADMIN, body: { name: CREW }, log: false }).then((res) => { gid = res.body.id; });
    cy.request({ method: 'POST', url: '/api/admin/groups', headers: ADMIN, body: { name: QUIET }, log: false }).then((res) => { qid = res.body.id; });
    cy.request({ method: 'POST', url: '/api/admin/groups', headers: ADMIN, body: { name: 'idle-crew' }, log: false }).then((res) => { iid = res.body.id; });
    cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows').then((rows) => { ids.admins = rows.find((g) => g.name.toLowerCase() === 'administrators').id; });
    for (const name of ['Maya', 'Sam', 'Dana', 'Erin', 'Kit', 'Lee']) personId(name).then((id) => { ids[name] = id; });
    cy.then(() => {
      for (const name of ['Maya', 'Sam']) admin('PUT', `/people/${ids[name]}/groups/${gid}`).its('status').should('eq', 200);
      for (const name of ['Maya', 'Sam']) admin('PUT', `/people/${ids[name]}/groups/${iid}`).its('status').should('eq', 200);
      for (const name of ['Kit', 'Lee']) admin('PUT', `/people/${ids[name]}/groups/${qid}`).its('status').should('eq', 200);
      admin('PUT', `/people/${ids.Dana}/groups/${ids.admins}`).its('status').should('eq', 200);
    });
    // Maya says something in the channel, so there is text an Admin must not see before reading.
    cy.then(() => cy.signInAs(maya));
    cy.then(() => call('POST', `/group-channels/${gid}/messages`, { text: TEXT }).its('status').should('eq', 201));
  });

  it('lists the channel for an Admin who is not in it under Group channels, apart from their own, and opens a page with no content and a Read as an Admin button', () => {
    openAs(dana);
    cy.get('#sec-gr').should('exist');
    cy.get('#list-gr > li').should('have.length', 3);
    // Dana's own channels: General, My group and the Administrators channel (#1493), which always exists and has Dana as a member.
    cy.get('#list-ch > li').should('have.length', 3);
    cy.chatRow(`g:${ids.admins}`).closest('#list-ch').should('exist');
    cy.chatRow(`g:${gid}`).closest('#list-gr').should('exist');
    cy.chatRow(`g:${gid}`).should('contain.text', CREW).and('contain.text', '2 members').and('contain.text', 'Private').and('contain.text', 'Reading tells members');
    openOther(gid);
    cy.get('#th-h').should('contain.text', CREW);
    cy.tid('chat-group-before-read').should('contain.text', `${CREW} is a private channel.`).and('not.contain.text', TEXT);
    cy.tid('chat-message').should('not.exist');
    cy.tid('chat-box').should('not.exist');
    cy.tid('chat-group-read-as-admin').should('have.text', 'Read as an Admin…');
    reads(gid).should('have.length', 0);
  });

  it('reads nothing and records nothing when the warning is cancelled', () => {
    openAs(dana);
    openOther(gid);
    cy.tid('chat-group-read-as-admin').click();
    cy.get('[role=alertdialog]').should('have.attr', 'aria-labelledby', 'gcr-h');
    cy.get('#gcr-h').should('have.text', `Read ${CREW} as an Admin?`);
    cy.tid('chat-group-warning').should('contain.text', `${CREW} is a private channel.`).and('contain.text', 'Reading it tells all 2 members, in the console and in podium-reporter, for as long as you read.').and('contain.text', 'never the text');
    cy.tid('chat-group-confirm-read').should('have.text', 'Read and tell 2 members');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.tid('chat-group-before-read').should('exist').and('not.contain.text', TEXT);
    cy.tid('chat-group-admin-reading').should('not.exist');
    cy.tid('chat-message').should('not.exist');
    reads(gid).should('have.length', 0);
  });

  it('reads after the warning is confirmed: a red banner with Stop reading, the sole-Admin banner, no message box, and the record when the read stops', () => {
    openAs(dana);
    openOther(gid);
    cy.tid('chat-group-read-as-admin').click();
    cy.tid('chat-group-confirm-read').click();
    cy.tid('chat-group-admin-reading').should('contain.text', `You are reading ${CREW} as an Admin. You cannot send here.`).and('contain.text', 'All 2 members are told, in the console and in the reporter, while you read.').and('contain.text', 'never the text');
    cy.tid('chat-group-stop-reading').should('have.text', 'Stop reading');
    cy.tid('chat-group-sole-admin').should('contain.text', 'You are the only Admin, so no other Admin was told.');
    cy.tid('chat-message').should('have.length', 1).first().should('contain.text', TEXT);
    cy.tid('chat-box').should('be.disabled');
    cy.tid('chat-send').should('be.disabled');
    cy.tid('chat-group-stop-reading').click();
    cy.tid('chat-group-admin-reading').should('not.exist');
    cy.tid('chat-group-before-read').should('not.contain.text', TEXT);
    cy.tid('chat-group-records').should('contain.text', 'Dana (an Admin) read this channel on');
    reads(gid).should('have.length', 1);
  });

  it('shows the sole Admin the same banner on a read of a channel that has no members, and tells them the other Admins are told', () => {
    unlock();
    for (const name of ['Kit', 'Lee']) admin('POST', `/people/${ids[name]}/revoke`).its('status').should('eq', 200);
    openAs(dana);
    cy.chatRow(`g:${qid}`).should('contain.text', QUIET).and('contain.text', '0 members');
    openOther(qid);
    cy.tid('chat-group-read-as-admin').click();
    cy.tid('chat-group-warning').should('contain.text', 'No one is in it now, so the other Admins are told that you read it.');
    cy.tid('chat-group-confirm-read').should('have.text', 'Read and tell the other Admins').click();
    cy.tid('chat-group-admin-reading').should('contain.text', `You are reading ${QUIET} as an Admin.`).and('contain.text', 'No one is in it to be told.');
    cy.tid('chat-group-sole-admin').should('exist');
    cy.tid('chat-group-empty-told').should('not.exist');
    cy.tid('chat-group-stop-reading').click();
    cy.tid('chat-group-before-read').should('exist');
  });

  it('tells a member in a red notice that names the Admin, marks the channel Admin reading in the Admin\'s list, and leaves a record line', () => {
    // Dana's read, as her open page makes it.
    cy.signInAs(dana);
    call('POST', `/group-channels/${gid}/read`, { confirm: true }).its('status').should('eq', 200);
    // The Admin's own list says the channel is being read (the Admin reading tag is on the Group channels row), and since #1433 the member's own row for it says so too.
    openAs(dana);
    cy.chatRow(`g:${gid}`).find('[data-testid="chat-tag-reading"]').should('contain.text', 'Admin reading');
    danaPings(`/chat/group-channels/${gid}/reading`);
    openAs(maya);
    cy.chatRow(`g:${gid}`).closest('#list-ch').should('exist');
    cy.chatRow(`g:${gid}`).find('[data-testid="chat-tag-reading"]').should('contain.text', 'Admin reading');
    cy.chatRow(`g:${gid}`).find('button.ch-row').click();
    cy.tid('chat-group-reading-banner').should('contain.text', 'Dana (an Admin) is reading this channel.').and('contain.text', 'Everyone in it is told while an Admin reads.').and('contain.text', 'The notice clears about 30 seconds after Dana stops.');
    // The record line is there at once and stays.
    cy.tid('chat-group-read-record').first().should('contain.text', 'Dana (an Admin) read this channel on ');
    cy.tid('chat-group-read-record').first().should('not.contain.text', TEXT);
    // Dana does not ping again, so the banner clears about 15 seconds (the test window) after the read, with no signal to move the page.
    cy.tid('chat-group-reading-banner', { timeout: 60000 }).should('not.exist');
    cy.tid('chat-group-read-record').first().should('contain.text', 'Dana (an Admin) read this channel on ');
  });

  it('offers the admin secret no read and refuses its route', () => {
    cy.signIn('Admin');
    cy.openConsole('#/chat');
    // The tag is read on a channel no one has read (the others show "Admin reading" for 30 seconds after a read).
    cy.chatRow(`g:${iid}`).should('contain.text', 'Needs a named Admin');
    openOther(gid);
    cy.tid('chat-group-before-read').should('contain.text', 'The admin secret cannot read a group channel.').and('not.contain.text', TEXT);
    cy.tid('chat-group-read-as-admin').should('not.exist');
    call('POST', `/group-channels/${gid}/read`, { confirm: true }).then((r) => {
      expect(r.status).to.eq(403);
      expect(JSON.stringify(r.body)).to.contain('needs-named-admin');
      expect(JSON.stringify(r.body)).not.to.contain(TEXT);
    });
  });

  it('lets an Admin search a group channel they are not in: the pick asks first, Cancel searches nothing, and confirming shows the red note with Stop and tells the members', () => {
    openAs(dana);
    cy.get('input[aria-label="Search all your chats"]').type('rollout{enter}');
    cy.tid('chat-search-pane').should('exist');
    cy.get('input[placeholder="Any you can read"]').type('night');
    cy.contains('[role=option]', CREW).should('contain.text', 'not yours: searching it tells its 2 members').click();
    cy.get('[role=group][aria-label="Conversations searched"]').should('contain.text', `${CREW}, searching it tells its members`);
    cy.tid('chat-search-pick').should('contain.text', `You are not in ${CREW}. Searching it asks first, and tells its 2 members.`);
    cy.tid('chat-search-hit').should('not.exist');
    reads(gid).then((before) => {
      cy.tid('chat-search-ask').click();
      cy.get('[role=alertdialog]').should('have.attr', 'aria-labelledby', 'gcr-h');
      cy.get('#gcr-h').should('have.text', `Search ${CREW} as an Admin?`);
      cy.tid('chat-group-warning').should('contain.text', 'all 2 members are told, in the console and in podium-reporter, for as long as you search').and('contain.text', 'never the text');
      cy.tid('chat-group-confirm-read').should('have.text', 'Search and tell 2 members');
      cy.contains('[role=alertdialog] button', 'Cancel').click();
      cy.get('[role=alertdialog]').should('not.exist');
      cy.tid('chat-search-pick').should('exist');
      cy.tid('chat-search-hit').should('not.exist');
      reads(gid).should('have.length', before.length);
      cy.tid('chat-search-ask').click();
      cy.tid('chat-group-confirm-read').click();
      cy.tid('chat-search-admin-reading').should('contain.text', `You are searching ${CREW} as an Admin. You cannot send here.`).and('contain.text', 'All 2 members are told, in the console and in the reporter, while you search.').and('contain.text', 'never the text');
      cy.tid('chat-search-hit').should('have.length', 1).first().should('contain.text', TEXT);
      // Reads of one channel by one Admin less than 30 minutes apart are one record (the earlier read by Dana), so the search adds no second line; the record stays and holds no text.
      reads(gid).should('have.length', before.length);
    });
    cy.tid('chat-search-stop').should('have.text', 'Stop').click();
    cy.tid('chat-search-admin-reading').should('not.exist');
    cy.tid('chat-search-hit').should('not.exist');
    // The member is told, as for a read: the channel's row says Admin reading and its banner names the Admin.
    danaPings('/chat/search/group-channels/reading', { picked: [gid] });
    openAs(maya);
    cy.chatRow(`g:${gid}`).find('[data-testid="chat-tag-reading"]').should('contain.text', 'Admin reading');
    cy.chatRow(`g:${gid}`).find('button.ch-row').click();
    cy.tid('chat-group-reading-banner').should('contain.text', 'Dana (an Admin) is reading this channel.');
    cy.tid('chat-group-read-record').first().should('contain.text', 'Dana (an Admin) read this channel on ').and('not.contain.text', TEXT);
  });

  it('refuses a read that was not confirmed, and a person who is not an Admin', () => {
    cy.signInAs(dana);
    call('POST', `/group-channels/${gid}/read`, {}).its('status').should('eq', 409);
    cy.signInAs(sam);
    call('POST', `/group-channels/${gid}/read`, { confirm: true }).its('status').should('eq', 404);
    call('GET', `/group-channels/${gid}/reads`).its('status').should('eq', 404);
  });

  it('lists no group channel while an Admin browses a person\'s conversations', () => {
    openAs(dana);
    cy.get('#list-gr > li').should('have.length', 3);
    cy.tid('chat-read-as').select('Maya');
    cy.chatRow(`g:${gid}`).should('not.exist');
    cy.get('#sec-gr').should('not.exist');
  });

  it('lets an Admin who is a member read as a member, with no warning and no record, and the sole-Admin banner is gone once another Admin can be told', () => {
    unlock();
    admin('PUT', `/people/${ids.Erin}/groups/${gid}`).its('status').should('eq', 200);
    admin('PUT', `/people/${ids.Erin}/groups/${ids.admins}`).its('status').should('eq', 200);
    cy.signInAs(erin);
    reads(gid).then((before) => {
      openAs(erin);
      cy.chatRow(`g:${gid}`).closest('#list-ch').should('exist');
      cy.chatRow(`g:${gid}`).find('button.ch-row').click();
      cy.tid('chat-group-channel').should('exist');
      cy.tid('chat-message').should('have.length', 1).first().should('contain.text', TEXT);
      cy.tid('chat-box').should('be.enabled');
      cy.tid('chat-group-admin-reading').should('not.exist');
      call('POST', `/group-channels/${gid}/read`, { confirm: true }).then((r) => {
        expect(r.status).to.eq(200);
        expect(r.body.read).to.eq(null);
      });
      reads(gid).should('have.length', before.length);
    });
    // Dana, who is not a member, now has another Admin to tell, so the sole-Admin banner is not shown.
    openAs(dana);
    openOther(gid);
    cy.tid('chat-group-read-as-admin').click();
    cy.tid('chat-group-warning').should('contain.text', 'Reading it tells all 3 members');
    cy.tid('chat-group-confirm-read').click();
    cy.tid('chat-group-admin-reading').should('contain.text', 'All 3 members are told');
    cy.tid('chat-group-sole-admin').should('not.exist');
    cy.tid('chat-group-stop-reading').click();
  });

  it('cannot be read once its group is deleted, and is in no list', () => {
    unlock();
    admin('DELETE', `/groups/${gid}`).its('status').should('eq', 200);
    openAs(dana);
    cy.chatRow(`g:${gid}`).should('not.exist');
    call('POST', `/group-channels/${gid}/read`, { confirm: true }).its('status').should('eq', 404);
  });
});
