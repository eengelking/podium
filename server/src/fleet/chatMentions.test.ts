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
    expect(parseMentions('@a@b-2@c and @a@b.c@d')).toEqual([addr('a', 'b-2@c'), addr('a', 'b.c@d')]);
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
    // #1761: typed straight into another @, it is an address that names nobody, never no mention.
    expect(parseMentions('@Tester@box@c and @Tester@@c')).toEqual([addr('box@c'), addr('@c')]);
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
    // A spaced name the place does not know is read as typed, never as its first word (#1761).
    expect(parseMentions('@Say ready one word@ed-mbp go')).toEqual([{ kind: 'address', name: 'Say ready one word', location: 'ed-mbp', id: null, typed: 'Say ready one word@ed-mbp' }]);
  });

  it('finds nothing in an @ whose name or location is only the stops a sentence ends on, and skips a known entry that is no address', () => {
    // An address with no machine is still an address, which names nobody (#1761).
    expect(parseMentions('@. and @dev@-- ok', ['group', '@x', 'Say ready@ed-mbp'])).toEqual([{ kind: 'address', name: 'dev', location: '', id: null, typed: 'dev@' }]);
  });

  // Found live: `@One word n1@Lab-MacBook-Pro-14-2`, a machine that does not exist, reached the agent on `Lab-MacBook-Pro-14`, because a `-` or `.` let the machine end early.
  it('reads a known spaced name whole with the machine typed after it, so a machine that goes on names no one and is never read as its first word', () => {
    const known = ['One word n1@Lab-MacBook-Pro-14', 'One@Lab-MacBook-Pro-14'];
    const addr = (location: string, id: string | null = null) => ({ kind: 'address', name: 'One word n1', location, id, typed: `One word n1@${location}${id ? `#${id}` : ''}` });
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14-2 hi', known)).toEqual([addr('Lab-MacBook-Pro-14-2')]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14.local hi', known)).toEqual([addr('Lab-MacBook-Pro-14.local')]);
    expect(parseMentions('@One word n1@other-box hi', known)).toEqual([addr('other-box')]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14.Then go', known)).toEqual([addr('Lab-MacBook-Pro-14.Then')]);
    expect(parseMentions('thanks @One word n1@Lab-MacBook-Pro-14. Next', known)).toEqual([addr('Lab-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14...', known)).toEqual([addr('Lab-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14-- ok', known)).toEqual([addr('Lab-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14--@x', known)).toEqual([addr('Lab-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14#12.x go', known)).toEqual([addr('Lab-MacBook-Pro-14', '12.x')]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14#!x go', known)).toEqual([addr('Lab-MacBook-Pro-14')]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14#12. Next', known)).toEqual([addr('Lab-MacBook-Pro-14', '12')]);
    // A bare `#` is no id and stays in the text, so a mention typed right after it is still read.
    const tester = { kind: 'address', name: 'Tester', location: 'box', id: null, typed: 'Tester@box' };
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14#@Tester@box hi', known)).toEqual([addr('Lab-MacBook-Pro-14'), tester]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14#@group hi', known)).toEqual([addr('Lab-MacBook-Pro-14'), { kind: 'group', typed: 'group' }]);
    expect(parseMentions('@One word n1@Lab-MacBook-Pro-14#--@Tester@box hi', known)).toEqual([addr('Lab-MacBook-Pro-14')]);
    // With nothing after the @ it is an address with no machine, which names no one, never the agent called `One` (#1761).
    expect(parseMentions('@One word n1@ hi', known)).toEqual([addr('')]);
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

// #1761: mistyped addresses that still reached an agent nobody named. Each is read as typed, so it names nobody, or both mentions are read.
describe('parseMentions on a mistyped address (#1761)', () => {
  const KNOWN = ['Maya Kim@console', 'Maya@console', 'Tester@box', 'Say ready@mac', 'Fix (a)@box'];
  const addr = (name: string, location: string, id: string | null = null) => ({ kind: 'address', name, location, id, typed: `${name}@${location}${id ? `#${id}` : ''}` });
  const plain = (name: string) => ({ kind: 'plain', name, typed: name });
  const tester = addr('Tester', 'box');

  it('reads a spaced address followed directly by @ as one address that names nobody', () => {
    expect(parseMentions('@Maya Kim@console@Tester@box go', KNOWN)).toEqual([addr('Maya Kim', 'console@Tester@box')]);
    expect(parseMentions('@Maya Kim@console@group go', KNOWN)).toEqual([addr('Maya Kim', 'console@group')]);
    expect(parseMentions('@Maya Kim@console#3@x', KNOWN)).toEqual([addr('Maya Kim', 'console#3@x')]);
    expect(parseMentions('@Maya Kim@console@', KNOWN)).toEqual([addr('Maya Kim', 'console@')]);
  });

  // With no space in the name either, so a Direct Message never takes it for no mention and goes to every member.
  it('reads an address typed straight into another @ as one address that names nobody', () => {
    expect(parseMentions('@Maya@console@Tester@box go', KNOWN)).toEqual([addr('Maya', 'console@Tester@box')]);
    expect(parseMentions('@Tester@box@c', KNOWN)).toEqual([addr('Tester', 'box@c')]);
    expect(parseMentions('@Tester@box@c')).toEqual([addr('Tester', 'box@c')]);
    expect(parseMentions('@Maya@console@group go', KNOWN)).toEqual([addr('Maya', 'console@group')]);
    expect(parseMentions('@Maya@console#3@x', KNOWN)).toEqual([addr('Maya', 'console#3@x')]);
    expect(parseMentions('@Maya@console@', KNOWN)).toEqual([addr('Maya', 'console@')]);
    // A machine with a hyphen or a full stop is not cut short there, which delivered it to that machine and dropped the rest.
    expect(parseMentions('@Tester@ci-runner-01@Maya@console go')).toEqual([addr('Tester', 'ci-runner-01@Maya@console')]);
    // What is run into it is part of it, not a mention of its own; what follows a space is.
    expect(parseMentions('@Tester@box@(@group) @Tester@box', KNOWN)).toEqual([addr('Tester', 'box@(@group)'), tester]);
    // Stops between the machine and the @ end the address, and a bare # is left in the text, as before.
    expect(parseMentions('@Tester@box-@c @Tester@box#@group', KNOWN)).toEqual([tester, { kind: 'group', typed: 'group' }]);
    expect(parseMentions('mail ed@example.com or a@b@c, @@ -1 +1 @@', KNOWN)).toEqual([]);
  });

  it('reads an address with no machine after the second @ as one that names nobody', () => {
    for (const text of ['@Tester@', '@Tester@ go', '@Tester@, then', '@Tester@. Next', '@Tester@-- ok', 'ask (@Tester@) now', '@Tester@\nthanks', '@Tester@? yes']) {
      expect(parseMentions(text, KNOWN), text).toEqual([addr('Tester', '')]);
    }
    expect(parseMentions('@group@ hi')).toEqual([addr('group', '')]);
    // Stops and then another @ are run into it, the same as a machine is.
    expect(parseMentions('@Tester@-@box go')).toEqual([addr('Tester', '-@box')]);
    expect(parseMentions('mail ed@ or ed@example.com, x@@ y, @@ -1 +1 @@ and @ alone', KNOWN)).toEqual([]);
  });

  it('reads a spaced name the place does not have as typed, not as its first word', () => {
    expect(parseMentions('@Tester 2@box go', KNOWN)).toEqual([addr('Tester 2', 'box')]);
    expect(parseMentions('@Tester 2@BOX-9#4 go', KNOWN)).toEqual([addr('Tester 2', 'BOX-9', '4')]);
    expect(parseMentions('@Tester 2 (old)@other-box go', KNOWN)).toEqual([addr('Tester 2 (old)', 'other-box')]);
    expect(parseMentions('@One word n1@ hi', KNOWN)).toEqual([addr('One word n1', '')]);
    expect(parseMentions('@One word n1@', KNOWN)).toEqual([addr('One word n1', '')]);
    // A known name with no machine typed is refused the same way.
    expect(parseMentions('@Say ready@, then', KNOWN)).toEqual([addr('Say ready', '')]);
    expect(parseMentions('@Say ready@.', ['Say ready@mac'])).toEqual([addr('Say ready', '')]);
  });

  // `group` and `everyone` are addresses of their own, so what follows one is prose, however much it looks like a place.
  it('keeps @group and @everyone where the message after them has an @ in it', () => {
    for (const rest of ['restart it as deploy@web-01', 'ssh into root@build-box and look', 'see ed@box', 'compare the a@ and b']) {
      expect(parseMentions(`@everyone ${rest}`, KNOWN), rest).toEqual([{ kind: 'everyone', typed: 'everyone' }]);
      expect(parseMentions(`@Group ${rest}`, KNOWN), rest).toEqual([{ kind: 'group', typed: 'group' }]);
    }
  });

  it('does not take prose with an email address, a version or a package after a mention for a spaced name', () => {
    const first = [plain('Tester')];
    for (const text of ['@Tester mail ed@example.com', '@Tester pin react@18', '@Tester use lodash@latest', '@Tester, ask ed@box', '@Tester done. ask ed@box', '@Tester use the @ sign', '@Tester and\nmaya@box']) {
      expect(parseMentions(text, KNOWN), text).toEqual(first);
    }
    expect(parseMentions('@Tester cc:@ci-bot@box', KNOWN)).toEqual([plain('Tester'), addr('ci-bot', 'box')]);
    expect(parseMentions(`@Tester ${'long '.repeat(20)}ed@box`, KNOWN)).toEqual(first);
  });

  it('keeps both mentions where a name ending in a bracket runs into the next one', () => {
    expect(parseMentions('@Fix (a)@Tester@box go', KNOWN)).toEqual([plain('Fix (a)'), tester]);
    expect(parseMentions('@Fix (a)@group go', KNOWN)).toEqual([plain('Fix (a)'), { kind: 'group', typed: 'group' }]);
    expect(parseMentions('@Fix (a)@everyone', KNOWN)).toEqual([plain('Fix (a)'), { kind: 'everyone', typed: 'everyone' }]);
    expect(parseMentions('@Fix (a)@box go', KNOWN)).toEqual([addr('Fix (a)', 'box')]);
  });

  it('never reads a machine followed by other characters as the shorter machine', () => {
    const NB = '\u2011';
    for (const machine of ['macé', 'mac:2', `mac${NB}2`, 'mac\u00ad2', 'mac/2', 'mac２']) {
      expect(parseMentions(`@Tester@${machine} go`, KNOWN), machine).toEqual([addr('Tester', machine)]);
      expect(parseMentions(`@Say ready@${machine} go`, KNOWN), machine).toEqual([addr('Say ready', machine)]);
    }
    expect(parseMentions('@Tester@mac#12é', KNOWN)).toEqual([addr('Tester', 'mac', '12é')]);
    // Punctuation that ends or follows a word is still no part of the machine.
    for (const after of [':', ': go', ',then', ')', "'s", '—then', '–then', '!', '?', '…', '"']) {
      expect(parseMentions(`@Say ready@mac${after}`, KNOWN), after).toEqual([addr('Say ready', 'mac')]);
    }
  });

  it('never moves a machine with a space that goes on to a shorter machine', () => {
    const known = ['Tester 2@my mac', 'Tester 2@my'];
    expect(parseMentions('@Tester 2@my mac-2 go', known)).toEqual([addr('Tester 2', 'my mac-2')]);
    expect(parseMentions('@Tester 2@my macé go', known)).toEqual([addr('Tester 2', 'my macé')]);
    expect(parseMentions('@Tester 3@my mac-2 go', known)).toEqual([addr('Tester 3', 'my mac-2')]);
    expect(parseMentions('@Tester@my mac go', ['Tester@my mac'])).toEqual([addr('Tester', 'my mac')]);
    expect(parseMentions('@Tester 2@my mac. Then', known)).toEqual([addr('Tester 2', 'my mac')]);
  });

  it('grows in step with the number of mentions of one name (#1761)', () => {
    const timed = (n: number): number => {
      const text = '@x y@h '.repeat(n);
      let best = Infinity;
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        parseMentions(text, ['x y@h']);
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };
    timed(500);
    // 20 times the mentions (160,000 characters): about 20 times the time when linear, several hundred when each one rebuilds the text.
    expect(timed(20_000)).toBeLessThan(Math.max(timed(1000), 0.3) * 100);
  });

  it('stays linear on the text the unknown spaced-name reading scans (#1761)', () => {
    const t0 = Date.now();
    parseMentions('@a ' + 'b. '.repeat(20_000) + '@', ['x y@h']);
    parseMentions('@a ' + ' '.repeat(50_000) + 'b', ['x y@h']);
    parseMentions('@a b@'.repeat(10_000), ['x y@h']);
    parseMentions(' @a b@'.repeat(10_000), ['x y@h']);
    parseMentions('@a@' + 'é:'.repeat(25_000) + ':', ['x y@h']);
    parseMentions('@a@b@' + '(@a@'.repeat(20_000));
    parseMentions('@a@(@'.repeat(20_000));
    parseMentions('@a@b' + '-.'.repeat(25_000) + '@c');
    parseMentions('@a@' + '-.'.repeat(25_000) + '!x');
    parseMentions('@a@-.(@'.repeat(10_000));
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

// #1834: `@Name@` followed by quotes or formatting read as no mention, so a Direct Message went to everyone.
describe('parseMentions on quotes or formatting after the second @ (#1834)', () => {
  const KNOWN = ['Maya Kim@console', 'Tester@box', 'Say ready@mac'];
  const addr = (name: string, location: string) => ({ kind: 'address', name, location, id: null, typed: `${name}@${location}` });

  it('reads it as an address that names nobody', () => {
    for (const text of ['@Tester@"box"', '**@Tester@**', '@Tester@(box)', "@Tester@'box'", '@Tester@“box”', '@Tester@**box**', '@Tester@[box]', '@Tester@<box>', '@Tester@~~box~~', '@Tester@`box`', '@Tester@#1', '@Tester@/x', '"@Tester@"', '*@Tester@*']) {
      expect(parseMentions(`${text} go`, KNOWN), text).toEqual([addr('Tester', '')]);
    }
    expect(parseMentions('@group@"x"')).toEqual([addr('group', '')]);
    // A mention after a bracket is still its own.
    expect(parseMentions('@Tester@(@group)')).toEqual([addr('Tester', ''), { kind: 'group', typed: 'group' }]);
  });

  it('reads a known spaced name the same way, never as its first word', () => {
    for (const [name, after] of [['Say ready', '"mac"'], ['Say ready', '**'], ['Say ready', '(mac)'], ['Say ready', '-@mac'], ['Maya Kim', '"console"']] as const) {
      expect(parseMentions(`@${name}@${after} go`, KNOWN), after).toEqual([addr(name, '')]);
    }
  });

  it('reads an unknown spaced name as naming nobody where a place, or nothing, is wrapped', () => {
    for (const after of ['"box"', '**', '(box)', '**box**', '"ci-9"', '“', "')"]) {
      expect(parseMentions(`@Tester 2@${after} go`, KNOWN), after).toEqual([addr('Tester 2', '')]);
    }
  });

  it('still takes prose as prose', () => {
    const plain = [{ kind: 'plain', name: 'Tester', typed: 'Tester' }];
    for (const text of ['@Tester 2@"nowhere"', '@Tester pin react@^18', '@Tester use pkg@{upstream}', '@Tester mail ed@"the box"']) {
      expect(parseMentions(text, KNOWN), text).toEqual(plain);
    }
    expect(parseMentions('mail ed@example.com, "ed"@ and @@ -1 +1 @@', KNOWN)).toEqual([]);
  });

  it('still reads a whole address inside quotes or bold', () => {
    for (const text of ['"@Tester@box"', '**@Tester@box**', '(@Tester@box)', "'@Tester@box'"]) {
      expect(parseMentions(text, KNOWN), text).toEqual([addr('Tester', 'box')]);
    }
    expect(parseMentions('**@Say ready@mac**', KNOWN)).toEqual([addr('Say ready', 'mac')]);
  });
});
