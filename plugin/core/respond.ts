// Answering from Podium, the part that does not depend on a harness (#858): announcing an ask, waiting for its answer, telling the
// server how a delivery ended and how an ask closed, and remembering which deliveries were acted on. Everything it needs from the
// outside (the HTTP call, the clock, a sleep) is passed in, so a reporter with no hooks can drive it from a timer and a test can
// drive it with fakes. What an answer does to the harness (reply to a permission, answer a form, send a prompt) is the reporter's.
import { Transport, connectFailed, errorCode, isDelivery, linkCode, type FetchLike } from './transport.ts';
import type { Ask, AskClose, Delivery, DeliveryResult } from './protocol.ts';
import { RESPOND_LIMITS } from './protocol.ts';
import { trimTrailingSlashes } from './machine.ts';

/** Calls waiting to go to the server: a delivery's result and an ask's close. Capped, so a long outage cannot grow it without end. */
export const OUTBOX_MAX = 50;
/** How many acted-on delivery ids are remembered. */
export const ACTED_KEPT = 100;

export interface ResponderConfig {
  serverUrl: string;
}

export interface ResponderClock {
  now: () => number;
  /** Resolves false when the wait was cut short and the caller must stop waiting. */
  sleep: (ms: number) => Promise<boolean>;
}

interface OutItem {
  path: string;
  body: unknown;
  /** How many passes in a row the TLS helper said the server closed the connection after the handshake for this item (#1157). */
  closedRun?: number;
}

/**
 * What outlives one Responder: the calls waiting to go and the acted-on ids. A reporter whose fetch belongs to the hook that runs
 * (Claude Code's is aborted by Esc) makes a Responder per call over one state; one with a single fetch makes one Responder.
 */
export interface ResponderState {
  outbox: OutItem[];
  acted: string[];
  flushing: Promise<void> | null;
}

export const newResponderState = (): ResponderState => ({ outbox: [], acted: [], flushing: null });

export interface ResponderHooks {
  /** Called with the remembered ids after a new one is added, so a reporter can keep them across a reload. */
  onActed?: (acted: string[]) => void;
  /** Called with the ask and the status after every announce, including the one a wait makes when the server forgot the ask. */
  onAnnounce?: (ask: Ask, status: number) => void;
  /** Called after each queued call the server took, before the next one goes (a reporter's own calls waiting behind the outbox). */
  afterSend?: () => Promise<void>;
}

export const sessionPath = (sessionId: string): string => `/api/fleet/sessions/${encodeURIComponent(sessionId)}`;

/**
 * The helper's code for a connection the server closed right after the TLS handshake (client.mjs). A restart that cuts a request on a fresh
 * connection reads this way, and so does a client certificate the server turns away, which reads this way on every try (#1157).
 */
const CLOSED_AFTER_HANDSHAKE = 'CLOSED_AFTER_HANDSHAKE';

export class Responder {
  constructor(
    private readonly fetch: FetchLike,
    private readonly cfg: ResponderConfig,
    private readonly clock: ResponderClock,
    private readonly state: ResponderState = newResponderState(),
    private readonly hooks: ResponderHooks = {},
  ) {}

  get outbox(): OutItem[] {
    return this.state.outbox;
  }

  /** Replaces the remembered ids with ones kept from an earlier run (the newest ACTED_KEPT). */
  seedActed(ids: string[]): void {
    this.state.acted.splice(0, this.state.acted.length, ...ids.slice(-ACTED_KEPT));
  }

  /** One request to the server, over the connection whose client certificate is the credential (#683); null when it could not be made. */
  async call(method: string, path: string, body?: unknown): Promise<{ status: number; text: string } | null> {
    try {
      return await this.request(method, path, body);
    } catch {
      return null;
    }
  }

  private async request(method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const init = body === undefined ? { method, headers } : { method, headers, body: JSON.stringify(body) };
    const res = await this.fetch(trimTrailingSlashes(this.cfg.serverUrl) + path, init);
    return { status: res.status, text: res.text };
  }

  /** The held request of a wait. A connection of the reporter's own that threw a `linkError` reads as the helper's 502, so both are judged alike. */
  private async held(path: string): Promise<{ status: number; text: string } | null> {
    try {
      return await this.request('GET', path);
    } catch (err) {
      const code = linkCode(err);
      return code === null ? null : { status: 502, text: JSON.stringify({ error: code }) };
    }
  }

  /** Announces an ask (PUT). The status the server answered with, or 0 when it could not be reached. */
  async announce(sessionId: string, ask: Ask): Promise<number> {
    const status = (await this.call('PUT', `${sessionPath(sessionId)}/asks/${encodeURIComponent(ask.id)}`, ask))?.status ?? 0;
    this.hooks.onAnnounce?.(ask, status);
    return status;
  }

  /** Notes a delivery as acted on, so one handed over twice (a lost reply, a reload) acts once. False when it already was. */
  markActed(id: string): boolean {
    const acted = this.state.acted;
    if (acted.includes(id)) return false;
    acted.push(id);
    if (acted.length > ACTED_KEPT) acted.splice(0, acted.length - ACTED_KEPT);
    this.hooks.onActed?.([...acted]);
    return true;
  }

  /** Queues a call of the reporter's own to send with the rest (a path under the server, and its JSON body). */
  queue(item: OutItem): void {
    this.outbox.push(item);
    if (this.outbox.length > OUTBOX_MAX) this.outbox.splice(0, this.outbox.length - OUTBOX_MAX);
  }

  queueResult(sessionId: string, deliveryId: string, result: DeliveryResult): void {
    this.queue({ path: `${sessionPath(sessionId)}/deliveries/${encodeURIComponent(deliveryId)}/result`, body: { result, at: this.clock.now() } });
  }

