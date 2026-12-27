// SPEC 13.2, 13.3, 13.4, 13.8 and 13.13, a memory's page (#1675, mockup/podium-align-my-memories.html sections 12 to 17, 33 and 34): its text drawn as Markdown and never as markup, the sections Text, Resources, History,
// Log, Tags, Details and Linked memories, the tags edited in place, a resource added, opened, edited and deleted, a link added and removed, the votes (Vote up, and Vote down… with its four reasons, Not relevant among
// them), History's View and Compare with current and Restore this version, Change project…, Submit to a project… on a Global memory, and Copy to my memories on a project memory a member reads. Each change is told in a
// lower-right notice. Clearing a flag with a reason is projectFlags.cy.js; the edit form and Delete are myMemories.cy.js; the Admin's read is admin/people-memories.cy.js.
// Alex owns the personal memories and maintains `shop`; Sam is a member of `shop`. Alex's agent is a session launched in `shop` (a session starts in a project only when its first report names one).
// Order: the tests below are one story on one server; each reads what the one before it left. The file resets the server once, in `before`.
import { addMemory, as, makeProject, send } from '../../../support/projectBrain';

const SID = 'memory-page-e2e-0001';
const ID = {};
let w;
const open = (hash) => cy.openConsole(hash);
const memoryPage = (id) => `#/me/memories/memory/${id}`;
const agent = (method, path, body) => cy.asReporter(method, `/api/fleet/sessions/${SID}/brain${path}`, body, 'Alex');
const save = (name, body, over = {}) =>
  agent('POST', '/memories', { type: 'feedback', name, description: `About ${name}`, body, anyway: true, ...over }).then((res) => {
    expect(res.status, JSON.stringify(res.body)).to.eq(201);
    ID[name] = res.body.id;
  });
/** Reads a notice from the list of notices, then closes the list so the next call opens it again. */
const told = (title, text) => {
  cy.openNotices().contains('.cnote', title).should('contain.text', text);
  cy.closeNotices();
};
const section = (title) => cy.contains('section h2', new RegExp(`^${title}$`)).closest('section');
const GUIDE = '# Deploy guide\n\nRun **carefully**.\n\n- Build with `npm run build`\n- Ship it\n  - to the registry\n\n<script>window.hacked = true</script>\n\n| Step | Command |\n|---|---|\n| Tag | the release tag |';

