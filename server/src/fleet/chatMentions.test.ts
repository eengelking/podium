import { describe, it, expect } from 'vitest';
import { parseMentions } from './chatMentions.js';

describe('parseMentions (#1034)', () => {
  it('reads name@location after an @, and keeps what was typed', () => {
    expect(parseMentions('@Tester@ci-runner-01 run the tests')).toEqual([{ kind: 'address', name: 'Tester', location: 'ci-runner-01', id: null, typed: 'Tester@ci-runner-01' }]);
  });

  it('drops the full stop or dash that ends a sentence', () => {
    expect(parseMentions('thanks @Tester@ci-runner-01.')[0]).toMatchObject({ location: 'ci-runner-01', typed: 'Tester@ci-runner-01' });
    expect(parseMentions('see @a.b@box-1, then')[0]).toMatchObject({ name: 'a.b', location: 'box-1' });
  });

  it('does not take an email address, or an @ inside a word, for a mention', () => {
    expect(parseMentions('mail ed@example.com or x@@y or a@b@c')).toEqual([]);
  });

  it('reads @group and @everyone, in any case', () => {
    expect(parseMentions('@group and @Everyone, hello')).toEqual([{ kind: 'group', typed: 'group' }, { kind: 'everyone', typed: 'everyone' }]);
  });

  it('reads a plain @Name as a name with no location', () => {
    expect(parseMentions('hey @Upper please')).toEqual([{ kind: 'plain', name: 'Upper', typed: 'Upper' }]);
  });

  it('reads an id after the location, to tell same-named agents apart', () => {
    expect(parseMentions('@Tester@ci-runner-01#ab12cd')[0]).toMatchObject({ kind: 'address', location: 'ci-runner-01', id: 'ab12cd', typed: 'Tester@ci-runner-01#ab12cd' });
  });

  it('lists each mention once, in the order first typed, ignoring case', () => {
    const m = parseMentions('@Tester@Box @tester@box @group @GROUP @Bob');
    expect(m.map((x) => x.typed)).toEqual(['Tester@Box', 'group', 'Bob']);
  });

  it('finds nothing in text with no @', () => {
    expect(parseMentions('no mentions here')).toEqual([]);
    expect(parseMentions('')).toEqual([]);
  });

  it('trims the full stops and dashes a sentence ends on, in linear time on a long adversarial name', () => {
    expect(parseMentions('hi @dev.')).toEqual([{ kind: 'plain', name: 'dev', typed: 'dev' }]);
    expect(parseMentions('@dev@host-- ok')).toEqual([{ kind: 'address', name: 'dev', location: 'host', id: null, typed: 'dev@host' }]);
    const t0 = Date.now();
    parseMentions('@' + '.-'.repeat(25_000) + '!');
    parseMentions('@a@' + '-.'.repeat(25_000) + '!');
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('does not end a mention early on a dash or full stop that more of a word follows (#1157)', () => {
    expect(parseMentions('@a@b-2@c and @a@b.c@d')).toEqual([]);
    expect(parseMentions('@Tester@box#ab.cd and @Tester@box#!x and @Tester@box#12#3')).toEqual([]);
    expect(parseMentions('@Tester@box#ab12-. go')[0]).toMatchObject({ kind: 'address', id: 'ab12' });
    expect(parseMentions('@Tester@ci-runner-01.local')[0]).toMatchObject({ kind: 'address', location: 'ci-runner-01.local' });
  });

  it('stays linear on a long run of dashes and full stops that an @ ends (#1157)', () => {
    const t0 = Date.now();
    parseMentions('@a@' + '-.'.repeat(25_000) + '@');
    parseMentions('@' + '-.'.repeat(25_000) + '@@');
    parseMentions('@a@b#1' + '-'.repeat(25_000) + '.@');
    parseMentions('@x y@h' + '-.'.repeat(25_000) + '@', ['x y@h']);
    parseMentions('@x y@h#1' + '-'.repeat(25_000) + '.@', ['x y@h']);
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

// #1157: a session named with a space (a title the harness set, `/podium name`, or "Tester 2" for a second agent of one name) is offered by the @ list as `@Say ready one word@mac`,
// which the word-by-word reading cannot take. The addresses the place knows are read whole first.
describe('parseMentions with the addresses a place knows (#1157)', () => {
  const KNOWN = ['Say ready one word@ed-mbp', 'Maya Kim@console', 'Tester@ci-runner-01'];

  it('reads a known address with a space in its name whole, as the @ list types it', () => {
    expect(parseMentions('@Say ready one word@ed-mbp go', KNOWN)).toEqual([{ kind: 'address', name: 'Say ready one word', location: 'ed-mbp', id: null, typed: 'Say ready one word@ed-mbp' }]);
  });

  it('keeps the letters typed, folds runs of spaces, takes an id after it and stops at the end of a sentence', () => {
    expect(parseMentions('thanks @say READY one word@ED-MBP.', KNOWN)).toEqual([{ kind: 'address', name: 'say READY one word', location: 'ED-MBP', id: null, typed: 'say READY one word@ED-MBP' }]);
    expect(parseMentions('@Say ready  one word@ed-mbp#12 go', KNOWN)[0]).toMatchObject({ name: 'Say ready  one word', id: '12', typed: 'Say ready  one word@ed-mbp#12' });
  });

  it('lists the mentions in the order typed, with the word-by-word ones, each once', () => {
    const m = parseMentions('@Tester@ci-runner-01 and @Maya Kim@console, then @say ready one word@ed-mbp and @Maya kim@console @group', KNOWN);
    expect(m.map((x) => x.typed)).toEqual(['Tester@ci-runner-01', 'Maya Kim@console', 'say ready one word@ed-mbp', 'group']);
  });

  it('does not read a known address inside a word or an email, or half of one, and reads text it does not know as before', () => {
    expect(parseMentions('mail x@Maya Kim@console please', KNOWN)).toEqual([]);
    expect(parseMentions('@Say ready one word@ed-mbpx', KNOWN)).toEqual([{ kind: 'plain', name: 'Say', typed: 'Say' }]);
    expect(parseMentions('@Say ready one word@ed-mbp go')).toEqual([{ kind: 'plain', name: 'Say', typed: 'Say' }]);
  });

  it('finds nothing in an @ whose name or location is only the stops a sentence ends on, and skips a known entry that is no address', () => {
    expect(parseMentions('@. and @dev@-- ok', ['group', '@x', 'Say ready@ed-mbp'])).toEqual([]);
  });

  // Found live: `@One word n1@Eds-MacBook-Pro-14-2`, a machine that does not exist, reached the agent on `Eds-MacBook-Pro-14`, because a `-` or `.` let the machine end early.
  it('does not read a known address whose machine the typed one only starts with, and still stops at the end of a sentence', () => {
    const known = ['One word n1@Eds-MacBook-Pro-14'];
    const address = { kind: 'address', name: 'One word n1', location: 'Eds-MacBook-Pro-14', id: null, typed: 'One word n1@Eds-MacBook-Pro-14' };
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14-2 hi', known)).toEqual([{ kind: 'plain', name: 'One', typed: 'One' }]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14.local hi', known)).toEqual([{ kind: 'plain', name: 'One', typed: 'One' }]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14--@x', known)).toEqual([{ kind: 'plain', name: 'One', typed: 'One' }]);
    expect(parseMentions('thanks @One word n1@Eds-MacBook-Pro-14. Next', known)).toEqual([address]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14...', known)).toEqual([address]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14-- ok', known)).toEqual([address]);
  });

  it('does not drop or shorten an id that more of a word follows, and still takes one at the end of a sentence', () => {
    expect(parseMentions('@Say ready one word@ed-mbp#12.x go', KNOWN)).toEqual([{ kind: 'plain', name: 'Say', typed: 'Say' }]);
    expect(parseMentions('@Say ready one word@ed-mbp#!x go', KNOWN)).toEqual([{ kind: 'plain', name: 'Say', typed: 'Say' }]);
    expect(parseMentions('@Say ready one word@ed-mbp#12. Next', KNOWN)[0]).toMatchObject({ kind: 'address', id: '12' });
  });

  it('takes the longer of two known names that start the same way', () => {
    const m = parseMentions('@Tester 2@ci-runner-01 go', ['Tester@ci-runner-01', '2@ci-runner-01', 'Tester 2@ci-runner-01']);
    expect(m).toEqual([{ kind: 'address', name: 'Tester 2', location: 'ci-runner-01', id: null, typed: 'Tester 2@ci-runner-01' }]);
  });
});
