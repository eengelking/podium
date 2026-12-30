import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../core/transport.ts';
import type { NoticeEvent } from './bridge.ts';
import { AdminBoard, ToastKeeper, dedupe, deliver, messagingLine, messagingOffReason, noticeOf, podiumText, StatusRelay, StatusWatcher, statusChange, toastOf, throughKeeper } from './notice.ts';
import { optionsOf } from './options.ts';
import { Reporter } from './reporter.ts';
import type { BusEvent } from './state.ts';

let n = 0;
const ev = (type: string, data: Record<string, unknown>, created: number): BusEvent => ({ id: `n${++n}`, created, type, data, location: { directory: '/work/project' } });

function reporter(reply: { status: number; text: string }, log: (l: string) => void = () => undefined) {
  const fetch: FetchLike = async () => ({ status: reply.status, ok: reply.status >= 200 && reply.status < 300, text: reply.text });
  return new Reporter({ fetch, now: () => 5000, runIn: () => async () => ({ exitCode: 1, stdout: '' }), log }, { ...optionsOf({}, null, {}), serverUrl: 'http://podium.test:4317/', idleMs: 600_000 });
}

const sign = { signIn: { configPath: null }, signedIn: true, context: null };

describe('dedupe: a warning is said once (#969)', () => {
  it('passes a line on the first time and drops the same line after', () => {
    const said: string[] = [];
    const log = dedupe((l) => said.push(l));
    log('a');
    log('b');
    log('a');
    log('b');
    log('c');
    expect(said).toEqual(['a', 'b', 'c']);
  });

  it('forgets the oldest lines past its bound, so it cannot grow without end', () => {
    const said: string[] = [];
    const log = dedupe((l) => said.push(l), 2);
    log('a');
    log('b');
    log('c');
    log('a');
    expect(said).toEqual(['a', 'b', 'c', 'a']);
  });
});

describe('the transport notices reach the log (#969, #850)', () => {
  it('a v2-too-old refusal, a token refusal and an owner conflict are each said once through the logger', async () => {
    for (const [status, text, expected] of [
      [400, '{"path":"$.v"}', /report version 1/],
      [401, '{"error":"nope"}', /refused/],
      [409, '{"error":"owned"}', /belongs to someone else/],
    ] as const) {
      const said: string[] = [];
      const r = reporter({ status, text }, dedupe((l) => said.push(l)));
      r.handle(ev('session.created', { sessionID: `ses_${status}` }, 1000));
      await r.tick();
      expect(said.join('\n')).toMatch(expected);
    }
  });
});

describe('podiumText: what /podium shows (#969)', () => {
  it('names the console, the home folder, the connection, the counts and the last error', async () => {
    const r = reporter({ status: 200, text: '{"ok":true,"liveSessions":2,"serverVersion":"1.5.0"}' });
    r.handle(ev('session.created', { sessionID: 'ses_a' }, 1000));
    await r.tick();
    const text = podiumText(r.summary(), { serverUrl: r.opts.serverUrl, home: '/home/dana', tls: null, version: r.opts.version, ...sign });
    expect(text).toContain('Podium fleet console: http://podium.test:4317/#/');
    expect(text).toContain('Home folder: /home/dana');
    expect(text).toContain('Connection: online (2 live sessions)');
    expect(text).toContain('Reports sent: 1, failed: 0, rejected: 0; events queued: 0');
    expect(text).toContain('Last error: none');
    expect(text).toContain(`reporter ${r.opts.version}`);
    expect(text).toContain('server 1.5.0');
    expect(text).not.toContain('TLS:');
  });

  it('says a connection is offline, not tried, or refused, and prints the notice and the last error', async () => {
    const down = new Reporter({ fetch: async () => { throw new Error('connect ECONNREFUSED'); }, now: () => 5000, runIn: () => async () => ({ exitCode: 1, stdout: '' }), log: () => undefined }, optionsOf({}, null, {}, null));
    expect(podiumText(down.summary(), { serverUrl: 'http://x', home: '/h', tls: null, version: '1', ...sign })).toContain('Connection: not tried yet');
    down.handle(ev('session.created', { sessionID: 'ses_b' }, 1000));
    await down.tick();
    const t = podiumText(down.summary(), { serverUrl: 'http://x', home: '/h', tls: 'connected over HTTPS', version: '1', ...sign });
    expect(t).toContain('Connection: offline, retrying');
    expect(t).toContain('Last error: connect ECONNREFUSED');
    expect(t).toContain('TLS: connected over HTTPS');
    const old = reporter({ status: 400, text: '{"path":"$.v"}' });
    old.handle(ev('session.created', { sessionID: 'ses_c' }, 1000));
    await old.tick();
    expect(podiumText(old.summary(), { serverUrl: 'http://x', home: '/h', tls: null, version: '1', ...sign })).toContain('report version 1');
  });

  it('counts dropped events when there are some', () => {
    const base = reporter({ status: 200, text: '{}' }).summary();
    expect(podiumText({ ...base, dropped: 3 }, { serverUrl: 'http://x', home: '/h', tls: null, version: '1', ...sign })).toContain(', dropped: 3');
  });
});

