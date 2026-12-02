// Types for hookCommand.mjs, so TypeScript can import it.
import type { createTlsClient } from './client.mjs';

export const HOOK_PATH: string;
/** The time the whole command may take, in milliseconds. */
export const BUDGET_MS: number;

export interface RunHookOptions {
  /** The hook's event, as Claude Code wrote it on stdin. */
  body: string;
  env?: Record<string, string | undefined>;
  home?: string;
  /** Hears one line per problem, never key material. */
  err?: (text: string) => void;
  createClient?: typeof createTlsClient;
  budgetMs?: number;
}
/** Posts the event over mutual TLS. Always resolves 0. */
export function runHook(options: RunHookOptions): Promise<number>;

export interface MainOptions {
  argv?: string[];
  stdin?: AsyncIterable<Uint8Array | string> & { isTTY?: boolean };
  env?: Record<string, string | undefined>;
  home?: string;
  out?: (text: string) => void;
  err?: (text: string) => void;
}
/** What the command does. Always resolves 0. */
export function main(options?: MainOptions): Promise<number>;
