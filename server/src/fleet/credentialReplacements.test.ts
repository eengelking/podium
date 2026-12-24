// A replaced credential is told (#1434, SPEC 13.13, DECISIONS 82): to the person and to the maintainers of their projects, as a record the person keeps and as callouts in their reporter
// sessions, never with anything that was read. The first sign-in and the first reporter connection with the new credential are marked once.
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { CredentialReplacements, projectList } from './credentialReplacements.js';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup() {
  const storage = openSqliteStorage(':memory:', NOW);
  closers.push(() => storage.close());
  let t = NOW;
  let changes = 0;
  const cr = new CredentialReplacements(storage, () => t, () => void changes++);
  const crew = await storage.people.createGroup('Crew');
  const sam = (await storage.people.createPerson('Sam', [crew.id], NOW)).person;
  const ed = (await storage.people.createPerson('Ed', [], NOW)).person;
  const priya = (await storage.people.createPerson('Priya', [], NOW)).person;
  const dana = (await storage.people.createPerson('Dana', [], NOW)).person;
  const shop = await storage.projects.create('shop', NOW);
  await storage.projects.assignGroup(shop.id, crew.id, NOW);
  await storage.projects.appoint(shop.id, sam.id, NOW);
  return { storage, cr, sam, ed, priya, dana, shop, crew, advance: (ms: number) => void (t += ms), changes: () => changes };
}