describe('podiumText: the console address (#969)', () => {
  it('drops every slash at the end of the address, and only those', () => {
    const facts = (serverUrl: string) => ({ serverUrl, home: '/h', tls: null, version: '1', ...sign });
    const summary = { online: null, liveSessions: null, serverVersion: null, serverBuild: null, serverNightly: null, notices: [], sent: 0, failed: 0, rejected: 0, queued: 0, dropped: 0, lastError: null, sessions: 0, messaging: { option: false, canPrompt: false, reported: false, serverSays: false } };
    expect(podiumText(summary, facts('http://x///'))).toContain('Podium fleet console: http://x/#/');
    expect(podiumText(summary, facts('http://x/a/b'))).toContain('Podium fleet console: http://x/a/b/#/');
    expect(podiumText(summary, facts('///'))).toContain('Podium fleet console: /#/');
  });
});

describe('statusChange and noticeOf: the toast (#969)', () => {
  it('is quiet until there is a status, and again when only the live count changed', () => {
    expect(statusChange(null, null)).toBeNull();
    expect(statusChange(null, 'podium v1 ○ connecting')).toBeNull();
    expect(statusChange(null, 'podium v1 ● 1 live')).toBe('podium v1 ● 1 live');
    expect(statusChange('podium v1 ● 1 live', 'podium v1 ● 3 live')).toBeNull();
    expect(statusChange('podium v1 ● 1 live', 'podium v1 ○ offline')).toBe('podium v1 ○ offline');
  });

  it('compares two texts that differ only in the digits before the first " live", and keeps any other text as it is', () => {
    expect(statusChange('podium v1 ● 12 live', 'podium v1 ● 345 live')).toBeNull();
    expect(statusChange('live ● 1 live', 'live ● 2 live')).toBeNull();
    expect(statusChange('a live ● x', 'a live ● y')).toBe('a live ● y');
    expect(statusChange('2 live', '3 live')).toBeNull();
  });

  it('shows a problem as a warning and a good state as information', () => {
    expect(noticeOf('podium v1 ○ certificate refused')).toEqual({ title: 'Podium', message: 'podium v1 ○ certificate refused', variant: 'warning' });
    expect(noticeOf('podium v1 ● 1 live')).toEqual({ title: 'Podium', message: 'podium v1 ● 1 live', variant: 'info' });
  });
});

