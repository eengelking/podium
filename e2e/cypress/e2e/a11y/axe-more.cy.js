// More axe (color-contrast and target-size included): the orchestrator page, the dialogs, and every Admin page.
describe('accessibility (axe): orchestrator page, dialogs and Admin', () => {
  before(() => cy.resetServer({ seedArgs: '--talk --recording' }));

  const theme = (mode) => (win) => win.localStorage.setItem('podium.theme', JSON.stringify({ theme: 'podium', mode }));

  for (const mode of ['light', 'dark']) {
    for (const width of [1440, 400]) {
      it(`the orchestrator page, ${mode}, ${width} px`, () => {
        cy.atWidth(width);
        cy.visit('/#/?open=e2e-s-invoice', { onBeforeLoad: theme(mode) });
        cy.get('html').should('have.attr', 'data-theme', mode);
        cy.contains('.fact', 'Est. cost').should('exist');
        cy.get('button.trow').should('have.length', 5);
        cy.checkA11y();
      });
    }
  }

  context('dialogs', () => {
    const settle = () => cy.get('[role=dialog]').should('be.visible');

    // The list dialogs of Admin's count buttons and the question before a group is deleted (#1390).
    it('the dialogs of Admin > People and Groups', () => {
      cy.openAdmin('People');
      cy.get('button[aria-label$="groups of Alex"]').click();
      cy.get('[role=dialog] table[aria-label="Groups of Alex"]').should('contain.text', 'platform');
      cy.checkA11y();
      cy.get('[role=dialog]').contains('button', 'Done').click();
      cy.get('button[aria-label$="seen for Ed"]').click();
      cy.get('[role=dialog] table[aria-label="Machines seen for Ed"]').should('contain.text', 'ed-mbp');
      cy.checkA11y();
      cy.get('[role=dialog]').contains('button', 'Done').click();
      cy.adminPage('Groups');
      cy.get('button[aria-label$=" in platform"]').click();
      cy.get('[role=dialog] table[aria-label="People in platform"]').should('contain.text', 'Alex');
      cy.checkA11y();
      cy.get('[role=dialog]').contains('button', 'Done').click();
      cy.get('button[aria-label="Delete the group platform"]').click();
      cy.get('[role=dialog]').should('contain.text', 'Deleting it archives it.');
      cy.checkA11y();
    });

    it('the sign-in dialog', () => {
      cy.openConsole('#/');
      cy.get('#podium-top').contains('button', 'Sign in').click();
      settle();
      cy.checkA11y();
    });

    it('the report dialog', () => {
      cy.openConsole('#/?open=e2e-s-invoice');
      cy.get('#row-e2e-a-map').click();
      cy.get('#podium-side-body').contains('button.docbtn', 'Final answer').click();
      settle();
      cy.checkA11y();
    });

    it('the respond dialog for a question', () => {
      cy.signIn('Ed');
      cy.openConsole('#/');
      cy.card('question').parent().find('button.respond').click();
      settle();
      cy.checkA11y();
    });

    it('the record picker', () => {
      cy.signIn('Ed');
      cy.openConsole('#/?open=e2e-s-api-gateway');
      cy.get('.fact.rec button[aria-haspopup="dialog"]').click();
      settle();
      cy.checkA11y();
    });

    it('the file diff dialog', () => {
      cy.task('diffs:start');
      cy.signIn('Ed');
      cy.openConsole('#/?open=e2e-s-invoice');
      cy.get('[role=tab]').contains('Files').click();
      cy.get('li.openable > button:has(.fn[title="src/invoice/export.ts"])').click();
      cy.contains('[role=dialog]', 'export const header = "invoice-v2";', { timeout: 15000 });
      cy.checkA11y();
      cy.task('diffs:stop');
    });

    it('the activity dialog', () => {
      cy.signIn('Ed');
      cy.openConsole('#/?open=e2e-s-invoice');
      cy.get('#row-e2e-a-port').click();
      cy.get('#podium-side-body').contains('button', 'Expand').click();
      settle();
      cy.checkA11y();
    });
  });

  context('Admin', () => {
    const PAGES = ['People', 'Groups', 'Reporters', 'Settings', 'Model prices', 'Security', 'Certificates', 'Data', 'Stored activity', 'About', 'Usage', 'Spend', 'People and groups', 'Sessions', 'Tools', 'Harness updates', 'Failures', 'Admin activity', 'Admin log'];
    for (const page of PAGES) {
      it(`${page}, light, 1440 px`, () => {
        cy.openAdmin(page);
        cy.get('main h1').should('have.text', page);
        cy.get('main').invoke('text').should('have.length.greaterThan', 100);
        cy.checkA11y();
      });
    }
    for (const page of ['Settings', 'Spend']) {
      it(`${page}, dark, 1440 px`, () => {
        cy.unlockAdmin();
        cy.visit('/#/admin', { onBeforeLoad: theme('dark') });
        cy.adminPage(page);
        cy.get('main h1').should('have.text', page);
        cy.checkA11y();
      });
    }
    // A reporter is "silent" after an hour without a report, which a seeded server never reaches on its own (and a machine that was
    // asleep can reach by surprise, #1098). So the list is answered with the first reporter silent, and axe always checks that state.
    for (const mode of ['light', 'dark']) {
      for (const width of [1440, 400]) {
        it(`Reporters with a silent reporter, ${mode}, ${width} px`, () => {
          cy.intercept('GET', '**/reporters?*', (req) =>
            req.continue((res) => {
              res.body.rows[0].state = 'silent';
            }),
          );
          cy.atWidth(width);
          cy.unlockAdmin();
          cy.visit('/#/admin', { onBeforeLoad: theme(mode) });
          cy.adminPage('Reporters');
          cy.get('main h1').should('have.text', 'Reporters');
          cy.get('.rstate.silent').should('have.length.at.least', 1);
          cy.checkA11y();
        });
      }
    }
    for (const page of ['People', 'Settings', 'Reporters']) {
      it(`${page}, 400 px`, () => {
        cy.atWidth(400);
        cy.openAdmin(page);
        cy.get('main h1').should('have.text', page);
        cy.checkA11y();
      });
    }
  });
});
