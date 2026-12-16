// The one-time import of a harness's memory files for `memory` mode (#1411, SPEC 13.12, 13.5 "A first sync is a dry run"): when the person asks, in the console, for the files a machine has to be listed, the reporter reads
// the memory folder with the harness's format and uploads the list, uploading only. The person checks it in My memories > Import and nothing becomes a memory until they approve. No file is written, changed or removed here,
// and no sync runs: this reads the files the engine already knows how to read (`brainSyncEngineLocal.ts`) and sends what a first sync would, each file's record with the result of the secret check. A file that holds a secret
// is listed by name and pattern and its text is never sent. No Node module is imported.
import { SYNC_CALL_MAX, syncCleanRecord, syncSecretsIn, type SyncUploadFileIn } from './brainSync.ts';
import { toIn } from './brainSyncEngineCall.ts';
import { listManaged, readLocal } from './brainSyncEngineLocal.ts';
import type { MemoryFormat, SyncCall, SyncFs } from './brainSyncEngineTypes.ts';

/** What a harness gives the import: the memory folder and how to read it, one call to the sync routes, and the secret check (`secretPatternNames` of `diffRedact.ts`). */
export interface ImportIo {
  harness: string;
  folderId: string;
  root: string;
  /** What the console calls the folder; never a path. */
  label?: string;
  format: MemoryFormat;
  fs: SyncFs;
  call: SyncCall;
  scan: (text: string) => string[];
}

/** What the import did: `ran` is whether a list was sent. `reason` is why not (`folder`, `empty`, `too-many`, `unreachable`, `unanswered`, or the code of the server's refusal). */
export interface ImportSummary {
  ran: boolean;
  reason: string | null;
  /** Files listed, files kept out because they hold a secret, and files the format cannot read (left out and not shown). */
  files: number;
  secrets: number;
  unreadable: number;
}

/** Reads the memory folder and uploads its list as an import (`POST .../brain/sync/uploads`). Never throws for a call or a file that fails. */
export async function listImport(io: ImportIo): Promise<ImportSummary> {
  const sum: ImportSummary = { ran: false, reason: null, files: 0, secrets: 0, unreadable: 0 };
  try {
    const rootReal = (await io.fs.stat(io.root)).realPath ?? io.root;
    const env = { root: io.root, rootReal, fs: io.fs, format: io.format };
    const listing = await listManaged(env);
    if (!listing.exists || !listing.readable) return { ...sum, reason: 'folder' };
    if (listing.names.length === 0) return { ...sum, reason: 'empty' };
    if (listing.names.length > SYNC_CALL_MAX) return { ...sum, reason: 'too-many' };
    const files: SyncUploadFileIn[] = [];
    for (const name of listing.names) {
      const read = await readLocal(env, name, []);
      if (read.state !== 'ok') {
        sum.unreadable++;
        continue;
      }
      const clean = syncCleanRecord(read.record);
      const found = [...new Set([...io.scan(name), ...syncSecretsIn(clean, io.scan)])];
      if (found.length > 0) {
        sum.secrets++;
        files.push({ name, scan: found.join(', ') });
      } else files.push({ name, content: toIn(clean) });
    }
    if (files.length === 0) return { ...sum, reason: 'empty' };
    const out = await io.call('POST', '/uploads', { harness: io.harness, folderId: io.folderId, kind: 'import', ...(io.label === undefined ? {} : { label: io.label }), files });
    if (out === 'unreachable' || out === 'unanswered') return { ...sum, reason: out };
    if (out.status < 200 || out.status >= 300) {
      let code = `http-${out.status}`;
      try {
        const body = JSON.parse(out.text) as { code?: unknown };
        if (typeof body.code === 'string') code = body.code;
      } catch {
        // an answer that is no JSON is a failure with no code
      }
      return { ...sum, reason: code };
    }
    return { ...sum, ran: true, files: files.length - sum.secrets };
  } catch {
    return { ...sum, reason: 'failed' };
  }
}

/** What the person is told (a toast, never sent to the model) of a listing. */
export function importReport(s: ImportSummary, label: string): string {
  if (!s.ran) {
    if (s.reason === 'folder' || s.reason === 'empty') return `Podium: you asked this machine to list ${label} for import, and it holds no memory files, so nothing was listed.`;
    if (s.reason === 'too-many') return `Podium: ${label} holds too many memory files to list at once (${SYNC_CALL_MAX} at most), so nothing was listed.`;
    return `Podium: this machine could not list ${label} for import (${s.reason ?? 'it failed'}). Ask again in My reporters.`;
  }
  const secrets = s.secrets > 0 ? ` ${s.secrets} ${s.secrets === 1 ? 'file holds' : 'files hold'} a secret and stays here.` : '';
  return `Podium: listed ${s.files} memory ${s.files === 1 ? 'file' : 'files'} from ${label} for you to approve in My memories > Import. Nothing was changed on this machine.${secrets}`;
}
