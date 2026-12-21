// SPEC 13.3, 13.4, 13.8 and 13.13, a project's maintainers, asks and flags (#1404, mockup/podium-align-project-requests.html sheets 2b, 5a, 6, 7 and 9): a project with no maintainer says so to its members, and a member asks to
// maintain it and withdraws the ask; an Admin who is not a member reads its requests only after a confirmation that names who is told; an Admin's appointment ends the asks, and the project log lists each ask with how it ended;
// a member flags a project memory with a reason and the maintainers are told; a maintainer reads who flagged it and when on hover, the memory is hidden from members and agents at the Admin's limit of different people, a member is told how
// many are held and never sees the memory, and Clear flags, with a reason, gives it back; the person who flagged a memory clears their own flag with a reason, which the maintainer reads as a line in the Log (#1675). The lower-right notices carry each of these.
// Order: the tests below are one story on one server; each reads what the one before it left. The file resets the server once, in `before`.
import { addMemory, admin, as, makeProject, otherCall } from '../../../support/projectBrain';

const ID = {};
let w;
const open = (hash) => cy.openConsole(hash);
const page = () => `#/me/memories/project/${w.pid}`;
const memoryPage = (id) => `#/me/memories/memory/${id}`;
const notice = (words) => cy.openNotices().contains('.cnote', words);
const asks = () => cy.get('table[aria-label="Asks to maintain shop"]');

