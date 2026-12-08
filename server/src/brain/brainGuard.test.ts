// The second half of the guard of #1427 (SPEC 13.13: "Every route that returns or changes a memory leaves an entry"). `memoryLog.test.ts` proves that every method of the audited store leaves its entry. This test proves that nothing
// but the server's own services reaches the raw memory store: a route, or any other file, that takes `storage.brain` would touch a memory and leave none, so it fails here until it goes through `fleet.brainFor(who)`.
// A file that must hold the raw store (it builds a service, or it is retention) is named below with the reason, and may call only the methods `BRAIN_METHODS` calls `system` or `internal`. Each entry must still be true,
// so the list cannot go stale.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAIN_METHODS } from './memoryLog.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Files outside the storage adapters that may hold the raw store, and why. A route that returns or changes a memory is never one of them. */
const MAY_HOLD_THE_RAW_STORE: Record<string, string> = {
  'fleet/fleet.ts': 'builds the services over it (the search index, the memory log) and `brainFor`, the one door a route is given',
  'fleet/sweeper.ts': "applies the store's retention (`sweepBrain`), which no person or agent does",
  'admin/adminRouter.ts': "an Admin's delete of a person tombstones their personal memories (`purgePerson`), which is the person's own delete and not a touch of a memory by anyone",
};

/** A reach for the raw store: `storage.brain`, `Storage['brain']` or `Pick<Storage, 'brain'...>`. `fleet.brain` is the switches, not the store, and is not matched. */
const RAW_STORE = /\bstorage\.brain\b|Storage\['brain'\]|Pick<Storage,[^>]*'brain'/g;
const RAW_CALL = /\bstorage\.brain\??\.(\w+)/g;

export function rawStoreUses(source: string): number {
  return (source.match(RAW_STORE) ?? []).length;
}

/** The methods a file calls on the raw store. */
export function rawStoreCalls(source: string): string[] {
  return [...source.matchAll(RAW_CALL)].map((m) => m[1]!);
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'storage' ? [] : sourceFiles(p);
    return p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.endsWith('.d.ts') ? [p] : [];
  });
}

describe("no file but the server's own services holds the raw memory store", () => {
  const files = sourceFiles(SRC).map((f) => path.relative(SRC, f));
  const read = (f: string): string => fs.readFileSync(path.join(SRC, f), 'utf8');

  it('finds the files it guards, routes among them', () => {
    expect(files).toContain('fleet/brainRoutes.ts');
    expect(files).toContain('fleet/routes.ts');
    expect(files).toContain('brain/memoryLog.ts');
  });

  it('is not reached by a route or any other file, outside the storage adapters, but those named with a reason', () => {
    const offenders = files.filter((f) => !(f in MAY_HOLD_THE_RAW_STORE) && rawStoreUses(read(f)) > 0);
    expect(offenders, 'these files reach the raw memory store, so a memory they return or change leaves no entry in the memory log: take the store from `fleet.brainFor(who)` instead').toEqual([]);
  });

  it('lets a file that holds it call only the methods no person or agent makes: retention and the index and log writes', () => {
    for (const f of Object.keys(MAY_HOLD_THE_RAW_STORE)) {
      const used = rawStoreCalls(read(f));
      const touching = used.filter((m) => BRAIN_METHODS[m as keyof typeof BRAIN_METHODS] !== 'system' && BRAIN_METHODS[m as keyof typeof BRAIN_METHODS] !== 'internal');
      expect(touching, `${f} calls the raw store for a method that touches a memory`).toEqual([]);
    }
  });

  it('names only files that still hold it, and that exist', () => {
    for (const f of Object.keys(MAY_HOLD_THE_RAW_STORE)) {
      expect(files, `${f} is named but gone`).toContain(f);
      expect(rawStoreUses(read(f)), `${f} no longer holds the raw store: remove it from the list`).toBeGreaterThan(0);
    }
  });

  it('sees every way a file takes the store, and not the switches', () => {
    expect(rawStoreUses('const b = fleet.storage.brain;')).toBe(1);
    expect(rawStoreUses('storage.brain.createMemory()')).toBe(1);
    expect(rawStoreUses("export async function f(storage: Pick<Storage, 'brain'>) {}")).toBe(1);
    expect(rawStoreUses("type B = Storage['brain'];")).toBe(1);
    expect(rawStoreUses('fleet.brain.decide(id); this.brain = new BrainSwitches(storage.brainAccess)')).toBe(0);
    expect(rawStoreCalls('await storage.brain?.purgePerson(1); storage.brain.memoryView(x)')).toEqual(['purgePerson', 'memoryView']);
  });

  it('a route that takes the raw store is caught, by file and by call', () => {
    const route = "router.get('/memories/:id', async (req, res) => { res.json(await fleet.storage.brain.memoryView(req.params.id)); });";
    expect(rawStoreUses(route)).toBe(1);
    expect(rawStoreCalls(route)).toEqual(['memoryView']);
  });
});

// A search is a touch (#1427): it leaves one `search` entry through `Fleet.searchBrain`, so no route may call the index's `search` itself.
const DIRECT_SEARCH = /\bbrainSearch\.search\b/g;
describe('no route searches the brain without leaving its entry', () => {
  const files = sourceFiles(SRC).map((f) => path.relative(SRC, f));
  it('calls brainSearch.search only inside fleet.ts, which logs it', () => {
    const offenders = files.filter((f) => f !== 'fleet/fleet.ts' && (fs.readFileSync(path.join(SRC, f), 'utf8').match(DIRECT_SEARCH) ?? []).length > 0);
    expect(offenders, 'search through `fleet.searchBrain(...)`, which writes the `search` entry').toEqual([]);
    expect((fs.readFileSync(path.join(SRC, 'fleet/fleet.ts'), 'utf8').match(DIRECT_SEARCH) ?? []).length).toBeGreaterThan(0);
  });
  it('sees a route that searches directly', () => {
    expect('res.json(await fleet.brainSearch.search(who, req))'.match(DIRECT_SEARCH)).toHaveLength(1);
  });
});
