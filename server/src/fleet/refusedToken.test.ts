// The refused token reporter is noted for the person whose token it is, and for no one else (#684).
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../logging/logger.js';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { REFUSED_NOTE_EVERY_MS, refusedTokenNoter } from './refusedToken.js';

const T0 = 1_800_000_000_000;
const closers: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup() {
  const storage = openSqliteStorage(':memory:');
  closers.push(() => storage.close());
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({ format: 'json', write: (l) => lines.push(JSON.parse(l) as Record<string, unknown>) });
  let at = T0;
  const note = refusedTokenNoter({ people: storage.people, reporters: storage.reporters, logger, now: () => at });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { storage, note, lines, settle, advance: (ms: number) => (at += ms) };
}

describe('refusedTokenNoter', () => {
  it('notes a refused request by the person whose token it carries, with the source and the reason, and keeps no token', async () => {
    const { storage, note, settle } = await setup();
    const { person, token } = await storage.people.createPerson('Dana', null, T0);
    note(token, '10.0.0.5', 'refused over HTTP');
    await settle();
    const got = await storage.reporters.refusedTokenReporters(person.id, T0 + 1);
    expect(got).toEqual([{ source: '10.0.0.5', machineName: null, reason: 'refused over HTTP', firstAt: T0, lastAt: T0, count: 1 }]);
    expect(JSON.stringify(got)).not.toContain(token);
  });

  it('notes nothing for a token that is not a person token, has an unknown key id, the wrong secret, or a revoked person', async () => {
    const { storage, note, settle, lines } = await setup();
    const { person, token } = await storage.people.createPerson('Dana', null, T0);
    const other = await storage.people.createPerson('Eli', null, T0);
    note('the-admin-secret', '10.0.0.5', 'r');
    note('pdm_000000000000_notarealsecretnotarealsecretnotarealsecret', '10.0.0.5', 'r');
    // Eli's key id with Dana's secret part: the hash does not match.
    note(token.replace(/^pdm_[0-9a-f]+_/, `pdm_${other.person.keyId}_`), '10.0.0.5', 'r');
    note(other.token, null, 'r');
    await storage.people.revoke(other.person.id, T0 + 1);
    note(other.token, '10.0.0.6', 'r');
    await settle();
    expect(await storage.reporters.refusedTokenReporters(person.id, T0 + 2)).toEqual([]);
    expect(await storage.reporters.refusedTokenReporters(other.person.id, T0 + 2)).toEqual([]);
    expect(lines.filter((l) => l.event === 'reporters.refused_token_note_failed')).toEqual([]);
  });

  it('writes once for a person and source in a window, then again after it, and counts per write', async () => {
    const { storage, note, settle, advance } = await setup();
    const { person, token } = await storage.people.createPerson('Dana', null, T0);
    note(token, '10.0.0.5', 'r');
    await settle();
    advance(REFUSED_NOTE_EVERY_MS - 1);
    note(token, '10.0.0.5', 'r');
    note(token, '10.0.0.9', 'r');
    await settle();
    advance(1);
    note(token, '10.0.0.5', 'r');
    await settle();
    const got = await storage.reporters.refusedTokenReporters(person.id, T0 + 3 * REFUSED_NOTE_EVERY_MS);
    expect(got.map((r) => [r.source, r.count])).toEqual([['10.0.0.5', 2], ['10.0.0.9', 1]]);
  });

  it('logs a warning and does not throw when the write fails', async () => {
    const { storage, settle, lines } = await setup();
    const { token } = await storage.people.createPerson('Dana', null, T0);
    const logger = createLogger({ format: 'json', write: (l) => lines.push(JSON.parse(l) as Record<string, unknown>) });
    const note = refusedTokenNoter({ people: storage.people, reporters: { noteRefusedToken: () => Promise.reject(new Error('disk full')) }, logger });
    expect(() => note(token, '10.0.0.5', 'r')).not.toThrow();
    await settle();
    expect(lines.find((l) => l.event === 'reporters.refused_token_note_failed')).toMatchObject({ level: 'warn', reason: 'disk full' });
  });
});
