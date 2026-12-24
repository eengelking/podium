// SPEC 8.1 My reporters (#347): requests waiting for you, your reporters, defaults and the rights grid.
// Order: the tests below run in order on one server, and a later one reads what an earlier one left (named where it matters); the file resets the server once, in `before`.
describe('my reporters', () => {
  // The page header (DECISIONS 97): the page's one h1, visible, and one description, longer only where the person's own reporters are listed.
  const LEAD = 'The machines that report your sessions to this server, and which of them may message each other.';
  const header = (lead) => {
    cy.get('main[aria-label="My reporters"] h1').should('have.length', 1).and('have.text', 'My reporters').and('not.have.class', 'vh').and('be.visible');
    cy.get('main[aria-label="My reporters"] .page-h .lead').should('have.text', lead);
  };

  context('signed in as Ed, with messaging on', () => {
    before(() => cy.resetServer({ seedArgs: '--talk' }));
    beforeEach(() => {
      cy.signIn('Ed');
      cy.openConsole('#/me/reporters');
      cy.get('h1').should('have.text', 'My reporters');
    });

    it('has a page header that says only your own reporters are listed', () => {
      header(`${LEAD} Only your own reporters are here.`);
    });

    it('shows the link in the top bar with the number waiting, and leaves it off its own page', () => {
      cy.visit('/#/');
      cy.get('#podium-top').contains('a, button', 'My reporters · 2 waiting').should('exist');
      cy.visit('/#/me/reporters');
      cy.get('#podium-top').contains('a, button', /^My reporters/).should('not.exist');
    });

    it('lists the requests waiting for you: an Admin\'s proposal and a session\'s request for access, with its reason', () => {
      cy.get('h2#pm-req-h').should('have.text', 'Waiting for you');
      cy.contains('2 requests. Nothing changes until you answer.');
      cy.get('[role=group][aria-label="A change an Admin proposes"]').should('contain.text', 'An Admin proposes that build-pi can send to ed-mbp, with approval.').and('contain.text', 'Today build-pi can only see ed-mbp.');
      cy.get('[role=group][aria-label="A request for access"]').should('contain.text', 'Tester on ci-runner-01 asks to send to build-pi.').and('contain.text', 'I need the arm64 build tested on a Raspberry Pi before the release.');
    });

    it('allows a request for access and the request leaves the list', () => {
      cy.get('[role=group][aria-label="A request for access"]').contains('button', 'Allow').click();
      cy.get('[role=group][aria-label="A request for access"]').should('not.exist');
      cy.contains('1 request.');
      // The right now stands in the grid: ci-runner-01 to build-pi, as asked ("Can send, with approval").
      cy.get('select[id="g-e2e0000ci001-e2e0000pi001"]').find(':selected').should('have.text', 'Can send, with approval');
    });

    it('accepts an Admin\'s proposed change', () => {
      cy.get('[role=group][aria-label="A change an Admin proposes"]').contains('button', 'Accept change').click();
      cy.get('[role=group][aria-label="A change an Admin proposes"]').should('not.exist');
      cy.get('select[id="g-e2e0000pi001-e2e0000mbp01"]').should('have.value', 'ask');
    });

    it('lists the three reporters of this person with machine first, then state, system, messaging, version and no live orchestrators column (#1698)', () => {
      cy.get('table.ptab tbody tr').should('have.length', 3);
      // The cells, in order: Machine, State, System, Messaging, Brain (#1395), Reporter version, Last report, Admin may respond (#1251), Memories (#1698, the mockup's order).
      cy.readFile('/repo/package.json').then((pkg) => cy.contains('table.ptab tr', 'ed-mbp').find('td').should(($td) => {
        const cell = (i) => $td.eq(i).text().trim();
        expect(cell(0)).to.contain('ed-mbp');
        expect(cell(1)).to.contain('Reporting');
        expect(cell(2)).to.contain('macOS 26.1');
        expect(cell(3)).to.contain('On');
        // The seeded server has the Admin's Brain flag off, so the word is Off and its note says why.
        expect(cell(4)).to.contain('Turned off by your Admin');
        expect(cell(5)).to.eq(pkg.version);
        expect(cell(7)).to.contain('Off');
        expect(cell(8)).to.contain('Memories');
        expect($td).to.have.length(9);
      }));
      cy.contains('table.ptab tr', 'build-pi').should('contain.text', 'Debian 12, arm64');
      // Three reporters fit one page, so there is no count line or pager under the table (#1684).
      cy.get('.apager').should('not.exist');
    });

    it('turns "Trust my own reporters" on and off', () => {
      cy.get('b#pm-trust-n').parent().parent().find('[role=switch]').as('trust');
      // The write is waited for, so the reload cannot cut it off or read the old value (#1137).
      cy.intercept('PUT', '**/peers/defaults').as('saveDefaults');
      cy.get('@trust').should('have.attr', 'aria-checked', 'false').click().should('have.attr', 'aria-checked', 'true');
      cy.wait('@saveDefaults');
      cy.reload();
      cy.get('@trust').should('have.attr', 'aria-checked', 'true').click().should('have.attr', 'aria-checked', 'false');
    });

    it('changes what to do when an orchestrator asks for access and the default for a new right', () => {
      cy.get('b#pm-ask-n').parent().parent().contains('[role=radio]', 'Allow').click().should('have.attr', 'aria-checked', 'true');
      cy.get('b#pm-ask-n').parent().parent().contains('[role=radio]', 'Ask me').click().should('have.attr', 'aria-checked', 'true');
      cy.get('b#pm-new-n').parent().parent().contains('[role=radio]', 'Without approval').click().should('have.attr', 'aria-checked', 'true');
      cy.get('b#pm-new-n').parent().parent().contains('[role=radio]', 'With approval').click();
    });

    it('keeps a limit lower than the Admin\'s and says what the Admin allows', () => {
      cy.get('#pm-lim-roundTrips').should('have.value', '10');
      cy.contains("Uses the Admin's limit, 10.");
      // The write is waited for, so the reload cannot cut it off or read the old value (#1137).
      cy.intercept('PUT', '**/peers/defaults').as('saveDefaults');
      cy.get('#pm-lim-roundTrips').clear().type('5').blur();
      cy.wait('@saveDefaults');
      cy.reload();
      cy.get('#pm-lim-roundTrips').should('have.value', '5');
      cy.get('#pm-lim-roundTrips').clear().type('10').blur();
      // The put-back is waited for too, so it cannot land in the next test (#1137).
      cy.wait('@saveDefaults');
    });

    it('changes who can message whom in the grid and keeps it over a reload', () => {
      // The write is waited for, so the reload cannot cut it off or read the old value (#1137).
      cy.intercept('PUT', '**/peers/rights').as('saveRight');
      cy.get('select[id="g-e2e0000ci001-e2e0000mbp01"]').select('Can see');
      cy.wait('@saveRight');
      cy.reload();
      cy.get('select[id="g-e2e0000ci001-e2e0000mbp01"]').find(':selected').should('contain.text', 'Can see');
    });

    it('is no taller than the window at 1440 px: the page scrolls inside itself and the grid keeps its labels', () => {
      cy.viewport(1440, 900);
      // A label for each choice in the grid, hidden from sight and left for a screen reader, which used to stretch the document to about 2220 px (#1547).
      cy.get('table.pm-grid label.vh').should('have.length.greaterThan', 3);
      cy.get('label[for="g-e2e0000mbp01-e2e0000pi001"]').should('have.text', 'ed-mbp to build-pi');
      cy.get('.apage').should(($page) => expect($page[0].scrollHeight, 'the page has more than a window of content').to.be.greaterThan($page[0].clientHeight));
      cy.document().should((doc) => expect(doc.documentElement.scrollHeight).to.be.at.most(doc.documentElement.clientHeight));
    });

    it('switches the rights view between Grid and Board', () => {
      cy.get('[role=radiogroup][aria-label=View]').contains('[role=radio]', 'Board').click().should('have.attr', 'aria-checked', 'true');
      cy.get('table.pm-grid').should('not.exist');
      cy.get('[role=radiogroup][aria-label=View]').contains('[role=radio]', 'Grid').click();
      cy.get('table.pm-grid').should('exist');
    });
  });

  context('without a person to show', () => {
    before(() => cy.resetServer());

    it('is reached only when signed in: the link is not in the bar and the page asks you to sign in', () => {
      cy.openConsole('#/');
      cy.get('#podium-top').contains('a, button', /^My reporters/).should('not.exist');
      cy.visit('/#/me/reporters');
      cy.contains('Sign in to see your reporters');
      header(LEAD);
    });

    it('says the admin secret has no reporters', () => {
      cy.signIn('Admin');
      cy.visit('/#/me/reporters');
      cy.contains('The admin secret has no reporters');
      header(LEAD);
    });

    it('says a person with no machine yet has none', () => {
      cy.addPerson('Newbie').then((p) => cy.signInAs(p));
      cy.visit('/#/me/reporters');
      cy.contains('No reporters yet');
      cy.contains('A machine shows here once it reports with your name and token.');
      header(LEAD);
    });
  });

  context('with orchestrator messaging off', () => {
    before(() => cy.resetServer({ seedArgs: '--flags none' }));
    it('says messaging is off and where to turn it on', () => {
      // Signed out, the page still says why it is empty (a person can sign in with every feature off, #684; the revoked rows are in my-reporters-revoked.cy.js).
      cy.visit('/#/me/reporters');
      cy.contains('Orchestrator messaging is off');
      cy.contains('Until then there is nothing to set here.');
      header(LEAD);
    });
  });
});
