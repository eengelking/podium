// SPEC 8.1 Notifications (#1547, mockup/podium-notification-center.html): the notifications area on every page where the legend was, one notice at a time in the
// lower-right corner, each with its X, under it a bar of Back, "N of M" and Next only when there are two or more (no Hide, #1657), and the list of all of them over a blurred page.
// Paging and closing the list dismiss nothing, and the X of a notice that still needs the person (an Acknowledge card, a live Admin read) only closes it where it is shown.
// What each notice says is in the spec of its source (wall/notices, chat/chat-concluded, chat/chat-group-notices, admin/credential-replaced); the area pinned at
// 1040 px and below is also in shell/responsive.cy.js. Not asserted here (unit tests in frontend/src/fleet/components/NoticeCorner.test.tsx and console.test.tsx):
// the focus staying inside the list on Tab (Cypress cannot press it), the folding wait under pointer and focus, and a notice that cannot be dismissed
// (nothing raises one yet).
// Order: in each describe the tests run in order on one server and a later one reads what an earlier one left; each describe resets the server once, in `before`.
import { personKey, seeded } from '../../../support/commands';

const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };

const corner = () => cy.get('.corner');
const card = () => cy.get('.corner .cnote');
const pager = () => cy.tid('notice-pager');
const pagerButton = (name) => pager().contains('button', name);
const list = () => cy.get('#podium-notice-list');
const listed = () => cy.get('#podium-notice-list .cnote');
const closeX = () => cy.get('#podium-notice-list button[aria-label="Close notifications"]');
const area = () => cy.tid('notice-dock');
const tab = (name) => cy.get(`button.edge-tab-bottom[aria-label="${name} notifications"]`);
const noPageScroll = () => cy.document().should((doc) => expect(doc.documentElement.scrollWidth, 'the page does not scroll sideways').to.be.at.most(doc.documentElement.clientWidth));
const severities = ($cards) => [...$cards].map((c) => c.getAttribute('data-severity'));

describe('notifications: the area is on every page', () => {
  before(() => cy.resetServer());

  // Each page is read only once its own content is on it, so the area of the page before cannot pass for it.
  const PAGES = {
    '#/': () => cy.cards().should('have.length', 12),
    '#/board': () => cy.get('section.kb-col').should('have.length.greaterThan', 0),
    '#/?open=e2e-s-invoice': () => cy.contains('.fact', 'Est. cost').should('exist'),
    '#/chat': () => cy.chatRow('c:general').should('exist'),
    '#/me/reporters': () => cy.get('h1').should('have.text', 'My reporters'),
    '#/me/usage': () => cy.tid('page-pill').should('exist'),
    '#/history': () => cy.get('table.htable').should('exist'),
    '#/admin': () => cy.get('main[aria-label=Admin]').should('contain.text', 'Unlock Admin'),
  };
  for (const [hash, ready] of Object.entries(PAGES)) {
    it(`${hash} has one area that says there is nothing, and its line opens the list; the legend is gone`, () => {
      cy.signIn('Ed');
      cy.visit(`/${hash}`);
      ready();
      area().should('have.length', 1).and('be.visible').and('have.attr', 'aria-label', 'Notifications area');
      cy.noticeBell().should('have.text', 'No notices');
      tab('Show').should('have.attr', 'aria-expanded', 'false');
      cy.noticeBell().should('have.attr', 'aria-expanded', 'false').and('have.attr', 'aria-controls', 'podium-notice-list');
      corner().should('not.exist');
      cy.get('body').should('not.contain.text', 'Square color is the model').and('not.contain.text', 'subagent (blank slate)').and('not.contain.text', 'fork (keeps context)');
      cy.openNotices().should('have.attr', 'role', 'dialog').and('have.attr', 'aria-modal', 'true').and('contain.text', 'No notices. New ones appear here and in the lower-right corner.');
      cy.closeNotices();
    });
  }

  it('is on an Admin page too, once Admin is unlocked', () => {
    cy.openAdmin('Settings');
    area().should('have.length', 1).and('be.visible');
    cy.noticeBell().should('have.text', 'No notices');
  });
});

