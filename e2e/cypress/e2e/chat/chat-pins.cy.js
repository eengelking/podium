// SPEC 8.1 Chat page (#1036), pins: Pin message in a message's menu (which in a channel asks for a project or Just me, #1515), the memory it makes in My memories with its source and Delete off, the pinned marker ("Pinned by <name>"), the strip at the top of a conversation ("Pinned N", "Show all N"), the Pinned tab of the right
// panel, Unpin, Delete off (with its reason) while a message is pinned, a pinned message that stays when an Admin removes all messages, and the warning an Admin's removal of someone's pin raises in the
// lower-right corner. Not asserted here (unit and server tests): the reporter's callout, the Admin log rows, the paging of the Pinned view and the other audiences' routes.
// Order: in each describe the tests run in order on one server, and a later one reads what an earlier one left (named where it matters); each describe resets the server once, in `before`.

const API = '/api/fleet/respond/chat';
const GENERAL = 'c:general';
const GROUP = 'c:group';
const READ_AS = 'Admin secret (an Admin)';
const FIRST = 'Pin test: first note for the strip.';
const SECOND = 'Pin test: second note an Admin unpins.';
const KEEP = 'Keep me: the pinned note.';
const DROP = 'Drop me: the plain note.';
const GONE = 'Pinned messages stay until they are unpinned.';

/** A person posts or changes something from Node, as a second browser would (it signs in on its own, so the page's cookie is never touched). Yields { status, body }. */
const as = (who, method, path, body) => cy.task('respond:as', { as: who, method, path, body }, { log: false });
const say = (who, channel, text) => as(who, 'POST', `/chat/channels/${channel}/messages`, { text }).its('status', { log: false }).should('eq', 201);
/** The id of a message of a channel as the signed-in browser reads it, found by a piece of its text. Read once: the call follows a step the spec already waited for. */
const idIn = (channel, text) =>
  cy.request({ url: `${API}/channels/${channel}/messages?limit=100`, log: false }).its('body.messages', { log: false }).then((ms) => {
    const m = ms.find((x) => x.text.includes(text));
    expect(m, `a message with "${text}"`).to.exist;
    return m.id;
  });
const msg = (text) => cy.contains('[data-testid=chat-message]', text);
const menuItem = (name) => cy.tid('chat-menu').contains('[role=menuitem]', name);
const choose = (text, name) => {
  msg(text).find('.ch-tx').rightclick();
  menuItem(name).click();
};
const open = (row) => {
  cy.signIn('Ed');
  cy.openConsole('#/chat');
  cy.chatRow(row).find('button.ch-row').click();
};

