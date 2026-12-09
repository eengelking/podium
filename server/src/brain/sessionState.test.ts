// What the server remembers of a session's use of the brain (#1400): in memory, bounded, and gone with the session.
import { describe, expect, it } from 'vitest';
import { BrainSessionState, SESSION_MEMORIES_MAX } from './sessionState.js';

describe('the session state of the brain', () => {
  it('remembers what a session opened and rejected, for that session only, and forgets both when it ends', () => {
    const s = new BrainSessionState();
    s.markOpened('a', 'm1');
    s.reject('a', 'm2');
    expect(s.hasOpened('a', 'm1')).toBe(true);
    expect(s.hasOpened('b', 'm1')).toBe(false);
    expect([...s.rejectedOf('a')]).toEqual(['m2']);
    expect(s.rejectedOf('b').size).toBe(0);
    expect(s.size()).toBe(1);
    s.forget('a');
    expect(s.hasOpened('a', 'm1')).toBe(false);
    expect(s.rejectedOf('a').size).toBe(0);
    expect(s.size()).toBe(0);
  });

  it('holds a bounded number and drops the oldest first', () => {
    const s = new BrainSessionState();
    for (let i = 0; i <= SESSION_MEMORIES_MAX; i++) s.reject('a', `m${i}`);
    expect(s.rejectedOf('a').size).toBe(SESSION_MEMORIES_MAX);
    expect(s.rejectedOf('a').has('m0')).toBe(false);
    s.reject('a', 'm1');
    s.reject('a', 'new');
    expect(s.rejectedOf('a').has('m1')).toBe(true);
    expect(s.rejectedOf('a').has('m2')).toBe(false);
  });
});
