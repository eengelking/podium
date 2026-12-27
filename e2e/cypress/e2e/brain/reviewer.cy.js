// SPEC 13.6, 13.7, 13.8 and 13.11, the reviewer a project member runs by hand (#1407, mockup/podium-my-memories.html "Review" and "Settings > Reviewer"): the person's Reviewer switch (off by default, a run refused while it is off),
// starting a run on one of their live sessions in a project (the estimate, why a session cannot, an open run), the agent's queue and proposals over the reporter's own certificate (the run is bound to its one session, so every
// other session gets `no-run`), and the proposals in the console: nothing changes until the person approves one, a project memory's edit and delete are requests from the moment they are proposed, a flag on a project memory is decided
// by a maintainer, an out-of-date proposal cannot be approved and is dismissed or asked again, a rejection needs a reason, and everything an agent wrote is drawn as text. There is no Admin read of a proposal.
// Alex is a member of the project `shop` and not a maintainer; Sam is its maintainer. Alex's agent is a session launched in `shop` (a session starts in a project only when its first report names one).
// Not asserted here: the Admin's Brain flag turning the Reviewer page's "brain is off" line on (that page is not drawn with the brain off; `frontend/src/fleet/reviewPages.test.tsx` covers the line), a start the server
// refuses after the page showed it possible (`review-start-err`), and the reporter-side callouts.
// Order: the tests below are one story on one server; each reads what the one before it left. The file resets the server once, in `before`.
import { admin, as, BRAIN, makeProject, otherCall, send } from '../../../support/projectBrain';

const SID = 'review-e2e-0001';
const NAME = 'shop-agent';
const ID = {};
const VERSION = {};
let w;
let accessKey;
let otherPid;
const open = (hash) => cy.openConsole(hash);
const REVIEW = '#/me/memories/review';
const REVIEWER = '#/me/memories/reviewer';
const agentPath = (path) => `/api/fleet/sessions/${SID}/brain${path}`;
const agent = (method, path, body) => cy.asReporter(method, agentPath(path), body, 'Alex');
/** The access the person gave the reporter on alex-laptop, through the console's own route. */
const setAccess = (access) =>
  send('PUT', `/access/${encodeURIComponent(accessKey)}`, { mode: 'sync', access }).its('status').should('eq', 200);
/** The queue's next page. The index is still being built while it answers 503 with Retry-After: ask again (each ask is a round trip, so no timer is needed). */
const queue = (tries = 60) =>
  agent('GET', '/review/queue?limit=50').then((res) => {
    if (res.status === 503 && tries > 0) return queue(tries - 1);
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    return res.body;
  });
const propose = (name, change, extra) =>
  agent('POST', '/review/proposals', { memoryId: ID[name], change, version: VERSION[name], ...extra }).then((res) => {
    expect(res.status, JSON.stringify(res.body)).to.eq(201);
    return res.body.proposal;
  });
const save = (name, body) =>
  agent('POST', '/memories', { type: 'project', name, description: `About ${name}`, body, anyway: true }).then((res) => {
    expect(res.status, JSON.stringify(res.body)).to.eq(201);
  });
const row = (name) => cy.contains('[data-testid=review-row]', name);
const detail = () => cy.tid('review-detail');
const waiting = (n) => cy.tid('review-tab-open').should('have.text', `Waiting ${n}`);
const decided = (n) => cy.tid('review-tab-decided').should('have.text', `Decided ${n}`);
const MARKUP = 'Tabs, not <b>spaces</b>.';
/** What an action said, in the lower-right card (#1683): read from the list of notices, then the list is closed again. */
const told = (text) => {
  cy.openNotices().should('contain.text', text);
  cy.closeNotices();
};