describe("a memory's page", () => {
  before(() => {
    cy.resetServer();
    cy.setFlags({ brain: true });
    w = makeProject(['Sam'], { maintainer: true });
    cy.then(() => as(w, 'Alex'));
    cy.request('/api/fleet/respond/brain/access').its('body.reporters').then((rs) => {
      const key = rs.find((r) => r.machine === 'alex-laptop').key;
      cy.then(() => send('PUT', `/access/${encodeURIComponent(key)}`, { mode: 'sync', access: 'readwrite' }).its('status').should('eq', 200));
    });
    cy.task('fleet:launch', { id: SID, name: 'shop-agent', from: 'alex', over: { originRepo: 'shop', asks: [] } }, { log: false });
    cy.then(() => save('deploy_guide', GUIDE, { tags: ['ops'] }));
    cy.then(() => save('rollback_steps', 'Roll back with the last tag.'));
    cy.then(() => save('my_taste', 'Short answers.', { global: true, type: 'user' }));
    cy.then(() => addMemory(w, 'team_rules', 'Review before you merge.')).then((b) => { ID.team = b.memoryId; });
  });

  it('draws the text as Markdown, never as markup, with the sections of the board and the Log shown to its owner', () => {
    as(w, 'Alex');
    open(memoryPage(ID.deploy_guide));
    cy.get('h1').should('have.text', 'deploy_guide');
    for (const h of ['Text', 'Resources', 'History', 'Log', 'Tags', 'Details', 'Linked memories']) cy.contains('section h2', new RegExp(`^${h}$`)).should('exist');
    cy.get('[data-testid=memory-body]').within(() => {
      cy.get('h3, h4, h5').should('have.text', 'Deploy guide');
      cy.get('strong').should('have.text', 'carefully');
      cy.get('ul li').should('have.length', 3);
      cy.get('li.md-sub').should('have.css', 'margin-left', '20px');
      cy.get('code').should('have.text', 'npm run build');
      cy.contains('<script>window.hacked = true</script>').should('exist');
      cy.get('script').should('not.exist');
      // #1840: a table is drawn, each cell under its column's name.
      cy.get('table.md-table th').should('have.length', 2);
      cy.get('table.md-table td[data-l="Command"]').should('have.text', 'the release tag');
    });
    // At the app's narrow width the header row is out of sight and each row is a card.
    cy.viewport(400, 900);
    cy.get('table.md-table td[data-l="Command"]').should('have.css', 'display', 'block');
    cy.viewport(1280, 900);
    cy.window().should((win) => expect(win.hacked).to.eq(undefined));
    cy.contains('.mm-cnt', /of 10,000 characters/).should('exist');
    // The Log is the owner's and needs no button to show it; a line names the memory and never holds its text.
    cy.contains('button', 'Show the log').should('not.exist');
    cy.tid('memory-log').should('contain.text', 'Created deploy_guide').and('contain.text', 'Your agent').and('not.contain.text', 'Run carefully');
    cy.contains('dt', 'Project').next().should('have.text', 'shop');
    cy.contains('dt', 'Who reads it').next().should('have.text', 'You and your agents');
    cy.contains('dt', 'Written by').next().should('contain.text', 'Your agent');
    cy.contains('dt', 'Last checked').next().should('contain.text', 'Never');
    cy.contains('dt', 'Votes').next().should('have.text', '0 up, 0 down');
    cy.contains('a', 'All memories in shop').should('exist');
  });

  it('edits the tags in place, which makes a new version, and a tag opens the list of the memories that have it', () => {
    as(w, 'Alex');
    open(memoryPage(ID.deploy_guide));
    cy.get('[data-testid=memory-history] li').should('have.length', 1);
    cy.get('button[aria-label="Tag: add or remove tags for this memory"]').click();
    cy.get('input[aria-label="Tags for this memory"]').type('release{enter}');
    cy.contains('button', 'Save tags').click();
    cy.get('.mm-tags').contains('button.chip', 'release').should('exist');
    told('Tags changed', 'ops, release on deploy_guide. That is a new version of the memory.');
    cy.get('[data-testid=memory-history] li').should('have.length', 2);
    cy.get('.mm-tags').contains('button.chip', 'ops').click();
    cy.location('hash').should('contain', 'tag=ops');
    cy.get('#mm-q').should('have.value', '#ops');
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 1).and('contain.text', 'deploy_guide');
  });

  it('adds a resource, opens it, edits it and deletes it after a question, each a new version', () => {
    as(w, 'Alex');
    open(memoryPage(ID.deploy_guide));
    section('Resources').should('contain.text', 'No resources.');
    cy.contains('button', 'Add a resource').click();
    cy.get('#r-name').type('bad name');
    cy.get('#r-body').type('Check the logs.\nTell the team.');
    cy.contains('button', 'Add resource').click();
    cy.get('#err-rname').should('contain.text', 'Use letters, digits, ., _ and - in a name.');
    cy.get('#r-name').clear().type('checklist');
    cy.get('#r-desc').type('Open before a deploy');
    cy.contains('button', 'Add resource').click();
    told('Resource added', 'checklist. That is a new version of the memory.');
    section('Resources').contains('li', 'checklist').should('contain.text', 'Open before a deploy');
    section('Resources').should('contain.text', '1 of 10.');
    section('Resources').contains('li', 'checklist').contains('button', 'Open').click();
    section('Resources').find('.mm-rbody').should('contain.text', 'Tell the team.');
    section('Resources').contains('li', 'checklist').contains('button', 'Hide').click();
    section('Resources').find('.mm-rbody').should('not.exist');
    cy.get('button[aria-label="Edit checklist"]').click();
    cy.get('#r-body').clear().type('Check the logs twice.');
    cy.contains('button', 'Save resource').click();
    told('Resource saved', 'checklist. That is a new version of the memory.');
    section('Resources').contains('li', 'checklist').contains('button', 'Open').click();
    section('Resources').find('.mm-rbody').should('contain.text', 'Check the logs twice.');
    cy.get('button[aria-label="Delete checklist"]').click();
    cy.get('[role=alertdialog] h2').should('have.text', 'Delete the resource checklist?');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    section('Resources').should('contain.text', 'checklist');
    cy.get('button[aria-label="Delete checklist"]').click();
    cy.contains('[role=alertdialog] button', 'Delete resource').click();
    told('Resource deleted', 'checklist is still in the earlier version in History.');
    section('Resources').should('contain.text', 'No resources.');
    cy.get('[data-testid=memory-history] li').should('have.length', 5);
  });

  it('links one memory to another, as related and as replacing it, and removes each link', () => {
    as(w, 'Alex');
    open(memoryPage(ID.deploy_guide));
    section('Linked memories').should('contain.text', 'No links.');
    cy.contains('button', 'Link a memory').click();
    cy.get('#lk-to').click();
    cy.contains('#lk-to-list [role=option]', 'rollback_steps').click();
    cy.contains('button', 'Add link').click();
    told('Link added', 'deploy_guide is related to rollback_steps.');
    section('Linked memories').contains('li', 'rollback_steps').should('contain.text', 'Related');
    cy.get('button[aria-label="Remove the link to rollback_steps"]').click();
    told('Link removed', 'The link to rollback_steps is gone.');
    section('Linked memories').should('contain.text', 'No links.');
    cy.contains('button', 'Link a memory').click();
    cy.get('#lk-to').click();
    cy.contains('#lk-to-list [role=option]', 'rollback_steps').click();
    cy.get('#lk-kind').select('This memory replaces it');
    cy.contains('button', 'Add link').click();
    told('Link added', 'deploy_guide replaces rollback_steps.');
    section('Linked memories').contains('li', 'rollback_steps').should('contain.text', 'This memory replaces it').find('a.mm-open').click();
    cy.get('h1').should('have.text', 'rollback_steps');
    section('Linked memories').contains('li', 'deploy_guide').should('contain.text', 'It replaces this memory');
    open(memoryPage(ID.deploy_guide));
    cy.get('button[aria-label="Remove the link to rollback_steps"]').click();
    section('Linked memories').should('contain.text', 'No links.');
  });

  it('votes up and takes it back, votes down with a reason that includes Not relevant, and says each in a notice', () => {
    as(w, 'Alex');
    open(memoryPage(ID.deploy_guide));
    cy.contains('button', 'Vote up').should('have.attr', 'aria-pressed', 'false').click().should('have.attr', 'aria-pressed', 'true');
    told('Promoted', 'deploy_guide moves up in searches.');
    cy.contains('dt', 'Votes').next().should('have.text', '1 up, 0 down');
    cy.contains('button', 'Vote up').click().should('have.attr', 'aria-pressed', 'false');
    told('Vote taken back', 'What is left of your vote is taken back.');
    cy.contains('dt', 'Votes').next().should('have.text', '0 up, 0 down');
    cy.contains('button', 'Vote down…').click();
    cy.get('[role=dialog] h2').should('have.text', 'Vote down deploy_guide');
    cy.get('[role=dialog] fieldset legend').should('have.text', 'Why?');
    cy.get('[role=dialog] label.mm-choice').then(($l) => expect([...$l].map((l) => l.querySelector('.mm-titled').firstChild.textContent)).to.deep.eq(['Wrong', 'Outdated', 'Unsafe', 'Not relevant']));
    cy.contains('[role=dialog] label', 'Not relevant').find('input').should('be.checked');
    cy.contains('[role=dialog] label', 'Not relevant').should('contain.text', 'Fine, but not useful here. It counts for less.');
    cy.contains('[role=dialog] .sfoot button', 'Vote down').click();
    cy.get('[role=dialog]').should('not.exist');
    told('Voted down', 'Counted lightly, and left out of your later searches in that session.');
    cy.contains('dt', 'Votes').next().should('have.text', '0 up, 1 down');
    cy.contains('button', 'Vote down…').should('have.attr', 'aria-pressed', 'true').click();
    told('Vote taken back', 'What is left of your vote is taken back.');
    cy.contains('dt', 'Votes').next().should('have.text', '0 up, 0 down');
    cy.contains('button', 'Vote down…').click();
    cy.contains('[role=dialog] label', 'Outdated').find('input').check();
    cy.contains('[role=dialog] .sfoot button', 'Vote down').click();
    told('Voted down', 'It moves down in searches.');
    cy.contains('button', 'Vote down…').click();
    told('Vote taken back', 'What is left of your vote is taken back.');
  });

  it('reads each version from History, compares it with the current one and restores it after a question', () => {
    as(w, 'Alex');
    open(memoryPage(ID.deploy_guide));
    cy.contains('button', 'Edit').click();
    cy.get('#e-body').clear().type('A shorter guide.');
    cy.contains('button', 'Save changes').click();
    cy.get('[data-testid=memory-body]').should('have.text', 'A shorter guide.');
    const rows = () => cy.get('[data-testid=memory-history] li');
    // Each row says what the version changed, as the server words it.
    rows().should('have.length', 6);
    rows().eq(0).should('contain.text', 'Edited in the console').and('contain.text', 'Current');
    rows().eq(2).should('contain.text', 'Resource checklist changed');
    rows().eq(3).should('contain.text', 'Resource checklist added');
    rows().eq(4).should('contain.text', 'Tags added release');
    rows().eq(5).should('contain.text', 'First version');
    // View opens the version's text, and Changes compares it with the current version.
    rows().last().contains('button', 'View').click();
    cy.get('[role=dialog] h2').should('have.text', 'First version');
    cy.tid('version-text').should('contain.text', 'Deploy guide').and('contain.text', 'Run carefully.');
    cy.contains('[role=dialog] button', 'Changes').click();
    cy.tid('version-diff').should('contain.text', 'A shorter guide.');
    cy.contains('[role=dialog] button', 'Close').click();
    cy.get('[role=dialog]').should('not.exist');
    // The current version has View and no Compare; an earlier one has both.
    rows().first().should('not.contain.text', 'Compare with current');
    rows().last().contains('button', 'Compare with current').click();
    cy.tid('version-diff').should('contain.text', 'A shorter guide.');
    cy.contains('[role=dialog] button', 'Restore this version…').click();
    cy.get('[role=alertdialog] h2').should('have.text', 'Restore this version?');
    cy.contains('[role=alertdialog]', 'Nothing is lost: the current text stays in History.').should('exist');
    cy.contains('[role=alertdialog] button', 'Restore this version').click();
    told('Version restored', 'It is the current version now.');
    cy.get('[data-testid=memory-body]').should('contain.text', 'Deploy guide').and('contain.text', 'Run carefully.');
    rows().should('have.length', 7).first().invoke('text').should('match', /^Restored the version from [A-Z][a-z]{2} \d{1,2}/);
  });

  it('changes the project of a personal memory from its page, and Global holds only a user or feedback memory', () => {
    as(w, 'Alex');
    open(memoryPage(ID.deploy_guide));
    cy.contains('button', 'Change project…').click();
    cy.get('[role=dialog] h2').should('have.text', 'Change the project of deploy_guide');
    cy.get('[role=dialog]').should('contain.text', 'Only your own personal memory can change project. Agents in shop stop getting it.');
    cy.get('#mv').click();
    cy.contains('#mv-list [role=option]', 'Global').click();
    cy.contains('[role=dialog] button', 'Move').click();
    cy.get('[role=dialog]').should('not.exist');
    told('Moved', 'deploy_guide is in Global now.');
    cy.contains('dt', 'Project').next().should('have.text', 'Global');
    cy.contains('a', 'All memories in Global').should('exist');
    // A Global memory has no Share…, and says why in a tip; it can be submitted to a project instead.
    cy.tid('memory-share').should('not.exist');
    cy.tid('memory-offer-global').should('contain.text', 'A Global memory cannot be offered to a member, because it is about you.');
  });

  it('submits a Global memory to a project: the button waits for a project to be picked, and the request is told in a notice', () => {
    as(w, 'Alex');
    open(memoryPage(ID.my_taste));
    cy.tid('memory-submit').should('have.text', 'Submit to a project…').click();
    cy.get('[role=dialog] h2').should('have.text', 'Submit to a project');
    cy.contains('[role=dialog] button', 'Submit a copy').should('have.attr', 'aria-disabled', 'true');
    cy.get('[role=dialog] input[role=combobox]').type('shop');
    cy.contains('[role=dialog] [role=option]', 'shop').click();
    cy.get('[role=dialog] h2').should('have.text', 'Submit to shop');
    cy.tid('submit-copy').should('have.text', 'Short answers.');
    cy.contains('[role=dialog] button', 'Submit a copy').should('not.have.attr', 'aria-disabled');
    cy.contains('[role=dialog] button', 'Submit a copy').click();
    cy.get('[role=dialog]').should('not.exist');
    told('Request sent', 'my_taste is unchanged.');
  });

  it("shows a member a project memory with Copy to my memories, the votes and no Edit, Log or Share, and the copy is the member's own", () => {
    as(w, 'Sam');
    open(memoryPage(ID.team));
    cy.get('h1').should('have.text', 'team_rules');
    cy.tid('memory-copy').should('have.text', 'Copy to my memories').and('have.class', 'pri');
    cy.contains('button', 'Vote up').should('be.visible');
    cy.contains('button', 'Vote down…').should('be.visible');
    cy.contains('button', 'Edit').should('not.exist');
    cy.tid('memory-share').should('not.exist');
    cy.contains('section h2', /^Log$/).should('not.exist');
    cy.tid('memory-copy').click();
    told('Copied to your memories', 'Your own personal copy of team_rules is in shop.');
    cy.openNotices().contains('.cnote', 'Copied to your memories').contains('a', 'Open it').click();
    cy.get('h1').should('have.text', 'team_rules');
    cy.contains('dt', 'Who reads it').next().should('have.text', 'You and your agents');
    cy.contains('button', 'Edit').should('be.visible');
    cy.tid('memory-copy').should('not.exist');
  });

  it('has no accessibility violations and no sideways scroll at 1440 px and 400 px, with its sections open', () => {
    for (const px of [1440, 400]) {
      cy.atWidth(px);
      as(w, 'Alex');
      open(memoryPage(ID.rollback_steps));
      cy.get('h1').should('have.text', 'rollback_steps');
      cy.tid('memory-log').should('exist');
      cy.checkA11y();
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${px}`).to.be.at.most(px));
      cy.contains('button', 'Vote down…').click();
      cy.get('[role=dialog]').should('exist');
      cy.checkA11y();
      cy.contains('[role=dialog] button', 'Cancel').click();
    }
  });
});
