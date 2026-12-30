// Responding to a waiting session from Podium (#206): the in-memory store, and the routes for the mod and the browser.
import { describe, it, expect, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { standIn } from './testCertificates.js';
import { createLogger, loggerFromLine, type Logger } from '../logging/logger.js';
import { createAdminRouter } from '../admin/adminRouter.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { CLOSED_KEEP_MS, RespondStore, commandOf, parseAnswer, questionSummary } from './respond.js';
import { DELIVERY_RESULTS, MAIN_LOOP, RESPOND_LIMITS, timeBucket, type Ask, type Report, type RespondKind } from './protocol.js';
import { fixtureReport } from './testing.js';
import { PEER_MESSAGING } from '../storage/features.js';
import { ownsOutright } from './respondRoutes.js';
import type { SessionRow } from '../storage/rows.js';

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

const T0 = 1_800_000_000_000;
const ALL: RespondKind[] = ['question', 'message', 'plan-approve', 'plan-feedback', 'permission', 'command'];

const QUESTION: Ask = {
  id: 'toolu_q',
  kind: 'question',
  agentId: null,
  openedAt: T0,
  questions: [
    { question: 'Page size?', header: 'Page size', multiSelect: false, options: [{ label: '25/50/100', description: 'a', preview: null }, { label: 'Fixed 50', description: 'b', preview: null }] },
    { question: 'Back restores?', header: 'Back state', multiSelect: true, options: [{ label: 'Page', description: '', preview: null }, { label: 'Rows', description: '', preview: null }, { label: 'Scroll', description: '', preview: null }] },
  ],
};
const PLAN: Ask = { id: 'toolu_p', kind: 'plan', agentId: null, openedAt: T0, plan: { text: '# Plan\n\n1. Page it', filePath: '/Users/ed/.claude/plans/x.md' } };
const TOOL: Ask = { id: 'toolu_t', kind: 'permission', agentId: null, openedAt: T0, tool: { name: 'Bash', input: { command: 'git push -u origin main' }, cut: false } };

/** A store with one session whose report says it takes everything. */
function store(accepts: RespondKind[] = ALL, tune: (r: ReturnType<typeof fixtureReport>) => void = () => undefined) {
  let now = T0;
  const changes: string[] = [];
  const feed: string[] = [];
  const s = new RespondStore(
    () => now,
    (sid) => changes.push(sid),
    { add: (_sid, _loop, ref, e, d) => feed.push(`add ${ref} ${e.text} ${e.by}${e.note ? ` ${e.note}` : ''}${d.kind === 'question' ? ' [question delivery]' : ''}`), update: (_sid, ref, note) => feed.push(`update ${ref} ${note}`), remove: (_sid, ref) => feed.push(`remove ${ref}`) },
  );
  const r = fixtureReport();
  r.sentAt = T0;
  r.session.respond = { level: 'everything', accepts, limits: [] };
  tune(r);
  s.noteReport(r, true);
  return { s, sid: r.session.id, changes, feed, tick: (ms: number) => (now += ms) };
}

describe('RespondStore', () => {
  it('announces an ask and lists it without its content', () => {
    const { s, sid } = store();
    expect(s.announce(sid, QUESTION)).toBe('ok');
    expect(s.summaries(sid)).toEqual([{ id: 'toolu_q', kind: 'question', agentId: null, openedAt: T0, count: 2, state: 'open' }]);
    expect(s.detail(sid, 'toolu_q', 'Ed', 5)).toMatchObject({ ask: QUESTION, state: 'open', delivery: null, closed: null, lastSeenAt: 5 });
  });

  it('keeps the adminNotices declaration across a report that does not carry it, and drops it only for an explicit false (#1051)', () => {
    const { s, sid } = store(ALL, (r) => {
      r.adminNotices = true;
    });
    expect(s.adminNotices(sid)).toBe(true);
    const lighter = fixtureReport();
    lighter.session.respond = { level: 'everything', accepts: ALL, limits: [] };
    delete lighter.adminNotices;
    s.noteReport(lighter, true);
    expect(s.adminNotices(sid)).toBe(true);
    lighter.adminNotices = false;
    s.noteReport(lighter, true);
    expect(s.adminNotices(sid)).toBe(false);
    delete lighter.adminNotices;
    s.noteReport(lighter, true);
    expect(s.adminNotices(sid)).toBe(false);
    lighter.adminNotices = true;
    s.noteReport(lighter, true);
    expect(s.adminNotices(sid)).toBe(true);
  });

  it('takes the first answer only, and refuses a later one with who answered and when', () => {
    const { s, sid, feed } = store();
    s.announce(sid, QUESTION);
    const first = s.answer(sid, 'toolu_q', 'Alex', { kind: 'question', answers: [{ options: [1] }, { options: [2, 0] }] });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.delivery).toMatchObject({ askId: 'toolu_q', by: 'Alex', kind: 'question', answers: [{ options: [1] }, { options: [0, 2] }] });
    expect(feed).toEqual([`add ${first.delivery.id} answered: Fixed 50; Page, Scroll Alex [question delivery]`]);
    expect(s.answer(sid, 'toolu_q', 'Ed', { kind: 'question', answers: [{ options: [0] }, null] })).toEqual({ ok: false, err: { status: 409, error: 'answered', by: 'Alex', at: T0 } });
    expect(s.detail(sid, 'toolu_q', 'ed', 0)?.delivery).toMatchObject({ by: 'Alex', mine: false, result: null, handedOver: false });
    expect(s.summaries(sid)[0]!.state).toBe('pending');
  });

  it('refuses an answer to a closed ask with how and when it closed', () => {
    const { s, sid } = store();
    s.announce(sid, QUESTION);
    s.close(sid, 'toolu_q', { outcome: 'terminal', at: T0 + 5, answer: '25/50/100; Page' });
    expect(s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'hi' })).toEqual({ ok: false, err: { status: 410, error: 'closed', outcome: 'terminal', at: T0 + 5 } });
    expect(s.detail(sid, 'toolu_q', 'Ed', 0)?.closed).toEqual({ outcome: 'terminal', at: T0 + 5, by: null, answer: '25/50/100; Page', planApproved: false });
  });

  it('hands an answer to a held request at once, or as soon as it comes, and nothing after the wait', async () => {
    const { s, sid } = store();
    s.announce(sid, QUESTION);
    expect(await s.hold(sid, 'toolu_q', 5)).toEqual({ kind: 'none' });
    const waiting = s.hold(sid, 'toolu_q', 10_000);
    expect(s.holding).toBe(1);
    const a = s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'What is a busy day?' });
    const got = await waiting;
    expect(got).toMatchObject({ kind: 'delivery', delivery: { kind: 'reply', text: 'What is a busy day?' } });
    expect(s.holding).toBe(0);
    // Handed over but with no result yet: handed over again, for a mod that lost the reply.
    expect(await s.hold(sid, 'toolu_q', 5)).toEqual(got);
    expect(a.ok && s.detail(sid, 'toolu_q', 'Ed', 0)?.delivery?.handedOver).toBe(true);
    expect(await s.hold(sid, 'nope', 5)).toEqual({ kind: 'unknown' });
  });

  it('wakes a held request when the ask closes, and drops an answer the mod was never handed', async () => {
    const { s, sid, feed } = store();
    s.announce(sid, PLAN);
    const out = s.answer(sid, 'toolu_p', 'Ed', { kind: 'plan-approve', mode: 'acceptEdits' });
    expect(feed.at(-1)).toContain('approved the plan (auto-accept edits) Ed');
    s.close(sid, 'toolu_p', { outcome: 'terminal', at: T0, planApproved: true });
    expect(out.ok && feed.at(-1)).toBe(`remove ${out.ok ? out.delivery.id : ''}`);
    expect(s.detail(sid, 'toolu_p', 'Ed', 0)).toMatchObject({ state: 'closed', delivery: { result: 'closed' }, closed: { outcome: 'terminal', planApproved: true } });
    expect(await s.hold(sid, 'toolu_p', 10_000)).toEqual({ kind: 'closed', outcome: 'terminal' });
  });

  it('drops a held request whose connection closed, so a later answer is not taken as handed over', async () => {
    const { s, sid } = store();
    s.announce(sid, QUESTION);
    const gone = new AbortController();
    const waiting = s.hold(sid, 'toolu_q', 10_000, gone.signal);
    gone.abort();
    expect(await waiting).toEqual({ kind: 'none' });
    expect(s.holding).toBe(0);
    s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'x' });
    expect(s.detail(sid, 'toolu_q', 'Ed', 0)?.delivery?.handedOver).toBe(false);
  });

  it('opens an implicitly closed ask again when a report lists it, without the answer the close dropped', () => {
    const { s, sid, changes } = store();
    s.announce(sid, QUESTION);
    expect(s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'x' }).ok).toBe(true);
    const r = fixtureReport();
    r.sentAt = T0 + 60_000;
    r.session.respond = { level: 'everything', accepts: ALL, limits: [] };
    r.session.asks = [];
    s.noteReport(r, true);
    expect(s.summaries(sid)[0]!.state).toBe('closed');
    const before = changes.length;
    r.session.asks = [QUESTION];
    s.noteReport(r, true);
    expect(changes.length).toBeGreaterThan(before);
    expect(s.summaries(sid)[0]!.state).toBe('open');
    expect(s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'y' }).ok).toBe(true);
  });

  it('closes an ask as answered from Podium once the session took the answer', () => {
    const { s, sid } = store();
    s.announce(sid, TOOL);
    const out = s.answer(sid, 'toolu_t', 'Ed', { kind: 'allow-once' });
    if (!out.ok) throw new Error('refused');
    expect(s.result(sid, out.delivery.id, 'took')).toBe('new');
    expect(s.detail(sid, 'toolu_t', 'Ed', 0)).toMatchObject({ state: 'closed', closed: { outcome: 'podium', by: 'Ed' }, delivery: { result: 'took', mine: true } });
  });

  it('keeps an approval Claude Code did not take as not-taken, open to the terminal and closed to another answer', () => {
    const { s, sid, feed } = store();
    s.announce(sid, PLAN);
    const out = s.answer(sid, 'toolu_p', 'Ed', { kind: 'plan-approve', mode: 'auto' });
    if (!out.ok) throw new Error('refused');
    s.result(sid, out.delivery.id, 'not-taken');
    expect(s.summaries(sid)[0]!.state).toBe('not-taken');
    // It never happened, so the feed doesn't keep "approved the plan" (seen live, 2026-10-15).
    expect(feed.at(-1)).toBe(`remove ${out.delivery.id}`);
    expect(s.answer(sid, 'toolu_p', 'Ed', { kind: 'plan-feedback', text: 'x' })).toMatchObject({ ok: false, err: { status: 409 } });
    s.close(sid, 'toolu_p', { outcome: 'terminal', at: T0, planApproved: true });
    expect(s.summaries(sid)[0]!.state).toBe('closed');
  });

  it('opens an ask to an answer again when the mod refused the first', () => {
    const { s, sid } = store();
    s.announce(sid, QUESTION);
    const out = s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'x' });
    if (!out.ok) throw new Error('refused');
    s.result(sid, out.delivery.id, 'refused');
    expect(s.summaries(sid)[0]!.state).toBe('open');
    expect(s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'y' }).ok).toBe(true);
  });

  it('refuses a kind the session does not take, and Allow once for a tool input that was cut off', () => {
    const { s, sid } = store(['question', 'message', 'plan-feedback']);
    s.announce(sid, PLAN);
    s.announce(sid, TOOL);
    expect(s.answer(sid, 'toolu_p', 'Ed', { kind: 'plan-approve', mode: 'auto' })).toEqual({ ok: false, err: { status: 422, error: 'not accepted', kind: 'plan-approve' } });
    expect(s.answer(sid, 'toolu_p', 'Ed', { kind: 'plan-feedback', text: 'More tests.' }).ok).toBe(true);
    expect(s.answer(sid, 'toolu_t', 'Ed', { kind: 'deny' })).toMatchObject({ ok: false, err: { status: 422 } });
    expect(parseAnswer({ kind: 'allow-once' }, { ...TOOL, tool: { ...TOOL.tool!, cut: true } }, ALL)).toEqual({ ok: false, err: { status: 422, error: 'not accepted', kind: 'allow-once' } });
    expect(parseAnswer({ kind: 'deny', text: 'Not yet.' }, { ...TOOL, tool: { ...TOOL.tool!, cut: true } }, ALL)).toEqual({ ok: true, fields: { kind: 'deny', text: 'Not yet.' } });
  });

  it('checks a question answer against its ask', () => {
    const bad = (answers: unknown) => parseAnswer({ kind: 'question', answers }, QUESTION, ALL);
    expect(bad([{ options: [0] }])).toMatchObject({ ok: false, err: { status: 400, path: '$.answers' } });
    expect(bad([{ options: [2] }, null])).toMatchObject({ ok: false, err: { path: '$.answers[0].options' } });
    expect(bad([{ options: [0, 1] }, null])).toMatchObject({ ok: false, err: { error: 'choose exactly one option' } });
    expect(bad([{ options: [0] }, { options: [1, 1] }])).toMatchObject({ ok: false, err: { error: 'an option is chosen twice' } });
    expect(bad([null, null])).toMatchObject({ ok: false, err: { error: 'answer at least one question' } });
    expect(bad([{ text: 'x'.repeat(RESPOND_LIMITS.answer + 1) }, null])).toMatchObject({ ok: false, err: { path: '$.answers[0].text' } });
    expect(bad([{ text: '50, and remember it' }, null])).toEqual({ ok: true, fields: { kind: 'question', answers: [{ text: '50, and remember it' }, null] } });
    expect(parseAnswer({ kind: 'plan-approve', mode: 'yolo' }, PLAN, ALL)).toMatchObject({ ok: false, err: { path: '$.mode' } });
    expect(parseAnswer({ kind: 'question', answers: [] }, PLAN, ALL)).toMatchObject({ ok: false, err: { status: 422 } });
    expect(questionSummary(QUESTION, [{ text: 'Mine' }, { options: [0, 1] }])).toBe('Mine; Page, Rows');
    // Claude Code marks an option "(Recommended)" in its label; the feed reads the answer as the mockup does, without it.
    const rec = { ...QUESTION, questions: [{ ...QUESTION.questions![0]!, options: [{ label: '25/50/100, default 50 (Recommended)', description: '', preview: null }, ...QUESTION.questions![0]!.options.slice(1)] }] };
    expect(questionSummary(rec, [{ options: [0] }])).toBe('25/50/100, default 50');
  });

  it('strips a trailing "(Recommended)" mark from an option label, and does so in linear time (#362)', () => {
    const label = (l: string) => questionSummary({ ...QUESTION, questions: [{ ...QUESTION.questions![0]!, options: [{ label: l, description: '', preview: null }] }] }, [{ options: [0] }]);
    expect(label('X (recommended)  ')).toBe('X');
    expect(label('X(RECOMMENDED)')).toBe('X');
    expect(label('X \t\n (Recommended)')).toBe('X');
    expect(label('(Recommended)')).toBe('');
    expect(label('(Recommended) later')).toBe('(Recommended) later');
    expect(label('A (Recommended) B (Recommended)')).toBe('A (Recommended) B');
    expect(label('Plain  ')).toBe('Plain  ');
    const start = Date.now();
    expect(label(' '.repeat(100_000) + 'x')).toBe(' '.repeat(100_000) + 'x');
    expect(label('(Recommended' + ' '.repeat(100_000))).toBe('(Recommended' + ' '.repeat(100_000));
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('takes as closed an open ask a later report no longer lists, but not one opened since that report began', () => {
    const { s, sid } = store();
    s.announce(sid, QUESTION);
    s.announce(sid, { ...TOOL, openedAt: T0 + 9000 });
    const r = fixtureReport();
    r.sentAt = T0 + 10_000;
    r.session.asks = [];
    s.noteReport(r, true);
    expect(s.summaries(sid).map((a) => [a.id, a.state])).toEqual([['toolu_q', 'closed'], ['toolu_t', 'open']]);
    // An explicit close from the mod replaces the guess.
    s.close(sid, 'toolu_q', { outcome: 'terminal', at: T0 + 11_000, answer: 'Fixed 50' });
    expect(s.detail(sid, 'toolu_q', 'Ed', 0)?.closed).toMatchObject({ outcome: 'terminal', answer: 'Fixed 50' });
  });

  it('learns the asks a report carries after a restart, and closes them all when the session ends', () => {
    const fresh = new RespondStore(() => T0);
    const r = fixtureReport();
    r.session.asks = [QUESTION];
    fresh.noteReport(r, true);
    expect(fresh.summaries(r.session.id)).toHaveLength(1);
    fresh.noteReport(r, false);
    expect(fresh.summaries(r.session.id)).toHaveLength(1);
    fresh.noteReport({ ...r, session: { ...r.session, status: 'done' } }, true);
    expect(fresh.detail(r.session.id, 'toolu_q', 'Ed', 0)?.closed?.outcome).toBe('ended');
  });

  it('forgets a closed ask after ten minutes, or when the next ask opens', () => {
    const { s, sid, tick } = store();
    s.announce(sid, QUESTION);
    s.close(sid, 'toolu_q', { outcome: 'closed', at: T0 });
    tick(CLOSED_KEEP_MS + 1);
    s.expire();
    expect(s.summaries(sid)).toEqual([]);
    s.announce(sid, PLAN);
    s.close(sid, 'toolu_p', { outcome: 'closed', at: T0 + CLOSED_KEEP_MS });
    s.announce(sid, TOOL);
    expect(s.summaries(sid).map((a) => a.id)).toEqual(['toolu_t']);
  });

  it('forgets a closed ask once the session is seen running after it closed (#208, #829)', () => {
    const { s, sid, tick } = store();
    const report = (status: 'running' | 'waiting', sentAt: number): Report => {
      const r = fixtureReport();
      r.session.status = status;
      r.session.asks = [];
      r.sentAt = sentAt;
      return r;
    };
    s.announce(sid, QUESTION);
    tick(500);
    s.close(sid, 'toolu_q', { outcome: 'terminal', at: T0 + 500 });
    // A report made before the close says nothing about it.
    s.noteReport(report('running', T0 + 100), true);
    expect(s.summaries(sid).map((a) => a.id)).toEqual(['toolu_q']);
    // The session took the answer and runs again: the outcome goes now, not when the turn ends.
    tick(1500);
    s.noteReport(report('running', T0 + 2000), true);
    expect(s.summaries(sid)).toEqual([]);
  });

  it('holds an answered-in-the-terminal ask as 410 terminal until a running report, then as unknown (#1011, SPEC 7.1)', async () => {
    const { s, sid, tick } = store();
    s.announce(sid, QUESTION);
    tick(500);
    s.close(sid, 'toolu_q', { outcome: 'terminal', at: T0 + 500 });
    expect(await s.hold(sid, 'toolu_q', 10)).toEqual({ kind: 'closed', outcome: 'terminal' });
    // Claude Code runs again as soon as the terminal answer is taken, so its next report drops the ask: a 404 within a second is #829, not a lost close.
    const r = fixtureReport();
    r.session.status = 'running';
    r.session.asks = [];
    r.sentAt = T0 + 2000;
    s.noteReport(r, true);
    expect(await s.hold(sid, 'toolu_q', 10)).toEqual({ kind: 'unknown' });
  });

  it('keeps a closed ask for an idle report that the session never ran between, or that predates the close (#208)', () => {
    const { s, sid, tick } = store();
    s.announce(sid, QUESTION);
    tick(500);
    s.close(sid, 'toolu_q', { outcome: 'terminal', at: T0 + 500 });
    const idle = (sentAt: number): Report => {
      const r = fixtureReport();
      r.session.status = 'waiting';
      r.session.asks = [];
      r.sentAt = sentAt;
      return r;
    };
    s.noteReport(idle(T0 + 2000), true);
    expect(s.summaries(sid).map((a) => a.id)).toEqual(['toolu_q']);
    const before = fixtureReport();
    before.session.status = 'running';
    before.session.asks = [];
    before.sentAt = T0 + 100;
    s.noteReport(before, true);
    s.noteReport(idle(T0 + 3000), true);
    expect(s.summaries(sid).map((a) => a.id)).toEqual(['toolu_q']);
  });

  it('refuses a ninth open ask', () => {
    const { s, sid } = store();
    for (let i = 0; i < RESPOND_LIMITS.asks; i++) expect(s.announce(sid, { ...QUESTION, id: `q${i}` })).toBe('ok');
    expect(s.announce(sid, { ...QUESTION, id: 'q9' })).toBe('full');
  });

  it('queues messages for the reply, notes a queued one, and caps how many wait', () => {
    const { s, sid, feed } = store();
    const m = s.message(sid, 'Ed', { text: 'Also update the user guide.' });
    if (!m.ok) throw new Error('refused');
    expect(s.deliveriesFor(sid)).toEqual([m.delivery]);
    expect(s.result(sid, m.delivery.id, 'queued')).toBe('new');
    expect(feed.at(-1)).toBe(`update ${m.delivery.id} (queued until the session is idle)`);
    expect(s.deliveriesFor(sid)).toEqual([]);
    s.result(sid, m.delivery.id, 'took');
    expect(feed.at(-1)).toBe(`update ${m.delivery.id} null`);
    for (let i = 0; i < RESPOND_LIMITS.deliveries; i++) expect(s.message(sid, 'Ed', { text: `m${i}` }).ok).toBe(true);
    expect(s.message(sid, 'Ed', { text: 'one more' })).toMatchObject({ ok: false, err: { status: 429 } });
  });

  it('refuses a command the session did not declare, and takes any when none is declared (#968)', () => {
    const { s, sid } = store(ALL, (r) => void (r.capabilities = { commands: ['compact'] }));
    expect(s.message(sid, 'Ed', { text: '/clear' })).toMatchObject({ ok: false, err: { status: 422, kind: 'command' } });
    expect(s.message(sid, 'Ed', { command: 'clear' })).toMatchObject({ ok: false, err: { status: 422 } });
    expect(s.message(sid, 'Ed', { command: 'compact' })).toMatchObject({ ok: true });
    const open = store();
    expect(open.s.message(open.sid, 'Ed', { text: '/clear' })).toMatchObject({ ok: true });
  });

  it('refuses a reply in place of a question under no-reply-in-place, but not a reply to a permission (#968)', () => {
    const { s, sid } = store(ALL, (r) => void (r.session.respond = { level: 'everything', accepts: ALL, limits: ['no-reply-in-place'] }));
    s.announce(sid, QUESTION);
    expect(s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'hold on' })).toMatchObject({ ok: false, err: { status: 422, kind: 'reply' } });
  });

  it('takes /clear and /compact only, and refuses any other command with the mockup message', () => {
    const { s, sid } = store();
    expect(s.message(sid, 'Ed', { text: '/clear' })).toMatchObject({ ok: true, delivery: { kind: 'command', command: 'clear' } });
    expect(s.message(sid, 'Ed', { command: 'compact' })).toMatchObject({ ok: true, delivery: { kind: 'command', command: 'compact' } });
    expect(s.message(sid, 'Ed', { text: '/model haiku' })).toEqual({ ok: false, err: { status: 400, error: '/model runs only in the terminal. From here you can send /clear and /compact.', path: '$.text' } });
    expect(s.message(sid, 'Ed', { command: 'effort' })).toMatchObject({ ok: false, err: { status: 400 } });
    expect(commandOf('/clear')).toEqual({ command: 'clear' });
    // A known command with something after it gets the console's own line (decided 2026-10-15), not "runs only in the terminal".
    expect(commandOf('/clear now')).toEqual({ refused: '/clear takes nothing after it from here. Send /clear on its own, or use the terminal.' });
    expect(commandOf('/compact focus on tests')).toEqual({ refused: '/compact takes nothing after it from here. Send /compact on its own, or use the terminal.' });
    expect(commandOf('hello')).toBeNull();
    const narrow = store(['question', 'message']);
    expect(narrow.s.message(narrow.sid, 'Ed', { text: '/compact' })).toMatchObject({ ok: false, err: { status: 422, kind: 'command' } });
  });

  it('lets the sender or an Admin discard an answer the mod has not been handed', () => {
    const { s, sid } = store();
    s.announce(sid, QUESTION);
    const a = s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'x' });
    if (!a.ok) throw new Error('refused');
    expect(s.discard(a.delivery.id, 'Alex', false)).toBe('forbidden');
    expect(s.discard(a.delivery.id, 'ed', false)).toBe('ok');
    expect(s.summaries(sid)[0]!.state).toBe('open');
    const b = s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'y' });
    if (!b.ok) throw new Error('refused');
    void s.hold(sid, 'toolu_q', 5);
    expect(s.discard(b.delivery.id, 'Alex', true)).toBe('handed-over');
    expect(s.discard('dlv_nope', 'Ed', true)).toBe('unknown');
  });

  it('tells people apart by id, never by name, for mine and for discarding (#1284)', () => {
    const { s, sid } = store();
    s.announce(sid, QUESTION);
    const a = s.answer(sid, 'toolu_q', 'Ed', { kind: 'reply', text: 'x' }, 7);
    if (!a.ok) throw new Error('refused');
    // A newcomer with the same name and a different id sees nothing of it as theirs and cannot discard it.
    expect(s.detail(sid, 'toolu_q', 'Ed', 0, 9)?.delivery).toMatchObject({ mine: false });
    expect(s.discard(a.delivery.id, 'Ed', false, 9)).toBe('forbidden');
    // The admin secret (no id) with the same name is not the person either.
    expect(s.detail(sid, 'toolu_q', 'Ed', 0, null)?.delivery).toMatchObject({ mine: false });
    expect(s.discard(a.delivery.id, 'Ed', false, null)).toBe('forbidden');
    // The owner, even under a new name, still is.
    expect(s.detail(sid, 'toolu_q', 'Edward', 0, 7)?.delivery).toMatchObject({ mine: true });
    // An Admin may discard, as before.
    expect(s.discard(a.delivery.id, 'Alex', true, 9)).toBe('ok');
    // A message works the same way.
    const m = s.message(sid, 'Ed', { text: 'hi' }, false, null, undefined, 7);
    if (!m.ok) throw new Error('refused');
    expect(s.discard(m.delivery.id, 'Ed', false, 9)).toBe('forbidden');
    expect(s.discard(m.delivery.id, 'Ed', false, 7)).toBe('ok');
  });

  it('matches a delivery of the admin secret on the admin account, with no id', () => {
    const { s, sid } = store();
    s.announce(sid, QUESTION);
    const a = s.answer(sid, 'toolu_q', 'Admin', { kind: 'reply', text: 'x' }, null);
    if (!a.ok) throw new Error('refused');
    expect(s.detail(sid, 'toolu_q', 'admin', 0, null)?.delivery).toMatchObject({ mine: true });
    expect(s.detail(sid, 'toolu_q', 'Admin', 0, 3)?.delivery).toMatchObject({ mine: false });
    expect(s.discard(a.delivery.id, 'Admin', false, 3)).toBe('forbidden');
    expect(s.discard(a.delivery.id, 'admin', false, null)).toBe('ok');
  });
});