describe('notifications: three notices of three severities', () => {
  const ids = {};
  const groups = {};
  let maya;

  const admin = (method, url, body) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, body, log: false });
  const unlock = () => cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false }));
  const join = (person, group) => cy.then(() => admin('PUT', `/people/${ids[person]}/groups/${groups[group]}`).its('status').should('eq', 200));
  const leave = (person, group) => cy.then(() => admin('DELETE', `/people/${ids[person]}/groups/${groups[group]}`).its('status').should('eq', 200));
  /** Opens a page as Ed and waits until all of what he is owed has been read. */
  const asEd = (hash, count) => {
    cy.signIn('Ed');
    cy.openConsole(hash);
    cy.noticeBell({ timeout: 20000 }).should('contain.text', `${count} notices`);
  };

  before(() => {
    cy.resetServer();
    for (const name of ['Maya', 'Sam', 'Kit', 'Lee']) cy.addPerson(name).then((p) => { if (name === 'Maya') maya = p; });
    cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => {
      for (const r of rows) ids[r.name] = r.id;
    });
    for (const name of ['day-shift', 'late-shift', 'weekend']) admin('POST', '/groups', { name }).then((res) => { groups[name] = res.body.id; });
    join('Ed', 'day-shift');
    join('Maya', 'day-shift');
    join('Ed', 'late-shift');
    join('Maya', 'late-shift');
    join('Ed', 'weekend');
    join('Maya', 'weekend');
    // Ed acknowledges what the setting up owed him, so the file reads only the three changes below.
    cy.signIn('Ed');
    cy.request({ url: '/api/fleet/respond/group-notices', headers: H, log: false }).its('body.notices', { log: false }).each((n) => cy.request({ method: 'POST', url: `/api/fleet/respond/group-notices/${n.id}/acknowledge`, headers: H, log: false }));
    unlock();
    join('Sam', 'day-shift'); // Info
    leave('Maya', 'day-shift'); // Warning
    leave('Ed', 'late-shift'); // Critical
  });

  it('shows one at a time, the most severe first, and pages forward and back without dismissing any', () => {
    asEd('#/', 3);
    cy.noticeBell().should('contain.text', '1 critical').and('contain.text', '1 warning').and('contain.text', '1 info');
    corner().should('have.attr', 'role', 'region').and('have.attr', 'aria-label', 'Notices').and('have.css', 'position', 'fixed');
    card().should('have.length', 1).and('have.attr', 'data-severity', 'crit').and('contain.text', 'Critical').and('contain.text', 'You were removed from late-shift');
    pager().should('contain.text', '1 of 3');
    // The bar holds Back, the position and Next and nothing else (the Hide button is gone), and the card has its X.
    pager().find('button').should('have.length', 2);
    cy.contains('.corner button', /^Hide$/).should('not.exist');
    card().find('button.x').should('have.length', 1).and('have.attr', 'aria-label').and('match', /^Close notice: /);
    pagerButton('Back').should('have.attr', 'aria-disabled', 'true');
    pagerButton('Next').should('have.attr', 'aria-disabled', 'false').click();
    pager().should('contain.text', '2 of 3');
    card().should('have.length', 1).and('have.attr', 'data-severity', 'warn').and('contain.text', 'Maya was removed from day-shift');
    pagerButton('Next').should('have.focus').click();
    pager().should('contain.text', '3 of 3');
    card().should('have.length', 1).and('have.attr', 'data-severity', 'info').and('contain.text', 'Sam was added to day-shift');
    pagerButton('Next').should('have.attr', 'aria-disabled', 'true');
    pagerButton('Back').click();
    pager().should('contain.text', '2 of 3');
    card().should('contain.text', 'Maya was removed from day-shift');
    // Paging dismissed nothing: all three are still owed after a reload.
    cy.reload();
    cy.noticeBell().should('contain.text', '3 notices');
    pager().should('contain.text', '1 of 3');
  });

  it('opens the list over a blurred page from History, Chat and Admin, and closing it dismisses nothing', () => {
    for (const hash of ['#/history', '#/chat', '#/admin']) {
      asEd(hash, 3);
      // Admin's lock screen takes the focus to its Name field when it arrives, which would take it back from the area afterwards: wait for it first.
      if (hash === '#/admin') cy.get('#admin-name').should('have.focus');
      cy.openNotices().should('contain.text', '3, most severe first');
      cy.tid('notice-scrim').should(($s) => expect($s.css('backdrop-filter') || $s.css('-webkit-backdrop-filter')).to.contain('blur('));
      listed().should('have.length', 3).and(($c) => expect(severities($c)).to.deep.eq(['crit', 'warn', 'info']));
      // The popup steps aside while the list shows the same notices.
      corner().should('not.exist');
      // As a modal does, it opens with the focus on its X (docs/standards/accessibility.html#dialogs).
      closeX().should('have.focus');
      cy.noticeBell().should('have.attr', 'aria-expanded', 'true');
      cy.closeNotices();
      cy.noticeBell().should('contain.text', '3 notices').and('have.focus');
      // A press outside the list closes it too.
      cy.openNotices();
      cy.tid('notice-scrim').click('topLeft');
      list().should('not.exist');
      cy.noticeBell().should('contain.text', '3 notices');
    }
  });

  it('dismisses one from the list and leaves the rest, there and in the area, after a reload too', () => {
    cy.intercept('POST', '**/group-notices/*/acknowledge').as('ack');
    asEd('#/history', 3);
    cy.openNotices();
    cy.contains('#podium-notice-list .cnote', 'Sam was added to day-shift').contains('button', 'Acknowledge').click();
    cy.wait('@ack').its('response.statusCode').should('eq', 200);
    listed().should('have.length', 2).and(($c) => expect(severities($c)).to.deep.eq(['crit', 'warn']));
    list().should('not.contain.text', 'Sam was added to').and('contain.text', '2, most severe first');
    cy.closeNotices();
    cy.noticeBell().should('contain.text', '2 notices').and('not.contain.text', 'info');
    cy.reload();
    cy.noticeBell().should('contain.text', '2 notices').and('contain.text', '1 critical').and('contain.text', '1 warning');
  });

  it('keeps a notice that needs the person when its X closes the popup, shows a lone notice with no bar, and a new notice brings the popup back', () => {
    asEd('#/', 2);
    pager().should('contain.text', '1 of 2');
    pagerButton('Next').click();
    pager().should('contain.text', '2 of 2');
    // The Warning has Acknowledge, so its X only puts it away: it stays in the list and the area (#1657).
    card().should('have.attr', 'data-severity', 'warn').and('contain.text', 'Maya was removed from day-shift').contains('button', 'Acknowledge').should('exist');
    card().find('button.x').click();
    cy.noticeBell().should('contain.text', '2 notices');
    // The Critical one is now alone: one card, no bar to page.
    card().should('have.length', 1).and('have.attr', 'data-severity', 'crit');
    pager().should('not.exist');
    cy.openNotices();
    listed().should('have.length', 2).and(($c) => expect(severities($c)).to.deep.eq(['crit', 'warn']));
    // In the list the X of that card closes it for this opening only.
    cy.contains('#podium-notice-list .cnote', 'Maya was removed from day-shift').find('button.x').click();
    listed().should('have.length', 1).and('have.attr', 'data-severity', 'crit');
    cy.closeNotices();
    cy.noticeBell().should('contain.text', '2 notices');
    cy.openNotices();
    listed().should('have.length', 2);
    cy.closeNotices();
    // Closing the list does not bring back what the X put away.
    pager().should('not.exist');
    unlock();
    join('Kit', 'day-shift');
    cy.noticeBell({ timeout: 20000 }).should('contain.text', '3 notices');
    pager().should('contain.text', 'of 3');
    card().should('have.length', 1);
  });

  it('leaves the notice being read in place when an ordinary one arrives, and shows a new critical one at once', () => {
    asEd('#/', 3);
    pagerButton('Next').click();
    card().should('contain.text', 'Maya was removed from day-shift');
    unlock();
    join('Lee', 'day-shift');
    cy.noticeBell({ timeout: 20000 }).should('contain.text', '4 notices');
    card().should('have.length', 1).and('contain.text', 'Maya was removed from day-shift');
    pager().should('contain.text', 'of 4');
    cy.tid('notice-announce').should('contain.text', 'New notice. Info:');
    leave('Ed', 'weekend');
    cy.noticeBell({ timeout: 20000 }).should('contain.text', '5 notices').and('contain.text', '2 critical');
    card().should('have.attr', 'data-severity', 'crit').and('have.attr', 'role', 'alert').and('contain.text', 'You were removed from weekend');
    pager().should('contain.text', '1 of 5');
  });

  it('yields to a focused message box and to a message menu: only the Critical card stays, above the box, and the rest come back (#1683)', () => {
    cy.atWidth(1440);
    asEd('#/chat', 5);
    pager().should('contain.text', '1 of 5');
    cy.tid('chat-box').focus();
    pager().should('not.exist');
    card().should('have.length', 1).and('have.attr', 'data-severity', 'crit');
    corner().should(($c) => {
      const box = Cypress.$('.ch-composer')[0].getBoundingClientRect();
      expect($c[0].getBoundingClientRect().bottom, 'above the message box').to.be.at.most(box.top);
    });
    // Nothing is dismissed: the area still counts all five.
    cy.noticeBell().should('contain.text', '5 notices');
    cy.tid('chat-box').blur();
    pager().should('contain.text', 'of 5');
    corner().should(($c) => expect($c[0].ownerDocument.defaultView.innerHeight - $c[0].getBoundingClientRect().bottom, 'back in the corner').to.be.closeTo(14, 1));
  });

  it('closes the list with Esc in wall mode, returns the focus and stays in wall mode', () => {
    asEd('#/', 5);
    cy.window().then((win) => {
      win.document.documentElement.requestFullscreen = () => Promise.resolve();
    });
    cy.get('button[aria-label="Enter wall mode"]').click();
    cy.get('.podium.wall-on').should('exist');
    area().should('be.visible');
    cy.openNotices();
    closeX().should('have.focus').type('{esc}');
    list().should('not.exist');
    cy.get('.podium.wall-on').should('exist');
    cy.noticeBell().should('have.focus');
    // The tab on the area's edge opens it too, and gets the focus back.
    tab('Show').click();
    list().should('be.visible');
    cy.get('button.edge-tab-bottom[aria-label="Hide notifications"]').should('have.attr', 'aria-expanded', 'true').and('have.attr', 'aria-controls', 'podium-notice-list');
    closeX().should('have.focus').type('{esc}');
    list().should('not.exist');
    tab('Show').should('have.focus').and('have.attr', 'aria-expanded', 'false');
    cy.get('.podium.wall-on').should('exist');
    // With the list shut, Esc is the page's again.
    cy.get('body').type('{esc}');
    cy.get('.podium.wall-on').should('not.exist');
  });

  it('passes axe with the popup and with the list, light and dark, at 1440 and 400 px, and never scrolls the page sideways', () => {
    for (const mode of ['light', 'dark']) {
      for (const width of [1914, 1440, 400]) {
        cy.atWidth(width);
        cy.signIn('Ed');
        cy.visit('/#/history', { onBeforeLoad: (win) => win.localStorage.setItem('podium.theme', JSON.stringify({ theme: 'podium', mode })) });
        cy.get('html').should('have.attr', 'data-theme', mode);
        cy.noticeBell({ timeout: 20000 }).should('contain.text', '5 notices');
        card().should('have.length', 1);
        corner().should(($c) => {
          const r = $c[0].getBoundingClientRect();
          const win = $c[0].ownerDocument.defaultView;
          expect(r.left, 'inside the window').to.be.at.least(0);
          expect(r.right, 'inside the window').to.be.at.most(width);
          expect(win.innerHeight - r.bottom, '14 px above the bottom of the window, over the notifications area').to.be.closeTo(14, 1);
          expect(win.document.documentElement.clientWidth - r.right, '14 px from the right').to.be.closeTo(14, 1);
        });
        noPageScroll();
        cy.checkA11y();
        // At 400 px the stack is drawn over the notifications area, the bell with it, while a card is shown (#1683, ruled), so the press goes through to the bell.
        cy.noticeBell().click({ force: width === 400 });
        list().should(($l) => {
          const r = $l[0].getBoundingClientRect();
          expect(r.left, 'inside the window').to.be.at.least(0);
          expect(r.right, 'inside the window').to.be.at.most(width);
          expect(r.top, 'inside the window').to.be.at.least(0);
        });
        noPageScroll();
        cy.checkA11y();
        cy.closeNotices();
      }
    }
  });

  it('takes every notice of the person away when they sign out, with no reload', () => {
    asEd('#/', 5);
    cy.get('#podium-top').contains('button', 'Sign out').click();
    cy.get('#podium-top').contains('button', 'Sign in').should('exist');
    cy.noticeBell().should('have.text', 'No notices');
    corner().should('not.exist');
    // Nobody else is shown them: Maya, signed in next, has her own and none of the ones that name Ed as "you".
    cy.signInAs(maya);
    cy.openConsole('#/');
    cy.openNotices().should('not.contain.text', 'You were removed from late-shift').and('not.contain.text', 'You were removed from weekend');
  });
});

