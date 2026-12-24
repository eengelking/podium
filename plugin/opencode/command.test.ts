import { describe, expect, it } from 'vitest';
import { argsOf, runPodium, startReview, type CommandDeps } from './command.ts';
import { REVIEW_PROMPT } from '../core/brainReviewer.ts';

const deps = (): CommandDeps & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    answer: async (a, id) => (calls.push(`answer ${a} ${id}`), 'answered'),
    name: async (n) => (calls.push(`name ${n}`), 'named'),
    context: async (a) => (calls.push(`context${a}`), 'context said'),
    status: () => (calls.push('status'), 'status text'),
    config: async () => (calls.push('config'), ''),
    review: async () => (calls.push('review'), 'review said'),
  };
};

describe('/podium config in OpenCode (#1001)', () => {
  it('opens the settings window for the word alone, and anything after it is the status', async () => {
    const d = deps();
    expect(await runPodium(' config', d)).toBe('');
    expect(await runPodium(' config now', d)).toBe('status text');
    expect(d.calls).toEqual(['config', 'status']);
  });
});

describe('/podium words in OpenCode (#987)', () => {
  it('strips the command word, with or without the slash', () => {
    expect(argsOf('/podium name x')).toBe(' name x');
    expect(argsOf('podium')).toBe('');
    expect(argsOf(undefined)).toBe('');
  });
  it('routes allow, decline and deliver, name, context, and anything else to the status', async () => {
    const d = deps();
    expect(await runPodium(' allow abcd', d)).toBe('answered');
    expect(await runPodium(' name  Silverbolt ', d)).toBe('named');
    expect(await runPodium(' context use work', d)).toBe('context said');
    expect(await runPodium('', d)).toBe('status text');
    expect(await runPodium(' name', d)).toBe('status text');
    expect(d.calls).toEqual(['answer allow abcd', 'name Silverbolt', 'context use work', 'status', 'status']);
  });
});

describe('/podium review in OpenCode (#1407)', () => {
  it('is its own word, alone, in any case, and anything else after it is the status', async () => {
    const d = deps();
    expect(await runPodium(' review', d)).toBe('review said');
    expect(await runPodium('  Review ', d)).toBe('review said');
    expect(await runPodium(' review now', d)).toBe('status text');
    expect(d.calls).toEqual(['review', 'review', 'status']);
  });

  it('submits the reviewer\'s instruction to the session, and says that a run must be started in the console', async () => {
    const sent: string[] = [];
    const out = await startReview({ sessionID: 'ses_1', brain: true, submit: async (id, text) => void sent.push(`${id}|${text}`) });
    expect(sent).toEqual([`ses_1|${REVIEW_PROMPT}`]);
    expect(out).toContain('started for this session in the Podium console');
    expect(out).toContain('only proposes');
  });

  it('sends nothing where the brain is off or there is no session yet, and says when the host refused', async () => {
    const sent: string[] = [];
    const submit = async (id: string) => void sent.push(id);
    expect(await startReview({ sessionID: 'ses_1', brain: false, submit })).toContain('PODIUM_BRAIN');
    expect(await startReview({ sessionID: undefined, brain: true, submit })).toContain('after its first prompt');
    expect(sent).toEqual([]);
    expect(await startReview({ sessionID: 'ses_1', brain: true, submit: async () => { throw new Error('no'); } })).toContain('did not take the review request');
  });
});