// ---- routes ---------------------------------------------------------------------------------

const SECRET = 'admin-secret';
const H = { 'X-Podium-Respond': '1' };

async function setup(opts: { secret?: string | null; respond?: boolean; onSignIn?: express.RequestHandler; logger?: Logger; now?: () => number } = {}) {
  const secret = opts.secret === undefined ? SECRET : opts.secret;
  const storage = openSqliteStorage(':memory:');
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, opts.now);
  await fleet.init();
  const people = storage.people;
  const lockout = new Lockout(fleet.now);
  const respondBridge = createRespondBridge();
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: secret, people, reporters: storage.reporters, lockout, respondBridge, onSignIn: opts.onSignIn, ...(opts.logger ? { logger: opts.logger } : { log: () => {} }) }));
  app.use('/api/admin', createAdminRouter({ secret, storage, people, features: fleet.features, lockout, respondBridge, log: () => {} }));
  closers.push(() => fleet.close());
  if (opts.respond !== false) await fleet.features.setFeature('respond', true);
  const ed = await people.createPerson('Ed');
  const alex = await people.createPerson('Alex');
  return { app, fleet, people, ed, alex };
}

/** A report from a reporter that responds at every level, carrying `asks`. A reporter that responds has its activityFeed option on (it takes nothing from Podium without it), and Podium's entries in the feed need it (#1051). */
function report(userName: string, id = 'sess-ed', asks: Ask[] = []): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id, status: 'waiting', activityFeed: true, respond: { level: 'everything', accepts: ALL, limits: [] }, asks };
  r.userName = userName;
  return r;
}

