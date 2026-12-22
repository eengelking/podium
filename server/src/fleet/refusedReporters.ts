// Which of a person's reporters the server refuses now (#1693): a token reporter refused over plain HTTP (#684) that has not been accepted since and never said anything of the brain. The one rule, read by the person's
// own brain read and by every route that would change something for such a reporter. It is their own record: no Admin reads it.
import type { CredentialKind, RefusedTokenReporter } from '../storage/rows.js';
import type { PeerDeps } from './peerRoutes.js';

export const REFUSED_WORDS = 'Podium refuses this reporter, so nothing about it can be changed until it connects again.';

/**
 * A refusal names a machine, not a reporter key, so a reporter is matched by its machine's name. That name may be one heard from another reporter behind the same address, and only a token over plain HTTP is ever
 * refused, so a reporter whose credential is a certificate is never matched.
 */
export const isRefused = (refused: readonly RefusedTokenReporter[], r: { machine: string; lastSeenAt: number; credentialKind?: CredentialKind | null }, hasStatus: boolean): boolean =>
  r.credentialKind !== 'certificate' && !hasStatus && refused.some((x) => x.machineName === r.machine && x.lastAt > r.lastSeenAt);

/** Whether one of the person's own reporters is refused now. */
export async function reporterRefused(d: PeerDeps, personId: number, key: string, now: number): Promise<boolean> {
  const refused = (await d.reporters?.refusedTokenReporters(personId, now)) ?? [];
  if (!refused.length) return false;
  const [seen, statuses] = await Promise.all([d.fleet.peers.reporters.ofOwnerSeen(personId, now), d.fleet.storage.brainAccess.statusesOf(personId)]);
  const r = seen.find((x) => x.key === key);
  return !!r && isRefused(refused, r, statuses.some((s) => s.reporterKey === key));
}
