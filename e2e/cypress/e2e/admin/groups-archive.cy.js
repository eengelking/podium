// SPEC 8.1 and 13.13, DECISIONS 88 and 83 (#1433), Admin > Groups and Archived channels once deleting a group archives it and its people stay in it: the corrected help of Manage groups and its archive note,
// the delete dialog's words for a group with a channel and for one with none (a one-person group has no channel, and says it can still be unarchived), the Archived channels row of a group with no channel
// ("a group with no channel", no archiver, no messages) and its unarchive, and one Admin log entry per archive with no entry per person.
// Order: the tests below are one story on one server (the file resets it once, in `before`): each reads what the one before it left.

const ADMIN = { 'X-Podium-Admin': '1' };
const TRIO = 'trio-crew';
const SOLO = 'solo-crew';

let trioId;
let soloId;

const admin = (method, url, body) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, body, failOnStatusCode: false, log: false });
const dialog = () => cy.get('[role=dialog]');
const archivedTable = () => cy.get('table[aria-label="Archived channels"]');
const logRows = (words) => cy.get('[aria-label="Admin log"] tbody tr').filter((_, tr) => tr.textContent.includes(words));

describe('admin: deleting a group archives it', () => {
  before(() => {
    cy.resetServer();
    for (const name of ['Ann', 'Bob', 'Cy', 'Dee']) cy.addPerson(name);
    admin('POST', '/groups', { name: TRIO }).its('body.id').then((id) => { trioId = id; });
    admin('POST', '/groups', { name: SOLO }).its('body.id').then((id) => { soloId = id; });
    cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows', { log: false }).then((rows) => {
      for (const name of ['Ann', 'Bob', 'Cy']) admin('PUT', `/people/${rows.find((r) => r.name === name).id}/groups/${trioId}`).its('status').should('eq', 200);
      admin('PUT', `/people/${rows.find((r) => r.name === 'Dee').id}/groups/${soloId}`).its('status').should('eq', 200);
    });
  });

  it('says on Manage groups that deleting a group archives it and its people stay in it, and that an archive is one Admin log entry', () => {
    cy.openAdmin('Groups');
    cy.contains('Deleting a group archives it. Its people stay in it, and it gives them no access to its projects while it is archived.');
    cy.contains('A group you delete is archived and listed in Archived channels, where an Admin can unarchive it. That holds for a group with no channel too. Each archive is one entry in the Admin log.');
    cy.get('body').should('not.contain.text', 'Deleting a group takes its people out of it.');
  });

  it('asks about a group with a channel in the words of an archive: its people stay in it, its channel is archived with it', () => {
    cy.openAdmin('Groups');
    cy.get(`button[aria-label="Delete the group ${TRIO}"]`).click();
    dialog().should('contain.text', 'Deleting it archives it. Its 3 people stay in it.').and('contain.text', 'While it is archived it gives them no access to its projects, and all of them are in no group.').and('contain.text', 'The archive is one entry in the Admin log.');
    dialog().should('contain.text', 'Its channel is archived with it, and keeps its messages. An Admin can unarchive it from Archived channels.').and('not.contain.text', 'It has no channel');
    dialog().should('not.contain.text', 'leave it').and('not.contain.text', 'Each removal is recorded');
    dialog().contains('button', 'Cancel').click();
    dialog().should('not.exist');
  });

  it('says a one-person group has no channel and can still be unarchived, then archives it with one Admin log entry and none for its person', () => {
    cy.openAdmin('Groups');
    cy.get(`button[aria-label="Delete the group ${SOLO}"]`).click();
    dialog().should('contain.text', 'Deleting it archives it. Its 1 person stays in it.').and('contain.text', 'and they are in no group.').and('contain.text', 'It has no channel, and it can still be unarchived from Archived channels.').and('contain.text', 'The archive is one entry in the Admin log.');
    dialog().should('not.contain.text', 'Its channel is archived with it');
    dialog().contains('button', 'Delete group').click();
    dialog().should('not.exist');
    cy.get(`button[aria-label="Delete the group ${SOLO}"]`).should('not.exist');
    cy.adminPage('Admin log');
    logRows(`Deleted the group ${SOLO}`).should('have.length', 1);
    cy.get('[aria-label="Admin log"]').should('not.contain.text', `Dee removed from ${SOLO}`);
  });

  it('lists the group with no channel in Archived channels with no archiver and no messages, and unarchives it', () => {
    cy.openAdmin('Archived channels');
    archivedTable().contains('tbody tr', SOLO).within(() => {
      cy.get('td').eq(2).should('contain.text', 'a group with no channel').and('not.contain.text', 'by ');
      cy.get('td').eq(3).should('have.text', '1');
      cy.get('td').eq(4).should('have.text', '0');
    });
    archivedTable().contains('tbody tr', SOLO).find('summary').scrollIntoView().click();
    archivedTable().contains('tbody tr', SOLO).find('details').should('have.attr', 'open');
    cy.contains('details[open] .mi', 'Unarchive').click({ force: true });
    dialog().contains('button', 'Unarchive channel').click();
    dialog().should('not.exist');
    // Nothing else is archived (the trio's delete was cancelled), so the page says so.
    cy.contains('No archived channels.');
    cy.contains(`${SOLO} is unarchived.`);
    cy.adminPage('Groups');
    cy.get(`button[aria-label="Delete the group ${SOLO}"]`).should('exist');
    cy.adminPage('Admin log');
    logRows(`Unarchived the channel ${SOLO}`).should('have.length', 1);
  });
});
