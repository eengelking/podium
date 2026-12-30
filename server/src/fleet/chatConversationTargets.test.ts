// Who an @ in a Direct Message names (#1282): resolved against the members of that conversation only, never the whole server. A message with no @ is for everyone; an @ that names
// a member is for that member; an @ that names someone who is not in it is refused, in words, so nothing goes to an agent the person did not mean.
import { describe, it, expect } from 'vitest';
import { resolveTargets, type TargetMember } from './chatConversationTargets.js';

const ED: TargetMember = { kind: 'person', ref: '1', name: 'Ed', machine: null, agentId: null };
const MAYA: TargetMember = { kind: 'person', ref: '2', name: 'Maya', machine: null, agentId: null };
const TESTER: TargetMember = { kind: 'agent', ref: 'sess-tester', name: 'Tester', machine: 'ed-mbp', agentId: 7 };
const NOTES: TargetMember = { kind: 'agent', ref: 'sess-notes', name: 'infra-notes', machine: 'ed-mbp', agentId: 8 };
const MEMBERS = [ED, MAYA, TESTER, NOTES];
const ask = (text: string, members: TargetMember[] = MEMBERS) => resolveTargets(text, members, { kind: 'person', ref: '1' });

describe('resolving the @ of a Direct Message', () => {
  it('is for everyone when there is no @', () => {
    expect(ask('run the suite')).toEqual({ ok: true, targets: null });
    expect(ask('mail me at ed@example.com')).toEqual({ ok: true, targets: null });
  });

  it('is for the one agent a name@machine names, and for no other', () => {
    expect(ask('@Tester@ed-mbp rerun it')).toEqual({ ok: true, targets: [{ kind: 'agent', ref: 'sess-tester', name: 'Tester', named: true }] });
  });

  it('reads a plain @Name of a member the same way, in any case', () => {
    expect(ask('@tester rerun it')).toEqual({ ok: true, targets: [{ kind: 'agent', ref: 'sess-tester', name: 'Tester', named: true }] });
  });

  it('is for several members when several are named, once each', () => {
    const out = ask('@Tester@ed-mbp and @infra-notes@ed-mbp and @Tester@ed-mbp again');
    expect(out).toEqual({
      ok: true,
      targets: [
        { kind: 'agent', ref: 'sess-tester', name: 'Tester', named: true },
        { kind: 'agent', ref: 'sess-notes', name: 'infra-notes', named: true },
      ],
    });
  });

  it('is for a person when name@console names one, and then for no agent', () => {
    expect(ask('@Maya@console can you check?')).toEqual({ ok: true, targets: [{ kind: 'person', ref: '2', name: 'Maya', named: true }] });
  });

  it('takes an @ of the writer as text, since a message is never for its own author', () => {
    expect(ask('@Ed@console note to self')).toEqual({ ok: true, targets: null });
  });

  it('refuses a name@machine that is not a member, in words, and names who it was', () => {
    const out = ask('@docs-sweeper@ed-mbp check the docs');
    expect(out).toMatchObject({ ok: false });
    expect((out as { error: string }).error).toBe('docs-sweeper@ed-mbp is not in this conversation, so nothing was sent. Add it from Members, or remove the @.');
  });

  it('refuses a member on another machine than the one named', () => {
    expect(ask('@Tester@other-box rerun it')).toMatchObject({ ok: false });
  });

  it('refuses a person who is not in it', () => {
    expect(ask('@Jo@console hello')).toMatchObject({ ok: false });
  });

  it('takes a plain @word that names nobody in it as text', () => {
    expect(ask('@types/node is out of date, and so is @angular/core')).toEqual({ ok: true, targets: null });
    expect(ask('thanks @everybody')).toEqual({ ok: true, targets: null });
  });

  it('is never for everyone when quotes or formatting follow the second @ (#1834)', () => {
    for (const text of ['@Tester@"box"', '**@Tester@**', '@Tester@(box)']) {
      expect(ask(`${text} rerun it`), text).toEqual({ ok: false, error: 'Tester@ is not in this conversation, so nothing was sent. Add it from Members, or remove the @.' });
    }
    const tester = { ok: true, targets: [{ kind: 'agent', ref: 'sess-tester', name: 'Tester', named: true }] };
    for (const text of ['"@Tester@ed-mbp"', '**@Tester@ed-mbp**']) expect(ask(`${text} rerun it`), text).toEqual(tester);
  });

  it('does not read an @ inside a code span or block', () => {
    expect(ask('run `@Tester@ed-mbp` and\n```\n@infra-notes@ed-mbp\n```')).toEqual({ ok: true, targets: null });
  });

  it('refuses @group and @everyone, which a Direct Message does not have', () => {
    for (const w of ['@group', '@everyone']) {
      const out = ask(`${w} hello`);
      expect(out).toMatchObject({ ok: false });
      expect((out as { error: string }).error).toBe('@group and @everyone are not available in a Direct Message, so nothing was sent. Address a member as name@location, or remove the @.');
    }
  });

  it('refuses a plain name two members share, and says how to tell them apart', () => {
    const twin: TargetMember = { kind: 'agent', ref: 'sess-twin', name: 'Tester', machine: 'box-2', agentId: 9 };
    const out = ask('@Tester run it', [ED, TESTER, twin]);
    expect(out).toMatchObject({ ok: false });
    expect((out as { error: string }).error).toBe('More than one member is called Tester, so Podium cannot tell which you mean. Address one as Tester@ed-mbp, Tester@box-2.');
  });

  it('tells two agents of one name and machine apart by #id, an agent id and nothing else', () => {
    const twin: TargetMember = { kind: 'agent', ref: 'sess-twin', name: 'Tester', machine: 'ed-mbp', agentId: 9 };
    expect(ask('@Tester@ed-mbp#9 go', [ED, TESTER, twin])).toEqual({ ok: true, targets: [{ kind: 'agent', ref: 'sess-twin', name: 'Tester', named: true }] });
    expect(ask('@Tester@ed-mbp go', [ED, TESTER, twin])).toMatchObject({ ok: false });
  });

  it('reads the address of a member whose name has a space in it, as the @ list types it, and sends to no one else', () => {
    const maya: TargetMember = { kind: 'person', ref: '2', name: 'Maya Kim', machine: null, agentId: null };
    const reply: TargetMember = { kind: 'agent', ref: 'sess-reply', name: 'HELLO reply instruction', machine: 'ed-mbp', agentId: 9 };
    const members = [ED, maya, reply, TESTER];
    expect(ask('@HELLO reply instruction@ed-mbp go', members)).toEqual({ ok: true, targets: [{ kind: 'agent', ref: 'sess-reply', name: 'HELLO reply instruction', named: true }] });
    expect(ask('@Maya Kim@console, can you check?', members)).toEqual({ ok: true, targets: [{ kind: 'person', ref: '2', name: 'Maya Kim', named: true }] });
    expect(ask('@maya kim@console. thanks and @Tester@ed-mbp too', members)).toEqual({
      ok: true,
      targets: [
        { kind: 'person', ref: '2', name: 'Maya Kim', named: true },
        { kind: 'agent', ref: 'sess-tester', name: 'Tester', named: true },
      ],
    });
  });

  it('does not name a spaced member when the machine typed only starts with the machine of the member (#1157)', () => {
    const one: TargetMember = { kind: 'agent', ref: 'sess-one', name: 'One word n1', machine: 'Lab-MacBook-Pro-14', agentId: 9 };
    const first: TargetMember = { kind: 'agent', ref: 'sess-first', name: 'One', machine: 'Lab-MacBook-Pro-14', agentId: 10 };
    const members = [ED, one, first, TESTER];
    // An address that names no one is refused (SPEC 7.1), never handed to every member, and never read as a plain @One of its first word.
    for (const text of ['@One word n1@Lab-MacBook-Pro-14-2 hi', '@One word n1@Lab-MacBook-Pro-14.local hi', '@One word n1@other-box hi']) {
      expect(ask(text, members), text).toEqual({ ok: false, error: `${text.slice(1, -3)} is not in this conversation, so nothing was sent. Add it from Members, or remove the @.` });
    }
    expect(ask('@One word n1@Lab-MacBook-Pro-14. hi', members)).toEqual({ ok: true, targets: [{ kind: 'agent', ref: 'sess-one', name: 'One word n1', named: true }] });
  });

  it('reads a mention typed right after a bare # that follows a spaced address, so the message is not for everyone (#1157)', () => {
    const maya: TargetMember = { kind: 'person', ref: '2', name: 'Maya Kim', machine: null, agentId: null };
    const fromMaya = (text: string) => resolveTargets(text, [ED, maya, TESTER, NOTES], { kind: 'person', ref: '2' });
    expect(fromMaya('@Maya Kim@console#@Tester@ed-mbp hi')).toEqual({ ok: true, targets: [{ kind: 'agent', ref: 'sess-tester', name: 'Tester', named: true }] });
    expect(fromMaya('@Maya Kim@console#@group hi')).toMatchObject({ ok: false });
  });

  it('keeps every @ it read before as a mention: it reaches the member it did, or is refused, and is never for everyone (#1157)', () => {
    const tester = { ok: true, targets: [{ kind: 'agent', ref: 'sess-tester', name: 'Tester', named: true }] };
    for (const text of ['@Tester@ed-mbp# hi', '@Tester# hi', '@Tester#7 hi', '@Tester@ed-mbp#7#4 hi', '@Tester@ed-mbp-@c hi']) expect(ask(text), text).toEqual(tester);
    for (const text of ['@Tester@ed-mbp#ab.cd hi', '@Tester@ed-mbp-2 hi', '@Tester@ed-mbp.Then go', '@group# hi']) expect(ask(text), text).toMatchObject({ ok: false });
  });

  it('does not read half of a spaced name as a member, or inside a longer word or an email', () => {
    const maya: TargetMember = { kind: 'person', ref: '2', name: 'Maya Kim', machine: null, agentId: null };
    expect(ask('mail x@Maya Kim@console please', [ED, maya])).toEqual({ ok: true, targets: null });
    expect(ask('`@Maya Kim@console` is the address', [ED, maya])).toEqual({ ok: true, targets: null });
  });

  it('finds an agent that has ended by its name, since the machine is no longer known', () => {
    const gone: TargetMember = { kind: 'agent', ref: 'sess-gone', name: 'Gone', machine: null, agentId: null };
    expect(ask('@Gone@ed-mbp hello', [ED, gone])).toEqual({ ok: true, targets: [{ kind: 'agent', ref: 'sess-gone', name: 'Gone', named: true }] });
  });

  // #1761: each mistyped address is refused in words or delivered as typed, never handed to everyone or to an agent nobody named.
  const person = (ref: string, name: string): TargetMember => ({ kind: 'person', ref, name, machine: null, agentId: null });
  const agent = (ref: string, name: string, machine: string, agentId: number): TargetMember => ({ kind: 'agent', ref, name, machine, agentId });
  const refused = (typed: string) => ({ ok: false, error: `${typed} is not in this conversation, so nothing was sent. Add it from Members, or remove the @.` });
  const to = (...members: TargetMember[]) => ({ ok: true, targets: members.map((m) => ({ kind: m.kind, ref: m.ref, name: m.name, named: true })) });

  it('refuses a writer\'s own spaced address followed directly by @, so it is not for everyone (#1761)', () => {
    const writer = person('9', 'Maya Kim');
    const out = resolveTargets('@Maya Kim@console@Tester@ed-mbp go', [ED, MAYA, writer, TESTER], writer);
    expect(out).toEqual(refused('Maya Kim@console@Tester@ed-mbp'));
  });

  it('refuses an address with no space in it run into another, so it is not for everyone (#1761)', () => {
    const writer = person('9', 'Maya');
    for (const typed of ['Maya@console@Tester@ed-mbp', 'Tester@ed-mbp@c', 'Tester@@c']) {
      expect(resolveTargets(`@${typed} go`, [ED, writer, TESTER], writer), typed).toEqual(refused(typed));
    }
  });

  it('refuses an address with no machine after the second @, so it is not for everyone (#1761)', () => {
    for (const text of ['@Tester@ go', '@Tester@', '@Tester@. Thanks', '@Tester@-- ok']) expect(ask(text), text).toEqual(refused('Tester@'));
    expect(ask('mail jo@ or jo@example.com')).toEqual({ ok: true, targets: null });
  });

  it('refuses a spaced name it does not have, with a machine or none, and does not reach the first word (#1761)', () => {
    const one = agent('sess-one', 'One', 'ed-mbp', 11);
    expect(ask('@Tester 2@ed-mbp go')).toEqual(refused('Tester 2@ed-mbp'));
    expect(ask('@One word n1@ go', [...MEMBERS, one])).toEqual(refused('One word n1@'));
    // An agent that has exited is still a member by name, and a person who is not in it is not.
    const gone: TargetMember = { kind: 'agent', ref: 'sess-gone', name: 'Tester 2', machine: null, agentId: null };
    expect(ask('@Tester 2@ed-mbp go', [ED, TESTER, gone])).toEqual(to(gone));
    expect(ask('@Maya Kim@console go')).toEqual(refused('Maya Kim@console'));
    expect(ask('@Tester mail jo@example.com')).toEqual(to(TESTER));
  });

  it('keeps both mentions where a name ending in a bracket runs into the next one (#1761)', () => {
    const fix = agent('sess-fix', 'Fix (a)', 'ed-mbp', 12);
    expect(ask('@Fix (a)@Tester@ed-mbp go', [...MEMBERS, fix])).toEqual(to(fix, TESTER));
    // The @group is read, and a Direct Message refuses it.
    expect(ask('@Fix (a)@group go', [...MEMBERS, fix])).toMatchObject({ ok: false, error: expect.stringContaining('@group and @everyone are not available') });
  });

  it('refuses a machine followed by other characters instead of reading the shorter one (#1761)', () => {
    const mac = agent('sess-mac', 'Scribe', 'mac', 13);
    for (const machine of ['macé', 'mac:2', 'mac\u20112']) expect(ask(`@Scribe@${machine} go`, [ED, mac]), machine).toEqual(refused(`Scribe@${machine}`));
  });

  it('does not move an address on a machine with a space to a shorter machine (#1761)', () => {
    const far = agent('sess-a', 'Tester 2', 'my mac', 14);
    const near = agent('sess-b', 'Tester 2', 'my', 15);
    expect(ask('@Tester 2@my mac-2 go', [ED, far, near])).toEqual(refused('Tester 2@my mac-2'));
    expect(ask('@Tester 2@my mac go', [ED, far, near])).toEqual(to(far));
  });
});
