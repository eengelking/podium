// SPEC 13.9, Admin > Memories > Memory settings (#1403, mockup/podium-admin-memories.html "settings"): the Brain switch, the same flag as Admin > Settings > Feature flags, asks before it changes and names what
// happens (turned on: nothing until a person turns a mode on; turned off: every agent call and sync stops, stored memories are kept); the weight amounts save when a box is left or on Enter and a refusal says why
// under the box; the limits and what is fixed are shown and not editable. Nothing on the page holds a memory.
// Order: the tests below run in order on one server, and a later one reads what an earlier one left; the file resets the server once, in `before`.
const flag = () => cy.request('/api/fleet/state').its('body.features.brain');

describe('admin: memory settings', () => {
  before(() => cy.resetServer());
  beforeEach(() => cy.openAdmin('Memory settings'));

  it('says what the page is for and shows the Brain switch off, as the flag is', () => {
    cy.get('h1').should('have.text', 'Memory settings');
    cy.contains('Server-wide choices for the brain. A number saves when you leave its box or press Enter.');
    cy.tid('brain-switch').should('have.attr', 'aria-checked', 'false');
    cy.get('#brain-s').should('have.text', 'Off');
    cy.contains('The same switch as Admin > Settings > Feature flags.');
    flag().should('eq', false);
  });

  it('asks before the Brain turns on, changes nothing on Cancel, and turns on after the yes, the same flag as Settings', () => {
    cy.tid('brain-switch').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Turn the brain on?').and('contain.text', 'No agent keeps or finds a memory until its person turns a mode on in My reporters.');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.tid('brain-switch').should('have.attr', 'aria-checked', 'false');
    flag().should('eq', false);
    cy.tid('brain-switch').click();
    cy.contains('[role=alertdialog] button', 'Turn on').click();
    cy.tid('brain-switch').should('have.attr', 'aria-checked', 'true');
    cy.get('#brain-s').should('have.text', 'On');
    flag().should('eq', true);
    cy.adminPage('Settings');
    cy.settingSwitch('feature-brain').should('have.attr', 'aria-checked', 'true');
  });

  it('asks before the Brain turns off, says what stops and what is kept, and turns off after the yes', () => {
    cy.tid('brain-switch').should('have.attr', 'aria-checked', 'true').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Turn the brain off?').and('contain.text', 'Every agent call and every sync stops at once. Stored memories are kept, and you can still read, delete and purge them here.');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    flag().should('eq', true);
    cy.tid('brain-switch').click();
    cy.contains('[role=alertdialog] button', 'Turn off').click();
    cy.tid('brain-switch').should('have.attr', 'aria-checked', 'false');
    flag().should('eq', false);
  });

  it('saves a weight when its box is left, refuses a number that is not whole and says why under it, and shows the limits without a way to change them', () => {
    cy.intercept('PUT', '**/api/admin/brain/settings').as('weight');
    cy.get('#set-use').invoke('val').then((was) => {
      const next = String(Number(was) + 1);
      cy.get('#set-use').clear().type(next).blur();
      cy.wait('@weight').its('response.statusCode').should('eq', 200);
      cy.request('/api/admin/brain/settings').its('body.weights.use').should('eq', Number(next));
      cy.get('#set-use').should('have.value', next);
    });
    cy.get('#set-up').clear().type('1.5').blur();
    cy.get('#set-up-e').should('contain.text', 'is a whole number.');
    cy.get('#set-up').should('have.attr', 'aria-invalid', 'true');
    cy.get('#h-lim').closest('section').find('input').should('not.exist');
    cy.contains('dt', 'Longest memory text, in characters').next().should('not.be.empty');
    cy.get('#h-lim').closest('section').should('contain.text', 'changing them is not available yet');
    cy.contains('dt', 'Stored search queries').next().should('have.text', '30 days, then deleted');
    cy.get('main[aria-label=Admin]').find('input[type=search]').should('not.exist');
  });
});
