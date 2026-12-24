// A token reporter the HTTP gate refused, remembered by the person it belongs to (#684, DECISIONS 83 and 86), so My reporters can show it as
// refused and say that it needs a reporter config. The gate runs before sign-in, so the person is found here, from the token's key id, and only
// a token that is that person's own (the hash matches) and not revoked is noted: a made-up key id writes nothing. The token itself is never
// stored or logged. A reporter retries every few seconds, so one write per person and source is made in a window, and the rest are dropped.
import type { Logger } from '../logging/logger.js';
import type { PeopleStoreApi, ReporterStoreApi } from '../storage/types.js';
import { parsePersonToken, tokenMatches } from './tokens.js';

/** Between two writes for the same person and source address. */
export const REFUSED_NOTE_EVERY_MS = 30_000;

export interface RefusedTokenOptions {
  people: Pick<PeopleStoreApi, 'findByKeyId'>;
  reporters: Pick<ReporterStoreApi, 'noteRefusedToken'>;
  logger: Logger;
  now?: () => number;
}

/** The function the gate calls with the token header of each request it refuses. Never throws and never waits for the write. */
export function refusedTokenNoter(o: RefusedTokenOptions): (token: string, source: string | null, reason: string) => void {
  const now = o.now ?? Date.now;
  const last = new Map<string, number>();
  return (token, source, reason) => {
    const parsed = parsePersonToken(token);
    if (!parsed || !source) return;
    void (async () => {
      const person = await o.people.findByKeyId(parsed.keyId);
      if (!person || person.revokedAt !== null || !tokenMatches(token, person.tokenHash)) return;
      const at = now();
      const key = `${person.id}\n${source}`;
      const before = last.get(key);
      if (before !== undefined && at - before < REFUSED_NOTE_EVERY_MS) return;
      last.set(key, at);
      // The map holds a key for each person and address that was refused lately; the old ones go when it grows.
      if (last.size > 1000) for (const [k, t] of last) if (at - t >= REFUSED_NOTE_EVERY_MS) last.delete(k);
      await o.reporters.noteRefusedToken({ personId: person.id, source, reason }, at);
    })().catch((err: Error) => o.logger.warn('reporters.refused_token_note_failed', `podium: could not note a refused token reporter: ${err.message}`, { reason: err.message }));
  };
}
