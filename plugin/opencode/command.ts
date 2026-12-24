// The words `/podium` takes in OpenCode (#987, #969): which one was typed, and the text that answers it. Pure; index.ts passes what each
// word needs and shows the answer where the host allows (a toast).
import { contextArgs, nameArg } from '../core/podiumCommand.ts';
import { isConfigArgs } from '../core/settingsWindow.ts';
import { parseAnswer } from '../core/peers.ts';
import { REVIEW_PROMPT } from '../core/brainReviewer.ts';

export interface CommandDeps {
  /** `allow`, `decline` or `deliver` a messaging request. */
  answer: (answer: 'allow' | 'decline' | 'deliver', id: string) => Promise<string>;
  /** Names the session. */
  name: (name: string) => Promise<string>;
  /** `/podium context ...`, with what follows the word. */
  context: (args: string) => Promise<string>;
  /** The connection's status, and the requests waiting. */
  status: () => string;
  /** `/podium config` (#1001): opens the settings window, and answers '' when it did, or says where the settings are. */
  config: () => Promise<string>;
  /** `/podium review` (#1407): asks this session to run the memory review. */
  review: () => Promise<string>;
}

/** The text the prompt of the command holds, without the command word. */
export const argsOf = (text: unknown): string => String(text ?? '').replace(/^\/?podium\b/i, '');

/** Runs what was typed after `/podium`. A word it does not know gives the status. */
export async function runPodium(args: string, d: CommandDeps): Promise<string> {
  if (isConfigArgs(args)) return d.config();
  const asked = parseAnswer(args);
  if (asked) return d.answer(asked.answer, asked.id);
  if (args.trim().toLowerCase() === 'review') return d.review();
  const context = contextArgs(args);
  if (context !== null) return d.context(context);
  const name = nameArg(args);
  if (name !== null) return d.name(name);
  return d.status();
}

/**
 * `/podium review` (#1407, SPEC 13.6): OpenCode has no way for a plugin to add an agent, so the reviewer's instruction is submitted to this session as the person's own request. It only works where the brain's tools are
 * offered, and the run itself must have been started for this session in the console: the tools answer `no-run` otherwise, and the instruction tells the model to say so and stop.
 */
export async function startReview(d: { sessionID: string | undefined; brain: boolean; submit: (sessionId: string, text: string) => Promise<void> }): Promise<string> {
  if (!d.brain) return 'Podium: the memory review needs the brain on. Set PODIUM_BRAIN to sync or memory and start OpenCode again.';
  if (!d.sessionID) return 'Podium: type /podium review in a session, after its first prompt.';
  try {
    await d.submit(d.sessionID, REVIEW_PROMPT);
  } catch {
    return 'Podium: OpenCode did not take the review request. Try again.';
  }
  return 'Podium: asked this session to run the memory review. It works only if a run was started for this session in the Podium console, and it only proposes: a person approves each proposal there.';
}