describe('StatusWatcher and deliver (#969)', () => {
  it('hands over a notice once per change of status', () => {
    const w = new StatusWatcher();
    expect(w.poll(null)).toBeNull();
    expect(w.poll('podium v1 ○ connecting')).toBeNull();
    expect(w.poll('podium v1 ● 1 live')).toMatchObject({ variant: 'info' });
    expect(w.poll('podium v1 ● 2 live')).toBeNull();
    expect(w.poll('podium v1 ○ offline')).toMatchObject({ variant: 'warning', message: 'podium v1 ○ offline' });
    expect(w.poll('podium v1 ○ offline')).toBeNull();
  });

  it('sends a notice to the TUI part when one is attached, and to the fallback when there is none or the send fails', async () => {
    const n = noticeOf('podium v1 ● 1 live');
    const got: unknown[] = [];
    const lines: string[] = [];
    await deliver(n, async (x) => { got.push(x); }, (l) => lines.push(l));
    expect(got).toEqual([n]);
    expect(lines).toEqual([]);
    await deliver(n, undefined, (l) => lines.push(l));
    await deliver(n, async () => { throw new Error('gone'); }, (l) => lines.push(l));
    expect(lines).toEqual(['podium v1 ● 1 live', 'podium v1 ● 1 live']);
  });
});

describe('podiumText: sign-in, messaging, context and the commands (#987)', () => {
  const on = { option: true, canPrompt: true, reported: true, serverSays: true };

  it('says how the reporter signs in and the commands it takes, and never a token', () => {
    const base = reporter({ status: 200, text: '{}' }).summary();
    const t = podiumText(base, { serverUrl: 'http://x', home: '/h', tls: null, version: '1', signIn: { configPath: '/h/.podium/a.pem' }, signedIn: true, context: null });
    expect(t).toContain('Sign-in: reporter config file /h/.podium/a.pem (mTLS)');
    expect(t).toContain('Name this session: /podium name <text>. Contexts (which Podium server): /podium context');
    expect(t).not.toContain('Context:');
    expect(podiumText(base, { serverUrl: 'http://x', home: '/h', tls: null, version: '1', signIn: { configPath: null }, signedIn: false, context: null })).toContain('Sign-in: none');
  });
  it('says the label on the Versions line, the server\'s too, and the number alone for a release (#1394)', () => {
    const base = reporter({ status: 200, text: '{}' }).summary();
    const facts = { serverUrl: 'http://x', home: '/h', tls: null, version: '1.4.0', ...sign };
    expect(podiumText(base, { ...facts, build: 'a1b2c3d4-dirty' })).toContain('Versions: reporter 1.4.0-dev+a1b2c3d4.dirty');
    expect(podiumText(base, { ...facts, build: 'a1b2c3d4', nightly: '20261201' })).toContain('Versions: reporter 1.4.0-nightly.20261201+a1b2c3d4');
    expect(podiumText(base, { ...facts, build: null })).toContain('Versions: reporter 1.4.0');
    expect(podiumText(base, facts)).not.toContain('Dev:');
    const server = { ...base, serverVersion: '1.4.1', serverBuild: '9f8e7d6c', serverNightly: '20261130' };
    expect(podiumText(server, { ...facts, build: 'a1b2c3d4' })).toContain('Versions: reporter 1.4.0-dev+a1b2c3d4, server 1.4.1-nightly.20261130+9f8e7d6c');
  });
  it('names the context that chose the reporter config file', () => {
    const base = reporter({ status: 200, text: '{}' }).summary();
    const t = podiumText(base, { serverUrl: 'https://p.test:4318/', home: '/h', tls: null, version: '1', ...sign, context: 'work' });
    expect(t).toContain('Context: work (https://p.test:4318). Switch it for the next session with /podium context use <name>.');
  });
  it('says there is no server address, and leaves it out of the context line, when no config file was found (#930)', () => {
    const base = reporter({ status: 200, text: '{}' }).summary();
    const t = podiumText(base, { serverUrl: '', home: '/h', tls: null, version: '1', ...sign, context: 'work' });
    expect(t).toContain('Podium fleet console: no server address, because there is no reporter config file');
    expect(t).toContain('Context: work. Switch it for the next session');
    expect(t).not.toContain('()');
  });
  it('gives the reason messaging is off, the first that holds, and says on when nothing stops it', () => {
    expect(messagingOffReason({ ...on, option: false }, true)).toContain('PODIUM_PEERS is off');
    expect(messagingOffReason({ ...on, canPrompt: false }, true)).toContain('cannot submit a prompt');
    expect(messagingOffReason(on, false)).toContain('no reporter config file');
    expect(messagingOffReason({ ...on, reported: false }, true)).toContain('no session has reported yet');
    expect(messagingOffReason({ ...on, serverSays: false }, true)).toMatch(/messaging flag is off \(Admin > Settings\)\.?$/);
    expect(messagingOffReason(on, true)).toBeNull();
    expect(messagingLine(on, true)).toBe('Messaging: on. PODIUM_PEERS: on; Podium says: takes part');
    expect(messagingLine({ ...on, serverSays: false }, true)).toContain('Podium says: does not take part');
    expect(messagingLine({ ...on, reported: false }, true)).toContain('off, because no session has reported yet: send it a prompt. PODIUM_PEERS: on; Podium says: nothing yet');
    expect(messagingLine({ ...on, option: false }, true)).toContain('PODIUM_PEERS: off');
  });
  it('reads the messaging facts from the reporter', async () => {
    const r = reporter({ status: 200, text: '{"peers":true}' });
    expect(r.summary().messaging).toEqual({ option: false, canPrompt: false, reported: false, serverSays: false });
    r.handle(ev('session.created', { sessionID: 'ses_m' }, 1000));
    await r.tick();
    expect(r.summary().messaging).toMatchObject({ reported: true, serverSays: true });
  });
});