describe('notifications: three runners cleared at once are one window of three', () => {
  const RUNNERS = { invoice: 'invoice-v2', tester: 'Tester', arm: 'arm64-check' };
  const NAMES = Object.values(RUNNERS);
  /** The runners named in these notices, each notice starting with its own. */
  const named = ($cards) => [...$cards].map((c) => NAMES.find((n) => c.textContent.includes(`${n} was cleared.`))).sort();

  before(() => {
    cy.resetServer({ env: ['LINGER_MS=2000'] });
    cy.signIn('Ed');
    for (const key of Object.keys(RUNNERS)) {
      cy.then(() => cy.request({ method: 'POST', url: `/api/fleet/respond/chat/dm/${seeded().sessions[key]}/${personKey('Ed')}/messages`, headers: H, body: { text: 'Report when you are done.' }, log: false }).its('status').should('eq', 202));
    }
    for (const key of Object.keys(RUNNERS)) cy.reportAgain(key, { status: 'done', endReason: 'clear' });
    // The server concludes each one on its own, once it has lingered (2 s here). A page open while they conclude reads them one at a time, and a notice that
    // arrives leaves the one already shown in place, so the popup would not start on the first (#1567). All three are waited for here, so the test's page reads them in one answer.
    cy.openConsole('#/history');
    cy.noticeBell({ timeout: 30000 }).should('contain.text', '3 notices');
  });

  it('is seen away from the wall, as one popup that pages through the three', () => {
    cy.signIn('Ed');
    cy.openConsole('#/history');
    cy.noticeBell({ timeout: 30000 }).should('contain.text', '3 notices').and('contain.text', '3 info');
    cy.get('.corner').should('have.length', 1);
    const seen = [];
    for (const at of [1, 2, 3]) {
      pager().should('contain.text', `${at} of 3`);
      card().should('have.length', 1).and('contain.text', 'was cleared.').then(($c) => seen.push(named($c)[0])); // read once: the pager above settled which one this is
      if (at < 3) pagerButton('Next').click();
    }
    cy.then(() => expect(seen.sort(), 'each runner once').to.deep.eq([...NAMES].sort()));
    pagerButton('Back').click();
    pager().should('contain.text', '2 of 3');
    cy.openNotices();
    listed().should('have.length', 3).and(($c) => expect(named($c)).to.deep.eq([...NAMES].sort()));
  });

  it('folds each Info card into the list after its wait: the corner empties and all three stay counted and listed (#1683)', () => {
    cy.signIn('Ed');
    cy.openConsole('#/history');
    cy.noticeBell({ timeout: 30000 }).should('contain.text', '3 notices');
    card().find('.ncd').should('exist');
    // One card at a time counts down, about 10 s each.
    corner().should('exist');
    cy.get('.corner', { timeout: 60000 }).should('not.exist');
    cy.noticeBell().should('contain.text', '3 notices').and('contain.text', '3 info');
    cy.openNotices();
    listed().should('have.length', 3);
    cy.closeNotices();
  });

  it('dismisses one of the three from the list and keeps the other two', () => {
    cy.intercept('DELETE', '**/chat/concluded/**').as('dismiss');
    cy.signIn('Ed');
    cy.openConsole('#/');
    cy.noticeBell({ timeout: 20000 }).should('contain.text', '3 notices');
    cy.openNotices();
    cy.contains('#podium-notice-list .cnote', 'Tester was cleared.').find('button[aria-label="Close notice: Concluded direct messages"]').click();
    cy.wait('@dismiss').its('response.statusCode').should('eq', 200);
    list().should('not.contain.text', 'Tester was cleared.').and('contain.text', 'invoice-v2 was cleared.').and('contain.text', 'arm64-check was cleared.').and('contain.text', 'Notice dismissed');
    cy.closeNotices();
    cy.reload();
    cy.noticeBell({ timeout: 20000 }).should('contain.text', '2 notices');
    cy.openNotices();
    listed().should('have.length', 2).and(($c) => expect(named($c)).to.deep.eq(['arm64-check', 'invoice-v2']));
  });
});
