// SPEC 13.1 and 13.8, the brain's switches (#1395): the Admin's Brain flag in Admin > Settings, off by default; the mode of each reporter on My reporters, off until its owner turns it on; a session does the lowest
// of the Admin's flag, its machine's `brain` option and the person's mode; the owner alone sets it; a maintainer's agent permission. The seed reports Ed's ed-mbp with the option `memory` and Alex's alex-laptop with `sync`.
// Order: the tests run in order on one server and a later one reads what an earlier one left; the file resets the server once, in `before`, and puts the flag back off after each test.
describe('brain: the switches that turn it on', () => {
  before(() => cy.resetServer());
  afterEach(() => cy.setFlags({ brain: false }));

  const readAccess = () => cy.request('/api/fleet/respond/brain/access').its('body');

  it('has a Brain flag in Admin > Settings, off by default, that turns on and off and is kept by the server', () => {
    cy.openAdmin('Settings');
    cy.contains('.srow', 'Brain').should('contain.text', 'brain').and('contain.text', 'Off by default').and('contain.text', 'A session with no person behind it never has the brain.');
    cy.settingSwitch('feature-brain').should('have.attr', 'aria-checked', 'false').click().should('have.attr', 'aria-checked', 'true');
    cy.request('/api/fleet/state').its('body.features').should((features) => expect(features.brain).to.eq(true));
    cy.settingSwitch('feature-brain').click().should('have.attr', 'aria-checked', 'false');
    cy.request('/api/fleet/state').its('body.features').should((features) => expect(features.brain).to.eq(false));
  });

  it('says on My reporters that the Admin turned the brain off, with the mode still there to set', () => {
    cy.signIn('Ed');
    cy.openConsole('#/me/reporters');
    cy.get('h1').should('have.text', 'My reporters');
    cy.get('h2#pm-brain-h').should('have.text', 'Brain');
    cy.tid('brain-admin-off').should('contain.text', 'Your Admin has turned the brain off.');
    cy.tid('brain-table').contains('tr', 'ed-mbp').within(() => {
      cy.tid('brain-option').should('have.text', 'Memory');
      cy.tid('brain-effective').should('contain.text', 'Off');
      cy.get('[role=radio][aria-checked=true]').should('have.text', 'Off');
    });
  });

  it('turns on live: the Admin turns the flag on and the page follows without a reload', () => {
    cy.signIn('Ed');
    cy.openConsole('#/me/reporters');
    cy.tid('brain-admin-off').should('exist');
    cy.setFlags({ brain: true });
    cy.tid('brain-admin-off', { timeout: 20000 }).should('not.exist');
  });

  it('starts every reporter off, and a session does the lower of the machine\'s option and the person\'s mode', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    cy.openConsole('#/me/reporters');
    cy.tid('brain-table').contains('tr', 'ed-mbp').within(() => {
      cy.get('[role=radio][aria-checked=true]').should('have.text', 'Off');
      cy.tid('brain-effective').should('contain.text', 'Off');
      cy.get('[role=radio]').contains('Sync').click();
      cy.tid('brain-effective').should('contain.text', 'Sync');
      cy.get('[role=radio]').contains('Memory').click();
      cy.tid('brain-effective').should('contain.text', 'Memory');
    });
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ option: 'memory', mode: 'memory', effective: 'memory' }));
    // The Admin's flag off: sessions do nothing, and what the person chose is kept.
    cy.setFlags({ brain: false });
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ mode: 'memory', effective: 'off' }));
    cy.tid('brain-table').contains('tr', 'ed-mbp').find('[data-testid=brain-effective]', { timeout: 20000 }).should('contain.text', 'Off');
  });

  it('keeps the mode after a reload, and shows another person only their own reporters, set to off', () => {
    cy.signIn('Ed');
    cy.openConsole('#/me/reporters');
    cy.tid('brain-table').contains('tr', 'ed-mbp').find('[role=radio][aria-checked=true]').should('have.text', 'Memory');
    cy.signIn('Alex');
    cy.openConsole('#/me/reporters');
    cy.tid('brain-table').find('tbody tr').should('have.length', 1);
    cy.tid('brain-table').contains('tr', 'alex-laptop').within(() => {
      cy.tid('brain-option').should('have.text', 'Sync');
      cy.get('[role=radio][aria-checked=true]').should('have.text', 'Off');
    });
    cy.tid('brain-table').should('not.contain.text', 'ed-mbp');
  });

  it('refuses a person who tries to set the mode of another person\'s reporter', () => {
    cy.signIn('Ed');
    readAccess().then((body) => {
      const key = body.reporters.find((r) => r.machine === 'ed-mbp').key;
      cy.signIn('Alex');
      cy.request({ method: 'PUT', url: `/api/fleet/respond/brain/access/${encodeURIComponent(key)}`, headers: { 'X-Podium-Respond': '1' }, body: { mode: 'sync' }, failOnStatusCode: false }).its('status').should('eq', 404);
    });
    cy.signIn('Ed');
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp').mode).to.eq('memory'));
  });

  it('offers no maintainer switch to a person who maintains no project', () => {
    cy.signIn('Ed');
    cy.openConsole('#/me/reporters');
    cy.tid('brain-table').should('exist');
    cy.tid('brain-agents').should('not.exist');
  });
});
