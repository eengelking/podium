// SPEC 8.1 Feature flags: the defaults of a fresh server. This file does not enable anything: nine flags are off, the activity feed and the release check are on.
describe('flags: defaults on a fresh server', () => {
  before(() => cy.resetServer({ seedArgs: '--flags defaults' }));

  const OFF = ['activity-output', 'respond', 'file-diff', 'peer-messaging', 'chat-everyone', 'session-recording', 'my-usage', 'background-output', 'brain'];
  const ON = ['activity-feed', 'update-check'];

  it('starts with the nine off-by-default flags off and the other two on, in Admin > Settings', () => {
    cy.openAdmin('Settings');
    for (const id of OFF) cy.settingSwitch(`feature-${id}`).should('have.attr', 'aria-checked', 'false');
    for (const id of ON) cy.settingSwitch(`feature-${id}`).should('have.attr', 'aria-checked', 'true');
  });

  it('shows none of the off features in the console: no Respond, no Chat, no diffs, no recording control', () => {
    cy.openConsole('#/');
    cy.get('button.respond').should('not.exist');
    cy.get('#podium-top').contains('a.btn', 'Chat').should('not.exist');
    cy.card('invoice').click();
    cy.get('main#podium-main h1').should('have.text', 'invoice-v2');
    cy.get('.fact.rec button[aria-haspopup="dialog"]').should('not.exist');
    cy.get('.fact.rec').should('contain.text', 'Not recorded');
    cy.get('[role=tab]').contains('Files').click();
    cy.contains('Sign in to open diffs.').should('not.exist');
    cy.get('li.openable > button').should('not.exist');
  });

  it('offers Sign in even with every feature off: a person signs in to see their reporters and Admin reads (#684)', () => {
    cy.openConsole('#/');
    cy.get('#podium-top').contains('button', 'Sign in').click();
    cy.get('[role=dialog]').should('contain.text', 'Use your username and token to sign into Podium. If you do not have a username or token, reach out to your Administrator.').and('not.contain.text', 'To see your reporters');
  });

  it('has no My usage page: the flag is off, so the address says not found', () => {
    cy.openConsole('#/me/usage');
    cy.contains('Page not found').should('exist');
    cy.get('#podium-top').contains('a.btn', 'My usage').should('not.exist');
  });

  it('keeps the agent activity feed on by default', () => {
    cy.openConsole('#/');
    cy.card('invoice').click();
    cy.get('#row-e2e-a-port').click();
    cy.get('#podium-side-body').contains('button', 'Expand');
    cy.get('#podium-side-body').contains('The activity feed is turned off by the Admin.').should('not.exist');
  });

  it('refuses the routes of an off feature', () => {
    // Sign-in is available whenever authentication is on (#684), so `enabled` is true; each feature's own route still refuses.
    cy.request('/api/fleet/respond/me').its('body').should((me) => {
      expect(me.enabled).to.eq(true);
      expect(me.myUsage).to.eq(false);
    });
    cy.request({ url: '/api/fleet/respond/chat', failOnStatusCode: false }).its('status').should('eq', 403);
  });
});
