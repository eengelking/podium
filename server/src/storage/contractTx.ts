// Contract cases for the transaction (#1007, item 3): `Storage.tx` is exclusive. A store call made outside it, by another task,
// waits until the transaction ends, so a read followed by a write inside it is one step on every adapter. The other task's call is
// made from the case's own context, not from inside the callback: a call made inside the callback is part of the transaction.
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { session } from './contract.js';
import type { Storage } from './types.js';

const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A promise and the function that settles it. */
function latch(): { done: Promise<void>; open: () => void } {
  let open!: () => void;
  const done = new Promise<void>((r) => {
    open = r;
  });
  return { done, open };
}

/** How many places `interleaved` puts the second call in: more than any store call raced here has steps. */
export const GAPS = 20;

/**
 * Starts `first`, lets `gap` other reads go by, then starts `second`. Each database takes one call at a time, in the order they were made, so over every
 * `gap` below `GAPS` the second call lands between any two steps that `first` does not hold in one transaction, with no timing in it (#1833).
 */
export async function interleaved<A, B>(s: Storage, gap: number, first: () => Promise<A>, second: () => Promise<B>): Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]> {
  const a = first();
  const b = (async () => {
    for (let i = 0; i < gap; i++) await s.fleet.getSession('none');
    return second();
  })();
  return Promise.allSettled([a, b]);
}

export function txCases(o: Openers): void {
  onEachAdapter(o, 'holds a read made outside an open transaction until the transaction ends', async (s) => {
    const entered = latch();
    const release = latch();
    const txn = s.tx(async () => {
      await s.fleet.upsertSession(session({ id: 'inside' }));
      entered.open();
      await release.done;
    });
    await entered.done;
    let outsideDone = false;
    const outside = s.fleet.getSession('inside').then((r) => {
      outsideDone = true;
      return r;
    });
    await tick(150);
    expect(outsideDone).toBe(false);
    release.open();
    await txn;
    expect(await outside).toMatchObject({ id: 'inside' });
  });

  onEachAdapter(o, 'does not lose a write made by another task between a read and a write inside a transaction', async (s) => {
    await s.fleet.upsertSession(session({ id: 'p12', dropped_at: null }));
    const read = latch();
    const go = latch();
    const txn = s.tx(async () => {
      const row = await s.fleet.getSession('p12');
      read.open();
      await go.done;
      await s.fleet.upsertSession({ ...row!, status: 'done' });
    });
    await read.done;
    const concurrent = s.fleet.setDropped('p12', 777);
    await tick(150);
    go.open();
    await txn;
    await concurrent;
    expect((await s.fleet.getSession('p12'))!.dropped_at).toBe(777);
  });

  onEachAdapter(o, 'keeps a person added to a group inside a transaction whole when that group is deleted at the same time', async (s) => {
    const { person } = await s.people.createPerson('Ann');
    const g = await s.people.createGroup('crew');
    const added = latch();
    const go = latch();
    const txn = s.tx(async () => {
      const out = await s.people.addToGroup(person.id, g.id);
      added.open();
      await go.done;
      return { changed: out?.changed, group: await s.people.getGroup(g.id) };
    });
    await added.done;
    const del = s.people.deleteGroup(g.id);
    await tick(150);
    go.open();
    // The group named in the transaction is the one the person was added to; the delete came after it, and took the membership with it.
    expect(await txn).toEqual({ changed: true, group: g });
    expect(await del).toEqual([{ id: person.id, name: 'Ann' }]);
    expect(await s.people.getGroup(g.id)).toBeUndefined();
    expect((await s.people.membershipOf(person.id))!.groupCount).toBe(0);
  });

  onEachAdapter(o, 'lets one of two removals from Administrators made at once refuse, so one active member stays, and undoes a change a transaction rolls back (#1390)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const a = (await s.people.createPerson('Ada', admins)).person;
    const b = (await s.people.createPerson('Bo', admins)).person;
    const results = await Promise.allSettled([a, b].map((p) => s.people.removeFromGroup(p.id, admins)));
    expect(results.map((r) => r.status).sort((x, y) => x.localeCompare(y))).toEqual(['fulfilled', 'rejected']);
    expect((await s.people.groupSummary(admins))!.activeCount).toBe(1);
    const before = (await s.people.membershipChanges({})).total;
    const crew = await s.people.createGroup('crew');
    await expect(s.tx(async () => {
      await s.people.addToGroup(a.id, crew.id);
      throw new Error('no');
    })).rejects.toThrow('no');
    expect((await s.people.membershipChanges({})).total).toBe(before);
    expect((await s.people.groupSummary(crew.id))!.memberCount).toBe(0);
  });

  onEachAdapter(o, 'lets calls inside the transaction callback run, and a nested tx join it', async (s) => {
    await s.tx(async () => {
      await s.fleet.upsertSession(session({ id: 'a' }));
      await s.tx(async () => {
        await Promise.all([s.fleet.upsertSession(session({ id: 'b' })), s.fleet.getSession('a')]);
      });
    });
    expect((await s.fleet.getSessions(['a', 'b'])).length).toBe(2);
  });
}