describe('chat: pins in General', () => {
  before(() => {
    cy.resetServer();
    cy.putSettings({ chat: { perMinute: 600 } });
    say('Ed', 'general', FIRST);
    say('Ed', 'general', SECOND);
  });

  it('pins a message from its menu: the marker names who pinned it, and the strip and the header count it', () => {
    open(GENERAL);
    cy.tid('chat-pin-strip').should('not.exist');
    msg(FIRST).find('.ch-tx').rightclick();
    cy.tid('chat-menu').find('[role=menuitem]').should(($i) => expect([...$i].map((i) => i.textContent.trim())).to.satisfy((t) => t.some((x) => x.startsWith('Pin message'))));
    menuItem('Pin message').click();
    // A pin in a channel asks which project's maintainers get it, or Just me (#1515); nothing is pinned before the choice.
    cy.contains('[role=dialog]', 'Pin this message as a memory').should('exist');
    msg(FIRST).find('[data-testid=chat-pinned-by]').should('not.exist');
    cy.tid('chat-pin-project').select('Just me');
    cy.tid('chat-pin-send').should('have.text', 'Pin as my memory').click();
    msg(FIRST).find('[data-testid=chat-pinned-by]').should('contain.text', 'Pinned by Ed').find('[data-testid=chat-pin-memory]').should('have.text', 'Personal memory');
    msg(SECOND).find('[data-testid=chat-pinned-by]').should('not.exist');
    cy.tid('chat-pin-strip').should('have.attr', 'aria-label', 'Pinned in General').and('contain.text', 'Showing 1 of 1').and('contain.text', FIRST);
    cy.tid('chat-pin-strip').contains('button', 'Show all 1').should('exist');
    cy.tid('chat-pin-count').should('contain.text', '1 pinned');
  });

  it('keeps the pinned message as a memory in My memories, says where it came from, and turns Delete off while it is pinned (#1515)', () => {
    // Reads the pin of the first test.
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    cy.openConsole('#/me/memories/global');
    // The list has no Source column (the board does not draw one); the memory's own page says where it came from.
    cy.contains('a.mm-open', FIRST).click();
    // Delete is off, with its reason in words beside it and read with it.
    cy.tid('memory-delete').should('have.attr', 'aria-disabled', 'true').and('have.attr', 'aria-describedby', 'mm-del-why').and('not.have.attr', 'title');
    cy.tid('memory-delete-why').should('be.visible').and('have.text', 'This memory is pinned in General. Unpin the message to delete the memory.');
    // The board's Source panel: where, who pinned it and when, and a way back to the message.
    cy.tid('memory-source-panel').should('contain.text', 'A pinned message in General').and('contain.text', 'Pinned byYou, ').find('h2').should('have.text', 'Source');
    cy.tid('memory-open-message').should('have.text', 'Open the message').click();
    cy.location('hash').should('match', /^#\/chat\?thread=/);
    cy.tid('chat-thread').should('exist');
    cy.contains('[role=status]', 'Opened General at its newest messages').should('exist');
  });

  it('shows every pin in the Pinned tab of the right panel, and closes the panel with its X', () => {
    open(GENERAL);
    cy.tid('chat-pin-strip').contains('button', 'Show all 1').click();
    cy.tid('chat-members').should('be.visible');
    cy.get('[role=tab][aria-selected=true]').should('contain.text', 'Pinned');
    cy.tid('chat-pinned-row').should('have.length', 1).first().should('contain.text', FIRST).and('contain.text', 'pinned by Ed');
    cy.get('button[aria-label="Close panel"]').click();
    cy.tid('chat-members').should('not.exist');
  });

  it('turns Delete off while a message is pinned and says why, then unpins it from the strip', () => {
    open(GENERAL);
    msg(FIRST).find('.ch-tx').rightclick();
    menuItem(/^Delete message/).should('have.attr', 'aria-disabled', 'true');
    menuItem('Unpin message').should('not.have.attr', 'aria-disabled');
    cy.tid('chat-menu').find('.why').should('contain.text', 'This message is pinned, so it is a memory and cannot be removed. Unpin it first.');
    cy.focused().type('{esc}');
    cy.tid('chat-menu').should('not.exist');
    cy.tid('chat-pin-strip').contains('button', 'Unpin').click();
    cy.tid('chat-pin-strip').should('not.exist');
    msg(FIRST).find('[data-testid=chat-pinned-by]').should('not.exist');
    msg(FIRST).find('.ch-tx').rightclick();
    menuItem(/^Delete message/).should('not.have.attr', 'aria-disabled');
    cy.focused().type('{esc}');
  });

  it('warns the person in the lower-right corner when an Admin removes their pin, and the warning goes when it is acknowledged', () => {
    cy.addPerson('Dana').then((dana) => {
      cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows').then((groups) => {
        cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows').then((people) => {
          const admins = groups.find((g) => g.name.toLowerCase() === 'administrators').id;
          cy.request({ method: 'PUT', url: `/api/admin/people/${people.find((p) => p.name === 'Dana').id}/groups/${admins}`, headers: { 'X-Podium-Admin': '1' }, log: false }).its('status').should('eq', 200);
        });
      });
      open(GENERAL);
      idIn('general', SECOND).then((id) => {
        as('Ed', 'PUT', `/chat/channels/general/messages/${id}/pin`, { memory: 'me' }).its('status', { log: false }).should('eq', 201);
        msg(SECOND).find('[data-testid=chat-pinned-by]').should('contain.text', 'Pinned by Ed');
        cy.task('console:call', { name: dana.name, token: dana.token, method: 'DELETE', path: `/chat/channels/general/messages/${id}/pin` }, { log: false }).its('status').should('eq', 200);
      });
      const warning = 'Dana (an Admin) removed your pin of a message in';
      cy.contains('.corner .cnote', warning, { timeout: 20000 }).should('have.attr', 'data-severity', 'warn').and('contain.text', 'Warning').contains('button', 'Acknowledge').click();
      cy.contains('.corner .cnote', warning).should('not.exist');
      msg(SECOND).find('[data-testid=chat-pinned-by]').should('not.exist');
    });
  });
});

describe('chat: an Admin removes all messages of My group', () => {
  before(() => {
    cy.resetServer();
    cy.putSettings({ chat: { perMinute: 600 } });
    say('Ed', 'group', KEEP);
    say('Ed', 'group', DROP);
  });

  it('keeps the pinned message, says so in the confirmation and in the record line that stays, and Ed still sees it pinned', () => {
    cy.signIn('Ed');
    idIn('group', KEEP).then((id) => as('Ed', 'PUT', `/chat/channels/group/messages/${id}/pin`).its('status', { log: false }).should('eq', 201));
    cy.signIn('Admin');
    cy.openConsole('#/chat');
    cy.tid('chat-read-as').select('Ed');
    cy.chatRow(GROUP).find('button.ch-row').click();
    cy.tid('chat-message').should('have.length', 2);
    cy.chatRow(GROUP).find('button.ch-more').click();
    cy.tid('chat-menu').contains('[role=menuitem]', 'Remove all messages…').click();
    cy.tid('chat-confirm').should('contain.text', GONE);
    cy.tid('chat-confirm').contains('button', 'Remove all messages').click();
    cy.tid('chat-message').should('have.length', 1).first().should('contain.text', KEEP);
    cy.tid('chat-record').should(($r) => expect([...$r].map((r) => r.textContent)).to.satisfy((t) => t.some((x) => x.includes(`${READ_AS} removed messages on `))));
    open(GROUP);
    cy.tid('chat-message').should('have.length', 1).first().should('contain.text', KEEP);
    msg(KEEP).find('[data-testid=chat-pinned-by]').should('contain.text', 'Pinned by Ed');
    msg(DROP).should('not.exist');
  });
});