describe('a replaced credential is told to the person and to the maintainers of their projects', () => {
  it('tells the person, and the maintainers of the projects they are in, and nobody else and not the Admin who did it', async () => {
    const w = await setup();
    // Ed is a maintainer of shop (appointed), so is told; Priya is in no project of Sam's; Dana did it.
    await w.storage.people.addToGroup(w.ed.id, w.crew.id);
    await w.storage.projects.appoint(w.shop.id, w.ed.id, NOW);
    const settle = await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    // Nothing is told until the step that recorded it has committed.
    expect(w.changes()).toBe(0);
    settle();
    expect((await w.cr.noticesFor(w.sam.id)).map((n) => n.text)).toEqual([expect.stringContaining('Dana (an Admin) rotated your console token')]);
    expect((await w.cr.noticesFor(w.ed.id)).map((n) => n.text)).toEqual([expect.stringContaining("Dana (an Admin) rotated Sam’s console token")]);
    expect(await w.cr.noticesFor(w.priya.id)).toEqual([]);
    expect(await w.cr.noticesFor(w.dana.id)).toEqual([]);
    expect(w.changes()).toBe(1);
  });

  it('records it in the person\'s history even when the Admin did it to themselves, and tells nobody of that', async () => {
    const w = await setup();
    await w.cr.replaced({ name: 'Sam', id: w.sam.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    expect((await w.storage.credentialHistory.listFor(w.sam.id, { page: 1, pageSize: 25 })).total).toBe(1);
    expect(await w.cr.noticesFor(w.sam.id)).toEqual([]);
  });

  it('says what was done in words that hold no secret and fit a reporter line, for each of the three actions', async () => {
    const w = await setup();
    for (const kind of ['token_rotated', 'token_issued', 'config_reissued'] as const) await w.cr.replaced({ name: 'Dana', id: null }, { id: w.sam.id, name: 'Sam' }, kind);
    const words = (await w.cr.noticesFor(w.sam.id)).map((n) => n.text);
    expect(words.some((t) => t.includes('Dana (an Admin) rotated your console token'))).toBe(true);
    expect(words.some((t) => t.includes('Dana (an Admin) issued you a new console token'))).toBe(true);
    expect(words.some((t) => t.includes('Dana (an Admin) reissued your reporter config'))).toBe(true);
    for (const t of words) expect(t.length).toBeLessThanOrEqual(300);
  });

  it('marks the first sign-in and the first connection once and tells of each, and a later use changes nothing', async () => {
    const w = await setup();
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'config_reissued', 'ab12');
    w.advance(5 * 60_000);
    await w.cr.firstUse(w.sam.id, 'console', null);
    w.advance(60_000);
    await w.cr.firstUse(w.sam.id, 'reporter', '10.0.0.5');
    w.advance(DAY);
    await w.cr.firstUse(w.sam.id, 'console', null);
    const rows = (await w.storage.credentialHistory.listFor(w.sam.id, { page: 1, pageSize: 25 })).rows;
    expect(rows.map((r) => [r.kind, r.firstUsedAt, r.firstUsedDetail]).sort()).toEqual([['config_reissued', NOW + 6 * 60_000, '10.0.0.5'], ['token_rotated', NOW + 5 * 60_000, null]]);
    const lines = await w.cr.callouts(w.sam.id);
    const words = lines.map((n) => n.text);
    expect(words.some((t) => t.startsWith('The new console token was first used to sign in on'))).toBe(true);
    expect(words.some((t) => t.includes('The new certificate first connected on') && t.includes('from 10.0.0.5'))).toBe(true);
    // The two replacements are warnings and stay; the two first uses are information and fold past three lines (#1686).
    expect((await w.cr.noticesFor(w.sam.id)).map((n) => n.severity)).toEqual(['warning', 'warning', undefined]);
    expect((await w.cr.noticesFor(w.sam.id)).at(-1)!.text).toBe('2 more first uses of new credentials are listed on My reporters.');
  });

  it('shows each notice under one id for as long as it is owed (30 days), so a reporter shows it once, and then lets it go', async () => {
    const w = await setup();
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    const first = await w.cr.noticesFor(w.sam.id);
    expect(new Set(first.map((n) => n.id)).size).toBe(first.length);
    expect((await w.cr.noticesFor(w.sam.id)).map((n) => n.id)).toEqual(first.map((n) => n.id));
    w.advance(31 * DAY);
    expect(await w.cr.noticesFor(w.sam.id)).toEqual([]);
    // The history keeps it.
    expect((await w.storage.credentialHistory.listFor(w.sam.id, { page: 1, pageSize: 25 })).total).toBe(1);
  });

  it('never folds a replaced credential, and folds only the first-use lines past three, saying how many more wait on My reporters', async () => {
    const w = await setup();
    for (let i = 0; i < 5; i++) {
      w.advance(1000);
      await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    }
    const lines = await w.cr.noticesFor(w.sam.id);
    expect(lines).toHaveLength(5);
    expect(lines.map((n) => n.severity)).toEqual(['warning', 'warning', 'warning', 'warning', 'warning']);
    w.advance(1000);
    await w.cr.firstUse(w.sam.id, 'console', null);
    expect((await w.cr.noticesFor(w.sam.id)).filter((n) => n.severity === 'warning')).toHaveLength(5);
  });

  it('finds who replaced a certificate by its fingerprint, for the refusal', async () => {
    const w = await setup();
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'config_reissued', 'ab12');
    expect(await w.cr.replacedCert('ab12')).toEqual({ by: 'Dana', at: NOW });
    expect(await w.cr.replacedCert('zz')).toBeNull();
  });

  it('says the time in UTC, 12-hour with the zone named, in a whole sentence an older reporter shows as it is, and marks where the time is for a newer one', async () => {
    const w = await setup();
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    await w.cr.firstUse(w.sam.id, 'console', null);
    const words = (await w.cr.noticesFor(w.sam.id)).map((n) => n.text);
    // NOW is Jan 15 2027, 08:00 UTC.
    expect(words).toContain('Dana (an Admin) rotated your console token on Jan 15 at 8:00 AM UTC and was shown it. If you did not expect this, ask Dana. It stays in your credential history.');
    expect(words).toContain('The new console token was first used to sign in on Jan 15 at 8:00 AM UTC.');
    expect(words.join(' ')).not.toContain('{time}');
    for (const n of await w.cr.noticesFor(w.sam.id)) expect(n.text.slice(n.span![0], n.span![1])).toBe('Jan 15 at 8:00 AM UTC');
  });

  it('says "Admin" alone when the admin secret did it, and "Dana (an Admin)" for a person who is an Admin, with the span still on the time', async () => {
    const w = await setup();
    // Whatever the case the admin secret's name is kept in.
    await w.cr.replaced({ name: 'ADMIN', id: null }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'config_reissued');
    const notices = (await w.cr.noticesFor(w.sam.id)).filter((n) => n.span);
    const texts = notices.map((n) => n.text);
    expect(texts.filter((t) => t.startsWith('Admin rotated your console token on Jan 15 at 8:00 AM UTC and was shown it. If you did not expect this, ask Admin.'))).toHaveLength(1);
    expect(texts.some((t) => t.includes('(an Admin) rotated'))).toBe(false);
    expect(texts.some((t) => t.startsWith('Dana (an Admin) reissued your reporter config on Jan 15 at 8:00 AM UTC'))).toBe(true);
    for (const n of notices) expect(n.text.slice(n.span![0], n.span![1])).toBe('Jan 15 at 8:00 AM UTC');
    // A maintainer is told the same way.
    await w.storage.people.addToGroup(w.ed.id, w.crew.id);
    await w.storage.projects.appoint(w.shop.id, w.ed.id, NOW);
    (await w.cr.replaced({ name: 'Admin', id: null }, { id: w.sam.id, name: 'Sam' }, 'token_issued'))();
    expect((await w.cr.noticesFor(w.ed.id)).map((n) => n.text)).toEqual([expect.stringMatching(/^Admin issued Sam a new console token on Jan 15 at 8:00 AM UTC and was shown it\. You maintain shop\./)]);
  });

  it('marks the time by where it is, so a name that looks like a placeholder or like a time cannot move it', async () => {
    const w = await setup();
    const odd = (await w.storage.people.createPerson('x {time} y', [], NOW)).person;
    await w.cr.replaced({ name: 'Jan 15 at 8:00 AM UTC {time}', id: null }, { id: odd.id, name: 'x {time} y' }, 'token_rotated');
    const [n] = await w.cr.noticesFor(odd.id);
    expect(n!.text.slice(n!.span![0], n!.span![1])).toBe('Jan 15 at 8:00 AM UTC');
    expect(n!.text.startsWith('Jan 15 at 8:00 AM UTC {time} (an Admin) rotated your console token on ')).toBe(true);
    expect(n!.span![0]).toBe(n!.text.indexOf(' on ') + 4);
  });

  it('names the projects of the maintainer who is told, from the projects they maintain that the person is in, and not ones they do not', async () => {
    const w = await setup();
    await w.storage.people.addToGroup(w.ed.id, w.crew.id);
    await w.storage.projects.appoint(w.shop.id, w.ed.id, NOW);
    const garden = await w.storage.projects.create('garden', NOW);
    await w.storage.projects.assignGroup(garden.id, w.crew.id, NOW);
    const other = await w.storage.projects.create('other', NOW);
    await w.storage.projects.assignGroup(other.id, w.crew.id, NOW);
    await w.storage.projects.appoint(garden.id, w.ed.id, NOW);
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    const owed = await w.cr.owedTo(w.ed.id);
    expect(owed.map((r) => r.projects)).toEqual([['garden', 'shop']]);
    expect((await w.cr.noticesFor(w.ed.id)).map((n) => n.text)).toEqual([expect.stringContaining('You maintain garden and shop.')]);
    // The person's own notice names no project.
    expect((await w.cr.owedTo(w.sam.id)).map((r) => r.projects)).toEqual([[]]);
  });

  it('does not clear what it caches or tell any console until the step has committed, so a read during the step leaves nothing stale', async () => {
    let committed = false;
    const stored = { id: 'r1', personId: 1, kind: 'token_rotated' as const, at: NOW, byName: 'Dana', byId: null, fingerprintReplaced: null, firstUsedAt: null, firstUsedDetail: null };
    const store = {
      credentialHistory: {
        record: async () => stored,
        toldTo: async () => (committed ? [{ ...stored, personName: 'Sam' }] : []),
        pending: async () => ({ console: false, reporter: false }),
        markFirstUse: async () => false,
        listFor: async () => ({ total: 0, page: 1, pageSize: 25, rows: [] }),
        replacedCert: async () => undefined,
      },
      projects: { projectsOf: async () => [], maintainersOf: async () => ({ total: 0, page: 1, pageSize: 100, rows: [] }) },
    };
    let changed = 0;
    const cr = new CredentialReplacements(store as never, () => NOW, () => void changed++);
    const settle = await cr.replaced({ name: 'Dana', id: null }, { id: 1, name: 'Sam' }, 'token_rotated');
    // Another request reads while the step is open and sees nothing yet.
    expect(await cr.owedTo(1)).toEqual([]);
    committed = true;
    expect(changed).toBe(0);
    settle();
    expect(changed).toBe(1);
    expect((await cr.owedTo(1)).map((r) => r.id)).toEqual(['r1']);
  });

  it('bounds what it remembers, dropping the oldest, so it does not grow with every person ever seen', async () => {
    const w = await setup();
    const small = new CredentialReplacements(w.storage, () => NOW, () => {}, 3);
    for (const p of [w.sam, w.ed, w.priya, w.dana]) {
      await small.owedTo(p.id);
      await small.firstUse(p.id, 'console', null);
    }
    const inner = small as unknown as { owed: Map<number, unknown>; pending: Map<number, unknown> };
    expect(inner.owed.size).toBe(3);
    expect(inner.pending.size).toBe(3);
    expect(inner.owed.has(w.sam.id)).toBe(false);
    expect(inner.owed.has(w.dana.id)).toBe(true);
  });

  it('lists up to three projects and counts the rest', () => {
    expect(projectList(['a'])).toBe('a');
    expect(projectList(['a', 'b'])).toBe('a and b');
    expect(projectList(['a', 'b', 'c'])).toBe('a, b and c');
    expect(projectList(['a', 'b', 'c', 'd'])).toBe('a, b, c and 1 more');
    expect(projectList(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a, b, c and 3 more');
    expect(projectList([])).toBe('');
  });
});