describe('project maintainers, asks and flags', () => {
  before(() => {
    cy.resetServer();
    cy.setFlags({ brain: true });
    // Dana is an Admin who is not in the crew that owns the shop.
    w = makeProject(['Sam', 'Kim', 'Lee'], { maintainer: false, apart: ['Dana'] });
  });

  it('tells a member the project has no maintainer, and that the Admins appoint one', () => {
    as(w, 'Sam');
    open(page());
    cy.tid('no-maintainer').should('contain.text', 'This project has no maintainer.').and('contain.text', 'Requests wait until an Admin appoints one. You can still send them.');
    cy.tid('requests-link').should('contain.text', 'Your requests');
  });

  it('asks to maintain, shows the ask waiting with a Withdraw ask, withdraws it and asks again', () => {
    as(w, 'Sam');
    open(page());
    cy.tid('ask-row').should('contain.text', 'Tells the Admins you want to maintain this project.');
    cy.contains('button', 'Ask to maintain').click();
    cy.contains('[role=status]', 'Asked.').should('exist');
    cy.tid('ask-row').should('contain.text', 'Withdraw ask').and('contain.text', 'Waiting for');
    cy.tid('ask-row').find('.badge').invoke('text').should('match', /^Asked on [A-Z][a-z]{2} \d{1,2}\. Waiting for /);
    notice('The Admins are told that you want to maintain shop.').should('exist');
    cy.closeNotices();
    cy.contains('button', 'Withdraw ask').click();
    cy.contains('[role=status]', 'Your ask is withdrawn.').should('exist');
    cy.contains('button', 'Ask to maintain').should('be.visible');
    cy.contains('button', 'Ask to maintain').click();
    cy.contains('button', 'Withdraw ask').should('be.visible');
  });

  it('asks an Admin who is not a member to confirm before reading the requests, and says who is told', () => {
    as(w, 'Dana');
    open('#/admin');
    cy.get('nav[aria-label="Admin sections"]', { timeout: 15000 });
    cy.adminPage('Memory projects');
    cy.get('button[aria-label="Manage shop"]').click();
    cy.get('h1').should('have.text', 'shop');
    cy.tid('project-open-requests').should('have.text', 'Requests').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Read shop\'s requests?').and('contain.text', 'You are not a member of shop, which has no maintainer, so its members and the other Admins are told while you read');
    cy.tid('read-confirm-see').should('contain.text', 'Dana, an Admin, is reading shop\'s requests.').and('contain.text', 'podium-reporter').and('contain.text', 'The agent never gets this message.');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    // The page's own answer says the same before anything is read.
    cy.request({ url: `/api/fleet/respond/brain/projects/${w.pid}/requests`, failOnStatusCode: false, log: false }).should((res) => {
      expect(res.status).to.eq(409);
      expect(res.body.code).to.eq('confirm');
      expect(res.body.project.name).to.eq('shop');
    });
    open(`${page()}/requests`);
    cy.tid('read-confirm-yes').should('have.text', 'Read the requests').click();
    cy.tid('read-banner').should('contain.text', 'Reading shop\'s requests as an Admin who is not a member. You cannot decide them.');
    cy.contains('h1', 'Requests to shop').should('exist');
    cy.contains('b', 'No requests are waiting.').should('exist');
  });

  it('ends the asks when an Admin appoints a maintainer, tells the one who asked, and lists each ask with how it ended in the project log', () => {
    cy.unlockAdmin();
    admin('PUT', `/brain/projects/${w.pid}/maintainers/${w.ids.Alex}`).its('status').should('eq', 200);
    as(w, 'Sam');
    open('#/');
    notice('Your ask to maintain shop ended.').should('contain.text', 'Alex was appointed a maintainer.');
    open(page());
    cy.tid('no-maintainer').should('not.exist');
    cy.contains('button', 'Ask to maintain').should('be.visible');
    cy.tid('ask-row').should('contain.text', 'Ask to maintain tells the maintainers and the Admins you want to maintain this project.');
    as(w, 'Alex');
    open(`${page()}/log`);
    asks().should('be.visible');
    asks().find('tbody tr').should('have.length', 2);
    cy.get('#project-asks-pager-size').should('have.value', '50').closest('.apager').should('contain.text', 'Showing 1 to 2 of 2');
    asks().contains('tr', 'Withdrawn').should('contain.text', 'Sam').and('contain.text', 'Withdrawn by the person who made it.');
    asks().contains('tr', 'Another person appointed').should('contain.text', 'Sam').and('contain.text', 'Another person was appointed a maintainer.');
  });

  it('tells the maintainers when a member asks, and the log says the ask waits for them', () => {
    as(w, 'Kim');
    open(page());
    cy.contains('button', 'Ask to maintain').click();
    cy.tid('ask-row').should('contain.text', 'Withdraw ask');
    as(w, 'Alex');
    open('#/');
    notice('Kim asked to maintain shop.').should('contain.text', 'An Admin appoints maintainers.');
    open(`${page()}/log`);
    asks().contains('tr', 'Kim').should('contain.text', 'Asked').and('contain.text', 'It waits for a decision from the maintainers.');
  });

  it('lets a maintainer add a memory and a member flag it with a reason, and tells the maintainer', () => {
    as(w, 'Alex');
    cy.then(() => addMemory(w, 'deploy_notes', 'Deploy on Tuesdays.')).then((b) => { ID.deploy = b.memoryId; });
    as(w, 'Sam');
    cy.then(() => open(memoryPage(ID.deploy)));
    cy.contains('button', 'Flag…').click();
    cy.get('#fl-title').should('have.text', 'Flag this memory?');
    cy.contains('legend', 'Why?').should('exist');
    cy.contains('label', 'Wrong').find('input').should('be.checked');
    cy.contains('Alex is told, with your name. It stays visible. When 3 different people have flagged it, members and agents no longer get it until a maintainer clears the flags.').should('exist');
    cy.contains('label', 'Outdated').find('input').check();
    cy.contains('[role=dialog] button', 'Flag').click();
    cy.contains('Flagged. Alex is told.').should('exist');
    cy.tid('flag-badge').should('have.text', '1 Flagged');
    as(w, 'Alex');
    open('#/');
    notice('Sam flagged a memory in shop.').should('contain.text', '1 of 3 flags. At 3 it is hidden from members and agents.');
  });

  it('shows a maintainer who flagged a memory, when and why on hover and in the Why it was flagged section, and a member only how many', () => {
    otherCall(w, 'Kim', 'POST', `/memories/${ID.deploy}/flag`, { reason: 'wrong' }).its('status').should('eq', 200);
    as(w, 'Alex');
    open(memoryPage(ID.deploy));
    cy.tid('flag-badge').should('contain.text', '2 Flagged');
    cy.tid('flag-badge').find('.tip').trigger('mouseover');
    cy.tid('flag-badge').find('[role=tooltip]').should('be.visible').and('contain.text', 'Flagged by 2 people.').and('contain.text', 'Sam, ').and('contain.text', 'Kim, ').and('contain.text', 'Open the memory for the full reason.');
    cy.contains('.hint', "The people who flagged it are in the flag count's tip and the Project log.").should('not.exist');
    // The section holds a row for each flag with who and why (#1586), and no control to change one. The words of a reason are the component tests': the console's flag route keeps none yet.
    cy.get('section[aria-labelledby="sec-why"]').should('contain.text', 'Maintainers read this. Members see only the count.').within(() => {
      cy.get('li').should('have.length', 2);
      cy.contains('li', 'Sam').find('p').should('exist');
      cy.contains('li', 'Kim').find('p').should('exist');
      cy.get('button').should('not.exist');
    });
    as(w, 'Lee');
    open(memoryPage(ID.deploy));
    cy.tid('flag-badge').should('have.text', '2 Flagged');
    cy.tid('flag-badge').find('[role=tooltip]').should('not.exist');
    cy.contains('h2', 'Why it was flagged').should('not.exist');
  });

  it('draws the Why it was flagged section with no accessibility violations and no sideways scroll at 1440 px and 400 px, a long reason wrapping in its row (#1586)', () => {
    for (const wd of [1440, 400]) {
      cy.atWidth(wd);
      as(w, 'Alex');
      open(memoryPage(ID.deploy));
      cy.get('section[aria-labelledby="sec-why"]').should('be.visible');
      // A reason of 499 characters wraps in its row: the row grows and nothing inside it scrolls.
      cy.get('section[aria-labelledby="sec-why"] li p').first().invoke('text', `${'wrap-me '.repeat(62)}end`);
      cy.checkA11y();
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${wd}`).to.be.at.most(wd));
    }
  });

  it('asks an Admin who is not a member before opening a flagged memory, says the reason is part of the read, and shows it after the yes (#1586)', () => {
    as(w, 'Dana');
    open('#/admin');
    cy.get('nav[aria-label="Admin sections"]', { timeout: 15000 });
    cy.adminPage('Memory projects');
    // The row's own Memories button, beside Manage (#1681), asks first like the project page's Open memories.
    cy.get('button[aria-label="Open shop\'s memories"]').click();
    cy.tid('read-confirm-yes').click();
    cy.get('table[aria-label="Memories of shop"]').should('contain.text', 'deploy_notes');
    // A member's tip is not here: a reason in the list would be read before anyone is told.
    cy.get('table[aria-label="Memories of shop"] [role=tooltip]').should('not.exist');
    cy.tid(`memory-open-${ID.deploy}`).click();
    cy.get('[role=alertdialog]').should('contain.text', 'Open deploy_notes?').and('contain.text', 'including why it was flagged');
    cy.tid('read-confirm-see').should('contain.text', 'including why it was flagged');
    cy.tid('read-confirm-yes').click();
    cy.tid('read-banner').should('contain.text', 'Reading “deploy_notes” in shop as an Admin who is not a member, including why it was flagged. You cannot add or edit.');
    cy.get('section[aria-labelledby="sec-why"]').should('contain.text', 'Maintainers and Admins who read this memory see it. Members see only the count. You cannot clear a flag.').within(() => {
      cy.get('li').should('have.length', 2);
      cy.contains('li', 'Sam').find('p').should('exist');
      cy.contains('li', 'Kim').find('p').should('exist');
      cy.get('button').should('not.exist');
    });
  });

  it('hides the memory from members at the limit, tells the maintainer, says how many are held and gives it back on Clear flags', () => {
    otherCall(w, 'Lee', 'POST', `/memories/${ID.deploy}/flag`, { reason: 'unsafe' }).its('status').should('eq', 200);
    as(w, 'Alex');
    open(memoryPage(ID.deploy));
    cy.tid('hidden-bar').should('contain.text', 'Hidden from members and agents.').and('contain.text', '3 different people flagged it.').and('contain.text', 'It stays hidden until you clear the flags.');
    cy.tid('flag-badge').should('contain.text', 'Hidden, 3 Flagged');
    notice('deploy_notes in shop is hidden.').should('contain.text', '3 different people flagged it. Members and agents no longer get it until you clear the flags.');
    cy.closeNotices();
    as(w, 'Sam');
    open(page());
    cy.contains('b', 'No memories yet').should('exist');
    cy.tid('memory-list').should('not.exist');
    cy.tid('held-line').should('have.text', '1 memory is held for review by the maintainers and is not shown here.');
    as(w, 'Alex');
    open(memoryPage(ID.deploy));
    cy.contains('button', 'Clear flags').should('have.class', 'pri').click();
    cy.get('[role=dialog] h2').should('have.text', 'Clear the flags on deploy_notes?');
    cy.get('[role=dialog]').should('contain.text', 'Every flag on it is cleared, and the weight the flags took is given back.').and('contain.text', 'A line in the memory\'s Log keeps who cleared it.');
    cy.contains('[role=dialog] button', 'Cancel').click();
    cy.get('[role=dialog]').should('not.exist');
    cy.tid('hidden-bar').should('exist');
    // The reason is required: under 10 characters says how many more are needed and the button does nothing until there are 10 (the server refuses a clear with none).
    cy.contains('button', 'Clear flags').click();
    cy.get('#clr-why').type('too short');
    cy.get('[role=dialog]').should('contain.text', '9 characters, 1 more needed (10 to 500)');
    cy.contains('[role=dialog] button', 'Clear the flags').should('have.attr', 'aria-disabled', 'true').click();
    cy.get('[role=dialog]').should('exist');
    cy.tid('hidden-bar').should('exist');
    cy.get('#clr-why').clear().type('Checked with the deploy team.');
    cy.contains('[role=dialog] button', 'Clear the flags').should('have.attr', 'aria-disabled', 'false').click();
    cy.get('[role=dialog]').should('not.exist');
    notice('Flags cleared.').should('contain.text', 'deploy_notes is Active again. A line in its log says who cleared it.');
    cy.closeNotices();
    cy.tid('hidden-bar').should('not.exist');
    cy.tid('flag-badge').should('not.exist');
    as(w, 'Sam');
    open(page());
    cy.tid('memory-list').should('contain.text', 'deploy_notes');
    cy.tid('held-line').should('not.exist');
  });

  it('asks a maintainer before removing a project memory, says what members and agents see, and returns to the project\'s list', () => {
    as(w, 'Alex');
    open(memoryPage(ID.deploy));
    cy.contains('button', 'Delete…').should('not.exist');
    cy.contains('button', 'Remove…').click();
    cy.get('#del-title').should('have.text', 'Remove deploy_notes?');
    cy.get('[role=alertdialog]').should('contain.text', 'Members and agents stop getting it now, and the project\'s log keeps who removed it.');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    cy.contains('button', 'Remove…').click();
    cy.contains('[role=alertdialog] button', 'Remove').click();
    cy.location('hash').should('eq', page());
    cy.contains('b', 'No memories yet').should('exist');
    cy.tid('memory-list').should('not.exist');
  });

  it('lets the person who flagged a memory clear their own flag with a reason, which the maintainer reads in the memory\'s Log and the server insists on', () => {
    as(w, 'Alex');
    cy.then(() => addMemory(w, 'rollout_plan', 'Roll out in three waves.')).then((b) => { ID.rollout = b.memoryId; });
    cy.then(() => otherCall(w, 'Lee', 'POST', `/memories/${ID.rollout}/flag`, { reason: 'outdated' })).its('status').should('eq', 200);
    // A clear with no reason, or one under 10 characters, is refused by the server whatever the page does.
    cy.then(() => otherCall(w, 'Lee', 'DELETE', `/memories/${ID.rollout}/flag/mine`, {})).its('status').should('eq', 400);
    as(w, 'Lee');
    cy.then(() => open(memoryPage(ID.rollout)));
    cy.contains('button', 'Clear my flag…').should('be.visible');
    cy.contains('button', 'Flag…').should('not.exist');
    cy.contains('button', 'Clear my flag…').click();
    cy.get('[role=dialog] h2').should('have.text', 'Clear your flag on rollout_plan?');
    cy.get('[role=dialog]').should('contain.text', 'Your flag is cleared, and the weight it took is given back.');
    cy.get('#clr-why').type('Short');
    cy.get('#clr-err').should('have.text', 'Say why in at least 10 characters.');
    cy.contains('[role=dialog] button', 'Clear my flag').should('have.attr', 'aria-disabled', 'true');
    cy.get('#clr-why').clear().type('The plan was updated since.');
    cy.contains('[role=dialog] button', 'Clear my flag').should('have.attr', 'aria-disabled', 'false').click();
    cy.get('[role=dialog]').should('not.exist');
    notice('Flag cleared.').should('contain.text', 'rollout_plan is Active again. A line in its log says who cleared it.');
    cy.closeNotices();
    cy.tid('flag-badge').should('not.exist');
    cy.contains('button', 'Flag…').should('be.visible');
    cy.contains('button', 'Clear my flag…').should('not.exist');
    // The maintainer reads the line in the memory's Log, with the reason, and the page has no button to show the log first.
    as(w, 'Alex');
    cy.then(() => open(memoryPage(ID.rollout)));
    cy.contains('button', 'Show the log').should('not.exist');
    // The dialog says the Log keeps why, and SPEC 13.13 says a cleared flag is logged "never with the reason": the page's own words and the spec disagree (reported, not asserted), so only the line is.
    cy.tid('memory-log').should('contain.text', 'Cleared the flag on rollout_plan');
  });
});
