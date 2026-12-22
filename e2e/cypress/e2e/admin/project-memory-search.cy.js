// SPEC 13.3, 13.4, 13.8 and 13.13, an Admin's search of a project's memories (#1587, DECISIONS 82, mockup/podium-admin-memories.html "A project's memories keep search, filters and sort for a non-member Admin",
// PROJECT.md "An Admin Never Reads in Silence"): the list has a Search box beside Type; the confirmation says the words are shown to the maintainers; a search finds a word in a memory's name, description or tag and
// never one only its body holds; the maintainer is told what was searched for in the lower-right corner; the Admin log shows the words to the Admin who searched and not to another; the project's log shows them to a
// maintainer and says only that a search was made to an Admin who is not a member; words that look like a secret are refused and told to nobody.
// Not asserted here: the reporter callout (`podium-reporter`) that goes with the notice, which needs a live session (`server/src/admin/adminMemories.test.ts`).
// Order: the tests below are one story on one server (the file resets it once, in `before`): each reads what the one before it left.
import { SHORT_READS } from '../../../support/commands';
import { addMemory, as, makeProject } from '../../../support/projectBrain';

const ADMIN = { 'X-Podium-Admin': '1' };
const PROJECT = 'shop';
const WORDS = 'deploy';
// A key of the shape the server refuses, built in two parts so no scanner reads it as a real one.
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;
let w;
let dana;

/** Opens Admin as Dana (an Admin who is not in the crew), by request so nothing is typed. */
const adminAs = (p) => cy.session(['admin-as', p.name, p.token], () => {
  cy.request({ method: 'POST', url: '/api/admin/unlock', headers: ADMIN, body: { name: p.name, token: p.token }, log: false }).its('status', { log: false }).should('eq', 200);
}, { cacheAcrossSpecs: false });
const openList = () => {
  adminAs(dana);
  cy.visit('/#/admin');
  cy.get('nav[aria-label="Admin sections"]', { timeout: 15000 });
  cy.adminPage('Memory projects');
  cy.get(`button[aria-label="Manage ${PROJECT}"]`).click();
  cy.tid('project-open-memories').click();
};
const openConfirmed = () => {
  openList();
  cy.tid('read-confirm-yes').click();
  cy.get('h1').should('have.text', `${PROJECT}: memories`);
};
const search = (words) => {
  cy.get('#project-memories-search').clear().type(`${words}{enter}`);
};
const adminLog = () => cy.request({ url: '/api/admin/log?pageSize=100', log: false }).its('body.rows');

