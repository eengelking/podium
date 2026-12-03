// SPEC 13.1 and 13.8, the brain's switches (#1395, mockup/podium-my-reporters-brain.html): the Admin's Brain flag in Admin > Settings, off by default; the Brain column and the Memories window on My reporters (Settings and
// Maintainer tabs); a session does the lowest of the Admin's flag, its machine's `brain` option and the person's mode; the owner alone sets it. The seed reports Ed's ed-mbp with the option `memory` and Alex's alex-laptop with `sync`.
// Order: the tests run in order on one server and a later one reads what an earlier one left; the file resets the server once, in `before`, and puts the flag back off after each test.
describe('brain: the switches that turn it on', () => {
  before(() => cy.resetServer());
  afterEach(() => cy.setFlags({ brain: false }));

  const readAccess = () => cy.request('/api/fleet/respond/brain/access').its('body');
  const openMemories = (machine) => {
    cy.contains('table.ptab tr', machine).find('[data-testid=brain-open]').click();
    return cy.get('[role=dialog]').should('contain.text', `Memories on ${machine}`);
  };
  const reporters = () => {
    cy.openConsole('#/me/reporters');
    cy.get('h1').should('have.text', 'My reporters');
  };

  it('has a Brain flag in Admin > Settings, off by default, that turns on and off and is kept by the server', () => {
    cy.openAdmin('Settings');
    cy.contains('.srow', 'Brain').should('contain.text', 'brain').and('contain.text', 'Off by default').and('contain.text', 'A session with no person behind it never has the brain.');
    cy.settingSwitch('feature-brain').should('have.attr', 'aria-checked', 'false').click().should('have.attr', 'aria-checked', 'true');
    cy.request('/api/fleet/state').its('body.features').should((features) => expect(features.brain).to.eq(true));
    cy.settingSwitch('feature-brain').click().should('have.attr', 'aria-checked', 'false');
    cy.request('/api/fleet/state').its('body.features').should((features) => expect(features.brain).to.eq(false));
  });

  it('says in the Brain column and in the Memories window that the Admin turned the brain off, with the choice kept and still shown', () => {
    cy.signIn('Ed');
    reporters();
    cy.contains('table.ptab tr', 'ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Off').and('contain.text', 'Turned off by your Admin');
    openMemories('ed-mbp').should('contain.text', 'Your Admin has turned the brain off. Nothing is deleted, and your choices are kept.');
    cy.get('[role=dialog]').contains('button', 'On').should('be.disabled');
  });

  it('follows the Admin\'s flag live: the Admin turns it on and the page changes without a reload', () => {
    cy.signIn('Ed');
    reporters();
    cy.contains('table.ptab tr', 'ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Turned off by your Admin');
    cy.setFlags({ brain: true });
    cy.contains('table.ptab tr', 'ed-mbp').find('[data-testid=brain-cell]', { timeout: 20000 }).should('not.contain.text', 'Turned off by your Admin');
  });

  it('starts every machine off with an introduction, and the window turns the brain on in Sync, then Memory, as the lower of the machine\'s option and the mode', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    cy.tid('brain-intro').should('contain.text', 'The brain is off on all your machines');
    openMemories('ed-mbp');
    cy.get('[role=group][aria-label="Mode on ed-mbp"] button').should('be.disabled');
    cy.get('[role=dialog]').should('contain.text', 'Turn Brain on first.');
    cy.get('[role=dialog]').contains('button', 'On').click();
    cy.get('[role=group][aria-label="Mode on ed-mbp"]').contains('button', 'Sync').should('have.attr', 'aria-pressed', 'true');
    cy.get('[role=group][aria-label="Mode on ed-mbp"]').contains('button', 'Memory').click().should('have.attr', 'aria-pressed', 'true');
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ option: 'memory', mode: 'memory', effective: 'memory' }));
    cy.get('body').type('{esc}');
    cy.get('[role=dialog]').should('not.exist');
    cy.contains('table.ptab tr', 'ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Memory');
    cy.tid('brain-intro').should('not.exist');
  });

  it('says a machine that has not allowed more than Sync runs Sync, whatever the mode', () => {
    // alex-laptop allows Sync only; Alex is not Ed, so the server is asked as Alex.
    cy.setFlags({ brain: true });
    cy.signIn('Alex');
    reporters();
    cy.get('table').contains('tr', 'alex-laptop').find('[data-testid=brain-open]').click();
    cy.get('[role=group][aria-label="Brain on alex-laptop"]').contains('button', 'On').click();
    cy.get('[role=group][aria-label="Mode on alex-laptop"]').contains('button', 'Memory').should('be.disabled');
    cy.get('[role=dialog]').should('contain.text', 'Memory is not allowed there.');
  });

  it('keeps the mode after a reload, and shows another person only their own reporters', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    cy.contains('table.ptab tr', 'ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Memory');
    cy.signIn('Alex');
    reporters();
    cy.get('[data-testid=brain-cell]').should('have.length.greaterThan', 0).each(($c) => expect($c.attr('data-machine')).to.eq('alex-laptop'));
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

  it('says in the Maintainer tab that there is nothing to allow for a person who maintains no project', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    openMemories('ed-mbp');
    cy.get('[role=dialog]').contains('[role=tab]', 'Maintainer').click();
    cy.get('[role=dialog]').should('contain.text', 'You are not a maintainer of any project, so there is nothing to allow.');
  });
});
