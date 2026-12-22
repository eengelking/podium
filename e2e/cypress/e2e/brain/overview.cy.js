// SPEC 13.8 and 13.11, the Overview of My memories as a dashboard (#1673, mockup/podium-align-my-memories.html section 7): with the brain off on every machine it is an introduction; with it on, the six "Needs you" tiles
// (None while nothing waits), the "Since your last visit" figures, the chart of the last 30 days whose columns open the list sorted by last use, "List them all" opening the list with its quick filter pressed, and the
// "Might be stale or wrong" cards whose numbers open the filtered list. The menu has its groups, the Overview's total is shown only above 0, and the Settings pages open from it (what they do is in
// `settingsMemories.cy.js` and `settingsTags.cy.js`).
// Not reached here: a "What changed" row and its dialog, and the figures since a previous visit. A visit that is less than 30 minutes after the one before keeps the first "since" (VISIT_GAP_MS), and the suite has no clock
// to move, so a spec cannot make a previous visit; the component and route tests (overviewModel.test.ts, brainConsoleRoutes.test.ts) hold them.
// Order: the tests run in order on one server; the file resets it once, in `before`.
describe('My memories: the Overview', () => {
  const H = { 'X-Podium-Respond': '1' };
  const memories = '/api/fleet/respond/brain';
  const NAV = 'nav[aria-label="My memories"]';
  let sid;
  const save = (name, body) =>
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/memories`, { type: 'feedback', name, description: `About ${name}`, body, global: true, anyway: true }, 'Alex').then((res) => {
      expect(res.status, JSON.stringify(res.body)).to.eq(201);
    });
  const overview = () => {
    cy.signIn('Alex');
    cy.openConsole('#/me/memories');
  };

  before(() => {
    cy.resetServer().then((m) => {
      sid = m.sessions.alex;
    });
    cy.setFlags({ brain: true });
  });

  it('is an introduction while the brain is off on every machine, and says where to turn it on', () => {
    overview();
    cy.tid('overview-off').should('contain.text', 'The brain is off on all your machines');
    cy.tid('overview-needs').should('not.exist');
    cy.contains('a.btn', 'Open Memories').click();
    cy.location('hash').should('eq', '#/me/memories/settings/memories');
    cy.get('h1').should('have.text', 'Memories');
    cy.tid('settings-machines').should('contain.text', 'alex-laptop');
  });

  it('shows six tiles that say None, no total on the menu and a card for Global that needs no look, once the brain is on and nothing is saved', () => {
    cy.signIn('Alex');
    cy.request('/api/fleet/respond/brain/access').its('body.reporters').then((rs) => {
      const alex = rs.find((r) => r.machine === 'alex-laptop');
      cy.request({ method: 'PUT', url: `${memories}/access/${encodeURIComponent(alex.key)}`, headers: H, body: { mode: 'sync', access: 'readwrite' } }).its('status').should('eq', 200);
    });
    overview();
    cy.tid('overview-needs').should('exist');
    cy.get('[data-testid^=need-]').should('have.length', 6).each(($t) => cy.wrap($t).should('contain.text', 'None'));
    // Each tile names its page.
    const tiles = { offers: ['Offers in your Inbox', 'inbox'], requests: ['Changes to approve', 'requests'], conflicts: ['Conflicts to resolve', 'conflicts'], imports: ['Import to check', 'import'], paused: ['Paused syncs', 'paused'], review: ['Review proposals', 'review'] };
    for (const [key, [label, page]] of Object.entries(tiles)) {
      cy.get(`[data-testid="need-${key}"]`).should('contain.text', label);
      cy.get(`[data-testid="need-${key}"]`).should('have.attr', 'href', `#/me/memories/${page}`);
    }
    // Nothing waits, so the menu's Overview shows no count (a count of a need is shown only above 0).
    cy.get(NAV).contains('a', 'Overview').should('have.attr', 'aria-current', 'page').find('.n').should('not.exist');
    cy.tid('overview-since').should('contain.text', 'Memories your agents changed').and('contain.text', 'Times your memories were used').and('contain.text', 'Votes on your memories');
    cy.tid('health-card').should('have.length', 1).first().should('contain.text', 'Global').and('contain.text', 'Nothing here needs a look.');
    // The old page's words are gone.
    cy.contains('Nothing is saved yet').should('not.exist');
    cy.contains('Open My reporters').should('not.exist');
  });

  it('has the menu\'s groups, with Requests, Inbox, Conflicts, Import and Paused syncs under Needs you and Memories, Tags and Reviewer under Settings', () => {
    overview();
    cy.get(NAV).within(() => {
      cy.get('[role=group]').then(($g) => expect([...$g].map((g) => g.getAttribute('aria-label'))).to.deep.eq(['My memories', 'Projects', 'Needs you', 'Upkeep', 'Settings']));
      cy.get('[role=group][aria-label="Needs you"] a').then(($a) => expect([...$a].map((a) => a.querySelector('span').textContent)).to.deep.eq(['Requests', 'Inbox', 'Conflicts', 'Import', 'Paused syncs']));
      // Each link's name, without its count: Tags carries the number of tags.
      cy.get('[role=group][aria-label="Settings"] a').should(($a) => expect([...$a].map((a) => a.querySelector('span').textContent)).to.deep.eq(['Memories', 'Tags', 'Reviewer']));
      cy.contains('a', 'Tags').find('.n').should('have.text', '0');
      cy.get('[role=group][aria-label="Upkeep"]').should('contain.text', 'Recently deleted').and('contain.text', 'Review').and('contain.text', 'My log');
      cy.contains('a', 'Tags').click();
    });
    cy.location('hash').should('eq', '#/me/memories/settings/tags');
    cy.get('h1').should('have.text', 'Tags');
    cy.contains('No tags yet').should('exist');
    cy.get(NAV).contains('a', 'Reviewer').click();
    cy.get('h1').should('contain.text', 'Reviewer');
    // Requests is its own page across projects, and says so when nothing waits (#1680).
    cy.get(NAV).contains('a', 'Requests').click();
    cy.location('hash').should('eq', '#/me/memories/requests');
    cy.contains('b', 'No requests are waiting.').should('exist');
  });

  it('counts the memories that were never used or not checked, and a number opens that list with its quick filter pressed', () => {
    save('feedback_prefer-tabs', 'Use tabs.');
    save('user_short-commits', 'Short commits.');
    overview();
    cy.tid('health-card', { timeout: 20000 }).first().should('contain.text', '2 memories');
    cy.get('[aria-label="2 in Global: never used"]').should('have.text', '2');
    cy.get('[aria-label="2 in Global: not checked in 90 days"]').should('exist');
    // A zero is not a link.
    cy.tid('health-card').first().contains('.mm-pst', 'Voted down').find('a').should('not.exist');
    cy.get('[aria-label="2 in Global: never used"]').click();
    cy.location('hash').should('eq', '#/me/memories/global?quick=never');
    cy.contains('button', 'Never used').should('have.attr', 'aria-pressed', 'true');
    cy.get('.mm-found').should('contain.text', '2 of 2 memories match, never used.');
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 2);
  });

  it('opens a list from a card\'s name, and honours the address of the Flagged number', () => {
    overview();
    cy.tid('health-card').first().contains('a', 'Global').click();
    cy.location('hash').should('eq', '#/me/memories/global');
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 2);
    cy.openConsole('#/me/memories/global?state=flagged');
    cy.get('#mm-state').should('have.value', 'Flagged');
    cy.contains('b', 'No memory matches').should('exist');
  });

  it('draws the last 30 days as bars, and a bar or a day in "Show the numbers" opens the list sorted by last use with a notice that says so', () => {
    overview();
    cy.tid('usage-chart').should('contain.text', 'Times agents used your memories, per day, last 30 days');
    cy.tid('usage-chart').find('.mm-col').should('have.length', 30).and('have.attr', 'aria-hidden', 'true');
    // A pointer click on a bar.
    cy.tid('usage-chart').find('.mm-col').last().click();
    cy.location('hash').should('eq', '#/me/memories/global?sort=used');
    cy.contains('th', 'Last used').should('have.attr', 'aria-sort').and('not.eq', 'none');
    cy.openNotices().contains('.cnote', 'Sorted by last used').should('exist');
    cy.closeNotices();
    // The same through the numbers, which is the way a keyboard reaches it.
    overview();
    cy.tid('usage-chart').find('details.mm-tview summary').click();
    cy.tid('usage-chart').find('details table tbody tr').should('have.length', 30);
    cy.tid('chart-day').should('have.length', 30).last().should('have.attr', 'aria-label').and('match', /: list memories by last use$/);
    cy.tid('chart-day').last().click();
    cy.location('hash').should('eq', '#/me/memories/global?sort=used');
    cy.contains('th', 'Last used').should('have.attr', 'aria-sort').and('not.eq', 'none');
    cy.openNotices().contains('.cnote', 'Sorted by last used').should('exist');
    cy.closeNotices();
  });

  it('opens "List them all" on the list with "Changed since your last visit" pressed (a first visit has no memories since)', () => {
    overview();
    cy.tid('overview-since').should('exist');
    cy.tid('what-changed').should('contain.text', 'Nothing changed since your last visit.');
    cy.tid('list-them-all').click();
    cy.location('hash').should('eq', '#/me/memories/global?quick=since');
    cy.contains('button', 'Changed since your last visit').should('have.attr', 'aria-pressed', 'true');
    cy.get('.mm-found').should('contain.text', 'changed since your last visit');
  });

  it('keeps the dashboard, and not the introduction, when the brain is off on every machine but memories are saved', () => {
    cy.signIn('Alex');
    cy.request('/api/fleet/respond/brain/access').its('body.reporters').then((rs) => {
      const alex = rs.find((r) => r.machine === 'alex-laptop');
      cy.request({ method: 'PUT', url: `${memories}/access/${encodeURIComponent(alex.key)}`, headers: H, body: { on: false } }).its('status').should('eq', 200);
      overview();
      cy.tid('overview-needs').should('exist');
      cy.tid('overview-off').should('not.exist');
      cy.tid('health-card').first().should('contain.text', '2 memories');
      cy.request({ method: 'PUT', url: `${memories}/access/${encodeURIComponent(alex.key)}`, headers: H, body: { on: true } }).its('status').should('eq', 200);
    });
  });

  it('counts none of Alex\'s memories for another person, and refuses the admin secret', () => {
    cy.signIn('Ed');
    cy.request(`${memories}/overview?dashboard=1`).its('body').should((b) => {
      expect(b.global).to.eq(0);
      expect(b.health.global.memories).to.eq(0);
      expect(b.since.rows).to.have.length(0);
    });
    cy.signIn('Admin');
    cy.request({ url: `${memories}/overview`, failOnStatusCode: false }).its('status').should('eq', 403);
  });

  it('has no sideways scroll at 400 px and at 1440 px', () => {
    for (const w of [1440, 400]) {
      cy.atWidth(w);
      overview();
      cy.tid('health-card').should('have.length', 1);
      cy.tid('chart-day').should('have.length', 30);
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${w}`).to.be.at.most(w));
    }
  });

  // The chart's bars are plain hidden spans and its days are buttons in "Show the numbers", so axe finds no target smaller than 24 px.
  it('has no accessibility violations at 1440 px and at 400 px', () => {
    for (const w of [1440, 400]) {
      cy.atWidth(w);
      overview();
      cy.tid('chart-day').should('have.length', 30);
      cy.checkA11y();
    }
  });
});
