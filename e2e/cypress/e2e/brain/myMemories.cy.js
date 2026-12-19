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

  it('opens on the person\'s projects and Global, says nothing is saved yet, and has a link in the top bar from another page', () => {
    cy.signIn('Alex');
    cy.openConsole('#/me/reporters');
    cy.contains('a.btn', 'My memories').click();
    cy.get('[data-testid=page-pill]').should('have.text', 'My memories');
    cy.contains('h2', 'Nothing is saved yet').should('exist');
    cy.get('nav[aria-label="My memories"]').within(() => {
      cy.contains('a', 'Overview').should('have.attr', 'aria-current', 'page');
      cy.contains('a', 'Global').should('exist');
      cy.contains('a', 'Recently deleted').should('exist');
      cy.contains('a', 'My log').should('exist');
    });
    cy.contains('a.btn', 'Open My reporters').should('have.attr', 'href', '#/me/reporters');
  });

  it('shows a memory an agent saves without a reload', () => {
    alexReads();
    cy.contains('b', 'No memories yet').should('exist');
    save('feedback_prefer-tabs', 'Use tabs.\n\n<b>never markup</b>', { tags: ['style'] });
    cy.get('[data-testid=memory-list]', { timeout: 20000 }).should('contain.text', 'feedback_prefer-tabs');
    save('user_short-commits', 'Short commits.', { type: 'user' });
    cy.get('[data-testid=memory-list] tbody tr', { timeout: 20000 }).should('have.length', 2);
    // The newest change leads.
    cy.get('[data-testid=memory-list] tbody tr').first().should('contain.text', 'user_short-commits');
  });

  it('filters by type and tag, and searches through the POST route with no word in the address', () => {
    alexReads();
    cy.get('#mm-type').select('user');
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 1).and('contain.text', 'user_short-commits');
    cy.get('#mm-type').select('');
    cy.get('#mm-tag').type('style');
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 1).and('contain.text', 'feedback_prefer-tabs');
    cy.contains('button', 'Clear search and filters').click();
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 2);
    cy.get('#mm-q').type('commits');
    cy.get('[data-testid=memory-list] tbody tr', { timeout: 20000 }).should('have.length', 1).and('contain.text', 'user_short-commits');
    cy.location('hash').should('not.contain', 'commits');
  });

  it('opens a memory with its text drawn as text, and edits it from the version it opened', () => {
    alexReads();
    cy.contains('a.mm-open', 'feedback_prefer-tabs').click();
    cy.get('[data-testid=memory-body]').should('contain.text', '<b>never markup</b>').find('b').should('not.exist');
    cy.contains('dt', 'Checked').next().should('have.text', 'Never');
    cy.contains('button', 'Edit').click();
    cy.get('#e-body').clear().type('Use spaces.');
    cy.get('#e-tags').clear().type('Style, spaces');
    cy.contains('button', 'Save').click();
    cy.get('[data-testid=memory-body]').should('have.text', 'Use spaces.');
    cy.contains('.mm-tags .chip', 'spaces').should('exist');
    cy.contains('li', 'Current').should('exist');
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
    cy.contains('dt', 'Checked').next().should('contain.text', 'today').and('contain.text', 'Alex');
    cy.contains('button', 'Pin').click();
    cy.contains('button', 'Unpin').should('exist');
    cy.contains('button', 'Up').click().should('have.attr', 'aria-pressed', 'true');
    cy.contains('p', 'You voted up.').should('exist');
    cy.contains('a', 'Global').click();
    cy.get('[data-testid=memory-list] tbody tr').first().should('contain.text', 'feedback_prefer-tabs').and('contain.text', 'Pinned');
  });

  it('asks before it deletes, moves the memory to Recently deleted with the day it is gone, and restores it', () => {
    alexReads();
    cy.contains('a.mm-open', 'user_short-commits').click();
    cy.contains('button', 'Delete…').click();
    cy.get('[role=alertdialog]').should('contain.text', 'moves to Recently deleted');
    cy.contains('[role=alertdialog] button', 'Keep it').click();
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

  it('lists the person\'s own log with who and when and never any text', () => {
    alexReads();
    cy.contains('a', 'My log').click();
    cy.get('[data-testid=my-log]').should('contain.text', 'Moved to Recently deleted').and('contain.text', 'Voted on').and('contain.text', 'alex-session, an agent');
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
