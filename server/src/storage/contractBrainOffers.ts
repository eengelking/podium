// Contract cases for the offers of a memory to one member (#1405, SPEC 13.3, 13.9 and 13.11): an offer is bound to the version the sender picked and holds a copy of its text for its life; a sender holds at most 20 that wait;
// it is answered once and its text goes with the answer; it lapses after 30 days and its row goes 30 days after that; a person can block a sender, and an offer to someone who blocked the sender goes nowhere; and a purge for an exposed
// secret leaves no text in any offer of the memory. The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { GAPS, interleaved } from './contractTx.js';
import { DAY_MS, type BrainActor, type BrainContentIn, type MemoryView } from './brainRows.js';
import { OFFER_DAYS, OFFER_KEEP_DAYS, OFFERS_OPEN_MAX, type NewOffer } from './brainOfferRows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
const text = (over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name: 'Prefer tabs', description: 'When editing', body: 'Use tabs.', tags: ['style'], resources: [], ...over });
const own = (s: Storage, ownerId: number, projectId: number, over: Partial<BrainContentIn> = {}): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'personal', ownerId, projectId, content: text(over), author: { kind: 'person', id: String(ownerId), name: 'owner' } }, T0);

/** An offer of a memory at its current version. */
const offerOf = (m: MemoryView, sender: { id: number; name: string }, to: { id: number; name: string }, projectId: number, over: Partial<NewOffer> = {}): NewOffer => ({
  memoryId: m.id, versionId: m.versionId!, projectId, senderId: sender.id, senderName: sender.name, recipientId: to.id, recipientName: to.name, content: m.current!.content, ...over,
});

