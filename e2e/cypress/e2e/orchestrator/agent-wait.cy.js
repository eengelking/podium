// SPEC 8.1 Waiting on a background process, an agent or fork that waits (#1267): it stays running and reads as waiting everywhere it shows, then done.
const WAIT = { tasks: [{ type: 'shell', description: 'Run the e2e specs', status: 'running' }], wakeAt: null };
const AGENT = 'e2e-a-map';
const NAME = 'Map invoice call sites';
const SENTENCE = 'Waiting for 1 background shell to finish.';
const EVENT = { id: 'e2e-s-invoice:e2e-a-map:wait:1', t: Date.now(), kind: 'wait', agentId: AGENT, text: 'waiting on background: 1 shell', data: null };

describe('an agent waiting on its own background shell', () => {
  before(() => {
    cy.resetServer();
    cy.task('fleet:report', { key: 'invoice', over: {}, agents: { [AGENT]: { status: 'running', endedAt: null, background: WAIT } }, events: [EVENT] }, { log: false });
  });
  beforeEach(() => {
    cy.signIn('Ed');
    cy.openConsole('#/');
  });
  const open = () => {
    cy.card('invoice').click();
    cy.get('main#podium-main h1').should('have.text', 'invoice-v2');
  };
  const feedRow = () => cy.contains('#podium-side-body .ev li', 'background shell');

  it('says so on its card square, its tree row, its panel and the activity feed', () => {
    cy.card('invoice').find(`.crew .a[title^="${NAME}"]`).should('have.attr', 'title', `${NAME} · waiting on shell`);
    open();
    cy.get(`#row-${AGENT} .st.bg`).should('contain.text', 'waiting on shell').and('have.attr', 'title', `${SENTENCE} Not waiting on you. shell: Run the e2e specs`);
    cy.get('.trow.root .st').should('contain.text', 'delegating');
    feedRow().should('have.class', 'bgw').and('contain.text', SENTENCE).and('contain.text', NAME).and('contain.text', 'Open agent');
    cy.get(`#row-${AGENT}`).click();
    cy.get('#podium-side-body .det .st.bg').should('contain.text', 'waiting on shell');
    cy.get('#podium-side-body .det .band').should('not.exist');
  });

  it('reads Idle in My group’s members and stays under Running', () => {
    cy.openConsole('#/chat');
    cy.chatRow('c:group').find('button.ch-row').click();
    cy.tid('chat-members-toggle').click();
    cy.contains('#ch-members li', NAME).should('contain.text', 'Idle');
    cy.contains('#ch-members button', /^Running/).click();
    cy.contains('#ch-members li', NAME).should('contain.text', 'Idle');
  });

  it('reads done, and the feed row turns to the past tense, once its work has ended', () => {
    open();
    cy.get(`#row-${AGENT} .st.bg`).should('exist');
    cy.task('fleet:report', { key: 'invoice', over: {}, agents: { [AGENT]: { status: 'done' } } }, { log: false });
    cy.get(`#row-${AGENT} .st.done`).should('contain.text', 'done');
    feedRow().should('not.have.class', 'bgw').and('contain.text', 'Waited for 1 background shell to finish.');
  });
});
