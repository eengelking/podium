// The words of the project notices (`projectNotices.ts`, #1404): what a requester, the maintainers and an Admin are told of a request, a flag and an ask to maintain, with no memory text in any of them.
import { describe, expect, test } from 'vitest';
import { noticeWords, type NoticeLink } from './projectNotices.js';

const link: NoticeLink = { projectId: 3, page: 'request', label: 'Open the request' };

describe('the words of a project notice', () => {
  test('say who decides in the right number: one maintainer decides, two decide', () => {
    expect(noticeWords.requestSent('shop', 'Dana', 'deploys', link, 1).rest).toBe('Dana decides it. deploys is unchanged.');
    expect(noticeWords.requestSent('shop', 'Ed and Rita', 'deploys', link, 2).rest).toBe('Ed and Rita decide it. deploys is unchanged.');
  });

  test('open the memory when it was approved, and say which versions an out of date request fell between (board 5a, #1680)', () => {
    const r = { id: 'rq1', action: 'update' as const, projectId: 3 };
    expect(noticeWords.outcome(r, 'shop', 'approved', 'Dana', 'deploys', { version: 5, memoryId: 'm1' }).link).toEqual({ label: 'Open the memory', page: 'memory', projectId: 3, memoryId: 'm1' });
    expect(noticeWords.outcome({ ...r, action: 'remove' }, 'shop', 'approved', 'Dana', 'deploys', { memoryId: 'm1' }).link?.label).toBe('Open the request');
    expect(noticeWords.outcome(r, 'shop', 'rejected', 'Dana', 'deploys', { memoryId: 'm1', reason: 'Still used.' }).link?.label).toBe('Open the request');
    const stale = noticeWords.outcome(r, 'shop', 'stale', 'Dana', 'deploys', { memoryId: 'm1', from: 6, current: 7 });
    expect(stale.rest).toBe('deploys moved to version 7 after you sent it from version 6. A maintainer can only reject it.');
    expect(stale.link).toEqual({ label: 'Send it again from version 7', page: 'memory', projectId: 3, memoryId: 'm1' });
    const unknown = noticeWords.outcome(r, 'shop', 'stale', 'Dana', 'deploys', {});
    expect(unknown.rest).toBe('deploys changed after you sent it. A maintainer can only reject it.');
    expect(unknown.link?.label).toBe('Send it again');
  });

  test('end the memory name before they say what version it is now', () => {
    const words = noticeWords.outcome({ id: 'rq1', action: 'update', projectId: 3 }, 'shop', 'approved', 'Dana', 'deploys', { version: 2, agent: 'planner' });
    expect(words.terminal).toBe("Your agent planner approved a request for shop, as you. deploys. It is version 2 now. It is in the project's log.");
    const plain = noticeWords.outcome({ id: 'rq1', action: 'remove', projectId: 3 }, 'shop', 'approved', 'Dana', 'deploys', { agent: 'planner' });
    expect(plain.terminal).toBe("Your agent planner approved a request for shop, as you. deploys. It is in the project's log.");
  });
});
