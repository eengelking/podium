// SPEC 13.5, 13.8 and 13.11, the sync of memory files in the console (#1411, mockup/podium-my-memories.html and mockup/podium-my-reporters-brain.html): Alex turns on the sync of a machine's memory folders (the question first, with
// Cancel changing nothing), the first sync of a folder waits in Import with each file's scan and is approved before anything changes, a sync that stopped before a mass change waits in Paused syncs, and a memory that changed
// in two places waits in Conflicts beside its merge draft. The reporter's own routes (`mod:call`) make what the machine would make; the console shows and settles it. Another person sees none of it.
// Not asserted here (the unit and route tests hold them): the reporter's next plan carrying an approval out, which needs a real reporter on a folder, and the Folders tab (not built yet).
// Order: the tests run in order on one server; the file resets it once, in `before`.
describe('Sync in the console', () => {
  const H = { 'X-Podium-Respond': '1' };
  const brain = '/api/fleet/respond/brain';
  const SYNC = `${brain}/sync`;
  let sid;
  let edSessionId;
  const FOLDER = { harness: 'claude-code', folderId: 'e2e-folder-1' };
  const file = (name, body, over = {}) => ({ type: 'feedback', name, description: `About ${name}`, body, tags: [], resources: [], ...over });
  const group = (name) => cy.get(`[role=dialog] [role=group][aria-label="${name}"]`);
  const sync = (path, body, method = 'POST') => cy.asReporter(method, `/api/fleet/sessions/${sid}/brain/sync/${path}`, body, 'Alex');

  before(() => {
    cy.resetServer().then((m) => {
      sid = m.sessions.alex;
      edSessionId = m.sessions.invoice;
    });
    cy.setFlags({ brain: true });
    // The machine allows the brain through the seeded session's report; Alex turns it on in Sync with Read and write, and chooses the direction in the console below.
    cy.signIn('Alex');
    cy.request(`${brain}/access`).its('body.reporters').then((rs) => {
      const alex = rs.find((r) => r.machine === 'alex-laptop');
      cy.request({ method: 'PUT', url: `${brain}/access/${encodeURIComponent(alex.key)}`, headers: H, body: { mode: 'sync', access: 'readwrite' } }).its('status').should('eq', 200);
    });
  });

  const direction = () => cy.request(`${brain}/access`).its('body.reporters').then((rs) => rs.find((r) => r.machine === 'alex-laptop').syncDirection);

  it('asks before it turns the sync of memory folders on, says what is written and that the harness may load it, and keeps Cancel and Esc from changing anything', () => {
    cy.signIn('Alex');
    cy.openConsole('#/me/reporters');
    cy.contains('tr', 'alex-laptop').contains('button', 'Memories').click();
    group('Sync its memory folders, on alex-laptop').find('button').then(($b) => expect([...$b].map((b) => b.textContent)).to.deep.eq(['Off', 'Pull', 'Both ways']));
    group('Sync its memory folders, on alex-laptop').contains('button', 'Off').should('have.attr', 'aria-pressed', 'true');
    cy.get('[role=dialog]').should('contain.text', 'No memory file is read or written.');
    group('Sync its memory folders, on alex-laptop').contains('button', 'Pull').click();
    cy.tid('sync-ask').should('contain.text', "Sync alex-laptop's memory folders from the brain?").and('contain.text', 'where the harness may load them into every session. It never uploads a file.').and('contain.text', 'waits for you in Import');
    // Esc answers the question and leaves the window open.
    cy.get('body').type('{esc}');
    cy.tid('sync-ask').should('not.exist');
    cy.get('[role=dialog]').should('exist');
    direction().should('eq', 'off');
    group('Sync its memory folders, on alex-laptop').contains('button', 'Both ways').click();
    cy.tid('sync-ask').should('contain.text', 'a sync that would delete a lot stops in Paused syncs');
    cy.tid('sync-ask').contains('button', 'Cancel').click();
    direction().should('eq', 'off');
    group('Sync its memory folders, on alex-laptop').contains('button', 'Both ways').click();
    cy.tid('sync-ask').contains('button', 'Turn it on').click();
    group('Sync its memory folders, on alex-laptop').contains('button', 'Both ways').should('have.attr', 'aria-pressed', 'true');
    cy.get('[role=dialog]').should('contain.text', "the folders' own changes and deletes are uploaded");
    direction().should('eq', 'both');
  });

  it('shows a first sync in Import: tags gate the upload, Review reads and edits a file, a secret keeps its text, and only what is applied is approved (#1678)', () => {
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/memories`, { type: 'user', name: 'house-style', description: 'About house style', body: 'Short sentences.', tags: ['style'], global: true, anyway: true }, 'Alex').then((made) => {
      expect(made.status, JSON.stringify(made.body)).to.eq(201);
      sync('uploads', { ...FOLDER, kind: 'import', files: [{ name: 'prefer-tabs.md', content: file('prefer-tabs', 'Use tabs.', { tags: ['style'] }) }, { name: 'deploys.md', content: file('deploys', 'Deploy from main.') }, { name: 'aws.md', scan: 'aws-key', content: file('aws', 'placeholder') }, { name: 'house-style', memoryId: made.body.id }] }).its('status').should('eq', 201);
    });
    const items = () => cy.request(`${SYNC}/imports`).its('body.uploads.0.items');
    cy.signIn('Alex');
    cy.openConsole('#/me/memories');
    cy.get('nav[aria-label="My memories"]').contains('a', 'Import').find('.n').should('contain.text', '1');
    cy.get('nav[aria-label="My memories"]').contains('a', 'Import').click();
    cy.get('h1').should('contain.text', 'Import');
    cy.tid('import-card').should('contain.text', 'From the Claude Code memory folder on alex-laptop.');
    cy.contains('button', '1 file goes up to the brain').should('exist');
    cy.contains('button', '1 memory is written to alex-laptop').should('exist');
    cy.contains('button', '1 file stays: it holds a secret').should('exist');
    cy.tid('import-need').should('contain.text', '1 file needs a tag before it can go up: deploys.');
    cy.contains('h2', '1. Upload these files to the brain').should('exist');
    cy.contains('h2', '2. Write these memories into the folder on alex-laptop').should('exist');
    cy.tid('import-card').contains('tr', 'deploys.md').should('contain.text', 'Needs a tag').and('contain.text', 'No secret found');
    cy.tid('import-card').contains('tr', 'aws.md').should('contain.text', 'holds a “aws-key”').and('not.contain.text', 'placeholder').find('input[type=checkbox]').should('be.disabled');
    cy.tid('import-card').contains('tr', 'house-style.md').should('contain.text', 'wrote it on').contains('a', 'Open').should('have.attr', 'href').and('contain', '#/me/memories/memory/');
    // The file with a secret says only why it stays.
    cy.tid('import-card').contains('button', 'Why?').click();
    cy.get('[role=dialog]').should('contain.text', 'it is not uploaded and its text is not shown').and('not.contain.text', 'placeholder').contains('button', 'Done').click();
    cy.tid('import-card').contains('tr', 'deploys.md').contains('button', 'Add a tag').click();
    cy.tid('import-card').find('input[role=combobox]').type('deploy{enter}');
    cy.tid('import-card').contains('button', 'Save tags').click();
    cy.tid('import-need').should('not.exist');
    cy.get('button[aria-label="Review deploys.md"]').click();
    cy.get('[role=dialog]').should('contain.text', 'File 2 of 3 from alex-laptop').and('contain.text', 'Deploy from main.');
    cy.get('[role=dialog]').contains('button', 'Edit').click();
    cy.get('[role=dialog] textarea').clear().type('Deploy from the release branch.');
    cy.get('[role=dialog]').should('contain.text', 'Edited by you').and('contain.text', 'the next sync writes it back to the file');
    cy.get('[role=dialog]').contains('button', 'Done').click();
    // Nothing is approved by looking or editing: the server holds the list as it was made.
    items().then((list) => expect(list.map((i) => i.approved)).to.deep.eq([false, false, false, false]));
    cy.contains('button', 'Upload 2 and write 1…').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Apply this sync?').and('contain.text', 'alex-laptop uploads 2 files to the brain and writes 1 memory into its folder, at its next sync.');
    cy.get('[role=alertdialog]').contains('button', 'Cancel').click();
    items().then((list) => expect(list.map((i) => i.approved)).to.deep.eq([false, false, false, false]));
    cy.contains('button', 'Upload 2 and write 1…').click();
    cy.get('[role=alertdialog]').contains('button', 'Upload 2 and write 1').click();
    cy.contains('The import is applied. alex-laptop uploads and writes the files at its next sync.').should('exist');
    cy.get('nav[aria-label="My memories"]').contains('a', 'Import').find('.n').should('not.exist');
    items().then((list) => {
      const by = Object.fromEntries(list.map((i) => [i.name, i]));
      expect([by['prefer-tabs.md'].approved, by['deploys.md'].approved, by['aws.md'].approved, by['house-style'].approved]).to.deep.eq([true, true, false, true]);
      expect(by['deploys.md']).to.include({ body: 'Deploy from the release branch.' });
      expect(by['deploys.md'].tags).to.deep.eq(['deploy']);
    });
  });

  it('shows a paused sync in Paused syncs, deletes nothing before a yes, and throws the list away on a no', () => {
    cy.signIn('Alex');
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/memories`, { type: 'feedback', name: 'old-habit', description: 'About old-habit', body: 'A habit.', global: true, anyway: true }, 'Alex').then((res) => {
      expect(res.status, JSON.stringify(res.body)).to.eq(201);
      sync('uploads', { ...FOLDER, folderId: 'e2e-folder-2', kind: 'pause', files: [{ name: 'old-habit.md', memoryId: res.body.id, content: file('old-habit', 'A habit.') }] }).its('status').should('eq', 201);
    });
    cy.openConsole('#/me/memories/paused');
    cy.tid('paused-card').should('contain.text', 'alex-laptop: 1 memory file is missing').and('contain.text', 'Nothing has changed yet, here or on any machine.');
    cy.tid('paused-card').contains('a', 'old-habit').should('exist');
    cy.contains('button', 'Yes, delete the 1 memory…').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Delete the 1 memory?').and('contain.text', 'It waits in Recently deleted, where you can restore it, until ');
    cy.get('[role=alertdialog]').contains('button', 'Cancel').click();
    cy.request(`${SYNC}/imports`).its('body.uploads').then((u) => expect(u.filter((x) => x.kind === 'pause').every((x) => x.items.every((i) => !i.approved))).to.eq(true));
    cy.contains('button', 'No, keep the 1 memory…').click();
    cy.get('[role=alertdialog]').contains('button', 'Keep the 1 memory').click();
    cy.contains('No paused syncs').should('exist');
    cy.get('[data-testid=paused-card]').should('not.exist');
  });

  it('settles a conflict change by change: Save waits until every change is chosen, the saved result is the choice, a notice offers the memory and the conflict leaves the list', () => {
    cy.signIn('Alex');
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/memories`, { type: 'user', name: 'prefer-spaces', description: 'About spaces', body: 'one\ntwo\nthree', global: true, anyway: true }, 'Alex').then((made) => {
      expect(made.status, JSON.stringify(made.body)).to.eq(201);
      const id = made.body.id;
      // The server's version moves on (an agent edits it) while a file on the machine changed the same line.
      cy.asReporter('PUT', `/api/fleet/sessions/${sid}/brain/memories/${id}`, { version: made.body.version, body: 'one\nTWO\nthree' }, 'Alex').its('status').should('eq', 200);
      sync('conflicts', { ...FOLDER, memoryId: id, base: made.body.version, record: file('prefer-spaces', 'one\ntwo, edited in the file\nthree', { type: 'user', description: 'About spaces' }) }).its('status').should('eq', 200);
      cy.openConsole('#/me/memories/conflicts');
      cy.get('h1').should('contain.text', 'Conflicts');
      cy.tid('conflict').should('contain.text', 'alex-laptop synced').and('contain.text', 'The file on alex-laptop').and('contain.text', 'Not chosen yet');
      cy.tid('conflict').contains('button', 'Save the result').should('have.attr', 'aria-disabled', 'true');
      cy.tid('conflict').contains('Choose 1 more change in step 1 first.').should('exist');
      // Choosing the file's side keeps its words in the result; nothing is saved by choosing.
      cy.tid('conflict').contains('.mm-cside', 'The file on alex-laptop').contains('button', 'Keep this').click();
      cy.tid('conflict').contains('button', 'Keeping this').should('have.attr', 'aria-pressed', 'true');
      cy.tid('conflict').contains('button', 'Save the result').should('have.attr', 'aria-disabled', 'false');
      cy.tid('conflict').contains('two, edited in the file').should('exist');
      cy.request(`${SYNC}/conflicts`).its('body.conflicts').should('have.length', 1);
      cy.tid('conflict').contains('button', 'Save the result').click();
      cy.contains('Conflict resolved').should('exist');
      cy.contains('a', 'Open the memory').should('exist');
      cy.contains('No conflicts').should('exist');
      cy.request(`${brain}/memories/${id}`).its('body.memory.body').should('eq', 'one\ntwo, edited in the file\nthree');
      cy.request(`${SYNC}/conflicts`).its('body.conflicts').should('have.length', 0);
    });
  });

  const plan = (folderId, label, over = {}) =>
    sync('plan', { harness: 'claude-code', folderId, lastChange: null, includeGlobal: false, folder: { exists: true, readable: true, managedFiles: 0, label, ...over }, entries: [], files: [], released: [] });

  it('lists a folder once its machine planned a sync for it, and sets Include Global and what to write, the next plan answering with them', () => {
    // Alex's session has no project, so the plan is refused, and the folder is listed all the same, waiting for a project.
    plan('e2e-f-1', 'The alex memory folder').its('status').should('eq', 422);
    cy.signIn('Alex');
    cy.openConsole('#/me/reporters');
    cy.contains('tr', 'alex-laptop').contains('button', 'Memories').click();
    cy.get('[role=dialog]').contains('[role=tab]', 'Folders').click();
    cy.tid('folders').contains('tr', 'The alex memory folder').should('contain.text', 'No project').and('contain.text', 'It does not sync until you name one.');
    cy.tid('folders').contains('tr', 'The alex memory folder').find('[role=switch]').should('have.attr', 'aria-checked', 'false').click().should('have.attr', 'aria-checked', 'true');
    cy.get('[role=dialog]').should('contain.text', 'Your Global memories are written there too, at the next sync.');
    // Include Global is the person's now: the plan names it, and the folder is no longer without a set.
    plan('e2e-f-1', 'The alex memory folder').then((res) => {
      expect(res.status).to.eq(200);
      expect(res.body.settings).to.deep.include({ includeGlobal: true, pinnedOnly: false });
    });
    cy.tid('folders').contains('tr', 'The alex memory folder').contains('button', 'Pinned only').click().should('have.attr', 'aria-pressed', 'true');
    plan('e2e-f-1', 'The alex memory folder').its('body.settings.pinnedOnly').should('eq', true);
    // The first sync listed in an earlier test is a folder of its own; this one is found by its id.
    cy.request(`${SYNC}/folders`).its('body.folders').should((fs) => expect(fs.find((f) => f.folderId === 'e2e-f-1')).to.include({ label: 'The alex memory folder', state: 'ok', includeGlobal: true, pinnedOnly: true }));
  });

  it('shows a folder that moved, re-links it to the folder it is now after asking, and the new folder takes over its state', () => {
    // The machine works in a new place (a new folder id) and says the old one is gone.
    plan('e2e-f-2', 'The alex-new memory folder', { missing: ['e2e-f-1'] }).its('status').should('eq', 422);
    cy.signIn('Alex');
    cy.openConsole('#/me/reporters');
    cy.contains('tr', 'alex-laptop').contains('button', 'Memories').click();
    cy.get('[role=dialog]').contains('[role=tab]', 'Folders').click();
    cy.tid('folders').contains('tr', 'The alex memory folder').should('contain.text', 'Not found where it was');
    cy.tid('folders').contains('tr', 'The alex memory folder').contains('button', 'Re-link…').click();
    cy.tid('relink-ask').should('contain.text', 'it deletes nothing and waits').and('contain.text', 'The alex-new memory folder');
    // Esc answers the question first and leaves the window open.
    cy.get('body').type('{esc}');
    cy.tid('relink-ask').should('not.exist');
    cy.get('[role=dialog]').should('exist');
    cy.request(`${SYNC}/folders`).its('body.folders').should((fs) => expect(fs.map((f) => f.folderId).sort()).to.deep.eq(['e2e-f-1', 'e2e-f-2', 'e2e-folder-1']));
    cy.tid('folders').contains('tr', 'The alex memory folder').contains('button', 'Re-link…').click();
    // The machine has another folder from an earlier test, so the one it is now is chosen and not left to the first in the list.
    cy.get('#rl').select('The alex-new memory folder (0 files)');
    cy.tid('relink-ask').contains('button', 'Re-link').click();
    cy.get('[role=dialog]').should('contain.text', 'Folder re-linked.');
    cy.tid('folders').contains('The alex memory folder').should('not.exist');
    // The new folder takes the old one's choices, and its first plan is the order to take over its state.
    cy.request(`${SYNC}/folders`).its('body.folders').should((fs) => {
      expect(fs.map((f) => f.folderId).sort()).to.deep.eq(['e2e-f-2', 'e2e-folder-1']);
      expect(fs.find((f) => f.folderId === 'e2e-f-2')).to.include({ includeGlobal: true, pinnedOnly: true });
    });
    plan('e2e-f-2', 'The alex-new memory folder').then((res) => {
      expect(res.status).to.eq(200);
      expect(res.body).to.deep.include({ adopt: 'e2e-f-1', status: 'ok' });
      expect(res.body.entries).to.have.length(0);
    });
    plan('e2e-f-2', 'The alex-new memory folder', {}).its('body.adopt').should('eq', 'e2e-f-1');
    sync('plan', { harness: 'claude-code', folderId: 'e2e-f-2', lastChange: null, includeGlobal: true, adopted: 'e2e-f-1', folder: { exists: true, readable: true, managedFiles: 0 }, entries: [], files: [], released: [] }).its('body.adopt').should('not.exist');
  });

  it('says a memory a sync merged by itself carries a notice until its person looks at it', () => {
    cy.signIn('Alex');
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/memories`, { type: 'user', name: 'merge-me', description: 'About merging', body: 'one\ntwo\nthree', global: true, anyway: true }, 'Alex').then((made) => {
      const id = made.body.id;
      cy.asReporter('PUT', `/api/fleet/sessions/${sid}/brain/memories/${id}`, { version: made.body.version, body: 'ONE\ntwo\nthree' }, 'Alex').then((server) => {
        sync('push', { memoryId: id, version: server.body.version, mergedFrom: made.body.version, record: file('merge-me', 'ONE\ntwo\nTHREE', { type: 'user', description: 'About merging' }) }).its('status').should('eq', 200);
      });
      cy.request(`${SYNC}/merges`).its('body.merges').should('have.length', 1);
      cy.openConsole(`#/me/memories/memory/${id}`);
      cy.tid('merge-notice').should('contain.text', 'Merged automatically.').and('contain.text', 'it can still disagree with itself');
      cy.tid('merge-notice').contains('button', 'Looks right').click();
      cy.tid('merge-notice').should('not.exist');
      cy.request(`${SYNC}/merges`).its('body.merges').should('have.length', 0);
    });
  });

  it('shows none of it to another person, and refuses the admin secret', () => {
    cy.signIn('Ed');
    cy.request(`${SYNC}/imports`).its('body.uploads').should('have.length', 0);
    cy.request(`${SYNC}/conflicts`).its('body.conflicts').should('have.length', 0);
    cy.openConsole('#/me/memories/import');
    cy.contains('Nothing to import').should('exist');
    cy.signIn('Admin');
    cy.request({ url: `${SYNC}/imports`, failOnStatusCode: false }).then((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('admin-read-needs-notice');
    });
  });

  it('offers the one-time import in memory mode, asks first, and a machine that was asked lists its files for the person to approve, which makes the memories at once', () => {
    const edSession = edSessionId;
    cy.signIn('Ed');
    cy.request(`${brain}/access`).its('body.reporters').then((rs) => {
      const ed = rs.find((r) => r.machine === 'ed-mbp');
      cy.request({ method: 'PUT', url: `${brain}/access/${encodeURIComponent(ed.key)}`, headers: H, body: { mode: 'memory', access: 'readwrite' } }).its('status').should('eq', 200);
    });
    cy.openConsole('#/me/reporters');
    cy.contains('tr', 'ed-mbp').contains('button', 'Memories').click();
    cy.get('[role=dialog]').contains('[role=tab]', 'Harness memory').click();
    cy.tid('import-offer').should('contain.text', "Bring this machine's memory files into the brain?");
    cy.tid('import-offer').contains('button', 'Import once…').click();
    cy.tid('import-offer').should('contain.text', 'Nothing is written to the machine.');
    cy.tid('import-offer').contains('button', 'Cancel').click();
    cy.request(`${brain}/access`).its('body.reporters').then((rs) => expect(rs.find((r) => r.machine === 'ed-mbp').importAsked).to.eq(false));
    cy.tid('import-offer').contains('button', 'Import once…').click();
    cy.tid('import-offer').contains('button', 'List the files').click();
    cy.tid('import-asked').should('contain.text', 'The machine will list its memory files');
    // The machine's next session: the load says it was asked, the reporter uploads the list, and the ask ends.
    cy.asReporter('GET', `/api/fleet/sessions/${edSession}/brain/load`, undefined, 'Ed').its('body.importAsked').should('eq', true);
    cy.asReporter('POST', `/api/fleet/sessions/${edSession}/brain/sync/uploads`, { harness: 'claude-code', folderId: 'e2e-f-9', kind: 'import', label: 'The ed memory folder', files: [{ name: 'prefer-tabs.md', content: file('prefer-tabs', 'Use tabs.', { type: 'user', tags: ['style'] }) }, { name: 'a-note.md', content: file('a-note', 'A note.', { type: 'reference', tags: ['style'] }) }] }, 'Ed').its('status').should('eq', 201);
    cy.asReporter('GET', `/api/fleet/sessions/${edSession}/brain/load`, undefined, 'Ed').its('body.importAsked').should('not.exist');
    cy.openConsole('#/me/memories/import');
    cy.contains('button', 'Upload 2 and write 0…').click();
    cy.get('[role=alertdialog]').should('contain.text', '2 files become memories of yours now.');
    cy.get('[role=alertdialog]').contains('button', 'Upload 2 and write 0').click();
    // The list is carried out and leaves the page; what was said stays.
    cy.contains('The import is applied. The files are memories of yours now.').should('exist');
    cy.contains('1 file was left out: a Global memory must be of type user or feedback, and this folder has no project.').should('exist');
    cy.request(`${brain}/memories?project=global`).its('body.rows').should((rows) => expect(rows.map((r) => r.name)).to.include('prefer-tabs'));
  });
});