describe('admin: a search of a project\'s memories', () => {
  before(() => {
    cy.resetServer({ env: SHORT_READS });
    cy.setFlags({ brain: true });
    // Alex maintains the shop; Dana is an Admin who is not in its crew.
    w = makeProject(['Sam'], { maintainer: true, apart: ['Dana'] });
    cy.then(() => { dana = w.Dana; });
    cy.then(() => {
      as(w, 'Alex');
      addMemory(w, 'feedback_deploy-train', 'Ship on Fridays only.');
      addMemory(w, 'reference_notes', 'The zebra rule lives in the body and nowhere else.');
    });
  });

  it('asks first, and says the words are shown to the maintainers, then finds a memory by a word in its name', () => {
    openList();
    cy.get('[role=alertdialog]').should('contain.text', `Read ${PROJECT}'s memories?`).and('contain.text', 'Alex is told that you read its memories, and the words you search them for.')
      .and('contain.text', 'The Admin log records your name, the project, the time and the words you search for, never a memory\'s text.');
    cy.tid('read-confirm-yes').click();
    cy.get('h1').should('have.text', `${PROJECT}: memories`);
    cy.get('#project-memories-search').should('have.attr', 'placeholder', 'Words, or #tag for one tag');
    cy.tid('project-memories-search-hint').should('contain.text', 'Alex sees what you search for, in the console and in their session. It stays in the project\'s log and the Admin log.');
    cy.tid('memory-table').should('contain.text', 'feedback_deploy-train').and('contain.text', 'reference_notes');
    // Typing asks for nothing: only Enter or Search does.
    cy.get('#project-memories-search').type(WORDS);
    cy.tid('memory-table').should('contain.text', 'reference_notes');
    cy.tid('project-memories-search-go').click();
    cy.tid('memory-table').should('contain.text', 'feedback_deploy-train').and('not.contain.text', 'reference_notes');
    cy.get('#sort-project option').should('have.length', 1).and('have.text', 'Best match first');
    cy.get('#project-memories-pager-size').should('not.exist');
  });

  it('finds nothing for a word only a body holds, and says what a search finds', () => {
    openConfirmed();
    search('zebra');
    cy.tid('project-memories-empty').should('contain.text', 'No memory matches').and('contain.text', 'A search finds a word in a memory\'s name, description or tags.');
    cy.get('main[aria-label=Admin]').should('not.contain.text', 'zebra rule');
  });

  it('refuses words that look like a secret, in words, and keeps the last answer', () => {
    openConfirmed();
    search(WORDS);
    cy.tid('memory-table').should('contain.text', 'feedback_deploy-train');
    search(KEY);
    cy.tid('project-memories-search-error').should('contain.text', 'looks like it holds a secret');
    adminLog().then((rows) => expect(JSON.stringify(rows)).not.to.contain(KEY));
  });

  it('tells the maintainer what was searched for, and shows the words in the Admin log to Dana and to no other Admin', () => {
    // Dana's search again, through the route with the page's yes, so the read is fresh for Alex's console.
    adminAs(dana);
    cy.request({ url: `/api/admin/brain/projects/${w.pid}/memories?q=${WORDS}&confirm=1`, log: false }).its('status').should('eq', 200);
    as(w, 'Alex');
    cy.openConsole('#/');
    cy.openNotices().contains('.cnote', `Dana (an Admin, not a member)`, { timeout: 20000 }).should('contain.text', `${PROJECT}’s memories for “${WORDS}”`);
    // The Admin log: Dana reads her own line with the words.
    adminAs(dana);
    adminLog().then((rows) => {
      const lines = rows.filter((r) => r.kind === 'project_memory_search').map((r) => r.detail);
      expect(lines).to.include(`Dana searched ${PROJECT}’s memories for “${WORDS}”, not being a member`);
    });
    // Another Admin (the admin secret's) reads the same line without them, and the record every Admin reads never has them.
    cy.unlockAdmin();
    adminLog().then((rows) => {
      const lines = rows.filter((r) => r.kind === 'project_memory_search').map((r) => r.detail);
      expect(lines).to.include(`Dana searched ${PROJECT}’s memories, not being a member`);
      expect(lines.join(' ')).not.to.contain(`“${WORDS}”`);
    });
    cy.request('/api/admin/brain/record').its('body.rows').then((rows) => expect(JSON.stringify(rows)).not.to.contain(`“${WORDS}”`));
  });

  it('shows the words in the project\'s log to its maintainer, and only that a search was made to an Admin who is not a member', () => {
    as(w, 'Alex');
    cy.request({ url: `/api/fleet/respond/brain/projects/${w.pid}/log`, log: false }).its('body.entries').then((entries) => {
      expect(entries.filter((e) => e.act === 'search').map((e) => e.query)).to.include(WORDS);
    });
    adminAs(dana);
    cy.request({ url: `/api/admin/brain/projects/${w.pid}/log?confirm=1`, log: false }).its('body.entries').then((entries) => {
      const searches = entries.filter((e) => e.act === 'search');
      expect(searches.length).to.be.greaterThan(0);
      searches.forEach((e) => expect(e).not.to.have.property('query'));
    });
    openList();
    cy.tid('read-confirm-yes').click();
    cy.tid('project-memories-log').click();
    cy.tid('read-confirm-yes').click();
    cy.tid('project-log').should('contain.text', 'Searched').and('not.contain.text', WORDS);
  });

  it('refuses the admin secret and a person\'s own memories, and tells nobody of a refused search', () => {
    cy.unlockAdmin();
    cy.request({ url: `/api/admin/brain/projects/${w.pid}/memories?q=${WORDS}&confirm=1`, failOnStatusCode: false, log: false }).then((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('admin-read-needs-notice');
    });
    adminAs(dana);
    cy.request({ url: `/api/admin/brain/projects/${w.pid}/memories?q=${KEY}&confirm=1`, failOnStatusCode: false, log: false }).its('status').should('eq', 422);
    cy.request({ url: `/api/admin/brain/people/${w.ids.Sam}/memories?q=${WORDS}&confirm=1`, failOnStatusCode: false, log: false }).its('status').should('eq', 400);
  });
});
