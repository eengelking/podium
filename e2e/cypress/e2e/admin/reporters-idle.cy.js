// SPEC 8.1 Reporters page: a reporter that stops reporting moves from Reporting to Idle with no reload. The seed reports once and stops. A real server calls a
// reporter idle after 2 minutes; this one is started with 20 seconds (PODIUM_TEST_REPORTING_MS, #1623, DECISIONS 50), which the storage binds on every database.
// The page asks again every 10 seconds, so Idle shows 20 to 30 seconds after the seed, waited for with a retrying assertion (no fixed sleep). The 20 seconds leave the
// first look at the list, a few seconds after the seed, room on a runner several times slower. Silent (over an hour) is out of reach and is a stated gap in docs/e2e/COVERAGE.md.
const REPORTING_MS = 20000;

describe('admin: reporters going idle', () => {
  before(() => cy.resetServer({ env: ['PODIUM_TEST_TIMINGS=1', `PODIUM_TEST_REPORTING_MS=${REPORTING_MS}`] }));

  it('moves every reporter from Reporting to Idle once the reporting time passes without a report', () => {
    cy.openAdmin('Reporters');
    const counts = () => cy.get('[role=group][aria-label="Filter by state"]');
    // A button's count is `–` until the list loads, so the count is matched inside should(), which retries, and never read once with then() (#1070, #1137).
    const count = (name, want) => counts().contains('button', name).should(($b) => expect($b.text().trim(), `${name} count`).to.match(new RegExp(`(^|\\D)${want}\\s*$`)));
    count('Reporting', 4);
    count('Idle', 0);
    // The timeout is on the query that finds the button by its text: the threshold, the page's 10-second refresh, and a margin.
    counts().contains('button', /^Idle\s*4$/, { timeout: REPORTING_MS + 10000 + 30000 });
    count('Reporting', 0);
    counts().contains('button', 'Idle').click();
    cy.get('table tbody tr').should('have.length', 4);
    cy.contains('table tbody tr', 'ed-mbp').should('contain.text', 'Idle');
  });
});
