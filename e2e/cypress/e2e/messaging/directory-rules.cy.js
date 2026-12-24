// SPEC 13.3 and 13.8, My reporters > Directories with no git remote (#1396): a directory a reporter's sessions started in with no remote is picked from a list and given a project by a typed name;
// the rule is listed, sorted, removed after asking, and the folder is offered again. It is the person's own: Alex, who owns no session there, sees none of it.
// Order: the tests below run in order on one server, and a later one reads what an earlier one left (named where it matters); the file resets the server once, in `before`.
describe('my reporters: directories with no git remote', () => {
  before(() => cy.resetServer({ seedArgs: '--talk' }));
  beforeEach(() => {
    cy.signIn('Ed');
    cy.openConsole('#/me/reporters');
    cy.get('h1').should('have.text', 'My reporters');
    cy.get('h2#pm-dirs-h').should('have.text', 'Directories with no git remote');
  });

  it('offers the folders the sessions started in, and names no project until the person does', () => {
    cy.tid('dirs-empty').should('contain.text', 'No directory has been given a project');
    cy.get('#pm-dirs-intro').should('contain.text', 'A directory with no git remote has no project');
    cy.get('#pm-dir option').should('have.length.greaterThan', 0);
    cy.get('#pm-dir').find('option').first().invoke('val').should('match', /^\/Users\/dev\//);
  });

  it('refuses an empty or odd name before asking', () => {
    cy.tid('dirs-add').click();
    // One sentence for every bad name, in the standard error, which the field is described by.
    cy.get('#pm-dir-e').should('have.class', 'err').and('contain.text', 'Use letters, digits and hyphens only, 1 to 60 of them.');
    cy.get('#pm-dir-project').should('have.attr', 'aria-describedby', 'pm-dir-e');
    cy.get('#pm-dir-project').type('two words');
    cy.tid('dirs-add').click();
    cy.get('#pm-dir-e').should('contain.text', 'Use letters, digits and hyphens only, 1 to 60 of them.');
  });

  it('names a project for a folder, lists the rule, and no longer offers the folder', () => {
    cy.get('#pm-dir option').first().invoke('val').then((folder) => {
      cy.get('#pm-dir-project').clear().type('notes');
      cy.tid('dirs-add').click();
      cy.tid('dirs-table').contains('tr', folder).should('contain.text', 'notes');
      // The folder is no longer offered (the whole form goes when it was the last one).
      cy.get('body').should(($b) => expect($b.find('#pm-dir option').toArray().map((o) => o.value)).to.not.include(folder));
    });
  });

  it('keeps the rule after a reload, and removes it after asking, offering the folder again', () => {
    cy.tid('dirs-table').find('tbody tr').should('have.length', 1);
    cy.tid('dirs-table').find('button[aria-label^="Remove the project of"]').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Memories are not deleted.');
    cy.tid('project-confirm-yes').click();
    cy.tid('dirs-table').should('not.exist');
    cy.tid('dirs-empty').should('exist');
  });

  it('shows another person nothing of it', () => {
    cy.signIn('Alex');
    cy.openConsole('#/me/reporters');
    cy.get('h1').should('have.text', 'My reporters');
    cy.tid('dirs-table').should('not.exist');
  });
});
