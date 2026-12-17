// SPEC 8.1 Wall notices (#114, #1506, #1547, #1657): in the lower-right corner with a severity word, an X, its own buttons, a confirmation that points to Admin > Settings and
// survives following it; the X hides the notice for this person in this browser and "Turn off" turns it off for everyone; a wall notice shows on every page, not only the wall;
// errors are never notices. The popup, the pager and the list are shell/notifications.cy.js. Not asserted here: Update available (its notice needs the GitHub release check,
// an outside host the suite never reaches; frontend/src/fleet/wall.test.tsx covers its X, "Skip <version>" and Release notes).
// Order: the tests below run in order on one server, and a later one reads what an earlier one left (named where it matters); the file resets the server once, in `before`.
describe('wall: notices', () => {
  before(() => cy.resetServer({ env: ['DETACHED_HIDE_AFTER_MS=1500'] }));

  it('shows the background-sessions notice in the lower-right corner once a detached session is set aside, and can show them', () => {
    cy.openConsole('#/');
    cy.reportAgain('api', { attached: false });
    cy.get('.corner .cnote', { timeout: 20000 }).should('contain.text', '1 background session hidden').and('contain.text', 'nobody is attached').and('contain.text', 'Info').and('have.attr', 'data-severity', 'info');
    cy.get('.corner').should('have.css', 'position', 'fixed');
    // One notice: its X is on the card, the buttons that change something are in it, and there is no bar to page and no Hide (#1657).
    cy.get('.corner .cnote').find('button.x').should('have.attr', 'aria-label', 'Close notice: Background sessions');
    cy.get('.corner .cnote').contains('button', 'Turn off').should('exist');
    cy.tid('notice-pager').should('not.exist');
    cy.contains('.corner button', /^Hide$/).should('not.exist');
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

  it('closes the notice with its X for this person only, in this browser, and leaves the Admin setting on', () => {
    cy.openConsole('#/');
    cy.get('button[aria-label="Close notice: Background sessions"]', { timeout: 20000 }).click();
    cy.noticeBell().should('have.text', 'No notices');
    cy.get('.corner').should('not.exist');
    cy.reload();
    cy.cards().should('have.length', 11);
    cy.get('.corner').should('not.exist');
    cy.noticeBell().should('have.text', 'No notices');
    // Nothing was sent to the server: the setting is still on for everyone.
    cy.openAdmin('Settings');
    cy.settingSwitch('notice-background-sessions').should('have.attr', 'aria-checked', 'true');
    // Another browser (no local dismissal) is shown it again.
    cy.window().then((win) => win.localStorage.removeItem('podium.sessionreads.dismissed'));
    cy.openConsole('#/');
    cy.noticeBell({ timeout: 20000 }).should('contain.text', '1 notice');
  });

  it('turns the notice off for everyone with its Turn off button, confirms it, and points to Admin > Settings', () => {
    cy.openConsole('#/');
    cy.get('.corner .cnote', { timeout: 20000 }).contains('button', 'Turn off').click();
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