async function signedIn(app: express.Express, name: string, token: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/fleet/respond/sign-in').set(H).send({ name, token });
  expect(res.status).toBe(200);
  return agent;
}

describe('the plain-HTTP note on sign-in (#306)', () => {
  it('runs ahead of the sign-in and never changes its answer', async () => {
    const seen = vi.fn((_req: express.Request, _res: express.Response, next: express.NextFunction) => next());
    const { app, ed } = await setup({ onSignIn: seen });
    expect((await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: ed.token })).status).toBe(200);
    expect((await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: 'wrong' })).status).toBe(401);
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('the switches', () => {
  it('is off with authentication off, and with either Admin flag off: the routes refuse and the reply says so', async () => {
    const off = await setup({ secret: null });
    expect((await request(off.app).get('/api/fleet/respond/me')).body).toEqual({ enabled: false, signedIn: false, name: null, id: null, admin: false, myUsage: false });
    expect((await request(off.app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: off.ed.token })).status).toBe(403);
    const r = await request(off.app).post('/api/fleet/report').send(report('Ed'));
    expect(r.body).toMatchObject({ respond: false, deliveries: [] });

    const flagOff = await setup({ respond: false });
    const rep = await request(flagOff.app).post('/api/fleet/report').set('X-Podium-Token', flagOff.ed.token).send(report('Ed'));
    expect(rep.body).toMatchObject({ respond: false, deliveries: [] });
    expect((await request(flagOff.app).put('/api/fleet/sessions/sess-ed/asks/toolu_q').set('X-Podium-Token', flagOff.ed.token).send(QUESTION)).status).toBe(403);

    const feedOff = await setup();
    await feedOff.fleet.features.setFeature('activity-feed', false);
    // A person's sign-in does not depend on it (#684), but responding does: the reply to a report says so.
    expect((await request(feedOff.app).get('/api/fleet/respond/me')).body.enabled).toBe(true);
    expect((await request(feedOff.app).post('/api/fleet/report').set('X-Podium-Token', feedOff.ed.token).send(report('Ed'))).body).toMatchObject({ respond: false });
  });

  it('drops every ask and answer it held when the Respond flag goes off', async () => {
    const { app, fleet, ed } = await setup();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [QUESTION]));
    expect(fleet.respond.summaries('sess-ed')).toHaveLength(1);
    await fleet.features.setFeature('respond', false);
    expect(fleet.respond.summaries('sess-ed')).toEqual([]);
  });
});

