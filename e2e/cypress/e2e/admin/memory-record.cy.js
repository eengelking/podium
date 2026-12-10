// SPEC 13.13, Admin > Memories > Memory record (#1433, mockup/podium-memory-notices.html view 5): the second page of the Memories group, with its lead and what it says while no join, read and leave alert
// has happened. Not asserted here: a row of the record, because an alert needs an Admin's read of a project's memories, and no spec can put a memory in a project (the alert's words and its record are in
// `server/src/admin/accessAlerts.test.ts` and `frontend/src/fleet/admin/memoryRecord.test.tsx`).
describe('admin: memory record', () => {
  before(() => cy.resetServer());

  it('is in the Memories group after Memory projects, and says that nothing has happened yet', () => {
    cy.openAdmin('Memory record');
    cy.get('nav[aria-label="Admin sections"]').find('[role=group][aria-label="Memories"] button.navbtn').should(($b) => expect([...$b].map((b) => b.textContent.replace(/\d+$/, '').trim())).to.deep.eq(['Memory projects', 'Memory record']));
    cy.get('h1').should('have.text', 'Memory record');
    cy.contains('Every join, read and leave alert of a project, newest first. It holds names, counts and times, never the text of a memory.');
    cy.contains('Nothing has happened yet');
    cy.contains('A join, read and leave alert appears here, and stays.');
    cy.get('[data-testid="memory-record"]').should('not.exist');
  });

  it('lists nothing through the Admin route, and the route answers an Admin only', () => {
    cy.openAdmin();
    cy.request('/api/admin/brain/access-alerts').its('body').should((b) => {
      expect(b.total).to.eq(0);
      expect(b.rows).to.have.length(0);
    });
    cy.clearCookies();
    cy.request({ url: '/api/admin/brain/access-alerts', failOnStatusCode: false }).its('status').should('be.oneOf', [401, 403]);
  });
});
