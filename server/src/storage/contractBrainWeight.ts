// Contract cases for the weight of a memory, its votes and flags (#1400, SPEC 13.4, DECISIONS 82): a use or a vote moves a weight that fades lazily by a half-life, a use counts once for one person, memory and UTC day,
// a vote is one for each person and memory and takes back only what is left of it when it is changed or withdrawn, an unsafe vote flags the memory, the amounts and the half-life are the Admin's settings and a new half-life
// fades the stored weights in bounded batches, the history holds no person, and a purge removes every row of weight, votes and history. The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { DAY_MS, type BrainActor, type MemoryView, type NewMemory } from './brainRows.js';
import type { VoteReason, WeightChange } from './brainWeight.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;
const memory = (s: Storage, ownerId: number, over: Partial<NewMemory> = {}): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'personal', ownerId, projectId: null, content: { type: 'feedback', name: 'Prefer tabs', description: 'When editing', body: 'Use tabs.', tags: [], resources: [] }, author: AGENT, ...over }, T0);
const use = (s: Storage, m: MemoryView, personId: number, now: number, kind: 'use' | 'not-relevant' = 'use') => s.brain.recordUse({ memoryId: m.id, personId, kind }, now);
const vote = (s: Storage, m: MemoryView, personId: number, reason: VoteReason, now: number, agentId: string | null = null) =>
  s.brain.castVote({ memoryId: m.id, personId, agent: agentId === null ? null : { id: agentId }, reason }, now);
/** The weight of a memory at a time: asking for the vote it already has again changes nothing and answers the weight faded to then. */
const weightAt = async (s: Storage, m: MemoryView, personId: number, reason: VoteReason, now: number): Promise<number> => (await vote(s, m, personId, reason, now)).weight;
const near = (got: number, want: number): void => expect(got).toBeCloseTo(want, 6);