  queueClose(sessionId: string, askId: string, outcome: AskClose['outcome'], extra: Pick<AskClose, 'answer' | 'planApproved'> = {}): void {
    this.queue({ path: `${sessionPath(sessionId)}/asks/${encodeURIComponent(askId)}/close`, body: { outcome, at: this.clock.now(), ...extra } });
  }

  /**
   * Sends what was queued. A call that cannot be made, or that the TLS helper says did not connect, keeps the rest for the next pass;
   * one the server answers is dropped, whatever it said, and so is one the helper refuses. A connection the server closed after the handshake (a restart
   * cutting a fresh connection) keeps it too, once, as `wait` tries once more: the second time in a row for the same item is a lasting refusal (a client
   * certificate turned away), so that item is dropped and the ones behind it go (#1157). Callers that arrive while a pass runs wait for that pass, and so the first caller's `afterSend` is the one that runs: a reporter with several roots flushes from each, and two
   * passes at once would send the first item twice.
   */
  flush(): Promise<void> {
    this.state.flushing ??= this.drain().finally(() => {
      this.state.flushing = null;
    });
    return this.state.flushing;
  }

  private async drain(): Promise<void> {
    while (this.outbox.length) {
      const item = this.outbox[0]!;
      const res = await this.call('POST', item.path, item.body);
      // Not sent: the call could not be made, or the TLS helper answered that its connection failed (#1157).
      if (!res || connectFailed(res)) {
        item.closedRun = 0;
        return;
      }
      if (res.status === 502 && errorCode(res) === CLOSED_AFTER_HANDSHAKE) {
        item.closedRun = (item.closedRun ?? 0) + 1;
        // A restart cut it: kept, with the rest, for the next pass. The second time in a row it is a lasting refusal, and the item goes so the ones behind it can.
        if (item.closedRun === 1) return;
      }
      this.outbox.shift();
      await this.hooks.afterSend?.();
    }
  }

  /**
   * Waits for the next answer to an ask, until one comes, `active` says the ask is no longer open, or the server stops taking
   * answers. A delivery that `wanted` does not take is refused, unless `other` takes it (a plan's approval: the wait goes on) or
   * `skip` names it (another wait on the ask acts on it: it is left alone and asked for again shortly). Resolves null when nothing
   * was taken.
   *
   * A server that cannot be reached is waited out (SPEC 5.3), in whichever form the harness reports it: a call that throws, or the TLS
   * helper's 502 naming the failed connection (#1157). Each try in a row that fails waits the report's backoff (SPEC 6.7: 1, 2, 5, then 10 s),
   * and a reply from the server starts it over. Then a restarted server's 404 announces the ask again. A refusal that waiting does
   * not change (a certificate, the server's name, a route the helper does not carry) ends the wait; a connection closed after the
   * handshake is tried once more, and ends it the second time in a row. `lasting` is told when a reply ended the wait that asking
   * again would not change; a server error or a 429 ends this wait and is not one.
   */
  async wait(sessionId: string, ask: Ask, active: () => boolean, wanted: (d: Delivery) => boolean, extra: { other?: (d: Delivery) => void; skip?: (d: Delivery) => boolean; lasting?: () => void } = {}): Promise<Delivery | null> {
    let closedRun = 0;
    let failures = 0;
    /** Waits out one more failure in a row; false when the sleep was cut short. */
    const backOff = () => this.clock.sleep(Transport.backoff(++failures));
    while (active()) {
      const res = await this.held(`${sessionPath(sessionId)}/asks/${encodeURIComponent(ask.id)}/answer?wait=${RESPOND_LIMITS.holdSeconds}`);
      if (!active()) {
        // The ask closed while the request was held: an answer that arrived anyway was not taken.
        const late = deliveryOf(res);
        if (late && this.markActed(late.id)) this.queueResult(sessionId, late.id, 'closed');
        return null;
      }
      closedRun = res && res.status === 502 && errorCode(res) === CLOSED_AFTER_HANDSHAKE ? closedRun + 1 : 0;
      if (!res || connectFailed(res) || closedRun === 1) {
        if (!(await backOff())) return null;
        continue;
      }
      if (res.status === 404) {
        // The server forgot the ask (a restart): say it again before asking for its answer.
        if ((await this.announce(sessionId, ask)) === 200) failures = 0;
        else if (!(await backOff())) return null;
        continue;
      }
      failures = 0;
      if (res.status === 204) continue;
      const d = deliveryOf(res);
      if (!d) {
        // A 502 here is the link's refusal (a certificate, the name, a route); any other 5xx is the server's and can pass.
        if (res.status === 502 || (res.status < 500 && res.status !== 429)) extra.lasting?.();
        return null;
      }
      if (d.askId === ask.id && extra.skip?.(d)) {
        if (!(await this.clock.sleep(500))) return null;
        continue;
      }
      if (!this.markActed(d.id)) {
        // Already acted on and waiting for its result to reach the server: ask again shortly.
        if (!(await this.clock.sleep(1000))) return null;
        continue;
      }
      if (d.askId === ask.id && wanted(d)) return d;
      if (d.askId === ask.id && extra.other) {
        extra.other(d);
        continue;
      }
      this.queueResult(sessionId, d.id, 'refused');
    }
    return null;
  }
}

/** The delivery in a held request's reply; null for anything else (no answer, an error, a reply that is not a delivery). */
export function deliveryOf(res: { status: number; text: string } | null): Delivery | null {
  if (!res || res.status !== 200) return null;
  try {
    const d = (JSON.parse(res.text) as { delivery?: unknown }).delivery;
    return isDelivery(d) ? d : null;
  } catch {
    return null;
  }
}
