// SPEC 13.3, 13.8 and 13.11, a project's requests (#1404, mockup/podium-align-project-requests.html sheets 1d, 3, 4a, 8 and 9): a member suggests an update, a removal or a link from a project memory's page, reads
// their own requests with the version each was made from and withdraws one; a maintainer reads every request on the Requests page, opens one to see its diff, the warning about a path and who may decide it, rejects
// with a reason of 10 to 200 characters and approves; the Requests page across every project the person maintains, the request's own log, and the project's log that names each
// memory and says each outcome (#1680); a request made from a version that is no longer current says it is out of date and cannot be approved; a form left open while the memory changes says
// "This memory changed". The person who sent a request is told of its outcome in the lower-right corner.
// Not asserted here: submitting one of a person's own memories to a project (it needs a reporter session that saved one, `frontend/src/fleet/projectRequests.test.tsx` covers the form), and the reporter callouts.
// Order: the tests below are one story on one server; each reads what the one before it left. The file resets the server once, in `before`.
import { addMemory, as, makeProject, otherCall } from '../../../support/projectBrain';

const ID = {};
let w;
const open = (hash) => cy.openConsole(hash);
const page = () => `#/me/memories/project/${w.pid}`;
const memoryPage = (id) => `#/me/memories/memory/${id}`;
const requestsPage = () => `${page()}/requests`;
const row = (name) => cy.tid('requests-table').contains('tr', name);
const suggest = (item) => {
  cy.contains('button', 'Suggest a change…').click();
  cy.contains('[role=menuitem]', item).click();
};
const LONG_WHY = 'The release notes are published last, not first.';
/** The memory's current version id, which a request names, read as Alex so the browser's own sign-in is left as it is. */
const versionNow = (id) => otherCall(w, 'Alex', 'GET', `/memories/${id}`).its('body.memory.version');
/** What an action said, in the lower-right card (#1683): read from the list of notices, then the list is closed again. */
const told = (text) => {
  cy.openNotices().should('contain.text', text);
  cy.closeNotices();
};


