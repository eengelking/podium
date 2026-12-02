// SPEC 8.1 My reporters, "Revoked" (#684): a machine whose token report over HTTP the server refused is listed for its owner, with every feature off.
// The server runs with TLS on here (the suite's default is off) and no seed: the seed reaches it over HTTP, which a TLS server refuses. The one report below is that refusal.
describe('my reporters: a revoked machine', () => {
  let rita;
  before(() => {
    cy.resetServer({ noSeed: true, env: ['PODIUM_TLS=on'] });
    cy.addPerson('Rita').then((p) => {
      rita = p;
      cy.request({ method: 'POST', url: '/api/fleet/report', headers: { 'X-Podium-Token': p.token }, body: {}, failOnStatusCode: false, log: false }).its('status').should('eq', 403);
    });
  });

  it('shows the Revoked row with messaging off, the disabled Admin switch and the steps to connect again', () => {
    cy.then(() => cy.signInAs(rita));
    cy.openConsole('#/');
    cy.get('#podium-top').contains('a, button', 'My reporters').click();
    cy.get('h1').should('have.text', 'My reporters');
    cy.contains('Orchestrator messaging is off');
    cy.contains('tr', 'Revoked', { timeout: 30000 }).within(() => {
      cy.contains('Stopped');
      cy.contains(/Refused .* ago|Refused just now|Refused now/);
      cy.get('button[role=switch]').should('be.disabled').and('have.attr', 'aria-checked', 'false');
    });
    cy.get('[role=group][aria-label="To connect this machine again"]').should('contain.text', 'Install a reporter configuration file').and('contain.text', 'If any instructions are unclear, ask your Administrator or read the User Guide in the Podium documentation.');
    cy.contains('days after its last refusal');
  });

  it('lists it only for its owner: the route answers the person with their own machine and signed out with 403', () => {
    cy.then(() => cy.signInAs(rita));
    cy.request('/api/fleet/respond/peers/refused').its('body.refused').should('have.length', 1);
    cy.clearCookies();
    cy.request({ url: '/api/fleet/respond/peers/refused', failOnStatusCode: false }).its('status').should('eq', 403);
  });
});
