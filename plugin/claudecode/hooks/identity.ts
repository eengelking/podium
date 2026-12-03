/**
 * Which Podium identity (the name) a session reports as (#226).
 *
 * The reporter's options are one set per Claude config directory, so two terminals on one machine share
 * them, and Claude Code reloads every session's module when an option changes. Reading the options
 * live would turn a running session into whoever was named last. So a session takes its name once
 * and holds it (in `$.state`, which survives a reload); a terminal can name its own through
 * `PODIUM_USER`, which wins over the shared option. A reporter signs in with a certificate (#683), so the name
 * is the whole identity here: there is no token to hold beside it.
 */

export interface Identity {
  userName: string;
}

export interface EnvIdentity {
  user?: string;
}

/**
 * Whether an identity is worth holding for the rest of the session: it has a name. A session with no
 * name reports as the person its config file was issued to, which comes from the file and not from the
 * options, so there is nothing here to protect from a reload.
 */
export const worthHolding = (i: Identity): boolean => i.userName.trim() !== '';

/**
 * The identity to report as: the one the session already holds, else the terminal's `PODIUM_USER`, else
 * the shared option. Only the name is kept: a held identity from an older reporter may carry a token, which is dropped.
 */
export function pickIdentity(from: { held: Identity | undefined; env: EnvIdentity; options: Identity }): Identity {
  if (from.held && worthHolding(from.held)) return { userName: from.held.userName };
  const user = (from.env.user ?? '').trim();
  if (user) return { userName: user };
  return { userName: from.options.userName };
}

export { nameArg } from '../../core/podiumCommand.ts'
