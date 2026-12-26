// SPEC 13.1 and 13.8, the brain's switches (#1395, mockup/podium-my-reporters-brain.html): the Admin's Brain flag in Admin > Settings, off by default; the Brain column with its note, the page notes and the Memories window with its
// six tabs on My reporters; a session does the lowest of the Admin's flag, its machine's `brain` option and the person's mode; the mode is kept while the brain is off; the owner alone sets it. The seed reports Ed's ed-mbp with
// the option `memory` and Alex's alex-laptop with `sync`; Ed's other machines have said nothing about it.
// Order: the tests run in order on one server and a later one reads what an earlier one left; the file resets the server once, in `before`, and puts the flag back off after each test.
describe('brain: the switches that turn it on', () => {
  before(() => cy.resetServer());
  afterEach(() => cy.setFlags({ brain: false }));

  const readAccess = () => cy.request('/api/fleet/respond/brain/access').its('body');
  const row = (machine) => cy.contains('table.ptab tr', machine);
  const openMemories = (machine) => {
    // The page's notes push the table down when the brain's read lands, so the button is pressed only once the row has its Brain word, which comes with that read (#1617).
    row(machine).find('[data-testid=brain-cell]').should('exist');
    row(machine).find('[data-testid=brain-open]').click();
    return cy.get('[role=dialog]').should('contain.text', `Memories on ${machine}`);
  };
  const group = (label) => cy.get(`[role=dialog] [role=group][aria-label="${label}"]`);
  const reporters = () => {
    cy.intercept('PUT', '**/brain/access/*').as('save');
    cy.openConsole('#/me/reporters');
    cy.get('h1').should('have.text', 'My reporters');
  };
  // The page shows a choice before the server has it, and readAccess() asks once (`should` retries on the one answer), so each choice waits until its save is answered (#1617).
  const choose = (label, word) => {
    group(label).contains('button', word).click().should('have.attr', 'aria-pressed', 'true');
    cy.wait('@save').its('response.statusCode').should('eq', 200);
  };

  it('has a Brain flag in Admin > Settings, off by default, that turns on and off and is kept by the server', () => {
    cy.openAdmin('Settings');
    cy.contains('.srow', 'Brain').should('contain.text', 'brain').and('contain.text', 'Off by default').and('contain.text', 'Agents can keep and find memories.').and('contain.text', 'A session with no person behind it never has the brain.');
    // The switch asks first (#1403): Cancel changes nothing, and the answer names what happens.
    cy.settingSwitch('feature-brain').should('have.attr', 'aria-checked', 'false').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Turn the brain on?').and('contain.text', 'No agent keeps or finds a memory until its person turns a mode on in My reporters.');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.settingSwitch('feature-brain').should('have.attr', 'aria-checked', 'false');
    cy.request('/api/fleet/state').its('body.features').should((features) => expect(features.brain).to.eq(false));
    cy.settingSwitch('feature-brain').click();
    cy.contains('[role=alertdialog] button', 'Turn on').click();
    cy.settingSwitch('feature-brain').should('have.attr', 'aria-checked', 'true');
    cy.request('/api/fleet/state').its('body.features').should((features) => expect(features.brain).to.eq(true));
    cy.settingSwitch('feature-brain').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Turn the brain off?').and('contain.text', 'Every agent call and every sync stops at once. Stored memories are kept, and you can still read, delete and purge them here.');
    cy.contains('[role=alertdialog] button', 'Turn off').click();
    cy.settingSwitch('feature-brain').should('have.attr', 'aria-checked', 'false');
    cy.request('/api/fleet/state').its('body.features').should((features) => expect(features.brain).to.eq(false));
  });

  it('says on the page, in the Brain column and in the window that the Admin turned the brain off, with the choice kept', () => {
    cy.signIn('Ed');
    reporters();
    cy.tid('brain-admin-off').should('contain.text', 'Your Admin has turned the brain off for this server. No agent can save or find memories, and no folder syncs. Your choices and memories are kept.');
    row('ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Off').and('contain.text', 'Turned off by your Admin');
    openMemories('ed-mbp').should('contain.text', 'Your Admin has turned the brain off. Nothing is deleted, and your choices are kept.');
    ['Off', 'Read', 'Read and write'].forEach((w) => group('Brain on ed-mbp').contains('button', new RegExp(`^${w}$`)).should('be.disabled'));
  });

  it('follows the Admin\'s flag live: the Admin turns it on and the page changes without a reload', () => {
    cy.signIn('Ed');
    reporters();
    cy.tid('brain-admin-off').should('exist');
    cy.setFlags({ brain: true });
    cy.tid('brain-admin-off', { timeout: 20000 }).should('not.exist');
  });

  it('starts every machine off with an introduction, turns the brain on in Sync, and puts the mode back to Sync when it is turned off (#1689)', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    cy.tid('brain-intro').should('contain.text', 'The brain is off on all your machines').and('contain.text', 'Turn it on for one machine with its Memories button.').and('contain.text', 'Its agents can then find memories (Read), or find and save them (Read and write).');
    openMemories('ed-mbp');
    cy.get('[role=dialog] [role=tab]').then(($t) => expect([...$t].map((t) => t.textContent)).to.deep.eq(['Settings', 'Status', 'Folders', 'No git remote', 'Harness memory', 'Maintainer']));
    cy.get('[role=dialog]').should('contain.text', 'Changes save as you make them and take effect at the next session.');
    // Mode waits for Brain, with the reason under it and the mode chosen so far (Sync) shown.
    group('Mode on ed-mbp').find('button').should('be.disabled');
    group('Mode on ed-mbp').contains('button', 'Sync').should('have.attr', 'aria-pressed', 'true');
    cy.get('[role=dialog]').should('contain.text', 'Turn Brain on first.');
    group('Brain on ed-mbp').find('button').then(($b) => expect([...$b].map((b) => b.textContent)).to.deep.eq(['Off', 'Read', 'Read and write']));
    choose('Brain on ed-mbp', /^Read$/);
    cy.get('[role=dialog]').should('contain.text', 'Agents search and open your memories and the project\'s. They cannot save, vote or ask for a change.');
    // In Sync, agents ask with a tool: the words about what Memory mode does (#1430) are not there yet, and the line about what agents see is, as in the mockup (#1682).
    cy.get('[role=dialog]').should('contain.text', 'Agents ask for memories with a tool. The harness keeps its own memory.').and('contain.text', 'Agents see your memories of the project being worked on');
    choose('Mode on ed-mbp', 'Memory');
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ option: 'memory', mode: 'memory', on: true, effective: 'memory' }));
    // In Memory the Mode row says what it does, with the reporter's limits, and the hint says what agents see. ed-mbp's seeded sessions name a harness (Claude Code), and both harnesses do all of it (#1431), so the long words are the true ones.
    cy.get('[role=dialog]')
      .should('contain.text', "The brain is the harness's memory. Names and descriptions load when a session starts, up to about 25 KB. Every prompt is searched and up to 5 matches attached; the search text is kept 30 days, for you only. A dated copy covers outages.")
      .and('contain.text', "Agents see your memories of the project being worked on, your Global memories, and the project's memories if you are a member.");
    // Off puts the mode back to Sync and the folder sync to Off (#1689); On again starts from those. Memory is chosen again for the tests after this one.
    choose('Brain on ed-mbp', 'Off');
    group('Mode on ed-mbp').contains('button', 'Sync').should('have.attr', 'aria-pressed', 'true').and('be.disabled');
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ mode: 'sync', syncDirection: 'off', on: false, effective: 'off' }));
    choose('Brain on ed-mbp', /^Read$/);
    group('Mode on ed-mbp').contains('button', 'Sync').should('have.attr', 'aria-pressed', 'true').and('not.be.disabled');
    choose('Mode on ed-mbp', 'Memory');
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ mode: 'memory', on: true }));
    cy.get('body').type('{esc}');
    cy.get('.modal').should('not.exist');
    row('ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Memory');
    cy.tid('brain-intro').should('not.exist');
  });

  it('chooses Read and write, keeps the choice while the brain is off, and ties canWrite and the Maintainer tab to it', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    const mine = () => readAccess().then((body) => body.reporters.find((r) => r.machine === 'ed-mbp'));
    openMemories('ed-mbp');
    // The test before this one left it on Read, so there is nothing to choose and nothing to save.
    group('Brain on ed-mbp').contains('button', /^Read$/).should('have.attr', 'aria-pressed', 'true');
    mine().should('include', { on: true, access: 'read', canWrite: false });
    cy.get('[role=dialog]').contains('[role=tab]', 'Maintainer').click();
    cy.get('#brain-panel').should('contain.text', 'You are not a maintainer of any project, so there is nothing to allow.');
    cy.get('[role=dialog]').contains('[role=tab]', 'Settings').click();
    choose('Brain on ed-mbp', 'Read and write');
    cy.get('[role=dialog]').should('contain.text', 'Agents search, open and save your memories, vote and flag, and ask maintainers to change project memories.');
    mine().should('include', { on: true, access: 'readwrite', canWrite: true });
    choose('Brain on ed-mbp', /^Off$/);
    mine().should('include', { on: false, access: 'readwrite', canWrite: false });
    choose('Brain on ed-mbp', /^Read$/);
    mine().should('include', { on: true, access: 'read', canWrite: false });
    // The Off above put the mode back to Sync (#1689), and the tests after this one look for Memory.
    group('Mode on ed-mbp').contains('button', 'Sync').should('have.attr', 'aria-pressed', 'true');
    choose('Mode on ed-mbp', 'Memory');
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ mode: 'memory' }));
    cy.get('body').type('{esc}');
  });

  it('says in one sentence, and draws no rows, in each tab that has nothing behind it yet', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    openMemories('ed-mbp');
    const tab = (name) => cy.get('[role=dialog]').contains('[role=tab]', name).click();
    tab('Status');
    cy.get('#brain-panel').should('contain.text', 'The connection, the offline copy and what waits to be sent are shown here once sessions use the brain.');
    tab('Folders');
    cy.get('#brain-panel').should('contain.text', 'Memory mode does not sync folders.');
    tab('No git remote');
    cy.get('#brain-panel').should('contain.text', 'A directory with no git remote has no project, so agents working there get only your Global memories.');
    tab('Harness memory');
    cy.get('#brain-panel').should('contain.text', 'Turn the harness\'s own memory off so there is one memory, not two. You do that on the machine.');
    tab('Maintainer');
    cy.get('#brain-panel').should('contain.text', 'You are not a maintainer of any project, so there is nothing to allow.');
    cy.get('#brain-panel table, #brain-panel li').should('not.exist');
  });

  it('opens a note on a Brain word that needs one, and its button opens the window on the tab it names', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    // ci-runner-01 has not said what its machine allows.
    row('ci-runner-01').find('[data-testid=brain-cell] button.mm-word').should('contain.text', 'Not said').click();
    cy.get('[role=dialog][aria-label="Brain on ci-runner-01"]').should('be.visible').and('contain.text', 'This machine has not said what it allows');
    cy.get('body').type('{esc}');
    cy.get('[role=dialog][aria-label="Brain on ci-runner-01"]').should('not.be.visible');
    row('ci-runner-01').find('[data-testid=brain-cell] button.mm-word').click();
    cy.get('[role=dialog][aria-label="Brain on ci-runner-01"]').contains('button', 'See Settings').click();
    cy.get('[role=dialog]').should('contain.text', 'Memories on ci-runner-01');
    cy.get('[role=dialog] [role=tab][aria-selected=true]').should('have.text', 'Settings');
    cy.get('[role=dialog]').should('contain.text', 'This machine has not said what it allows yet.');
  });

  it('does not offer Memory on a machine that allows only Sync, and says how to change the machine', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Alex');
    reporters();
    cy.get('table').contains('tr', 'alex-laptop').find('[data-testid=brain-open]').click();
    choose('Brain on alex-laptop', /^Read$/);
    group('Mode on alex-laptop').contains('button', 'Memory').should('be.disabled');
    cy.get('[role=dialog]').should('contain.text', 'Memory is not allowed there.');
  });

  it('keeps the mode after a reload, and shows another person only their own reporters', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    row('ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Memory');
    cy.signIn('Alex');
    reporters();
    cy.get('[data-testid=brain-cell]').should('have.length.greaterThan', 0).each(($c) => expect($c.attr('data-machine')).to.eq('alex-laptop'));
  });

  it('shows a machine\'s changed option at once, without a reload or a wait, when its reporter reports the new one (#1395)', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    row('ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Memory');
    // The stream tells the page that something changed with a counter, and the page reads again: no wait for a timer (it was 10 seconds).
    cy.reportAgain('invoice', { brain: 'sync' });
    row('ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Memory not allowed there');
    cy.reportAgain('invoice', { brain: 'memory' });
    row('ed-mbp').find('[data-testid=brain-cell]').should('not.contain.text', 'Memory not allowed there').and('contain.text', 'Memory');
  });

  it('shows a change the person made in another window at once, without a reload or a wait (#1395)', () => {
    cy.setFlags({ brain: true });
    cy.signIn('Ed');
    reporters();
    row('ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Memory');
    readAccess().then((body) => {
      const key = body.reporters.find((r) => r.machine === 'ed-mbp').key;
      cy.task('respond:as', { as: 'Ed', method: 'PUT', path: `/brain/access/${encodeURIComponent(key)}`, body: { mode: 'sync' } }).its('status').should('eq', 200);
      row('ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Sync').and('not.contain.text', 'Memory');
      cy.task('respond:as', { as: 'Ed', method: 'PUT', path: `/brain/access/${encodeURIComponent(key)}`, body: { mode: 'memory' } }).its('status').should('eq', 200);
      row('ed-mbp').find('[data-testid=brain-cell]').should('contain.text', 'Memory');
    });
  });

  it('refuses a person who tries to set the mode of another person\'s reporter', () => {
    cy.signIn('Ed');
    readAccess().then((body) => {
      const key = body.reporters.find((r) => r.machine === 'ed-mbp').key;
      cy.signIn('Alex');
      cy.request({ method: 'PUT', url: `/api/fleet/respond/brain/access/${encodeURIComponent(key)}`, headers: { 'X-Podium-Respond': '1' }, body: { mode: 'sync' }, failOnStatusCode: false }).its('status').should('eq', 404);
    });
    cy.signIn('Ed');
    readAccess().should((body) => expect(body.reporters.find((r) => r.machine === 'ed-mbp')).to.include({ mode: 'memory', on: true }));
  });
});
