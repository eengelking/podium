// SPEC 13.8, the Status tab of a machine's Memories window and the Brain cell of My reporters (#1693, mockup/podium-my-reporters-brain.html): what a reporter last said of its offline copy, its outbox and the status line its session shows,
// whether the machine is Live or Idle, the waiting changes and the folder warnings the Brain cell names, and the warning in Settings > Memories before the brain is turned off while changes wait. The seed reports Ed's ed-mbp with the `brain`
// option `memory`; a report here adds `brainState`. Not reached: the Offline, Expired and Not since restart views (a reporter is Silent after an hour), which the component tests hold. The revoked machine's tab is in
// messaging/my-reporters-revoked.cy.js.
// Order: the tests of the first block run in order on one server and a later one reads what an earlier one left; each block resets the server once, in `before`.
const LINE = 'podium 1.8.0 ● 1 live · brain live';
const NAMES = ['feedback_run-migrations-before-tests', 'project_checkout-retries-are-idempotent', 'reference_staging-database-reset'];

const readAccess = () => cy.request('/api/fleet/respond/brain/access').its('body');
/** Sets one of the switches of Ed's ed-mbp, as its owner. */
const put = (body) =>
  readAccess().then(({ reporters }) => {
    const { key } = reporters.find((r) => r.machine === 'ed-mbp');
    cy.task('respond:as', { as: 'Ed', method: 'PUT', path: `/brain/access/${encodeURIComponent(key)}`, body }).its('status').should('eq', 200);
  });
/** The next report of a session on ed-mbp, saying this of its brain. */
const report = (over = {}) => cy.reportAgain('invoice', { brain: 'memory', brainState: { line: LINE, copy: { at: Date.now(), memories: 12 }, waiting: 0, outbox: [], ...over } });
const waiting = () => {
  const at = Date.now();
  return { waiting: 3, outbox: [{ name: NAMES[0], kind: 'create', at }, { name: NAMES[1], kind: 'save', at }, { name: NAMES[2], kind: 'request', at, project: 'podium' }] };
};
const reporters = () => {
  cy.openConsole('#/me/reporters');
  cy.get('h1').should('have.text', 'My reporters');
};
const row = () => cy.contains('table.ptab tr', 'ed-mbp');
const dialog = () => cy.contains('[role=dialog]', 'Memories on ed-mbp');
const tab = (name) => dialog().contains('[role=tab]', name);
const openStatus = () => {
  row().find('[data-testid=brain-open]').click();
  tab('Status').click();
};
const value = (term) => cy.contains('#brain-panel dt', new RegExp(`^${term}$`)).next('dd');