describe('StatusRelay: the footer status is sent on change and on attach (#999)', () => {
  it('sends a text once, and nothing again while it is the same', () => {
    const sent: string[] = [];
    const relay = new StatusRelay(async (s) => void sent.push(s.text));
    relay.push('online');
    relay.push('online');
    relay.push('online');
    expect(sent).toEqual(['online']);
  });

  it('sends an empty text when the status goes away, so the footer clears', () => {
    const sent: string[] = [];
    const relay = new StatusRelay(async (s) => void sent.push(s.text));
    relay.push('online');
    relay.push(null);
    relay.push(null);
    expect(sent).toEqual(['online', '']);
  });

  it('sends nothing for a status that was never there', () => {
    const sent: string[] = [];
    new StatusRelay(async (s) => void sent.push(s.text)).push(null);
    expect(sent).toEqual([]);
  });

  it('hands the current text to a TUI part that attaches late, and only when there is one', () => {
    const sent: string[] = [];
    const relay = new StatusRelay(async (s) => void sent.push(s.text));
    relay.attached();
    expect(sent).toEqual([]);
    relay.push('online');
    relay.attached();
    expect(sent).toEqual(['online', 'online']);
  });

  it('is not sent when there is nowhere to send it, and is sent once a sender exists', () => {
    const sent: string[] = [];
    const relay = new StatusRelay();
    relay.push('online');
    relay.send = async (s) => void sent.push(s.text);
    relay.attached();
    expect(sent).toEqual(['online']);
  });

  it('survives a failing send', async () => {
    const relay = new StatusRelay(async () => Promise.reject(new Error('gone')));
    expect(() => relay.push('online')).not.toThrow();
  });
});

