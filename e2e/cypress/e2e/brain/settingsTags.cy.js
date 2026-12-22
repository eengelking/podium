// SPEC 13.8, Settings > Tags of My memories (#1689, mockup/podium-align-my-memories.html section 30): every tag of the memories the person reads with how many are theirs and how many others', the count on the menu, Find a tag,
// a tag opening the list that has it, rename in place (with its errors), the merge question and its warning, Delete…, and that a project memory another member wrote keeps its tags. Alex maintains the project `shop`, as
// does Sam, who writes there too.
// Order: the tests run in order on one server and a later one reads what an earlier one changed; the file resets it once, in `before`.
import { makeProject, admin, as, send, otherCall, BRAIN } from '../../../support/projectBrain';

describe('My memories: Settings > Tags', () => {
  const H = { 'X-Podium-Respond': '1' };
  const PAGE = '#/me/memories/settings/tags';
  const NAV = 'nav[aria-label="My memories"]';
  const ids = {};
  let world;
  let sid;

  const page = (who = 'Alex') => {
    as(world, who);
    cy.openConsole(PAGE);
    cy.get('h1').should('have.text', 'Tags');
  };
  const row = (tag) => cy.get(`[data-testid=tags-list] button[aria-label="Show memories tagged ${tag}"]`).closest('tr');
  const tagRows = (want) =>
    cy.get('[data-testid=tags-list] tbody tr').should(($tr) =>
      expect([...$tr].map((tr) => [tr.cells[0].textContent, tr.cells[1].textContent, tr.cells[2].textContent, tr.cells[3].textContent])).to.deep.eq(want),
    );
  const navCount = (n) => cy.get(NAV).contains('a', 'Tags').find('.n').should('have.text', String(n));
  const tagsOf = (name, want) => cy.request(`${BRAIN}/memories/${ids[name]}`).its('body.memory.tags').should((tags) => expect([...tags].sort()).to.deep.eq(want));
  const save = (name, tags) =>
    cy.asReporter('POST', `/api/fleet/sessions/${sid}/brain/memories`, { type: 'feedback', name, description: `About ${name}`, body: `The body of ${name}.`, tags, global: true, anyway: true }, 'Alex').then((res) => {
      expect(res.status, JSON.stringify(res.body)).to.eq(201);
      ids[name] = res.body.id;
    });
  const projectMemory = (name, tags) => ({ type: 'feedback', name, description: `About ${name}`, body: `The body of ${name}.`, tags });

  before(() => {
    cy.resetServer().then((m) => {
      sid = m.sessions.alex;
    });
    cy.setFlags({ brain: true });
    world = makeProject(['Sam'], { maintainer: true });
    cy.then(() => admin('PUT', `/brain/projects/${world.pid}/maintainers/${world.ids.Sam}`).its('status').should('eq', 200));
  });

  it('says there is no tag yet, with a count of 0 on the menu', () => {
    page();
    cy.contains('No tags yet').should('exist');
    cy.contains('Add a tag to a memory, on its page or in its row, and it shows here.').should('exist');
    navCount(0);
  });

  it('lists every tag with how many memories are yours and others\', their projects, and no buttons on a tag only others have', () => {
    cy.signIn('Alex');
    cy.request(`${BRAIN}/access`).its('body.reporters').then((rs) => {
      const alex = rs.find((r) => r.machine === 'alex-laptop');
      cy.request({ method: 'PUT', url: `${BRAIN}/access/${encodeURIComponent(alex.key)}`, headers: H, body: { mode: 'sync', access: 'readwrite' } }).its('status').should('eq', 200);
    });
    save('tabs-rule', ['tabs', 'style']);
    save('spaces-rule', ['style', 'spaces']);
    cy.then(() => send('POST', `/projects/${world.pid}/memories`, projectMemory('deploy-rule', ['style', 'deploy'])).then((res) => {
      expect(res.status, JSON.stringify(res.body)).to.eq(201);
      ids['deploy-rule'] = res.body.memoryId;
    }));
    cy.then(() => otherCall(world, 'Sam', 'POST', `/projects/${world.pid}/memories`, projectMemory('sams-rule', ['style', 'sams-tag'])).then((res) => {
      expect(res.status, JSON.stringify(res.body)).to.eq(201);
      ids['sams-rule'] = res.body.memoryId;
    }));
    page();
    cy.get('.apage').should('contain.text', 'Tags are how search finds a memory. A tag exists while a memory has it. Renaming or deleting one here changes every memory of yours that has it, and each change is a new version.');
    cy.get('[data-testid=tags-list] thead th').should(($th) => expect([...$th].map((t) => t.textContent)).to.deep.eq(['Tag', 'Yours', 'By others', 'Projects', 'Actions']));
    // The most used tag first, then by name.
    tagRows([
      ['style', '3', '1', 'shop, Global'],
      ['deploy', '1', '0', 'shop'],
      ['sams-tag', '0', '1', 'shop'],
      ['spaces', '1', '0', 'Global'],
      ['tabs', '1', '0', 'Global'],
    ]);
    cy.get('.apage').should('contain.text', '5 tags. To add one, add it to a memory.').and('contain.text', 'A tag on a project memory another member wrote is theirs, so a rename or delete here leaves it as it is.');
    navCount(5);
    row('sams-tag').should('contain.text', "Only on others' memories").find('button').should('have.length', 1);
    row('style').find('button[aria-label="Rename style"]').should('exist');
    row('style').find('button[aria-label="Delete style"]').should('have.text', 'Delete…');
  });

  it('narrows with Find a tag, and a tag opens the list that has it with the search box focused', () => {
    page();
    cy.get('#tg-q').type('SPA');
    tagRows([['spaces', '1', '0', 'Global']]);
    cy.get('#tg-q').clear().type('zz');
    cy.get('[data-testid=tags-list]').should('contain.text', 'No tag has “zz” in it.');
    cy.get('#tg-q').clear();
    row('deploy').find('button[aria-label="Show memories tagged deploy"]').click();
    cy.location('hash').should('match', new RegExp(`^#/me/memories/project/${world.pid}(\\?|$)`));
    cy.get('#mm-q').should('have.value', '#deploy').and('have.focus');
    cy.get('[data-testid=memory-list] tbody tr').should('have.length', 1).and('contain.text', 'deploy-rule');
  });

  it('refuses a name that is not a tag, keeps it on Esc, and renames to a free name with a new version', () => {
    page();
    row('spaces').find('button[aria-label="Rename spaces"]').click();
    cy.get('#ren-in').should('have.value', 'spaces').and('have.focus');
    cy.get('[data-testid=tags-list]').should('contain.text', 'Lowercase letters, digits and -, at most 40 characters. A name in use merges the two.');
    cy.get('#ren-in').clear().type('two words{enter}');
    cy.get('#ren-err').should('have.text', 'A tag uses only a to z, 0 to 9 and -, 1 to 40 of them.');
    cy.get('#ren-in').clear().type(`${'a'.repeat(41)}{enter}`);
    cy.get('#ren-err').should('have.text', 'That has 41 characters. A tag is at most 40.');
    cy.get('#ren-in').type('{esc}');
    cy.get('#ren-in').should('not.exist');
    row('spaces').find('button[aria-label="Rename spaces"]').should('have.focus').click();
    cy.get('#ren-in').clear().type('indent{enter}');
    cy.openNotices().contains('.cnote', 'Tag renamed').should('contain.text', 'spaces is now indent on 1 of your memories.');
    cy.closeNotices();
    row('indent').should('exist');
    cy.get('[data-testid=tags-list]').should('not.contain.text', 'spaces');
    tagsOf('spaces-rule', ['indent', 'style']);
    cy.request(`${BRAIN}/memories/${ids['spaces-rule']}`).its('body.versions').should('have.length', 2);
  });

  it('asks before it merges two tags, warning it cannot be reversed, and merges on yes', () => {
    page();
    row('tabs').find('button[aria-label="Rename tabs"]').click();
    cy.get('#ren-in').clear().type('style{enter}');
    cy.get('[role=alertdialog]')
      .should('contain.text', 'Merge tabs into style?')
      .and('contain.text', 'style is already in use. 1 of your memories with tabs get style instead, each as a new version.')
      .and('contain.text', 'Merging tabs into style cannot be reversed. The two tags become one, and they cannot be told apart again.');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.get('#ren-in').should('have.value', 'style');
    tagsOf('tabs-rule', ['style', 'tabs']);
    cy.get('#ren-in').type('{enter}');
    cy.contains('[role=alertdialog] button', 'Merge into style').click();
    cy.openNotices().contains('.cnote', 'Tags merged').should('contain.text', 'tabs is now style on 1 of your memories.');
    cy.closeNotices();
    cy.get('[data-testid=tags-list]').should('not.contain.text', 'tabs');
    navCount(4);
    tagsOf('tabs-rule', ['style']);
  });

  it('deletes a tag from your memories only, after saying how many, and another member\'s keeps it', () => {
    page();
    row('style').find('button[aria-label="Delete style"]').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Delete the tag style?').and('contain.text', "It comes off 3 of your memories, each as a new version. Other members' memories keep it.");
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    row('style').find('button[aria-label="Delete style"]').should('have.focus').click();
    cy.contains('[role=alertdialog] button', 'Delete tag').click();
    cy.openNotices().contains('.cnote', 'Tag deleted').should('contain.text', 'style is off 3 of your memories.');
    cy.closeNotices();
    row('style').should('contain.text', "Only on others' memories");
    tagRows([
      ['deploy', '1', '0', 'shop'],
      ['indent', '1', '0', 'Global'],
      ['sams-tag', '0', '1', 'shop'],
      ['style', '0', '1', 'shop'],
    ]);
    tagsOf('tabs-rule', []);
    tagsOf('spaces-rule', ['indent']);
    tagsOf('deploy-rule', ['deploy']);
    tagsOf('sams-rule', ['sams-tag', 'style']);
  });

  it('has no sideways scroll and no accessibility violations at 1440 px and at 400 px', () => {
    for (const w of [1440, 400]) {
      cy.atWidth(w);
      page();
      cy.get('[data-testid=tags-list] tbody tr').should('have.length', 4);
      cy.document().should((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${w}`).to.be.at.most(w));
      cy.checkA11y();
    }
  });

  it('shows another person only the tags of what they may read, and refuses the admin secret', () => {
    cy.signIn('Ed');
    cy.request(`${BRAIN}/tags`).its('body.tags').should('have.length', 0);
    cy.signIn('Admin');
    cy.request({ url: `${BRAIN}/tags`, failOnStatusCode: false }).its('status').should('eq', 403);
  });
});
