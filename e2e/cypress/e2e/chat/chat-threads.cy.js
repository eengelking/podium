// SPEC 8.1 Chat page (#1608), threads: the replies to a message are read in the right panel's Thread tab and not in the main chat; the count under a root ("N replies", "Last reply") opens the thread and
// moves live; Open thread, Pin thread and Unpin thread in the message menu; a reply written in the panel posts with threadOf; a reply cannot be pinned on its own; a pinned thread keeps its replies when
// an Admin removes all messages; a Direct Message's Members tab lists its two parties; a thread of a channel the person cannot read is never shown; and an Admin's read of a group channel's thread
// goes through the warning and tells the members. Not asserted here (unit and server tests): the paging of a long thread ("Showing N of M", "Earlier messages", "Newest replies", which needs more than a
// page of replies), the other audiences' routes, an agent's read of a thread, and the reporter callout.
// Order: in each describe the tests run in order on one server, and a later one reads what an earlier one left (named where it matters); each describe resets the server once, in `before`.
import { SHORT_READS } from '../../../support/commands';

const API = '/api/fleet/respond/chat';
const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
const GENERAL = 'c:general';
const GROUP = 'c:group';
const DM = 'd:dm:e2e-s-invoice|e2e-s-tester';
const ROOT = 'Thread test: the root of a side talk.';
const FIRST = 'Thread test: first reply from Ed.';
const SECOND = 'Thread test: second reply written in the panel.';
const THIRD = 'Thread test: third reply that arrives live.';
const OTHER = 'Thread test: a message with no replies.';
const KEEP = 'Thread test keep: the pinned root.';
const KEEP_REPLY = 'Thread test keep: a reply that stays with it.';
const DROP = 'Thread test drop: the plain root.';
const CREW = 'thread-crew';
const SECRET = 'The thread key rotates at noon, thread-text-7c1e';

const as = (who, method, path, body) => cy.task('respond:as', { as: who, method, path, body }, { log: false });
const post = (who, channel, text, threadOf) => as(who, 'POST', `/chat/channels/${channel}/messages`, threadOf ? { text, threadOf } : { text }).its('status', { log: false }).should('eq', 201);
/** The id of a message of a channel as the signed-in browser reads it (the main chat page or, with `root`, the thread), found by a piece of its text. Read once: the call follows a step the spec already waited for. */
const idIn = (channel, text, root) =>
  cy.request({ url: root ? `${API}/channels/${channel}/messages/${root}/thread?limit=100` : `${API}/channels/${channel}/messages?limit=100`, log: false }).its('body.messages', { log: false }).then((ms) => {
    const m = ms.find((x) => x.text.includes(text));
    expect(m, `a message with "${text}"`).to.exist;
    return m.id;
  });
/** A message of the main chat: the ones in the right panel (a thread's root and replies) are not. */
const main = () => cy.tid('chat-message').filter((_, e) => !e.closest('[data-testid=chat-members]'));
const mainMsg = (text) => main().filter((_, e) => e.textContent.includes(text));
const menuItem = (name) => cy.tid('chat-menu').contains('[role=menuitem]', name);
const open = (row) => {
  cy.signIn('Ed');
  cy.openConsole('#/chat');
  cy.chatRow(row).find('button.ch-row').click();
};
const panelBox = () => cy.tid('chat-thread-replies').find('[data-testid=chat-box]');

