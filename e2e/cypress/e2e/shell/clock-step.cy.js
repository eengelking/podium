// A wait lasts as long as it says, whatever the wall clock does (#1580). On a Mac the containers run in a virtual machine whose clock stops while the Mac sleeps and is
// then set forward in one step, by as long as it slept. Cypress measures a wait with `Date`, so a step of 15 seconds used up a 15 second wait at once, in every shard at
// the same moment. support/e2e.js gives Cypress a clock that counts elapsed time instead.
const later = (ms) => new Promise((done) => { setTimeout(done, ms); });
// The browser's clock cannot be set from here, so the runner's `Date.now` is moved, which is what the step did to a wait that had already started.
const runner = window.top;
const { now } = runner.Date;
const HOUR = 3600000;

describe('a clock that is set forward in the middle of a wait', () => {
  before(() => cy.resetServer());
  afterEach(() => { runner.Date.now = now; });

  it('does not use the wait up: the console still has its time to connect', () => {
    // Both ways the page can become live are held while the clock jumps, so the wait for the connection pill is running when it does.
    cy.intercept('GET', '**/api/fleet/stream', () => later(2000));
    cy.intercept('GET', '**/api/fleet/state', async () => {
      await later(1000);
      runner.Date.now = () => now() + HOUR;
      await later(1000);
    }).as('state');
    cy.openConsole('#/');
    cy.wait('@state');
  });
});
