// The one-time listing of Claude Code's memory files for `memory` mode (#1411, SPEC 13.12): the person asked for it in the console, Podium said so in the load, and this reads the session's memory folder and uploads the
// list for the person to approve in My memories > Import. It writes nothing to the folder, changes nothing in the brain, and tells the person what it did (a toast and a line in the transcript, never sent to the model).
// The logic is `core/brainImport.ts`; this gives it Claude Code's memory format, the folder of the session and its call.
import { importReport, listImport } from '../../core/brainImport.ts';
import { secretPatternNames } from '../../core/diffRedact.ts';
import type { PeerCallOutcome } from '../../core/peerTools.ts';
import { sessionPath } from '../../core/respond.ts';
import { claudeCodeMemoryFormat } from './memoryFormat.ts';
import type { SyncPlace } from './syncSession.ts';

/** How long one call of the listing waits. */
const CALL_WAIT_MS = 8_000;

export interface ImportHost {
  sessionId(): string | null;
  /** The folder of this session's project, with its files and state, or null when it cannot be worked out. */
  place(): Promise<SyncPlace | null>;
  call(method: 'GET' | 'POST', path: string, body: unknown, waitMs: number): Promise<PeerCallOutcome>;
  /** A notice for the person only; it never goes to the model. */
  notify(text: string): void;
}

/** Lists the session's memory files for import, once, and tells the person. Never throws. */
export async function importListing(host: ImportHost): Promise<void> {
  try {
    const id = host.sessionId();
    const place = id ? await host.place() : null;
    if (!id || !place) return;
    const folderId = await place.state.folderIdFor(place.root);
    const label = place.label ?? 'this memory folder';
    const summary = await listImport({
      harness: 'claudecode', folderId, root: place.root, ...(place.label === undefined ? {} : { label: place.label }), format: claudeCodeMemoryFormat, fs: place.fs, scan: secretPatternNames,
      call: (method, route, body) => host.call(method, `${sessionPath(id)}/brain/sync${route}`, body, CALL_WAIT_MS),
    });
    host.notify(importReport(summary, label));
  } catch {
    // the listing is an offer: a failure leaves the ask for the next session
  }
}
