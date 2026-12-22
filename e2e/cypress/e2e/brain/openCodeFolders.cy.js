// SPEC 13.8 (#1740, mockup/podium-align-my-memories.html section 28): an OpenCode reporter has no memory folder, and both windows know it from the reporter itself and not from the sessions on the wall. Alex has an
// OpenCode reporter on oc-box, with no session left, and one on alex-laptop, where the seeded Claude Code session is live. Both report a session that has ended, and it leaves the wall before the windows are read.
// Order: the tests run in order on one server and a later one reads what an earlier one left; the file resets it once, in `before`.
import { seeded } from '../../../support/commands';

describe('brain: folder sync of an OpenCode reporter with no live session', () => {
  const NOTE = 'OpenCode has no memory folder.';
  const OC_BOX = { id: 'e2e0000ocb01', name: 'oc-box' };
  const opencode = { harness: { id: 'opencode', name: 'OpenCode', version: '1.0.0', surface: null }, capabilities: {} };
  const ended = (id, machine) =>
    cy.then(() => cy.task('fleet:report', { key: 'alex', over: { id, name: id, harness: 'opencode', status: 'done', waitReason: null, endReason: 'exit' }, v2: opencode, reporter: { version: seeded().version }, machine }, { log: false }));
  const keys = () => ({ box: `${OC_BOX.id}@podium-reporter-opencode`, shared: `${seeded().machines.alex.id}@podium-reporter-opencode`, claude: seeded().machines.alex.id });
  const offOnly = (row) => {
    row().find('button').contains('Pull').should('be.disabled');
    row().find('button').contains('Both ways').should('be.disabled');
    row().find('button').contains('Off').should('not.be.disabled');
  };

  before(() => {
    cy.resetServer({ env: ['LINGER_MS=500'] });
    cy.setFlags({ brain: true });
    ended('e2e-s-oc-box', OC_BOX);
    ended('e2e-s-oc-alex');
    cy.signIn('Alex');
    cy.openConsole('#/');
    // The Activity line is written when a session leaves the wall, so both have left once it shows.
    cy.contains('e2e-s-oc-box session ended').should('exist');
    cy.contains('e2e-s-oc-alex session ended').should('exist');
  });

  it('keeps Pull and Both ways off in Settings > Memories, with the note, and offers them to the Claude Code reporter on the shared machine', () => {
    cy.signIn('Alex');
    cy.openConsole('#/me/memories/settings/memories');
    const row = (key) => cy.get(`[data-testid=settings-machines] b[title="${key}"]`).closest('tr');
    const brainOn = (key) => {
      row(key).find('[role=group][aria-label^="Brain on"]').contains('button', /^Read$/).click();
      cy.get('[role=dialog]').contains('button', 'Turn it on').click();
      row(key).find('[role=group][aria-label^="Brain on"]').contains('button', /^Read$/).should('have.attr', 'aria-pressed', 'true');
    };
    for (const key of [keys().box, keys().shared]) {
      brainOn(key);
      offOnly(() => row(key).find('[role=group][aria-label^="Sync its memory folders"]'));
      row(key).should('contain.text', NOTE);
    }
    brainOn(keys().claude);
    row(keys().claude).find('[role=group][aria-label^="Sync its memory folders"]').contains('button', 'Pull').should('not.be.disabled');
    row(keys().claude).should('not.contain.text', NOTE);
  });

  it('says the same in the Memories window of My reporters, for both OpenCode reporters', () => {
    cy.signIn('Alex');
    cy.openConsole('#/me/reporters');
    const check = (open, machine) => {
      open().find('[data-testid=brain-open]').click();
      cy.get('[role=dialog]').should('contain.text', `Memories on ${machine}`).and('contain.text', ', OpenCode').and('not.contain.text', 'Claude Code').and('contain.text', NOTE);
      offOnly(() => cy.get(`[role=dialog] [role=group][aria-label="Sync its memory folders, on ${machine}"]`));
      cy.get('[role=dialog]').contains('[role=tab]', 'Folders').click();
      cy.get('#brain-panel').should('contain.text', 'OpenCode has no memory folder, so there is nothing to sync on this machine.');
      cy.get('body').type('{esc}');
      cy.get('.modal').should('not.exist');
    };
    check(() => cy.contains('table.ptab tr', 'oc-box'), 'oc-box');
    // The list holds a machine's Claude Code reporter before its OpenCode one, and the window's subtitle says which was opened.
    check(() => cy.get('table.ptab tbody tr').filter(':contains("alex-laptop")').should('have.length', 2).eq(1), 'alex-laptop');
  });
});