describe('the Admin callout is never lost to another toast, because the host shows one toast at a time (#1051, found in a live run)', () => {
  function keeper() {
    const t = { now: 0 };
    const shown: { message: string; duration?: number }[] = [];
    const timers: { at: number; fn: () => void }[] = [];
    const k = new ToastKeeper((n) => void shown.push({ message: n.message, ...(n.duration === undefined ? {} : { duration: n.duration }) }), () => t.now, (ms, fn) => void timers.push({ at: t.now + ms, fn }));
    /** Moves the clock and runs the timers that fell due. */
    const advance = (ms: number) => {
      t.now += ms;
      for (const x of timers.filter((y) => y.at <= t.now)) { timers.splice(timers.indexOf(x), 1); x.fn(); }
    };
    return { k, shown, advance };
  }
  const admin = (message = 'Podium: Admin (an Admin) is reading your Podium group.'): NoticeEvent => ({ message, title: 'Podium', variant: 'info', duration: 60_000, id: 'rd-1', admin: true });

  it('shows the Admin toast again after a status toast that came 14 ms behind it displaced it, for the time it has left', () => {
    const { k, shown, advance } = keeper();
    k.offer(admin());
    advance(14);
    k.offer({ message: 'podium v1 | dev ● 1 live', variant: 'info' });
    expect(shown.map((s) => s.message)).toEqual(['Podium: Admin (an Admin) is reading your Podium group.', 'podium v1 | dev ● 1 live']);
    advance(6000);
    expect(shown).toHaveLength(3);
    expect(shown[2]).toEqual({ message: 'Podium: Admin (an Admin) is reading your Podium group.', duration: 60_000 - 6014 });
  });

  it('shows nothing again once the Admin toast has run its time, or when no Admin toast is up', () => {
    const { k, shown, advance } = keeper();
    k.offer({ message: 'plain', variant: 'info' });
    advance(10_000);
    expect(shown).toHaveLength(1);
    k.offer(admin());
    advance(61_000);
    k.offer({ message: 'later', variant: 'info' });
    advance(10_000);
    expect(shown.map((s) => s.message)).toEqual(['plain', 'Podium: Admin (an Admin) is reading your Podium group.', 'later']);
  });

  it('shows it again only after the last of several toasts, not between them', () => {
    const { k, shown, advance } = keeper();
    k.offer(admin());
    k.offer({ message: 'one', variant: 'info' });
    advance(2000);
    k.offer({ message: 'two', variant: 'info' });
    advance(4000);
    expect(shown.map((s) => s.message)).toEqual([admin().message, 'one', 'two']);
    advance(2000);
    expect(shown.map((s) => s.message)).toEqual([admin().message, 'one', 'two', admin().message]);
  });

  it('never brings back the "is reading" toast an ended read replaced (#1460)', () => {
    const { k, shown, advance } = keeper();
    k.offer(admin('is reading'));
    advance(20_000);
    k.offer({ ...admin('read'), id: 'rd-1-end', replaces: 'rd-1', duration: 1000 });
    advance(2000);
    k.offer({ message: 'status', variant: 'info' });
    advance(6000);
    expect(shown.map((s) => s.message)).toEqual(['is reading', 'read', 'status']);
  });

  it('a second Admin toast replaces the first as the one shown again', () => {
    const { k, shown, advance } = keeper();
    k.offer(admin('first'));
    k.offer({ ...admin('second'), id: 'rd-2' });
    k.offer({ message: 'status', variant: 'info' });
    advance(6000);
    expect(shown.map((s) => s.message)).toEqual(['first', 'second', 'status', 'second']);
  });
});

