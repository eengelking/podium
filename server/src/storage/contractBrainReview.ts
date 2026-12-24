// Contract cases for the reviewer (#1407, SPEC 13.6, 13.9 and 13.11): the Reviewer switch is off until a person turns it on; a run is bound to one session, one open run for a session and for a person in a project, and ends
// when its two hours pass; a run counts the memories it was shown once each; a proposal changes no memory, is decided once and is stale or gone with the memory; and a purge for an exposed secret leaves no text in the review log. The
// expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { DAY_MS, type BrainActor, type BrainContentIn, type MemoryView } from './brainRows.js';
import { REVIEW_KEEP_DAYS, REVIEW_RUN_MS, type NewProposal } from './brainReviewRows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
const text = (over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'project', name: 'Prefer tabs', description: 'When editing', body: 'Use tabs.', tags: [], resources: [], ...over });
const memory = (s: Storage, projectId: number, over: Partial<BrainContentIn> = {}): Promise<MemoryView> => s.brain.createMemory({ kind: 'project', projectId, content: text(over), author: AGENT }, T0);

/** A proposal about a memory at its current version. */
const proposal = (m: MemoryView, run: string, over: Partial<NewProposal> = {}): NewProposal => ({ runId: run, memoryId: m.id, memoryKind: m.kind, memoryName: m.current!.content.name, baseVersion: m.versionId!, change: 'delete', reason: 'it is out of date', ...over });