describe('chat: a thread in General', () => {
  before(() => {
    cy.resetServer();
    cy.putSettings({ chat: { perMinute: 600 } });
    cy.signIn('Ed');
    post('Ed', 'general', ROOT);
    post('Ed', 'general', OTHER);
    idIn('general', ROOT).then((id) => post('Ed', 'general', FIRST, id));
  });

  it('keeps a reply out of the main chat, and shows the count and the time of the last reply under its root', () => {
    open(GENERAL);
    mainMsg(ROOT).should('have.length', 1);
    mainMsg(FIRST).should('not.exist');
    mainMsg(OTHER).find('[data-testid=chat-reply-count]').should('not.exist');
    mainMsg(ROOT).find('[data-testid=chat-reply-count]').should('contain.text', '1 reply').and('contain.text', 'Last reply');
  });

  it('opens the thread from the count into the Thread tab: the root on top, its replies below, and a reply box', () => {
    open(GENERAL);
    mainMsg(ROOT).find('[data-testid=chat-reply-count]').click();
    cy.tid('chat-members').should('be.visible');
    cy.get('[role=tab][aria-selected=true]').should('have.text', 'Thread');
    cy.tid('chat-thread-root').should('contain.text', ROOT);
    cy.tid('chat-thread-count').should('have.text', '1 reply');
    cy.tid('chat-thread-replies').should('contain.text', FIRST);
    panelBox().should('have.attr', 'placeholder', 'Reply in thread');
    // Before any thread is open the tab says how to open one.
    cy.get('[role=tab]').contains('Members').click();
    cy.get('[role=tab]').contains('Thread').click();
    cy.tid('chat-thread-replies').should('contain.text', FIRST);
  });

  it('posts a reply written in the panel into the thread and not into the main chat, and the root count follows', () => {
    open(GENERAL);
    mainMsg(ROOT).find('[data-testid=chat-reply-count]').click();
    panelBox().type(`${SECOND}{enter}`);
    cy.tid('chat-thread-count').should('have.text', '2 replies');
    cy.tid('chat-thread-replies').should('contain.text', SECOND);
    mainMsg(SECOND).should('not.exist');
    mainMsg(ROOT).find('[data-testid=chat-reply-count]').should('contain.text', '2 replies');
  });

  it('moves the count of an open page and of an open thread when someone replies, with no refresh', () => {
    open(GENERAL);
    mainMsg(ROOT).find('[data-testid=chat-reply-count]').should('contain.text', '2 replies');
    idIn('general', ROOT).then((id) => post('Ed', 'general', THIRD, id));
    mainMsg(ROOT).find('[data-testid=chat-reply-count]').should('contain.text', '3 replies');
    mainMsg(THIRD).should('not.exist');
    mainMsg(ROOT).find('[data-testid=chat-reply-count]').click();
    cy.tid('chat-thread-count').should('have.text', '3 replies');
    idIn('general', ROOT).then((id) => post('Ed', 'general', 'Thread test: a fourth reply while the thread is open.', id));
    cy.tid('chat-thread-count').should('have.text', '4 replies');
    cy.tid('chat-thread-replies').should('contain.text', 'a fourth reply while the thread is open');
    mainMsg(ROOT).find('[data-testid=chat-reply-count]').should('contain.text', '4 replies');
  });

  it('offers Open thread on a message with no replies, and opens an empty thread whose first reply makes the count', () => {
    open(GENERAL);
    mainMsg(OTHER).find('.ch-tx').rightclick();
    menuItem('Open thread').click();
    cy.get('[role=tab][aria-selected=true]').should('have.text', 'Thread');
    cy.tid('chat-thread-root').should('contain.text', OTHER);
    cy.tid('chat-thread-replies').should('contain.text', 'No replies yet');
    panelBox().type('Thread test: the first reply of an empty thread.{enter}');
    cy.tid('chat-thread-count').should('have.text', '1 reply');
    mainMsg(OTHER).find('[data-testid=chat-reply-count]').should('contain.text', '1 reply');
    mainMsg('the first reply of an empty thread').should('not.exist');
  });

  it('pins a thread from the menu of a message with replies (Pin thread), then offers Unpin thread; a reply is refused a pin of its own', () => {
    open(GENERAL);
    mainMsg(ROOT).find('.ch-tx').rightclick();
    cy.tid('chat-menu').find('[role=menuitem]').should(($i) => {
      const t = [...$i].map((i) => i.textContent.trim());
      expect(t.some((x) => x.startsWith('Open thread'))).to.eq(true);
      expect(t.some((x) => x.startsWith('Pin message'))).to.eq(true);
      expect(t.some((x) => x.startsWith('Pin thread'))).to.eq(true);
    });
    menuItem('Pin thread').click();
    cy.contains('[role=dialog]', 'Pin this message as a memory').should('exist');
    cy.tid('chat-pin-project').select('Just me');
    cy.tid('chat-pin-send').click();
    mainMsg(ROOT).find('[data-testid=chat-pinned-by]').should('contain.text', 'Pinned by Ed');
    cy.tid('chat-pin-strip').should('contain.text', 'Thread:');
    mainMsg(ROOT).find('.ch-tx').rightclick();
    menuItem('Unpin thread').should('exist');
    cy.tid('chat-menu').find('[role=menuitem]').should(($i) => expect([...$i].map((i) => i.textContent.trim()).some((x) => x.startsWith('Pin thread') || x.startsWith('Pin message'))).to.eq(false));
    cy.focused().type('{esc}');
    // The pin of a reply is its root's: the route refuses a pin of a reply by itself.
    cy.request({ url: `${API}/channels/general/messages?limit=100`, log: false }).its('body.messages', { log: false }).then((ms) => {
      const root = ms.find((x) => x.text.includes(ROOT));
      idIn('general', FIRST, root.id).then((replyId) => {
        as('Ed', 'PUT', `/chat/channels/general/messages/${replyId}/pin`, { memory: 'me' }).then((r) => {
          expect(r.status).to.eq(400);
          expect(JSON.stringify(r.body)).to.contain('reply-not-pinnable');
        });
      });
    });
  });

  it('unpins the thread from its menu', () => {
    open(GENERAL);
    mainMsg(ROOT).find('.ch-tx').rightclick();
    menuItem('Unpin thread').click();
    mainMsg(ROOT).find('[data-testid=chat-pinned-by]').should('not.exist');
    cy.tid('chat-pin-strip').should('not.exist');
  });
});