describe('a request toast that another toast replaced is brought back, as it is the only place its words are (#1761)', () => {
  function keeper() {
    const t = { now: 0 };
    const shown: { message: string; duration?: number }[] = [];
    const timers: { at: number; fn: () => void }[] = [];
    const k = new ToastKeeper((n) => void shown.push({ message: n.message, ...(n.duration === undefined ? {} : { duration: n.duration }) }), () => t.now, (ms, fn) => void timers.push({ at: t.now + ms, fn }));
    /** Moves the clock, running each timer at the time it falls due. */
    const advance = (ms: number) => {
      const end = t.now + ms;
      for (;;) {
        const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers.splice(timers.indexOf(next), 1);
        t.now = next.at;
        next.fn();
      }
      t.now = end;
    };
    return { k, shown, advance, messages: () => shown.map((s) => s.message) };
  }
  const A = { id: 'prq_a', text: 'Podium: A message for you waits. Answer with /podium deliver aaaa.' };
  const B = { id: 'prq_b', text: 'build-pi asks to send to mac. Answer with /podium allow bbbb.' };
  // The durations the reporter sends: a request's toast 30 s (REQUEST_TOAST_MS), an Admin callout 60 s (ADMIN_NOTICE_TOAST_MS).
  const request = (...parts: { id: string; text: string }[]): NoticeEvent => ({ message: joined(parts), title: 'Podium', variant: 'info', duration: 30_000, requests: parts });
  const joined = (parts: { text: string }[]) => (parts.length === 1 ? parts[0]!.text : `Podium: ${parts.map((p) => p.text.replace('Podium: ', '')).join(' ').replace('build-pi', 'Build-pi')}`);
  const admin: NoticeEvent = { message: 'Podium: an Admin is reading.', title: 'Podium', variant: 'info', duration: 60_000, id: 'rd-1', admin: true };
  const status: NoticeEvent = { message: 'status', variant: 'info' };

  it('after a later toast has had its time, for the time the request had left', () => {
    const { k, shown, advance } = keeper();
    k.offer(request(A));
    advance(14);
    k.offer(status);
    advance(5300);
    expect(shown.map((s) => s.message)).toEqual([A.text, 'status', A.text]);
    expect(shown[2]!.duration).toBe(30_000 - 14);
    advance(120_000);
    expect(shown).toHaveLength(3);
  });

  it('after a later request toast too, and each is shown to its end', () => {
    const { k, advance, messages } = keeper();
    k.offer(request(A));
    advance(1000);
    k.offer(request(B));
    advance(120_000);
    expect(messages()).toEqual([A.text, B.text, A.text]);
  });

  it('not one that had its time without being replaced', () => {
    const { k, advance, messages } = keeper();
    k.offer(request(A));
    advance(31_000);
    k.offer(status);
    advance(120_000);
    expect(messages()).toEqual([A.text, 'status']);
  });

  it('not one that was answered or closed, and the other one of its toast still is', () => {
    const one = keeper();
    one.k.offer(request(A));
    one.advance(8000);
    one.k.offer({ message: '', closed: ['prq_a'] });
    one.k.offer({ message: 'Podium: delivered aaaa.', variant: 'info' });
    one.advance(120_000);
    expect(one.messages()).toEqual([A.text, 'Podium: delivered aaaa.']);

    const two = keeper();
    two.k.offer(request(A, B));
    two.advance(1000);
    two.k.offer(status);
    two.k.offer({ message: '', closed: ['prq_a'] });
    two.advance(120_000);
    expect(two.messages()).toEqual([joined([A, B]), 'status', B.text]);
  });

  it('after an Admin callout that covered it, with the time it had not been seen', () => {
    const { k, shown, advance, messages } = keeper();
    k.offer(request(A));
    advance(5000);
    k.offer(admin);
    advance(60_300);
    expect(messages()).toEqual([A.text, admin.message, A.text]);
    expect(shown[2]!.duration).toBe(25_000);
  });

  it('after the callout that was raised with it, which loses no more to it than to any other toast', () => {
    const { k, shown, advance, messages } = keeper();
    k.offer(admin);
    k.offer(request(A));
    advance(5300);
    expect(messages()).toEqual([admin.message, A.text, admin.message]);
    expect(shown[2]!.duration).toBe(60_000 - 5300);
    advance(60_000);
    expect(messages()).toEqual([admin.message, A.text, admin.message, A.text]);
    expect(shown[3]!.duration).toBe(30_000 - 5300);
  });

  it('but not for ever: one that other toasts keep covering is let go five minutes after it came', () => {
    const { k, advance, messages } = keeper();
    k.offer(request(A));
    for (let i = 0; i < 70; i++) {
      advance(5000);
      k.offer(status);
    }
    advance(120_000);
    expect(messages().filter((m) => m === A.text)).toHaveLength(1);
  });

  it('when the settings window is what replaced it', () => {
    const { k, advance, messages } = keeper();
    const dialog = {} as never;
    const router = {} as never;
    const ui = throughKeeper({ dialog, router, toast: { show: () => undefined } }, k);
    expect(ui.dialog).toBe(dialog);
    expect(ui.router).toBe(router);
    k.offer(request(A));
    ui.toast.show({ message: 'Saved.', variant: 'success' });
    advance(120_000);
    expect(messages()).toEqual([A.text, 'Saved.', A.text]);
  });

  it('is told apart by what the reporter gives with the line, and the word that one closed shows and prints nothing', async () => {
    expect(toastOf('plain')).toEqual({ title: 'Podium', message: 'plain', variant: 'info' });
    expect(toastOf('a request', { durationMs: 30_000, requests: [A] })).toEqual({ title: 'Podium', message: 'a request', variant: 'info', duration: 30_000, requests: [A] });
    expect(toastOf('', { closed: ['prq_a'] })).toEqual({ title: 'Podium', message: '', variant: 'info', closed: ['prq_a'] });
    expect(toastOf('a read', { durationMs: 60_000, id: 'rd-1', admin: true, severity: 'warning' })).toEqual({ title: 'Podium', message: 'a read', variant: 'info', duration: 60_000, id: 'rd-1', admin: true, severity: 'warning' });
    const lines: string[] = [];
    await deliver(toastOf('', { closed: ['prq_a'] }), undefined, (l) => lines.push(l));
    await deliver(toastOf('', { closed: ['prq_a'] }), async () => { throw new Error('gone'); }, (l) => lines.push(l));
    expect(lines).toEqual([]);
  });
});

