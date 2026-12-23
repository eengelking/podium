// The OpenCode plugin entry (#855): glue between OpenCode's plugin API and the Reporter. Everything with logic lives in
// the modules beside it, which need no OpenCode API and are tested on their own.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import type { Plugin } from '@opencode/plugin';
import type { Runner } from '../core/git.ts';
import { sharedPodiumDir } from '../core/machine.ts';
import { settingsPath } from '../core/settings.ts';
import { nodeOfflineFs } from './offlineFs.ts';
import { Attachments, tuiId } from './attachment.ts';
import { BRIDGE, type AnswerEvent, type NoticeEvent, type StatusEvent } from './bridge.ts';
import { configEvent, openConfigWindow, type ConfigEvent } from './configWindow.ts';
import { makeHost, promptVia, servicePath, wasSubmitted, type Api } from './host.ts';
import { readMachine, readSettingsFile } from './machine.ts';
import { runContext } from './contextVerb.ts';
import { buildOf, nightlyOf, packageRoot } from './build.ts';
import { argsOf, runPodium, startReview } from './command.ts';
import { dedupe, deliver, podiumText, StatusRelay, StatusWatcher, type Notice } from './notice.ts';
import { optionsOf } from './options.ts';
import { Reporter } from './reporter.ts';
import { MESSAGING_TOOLS, podiumTools } from './tools.ts';
import { BRAIN_TOOL_NAMES } from '../core/brainTools.ts';
import type { FetchLike } from '../core/transport.ts';
import { EVENT_TYPES, type BusEvent } from './state.ts';
import { hasConfigFile, homeOf, openLink, withLink, type TlsLink } from './tls.ts';
import { NO_CONFIG_PROBLEM } from '../core/tls/problems.ts';
import { explainWith } from './explainModel.ts';
import { windowFromList } from './window.ts';

const KEY = Symbol.for('podium-reporter.opencode');

/** One reporter per location, kept on `globalThis`: module state is not shared between plugin loads, `globalThis` is. */
interface Holder {
  reporter: Reporter;
  timer: ReturnType<typeof setInterval>;
  /** The secure connection (#948), when a reporter config file was found. Started with the reporter and stopped with it. */
  link: TlsLink | null;
}
/**
 * A promise per location: finding the reporter config file takes a moment, and two loads must wait for one reporter. `users` counts the
 * loads that use it (the last one out closes it); it is counted when a load asks, not when the holder is ready, so a load that is still
 * waiting is never closed under by another load's teardown.
 */
interface Entry {
  holder: Promise<Holder>;
  users: number;
}
type Registry = Map<string, Entry>;

const registry = (): Registry => {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  return (g[KEY] ??= new Map());
};

const runIn = (cwd: string): Runner => (argv) =>
  new Promise((resolve) => {
    execFile(argv[0]!, argv.slice(1), { cwd, timeout: 5000, maxBuffer: 1 << 20 }, (err, stdout) => {
      resolve({ exitCode: err ? ((err as { code?: number }).code ?? 1) : 0, stdout: String(stdout ?? '') });
    });
  });

/** After a reload the registry still knows its sessions, but a permission opened meanwhile was never announced to this load. */
async function recoverPermissions(ctx: Plugin.Context, reporter: Reporter): Promise<void> {
  for (const sessionID of reporter.sessionIds()) {
    // One session that cannot be listed (gone since) must not hide the open permissions of the others.
    await ctx.permission.list({ sessionID }).then((open) => reporter.recover(open), () => undefined);
  }
}

/** Adds this machine to the options. Read once per location and cheap, so several locations in one process may each run it. */
const withMachine = async <T extends { userName: string | null; machine: unknown }>(o: T): Promise<T> => ({ ...o, machine: await readMachine(o.userName) });

/** The calls answering makes into OpenCode, from the plugin context. */
const apiOf = (ctx: Plugin.Context): Api => ({
  permissionReply: (i) => ctx.permission.reply({ sessionID: i.sessionID, requestID: i.requestID, decision: i.reply, ...(i.message === undefined ? {} : { message: i.message }) }),
  prompt: (i) => ctx.session.prompt({ sessionID: i.sessionID, id: i.id, text: i.text, delivery: i.delivery ?? 'queue' }),
  compact: (i) => ctx.session.compact({ sessionID: i.sessionID, id: i.id, delivery: 'queue' }),
});

/** What the reporter uses when the look for a reporter config file failed outright: nothing is sent, and never over plain HTTP (#683). */
const noConnection: FetchLike = () => Promise.reject(new Error(NO_CONFIG_PROBLEM.text));