export function brainReviewCases(o: Openers): void {
  onEachAdapter(o, 'the Reviewer switch is off until a person turns it on, and is the person\'s own (#1407)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    expect(await s.brainReview.reviewerOn(ed.id)).toBe(false);
    await s.brainReview.setReviewer(ed.id, true, T0);
    expect(await s.brainReview.reviewerOn(ed.id)).toBe(true);
    expect(await s.brainReview.reviewerOn(dana.id)).toBe(false);
    await s.brainReview.setReviewer(ed.id, false, T0 + 1);
    expect(await s.brainReview.reviewerOn(ed.id)).toBe(false);
    await s.brainReview.setReviewer(ed.id, true, T0 + 2);
    expect(await s.brainReview.reviewerOn(ed.id)).toBe(true);
    await expect(s.brainReview.setReviewer(ed.id, true, 1.5)).rejects.toBeInstanceOf(RangeError);
  });

  onEachAdapter(o, 'a run is bound to one session: one open run for a session and for a person in a project, and none for any other session (#1407)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const run = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0 + 1);
    expect(run).toEqual({ id: run.id, starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id, startedAt: T0 + 1, endedAt: null, endedHow: null, agent: null, reads: 0, proposals: 0 });
    expect(await s.brainReview.runOfSession('sess-1', T0 + 2)).toEqual(run);
    expect(await s.brainReview.runOfSession('sess-2', T0 + 2)).toBeUndefined();
    expect(await s.brainReview.getRun('no-such-run', T0 + 2)).toBeUndefined();
    // The session has its run, and the person has theirs in the project; another session of theirs in another project, and another person's, are fine.
    await refused(s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: beta.id }, T0 + 3), 'already-running');
    await refused(s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-2', projectId: alpha.id }, T0 + 3), 'already-running');
    await refused(s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: '', projectId: alpha.id }, T0 + 3), 'invalid');
    await refused(s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-2', projectId: 0 }, T0 + 3), 'invalid');
    const second = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-2', projectId: beta.id }, T0 + 4);
    const theirs = await s.brainReview.startRun({ starterId: dana.id, starterName: 'dana', sessionId: 'sess-3', projectId: alpha.id }, T0 + 5);
    // The first call that names the agent stands.
    await s.brainReview.noteAgent(run.id, { id: 'agent-1', name: 'reviewer' });
    await s.brainReview.noteAgent(run.id, { id: 'agent-2', name: 'other' });
    expect((await s.brainReview.getRun(run.id, T0 + 6))?.agent).toEqual({ id: 'agent-1', name: 'reviewer' });
    // Open runs first, then the later started first, and only the person's own.
    expect((await s.brainReview.runsOf(ed.id, T0 + 6)).map((r) => r.id)).toEqual([second.id, run.id]);
    expect((await s.brainReview.runsOf(dana.id, T0 + 6)).map((r) => r.id)).toEqual([theirs.id]);
    // Ending is once: the first end stands. A session that ended has no run, and the person can start another.
    const ended = await s.brainReview.endRun(run.id, 'starter', T0 + 7);
    expect(ended).toMatchObject({ endedAt: T0 + 7, endedHow: 'starter' });
    expect(await s.brainReview.endRun(run.id, 'session', T0 + 8)).toMatchObject({ endedAt: T0 + 7, endedHow: 'starter' });
    expect(await s.brainReview.endRun('no-such-run', 'starter', T0 + 8)).toBeUndefined();
    expect(await s.brainReview.runOfSession('sess-1', T0 + 8)).toBeUndefined();
    expect((await s.brainReview.runsOf(ed.id, T0 + 8)).map((r) => [r.id, r.endedHow])).toEqual([[second.id, null], [run.id, 'starter']]);
    expect(await s.brainReview.endRunOfSession('sess-2', 'session', T0 + 9)).toMatchObject({ id: second.id, endedHow: 'session' });
    expect(await s.brainReview.endRunOfSession('sess-2', 'session', T0 + 9)).toBeUndefined();
    await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0 + 10);
  });

  onEachAdapter(o, 'a run ends after two hours, at the moment its time ran out, and a call after that finds no run (#1407)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const m = await memory(s, alpha.id);
    const run = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0);
    expect(await s.brainReview.runOfSession('sess-1', T0 + REVIEW_RUN_MS - 1)).toMatchObject({ id: run.id, endedAt: null });
    expect(await s.brainReview.runOfSession('sess-1', T0 + REVIEW_RUN_MS)).toBeUndefined();
    expect(await s.brainReview.getRun(run.id, T0 + REVIEW_RUN_MS + 5)).toMatchObject({ endedAt: T0 + REVIEW_RUN_MS, endedHow: 'time' });
    await refused(s.brainReview.noteReads(run.id, [m.id], T0 + REVIEW_RUN_MS + 5), 'no-run');
    await refused(s.brainReview.propose(proposal(m, run.id), T0 + REVIEW_RUN_MS + 5), 'no-run');
    // A run that is over is no obstacle to the next, in the same session and project.
    const next = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0 + REVIEW_RUN_MS + 6);
    expect(next.endedAt).toBeNull();
    // Settled when listed, too.
    const later = T0 + 3 * REVIEW_RUN_MS;
    expect((await s.brainReview.runsOf(ed.id, later)).map((r) => r.endedHow)).toEqual(['time', 'time']);
    // And an end by the caller of a run that ran out keeps the end by time.
    expect(await s.brainReview.endRun(next.id, 'starter', later)).toMatchObject({ endedHow: 'time' });
  });

  onEachAdapter(o, 'a run counts each memory it was shown once, and the queue knows when a memory was last shown to any run (#1407)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const a = await memory(s, alpha.id, { name: 'a' });
    const b = await memory(s, alpha.id, { name: 'b' });
    const c = await memory(s, alpha.id, { name: 'c' });
    const run = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0 + 1);
    expect(await s.brainReview.noteReads(run.id, [b.id, a.id], T0 + 2)).toEqual([b.id, a.id]);
    // The same again counts none; a new one counts.
    expect(await s.brainReview.noteReads(run.id, [a.id, c.id], T0 + 3)).toEqual([c.id]);
    expect(await s.brainReview.readsOf(run.id)).toEqual([...[a.id, b.id].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)), c.id]);
    expect((await s.brainReview.getRun(run.id, T0 + 4))?.reads).toBe(3);
    await s.brainReview.endRun(run.id, 'reviewer', T0 + 5);
    const other = await s.brainReview.startRun({ starterId: dana.id, starterName: 'dana', sessionId: 'sess-2', projectId: alpha.id }, T0 + 6);
    await s.brainReview.noteReads(other.id, [a.id], T0 + 7);
    expect(await s.brainReview.lastReviewed([a.id, b.id, c.id])).toEqual([
      { memoryId: a.id, t: T0 + 7 }, { memoryId: b.id, t: T0 + 2 }, { memoryId: c.id, t: T0 + 3 },
    ].sort((x, y) => (x.memoryId < y.memoryId ? -1 : 1)));
    expect(await s.brainReview.lastReviewed([])).toEqual([]);
    await refused(s.brainReview.noteReads(run.id, [a.id], T0 + 8), 'no-run');
    await refused(s.brainReview.noteReads('no-such-run', [a.id], T0 + 8), 'no-run');
  });

  onEachAdapter(o, 'a proposal changes nothing, is decided once, and an approved one keeps no text (#1407)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const m = await memory(s, alpha.id);
    const target = await memory(s, alpha.id, { name: 'Prefer spaces' });
    const run = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0 + 1);
    const agent = { id: 'agent-1', name: 'reviewer' };
    const flag = await s.brainReview.propose(proposal(m, run.id, { change: 'flag', reason: 'wrong', note: ' the build uses spaces ', agent }), T0 + 2);
    expect(flag).toEqual({
      id: flag.id, runId: run.id, starterId: ed.id, starterName: 'ed', projectId: alpha.id, memoryId: m.id, memoryKind: 'project', memoryName: 'Prefer tabs', baseVersion: m.versionId, change: 'flag', reason: 'wrong', note: 'the build uses spaces', content: null, targetMemory: null,
      state: 'open', createdAt: T0 + 2, decidedAt: null, decidedBy: null, decisionReason: null, requestId: null, agent,
    });
    const edit = await s.brainReview.propose(proposal(m, run.id, { change: 'edit', reason: 'clearer', content: text({ body: 'Use tabs, never spaces.' }) }), T0 + 3);
    const merge = await s.brainReview.propose(proposal(m, run.id, { change: 'merge', reason: 'the same thing', targetMemory: target.id }), T0 + 4);
    const del = await s.brainReview.propose(proposal(m, run.id), T0 + 5);
    // The memory is exactly as it was.
    expect(await s.brain.memoryView(m.id)).toMatchObject({ rev: 1, versionId: m.versionId, state: 'active' });
    expect((await s.brainReview.getRun(run.id, T0 + 6))?.proposals).toBe(4);
    // An edit's text is read only when asked for.
    expect((await s.brainReview.getProposal(edit.id))?.content).toBeNull();
    expect((await s.brainReview.getProposal(edit.id, { withContent: true }))?.content).toEqual(text({ body: 'Use tabs, never spaces.' }));
    // Newest first, by id when equal, for a person, a project, a run and a memory.
    const listed = await s.brainReview.listProposals({ starterId: ed.id });
    expect(listed).toMatchObject({ total: 4, page: 1 });
    expect(listed.rows.map((r) => r.id)).toEqual([del.id, merge.id, edit.id, flag.id]);
    expect(listed.rows.every((r) => r.content === null)).toBe(true);
    expect((await s.brainReview.listProposals({ runId: run.id, states: ['open'] }, { page: 2, pageSize: 3 })).rows.map((r) => r.id)).toEqual([flag.id]);
    expect((await s.brainReview.listProposals({ projectId: alpha.id }, {}, { withContent: true })).rows.find((r) => r.id === edit.id)?.content).not.toBeNull();
    expect((await s.brainReview.listProposals({ memoryId: m.id, states: ['approved'] })).total).toBe(0);
    // Only a project's own memories, or only a person's.
    const mine = await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: alpha.id, content: text({ type: 'feedback', name: 'Mine' }), author: AGENT }, T0);
    const personalProposal = await s.brainReview.propose(proposal(mine, run.id), T0 + 5);
    expect((await s.brainReview.listProposals({ projectIds: [alpha.id], memoryKind: 'personal' })).rows.map((r) => r.id)).toEqual([personalProposal.id]);
    expect((await s.brainReview.listProposals({ projectIds: [alpha.id], memoryKind: 'project' })).total).toBe(4);
    // Only the projects asked for: a person who left one reads none of its proposals.
    expect((await s.brainReview.listProposals({ starterId: ed.id, projectIds: [alpha.id, alpha.id + 100] })).total).toBe(5);
    expect((await s.brainReview.listProposals({ starterId: ed.id, projectIds: [alpha.id + 100] })).total).toBe(0);
    expect(await s.brainReview.listProposals({ starterId: ed.id, projectIds: [] })).toMatchObject({ total: 0, page: 1, rows: [] });
    await refused(s.brainReview.listProposals({}), 'invalid');
    await refused(s.brainReview.listProposals({ starterId: ed.id, states: ['nope' as never] }), 'invalid');
    // Decided once.
    const approved = await s.brainReview.decideProposal(edit.id, 'approved', ed.id, T0 + 7);
    expect(approved).toMatchObject({ state: 'approved', decidedAt: T0 + 7, decidedBy: ed.id, content: null, decisionReason: null, requestId: null });
    expect((await s.brainReview.getProposal(edit.id, { withContent: true }))?.content).toBeNull();
    await refused(s.brainReview.decideProposal(edit.id, 'rejected', ed.id, T0 + 8, { reason: 'no' }), 'already-decided');
    await refused(s.brainReview.decideProposal('no-such-proposal', 'approved', ed.id, T0 + 8), 'not-found');
    expect(await s.brainReview.decideProposal(flag.id, 'rejected', ed.id, T0 + 8, { reason: 'not so' })).toMatchObject({ state: 'rejected', decisionReason: 'not so' });
    expect(await s.brainReview.decideProposal(merge.id, 'requested', ed.id, T0 + 9, { requestId: 'req-1' })).toMatchObject({ state: 'requested', requestId: 'req-1' });
    expect(await s.brainReview.decideProposal(del.id, 'stale', ed.id, T0 + 9)).toMatchObject({ state: 'stale', decidedAt: T0 + 9 });
    // What a decision may carry: a rejection needs its reason, no other has one, and a request names itself.
    const again = await s.brainReview.propose(proposal(m, run.id), T0 + 10);
    await refused(s.brainReview.decideProposal(again.id, 'rejected', ed.id, T0 + 10), 'invalid');
    await refused(s.brainReview.decideProposal(again.id, 'approved', ed.id, T0 + 10, { reason: 'x' }), 'invalid');
    await refused(s.brainReview.decideProposal(again.id, 'requested', ed.id, T0 + 10), 'invalid');
    await refused(s.brainReview.decideProposal(again.id, 'approved', ed.id, T0 + 10, { requestId: 'req-2' }), 'invalid');
    expect((await s.brainReview.getProposal(again.id))?.state).toBe('open');
    // What a proposal may hold: a change, a reason, an edit that has its text and a merge that has its target.
    await refused(s.brainReview.propose(proposal(m, run.id, { change: 'edit' }), T0 + 11), 'invalid');
    await refused(s.brainReview.propose(proposal(m, run.id, { change: 'delete', content: text() }), T0 + 11), 'invalid');
    await refused(s.brainReview.propose(proposal(m, run.id, { change: 'merge' }), T0 + 11), 'invalid');
    await refused(s.brainReview.propose(proposal(m, run.id, { change: 'delete', targetMemory: target.id }), T0 + 11), 'invalid');
    await refused(s.brainReview.propose(proposal(m, run.id, { change: 'rewrite' as never }), T0 + 11), 'invalid');
    await refused(s.brainReview.propose(proposal(m, run.id, { memoryKind: 'x' as never }), T0 + 11), 'invalid');
    await refused(s.brainReview.propose(proposal(m, run.id, { reason: '  ' }), T0 + 11), 'invalid');
    await refused(s.brainReview.propose(proposal(m, run.id, { reason: 'x'.repeat(201) }), T0 + 11), 'invalid');
    await refused(s.brainReview.propose(proposal(m, run.id, { note: 'x'.repeat(1001) }), T0 + 11), 'invalid');
    await refused(s.brainReview.propose(proposal(m, 'no-such-run'), T0 + 11), 'no-run');
    expect(await s.brainReview.getProposal('no-such-proposal')).toBeUndefined();
  });

  onEachAdapter(o, 'a purge for an exposed secret leaves no text in the review log, and ends the proposals that waited (#1407, SPEC 13.9)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const secret = await memory(s, alpha.id, { name: 'Deploy key', body: 'the key is AKIAIOSFODNN7EXAMPLE' });
    const kept = await memory(s, alpha.id, { name: 'Other' });
    const run = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0 + 1);
    const edit = await s.brainReview.propose(proposal(secret, run.id, { change: 'edit', reason: 'the key AKIAIOSFODNN7EXAMPLE is old', note: 'AKIAIOSFODNN7EXAMPLE', content: text({ name: 'Deploy key', body: 'the key is AKIAIOSFODNN7EXAMPLE' }) }), T0 + 2);
    const decided = await s.brainReview.propose(proposal(secret, run.id, { change: 'flag', reason: 'AKIAIOSFODNN7EXAMPLE' }), T0 + 3);
    await s.brainReview.decideProposal(decided.id, 'rejected', ed.id, T0 + 4, { reason: 'not so' });
    // Another memory's proposal merges into the secret memory, and one about a memory that stays.
    const merge = await s.brainReview.propose(proposal(kept, run.id, { change: 'merge', reason: 'same as AKIAIOSFODNN7EXAMPLE', targetMemory: secret.id }), T0 + 5);
    const other = await s.brainReview.propose(proposal(kept, run.id, { reason: 'old' }), T0 + 6);
    await s.brain.purgeExposedSecret(secret.id, ADMIN, T0 + 7);
    const after = async (id: string) => s.brainReview.getProposal(id, { withContent: true });
    expect(await after(edit.id)).toMatchObject({ state: 'stale', reason: null, note: null, content: null, memoryName: null, memoryId: secret.id });
    expect(await after(decided.id)).toMatchObject({ state: 'rejected', reason: null, note: null, memoryName: null, decisionReason: 'not so' });
    expect(await after(merge.id)).toMatchObject({ state: 'stale', reason: null, content: null, targetMemory: secret.id });
    expect(await after(other.id)).toMatchObject({ state: 'open', reason: 'old', memoryName: 'Other' });
    // No proposal of the whole log holds the secret's words.
    const everything = JSON.stringify((await s.brainReview.listProposals({ starterId: ed.id }, { pageSize: 100 }, { withContent: true })).rows);
    expect(everything).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(everything).not.toContain('Deploy key');
    // A stale proposal cannot be approved, but it can be rejected.
    await refused(s.brainReview.decideProposal(edit.id, 'approved', ed.id, T0 + 8), 'already-decided');
    expect(await s.brainReview.decideProposal(edit.id, 'rejected', ed.id, T0 + 8, { reason: 'gone' })).toMatchObject({ state: 'rejected', decisionReason: 'gone', reason: null });
  });

  onEachAdapter(o, 'an out-of-date proposal is dismissed or asked again, once, and one asked again is dismissed once when its memory is shown (#1727)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const m = await memory(s, alpha.id);
    const run = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0 + 1);
    const make = () => s.brainReview.propose(proposal(m, run.id, { change: 'edit', reason: 'clearer', content: text({ body: 'x' }) }), T0 + 2);
    // From open: each of the two, with no reason.
    const open = await make();
    await refused(s.brainReview.decideProposal(open.id, 'dismissed', ed.id, T0 + 3, { reason: 'x' }), 'invalid');
    await refused(s.brainReview.decideProposal(open.id, 'again', ed.id, T0 + 3, { reason: 'x' }), 'invalid');
    expect(await s.brainReview.decideProposal(open.id, 'dismissed', ed.id, T0 + 3)).toMatchObject({ state: 'dismissed', decidedAt: T0 + 3, decidedBy: ed.id, decisionReason: null });
    expect((await s.brainReview.getProposal(open.id, { withContent: true }))?.content).toBeNull();
    for (const to of ['dismissed', 'again', 'approved', 'stale'] as const) await refused(s.brainReview.decideProposal(open.id, to, ed.id, T0 + 4), 'already-decided');
    await refused(s.brainReview.decideProposal(open.id, 'rejected', ed.id, T0 + 4, { reason: 'no' }), 'already-decided');
    // From stale: each of the two, and still not approved.
    const staled = async () => {
      const p = await make();
      await s.brainReview.decideProposal(p.id, 'stale', ed.id, T0 + 4);
      return p;
    };
    const gone = await staled();
    await refused(s.brainReview.decideProposal(gone.id, 'stale', ed.id, T0 + 5), 'already-decided');
    await refused(s.brainReview.decideProposal(gone.id, 'approved', ed.id, T0 + 5), 'already-decided');
    expect((await s.brainReview.decideProposal(gone.id, 'dismissed', ed.id, T0 + 5)).state).toBe('dismissed');
    const asked = await staled();
    expect(await s.brainReview.decideProposal(asked.id, 'again', ed.id, T0 + 6)).toMatchObject({ state: 'again', decidedAt: T0 + 6, decidedBy: ed.id });
    // Asked again takes only `dismissed`, once.
    for (const to of ['again', 'approved', 'stale'] as const) await refused(s.brainReview.decideProposal(asked.id, to, ed.id, T0 + 7), 'already-decided');
    await refused(s.brainReview.decideProposal(asked.id, 'rejected', ed.id, T0 + 7, { reason: 'no' }), 'already-decided');
    const direct = await make();
    expect((await s.brainReview.decideProposal(direct.id, 'again', ed.id, T0 + 7)).state).toBe('again');
    expect((await s.brainReview.listProposals({ projectId: alpha.id, states: ['again'] })).rows.map((r) => r.id).sort((a, b) => a.localeCompare(b))).toEqual([asked.id, direct.id].sort((a, b) => a.localeCompare(b)));
    expect((await s.brainReview.decideProposal(asked.id, 'dismissed', ed.id, T0 + 8)).state).toBe('dismissed');
    await refused(s.brainReview.decideProposal(asked.id, 'dismissed', ed.id, T0 + 9), 'already-decided');
    // Neither is in the lists the console asks for, and retention removes both as ended ones.
    expect((await s.brainReview.listProposals({ starterId: ed.id, states: ['open', 'stale', 'approved', 'requested', 'rejected', 'expired'] })).total).toBe(0);
    expect((await s.brainReview.sweep(T0 + REVIEW_KEEP_DAYS * DAY_MS + 20)).proposals).toBe(4);
  });

  onEachAdapter(o, 'the characters of the bodies a person may read of a project are summed without the text, and a list can be cut to named memories (#1727, SPEC 13.3)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const mara = await person(s, 'mara');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const reader = { personId: ed.id, projectId: null, memberOf: [alpha.id], console: true };
    expect(await s.brain.readableBodyChars(reader, alpha.id)).toBe(0);
    // Characters, not bytes: two-, three- and four-byte characters count one each.
    const shared = await memory(s, alpha.id, { name: 'a', body: 'ñ€😀' });
    const own = await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: alpha.id, content: text({ type: 'feedback', name: 'b', body: '12345' }), author: AGENT }, T0);
    const theirs = await s.brain.createMemory({ kind: 'personal', ownerId: dana.id, projectId: alpha.id, content: text({ type: 'feedback', name: 'c', body: 'x'.repeat(100) }), author: AGENT }, T0);
    await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: null, content: text({ type: 'feedback', name: 'global', body: 'x'.repeat(200) }), author: AGENT }, T0);
    const elsewhere = await memory(s, beta.id, { name: 'd', body: 'x'.repeat(400) });
    const trashed = await memory(s, alpha.id, { name: 'e', body: 'x'.repeat(800) });
    await s.brain.trashMemory(trashed.id, ADMIN, T0 + 1);
    const doubted = await memory(s, alpha.id, { name: 'f', body: 'x'.repeat(1000) });
    for (const p of [ed, dana, mara]) await s.brain.flag(doubted.id, p.id, T0 + 2);
    expect(await s.brain.readableBodyChars(reader, alpha.id)).toBe(8);
    // A maintainer reads the hidden one too.
    expect(await s.brain.readableBodyChars({ ...reader, maintainerOf: [alpha.id] }, alpha.id)).toBe(1008);
    // A person who is not a member reads their own only.
    expect(await s.brain.readableBodyChars({ ...reader, memberOf: [] }, alpha.id)).toBe(5);
    await refused(s.brain.readableBodyChars(reader, 0), 'invalid');
    const ids = [shared.id, own.id, theirs.id, elsewhere.id, trashed.id, doubted.id, 'no-such-memory'];
    const named = await s.brain.listReadable(reader, { sort: 'changed', project: alpha.id, ids });
    expect({ total: named.total, ids: named.rows.map((r) => r.id).sort((a, b) => a.localeCompare(b)) }).toEqual({ total: 2, ids: [shared.id, own.id].sort((a, b) => a.localeCompare(b)) });
    expect((await s.brain.listReadable(reader, { sort: 'changed', ids: [own.id] })).rows.map((r) => r.id)).toEqual([own.id]);
    expect(await s.brain.listReadable(reader, { sort: 'changed', ids: [] })).toMatchObject({ total: 0, rows: [] });
    await refused(s.brain.listReadable(reader, { sort: 'changed', ids: Array.from({ length: 201 }, (_, i) => `id-${i}`) }), 'invalid');
  });

  onEachAdapter(o, 'the review log is kept 90 days:an open proposal lapses, a decided one is removed, and a run goes when none is left (#1407, SPEC 13.9)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const m = await memory(s, alpha.id);
    const run = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0);
    const old = await s.brainReview.propose(proposal(m, run.id, { reason: 'words', change: 'edit', content: text({ body: 'x' }) }), T0 + 1);
    const done = await s.brainReview.propose(proposal(m, run.id, { reason: 'other words' }), T0 + 2);
    await s.brainReview.decideProposal(done.id, 'approved', ed.id, T0 + 3);
    await s.brainReview.endRun(run.id, 'reviewer', T0 + 4);
    const bare = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-2', projectId: alpha.id }, T0 + 5);
    await s.brainReview.endRun(bare.id, 'reviewer', T0 + 6);
    expect(await s.brainReview.sweep(T0 + 10 * DAY_MS)).toEqual({ ended: 0, expired: 0, proposals: 0, runs: 0 });
    // 90 days after the open one was made it lapses with its words gone; the decided one (decided at T0 + 3) and the runs are not yet old enough.
    const D = REVIEW_KEEP_DAYS * DAY_MS;
    expect(await s.brainReview.sweep(T0 + D + 2)).toEqual({ ended: 0, expired: 1, proposals: 0, runs: 0 });
    expect(await s.brainReview.getProposal(old.id, { withContent: true })).toMatchObject({ state: 'expired', reason: null, note: null, content: null, memoryName: null, decidedAt: T0 + D + 2 });
    // 90 days after the decided one was decided it goes, and the run that held nothing but a run.
    expect(await s.brainReview.sweep(T0 + D + 7)).toEqual({ ended: 0, expired: 0, proposals: 1, runs: 1 });
    expect(await s.brainReview.getProposal(done.id)).toBeUndefined();
    expect(await s.brainReview.getRun(bare.id, T0 + D + 7)).toBeUndefined();
    expect(await s.brainReview.getRun(run.id, T0 + D + 7)).toBeDefined();
    // 90 days after the lapse that goes too, and then the run that held it.
    expect(await s.brainReview.sweep(T0 + 2 * D + 3)).toEqual({ ended: 0, expired: 0, proposals: 1, runs: 1 });
    expect(await s.brainReview.getRun(run.id, T0 + 2 * D + 3)).toBeUndefined();
  });

  onEachAdapter(o, 'the sweep ends an open run two hours after it began, at that moment, and only once (#1407)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const run = await s.brainReview.startRun({ starterId: ed.id, starterName: 'ed', sessionId: 'sess-1', projectId: alpha.id }, T0);
    expect(await s.brainReview.sweep(T0 + REVIEW_RUN_MS - 1)).toEqual({ ended: 0, expired: 0, proposals: 0, runs: 0 });
    expect(await s.brainReview.sweep(T0 + REVIEW_RUN_MS + 50)).toEqual({ ended: 1, expired: 0, proposals: 0, runs: 0 });
    expect(await s.brainReview.getRun(run.id, T0 + REVIEW_RUN_MS + 50)).toMatchObject({ endedAt: T0 + REVIEW_RUN_MS, endedHow: 'time' });
    expect(await s.brainReview.sweep(T0 + REVIEW_RUN_MS + 60)).toEqual({ ended: 0, expired: 0, proposals: 0, runs: 0 });
  });
}
