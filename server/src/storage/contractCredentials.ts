// Contract cases for how a reporter proved who it is and for the refused token reporters (#684, DECISIONS 86): the credential kind on a reporter's
// row, and the record of a token reporter the server refused, which the person reads and which a certificate or time clears. The expected values are
// written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { REFUSED_TOKEN_RETAIN_MS, SOURCE_MAX, type ReporterSeen } from './rows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const MIN = 60_000;
/** The sources below are opaque text to the store, so the cases use host names, not addresses. */
const byText = (a: string, b: string): number => a.localeCompare(b);

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, null, T0)).person;
const seen = (id: string, name: string | null, ownerId: number, over: Partial<ReporterSeen> = {}): ReporterSeen => ({
  kind: 'mod', machineId: id, machineName: name, source: 'host-5', owner: 'ed', ownerId, credential: 'pdm_x', version: '1.8.0', engineVersion: null,
  sessionId: `s-${id}`, os: 'macOS', peers: true, ...over,
});

export function credentialCases(o: Openers): void {
  onEachAdapter(o, 'keeps how a reporter proved who it is, the latest report deciding, and null for one that said nothing (#684)', async (s) => {
    const ed = await person(s, 'Ed');
    const a = await s.reporters.record(seen('m-a', 'box-a', ed.id, { credentialKind: 'token' }), T0);
    const b = await s.reporters.record(seen('m-b', 'box-b', ed.id, { credentialKind: 'certificate' }), T0 + 1);
    const c = await s.reporters.record(seen('m-c', 'box-c', ed.id), T0 + 2);
    const kinds = async () => Object.fromEntries((await s.reporters.list({}, T0 + 10)).rows.map((r) => [r.key, r.credentialKind]));
    expect(await kinds()).toEqual({ [a]: 'token', [b]: 'certificate', [c]: null });
    expect((await s.reporters.get(a, T0 + 10))!.credentialKind).toBe('token');
    // The reporter moves to a certificate: the same row now says so.
    await s.reporters.record(seen('m-a', 'box-a', ed.id, { credentialKind: 'certificate' }), T0 + 3);
    expect((await kinds())[a]).toBe('certificate');
    // The owner's read on My reporters carries it too.
    const mine = await s.reporters.peerLookup().ofOwnerSeen(ed.id, T0 + 10);
    expect(Object.fromEntries(mine.map((r) => [r.key, r.credentialKind]))).toEqual({ [a]: 'certificate', [b]: 'certificate', [c]: null });
  });

  onEachAdapter(o, 'remembers a refused token reporter by person and source, with the first and last time and a count, and never a token (#684)', async (s) => {
    const ed = await person(s, 'Ed');
    const una = await person(s, 'Una');
    await s.reporters.record(seen('m-a', 'laptop', ed.id, { source: 'host-5', credentialKind: 'token' }), T0);
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-5', reason: 'refused over HTTP' }, T0 + MIN);
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-5', reason: 'refused over HTTP again' }, T0 + 3 * MIN);
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-9', reason: 'refused over HTTP' }, T0 + 2 * MIN);
    await s.reporters.noteRefusedToken({ personId: una.id, source: 'host-7', reason: 'refused over HTTP' }, T0 + 2 * MIN);
    // Newest refusal first; the machine name is the one this person's reporter reported from the same address.
    expect(await s.reporters.refusedTokenReporters(ed.id, T0 + 4 * MIN)).toEqual([
      { source: 'host-5', machineName: 'laptop', reason: 'refused over HTTP again', firstAt: T0 + MIN, lastAt: T0 + 3 * MIN, count: 2 },
      { source: 'host-9', machineName: null, reason: 'refused over HTTP', firstAt: T0 + 2 * MIN, lastAt: T0 + 2 * MIN, count: 1 },
    ]);
    // Another person's record is not shown to this one.
    expect((await s.reporters.refusedTokenReporters(una.id, T0 + 4 * MIN)).map((r) => r.source)).toEqual(['host-7']);
    // A source that is too long is cut as a reporter's is.
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'x'.repeat(500), reason: 'r' }, T0 + 5 * MIN);
    expect((await s.reporters.refusedTokenReporters(ed.id, T0 + 6 * MIN))[0]!.source).toBe('x'.repeat(SOURCE_MAX));
  });

  onEachAdapter(o, 'clears a refused record when the same person reports with a certificate from that source or machine, and only then (#684)', async (s) => {
    const ed = await person(s, 'Ed');
    const una = await person(s, 'Una');
    const note = (id: number, source: string, at: number) => s.reporters.noteRefusedToken({ personId: id, source, reason: 'refused over HTTP' }, at);
    await note(ed.id, 'host-5', T0);
    await note(ed.id, 'host-6', T0 + 1);
    await note(ed.id, 'host-8', T0 + 2);
    await note(una.id, 'host-5', T0 + 3);
    const left = async (id: number) => (await s.reporters.refusedTokenReporters(id, T0 + 10)).map((r) => r.source);
    // A report that is still on a token clears nothing.
    await s.reporters.record(seen('m-t', 'box', ed.id, { source: 'host-5', credentialKind: 'token' }), T0 + 4);
    expect(await left(ed.id)).toEqual(['host-8', 'host-6', 'host-5']);
    // A certificate from the source clears that source, for that person only.
    await s.reporters.record(seen('m-c', 'box', ed.id, { source: 'host-5', credentialKind: 'certificate' }), T0 + 5);
    expect(await left(ed.id)).toEqual(['host-8', 'host-6']);
    expect(await left(una.id)).toEqual(['host-5']);
  });

  onEachAdapter(o, 'clears a refused record by the machine name when the certificate comes from another address (#684)', async (s) => {
    const ed = await person(s, 'Ed');
    await s.reporters.record(seen('m-a', 'laptop', ed.id, { source: 'host-5', credentialKind: 'token' }), T0);
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-5', reason: 'refused over HTTP' }, T0 + 1);
    await s.reporters.record(seen('m-a', 'laptop', ed.id, { source: 'host-20', credentialKind: 'certificate' }), T0 + 2);
    expect(await s.reporters.refusedTokenReporters(ed.id, T0 + 3)).toEqual([]);
  });

  onEachAdapter(o, 'a certificate report clears by machine name when the refused record has one, so two machines behind one address do not clear each other (#684)', async (s) => {
    const ed = await person(s, 'Ed');
    // Two machines of Ed behind one NAT address: both refused over HTTP from host-5, which holds one row, named for the machine seen there.
    await s.reporters.record(seen('m-lap', 'laptop', ed.id, { source: 'host-5', credentialKind: 'token' }), T0);
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-5', reason: 'refused over HTTP' }, T0 + 1);
    await s.reporters.record(seen('m-desk', 'desk', ed.id, { source: 'host-6', credentialKind: 'token' }), T0 + 2);
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-6', reason: 'refused over HTTP' }, T0 + 3);
    const left = async () => (await s.reporters.refusedTokenReporters(ed.id, T0 + 20)).map((r) => `${r.source}:${r.machineName}`).sort(byText);
    expect(await left()).toEqual(['host-5:laptop', 'host-6:desk']);
    // The desk moves to a certificate and reports from the shared address: its own row goes, the laptop's row (same source, other name) stays.
    await s.reporters.record(seen('m-desk', 'desk', ed.id, { source: 'host-5', credentialKind: 'certificate' }), T0 + 4);
    expect(await left()).toEqual(['host-5:laptop']);
  });

  onEachAdapter(o, 'a certificate report with no machine name clears only the record with no machine name from the same source (#684)', async (s) => {
    const ed = await person(s, 'Ed');
    await s.reporters.record(seen('m-lap', 'laptop', ed.id, { source: 'host-5', credentialKind: 'token' }), T0);
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-5', reason: 'refused over HTTP' }, T0 + 1); // named laptop
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-7', reason: 'refused over HTTP' }, T0 + 2); // no machine name
    const left = async () => (await s.reporters.refusedTokenReporters(ed.id, T0 + 20)).map((r) => r.source).sort(byText);
    // A nameless certificate report from an unrelated address clears nothing.
    await s.reporters.record(seen('m-x', null, ed.id, { source: 'host-9', credentialKind: 'certificate' }), T0 + 3);
    expect(await left()).toEqual(['host-5', 'host-7']);
    // From the nameless record's source it clears that record, and still not the named one at another source.
    await s.reporters.record(seen('m-y', null, ed.id, { source: 'host-7', credentialKind: 'certificate' }), T0 + 4);
    expect(await left()).toEqual(['host-5']);
    // A nameless certificate report from the named record's source leaves it: the name, not the address, decides.
    await s.reporters.record(seen('m-z', null, ed.id, { source: 'host-5', credentialKind: 'certificate' }), T0 + 5);
    expect(await left()).toEqual(['host-5']);
  });

  onEachAdapter(o, 'drops a refused record 30 days after its last refusal, on read and in the next write (#684)', async (s) => {
    const ed = await person(s, 'Ed');
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-5', reason: 'r' }, T0);
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-6', reason: 'r' }, T0 + 10 * MIN);
    expect((await s.reporters.refusedTokenReporters(ed.id, T0 + REFUSED_TOKEN_RETAIN_MS - 1)).map((r) => r.source)).toEqual(['host-6', 'host-5']);
    expect((await s.reporters.refusedTokenReporters(ed.id, T0 + REFUSED_TOKEN_RETAIN_MS)).map((r) => r.source)).toEqual(['host-6']);
    // A later write removes the old row for good: a refusal again from the old source starts the count over.
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-5', reason: 'r' }, T0 + REFUSED_TOKEN_RETAIN_MS + MIN);
    expect(await s.reporters.refusedTokenReporters(ed.id, T0 + REFUSED_TOKEN_RETAIN_MS + 2 * MIN)).toEqual([
      { source: 'host-5', machineName: null, reason: 'r', firstAt: T0 + REFUSED_TOKEN_RETAIN_MS + MIN, lastAt: T0 + REFUSED_TOKEN_RETAIN_MS + MIN, count: 1 },
      { source: 'host-6', machineName: null, reason: 'r', firstAt: T0 + 10 * MIN, lastAt: T0 + 10 * MIN, count: 1 },
    ]);
  });

  onEachAdapter(o, 'removes a person\'s refused records with the person (#684)', async (s) => {
    const ed = await person(s, 'Ed');
    await s.reporters.noteRefusedToken({ personId: ed.id, source: 'host-5', reason: 'r' }, T0);
    expect((await s.people.deleteMany([ed.id], T0 + 1)).map((p) => p.name)).toEqual(['Ed']);
    expect(await s.reporters.refusedTokenReporters(ed.id, T0 + 2)).toEqual([]);
  });
}
