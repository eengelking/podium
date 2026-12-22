// SPEC 13.3, 13.7, 13.8 and 13.11, a memory offered to one member (#1405, mockup/podium-my-memories.html "Inbox"): Alex offers a personal memory of the project `shop` to Sam from the memory's page, in Share… > One member (#1675; the members of the
// project, not Alex; the version bound; a Global memory has no Share… button and says why), Sam's Inbox shows it with the menu's count, the Overview's words and the warning that another person wrote it, the whole text as text,
// and Save (a dialog that names the project, the offer's own first) puts a copy there; each answer is told in a lower-right notice; Decline, Block (the sender is not told, and a later offer reaches nothing) and Unblock; the sender's Sent list says waiting and closed and never how
// an offer ended, and Withdraw ends one that waits; a new offer arrives on the open Inbox without a reload; the cap of 20 waiting offers is named in the dialog; the admin secret reads no offer. The member is told an offer
// arrived in the lower-right corner and in their `podium-reporter` session (#1667), in words that hold no memory text, and both are taken back when the sender withdraws it or the member stops being a member of the
// project. There is no Admin read of an offer, so no Admin notice is asserted (the secret's refusal is).
// Alex is the sender, Sam and Dana are members of `shop`. Alex's agent is a session launched in `shop` (a session starts in a project only when its first report names one).
// Not asserted here: an offer past its 30 days, and the callout as a real harness session draws it (the reply the reporter gets is asserted; each harness's own tests draw it).
// Order: the tests below are one story on one server; each reads what the one before it left. The file resets the server once, in `before`.
import { admin, as, makeProject, otherCall, send } from '../../../support/projectBrain';

const SID = 'offers-e2e-0001';
const ID = {};
let w;
let accessKey;
const INBOX = '#/me/memories/inbox';
const open = (hash) => cy.openConsole(hash);
const agent = (method, path, body) => cy.asReporter(method, `/api/fleet/sessions/${SID}/brain${path}`, body, 'Alex');
const save = (name, body, over = {}) =>
  agent('POST', '/memories', { type: 'feedback', name, description: `About ${name}`, body, anyway: true, ...over }).then((res) => {
    expect(res.status, JSON.stringify(res.body)).to.eq(201);
    ID[name] = res.body.id;
  });
/** Alex offers a memory to someone by the console's own route, as the dialog does. */
const offer = (name, who) =>
  send('GET', `/memories/${ID[name]}`).its('body.memory.version').then((version) =>
    send('POST', `/memories/${ID[name]}/offers`, { to: w.ids[who], version }).then((res) => {
      expect(res.status, JSON.stringify(res.body)).to.eq(201);
      return res.body.offer;
    }),
  );
/** Reads a corner notice from the list of notices, then closes the list so the next call opens it again. */
const told = (text) => cy.openNotices().contains('.cnote', text).should('exist').then(() => cy.closeNotices());
/** Opens Share on the memory's page, chooses One member and picks the member in the dialog's search to pick (#1675: the one Share dialog replaced Offer to a member). */
const shareWith = (who) => {
  cy.tid('memory-share').click();
  cy.get('[role=dialog]').contains('label', 'One member').find('input').check();
  cy.get('#share-who').click();
  cy.contains('#share-who-list [role=option]', who).click();
};
const MARKUP = 'Retry <b>once</b>, then stop.\n\n<script>window.hacked = true</script>';

