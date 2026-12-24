// SPEC 6.8, DECISIONS 84 (#1394): a version is shown as one label. The e2e server is a release (its image is built with no build), so its own footer
// and About show the number alone (smoke.cy.js, about.cy.js); this spec proves the other kinds of build: a reporter that reports a development build,
// its local edits and a nightly shows the label on the session page, in Admin > Reporters and in About, and a release shows the number alone.
describe('version label: reporter builds', () => {
  before(() => cy.resetServer());

  const label = (build, nightly) => cy.readFile('/repo/package.json').then((pkg) => (nightly ? `${pkg.version}-nightly.${nightly}+${build}` : `${pkg.version}-dev+${build}`));
  const reporterCell = () => cy.contains('main#podium-main .fact', 'Reporter').find('.v');
  const open = () => {
    cy.openConsole('#/');
    cy.card('invoice').click();
    cy.get('main#podium-main h1').should('have.text', 'invoice-v2');
  };

  it('shows a release as its number alone, on the session page and in the rail footer', () => {
    open();
    cy.readFile('/repo/package.json').then((pkg) => {
      reporterCell().should('have.text', pkg.version);
      cy.get('.rail .rail-foot').should('contain.text', `Podium v${pkg.version}`).and('not.contain.text', 'Dev:');
    });
  });

  it('names a development build, with its local edits, after the number', () => {
    cy.reportAgain('invoice', {}, undefined, undefined, undefined, { build: 'a1b2c3d4' });
    open();
    label('a1b2c3d4').then((l) => reporterCell().should('have.text', l));
    cy.reportAgain('invoice', {}, undefined, undefined, undefined, { build: 'a1b2c3d4-dirty' });
    cy.readFile('/repo/package.json').then((pkg) => reporterCell().should('have.text', `${pkg.version}-dev+a1b2c3d4.dirty`));
  });

  it('names a nightly with its day, on the session page, in Admin > Reporters and in About', () => {
    cy.reportAgain('invoice', {}, undefined, undefined, undefined, { build: 'a1b2c3d4', nightly: '20261201' });
    open();
    label('a1b2c3d4', '20261201').then((l) => {
      reporterCell().should('have.text', l);
      cy.openAdmin('Reporters');
      cy.contains('table tbody tr', 'ed-mbp').should('contain.text', l);
      cy.openAdmin('About');
      cy.get('[aria-label="Reporter versions"] tbody').should('contain.text', l);
    });
  });
});
