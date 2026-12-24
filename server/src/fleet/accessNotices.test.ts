// The words of the notices of a change to who can read a project and of the join, read and leave alert (#1433, SPEC 13.13): each action told to the person whose access changed and to the others, and each way in
// of the alert. The sentences are the ones the accepted mockup draws. No time is in them: the console draws it from the notice's time, and a reporter's callout adds it.
import { describe, expect, it } from 'vitest';
import { AccessNotices, accessWords, alertWords, laterWords } from './accessNotices.js';
import type { GroupNotices } from './groupNotices.js';
import type { AccessAlertOwed } from '../storage/accessAlertRows.js';
import type { AccessNoticeOwed } from '../storage/accessNoticeRows.js';

const MIN = 60_000;
const notice = (over: Partial<AccessNoticeOwed>): AccessNoticeOwed => ({
  id: 1, t: 1, action: 'person-added', projectId: 1, projectName: 'podium', groupId: 2, groupName: 'platform', personId: 3, personName: 'Sam', byId: 4, byName: 'Dana', affected: 1, kept: 0, keepsName: null, changeId: null,
  kind: 'maintainer', severity: 'info', ...over,
});
const own = (over: Partial<AccessNoticeOwed>): AccessNoticeOwed => notice({ kind: 'person', ...over });

describe('accessWords', () => {
  it('words a person put in a group, for the maintainers and for the person', () => {
    expect(accessWords(notice({}))).toBe('Dana (an Admin) added Sam to the platform group. Sam can now read podium’s memories.');
    expect(accessWords(own({}))).toBe('Dana (an Admin) added you to the platform group. You can now read podium’s memories.');
    expect(accessWords(notice({ byId: 3 }))).toBe('Dana (an Admin) added themselves to the platform group. Sam can now read podium’s memories and is a maintainer of it.');
    expect(accessWords(notice({ byName: 'Admin', byId: null }))).toBe('Admin added Sam to the platform group. Sam can now read podium’s memories.');
  });

  it('words a person taken out of a group, and what they keep another way', () => {
    expect(accessWords(notice({ action: 'person-removed' }))).toBe('Dana (an Admin) removed Sam from the platform group. Sam can no longer read podium’s memories.');
    expect(accessWords(own({ action: 'person-removed' }))).toBe('Dana (an Admin) removed you from the platform group. You can no longer read podium’s memories.');
    expect(accessWords(notice({ action: 'person-removed', keepsName: 'kitchen' }))).toBe('Dana (an Admin) removed Sam from the platform group. Sam still has access to podium’s memories through the kitchen group.');
    expect(accessWords(own({ action: 'person-removed', keepsName: 'kitchen' }))).toBe('Dana (an Admin) removed you from the platform group. You still have access to podium’s memories through the kitchen group.');
  });

  it('words a person created, revoked, restored and deleted', () => {
    expect(accessWords(notice({ action: 'person-created' }))).toBe('Dana (an Admin) created the person Sam in the platform group. Sam can now read podium’s memories.');
    expect(accessWords(own({ action: 'person-created' }))).toBe('Dana (an Admin) created you in the platform group. You can now read podium’s memories.');
    expect(accessWords(notice({ action: 'person-revoked', groupName: null }))).toBe('Dana (an Admin) revoked Sam’s access. Sam can no longer read podium’s memories.');
    expect(accessWords(own({ action: 'person-revoked' }))).toBe('Dana (an Admin) revoked your Podium access. You can no longer read podium’s memories.');
    expect(accessWords(notice({ action: 'person-restored' }))).toBe('Dana (an Admin) restored Sam’s access. Sam can now read podium’s memories.');
    expect(accessWords(own({ action: 'person-restored' }))).toBe('Dana (an Admin) restored your Podium access. You can now read podium’s memories.');
    expect(accessWords(notice({ action: 'person-deleted' }))).toBe('Dana (an Admin) deleted the person Sam, who could read podium’s memories.');
  });

  it('words a project assigned to or taken off a group, with how many people it reached', () => {
    expect(accessWords(notice({ action: 'group-assigned', groupName: 'storefront', personId: null, personName: null, affected: 4 }))).toBe('Dana (an Admin) assigned podium to the storefront group. Its 4 people can now read podium’s memories.');
    expect(accessWords(notice({ action: 'group-assigned', groupName: 'storefront', affected: 1 }))).toBe('Dana (an Admin) assigned podium to the storefront group. Its 1 person can now read podium’s memories.');
    expect(accessWords(own({ action: 'group-assigned', groupName: 'storefront' }))).toBe('Dana (an Admin) assigned podium to the storefront group, which you are in. You can now read its memories.');
    expect(accessWords(notice({ action: 'group-removed', groupName: 'storefront', personId: null, personName: null, affected: 4 }))).toBe('Dana (an Admin) removed podium from the storefront group. 4 people can no longer read podium’s memories.');
    expect(accessWords(notice({ action: 'group-removed', groupName: 'storefront', affected: 3, kept: 1, keepsName: 'kitchen' }))).toBe('Dana (an Admin) removed podium from the storefront group. 3 people can no longer read podium’s memories. Sam still has access through the kitchen group.');
    expect(accessWords(own({ action: 'group-removed', groupName: 'storefront' }))).toBe('Dana (an Admin) removed podium from the storefront group, which you are in. You can no longer read its memories.');
    expect(accessWords(own({ action: 'group-removed', groupName: 'storefront', keepsName: 'kitchen' }))).toBe('Dana (an Admin) removed podium from the storefront group, which you are in. You still have access to its memories through the kitchen group.');
  });

  it('words a maintainer appointed or ended, and names no one when the notice names none', () => {
    expect(accessWords(notice({ action: 'maintainer-appointed', groupName: null }))).toBe('Dana (an Admin) appointed Sam a maintainer of podium. Sam can now change its memories and decide requests.');
    expect(accessWords(own({ action: 'maintainer-appointed' }))).toBe('Dana (an Admin) appointed you a maintainer of podium. You can now change its memories and decide requests.');
    expect(accessWords(notice({ action: 'maintainer-removed' }))).toBe('Dana (an Admin) removed Sam as a maintainer of podium. Sam can still read its memories and send requests.');
    expect(accessWords(own({ action: 'maintainer-removed' }))).toBe('Dana (an Admin) removed you as a maintainer of podium. You can still read its memories and send requests.');
    expect(accessWords(notice({ personId: null, personName: null }))).toBe('Dana (an Admin) added someone to the platform group. Someone can now read podium’s memories.');
    expect(accessWords(notice({ action: 'group-archived', groupName: null }))).toBe('Dana (an Admin) changed who can read podium’s memories.');
  });

  it('names the server as itself and cuts a long name', () => {
    expect(accessWords(notice({ byName: 'Podium', byId: null }))).toBe('Podium added Sam to the platform group. Sam can now read podium’s memories.');
    expect(accessWords(notice({ personName: 'x'.repeat(60) }))).toContain(`${'x'.repeat(39)}…`);
  });
});

