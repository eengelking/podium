// SPEC 8.1 My reporters, "Revoked" (#684): a machine whose token report over HTTP the server refused is listed for its owner, with every feature off.
// The server runs with no seed here, so Rita has no live reporter. The one report below, a token over HTTP, is the refusal (#683: a reporter has no token path).
import { seeded } from '../../../support/commands';

describe('my reporters: a revoked machine', () => {
  let rita;
  before(() => {
    cy.resetServer({ noSeed: true });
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

  it('opens a read-only Memories window for a machine the server only knows by its refusals (#1693)', () => {
    cy.then(() => cy.signInAs(rita));
    cy.openConsole('#/me/reporters');
    cy.contains('tr', 'Revoked', { timeout: 30000 }).find('[data-testid=brain-open]').click();
    cy.contains('[role=dialog]', 'Memories on ').should('contain.text', 'Podium refuses this reporter.').and('contain.text', 'To connect this machine again').and('contain.text', 'Nothing here can be changed until this machine connects again.');
    cy.get('[role=dialog] [role=group][aria-label^="Brain on"] button').should('have.length', 3).and('be.disabled');
    cy.contains('[role=dialog] [role=tab]', 'Status').click();
    cy.contains('#brain-panel dt', 'Last report').next('dd').should('contain.text', 'None the server accepted. First refused ');
    cy.contains('[role=dialog] [role=tab]', 'Folders').click();
    cy.get('#brain-panel').should('contain.text', 'Nothing syncs: Podium refuses this reporter, and it has never had the brain.');
    cy.contains('[role=dialog] [role=tab]', 'No git remote').click();
    cy.get('#brain-panel').should('contain.text', 'No directory is listed: this machine has never had the brain, and Podium refuses its reporter.');
    cy.contains('[role=dialog] [role=tab]', 'Harness memory').click();
    cy.get('#brain-panel').should('contain.text', 'No import can be asked for while Podium refuses its reporter.');
  });

  it('opens that window on Settings from the Messaging note (#1693)', () => {
    cy.then(() => cy.signInAs(rita));
    cy.openConsole('#/me/reporters');
    cy.get('button[aria-label^="Messaging on "][aria-label$=": Stopped"]').click();
    cy.get('[role=dialog][aria-label^="Messaging on "]').contains('button', 'See how in Settings').click();
    cy.contains('[role=dialog]', 'Memories on ').find('[role=tab][aria-selected=true]').should('have.text', 'Settings');
  });

  it('lists it only for its owner: the route answers the person with their own machine and signed out with 403', () => {
    cy.then(() => cy.signInAs(rita));
    cy.request('/api/fleet/respond/peers/refused').its('body.refused').should('have.length', 1);
    cy.clearCookies();
    cy.request({ url: '/api/fleet/respond/peers/refused', failOnStatusCode: false }).its('status').should('eq', 403);
  });
});

// Only a token over plain HTTP is ever refused, so a reporter whose credential is a certificate is never treated as refused, though a token report from the same address is (#1693). Every reporter a 1.8 server can make
// has a certificate, so the Revoked row of a machine that reported before, and the 403 `reporter-refused`, are held by the server's and the console's own tests. Both reports below come from this container.
describe('my reporters: a certificate reporter behind an address that was refused', () => {
  before(() => {
    cy.resetServer();
    cy.setFlags({ brain: true });
    cy.reportAgain('alex');
    // The seed's token is read once the reset queued above has run.
    cy.then(() => cy.request({ method: 'POST', url: '/api/fleet/report', headers: { 'X-Podium-Token': seeded().people.Alex.token }, body: {}, failOnStatusCode: false, log: false }).its('status').should('eq', 403));
  });

  it('keeps the machine\'s own row, window and switches as they were', () => {
    cy.signIn('Alex');
    // The refusal is on record under this machine's name, and the reporter is not refused for it.
    cy.request('/api/fleet/respond/peers/refused').its('body.refused').should((refused) => expect(refused.map((r) => r.machineName)).to.deep.eq(['alex-laptop']));
    cy.request('/api/fleet/respond/brain/access').its('body.reporters').should((rs) => expect(rs.find((r) => r.machine === 'alex-laptop')).to.include({ refused: false }));
    cy.openConsole('#/me/reporters');
    cy.get('table.ptab').first().find('tbody tr').not(':contains("Revoked")').should('have.length', 1).and('contain.text', 'alex-laptop').find('[data-testid=brain-open]').click();
    cy.contains('[role=dialog]', 'Memories on alex-laptop').should('contain.text', 'Changes save as you make them').and('not.contain.text', 'Podium refuses this reporter.');
    // Turning the brain on is a change the server takes.
    cy.get('[role=dialog] [role=group][aria-label="Brain on alex-laptop"]').contains('button', /^Read$/).click().should('have.attr', 'aria-pressed', 'true');
    cy.request('/api/fleet/respond/brain/access').its('body.reporters').should((rs) => expect(rs.find((r) => r.machine === 'alex-laptop')).to.include({ on: true, refused: false }));
  });
});