export function brainOffersCases(o: Openers): void {
  onEachAdapter(o, 'an offer is bound to a version and holds its text; the recipient lists what waits, newest first, and the sender lists what was sent (#1405)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const m = await own(s, ed.id, alpha.id);
    const first = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 1);
    expect(first).toEqual({
      id: first.id, memoryId: m.id, versionId: m.versionId, projectId: alpha.id, senderId: ed.id, senderName: 'ed', recipientId: dana.id, recipientName: 'dana', state: 'open', createdAt: T0 + 1, expiresAt: T0 + 1 + OFFER_DAYS * DAY_MS,
      answeredAt: null, content: { type: 'feedback', name: 'Prefer tabs', description: 'When editing', body: 'Use tabs.', tags: ['style'], resources: [] },
    });
    const second = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 2);
    expect(await s.brainOffers.getOffer(first.id)).toEqual(first);
    expect(await s.brainOffers.getOffer('no-such-offer')).toBeUndefined();
    expect((await s.brainOffers.received(dana.id, T0 + 3)).rows.map((r) => r.id)).toEqual([second.id, first.id]);
    expect((await s.brainOffers.received(dana.id, T0 + 3, { page: 2, pageSize: 1 })).rows.map((r) => r.id)).toEqual([first.id]);
    expect((await s.brainOffers.received(dana.id, T0 + 3)).total).toBe(2);
    // Another person's inbox holds none of it, and the sender's holds none of what they sent.
    expect((await s.brainOffers.received(ed.id, T0 + 3)).total).toBe(0);
    expect((await s.brainOffers.sent(ed.id)).rows.map((r) => r.id)).toEqual([second.id, first.id]);
    expect((await s.brainOffers.sent(dana.id)).total).toBe(0);
    // An offer goes to another person, names real things, and nothing is stored for a refused one.
    await refused(s.brainOffers.createOffer(offerOf(m, ed, ed, alpha.id), T0 + 4), 'invalid');
    await refused(s.brainOffers.createOffer(offerOf(m, ed, dana, 0), T0 + 4), 'invalid');
    await refused(s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id, { memoryId: '' }), T0 + 4), 'invalid');
    await refused(s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id, { versionId: '' }), T0 + 4), 'invalid');
    await refused(s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id, { recipientId: 0 }), T0 + 4), 'invalid');
    await expect(s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), 1.5)).rejects.toBeInstanceOf(RangeError);
    expect((await s.brainOffers.sent(ed.id)).total).toBe(2);
    // A new version of the memory does not change an offer: it holds the version it was bound to.
    await s.brain.saveMemory(m.id, { version: m.versionId!, content: text({ body: 'Use spaces.' }), author: { kind: 'person', id: String(ed.id), name: 'ed' } }, T0 + 5);
    expect((await s.brainOffers.getOffer(first.id))?.content?.body).toBe('Use tabs.');
    expect((await s.brainOffers.getOffer(first.id))?.versionId).toBe(m.versionId);
  });

  onEachAdapter(o, 'a sender holds at most 20 offers that wait, a blocked one counts, and a lapsed one does not (#1405, SPEC 13.9)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const m = await own(s, ed.id, alpha.id);
    await s.brainOffers.block(sam.id, ed.id, 'ed', T0);
    for (let i = 0; i < OFFERS_OPEN_MAX - 1; i++) await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + i);
    // The offer to the one who blocked the sender is stored with no text, and counts as the twentieth.
    const hidden = await s.brainOffers.createOffer(offerOf(m, ed, sam, alpha.id, { blocked: true }), T0 + 30);
    expect(hidden).toMatchObject({ state: 'blocked', content: null });
    await refused(s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 31), 'over-limit');
    expect((await s.brainOffers.received(sam.id, T0 + 32)).total).toBe(0);
    expect((await s.brainOffers.sent(ed.id, { pageSize: 100 })).total).toBe(OFFERS_OPEN_MAX);
    // Another sender is not held back by it, and one that lapsed or was withdrawn leaves room.
    const other = await own(s, dana.id, alpha.id);
    await s.brainOffers.createOffer(offerOf(other, dana, ed, alpha.id), T0 + 32);
    expect(await s.brainOffers.withdraw(hidden.id, ed.id)).toBe('withdrawn');
    const again = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 33);
    expect(again.state).toBe('open');
    await refused(s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 34), 'over-limit');
    const later = T0 + OFFER_DAYS * DAY_MS + 100;
    expect((await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), later)).state).toBe('open');
  });

  onEachAdapter(o, 'an offer is answered once and its text goes with the answer; a lapsed one cannot be answered (#1405)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const m = await own(s, ed.id, alpha.id);
    const a = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0);
    const b = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 1);
    // The answer gives back the text the copy is made from, and then none is kept.
    const taken = await s.brainOffers.decide(a.id, 'accepted', T0 + 5);
    expect(taken).toMatchObject({ id: a.id, state: 'open', content: { body: 'Use tabs.' } });
    expect(await s.brainOffers.getOffer(a.id)).toMatchObject({ state: 'accepted', answeredAt: T0 + 5, content: null });
    await refused(s.brainOffers.decide(a.id, 'declined', T0 + 6), 'already-decided');
    await refused(s.brainOffers.decide('no-such-offer', 'declined', T0 + 6), 'not-found');
    await refused(s.brainOffers.decide(b.id, 'withdrawn' as never, T0 + 6), 'invalid');
    expect(await s.brainOffers.decide(b.id, 'declined', T0 + 7)).toMatchObject({ id: b.id });
    expect(await s.brainOffers.getOffer(b.id)).toMatchObject({ state: 'declined', content: null });
    // What was answered does not wait in the inbox.
    expect((await s.brainOffers.received(dana.id, T0 + 8)).total).toBe(0);
    // An offer past its 30 days is not in the inbox and cannot be answered, whether or not the sweep has reached it.
    const c = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 10);
    const past = T0 + 10 + OFFER_DAYS * DAY_MS;
    expect((await s.brainOffers.received(dana.id, past - 1)).total).toBe(1);
    expect((await s.brainOffers.received(dana.id, past)).total).toBe(0);
    await refused(s.brainOffers.decide(c.id, 'accepted', past), 'already-decided');
  });

  onEachAdapter(o, 'the sender withdraws their own offer, which removes its row, and nobody else can (#1405)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const m = await own(s, ed.id, alpha.id);
    const a = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0);
    expect(await s.brainOffers.withdraw(a.id, dana.id)).toBe('none');
    expect(await s.brainOffers.getOffer(a.id)).toBeDefined();
    expect(await s.brainOffers.withdraw(a.id, ed.id)).toBe('withdrawn');
    expect(await s.brainOffers.withdraw(a.id, ed.id)).toBe('none');
    expect(await s.brainOffers.getOffer(a.id)).toBeUndefined();
    expect((await s.brainOffers.received(dana.id, T0 + 1)).total).toBe(0);
    await refused(s.brainOffers.decide(a.id, 'accepted', T0 + 2), 'not-found');
  });

  onEachAdapter(o, 'memoryLabel reads the name of the current version and the time of a version, from the memory and not from any offer; both are empty for a tombstone or a version it does not have (#1667)', async (s) => {
    const ed = await person(s, 'ed');
    const other = await person(s, 'other');
    const alpha = await s.projects.create('alpha', T0);
    const m = await own(s, ed.id, alpha.id);
    const elsewhere = await own(s, other.id, alpha.id);
    expect(await s.brain.memoryLabel(m.id, m.versionId!)).toEqual({ name: 'Prefer tabs', versionAt: T0 });
    const second = await s.brain.saveMemory(m.id, { version: m.versionId!, content: text({ name: 'Prefer spaces' }), author: { kind: 'person', id: String(ed.id), name: 'ed' } }, T0 + 1);
    // The name is the current version's; the time is the version asked for.
    expect(await s.brain.memoryLabel(m.id, m.versionId!)).toEqual({ name: 'Prefer spaces', versionAt: T0 });
    expect(await s.brain.memoryLabel(m.id, second.memory.versionId!)).toEqual({ name: 'Prefer spaces', versionAt: T0 + 1 });
    // A version of another memory, or one that is not there, gives no time.
    expect(await s.brain.memoryLabel(m.id, elsewhere.versionId!)).toEqual({ name: 'Prefer spaces', versionAt: null });
    expect(await s.brain.memoryLabel(m.id, 'no-such-version')).toEqual({ name: 'Prefer spaces', versionAt: null });
    await s.brain.trashMemory(m.id, ADMIN, T0 + 2);
    expect(await s.brain.memoryLabel(m.id, m.versionId!)).toEqual({ name: 'Prefer spaces', versionAt: T0 });
    await s.brain.purgeExposedSecret(m.id, ADMIN, T0 + 3);
    expect(await s.brain.memoryLabel(m.id, m.versionId!)).toEqual({ name: '', versionAt: null });
    expect(await s.brain.memoryLabel('no-such-memory', m.versionId!)).toEqual({ name: '', versionAt: null });
  });

  onEachAdapter(o, 'withdraw is one step: it removes a waiting offer and leaves one that was answered, so an accept and a withdraw at once never leave a copy and a deleted offer (#1667)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const m = await own(s, ed.id, alpha.id);
    // An answered offer is not removed by a withdraw, and the answer says so.
    const done = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0);
    await s.brainOffers.decide(done.id, 'accepted', T0 + 1);
    expect(await s.brainOffers.withdraw(done.id, ed.id)).toBe('closed');
    expect(await s.brainOffers.getOffer(done.id)).toMatchObject({ state: 'accepted', content: null });
    // A voided one and a lapsed one are closed too.
    const gone = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 2);
    await s.brainOffers.voidOutside(dana.id, [], T0 + 3);
    expect(await s.brainOffers.withdraw(gone.id, ed.id)).toBe('closed');
    // A blocked offer waits too, and goes.
    const hidden = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id, { blocked: true }), T0 + 4);
    expect(await s.brainOffers.withdraw(hidden.id, ed.id)).toBe('withdrawn');
    // At once: exactly one of the two wins, and the offer is either gone (the answer was refused) or answered (the withdraw was).
    for (let i = 0; i < 5; i++) {
      const race = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 10 + i);
      const [answer, take] = await Promise.allSettled([s.brainOffers.decide(race.id, 'accepted', T0 + 20 + i), s.brainOffers.withdraw(race.id, ed.id)]);
      const row = await s.brainOffers.getOffer(race.id);
      if (take.status === 'fulfilled' && take.value === 'withdrawn') {
        expect(answer.status).toBe('rejected');
        expect(row).toBeUndefined();
      } else {
        expect(answer.status).toBe('fulfilled');
        expect(take).toMatchObject({ status: 'fulfilled', value: 'closed' });
        expect(row).toMatchObject({ state: 'accepted' });
      }
    }
  });

  onEachAdapter(o, 'an offer is voided, with its text gone, when its recipient stops being a member of its project (#1405)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const m = await own(s, ed.id, alpha.id);
    const n = await own(s, ed.id, beta.id);
    const a = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0);
    const b = await s.brainOffers.createOffer(offerOf(n, ed, dana, beta.id), T0 + 1);
    expect(await s.brainOffers.voidOutside(dana.id, [beta.id], T0 + 2)).toEqual([a.id]);
    expect(await s.brainOffers.getOffer(a.id)).toMatchObject({ state: 'voided', content: null, answeredAt: T0 + 2 });
    expect(await s.brainOffers.getOffer(b.id)).toMatchObject({ state: 'open' });
    await refused(s.brainOffers.decide(a.id, 'accepted', T0 + 3), 'already-decided');
    // Being in no project at all voids what is left, and another person's offers are never touched.
    expect(await s.brainOffers.voidOutside(ed.id, [], T0 + 3)).toEqual([]);
    expect(await s.brainOffers.voidOutside(dana.id, [], T0 + 3)).toEqual([b.id]);
    expect(await s.brainOffers.voidOutside(dana.id, [], T0 + 4)).toEqual([]);
    expect((await s.brainOffers.received(dana.id, T0 + 4)).total).toBe(0);
  });

  onEachAdapter(o, 'a person blocks a sender, which declines what waits from them, and unblocks them; the list is in the order of the names (#1405)', async (s) => {
    const ed = await person(s, 'ed');
    const zoe = await person(s, 'zoe');
    const amy = await person(s, 'amy');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const m = await own(s, ed.id, alpha.id);
    const mine = await own(s, zoe.id, alpha.id);
    const fromEd = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0);
    const fromZoe = await s.brainOffers.createOffer(offerOf(mine, zoe, dana, alpha.id), T0 + 1);
    const toAmy = await s.brainOffers.createOffer(offerOf(m, ed, amy, alpha.id), T0 + 2);
    expect(await s.brainOffers.isBlocked(dana.id, ed.id)).toBe(false);
    expect(await s.brainOffers.block(dana.id, ed.id, 'ed', T0 + 3)).toBe(1);
    expect(await s.brainOffers.block(dana.id, ed.id, 'ed', T0 + 4)).toBe(0);
    expect(await s.brainOffers.isBlocked(dana.id, ed.id)).toBe(true);
    expect(await s.brainOffers.isBlocked(ed.id, dana.id)).toBe(false);
    expect(await s.brainOffers.getOffer(fromEd.id)).toMatchObject({ state: 'declined', content: null });
    expect(await s.brainOffers.getOffer(fromZoe.id)).toMatchObject({ state: 'open' });
    expect(await s.brainOffers.getOffer(toAmy.id)).toMatchObject({ state: 'open' });
    await s.brainOffers.block(dana.id, zoe.id, 'zoe', T0 + 5);
    await s.brainOffers.block(dana.id, amy.id, 'amy', T0 + 6);
    expect((await s.brainOffers.blocks(dana.id)).map((b) => b.blockedName)).toEqual(['amy', 'ed', 'zoe']);
    expect(await s.brainOffers.blocks(dana.id)).toContainEqual({ personId: dana.id, blockedId: ed.id, blockedName: 'ed', createdAt: T0 + 3 });
    expect(await s.brainOffers.blocks(ed.id)).toEqual([]);
    expect(await s.brainOffers.unblock(dana.id, ed.id)).toBe(true);
    expect(await s.brainOffers.unblock(dana.id, ed.id)).toBe(false);
    expect(await s.brainOffers.isBlocked(dana.id, ed.id)).toBe(false);
    await refused(s.brainOffers.block(dana.id, dana.id, 'dana', T0 + 7), 'invalid');
    await refused(s.brainOffers.block(dana.id, 0, 'nobody', T0 + 7), 'invalid');
    await expect(s.brainOffers.block(dana.id, ed.id, 'ed', 1.5)).rejects.toBeInstanceOf(RangeError);
  });

  onEachAdapter(o, 'an offer lapses after 30 days with its text gone, and its row goes 30 days after it was answered or lapsed (#1405, SPEC 13.9)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const m = await own(s, ed.id, alpha.id);
    const waits = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0);
    const answered = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0);
    const hidden = await s.brainOffers.createOffer(offerOf(m, ed, sam, alpha.id, { blocked: true }), T0);
    const young = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), T0 + 5 * DAY_MS);
    await s.brainOffers.decide(answered.id, 'declined', T0 + DAY_MS);
    // Before the 30 days nothing lapses.
    expect(await s.brainOffers.sweep(T0 + OFFER_DAYS * DAY_MS - 1)).toEqual({ expired: [], removed: 0 });
    // At 30 days the two that waited lapse, the person who owed an answer is named (the one who had blocked the sender never saw the offer, so is not), and the one made later waits on.
    const swept = await s.brainOffers.sweep(T0 + OFFER_DAYS * DAY_MS);
    expect(swept.expired).toEqual([{ id: waits.id, recipientId: dana.id, projectId: alpha.id }]);
    expect(swept.removed).toBe(0);
    expect(await s.brainOffers.getOffer(waits.id)).toMatchObject({ state: 'expired', content: null, answeredAt: T0 + OFFER_DAYS * DAY_MS });
    expect(await s.brainOffers.getOffer(hidden.id)).toMatchObject({ state: 'expired', content: null });
    expect(await s.brainOffers.getOffer(young.id)).toMatchObject({ state: 'open' });
    expect(await s.brainOffers.sweep(T0 + OFFER_DAYS * DAY_MS)).toEqual({ expired: [], removed: 0 });
    // The declined one goes 30 days after it was declined, the lapsed ones 30 days after they lapsed.
    expect((await s.brainOffers.sweep(T0 + DAY_MS + OFFER_KEEP_DAYS * DAY_MS + 1)).removed).toBe(1);
    expect(await s.brainOffers.getOffer(answered.id)).toBeUndefined();
    expect(await s.brainOffers.getOffer(waits.id)).toBeDefined();
    expect((await s.brainOffers.sweep(T0 + (OFFER_DAYS + OFFER_KEEP_DAYS) * DAY_MS + 1)).removed).toBe(2);
    expect(await s.brainOffers.getOffer(waits.id)).toBeUndefined();
    expect(await s.brainOffers.getOffer(hidden.id)).toBeUndefined();
    expect((await s.brainOffers.sent(ed.id)).rows.map((r) => r.id)).toEqual([young.id]);
  });

  onEachAdapter(o, 'an offer answered just before it lapsed stays answered when a sweep had already listed it (#1833)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const m = await own(s, ed.id, alpha.id);
    for (let gap = 0; gap < GAPS; gap++) {
      const t = T0 + gap;
      const offer = await s.brainOffers.createOffer(offerOf(m, ed, dana, alpha.id), t);
      const lapses = t + OFFER_DAYS * DAY_MS;
      const [swept, answered] = await interleaved(s, gap, () => s.brainOffers.sweep(lapses), () => s.brainOffers.decide(offer.id, 'accepted', lapses - 1));
      const state = (await s.brainOffers.getOffer(offer.id))!.state;
      const told = swept.status === 'fulfilled' ? swept.value.expired.map((e) => e.id) : swept.reason;
      // Answered first: it stays accepted and nobody is told it lapsed. Swept first: it cannot be answered.
      expect([state, told], `gap ${gap}`).toEqual(answered.status === 'fulfilled' ? ['accepted', []] : ['expired', [offer.id]]);
    }
  });

  onEachAdapter(o, 'a purge for an exposed secret leaves no text in any offer of the memory, and voids those that waited (#1405, SPEC 13.9)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const secret = await own(s, ed.id, alpha.id, { name: 'Deploy key', body: 'the key is AKIAIOSFODNN7EXAMPLE' });
    const kept = await own(s, ed.id, alpha.id, { name: 'Other' });
    const waiting = await s.brainOffers.createOffer(offerOf(secret, ed, dana, alpha.id), T0 + 1);
    const taken = await s.brainOffers.createOffer(offerOf(secret, ed, sam, alpha.id), T0 + 2);
    const declined = await s.brainOffers.createOffer(offerOf(secret, ed, sam, alpha.id), T0 + 3);
    const other = await s.brainOffers.createOffer(offerOf(kept, ed, dana, alpha.id), T0 + 4);
    await s.brainOffers.decide(taken.id, 'accepted', T0 + 5);
    await s.brainOffers.decide(declined.id, 'declined', T0 + 5);
    await s.brain.purgeExposedSecret(secret.id, ADMIN, T0 + 6);
    expect(await s.brainOffers.getOffer(waiting.id)).toMatchObject({ state: 'voided', content: null, memoryId: secret.id });
    expect(await s.brainOffers.getOffer(taken.id)).toMatchObject({ state: 'accepted', content: null });
    expect(await s.brainOffers.getOffer(declined.id)).toMatchObject({ state: 'declined', content: null });
    expect(await s.brainOffers.getOffer(other.id)).toMatchObject({ state: 'open', content: { name: 'Other' } });
    // It cannot be answered through the offer, and nothing of any list holds the secret's words.
    await refused(s.brainOffers.decide(waiting.id, 'accepted', T0 + 7), 'already-decided');
    expect((await s.brainOffers.received(dana.id, T0 + 7)).rows.map((r) => r.id)).toEqual([other.id]);
    const everything = JSON.stringify([...(await s.brainOffers.sent(ed.id, { pageSize: 100 })).rows, ...(await s.brainOffers.received(dana.id, T0 + 7)).rows, ...(await s.brainOffers.received(sam.id, T0 + 7)).rows]);
    expect(everything).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(everything).not.toContain('Deploy key');
    // A voided offer goes with the rest of the answered ones, 30 days after it would have lapsed.
    expect((await s.brainOffers.sweep(T0 + 2 + (OFFER_DAYS + OFFER_KEEP_DAYS) * DAY_MS)).removed).toBeGreaterThanOrEqual(1);
    expect(await s.brainOffers.getOffer(waiting.id)).toBeUndefined();
  });
}
