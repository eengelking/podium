// Lifecycle timers (SPEC 7.5): the sweep every second, the KPI tick every 2 s, retention hourly.
// Each timer body is guarded so a failing sweep is logged and the next one still runs.
import { sizeText } from './sizeText.js';
import { capWords, countWords, policyWords } from './activityHistoryWords.js';
import { ACTIVITY_LOG_KINDS } from './activityHistoryTypes.js';
import type { Fleet } from './fleet.js';
import type { OfferSweep } from '../storage/brainOfferRows.js';
import type { ActivityHistoryApi, PeopleStoreApi, SessionRecordingsApi, Storage } from '../storage/types.js';
import { createLogger, loggerFromLine, type Logger } from '../logging/logger.js';

export interface SweeperIntervals {
  sweepMs: number;
  tickMs: number;
  retentionMs: number;
  /** How often the Activity history's purge runs (#432); 5 minutes when absent. */
  activityPurgeMs?: number;
}

const DEFAULT_INTERVALS: SweeperIntervals & { activityPurgeMs: number } = { sweepMs: 1000, tickMs: 2000, retentionMs: 3600_000, activityPurgeMs: 300_000 };

/** The stores whose purge is running now, so a tick that fires before it finishes skips instead of stacking. */
const purging = new WeakSet<ActivityHistoryApi>();

/**
 * One run of the Activity history's purge (#432). A run that removed something writes one Admin log row and one log line;
 * a run that removed nothing is silent. The purge works in chunks, so this returns when it is done; a run that starts while
 * the last one is still going is skipped.
 */
export async function purgeActivityHistory(history: ActivityHistoryApi, people: PeopleStoreApi, logger: Logger, now: number): Promise<void> {
  if (purging.has(history)) return;
  purging.add(history);
  try {
    const r = await history.purge(now);
    if (r.entries === 0) return;
    const current = history.current();
    const policy = current.policy;
    const cap = current.capGb === null ? '' : `, ${capWords(current)}`;
    await people.log(ACTIVITY_LOG_KINDS.purged, `${countWords(r.entries, 'entry', 'entries')} (${sizeText(r.bytes)}) removed under ${policyWords(current)}${cap}`, 'sweeper', now);
    logger.info('activity.purged', `podium: activity history purge removed ${r.entries} entries`, { entries: r.entries, bytes: r.bytes, sessions: r.sessions, freed: r.freed, policy });
  } finally {
    purging.delete(history);
  }
}

const purgingRecordings = new WeakSet<SessionRecordingsApi>();

/**
 * One run of the session recordings' purge (#353): each part older than the Admin's keep time goes, so a short time is honored
 * within a few minutes. A run that removed something writes one Admin log row and one log line, with counts and sizes and never
 * any text; a run that removed nothing is silent. A run that starts while the last is still going is skipped.
 */
export async function purgeRecordings(recordings: SessionRecordingsApi, people: PeopleStoreApi, logger: Logger, now: number): Promise<void> {
  if (purgingRecordings.has(recordings)) return;
  purgingRecordings.add(recordings);
  try {
    const r = await recordings.purge(now);
    if (r.entries === 0) return;
    await people.log('recording_purged', `${countWords(r.entries, 'entry', 'entries')} (${sizeText(r.bytes)}) removed from ${countWords(r.sessions, 'recording', 'recordings')}`, 'sweeper', now);
    logger.info('recording.purged', `podium: recording purge removed ${r.entries} entries`, { entries: r.entries, bytes: r.bytes, sessions: r.sessions, freed: r.freed });
  } finally {
    purgingRecordings.delete(recordings);
  }
}

/** The 5-minute run: the Activity history's purge and the recordings', each finishing even if the other fails; the first failure is thrown after both. */
export async function purgeStored(history: ActivityHistoryApi, recordings: SessionRecordingsApi, people: PeopleStoreApi, logger: Logger, now: number): Promise<void> {
  const results = await Promise.allSettled([purgeActivityHistory(history, people, logger, now), purgeRecordings(recordings, people, logger, now)]);
  for (const r of results) if (r.status === 'rejected') throw r.reason;
}

/**
 * Removes reporters not heard from for the Admin's number of days, when that setting is on (issue #167), and says so in the
 * log and the Admin log. Silent when nothing went.
 */
export async function forgetReporters(storage: Pick<Storage, 'people' | 'reporters' | 'tx'>, logger: Logger, now: number): Promise<void> {
  // One transaction, so the days the entry names are the days the sweep used, even if the Admin changes the setting meanwhile.
  const done = await storage.tx(async () => {
    const removed = await storage.reporters.forgetStale(now);
    if (removed === 0) return null;
    const { days } = await storage.reporters.forgetSetting();
    const detail = `Forgot ${removed} reporter${removed === 1 ? '' : 's'} not heard from for ${days} days`;
    await storage.people.log('reporters_forgotten', detail, 'sweeper', now);
    return { removed, days, detail };
  });
  if (done) logger.info('reporters.forgotten', `podium: ${done.detail}`, { count: done.removed, days: done.days });
}

