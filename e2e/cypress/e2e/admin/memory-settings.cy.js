// SPEC 13.9, Admin > Memories > Memory settings (#1403, mockup/podium-admin-memories.html "settings"): the Brain switch, the same flag as Admin > Settings > Feature flags, asks before it changes and names what
// happens (turned on: nothing until a person turns a mode on; turned off: every agent call and sync stops, stored memories are kept); the weight amounts save when a box is left or on Enter and a refusal says why
// under the box; the limits and retention amounts are number boxes with their range stated that save the same way, are read back after a reload, are refused out of range with the server's words and are written to the Admin log (#1584); what is fixed has no box. Nothing on the page holds a memory.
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
    cy.contains('dt', 'Stored search queries').next().should('have.text', '30 days, then deleted');
    cy.get('main[aria-label=Admin]').find('input[type=search]').should('not.exist');
  });

  it('shows each limit and retention amount in a number box with its range stated, and the fixed values with none', () => {
    cy.get('#h-lim').closest('section').should('not.contain.text', 'not available yet');
    const tops = { body: 100000, resources: 100, resource: 80000, name: 1200, description: 3000, tags: 100, perPerson: 50000, perProject: 200000, openRequestsPerPerson: 1000, versionsPerMemory: 1000, flagsToHide: 20, trashDays: 300, tombstoneDays: 1800 };
    for (const [key, top] of Object.entries(tops)) {
      cy.get(`#set-${key}`).should('have.attr', 'type', 'number').and('have.attr', 'min', '1').and('have.attr', 'max', String(top));
      cy.get(`#set-${key}`).closest('.srow').should('contain.text', `From 1 to ${top.toLocaleString('en-US')}.`);
    }
    cy.get('#h-fix').closest('section').find('input').should('not.exist');
  });

  it('has the limit of flags that hide a project memory, at 3, saves a new one and writes it to the Admin log (#1404)', () => {
    cy.intercept('PUT', '**/api/admin/brain/settings').as('flags');
    cy.contains('label', 'Different people who flag a project memory before it is hidden').should('exist');
    cy.contains('.srow', 'One person flagging twice counts once.').should('exist');
    cy.get('#set-flagsToHide').should('have.value', '3').clear().type('4').blur();
    cy.wait('@flags').its('response.statusCode').should('eq', 200);
    cy.request('/api/admin/brain/settings').its('body.limits.flagsToHide').should('eq', 4);
    cy.get('#set-flagsToHide').clear().type('21').blur();
    cy.get('#set-flagsToHide-e').should('have.text', 'Enter a whole number from 1 to 20. Nothing was saved. The saved value, 4, still applies.');
    cy.get('#set-flagsToHide').clear().type('3').blur();
    cy.wait('@flags').its('response.statusCode').should('eq', 200);
    cy.request('/api/admin/brain/settings').its('body.limits.flagsToHide').should('eq', 3);
    cy.adminPage('Admin log');
    cy.contains('td', 'Brain limits changed: flagsToHide 3 to 4').should('exist');
  });

  it('saves a limit when its box is left, reads it back after a reload, and writes the change to the Admin log', () => {
    cy.intercept('PUT', '**/api/admin/brain/settings').as('limit');
    cy.get('#set-versionsPerMemory').should('have.value', '100');
    cy.get('#set-versionsPerMemory').clear().type('99').blur();
    cy.wait('@limit').its('response.statusCode').should('eq', 200);
    cy.tid('saved-say').should('contain.text', 'Saved.');
    cy.request('/api/admin/brain/settings').its('body.limits.versionsPerMemory').should('eq', 99);
    cy.reload();
    cy.adminPage('Memory settings');
    cy.get('#set-versionsPerMemory').should('have.value', '99');
    // Enter saves too.
    cy.get('#set-tags').clear().type('9{enter}');
    cy.wait('@limit').its('response.statusCode').should('eq', 200);
    // Leaving the box after Enter sends nothing more: one PUT for the Enter, one before it for the blur.
    cy.get('#set-tags').blur();
    cy.get('@limit.all').should('have.length', 2);
    cy.request('/api/admin/brain/settings').its('body.limits.tags').should('eq', 9);
    cy.adminPage('Admin log');
    cy.contains('td', 'Brain limits changed: versionsPerMemory 100 to 99').should('exist');
    cy.contains('td', 'Brain limits changed: tags 10 to 9').should('exist');
  });

  it('refuses a limit out of its range under the box without asking the server, says the saved value still applies, and the server refuses it too', () => {
    cy.intercept('PUT', '**/api/admin/brain/settings').as('limit');
    cy.get('#set-perPerson').clear().type('50001').blur();
    cy.get('#set-perPerson-e').should('have.text', 'Enter a whole number from 1 to 50,000. Nothing was saved. The saved value, 5,000, still applies.');
    cy.get('#set-perPerson').should('have.attr', 'aria-invalid', 'true');
    cy.get('#set-trashDays').clear().type('0').blur();
    cy.get('#set-trashDays-e').should('have.text', 'Enter a whole number from 1 to 300. Nothing was saved. The saved value, 30, still applies.');
    cy.get('@limit.all').should('have.length', 0);
    // The server refuses the same amounts when they are sent past the page.
    cy.request({ method: 'PUT', url: '/api/admin/brain/settings', headers: { 'X-Podium-Admin': '1' }, body: { limits: { perPerson: 50001 } }, failOnStatusCode: false }).its('status').should('eq', 400);
    cy.request({ method: 'PUT', url: '/api/admin/brain/settings', headers: { 'X-Podium-Admin': '1' }, body: { limits: { trashDays: 0 } }, failOnStatusCode: false }).its('status').should('eq', 400);
    cy.request('/api/admin/brain/settings').its('body.limits').should((l) => {
      expect(l.perPerson).to.eq(5000);
      expect(l.trashDays).to.eq(30);
    });
    cy.reload();
    cy.adminPage('Memory settings');
    cy.get('#set-perPerson').should('have.value', '5000');
    cy.get('#set-trashDays').should('have.value', '30');
  });
});