describe("a person's sign-in is not an optional feature (#684)", () => {
  it('works with authentication on and every optional feature off, and /me says so', async () => {
    const { app, fleet, ed } = await setup({ respond: false });
    expect(fleet.respondFlagsOn()).toBe(false);
    const anon = request.agent(app);
    expect((await anon.get('/api/fleet/respond/me')).body).toEqual({ enabled: true, signedIn: false, name: null, id: null, admin: false, myUsage: false });
    const agent = await signedIn(app, 'Ed', ed.token);
    expect((await agent.get('/api/fleet/respond/me')).body).toEqual({ enabled: true, signedIn: true, name: 'Ed', id: ed.person.id, admin: false, myUsage: false });
    expect((await signedIn(app, 'Admin', SECRET).then((a) => a.get('/api/fleet/respond/me'))).body).toMatchObject({ enabled: true, signedIn: true, admin: true });
  });

  it('still refuses a wrong token, locks out, and refuses a revoked person, with every feature off', async () => {
    const { app, people, ed, alex } = await setup({ respond: false });
    expect((await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: 'nope' })).status).toBe(401);
    await people.revoke(alex.person.id);
    expect((await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Alex', token: alex.token })).status).toBe(401);
    for (let i = 0; i < 4; i++) await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: 'nope' });
    expect((await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: ed.token })).status).toBe(429);
  });

  it('is not offered with authentication off', async () => {
    const { app, ed } = await setup({ secret: null, respond: false });
    expect((await request(app).get('/api/fleet/respond/me')).body.enabled).toBe(false);
    expect((await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: ed.token })).status).toBe(403);
  });

  it('gives a signed-in person nothing a feature gate protects: each gate still refuses as it did', async () => {
    const { app, fleet, ed } = await setup({ respond: false });
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
    const a = await signedIn(app, 'Ed', ed.token);
    const r = '/api/fleet/respond';
    // responding: answers, messages and discards
    const msg = await a.post(`${r}/sessions/sess-ed/messages`).set(H).send({ text: 'hi' });
    expect([msg.status, msg.body.error]).toEqual([403, 'responding is off']);
    const ans = await a.post(`${r}/sessions/sess-ed/asks/toolu_q/answer`).set(H).send({});
    expect([ans.status, ans.body.error]).toEqual([403, 'responding is off']);
    expect((await a.get(`${r}/sessions/sess-ed/asks/toolu_q`)).status).toBe(403);
    expect((await a.delete(`${r}/deliveries/d1`).set(H)).status).toBe(403);
    // file diff
    const diff = await a.get(`${r}/sessions/sess-ed/files/diff?path=a.ts`);
    expect([diff.status, diff.body.error]).toEqual([403, 'file diff is off']);
    expect((await a.post(`${r}/sessions/sess-ed/files/diff/opened`).set(H).send({ path: 'a.ts' })).status).toBe(403);
    // My usage
    expect((await a.get(`${r}/usage/summary`)).status).toBe(404);
    // the Activity history
    const hist = await a.get(`${r}/sessions/sess-ed/activity-history`);
    expect([hist.status, hist.body.error]).toEqual([404, 'no activity is kept']);
    // orchestrator messaging, Chat and recording
    const peers = await a.get(`${r}/peers`);
    expect([peers.status, peers.body.error]).toEqual([403, 'orchestrator messaging is off']);
    expect((await a.get(`${r}/chat`)).status).toBe(403);
    expect((await a.get(`${r}/peers/conversations/x/y`)).status).toBe(403);
    expect((await a.get(`${r}/sessions/sess-ed/recording`)).status).toBe(404);
    expect(fleet.respondFlagsOn()).toBe(false);
  });
});

describe('signing in', () => {
  it('takes a person’s name (any case) with their token, and the name Admin with the admin secret', async () => {
    const { app, ed, people } = await setup();
    const agent = await signedIn(app, 'ed', ed.token);
    expect((await agent.get('/api/fleet/respond/me')).body).toEqual({ enabled: true, signedIn: true, name: 'Ed', id: ed.person.id, admin: false, myUsage: false });
    const admin = await signedIn(app, 'Admin', SECRET);
    expect((await admin.get('/api/fleet/respond/me')).body).toEqual({ enabled: true, signedIn: true, name: 'Admin', id: null, admin: true, myUsage: false });
    expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_sign_in').map((r) => r.actor)).toEqual(['Admin secret', 'Ed']);
  });

  it('refuses a token with someone else’s name, never saying which was wrong, and an empty field', async () => {
    const { app, ed } = await setup();
    const res = await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Alex', token: ed.token });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ ok: false, error: 'wrong name or token' });
    expect((await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: SECRET })).status).toBe(401);
    expect((await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: '' })).status).toBe(400);
  });

  it('locks an address out after five wrong tries, counted together with wrong Admin unlocks', async () => {
    const { app, ed } = await setup();
    for (let i = 0; i < 3; i++) expect((await request(app).post('/api/admin/unlock').set('X-Podium-Admin', '1').send({ name: 'Admin', token: 'nope' })).status).toBe(401);
    for (let i = 0; i < 2; i++) expect((await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: 'nope' })).status).toBe(401);
    const locked = await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: ed.token });
    expect(locked.status).toBe(429);
    expect(locked.body.retryAfterSec).toBeGreaterThan(0);
  });

  it('refuses a change without the header or from another origin, and sets no CORS header', async () => {
    const { app, ed } = await setup();
    expect((await request(app).post('/api/fleet/respond/sign-in').send({ name: 'Ed', token: ed.token })).status).toBe(403);
    const other = await request(app).post('/api/fleet/respond/sign-in').set(H).set('Origin', 'http://evil.example').send({ name: 'Ed', token: ed.token });
    expect(other.status).toBe(403);
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
    expect(other.headers['cache-control']).toBe('no-store');
  });

  it('ends a sign-in on sign-out, and when the person’s token is rotated or revoked', async () => {
    const { app, ed, people } = await setup();
    const a = await signedIn(app, 'Ed', ed.token);
    await a.post('/api/fleet/respond/sign-out').set(H);
    expect((await a.get('/api/fleet/respond/me')).body.signedIn).toBe(false);
    const b = await signedIn(app, 'Ed', ed.token);
    await people.rotate(ed.person.id);
    expect((await b.get('/api/fleet/respond/me')).body.signedIn).toBe(false);
  });
});

