// SPEC 13.3 and 13.11, Admin > Memory projects (#1396): a project made by a typed name, its repository names (add, move, remove, a name belonging to one project, the last name kept),
// the groups that make its members, the maintainers (an Admin who is a member is one), a rename and a deletion, each in the Admin log.
// Order: the tests below run in order on one server, and a later one reads what an earlier one left (named where it matters); the file resets the server once, in `before`.
import { seeded } from '../../../support/commands';

const H_ADMIN = { 'X-Podium-Admin': '1' };
const table = (label) => cy.get(`table[aria-label="${label}"]`);
/** A project's repository names, groups and maintainers are lists of rows. */
const rows = (label) => cy.get(`ul[aria-label="${label}"]`);
/** Types into a search-to-pick and picks the entry with this name. */
const pick = (input, name) => {
  cy.get(input).type(name);
  cy.contains('[role=option]', name).click();
};
const manage = (name) => cy.get(`button[aria-label="Manage ${name}"]`).click();
const yes = () => cy.tid('project-confirm-yes').click();

describe('admin: memory projects', () => {
  before(() => cy.resetServer());
  beforeEach(() => cy.openAdmin('Memory projects'));

  it('is the Memories group of the side menu and says what an empty list means', () => {
    cy.get('nav[aria-label="Admin sections"]').find('[role=group][aria-label="Memories"]').should('contain.text', 'Memory projects');
    cy.get('h1').should('have.text', 'Memory projects');
    cy.tid('projects-empty').should('contain.text', 'No projects yet');
  });

  it('adds a project by a typed name, refuses a bad name and a name that is taken, and lists the repository name under it', () => {
    cy.get('#project-new').type('bad name');
    cy.tid('project-add').click();
    cy.contains('#project-new-e', 'Use letters, digits and hyphens only, 1 to 60 of them.');
    cy.get('#project-new').clear().type('Shop');
    cy.tid('project-add').click();
    table('Memory projects').contains('tr', 'Shop').should('contain.text', 'No maintainer');
    cy.get('#project-new').should('have.value', '');
    // Names are compared without regard to case.
    cy.get('#project-new').type('shop');
    cy.tid('project-add').click();
    cy.get('#project-new-e').should('contain.text', 'belongs to the project Shop');
    cy.get('#project-new').clear().type('docs');
    cy.tid('project-add').click();
    table('Memory projects').find('tbody tr').should('have.length', 2);
    // The columns are the mockup's (#1681): no Members count, a Requests count, and Manage beside Memories on each row.
    table('Memory projects').find('thead th').then(($th) => expect([...$th].map((t) => t.textContent.replace(/[↑↓]/g, '').trim())).to.deep.equal(['Project', 'Groups', 'Maintainers', 'Memories', 'Requests', 'Actions']));
    table('Memory projects').contains('tr', 'Shop').find('td[data-l="Requests"]').should('contain.text', '0');
    // The Memories button of a row names a dialog for an Admin who is not a member (the read itself is in projectFlags.cy.js, which signs in as a person).
    cy.get('button[aria-label="Open Shop\'s memories"]').should('have.attr', 'aria-haspopup', 'dialog');
    cy.contains('Its memories are: if you are not a member, opening them tells the maintainers.');
  });

  it('adds a repository name, refuses one another project has, moves one and keeps a project its last name', () => {
    manage('Shop');
    cy.get('h1').should('have.text', 'Shop');
    // The project's only name cannot be moved or removed.
    cy.get('button[aria-label="Remove the name Shop"]').should('be.disabled');
    cy.get('#project-new-name').type('shop-web');
    cy.tid('project-add-name').click();
    rows('Repository names').should('contain.text', 'shop-web');
    cy.get('button[aria-label="Remove the name Shop"]').should('not.be.disabled');
    cy.get('#project-new-name').type('SHOP-WEB');
    cy.tid('project-add-name').click();
    rows('Repository names').find('li').should('have.length', 2);
    // Move shop-web to docs.
    cy.get('button[aria-label="Move shop-web to another project"]').click();
    cy.get('#project-move').click().type('docs');
    cy.contains('[role=option]', 'docs').click();
    cy.tid('project-move-yes').click();
    rows('Repository names').should('not.contain.text', 'shop-web');
    cy.tid('project-back').click();
    table('Memory projects').contains('tr', 'docs').should('contain.text', 'docs, shop-web');
    // A name belongs to one project: adding it to Shop again is refused, in the server's words.
    manage('Shop');
    cy.get('#project-new-name').type('shop-web');
    cy.tid('project-add-name').click();
    cy.tid('project-error').should('contain.text', 'shop-web');
  });

  it('assigns a group, so its people are the members, and removes it after asking', () => {
    cy.request({ method: 'POST', url: '/api/admin/groups', headers: H_ADMIN, body: { name: 'crew' } }).then((g) => {
      const id = g.body.group?.id ?? g.body.id;
      cy.request({ method: 'PUT', url: `/api/admin/people/${seeded().people.Ed.id}/groups/${id}`, headers: H_ADMIN }).its('status').should('eq', 200);
    });
    manage('Shop');
    cy.tid('project-no-groups').should('contain.text', 'No group assigned');
    pick('#project-group', 'crew');
    // The line under the group counts the people in it and names them.
    rows('Assigned groups').contains('li', 'crew').should('contain.text', '1 person: Ed');
    cy.contains('You are not a member of this project.');
    // The summary row counts the group's one person as the project's one member (#1681).
    // Its five tiles are the mockup's, in its order; a project with no memory has none kept, none flagged and none in Recently deleted.
    cy.tid('project-counts').should('have.text', '0Memories0Requests waiting0Flagged0Recently deleted1Members');
    // The same group again is greyed in the list.
    cy.get('#project-group').click().type('crew');
    cy.contains('[role=option]', 'Already assigned');
    cy.get('#project-group').type('{esc}');
  });

  it('appoints a maintainer among the members, and removes one after asking', () => {
    manage('Shop');
    cy.tid('project-no-maintainer').should('contain.text', 'No maintainer.');
    pick('#project-maintainer', 'Ed');
    rows('Maintainers').contains('li', 'Ed').should('contain.text', 'Appointed').and('contain.text', 'In crew');
    cy.tid('project-no-maintainer').should('not.exist');
    cy.get('button[aria-label="Remove Ed as a maintainer"]').click();
    cy.get('[role=alertdialog]').should('contain.text', 'They stay a member of Shop');
    yes();
    cy.tid('project-no-maintainer').should('exist');
    // Take the group off, and the project has no member to appoint.
    cy.get('button[aria-label="Remove the crew group"]').click();
    cy.get('[role=alertdialog]').should('contain.text', 'stop being members of Shop');
    yes();
    cy.tid('project-no-groups').should('exist');
    cy.get('#project-maintainer').should('be.disabled');
    cy.contains('Assign a group first. A maintainer is a member.');
  });

  it('renames a project and keeps its repository names', () => {
    manage('Shop');
    cy.tid('project-rename').click();
    cy.get('#project-rename').clear().type('bad name');
    cy.contains('[role=dialog] button', 'Rename').click();
    cy.contains('[role=dialog]', 'Use letters, digits and hyphens only');
    cy.get('#project-rename').clear().type('storefront');
    cy.contains('[role=dialog] button', 'Rename').click();
    cy.get('h1').should('have.text', 'storefront');
    rows('Repository names').should('contain.text', 'Shop');
  });

  it('deletes a project after asking, and records each change in the Admin log', () => {
    manage('storefront');
    cy.tid('project-delete').click();
    cy.get('[role=alertdialog]').should('contain.text', 'It holds no memory.');
    yes();
    table('Memory projects').should('not.contain.text', 'storefront');
    cy.adminPage('Admin log');
    cy.get('table').should('contain.text', 'Created the project Shop').and('contain.text', 'Renamed the project Shop to storefront').and('contain.text', 'Deleted the project storefront').and('contain.text', 'Assigned the project Shop to the group crew');
  });
});