describe('offering a memory to one member', () => {
  before(() => {
    cy.resetServer();
    cy.setFlags({ brain: true });
    w = makeProject(['Sam', 'Dana'], {});
    cy.then(() => as(w, 'Alex'));
    cy.request('/api/fleet/respond/brain/access').its('body.reporters').then((rs) => {
      accessKey = rs.find((r) => r.machine === 'alex-laptop').key;
    });
    cy.then(() => send('PUT', `/access/${encodeURIComponent(accessKey)}`, { mode: 'sync', access: 'readwrite' }).its('status').should('eq', 200));
    cy.task('fleet:launch', { id: SID, name: 'shop-agent', from: 'alex', over: { originRepo: 'shop', asks: [] } }, { log: false });
    for (const n of ['retry_once', 'tabs_always', 'dana_note', 'stale_note', 'cap_note', 'edit_note']) cy.then(() => save(n, n === 'retry_once' ? MARKUP : `The text of ${n}.`));
    cy.then(() => save('my_taste', 'Short answers.', { global: true, type: 'user' }));
  });

  it('puts a Share button on a personal memory of a project, and a Global memory has none and says why', () => {
    as(w, 'Alex');
    open(`#/me/memories/memory/${ID.retry_once}`);
    cy.tid('memory-share').should('have.text', 'Share…');
    open(`#/me/memories/memory/${ID.my_taste}`);
    cy.tid('memory-offer-global').should('contain.text', 'A Global memory cannot be offered to a member, because it is about you.');
    cy.tid('memory-share').should('not.exist');
  });

  it('lists the other members of the project, offers the version shown, and says what happens', () => {
    as(w, 'Alex');
    open(`#/me/memories/memory/${ID.retry_once}`);
    cy.tid('memory-share').click();
    cy.get('[role=dialog] h2').should('have.text', 'Share retry_once');
    cy.get('[role=dialog]').contains('label', 'One member').find('input').check();
    cy.get('[role=dialog]').should('contain.text', 'They get a copy of each to save or decline.');
    cy.get('#share-who').click();
    cy.get('#share-who-list [role=option]').should('have.length', 2);
    cy.get('#share-who-list').should('contain.text', 'Sam').and('contain.text', 'Dana').and('not.contain.text', 'Alex');
    cy.contains('#share-who-list [role=option]', 'Sam').click();
    cy.contains('[role=dialog] .sfoot button', 'Share 1 with Sam').click();
    cy.openNotices().contains('.cnote', 'Offered to Sam').should('contain.text', 'Sam has a copy of this version in their Inbox for 30 days.').find('a').should('have.text', 'See sent offers');
    cy.closeNotices();
    cy.get('[role=dialog]').should('not.exist');
    send('GET', '/offers/sent').its('body').should((b) => {
      expect(b.total).to.eq(1);
      expect(b.rows[0]).to.include({ memoryId: ID.retry_once, state: 'waiting' });
      expect(b.limit).to.eq(20);
    });
  });

  it('tells a member of the offer in the menu and on the Overview, and opens it whole under the warning, as text', () => {
    as(w, 'Sam');
    open('#/me/memories');
    cy.get('nav[aria-label="My memories"]').contains('a', 'Inbox').find('.n').should('have.text', '1 waiting');
    cy.tid('overview-off').should('not.exist');
    cy.get('[data-testid="need-' + 'offers"]').should('contain.text', 'Offers in your Inbox').and('contain.text', '1').click();
    cy.get('h1').should('have.text', 'Inbox');
    cy.tid('inbox-row').should('have.length', 1).and('contain.text', 'retry_once').and('contain.text', 'Alex');
    cy.tid('inbox-warning').should('contain.text', 'Written by another person.').and('contain.text', 'Read all of it before you save it.');
    cy.tid('inbox-body').should('contain.text', 'Retry <b>once</b>, then stop.').and('contain.text', '<script>window.hacked = true</script>');
    cy.tid('inbox-tab-received').should('have.text', 'Received (1)');
    cy.tid('inbox-tab-sent').should('have.text', 'Sent (0 waiting)');
    cy.tid('inbox-body').find('b, script').should('not.exist');
    cy.window().should((win) => expect(win.hacked).to.eq(undefined));
    cy.tid('inbox-save').should('exist');
    cy.tid('inbox-decline').should('exist');
    cy.tid('inbox-block').should('have.text', 'Block Alex…');
  });

  it('saves the offer as a copy in the offer\'s own project, from the Save dialog, and the sender is not told', () => {
    as(w, 'Sam');
    open(INBOX);
    cy.tid('inbox-save').click();
    // The Save dialog is a dialog named for the memory; the offer's own project is the one chosen, and the confirm button comes before Cancel.
    cy.get('[role=dialog] h2').should('have.text', 'Save retry_once');
    cy.get('[role=dialog]').should('contain.text', 'It is saved with your memories as your own copy');
    cy.tid('save-hint').should('have.text', 'Your agents in this project will get it.');
    cy.get('[role=dialog] .sfoot button').first().should('have.text', 'Save to shop').next().should('have.text', 'Cancel');
    cy.tid('offer-ask-yes').click();
    cy.openNotices().contains('.cnote', 'Saved to shop. retry_once is your own copy now.').contains('a', 'Open it').click();
    cy.contains('h1', 'retry_once').should('exist');
    cy.tid('memory-body').should('contain.text', 'Retry <b>once</b>, then stop.');
    cy.contains('Offered by Alex').should('not.exist');
    open(INBOX);
    cy.contains('.kb-blank b', 'No offers').should('exist');
    as(w, 'Alex');
    open(`${INBOX}/sent`);
    cy.tid('sent-row').should('have.length', 1).first().should('contain.text', 'Sam').and('contain.text', 'Closed')
      .and('contain.text', 'Podium does not tell you which.').and('not.contain.text', 'Saved').and('not.contain.text', 'Declined');
    cy.tid('sent-withdraw').should('not.exist');
  });

  it('declines an offer after a question, and nothing is saved', () => {
    as(w, 'Alex');
    offer('tabs_always', 'Dana');
    as(w, 'Dana');
    open(INBOX);
    cy.tid('inbox-row').should('have.length', 1).and('contain.text', 'tabs_always');
    cy.tid('inbox-decline').click();
    cy.get('[role=alertdialog] .callout.mm-ask').contains('It leaves your Inbox, and nothing is saved.');
    cy.get('[role=alertdialog] .sfoot button').first().should('have.text', 'Decline').next().should('have.text', 'Cancel');
    cy.tid('offer-ask-yes').click();
    told('Alex\'s offer is gone.');
    cy.contains('.kb-blank b', 'No offers').should('exist');
    send('GET', '/offers').its('body.total').should('eq', 0);
  });

  it('withdraws an offer that waits, and the member no longer sees it', () => {
    as(w, 'Alex');
    offer('dana_note', 'Dana');
    open(`${INBOX}/sent`);
    cy.tid('sent-row').should('have.length', 3).first().should('contain.text', 'Waiting');
    cy.tid('sent-limit').should('have.text', 'You can have 20 offers waiting at once.');
    cy.tid('sent-withdraw').first().click();
    cy.get('[role=alertdialog] .callout.mm-ask').should('contain.text', 'Dana no longer sees dana_note in their Inbox. Your memory does not change, and you can offer it again.');
    cy.get('[role=alertdialog] .sfoot button').first().should('have.text', 'Withdraw').next().should('have.text', 'Cancel');
    cy.tid('offer-ask-yes').click();
    told('Withdrawn. Dana no longer sees it.');
    cy.tid('sent-row').should('have.length', 2);
    otherCall(w, 'Dana', 'GET', '/offers').its('body.total').should('eq', 0);
  });

  it('blocks a sender without telling them, and lists and unblocks them from Blocked senders', () => {
    as(w, 'Alex');
    offer('stale_note', 'Sam');
    as(w, 'Sam');
    open(INBOX);
    cy.tid('inbox-row').should('contain.text', 'stale_note');
    cy.tid('inbox-block').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Alex is not told');
    cy.get('[role=alertdialog] .sfoot button').first().should('have.text', 'Block Alex').next().should('have.text', 'Cancel');
    cy.tid('offer-ask-yes').click();
    told('Alex blocked. Their offers no longer reach you.');
    cy.tid('inbox-blocked').click();
    cy.tid('blocked-list').should('contain.text', 'Alex');
    cy.contains('.modal button', 'Close').click();
    // Alex offers again: the answer is the same as for anyone, and nothing reaches Sam.
    as(w, 'Alex');
    offer('cap_note', 'Sam').its('state').should('eq', 'waiting');
    as(w, 'Sam');
    send('GET', '/offers').its('body.total').should('eq', 0);
    open(INBOX);
    cy.contains('.kb-blank b', 'No offers').should('exist');
    cy.tid('inbox-blocked').click();
    cy.get('button[aria-label="Unblock Alex"]').click();
    cy.tid('blocked-none').should('contain.text', 'Nobody.');
    send('GET', '/blocks').its('body.blocked').should('have.length', 0);
  });

  it('shows a new offer on the open Inbox without a reload', () => {
    as(w, 'Sam');
    open(INBOX);
    cy.contains('.kb-blank b', 'No offers').should('exist');
    cy.then(() => otherCall(w, 'Alex', 'GET', `/memories/${ID.cap_note}`).its('body.memory.version').then((version) =>
      otherCall(w, 'Alex', 'POST', `/memories/${ID.cap_note}/offers`, { to: w.ids.Sam, version }).its('status').should('eq', 201)));
    cy.tid('inbox-row', { timeout: 20000 }).should('have.length', 1).and('contain.text', 'cap_note');
    cy.get('nav[aria-label="My memories"]').contains('a', 'Inbox').find('.n').should('have.text', '1 waiting');
  });

  it('tells a member of an offer in the lower-right corner and in their reporter, with no memory text, and takes both back when it is withdrawn or the member leaves the project', () => {
    // Ed is a member of shop for this test only, so the other tests' lists of members are not changed. His reporter is the seeded one, so what it is told is the reply to its report.
    const edNotices = () => send('GET', '/project-notices').its('body.notices');
    const edLaunch = () => cy.task('fleet:launch', { id: 'offers-e2e-ed', name: 'ed-agent', from: 'idle', over: { originRepo: 'shop' } }, { log: false });
    const callout = (res) => (res.adminNotices ?? []).map((n) => n.text).filter((t) => t.startsWith('Alex offered you a memory in shop.'));
    cy.unlockAdmin();
    cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows').then((rows) => {
      w.ids.Ed = rows.find((r) => r.name === 'Ed').id;
    });
    cy.then(() => admin('PUT', `/people/${w.ids.Ed}/groups/${w.gid}`).its('status').should('eq', 200));
    as(w, 'Alex');
    cy.then(() => offer('tabs_always', 'Ed')).then((made) => {
      ID.edOffer = made.id;
    });
    // In the console: a notice in the corner that names the sender and the project and not the memory, and links to the Inbox.
    as(w, 'Ed');
    open('#/');
    cy.openNotices().contains('.cnote', 'Alex offered you a memory in shop.').should('contain.text', 'It waits in your Inbox for 30 days. Nothing reaches your agents until you save it.')
      .and('not.contain.text', 'tabs_always').and('not.contain.text', 'The text of tabs_always').find('a').should('have.text', 'Open the Inbox').click();
    cy.location('hash').should('contain', '/me/memories/inbox');
    cy.tid('inbox-row').should('contain.text', 'tabs_always');
    // In the reporter: the callout goes to the person in the reply to the session's report, and holds no memory text either.
    edLaunch().then((res) => {
      const lines = callout(res);
      expect(lines).to.have.length(1);
      expect(lines[0]).to.eq('Alex offered you a memory in shop. It waits in your Inbox in the console for 30 days, and nothing reaches your agents until you save it.');
      expect(JSON.stringify(res.adminNotices)).not.to.contain('tabs_always');
    });
    // Withdrawn: the notice and the callout are taken back with the offer.
    as(w, 'Alex');
    cy.then(() => send('DELETE', `/offers/${ID.edOffer}`).its('status').should('eq', 200));
    as(w, 'Ed');
    cy.then(() => edNotices().should('have.length', 0));
    edLaunch().then((res) => expect(callout(res)).to.have.length(0));
    // An offer to a member who then leaves the project is voided, and its notice goes the next time they look, so its link never opens "No such offer".
    as(w, 'Alex');
    cy.then(() => offer('tabs_always', 'Ed')).then((made) => {
      ID.edOffer = made.id;
    });
    as(w, 'Ed');
    cy.then(() => edNotices().should('have.length', 1));
    cy.unlockAdmin();
    cy.then(() => admin('DELETE', `/people/${w.ids.Ed}/groups/${w.gid}`).its('status').should('eq', 200));
    as(w, 'Ed');
    cy.then(() => send('GET', '/offers').its('body.total').should('eq', 0));
    cy.then(() => edNotices().should('have.length', 0));
    edLaunch().then((res) => expect(callout(res)).to.have.length(0));
    // What Alex waits on is closed, not withdrawn by anyone, and his count of waiting offers is back to what the cap test expects.
    as(w, 'Alex');
    open(`${INBOX}/sent`);
    cy.tid('sent-row').first().should('contain.text', 'tabs_always').and('contain.text', 'Ed').and('contain.text', 'Closed');
  });

  it('edits an offer before saving: tags, description and text, "Edited by you" in the list, and the edited copy is what Save stores', () => {
    as(w, 'Alex');
    offer('edit_note', 'Sam');
    as(w, 'Sam');
    open(INBOX);
    cy.contains('[data-testid=inbox-row]', 'edit_note').should('not.contain.text', 'Edited by you').click();
    // Tags: the dashed "+ Tag" line opens the tag editor in place.
    cy.tid('inbox-tags-open').click();
    cy.get('input[aria-label="Tags for edit_note"]').type('reviewed{enter}');
    cy.tid('inbox-tags-save').click();
    // The description and text, in the form Edit before saving opens.
    cy.tid('inbox-edit').click();
    cy.tid('inbox-edit-desc').clear().type('My own description');
    cy.tid('inbox-edit-body').clear().type('My own text.');
    cy.tid('inbox-edit-done').should('have.text', 'Done editing').click();
    cy.tid('inbox-desc').should('have.text', 'My own description');
    cy.tid('inbox-body').should('contain.text', 'My own text.');
    cy.contains('[data-testid=inbox-row]', 'edit_note').should('contain.text', 'Edited by you');
    cy.tid('inbox-save').click();
    cy.tid('offer-ask-yes').should('have.text', 'Save to shop').click();
    cy.openNotices().contains('.cnote', 'Saved to shop. edit_note is your own copy now.').contains('a', 'Open it').click();
    cy.contains('h1', 'edit_note').should('exist');
    cy.tid('memory-body').should('contain.text', 'My own text.').and('not.contain.text', 'The text of edit_note');
    cy.location('hash').then((hash) => {
      send('GET', `/memories/${hash.split('/').pop()}`).its('body.memory').should((m) => {
        expect(m.description).to.eq('My own description');
        expect(m.tags).to.include('reviewed');
      });
    });
  });

  it('names the memory in the Sent list, whatever became of the offer', () => {
    as(w, 'Alex');
    open(`${INBOX}/sent`);
    cy.tid('sent-row').then(($rows) => expect($rows.length).to.be.greaterThan(2));
    cy.tid('sent-row').each(($row) => {
      cy.wrap($row).find('a.mm-open').invoke('text').should('match', /^(retry_once|tabs_always|dana_note|stale_note|cap_note|edit_note)$/);
      // The second line dates the version that was offered, the same for a row that waits and one that closed.
      cy.wrap($row).find('.mm-cell .mm-desc').invoke('text').should('match', /^The version of [A-Z][a-z]{2} \d{1,2}$/);
    });
    // The one Sam saved shows its name too, and a person told nothing of how it ended: the list says Closed for every end.
    send('GET', '/offers/sent?pageSize=100').its('body.rows').should((rows) => {
      const saved = rows.find((r) => r.memoryId === ID.retry_once);
      expect(saved).to.include({ memoryName: 'retry_once', state: 'closed' });
      expect(saved.versionAt, 'the offered version is dated').to.be.a('number');
      expect(Object.keys(saved).sort()).to.deep.eq(['at', 'expiresAt', 'id', 'memoryId', 'memoryName', 'project', 'projectId', 'state', 'to', 'versionAt']);
    });
  });

  it('names the cap of 20 waiting offers in the dialog, with the next step', () => {
    as(w, 'Alex');
    for (let i = 0; i < 18; i += 1) offer('cap_note', 'Dana');
    open(`#/me/memories/memory/${ID.tabs_always}`);
    shareWith('Dana');
    cy.contains('[role=dialog] .sfoot button', 'Share 1 with Dana').click();
    cy.get('[role=dialog] [role=alert]').should('contain.text', 'Nothing was shared.').and('contain.text', '20 offers waiting at a time');
  });

  it('refuses the admin secret and answers another person\'s offer as not found', () => {
    for (const path of ['/brain/offers', '/brain/offers/sent', '/brain/blocks']) {
      cy.task('respond:as', { as: 'Admin', method: 'GET', path }).should((res) => {
        expect(res.status, path).to.eq(403);
        expect(res.body.code, path).to.eq('owner-only');
      });
    }
    as(w, 'Sam');
    send('GET', '/offers').its('body.rows.0.id').then((id) => {
      otherCall(w, 'Dana', 'GET', `/offers/${id}`).its('status').should('eq', 404);
    });
  });

  it('has no accessibility violations and no sideways scroll on the Inbox, Sent and the dialog at 1440 px and 400 px', () => {
    for (const px of [1440, 400]) {
      cy.atWidth(px);
      as(w, 'Sam');
      open(INBOX);
      cy.tid('inbox-detail').should('exist');
      cy.checkA11y();
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${px}`).to.be.at.most(px));
      as(w, 'Alex');
      open(`${INBOX}/sent`);
      cy.tid('sent-row').should('exist');
      cy.checkA11y();
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${px}`).to.be.at.most(px));
      open(`#/me/memories/memory/${ID.stale_note}`);
      shareWith('Dana');
      cy.contains('[role=dialog] .sfoot button', 'Share 1 with Dana').should('exist');
      cy.checkA11y();
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${px}`).to.be.at.most(px));
    }
  });
});