export function brainWeightCases(o: Openers): void {
  onEachAdapter(o, 'a use adds 1 once for one person, memory and UTC day, "not relevant" counts on its own, the use part is capped when it is written, and a weight fades by its half-life (#1400)', async (s) => {
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const m = await memory(s, ed.id);
    expect(await use(s, m, ed.id, T0)).toMatchObject({ counted: true });
    near((await use(s, m, ed.id, T0)).weight, 1);
    // Many sessions of one person in one day count once; another person's use counts.
    for (let i = 1; i <= 5; i++) expect(await use(s, m, ed.id, T0 + i * 1000)).toMatchObject({ counted: false });
    expect(await use(s, m, bo.id, T0 + 10)).toMatchObject({ counted: true });
    expect((await use(s, m, bo.id, T0 + 20)).counted).toBe(false);
    near((await use(s, m, bo.id, T0 + 20)).weight, 2);
    // "Not relevant" after opening it is a count of its own on the same day, -1, and once as well.
    near((await use(s, m, ed.id, T0 + 30, 'not-relevant')).weight, 1);
    expect((await use(s, m, ed.id, T0 + 40, 'not-relevant')).counted).toBe(false);
    // The next UTC day counts again.
    expect((await use(s, m, ed.id, T0 + DAY_MS)).counted).toBe(true);
    // The part is stored as of the last event: 1 (ed), 2 (bo), 1 (ed's "not relevant"), and ed's use of the next day adds 1 to what is left of that after a day.
    const w0 = (await s.brain.weightsOf([m.id]))[0]!.weight!;
    expect(w0.at).toBe(T0 + DAY_MS);
    near(w0.use, 1 + Math.pow(0.5, 1 / 90));
    expect((await s.brain.memoryView(m.id))!.state).toBe('active');
    // Uses alone add at most 10, capped when written: fifteen days of use stay at 10, and a downvote still moves the memory.
    const busy = await memory(s, ed.id);
    let last = 0;
    for (let d = 0; d < 15; d++) last = (await use(s, busy, ed.id, T0 + d * DAY_MS)).weight;
    expect(last).toBe(10);
    expect((await s.brain.weightsOf([busy.id]))[0]!.weight!.use).toBe(10);
    expect((await vote(s, busy, bo.id, 'wrong', T0 + 14 * DAY_MS)).weight).toBe(6);
    // After the half-life, both parts are half of what they were, and nothing is deleted for a low weight.
    near(await weightAt(s, busy, bo.id, 'wrong', T0 + 104 * DAY_MS), 3);
    // A use is of a memory that is read, and of a person.
    await expect(s.brain.recordUse({ memoryId: 'nope', personId: ed.id, kind: 'use' }, T0)).rejects.toMatchObject({ code: 'not-found' });
    await expect(s.brain.recordUse({ memoryId: m.id, personId: 0, kind: 'use' }, T0)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.recordUse({ memoryId: m.id, personId: ed.id, kind: 'bogus' as 'use' }, T0)).rejects.toMatchObject({ code: 'invalid' });
    await s.brain.trashMemory(m.id, ADMIN, T0 + 5);
    await expect(use(s, m, ed.id, T0 + 6)).rejects.toMatchObject({ code: 'not-found' });
    await expect(s.brain.recordUse({ memoryId: m.id, personId: ed.id, kind: 'use' }, 1.5)).rejects.toThrow(RangeError);
    // A use is not a change of the memory: its counter and time stay.
    expect(await s.brain.memoryHeader(busy.id)).toMatchObject({ rev: 1, updatedAt: T0 });
  });

  onEachAdapter(o, 'a vote is one for each person and memory, fifty sessions of one person count once, and a changed or withdrawn vote takes back only what is left of it (#1400)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const m = await memory(s, ed.id);
    expect(await vote(s, m, ed.id, 'up', T0, '7')).toMatchObject({ event: 'cast', flagged: false });
    near((await vote(s, m, ed.id, 'up', T0 + 1)).weight, 3);
    for (let i = 0; i < 50; i++) expect(await vote(s, m, ed.id, 'up', T0 + 2 + i, `agent-${i}`)).toMatchObject({ event: 'unchanged' });
    expect(await adapter.countWhere(s, 'brain_votes', 'memory_id', m.id)).toBe(1);
    expect(await s.brain.voteOf(m.id, ed.id)).toEqual({ reason: 'up', amount: 3, t: T0, agentId: '7' });
    expect(await s.brain.voteOf(m.id, bo.id)).toBeUndefined();
    // Another person's vote adds.
    expect(await vote(s, m, bo.id, 'outdated', T0 + 100)).toMatchObject({ event: 'cast', flagged: false });
    near((await vote(s, m, bo.id, 'outdated', T0 + 100)).weight, -1);
    // A vote changed after one half-life: 1.5 is left of the +3 and is taken back, then -4 is added, so the weight is -4 and not -4 + 1.5 - 3.
    const changed = await vote(s, m, ed.id, 'wrong', T0 + 90 * DAY_MS);
    expect(changed).toMatchObject({ event: 'changed', flagged: false });
    // ed's part is -4 now and bo's -4 * 0.5 after the same time: -4 + -2.
    near(changed.weight, -4 + -2);
    expect(await s.brain.voteOf(m.id, ed.id)).toMatchObject({ reason: 'wrong', amount: -4, t: T0 + 90 * DAY_MS, agentId: '' });
    expect(await adapter.countWhere(s, 'brain_votes', 'memory_id', m.id)).toBe(2);
    // Withdrawn after another half-life: what is left of -4 is -2, and it is taken back, which leaves bo's -4 * 0.25 = -1.
    const gone = await s.brain.withdrawVote(m.id, ed.id, T0 + 180 * DAY_MS);
    expect(gone.withdrawn).toBe(true);
    near(gone.weight, -1);
    expect(await s.brain.voteOf(m.id, ed.id)).toBeUndefined();
    expect(await s.brain.withdrawVote(m.id, ed.id, T0 + 181 * DAY_MS)).toMatchObject({ withdrawn: false });
    // Voting, waiting and withdrawing cannot drive a memory down: it ends where one that was never voted on ends.
    const voted = await memory(s, ed.id);
    const untouched = await memory(s, ed.id);
    for (const x of [voted, untouched]) await use(s, x, ed.id, T0);
    await vote(s, voted, bo.id, 'wrong', T0 + 1000);
    await s.brain.withdrawVote(voted.id, bo.id, T0 + 40 * DAY_MS);
    const at = T0 + 50 * DAY_MS;
    near(await weightAt(s, voted, ed.id, 'up', at), await weightAt(s, untouched, ed.id, 'up', at));
    // Refused: a memory that is not read, a reason that is not one, a person that is none.
    await expect(vote(s, m, ed.id, 'meh' as VoteReason, T0)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.castVote({ memoryId: m.id, personId: 0, agent: null, reason: 'up' }, T0)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.castVote({ memoryId: 'nope', personId: ed.id, agent: null, reason: 'up' }, T0)).rejects.toMatchObject({ code: 'not-found' });
    await s.brain.trashMemory(m.id, ADMIN, T0 + 200 * DAY_MS);
    await expect(vote(s, m, ed.id, 'up', T0 + 200 * DAY_MS)).rejects.toMatchObject({ code: 'not-found' });
    // A vote is not a change of the memory.
    expect(await s.brain.memoryHeader(voted.id)).toMatchObject({ rev: 1, updatedAt: T0 });
  });

  onEachAdapter(o, 'an unsafe vote also flags the memory in the same step, and withdrawing or changing it withdraws the flag it made (#1400, #1675)', async (s) => {
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const m = await memory(s, ed.id);
    const seen: string[][] = [];
    s.brain.onChange((ids) => void seen.push(ids));
    const out = await vote(s, m, ed.id, 'unsafe', T0 + 5);
    expect(out).toMatchObject({ event: 'cast', flagged: true });
    near(out.weight, -4);
    expect(await s.brain.memoryHeader(m.id)).toMatchObject({ state: 'flagged', rev: 2, updatedAt: T0 + 5 });
    // The index is told the memory changed, since a flag is a change of it.
    expect(seen).toEqual([[m.id]]);
    // A second unsafe vote by another person is no new flag, and the same person's again is nothing.
    expect(await vote(s, m, bo.id, 'unsafe', T0 + 6)).toMatchObject({ event: 'cast', flagged: false });
    expect(await vote(s, m, ed.id, 'unsafe', T0 + 7)).toMatchObject({ event: 'unchanged' });
    expect(await s.brain.flaggerCount(m.id)).toBe(2);
    // Changed to wrong, the vote's flag goes; the other person's flag keeps the memory flagged.
    await vote(s, m, ed.id, 'wrong', T0 + 8);
    expect(await s.brain.flaggerCount(m.id)).toBe(1);
    expect((await s.brain.memoryHeader(m.id))!.state).toBe('flagged');
    // Withdrawn, the last flag goes and the memory is active again, and the index is told.
    seen.length = 0;
    expect(await s.brain.withdrawVote(m.id, bo.id, T0 + 9)).toMatchObject({ withdrawn: true, flagWithdrawn: true });
    expect(await s.brain.flaggerCount(m.id)).toBe(0);
    expect((await s.brain.memoryHeader(m.id))!.state).toBe('active');
    expect(seen).toEqual([[m.id]]);
    expect(await s.brain.withdrawVote(m.id, ed.id, T0 + 10)).toMatchObject({ withdrawn: true, flagWithdrawn: false });
    // A flag a person made with words of their own stays when their unsafe vote is withdrawn.
    await s.brain.flag(m.id, bo.id, T0 + 11, undefined, 'It leaks a key.');
    await vote(s, m, bo.id, 'unsafe', T0 + 12);
    expect(await s.brain.withdrawVote(m.id, bo.id, T0 + 13)).toMatchObject({ withdrawn: true, flagWithdrawn: false });
    expect(await s.brain.flaggerCount(m.id)).toBe(1);
    expect(await s.brain.flagMemory(m.id, false, T0 + 14)).toMatchObject({ state: 'active' });
    // A flagged memory can be voted on, and a vote of another reason does not flag one.
    expect(await vote(s, m, ed.id, 'wrong', T0 + 15)).toMatchObject({ flagged: false });
    expect((await s.brain.memoryHeader(m.id))!.state).toBe('active');
  });

  onEachAdapter(o, '"not relevant" is a fourth down vote that counts for less than wrong and does not flag (#1675)', async (s) => {
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const m = await memory(s, ed.id);
    const out = await vote(s, m, ed.id, 'not-relevant', T0 + 5);
    expect(out).toMatchObject({ event: 'cast', flagged: false, flagAdded: false });
    near(out.weight, -1);
    expect((await s.brain.memoryHeader(m.id))!.state).toBe('active');
    expect(await s.brain.voteOf(m.id, ed.id)).toMatchObject({ reason: 'not-relevant', amount: -1 });
    // Changed to wrong it takes back what is left of it and adds -4; withdrawn it takes that back.
    near((await vote(s, m, ed.id, 'wrong', T0 + 5)).weight, -4);
    near((await vote(s, m, ed.id, 'not-relevant', T0 + 5)).weight, -1);
    near((await s.brain.withdrawVote(m.id, ed.id, T0 + 5)).weight, 0);
    expect((await s.brain.weightHistory(m.id)).events.map((e) => [e.event, e.reason])).toEqual([['cast', 'not-relevant'], ['changed', 'wrong'], ['changed', 'not-relevant'], ['withdrawn', 'not-relevant']]);
    // It follows the Admin's "not relevant" amount.
    await s.brain.setWeightSettings({ notRelevant: -3 }, T0 + 6);
    near((await vote(s, m, bo.id, 'not-relevant', T0 + 7)).weight, -3);
    await expect(s.brain.castVote({ memoryId: m.id, personId: bo.id, agent: null, reason: 'nope' as VoteReason }, T0 + 8)).rejects.toMatchObject({ code: 'invalid' });
  });

  onEachAdapter(o, 'a person clears only their own flag, and a maintainer clearing every flag gives back what the unsafe votes took (#1675)', async (s) => {
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const cy = await person(s, 'cy');
    const m = await memory(s, ed.id);
    await s.brain.flag(m.id, bo.id, T0 + 1, undefined, 'It is out of date.');
    await vote(s, m, cy.id, 'unsafe', T0 + 2);
    expect(await s.brain.flaggerCount(m.id)).toBe(2);
    const seen: string[][] = [];
    s.brain.onChange((ids) => void seen.push(ids));
    // A person with no flag clears nothing.
    expect(await s.brain.unflag(m.id, ed.id, T0 + 3)).toMatchObject({ removed: false, flaggers: 2, voteWithdrawn: false });
    expect(seen).toEqual([]);
    // Bo's flag goes; cy's keeps the memory flagged.
    expect(await s.brain.unflag(m.id, bo.id, T0 + 4)).toMatchObject({ removed: true, flaggers: 1, memory: { state: 'flagged' } });
    expect(seen).toEqual([[m.id]]);
    // Cy's flag came from an unsafe vote: clearing it takes the vote back too, and the memory is active.
    const last = await s.brain.unflag(m.id, cy.id, T0 + 5);
    expect(last).toMatchObject({ removed: true, flaggers: 0, voteWithdrawn: true, memory: { state: 'active' } });
    expect(await s.brain.voteOf(m.id, cy.id)).toBeUndefined();
    near((await s.brain.weightsOf([m.id]))[0]!.weight!.vote, 0);
    await expect(s.brain.unflag('nope', bo.id, T0 + 6)).rejects.toMatchObject({ code: 'not-found' });
    // Clearing every flag withdraws the unsafe votes of the flaggers and keeps the votes of others.
    await vote(s, m, cy.id, 'unsafe', T0 + 7);
    await vote(s, m, ed.id, 'wrong', T0 + 7);
    await s.brain.flag(m.id, bo.id, T0 + 8, undefined, 'Wrong place.');
    near((await s.brain.weightsOf([m.id]))[0]!.weight!.vote, -8);
    expect(await s.brain.clearFlags(m.id, T0 + 9)).toMatchObject({ state: 'active' });
    expect(await s.brain.voteOf(m.id, cy.id)).toBeUndefined();
    expect(await s.brain.voteOf(m.id, ed.id)).toMatchObject({ reason: 'wrong' });
    near((await s.brain.weightsOf([m.id]))[0]!.weight!.vote, -4);
  });

  onEachAdapter(o, 'the weight history holds every vote event and the daily counts, and no voter or reader (#1400)', async (s) => {
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const m = await memory(s, ed.id);
    await vote(s, m, ed.id, 'up', T0);
    await vote(s, m, ed.id, 'outdated', T0 + 10);
    await s.brain.withdrawVote(m.id, ed.id, T0 + 20);
    await vote(s, m, ed.id, 'up', T0 + 30);
    await use(s, m, ed.id, T0);
    await use(s, m, bo.id, T0 + 1);
    await use(s, m, bo.id, T0 + 2);
    await use(s, m, bo.id, T0 + 3, 'not-relevant');
    await use(s, m, bo.id, T0 + DAY_MS);
    const h = await s.brain.weightHistory(m.id);
    expect(h.events.map((e) => [e.event, e.reason, e.amount, e.t])).toEqual([['cast', 'up', 3, T0], ['changed', 'outdated', -4, T0 + 10], ['withdrawn', 'outdated', -4, T0 + 20], ['cast', 'up', 3, T0 + 30]]);
    // The vote id pairs a withdrawal with its vote and a re-vote has its own; it leads to no person.
    expect(h.events[0]!.voteId).toBe(h.events[1]!.voteId);
    expect(h.events[1]!.voteId).toBe(h.events[2]!.voteId);
    expect(h.events[3]!.voteId).not.toBe(h.events[0]!.voteId);
    expect(h.events[0]!.voteId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Object.keys(h.events[0]!).sort((a, b) => a.localeCompare(b))).toEqual(['amount', 'event', 'reason', 't', 'voteId']);
    // Two persons used it on the first day, and one of them again on the next; the count is of uses, with no one named.
    const day = Math.floor(T0 / DAY_MS);
    expect(h.days).toEqual([{ day, kind: 'not-relevant', n: 1 }, { day, kind: 'use', n: 2 }, { day: day + 1, kind: 'use', n: 1 }]);
    expect(Object.keys(h.days[0]!).sort((a, b) => a.localeCompare(b))).toEqual(['day', 'kind', 'n']);
    expect(await s.brain.weightHistory('nope')).toEqual({ events: [], days: [] });
  });

  onEachAdapter(o, 'the amounts and the half-life are settings, each checked, and a change applies from then on (#1400)', async (s) => {
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    expect(await s.brain.weightSettings()).toEqual({ use: 1, up: 3, notRelevant: -1, down: -4, useCap: 10, halfLifeDays: 90 });
    const m = await memory(s, ed.id);
    near((await vote(s, m, ed.id, 'up', T0)).weight, 3);
    const out = await s.brain.setWeightSettings({ up: 5, down: -2, use: 2, useCap: 3 }, T0 + 10);
    expect(out).toEqual({ ok: true, before: { use: 1, up: 3, notRelevant: -1, down: -4, useCap: 10, halfLifeDays: 90 }, settings: { use: 2, up: 5, notRelevant: -1, down: -2, useCap: 3, halfLifeDays: 90 }, more: false });
    expect(await s.brain.weightSettings()).toEqual(out.ok ? out.settings : null);
    // Weights already stored are not scored again: the first vote is still +3 and the new amounts apply to what happens next.
    near((await vote(s, m, ed.id, 'up', T0 + 20)).weight, 3);
    near((await vote(s, m, bo.id, 'up', T0 + 30)).weight, 8);
    near((await use(s, m, ed.id, T0 + 40)).weight, 8 + 2);
    // The cap is the use part's, written as it is: more uses on other days stop at 3.
    for (let d = 1; d <= 4; d++) await use(s, m, ed.id, T0 + d * DAY_MS);
    expect((await s.brain.weightsOf([m.id]))[0]!.weight!.use).toBe(3);
    // A value out of range, an unknown setting and an empty change are refused, and nothing of a change that has one is kept.
    for (const bad of [{ up: -1 }, { up: 21 }, { down: 1 }, { use: 1.5 }, { useCap: 0 }, { halfLifeDays: 0 }, { halfLifeDays: 3651 }, { halfLifeDays: '90' }, { up: null }]) {
      const refused = await s.brain.setWeightSettings(bad, T0 + 50);
      expect(refused.ok, JSON.stringify(bad)).toBe(false);
    }
    expect(await s.brain.setWeightSettings({}, T0)).toEqual({ ok: false, error: 'nothing to change' });
    expect(await s.brain.setWeightSettings({ nope: 1 }, T0)).toEqual({ ok: false, error: 'unknown setting: nope' });
    expect(await s.brain.setWeightSettings({ up: 7, down: 3 }, T0)).toMatchObject({ ok: false });
    expect(await s.brain.weightSettings()).toMatchObject({ up: 5, down: -2 });
  });

  onEachAdapter(o, 'a new half-life fades every stored weight and vote to that moment under the old one, a batch at a time, and a sweep goes on with what a limit stopped (#1400)', async (s) => {
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const ms: MemoryView[] = [];
    for (let i = 0; i < 4; i++) {
      const m = await memory(s, ed.id);
      await use(s, m, ed.id, T0);
      await vote(s, m, bo.id, 'up', T0);
      ms.push(m);
    }
    const seen: WeightChange[] = [];
    s.brain.onWeight((c) => void seen.push(c));
    // At 90 days the weights are 4 * 0.5 = 2. The half-life becomes 30 days then, so at 120 days they are 2 * 0.5 = 1, not 4 * 0.5^(120/30).
    const change = T0 + 90 * DAY_MS;
    const out = await s.brain.setWeightSettings({ halfLifeDays: 30 }, change, { batch: 1, maxBatches: 2 });
    expect(out).toMatchObject({ ok: true, settings: { halfLifeDays: 30 }, more: true });
    expect(seen[0]).toMatchObject({ ids: [], settings: { halfLifeDays: 30 } });
    // Two batches of one memory (its weight and its vote) were done, and the rest is read as if they were: the index is told the same weights.
    const settled = (await s.brain.weightsOf(ms.map((m) => m.id))).map((w) => w.weight!);
    for (const w of settled) {
      expect(w.at).toBe(change);
      near(w.use, 0.5);
      near(w.vote, 1.5);
    }
    // A sweep finishes it, in batches of the size it is given.
    const done = await s.brain.sweepBrain(change + 1, { batch: 1, maxBatches: 1 });
    expect(done.faded).toBeGreaterThan(0);
    expect(done.more).toBe(true);
    let more = true;
    let faded = done.faded;
    for (let i = 0; more && i < 20; i++) {
      const r = await s.brain.sweepBrain(change + 2, { batch: 1, maxBatches: 3 });
      faded += r.faded;
      more = r.more;
    }
    expect(more).toBe(false);
    // 4 memories' weights and 4 votes in all, those the first call did not do.
    expect(faded).toBeGreaterThan(0);
    expect((await s.brain.sweepBrain(change + 3)).faded).toBe(0);
    // At 120 days: 2 * 0.5^(30/30) = 1 for each memory, from a weight of 1 + 3 at the start, and a withdrawn vote takes back its own faded share (0.75), whichever way it is read.
    const at = T0 + 120 * DAY_MS;
    for (const m of ms) near(await weightAt(s, m, bo.id, 'up', at), 1);
    const gone = await s.brain.withdrawVote(ms[0]!.id, bo.id, at);
    near(gone.weight, 0.25);
    // A second change, made with the default batch, gives the weights the formula gives.
    const one = await memory(s, ed.id);
    await s.brain.setWeightSettings({ halfLifeDays: 90 }, at + 1);
    await use(s, one, ed.id, at + 1);
    await vote(s, one, bo.id, 'up', at + 1);
    await s.brain.setWeightSettings({ halfLifeDays: 45 }, at + 90 * DAY_MS + 1);
    near(await weightAt(s, one, bo.id, 'up', at + 90 * DAY_MS + 1 + 45 * DAY_MS), (1 + 3) * 0.5 * 0.5);
  });

  onEachAdapter(o, 'a mark that a use was counted is removed once its day is two days old, and the memory counts a use again (#1400)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const ed = await person(s, 'ed');
    const m = await memory(s, ed.id);
    await use(s, m, ed.id, T0);
    await use(s, m, ed.id, T0 + DAY_MS);
    expect(await adapter.countWhere(s, 'brain_use_marks', 'memory_id', m.id)).toBe(2);
    expect(await s.brain.sweepBrain(T0 + DAY_MS)).toMatchObject({ marks: 0 });
    expect(await s.brain.sweepBrain(T0 + 2 * DAY_MS)).toMatchObject({ marks: 1 });
    expect(await adapter.countWhere(s, 'brain_use_marks', 'memory_id', m.id)).toBe(1);
    expect(await s.brain.sweepBrain(T0 + 3 * DAY_MS, { batch: 2, maxBatches: 1 })).toMatchObject({ marks: 1, more: false });
    // The daily counts, which hold no person, stay with the memory.
    expect((await s.brain.weightHistory(m.id)).days).toHaveLength(2);
  });

  onEachAdapter(o, 'a purge removes the weight, votes, vote events, daily counts and marks of a memory in every way a memory is purged, and a person leaving takes their votes and marks (#1400)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const rows = async (id: string): Promise<number[]> =>
      Promise.all(['brain_votes', 'brain_vote_events', 'brain_use_days', 'brain_use_marks'].map((t) => adapter.countWhere(s, t, 'memory_id', id)));
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const cy = await person(s, 'cy');
    const fill = async (m: MemoryView): Promise<void> => {
      await use(s, m, ed.id, T0);
      await vote(s, m, ed.id, 'up', T0);
      await vote(s, m, bo.id, 'wrong', T0 + 1);
      await s.brain.withdrawVote(m.id, bo.id, T0 + 2);
    };
    // A trashed memory keeps its weight and history while it can be restored.
    const kept = await memory(s, ed.id);
    await fill(kept);
    await s.brain.trashMemory(kept.id, ADMIN, T0 + 3);
    expect(await rows(kept.id)).toEqual([1, 3, 1, 1]);
    expect((await s.brain.weightsOf([kept.id]))[0]!.weight).not.toBeNull();
    // An exposed secret is purged at once.
    const secret = await memory(s, ed.id);
    await fill(secret);
    expect(await rows(secret.id)).toEqual([1, 3, 1, 1]);
    const told: WeightChange[] = [];
    s.brain.onWeight((c) => void told.push(c));
    await s.brain.purgeExposedSecret(secret.id, ADMIN, T0 + 4);
    expect(await rows(secret.id)).toEqual([0, 0, 0, 0]);
    expect(await s.brain.weightsOf([secret.id, kept.id, 'nope'])).toEqual([{ id: secret.id, weight: null }, { id: kept.id, weight: expect.objectContaining({ at: expect.any(Number) }) }, { id: 'nope', weight: null }]);
    expect(await s.brain.weightHistory(secret.id)).toEqual({ events: [], days: [] });
    expect(await s.brain.voteOf(secret.id, ed.id)).toBeUndefined();
    expect(told).toEqual([{ ids: [secret.id] }]);
    // The purge of a memory a trash window ended.
    expect((await s.brain.sweepBrain(T0 + 3 + 30 * DAY_MS + 1)).trashed).toBe(1);
    expect(await rows(kept.id)).toEqual([0, 0, 0, 0]);
    // A person deleted: their personal memories are purged with it, and a project memory loses their votes and marks and keeps its weight.
    const mine = await memory(s, cy.id);
    await fill(mine);
    await use(s, mine, cy.id, T0);
    const shared = await memory(s, ed.id, { kind: 'project', ownerId: undefined, projectId: 9 } as Partial<NewMemory>);
    await use(s, shared, cy.id, T0);
    await vote(s, shared, cy.id, 'up', T0);
    await vote(s, shared, ed.id, 'up', T0);
    const before = (await s.brain.weightsOf([shared.id]))[0]!.weight!;
    expect(await rows(shared.id)).toEqual([2, 2, 1, 1]);
    await s.people.deleteMany([cy.id], T0 + 10);
    await s.brain.purgePerson(cy.id, T0 + 10);
    expect(await rows(mine.id)).toEqual([0, 0, 0, 0]);
    expect(await adapter.countWhere(s, 'brain_votes', 'person_id', cy.id)).toBe(0);
    expect(await adapter.countWhere(s, 'brain_use_marks', 'person_id', cy.id)).toBe(0);
    expect(await rows(shared.id)).toEqual([1, 2, 1, 0]);
    expect((await s.brain.weightsOf([shared.id]))[0]!.weight).toEqual(before);
  });

  onEachAdapter(o, 'the uses and votes on a person\'s own memories are summed for the Overview, and no other person\'s are in it (#1673)', async (s) => {
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const cy = await person(s, 'cy');
    const a = await memory(s, ed.id);
    const b = await memory(s, ed.id, { content: { type: 'feedback', name: 'Other', description: 'd', body: 'b', tags: [], resources: [] } });
    const theirs = await memory(s, bo.id);
    const shared = await memory(s, ed.id, { kind: 'project', ownerId: undefined, projectId: 9 } as Partial<NewMemory>);
    const day = Math.floor(T0 / DAY_MS);
    // Two people use two of ed's memories on one day, one uses one of them on the next, and ed's "not relevant" counts on its own.
    await use(s, a, ed.id, T0);
    await use(s, a, bo.id, T0 + 1);
    await use(s, b, bo.id, T0 + 2);
    await use(s, a, bo.id, T0 + DAY_MS);
    await use(s, a, ed.id, T0 + 3, 'not-relevant');
    await use(s, theirs, ed.id, T0 + 4);
    await use(s, shared, bo.id, T0 + 5);
    expect(await s.brain.usesOfOwner(ed.id, day, day + 1)).toEqual([{ day, kind: 'not-relevant', n: 1 }, { day, kind: 'use', n: 3 }, { day: day + 1, kind: 'use', n: 1 }]);
    expect(await s.brain.usesOfOwner(ed.id, day + 1, day + 5)).toEqual([{ day: day + 1, kind: 'use', n: 1 }]);
    expect(await s.brain.usesOfOwner(bo.id, day, day)).toEqual([{ day, kind: 'use', n: 1 }]);
    expect(await s.brain.usesOfOwner(cy.id, day, day + 30)).toEqual([]);
    await expect(s.brain.usesOfOwner(ed.id, day, day - 1)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.usesOfOwner(ed.id, day, day + 400)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.usesOfOwner(0, day, day)).rejects.toMatchObject({ code: 'invalid' });
    // Votes: current votes on ed's own memories at or after a time, up and down apart; a project memory and another person's memory are not counted.
    await vote(s, a, bo.id, 'up', T0 + 10);
    await vote(s, a, cy.id, 'wrong', T0 + 20);
    await vote(s, a, ed.id, 'outdated', T0 + 30);
    await vote(s, b, cy.id, 'unsafe', T0 + 5);
    await vote(s, shared, cy.id, 'wrong', T0 + 40);
    await vote(s, theirs, cy.id, 'wrong', T0 + 40);
    expect(await s.brain.votesOnOwner(ed.id, T0)).toEqual({ up: 1, down: 3 });
    expect(await s.brain.votesOnOwner(ed.id, T0 + 10)).toEqual({ up: 1, down: 2 });
    expect(await s.brain.votesOnOwner(ed.id, T0 + 31)).toEqual({ up: 0, down: 0 });
    expect(await s.brain.votesOnOwner(bo.id, 0)).toEqual({ up: 0, down: 1 });
    // A withdrawn vote is no longer one.
    await s.brain.withdrawVote(a.id, cy.id, T0 + 50);
    expect(await s.brain.votesOnOwner(ed.id, T0)).toEqual({ up: 1, down: 2 });
    await expect(s.brain.votesOnOwner(0, 0)).rejects.toMatchObject({ code: 'invalid' });
    // A trashed memory's uses and votes are still the person's.
    await s.brain.trashMemory(b.id, ADMIN, T0 + 60);
    expect(await s.brain.usesOfOwner(ed.id, day, day)).toEqual([{ day, kind: 'not-relevant', n: 1 }, { day, kind: 'use', n: 3 }]);
    expect(await s.brain.votesOnOwner(ed.id, T0)).toEqual({ up: 1, down: 2 });
  });

  onEachAdapter(o, 'a visit to the Overview keeps the visit before it for 30 minutes, and goes with the person (#1673)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const ed = await person(s, 'ed');
    const bo = await person(s, 'bo');
    const MIN = 60_000;
    // A first visit has no visit before it, and a reload inside the gap keeps that.
    // Reading the visit writes nothing: a person who never opened the Overview has none.
    expect(await s.brain.visitOf(ed.id)).toEqual({ previous: null });
    expect(await adapter.countWhere(s, 'brain_visits', 'person_id', ed.id)).toBe(0);
    expect(await s.brain.recordVisit(ed.id, T0)).toEqual({ previous: null });
    expect(await s.brain.visitOf(ed.id)).toEqual({ previous: null });
    expect(await adapter.countWhere(s, 'brain_visits', 'person_id', ed.id)).toBe(1);
    expect(await s.brain.recordVisit(ed.id, T0 + 29 * MIN)).toEqual({ previous: null });
    // The gap is counted from the last open, so one who keeps the page open is in one visit.
    expect(await s.brain.recordVisit(ed.id, T0 + 58 * MIN)).toEqual({ previous: null });
    // After 30 minutes without an open, the last open is the end of the visit before.
    expect(await s.brain.recordVisit(ed.id, T0 + 88 * MIN)).toEqual({ previous: T0 + 58 * MIN });
    expect(await s.brain.recordVisit(ed.id, T0 + 100 * MIN)).toEqual({ previous: T0 + 58 * MIN });
    expect(await s.brain.visitOf(ed.id)).toEqual({ previous: T0 + 58 * MIN });
    expect(await s.brain.recordVisit(ed.id, T0 + 200 * MIN)).toEqual({ previous: T0 + 100 * MIN });
    // An older time (a clock that moved back) never moves the last open back.
    expect(await s.brain.recordVisit(ed.id, T0)).toEqual({ previous: T0 + 100 * MIN });
    // Each person has their own.
    expect(await s.brain.recordVisit(bo.id, T0 + 300 * MIN)).toEqual({ previous: null });
    expect(await adapter.countWhere(s, 'brain_visits', 'person_id', ed.id)).toBe(1);
    await expect(s.brain.recordVisit(0, T0)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.visitOf(0)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.recordVisit(ed.id, 1.5)).rejects.toThrow(RangeError);
    // The row goes with the person.
    await s.people.deleteMany([bo.id], T0 + 400 * MIN);
    await s.brain.purgePerson(bo.id, T0 + 400 * MIN);
    expect(await adapter.countWhere(s, 'brain_visits', 'person_id', bo.id)).toBe(0);
  });

  onEachAdapter(o, 'two opens of the Overview by one person made at once are kept one after the other, the first ever included (#1724)', async (s) => {
    const MIN = 60_000;
    for (let round = 0; round < 5; round++) {
      const p = await person(s, `p${round}`);
      // The later open is started first in each pair, so two calls that both read before either wrote would keep the earlier time.
      expect(await Promise.all([s.brain.recordVisit(p.id, T0 + 1), s.brain.recordVisit(p.id, T0)]), `first opens, round ${round}`).toEqual([{ previous: null }, { previous: null }]);
      // An open 30 minutes after the stored time starts a new visit and answers with that time.
      const seen = T0 + 1 + 30 * MIN;
      expect(await s.brain.recordVisit(p.id, seen), `first opens, round ${round}`).toEqual({ previous: T0 + 1 });
      expect(await Promise.all([s.brain.recordVisit(p.id, seen + 41 * MIN), s.brain.recordVisit(p.id, seen + 40 * MIN)]), `opens after a gap, round ${round}`).toEqual([{ previous: seen }, { previous: seen }]);
      expect(await s.brain.visitOf(p.id), `opens after a gap, round ${round}`).toEqual({ previous: seen });
      expect(await s.brain.recordVisit(p.id, seen + 71 * MIN), `opens after a gap, round ${round}`).toEqual({ previous: seen + 41 * MIN });
    }
  });

  onEachAdapter(o, 'the author of each version is read without any text, for the Overview\'s list of changes (#1673)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await memory(s, ed.id);
    const saved = await s.brain.saveMemory(m.id, { version: m.versionId!, content: { type: 'feedback', name: 'Prefer tabs', description: 'When editing', body: 'Use tabs, always.', tags: [], resources: [] }, author: { kind: 'person', id: String(ed.id), name: 'ed' } }, T0 + 5);
    const got = await s.brain.versionAuthors([saved.memory.versionId!, m.versionId!, m.versionId!, 'no-such-version']);
    expect(got).toHaveLength(2);
    expect(got.find((a) => a.versionId === m.versionId)).toEqual({ versionId: m.versionId, kind: 'agent', id: '7', name: 'worker' });
    expect(got.find((a) => a.versionId === saved.memory.versionId)).toEqual({ versionId: saved.memory.versionId, kind: 'person', id: String(ed.id), name: 'ed' });
    expect(await s.brain.versionAuthors([])).toEqual([]);
    // More ids than one query asks at a time still answers for all of them.
    expect(await s.brain.versionAuthors([m.versionId!, ...Array.from({ length: 450 }, (_, i) => `none-${i}`)])).toHaveLength(1);
  });
}
