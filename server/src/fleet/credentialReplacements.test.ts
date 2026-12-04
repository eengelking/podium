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
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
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
    const words = (await w.cr.noticesFor(w.sam.id)).map((n) => n.text);
    expect(words.some((t) => t.startsWith('The new console token was first used to sign in on'))).toBe(true);
    expect(words.some((t) => t.includes('The new certificate first connected on') && t.includes('from 10.0.0.5'))).toBe(true);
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

  it('keeps at most three lines and says how many more wait on My reporters, so none is silently dropped', async () => {
    const w = await setup();
    for (let i = 0; i < 5; i++) {
      w.advance(1000);
      await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    }
    const words = (await w.cr.noticesFor(w.sam.id)).map((n) => n.text);
    expect(words).toHaveLength(3);
    expect(words[2]).toMatch(/^3 more replaced credentials are listed on My reporters\./);
  });

  it('finds who replaced a certificate by its fingerprint, for the refusal', async () => {
    const w = await setup();
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'config_reissued', 'ab12');
    expect(await w.cr.replacedCert('ab12')).toEqual({ by: 'Dana', at: NOW });
    expect(await w.cr.replacedCert('zz')).toBeNull();
  });

  it('says the time as {time}, for the reporter to tell in its own local time, since the server does not know the person\'s zone', async () => {
    const w = await setup();
    await w.cr.replaced({ name: 'Dana', id: w.dana.id }, { id: w.sam.id, name: 'Sam' }, 'token_rotated');
    await w.cr.firstUse(w.sam.id, 'console', null);
    const words = (await w.cr.noticesFor(w.sam.id)).map((n) => n.text);
    expect(words).toContain('Dana (an Admin) rotated your console token on {time} and was shown it. If you did not expect this, ask Dana. It stays in your credential history.');
    expect(words).toContain('The new console token was first used to sign in on {time}.');
    expect(words.join(' ')).not.toMatch(/UTC/);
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

  it('lists up to three projects and counts the rest', () => {
    expect(projectList(['a'])).toBe('a');
    expect(projectList(['a', 'b'])).toBe('a and b');
    expect(projectList(['a', 'b', 'c'])).toBe('a, b and c');
    expect(projectList(['a', 'b', 'c', 'd'])).toBe('a, b, c and 1 more');
    expect(projectList(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a, b, c and 3 more');
    expect(projectList([])).toBe('');
  });
});
