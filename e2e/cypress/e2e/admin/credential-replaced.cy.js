// SPEC 13.13, replaced credentials (#1434, mockup/podium-memory-notices.html view 5): Rotate token and Reissue config show the new credential to the Admin, so each leaves a notice the person sees on My reporters,
// the first sign-in with the new token is marked, and the person's Credential history keeps every line, which nothing on the page can remove. A line's X hides it in this browser only.
// Order: the tests run in order on one server; the file resets it once, in `before`.
describe('replaced credentials are told to the person and kept in their history', () => {
  const ADMIN = { 'X-Podium-Admin': '1' };
  let sam;

  before(() => {
    cy.resetServer();
    cy.addPerson('Sam').then((p) => {
      sam = p;
      // The id of the person just made, from the Admin's list.
      cy.request({ url: '/api/admin/people?pageSize=100', headers: ADMIN }).its('body.rows').then((rows) => {
        sam.id = rows.find((r) => r.name === 'Sam').id;
      });
    });
  });

  // The Admin's own cookie is set beside the person's (a request, not a saved session), so the open page keeps its sign-in.
  const adminPost = (path) =>
    cy.env(['ADMIN_SECRET']).then(({ ADMIN_SECRET }) => {
      cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: 'Admin', token: ADMIN_SECRET }, log: false });
      return cy.request({ method: 'POST', url: `/api/admin/people/${sam.id}/${path}`, headers: ADMIN });
    });
  const reporters = () => {
    cy.signInAs(sam);
    cy.openConsole('#/me/reporters');
    cy.get('h1').should('have.text', 'My reporters');
  };

  it('tells the person that an Admin rotated their token, marks the first sign-in with the new one and keeps it in the history', () => {
    adminPost('rotate').then((res) => {
      sam.token = res.body.token;
    });
    cy.then(() => cy.signInAs(sam));
    cy.openConsole('#/me/reporters');
    cy.get('.corner .cnote').should('have.length.at.least', 2);
    // The notices are in the lower-right corner (#1506): the replacement is a warning and the first use an ordinary notice, so the warning comes first.
    cy.get('.corner').should('have.attr', 'aria-label', 'Notices');
    cy.contains('.corner .cnote', 'First sign-in with the new token.').should('have.attr', 'data-severity', 'info').and('contain.text', 'Info');
    cy.contains('.corner .cnote', 'Admin rotated your console token and was shown it.').should('have.attr', 'data-severity', 'warn').and('contain.text', 'Warning').and('contain.text', 'This stays in your credential history.');
    cy.contains('.corner .cnote', 'Admin rotated your console token and was shown it.').invoke('text').should('match', /[A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d\d (AM|PM)\./);
    cy.get('table[aria-label="Credential history"] tbody tr').should('have.length', 1).first().should('contain.text', 'Console token rotated').and('contain.text', 'First sign-in').invoke('text').should('match', /[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d\d (AM|PM)/);
  });

  it('hides a notice in this browser only: the X removes the line and the history keeps the record, after a reload too', () => {
    reporters();
    cy.get('.corner .cnote').its('length').then((n) => {
      cy.contains('.corner .cnote', 'rotated your console token').find('button.x').click();
      cy.get('.corner .cnote').should('have.length', n - 1);
    });
    cy.reload();
    cy.get('table[aria-label="Credential history"]').should('contain.text', 'Console token rotated');
    cy.get('.corner .cnote').should('not.contain.text', 'rotated your console token');
  });

  it('has nothing on the history that changes or removes a line, and the server has no route for it', () => {
    reporters();
    cy.get('table[aria-label="Credential history"] button').should('not.exist');
    cy.contains('Nothing can remove these lines.').should('exist');
    for (const method of ['DELETE', 'PUT', 'PATCH', 'POST']) {
      cy.request({ method, url: '/api/fleet/respond/credentials', headers: { 'X-Podium-Respond': '1' }, failOnStatusCode: false }).its('status').should('be.oneOf', [404, 405]);
    }
  });

  it('shows a new replacement on the open page without a reload, and a reissued config as a second line of the history', () => {
    reporters();
    cy.get('table[aria-label="Credential history"] tbody tr').should('have.length', 1);
    adminPost('certificate/reissue');
    cy.get('table[aria-label="Credential history"] tbody tr', { timeout: 20000 }).should('have.length', 2).first().should('contain.text', 'Reporter config reissued').and('contain.text', 'Not used yet');
    cy.get('.corner .cnote').first().should('contain.text', 'Admin reissued your reporter config and was shown it.').and('contain.text', 'Your old certificate stopped working.');
  });

  it('tells nobody else: another person has an empty history and no notice', () => {
    cy.signIn('Ed');
    cy.openConsole('#/me/reporters');
    cy.contains('No credential of yours has been replaced.').should('exist');
    cy.get('.corner .cnote').should('not.exist');
  });
});
