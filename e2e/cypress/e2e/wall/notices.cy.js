// SPEC 8.1 Wall notices (#114, #1506, #1547): in the lower-right corner with a severity word, an X, a confirmation that points to Admin > Settings and survives following it;
// a wall notice shows on every page, not only the wall; errors are never notices. The popup, the pager and the list are shell/notifications.cy.js.
// Order: the tests below run in order on one server, and a later one reads what an earlier one left (named where it matters); the file resets the server once, in `before`.
describe('wall: notices', () => {
  before(() => cy.resetServer({ env: ['DETACHED_HIDE_AFTER_MS=1500'] }));

  it('shows the background-sessions notice in the lower-right corner once a detached session is set aside, and can show them', () => {
    cy.openConsole('#/');
    cy.reportAgain('api', { attached: false });
    cy.get('.corner .cnote', { timeout: 20000 }).should('contain.text', '1 background session hidden').and('contain.text', 'nobody is attached').and('contain.text', 'Info').and('have.attr', 'data-severity', 'info');
    cy.get('.corner').should('have.css', 'position', 'fixed');
    cy.card('api').should('not.exist');
    cy.contains('.corner button', 'Show them').click();
    cy.get('.corner .cnote').should('contain.text', '1 background session shown');
    cy.card('api').should('contain.text', 'nobody attached');
    cy.contains('.corner button', 'Hide them').click();
    cy.card('api').should('not.exist');
  });

  it('shows the wall notice away from the wall, on History and on Admin, in the popup and in the list', () => {
    for (const hash of ['#/history', '#/admin']) {
      cy.visit(`/${hash}`);
      cy.noticeBell({ timeout: 20000 }).should('contain.text', '1 notice').and('contain.text', '1 info');
      cy.get('.corner .cnote').should('contain.text', '1 background session hidden');
      cy.openNotices().find('.cnote').should('have.length', 1).and('contain.text', '1 background session hidden');
      cy.closeNotices();
    }
  });

  it('closes a notice with its X for everyone, confirms it, and points to Admin > Settings', () => {
    cy.openConsole('#/');
    cy.get('button[aria-label="Close notice: Background sessions"]', { timeout: 20000 }).click();
    cy.noticeBell().should('contain.text', '1 notice');
    cy.get('.corner .cnote').should('have.length', 1).and('contain.text', 'Notice turned off').and('contain.text', 'will not show again');
    // Following its link goes to Admin, and the confirmation is still there (#1547).
    cy.get('.corner .cnote').contains('a', 'Open Admin > Settings').should('have.attr', 'href', '#/admin/settings').click();
    cy.location('hash').should('eq', '#/admin/settings');
    cy.get('main[aria-label=Admin]').should('exist');
    cy.get('.corner .cnote').should('contain.text', 'Notice turned off').find('button[aria-label="Close this message"]').click();
    cy.get('.corner').should('not.exist');
    cy.noticeBell().should('have.text', 'No notices');
    // It stays off after a reload, because the Admin setting changed for everyone.
    cy.openConsole('#/');
    cy.reload();
    cy.cards().should('have.length', 11);
    cy.get('.corner').should('not.exist');
  });

  it('never shows an error as a notice: a lost connection is a red alert at the top', () => {
    cy.openConsole('#/');
    cy.task('server:pause', null, { timeout: 60000 });
    cy.get('[role=alert]', { timeout: 20000 }).should('contain.text', 'Lost the connection to the Podium server.');
    cy.get('.corner .cnote').should('not.exist');
    cy.task('server:resume', null, { timeout: 60000 });
    cy.get('[role=alert]', { timeout: 30000 }).should('not.exist');
  });
});