describe('answering, end to end', () => {
  it('runs a question from the mod’s announcement to the browser’s answer, the held request, and the session taking it', async () => {
    const { app, fleet, ed, people } = await setup();
    const rep = await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
    expect(rep.body).toMatchObject({ respond: true, deliveries: [] });
    expect((await request(app).put('/api/fleet/sessions/sess-ed/asks/toolu_q').set('X-Podium-Token', ed.token).send(QUESTION)).status).toBe(200);
    expect((await fleet.view('sess-ed'))?.asks).toEqual([{ id: 'toolu_q', kind: 'question', agentId: null, openedAt: T0, count: 2, state: 'open' }]);
    expect(JSON.stringify(await fleet.state())).not.toContain('Page size?');

    // The modal reads the whole ask; the mod waits for an answer.
    fleet.activity.watch('sess-ed', MAIN_LOOP, 5);
    const browser = await signedIn(app, 'Ed', ed.token);
    expect((await browser.get('/api/fleet/respond/sessions/sess-ed/asks/toolu_q')).body).toMatchObject({ ask: QUESTION, state: 'open' });
    const held = request(app).get('/api/fleet/sessions/sess-ed/asks/toolu_q/answer?wait=5').set('X-Podium-Token', ed.token).then((r) => r);
    await new Promise((r) => setTimeout(r, 50));
    const sent = await browser.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_q/answer').set(H).send({ kind: 'question', answers: [{ options: [0] }, { options: [1] }] });
    expect(sent.status).toBe(202);
    const got = await held;
    expect(got.status).toBe(200);
    expect(got.body.delivery).toMatchObject({ id: sent.body.deliveryId, askId: 'toolu_q', by: 'Ed', kind: 'question', answers: [{ options: [0] }, { options: [1] }] });
    expect(fleet.activity.watch('sess-ed', MAIN_LOOP, 5).entries).toEqual([expect.objectContaining({ kind: 'podium', text: 'answered: 25/50/100; Rows', by: 'Ed' })]);
    expect((await browser.get('/api/fleet/respond/sessions/sess-ed/asks/toolu_q')).body.state).toBe('pending');

    // The session took it.
    expect((await request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${sent.body.deliveryId}/result`).set('X-Podium-Token', ed.token).send({ result: 'took', at: T0 })).status).toBe(200);
    expect((await browser.get('/api/fleet/respond/sessions/sess-ed/asks/toolu_q')).body).toMatchObject({ state: 'closed', closed: { outcome: 'podium', by: 'Ed' } });

    // The admin log names who and what, never the text.
    const log = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_sent');
    expect(log).toEqual([expect.objectContaining({ actor: 'Ed', detail: `Answered a question in invoice-v2 (sess-ed) [${sent.body.deliveryId.slice(0, 12)}]` })]);
    expect(JSON.stringify(log)).not.toContain('25/50/100');

    // And what became of it, matched to the answer by the short id (#304).
    const result = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_result');
    expect(result).toEqual([expect.objectContaining({ actor: 'Ed', detail: `Answered a question in invoice-v2 (sess-ed) [${sent.body.deliveryId.slice(0, 12)}]: the session took it` })]);
  });

  describe('the admin log says what became of a delivery (#304)', () => {
    const WORDS: Record<string, string> = {
      took: 'the session took it',
      queued: 'the session queued it',
      'not-taken': 'the session did not take it',
      refused: 'the session refused it',
      closed: 'it had closed before the session got it',
    };

    for (const result of DELIVERY_RESULTS) {
      it(`writes respond_result for ${result}`, async () => {
        const { app, ed, people } = await setup();
        await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
        const b = await signedIn(app, 'Ed', ed.token);
        const m = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'secret words about issue #205' });
        await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
        const post = await request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${m.body.deliveryId}/result`).set('X-Podium-Token', ed.token).send({ result });
        expect(post.status).toBe(200);
        const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_result');
        expect(rows).toEqual([expect.objectContaining({ actor: 'Ed', detail: `Sent a message in invoice-v2 (sess-ed) [${m.body.deliveryId.slice(0, 12)}]: ${WORDS[result]}` })]);
        expect(JSON.stringify((await people.listLog({ page: 1, pageSize: 50 })).rows)).not.toContain('secret words');
      });
    }

    it('writes one respond_result row when the mod posts the same result for an answer twice (#327)', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
      const b = await signedIn(app, 'Ed', ed.token);
      const sent = await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'allow-once' });
      const post = () => request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${sent.body.deliveryId}/result`).set('X-Podium-Token', ed.token).send({ result: 'took' });
      expect((await post()).status).toBe(200);
      expect((await post()).status).toBe(200);
      expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_result')).toHaveLength(1);
    });

    it('writes one respond_result row when the mod posts queued twice for a message (#327)', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
      const b = await signedIn(app, 'Ed', ed.token);
      const m = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'hello' });
      const post = (result: string) => request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${m.body.deliveryId}/result`).set('X-Podium-Token', ed.token).send({ result });
      expect((await post('queued')).status).toBe(200);
      expect((await post('queued')).status).toBe(200);
      expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_result')).toHaveLength(1);
    });

    it('still writes a row for each different result of one message, queued and then took (#327)', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
      const b = await signedIn(app, 'Ed', ed.token);
      const m = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'hello' });
      for (const result of ['queued', 'took']) {
        expect((await request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${m.body.deliveryId}/result`).set('X-Podium-Token', ed.token).send({ result })).status).toBe(200);
      }
      const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_result');
      expect(rows.map((r) => r.detail.split(': ')[1]).sort()).toEqual(['the session queued it', 'the session took it']);
    });

    it('logs respond.delivered once when the mod posts the same result twice, and answers 200 both times (#330)', async () => {
      const lines: string[] = [];
      const { app, ed } = await setup({ logger: createLogger({ format: 'json', write: (l) => lines.push(l) }) });
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
      const b = await signedIn(app, 'Ed', ed.token);
      const sent = await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'allow-once' });
      const post = (result: string) => request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${sent.body.deliveryId}/result`).set('X-Podium-Token', ed.token).send({ result });
      expect((await post('took')).status).toBe(200);
      expect((await post('took')).status).toBe(200);
      const events = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.event === 'respond.delivered');
      expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({ result: 'took' });
    });

    it('logs respond.delivered for each different result of one message (#330)', async () => {
      const lines: string[] = [];
      const { app, ed } = await setup({ logger: createLogger({ format: 'json', write: (l) => lines.push(l) }) });
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
      const b = await signedIn(app, 'Ed', ed.token);
      const m = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'hello' });
      for (const result of ['queued', 'queued', 'took']) {
        expect((await request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${m.body.deliveryId}/result`).set('X-Podium-Token', ed.token).send({ result })).status).toBe(200);
      }
      const got = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.event === 'respond.delivered').map((e) => e.result);
      expect(got).toEqual(['queued', 'took']);
    });

    it('writes no row for a result the server does not hold a delivery for', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
      const r = await request(app).post('/api/fleet/sessions/sess-ed/deliveries/dlv_nope/result').set('X-Podium-Token', ed.token).send({ result: 'took' });
      expect(r.status).toBe(404);
      expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((x) => x.kind === 'respond_result')).toEqual([]);
    });

    it('writes respond_dropped when the sender discards an answer before the session has it', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
      const b = await signedIn(app, 'Ed', ed.token);
      const sent = await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'allow-once' });
      expect(sent.status).toBe(202);
      expect((await b.delete(`/api/fleet/respond/deliveries/${sent.body.deliveryId}`).set(H)).status).toBe(200);
      const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped');
      expect(rows).toEqual([expect.objectContaining({ actor: 'Ed', detail: `Allowed a tool once in invoice-v2 (sess-ed) [${sent.body.deliveryId.slice(0, 12)}]: discarded by its sender, so it never reached the session` })]);
    });

    it('writes respond_dropped when the terminal closes the ask before the session has the answer', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
      const b = await signedIn(app, 'Ed', ed.token);
      const sent = await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'deny' });
      await request(app).post('/api/fleet/sessions/sess-ed/asks/toolu_t/close').set('X-Podium-Token', ed.token).send({ outcome: 'terminal', answer: 'allowed', at: T0 });
      const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped');
      expect(rows).toEqual([expect.objectContaining({ actor: 'Ed', detail: `Denied a tool in invoice-v2 (sess-ed) [${sent.body.deliveryId.slice(0, 12)}]: the ask closed first, so it never reached the session` })]);
    });

    it('writes no dropped row for an answer the session already has', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
      const b = await signedIn(app, 'Ed', ed.token);
      await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'deny' });
      await request(app).get('/api/fleet/sessions/sess-ed/asks/toolu_t/answer?wait=1').set('X-Podium-Token', ed.token);
      await request(app).post('/api/fleet/sessions/sess-ed/asks/toolu_t/close').set('X-Podium-Token', ed.token).send({ outcome: 'terminal', answer: 'allowed', at: T0 });
      expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped')).toEqual([]);
    });

    const ended = (): Report => ({ ...report('Ed'), session: { ...report('Ed').session, status: 'done' } });

    it('writes respond_dropped for a message still waiting when the session ends (#326)', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
      const b = await signedIn(app, 'Ed', ed.token);
      const sent = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'secret words about issue #326' });
      const clear = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: '/clear' });
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(ended());
      const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped');
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.detail).sort()).toEqual(
        [
          `Sent a message in invoice-v2 (sess-ed) [${sent.body.deliveryId.slice(0, 12)}]: the session ended first, before any result came back`,
          `Ran /clear in invoice-v2 (sess-ed) [${clear.body.deliveryId.slice(0, 12)}]: the session ended first, before any result came back`,
        ].sort(),
      );
      expect(rows.every((r) => r.actor === 'Ed')).toBe(true);
      expect(JSON.stringify(rows)).not.toContain('secret words');
    });

    it('writes no dropped row for a message the session already took when it ends (#326)', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
      const b = await signedIn(app, 'Ed', ed.token);
      const took = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'one' });
      await request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${took.body.deliveryId}/result`).set('X-Podium-Token', ed.token).send({ result: 'took' });
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(ended());
      expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped')).toEqual([]);
    });

    it('writes respond_dropped for a message still queued when the session ends, and not for one that later got took (#334)', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
      const b = await signedIn(app, 'Ed', ed.token);
      const queued = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'secret words about issue #334' });
      const later = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'two' });
      const post = (id: string, result: string) => request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${id}/result`).set('X-Podium-Token', ed.token).send({ result });
      await post(queued.body.deliveryId, 'queued');
      await post(later.body.deliveryId, 'queued');
      await post(later.body.deliveryId, 'took');
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(ended());
      const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped');
      expect(rows).toEqual([
        expect.objectContaining({ actor: 'Ed', detail: `Sent a message in invoice-v2 (sess-ed) [${queued.body.deliveryId.slice(0, 12)}]: the session ended while it was still queued, so Podium cannot tell whether it was read` }),
      ]);
      expect(JSON.stringify(rows)).not.toContain('secret words');
    });

    it('writes respond_dropped for a message and an answer still waiting when the session is deleted (#333)', async () => {
      const { app, fleet, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
      const b = await signedIn(app, 'Ed', ed.token);
      const msg = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'secret words about issue #333' });
      const ans = await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'deny' });
      await fleet.deleteSession('sess-ed');
      const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped');
      expect(rows.map((r) => r.detail).sort()).toEqual(
        [
          `Sent a message in invoice-v2 (sess-ed) [${msg.body.deliveryId.slice(0, 12)}]: the session was deleted first, before any result came back`,
          `Denied a tool in invoice-v2 (sess-ed) [${ans.body.deliveryId.slice(0, 12)}]: the session was deleted first, before any result came back`,
        ].sort(),
      );
      expect(rows.every((r) => r.actor === 'Ed')).toBe(true);
      expect(JSON.stringify(rows)).not.toContain('secret words');
    });

    it('writes no row when the session is deleted for a delivery that already has a result (#333)', async () => {
      const { app, fleet, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
      const b = await signedIn(app, 'Ed', ed.token);
      const m = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'one' });
      await request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${m.body.deliveryId}/result`).set('X-Podium-Token', ed.token).send({ result: 'queued' });
      await fleet.deleteSession('sess-ed');
      expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped')).toEqual([]);
    });

    it('writes respond_dropped for what is still waiting when responding is turned off (#333)', async () => {
      const { app, fleet, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
      const b = await signedIn(app, 'Ed', ed.token);
      const msg = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'secret words about issue #333' });
      const ans = await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'allow-once' });
      await fleet.features.setFeature('respond', false);
      // The delivery log lines are written once the session's name has been read (#313): wait, for at most 2 s, until both are there.
      const dropped = async () => (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped');
      for (let waited = 0; (await dropped()).length < 2 && waited < 2000; waited += 5) await new Promise((r) => setTimeout(r, 5));
      const rows = await dropped();
      expect(rows.map((r) => r.detail).sort()).toEqual(
        [
          `Sent a message in invoice-v2 (sess-ed) [${msg.body.deliveryId.slice(0, 12)}]: responding was turned off first, before any result came back`,
          `Allowed a tool once in invoice-v2 (sess-ed) [${ans.body.deliveryId.slice(0, 12)}]: responding was turned off first, before any result came back`,
        ].sort(),
      );
      expect(JSON.stringify(rows)).not.toContain('secret words');
    });

    it('writes one respond_dropped row per delivery when a session ends and is then deleted (#333)', async () => {
      const { app, fleet, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
      const b = await signedIn(app, 'Ed', ed.token);
      await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'one' });
      await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'deny' });
      await request(app).get('/api/fleet/sessions/sess-ed/asks/toolu_t/answer?wait=1').set('X-Podium-Token', ed.token); // the mod has this answer; no result yet
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(ended());
      await fleet.deleteSession('sess-ed');
      const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_dropped');
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.detail.match(/\[(dlv_\w+)\]/)?.[1])).size).toBe(2);
    });

    it('answers 404 to a repeat of a final result, and writes one respond_result row (#329)', async () => {
      const { app, ed, people } = await setup();
      await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
      const b = await signedIn(app, 'Ed', ed.token);
      const m = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'hello' });
      const a = await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'deny' });
      const post = (id: string, result: string) => request(app).post(`/api/fleet/sessions/sess-ed/deliveries/${id}/result`).set('X-Podium-Token', ed.token).send({ result });
      for (const [id, result] of [[m.body.deliveryId, 'took'], [a.body.deliveryId, 'refused']] as const) {
        expect((await post(id, result)).status).toBe(200);
        const again = await post(id, result);
        expect(again.status).toBe(404);
        expect(again.body).toEqual({ ok: false, error: 'unknown delivery' });
      }
      expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'respond_result')).toHaveLength(2);
    });
  });

  it('refuses a second answer, an answer to a closed ask, someone else’s session, and no sign-in', async () => {
    const { app, ed, alex } = await setup();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [QUESTION, TOOL]));
    const edB = await signedIn(app, 'Ed', ed.token);
    const alexB = await signedIn(app, 'Alex', alex.token);
    const alexTry = await alexB.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_q/answer').set(H).send({ kind: 'reply', text: 'hi' });
    expect(alexTry.status).toBe(403);
    expect(alexTry.body).toEqual({ ok: false, error: 'not your session', owner: 'Ed' });
    expect((await request(app).post('/api/fleet/respond/sessions/sess-ed/asks/toolu_q/answer').set(H).send({ kind: 'reply', text: 'hi' })).status).toBe(403);
    expect((await edB.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_q/answer').set(H).send({ kind: 'reply', text: 'hi' })).status).toBe(202);
    const admin = await signedIn(app, 'Admin', SECRET);
    const second = await admin.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_q/answer').set(H).send({ kind: 'reply', text: 'me too' });
    // An Admin who is not the owner needs the owner's allow, so the answer is refused before it is asked whether it was taken (#1251).
    expect(second.status).toBe(403);
    expect(second.body.error).toContain('Ed has not allowed');
    await request(app).post('/api/fleet/sessions/sess-ed/asks/toolu_t/close').set('X-Podium-Token', ed.token).send({ outcome: 'terminal', answer: 'allowed', at: T0 });
    const late = await edB.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'deny' });
    expect(late.status).toBe(410);
    expect(late.body).toMatchObject({ error: 'closed', outcome: 'terminal' });
  });

  it('lets only the session’s own credential announce or wait, and refuses no token', async () => {
    const { app, alex, ed } = await setup();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
    expect((await request(app).put('/api/fleet/sessions/sess-ed/asks/toolu_q').send(QUESTION)).status).toBe(401);
    expect((await request(app).put('/api/fleet/sessions/sess-ed/asks/toolu_q').set('X-Podium-Token', alex.token).send(QUESTION)).status).toBe(403);
    expect((await request(app).put('/api/fleet/sessions/sess-ed/asks/other').set('X-Podium-Token', ed.token).send(QUESTION)).status).toBe(400);
    expect((await request(app).get('/api/fleet/sessions/sess-ed/asks/toolu_q/answer?wait=1').set('X-Podium-Token', alex.token)).status).toBe(403);
    expect((await request(app).get('/api/fleet/sessions/sess-ed/asks/toolu_q/answer?wait=1').set('X-Podium-Token', ed.token)).status).toBe(404);
  });

  it('hands messages over in the reply to a report, and refuses one the session does not take', async () => {
    const { app, ed } = await setup();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
    const b = await signedIn(app, 'Ed', ed.token);
    const m = await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'Start on issue #205.' });
    expect(m.status).toBe(202);
    expect(m.body).toMatchObject({ ok: true, queued: false });
    const reply = await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
    expect(reply.body.deliveries).toEqual([expect.objectContaining({ id: m.body.deliveryId, kind: 'message', text: 'Start on issue #205.', by: 'Ed', askId: null })]);
    expect((await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: '/effort low' })).body.error).toBe('/effort runs only in the terminal. From here you can send /clear and /compact.');
    expect((await b.delete(`/api/fleet/respond/deliveries/${m.body.deliveryId}`).set(H)).status).toBe(409);
  });

  it('serves the whole ask only to its owner or an Admin', async () => {
    const { app, ed, alex } = await setup();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [PLAN]));
    const alexB = await signedIn(app, 'Alex', alex.token);
    expect((await alexB.get('/api/fleet/respond/sessions/sess-ed/asks/toolu_p')).status).toBe(403);
    const admin = await signedIn(app, 'Admin', SECRET);
    expect((await admin.get('/api/fleet/respond/sessions/sess-ed/asks/toolu_p')).body.ask.plan.text).toBe('# Plan\n\n1. Page it');
  });
});