/** One reporter for a location: its options, the secure connection when a reporter config file is found, and the flush timer. */
async function createHolder(ctx: Plugin.Context): Promise<Holder> {
  const settings = readSettingsFile();
  // The file holds the person's consent choices and the reporter config's path: say once per location when anyone but the owner can read it. The message holds no secret.
  if (settings.open) console.warn('podium-reporter: ~/.podium/config.env can be read by other users; run chmod 600 on it.');
  const trusted = optionsOf(ctx.options, null, process.env, settings.text);
  // A reporter config file (#948) is found from the environment and ~/.podium only, never from the project's options.
  const link = await openLink({ options: trusted, env: process.env, home: homeOf(process.env), now: () => Date.now() });
  // A dev build says so in every report (#987): the commit `npm run plugin:build` stamped into the built folder.
  const read = (path: string) => readFile(path, 'utf8').catch(() => null);
  const build = await buildOf(packageRoot(import.meta.url), runIn(process.cwd()), read);
  const nightly = build ? await nightlyOf(packageRoot(import.meta.url), read) : null;
  const options = { ...(await withMachine(withLink(trusted, link))), build, nightly };
  const bridge = {
    tuis: new Attachments(),
    emit: undefined as undefined | ((e: AnswerEvent) => Promise<void>),
    notify: undefined as undefined | ((n: NoticeEvent) => Promise<void>),
    config: undefined as undefined | ((c: ConfigEvent) => Promise<void>),
    status: new StatusRelay(),
    reporter: undefined as Reporter | undefined,
  };
  // Answering exists only where the person allowed it, in the environment or ~/.podium/config.env, never in a project's options.
  const answering = options.consent.respond
    ? {
        consent: { respond: options.consent.respond, activityFeed: options.consent.activityFeed, level: options.respondLevel },
        host: makeHost({
          api: apiOf(ctx),
          emitAnswer: async (e) => bridge.emit?.(e),
          // A TUI part counts as attached only once the RPC it answers through is registered, or its answer would go nowhere.
          tuiSeenAt: () => (bridge.emit ? bridge.tuis.lastSeen() : 0),
          isOpen: (id) => !!bridge.reporter && [...bridge.reporter.store.roots.values()].some((r) => r.asks.has(id)),
          readService: () => { try { return readFileSync(servicePath(process.env, homedir()), 'utf8'); } catch { return null; } },
          hasService: () => existsSync(servicePath(process.env, homedir())),
          // OpenCode's own local route (service.json), never the Podium server: a plain local fetch.
          fetch: async (url, init) => { const r = await fetch(url, init); return { ok: r.ok, status: r.status }; },
          now: () => Date.now(),
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        }),
      }
    : undefined;
  const podiumDir = sharedPodiumDir(homeOf(process.env));
  // Everything sent to Podium, the answering calls included, goes through the link when there is one, and never falls back to http.
  const reporter = new Reporter(
    {
      fetch: link ? link.fetch : noConnection,
      now: () => Date.now(),
      runIn,
      log: dedupe((line) => console.warn(line)),
      // The TUI part says it is attached every ATTACH_EVERY_MS; an idle session stays open (and reachable) while it does (#984).
      attached: () => !!bridge.emit && bridge.tuis.attached(Date.now()),
      notify: (line, o) => void show({ title: 'Podium', message: line, variant: 'info', ...(o?.durationMs ? { duration: o.durationMs } : {}), ...(o?.id ? { id: o.id } : {}), ...(o?.admin ? { admin: true } : {}), ...(o?.keep ? { keep: true } : {}), ...(o?.severity ? { severity: o.severity } : {}) }),
      problem: link?.problem,
      // The brain's offline copy and outbox live in the reporter's own folder, ~/.podium/brain, never in OpenCode's (#1432).
      ...(podiumDir ? { offline: { fs: nodeOfflineFs(), dir: podiumDir } } : {}),
      // `memory` mode (#1431): what OpenCode says of a session (whose child it is) and does for the reporter (a synthetic message the person is not shown).
      memory: {
        parentOf: async (sessionID) => {
          const s = await ctx.session.get({ sessionID }).catch(() => undefined);
          return s ? ((s as { parentID?: string }).parentID ?? null) : undefined;
        },
        synthetic: async (sessionID, text) => void (await ctx.session.synthetic({ sessionID, text, resume: false })),
        submitted: wasSubmitted,
        // The status words follow the last answer: the footer is drawn at once and not at the next tick.
        changed: () => bridge.status.push(bridge.reporter?.slotText() ?? null),
      },
      answering,
      loadName: async (id) => { const v = await ctx.storage.get(`name:${id}`).catch(() => undefined); return typeof v === 'string' && v ? v : null; },
      loadTitle: async (id) => { const v = await ctx.storage.get(`title:${id}`).catch(() => undefined); return typeof v === 'string' && v ? v : null; },
      saveTitle: (id, title) => void ctx.storage.set(`title:${id}`, title).catch(() => undefined),
      windowOf: async (provider, model) => windowFromList(await ctx.model.list(), provider, model),
      // Only where the person allowed it, so a model is asked and a message accepted by nothing else.
      ...(options.explainFailures ? { explain: (prompt: string) => explainWith((input) => ctx.experimental.generate.text(input), () => ctx.model.list(), prompt) } : {}),
      ...(options.peers ? { prompt: promptVia(apiOf(ctx), () => Date.now()) } : {}),
    },
    options,
  );
  bridge.reporter = reporter;
  // OpenCode makes no session until the first prompt, so announce this launch to the chat now (#1112): a placeholder the wall does not show.
  reporter.announce(String((ctx.location as { directory?: string } | undefined)?.directory ?? process.cwd()));
  // The TUI part says it is attached here, and is handed a question's answer and the lines to show as events.
  void ctx.rpc.register(BRIDGE, {
    attach: async (input) => { bridge.tuis.attach(tuiId(input), Date.now()); bridge.status.attached(); return { ok: true }; },
    // The last TUI part is closing (#1029): the sessions that are quiet end now, as they would after the attach time limit and the idle wait.
    detach: async (input) => { if (bridge.tuis.detach(tuiId(input), Date.now())) reporter.detached(); return { ok: true }; },
    // The TUI part showed an Admin callout (#1051): it is not offered again.
    shown: async (input) => { const id = (input as { id?: unknown } | null)?.id; if (typeof id === 'string') reporter.adminShown(id); return { ok: true }; },
  }).then(
    (reg) => {
      const events = (reg as unknown as { events: { emit: (name: 'answer' | 'notice' | 'status' | 'config', data: AnswerEvent | NoticeEvent | StatusEvent | ConfigEvent) => Promise<void> } }).events;
      bridge.emit = async (e) => events.emit('answer', e);
      bridge.notify = async (n) => events.emit('notice', n);
      bridge.config = async (c) => events.emit('config', c);
      bridge.status.send = async (s) => events.emit('status', s);
      bridge.status.attached();
    },
    () => undefined,
  );
  const show = (n: Notice & { duration?: number; id?: string; admin?: boolean; keep?: boolean }): Promise<void> => deliver(n, bridge.notify, (line) => console.log(line));
  // `/podium`: the console address, the home folder, the counts and the connection, as a toast (the command has no way to print a reply).
  // `/podium allow|decline|deliver <id>` answers a messaging request, `/podium name <text>` names the session and `/podium context ...` picks the Podium server.
  void ctx.command.transform((editor) =>
    editor.add({
      name: 'podium',
      description: 'Show where Podium reports go and how the connection is; open the settings window (config); ask this session to run the memory review (review); name this session (name <text>); choose the Podium server (context); answer a messaging request with allow, decline or deliver and its id',
      execute: async (invocation) => {
        const sessionID = invocation.sessionID;
        const message = await runPodium(argsOf(invocation?.prompt?.text), {
          answer: (answer, id) => reporter.answerRequest(sessionID, answer, id),
          name: async (name) => {
            const id = reporter.rename(sessionID, name);
            if (!id) return 'Podium reporter is loaded but the session has not started yet.';
            await ctx.storage.set(`name:${id}`, name).catch(() => undefined);
            return `Podium: this session is now named "${name}".`;
          },
          review: () => startReview({ sessionID, brain: reporter.offersBrain, submit: (id, text) => promptVia(apiOf(ctx), () => Date.now())(id, `review-${Date.now()}`, text) }),
          context: (args) => runContext(args, homeOf(process.env), process.env.PODIUM_REPORTER_CONTEXT || undefined),
          // `/podium config` (#1001): the TUI part draws the window from the live settings; with none attached, where the settings are.
          config: async () => {
            const path = settingsPath(homedir());
            return openConfigWindow({
              attached: bridge.tuis.attached(Date.now()),
              emit: bridge.config,
              path,
              event: () => configEvent({ options, env: process.env, projectOptions: ctx.options, context: link?.context ?? (options.reporterContext || null), host: hostname(), path, ...(sessionID ? { sessionID } : {}) }),
            });
          },
          status: () => {
            const status = podiumText(reporter.summary(), {
              serverUrl: options.serverUrl,
              home: homeOf(process.env),
              tls: link ? (link.problem()?.text ?? `connected over HTTPS with the certificate in ${link.configPath}`) : null,
              version: options.version,
              build: options.build,
              nightly: options.nightly,
              // A link that stands in for an unusable config file carries the path it was told, but holds no credentials: signed out, as in Claude Code.
              signIn: { configPath: hasConfigFile(link) ? link!.configPath : null },
              signedIn: hasConfigFile(link),
              context: link?.context ?? null,
            });
            const waiting = reporter.waitingRequests();
            return waiting ? `${status}\n${waiting}` : status;
          },
        });
        // An empty answer is a window the TUI part opened: there is nothing to say on top of it.
        return message ? show({ title: 'Podium', message, variant: 'info' }) : undefined;
      },
    }),
  ).catch(() => undefined);
  // The messaging tools come and go with Podium's word that the session takes part (#987): the list is built again on each `reload`.
  void ctx.tool.transform((editor) => {
    const offered = podiumTools(reporter);
    for (const name of [...MESSAGING_TOOLS, ...BRAIN_TOOL_NAMES]) if (!offered.some((t) => t.name === name)) editor.remove(name);
    for (const t of offered) editor.add({ name: t.name, description: t.description, input: t.input, execute: (input, context) => t.execute(input, context) });
  }).catch(() => undefined);
  let offering = `${reporter.offersMessaging}/${reporter.offersBrain}`;
  const reloadTools = (): void => {
    const now = `${reporter.offersMessaging}/${reporter.offersBrain}`;
    if (now === offering) return;
    offering = now;
    void ctx.tool.reload().catch(() => undefined);
  };
  // `memory` mode (#1431): the brain is the memory. The load goes in front of each request's messages (a message of its own, not an instruction), and a prompt's matches as a synthetic message. OpenCode's hooks have no time
  // limit of their own, so each waits only as long as the reporter's budget allows (`memoryMode.ts`). With any other `brain` option no hook is added.
  if (options.brain === 'memory') {
    void ctx.session.hook('context', (c) => reporter.memoryContext({ sessionID: c.sessionID, messages: c.messages })).catch(() => undefined);
    void ctx.session.hook('prompt', (p) => reporter.memoryPrompt({ sessionID: p.sessionID, messageID: p.messageID, text: p.prompt.text })).catch(() => undefined);
  }
  // What a session that goes idle still runs (a shell, a subagent): reported as the wait, so it is not shown as waiting on the person (#987).
  void ctx.session.hook('experimental.idle', (idle) => reporter.background(idle.sessionID, idle.background)).catch(() => undefined);
  // The renewal check of the certificate (shared lock with Claude sessions), once per location.
  link?.start();
  // The timer is the only caller that talks to the server; the event loop below never awaits it.
  const watcher = new StatusWatcher();
  const timer = setInterval(
    () => void reporter.tick().then(() => { reloadTools(); const text = reporter.statusText(); bridge.status.push(reporter.slotText()); const n = watcher.poll(text); return n ? deliver(n, bridge.notify, () => undefined) : undefined; }).catch(() => undefined),
    options.flushMs,
  );
  timer.unref?.();
  return { reporter, timer, link };
}