describe('the Admin board: the lines that stay where the host has no transcript (#1051)', () => {
  it('lists each notice once, oldest first, and drops it after the keep time', () => {
    const b = new AdminBoard(600_000);
    b.add('a', 'Podium: A (an Admin) is reading your Podium group.', 1000);
    b.add('b', 'Podium: B (an Admin) removed all messages in your Podium group.', 2000);
    b.add('a', 'Podium: A (an Admin) is reading your Podium group.', 3000);
    expect(b.lines(4000)).toEqual(['Podium: A (an Admin) is reading your Podium group.', 'Podium: B (an Admin) removed all messages in your Podium group.']);
    expect(b.lines(601_500)).toEqual(['Podium: B (an Admin) removed all messages in your Podium group.']);
    expect(b.lines(700_000)).toEqual([]);
  });
  it('folds only information lines, the oldest first, into a count', () => {
    const b = new AdminBoard(600_000, 3);
    for (let i = 0; i < 5; i++) b.add(`id${i}`, `line ${i}`, i, 'info');
    expect(b.lines(10)).toEqual(['line 2', 'line 3', 'line 4', '2 more notices are in the console.']);
  });

  it('never drops a warning, a critical line or a line with no severity, whatever the room (#1686)', () => {
    const b = new AdminBoard(600_000, 3);
    const severities = ['critical', 'warning', undefined, 'info', 'warning', undefined, 'info'] as const;
    severities.forEach((s, i) => b.add(`id${i}`, `line ${i}`, i, s));
    expect(b.lines(10)).toEqual(['line 0', 'line 1', 'line 2', 'line 4', 'line 5', '2 more notices are in the console.']);
    expect(b.lines(700_000)).toEqual([]);
  });

  it('keeps one count line for each source the server counts, the newest (#1686)', () => {
    const b = new AdminBoard(600_000, 3);
    b.add('gn-more-2-a', '2 more group notices are in the console.', 1);
    b.add('an-more-2-a', '2 more notices are in the console.', 2);
    b.add('gn-more-3-b', '3 more group notices are in the console.', 3);
    expect(b.lines(10)).toEqual(['2 more notices are in the console.', '3 more group notices are in the console.']);
  });
});

describe('the board above the prompt after a read ended (#1460)', () => {
  it('puts the "read on" line in the place of the "is reading" one, and keeps the other lines', () => {
    const b = new AdminBoard(600_000);
    b.add('rq-1', 'Root (an Admin) is reading why Tester asks to see ed-mbp.', 0, 'critical');
    b.add('an-2', 'Root (an Admin) is reading your Podium group.', 1);
    b.add('rq-1-end', 'Root (an Admin) read why Tester asked to see ed-mbp on Nov 30 at 14:02 UTC.', 2, undefined, 'rq-1');
    expect(b.lines(3)).toEqual(['Root (an Admin) is reading your Podium group.', 'Root (an Admin) read why Tester asked to see ed-mbp on Nov 30 at 14:02 UTC.']);
  });
});