describe("an Admin acts on another person's session only when its owner allowed it (#1251)", () => {
  /** The session's reporter is known to Podium by its machine, which is what the owner's allow is kept against. */
  const onMachine = (r: Report): Report => ({ ...r, machine: { name: 'ed-mbp', id: 'm-ed', os: 'macOS 27.0.1' } });
  /** The owner's route for the allow, for the reporter the session reports through. */
  const allowRoute = async (owner: ReturnType<typeof request.agent>) => {
    const key = (await owner.get('/api/fleet/respond/peers')).body.reporters[0].key as string;
    return `/api/fleet/respond/peers/reporters/${encodeURIComponent(key)}/admin-respond`;
  };
  const send = (b: ReturnType<typeof request.agent>, text = 'do it') => b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text });

  it('refuses an Admin a message, a command and an answer until the owner allows, then takes them, and stops when the owner takes it back', async () => {
    const { app, fleet, ed, alex } = await setup();
    await fleet.features.setFeature(PEER_MESSAGING, true);
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(onMachine(report('Ed', 'sess-ed', [TOOL])));
    const admin = await signedIn(app, 'Admin', SECRET);
    const refused = await send(admin);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ ok: false, owner: 'Ed' });
    expect(refused.body.error).toContain('Ed has not allowed');
    expect((await send(admin, '/clear')).status).toBe(403);
    expect((await admin.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'allow-once' })).status).toBe(403);
    const edB = await signedIn(app, 'Ed', ed.token);
    const route = await allowRoute(edB);
    // Only the reporter's owner gives or takes back the allow: an Admin has no reporters of their own, and another person's reporter is not found.
    expect((await admin.put(route).set(H).send({ allow: true })).status).toBe(403);
    expect((await (await signedIn(app, 'Alex', alex.token)).put(route).set(H).send({ allow: true })).status).toBe(404);
    expect((await edB.put(route).set(H).send({ allow: true })).body).toEqual({ ok: true, adminRespond: true });
    expect((await send(admin, 'from the Admin')).status).toBe(202);
    // The reporter is told who sent it and that the owner allowed it, so it frames the text and names the Admin to the model (#1251).
    const reply = await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(onMachine(report('Ed', 'sess-ed', [TOOL])));
    expect(reply.body.deliveries).toEqual([expect.objectContaining({ kind: 'message', text: 'from the Admin', by: 'Admin', via: 'console', admin: true, owner: 'Ed' })]);
    // The owner's own message from the session page carries where it came from and no Admin mark.
    expect((await edB.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'mine' })).status).toBe(202);
    const own = await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(onMachine(report('Ed', 'sess-ed', [TOOL])));
    expect(own.body.deliveries.find((x: { text?: string }) => x.text === 'mine')).toMatchObject({ by: 'Ed', via: 'console' });
    expect(own.body.deliveries.find((x: { text?: string }) => x.text === 'mine')).not.toHaveProperty('admin');
    expect((await edB.get('/api/fleet/respond/peers')).body.reporters[0].adminRespond).toBe(true);
    // A link paused another way, with no call to the owner's route, stops the Admin at once: what lets an Admin act is read from the store each time.
    expect((await fleet.peers.setPersonLink('person:admin', (await edB.get('/api/fleet/respond/peers')).body.reporters[0].key, 'pause', { name: 'Root', admin: true })).ok).toBe(true);
    const paused = await send(admin);
    expect(paused.status).toBe(403);
    expect(paused.body.code).toBe('admin-not-allowed');
    expect((await edB.put(route).set(H).send({ allow: false })).body).toEqual({ ok: true, adminRespond: false });
    expect((await send(admin)).status).toBe(403);
  });

  it('treats a session owned by Admin or by no one as an Admin\'s, and a person\'s as theirs alone', () => {
    const row = (owner: string | null, owner_id: number | null = null) => ({ owner, owner_id }) as SessionRow;
    expect(ownsOutright({ personId: 9, admin: true }, row('Ed', 1))).toBe(false);
    expect(ownsOutright({ personId: 1, admin: false }, row('Ed', 1))).toBe(true);
    expect(ownsOutright({ personId: 9, admin: true }, row('Admin'))).toBe(true);
    expect(ownsOutright({ personId: 9, admin: true }, row(null))).toBe(true);
    expect(ownsOutright({ personId: 1, admin: false }, row(null))).toBe(false);
    // A session whose person was deleted keeps the name but is nobody's, even for a new person who takes it (#1284); an Admin's own consent route is still open.
    expect(ownsOutright({ personId: 2, admin: false }, row('Ed'))).toBe(false);
    expect(ownsOutright({ personId: 2, admin: true }, row('Ed'))).toBe(false);
  });

  it('says in the session view whether the owner has allowed an Admin, and in the owner\'s own list of reporters', async () => {
    const { app, fleet, ed } = await setup();
    await fleet.features.setFeature(PEER_MESSAGING, true);
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(onMachine(report('Ed')));
    expect((await fleet.view('sess-ed'))?.adminRespond).toBe(false);
    const edB = await signedIn(app, 'Ed', ed.token);
    const route = await allowRoute(edB);
    await edB.put(route).set(H).send({ allow: true });
    expect((await fleet.view('sess-ed'))?.adminRespond).toBe(true);
    await edB.put(route).set(H).send({ allow: false });
    expect((await fleet.view('sess-ed'))?.adminRespond).toBe(false);
    // Taking back what was never given is the state asked for, and a body that is not a boolean is refused.
    expect((await edB.put(route).set(H).send({ allow: false })).status).toBe(200);
    expect((await edB.put(route).set(H).send({ allow: 'yes' })).status).toBe(400);
  });

  it('never logs the refused text, and records the attempt', async () => {
    const { app, ed, people } = await setup();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(onMachine(report('Ed')));
    const admin = await signedIn(app, 'Admin', SECRET);
    await send(admin, 'secret words');
    const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows;
    expect(rows.find((r) => r.kind === 'respond_refused')).toMatchObject({ actor: 'Admin secret' });
    expect(JSON.stringify(rows)).not.toContain('secret words');
  });
});