describe('laterWords', () => {
  it('counts minutes up to an hour, then hours', () => {
    expect(laterWords(0)).toBe('less than a minute');
    expect(laterWords(59_999)).toBe('less than a minute');
    expect(laterWords(MIN)).toBe('1 minute');
    expect(laterWords(11 * MIN)).toBe('11 minutes');
    expect(laterWords(59 * MIN + 59_999)).toBe('59 minutes');
    expect(laterWords(60 * MIN)).toBe('1 hour');
    expect(laterWords(22 * 60 * MIN + 5 * MIN)).toBe('22 hours');
  });
});

describe('alertWords', () => {
  const alert = (over: Partial<AccessAlertOwed>): AccessAlertOwed => ({
    id: 1, t: 11 * MIN, personId: 3, personName: 'Dana', projectId: 1, projectName: 'podium', via: 'self', groupId: 2, groupName: 'platform', byId: 3, byName: 'Dana', gainedAt: 0, reads: 5, memories: 4, kind: 'maintainer', ...over,
  });
  const REST = 'This sequence avoids the normal read notice.';

  it('words each way in, as the accepted mockup does', () => {
    expect(alertWords(alert({})).text).toBe(`Dana (an Admin) added themselves to the platform group, read 4 memories in podium, and left 11 minutes later. ${REST}`);
    expect(alertWords(alert({ via: 'assign' })).head).toBe('Dana (an Admin) assigned podium to the platform group, which they are in, read 4 memories in podium, and removed it 11 minutes later.');
    expect(alertWords(alert({ via: 'assign', groupName: null })).head).toBe('Dana (an Admin) assigned podium to a group they are in, read 4 memories in podium, and removed it 11 minutes later.');
    expect(alertWords(alert({ via: 'create' })).head).toBe('Dana (an Admin) created a person in the platform group who read 4 memories in podium, and removed them 11 minutes later.');
    expect(alertWords(alert({ via: 'unarchive' })).head).toBe('Dana (an Admin) unarchived the platform group, which they are in, read 4 memories in podium, and archived it again 11 minutes later.');
    expect(alertWords(alert({ memories: 1, t: 3 * 60 * MIN })).head).toBe('Dana (an Admin) added themselves to the platform group, read 1 memory in podium, and left 3 hours later.');
  });

  it('words an Admin put in by another Admin, and names the person when someone else did it', () => {
    const other = { byId: 4, byName: 'Priya' };
    expect(alertWords(alert({ via: 'group', ...other })).head).toBe('Dana (an Admin) was added to the platform group by Priya (an Admin), read 4 memories in podium, and was removed 11 minutes later.');
    expect(alertWords(alert({ via: 'group', byId: 3 })).head).toBe('Dana (an Admin) was added to the platform group, read 4 memories in podium, and was removed 11 minutes later.');
    expect(alertWords(alert({ via: 'assign', ...other })).head).toBe('Priya (an Admin) assigned podium to the platform group, which Dana (an Admin) is in. Dana read 4 memories in podium, and podium was removed from it 11 minutes later.');
    expect(alertWords(alert({ via: 'create', ...other })).head).toBe('Priya (an Admin) created the person Dana (an Admin) in the platform group who read 4 memories in podium, and removed them 11 minutes later.');
    expect(alertWords(alert({ via: 'unarchive', ...other })).head).toBe('Priya (an Admin) unarchived the platform group, which Dana (an Admin) is in, read 4 memories in podium, and archived it again 11 minutes later.');
  });

  it('says searched when only searches and loads were made, and names the admin secret as Admin', () => {
    expect(alertWords(alert({ memories: 0 })).head).toBe('Dana (an Admin) added themselves to the platform group, searched podium’s memories, and left 11 minutes later.');
    expect(alertWords(alert({ byId: null, byName: 'Admin', personId: 3, via: 'group' })).head).toBe('Dana (an Admin) was added to the platform group by Admin, read 4 memories in podium, and was removed 11 minutes later.');
  });
});