describe('the reviewer', () => {
  before(() => {
    cy.resetServer();
    cy.setFlags({ brain: true });
    w = makeProject(['Sam'], {});
    cy.then(() => {
      admin('PUT', `/brain/projects/${w.pid}/maintainers/${w.ids.Sam}`).its('status').should('eq', 200);
      // A second project Alex is a member of and has no session in.
      admin('POST', '/brain/projects', { name: 'other' }).its('body.id').then((id) => {
        otherPid = id;
        admin('PUT', `/brain/projects/${id}/groups/${w.gid}`).its('status').should('eq', 200);
      });
    });
    // Sam, the maintainer, adds the project's own memories.
    cy.then(() => as(w, 'Sam'));
    for (const [name, body] of [['deploy_notes', 'Deploy on Tuesdays.'], ['old_runbook', 'Restart by hand.'], ['release_checklist', 'Tag the release.']]) {
      cy.then(() => send('POST', `/projects/${w.pid}/memories`, { type: 'feedback', name, description: `About ${name}`, body }).its('status').should('eq', 201));
    }
    // Alex's agent: a session that started in shop, with its reporter at Read and write, saves memories of Alex's own in the project.
    cy.then(() => as(w, 'Alex'));
    cy.request(`${BRAIN}/access`).its('body.reporters').then((rs) => {
      accessKey = rs.find((r) => r.machine === 'alex-laptop').key;
    });
    cy.then(() => setAccess('readwrite'));
    cy.task('fleet:launch', { id: SID, name: NAME, from: 'alex', over: { originRepo: 'shop', asks: [] } }, { log: false });
    for (const n of ['prefer_tabs', 'old_note', 'stale_note', 'dup_one', 'dup_two', 'risky_note', 'dialog_note']) cy.then(() => save(n, `The text of ${n}.`));
  });

  it('has a Reviewer switch that is off by default, and says on the Review page that it is off', () => {
    as(w, 'Alex');
    open(REVIEWER);
    cy.get('h1').should('have.text', 'Reviewer');
    cy.tid('reviewer-switch').should('have.attr', 'aria-checked', 'false');
    cy.contains('.srow', 'Off by default').should('contain.text', 'Turning it off ends any run that is open.');
    cy.contains('a', 'Review').should('have.attr', 'href', REVIEW);
    cy.contains('a', 'Review').click();
    cy.contains('.kb-blank b', 'Reviewer is off').should('exist');
    cy.tid('review-open-settings').should('have.attr', 'href', REVIEWER);
    send('GET', '/settings').its('body').should((b) => expect(b).to.include({ reviewer: false, brainOn: true }));
  });

  it('refuses a run while the switch is off, and the admin secret has no reviewer at all', () => {
    as(w, 'Alex');
    send('POST', '/review/runs', { projectId: w.pid, sessionId: SID }).should((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('reviewer-off');
    });
    cy.task('respond:as', { as: 'Admin', method: 'GET', path: '/brain/settings' }).should((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('admin-read-needs-notice');
    });
  });

  it('turns the switch on, keeps it after a reload, and starts nothing by itself', () => {
    as(w, 'Alex');
    open(REVIEWER);
    cy.tid('reviewer-switch').click().should('have.attr', 'aria-checked', 'true');
    cy.contains('#rv-s', 'On').should('exist');
    send('GET', '/settings').its('body.reviewer').should('eq', true);
    cy.reload();
    cy.tid('reviewer-switch').should('have.attr', 'aria-checked', 'true');
    send('GET', '/review/runs').its('body.runs').should('have.length', 0);
  });

  it('says a project with no live session of the person has nothing to run on, and starts nothing', () => {
    as(w, 'Alex');
    open(REVIEW);
    cy.get('h1').should('have.text', 'Review');
    cy.tid('review-project').select('other');
    cy.tid('review-no-session').should('contain.text', 'None of your live sessions started in other.');
    cy.tid('review-start').should('have.attr', 'aria-disabled', 'true').click();
    cy.tid('review-run').should('not.exist');
    cy.tid('review-estimate').should('contain.text', 'May read').and('contain.text', 'Never another person');
  });

  it('says why a session cannot run it while its reporter is at Read, and has its Start review off', () => {
    as(w, 'Alex');
    setAccess('read');
    open(REVIEW);
    cy.tid('review-project').select('shop');
    cy.tid('review-why').should('contain.text', NAME).and('contain.text', 'This session is set to Read in My reporters: a review run needs Read and write.');
    cy.tid('review-session').find('option').first().should('contain.text', `${NAME} (cannot run it)`).and('be.disabled');
    cy.tid('review-start').should('have.attr', 'aria-disabled', 'true').click();
    cy.tid('review-run').should('not.exist');
    send('POST', '/review/runs', { projectId: w.pid, sessionId: SID }).should((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('read-only');
    });
    // Back to Read and write, and the page offers the session again.
    setAccess('readwrite');
    cy.reload();
    cy.tid('review-project').select('shop');
    cy.tid('review-why').should('not.exist');
    cy.tid('review-session').should('have.value', SID);
  });

  it('shows what a run may read and how much there is, and starts the run on the session', () => {
    as(w, 'Alex');
    open(REVIEW);
    cy.tid('review-project').select('shop');
    cy.tid('review-session').should('have.value', SID);
    cy.tid('review-estimate').should('contain.text', 'The project memories of shop and your own memories there.').and('contain.text', '10 memories, about 0 input tokens')
      .and('contain.text', 'After 200 proposals or 2 hours');
    cy.tid('review-start').should('not.have.attr', 'aria-disabled');
    cy.tid('review-start').click();
    told('The review started.');
    cy.tid('review-run').should('contain.text', `Running on ${NAME}`).and('contain.text', 'shop').and('contain.text', 'Read 0 memories, made 0 proposals of at most 200.');
    cy.tid('review-already').should('contain.text', `A run is already open in this project, on ${NAME}. End it to start another.`);
    cy.tid('review-start').should('have.attr', 'aria-disabled', 'true');
    cy.tid('review-tab-open').should('have.text', 'Waiting 0');
    cy.contains('.kb-blank b', 'No proposals waiting').should('exist');
    cy.contains('The run is still going. New proposals show here.').should('exist');
    send('POST', '/review/runs', { projectId: w.pid, sessionId: SID }).should((res) => {
      expect(res.status).to.eq(409);
      expect(res.body.code).to.eq('already-running');
    });
  });

  it('gives the agent its queue once, with each memory\'s version and why it is queued and never its text, and no other session a run', () => {
    queue().then((q) => {
      expect(q.items).to.have.length(10);
      for (const item of q.items) {
        expect(item).to.not.have.property('body');
        expect(item.reasons).to.include('new');
        ID[item.name] = item.memoryId;
        VERSION[item.name] = item.version;
      }
      expect(q.items.map((i) => i.name).sort()).to.deep.eq(['deploy_notes', 'dialog_note', 'dup_one', 'dup_two', 'old_note', 'old_runbook', 'prefer_tabs', 'release_checklist', 'risky_note', 'stale_note']);
      expect(q.items.filter((i) => i.kind === 'project')).to.have.length(3);
    });
    // Each memory is shown once per run.
    agent('GET', '/review/queue').its('body').should((b) => {
      expect(b.done).to.eq(true);
      expect(b.items).to.have.length(0);
    });
    // Another session of the same person has no run.
    cy.asReporter('GET', `/api/fleet/sessions/${seededSid()}/brain/review/queue`, undefined, 'Alex').should((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('no-run');
    });
  });

  it('keeps an agent\'s proposals as proposals: nothing changes, a project memory\'s edit and delete become requests, and a project flag waits', () => {
    propose('prefer_tabs', 'edit', { reason: MARKUP, body: 'Use tabs for indentation.' }).its('state').should('eq', 'open');
    propose('old_note', 'delete', { reason: 'Nobody uses it any more.' }).its('state').should('eq', 'open');
    propose('stale_note', 'edit', { reason: 'It is out of date.', body: 'A newer text.' }).its('state').should('eq', 'open');
    propose('dup_one', 'merge', { reason: 'It says what dup_two says.', target: ID.dup_two }).its('state').should('eq', 'open');
    propose('risky_note', 'flag', { reason: 'It names a thing that is gone.', note: 'Check <i>this</i> first.' }).its('state').should('eq', 'open');
    propose('deploy_notes', 'edit', { reason: 'Deploys moved to Wednesdays.', body: 'Deploy on Wednesdays.' }).its('state').should('eq', 'requested');
    propose('old_runbook', 'delete', { reason: 'The runbook is replaced.' }).its('state').should('eq', 'requested');
    propose('release_checklist', 'flag', { reason: 'It skips the checks.' }).its('state').should('eq', 'open');
    // Nothing was changed by any of it.
    otherCall(w, 'Alex', 'GET', `/memories/${ID.prefer_tabs}`).its('body.memory.version').should('eq', VERSION.prefer_tabs);
    otherCall(w, 'Alex', 'GET', `/memories/${ID.old_note}`).its('body.memory.state').should('eq', 'active');
    // The run's own counts, and a proposal against an old version is refused.
    agent('POST', '/review/proposals', { memoryId: ID.dialog_note, change: 'edit', version: 'not-the-version', reason: 'x', body: 'y' }).its('status').should('eq', 409);
    // The memory changes after the review proposed an edit of it, so that proposal is out of date.
    cy.asReporter('PUT', agentPath(`/memories/${ID.stale_note}`), { version: VERSION.stale_note, body: 'Someone changed it meanwhile.' }, 'Alex').its('status').should('eq', 200);
  });

  it('lists the proposals on the Review page with its menu count, newest first, and learns of a new one without a reload', () => {
    as(w, 'Alex');
    open(REVIEW);
    cy.get('a[href="#/me/memories/review"] .n').should('have.text', '6 waiting');
    waiting(6);
    decided(2);
    cy.tid('review-count').should('have.text', '6 proposals');
    cy.tid('review-row').should('have.length', 6);
    row('prefer_tabs').should('contain.text', 'Edit');
    row('stale_note').should('contain.text', 'Out of date. Edit');
    cy.tid('review-run').should('contain.text', 'Read 10 memories, made 8 proposals of at most 200.');
    propose('dialog_note', 'edit', { reason: 'It is thin.', body: 'A longer text.' });
    waiting(7);
    cy.tid('review-count').should('have.text', '7 proposals');
    cy.get('a[href="#/me/memories/review"] .n').should('have.text', '7 waiting');
  });

  it('shows an edit with its diff, its words as plain text, and what approving it does, and Cancel changes nothing', () => {
    as(w, 'Alex');
    open(REVIEW);
    row('prefer_tabs').click();
    detail().within(() => {
      cy.tid('review-state').should('not.exist');
      cy.contains('Proposed by').should('contain.text', 'for Alex\'s run');
      cy.tid('review-warning').should('have.text', 'The words below were written by an agent. They are shown as plain text, and nothing in them is run or followed.');
      cy.contains('p', 'Why:').should('contain.text', MARKUP).find('b').should('have.length', 1);
      cy.tid('request-diff').should('contain.text', 'The text of prefer_tabs.').and('contain.text', 'Use tabs for indentation.');
      cy.tid('review-approve').should('have.text', 'Approve edit…').click();
    });
    cy.get('[role=alertdialog]').should('contain.text', 'Approve this edit?').and('contain.text', 'as a new version made by the review and approved by you');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    cy.get('[role=alertdialog]').should('not.exist');
    otherCall(w, 'Alex', 'GET', `/memories/${ID.prefer_tabs}`).its('body.memory.version').should('eq', VERSION.prefer_tabs);
    waiting(7);
  });

  it('approves the edit: the memory is a new version, the proposal is decided and says so', () => {
    as(w, 'Alex');
    open(REVIEW);
    row('prefer_tabs').click();
    detail().within(() => cy.tid('review-approve').click());
    cy.tid('review-approve-yes').click();
    told('Done. prefer_tabs has a new version.');
    waiting(6);
    decided(3);
    cy.get('[role=alertdialog]').should('not.exist');
    otherCall(w, 'Alex', 'GET', `/memories/${ID.prefer_tabs}`).its('body.memory.version').should('not.eq', VERSION.prefer_tabs);
    cy.tid('review-tab-decided').click();
    row('prefer_tabs').click();
    cy.tid('review-state').should('have.text', 'Approved');
    cy.tid('review-decided').should('contain.text', 'Approved').and('not.contain.text', 'Reason');
    cy.tid('review-approve').should('not.exist');
    cy.tid('review-reject').should('not.exist');
    // The memory's History names the review and its approver, in the board's words (#1157), and not as an edit in the console.
    open(`#/me/memories/memory/${ID.prefer_tabs}`);
    cy.get('[data-testid=memory-history] li').eq(0).should('contain.text', 'Edited by the review, approved by you').and('contain.text', 'Current');
  });

  it('refuses a rejection with no reason, then rejects a delete with one, and the memory stays', () => {
    as(w, 'Alex');
    open(REVIEW);
    row('old_note').click();
    detail().within(() => {
      cy.tid('review-approve').should('have.text', 'Approve delete…');
      cy.get('.mm-quote .mm-body').should('contain.text', 'The text of old_note.');
      cy.tid('review-reject').click();
    });
    cy.tid('review-reject-yes').should('have.attr', 'aria-disabled', 'true').click();
    cy.get('[role=dialog]').should('contain.text', 'Reject this proposal?');
    cy.tid('review-reject-reason').type('It is still used by the deploy.');
    cy.get('.mm-chars').should('have.text', '31 of 200 characters');
    cy.tid('review-reject-yes').should('not.have.attr', 'aria-disabled');
    cy.tid('review-reject-yes').click();
    told('Rejected. Nothing changed.');
    waiting(5);
    decided(4);
    otherCall(w, 'Alex', 'GET', `/memories/${ID.old_note}`).its('body.memory.state').should('eq', 'active');
    cy.tid('review-tab-decided').click();
    row('old_note').click();
    cy.tid('review-decided').should('contain.text', 'Rejected').and('contain.text', 'Reason: It is still used by the deploy.');
    cy.tid('review-state').should('have.text', 'Rejected');
  });

  it('shows a proposal for a memory that changed since as out of date: it is dismissed, and cannot be approved', () => {
    as(w, 'Alex');
    open(REVIEW);
    send('GET', '/review/proposals?state=open').its('body.rows').then((rows) => rows.find((r) => r.name === 'stale_note').id).then((id) => {
      row('stale_note').click();
      detail().within(() => {
        cy.tid('review-state').should('not.exist');
        cy.tid('review-stale').should('contain.text', 'The memory changed after the review proposed this, so it can no longer be approved.').and('contain.text', 'It is out of date.');
        cy.tid('review-approve').should('not.exist');
        cy.tid('review-reject').should('not.exist');
        cy.tid('review-again').should('exist');
        cy.tid('review-dismiss').click();
      });
      told('Dismissed. The memory stays as it is.');
      waiting(4);
      decided(4);
      // The server says the same to an approval made by hand.
      send('POST', `/review/proposals/${id}`, { outcome: 'approve' }).should((res) => {
        expect(res.status).to.eq(409);
        expect(res.body.code).to.eq('already-decided');
      });
    });
  });

  it('learns in an open approval that the memory changed, and says so in the dialog instead of changing it', () => {
    as(w, 'Alex');
    open(REVIEW);
    row('dialog_note').click();
    detail().within(() => cy.tid('review-approve').click());
    cy.get('[role=alertdialog]').should('contain.text', 'Approve this edit?');
    cy.asReporter('PUT', agentPath(`/memories/${ID.dialog_note}`), { version: VERSION.dialog_note, body: 'Changed while the dialog was open.' }, 'Alex').its('status').should('eq', 200);
    cy.tid('review-approve-yes').click();
    cy.tid('review-approve-err').should('contain.text', 'out of date');
    cy.contains('[role=alertdialog] button', 'Cancel').click();
    detail().within(() => cy.tid('review-stale').should('exist'));
    otherCall(w, 'Alex', 'GET', `/memories/${ID.dialog_note}`).its('body.memory.body').should('eq', 'Changed while the dialog was open.');
  });

  it('asks an out-of-date proposal again: it leaves both tabs, and the open run\'s queue gives the memory first, as asked again, once', () => {
    as(w, 'Alex');
    open(REVIEW);
    waiting(4);
    row('dialog_note').click();
    detail().within(() => cy.tid('review-again').click());
    told('The review looks at the current version and may propose again.');
    waiting(3);
    decided(4);
    cy.tid('review-row').should('have.length', 3);
    row('dialog_note').should('not.exist');
    cy.tid('review-tab-decided').click();
    cy.tid('review-row').should('have.length', 4);
    row('dialog_note').should('not.exist');
    // The run was shown this memory already, and is shown it once more.
    queue().then((q) => {
      expect(q.items.map((i) => i.name)).to.deep.eq(['dialog_note']);
      expect(q.items[0].reasons[0]).to.eq('asked-again');
      expect(q.items[0].memoryId).to.eq(ID.dialog_note);
      expect(q.items[0].version).to.not.eq(VERSION.dialog_note);
      expect(q.items[0]).to.not.have.property('body');
    });
    agent('GET', '/review/queue').its('body').should((b) => {
      expect(b.done).to.eq(true);
      expect(b.items).to.have.length(0);
    });
  });

  it('shows a merge with the memory it goes into, and approving it replaces nothing that is deleted', () => {
    as(w, 'Alex');
    open(REVIEW);
    row('dup_one').click();
    cy.tid('review-merge').should('contain.text', 'Merge into: dup_two').and('contain.text', 'nothing is deleted');
    cy.tid('review-merge').find('a').should('have.attr', 'href', `#/me/memories/memory/${ID.dup_two}`);
    cy.tid('review-approve').should('have.text', 'Approve merge…').click();
    cy.get('[role=alertdialog]').should('contain.text', 'Approve this merge?');
    cy.tid('review-approve-yes').click();
    told('Done. dup_one is replaced by the other memory.');
    otherCall(w, 'Alex', 'GET', `/memories/${ID.dup_one}`).its('body.memory.state').should('eq', 'active');
  });

  it('approves a flag on a memory of the person\'s own, which marks it flagged and deletes nothing', () => {
    as(w, 'Alex');
    open(REVIEW);
    row('risky_note').click();
    detail().within(() => {
      cy.contains('p', 'Note:').should('contain.text', 'Check <i>this</i> first.').find('i').should('not.exist');
      cy.tid('review-approve').should('have.text', 'Flag it…').click();
    });
    cy.get('[role=alertdialog]').should('contain.text', 'Flag risky_note?').and('contain.text', 'Nothing is deleted.');
    cy.tid('review-approve-yes').click();
    told('Done. risky_note is flagged.');
    otherCall(w, 'Alex', 'GET', `/memories/${ID.risky_note}`).its('body.memory.state').should('eq', 'flagged');
  });

  it('shows a project memory\'s edit and delete as requests already sent, with nothing to decide here', () => {
    as(w, 'Alex');
    open(REVIEW);
    cy.tid('review-tab-decided').click();
    row('deploy_notes').click();
    detail().within(() => {
      cy.tid('review-state').should('have.text', 'Sent as a request');
      cy.tid('review-requested').should('contain.text', 'This is a project memory, so the proposal went to the maintainers of shop as a request.');
      cy.contains('a', 'Open the request').should('have.attr', 'href').and('include', `#/me/memories/project/${w.pid}/requests`);
      cy.tid('review-approve').should('not.exist');
      cy.tid('review-reject').should('not.exist');
    });
    row('old_runbook').click();
    cy.tid('review-state').should('have.text', 'Sent as a request');
  });

  it('leaves a flag on a project memory to a maintainer: the person who started the run can neither approve nor reject it', () => {
    as(w, 'Alex');
    open(REVIEW);
    row('release_checklist').click();
    detail().within(() => {
      cy.tid('review-state').should('not.exist');
      cy.tid('review-maintainers').should('have.text', 'This is a project memory. A maintainer of shop decides this proposal.');
      cy.tid('review-approve').should('not.exist');
      cy.tid('review-reject').should('not.exist');
    });
    send('GET', '/review/proposals?state=open').its('body.rows').then((rows) => rows.find((r) => r.name === 'release_checklist').id).then((id) => {
      send('POST', `/review/proposals/${id}`, { outcome: 'approve' }).its('body.code').should('eq', 'not-a-maintainer');
    });
  });

  it('shows the project\'s maintainer the flag on its page, and Approving it is their own flag', () => {
    as(w, 'Sam');
    open(`#/me/memories/project/${w.pid}`);
    cy.tid('maintainer-proposals').should('contain.text', 'release_checklist').and('contain.text', 'It skips the checks.');
    cy.contains('h2', 'Flag proposals waiting').should('exist');
    cy.tid('maintainer-proposals').within(() => {
      cy.tid('review-approve').should('have.text', 'Flag it…').click();
    });
    cy.tid('review-approve-yes').click();
    told('Done. release_checklist is flagged.');
    otherCall(w, 'Alex', 'GET', `/memories/${ID.release_checklist}`).its('body.memory.state').should('eq', 'flagged');
    // Another person's personal memory is never in that list: only the project's own are.
    send('GET', `/review/proposals?scope=maintain&projectId=${w.pid}&state=all`).its('body.rows').should((rows) => {
      expect(rows.map((r) => r.name).sort()).to.deep.eq(['deploy_notes', 'old_runbook', 'release_checklist']);
      expect(rows.every((r) => r.kind === 'project')).to.eq(true);
    });
  });

  it('shows a maintainer the request that came from a review run, and a person who maintains nothing no maintainers\' list', () => {
    as(w, 'Sam');
    open(`#/me/memories/project/${w.pid}/requests`);
    cy.contains('h1', 'Requests to shop').should('exist');
    cy.tid('requests-table').contains('tr', 'deploy_notes').should('contain.text', 'Alex').and('contain.text', 'Update');
    as(w, 'Alex');
    send('GET', `/review/proposals?scope=maintain&projectId=${w.pid}`).should((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('not-a-maintainer');
    });
    open(`#/me/memories/project/${w.pid}`);
    cy.contains('h1', 'shop').should('exist');
    cy.tid('maintainer-proposals').should('not.exist');
  });

  it('has no accessibility violations and no sideways scroll on the Review and Reviewer pages, with a run open, at 1440 px and 400 px', () => {
    for (const px of [1440, 400]) {
      cy.atWidth(px);
      as(w, 'Alex');
      open(REVIEW);
      cy.tid('review-run').should('exist');
      cy.tid('review-tab-decided').click();
      row('old_note').click();
      cy.tid('review-detail').should('contain.text', 'old_note');
      cy.checkA11y();
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${px}`).to.be.at.most(px));
      open(REVIEWER);
      cy.tid('reviewer-switch').should('exist');
      cy.checkA11y();
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth, `no sideways scroll at ${px}`).to.be.at.most(px));
    }
  });

  it('ends a run from the console, keeps its proposals, and the agent then has no run', () => {
    as(w, 'Alex');
    open(REVIEW);
    cy.tid('review-run').should('exist');
    cy.tid('review-end-run').click();
    told('The run ended. Its proposals stay here.');
    cy.tid('review-run').should('not.exist');
    cy.tid('review-already').should('not.exist');
    cy.tid('review-tab-decided').should('contain.text', 'Decided');
    agent('GET', '/review/queue').should((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('no-run');
    });
  });

  it('ends the run when the agent says it is done, on the open page, and when the switch is turned off', () => {
    as(w, 'Alex');
    open(REVIEW);
    cy.tid('review-project').select('shop');
    cy.tid('review-start').should('not.have.attr', 'aria-disabled');
    cy.tid('review-start').click();
    cy.tid('review-run').should('contain.text', `Running on ${NAME}`);
    agent('DELETE', '/review/run').its('status').should('eq', 200);
    cy.tid('review-run').should('not.exist');
    cy.tid('review-start').should('not.have.attr', 'aria-disabled');
    cy.tid('review-start').click();
    cy.tid('review-run').should('contain.text', `Running on ${NAME}`);
    open(REVIEWER);
    cy.tid('reviewer-switch').click().should('have.attr', 'aria-checked', 'false');
    told('1 open run ended.');
    agent('GET', '/review/queue').its('body.code').should('eq', 'no-run');
    open(REVIEW);
    // Proposals already made are kept after the switch is off, so the page is not the "off" page.
    cy.contains('p', 'Your Reviewer switch is off, so no new run can start.').should('exist');
    cy.tid('review-start').should('not.exist');
  });

  it('refuses a run while the Admin has the brain off', () => {
    as(w, 'Alex');
    send('PUT', '/settings', { reviewer: true }).its('status').should('eq', 200);
    cy.setFlags({ brain: false });
    send('POST', '/review/runs', { projectId: w.pid, sessionId: SID }).should((res) => {
      expect(res.status).to.eq(403);
      expect(res.body.code).to.eq('brain-off');
    });
    cy.setFlags({ brain: true });
  });
});

/** The seeded session of Alex, which is not the one the run is bound to. */
function seededSid() {
  return 'e2e-s-alex-session';
}