describe('project requests', () => {
  before(() => {
    cy.resetServer();
    cy.setFlags({ brain: true });
    w = makeProject(['Sam', 'Kim'], { maintainer: true, apart: ['Dana'] });
    cy.then(() => as(w, 'Alex'));
    // The project's id is known only once the commands above have run, so the paths are built after them.
    cy.then(() => addMemory(w, 'release_checklist', 'Tag the release.\nRun the checks.\nPublish the notes.')).then((b) => { ID.checklist = b.memoryId; });
    cy.then(() => addMemory(w, 'deploy_notes', 'Deploy on Tuesdays.')).then((b) => { ID.deploy = b.memoryId; });
  });

  it('shows a member the Your requests link at 0 and a project memory that offers Suggest a change, Flag and no Edit', () => {
    as(w, 'Sam');
    open(page());
    cy.tid('requests-link').should('contain.text', 'Your requests').find('.n').should('have.text', '0');
    cy.tid('memory-list').should('contain.text', 'release_checklist').and('contain.text', 'deploy_notes');
    cy.contains('a.mm-open', 'release_checklist').click();
    cy.contains('button', 'Suggest a change…').should('be.visible');
    cy.contains('button', 'Flag…').should('be.visible');
    cy.contains('button', 'Edit').should('not.exist');
    // The Details section (#1675) says who reads it and who added it; the old Owner and Maintainers rows are gone, and a member's page has no Log.
    cy.contains('dt', 'Who reads it').next().should('have.text', 'Every member of shop and their agents');
    cy.contains('dt', 'Members see').next().should('have.text', 'The current version');
    cy.contains('dt', 'Owner').should('not.exist');
    cy.contains('dt', 'Maintainers').should('not.exist');
    cy.get('[data-testid=memory-log]').should('not.exist');
  });

  it('sends an update from the memory page: the form says who decides, and the memory is unchanged', () => {
    as(w, 'Sam');
    open(memoryPage(ID.checklist));
    suggest('Update its text…');
    cy.get('#sg-title').should('have.text', 'Suggest an update');
    cy.get('#sg-text').should('have.value', 'Tag the release.\nRun the checks.\nPublish the notes.').clear().type('Tag the release.\nRun every check.\nPublish the notes.');
    cy.get('#sg-why').type(LONG_WHY);
    cy.contains('Alex decides. You are told here and in your session when they do.').should('exist');
    cy.contains('button', 'Send request').click();
    cy.contains('Request sent. Alex decides it. release_checklist is unchanged.').should('exist');
    cy.get('[data-testid=memory-body]').should('contain.text', 'Run the checks.').and('not.contain.text', 'Run every check.');
  });

  it('lists a member\'s own request with the version it was made from and withdraws it, leaving the memory as it was', () => {
    as(w, 'Sam');
    open(requestsPage());
    cy.contains('h1', 'Your requests to shop').should('exist');
    cy.tid('my-requests').contains('li', 'release_checklist').within(() => {
      cy.contains('Update, sent').should('contain.text', 'made from version 1');
      cy.contains('Waiting for a maintainer').should('exist');
      cy.get('button[aria-label="Withdraw the request for release_checklist"]').click();
    });
    told('Withdrawn. Nothing was changed.');
    cy.contains('Waiting for a maintainer').should('not.exist');
    cy.request({ url: `/api/fleet/respond/brain/projects/${w.pid}/requests?state=decided`, log: false }).its('body.rows').should((rows) => {
      expect(rows).to.have.length(1);
      expect(rows[0].state).to.eq('withdrawn');
    });
    // Alex has nothing to decide: the withdrawn request is in the Decided list, not Pending.
    as(w, 'Alex');
    open(requestsPage());
    cy.contains('h1', 'Requests to shop').should('exist');
    cy.contains('button', 'Pending 0').should('have.attr', 'aria-pressed', 'true');
    cy.contains('b', 'No requests are waiting.').should('exist');
  });

  it('warns of a home folder path before a request is sent, and blocks nothing', () => {
    as(w, 'Sam');
    open(memoryPage(ID.checklist));
    suggest('Update its text…');
    cy.get('#sg-text').clear().type('Tag the release.\nRun the checks from /Users/sam/shop.\nPublish the notes.');
    cy.tid('request-warning').should('contain.text', 'This text holds a path.').and('contain.text', '/Users/sam/shop').and('contain.text', 'line 2').and('contain.text', 'Nothing is blocked.');
    cy.get('#sg-why').type(LONG_WHY);
    // The form names who decides once the project's page has been read; sending before that would say "The maintainers decide it".
    cy.contains('Alex decides. You are told here and in your session when they do.').should('exist');
    cy.contains('button', 'Send request').click();
    cy.contains('Request sent. Alex decides it.').should('exist');
  });

  it('shows a maintainer the request with its diff, the path warning again and who may decide it, and refuses a short reason before rejecting with one', () => {
    as(w, 'Alex');
    open(page());
    cy.tid('requests-link').should('contain.text', 'Requests').find('.n').should('have.text', '1');
    cy.tid('requests-link').click();
    cy.contains('h1', 'Requests to shop').should('exist');
    cy.contains('button', 'Pending 1').should('have.attr', 'aria-pressed', 'true');
    row('release_checklist').should('contain.text', 'Sam').and('contain.text', 'Update').and('contain.text', 'Version 1').and('contain.text', 'Pending').and('contain.text', 'path');
    // One request fits one page, so there is no pager (#1684).
    cy.tid('requests-table').find('tbody tr').should('have.length', 1);
    cy.get('#rq-pager-size').should('not.exist');
    row('release_checklist').find('button.mm-open').click();
    cy.get('#rq-title').should('have.text', 'Request to update release_checklist');
    cy.get('[data-testid=request-diff]').should('contain.text', 'Run the checks.').and('contain.text', 'Run the checks from /Users/sam/shop.');
    cy.tid('request-warning').should('contain.text', 'The proposed text holds a path.');
    cy.contains('dt', 'Why').next().should('have.text', LONG_WHY);
    cy.tid('deciders').should('contain.text', 'Alex (you)').and('contain.text', 'May decide');
    cy.contains('button', 'Reject…').click();
    cy.contains('button', 'Reject request').should('have.attr', 'aria-disabled', 'true');
    cy.get('#rj-why').type('No thanks');
    cy.get('#rj-n').should('have.text', '9 characters, 1 more needed (10 to 200)');
    cy.get('#rj-err').should('have.text', 'Say why in at least 10 characters. Sam reads it.');
    cy.get('#rj-why').type('.');
    cy.get('#rj-n').should('have.text', '10 characters (10 to 200)');
    cy.get('#rj-err').should('not.exist');
    cy.get('#rj-why').clear().type('Keep the paths out of the checklist.');
    cy.contains('button', 'Reject request').should('not.have.attr', 'aria-disabled');
    cy.contains('button', 'Reject request').click();
    told('Request rejected. Sam is told, and reads your reason. release_checklist is not touched.');
    cy.contains('button', 'Pending 0').should('exist');
    cy.contains('button', 'Decided 2').click();
    row('release_checklist').should('contain.text', 'Rejected').and('contain.text', 'Alex');
  });

  it('tells the sender it was rejected with the reason, in the corner and in the server\'s answer', () => {
    as(w, 'Sam');
    open('#/');
    cy.openNotices().contains('.cnote', 'Your request was rejected.').should('contain.text', 'Alex rejected your request to update release_checklist. Reason: Keep the paths out of the checklist.');
    cy.request({ url: `/api/fleet/respond/brain/projects/${w.pid}/requests?state=decided`, log: false }).its('body.rows').should((rows) => {
      expect(rows.map((r) => r.state).sort()).to.deep.eq(['rejected', 'withdrawn']);
      expect(rows.find((r) => r.state === 'rejected').decisionReason).to.eq('Keep the paths out of the checklist.');
    });
    // The member's own list keeps a decided request, with its result and the reason (sheet 1d).
    open(requestsPage());
    cy.tid('my-requests').contains('li', 'Reason: Keep the paths out of the checklist.').should('contain.text', 'release_checklist').and('contain.text', 'Rejected');
    cy.tid('my-requests').children('li').should('have.length', 2);
    cy.get('#rq-mine-pager-size').should('not.exist');
  });

  it('approves a request: the memory becomes version 2, the sender is told and the page that opened it shows who decided', () => {
    versionNow(ID.checklist).then((v) => otherCall(w, 'Sam', 'POST', `/projects/${w.pid}/requests`, { action: 'update', memoryId: ID.checklist, version: v, body: 'Tag the release.\nRun every check.\nPublish the notes.', reason: LONG_WHY })).its('status').should('eq', 201);
    as(w, 'Alex');
    open(requestsPage());
    cy.contains('button', 'Pending 1').should('have.attr', 'aria-pressed', 'true');
    row('release_checklist').find('button.mm-open').click();
    cy.tid('request-warning').should('not.exist');
    cy.get('[data-testid=request-diff]').should('contain.text', 'Run every check.');
    cy.contains('button', 'Approve').should('not.have.attr', 'aria-disabled');
    cy.contains('button', 'Approve').click();
    told('Request approved. Members see the new version of release_checklist. Sam is told.');
    cy.contains('button', 'Decided 3').click();
    row('release_checklist').should('contain.text', 'Approved').and('contain.text', 'Alex');
    open(memoryPage(ID.checklist));
    cy.get('[data-testid=memory-body]').should('contain.text', 'Run every check.');
    cy.contains('.chip', 'Version 2').should('exist');
    as(w, 'Sam');
    open('#/');
    cy.openNotices().contains('.cnote', 'Your request was approved.').should('contain.text', 'Alex approved your update to release_checklist. It is version 2 now.')
      .contains('a', 'Open the memory').should('have.attr', 'href', memoryPage(ID.checklist));
  });

  it('says a request is out of date once the memory moves on, cannot be approved, and tells the sender to send it again', () => {
    // Sam sends from version 2, then the maintainer edits the memory at once, so it is at version 3 and the request rests on version 2.
    versionNow(ID.checklist).then((v) => {
      ID.v2 = v;
      otherCall(w, 'Sam', 'POST', `/projects/${w.pid}/requests`, { action: 'update', memoryId: ID.checklist, version: v, body: 'Tag the release.\nRun every check twice.\nPublish the notes.' }).its('status').should('eq', 201);
      otherCall(w, 'Alex', 'PUT', `/memories/${ID.checklist}`, { version: v, body: 'Tag the release.\nRun every check.\nPublish the notes.\nAnnounce it.' }).its('status').should('eq', 200);
    });
    as(w, 'Sam');
    open(requestsPage());
    cy.tid('my-requests').contains('li', 'release_checklist').within(() => {
      cy.contains('Your request was made from version 2, and the memory has moved on. A maintainer can reject it but not approve it. Send it again from the current version.').should('exist');
      cy.contains('.badge', 'Out of date').should('exist');
      cy.contains('a.btn', 'Send again from version 3').should('have.attr', 'href', memoryPage(ID.checklist));
    });
    as(w, 'Alex');
    open(requestsPage());
    row('release_checklist').should('contain.text', 'Out of date');
    row('release_checklist').find('button.mm-open').click();
    cy.tid('request-stale').should('contain.text', 'This request is out of date.').and('contain.text', 'the memory is now version 3 (Alex, ').and('contain.text', 'Reject it, and Sam can send it again from version 3.');
    // Its own log: who sent it, and that the maintainer who opened it noticed it (#1680, sheet 4b). The log is read after the window has noted it.
    cy.tid('request-log').find('thead th').then(($h) => expect([...$h].map((h) => h.textContent)).to.deep.eq(['When', 'Outcome', 'What', 'Person', 'Agent']));
    cy.tid('request-log').should('contain.text', 'Update from version 2').and('contain.text', 'Out of date').and('contain.text', 'Memory is now version 3');
    cy.contains('button', 'Approve').should('have.attr', 'aria-disabled', 'true');
    cy.get('#rq-why-off').should('have.text', 'Off: the memory moved to version 3.');
    cy.contains('button', 'Compare with version 3').click();
    cy.get('[role=group][aria-label="Diff: the version it was made from to the current one"]').should('contain.text', 'Announce it.');
    cy.contains('button', 'Reject…').click();
    cy.get('#rj-why').type('It was made from version 2 and the memory moved.');
    cy.contains('button', 'Reject request').click();
    told('Request rejected. Sam is told, and reads your reason.');
  });

  it('tells a person who has a suggestion form open that the memory changed, learning of it from the stream, and starts again from the new version', () => {
    as(w, 'Sam');
    open(memoryPage(ID.checklist));
    cy.contains('.chip', 'Version 3').should('exist');
    suggest('Update its text…');
    cy.get('#sg-title').should('contain.text', 'Suggest an update');
    cy.tid('request-behind').should('not.exist');
    versionNow(ID.checklist).then((v) => otherCall(w, 'Alex', 'PUT', `/memories/${ID.checklist}`, { version: v, body: 'Tag the release.\nRun every check.\nPublish the notes.\nAnnounce it.\nClose the milestone.' }).its('status').should('eq', 200));
    cy.tid('request-behind').should('contain.text', 'This memory changed.').and('contain.text', 'Alex made version 4').and('contain.text', 'Start again from version 4 to keep your change.');
    cy.contains('button', 'Send from version 3').should('have.attr', 'aria-disabled', 'true');
    cy.contains('button', 'Start again from version 4').click();
    cy.tid('request-behind').should('not.exist');
    cy.get('#sg-title').should('have.text', 'Suggest an update');
    cy.contains('button', 'Send request').should('be.visible');
  });

  it('sends a removal and a link as requests, and a maintainer approves each', () => {
    as(w, 'Sam');
    open(memoryPage(ID.deploy));
    suggest('Remove it…');
    cy.get('#sg-title').should('have.text', 'Ask to remove this memory?');
    cy.contains('A maintainer can approve it, and it then moves to Recently deleted. Until then it stays as it is.').should('exist');
    cy.get('#sg-why').type('Nobody deploys on Tuesdays any more.');
    cy.contains('Alex decides. You are told here and in your session when they do.').should('exist');
    cy.contains('button', 'Send request').click();
    cy.contains('Request sent. Alex decides it. deploy_notes is unchanged.').should('exist');
    open(memoryPage(ID.checklist));
    cy.contains('dt', 'Who reads it').next().should('have.text', 'Every member of shop and their agents');
    // The link form does not name who decides, so wait for the project's state to be read (Ask to maintain comes with it): sending before would say "The maintainers decide it".
    cy.contains('button', 'Ask to maintain').should('be.visible');
    suggest('Link it to another memory…');
    cy.get('#sg-title').should('have.text', 'Link this memory to another');
    cy.contains('button', 'Send request').should('have.attr', 'aria-disabled', 'true');
    cy.contains('Pick a memory first.').should('exist');
    cy.get('input[role=combobox]').type('deploy');
    cy.contains('[role=option]', 'deploy_notes').click();
    cy.contains('label', 'Replaces').find('input').check();
    cy.contains('button', 'Send request').should('not.have.attr', 'aria-disabled');
    cy.contains('button', 'Send request').click();
    cy.contains('Request sent. Alex decides it. release_checklist is unchanged.').should('exist');
    as(w, 'Alex');
    open(requestsPage());
    row('deploy_notes').should('contain.text', 'Remove');
    row('release_checklist').should('contain.text', 'Link');
    row('release_checklist').find('button.mm-open').click();
    cy.tid('request-link').should('contain.text', 'The other memory replaces release_checklist, both of them current versions.');
    cy.contains('button', 'Approve').click();
    told('Request approved. Members see the new version of release_checklist. Sam is told.');
    row('deploy_notes').find('button.mm-open').click();
    cy.get('#rq-title').should('have.text', 'Request to remove deploy_notes');
    cy.contains('dt', 'Kind').next().should('contain.text', 'Remove a memory of shop. Approving moves it to Recently deleted.');
    cy.contains('button', 'Approve').click();
    // The page is left only once the list has been read again and nothing waits.
    cy.contains('button', 'Pending 0').should('exist');
    told('Request approved: removed. deploy_notes is in Recently deleted until');
    open(page());
    cy.tid('memory-list').should('contain.text', 'release_checklist').and('not.contain.text', 'deploy_notes');
  });

  it('lists a removed project memory in Recently deleted and the count for its maintainer only, who restores it (#1672)', () => {
    as(w, 'Sam');
    open('#/me/memories/trash');
    cy.contains('b', 'Nothing was deleted').should('exist');
    cy.get('nav[aria-label="My memories"]').contains('a', 'Recently deleted').find('.n').should('have.text', '0');
    otherCall(w, 'Sam', 'GET', `/memories/${ID.deploy}`).its('status').should('eq', 404);
    as(w, 'Alex');
    open('#/me/memories/trash');
    cy.get('[data-testid=trash-list]').should('contain.text', 'deploy_notes');
    cy.get('nav[aria-label="My memories"]').contains('a', 'Recently deleted').find('.n').should('have.text', '1');
    cy.get('button[aria-label="Restore deploy_notes"]').click();
    cy.contains('b', 'Nothing was deleted').should('exist');
    open(page());
    cy.tid('memory-list').should('contain.text', 'deploy_notes');
  });

  it('lists the requests of every maintained project on one page, with the project under the memory, and opens one with its log (#1680)', () => {
    as(w, 'Alex');
    open('#/me/memories');
    cy.contains('[data-testid^=need-]', 'Changes to approve').should('have.attr', 'href', '#/me/memories/requests');
    cy.get('nav[aria-label="My memories"]').contains('a', 'Requests').click();
    cy.location('hash').should('eq', '#/me/memories/requests');
    cy.get('h1').should('have.text', 'Requests');
    cy.contains('Members and their agents ask for changes to your project memories. You decide them. Nothing changes until you approve.').should('exist');
    cy.contains('b', 'No requests are waiting.').should('exist');
    cy.contains('button', 'Decided ').click();
    cy.tid('requests-table').find('thead th').then(($h) => expect([...$h].map((h) => h.textContent)).to.deep.eq(['Memory', 'From', 'Kind', 'Result', 'Decided by', 'Decided']));
    cy.tid('requests-table').contains('tr', 'deploy_notes').should('contain.text', 'shop').and('contain.text', 'Remove').and('contain.text', 'Approved');
    // A short list has no pager.
    cy.get('#rqa-pager-size').should('not.exist');
    cy.tid('requests-table').contains('tr', 'deploy_notes').find('button.mm-open').click();
    cy.get('#rq-title').should('have.text', 'Request to remove deploy_notes');
    cy.tid('request-log').should('contain.text', 'Sent').and('contain.text', 'Sam').and('contain.text', 'Approved').and('contain.text', 'Alex');
  });

  it('names the memory on every line of the project log, with each outcome in its own column (#1680)', () => {
    as(w, 'Alex');
    open(`${page()}/log`);
    cy.tid('project-log').find('thead th').then(($h) => expect([...$h].map((h) => h.textContent)).to.deep.eq(['When', 'Outcome', 'What', 'Who']));
    // The log has more than 25 lines (every opening is one), so it is paged (#1684); every line of this story fits one page of 100.
    cy.get('#project-log-pager-size').scrollIntoView().select('100', { force: true }).should('have.value', '100');
    cy.tid('project-log').should('contain.text', 'release_checklist: Update from version 1, now version 2. Sent by Sam.')
      .and('contain.text', 'Reason: Keep the paths out of the checklist.')
      .and('contain.text', 'Noticed when a maintainer opened it.')
      .and('contain.text', 'deploy_notes: Remove, from version 1. Sent by Sam.')
      .and('not.contain.text', 'Deploy on Tuesdays.');
    cy.tid('project-log').contains('tr', 'now version 2').find('.badge').should('have.text', 'Approved');
    cy.tid('project-log').contains('a', 'release_checklist').should('have.attr', 'href', memoryPage(ID.checklist));
  });

  it('shows another member only their own requests, and none when they sent none', () => {
    as(w, 'Kim');
    open(requestsPage());
    cy.contains('h1', 'Your requests to shop').should('exist');
    cy.contains('b', 'You have not sent a request to shop.').should('exist');
    cy.request({ url: `/api/fleet/respond/brain/projects/${w.pid}/requests`, log: false }).its('body').should((b) => {
      expect(b.role).to.eq('member');
      expect(b.rows).to.have.length(0);
    });
    open(page());
    cy.tid('requests-link').should('contain.text', 'Your requests').find('.n').should('have.text', '0');
  });

  it('tells the sender when an Admin who is not a member opens their request, and tells them nothing when the Admin only reads the list', () => {
    versionNow(ID.checklist).then((v) => otherCall(w, 'Sam', 'POST', `/projects/${w.pid}/requests`, { action: 'update', memoryId: ID.checklist, version: v, body: 'Tag the release.\nRun every check.\nPublish the notes.\nAnnounce it.\nClose the milestone.\nThank the team.', reason: LONG_WHY })).its('status').should('eq', 201);
    as(w, 'Dana');
    open(requestsPage());
    cy.get('[role=alertdialog]').should('contain.text', 'Read shop\'s requests?').and('contain.text', 'and opening one request also tells the member who sent it.');
    cy.contains('[role=alertdialog] button', 'Cancel').should('be.visible');
    cy.tid('read-confirm-yes').should('have.text', 'Read the requests').click();
    cy.tid('read-banner').should('contain.text', 'Reading shop\'s requests as an Admin who is not a member');
    cy.contains('button', 'Pending 1').should('exist');
    // The list holds the sender's own reason to no Admin who is not a member.
    cy.request({ url: `/api/fleet/respond/brain/projects/${w.pid}/requests?confirm=1`, log: false }).its('body.rows').should((rows) => {
      expect(rows).to.have.length(1);
      expect(rows[0].requestReason).to.eq(null);
    });
    // Reading the list has told Sam nothing: the server records a read before it answers, so this is read after the list was answered.
    otherCall(w, 'Sam', 'GET', '/admin-reads').its('body').should((b) => expect(JSON.stringify(b)).not.to.contain('Dana'));
    row('release_checklist').find('button.mm-open').click();
    cy.get('#rq-title').should('have.text', 'Request to update release_checklist');
    cy.contains('dt', 'Why').next().should('have.text', LONG_WHY);
    as(w, 'Sam');
    open('#/');
    cy.openNotices().contains('.cnote', 'Dana (an Admin) is reading your memories', { timeout: 20000 }).should('exist');
  });

  // Last, because it changes the project's name.
  it('renames the project from its list: the dialog keeps the name rule, a wrong name stays open with its error, and the new name is the page\'s', () => {
    as(w, 'Alex');
    open(page());
    cy.contains('button', 'Rename project').click();
    cy.get('[role=dialog]').should('contain.text', 'Rename shop').and('contain.text', 'Letters, digits and hyphens, at most 60.');
    cy.get('#rn-name').clear().type('not allowed!');
    cy.contains('[role=dialog] button', 'Rename').click();
    cy.get('[role=dialog] [role=alert]').should('exist');
    cy.get('#rn-name').clear().type('shop-renamed');
    cy.contains('[role=dialog] button', 'Rename').click();
    cy.get('[role=dialog]').should('not.exist');
    cy.get('h1').should('contain.text', 'shop-renamed');
  });
});