describe('chat: a pinned thread when an Admin removes all messages of My group', () => {
  before(() => {
    cy.resetServer();
    cy.putSettings({ chat: { perMinute: 600 } });
    cy.signIn('Ed');
    post('Ed', 'group', KEEP);
    post('Ed', 'group', DROP);
    idIn('group', KEEP).then((id) => post('Ed', 'group', KEEP_REPLY, id));
    idIn('group', DROP).then((id) => post('Ed', 'group', 'Thread test drop: a reply that goes with it.', id));
  });

  it('keeps the pinned root and its replies and removes the plain thread', () => {
    cy.signIn('Ed');
    idIn('group', KEEP).then((id) => as('Ed', 'PUT', `/chat/channels/group/messages/${id}/pin`).its('status', { log: false }).should('eq', 201));
    cy.signIn('Admin');
    cy.openConsole('#/chat');
    cy.tid('chat-read-as').select('Ed');
    cy.chatRow(GROUP).find('button.ch-row').click();
    main().should('have.length', 2);
    cy.chatRow(GROUP).find('button.ch-more').click();
    cy.tid('chat-menu').contains('[role=menuitem]', 'Remove all messages…').click();
    cy.tid('chat-confirm').contains('button', 'Remove all messages').click();
    main().should('have.length', 1).first().should('contain.text', KEEP);
    open(GROUP);
    main().should('have.length', 1).first().should('contain.text', KEEP);
    mainMsg(KEEP).find('[data-testid=chat-reply-count]').should('contain.text', '1 reply').click();
    cy.tid('chat-thread-replies').should('contain.text', KEEP_REPLY);
    mainMsg(DROP).should('not.exist');
    cy.tid('chat-members').should('not.contain.text', 'a reply that goes with it');
  });
});

describe('chat: a Direct Message lists its two parties', () => {
  before(() => cy.resetServer({ seedArgs: '--talk' }));

  it('opens the right panel on its Members tab with the two of them', () => {
    cy.signIn('Ed');
    cy.openConsole('#/chat');
    cy.chatRow(DM).find('button.ch-row').click();
    cy.tid('chat-message').should('have.length.greaterThan', 0);
    cy.tid('chat-members-toggle').click();
    cy.tid('chat-members').should('be.visible').and('contain.text', 'invoice-v2').and('contain.text', 'Tester');
    cy.tid('chat-members').find('li').should('have.length', 2);
  });
});