const plugin: Plugin.Plugin = {
  id: 'podium-reporter',
  async setup(ctx) {
    const location = String((ctx.location as { directory?: string } | undefined)?.directory ?? 'default');
    const reg = registry();
    let entry = reg.get(location);
    if (!entry) {
      const made = { holder: createHolder(ctx), users: 0 };
      entry = made;
      reg.set(location, made);
      // A holder that could not be made must not stay in the registry, or every load after it would fail the same way.
      made.holder.catch(() => {
        if (reg.get(location) === made) reg.delete(location);
      });
    }
    const mine = entry;
    mine.users++;
    let holder: Holder;
    try {
      holder = await mine.holder;
    } catch (err) {
      mine.users--;
      throw err;
    }
    const { reporter } = holder;
    // A reload leaves permissions open that the bus will not announce again.
    void recoverPermissions(ctx, reporter).catch(() => undefined);
    void (async () => {
      try {
        for await (const ev of ctx.event.subscribe({ types: [...EVENT_TYPES] })) reporter.handle(ev as unknown as BusEvent);
      } catch {
        // The host closes the stream at shutdown.
      }
    })();
    return async () => {
      if (--mine.users > 0) return;
      if (reg.get(location) === mine) reg.delete(location);
      clearInterval(holder.timer);
      try {
        await holder.reporter.close();
      } finally {
        holder.link?.stop();
      }
    };
  },
};

export default plugin;
