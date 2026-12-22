// SPEC 13.8 and 13.11, My memories (#1402, mockup/podium-my-memories.html): a person sees and looks after what their agents remember. Alex's agent saves Global memories through the reporter's route (Alex's machine
// says `sync`, and Alex turns the brain on for it); the console lists them, opens one with its text drawn as text, edits it from the version it opened, marks it checked, pins it, votes, deletes it to Recently deleted and
// restores it. A memory an agent saves appears on the open page without a reload, from the stream's content-free `brain` event. Another person is told a memory is not there, and the page is checked at 400 px.
// Order: the tests run in order on one server; the file resets it once, in `before`.
describe('My memories', () => {
  const H = { 'X-Podium-Respond': '1' };
  const memories = '/api/fleet/respond/brain';
  let sid;
  const save = (name, body, over = {}) =>
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/memories`, { type: 'feedback', name, description: `About ${name}`, body, global: true, anyway: true, ...over }, 'Alex').then((res) => {
      expect(res.status, JSON.stringify(res.body)).to.eq(201);
      return res.body;
    });
  const alexReads = () => {
    cy.signIn('Alex');
    cy.openConsole('#/me/memories/global');
    cy.get('h1').should('contain.text', 'Global');
  };

  before(() => {
    cy.resetServer().then((m) => {
      sid = m.sessions.alex;
    });
    cy.setFlags({ brain: true });
    // Alex turns the brain on for the machine the seeded session reports from, with Read and write so the agent can save: the mode and the access are the person's own choice.
    cy.signIn('Alex');
    cy.request('/api/fleet/respond/brain/access').its('body.reporters').then((rs) => {
      const alex = rs.find((r) => r.machine === 'alex-laptop');
      cy.request({ method: 'PUT', url: `${memories}/access/${encodeURIComponent(alex.key)}`, headers: H, body: { mode: 'sync', access: 'readwrite' } }).its('status').should('eq', 200);
    });
  });

  it('opens on the Overview dashboard with nothing waiting, and has a link in the top bar from another page (the dashboard is overview.cy.js)', () => {
    cy.signIn('Alex');
    cy.openConsole('#/me/reporters');
    cy.contains('a.btn', 'My memories').click();
    cy.get('[data-testid=page-pill]').should('have.text', 'My memories');
    cy.tid('overview-needs').should('exist');
    cy.get('nav[aria-label="My memories"]').within(() => {
      cy.contains('a', 'Overview').should('have.attr', 'aria-current', 'page');
      cy.contains('a', 'Global').should('exist');
      cy.contains('a', 'Recently deleted').should('exist');
      cy.contains('a', 'My log').should('exist');
    });
  });

  it('shows a memory an agent saves without a reload', () => {
    alexReads();
    cy.contains('b', 'No memories yet').should('exist');
    save('feedback_prefer-tabs', 'Use tabs.\n\n<b>never markup</b>', { tags: ['style'] });
    cy.get('[data-testid=memory-list]', { timeout: 20000 }).should('contain.text', 'feedback_prefer-tabs');
    save('user_short-commits', 'Short commits.', { type: 'user' });
    cy.get('[data-testid=memory-list] tbody tr', { timeout: 20000 }).should('have.length', 2);
    // The Changed header, the first time it is pressed, puts the newest change first.
    cy.contains('th', 'Changed').find('button.thbtn').click();
    cy.get('[data-testid=memory-list] tbody tr').first().should('contain.text', 'user_short-commits');
  });

  it('filters by type and tag, and searches through the POST route with no word in the address', () => {
    alexReads();
    cy.get('#mm-type').select('user');
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 1).and('contain.text', 'user_short-commits');
    cy.get('#mm-type').select('');
    // Tag is a search to pick: it lists each tag with how many memories have it, and picking one writes #tag into the search.
    cy.get('#mm-tag').click();
    cy.get('#mm-tag-list').should('contain.text', 'All tags').and('contain.text', 'style');
    cy.contains('#mm-tag-list [role=option]', 'style').click();
    cy.get('#mm-q').should('have.value', '#style');
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 1).and('contain.text', 'feedback_prefer-tabs');
    cy.contains('button', 'Clear search and filters').click();
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 2);
    cy.get('#mm-q').type('commits');
    cy.get('[data-testid=memory-list] tbody tr', { timeout: 20000 }).should('have.length', 1).and('contain.text', 'user_short-commits');
    cy.location('hash').should('not.contain', 'commits');
  });

  it('sorts by a header, filters by State and with a quick filter, and says what matched', () => {
    alexReads();
    cy.contains('th', 'Memory').find('button.thbtn').click();
    cy.contains('th', 'Memory').should('have.attr', 'aria-sort', 'ascending');
    cy.get('[data-testid=memory-list] tbody tr').first().should('contain.text', 'feedback_prefer-tabs');
    cy.get('#mm-state').select('Flagged');
    cy.contains('b', 'No memory matches').should('exist');
    cy.contains('button', 'Clear search and filters').click();
    cy.contains('button', 'Never used').should('have.attr', 'aria-pressed', 'false').click().should('have.attr', 'aria-pressed', 'true');
    cy.get('.mm-found').should('contain.text', '2 of 2 memories match, never used.');
    cy.contains('.mm-found button', 'Clear search and filters').click();
    // Fewer than 26 rows have no pager.
    cy.contains('Rows per page').should('not.exist');
  });

  it('opens a row\'s Actions menu, pins from it, selects rows for a bulk change and edits a row\'s tags in place', () => {
    alexReads();
    cy.contains('tr', 'user_short-commits').contains('summary', 'Actions').click();
    cy.contains('tr', 'user_short-commits').contains('[role=menuitem]', 'Pin').click();
    cy.contains('tr', 'user_short-commits').should('contain.text', 'Pinned');
    cy.contains('tr', 'user_short-commits').contains('summary', 'Actions').click();
    cy.contains('tr', 'user_short-commits').contains('[role=menuitem]', 'Unpin').click();
    cy.contains('tr', 'user_short-commits').should('not.contain.text', 'Pinned');
    // Tags in place: + Tag opens the editor, Save tags makes a new version.
    cy.get('button[aria-label="Add a tag for user_short-commits"]').click();
    cy.get('input[aria-label="Tags for user_short-commits"]').type('inplace{enter}');
    cy.contains('tr', 'user_short-commits').contains('button', 'Save tags').click();
    cy.contains('tr', 'user_short-commits').contains('button.chip', 'inplace').should('exist');
    // The bulk bar: select both rows, add a tag to both, then take both tags off again.
    cy.get('input[aria-label^="Select all"]').check();
    cy.get('[aria-label="Selected memories"]').should('contain.text', '2 selected');
    cy.contains('[aria-label="Selected memories"] button', 'Add tags…').click();
    cy.get('[role=dialog]').should('contain.text', 'To 2 memories of yours');
    cy.get('[role=dialog] input[aria-label="Tags for the selected memories"]').type('bulk{enter}');
    cy.contains('[role=dialog] button', 'Add to 2').click();
    cy.get('[role=dialog]').should('not.exist');
    cy.get('[data-testid=memory-list] tbody tr').each(($tr) => cy.wrap($tr).contains('button.chip', 'bulk').should('exist'));
    cy.get('input[aria-label^="Select all"]').check();
    cy.contains('[aria-label="Selected memories"] button', 'Remove tags…').click();
    cy.get('[role=dialog]').contains('label', 'bulk').find('input').check();
    cy.get('[role=dialog]').contains('label', 'inplace').find('input').check();
    cy.contains('[role=dialog] button', 'Remove').click();
    cy.get('[role=dialog]').should('not.exist');
    cy.get('[data-testid=memory-list]').should('not.contain.text', 'inplace').and('not.contain.text', 'bulk');
  });

  it('opens a memory with its text drawn as text, and edits it from the version it opened', () => {
    alexReads();
    cy.contains('a.mm-open', 'feedback_prefer-tabs').click();
    cy.get('[data-testid=memory-body]').should('contain.text', '<b>never markup</b>').find('b').should('not.exist');
    cy.contains('dt', 'Last checked').next().should('contain.text', 'Never');
    cy.contains('button', 'Edit').click();
    cy.get('#e-body').clear().type('Use spaces.');
    // The tags are the one tag editor, open in the form: a chip for each with an X, and the field adds one (Enter, a space or a comma).
    cy.get('input[aria-label="Tags for this memory"]').type('spaces{enter}');
    cy.contains('button', 'Save changes').click();
    cy.get('[data-testid=memory-body]').should('have.text', 'Use spaces.');
    cy.contains('.mm-tags .chip', 'spaces').should('exist');
    cy.get('[data-testid=memory-history]').contains('li', 'Current').should('exist');
    cy.openNotices().contains('.cnote', 'Saved.').should('contain.text', 'Saved as a new version. The old one is in History.');
    cy.closeNotices();
  });

  it('refuses an edit from a version an agent has since replaced, and does not overwrite it', () => {
    alexReads();
    cy.contains('a.mm-open', 'feedback_prefer-tabs').click();
    cy.contains('button', 'Edit').click();
    cy.location('hash').then((hash) => {
      const id = hash.split('/').pop();
      cy.request(`${memories}/memories/${id}`).its('body.memory.version').then((version) => {
        cy.asReporter('PUT', `/api/fleet/sessions/${sid}/brain/memories/${id}`, { version, body: 'The agent changed it.' }, 'Alex').its('status').should('eq', 200);
      });
    });
    cy.get('#e-body').clear().type('My late change.');
    cy.contains('button', 'Save').click();
    cy.get('[role=alert]').should('contain.text', 'changed this memory after you opened it');
    // Nothing was overwritten: the agent's version is the page's, and a new edit starts from it.
    cy.contains('button', 'Cancel').click();
    cy.get('[data-testid=memory-body]').should('have.text', 'The agent changed it.');
    cy.contains('button', 'Edit').click();
    cy.get('#e-body').should('have.value', 'The agent changed it.');
    cy.contains('button', 'Cancel').click();
  });

  it('marks a memory checked, pins it so it leads the list, and votes', () => {
    alexReads();
    cy.contains('a.mm-open', 'feedback_prefer-tabs').click();
    cy.contains('button', 'Mark as checked').click();
    cy.contains('dt', 'Last checked').next().should('contain.text', 'minute').and('contain.text', 'ago, by Alex');
    cy.contains('button', 'Pin').click();
    cy.contains('dt', 'Pinned').next().should('contain.text', 'Yes');
    cy.contains('button', 'Unpin').should('exist');
    cy.contains('button', 'Vote up').click().should('have.attr', 'aria-pressed', 'true');
    cy.contains('dt', 'Votes').next().should('have.text', '1 up, 0 down');
    cy.contains('a', 'Global').click();
    cy.get('[data-testid=memory-list] tbody tr').first().should('contain.text', 'feedback_prefer-tabs').and('contain.text', 'Pinned');
  });

  it('asks before it deletes, moves the memory to Recently deleted with the day it is gone, and restores it', () => {
    alexReads();
    cy.contains('a.mm-open', 'user_short-commits').click();
    cy.contains('button', 'Delete…').click();
    cy.get('#del-title').should('have.text', 'Delete user_short-commits?');
    cy.get('[role=alertdialog]').should('contain.text', 'It waits in Recently deleted, with its text, until');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.contains('button', 'Delete…').click();
    cy.contains('[role=alertdialog] button', 'Delete').click();
    cy.location('hash').should('eq', '#/me/memories/trash');
    cy.get('[data-testid=trash-list]').should('contain.text', 'user_short-commits').and('contain.text', 'in 30 days').and('contain.text', 'Deleted in the console.');
    cy.get('[data-testid=trash-list] thead th').then(($h) => expect([...$h].map((h) => h.textContent)).to.deep.eq(['Memory', 'Deleted by', 'Why', 'Gone for good', 'Actions']));
    cy.openNotices().contains('.cnote', 'Deleted').should('contain.text', 'user_short-commits is in Recently deleted until').find('button').should('contain.text', 'Undo: restore it');
    cy.closeNotices();
    cy.get('nav[aria-label="My memories"]').contains('a', 'Recently deleted').should('contain.text', '1');
    cy.contains('a', 'Global').click();
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 1);
    cy.contains('a', 'Recently deleted').click();
    cy.get('button[aria-label="Restore user_short-commits"]').click();
    cy.contains('b', 'Nothing was deleted').should('exist');
    cy.openNotices().contains('.cnote', 'Restored').should('contain.text', 'user_short-commits is back in').find('a').should('contain.text', 'Open it');
    cy.closeNotices();
    cy.contains('a', 'Global').click();
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 2);
  });

  it('shows why an agent deleted a memory, in Recently deleted and on the deleted memory\'s page', () => {
    const why = 'The build moved to pnpm, so this is no longer true.';
    alexReads();
    save('project_old-build', 'Build with npm.').then(({ id, version }) => {
      cy.asReporter('DELETE', `/api/fleet/sessions/${sid}/brain/memories/${id}?version=${encodeURIComponent(version)}`, { reason: why }, 'Alex').its('status').should('eq', 200);
      cy.contains('a', 'Recently deleted').click();
      cy.contains('[data-testid=trash-list] tbody tr', 'project_old-build').within(() => {
        cy.get('[data-l="Deleted by"]').should('have.text', 'Your agent alex-session');
        cy.get('[data-l="Why"]').should('have.text', why);
      });
      // The row stays in Recently deleted: the Global list keeps the two memories the other tests count.
      cy.contains('[data-testid=trash-list] a.mm-open', 'project_old-build').click();
      cy.location('hash').should('eq', `#/me/memories/memory/${id}`);
      cy.contains('.mm-delline', 'Your agent alex-session deleted it on').should('contain.text', `Why: ${why}`);
    });
  });

  it('lists the person\'s own log with who and when and never any text', () => {
    alexReads();
    cy.contains('a', 'My log').click();
    cy.get('[data-testid=my-log] thead th').then(($h) => expect([...$h].map((h) => h.textContent)).to.deep.eq(['When', 'What', 'Who']));
    cy.get('[data-testid=my-log]').should('contain.text', 'Moved user_short-commits to Recently deleted').and('contain.text', 'Voted on feedback_prefer-tabs').and('contain.text', 'Your agent alex-session');
    cy.get('[data-testid=my-log]').contains('a', 'feedback_prefer-tabs').should('have.attr', 'href').and('match', /^#\/me\/memories\/memory\//);
    cy.get('[data-testid=my-log]').should('not.contain.text', 'Use spaces');
  });

  it('tells another person a memory is not there, and lists none of Alex\'s', () => {
    cy.signIn('Alex');
    cy.request(`${memories}/memories?project=global`).its('body.rows').then((rows) => {
      const id = rows[0].id;
      cy.signIn('Ed');
      cy.request({ url: `${memories}/memories/${id}`, failOnStatusCode: false }).its('status').should('eq', 404);
      cy.request({ method: 'DELETE', url: `${memories}/memories/${id}?version=x`, headers: H, failOnStatusCode: false }).its('status').should('eq', 404);
      cy.request(`${memories}/memories?project=global`).its('body.total').should('eq', 0);
      cy.openConsole(`#/me/memories/memory/${id}`);
      cy.get('[role=alert]').should('contain.text', 'not there any more, or it is not yours');
    });
  });

  it('is refused to the admin secret, which has no memories, and asks nothing before it is signed in', () => {
    cy.signIn('Admin');
    cy.request({ url: `${memories}/memories`, failOnStatusCode: false }).then((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('admin-read-needs-notice');
    });
    cy.openConsole('#/me/memories');
    cy.contains('The admin secret has no memories').should('exist');
  });

  it('has no accessibility violations and no sideways scroll at 400 px and at 1440 px', () => {
    for (const w of [1440, 400]) {
      cy.atWidth(w);
      alexReads();
      cy.get('[data-testid=memory-list]').should('exist');
      cy.checkA11y();
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${w}`).to.be.at.most(w));
      cy.contains('a.mm-open', 'feedback_prefer-tabs').click();
      cy.get('[data-testid=memory-body]').should('exist');
      cy.checkA11y();
    }
  });
});