describe('answers sent from Podium are counted for the reports (#725)', () => {
  const counted = async (fleet: Fleet) => (await fleet.db.rollupRows('answers_daily', '0000-01-01', '9999-12-31')).map((r) => `${String(r.harness)}/${String(r.kind)}/${Number(r.bucket) >= 0 ? 'waited' : 'no wait'}=${String(r.count)}`);

  it('counts an answer to each kind of ask with the time it waited, and a message with none, and nothing else', async () => {
    const { app, fleet, ed } = await setup();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [QUESTION, PLAN, TOOL]));
    const b = await signedIn(app, 'Ed', ed.token);
    expect((await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_q/answer').set(H).send({ kind: 'question', answers: [{ options: [0] }, { options: [1] }] })).status).toBe(202);
    expect((await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_p/answer').set(H).send({ kind: 'plan-approve', mode: 'default' })).status).toBe(202);
    expect((await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'allow-once' })).status).toBe(202);
    expect((await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: 'Start on issue #205.' })).status).toBe(202);
    // a command is not an answer, and an answer that is refused is not counted
    expect((await b.post('/api/fleet/respond/sessions/sess-ed/messages').set(H).send({ text: '/clear' })).status).toBe(202);
    expect((await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'deny' })).status).toBe(409);
    expect((await b.post('/api/fleet/respond/sessions/sess-ed/asks/nope/answer').set(H).send({ kind: 'deny' })).status).toBe(404);
    expect(await counted(fleet)).toEqual(['claude-code/message/no wait=1', 'claude-code/permission/waited=1', 'claude-code/plan/waited=1', 'claude-code/question/waited=1']);
  });

  it('counts an answer under the harness of the session, and keeps no text, name or session', async () => {
    const { app, fleet, ed } = await setup();
    const r = report('Ed', 'sess-oc', [TOOL]);
    r.session = { ...r.session, harness: 'opencode' };
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(r);
    const b = await signedIn(app, 'Ed', ed.token);
    expect((await b.post('/api/fleet/respond/sessions/sess-oc/asks/toolu_t/answer').set(H).send({ kind: 'deny', text: 'SECRET-WORDS-TO-THE-AGENT' })).status).toBe(202);
    expect(await counted(fleet)).toEqual(['opencode/permission/waited=1']);
    expect(JSON.stringify(await fleet.db.rollupRows('answers_daily', '0000-01-01', '9999-12-31'))).not.toMatch(/SECRET-WORDS|Ed|sess-oc/);
  });

  it('times the wait from when the server first heard of the ask, on its own clock', async () => {
    const { app, fleet, ed } = await setup();
    const t = Date.now();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
    const b = await signedIn(app, 'Ed', ed.token);
    await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'allow-once' });
    // the ask says it opened at T0, long ago, but the person answered at once: the wait is not read from the reporter's clock
    const [row] = await fleet.db.rollupRows('answers_daily', '0000-01-01', '9999-12-31');
    expect(Number(row!.bucket)).toBeLessThan(timeBucket(Date.now() - t + 5000));
  });

  it('still takes the answer when the count cannot be written, and says so in the server log', async () => {
    const lines: string[] = [];
    const { app, fleet, ed } = await setup({ logger: loggerFromLine((l) => lines.push(l)) });
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', [TOOL]));
    const b = await signedIn(app, 'Ed', ed.token);
    vi.spyOn(fleet.db, 'addAnswer').mockRejectedValue(new Error('disk full'));
    expect((await b.post('/api/fleet/respond/sessions/sess-ed/asks/toolu_t/answer').set(H).send({ kind: 'allow-once' })).status).toBe(202);
    expect(lines.join('\n')).toContain('could not count an answer sent from Podium');
  });
});