/**
 * Applies the memory store's retention (#1397: the trash, the tombstones, old versions, decided requests, stored queries, change ids and the
 * memories of a person who is gone), in bounded batches. The log line holds counts only, never a memory's text, and there is none when nothing went.
 */
export async function sweepBrainMemory(
  storage: Pick<Storage, 'brain' | 'brainReview' | 'brainOffers'>, logger: Logger, now: number, reviewChanged: () => void = () => {}, offersLapsed: (expired: OfferSweep['expired']) => void | Promise<void> = () => {},
): Promise<void> {
  const out = await storage.brain.sweepBrain(now);
  // The review log's own retention (SPEC 13.9, #1407): proposals lapse and go 90 days on, and the runs that held nothing else.
  const review = await storage.brainReview.sweep(now);
  // Open consoles read the review's runs and proposals again when the sweep ended or removed any (a counter and nothing else).
  if (review.ended + review.expired + review.proposals + review.runs > 0) reviewChanged();
  // An offer that waited 30 days lapses with its text gone, and its row goes 30 days after (SPEC 13.9, #1405); the people who owed an answer get a line in their own log, and the lists are read again.
  const offers = await storage.brainOffers.sweep(now);
  if (offers.expired.length + offers.removed > 0) reviewChanged();
  if (offers.expired.length > 0) await offersLapsed(offers.expired);
  const { more, ...counts } = { ...out, reviewEnded: review.ended, reviewExpired: review.expired, reviewProposals: review.proposals, reviewRuns: review.runs, offersExpired: offers.expired.length, offersRemoved: offers.removed };
  if (!more && Object.values(counts).every((n) => n === 0)) return;
  logger.info('brain.sweep', `podium: memory retention ${Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ')}${more ? ' (more to do)' : ''}`, { ...counts, more });
}

/** The retention run: forgotten reporters and the memory store's, each on its own so a failure of one never skips the other (#1397). */
export async function retainStored(storage: Pick<Storage, 'people' | 'reporters' | 'tx' | 'brain' | 'brainReview' | 'brainOffers'>, logger: Logger, now: number, reviewChanged?: () => void, offersLapsed?: (expired: OfferSweep['expired']) => void | Promise<void>): Promise<void> {
  const results = await Promise.allSettled([forgetReporters(storage, logger, now), sweepBrainMemory(storage, logger, now, reviewChanged, offersLapsed)]);
  for (const r of results) if (r.status === 'rejected') throw r.reason;
}

/** `log` is the server's logger, or a plain line sink as before the logger existed (#140). */
export function startSweeper(fleet: Fleet, intervals: SweeperIntervals = DEFAULT_INTERVALS, log: Logger | ((line: string) => void) = createLogger(), onRetention?: () => void | Promise<void>, onActivityPurge?: () => void | Promise<void>): () => void {
  const logger = typeof log === 'function' ? loggerFromLine(log) : log;
  // A body may be async (the fleet's reads are): a rejection is logged the same way as a throw. A body whose last run has not
  // finished is not started again: the sweep and the retention queue behind every report (`Serializer.exclusive`), so one
  // started every interval while the last is still running would pile up without end and hold every report back behind them.
  const guard = (name: string, fn: () => unknown) => {
    let running = false;
    return () => {
      if (running) return;
      const failed = (err: unknown) => logger.error('sweeper.failed', `podium sweeper: ${name} failed: ${(err as Error).message}`, { timer: name, reason: (err as Error).message });
      try {
        const out = fn();
        if (out instanceof Promise) {
          running = true;
          out.catch(failed).finally(() => {
            running = false;
          });
        }
      } catch (err) {
        failed(err);
      }
    };
  };
  // Each job is guarded on its own, so a failing one never stops the other.
  const retainJob = guard('retention', () => fleet.retain());
  const forgetJob = guard('forget-reporters', () => onRetention?.());
  const retention = () => {
    retainJob();
    forgetJob();
  };
  // The purge is async: a failure after its first chunk arrives as a rejection, which is logged the same way.
  const activityPurge = guard('activity-purge', () => {
    void Promise.resolve(onActivityPurge?.()).catch((err: Error) => {
      logger.error('sweeper.failed', `podium sweeper: activity-purge failed: ${err.message}`, { timer: 'activity-purge', reason: err.message });
    });
  });
  const timers = [
    setInterval(guard('sweep', () => fleet.sweep()), intervals.sweepMs),
    setInterval(guard('tick', () => fleet.tick()), intervals.tickMs),
    setInterval(retention, intervals.retentionMs),
    setInterval(activityPurge, intervals.activityPurgeMs ?? DEFAULT_INTERVALS.activityPurgeMs),
  ];
  // Retention also runs once at start, so a server that restarts often still prunes.
  retention();
  activityPurge();
  for (const t of timers) t.unref?.();
  return () => {
    for (const t of timers) clearInterval(t);
  };
}