describe('brain: the Status tab and the Brain cell show what a reporter last said', () => {
  before(() => {
    cy.resetServer();
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    put({ mode: 'memory' });
  });
  beforeEach(() => cy.signIn('Ed'));

  it('shows a live machine: the connection, the offline copy, an empty outbox and the status line the session shows', () => {
    report();
    reporters();
    row().find('[data-testid=brain-cell] button.mm-word').should('have.text', 'Memory').click();
    cy.get('[role=dialog][aria-label="Brain on ed-mbp"]').should('be.visible').and('contain.text', 'Memory mode, read only').and('contain.text', 'Live').and('contain.text', 'Nothing needs you.');
    cy.get('body').type('{esc}');
    openStatus();
    value('Connection').should('contain.text', 'Live').and('contain.text', 'Last report ');
    value('Offline copy').should('contain.text', 'Kept on this machine, refreshed ').and('contain.text', 'Used only if Podium cannot be reached. It expires after 3 days without contact.');
    cy.get('#brain-panel').should('contain.text', 'Outbox: nothing waits to be sent.');
    cy.contains('#brain-panel h3', "The session's status line").should('have.text', "The session's status line").next('p.code').should('have.text', LINE);
    tab('Status').should('have.text', 'Status');
  });

  it('lists the changes waiting in the outbox in the open window, with their kind, time and project, and counts them on the tab', () => {
    report();
    reporters();
    openStatus();
    cy.get('#brain-panel').should('contain.text', 'Outbox: nothing waits to be sent.');
    // The next report reaches the open window from the stream.
    report(waiting());
    cy.contains('#brain-panel h3', 'Outbox: 3 waiting to be sent').should('exist');
    cy.get('#brain-panel li').should('have.length', 3).each(($li) => expect($li.text()).to.contain('Waiting'));
    cy.contains('#brain-panel li', NAMES[0]).should('contain.text', 'A new memory. Saved ');
    cy.contains('#brain-panel li', NAMES[1]).should('contain.text', 'A change to your memory. Saved ');
    cy.contains('#brain-panel li', NAMES[2]).should('contain.text', 'A change request in podium. Saved ');
    cy.get('#brain-panel').should('contain.text', 'As this machine last reported it.').and('contain.text', 'Votes, flags and checked marks are not queued.');
    tab('Status').find('.ct').should('have.text', '3');
  });

  it('names what waits in the Brain cell, whose button opens the Status tab', () => {
    report(waiting());
    reporters();
    row().find('[data-testid=brain-cell] button.mm-word').click();
    cy.get('[role=dialog][aria-label="Brain on ed-mbp"]').should('contain.text', '3 waiting to be sent').contains('button', 'See what is waiting').click();
    dialog().find('[role=tab][aria-selected=true]').should('contain.text', 'Status');
    cy.contains('#brain-panel li', NAMES[0]).should('exist');
  });

  it('keeps the names to their owner: another person\'s read of the brain holds none of them', () => {
    report(waiting());
    readAccess().should((body) => expect(JSON.stringify(body)).to.contain(NAMES[0]));
    cy.signIn('Alex');
    readAccess().should((body) => {
      expect(body.reporters.map((r) => r.machine)).to.deep.eq(['alex-laptop']);
      expect(JSON.stringify(body)).not.to.contain(NAMES[0]);
    });
  });

  it('has no sideways scroll and no accessibility violations at 1440 px and at 400 px', () => {
    for (const w of [1440, 400]) {
      cy.atWidth(w);
      report(waiting());
      reporters();
      openStatus();
      cy.get('#brain-panel li').should('have.length', 3);
      cy.document().should((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${w}`).to.be.at.most(w));
      cy.checkA11y();
      // The next width visits the same address, so the window is closed first.
      dialog().contains('button', 'Close').click();
      cy.get('.modal').should('not.exist');
    }
  });

  it('asks before the brain is turned off in Settings > Memories while changes wait, and names how many', () => {
    report(waiting());
    cy.openConsole('#/me/memories/settings/memories');
    cy.get('[data-testid=settings-machines]').contains('tbody tr', 'ed-mbp').find('[role=group][aria-label="Brain on ed-mbp"]').contains('button', /^Off$/).click();
    cy.get('[role=dialog]').should('contain.text', 'Turn the brain off on ed-mbp?').and('contain.text', '3 saved changes still wait in its outbox. They are not sent.').contains('button', 'Cancel').click();
    cy.get('[role=dialog]').should('not.exist');
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ on: true, mode: 'memory' }));
  });

  it('names a memory folder that needs a project in the Brain cell, whose button opens Folders at that row', () => {
    report();
    put({ mode: 'sync' });
    put({ access: 'readwrite' });
    put({ syncDirection: 'pull' });
    // The session has no project, so the plan is refused, and the folder is listed all the same.
    cy.asReporter('POST', '/api/fleet/sessions/e2e-s-invoice/brain/sync/plan', { harness: 'claude-code', folderId: 'e2e-f-1', lastChange: null, includeGlobal: false, folder: { exists: true, readable: true, managedFiles: 0, label: 'The invoice memory folder' }, entries: [], files: [], released: [] })
      .its('status').should('eq', 422);
    reporters();
    row().find('[data-testid=brain-cell] button.mm-word').should('have.text', 'Sync').click();
    cy.get('[role=dialog][aria-label="Brain on ed-mbp"]').should('contain.text', '1 folder has no project').contains('button', 'Name its project in Folders').click();
    dialog().find('[role=tab][aria-selected=true]').should('contain.text', 'Folders');
    cy.contains('#brain-panel tbody tr', 'The invoice memory folder').should(($tr) => expect($tr[0].contains($tr[0].ownerDocument.activeElement), 'the row has the focus').to.eq(true));
  });

  it('drops what was last reported once the machine says its brain option is off', () => {
    report(waiting());
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp').status).to.include({ waiting: 3 }));
    cy.reportAgain('invoice', { brain: 'off' });
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ option: 'off', status: null, outbox: 0 }));
    // Allowed again, and nothing old comes back with it.
    cy.reportAgain('invoice', { brain: 'memory' });
    reporters();
    openStatus();
    cy.get('#brain-panel').should('contain.text', 'The connection, the offline copy and what waits to be sent are shown here once sessions use the brain.').and('not.contain.text', NAMES[0]);
  });
});

// A machine the reporters table calls Idle reads Idle here, with no warning (the maintainer, 2026-12-22). A real server calls a reporter idle after 2 minutes; this one is started with 20 seconds, as admin/reporters-idle.cy.js does.
describe('brain: the Status tab of an idle machine', () => {
  const REPORTING_MS = 20000;
  before(() => {
    cy.resetServer({ env: ['PODIUM_TEST_TIMINGS=1', `PODIUM_TEST_REPORTING_MS=${REPORTING_MS}`] });
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    put({ mode: 'memory' });
  });

  it('says Idle, with the offline copy kept and no warning, once the reporting time passes without a report', () => {
    cy.signIn('Ed');
    report();
    reporters();
    openStatus();
    // The open window asks again every 10 seconds, so Idle shows without a reload.
    value('Connection').contains('.badge', 'Idle', { timeout: REPORTING_MS + 10000 + 30000 }).should('exist');
    value('Offline copy').should('contain.text', 'Used only if Podium cannot be reached.');
    cy.get('#brain-panel').should('contain.text', 'Outbox: nothing was waiting at the last report.').and('not.contain.text', 'Not heard from since');
    cy.contains('#brain-panel h3', "The session's status line").should('contain.text', 'at the last report');
  });
});