describe('chat: the thread of a group channel, and an Admin who reads it', () => {
  let maya;
  let dana;
  let kit;
  let gid;
  let rootId;
  const call = (who, method, url, body) => cy.task('console:call', { name: who.name, token: who.token, method, path: `/chat${url}`, body }, { log: false });
  const adminCall = (method, url, body) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, body, failOnStatusCode: false, log: false });
  const personId = (name) => cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => rows.find((r) => r.name === name).id);
  const reads = () => call(dana, 'GET', `/group-channels/${gid}/reads`).its('body.adminReads', { log: false });
  const clearNotices = () => cy.request({ url: '/api/fleet/respond/group-notices', headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `/api/fleet/respond/group-notices/${n.id}/acknowledge`, headers: H, log: false }));

  before(() => {
    cy.resetServer({ env: SHORT_READS });
    cy.addPerson('Maya').then((p) => { maya = p; });
    cy.addPerson('Dana').then((p) => { dana = p; });
    cy.addPerson('Kit').then((p) => { kit = p; });
    cy.addPerson('Sam');
    cy.request({ method: 'POST', url: '/api/admin/groups', headers: ADMIN, body: { name: CREW }, log: false }).then((res) => { gid = res.body.id; });
    cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows').then((rows) => {
      personId('Dana').then((id) => adminCall('PUT', `/people/${id}/groups/${rows.find((g) => g.name.toLowerCase() === 'administrators').id}`).its('status').should('eq', 200));
    });
    cy.then(() => personId('Maya').then((id) => adminCall('PUT', `/people/${id}/groups/${gid}`).its('status').should('eq', 200)));
    cy.then(() => personId('Sam').then((id) => adminCall('PUT', `/people/${id}/groups/${gid}`).its('status').should('eq', 200)));
    cy.then(() => call(maya, 'POST', `/group-channels/${gid}/messages`, { text: SECRET }).then((r) => { expect(r.status).to.eq(201); rootId = r.body.message.id; }));
    cy.then(() => call(maya, 'POST', `/group-channels/${gid}/messages`, { text: 'Thread test: a reply inside the crew.', threadOf: rootId }).its('status').should('eq', 201));
  });

  it('shows a member the thread, and answers a person who is not in the channel as it would for none', () => {
    cy.signInAs(maya);
    clearNotices();
    cy.openConsole('#/chat');
    cy.chatRow(`g:${gid}`).find('button.ch-row').click();
    mainMsg(SECRET).find('[data-testid=chat-reply-count]').should('contain.text', '1 reply').click();
    cy.tid('chat-thread-replies').should('contain.text', 'a reply inside the crew');
    mainMsg('a reply inside the crew').should('not.exist');
    call(kit, 'GET', `/group-channels/${gid}/messages/${rootId}/thread`).then((r) => {
      expect(r.status).to.eq(404);
      expect(JSON.stringify(r.body)).to.not.contain(SECRET);
      expect(JSON.stringify(r.body)).to.not.contain('inside the crew');
    });
    // Kit's list has no such channel, so there is no way in from the page either.
    cy.signInAs(kit);
    cy.openConsole('#/chat');
    cy.chatRow(GENERAL).should('exist');
    cy.chatRow(`g:${gid}`).should('not.exist');
  });

  it('refuses an Admin who is not a member the thread without the warning, and records nothing', () => {
    call(dana, 'GET', `/group-channels/${gid}/messages/${rootId}/thread`).its('status').should('eq', 404);
    call(dana, 'POST', `/group-channels/${gid}/messages/${rootId}/thread/read`, {}).its('status').should('be.within', 400, 499);
    cy.signInAs(maya);
    reads().should('have.length', 0);
  });

  it('reads the thread for an Admin after the warning, records it and tells the members', () => {
    call(dana, 'POST', `/group-channels/${gid}/messages/${rootId}/thread/read`, { confirm: true }).then((r) => {
      expect(r.status).to.eq(200);
      expect(JSON.stringify(r.body)).to.contain('inside the crew');
    });
    cy.signInAs(maya);
    clearNotices();
    reads().should('have.length', 1);
    cy.openConsole('#/chat');
    cy.chatRow(`g:${gid}`).find('[data-testid="chat-tag-reading"]').should('contain.text', 'Admin reading');
    cy.chatRow(`g:${gid}`).find('button.ch-row').click();
    cy.tid('chat-group-read-record').first().should('contain.text', 'Dana (an Admin) read this channel on ').and('not.contain.text', 'inside the crew');
  });
});