describe('opening Admin from a sign-in to respond (#215)', () => {
  const AH = { 'X-Podium-Admin': '1' };

  it('scopes the sign-in cookie to /api so the Admin routes receive it', async () => {
    const { app, ed } = await setup();
    const res = await request(app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: ed.token });
    expect(String(res.headers['set-cookie'])).toMatch(/podium_respond=[^;]+; Path=\/api;/);
  });

  it('opens Admin, with no second sign-in, for an Administrator signed in to respond', async () => {
    const { app, people } = await setup();
    const admins = (await people.allGroups()).find((g) => g.builtIn)!;
    const priya = await people.createPerson('Priya', admins.id);
    const agent = await signedIn(app, 'Priya', priya.token);
    expect((await agent.get('/api/admin/people').set(AH)).status).toBe(401);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
    expect((await agent.get('/api/admin/people').set(AH)).status).toBe(200);
    expect((await people.listLog({ page: 1, pageSize: 50 })).rows.find((r) => r.kind === 'unlock')?.actor).toBe('Priya');
  });

  it('opens Admin for the admin secret signed in as Admin', async () => {
    const { app, people } = await setup();
    const agent = await signedIn(app, 'Admin', SECRET);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
    expect((await people.listLog({ page: 1, pageSize: 50 })).rows.find((r) => r.kind === 'unlock')?.actor).toBe('Admin secret');
  });

  it('refuses an ordinary person, and a browser that is not signed in', async () => {
    const { app, ed } = await setup();
    const agent = await signedIn(app, 'Ed', ed.token);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(401);
    expect((await agent.get('/api/admin/people').set(AH)).status).toBe(401);
    expect((await request(app).post('/api/admin/unlock/from-respond').set(AH)).status).toBe(401);
  });

  it('stays locked after an explicit Lock Admin, until the person unlocks with a name and token or signs in again (#272)', async () => {
    const { app, people } = await setup();
    const admins = (await people.allGroups()).find((g) => g.builtIn)!;
    const priya = await people.createPerson('Priya', admins.id);
    const agent = await signedIn(app, 'Priya', priya.token);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
    expect((await agent.post('/api/admin/lock').set(AH)).status).toBe(200);
    // A reload tries from-respond again and is refused, so it shows the sign-in.
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(401);
    expect((await agent.get('/api/admin/people').set(AH)).status).toBe(401);
    // The console sign-in itself stands.
    expect((await agent.get('/api/fleet/respond/me')).body.signedIn).toBe(true);
    // Typing the name and token opens Admin and lifts the hold, so the idle lock lets the person back in as before.
    expect((await agent.post('/api/admin/unlock').set(AH).send({ name: 'Priya', token: priya.token })).status).toBe(200);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
  });

  it('keeps the hold when a different Administrator unlocks Admin with their own name and token in that browser (#272)', async () => {
    const { app, people } = await setup();
    const admins = (await people.allGroups()).find((g) => g.builtIn)!;
    const priya = await people.createPerson('Priya', admins.id);
    const quinn = await people.createPerson('Quinn', admins.id);
    const agent = await signedIn(app, 'Priya', priya.token);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
    expect((await agent.post('/api/admin/lock').set(AH)).status).toBe(200);
    expect((await agent.post('/api/admin/unlock').set(AH).send({ name: 'Quinn', token: quinn.token })).status).toBe(200);
    // Priya's console sign-in must not reopen Admin as Priya just because Quinn typed a token.
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(401);
  });

  it('lets a new sign-in to respond open Admin again after Lock Admin (#272)', async () => {
    const { app, people } = await setup();
    const admins = (await people.allGroups()).find((g) => g.builtIn)!;
    const priya = await people.createPerson('Priya', admins.id);
    const agent = await signedIn(app, 'Priya', priya.token);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
    expect((await agent.post('/api/admin/lock').set(AH)).status).toBe(200);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(401);
    expect((await agent.post('/api/fleet/respond/sign-in').set(H).send({ name: 'Priya', token: priya.token })).status).toBe(200);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
  });

  it('opens Admin from a sign-in made with every optional feature off (#432, #684)', async () => {
    const { app, fleet, people } = await setup({ respond: false });
    expect(fleet.respondFlagsOn()).toBe(false);
    const admins = (await people.allGroups()).find((g) => g.builtIn)!;
    const priya = await people.createPerson('Priya', admins.id);
    const agent = await signedIn(app, 'Priya', priya.token);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
    expect((await agent.get('/api/admin/people').set(AH)).status).toBe(200);
    // an ordinary person is still refused
    const eve = await people.createPerson('Eve');
    const ed = await signedIn(app, 'Eve', eve.token);
    expect((await ed.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(401);
  });

  it('refuses it once the Administrator is revoked, even for a sign-in made earlier', async () => {
    const { app, people } = await setup({ respond: false });
    const admins = (await people.allGroups()).find((g) => g.builtIn)!;
    const priya = await people.createPerson('Priya', admins.id);
    const agent = await signedIn(app, 'Priya', priya.token);
    await people.revoke(priya.person.id);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(401);
    expect((await agent.get('/api/fleet/respond/me')).body).toMatchObject({ enabled: true, signedIn: false });
  });

  it('does not hold another browser signed in as the same Administrator (#272)', async () => {
    const { app, people } = await setup();
    const admins = (await people.allGroups()).find((g) => g.builtIn)!;
    const priya = await people.createPerson('Priya', admins.id);
    const laptop = await signedIn(app, 'Priya', priya.token);
    const desk = await signedIn(app, 'Priya', priya.token);
    expect((await laptop.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
    expect((await laptop.post('/api/admin/lock').set(AH)).status).toBe(200);
    expect((await desk.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(200);
  });

  it('refuses once the person has left Administrators, and without the Admin header', async () => {
    const { app, people } = await setup();
    const admins = (await people.allGroups()).find((g) => g.builtIn)!;
    const priya = await people.createPerson('Priya', admins.id);
    const agent = await signedIn(app, 'Priya', priya.token);
    expect((await agent.post('/api/admin/unlock/from-respond')).status).toBe(403);
    await people.createPerson('Quinn', admins.id);
    await people.removeFromGroup(priya.person.id, admins.id);
    expect((await agent.post('/api/admin/unlock/from-respond').set(AH)).status).toBe(401);
  });
});

describe('an Admin opening a waiting ask (#1073)', () => {
  const askUrl = '/api/fleet/respond/sessions/sess-ed/asks/toolu_q';

  async function withAsk(opts: Parameters<typeof setup>[0] = {}) {
    const s = await setup(opts);
    await request(s.app).post('/api/fleet/report').set('X-Podium-Token', s.ed.token).send(report('Ed'));
    expect((await request(s.app).put('/api/fleet/sessions/sess-ed/asks/toolu_q').set('X-Podium-Token', s.ed.token).send(QUESTION)).status).toBe(200);
    const boss = await s.people.createPerson('Boss');
    await s.people.addToGroup(boss.person.id, (await s.people.administratorsGroupId())!);
    return { ...s, boss };
  }

  it('records the read before sending the ask, logs it without the text, and tells the owner in the reporter reply and on the console', async () => {
    const { app, fleet, people, ed, boss } = await withAsk();
    const changed = vi.spyOn(fleet, 'sessionReadsChanged');
    const b = await signedIn(app, 'Boss', boss.token);
    const e = await signedIn(app, 'Ed', ed.token);
    const got = await b.get(askUrl);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ ask: QUESTION });
    expect(await fleet.chat.adminReads.list('ask:sess-ed')).toMatchObject([{ admin: 'Boss', kind: 'read' }]);
    expect(changed).toHaveBeenCalledTimes(1);
    const rows = (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'ask_read');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor).toBe('Boss');
    expect(rows[0]!.detail).toContain('Ed');
    expect(rows[0]!.detail).toContain('toolu_q');
    expect(JSON.stringify(rows)).not.toContain('Page size');
    // the owner's reporter hears of it on its next report, by words that name the Admin and the session, never the question
    const reply = await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'));
    const texts = (reply.body.adminNotices ?? []).map((n: { text: string }) => n.text);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatch(/^Boss \(an Admin\) is reading your waiting plan, question or tool request on /);
    expect(texts[0]).not.toContain('Page size');
    expect((await e.get('/api/fleet/respond/session-reads')).body.readers.ask['sess-ed']).toHaveLength(1);
    // opening it again in the same reading session is not a new record or a new log line
    await b.get(askUrl);
    expect(changed).toHaveBeenCalledTimes(1);
    expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'ask_read')).toHaveLength(1);
  });

  it('tells the owner again when the ask was changed in place since the Admin opened it, and not when it is announced again unchanged (#1458)', async () => {
    const { app, fleet, ed, boss } = await withAsk();
    const b = await signedIn(app, 'Boss', boss.token);
    const announce = (ask: Ask) => request(app).put('/api/fleet/sessions/sess-ed/asks/toolu_q').set('X-Podium-Token', ed.token).send(ask).expect(200);
    const records = async () => (await fleet.chat.adminReads.list('ask:sess-ed')).length;
    await b.get(askUrl).expect(200);
    await announce({ ...QUESTION, openedAt: T0 + 1 });
    await b.get(askUrl).expect(200);
    expect(await records()).toBe(1);
    await announce({ ...QUESTION, questions: [{ ...QUESTION.questions![0]!, question: 'Other words?' }] });
    await b.get(askUrl).expect(200);
    expect(await records()).toBe(2);
  });

  it('tells the owner again when an answer was added since the Admin opened the ask, from the console or the terminal, and not for the Admin’s own (#1458)', async () => {
    let clock = Date.now();
    const answers = { kind: 'question', answers: [{ options: [0] }, { options: [1] }] };
    const run = async (answer: (s: Awaited<ReturnType<typeof withAsk>>, admin: Awaited<ReturnType<typeof signedIn>>) => Promise<unknown>) => {
      const s = await withAsk({ now: () => clock });
      const b = await signedIn(s.app, 'Boss', s.boss.token);
      const records = async () => (await s.fleet.chat.adminReads.list('ask:sess-ed')).length;
      await b.get(askUrl).expect(200);
      clock += 1000;
      await answer(s, b);
      clock += 5 * 60_000;
      await b.get(askUrl).expect(200);
      const after = await records();
      clock += 5 * 60_000;
      await b.get(askUrl).expect(200);
      expect(await records()).toBe(after);
      return after;
    };
    const byOwner = async (s: Awaited<ReturnType<typeof withAsk>>) => {
      const e = await signedIn(s.app, 'Ed', s.ed.token);
      await e.post(`${askUrl}/answer`).set(H).send(answers).expect(202);
    };
    const inTerminal = (s: Awaited<ReturnType<typeof withAsk>>) => request(s.app).post('/api/fleet/sessions/sess-ed/asks/toolu_q/close').set('X-Podium-Token', s.ed.token).send({ outcome: 'terminal', answer: 'Fixed 50' }).expect(200);
    expect(await run(byOwner)).toBe(2);
    expect(await run(inTerminal)).toBe(2);
    const byTheAdmin = async (s: Awaited<ReturnType<typeof withAsk>>, admin: Awaited<ReturnType<typeof signedIn>>) => {
      // Their answer is taken only once the owner allows it for that reporter (#1251).
      await s.fleet.features.setFeature(PEER_MESSAGING, true);
      await request(s.app).post('/api/fleet/report').set('X-Podium-Token', s.ed.token).send({ ...report('Ed', 'sess-ed', [QUESTION]), machine: { name: 'ed-mbp', id: 'm-ed', os: 'macOS 27.0.1' } }).expect(200);
      const e = await signedIn(s.app, 'Ed', s.ed.token);
      for (const { key } of (await e.get('/api/fleet/respond/peers')).body.reporters as { key: string }[]) {
        await e.put(`/api/fleet/respond/peers/reporters/${encodeURIComponent(key)}/admin-respond`).set(H).send({ allow: true }).expect(200);
      }
      await admin.post(`${askUrl}/answer`).set(H).send(answers).expect(202);
    };
    expect(await run(byTheAdmin)).toBe(1);
  });

  it('tells the owner again when the Admin opens another ask of the same reading, and not when the same one is opened again (#1458)', async () => {
    const { app, fleet, people, ed, boss } = await withAsk();
    expect((await request(app).put('/api/fleet/sessions/sess-ed/asks/toolu_2').set('X-Podium-Token', ed.token).send({ ...QUESTION, id: 'toolu_2' })).status).toBe(200);
    const changed = vi.spyOn(fleet, 'sessionReadsChanged');
    const b = await signedIn(app, 'Boss', boss.token);
    const e = await signedIn(app, 'Ed', ed.token);
    const callouts = async () => ((await request(app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed'))).body.adminNotices ?? []) as { id: string; text: string }[];
    const other = '/api/fleet/respond/sessions/sess-ed/asks/toolu_2';
    await b.get(askUrl).expect(200);
    const first = await callouts();
    expect(first).toHaveLength(1);
    await b.get(askUrl).expect(200);
    expect(changed).toHaveBeenCalledTimes(1);
    await b.get(other).expect(200);
    expect(changed).toHaveBeenCalledTimes(2);
    const two = await callouts();
    expect(two).toHaveLength(2);
    expect(new Set(two.map((n) => n.id)).size).toBe(2);
    expect(two.map((n) => n.text)).toEqual([first[0]!.text, first[0]!.text]);
    // The console names the Admin once while both records are live, and keeps a record line for each.
    expect((await e.get('/api/fleet/respond/session-reads')).body.readers.ask['sess-ed']).toHaveLength(1);
    expect((await e.get('/api/fleet/respond/sessions/sess-ed/admin-reads/ask')).body.adminReads).toHaveLength(2);
    expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'ask_read')).toHaveLength(2);
    // Both again: nothing new.
    await b.get(askUrl).expect(200);
    await b.get(other).expect(200);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(await fleet.chat.adminReads.list('ask:sess-ed')).toHaveLength(2);
  });

  it('writes the one Admin log line when a ping began the reading first (#1166)', async () => {
    const { app, fleet, people, boss } = await withAsk();
    const changed = vi.spyOn(fleet, 'sessionReadsChanged');
    const b = await signedIn(app, 'Boss', boss.token);
    const ping = () => b.post('/api/fleet/respond/sessions/sess-ed/admin-reads/ask/reading').set({ 'X-Podium-Respond': '1' }).send({});
    expect((await ping()).status).toBe(200);
    const logged = async () => (await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'ask_read');
    expect(await logged()).toHaveLength(0);
    expect((await b.get(askUrl)).status).toBe(200);
    expect((await b.get(askUrl)).status).toBe(200);
    expect((await ping()).status).toBe(200);
    expect((await b.get(askUrl)).status).toBe(200);
    expect(await fleet.chat.adminReads.list('ask:sess-ed')).toHaveLength(1);
    const rows = await logged();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toContain('toolu_q');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('does not notice the owner\'s own open, or an unknown ask', async () => {
    const { app, fleet, people, ed } = await withAsk();
    const e = await signedIn(app, 'Ed', ed.token);
    expect((await e.get(askUrl)).status).toBe(200);
    expect((await e.get(askUrl.replace('toolu_q', 'nope'))).status).toBe(404);
    expect(await fleet.chat.adminReads.list('ask:sess-ed')).toEqual([]);
    const admin = await signedIn(app, 'Admin', SECRET);
    expect((await admin.get(askUrl.replace('toolu_q', 'nope'))).status).toBe(404);
    expect(await fleet.chat.adminReads.list('ask:sess-ed')).toEqual([]);
    expect((await people.listLog({ page: 1, pageSize: 50 })).rows.filter((r) => r.kind === 'ask_read')).toEqual([]);
  });

  it('sends nothing when the read cannot be recorded', async () => {
    const { app, fleet, boss } = await withAsk();
    const b = await signedIn(app, 'Boss', boss.token);
    vi.spyOn(fleet.chat.adminReads, 'noteSession').mockRejectedValue(new Error('disk full'));
    const got = await b.get(askUrl);
    expect(got.status).toBe(500);
    expect(JSON.stringify(got.body)).not.toContain('Page size');
  });
});
