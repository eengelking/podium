// SPEC 13.8, Settings > Memories of My memories (#1689, mockup/podium-align-my-memories.html sections 28 and 29): the person's machines with their Brain, Mode and folder-sync switches, what raising one asks first, what turning
// the brain off resets, the memory folders of a machine that syncs, and that the switches are the ones of the My reporters Memories window. The seed reports Alex's alex-laptop with the `brain` option `sync` and Ed's ed-mbp with
// `memory`. A folder shows once the machine plans a sync for it, which `asReporter` makes. Not reached here: the warning that changes wait in a machine's outbox (the reporter sends no count until #1693) and the OpenCode
// note (no seeded machine runs OpenCode alone); the component tests hold them.
// Order: the tests run in order on one server and a later one reads what an earlier one left; the file resets it once, in `before`.
import { seeded } from '../../../support/commands';

describe('My memories: Settings > Memories', () => {
  const H = { 'X-Podium-Respond': '1' };
  const brain = '/api/fleet/respond/brain';
  const PAGE = '#/me/memories/settings/memories';
  let sid;

  const readAccess = () => cy.request(`${brain}/access`).its('body.reporters');
  const server = (machine, want) => readAccess().should((rs) => expect(rs.find((r) => r.machine === machine)).to.include(want));
  const page = (who = 'Alex') => {
    cy.signIn(who);
    cy.openConsole(PAGE);
    cy.get('h1').should('have.text', 'Memories');
  };
  const row = (machine) => cy.get('[data-testid=settings-machines]').contains('tbody tr', machine);
  const seg = (machine, label) => row(machine).find(`[role=group][aria-label="${label}"]`);
  const brainOf = (m) => seg(m, `Brain on ${m}`);
  const modeOf = (m) => seg(m, `Mode on ${m}`);
  const syncOf = (m) => seg(m, `Sync its memory folders, on ${m}`);
  const press = (group, name) => group.contains('button', name).click();
  const pressed = (group, name) => group.contains('button', name).should('have.attr', 'aria-pressed', 'true');
  const ask = () => cy.get('[role=dialog]');
  const answer = (name) => ask().contains('button', name).click();
  const plan = (folderId, label, over = {}) =>
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/sync/plan`, { harness: 'claude-code', folderId, lastChange: null, includeGlobal: false, folder: { exists: true, readable: true, managedFiles: 0, label, ...over }, entries: [], files: [], released: [] }, 'Alex');
  const folders = () => cy.request(`${brain}/sync/folders`).its('body.folders');
  const folderRow = (label) => cy.get('[data-testid=settings-folders]').contains('tbody tr', label);

  before(() => {
    cy.resetServer().then((m) => {
      sid = m.sessions.alex;
    });
    cy.setFlags({ brain: true });
  });

  it('lists the person\'s machines with every switch off, says why the others wait, and draws how sync works', () => {
    page();
    cy.get('.apage').should('contain.text', "Which of your machines use the brain, in which mode, and how each machine's memory folders sync with it. These are the same switches as in My reporters: change one here or there.");
    cy.contains('h2', 'The brain is off on all your machines').should('exist');
    cy.get('[data-testid=settings-machines] thead th').should(($th) => expect([...$th].map((t) => t.textContent)).to.deep.eq(['Machine', 'Brain', 'Mode', 'Sync its memory folders', 'Last synced']));
    cy.get('[data-testid=settings-machines] tbody tr').should('have.length', 1);
    brainOf('alex-laptop').find('button').should(($b) => expect([...$b].map((b) => b.textContent)).to.deep.eq(['Off', 'Read', 'Read and write']));
    pressed(brainOf('alex-laptop'), /^Off$/);
    modeOf('alex-laptop').find('[aria-pressed=true]').should('not.exist');
    pressed(syncOf('alex-laptop'), 'Off');
    modeOf('alex-laptop').find('button').should('be.disabled');
    syncOf('alex-laptop').find('button').should('be.disabled');
    row('alex-laptop').should('contain.text', 'Turn Brain on first.').and('contain.text', 'Not syncing');
    cy.get('.apage').should('contain.text', "Memory mode: the brain is the harness's memory.");
    // No machine syncs, so there is no folders section.
    cy.contains('h2', 'Memory folders').should('not.exist');
    cy.contains('h2', 'When syncing happens').should('exist');
    cy.get('.apage').should('contain.text', 'When a session starts').and('contain.text', 'Never on its own');
    cy.contains('h2', 'Safety limits').should('exist');
    cy.get('.apage').should('contain.text', 'A sync that would go past one stops and asks you in Paused syncs.').and('contain.text', 'Always a dry run you check in Import').and('not.contain.text', 'Set by your Admin');
  });

  it('refuses a folder sync for a machine whose brain is off', () => {
    cy.signIn('Alex');
    readAccess().then((rs) => {
      const key = rs.find((r) => r.machine === 'alex-laptop').key;
      cy.request({ method: 'PUT', url: `${brain}/access/${encodeURIComponent(key)}`, headers: H, body: { syncDirection: 'both' }, failOnStatusCode: false }).its('status').should('eq', 400);
    });
    server('alex-laptop', { syncDirection: 'off', on: false });
  });

  it('asks before access is raised, keeps Cancel from changing anything, and lowers it without asking', () => {
    page();
    press(brainOf('alex-laptop'), /^Read$/);
    ask().should('contain.text', 'Let agents on alex-laptop read memories?').and('contain.text', 'They cannot save new ones.');
    answer('Cancel');
    ask().should('not.exist');
    brainOf('alex-laptop').contains('button', /^Read$/).should('have.focus');
    server('alex-laptop', { on: false });
    press(brainOf('alex-laptop'), /^Read$/);
    answer('Turn it on');
    pressed(brainOf('alex-laptop'), /^Read$/);
    server('alex-laptop', { on: true, access: 'read' });
    cy.contains('h2', 'The brain is off on all your machines').should('not.exist');
    // The machine allows only Sync.
    modeOf('alex-laptop').contains('button', 'Memory').should('be.disabled');
    row('alex-laptop').should('contain.text', 'Memory is not allowed there.');
    press(brainOf('alex-laptop'), 'Read and write');
    ask().should('contain.text', 'Let agents on alex-laptop read and write memories?').and('contain.text', 'A change to a project memory is a request that a maintainer decides.');
    answer('Turn it on');
    server('alex-laptop', { access: 'readwrite' });
    press(brainOf('alex-laptop'), /^Read$/);
    server('alex-laptop', { access: 'read' });
    cy.get('[role=dialog]').should('not.exist');
    press(brainOf('alex-laptop'), 'Read and write');
    answer('Turn it on');
    server('alex-laptop', { access: 'readwrite' });
  });

  it('asks before a folder sync starts, then lists the memory folders of the machine', () => {
    page();
    press(syncOf('alex-laptop'), 'Both ways');
    ask().should('contain.text', "Sync alex-laptop's memory folders both ways?").and('contain.text', 'a sync that would delete a lot stops in Paused syncs');
    answer('Cancel');
    server('alex-laptop', { syncDirection: 'off' });
    press(syncOf('alex-laptop'), 'Both ways');
    answer('Turn it on');
    pressed(syncOf('alex-laptop'), 'Both ways');
    server('alex-laptop', { syncDirection: 'both' });
    row('alex-laptop').should('contain.text', 'never').and('not.contain.text', 'Not syncing');
    cy.contains('h2', 'Memory folders').should('exist');
    cy.contains('b', 'No folders yet').should('exist');
  });

  it('sets what a folder takes, and re-links a folder that moved', () => {
    // Alex's session has no project, so the plan is refused, and the folder is listed all the same, waiting for a project.
    plan('e2e-f-1', 'The alex memory folder').its('status').should('eq', 422);
    page();
    cy.get('[data-testid=settings-folders] thead th').should(($th) => expect([...$th].map((t) => t.textContent)).to.deep.eq(['Folder', 'Project', 'Include Global', 'Write to it', 'State']));
    folderRow('The alex memory folder').should('contain.text', 'on alex-laptop').and('contain.text', 'No project');
    folderRow('The alex memory folder').find('[role=switch]').should('have.attr', 'aria-checked', 'false').click();
    folderRow('The alex memory folder').find('[role=switch]').should('have.attr', 'aria-checked', 'true');
    press(folderRow('The alex memory folder').find('[role=group][aria-label="What to write to this folder"]'), 'Pinned only');
    folders().should((fs) => expect(fs.find((f) => f.folderId === 'e2e-f-1')).to.include({ includeGlobal: true, pinnedOnly: true }));
    // The machine works in a new place and says the old one is gone. A sync plan tells no open console, so the page is opened again.
    plan('e2e-f-2', 'The alex-new memory folder', { missing: ['e2e-f-1'] }).its('status').should('eq', 422);
    cy.reload();
    folderRow('The alex memory folder').should('contain.text', 'Not found where it was');
    folderRow('The alex memory folder').find('[role=switch]').should('be.disabled');
    folderRow('The alex memory folder').contains('button', 'Re-link…').click();
    ask().should('contain.text', 'Re-link a folder that moved').and('contain.text', 'On alex-laptop').and('contain.text', 'it deletes nothing and waits');
    answer('Cancel');
    ask().should('not.exist');
    folderRow('The alex memory folder').contains('button', 'Re-link…').click();
    // The only other folder of the machine is already chosen.
    cy.get('#set-rl').should('have.value', 'The alex-new memory folder (0 memory files)');
    ask().contains('button', /^Re-link$/).click();
    cy.openNotices().contains('.cnote', 'Folder re-linked').should('exist');
    cy.closeNotices();
    cy.get('[data-testid=settings-folders]').should('not.contain.text', 'The alex memory folder');
    folders().should((fs) => expect(fs.map((f) => f.folderId)).to.deep.eq(['e2e-f-2']));
  });

  it('holds the same switches as the My reporters window, a change in either place showing in the other', () => {
    cy.signIn('Alex');
    cy.openConsole('#/me/reporters');
    cy.contains('table.ptab tr', 'alex-laptop').find('[data-testid=brain-open]').click();
    cy.get('[role=dialog] [role=group][aria-label="Sync its memory folders, on alex-laptop"]').contains('button', 'Both ways').should('have.attr', 'aria-pressed', 'true');
    cy.get('[role=dialog] [role=group][aria-label="Brain on alex-laptop"]').contains('button', 'Read and write').should('have.attr', 'aria-pressed', 'true');
    page();
    pressed(syncOf('alex-laptop'), 'Both ways');
    // A change made elsewhere reaches the open page from the stream.
    readAccess().then((rs) => {
      const key = rs.find((r) => r.machine === 'alex-laptop').key;
      cy.task('console:call', { name: 'Alex', token: seeded().people.Alex.token, method: 'PUT', path: `/brain/access/${encodeURIComponent(key)}`, body: { syncDirection: 'pull' } }, { log: false }).its('status').should('eq', 200);
    });
    pressed(syncOf('alex-laptop'), 'Pull');
  });

  it('puts Mode back to Sync and folder sync to Off when the brain is turned off, with no question while nothing waits', () => {
    page();
    press(brainOf('alex-laptop'), /^Off$/);
    cy.get('[role=dialog]').should('not.exist');
    server('alex-laptop', { on: false, mode: 'sync', syncDirection: 'off' });
    pressed(syncOf('alex-laptop'), 'Off');
    cy.contains('h2', 'Memory folders').should('not.exist');
    press(brainOf('alex-laptop'), /^Read$/);
    answer('Turn it on');
    server('alex-laptop', { on: true, mode: 'sync', syncDirection: 'off' });
    pressed(syncOf('alex-laptop'), 'Off');
  });

  it('asks before Memory mode and before leaving it, and turning the brain off puts Memory back to Sync', () => {
    page('Ed');
    row('ci-runner-01').should('contain.text', 'This machine has not said what it allows yet.');
    press(brainOf('ed-mbp'), /^Read$/);
    answer('Turn it on');
    press(modeOf('ed-mbp'), 'Memory');
    ask().should('contain.text', 'Use the brain as the memory on ed-mbp?').and('contain.text', 'search text is stored for you for 30 days');
    answer('Cancel');
    server('ed-mbp', { mode: 'sync' });
    press(modeOf('ed-mbp'), 'Memory');
    answer('Turn it on');
    server('ed-mbp', { mode: 'memory' });
    syncOf('ed-mbp').find('button').should('be.disabled');
    row('ed-mbp').should('contain.text', 'Memory mode does not sync.');
    press(modeOf('ed-mbp'), 'Sync');
    ask().should('contain.text', 'Use Sync on ed-mbp instead of Memory?');
    answer('Cancel');
    server('ed-mbp', { mode: 'memory' });
    press(brainOf('ed-mbp'), /^Off$/);
    cy.get('[role=dialog]').should('not.exist');
    server('ed-mbp', { on: false, mode: 'sync', syncDirection: 'off' });
    modeOf('ed-mbp').find('[aria-pressed=true]').should('not.exist');
    // On again starts from Sync.
    press(brainOf('ed-mbp'), /^Read$/);
    answer('Turn it on');
    pressed(modeOf('ed-mbp'), 'Sync');
  });

  it('has no sideways scroll and no accessibility violations at 1440 px and at 400 px', () => {
    for (const w of [1440, 400]) {
      cy.atWidth(w);
      page();
      cy.get('[data-testid=settings-machines] tbody tr').should('have.length', 1);
      cy.document().should((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${w}`).to.be.at.most(w));
      cy.checkA11y();
    }
  });

  it('stays readable with every switch locked while the Admin has the brain off', () => {
    cy.setFlags({ brain: false });
    page();
    cy.get('.apage').should('contain.text', 'Your Admin has not turned the brain on for this server.');
    brainOf('alex-laptop').find('button').should('be.disabled');
    modeOf('alex-laptop').find('button').should('be.disabled');
    syncOf('alex-laptop').find('button').should('be.disabled');
    row('alex-laptop').should('contain.text', 'Waiting for your Admin.');
    cy.setFlags({ brain: true });
    row('alex-laptop').should('not.contain.text', 'Waiting for your Admin.');
  });
});
