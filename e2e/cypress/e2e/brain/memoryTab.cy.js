// SPEC 13.8 and 13.13, the Memory tab of the Activity window (#1428, mockup/podium-memory-notices.html view 1): the searches an agent makes through the brain are kept for its person, and the owner reads them in a third tab beside
// Output and Background, newest first, with the memory that came back linked and the query drawn as text. A new search shows on the open tab without a reload. Another person and an Admin are told only the owner can read it,
// their browser asks the server for nothing, and the server refuses the route with no text. With the brain off the tab is not there.
// Order: the tests run in order on one server; the file resets it once, in `before`.
describe('the Memory tab of the Activity window', () => {
  const H = { 'X-Podium-Respond': '1' };
  const brain = '/api/fleet/respond/brain';
  const MARK = 'zebraquillmarker';
  let sid;
  const searchAs = (query, tries = 60) =>
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/search`, { query }, 'Alex').then((res) => {
      if (res.status === 503 && tries > 0) {
        // The index is still being built, which it says with 503 and Retry-After; ask again (each ask is a round trip, so no timer is needed).
        return searchAs(query, tries - 1);
      }
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      return res.body;
    });
  const openWindow = () => {
    cy.openConsole(`#/?open=${sid}`);
    cy.get('button.trow.root').click();
    cy.get('#podium-side-body').contains('button', 'Expand').click();
    return cy.get('[role=dialog]');
  };

  before(() => {
    cy.resetServer().then((m) => {
      sid = m.sessions.alex;
    });
    cy.setFlags({ brain: true });
    // Alex turns the brain on for the machine the seeded session reports from, with Read and write so the agent can save a memory for a search to find.
    cy.signIn('Alex');
    cy.request(`${brain}/access`).its('body.reporters').then((rs) => {
      const alex = rs.find((r) => r.machine === 'alex-laptop');
      cy.request({ method: 'PUT', url: `${brain}/access/${encodeURIComponent(alex.key)}`, headers: H, body: { mode: 'sync', access: 'readwrite' } }).its('status').should('eq', 200);
    });
  });

  it('says nothing was searched yet, then lists a search the agent made, with the memory that came back as a link and the query as text', () => {
    cy.signIn('Alex');
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/memories`, { type: 'feedback', name: 'feedback_prefer-tabs', description: 'About tabs', body: 'Use tabs.', global: true, anyway: true }, 'Alex')
      .then((res) => expect(res.status, JSON.stringify(res.body)).to.eq(201));
    openWindow().within(() => {
      cy.get('[role=tablist][aria-label=Activity] [role=tab]').should('have.length', 3).then((tabs) => expect([...tabs].map((t) => t.textContent)).to.deep.eq(['Output', 'Background', 'Memory']));
      cy.contains('[role=tablist][aria-label=Activity] [role=tab]', 'Memory').click();
      cy.contains('No memory searches yet').should('exist');
      cy.contains('0 searches kept').should('exist');
    });
    // A search while the tab is open appears without a reload, on the window's interval.
    searchAs(`tabs <b>${MARK}</b>`).its('items').should('have.length', 1);
    cy.get('[role=dialog]').within(() => {
      cy.get('ol[aria-label^="Memory searches"]', { timeout: 20000 }).should('contain.text', `tabs <b>${MARK}</b>`).find('b').should('not.exist');
      cy.contains('1 search kept').should('exist');
      cy.contains('li', 'Today').should('exist');
      cy.contains('a', 'feedback_prefer-tabs').should('have.attr', 'href').and('match', /^#\/me\/memories\/memory\/.+/);
    });
  });

  it('is read by the owner through the route, and the server holds no query text in the memory log', () => {
    cy.signIn('Alex');
    cy.request(`${brain}/queries?session=${sid}`).its('body').should((body) => {
      expect(body.total).to.eq(1);
      expect(body.rows[0].text).to.eq(`tabs <b>${MARK}</b>`);
      expect(body.rows[0].memories.map((m) => m.name)).to.deep.eq(['feedback_prefer-tabs']);
    });
    cy.request(`${brain}/log`).its('body').then((log) => expect(JSON.stringify(log)).not.to.contain(MARK));
  });

  it('tells another person and an Admin that only the owner can read it, asks the server for nothing, and the route refuses them', () => {
    cy.intercept('GET', '**/brain/queries*').as('queries');
    for (const who of ['Ed', 'Admin']) {
      cy.signIn(who);
      openWindow().within(() => {
        cy.contains('[role=tablist][aria-label=Activity] [role=tab]', 'Memory').click();
        cy.contains('Only Alex can read the memory searches of this session.').should('exist');
        cy.contains('Nothing to show').should('exist');
        cy.contains(MARK).should('not.exist');
      });
      cy.request({ url: `${brain}/queries?session=${sid}`, failOnStatusCode: false }).should((res) => {
        expect(res.status).to.eq(403);
        expect(JSON.stringify(res.body)).not.to.contain(MARK);
      });
    }
    cy.get('@queries.all').should('have.length', 0);
  });

  it('is not there with the brain off, and fits a narrow width', () => {
    cy.setFlags({ brain: false });
    cy.signIn('Alex');
    openWindow().within(() => {
      cy.get('[role=tablist][aria-label=Activity] [role=tab]').should('have.length', 2);
      cy.contains('[role=tablist][aria-label=Activity] [role=tab]', 'Memory').should('not.exist');
    });
    cy.get('[role=dialog] button[aria-label="Close (Esc)"]').click();
    cy.get('[role=dialog]').should('not.exist');
    cy.setFlags({ brain: true });
    openWindow().within(() => {
      cy.contains('[role=tablist][aria-label=Activity] [role=tab]', 'Memory').click();
      cy.contains('1 search kept').should('exist');
    });
    // The window is shrunk to a phone's width with the tab open: nothing is cut off sideways.
    cy.atWidth(400);
    cy.get('[role=dialog]').should('be.visible').then(([d]) => {
      expect(d.scrollWidth, 'the window does not scroll sideways').to.be.at.most(d.clientWidth);
      expect(d.getBoundingClientRect().right).to.be.at.most(400);
    });
  });
});