describe('AccessNotices cache', () => {
  it('does not keep a read that began before a change committed, so the console that reads again sees the change', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const storage = {
      accessNotices: {
        owedTo: async (): Promise<AccessNoticeOwed[]> => {
          calls++;
          // The first read is held open while the change commits; the second is the console's read after it.
          if (calls === 1) await gate;
          return calls === 1 ? [] : [notice({ id: 9, t: 1 })];
        },
      },
      accessAlerts: { owedTo: async () => [] },
    } as unknown as ConstructorParameters<typeof AccessNotices>[0];
    const groups = { owedTo: async () => [] } as unknown as GroupNotices;
    const owed = new AccessNotices(storage, groups, () => 1000);
    const first = owed.owedTo(1);
    owed.changed();
    release();
    expect((await first).notices).toEqual([]);
    expect((await owed.owedTo(1)).notices.map((n) => n.id)).toEqual([9]);
  });
});

describe('what a reporter session is shown (#1686)', () => {
  const owedTo = (rows: AccessNoticeOwed[]) => {
    const storage = { accessNotices: { owedTo: async () => rows }, accessAlerts: { owedTo: async () => [] } } as unknown as ConstructorParameters<typeof AccessNotices>[0];
    return new AccessNotices(storage, { owedTo: async () => [] } as unknown as GroupNotices, () => 100_000);
  };
  const row = (id: number, severity: AccessNoticeOwed['severity']) => notice({ id, t: id * 1000, severity, personName: `p${id}` });

  it('never folds a warning or a critical line, and folds only the information lines into a count', async () => {
    const rows = [row(1, 'critical'), row(2, 'warning'), row(3, 'info'), row(4, 'info'), row(5, 'warning'), row(6, 'critical'), row(7, 'info')];
    const lines = await owedTo(rows).noticesFor(3);
    expect(lines.map((l) => l.id).slice(0, -1)).toEqual(['an-1', 'an-2', 'an-5', 'an-6']);
    expect(lines.at(-1)!.text).toBe('3 more notices are in the console.');
    expect(lines.slice(0, -1).map((l) => l.severity)).toEqual(['critical', 'warning', 'warning', 'critical']);
  });

  it('shows the newest information lines in the room the others leave, and a single one left over itself', async () => {
    expect((await owedTo([row(1, 'info'), row(2, 'info'), row(3, 'warning'), row(4, 'info')]).noticesFor(3)).map((l) => l.text.split(' ')[0])).toHaveLength(3);
    expect((await owedTo([row(1, 'warning'), row(2, 'warning'), row(3, 'warning'), row(4, 'info')]).noticesFor(3)).map((l) => l.id)).toEqual(['an-1', 'an-2', 'an-3', 'an-4']);
  });
});
