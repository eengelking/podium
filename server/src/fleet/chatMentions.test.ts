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

  // #1157: a machine or an id that goes on after a dash or full stop is that whole machine or id, which names no one, never the shorter one it starts with.
  it('reads the whole machine and id typed, so one that goes on names no one, and drops only the stops a sentence ends on (#1157)', () => {
    const addr = (name: string, location: string, id: string | null = null) => ({ kind: 'address', name, location, id, typed: `${name}@${location}${id ? `#${id}` : ''}` });
    expect(parseMentions('@a@b-2@c and @a@b.c@d')).toEqual([addr('a', 'b-2'), addr('a', 'b.c')]);
    expect(parseMentions('@Tester@ci-runner-01.local hi')).toEqual([addr('Tester', 'ci-runner-01.local')]);
    expect(parseMentions('see @Tester@box.Then go')).toEqual([addr('Tester', 'box.Then')]);
    expect(parseMentions('@Tester@box#ab.cd hi')).toEqual([addr('Tester', 'box', 'ab.cd')]);
    expect(parseMentions('@Tester@box#12.x hi')).toEqual([addr('Tester', 'box', '12.x')]);
    expect(parseMentions('@Tester@box#ab12-. go')).toEqual([addr('Tester', 'box', 'ab12')]);
    expect(parseMentions('@Tester@box#12. Next')).toEqual([addr('Tester', 'box', '12')]);
  });

  // #1157: nothing that was a mention stops being one; it resolves as it did or names no one.
  it('keeps every mention it read before, with the machine and id it read then (#1157)', () => {
    const addr = (location: string, id: string | null = null) => ({ kind: 'address', name: 'Tester', location, id, typed: `Tester@${location}${id ? `#${id}` : ''}` });
    expect(parseMentions('@Tester@box# hi')).toEqual([addr('box')]);
    expect(parseMentions('@Tester@box#!x hi')).toEqual([addr('box')]);
    expect(parseMentions('@Tester@box#3#4 hi')).toEqual([addr('box', '3')]);
    expect(parseMentions('@Tester@box-@c hi')).toEqual([addr('box')]);
    expect(parseMentions('@Tester# hi')).toEqual([{ kind: 'plain', name: 'Tester', typed: 'Tester' }]);
    expect(parseMentions('@Tester#3 hi')).toEqual([{ kind: 'plain', name: 'Tester', typed: 'Tester' }]);
    expect(parseMentions('@group# hi')).toEqual([{ kind: 'group', typed: 'group' }]);
    expect(parseMentions('@Tester@box@c and @Tester@@c')).toEqual([]);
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
    expect(parseMentions('@Say ready one word@ed-mbp go')).toEqual([{ kind: 'plain', name: 'Say', typed: 'Say' }]);
  });

  it('finds nothing in an @ whose name or location is only the stops a sentence ends on, and skips a known entry that is no address', () => {
    expect(parseMentions('@. and @dev@-- ok', ['group', '@x', 'Say ready@ed-mbp'])).toEqual([]);
  });

  // Found live: `@One word n1@Eds-MacBook-Pro-14-2`, a machine that does not exist, reached the agent on `Eds-MacBook-Pro-14`, because a `-` or `.` let the machine end early.
  it('reads a known spaced name whole with the machine typed after it, so a machine that goes on names no one and is never read as its first word', () => {
    const known = ['One word n1@Eds-MacBook-Pro-14', 'One@Eds-MacBook-Pro-14'];
    const addr = (location: string, id: string | null = null) => ({ kind: 'address', name: 'One word n1', location, id, typed: `One word n1@${location}${id ? `#${id}` : ''}` });
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14-2 hi', known)).toEqual([addr('Eds-MacBook-Pro-14-2')]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14.local hi', known)).toEqual([addr('Eds-MacBook-Pro-14.local')]);
    expect(parseMentions('@One word n1@other-box hi', known)).toEqual([addr('other-box')]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14.Then go', known)).toEqual([addr('Eds-MacBook-Pro-14.Then')]);
    expect(parseMentions('thanks @One word n1@Eds-MacBook-Pro-14. Next', known)).toEqual([addr('Eds-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14...', known)).toEqual([addr('Eds-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14-- ok', known)).toEqual([addr('Eds-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14--@x', known)).toEqual([addr('Eds-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14#12.x go', known)).toEqual([addr('Eds-MacBook-Pro-14', '12.x')]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14#!x go', known)).toEqual([addr('Eds-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14#12. Next', known)).toEqual([addr('Eds-MacBook-Pro-14', '12')]);
    // A bare `#` is no id and stays in the text, so a mention typed right after it is still read.
    const tester = { kind: 'address', name: 'Tester', location: 'box', id: null, typed: 'Tester@box' };
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14#@Tester@box hi', known)).toEqual([addr('Eds-MacBook-Pro-14'), tester]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14#@group hi', known)).toEqual([addr('Eds-MacBook-Pro-14'), { kind: 'group', typed: 'group' }]);
    expect(parseMentions('@One word n1@Eds-MacBook-Pro-14#--@Tester@box hi', known)).toEqual([addr('Eds-MacBook-Pro-14')]);
    // With nothing after the @ it is not an address, and the word-by-word reading has it as before.
    expect(parseMentions('@One word n1@ hi', known)).toEqual([{ kind: 'plain', name: 'One', typed: 'One' }]);
  });

  it('reads a known machine that is not one run of name characters as it is, and the longer of two machines that start the same way', () => {
    const known = ['Maya Kim@my mac', 'Maya Kim@my mac 2', 'Maya Kim@my'];
    expect(parseMentions('@Maya Kim@my mac 2 hi', known)[0]).toMatchObject({ location: 'my mac 2' });
    expect(parseMentions('@maya kim@MY MAC. hi', known)[0]).toMatchObject({ location: 'MY MAC' });
    expect(parseMentions('@Maya Kim@my-2 hi', known)[0]).toMatchObject({ location: 'my-2' });
  });

  it('takes the longer of two known names that start the same way', () => {
    const m = parseMentions('@Tester 2@ci-runner-01 go', ['Tester@ci-runner-01', '2@ci-runner-01', 'Tester 2@ci-runner-01']);
    expect(m).toEqual([{ kind: 'address', name: 'Tester 2', location: 'ci-runner-01', id: null, typed: 'Tester 2@ci-runner-01' }]);
  });
});
